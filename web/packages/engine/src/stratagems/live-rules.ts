// ctx.stratagemRules from the ported rules modules (src/stratagems/deps.ts
// lists the Godot queries). Added for the Charge phase (item 2.14): HEROIC
// INTERVENTION eligibility (is_unit_engaged), CRUSHING IMPACT / TANK SHOCK dice
// (make_rng, apply_mortal_wounds). Queries whose port needs more context
// (snap targets, ranged-weapon check, LoS, explosives, crushing impact,
// overwatch, mission locks) keep the UnportedRuleError defaults.

import type { EngineContext } from '../engine/context.ts';
import type { DiceRng } from '../rules/dice.ts';
import { checkUnitsInEngagementRange, isTargetWithinRangeInches, isUnitEngaged } from '../rules/engagement.ts';
import { applyMortalWounds } from '../damage/mortal-wounds.ts';
import type { Dict, StratagemRng, StratagemRules } from './deps.ts';

/** RulesEngine.RNGService as the stratagem layer calls it (roll_d6) over the engine's GodotRng. */
export interface LiveStratagemRng extends StratagemRng {
  readonly rng: DiceRng;
}

function wrap(rng: DiceRng): LiveStratagemRng {
  return { rng, roll_d6: (n: number) => rng.rollD6(n) };
}

/** The StratagemRules this engine can answer itself (merge into ctx.stratagemRules). */
export function liveStratagemRules(ctx: EngineContext): Partial<StratagemRules> {
  return {
    is_unit_engaged: (unitId: string, board: Dict) => isUnitEngaged(unitId, board),
    check_units_in_engagement_range: (u1: Dict, u2: Dict, board: Dict) => checkUnitsInEngagementRange(u1, u2, board),
    is_target_within_range_inches: (a: Dict, t: Dict, inches: number) => isTargetWithinRangeInches(a, t, inches),
    make_rng: () => wrap(ctx.seeds.make()),
    apply_mortal_wounds: (targetUnitId: string, mw: number, board: Dict, rng: StratagemRng) => {
      const dice = (rng as Partial<LiveStratagemRng>).rng ?? null;
      return applyMortalWounds({ ctx, state: board }, targetUnitId, mw, board, dice) as unknown as ReturnType<StratagemRules['apply_mortal_wounds']>;
    },
  };
}
