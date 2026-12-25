# Networked Heroic Intervention move: stale buttons (Y1 seq 205), fix for epic-bell 872fa4481

- Patch: `.llm/patches/z2-hi-move-stale-on-872fa4481.patch`. Apply with `git apply` on 872fa4481. It's the same change as a9c777354 on claude/w40k-z2-ork-stratagems, with the changelog fragment as a new file (z2-hi-move-prompt.json; the earlier z2-hi-prompt.json is already folded on epic-bell).
- Root cause: the room keeps the heroic_intervention decision open until APPLY / ABORT. The board's room-decision fallback (since 86f53bab0, 2026-12-22: "the local copy refuses every answer = a lagging state, offer them anyway") then re-offered every Leap / Fray / No HI answer. Separately, ChargePhase's path-less APPLY_HEROIC_INTERVENTION_MOVE template was a unit-action button. This predates 8483d4056; Y1's run is the first to reach a successful online HI.
- Fix: no fallback while F.heroicInterventionMove(state) is pending, and an answerless room decision isn't drawn. asDispatchable drops the path-less APPLY template. The #hi-move panel (Select / Snap to Contact / Confirm Charge Moves) and "Heroic Intervention fails" (ABORT) remain, as Godot's.
- Test: board e2e (main suite, D+P). Seat P1 of an in-page @w40k/net Room on hi_pretrigger: P2's END_CHARGE through the room, Into the Fray by a real click, the unit selected, then no stale buttons.
  - Before (872fa4481 + test only): FAIL, 10 stale buttons plus the Apply template (`e2e-before-872fa4481-desktop.txt`, the only failure).
  - After (872fa4481 + patch): PASS phone 861/0, desktop 932/0 (`e2e-after-patch-on-872fa4481.txt`); board units 473/0; tsc clean.
- Screenshots: `before-872fa4481.png` (the stale Leap / Fray list and the Apply template), `after-a9c777354.png` (only the move's controls).
