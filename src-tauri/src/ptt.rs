//! Holds a game's push-to-talk key while sounds play, so in-game voice chat sends them.
//! The key goes out as a scan code through `SendInput`, which games reading raw input see too.

use std::time::{Duration, Instant};

use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP,
    KEYEVENTF_SCANCODE, MAPVK_VK_TO_VSC_EX, MapVirtualKeyW, SendInput,
};

/// The key stays down this long after the last sound, so its end is not cut off.
const TAIL: Duration = Duration::from_millis(250);

#[derive(Default)]
pub struct PushToTalk {
    /// Scan code; 0xE0xx for extended keys.
    scan: Option<u16>,
    held: bool,
    quiet_since: Option<Instant>,
}

impl PushToTalk {
    /// Switches to the key with this `KeyboardEvent.code` (None: off). Releases the old key.
    pub fn set(&mut self, code: Option<&str>) -> Result<(), String> {
        let scan = code
            .map(|c| scan_code(c).ok_or_else(|| format!("{c} cannot be pressed for a game.")))
            .transpose()?;
        self.release();
        self.scan = scan;
        Ok(())
    }

    /// A sound just started.
    pub fn press(&mut self) {
        self.quiet_since = None;
        if let (Some(scan), false) = (self.scan, self.held) {
            send(scan, false);
            self.held = true;
        }
    }

    /// Called about every 33 ms with whether any sound is playing.
    pub fn tick(&mut self, playing: bool, now: Instant) {
        if !self.held || playing {
            self.quiet_since = None;
            return;
        }
        let since = *self.quiet_since.get_or_insert(now);
        if now.duration_since(since) >= TAIL {
            self.release();
        }
    }

    pub fn release(&mut self) {
        if let (Some(scan), true) = (self.scan, self.held) {
            send(scan, true);
        }
        self.held = false;
        self.quiet_since = None;
    }
}

fn send(scan: u16, up: bool) {
    let mut flags = KEYEVENTF_SCANCODE;
    if scan & 0xFF00 == 0xE000 {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    if up {
        flags |= KEYEVENTF_KEYUP;
    }
    let input = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: 0,
                wScan: scan & 0xFF,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    // SAFETY: one valid INPUT, its size passed as Windows expects.
    let sent = unsafe { SendInput(1, &input, size_of::<INPUT>() as i32) };
    if sent != 1 {
        tracing::warn!(
            "push-to-talk key was not sent (blocked by Windows or a game running as admin)"
        );
    }
}

fn scan_code(code: &str) -> Option<u16> {
    let vk = virtual_key(code)?;
    // SAFETY: plain lookup, no pointers.
    let scan = unsafe { MapVirtualKeyW(vk, MAPVK_VK_TO_VSC_EX) };
    (scan != 0).then_some(scan as u16)
}

/// Windows virtual-key code for a `KeyboardEvent.code`.
fn virtual_key(code: &str) -> Option<u32> {
    let one = |prefix: &str| {
        code.strip_prefix(prefix)
            .filter(|r| r.len() == 1)
            .and_then(|r| r.chars().next())
    };
    if let Some(c) = one("Key").filter(char::is_ascii_uppercase) {
        return Some(c as u32);
    }
    if let Some(d) = one("Digit").and_then(|c| c.to_digit(10)) {
        return Some(0x30 + d);
    }
    if let Some(d) = one("Numpad").and_then(|c| c.to_digit(10)) {
        return Some(0x60 + d);
    }
    if let Some(n) = code.strip_prefix('F').and_then(|n| n.parse::<u32>().ok())
        && (1..=24).contains(&n)
    {
        return Some(0x6F + n);
    }
    Some(match code {
        "Backspace" => 0x08,
        "Tab" => 0x09,
        "Enter" => 0x0D,
        "Pause" => 0x13,
        "CapsLock" => 0x14,
        "Space" => 0x20,
        "PageUp" => 0x21,
        "PageDown" => 0x22,
        "End" => 0x23,
        "Home" => 0x24,
        "ArrowLeft" => 0x25,
        "ArrowUp" => 0x26,
        "ArrowRight" => 0x27,
        "ArrowDown" => 0x28,
        "Insert" => 0x2D,
        "Delete" => 0x2E,
        "NumpadMultiply" => 0x6A,
        "NumpadAdd" => 0x6B,
        "NumpadSubtract" => 0x6D,
        "NumpadDecimal" => 0x6E,
        "NumpadDivide" => 0x6F,
        "NumLock" => 0x90,
        "ScrollLock" => 0x91,
        "ShiftLeft" => 0xA0,
        "ShiftRight" => 0xA1,
        "ControlLeft" => 0xA2,
        "ControlRight" => 0xA3,
        "AltLeft" => 0xA4,
        "AltRight" => 0xA5,
        "Semicolon" => 0xBA,
        "Equal" => 0xBB,
        "Comma" => 0xBC,
        "Minus" => 0xBD,
        "Period" => 0xBE,
        "Slash" => 0xBF,
        "Backquote" => 0xC0,
        "BracketLeft" => 0xDB,
        "Backslash" => 0xDC,
        "BracketRight" => 0xDD,
        "Quote" => 0xDE,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_game_keys_to_scan_codes() {
        assert_eq!(scan_code("KeyV"), Some(0x2F));
        assert_eq!(scan_code("CapsLock"), Some(0x3A));
        assert_eq!(scan_code("F1"), Some(0x3B));
        assert_eq!(scan_code("ControlRight"), Some(0xE01D));
        assert_eq!(scan_code("MouseX1"), None);
    }

    #[test]
    fn holds_the_key_until_the_tail_has_passed() {
        let mut p = PushToTalk {
            scan: None,
            held: true,
            quiet_since: None,
        };
        let t = Instant::now();
        p.tick(false, t);
        p.tick(false, t + Duration::from_millis(200));
        assert!(p.held);
        p.tick(true, t + Duration::from_millis(220));
        p.tick(false, t + Duration::from_millis(300));
        assert!(p.held, "a new sound restarts the tail");
        p.tick(false, t + Duration::from_millis(560));
        assert!(!p.held);
    }
}
