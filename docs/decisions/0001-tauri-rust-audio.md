# 0001: Tauri v2 with a Rust audio core

Date: 2026-12-16 · Status: accepted

## Context
Sounds must reach voice chat within ~30 ms of a hotkey, mixed with the live mic, while a
game has focus. Web Audio in a webview adds latency, can't pick arbitrary output devices
reliably and stalls when the window is throttled.

## Decision
Tauri v2 app. All audio (mic capture, mixer, outputs) runs in Rust on its own threads via
`cpal` (WASAPI shared mode), `ringbuf` and `rubato`, in `crates/audio` with no Tauri
dependency. The React/TypeScript UI only sends commands (play, stop, volume) over IPC;
audio never passes through the webview.

## Consequences
- Latency is under our control; target < 30 ms hotkey to virtual mic, measured in Phase 1.
- Audio callbacks: no allocation, no locks, no logging.
- `src-tauri` stays a thin layer of commands and events.
