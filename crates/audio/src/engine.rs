use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, mpsc};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, StreamTrait};
use cpal::{BufferSize, OutputCallbackInfo, SampleFormat, StreamConfig};
use ringbuf::traits::{Consumer, Producer, Split};
use ringbuf::{HeapCons, HeapProd, HeapRb};

use crate::Error;
use crate::devices::find_device;
use crate::mixer::{MAX_VOICES, MicReader, Mixer, NO_VOICE, PlayMode, soft_limit};

/// Samples processed per inner loop in an output callback (stack buffer, no allocation).
const CHUNK: usize = 512;

/// Device ids from [`crate::list_devices`].
#[derive(Debug, Clone)]
pub struct EngineConfig {
    /// The real mic.
    pub mic: String,
    /// The virtual cable's playback side (`CABLE Input`): mic + sounds.
    pub cable: String,
    /// The user's headset: sounds only.
    pub monitor: String,
}

#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Volume {
    Mic = 0,
    SoundsToMic = 1,
    Monitor = 2,
}

/// Highest gain a volume slider can set (1000%). Normalized sounds already hit the limiter
/// ceiling around 500%; past 1000% only distortion grows (measured: 5000% was 2.4 dB over 500%).
pub const MAX_VOLUME: f32 = 10.0;
/// Sounds play twice as loud as the file at 100%; the limiter catches the peaks.
const SOUND_BOOST: f32 = 2.0;

struct Volumes([AtomicU32; 3]);

impl Volumes {
    fn get(&self, v: Volume) -> f32 {
        f32::from_bits(self.0[v as usize].load(Ordering::Relaxed))
    }
}

enum Command {
    Play {
        id: u32,
        sound: Arc<[f32]>,
        pressed: Instant,
        mode: PlayMode,
    },
    StopAll,
}

