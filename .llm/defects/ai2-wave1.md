# AI2 wave-1 defect fix: AI2-F3 (design note)

Plan: `.llm/defect-fix-plan.md` (claude/w40k-c1-cleanup 7a9621389), entry AI2-F3. Switch: C1's wave 0
(`godotDefect(ctx, id)`, `EngineSettings.godotDefects`, faithful by default). Status: waiting for wave 0.
Model: AI3's `.llm/defects/ai3-wave1.md` (claude/w40k-ai3-movement e7176ef16).

## AI2-F3: the AI melee-save fallback sends an empty save list, so no damage is applied

- Site: `ai/src/phases/fight.ts` decideFight, the P0-58 `APPLY_MELEE_SAVES` branch (marked
  `GODOT DEFECT (AI2-F3)`; Godot AIDecisionMaker.gd:20423-20433). Faithful pin:
  `ai/test/fight-unit.test.ts` "_decide_fight: APPLY_MELEE_SAVES only answers for an AI defender".
- Rule: 05.03 SAVE ROLLS, "The opposing player makes one save roll for each attack that wounded the target"
  (txt:801), then 05.04 INFLICT DAMAGE (txt:805).
- Fix: one added line, `if (!godotDefect(c.engine, 'AI2-F3')) return { type: 'ALLOCATE_SAVES',
  player: pendingSavesDefender(snapshot) || meleeOpponent, payload: {} }` (the save overlay's auto mode,
  the same answer the driver's `#answerAiDefenderSaves` sends). The text is in `drafts/ai2-f3.patch.md`.
  The faithful branch is the current code, so the faithful default is byte-identical.
- **Correction to the plan's "player: defender":** the defender must be read from
  `pending_melee_save_data` (target owner), not taken as `meleeOpponent`. On the reachable path (below) the AI
  defender IS the deciding `player` (the active player), so `meleeOpponent` would name the attacker.
- Reach (measured, not just traced; probe over `engine/test/support/fight-harness.ts` + `AiDriver`):
  - The engine pauses for melee saves only when it sees the defender as human (`staged.ts`
    `interactive_saves = isDefenderHumanPlayer && !autoAllocateWounds`). So with engine seats marked AI the
    branch is unreachable (as in every recorded game: 0 replays).
  - With engine seats human and a driver playing a seat (rooms, per-seat / worker drivers):
    | Fighter | Defender (AI driver) | Driver answer | Target models |
    |---|---|---|---|
    | P2 (human or AI), not active | P1, active | decideFight fallback: `APPLY_MELEE_SAVES {save_results_list: []}` | 6 → 6 (wounds lost) |
    | P1, active | P2, not active | `#answerAiDefenderSaves`: `ALLOCATE_SAVES {}` | 6 → 2 |
  - So the defect bites whenever an AI-driven active player is charged/fought by the other player's unit in a
    room-style game. That is an ordinary case for online human-vs-AI rooms, not a corner.
- Test (drafted, `drafts/fight-fixed-ai2-f3.test.ts` → `ai/test/`): `faithful: AI2-F3` pins Godot's empty
  list (no model removed, activation ends); `fixed: AI2-F3` pins `ALLOCATE_SAVES` from P1 with `{}` and
  that failed saves remove models. Both verified green (2/2), with `fight-unit` + `ai-defender-saves`
  24/24, with the fix emulated by a temporary flag (reverted). It needs a `withDefectFixed(eng, id)` helper
  in `ai/test/support/defects.ts` written against C1's API (AI3's draft uses the same name).
- Re-baseline: none expected. No recorded game reaches the branch (engine seats are AI there). Gates in
  faithful mode: bench --check both roots, segment survey --check, replay-with-ai, AI suites.
- Open question to C1: is the room/per-seat driver context opted into `RULES_FIXED`? If not, the fix does not
  reach the path above until it is (the AI reads the set through its engine context).
