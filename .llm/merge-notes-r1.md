# R1 merge notes (things a merge must do, not just resolve)

## Replays recorder × Y1's Continue in single-player in the same Room (Y1 02eca7c6b; R1 7acf06cd8)
When R1's replay recorder (web/apps/game src/core/replay.ts, play.ts startRecording / saveReplay) meets Y1's
`StartOptions.continueFrom` in one tree — R1 does this merge (agreed with Y1, 2026-12-24):
- `PlayScreen.startNew(state, host, start)`: `await this.startRecording(start.continueFrom !== undefined)` (resume the
  same room id's recording; a fresh one would overwrite it).
- `continueAlone()`: hand the old screen's `recorder` to the new screen (PlayDeps.continueVsAi gets it, or the old
  screen awaits `saveReplay()` before `close()`), and null it on the old screen so close() does not save it again.
- Test: replays e2e or run.ts continue block: after Continue, the Replays list has ONE row for the room, its last
  step hash = the continued room's hash (no restart at seq 0, no gap entry).

## R1-8 (save/load: a unit destroyed without damage stays destroyed) — apply right after the post-train epic-bell merge
Coordinator, 2026-12-24: R1 applies it (the train does not). `git am .llm/patches/r1-8-r1-9-on-epic-bell-778a2940b/*.patch` (R1-8, then R1-9: a fight-on-death pending model survives save/load; coordinator OK'd R1-9 2026-12-24)
(commit 7b54de829 on epic-bell 778a2940b: defects.ts R1-8 in GODOT_DEFECT_IDS + FIXED_DEFECT_IDS, serializer.ts
validateUnitData, test/save-dead-reserves-r1-8.test.ts, defect-fix-plan §5 + §E, godot-defects-copied R1-8, fragment).
Then delete the patch directory, re-run the gates (engine / net / board / ai / apps/game suites, tsc -b, lint, test:tools)
and send the coordinator BOTH SHAs. AI4 reverted AI4-RESERVES-WOUNDS (983c91ba0): R1-8 is the only fix (no cross-reference).
