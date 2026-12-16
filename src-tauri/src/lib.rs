mod hotkeys;
mod settings;

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use audio::{DeviceInfo, Engine, EngineConfig, PlayMode, Volume};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_global_shortcut::{Shortcut, ShortcutEvent, ShortcutState};

use hotkeys::{Registered, Target};
use settings::{DeviceRef, Settings};

/// Rate used to decode sounds while no engine runs (they are decoded again on start).
const FALLBACK_RATE: u32 = 48_000;

struct Sound {
    key: String,
    name: String,
    duration_ms: u64,
    data: Arc<[f32]>,
}

struct Board {
    settings: Settings,
    devices: Vec<DeviceInfo>,
    active: ActiveDevices,
    engine: Option<Engine>,
    audio_error: Option<String>,
    sounds: Vec<Sound>,
    // The previous library. Its sounds may still be stopping on the audio thread, which must
    // never be the one to free them.
    retired: Vec<Sound>,
    failed: Vec<(String, String)>,
    hotkey_errors: Vec<String>,
    loading: bool,
    mic_muted: bool,
    last_latency_ms: Option<f64>,
}

struct Shared(Mutex<Board>);

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Board> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SoundView {
    key: String,
    name: String,
    duration_ms: u64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    settings: Settings,
    devices: Vec<DeviceInfo>,
    active_devices: ActiveDevices,
    sounds: Vec<SoundView>,
    /// `(file name, reason)` for files in the sounds folder that could not be read.
    failed: Vec<(String, String)>,
    hotkey_errors: Vec<String>,
    audio_running: bool,
    audio_error: Option<String>,
    loading: bool,
    mic_muted: bool,
    last_latency_ms: Option<f64>,
    sounds_dir: String,
}

/// Device ids the engine was started with (saved choice or fallback pick).
#[derive(Serialize, Clone, Default)]
struct ActiveDevices {
    mic: Option<String>,
    cable: Option<String>,
    monitor: Option<String>,
}

#[derive(Serialize, Clone)]
struct Playing {
    key: String,
    progress: f32,
}

fn is_cable(d: &DeviceInfo) -> bool {
    d.name.to_lowercase().contains("cable")
}

/// The saved device (by id, then by name), else the first device matching a fallback rule.
fn resolve(
    saved: &Option<DeviceRef>,
    devices: &[DeviceInfo],
    input: bool,
    fallbacks: &[&dyn Fn(&DeviceInfo) -> bool],
) -> Option<String> {
    let devices: Vec<&DeviceInfo> = devices.iter().filter(|d| d.is_input == input).collect();
    let saved = saved.as_ref().and_then(|s| {
        devices
            .iter()
            .find(|d| d.id == s.id)
            .or_else(|| devices.iter().find(|d| d.name == s.name))
    });
    saved
        .or_else(|| fallbacks.iter().find_map(|f| devices.iter().find(|d| f(d))))
        .map(|d| d.id.clone())
}

impl Board {
    fn new(settings: Settings) -> Self {
        Self {
            settings,
            devices: Vec::new(),
            active: ActiveDevices::default(),
            engine: None,
            audio_error: None,
            sounds: Vec::new(),
            retired: Vec::new(),
            failed: Vec::new(),
            hotkey_errors: Vec::new(),
            loading: true,
            mic_muted: false,
            last_latency_ms: None,
        }
    }

    fn save(&self) {
        if let Err(e) = self.settings.save() {
            tracing::warn!("could not save settings: {e}");
        }
    }

    fn play(&mut self, key: &str, pressed: Instant) {
        let mode = self.settings.play_mode;
        let Some(i) = self.sounds.iter().position(|s| s.key == key) else {
            return;
        };
        if let Some(e) = self.engine.as_mut() {
            e.play(i as u32, &self.sounds[i].data, pressed, mode);
        }
    }

    fn stop_all(&mut self) {
        if let Some(e) = self.engine.as_mut() {
            e.stop_all();
        }
    }

    fn apply_volumes(&self) {
        let (Some(e), v) = (&self.engine, &self.settings.volumes) else {
            return;
        };
        e.set_volume(Volume::Mic, if self.mic_muted { 0.0 } else { v.mic });
        e.set_volume(Volume::SoundsToMic, v.sounds_to_mic);
        e.set_volume(Volume::Monitor, v.monitor);
    }

