# z4-on-cp19-9edef6269.patch

The resolved cp19 merge of `claude/w40k-z4-custodes-stratagems` (1621181df) with cp19 (9edef6269), for the wave-10
train: `git diff --binary 9edef6269 9ffecdb44`, where 9ffecdb44 is the merged tree. Apply on cp19 or later with
`git apply --3way --binary`. Alternatively merge 1621181df and take this patch's side for the 15 conflicted files.

The 15 conflicts:
- whatif: render.ts, controller.ts, package.json, board.ts (stays deleted; render.ts imports legal.ts) and e2e-ai.ts
  (end phases from the board panel, `endPhase` helper);
- board demo/main.ts (union of &enh/&fixed and &undeploy);
- defects.ts, godot-defects-lint.test.ts, net/room.ts, the builder's e2e-custodes-codex-game.ts and the threat PNGs
  (cp19's side, except FIXED_DEFECT_IDS, which keeps Z4-5/6/7);
- engine/test/fixtures/godot-save-goldens.json.gz, regenerated with Godot (`export_save_goldens.gd`). It equals cp19's
  apart from the export timing / commit fields, so taking cp19's copy is equivalent.

There are 3 follow-ups beyond the conflicts:
1. Two cp19 tests in whatif/test/board-files.test.ts used the old what-if board.ts helpers, which this branch removed
   when the board moved to @w40k/board. They are rewritten on the board:
   - the attached character → flows.actingUnit / attachedCharacters;
   - describeActions → unitMoveActions.
2. Option move lines. cp19 shows lines such as "Battlewagon: normal move 4.0\"". For moves made on the board, the line
   now comes from the engine's finished move (active_moves mode + model_distances): see legal.ts confirmedMoveLine /
   withMoveLines, and controller.ts trackMoveLines.
   - The step list gives each step data-type="<action type>".
   - board-drive.ts counts the confirmed moves by that attribute.
   - e2e.ts checks the line in the browser.
3. defects.ts drops Y6-13 and Z1-KR1 from GODOT_DEFECT_IDS, as cp19 does. Neither has code here; they return with
   their owner branches.

Gates on the merged tree:
- tsc clean; lint 0 errors; codex-hooks up to date.
- Package tests: engine 4858/4858, board 375, sim 90, net 64, ui-kit 152, game-test 24, whatif 40.
- e2e: whatif e2e and e2e-ai PASS; board e2e 1427 PASS / 0 FAIL.
- Merge checks equal cp19's.
- test:tools: only the 2 deploy-paths failures, which cp19 itself has (fixed in the train by SIM cefadf0fd and C1
  fb0eee29b).
