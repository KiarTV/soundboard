# 0007: Trims per account, trimmed copies for shared sounds

Date: 2026-12-20 · Status: accepted

## Context

Kiar wants to shorten sounds. Library sounds belong to everyone, so one person's cut must not
change them for the group; a trim kept only on one PC got lost on the next PC.

## Decision

- A trim of a library sound is the user's own and lives in the `trims` table (user, sound,
  start_ms, end_ms; RLS: own rows only). The app loads it with the library and applies it when
  the sound loads. The file and the library row stay as they are.
- A trim of one of the user's own files stays in `settings.json` on that PC, like the file.
- To change a library sound for everyone, an approved user shares a trimmed copy: the picked
  part becomes a new library sound; the original stays.
- Trims are applied after loudness normalization of the whole sound, not re-measured per part.

## Consequences

- Others hear the full library sound in their own apps; only what plays from this account
  into the call is trimmed.
- Copies can multiply near-duplicates in the library; the uploader or the admin deletes them.
- A short trimmed part can be a little louder or quieter than the -16 LUFS of whole sounds
  (ADR 0004).
