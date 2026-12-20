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
- Update 2026-12-20: every sound, and every trimmed part on its own, is levelled to play at
  -10 LUFS at 100% (-16 LUFS plus the 6 dB the mixer used to add), with its peaks already
  shaped by the mix limiter's curve and the gain corrected until the limited result measures
  right. Peaky and dense sounds then play equally loud and a volume slider sets that level.
  Sounds under 400 ms are measured looped. The boost cap for quiet sounds is now +30 dB.
- Longer clips must be trimmed in the upload view (Phase 4).
