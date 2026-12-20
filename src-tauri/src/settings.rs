//! `%APPDATA%\soundboard\settings.json`: devices, volumes, hotkeys and favorites (local only).

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use audio::PlayMode;
use serde::{Deserialize, Serialize};

/// A device remembered by id, with the name as a fallback when the id changes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DeviceRef {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Volumes {
    pub mic: f32,
    pub sounds_to_mic: f32,
    pub monitor: f32,
}

impl Default for Volumes {
    fn default() -> Self {
        Self {
            mic: 1.0,
            sounds_to_mic: 1.0,
            monitor: 0.5,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub mic: Option<DeviceRef>,
    pub cable: Option<DeviceRef>,
    pub monitor: Option<DeviceRef>,
    pub volumes: Volumes,
    pub play_mode: PlayMode,
    /// Sound key (file name) -> key combo, e.g. `Ctrl+Alt+KeyA`.
    pub hotkeys: BTreeMap<String, String>,
    pub stop_all_hotkey: Option<String>,
    pub mute_mic_hotkey: Option<String>,
    /// `KeyboardEvent.code` held down while sounds play, e.g. a game's `KeyV`.
    pub push_to_talk_key: Option<String>,
    pub favorites: BTreeSet<String>,
    /// Sound key -> the part that plays, `[start_ms, end_ms]`. Missing = the whole sound.
    pub trims: BTreeMap<String, [u64; 2]>,
}

/// The user's own sounds, usable without an account.
pub fn sounds_dir() -> PathBuf {
    app_dir().join("sounds")
}

pub fn app_dir() -> PathBuf {
    std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("soundboard")
}

fn settings_path() -> PathBuf {
    app_dir().join("settings.json")
}

impl Settings {
    pub fn load() -> Self {
        Self::load_from(&settings_path())
    }

    pub fn save(&self) -> std::io::Result<()> {
        self.save_to(&settings_path())
    }

    /// Missing file = defaults. A file that doesn't parse is kept as `settings.json.bad`
    /// so a bad edit never silently loses the user's hotkeys.
    fn load_from(path: &Path) -> Self {
        let Ok(text) = std::fs::read_to_string(path) else {
            return Self::default();
        };
        let mut s: Self = serde_json::from_str(&text).unwrap_or_else(|e| {
            tracing::warn!(
                "{} is not valid ({e}); kept it as settings.json.bad",
                path.display()
            );
            let _ = std::fs::rename(path, path.with_extension("json.bad"));
            Self::default()
        });
        // Older versions saved up to 5000%.
        let v = &mut s.volumes;
        for x in [&mut v.mic, &mut v.sounds_to_mic, &mut v.monitor] {
            *x = x.clamp(0.0, audio::MAX_VOLUME);
        }
        s
    }

    /// Writes a temp file and renames it, so a crash mid-write never leaves half a file.
    fn save_to(&self, path: &Path) -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(self)?)?;
        std::fs::rename(tmp, path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_corrupt_file_is_kept() {
        let dir = std::env::temp_dir().join(format!("soundboard-settings-{}", std::process::id()));
        let path = dir.join("settings.json");
        let mut s = Settings::default();
        s.hotkeys
            .insert("airhorn.mp3".into(), "Ctrl+Alt+KeyA".into());
        s.play_mode = PlayMode::Stop;
        s.save_to(&path).expect("save");
        assert_eq!(Settings::load_from(&path), s);

        std::fs::write(&path, "{ not json").expect("write");
        assert_eq!(Settings::load_from(&path), Settings::default());

        std::fs::write(
            &path,
            r#"{"volumes":{"mic":50,"soundsToMic":3,"monitor":0.5}}"#,
        )
        .expect("write");
        let v = Settings::load_from(&path).volumes;
        assert_eq!((v.mic, v.sounds_to_mic), (audio::MAX_VOLUME, 3.0));
        assert!(path.with_extension("json.bad").exists());
        std::fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn missing_fields_get_defaults() {
        let s: Settings = serde_json::from_str(r#"{"favorites":["a.wav"]}"#).expect("parse");
        assert_eq!(s.volumes, Volumes::default());
        assert!(s.favorites.contains("a.wav"));
    }
}
