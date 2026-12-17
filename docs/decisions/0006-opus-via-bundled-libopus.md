# 0006: Opus via bundled libopus

Date: 2026-12-17 · Status: accepted

## Context
Shared sounds are stored as Opus (PLAN: "`opus` crate or bundled ffmpeg sidecar, decide in
Phase 4"). Friends' PCs have no ffmpeg, and the pure-Rust `opus-rs` encoder is still young.

## Decision
`crates/audio` encodes with the `opus` crate (libopus via `opusic-sys`, built from source by
cmake) at 48 kHz mono, 64 kbit/s, 20 ms frames, and writes Ogg Opus (RFC 7845) with the pure
Rust `ogg` crate. Decoding stays with `symphonia-opus`.

## Consequences
- Building needs cmake. Kiar's PC uses the one inside Visual Studio 2022 through `CMAKE` in
  his user `~/.cargo/config.toml`; CI runners have cmake on PATH.
- No sidecar in the installer; a 15 s sound is about 120 KB.
