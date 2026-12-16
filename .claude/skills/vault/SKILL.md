---
name: vault
description: Project memory in the Obsidian vault at docs/. Use without being asked - after every milestone or commit (log it, update now.md), when a bug took more than one try (gotcha or learning), when Kiar corrects your work, states a preference or makes a decision, and when Kiar asks what was done, what's next, or to remember or forget something.
---

# Project memory (Obsidian vault in `docs/`)

`docs/` is an Obsidian vault Kiar browses, and the memory between Claude Code
sessions for this project. The SessionStart hook (`node scripts/vault.mjs context`) already
printed `memory/now.md`, `memory/gotchas.md`, the other memory notes' descriptions, the last
two session notes and the decision list. Don't re-read those at the start.
Facts about Kiar himself, his PC or other projects go in his brain, not here (the brain's own
hook explains it).

## Layout (the same in every project)

| Path | What | Who writes |
| --- | --- | --- |
| `Home.md` | Index: one line per note (except sessions, decisions, memory). Read it to find notes | Claude keeps it current |
| `memory/now.md` | Current state, in progress, next, open questions. `inject: always`, under ~40 lines, overwrite stale lines | Claude |
| `memory/gotchas.md` | One line per trap, linking the learning, ADR or commit. `inject: always` | Claude |
| `memory/<topic>.md` | Other durable knowledge, `inject: no` unless every session needs it | Claude |
| `sessions/YYYY-MM-DD.md` | Daily log (`## Log`, `## Next`) via `vault.mjs log/next` | Claude |
| decisions | ADRs via `vault.mjs adr` (location: `CONFIG.decisions` in `scripts/vault.mjs`) | Claude, or Kiar where the project says so |
| `learnings/` | Optional: a note per mistake Kiar corrected (what happened, rule, where enforced) | Claude |
| `templates/` | Note templates. No knowledge here | — |
| other folders | Project-specific (e.g. biomes, systems). Ownership in `docs/CLAUDE.md` if there is one | see there |

## When to write (no command needed)

| Moment | Do |
| --- | --- |
| After a milestone / commit | `node scripts/vault.mjs log "<what changed, user-facing, one line>"`, then update `memory/now.md` |
| Before stopping with work left | `node scripts/vault.mjs next "<the next concrete step>"`, update "In progress" in now.md |
| A bug took more than one try | One line in `memory/gotchas.md` (and a `learnings/` note if it needs more than a line) |
| Kiar corrects your work | A `learnings/` note: what went wrong, the rule, where it's enforced. If a script can check the rule, add the check and say so. Link it from gotchas.md |
| A decision not in the plan | `node scripts/vault.mjs adr "<title>"`, fill in Context / Decision / Consequences |
| A new note | From `templates/`, then one line in `Home.md` |
| Kiar says "forget X" | Delete the line. Don't soften it |

Before you say the vault is up to date: `node scripts/vault.mjs check` (broken links,
notes missing from Home.md). Vault edits go in the same commit as the work they describe.

## How to write

- Short plain sentences, the same voice as the commit titles. No secrets or keys.
- Frontmatter: `type`, `description` (one line), `updated: YYYY-MM-DD`; memory notes also `inject`.
- Wikilinks by note name: `[[0019-click-step]]`, `[[gotchas]]`. Rename or move notes with the
  Obsidian CLI (`obsidian rename`, `obsidian move`) so links update, never a plain `mv`.
- One topic per note, under ~80 lines. Code facts live in code: notes explain how things
  fit together and name the files, they don't copy code or config numbers.
- Keep injected notes small (the hook cuts at ~12k characters). Move detail into a
  non-injected note and leave one line pointing to it.
- Never touch `docs/.obsidian/` except to fix the config on purpose.
