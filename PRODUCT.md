# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(A Tauri v2 desktop app for Windows 10/11 x64; the UI is React in a WebView2 window.)

## Users

Kiar and his friend group, playing games and talking in Discord voice calls. During a session
the game runs fullscreen and the Soundboard window sits hidden behind it: sounds are fired with
global hotkeys. People open the window to set things up, add or trim a sound, assign a hotkey,
or look for a sound they forgot the key for.

## Product Purpose

Play short sounds into the voice call through a virtual mic, mixed with the player's own voice,
the moment a hotkey is pressed. Success: a sound lands in the call instantly, at the same
loudness as every other sound, and the group's shared clips are on everyone's board without
anyone passing files around.

## Positioning

Built for one friend group: a shared library of the group's own clips and inside jokes, synced
to every member's board, with sharing approved by the admin. Not a public sound catalog.

## Operating Context

- Discord (input device "CABLE Output") or a game's voice chat with push-to-talk; VB-Cable as
  the virtual mic.
- Fullscreen games in front; the app window behind. Global hotkeys and an optional game
  push-to-talk key held while sounds play.
- Sounds come from Discord soundboard downloads (Opus .ogg), audio and video files (dropped
  or picked with Add sound), recordings of whatever plays on an output device (a sound in the
  browser), and the shared library.

## Capabilities and Constraints

- Board of pads (about 30 sounds per person), search, favorites, per-sound global hotkeys,
  Stop all, Mute my voice, push-to-talk key for games.
- Volumes for voice, sounds into the call, and the headset monitor (0 to 1000%); play modes
  restart, overlap, stop.
- Level meters for sounds and voice (OBS mixer style).
- Without an account: local sounds only. Email + 6-digit code sign-in: the shared library.
  Sharing needs admin approval; trim to at most 15 s; every sound levelled to one loudness.
- Settings drawer: devices (mic, virtual cable, headset), volumes, hotkeys, account; in-app
  update notice from GitHub releases.
- Audio never passes through the UI; the UI only sends commands.
- Windows only; minimum window 480 x 360.

## Brand Commitments

- Name: Soundboard (working name, may change).

## Evidence on Hand

- Real sounds on Kiar's board, e.g. "AB GEHT ER", "PENTA AUSSPRACHE" (German inside jokes).
- No logo, no icon beyond the Tauri default, no screenshots or testimonials. Do not invent any.

## Product Principles

1. The hotkey is the product; the window is for setup and finding.
2. Every sound is ready, loud enough, and never surprises the call.
3. The group's own clips come first; the app belongs to the group, not to strangers.
4. Setup problems (missing cable, wrong device) are told plainly with the fix next to them.

## Accessibility & Inclusion

Keyboard operable everywhere (hotkey recording, menus, dialogs); readable at a glance on a
second look after alt-tabbing out of a game.
