# Soundboard: build plan

Dec 16, 2026 · @Raik Amann

## Overview

A Windows desktop soundboard for Kiar and his friends. Sounds play into voice chat through a virtual mic, triggered by global hotkeys or clicks, from one shared library that everyone can upload to. It is a standalone app with its own repo and backend.

| Decision | Choice |
| --- | --- |
| Playback | Into voice chat via a virtual mic (Discord, games, anything) |
| Library | One shared library, every friend can upload |
| Admin | Kiar can delete any sound; uploaders can delete their own |
| Triggers | Global hotkeys + click in the app |
| Scope | Standalone app, own repo, own Supabase project |
| Platform | Windows 10/11 x64 only |
| Running cost | €0 (Supabase free tier, GitHub Releases) |

Working name: `soundboard` (rename any time).

## Mic routing

The app installs a signed virtual audio driver once and plays into it; friends pick that device as their mic in Discord or a game. Windows only lets a driver create a mic device, so “the app shows up as a mic” always means a bundled driver.

| Option | Friend setup | Effort | Verdict |
| --- | --- | --- | --- |
| Bundle VB-Cable in the installer | Install app, one admin prompt, pick the mic once | Low | **v1.** Bundling is allowed if the app shows it’s VB-Audio and users can donate ([licensing](https://vb-audio.com/Services/licensing.htm)) |
| Bundle Virtual Audio Driver (VirtualDrivers org, MIT) | Same | Low | **Evaluate later.** Signed via SignPath per the org; verify the release installs with Secure Boot on ([page](https://download.plaud.ai/VirtualDrivers)) |
| Own driver from Microsoft’s SysVAD sample | Same | Very high | No. Needs an EV certificate + Partner Center attestation signing ([requirements](https://learn.microsoft.com/fil-ph/windows-hardware/drivers/dashboard/code-signing-reqs)) |
| APO on the real mic (Soundpad style) | Nothing to change in Discord | Very high | Not v1. DLL runs in the Windows audio engine, needs signing, breaks on mic driver updates |
| Inject into Discord/game process | Nothing | High | Never. Anti-cheat flags it |

**Rules for the app**

- Output device = `CABLE Input`; friends set Discord input to `CABLE Output`. The setup wizard offers to rename the device to “Soundboard Mic” in Windows.
- The app mixes the real mic + sounds, so the virtual device carries the voice too.
- The setup wizard warns that Discord’s noise suppression (Krisp) can block sound effects: set it to Standard or off for that input.

## Architecture and stack

The stack is Tauri v2 with a Rust core and a React/TypeScript UI, plus Supabase. Audio never passes through the webview.

*Diagram: Voice and sounds meet in the Rust mixer and leave through the virtual mic (soundboard architecture · app per PC + shared backend)*

The mic and hotkeys feed the Rust mixer directly; the UI only sends commands. Supabase is used for login, the sound list and file downloads, never during playback.

| Part | Choice |
| --- | --- |
| App shell | Tauri v2, NSIS installer, `tauri-plugin-updater`, `tauri-plugin-deep-link`, `tauri-plugin-global-shortcut` |
| UI | React + TypeScript, own visual design, decided in Phase 2 |
| Audio I/O | `cpal` (WASAPI), `ringbuf`, `rubato` |
| Decode / analyze / encode | `symphonia`, `ebur128`, `opus` crate (bundled libopus, ADR 0006) + `ogg` |
| Backend | Supabase: Auth (email code), Postgres, Storage, Realtime |
| Virtual mic | VB-Cable, bundled installer |
| Releases | GitHub Releases, `pnpm release <version>` |

## Audio engine

All audio runs in Rust on its own threads; the UI only sends commands (play, stop, set volume) over Tauri IPC. Target: under 30 ms from hotkey to sound in the virtual mic.

**Streams (WASAPI shared mode via `cpal`)**

1. Mic capture from the real mic (user picks the device).
2. Mix output to the virtual cable: mic + all playing sounds.
3. Monitor output to the user’s headset: sounds only, own volume. The voice is never echoed back.

**Mixer**

- Lock-free ring buffer between the capture and output callbacks (`ringbuf` crate); no allocation or locks inside callbacks.
- Resample to the output device’s rate once on load (`rubato`). Mic gets resampled live if rates differ.
- Voices: each playing sound has gain, position and an id. Max 8 at once; a new press of a playing sound restarts it (setting: restart / overlap / stop).
- Soft limiter on the mix bus so stacked sounds never clip.
- Master volumes: mic, sounds-to-mic, sounds-to-monitor.

**Decoding and cache**

- `symphonia` decodes MP3, WAV, OGG/Opus, FLAC. Sounds are decoded to f32 PCM in memory when the board loads, so a press never waits on disk.
- Local cache in `%APPDATA%\soundboard\cache\<sound-id>.opus`, keyed by the file hash.

**Loudness**

- On upload, measure integrated LUFS (`ebur128` crate) and store a gain that brings the sound to -16 LUFS. Playback applies that gain, so no sound is much louder than the rest.
- Hard caps on upload: 15 s length, 2 MB after encoding to Opus.

**Device handling**

- Survive device changes: on a disconnect, keep running, show a banner, reconnect when the device returns.
- Remember devices by ID with the name as a fallback.

## Backend (Supabase)

Supabase holds accounts, the shared sound list and the audio files in the app’s own project; it stays on the free tier.

**Auth**

- No account needed: signed out, the app is a local board of the user's own files (ADR 0005).
- Accounts are an email address with a code by mail (`signInWithOtp` + `verifyOtp`), no password.
- Any signed-in user reads the library. Sharing (upload) needs `approved = true`, which Kiar sets in the admin view.

**Schema**

```sql
create table profiles (
  id uuid primary key references auth.users on delete cascade,
  email text not null,
  role text not null default 'member' check (role in ('admin','member')),
  approved boolean not null default false,
  created_at timestamptz not null default now()
);

create table sounds (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 40),
  tags text[] not null default '{}',
  uploader uuid not null references profiles(id) on delete cascade,
  storage_path text not null unique,
  file_hash text not null unique,
  duration_ms int not null check (duration_ms between 1 and 15000),
  size_bytes int not null check (size_bytes between 1 and 2000000),
  gain_db real not null default 0,
  created_at timestamptz not null default now()
);

create function is_member() returns boolean language sql stable security definer as $$
  select exists (select 1 from profiles where id = auth.uid() and approved)
$$;

create function is_admin() returns boolean language sql stable security definer as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'admin')
$$;
```

**Row level security**

| Table / bucket | Read | Insert | Update | Delete |
| --- | --- | --- | --- | --- |
| `profiles` | own row; admin all | trigger on signup only | admin sets `approved`, `role` | admin |
| `sounds` | signed-in users | approved, `uploader = auth.uid()` | uploader renames/retags own; admin any | uploader own; admin any |
| Storage bucket `sounds` (private) | signed-in users | approved, path starts with `<auth.uid()>/` | none | owner of the path; admin any |

- Kiar’s profile gets `role = 'admin'` by hand once in SQL.
- Realtime publication on `sounds`, so uploads, renames and deletes show up on every board live.
- `file_hash` unique blocks double uploads of the same file.
- Free tier limits to watch: 1 GB storage, 5 GB egress a month. At ~100 KB per Opus sound that is thousands of sounds, and each client downloads a sound once into its cache.

## App features and UI

One window with a grid of sound buttons, plus a tray icon; its look is designed fresh in Phase 2.

**Board (main screen)**

- Grid of tiles: name, uploader avatar, duration, hotkey badge. Click = play, click again = stop (per the restart setting).
- Search bar (name + tags) and filters: all, favorites, mine, new this week.
- Playing tiles show progress; a big “Stop all” button in the header.
- Right-click a tile: favorite, set hotkey, preview on headset only, rename/retag (own), delete (own, or any as admin).

**Hotkeys (stored locally per user)**

- Any key combo per sound, plus global “Stop all” and “Mute mic passthrough”.
- Works while a game has focus (`tauri-plugin-global-shortcut`). Conflicts with an existing binding are shown before saving.
- Favorites and hotkeys live in `%APPDATA%\soundboard\settings.json`, not in Supabase.

**Upload**

- Drag and drop MP3/WAV/OGG/FLAC onto the window adds the user's own sounds; right-click → Share with everyone opens the trim view.
- Trim view: waveform, start/end handles, preview. Over 15 s must be trimmed before upload.
- On upload: trim, measure loudness, encode to Opus, hash, upload, insert row. Errors are shown in plain words (too long, duplicate, too big).

**Setup wizard (first run, and from settings)**

1. Optional: sign in with email for the shared sounds.
2. Check for the virtual cable; install the bundled driver if missing (one admin prompt; a reboot may be needed).
3. Pick the real mic and the headset.
4. Test: say something and press a test sound; level meters for mic and output.
5. Discord steps with screenshots: input = the virtual mic, noise suppression Standard or off, input sensitivity manual.

**Settings**

- Devices, the three volume sliders, restart/overlap/stop behaviour, start with Windows, minimize to tray, auto-update channel.

**Admin view (Kiar only)**

- Approve or remove friends, delete any sound, see who uploaded what.

## Build phases for Claude Code

Seven phases, each ending in something Kiar can test; Claude Code finishes and verifies one phase before starting the next. Repo: `D:\Coding\.Tools\Soundboard - Tool`.

**Phase 0: Scaffold**

- [ ] Tauri v2 + React/TS + pnpm, with lint and formatting set up
- [ ] Standard project vault in `docs/` via the brain’s INIT-PROMPT (see Vault plan)
- [ ] `CLAUDE.md`, `PLAN.md` (this doc), `.claude/settings.json`

* Done when: `pnpm tauri dev` opens an empty app window.

**Phase 1: Audio engine spike (the risky part first)**

- [ ] Rust: list input/output devices, capture the mic, mix in one WAV, output to `CABLE Input`
- [ ] Monitor output to the headset; three volume controls
- [ ] Measure hotkey-to-output latency with a debug log

* Done when: Kiar hears a test sound on a Discord call with a friend, voice still clear, latency logged under 30 ms.

**Phase 2: Local board**

- [ ] Grid, search, play/stop, Stop all, progress on tiles
- [ ] Local folder of sounds as a stand-in for the library; decode + in-memory cache
- [ ] Global hotkeys, conflict check, settings.json

* Done when: sounds fire from hotkeys while ARK has focus.

**Phase 3: Supabase**

- [ ] Migration with the schema, RLS, bucket, realtime (Supabase MCP)
- [ ] Email code login, local board without account, sharing approval, admin view
- [ ] Board reads from Supabase, downloads into the local cache, live updates

* Done when: a friend’s account, once approved, sees the same board; a delete by Kiar disappears on both PCs.

**Phase 4: Upload**

- [ ] Drag and drop, trim view with waveform, loudness measure, Opus encode, hash
- [ ] Rename/retag/delete own sounds; limits and plain error messages

* Done when: an uploaded 20 s MP3 must be trimmed, plays at the same loudness as the others, and appears on the friend’s board within seconds.

**Phase 5: Setup wizard + driver**

- [ ] Detect the virtual cable; bundle and run the VB-Cable installer with credit and donate link
- [ ] Device picks, level meters, test sound, Discord steps

* Done when: a friend on a clean PC goes from installer to being heard in Discord without Kiar’s help.

**Phase 6: Release**

- [ ] NSIS installer, auto-updater via GitHub Releases, `pnpm release <version>` script
- [ ] Tray icon, start with Windows, crash log file

* Done when: v0.1.0 is installed on 2+ friends’ PCs and an update to v0.1.1 arrives on its own.

## Vault plan

The project uses the brain’s standard project vault (`setup/project-vault/`) in `docs/`, set up by pasting the brain’s INIT-PROMPT into Claude Code in Phase 0. Nothing new to invent: same `Home.md`, `memory/now.md`, `memory/gotchas.md`, `sessions/`, `decisions/`, hook and `vault` skill as the brain’s other project vaults.

**INIT-PROMPT header to paste** (rest of the prompt unchanged from `setup/project-vault/INIT-PROMPT.md`)

```text
Vault name: docs
Public repo: yes
```

If the repo stays private, set `Public repo: no` so `docs/memory/` and `docs/sessions/` get committed too.

**Vault layout after setup**

| Path | Holds |
| --- | --- |
| `docs/Home.md` | Index, one line per note |
| `docs/memory/now.md` | Current phase, in progress, next, open questions (injected) |
| `docs/memory/gotchas.md` | Audio and driver traps, one line each (injected) |
| `docs/memory/audio-engine.md` | How the streams, ring buffer and mixer fit together; names the files (not injected) |
| `docs/memory/supabase.md` | Tables, RLS rules, bucket, how auth and approval work (not injected) |
| `docs/decisions/` | ADRs via `node scripts/vault.mjs adr` |
| `docs/sessions/` | Daily logs via `vault.mjs log` / `next` |

**First ADRs to write in Phase 0** (the decisions already made here)

1. `0001-tauri-rust-audio` - Tauri v2 + Rust audio core instead of Web Audio, for latency.
2. `0002-virtual-cable-driver` - bundle VB-Cable; no own driver, no APO, no injection.
3. `0003-supabase-shared-library` - one shared library, everyone uploads, admin approval (login replaced by 0005).
4. `0004-loudness-normalization` - -16 LUFS gain stored per sound, 15 s / 2 MB caps.

**Starting `memory/now.md`**

- State: plan written (this doc), repo empty.
- Next: Phase 1 audio spike.
- Open questions: the ones in Risks and open questions below.

**Brain side**

- New note `areas/dev/soundboard.md` from `templates/project.md`: `status: active`, `repo: KiarTV/soundboard`, `path: D:\Coding\.Tools\Soundboard - Tool`, `vault: D:\Coding\.Tools\Soundboard - Tool\docs`, `stack: Tauri v2 (Rust) + React/TypeScript, Supabase, VB-Cable`, description “Soundboard - Windows app that plays shared sounds into voice chat through a virtual mic; friends upload to one library”.
- One line in `core/now.md`, a row in `dev-overview.md`’s D:\\Coding table, then `node scripts/brain.mjs log "Added soundboard project"`.

## Claude Code setup

Claude Code builds the whole app from this plan; Kiar tests at the end of each phase. Export this doc as Markdown into the repo as `PLAN.md` before starting.

**Model split (Pro plan, save usage)**

| Job | Model |
| --- | --- |
| Planning, audio engine design, UX, reviews, commits, vault upkeep | Main model |
| Well-specified multi-file code (UI screens, Supabase client, upload flow) | Sonnet subagent |
| Crate docs lookups (`cpal`, `symphonia`, `ebur128`), repo sweeps, reading big files for one fact | Haiku subagent |

Only delegate jobs that would put more than ~5k tokens into the main context.

**Rules for `CLAUDE.md`**

- Read `PLAN.md` and `docs/memory/now.md` first; work one phase at a time and stop at its “Done when” for Kiar to test.
- Audio callbacks: no allocation, no locks, no logging inside them.
- Supabase changes only as migrations through the Supabase MCP, never by hand in the dashboard.
- Build only what this plan lists; new features wait until v0.1.0 ships.
- Show real verification (latency log, test output), never “should work”.
- Never `git push` or open PRs unless Kiar asks.

**Kickoff prompt for Claude Code** (in `D:\Coding\.Tools\Soundboard - Tool`)

```text
Read PLAN.md. Do Phase 0 exactly as written: scaffold the Tauri v2 app, then set up the
standard project vault from my brain (Vault name: docs, Public repo: yes), write the four
ADRs listed in the Vault plan, and add the brain note. Stop after Phase 0 and tell me how
to test it.
```

## Risks and open questions

The biggest risk is the audio path; Phase 1 tests it before anything else gets built on it.

**Risks**

| Risk | Fallback |
| --- | --- |
| Latency or crackle through the virtual cable on some PCs | Bigger buffer as a setting; exclusive mode off; test on 2+ friend PCs in Phase 1 |
| Discord noise suppression eats sounds | Wizard step + a test call check |
| Unsigned installer that also installs a driver scares friends (SmartScreen) | Clear wizard text; the driver itself is VB-Audio’s signed one |
| AtlasOS has stripped Windows parts that WASAPI or the driver installer need | Test the driver install on Kiar’s PC first |
| Kiar’s own PC already runs SteelSeries Sonar virtual devices | Use “SteelSeries Sonar - Microphone” as the app’s mic: the raw FIFINE K688 skips Sonar’s noise cancelling and lets the call leak back to friends (tested 2026-12-16). Never the cable as mic |
| Shared uploads get spammy or loud | Loudness normalization, caps, admin delete; per-user upload rate limit if needed |

**Open questions (ask Kiar)**

- [ ] App and repo name: `soundboard` / `KiarTV/soundboard`, or something else?
- [ ] Public or private repo?
- [ ] How many friends will use it (sets storage and egress needs)?
- [ ] Pay the VB-Cable license yourself once, or leave donating to each friend?
- [ ] Should favorites sync across PCs, or stay local like hotkeys?
- [ ] Any limit on who can upload (only approved friends is the plan)?