    /// (Re)starts the engine with the saved devices. Fallback picks are used but not saved, so
    /// an unplugged headset doesn't overwrite the user's choice.
    fn start_audio(&mut self) {
        self.engine = None; // release the devices before opening them again
        self.devices = audio::list_devices().unwrap_or_else(|e| {
            tracing::warn!("could not list audio devices: {e}");
            Vec::new()
        });
        let s = &self.settings;
        let mic = resolve(
            &s.mic,
            &self.devices,
            true,
            &[&|d| d.is_default && !is_cable(d), &|d| !is_cable(d)],
        );
        let cable = resolve(
            &s.cable,
            &self.devices,
            false,
            &[&|d| d.name.to_lowercase().contains("cable input")],
        );
        let monitor = resolve(&s.monitor, &self.devices, false, &[&|d| d.is_default]);
        self.active = ActiveDevices {
            mic: mic.clone(),
            cable: cable.clone(),
            monitor: monitor.clone(),
        };
        let (Some(mic), Some(cable), Some(monitor)) = (mic, cable, monitor) else {
            self.audio_error = Some(
                "Choose a microphone, the virtual cable and your headset in Settings. \
                 If there is no \"CABLE Input\", VB-Cable is not installed."
                    .into(),
            );
            return;
        };
        match Engine::start(EngineConfig {
            mic,
            cable,
            monitor,
        }) {
            Ok(e) => {
                tracing::info!("audio engine running at {} Hz", e.rate());
                self.engine = Some(e);
                self.audio_error = None;
                self.apply_volumes();
            }
            Err(e) => self.audio_error = Some(format!("Audio could not start: {e}")),
        }
    }

    fn snapshot(&self) -> Snapshot {
        Snapshot {
            settings: self.settings.clone(),
            devices: self.devices.clone(),
            active_devices: self.active.clone(),
            sounds: self
                .sounds
                .iter()
                .map(|s| SoundView {
                    key: s.key.clone(),
                    name: s.name.clone(),
                    duration_ms: s.duration_ms,
                })
                .collect(),
            failed: self.failed.clone(),
            hotkey_errors: self.hotkey_errors.clone(),
            audio_running: self.engine.is_some(),
            audio_error: self.audio_error.clone(),
            loading: self.loading,
            mic_muted: self.mic_muted,
            last_latency_ms: self.last_latency_ms,
            sounds_dir: settings::sounds_dir().display().to_string(),
        }
    }

    fn describe(&self, t: &Target) -> String {
        match t {
            Target::Sound(key) => self
                .sounds
                .iter()
                .find(|s| &s.key == key)
                .map_or_else(|| key.clone(), |s| format!("\"{}\"", s.name)),
            Target::StopAll => "Stop all".into(),
            Target::MuteMic => "Mute mic".into(),
        }
    }
}

/// Decodes the sounds folder at the engine's rate. Decoding runs without the lock.
fn reload_sounds(app: &AppHandle) {
    let shared = app.state::<Shared>();
    let rate = {
        let mut b = shared.lock();
        b.loading = true;
        b.engine.as_ref().map_or(FALLBACK_RATE, Engine::rate)
    };
    let dir = settings::sounds_dir();
    let loaded = std::fs::create_dir_all(&dir)
        .map_err(audio::Error::from)
        .and_then(|_| audio::load_folder(&dir, rate));
    let mut b = shared.lock();
    b.stop_all();
    let (sounds, failed) = match loaded {
        Ok(f) => (
            f.sounds
                .into_iter()
                .map(|s| Sound {
                    duration_ms: s.data.len() as u64 * 1000 / u64::from(rate),
                    key: s.key,
                    name: s.name,
                    data: s.data,
                })
                .collect(),
            f.failed,
        ),
        Err(e) => (Vec::new(), vec![(dir.display().to_string(), e.to_string())]),
    };
    b.retired = std::mem::replace(&mut b.sounds, sounds);
    b.failed = failed;
    b.loading = false;
}

/// How many hotkey dialogs are recording. Registrations change only under this lock, and
/// each change applies the state for the current count, so calls that arrive out of order
/// (async commands, React mounting twice) still end in the right state.
#[derive(Default)]
struct HotkeyGate(Mutex<u32>);

impl HotkeyGate {
    fn lock(&self) -> MutexGuard<'_, u32> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn apply_hotkeys(app: &AppHandle) {
    let gate = app.state::<HotkeyGate>();
    let recording = *gate.lock() > 0;
    sync_hotkeys(app, recording);
}

