# 0002: Bundle VB-Cable as the virtual mic

Date: 2026-12-16 · Status: accepted

## Context
Only a driver can make a mic device on Windows. Options: bundle VB-Cable, bundle the
MIT Virtual Audio Driver, build our own from SysVAD, an APO on the real mic, or inject
into Discord/game processes.

## Decision
Bundle the VB-Cable installer (allowed when the app credits VB-Audio and offers a donate
link). The app plays the mix into `CABLE Input`; friends pick `CABLE Output` as their mic.
No own driver (EV cert + attestation signing), no APO (runs in the audio engine, breaks
on driver updates), never process injection (anti-cheat flags it).

## Consequences
- One admin prompt on install, maybe a reboot; setup wizard handles it (Phase 5).
- The VirtualDrivers MIT driver stays an option to evaluate later.
- Discord noise suppression can eat sounds; the wizard tells users to set it to Standard or off.
