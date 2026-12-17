# CLAUDE.md: Soundboard

Windows desktop soundboard: shared sounds play into voice chat through a virtual mic
(VB-Cable), triggered by global hotkeys or clicks. Tauri v2 (Rust) + React/TypeScript,
Supabase. Full scope, phases and decisions: **PLAN.md**.

## How to work here
- Read `PLAN.md` and `docs/memory/now.md` first. Work one phase at a time and stop at its
  "Done when" for Kiar to test.
- Build only what PLAN.md lists; new features wait until v0.1.0 ships.
- Check current docs with Context7 before using a crate or package API (Tauri v2, `cpal`,
  `symphonia`, `ebur128`, `rubato`, `ringbuf` change often).
- Show real verification (latency log, test output), never "should work".
- Test small things yourself (app starts, window opens, a device shows up) and keep going;
  keep it a quick smoke test, not detailed UI automation (Kiar, 2026-12-17);
  hand over to Kiar only what needs him: hearing audio, a Discord call, a friend's PC.
- Ship every change right away (Kiar, 2026-12-17): commit, push to `origin main`, and when
  the app changed, bump the beta (`0.1.0-beta.N` in tauri.conf.json, package.json,
  src-tauri/Cargo.toml), `pnpm tauri build`, tag `v0.1.0-beta.N`, push the tag and
  `gh release create --prerelease` with the NSIS installer. No force pushes or PRs.

## Architecture rules
- `crates/audio` has no Tauri dependency. `src-tauri` is thin: commands, events, tray.
- Audio never passes through the webview; the UI only sends commands over IPC.
- Audio callbacks: no allocation, no locks, no logging inside them.
- Supabase changes only as migrations through the Supabase MCP, never by hand in the
  dashboard. RLS on every table; no service key in the client.
- No own driver, no APO, no process injection (ADR 0002).

## Commands (from the repo root)
- `pnpm install`, then `pnpm tauri dev` to run the app.
- `pnpm check`: cargo fmt + clippy (-D warnings) + cargo test + eslint + prettier + tsc.
  Must pass before every commit. `pnpm format` fixes formatting.

## Memory (Obsidian vault in `docs/`)
- Standard project vault from Kiar's brain. A SessionStart hook
  (`node scripts/vault.mjs context`) loads `docs/memory/now.md`, `docs/memory/gotchas.md`,
  the last session notes and the ADR list. Trust it; read other notes when relevant.
- Rules for keeping it current: the `vault` skill (`.claude/skills/vault/SKILL.md`).
  After every milestone: `node scripts/vault.mjs log "..."` and update `now.md`. New ADRs:
  `node scripts/vault.mjs adr "Title"`.
- The repo is public: `docs/memory/` and `docs/sessions/` are gitignored and stay on this
  PC. ADRs are committed with the work.
- Facts about Kiar, his PC or other projects go to his brain, not here.

## Environment
- Kiar's PC runs **AtlasOS** (stripped Windows); if a Windows feature fails, suspect it first.
- It also runs SteelSeries Sonar: the app mic is "SteelSeries Sonar - Microphone" (the FIFINE
  after Sonar's noise cancelling), never the raw FIFINE or the cable.
