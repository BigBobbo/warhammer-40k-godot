// Stratagem windows and FIRE OVERWATCH (AIDecisionMaker.gd) — one copy each:
//   decide_window_stratagem, _decide_fire_overwatch_window_11e,
//   _snap_expected_damage_11e, the defensive scorers, _estimate_unit_value:
//     src/reactive/window.ts (AI4; reproduces all 1,606 recorded
//     ai_window_decisions, test/window-oracle.test.ts);
//   evaluate_fire_overwatch, _decline_fire_overwatch, _count_unit_ranged_shots:
//     src/reactive/evaluators.ts (AI4).
// This module (AI1's entry point for the shooting slice) re-exports them.
export { decideWindowStratagem, decideFireOverwatchWindow11e, snapExpectedDamage11e, scoreDefensiveEffects, scoreDefensiveStratagemTarget, estimateUnitValue } from './window.ts';
export { evaluateFireOverwatch, declineFireOverwatch, countUnitRangedShots } from './evaluators.ts';
