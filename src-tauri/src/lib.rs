use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use audio::{DeviceInfo, Engine, EngineConfig, Volume};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_global_shortcut::ShortcutState;

/// Phase 1 test hotkey; per-sound hotkeys come in Phase 2.
const TEST_HOTKEY: &str = "ctrl+alt+shift+s";
const TEST_SOUND: &[u8] = include_bytes!("../../fixtures/test-sound.wav");

struct Running {
    engine: Engine,
    // Kept here while the engine runs, so the audio thread never frees it.
    test_sound: Arc<[f32]>,
}

#[derive(Default)]
struct AudioState(Mutex<Option<Running>>);

impl AudioState {
    fn lock(&self) -> MutexGuard<'_, Option<Running>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn play_test(&self, pressed: Instant, source: &str) {
        if let Some(r) = self.lock().as_mut() {
            tracing::info!("test sound triggered by {source}");
            r.engine.play(0, &r.test_sound, pressed);
        }
    }
}

#[tauri::command]
fn list_devices() -> Result<Vec<DeviceInfo>, String> {
    audio::list_devices().map_err(|e| e.to_string())
}

/// (Re)starts the engine with these device ids; returns the sample rate.
#[tauri::command]
fn start_engine(
    state: State<AudioState>,
    mic: String,
    cable: String,
    monitor: String,
) -> Result<u32, String> {
    let mut running = state.lock();
    *running = None; // release the devices before opening them again
    let engine = Engine::start(EngineConfig {
        mic,
        cable,
        monitor,
    })
    .map_err(|e| e.to_string())?;
    let test_sound =
        audio::decode(TEST_SOUND.to_vec(), engine.rate()).map_err(|e| e.to_string())?;
    let rate = engine.rate();
    *running = Some(Running { engine, test_sound });
    tracing::info!("audio engine running at {rate} Hz");
    Ok(rate)
}

#[tauri::command]
fn set_volume(state: State<AudioState>, which: Volume, value: f32) {
    if let Some(r) = state.lock().as_ref() {
        r.engine.set_volume(which, value);
    }
}

#[tauri::command]
fn play_test(state: State<AudioState>) {
    state.play_test(Instant::now(), "click");
}

#[tauri::command]
fn stop_all(state: State<AudioState>) {
    if let Some(r) = state.lock().as_mut() {
        r.engine.stop_all();
    }
}

/// Logs every trigger-to-cable latency measurement and forwards it to the UI.
fn spawn_latency_logger(app: AppHandle) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_millis(20));
            let state = app.state::<AudioState>();
            let measured: Vec<Duration> = match state.lock().as_mut() {
                Some(r) => std::iter::from_fn(|| r.engine.take_latency()).collect(),
                None => continue,
            };
            for d in measured {
                let ms = d.as_secs_f64() * 1e3;
                tracing::info!("latency {ms:.1} ms: trigger to first sample at the cable output");
                let _ = app.emit("latency", ms);
            }
        }
    });
}

pub fn run() {
    tracing_subscriber::fmt().init();
    tauri::Builder::default()
        .manage(AudioState::default())
        .setup(|app| {
            let shortcuts = tauri_plugin_global_shortcut::Builder::new()
                .with_shortcuts([TEST_HOTKEY])?
                .with_handler(|app, _, event| {
                    if event.state == ShortcutState::Pressed {
                        let pressed = Instant::now();
                        app.state::<AudioState>().play_test(pressed, "hotkey");
                    }
                })
                .build();
            // Another app may own the hotkey already; the app still works by click.
            if let Err(e) = app.handle().plugin(shortcuts) {
                tracing::warn!("could not register {TEST_HOTKEY}: {e}");
            }
            spawn_latency_logger(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_devices,
            start_engine,
            set_volume,
            play_test,
            stop_all
        ])
        .run(tauri::generate_context!())
        .expect("error while running the Tauri app");
}