/// Running audio: mic capture, the mix to the cable and the monitor to the headset.
/// The cpal streams live on their own thread (they are not `Send`); dropping the engine
/// stops them.
pub struct Engine {
    rate: u32,
    cmds: [HeapProd<Command>; 2],
    volumes: Arc<Volumes>,
    latency: HeapCons<Duration>,
    voices: Arc<[AtomicU64; MAX_VOICES]>,
    meters: Meters,
    stop: Option<mpsc::Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl Engine {
    pub fn start(cfg: EngineConfig) -> Result<Self, Error> {
        let volumes = Arc::new(Volumes(std::array::from_fn(|_| {
            AtomicU32::new(1.0f32.to_bits())
        })));
        let (cable_tx, cable_rx) = HeapRb::<Command>::new(64).split();
        let (monitor_tx, monitor_rx) = HeapRb::<Command>::new(64).split();
        let (latency_tx, latency_rx) = HeapRb::<Duration>::new(64).split();
        let (ready_tx, ready_rx) = mpsc::channel();
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let voices: Arc<[AtomicU64; MAX_VOICES]> =
            Arc::new(std::array::from_fn(|_| AtomicU64::new(NO_VOICE)));
        let meters = Meters::default();
        let (vols, published, levels) = (volumes.clone(), voices.clone(), meters.clone());
        let thread = std::thread::Builder::new()
            .name("audio-streams".into())
            .spawn(move || {
                let cable_only = |mic| CableOnly {
                    mic,
                    latency: latency_tx,
                    voices: published,
                    meters: levels,
                };
                match open_streams(&cfg, vols, cable_rx, monitor_rx, cable_only) {
                    Ok((rate, streams)) => {
                        let _ = ready_tx.send(Ok(rate));
                        let _ = stop_rx.recv(); // returns when the engine is dropped
                        drop(streams);
                    }
                    Err(e) => {
                        let _ = ready_tx.send(Err(e));
                    }
                }
            })
            .map_err(|_| Error::ThreadGone)?;
        let rate = ready_rx.recv().map_err(|_| Error::ThreadGone)??;
        Ok(Self {
            rate,
            cmds: [cable_tx, monitor_tx],
            volumes,
            latency: latency_rx,
            voices,
            meters,
            stop: Some(stop_tx),
            thread: Some(thread),
        })
    }

    /// Sample rate every stream runs at; decode sounds to this rate.
    pub fn rate(&self) -> u32 {
        self.rate
    }

    /// `value` is a linear gain, clamped to 0..=[`MAX_VOLUME`].
    pub fn set_volume(&self, which: Volume, value: f32) {
        let value = value.clamp(0.0, MAX_VOLUME);
        self.volumes.0[which as usize].store(value.to_bits(), Ordering::Relaxed);
    }

    /// Plays `sound` (mono at [`Self::rate`]) on the cable and the monitor. `pressed` is when the
    /// trigger happened, for the latency log. Keep your own clone of `sound` alive while it
    /// plays, so the audio thread never frees memory.
    pub fn play(&mut self, id: u32, sound: &Arc<[f32]>, pressed: Instant, mode: PlayMode) {
        for c in &mut self.cmds {
            let sound = sound.clone();
            let _ = c.try_push(Command::Play {
                id,
                sound,
                pressed,
                mode,
            });
        }
    }

    /// Plays `sound` on the headset only, for listening before using it.
    pub fn preview(&mut self, id: u32, sound: &Arc<[f32]>) {
        let (sound, pressed, mode) = (sound.clone(), Instant::now(), PlayMode::Restart);
        let _ = self.cmds[1].try_push(Command::Play {
            id,
            sound,
            pressed,
            mode,
        });
    }

    /// Sounds playing into the cable as `(id, progress 0..1)`.
    pub fn playing(&self) -> Vec<(u32, f32)> {
        self.voices
            .iter()
            .map(|v| v.load(Ordering::Relaxed))
            .filter(|&v| v != NO_VOICE)
            .map(|v| ((v >> 32) as u32, (v & 0xFFFF_FFFF) as f32 / 65536.0))
            .collect()
    }

    pub fn stop_all(&mut self) {
        for c in &mut self.cmds {
            let _ = c.try_push(Command::StopAll);
        }
    }

    /// Next measured trigger-to-cable latency: from `pressed` until the sound's first sample
    /// is due at the cable output.
    pub fn take_latency(&mut self) -> Option<Duration> {
        self.latency.try_pop()
    }

    /// Levels going into the cable since the last call, as `[sounds, voice]` of `[peak, rms]`,
    /// each with its volume applied and before the limiter (1.0 = full scale; above it the
    /// limiter squashes).
    pub fn take_levels(&self) -> [[f32; 2]; 2] {
        self.meters.each_ref().map(Meter::take)
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        drop(self.stop.take());
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

fn open_streams(
    cfg: &EngineConfig,
    vols: Arc<Volumes>,
    cable_cmds: HeapCons<Command>,
    monitor_cmds: HeapCons<Command>,
    cable_only: impl FnOnce(MicReader) -> CableOnly,
) -> Result<(u32, [cpal::Stream; 3]), Error> {
    let mic_dev = find_device(&cfg.mic)?;
    let mic_cfg = mic_dev.default_input_config()?;
    if mic_cfg.sample_format() != SampleFormat::F32 {
        // shortcut: only float mics (the WASAPI shared-mode norm); convert if a friend's mic isn't.
        return Err(Error::Unsupported(format!(
            "mic sample format {} is not supported yet",
            mic_cfg.sample_format()
        )));
    }
    let rate = mic_cfg.sample_rate();
    let mic_ch = mic_cfg.channels() as usize;
    let (mut mic_tx, mic_rx) = HeapRb::<f32>::new(rate as usize).split();
    let mic = mic_dev.build_input_stream::<f32, _, _>(
        mic_cfg.config(),
        move |data: &[f32], _| {
            for frame in data.chunks_exact(mic_ch) {
                let _ = mic_tx.try_push(frame.iter().sum::<f32>() / mic_ch as f32);
            }
        },
        |e| tracing::warn!("mic stream: {e}"),
        None,
    )?;

    let cable_only = cable_only(MicReader::new(mic_rx, rate as usize / 100)); // 10 ms jitter buffer
    let cable = build_output(
        &cfg.cable,
        rate,
        Input(cable_cmds, vols.clone(), Volume::SoundsToMic),
        Some(cable_only),
    )?;
    let monitor = build_output(
        &cfg.monitor,
        rate,
        Input(monitor_cmds, vols, Volume::Monitor),
        None,
    )?;
    for s in [&mic, &cable, &monitor] {
        s.play()?;
    }
    Ok((rate, [mic, cable, monitor]))
}

/// What one meter collected since it was last read. Floats are stored as bits; non-negative
/// floats order like their bits, so `fetch_max` works for the peak.
#[derive(Default)]
struct Meter {
    peak: AtomicU32,
    squares: AtomicU32,
    samples: AtomicU32,
}

/// Meters `[sounds, voice]`.
type Meters = Arc<[Meter; 2]>;

impl Meter {
    /// Lock-free and allocation-free: called from the audio callback.
    fn measure(&self, samples: &[f32]) {
        let (peak, squares) = samples
            .iter()
            .fold((0.0f32, 0.0f32), |(p, q), s| (p.max(s.abs()), q + s * s));
        if peak.is_finite() && squares.is_finite() {
            self.peak.fetch_max(peak.to_bits(), Ordering::Relaxed);
            let _ = self
                .squares
                .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |b| {
                    Some((f32::from_bits(b) + squares).to_bits())
                });
            self.samples
                .fetch_add(samples.len() as u32, Ordering::Relaxed);
        }
    }

    /// `[peak, rms]` since the last call. A callback running between the swaps can shift a
    /// few samples into the next reading; a meter does not notice.
    fn take(&self) -> [f32; 2] {
        let peak = f32::from_bits(self.peak.swap(0, Ordering::Relaxed));
        let squares = f32::from_bits(self.squares.swap(0, Ordering::Relaxed));
        let n = self.samples.swap(0, Ordering::Relaxed);
        let rms = if n == 0 {
            0.0
        } else {
            (squares / n as f32).sqrt()
        };
        [peak, rms]
    }
}

/// What only the cable output does: mix in the mic, log latency, publish what is playing and
/// the levels.
struct CableOnly {
    mic: MicReader,
    latency: HeapProd<Duration>,
    voices: Arc<[AtomicU64; MAX_VOICES]>,
    meters: Meters,
}

/// An output's command queue with the volumes it reads and which one scales its sounds.
struct Input(HeapCons<Command>, Arc<Volumes>, Volume);

fn build_output(
    id: &str,
    rate: u32,
    Input(mut cmds, vols, sound_vol): Input,
    mut cable: Option<CableOnly>,
) -> Result<cpal::Stream, Error> {
    let dev = find_device(id)?;
    let ch = dev.default_output_config()?.channels() as usize;
    // Windows converts rate and format for output streams (cpal sets AUTOCONVERTPCM), so every
    // stream runs at the mic's rate and the mic never needs live resampling.
    let config = StreamConfig {
        channels: ch as u16,
        sample_rate: rate,
        // Shared mode clamps any requested size to the device minimum (measured: ~32 ms queued
        // on every device here), so a fixed size gains nothing.
        buffer_size: BufferSize::Default,
    };
    let mut mixer = Mixer::default();
    let callback = move |data: &mut [f32], info: &OutputCallbackInfo| {
        let now = Instant::now();
        let ts = info.timestamp();
        let ahead = ts.playback.saturating_duration_since(ts.callback);
        while let Some(cmd) = cmds.try_pop() {
            match cmd {
                Command::Play {
                    id,
                    sound,
                    pressed,
                    mode,
                } => {
                    mixer.play(id, sound, mode);
                    if let Some(c) = cable.as_mut() {
                        let _ = c
                            .latency
                            .try_push(now.saturating_duration_since(pressed) + ahead);
                    }
                }
                Command::StopAll => mixer.stop_all(),
            }
        }
        if let Some(c) = cable.as_mut() {
            c.mic.begin(data.len() / ch);
        }
        let (mic_gain, sound_gain) = (vols.get(Volume::Mic), vols.get(sound_vol) * SOUND_BOOST);
        let (mut scratch, mut mic) = ([0.0f32; CHUNK], [0.0f32; CHUNK]);
        for out in data.chunks_mut(CHUNK * ch) {
            let buf = &mut scratch[..out.len() / ch];
            buf.fill(0.0);
            mixer.mix_into(buf, sound_gain);
            if let Some(c) = cable.as_mut() {
                c.meters[0].measure(buf);
                let mic = &mut mic[..buf.len()];
                mic.fill(0.0);
                c.mic.read(mic);
                mic.iter_mut().for_each(|m| *m *= mic_gain);
                c.meters[1].measure(mic);
                buf.iter_mut().zip(mic.iter()).for_each(|(s, m)| *s += m);
            }
            for (frame, s) in out.chunks_exact_mut(ch).zip(buf.iter()) {
                let s = soft_limit(*s);
                // Front left/right only; surround and LFE channels of 5.1/7.1 devices stay silent.
                for (i, x) in frame.iter_mut().enumerate() {
                    *x = if i < 2 { s } else { 0.0 };
                }
            }
        }
        if let Some(c) = cable.as_ref() {
            mixer.publish(&c.voices);
        }
    };
    Ok(dev.build_output_stream::<f32, _, _>(
        config,
        callback,
        move |e| tracing::warn!("output stream {sound_vol:?}: {e}"),
        None,
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meter_reports_peak_and_rms_then_resets() {
        let m = Meter::default();
        let sine: Vec<f32> = (0..4800)
            .map(|i| 0.5 * (i as f32 * std::f32::consts::TAU / 48.0).sin())
            .collect();
        m.measure(&sine[..2400]);
        m.measure(&sine[2400..]);
        let [peak, rms] = m.take();
        assert!((peak - 0.5).abs() < 1e-3, "peak {peak}");
        assert!((rms - 0.5 / 2f32.sqrt()).abs() < 1e-3, "rms {rms}");
        assert_eq!(m.take(), [0.0, 0.0]);
    }
}
