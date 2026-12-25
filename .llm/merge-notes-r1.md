# R1 merge notes (things a merge must do, not just resolve)

## Replays recorder × Y1's Continue in single-player in the same Room (Y1 02eca7c6b; R1 7acf06cd8) — DONE 2026-12-25 (e2e/continue-replay.ts)
When R1's replay recorder (web/apps/game src/core/replay.ts, play.ts startRecording / saveReplay) meets Y1's
`StartOptions.continueFrom` in one tree — R1 does this merge (agreed with Y1, 2026-12-24):
- `PlayScreen.startNew(state, host, start)`: `await this.startRecording(start.continueFrom !== undefined)` (resume the
  same room id's recording; a fresh one would overwrite it).
- `continueAlone()`: hand the old screen's `recorder` to the new screen (PlayDeps.continueVsAi gets it, or the old
  screen awaits `saveReplay()` before `close()`), and null it on the old screen so close() does not save it again.
- Test: replays e2e or run.ts continue block: after Continue, the Replays list has ONE row for the room, its last
  step hash = the continued room's hash (no restart at seq 0, no gap entry).

## R1-8 / R1-9 — APPLIED (2026-12-25, after the wave-10 end: d07d9baf7 R1-8, 14a64e8b3 R1-9 on epic-bell a7d4ea926)
