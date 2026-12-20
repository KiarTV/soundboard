mod hotkeys;
mod library;
mod ptt;
mod settings;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use audio::{DeviceInfo, Engine, EngineConfig, PlayMode, Volume};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_global_shortcut::{Shortcut, ShortcutEvent, ShortcutState};

use hotkeys::{Registered, Target};
use library::{LibrarySound, Remote};
use ptt::PushToTalk;
use settings::{DeviceRef, Settings};

/// Rate used to decode sounds while no engine runs (they are decoded again on start).
const FALLBACK_RATE: u32 = 48_000;
/// Decode limits: library files are 15 s at most, so anything longer is a bad file; the
/// user's own files may be long, to trim before sharing.
const LIBRARY_MAX_SECS: u64 = 20;
const LOCAL_MAX_SECS: u64 = 300;
/// Most bars the trim view's waveform gets; shorter sounds get one bar per 2 ms (for zooming).
const WAVEFORM_MAX_BARS: usize = 20_000;

struct Sound {
    /// Engine voice id; stays the same while the sound is in the library.
    id: u32,
    key: String,
    name: String,
    /// A file in the user's own sounds folder, not from the shared library.
    local: bool,
    /// Length of `clip`.
    duration_ms: u64,
    /// The whole decoded sound, for the trim view.
    data: Arc<[f32]>,
    /// The part that plays: the user's trim of `data`, or `data` itself.
    clip: Arc<[f32]>,
    /// `[start_ms, end_ms]` of `clip` when trimmed.
    trim: Option<[u64; 2]>,
}

struct Board {
    settings: Settings,
    devices: Vec<DeviceInfo>,
    active: ActiveDevices,
    engine: Option<Engine>,
    audio_error: Option<String>,
    /// The library list the UI sent last (empty when signed out); files are in the cache.
    library: Vec<LibrarySound>,
    sounds: Vec<Sound>,
    /// Sample rate `sounds` were decoded at.
    decoded_rate: u32,
    next_id: u32,
    // The previous library. Its sounds may still be stopping on the audio thread, which must
    // never be the one to free them.
    retired: Vec<Sound>,
    /// Trimmed previews; each is kept until the audio thread holds no copy of it.
    previews: Vec<Arc<[f32]>>,
    failed: Vec<(String, String)>,
    hotkey_errors: Vec<String>,
    loading: bool,
    mic_muted: bool,
    last_latency_ms: Option<f64>,
    ptt: PushToTalk,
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
    local: bool,
    /// Length of the part that plays.
    duration_ms: u64,
    trim: Option<[u64; 2]>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    settings: Settings,
    devices: Vec<DeviceInfo>,
    active_devices: ActiveDevices,
    sounds: Vec<SoundView>,
    /// `(sound name, reason)` for sounds that could not be downloaded or read.
    failed: Vec<(String, String)>,
    hotkey_errors: Vec<String>,
    audio_running: bool,
    audio_error: Option<String>,
    loading: bool,
    mic_muted: bool,
    last_latency_ms: Option<f64>,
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
        let mut ptt = PushToTalk::default();
        if let Err(e) = ptt.set(settings.push_to_talk_key.as_deref()) {
            tracing::warn!("{e}");
        }
        Self {
            settings,
            devices: Vec::new(),
            active: ActiveDevices::default(),
            engine: None,
            audio_error: None,
            library: Vec::new(),
            sounds: Vec::new(),
            decoded_rate: 0,
            next_id: 0,
            retired: Vec::new(),
            previews: Vec::new(),
            failed: Vec::new(),
            hotkey_errors: Vec::new(),
            loading: true,
            mic_muted: false,
            last_latency_ms: None,
            ptt,
        }
    }

    fn save(&self) {
        if let Err(e) = self.settings.save() {
            tracing::warn!("could not save settings: {e}");
        }
    }

    fn play(&mut self, key: &str, pressed: Instant) {
        let mode = self.settings.play_mode;
        let Some(s) = self.sounds.iter().find(|s| s.key == key) else {
            return;
        };
        if let Some(e) = self.engine.as_mut() {
            self.ptt.press();
            e.play(s.id, &s.clip, pressed, mode);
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
                 If there is no \"CABLE Input\", install VB-Cable, restart the PC and open \
                 the app again."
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
                    local: s.local,
                    duration_ms: s.duration_ms,
                    trim: s.trim,
                })
                .collect(),
            failed: self.failed.clone(),
            hotkey_errors: self.hotkey_errors.clone(),
            audio_running: self.engine.is_some(),
            audio_error: self.audio_error.clone(),
            loading: self.loading,
            mic_muted: self.mic_muted,
            last_latency_ms: self.last_latency_ms,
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

