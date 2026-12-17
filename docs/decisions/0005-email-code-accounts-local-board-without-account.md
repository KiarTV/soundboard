# 0005: Email code accounts, local board without account

Date: 2026-12-17 · Status: accepted · Replaces the login and approval parts of 0003

## Context
Kiar wants the app usable by anyone, not only his Discord friends: no login wall, and an
account that is just an email address.

## Decision
- Without an account the app is a local soundboard: dropped files are copied into
  `%APPDATA%\soundboard\sounds` and play like any other sound.
- Signing in is passwordless: `signInWithOtp` mails a code, `verifyOtp({ type: "email" })`
  signs in. A first code creates the account. No browser and no deep link, so
  `tauri-plugin-deep-link` and the `soundboard://` scheme are gone.
- Any signed-in user reads the shared library. `profiles.approved` now means "may share":
  only approved users upload, through "Share with everyone" on one of their own sounds.
  Kiar (role `admin`) allows or stops sharing per person.
- Profiles hold the email, so only the user and the admin can read them.

## Consequences
- The email templates "Magic link" and "Confirm sign up" must contain `{{ .Token }}`, and
  real users need custom SMTP: Supabase's built-in mailer only sends to the project team
  and is heavily rate limited. Both are dashboard settings, not migrations.
- Anyone who signs up can download the whole library, which costs egress on the free tier.
