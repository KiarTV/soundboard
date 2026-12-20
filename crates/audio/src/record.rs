//! Records what an output device plays (WASAPI loopback): play a sound anywhere, in a browser
//! or a video player, and keep it.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, mpsc};
use std::thread::JoinHandle;
use std::time::Duration;

use cpal::SampleFormat;
use cpal::traits::{DeviceTrait, StreamTrait};
use ringbuf::HeapRb;
use ringbuf::traits::{Consumer, Producer, Split};

use crate::Error;
use crate::devices::find_device;

/// Below this (about -50 dBFS) a sample counts as silence at the ends of a recording.
const SILENCE: f32 = 0.003;

pub struct Recorder {
    stop: Option<mpsc::Sender<()>>,
    thread: Option<JoinHandle<Vec<f32>>>,
    level: Arc<AtomicU32>,
    rate: u32,
}

impl Recorder {
    /// Starts recording the output device `id` as mono, keeping at most `max_secs`.
    pub fn start(id: &str, max_secs: u64) -> Result<Self, Error> {
        let dev = find_device(id)?;
        let (ready_tx, ready_rx) = mpsc::channel();
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let level = Arc::new(AtomicU32::new(0));
        let meter = level.clone();
        // The stream lives on its own thread, which also moves the samples out of the small
        // ring buffer the callback fills: the callback never allocates.
        let thread = std::thread::spawn(move || {
            let (stream, mut rx, rate) = match open(&dev) {
                Ok(opened) => opened,
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                    return Vec::new();
                }
            };
            let _ = ready_tx.send(Ok(rate));
            let max = rate as usize * max_secs as usize;
            let mut out = Vec::new();
            loop {
                let stopped = !matches!(
                    stop_rx.recv_timeout(Duration::from_millis(50)),
                    Err(mpsc::RecvTimeoutError::Timeout)
                );
                let mut peak = 0.0f32;
                while let Some(s) = rx.try_pop() {
                    peak = peak.max(s.abs());
                    if out.len() < max {
                        out.push(s);
                    }
                }
                meter.store(peak.to_bits(), Ordering::Relaxed);
                if stopped {
                    break;
                }
            }
            drop(stream);
            out
        });
        let rate = ready_rx.recv().map_err(|_| Error::ThreadGone)??;
        Ok(Self {
            stop: Some(stop_tx),
            thread: Some(thread),
            level,
            rate,
        })
    }

    /// Sample rate of the recording.
    pub fn rate(&self) -> u32 {
        self.rate
    }

    /// Peak of the last ~50 ms, 0..1: shows whether anything plays on the device.
    pub fn level(&self) -> f32 {
        f32::from_bits(self.level.load(Ordering::Relaxed))
    }

    /// Stops and returns the recording, silence at both ends cut off.
    pub fn finish(mut self) -> Vec<f32> {
        drop(self.stop.take());
        let samples = self
            .thread
            .take()
            .and_then(|t| t.join().ok())
            .unwrap_or_default();
        trim_silence(&samples, self.rate).to_vec()
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        drop(self.stop.take());
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

type Opened = (cpal::Stream, ringbuf::HeapCons<f32>, u32);

fn open(dev: &cpal::Device) -> Result<Opened, Error> {
    // An input stream on an output device is a loopback capture on WASAPI.
    let cfg = dev.default_output_config()?;
    if cfg.sample_format() != SampleFormat::F32 {
        // shortcut: only float mix formats (the WASAPI shared-mode norm); convert if one isn't.
        return Err(Error::Unsupported(format!(
            "recording sample format {} is not supported yet",
            cfg.sample_format()
        )));
    }
    let rate = cfg.sample_rate();
    let ch = cfg.channels() as usize;
    let (mut tx, rx) = HeapRb::<f32>::new(rate as usize).split();
    let stream = dev.build_input_stream::<f32, _, _>(
        cfg.config(),
        move |data: &[f32], _| {
            for frame in data.chunks_exact(ch) {
                let _ = tx.try_push(frame.iter().sum::<f32>() / ch as f32);
            }
        },
        |e| tracing::warn!("recording stream: {e}"),
        None,
    )?;
    stream.play()?;
    Ok((stream, rx, rate))
}

/// `samples` without the silence before the first and after the last sound, keeping 50 ms
/// around it so the sound's attack and tail stay whole.
fn trim_silence(samples: &[f32], rate: u32) -> &[f32] {
    let loud = |s: &f32| s.abs() > SILENCE;
    let (Some(first), Some(last)) = (
        samples.iter().position(loud),
        samples.iter().rposition(loud),
    ) else {
        return &[];
    };
    let pad = rate as usize / 20;
    &samples[first.saturating_sub(pad)..(last + pad + 1).min(samples.len())]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silence_at_the_ends_is_cut_with_some_room() {
        let mut s = vec![0.0f32; 1000];
        s[400] = 0.5;
        s[600] = -0.5;
        // rate 200: 10 samples of room on each side
        assert_eq!(trim_silence(&s, 200).len(), 600 - 400 + 1 + 20);
        assert_eq!(trim_silence(&s[400..], 200).len(), 201 + 10);
        assert!(trim_silence(&[0.0; 100], 200).is_empty());
    }
}
