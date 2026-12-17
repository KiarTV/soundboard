# 0003: One shared library on Supabase, Discord login, admin approval

Date: 2026-12-16 · Status: accepted; login and approval replaced by 0005

## Context
Kiar and his friends want one board everyone can upload to, for €0 a month.

## Decision
Own Supabase project on the free tier: Discord OAuth (PKCE via a `soundboard://auth`
deep link), Postgres tables `profiles` and `sounds`, a private Storage bucket, Realtime
on `sounds`. New logins start unapproved; Kiar (role `admin`) approves friends. Members
read everything and upload; uploaders edit and delete their own sounds, the admin any.
RLS enforces all of it. Changes only as migrations via the Supabase MCP.

## Consequences
- Supabase is used for login, the list and downloads, never during playback; sounds are
  cached locally per client.
- Free tier limits (1 GB storage, 5 GB egress a month) cap the library at thousands of sounds.
- Hotkeys and favorites stay local in `settings.json`.