/// A sound file to load: from the library cache (keyed by row id) or the user's own folder
/// (keyed by file name).
struct Item {
    key: String,
    name: String,
    path: PathBuf,
    local: bool,
    /// The account's trim (library sounds; local ones keep theirs in settings).
    trim: Option<[u64; 2]>,
}

fn items(library: &[LibrarySound]) -> Vec<Item> {
    let mut items: Vec<Item> = library
        .iter()
        .map(|s| Item {
            key: s.id.clone(),
            name: s.name.clone(),
            path: library::cache_file(s),
            local: false,
            trim: s.trim,
        })
        .collect();
    let own = std::fs::read_dir(settings::sounds_dir())
        .into_iter()
        .flatten();
    for path in own.flatten().map(|e| e.path()) {
        if let (Some(_), Some(key), Some(name)) = (
            library::audio_ext(&path),
            path.file_name(),
            path.file_stem(),
        ) {
            items.push(Item {
                key: key.to_string_lossy().into_owned(),
                name: name.to_string_lossy().into_owned(),
                local: true,
                trim: None,
                path,
            });
        }
    }
    items
}

/// Levels a freshly made sound or part to the loudness every sound plays at (ADR 0004). A
/// shared Arc is a whole sound that is already levelled and stays as it is.
fn normalize(mut data: Arc<[f32]>, rate: u32) -> Arc<[f32]> {
    if let Some(samples) = Arc::get_mut(&mut data) {
        audio::level(samples, rate);
    }
    data
}