/// Call with the gate held.
fn sync_hotkeys(app: &AppHandle, recording: bool) {
    if recording {
        return hotkeys::suspend(app);
    }
    let bindings = hotkeys::bindings(&app.state::<Shared>().lock().settings);
    let failed = hotkeys::apply(app, bindings);
    for combo in &failed {
        tracing::warn!("could not register hotkey {combo}");
    }
    app.state::<Shared>().lock().hotkey_errors = failed;
}

fn emit_snapshot(app: &AppHandle) {
    let snap = app.state::<Shared>().lock().snapshot();
    let _ = app.emit("snapshot", snap);
}

fn on_hotkey(app: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
    if event.state != ShortcutState::Pressed {
        return;
    }
    let pressed = Instant::now();
    let Some(target) = app.state::<Registered>().get(shortcut.id()) else {
        return;
    };
    let shared = app.state::<Shared>();
    let mut b = shared.lock();
    match target {
        Target::Sound(key) => b.play(&key, pressed),
        Target::StopAll => b.stop_all(),
        Target::MuteMic => {
            b.mic_muted = !b.mic_muted;
            b.apply_volumes();
            drop(b);
            emit_snapshot(app);
        }
    }
}

/// Sends what is playing (for the progress on the pads) and logs every measured latency.
fn spawn_status_loop(app: AppHandle) {
    std::thread::spawn(move || {
        let mut was_playing = false;
        loop {
            std::thread::sleep(Duration::from_millis(33));
            let (latencies, playing) = {
                let shared = app.state::<Shared>();
                let mut guard = shared.lock();
                let b = &mut *guard;
                let Some(e) = b.engine.as_mut() else {
                    continue;
                };
                let latencies: Vec<f64> = std::iter::from_fn(|| e.take_latency())
                    .map(|d| d.as_secs_f64() * 1e3)
                    .collect();
                if let Some(&last) = latencies.last() {
                    b.last_latency_ms = Some(last);
                }
                let playing: Vec<Playing> = e
                    .playing()
                    .into_iter()
                    .filter_map(|(id, progress)| {
                        b.sounds.get(id as usize).map(|s| Playing {
                            key: s.key.clone(),
                            progress,
                        })
                    })
                    .collect();
                (latencies, playing)
            };
            for ms in latencies {
                tracing::info!("latency {ms:.1} ms: trigger to first sample at the cable output");
                let _ = app.emit("latency", ms);
            }
            if !playing.is_empty() || was_playing {
                let _ = app.emit("playing", &playing);
            }
            was_playing = !playing.is_empty();
        }
    });
}

#[tauri::command]
fn snapshot(shared: State<Shared>) -> Snapshot {
    shared.lock().snapshot()
}

#[tauri::command]
fn refresh_devices(shared: State<Shared>) -> Snapshot {
    let mut b = shared.lock();
    if let Ok(devices) = audio::list_devices() {
        b.devices = devices;
    }
    b.snapshot()
}

#[tauri::command]
async fn set_devices(app: AppHandle, mic: String, cable: String, monitor: String) -> Snapshot {
    {
        let shared = app.state::<Shared>();
        let mut b = shared.lock();
        let pick = |id: &str| {
            b.devices.iter().find(|d| d.id == id).map(|d| DeviceRef {
                id: d.id.clone(),
                name: d.name.clone(),
            })
        };
        let (mic, cable, monitor) = (pick(&mic), pick(&cable), pick(&monitor));
        b.settings.mic = mic;
        b.settings.cable = cable;
        b.settings.monitor = monitor;
        b.save();
        b.start_audio();
    }
    reload_sounds(&app);
    app.state::<Shared>().lock().snapshot()
}

#[tauri::command]
fn set_volume(shared: State<Shared>, which: Volume, value: f32) {
    let mut b = shared.lock();
    let value = value.clamp(0.0, audio::MAX_VOLUME);
    let v = &mut b.settings.volumes;
    match which {
        Volume::Mic => v.mic = value,
        Volume::SoundsToMic => v.sounds_to_mic = value,
        Volume::Monitor => v.monitor = value,
    }
    b.apply_volumes();
    b.save();
}

#[tauri::command]
fn set_play_mode(shared: State<Shared>, mode: PlayMode) -> Snapshot {
    let mut b = shared.lock();
    b.settings.play_mode = mode;
    b.save();
    b.snapshot()
}

