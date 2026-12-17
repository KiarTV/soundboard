//! End-to-end check through a virtual cable without anyone listening:
//! plays the test sound into the cable's playback side, records the cable's capture side and
//! measures when the sound arrives. Also checks the mic passes through.
//! The arrival time is only meaningful on a cable that delivers audio smoothly: Steam's
//! "Streaming Microphone" hands it over in ~500 ms bursts.
//!
//! cargo run -p audio --release --example loopback -- <mic> <cable out> <cable in> <monitor>
//! (each argument: part of the device name, as listed by the `devices` example)

use std::sync::{Arc, mpsc};
use std::thread::sleep;
use std::time::{Duration, Instant};

use audio::{Engine, EngineConfig, Volume};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

fn find(part: &str, input: bool) -> audio::DeviceInfo {
    audio::list_devices()
        .expect("list devices")
        .into_iter()
        .find(|d| d.is_input == input && d.name.contains(part))
        .unwrap_or_else(|| {
            panic!(
                "no {} device matching {part:?}",
                if input { "input" } else { "output" }
            )
        })
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [mic, cable_out, cable_in, monitor] = args.as_slice() else {
        panic!("usage: loopback <mic> <cable out> <cable in> <monitor>");
    };
    let (mic, cable_out, cable_in, monitor) = (
        find(mic, true),
        find(cable_out, false),
        find(cable_in, true),
        find(monitor, false),
    );
    println!(
        "mic: {}\ncable: {} -> {}\nmonitor: {}",
        mic.name, cable_out.name, cable_in.name, monitor.name
    );

    // Record the cable's capture side: (instant of each block start, peak, rms) per 1 ms block.
    let (tx, rx) = mpsc::channel::<(Instant, f32, f32)>();
    let dev = cpal::default_host()
        .device_by_id(&cable_in.id.parse().expect("id"))
        .expect("cable capture device");
    let cfg = dev.default_input_config().expect("capture config");
    let (ch, rate) = (cfg.channels() as usize, cfg.sample_rate());
    let block = (rate / 1000) as usize * ch;
    let capture = dev
        .build_input_stream::<f32, _, _>(
            cfg.config(),
            move |data: &[f32], _| {
                // When the samples reach the app; capture timestamps of virtual devices lie.
                let start = Instant::now()
                    - Duration::from_secs_f64((data.len() / ch) as f64 / rate as f64);
                for (i, b) in data.chunks(block).enumerate() {
                    let peak = b.iter().fold(0.0f32, |m, s| m.max(s.abs()));
                    let rms = (b.iter().map(|s| s * s).sum::<f32>() / b.len() as f32).sqrt();
                    let _ = tx.send((start + Duration::from_millis(i as u64), peak, rms));
                }
            },
            |e| eprintln!("capture: {e}"),
            None,
        )
        .expect("capture stream");
    capture.play().expect("start capture");

    let mut engine = Engine::start(EngineConfig {
        mic: mic.id,
        cable: cable_out.id,
        monitor: monitor.id,
    })
    .expect("start engine");
    println!("engine rate: {} Hz", engine.rate());
    let sound: Arc<[f32]> = audio::decode(
        include_bytes!("../../../fixtures/test-sound.wav").to_vec(),
        engine.rate(),
        20,
    )
    .expect("decode test sound");

    // 1) Mic passthrough: cable level with the mic on vs. muted.
    let level = |rx: &mpsc::Receiver<(Instant, f32, f32)>| {
        rx.try_iter().count(); // drop old blocks
        sleep(Duration::from_millis(1500));
        let v: Vec<f32> = rx.try_iter().map(|(_, _, rms)| rms).collect();
        (v.iter().map(|r| r * r).sum::<f32>() / v.len().max(1) as f32).sqrt()
    };
    engine.set_volume(Volume::Mic, 1.0);
    let on = level(&rx);
    engine.set_volume(Volume::Mic, 0.0);
    let off = level(&rx);
    println!("mic passthrough rms: on {on:.5}, muted {off:.5}");

    // 2) Latency: trigger, then find the first block on the cable that carries the sound.
    let mut measured = Vec::new();
    for i in 0..10 {
        rx.try_iter().count();
        let pressed = Instant::now();
        engine.play(1, &sound, pressed, audio::PlayMode::Restart);
        sleep(Duration::from_millis(1100));
        let onset = rx
            .try_iter()
            .find(|&(t, peak, _)| t >= pressed && peak > 0.02)
            .map(|(t, _, _)| t.saturating_duration_since(pressed));
        let reported = engine.take_latency();
        println!(
            "#{i}: engine reports {:>5.1} ms, arrived in cable after {}",
            reported.map_or(f64::NAN, |d| d.as_secs_f64() * 1e3),
            onset.map_or("— (not detected)".into(), |d| format!(
                "{:.1} ms",
                d.as_secs_f64() * 1e3
            )),
        );
        if let Some(d) = onset {
            measured.push(d.as_secs_f64() * 1e3);
        }
    }
    measured.sort_by(f64::total_cmp);
    if let (Some(min), Some(max)) = (measured.first(), measured.last()) {
        println!(
            "arrived {}/10, min {min:.1} ms, median {:.1} ms, max {max:.1} ms",
            measured.len(),
            measured[measured.len() / 2]
        );
    }
}