/// Decodes the library cache and the user's own folder at the engine's rate, reusing sounds
/// already decoded at that rate. Decoding runs without the lock.
fn reload_sounds(app: &AppHandle, mut failed: Vec<(String, String)>) {
    let shared = app.state::<Shared>();
    let (rate, library, mut kept) = {
        let mut b = shared.lock();
        b.loading = true;
        let rate = b.engine.as_ref().map_or(FALLBACK_RATE, Engine::rate);
        let kept: Vec<(String, u32, Arc<[f32]>)> = if b.decoded_rate == rate {
            b.sounds
                .iter()
                .map(|s| (s.key.clone(), s.id, s.data.clone()))
                .collect()
        } else {
            Vec::new()
        };
        (rate, b.library.clone(), kept)
    };
    let mut decoded = Vec::new();
    let items = items(&library);
    for item in &items {
        if let Some(i) = kept.iter().position(|(key, ..)| *key == item.key) {
            let (_, id, data) = kept.swap_remove(i);
            decoded.push((item, Some(id), data));
            continue;
        }
        if !item.path.exists() {
            continue; // download failed; already in `failed`
        }
        let max_secs = if item.local {
            LOCAL_MAX_SECS
        } else {
            LIBRARY_MAX_SECS
        };
        match std::fs::read(&item.path)
            .map_err(audio::Error::from)
            .and_then(|b| audio::decode(b, rate, max_secs))
            .map(|d| normalize(d, rate))
        {
            Ok(data) => decoded.push((item, None, data)),
            Err(e) => failed.push((item.name.clone(), e.to_string())),
        }
    }
    let mut b = shared.lock();
    let removed = b
        .sounds
        .iter()
        .any(|s| !decoded.iter().any(|(_, id, _)| *id == Some(s.id)));
    if removed {
        // Voices of removed sounds must stop before `retired` lets go of their data.
        b.stop_all();
    }
    let mut sounds: Vec<Sound> = decoded
        .into_iter()
        .map(|(item, id, data)| {
            let trim = if item.local {
                b.settings.trims.get(&item.key).copied()
            } else {
                item.trim
            };
            let clip = trimmed(&data, rate, trim.as_ref());
            Sound {
                id: id.unwrap_or_else(|| {
                    b.next_id += 1;
                    b.next_id
                }),
                key: item.key.clone(),
                name: item.name.clone(),
                local: item.local,
                duration_ms: ms_of(clip.len(), rate),
                trim: trim.filter(|_| clip.len() < data.len()),
                data,
                clip,
            }
        })
        .collect();
    sounds.sort_by_key(|s| s.name.to_lowercase());
    b.retired = std::mem::replace(&mut b.sounds, sounds);
    b.decoded_rate = rate;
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

/// Sends what is playing (for the progress on the pads) and the levels (for the meters), and
/// logs every measured latency.
fn spawn_status_loop(app: AppHandle) {
    std::thread::spawn(move || {
        let mut was_playing = false;
        loop {
            std::thread::sleep(Duration::from_millis(33));
            let (latencies, playing, levels) = {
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
                        b.sounds.iter().find(|s| s.id == id).map(|s| Playing {
                            key: s.key.clone(),
                            progress,
                        })
                    })
                    .collect();
                b.ptt.tick(!playing.is_empty(), Instant::now());
                (latencies, playing, e.take_levels())
            };
            for ms in latencies {
                tracing::info!("latency {ms:.1} ms: trigger to first sample at the cable output");
                let _ = app.emit("latency", ms);
            }
            if !playing.is_empty() || was_playing {
                let _ = app.emit("playing", &playing);
            }
            was_playing = !playing.is_empty();
            // Every tick, silence too: the meters decay and drop their peak hold on these.
            let _ = app.emit("levels", levels);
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
    reload_sounds(&app, Vec::new());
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
    if let (Some(e), Some(s)) = (b.engine.as_mut(), b.sounds.iter().find(|s| s.key == key)) {
        e.preview(s.id, &s.clip);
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

/// Sets the key held while sounds play (None: off).
#[tauri::command]
fn set_push_to_talk(shared: State<Shared>, code: Option<String>) -> Result<Snapshot, String> {
    let mut b = shared.lock();
    b.ptt.set(code.as_deref())?;
    b.settings.push_to_talk_key = code;
    b.save();
    Ok(b.snapshot())
}

/// Takes the library list from the UI, downloads what is missing and loads it. Signed out,
/// the UI sends no remote and an empty list, which leaves only the user's own sounds.
#[tauri::command]
async fn sync_library(
    app: AppHandle,
    remote: Option<Remote>,
    sounds: Vec<LibrarySound>,
) -> Snapshot {
    let failed = match &remote {
        Some(r) => library::fetch_missing(r, &sounds).await,
        None => Vec::new(),
    };
    app.state::<Shared>().lock().library = sounds;
    reload_sounds(&app, failed);
    app.state::<Shared>().lock().snapshot()
}

/// Copies dropped files into the user's own sounds folder; works without an account.
/// Returns `(file name, reason)` for the files that were refused.
#[tauri::command]
async fn add_sounds(app: AppHandle, paths: Vec<String>) -> Vec<(String, String)> {
    let dir = settings::sounds_dir();
    let mut failed = Vec::new();
    for path in paths {
        let file = Path::new(&path);
        let name = file
            .file_name()
            .map_or(path.clone(), |n| n.to_string_lossy().into_owned());
        let target = dir.join(&name);
        let ext = file
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        let result = if CONVERTED.contains(&ext.as_str()) {
            import_converted(file, &dir).map(drop)
        } else if library::audio_ext(file).is_none() {
            Err("Only audio files (MP3, WAV, OGG, FLAC, M4A) and videos (MP4, MKV, WEBM, MOV) work.".to_string())
        } else if target.exists() {
            Err("A sound with this file name is already on the board.".into())
        } else {
            std::fs::create_dir_all(&dir)
                .and_then(|()| std::fs::copy(file, &target))
                .map(drop)
                .map_err(|e| e.to_string())
        };
        if let Err(e) = result {
            failed.push((name, e));
        }
    }
    reload_sounds(&app, Vec::new());
    emit_snapshot(&app);
    failed
}

/// Files whose sound is kept as a WAV: videos, and audio formats the board doesn't store.
const CONVERTED: [&str; 6] = ["mp4", "m4a", "m4v", "mov", "mkv", "webm"];

/// Saves the sound of a video (or M4A) as one of the user's own sounds; returns its key.
fn import_converted(file: &Path, dir: &Path) -> Result<String, String> {
    let bytes = std::fs::read(file).map_err(|e| e.to_string())?;
    let samples = audio::decode(bytes, FALLBACK_RATE, LOCAL_MAX_SECS).map_err(|e| match e {
        audio::Error::TooLong(_) => {
            "Longer than 5 minutes: play it and use Record to take the part you want.".to_string()
        }
        e => e.to_string(),
    })?;
    let name = file
        .file_stem()
        .map(|n| n.to_string_lossy())
        .unwrap_or_default();
    save_wav(dir, &name, &samples, FALLBACK_RATE)
}

/// Writes `samples` as a new WAV sound in `dir` under a free name; returns its key.
fn save_wav(dir: &Path, name: &str, samples: &[f32], rate: u32) -> Result<String, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let file = free_file_name(dir, name, "wav");
    std::fs::write(dir.join(&file), audio::wav_bytes(samples, rate)).map_err(|e| e.to_string())?;
    Ok(file)
}

/// The recording that runs, if any (what an output device plays, see `audio::Recorder`).
#[derive(Default)]
struct Recording(Mutex<Option<audio::Recorder>>);

impl Recording {
    fn lock(&self) -> MutexGuard<'_, Option<audio::Recorder>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Starts recording what plays on the output device `device` (replacing a running recording).
#[tauri::command]
async fn start_recording(rec: State<'_, Recording>, device: String) -> Result<(), String> {
    rec.lock().take();
    let started = audio::Recorder::start(&device, LOCAL_MAX_SECS).map_err(|e| e.to_string())?;
    *rec.lock() = Some(started);
    Ok(())
}

/// Peak level of what is being recorded right now, 0..1.
#[tauri::command]
fn recording_level(rec: State<Recording>) -> f32 {
    rec.lock().as_ref().map_or(0.0, audio::Recorder::level)
}

/// Stops recording. With `keep`, saves it as one of the user's own sounds and returns its key.
#[tauri::command]
async fn stop_recording(app: AppHandle, keep: bool) -> Result<Option<(String, Snapshot)>, String> {
    let Some(rec) = app.state::<Recording>().lock().take() else {
        return Ok(None);
    };
    if !keep {
        return Ok(None);
    }
    let rate = rec.rate();
    let samples = rec.finish();
    if samples.is_empty() {
        return Err("Nothing played on this device. Play the sound there, or pick the device your browser plays on.".into());
    }
    let key = save_wav(&settings::sounds_dir(), "Recording", &samples, rate)?;
    reload_sounds(&app, Vec::new());
    let snapshot = app.state::<Shared>().lock().snapshot();
    Ok(Some((key, snapshot)))
}

/// The file behind one of the user's own sounds. The key must be a loaded local sound, so the
/// UI can't name any other file.
fn local_file(app: &AppHandle, key: &str) -> Result<PathBuf, String> {
    let shared = app.state::<Shared>();
    let known = shared.lock().sounds.iter().any(|s| s.local && s.key == key);
    if !known {
        return Err("This is not one of your own sounds.".into());
    }
    Ok(settings::sounds_dir().join(key))
}

#[tauri::command]
async fn delete_local_sound(app: AppHandle, key: String) -> Result<Snapshot, String> {
    std::fs::remove_file(local_file(&app, &key)?).map_err(|e| e.to_string())?;
    reload_sounds(&app, Vec::new());
    Ok(app.state::<Shared>().lock().snapshot())
}

/// Opens VB-Cable's download page in the browser (the virtual mic, ADR 0002).
#[tauri::command]
fn open_vb_cable() -> Result<(), String> {
    std::process::Command::new("explorer")
        .arg("https://vb-audio.com/Cable/")
        .spawn()
        .map(drop)
        .map_err(|e| e.to_string())
}

fn ms_of(samples: usize, rate: u32) -> u64 {
    samples as u64 * 1000 / u64::from(rate)
}

/// Samples of `start_ms..end_ms` in a sound of `len` samples at `rate`.
fn clip_range(
    len: usize,
    rate: u32,
    start_ms: u64,
    end_ms: u64,
) -> Result<std::ops::Range<usize>, String> {
    let at = |ms: u64| usize::try_from(ms * u64::from(rate) / 1000).map_or(len, |s| s.min(len));
    let range = at(start_ms)..at(end_ms);
    if range.is_empty() {
        return Err("Pick a part of the sound.".into());
    }
    Ok(range)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Waveform {
    duration_ms: u64,
    /// Peak of each bar, 0..=1.
    peaks: Vec<f32>,
}

/// The part of `data` that plays: the user's trim, levelled on its own, or all of it.
fn trimmed(data: &Arc<[f32]>, rate: u32, trim: Option<&[u64; 2]>) -> Arc<[f32]> {
    match trim.and_then(|&[start, end]| clip_range(data.len(), rate, start, end).ok()) {
        Some(r) if r.len() < data.len() => normalize(data[r].into(), rate),
        _ => data.clone(),
    }
}

/// Sets the part of a sound that plays; picking the whole sound removes the trim. Library
/// sounds: the UI saves the trim to the account first, this applies it right away.
#[tauri::command]
fn set_trim(
    shared: State<Shared>,
    key: String,
    start_ms: u64,
    end_ms: u64,
) -> Result<Snapshot, String> {
    let mut guard = shared.lock();
    let b = &mut *guard;
    let rate = b.decoded_rate;
    let s = b
        .sounds
        .iter_mut()
        .find(|s| s.key == key)
        .ok_or("The sound is gone.")?;
    clip_range(s.data.len(), rate, start_ms, end_ms)?;
    let trim = (start_ms > 0 || end_ms < ms_of(s.data.len(), rate)).then_some([start_ms, end_ms]);
    if s.local {
        match trim {
            Some(t) => b.settings.trims.insert(key, t),
            None => b.settings.trims.remove(&key),
        };
    } else if let Some(l) = b.library.iter_mut().find(|l| l.id == key) {
        l.trim = trim;
    }
    let clip = trimmed(&s.data, rate, trim.as_ref());
    s.duration_ms = ms_of(clip.len(), rate);
    s.trim = trim;
    // The audio thread may still be playing the old part; `previews` keeps it until it's done.
    b.previews.retain(|c| Arc::strong_count(c) > 1);
    b.previews.push(std::mem::replace(&mut s.clip, clip));
    b.save();
    Ok(b.snapshot())
}

/// The shape of a loaded sound, for the trim view.
#[tauri::command]
fn sound_waveform(shared: State<Shared>, key: String) -> Result<Waveform, String> {
    let b = shared.lock();
    let s = b
        .sounds
        .iter()
        .find(|s| s.key == key)
        .ok_or("The sound is gone.")?;
    let bar = (b.decoded_rate as usize / 500)
        .max(s.data.len().div_ceil(WAVEFORM_MAX_BARS))
        .max(1);
    let peaks = s
        .data
        .chunks(bar)
        .map(|c| c.iter().fold(0.0f32, |m, x| m.max(x.abs())).min(1.0))
        .collect();
    Ok(Waveform {
        duration_ms: ms_of(s.data.len(), b.decoded_rate),
        peaks,
    })
}

/// Plays `start_ms..end_ms` of a sound on the headset only.
#[tauri::command]
fn preview_range(
    shared: State<Shared>,
    key: String,
    start_ms: u64,
    end_ms: u64,
) -> Result<(), String> {
    let mut guard = shared.lock();
    let b = &mut *guard;
    let s = b
        .sounds
        .iter()
        .find(|s| s.key == key)
        .ok_or("The sound is gone.")?;
    // Levelled like the trim it previews, so it sounds the way it will play.
    let clip = normalize(
        s.data[clip_range(s.data.len(), b.decoded_rate, start_ms, end_ms)?].into(),
        b.decoded_rate,
    );
    // Only ours left means the audio thread is done with it, so dropping it here is safe.
    b.previews.retain(|c| Arc::strong_count(c) > 1);
    if let Some(e) = b.engine.as_mut() {
        e.preview(s.id, &clip);
    }
    b.previews.push(clip);
    Ok(())
}

/// The file behind a loaded sound and whether it is the user's own (not the library cache).
fn source_file(app: &AppHandle, key: &str) -> Result<(PathBuf, bool), String> {
    let shared = app.state::<Shared>();
    let b = shared.lock();
    let s = b
        .sounds
        .iter()
        .find(|s| s.key == key)
        .ok_or("The sound is gone.")?;
    if s.local {
        return Ok((settings::sounds_dir().join(key), true));
    }
    let entry = b
        .library
        .iter()
        .find(|l| l.id == key)
        .ok_or("The sound is gone.")?;
    Ok((library::cache_file(entry), false))
}

/// Shares `start_ms..end_ms` of a sound as `name`: measures its loudness, encodes it as Opus
/// and uploads it. One of the user's own files then leaves this PC (hotkey and favorite move
/// with it); a library sound stays as it is and the upload is a new copy. Returns the new
/// library sound, already on the board.
#[tauri::command]
async fn share_sound(
    app: AppHandle,
    remote: Remote,
    user_id: String,
    key: String,
    name: String,
    start_ms: u64,
    end_ms: u64,
) -> Result<(LibrarySound, Snapshot), String> {
    if end_ms.saturating_sub(start_ms) > library::MAX_MS {
        return Err("The part to share can be 15 s at most.".into());
    }
    let (file, local) = source_file(&app, &key)?;
    let bytes = std::fs::read(&file).map_err(|e| e.to_string())?;
    let rate = audio::OPUS_RATE;
    let samples = audio::decode(bytes, rate, LOCAL_MAX_SECS).map_err(|e| e.to_string())?;
    let clip = &samples[clip_range(samples.len(), rate, start_ms, end_ms)?];
    let gain_db = audio::loudness_gain_db(clip, rate);
    let ogg = audio::encode_ogg_opus(clip).map_err(|e| e.to_string())?;
    let duration_ms = ms_of(clip.len(), rate);
    let sound = library::upload(&remote, &user_id, &name, ogg, duration_ms, gain_db).await?;
    {
        // Listed now (`upload` cached the file), the sound stays on the board instead of
        // dropping off until the next sync brings it back.
        let shared = app.state::<Shared>();
        let mut b = shared.lock();
        if !b.library.iter().any(|l| l.id == sound.id) {
            b.library.push(sound.clone());
        }
    }
    if local {
        std::fs::remove_file(&file).map_err(|e| e.to_string())?;
        // The uploaded sound is already the trimmed part.
        app.state::<Shared>().lock().settings.trims.remove(&key);
        move_key(&app, &key, &sound.id);
    }
    reload_sounds(&app, Vec::new());
    let snapshot = app.state::<Shared>().lock().snapshot();
    Ok((sound, snapshot))
}

/// Takes one of the user's shared sounds back as a file of their own on this PC; the UI then
/// deletes the shared one. Hotkey, favorite and trim move with it. Returns its new key.
#[tauri::command]
fn unshare_sound(app: AppHandle, key: String) -> Result<(String, Snapshot), String> {
    let entry = app
        .state::<Shared>()
        .lock()
        .library
        .iter()
        .find(|l| l.id == key)
        .cloned()
        .ok_or("The sound is gone.")?;
    let cached = library::cache_file(&entry);
    let ext = cached.extension().and_then(|e| e.to_str()).unwrap_or("ogg");
    let dir = settings::sounds_dir();
    let local = free_file_name(&dir, &entry.name, ext);
    std::fs::create_dir_all(&dir)
        .and_then(|()| std::fs::copy(&cached, dir.join(&local)))
        .map_err(|e| e.to_string())?;
    {
        let shared = app.state::<Shared>();
        let mut b = shared.lock();
        b.library.retain(|l| l.id != key);
        // The account's trim becomes the file's; `move_key` carries it to the new key.
        if let Some(trim) = entry.trim {
            b.settings.trims.insert(key.clone(), trim);
        }
    }
    move_key(&app, &key, &local);
    reload_sounds(&app, Vec::new());
    let snapshot = app.state::<Shared>().lock().snapshot();
    Ok((local, snapshot))
}

/// A free file name in `dir` for a sound called `name`: characters Windows refuses dropped,
/// " 2", " 3"… added while the name is taken.
fn free_file_name(dir: &Path, name: &str, ext: &str) -> String {
    let clean: String = name
        .chars()
        .filter(|c| !c.is_control() && !r#"<>:"/\|?*"#.contains(*c))
        .collect();
    let base = match clean
        .trim()
        .trim_end_matches(|c: char| c == '.' || c.is_whitespace())
    {
        "" => "Sound",
        b => b,
    };
    let mut file = format!("{base}.{ext}");
    let mut n = 2;
    while dir.join(&file).exists() {
        file = format!("{base} {n}.{ext}");
        n += 1;
    }
    file
}

/// Moves a sound's hotkey, favorite and trim to its new key.
fn move_key(app: &AppHandle, from: &str, to: &str) {
    {
        let shared = app.state::<Shared>();
        let mut b = shared.lock();
        let s = &mut b.settings;
        if let Some(combo) = s.hotkeys.remove(from) {
            s.hotkeys.insert(to.to_string(), combo);
        }
        if s.favorites.remove(from) {
            s.favorites.insert(to.to_string());
        }
        if let Some(trim) = s.trims.remove(from) {
            s.trims.insert(to.to_string(), trim);
        }
        b.save();
    }
    apply_hotkeys(app);
}

/// File name for a local sound called `name`, or why it can't be one.
fn local_file_name(name: &str, ext: &str) -> Result<String, String> {
    let name = name.trim();
    let bad = name.is_empty()
        || name.chars().count() > 100
        || name.ends_with('.')
        || name
            .chars()
            .any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c));
    if bad {
        return Err(r#"Names can't be empty or contain < > : " / \ | ? *"#.into());
    }
    Ok(format!("{name}.{ext}"))
}

/// Renames one of the user's own sounds (its file); hotkey and favorite stay with it.
#[tauri::command]
async fn rename_local_sound(app: AppHandle, key: String, name: String) -> Result<Snapshot, String> {
    let file = local_file(&app, &key)?;
    let ext = library::audio_ext(&file).unwrap_or_default();
    let new_key = local_file_name(&name, &ext)?;
    let target = settings::sounds_dir().join(&new_key);
    // Windows file names ignore case, so a case-only rename finds "itself" here.
    if !new_key.eq_ignore_ascii_case(&key) && target.exists() {
        return Err("Another sound already has this name.".into());
    }
    std::fs::rename(&file, &target).map_err(|e| e.to_string())?;
    move_key(&app, &key, &new_key);
    reload_sounds(&app, Vec::new());
    Ok(app.state::<Shared>().lock().snapshot())
}

pub fn run() {
    tracing_subscriber::fmt().init();
    tauri::Builder::default()
        // A second launch focuses the running window instead of fighting it for the devices.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .manage(Shared(Mutex::new(Board::new(Settings::load()))))
        .manage(Registered::default())
        .manage(HotkeyGate::default())
        .manage(Recording::default())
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
                reload_sounds(&handle, Vec::new());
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
            set_trim,
            set_play_mode,
            play,
            preview,
            stop_all,
            toggle_favorite,
            toggle_mic_mute,
            suspend_hotkeys,
            set_hotkey,
            set_push_to_talk,
            sync_library,
            add_sounds,
            delete_local_sound,
            rename_local_sound,
            sound_waveform,
            preview_range,
            open_vb_cable,
            share_sound,
            unshare_sound,
            start_recording,
            recording_level,
            stop_recording
        ])
        .build(tauri::generate_context!())
        .expect("error while building the Tauri app")
        .run(|app, event| {
            // Never leave the game's push-to-talk key stuck down.
            if let tauri::RunEvent::Exit = event {
                app.state::<Shared>().lock().ptt.release();
            }
        });
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::sync::Arc;

    use super::{
        FALLBACK_RATE, clip_range, free_file_name, import_converted, local_file_name, trimmed,
    };

    #[test]
    fn unshared_sounds_get_a_free_file_name() {
        let dir = std::env::temp_dir().join(format!("soundboard-unshare-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(free_file_name(&dir, "Bruh: what?", "ogg"), "Bruh what.ogg");
        std::fs::write(dir.join("Bruh what.ogg"), b"").unwrap();
        assert_eq!(
            free_file_name(&dir, "Bruh: what?", "ogg"),
            "Bruh what 2.ogg"
        );
        assert_eq!(free_file_name(&dir, " ... ", "ogg"), "Sound.ogg");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn videos_become_wav_sounds() {
        let dir = std::env::temp_dir().join(format!("soundboard-video-{}", std::process::id()));
        let video = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/test-video.mp4");
        assert_eq!(import_converted(&video, &dir), Ok("test-video.wav".into()));
        assert_eq!(
            import_converted(&video, &dir),
            Ok("test-video 2.wav".into())
        );
        let wav = std::fs::read(dir.join("test-video.wav")).unwrap();
        let samples = audio::decode(wav, FALLBACK_RATE, 20).unwrap();
        // The fixture: the 0.8 s test sound in AAC, which adds a little padding.
        assert!((0.8..0.9).contains(&(samples.len() as f64 / f64::from(FALLBACK_RATE))));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn clip_ranges_stay_inside_the_sound() {
        // 20 s at 1 kHz.
        assert_eq!(clip_range(20_000, 1000, 2_000, 9_000), Ok(2_000..9_000));
        assert_eq!(clip_range(20_000, 1000, 15_000, 30_000), Ok(15_000..20_000));
        assert!(clip_range(20_000, 1000, 5_000, 5_000).is_err());
        assert!(clip_range(20_000, 1000, 30_000, 40_000).is_err());
    }

    #[test]
    fn trims_cut_the_sound_and_bad_trims_play_all_of_it() {
        let data: Arc<[f32]> = (0..20_000).map(|i| i as f32).collect();
        let part = trimmed(&data, 1000, Some(&[2_000, 5_000]));
        assert_eq!(part.len(), 3_000);
        for bad in [None, Some(&[30_000, 40_000]), Some(&[0, 20_000])] {
            assert!(Arc::ptr_eq(&trimmed(&data, 1000, bad), &data));
        }
    }

    #[test]
    fn local_names_must_be_file_names() {
        assert_eq!(
            local_file_name("  Air horn ", "mp3"),
            Ok("Air horn.mp3".into())
        );
        for bad in ["", "   ", "a/b", "a\\b", "what?", "dots.", "x\ny"] {
            assert!(local_file_name(bad, "mp3").is_err(), "{bad:?}");
        }
    }
}
