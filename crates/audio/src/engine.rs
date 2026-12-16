use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, mpsc};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, StreamTrait};
use cpal::{BufferSize, OutputCallbackInfo, SampleFormat, StreamConfig};
use ringbuf::traits::{Consumer, Producer, Split};
use ringbuf::{HeapCons, HeapProd, HeapRb};

use crate::Error;
use crate::devices::find_device;
use crate::mixer::{MicReader, Mixer, soft_limit};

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
        let vols = volumes.clone();
        let thread = std::thread::Builder::new()
            .name("audio-streams".into())
            .spawn(move || {
                match open_streams(&cfg, vols, cable_rx, monitor_rx, latency_tx) {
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
            stop: Some(stop_tx),
            thread: Some(thread),
        })
    }

    /// Sample rate every stream runs at; decode sounds to this rate.
    pub fn rate(&self) -> u32 {
        self.rate
    }

    /// `value` is a linear gain, clamped to 0..=1.
    pub fn set_volume(&self, which: Volume, value: f32) {
        self.volumes.0[which as usize].store(value.clamp(0.0, 1.0).to_bits(), Ordering::Relaxed);
    }

    /// Plays `sound` (mono at [`Self::rate`]) on the cable and the monitor. `pressed` is when the
    /// trigger happened, for the latency log. Keep your own clone of `sound` alive while it
    /// plays, so the audio thread never frees memory.
    pub fn play(&mut self, id: u32, sound: &Arc<[f32]>, pressed: Instant) {
        for c in &mut self.cmds {
            let sound = sound.clone();
            let _ = c.try_push(Command::Play { id, sound, pressed });
        }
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
    latency: HeapProd<Duration>,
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

    let prime = rate as usize / 100; // 10 ms of mic jitter buffer
    let mic_reader = MicReader::new(mic_rx, prime);
    let cable = build_output(
        &cfg.cable,
        rate,
        Some(mic_reader),
        cable_cmds,
        Some(latency),
        vols.clone(),
        Volume::SoundsToMic,
    )?;
    let monitor = build_output(
        &cfg.monitor,
        rate,
        None,
        monitor_cmds,
        None,
        vols,
        Volume::Monitor,
    )?;
    for s in [&mic, &cable, &monitor] {
        s.play()?;
    }
    Ok((rate, [mic, cable, monitor]))
}

fn build_output(
    id: &str,
    rate: u32,
    mut mic: Option<MicReader>,
    mut cmds: HeapCons<Command>,
    mut latency: Option<HeapProd<Duration>>,
    vols: Arc<Volumes>,
    sound_vol: Volume,
) -> Result<cpal::Stream, Error> {
    let dev = find_device(id)?;
    let ch = dev.default_output_config()?.channels() as usize;
    // Windows converts rate and format for output streams (cpal sets AUTOCONVERTPCM), so every
    // stream runs at the mic's rate and the mic never needs live resampling.
    let config = StreamConfig {
        channels: ch as u16,
        sample_rate: rate,
        // Shared mode clamps any requested size to the device minimum (~22 ms), so ask for that.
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
                Command::Play { id, sound, pressed } => {
                    mixer.play(id, sound);
                    if let Some(l) = latency.as_mut() {
                        let _ = l.try_push(now.saturating_duration_since(pressed) + ahead);
                    }
                }
                Command::StopAll => mixer.stop_all(),
            }
        }
        if let Some(m) = mic.as_mut() {
            m.begin(data.len() / ch);
        }
        let (mic_gain, sound_gain) = (vols.get(Volume::Mic), vols.get(sound_vol));
        let mut scratch = [0.0f32; CHUNK];
        for out in data.chunks_mut(CHUNK * ch) {
            let buf = &mut scratch[..out.len() / ch];
            buf.fill(0.0);
            if let Some(m) = mic.as_mut() {
                m.read(buf);
                buf.iter_mut().for_each(|s| *s *= mic_gain);
            }
            mixer.mix_into(buf, sound_gain);
            for (frame, s) in out.chunks_exact_mut(ch).zip(buf.iter()) {
                let s = soft_limit(*s);
                // Front left/right only; surround and LFE channels of 5.1/7.1 devices stay silent.
                for (i, x) in frame.iter_mut().enumerate() {
                    *x = if i < 2 { s } else { 0.0 };
                }
            }
        }
    };
    Ok(dev.build_output_stream::<f32, _, _>(
        config,
        callback,
        move |e| tracing::warn!("output stream {sound_vol:?}: {e}"),
        None,
    )?)
}
