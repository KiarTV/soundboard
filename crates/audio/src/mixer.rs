//! Real-time parts that run inside the output callbacks: voices, mic jitter buffer, limiter.
//! Nothing here allocates.

use std::sync::Arc;

use ringbuf::HeapCons;
use ringbuf::traits::{Consumer, Observer};

pub(crate) const MAX_VOICES: usize = 8;

struct Voice {
    id: u32,
    data: Arc<[f32]>,
    pos: usize,
}

/// Playing sounds, mono at the engine rate.
#[derive(Default)]
pub(crate) struct Mixer {
    voices: [Option<Voice>; MAX_VOICES],
}

impl Mixer {
    /// Starts a sound. A sound that is already playing restarts; with all voices busy the one
    /// that has played longest is replaced.
    /// The caller keeps its own `Arc` clone, so dropping a voice here never frees memory.
    pub(crate) fn play(&mut self, id: u32, data: Arc<[f32]>) {
        let slot = self
            .voices
            .iter()
            .position(|v| v.as_ref().is_some_and(|v| v.id == id))
            .or_else(|| self.voices.iter().position(Option::is_none))
            .unwrap_or_else(|| {
                (0..MAX_VOICES)
                    .max_by_key(|&i| self.voices[i].as_ref().map_or(0, |v| v.pos))
                    .unwrap_or(0)
            });
        self.voices[slot] = Some(Voice { id, data, pos: 0 });
    }

    pub(crate) fn stop_all(&mut self) {
        self.voices = Default::default();
    }

    /// Adds every playing voice times `gain` onto `buf` and advances them.
    pub(crate) fn mix_into(&mut self, buf: &mut [f32], gain: f32) {
        for slot in &mut self.voices {
            let Some(v) = slot else { continue };
            let rest = &v.data[v.pos..];
            for (o, s) in buf.iter_mut().zip(rest) {
                *o += s * gain;
            }
            v.pos += rest.len().min(buf.len());
            if v.pos >= v.data.len() {
                *slot = None;
            }
        }
    }
}

/// Reads the mic ring buffer for an output stream that runs on a different clock.
/// Waits until `prime` extra samples are buffered before playing (absorbs callback jitter),
/// and drops samples when the backlog grows past `3 * prime` (clock drift, a stall).
pub(crate) struct MicReader {
    cons: HeapCons<f32>,
    prime: usize,
    primed: bool,
}

impl MicReader {
    pub(crate) fn new(cons: HeapCons<f32>, prime: usize) -> Self {
        Self {
            cons,
            prime,
            primed: false,
        }
    }

    /// Call once per callback with the number of frames the callback will read.
    pub(crate) fn begin(&mut self, frames: usize) {
        let avail = self.cons.occupied_len();
        if !self.primed {
            self.primed = avail >= frames + self.prime;
        } else if avail > frames + 3 * self.prime {
            self.cons.skip(avail - frames - self.prime);
        }
    }

    /// Fills `out` with mic samples; leaves silence and re-primes on an underrun.
    pub(crate) fn read(&mut self, out: &mut [f32]) {
        if !self.primed {
            return;
        }
        if self.cons.pop_slice(out) < out.len() {
            self.primed = false;
        }
    }
}

/// Soft clipper on the mix bus: linear up to 0.8, then eases toward (never past) 1.0.
pub(crate) fn soft_limit(x: f32) -> f32 {
    const T: f32 = 0.8;
    let a = x.abs();
    if a <= T {
        x
    } else {
        x.signum() * (T + (1.0 - T) * ((a - T) / (1.0 - T)).tanh())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ringbuf::HeapRb;
    use ringbuf::traits::{Producer, Split};

    fn sound(len: usize, v: f32) -> Arc<[f32]> {
        vec![v; len].into()
    }

    #[test]
    fn voices_mix_and_finish() {
        let mut m = Mixer::default();
        m.play(1, sound(3, 0.5));
        m.play(2, sound(5, 0.25));
        let mut buf = [0.0; 4];
        m.mix_into(&mut buf, 1.0);
        assert_eq!(buf, [0.75, 0.75, 0.75, 0.25]);
        let mut buf = [0.0; 4];
        m.mix_into(&mut buf, 2.0);
        assert_eq!(buf, [0.5, 0.0, 0.0, 0.0]);
        assert!(m.voices.iter().all(Option::is_none));
    }

    #[test]
    fn same_sound_restarts_and_full_board_replaces_oldest() {
        let mut m = Mixer::default();
        m.play(1, sound(10, 1.0));
        m.mix_into(&mut [0.0; 4], 1.0);
        m.play(1, sound(10, 1.0));
        assert_eq!(m.voices.iter().flatten().count(), 1);
        assert_eq!(m.voices[0].as_ref().map(|v| v.pos), Some(0));

        m.mix_into(&mut [0.0; 2], 1.0); // voice 1 is now the oldest
        for id in 2..=MAX_VOICES as u32 {
            m.play(id, sound(10, 1.0));
        }
        m.play(99, sound(10, 1.0));
        let ids: Vec<u32> = m.voices.iter().flatten().map(|v| v.id).collect();
        assert_eq!(ids.len(), MAX_VOICES);
        assert!(!ids.contains(&1) && ids.contains(&99));
    }

    #[test]
    fn limiter_never_clips_and_keeps_quiet_signals() {
        assert_eq!(soft_limit(0.5), 0.5);
        assert_eq!(soft_limit(-0.8), -0.8);
        for x in [0.9, 1.0, 2.0, 8.0, 100.0] {
            let y = soft_limit(x);
            assert!(y > 0.8 && y <= 1.0, "{x} -> {y}");
            assert_eq!(soft_limit(-x), -y);
        }
    }

    #[test]
    fn mic_reader_primes_drops_backlog_and_reprimes() {
        let (mut prod, cons) = HeapRb::<f32>::new(1000).split();
        let mut mic = MicReader::new(cons, 10);
        let mut out = [0.0; 4];

        prod.push_slice(&[1.0; 12]);
        mic.begin(4); // 12 < 4 + 10: still priming, plays silence
        mic.read(&mut out);
        assert_eq!(out, [0.0; 4]);

        prod.push_slice(&[1.0; 2]);
        mic.begin(4); // 14 >= 14: primed
        mic.read(&mut out);
        assert_eq!(out, [1.0; 4]);

        prod.push_slice(&[2.0; 100]); // 110 buffered: backlog
        mic.begin(4);
        assert_eq!(mic.cons.occupied_len(), 4 + 10);

        mic.read(&mut [0.0; 14]);
        let mut out = [9.0; 4];
        mic.read(&mut out); // underrun: silence, primes again
        assert!(!mic.primed);
    }
}