#[tauri::command]
fn play(shared: State<Shared>, key: String) {
    shared.lock().play(&key, Instant::now());
}

#[tauri::command]
fn preview(shared: State<Shared>, key: String) {
    let mut guard = shared.lock();
    let b = &mut *guard;
    if let (Some(e), Some(i)) = (
        b.engine.as_mut(),
        b.sounds.iter().position(|s| s.key == key),
    ) {
        e.preview(i as u32, &b.sounds[i].data);
    }
}

#[tauri::command]
fn stop_all(shared: State<Shared>) {
    shared.lock().stop_all();
}

#[tauri::command]
fn toggle_favorite(shared: State<Shared>, key: String) -> Snapshot {
    let mut b = shared.lock();
    if !b.settings.favorites.remove(&key) {
        b.settings.favorites.insert(key);
    }
    b.save();
    b.snapshot()
}

#[tauri::command]
fn toggle_mic_mute(shared: State<Shared>) -> Snapshot {
    let mut b = shared.lock();
    b.mic_muted = !b.mic_muted;
    b.apply_volumes();
    b.snapshot()
}

/// Turns hotkeys off while the UI records a new combo, so the keys reach the window.
#[tauri::command]
async fn suspend_hotkeys(app: AppHandle, suspended: bool) {
    let gate = app.state::<HotkeyGate>();
    let mut recording = gate.lock();
    *recording = if suspended {
        *recording + 1
    } else {
        recording.saturating_sub(1)
    };
    sync_hotkeys(&app, *recording > 0);
}

/// Binds `combo` to `target` (None removes the binding), after checking the app's own
/// bindings and other programs. Hotkeys are active again afterwards unless a dialog is recording.
#[tauri::command]
async fn set_hotkey(
    app: AppHandle,
    target: Target,
    combo: Option<String>,
) -> Result<Snapshot, String> {
    let shared = app.state::<Shared>();
    let gate = app.state::<HotkeyGate>();
    let recording = gate.lock();
    let checked = match &combo {
        None => Ok(()),
        Some(c) => {
            let unique = {
                let b = shared.lock();
                hotkeys::check_unique(&hotkeys::bindings(&b.settings), &target, c, |t| {
                    b.describe(t)
                })
            };
            hotkeys::suspend(&app);
            unique.and_then(|s| hotkeys::check_free(&app, s))
        }
    };
    if checked.is_ok() {
        let mut b = shared.lock();
        hotkeys::set_binding(&mut b.settings, &target, combo);
        b.save();
    }
    sync_hotkeys(&app, *recording > 0);
    drop(recording);
    checked.map(|()| shared.lock().snapshot())
}

#[tauri::command]
async fn reload(app: AppHandle) -> Snapshot {
    reload_sounds(&app);
    app.state::<Shared>().lock().snapshot()
}

#[tauri::command]
fn open_sounds_folder() -> Result<(), String> {
    let dir = settings::sounds_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::process::Command::new("explorer")
        .arg(&dir)
        .spawn()
        .map(drop)
        .map_err(|e| e.to_string())
}

pub fn run() {
    tracing_subscriber::fmt().init();
    tauri::Builder::default()
        .manage(Shared(Mutex::new(Board::new(Settings::load()))))
        .manage(Registered::default())
        .manage(HotkeyGate::default())
        .setup(|app| {
            let shortcuts = tauri_plugin_global_shortcut::Builder::new()
                .with_handler(on_hotkey)
                .build();
            app.handle().plugin(shortcuts)?;
            let handle = app.handle().clone();
            // Start audio, load sounds and register hotkeys off the main thread; the window
            // shows "loading" until the "snapshot" event arrives.
            std::thread::spawn(move || {
                handle.state::<Shared>().lock().start_audio();
                reload_sounds(&handle);
                apply_hotkeys(&handle);
                emit_snapshot(&handle);
            });
            spawn_status_loop(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            snapshot,
            refresh_devices,
            set_devices,
            set_volume,
            set_play_mode,
            play,
            preview,
            stop_all,
            toggle_favorite,
            toggle_mic_mute,
            suspend_hotkeys,
            set_hotkey,
            reload,
            open_sounds_folder
        ])
        .run(tauri::generate_context!())
        .expect("error while running the Tauri app");
}
