//! Global hotkeys: which key combo fires which sound or action.
//!
//! Registering waits for the main thread, and the hotkey handler runs on the main thread and
//! takes the board lock. So never call [`apply`] or [`check_free`] while holding that lock.

use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

use crate::settings::Settings;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "key", rename_all = "camelCase")]
pub enum Target {
    Sound(String),
    StopAll,
    MuteMic,
}

/// Registered shortcut id -> what it fires. Read by the hotkey handler.
#[derive(Default)]
pub struct Registered(Mutex<HashMap<u32, Target>>);

impl Registered {
    pub fn get(&self, id: u32) -> Option<Target> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&id)
            .cloned()
    }
}

pub fn bindings(s: &Settings) -> Vec<(Target, String)> {
    let mut out: Vec<_> = s
        .hotkeys
        .iter()
        .map(|(key, combo)| (Target::Sound(key.clone()), combo.clone()))
        .collect();
    out.extend(s.stop_all_hotkey.clone().map(|c| (Target::StopAll, c)));
    out.extend(s.mute_mic_hotkey.clone().map(|c| (Target::MuteMic, c)));
    out
}

pub fn set_binding(s: &mut Settings, target: &Target, combo: Option<String>) {
    match target {
        Target::Sound(key) => match combo {
            Some(c) => {
                s.hotkeys.insert(key.clone(), c);
            }
            None => {
                s.hotkeys.remove(key);
            }
        },
        Target::StopAll => s.stop_all_hotkey = combo,
        Target::MuteMic => s.mute_mic_hotkey = combo,
    }
}

/// Checks `combo` against the app's other bindings. `describe` names a target for the message.
pub fn check_unique(
    existing: &[(Target, String)],
    target: &Target,
    combo: &str,
    describe: impl Fn(&Target) -> String,
) -> Result<Shortcut, String> {
    let wanted: Shortcut = combo
        .parse()
        .map_err(|_| format!("{combo} is not a key combination Windows can use."))?;
    for (other, c) in existing {
        if other != target && c.parse::<Shortcut>().is_ok_and(|s| s.id() == wanted.id()) {
            return Err(format!("Already used by {}.", describe(other)));
        }
    }
    Ok(wanted)
}

/// Fails when another program already owns the combo. Call while hotkeys are suspended.
pub fn check_free(app: &AppHandle, shortcut: Shortcut) -> Result<(), String> {
    let gs = app.global_shortcut();
    gs.register(shortcut)
        .map_err(|_| "Another app already uses this key combination.".to_string())?;
    let _ = gs.unregister(shortcut);
    Ok(())
}

/// Unregisters everything (while a combo is being recorded, so presses reach the window).
pub fn suspend(app: &AppHandle) {
    let _ = app.global_shortcut().unregister_all();
    *app.state::<Registered>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = HashMap::new();
}

/// Registers all bindings from scratch. Returns the combos that could not be registered.
pub fn apply(app: &AppHandle, bindings: Vec<(Target, String)>) -> Vec<String> {
    suspend(app);
    let gs = app.global_shortcut();
    let (mut map, mut failed) = (HashMap::new(), Vec::new());
    for (target, combo) in bindings {
        match combo.parse::<Shortcut>() {
            Ok(s) if gs.register(s).is_ok() => {
                map.insert(s.id(), target);
            }
            _ => failed.push(combo),
        }
    }
    *app.state::<Registered>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = map;
    failed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duplicate_combo_is_refused_but_rebinding_the_same_target_is_fine() {
        let existing = vec![
            (Target::Sound("a.wav".into()), "Ctrl+Alt+KeyA".into()),
            (Target::StopAll, "Ctrl+Alt+KeyS".into()),
        ];
        let name = |t: &Target| format!("{t:?}");
        let b = Target::Sound("b.wav".into());
        assert!(check_unique(&existing, &b, "ctrl+alt+keya", name).is_err());
        assert!(check_unique(&existing, &b, "Alt+Ctrl+KeyA", name).is_err());
        assert!(check_unique(&existing, &b, "Ctrl+Alt+KeyB", name).is_ok());
        let a = Target::Sound("a.wav".into());
        assert!(check_unique(&existing, &a, "Ctrl+Alt+KeyA", name).is_ok());
        assert!(check_unique(&existing, &b, "Ctrl+Nonsense", name).is_err());
    }

    #[test]
    fn bindings_round_trip_through_settings() {
        let mut s = Settings::default();
        set_binding(&mut s, &Target::Sound("a.wav".into()), Some("F9".into()));
        set_binding(&mut s, &Target::MuteMic, Some("Ctrl+KeyM".into()));
        assert_eq!(bindings(&s).len(), 2);
        set_binding(&mut s, &Target::Sound("a.wav".into()), None);
        assert_eq!(
            bindings(&s),
            vec![(Target::MuteMic, "Ctrl+KeyM".to_string())]
        );
    }
}
