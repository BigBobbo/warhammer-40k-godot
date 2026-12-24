# AI3 wave-1 defect fixes: AI3-1, AI3-RI1 (design note)

Plan: `.llm/defect-fix-plan.md` (claude/w40k-c1-cleanup 7a9621389). Switch: C1's wave 0
(`godotDefect(ctx, id)`, `EngineSettings.godotDefects`, faithful by default). Status: waiting for wave 0.

## AI3-1 — Rapid Ingress alternates validated with the unit's own reserve_type

- Site: `ai/src/phases/movement-reactive.ts` evaluateRapidIngress, the alternates loop
  (`isValidReinforcementPosition(..., reserveType, ...)`, marked `GODOT DEFECT AI3-1`).
- Rule: 24.09 DEEP STRIKE — an ingress move (20.04) of a unit with Deep Strike "can be set up anywhere on the
  battlefield that is more than 8" horizontally from all enemy units, even if that is within your opponent's
  deployment zone"; 20.04 (strategic reserves) — wholly within the set-up distance of an edge, more than 8"
  from enemies, not in the opponent's zone before round 3.
- Fix: `godotDefect(c.engine, 'AI3-1') ? reserveType : tryType` (the type being tried). One expression;
  candidate order, scoring and RNG untouched. Faithful default byte-identical (the faithful branch is the
  current code).
- Reach (measured, not just traced): the alternate path is reached in an ordinary case. On
  cf_g01_cvo_disruption_vs_disruption_1_4001's final board, a 5-model strategic-reserves Custodian Guard with
  Deep Strike (P2-80: tries 'deep_strike' first) fails candidate 0. Godot then keeps the first alternate that
  ALSO passes the strategic-reserves edge check: model 0 at (66.5, 190). The fixed path keeps the first Deep
  Strike-legal alternate: model 0 at (282.8, 1473.6), which the Movement phase's own
  PLACE_RAPID_INGRESS_REINFORCEMENT validation accepts (placement_type deep_strike).
- Test (drafted, `drafts/rapid-ingress-fixed-ai3-1.test.ts` → `ai/test/`): `faithful: AI3-1` pins Godot's
  pick; `fixed: AI3-1` pins the Deep Strike pick and the phase's acceptance. Both verified green with the
  fix emulated by a temporary flag (reverted); goes in once wave 0's switch exists (the test toggles it via
  a `withDefectFixed(eng, id)` helper to be written against C1's API).
- Re-baseline: none expected. No recorded AI-vs-AI game reaches the alternates (plan). Gates in faithful mode:
  bench --check both roots, segment survey --check, SIM mid-game 600/600, replay-with-ai 28/28, AI suites.

## AI3-RI1 — a refused Rapid Ingress placement holds a human active player forever

- Site: `ai/src/driver/reactive.ts` rapidIngress (marked `GODOT DEFECT AI3-RI1`, a121f9821): with a HUMAN
  active player, the placement is checked on a copy (AiDriver.validateOnCopy) before USE, and the AI declines
  when the phase would refuse it. Today this guard is unconditional.
- Rule: 15.07 / 20.04 (the ingress set-up), 03.03 coherency; the stall is a Godot engine/AI interplay bug.
- Open question to C1 (asked): does the guard go behind the switch — faithful (default) = no guard, Godot's
  stall; real games (RULES_FIXED) get it — or does it stay unconditional, with the id only noting it?
  Option A keeps "faithful = Godot" strict, but any human-vs-AI context built with createContext({}) stalls
  until the app opts into RULES_FIXED. `ai/test/rapid-ingress-no-stall.test.ts` then moves its two
  human-active cases to fixed mode and adds a faithful case pinning the stall (USE + refused PLACE).
- AI4-RI-PLACE (AI4, wave 4) widens the same check to every seat when switched off.
