# 0004: Normalize to -16 LUFS, cap uploads at 15 s and 2 MB

Date: 2026-12-16 · Status: accepted

## Context
A shared library gets sounds of every loudness; one loud clip ruins a call.

## Decision
On upload, measure integrated loudness (`ebur128`) and store `gain_db` that brings the
sound to -16 LUFS; playback applies it. Uploads are capped at 15 s and 2 MB after Opus
encoding, enforced in the app and by checks in the `sounds` table. A soft limiter on the
mix bus stops stacked sounds from clipping.

## Consequences
- The original file is never re-encoded for loudness; only the stored gain changes.
- Update 2026-12-17: the app measures every sound when it loads it (library and the user's
  own files alike) and applies the gain then; `gain_db` is still stored on upload for reference.
  Raising a quiet sound is capped at +20 dB, so near-silence isn't blown up into noise.
- Longer clips must be trimmed in the upload view (Phase 4).
