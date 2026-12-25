# AI2 wave-1 defect fix: AI2-F3 (design note)

Plan: `.llm/defect-fix-plan.md` (claude/w40k-c1-cleanup 7a9621389), entry AI2-F3. Switch: C1's wave 0
(`godotDefect(ctx, id)`, `EngineSettings.godotDefects`, faithful by default). Status: BUILT on claude/w40k-ai2-charge-fight
(over C1 529cd5c9f): fix in `ai/src/phases/fight.ts`, `'AI2-F3'` in FIXED_DEFECT_IDS, test `ai/test/fight-fixed-ai2-f3.test.ts`.
Model: AI3's `.llm/defects/ai3-wave1.md` (claude/w40k-ai3-movement e7176ef16).

## AI2-F3: the AI melee-save fallback sends an empty save list, so no damage is applied

- Site: `ai/src/phases/fight.ts` decideFight, the P0-58 `APPLY_MELEE_SAVES` branch (marked
  `GODOT DEFECT AI2-F3`; Godot AIDecisionMaker.gd:20423-20433). Faithful pin:
  `ai/test/fight-unit.test.ts` "_decide_fight: APPLY_MELEE_SAVES only answers for an AI defender".
- Rule: 05.03 SAVE ROLLS, "The opposing player makes one save roll for each attack that wounded the target"
  (txt:801), then 05.04 INFLICT DAMAGE (txt:805).
- Fix (built): `if (godotDefect(c.engine, 'AI2-F3')) { Godot's empty APPLY_MELEE_SAVES } else { ALLOCATE_SAVES {} }`
  (the save overlay's auto mode, the same answer as the driver's `#answerAiDefenderSaves`), sent as the defender
  through `_ai_player_override` (the driver otherwise stamps the deciding seat as `player`).
- **Correction to the plan's "player: defender":** the defender is the owner of the `pending_melee_save_data`
  target. The deciding seat on the reachable path is the active FIGHTER's owner (the attacker), so neither
  `player` nor a stamped `player` names the defender.
- Reach (measured on the real player path, public `dispatch` only; superseding the first harness probe):
  - The engine pauses for melee saves only when it sees the defender as human (`staged.ts`
    `interactive_saves = isDefenderHumanPlayer && !autoAllocateWounds`). Engine seats marked AI: unreachable
    (every recorded game: 0 replays).
  - apps/game: the vs-AI room context is `lockstepContext(..., humanSeats [1])`, which marks seat 2 as AI in the
    engine; hot-seat / host / join are all-human. **So the shipped app does not reach this branch.**
  - Reached when one driver plays both seats over an engine context whose seats are human (driver isAi both,
    engine isAi none): P2's unit fights in P1's turn and wounds; the driver acts as the fighter's owner (P2):
    | Mode | AI answer | P1 models (11 wounds to save, 6+) |
    |---|---|---|
    | faithful | `APPLY_MELEE_SAVES {save_results_list: []}` as P2 | 6 -> 6 |
    | fixed | `ALLOCATE_SAVES {}` as P1 | 6 -> 0 |
  - With the driver playing only P1 (P2 human) in that engine-human setup the driver idles: the fighter step
    belongs to the human, and `#answerAiDefenderSaves` skips an active defender (d === active). Nobody answers
    P1's saves. Not reachable in apps/game either (same seat marking); noted for AI4 (driver owner).
- Test: `ai/test/fight-fixed-ai2-f3.test.ts` plays the fight through the engine's dispatch to that point:
  `faithful: AI2-F3` pins Godot's empty list from P2 (no model removed, activation ends); `fixed: AI2-F3` pins
  `ALLOCATE_SAVES` from P1 with `{}` and models removed. `ai/test/fight-unit.test.ts:145` unchanged.
- Re-baseline: none expected. No recorded game reaches the branch (engine seats are AI there). Gates in
  faithful mode: bench --check both roots, segment survey --check, replay-with-ai, AI suites.
- C1's answer: contexts built from a state carry its `meta.rules_profile`; new games stamp FIXED_DEFECT_IDS.
