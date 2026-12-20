# 0008: Sharing is a status on one board

Date: 2026-12-20 · Status: accepted

## Context

The board split sounds into "Mine" and "Group" by uploader. Kiar shared all of his sounds, so
"Group" was empty and he couldn't tell which of his own he had shared. He wants sharing to feel
like adding a sound to the friends' boards, not like moving it into a separate library.

## Decision

- There is one board. Each sound shows who has it: "Not shared" (one of the user's files, on
  this PC only), "Shared" (by this user, on every friend's board) or "Friend" (shared by a
  friend). The tabs are All, Favorites, Shared and Not shared.
- Share adds a sound to the friends' boards; it stays in place on the user's own. Stop sharing
  takes it off theirs and keeps it here as a file of the user's own; Delete for everyone
  removes it everywhere.
- Under the hood a shared sound still lives in the library (ADR 0003, 0005). Stop sharing first
  copies the cached file into the user's sounds folder, then the UI deletes the library row and
  file, so a failed delete never loses the sound.

## Consequences

- A sound that was shared and taken back is the shared version: Ogg Opus, only the part that
  was shared. The original file is not kept.
- Friends lose the sound and their hotkey, favorite and trim for it when it stops being shared.
- Rows can't name the friend who shared a sound: profiles hold emails that only the user and
  the admin may read.
