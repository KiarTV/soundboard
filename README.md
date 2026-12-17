# Soundboard

A Windows soundboard for voice chat. Your sounds and your voice go into Discord (or any
voice app) through a virtual microphone. Trigger sounds with a click or a global hotkey.
Sign in with your email to get the shared library of sounds everyone has added.

**Beta.** Expect rough edges.

## Install

1. Install **VB-Cable** (the virtual microphone): <https://vb-audio.com/Cable/>. Download,
   unzip, right-click `VBCABLE_Setup_x64.exe` → *Run as administrator* → *Install*.
   **Restart your PC.**
2. Download `Soundboard_..._x64-setup.exe` from the
   [latest release](../../releases/latest) and run it. The installer is not signed, so Windows may say
   "Windows protected your PC": click *More info* → *Run anyway*.
3. Open Soundboard → **Settings**:
   - Microphone: your normal mic
   - Virtual cable: **CABLE Input**
   - Headset: your headphones
4. In **Discord** → Settings → Voice & Video:
   - Input device: **CABLE Output**
   - Turn off Krisp noise suppression, echo cancellation and automatic gain control, and
     set input sensitivity to manual. Otherwise Discord chops the sounds.

## Use

- Drop audio files (MP3, WAV, OGG, FLAC) onto the window to add your own sounds.
- Right-click a sound to set a hotkey, rename it or delete it.
- Games with push-to-talk: set the game's voice input to **CABLE Output**, then in Settings →
  Hotkeys → *Push-to-talk in games* press the game's talk key. The app holds it while a sound
  plays. (Games running as administrator ignore it unless Soundboard runs as admin too.)
- New versions show up in the app with an *Update now* button.
- Optional: Settings → Account → enter your email and the 6-digit code you get. Then you see
  the shared library. Sharing your own sounds with everyone needs approval from the admin.

## Build from source

Needs Rust, Node with pnpm, and Visual Studio 2022 (C++ tools and CMake).

```sh
pnpm install
pnpm tauri dev     # run
pnpm tauri build   # installer in target/release/bundle/nsis
pnpm check         # format, lint, tests
```
