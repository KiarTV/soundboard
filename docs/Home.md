---
type: index
description: Index of this project vault - one line per note
updated: 2026-12-16
---
# Soundboard — project vault

Long-term memory for Claude Code in this project. Rules: the `vault` skill in
`.claude/skills/vault/SKILL.md`. A SessionStart hook (`scripts/vault.mjs context`) loads
`memory/now.md`, `memory/gotchas.md`, the last two session notes and the decision list.

## Memory
- [[now]] — current state, in progress, next
- [[gotchas]] — traps, one line each
- [[audio-engine]] — streams, ring buffers, mixer, measured latency floor

## Notes
None yet. One line per note: a wikilink, then what it is for.

## Sessions and decisions
Listed automatically by the hook; browse `sessions/` and `decisions/`.
