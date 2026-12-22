// Mortal wounds (checklist 2.4, rules/mortal-wounds). Ports of RulesEngine.gd:
//   16870 apply_mortal_wounds          (stratagems / codex; pool spill, wounded first)
//   10725 apply_mortal_wounds_to_unit  (06.02 allocation: Supa-glowy Fing, Conniving Runts, …)
//   3867  resolve_explosives_11e       (15.05 core stratagem)
//   3891  resolve_crushing_impact_11e  (15.06 core stratagem)
// resolve_krunchin_descent (:3928) is Codex: Orks (Taktikal Brigade / Bully
// Boyz / Da Big Hunt) and needs the engagement-range rules of item 2.2: Phase 3.
//
// Both apply paths mutate the board's target models as Godot does (the pool
// path through `models`, the 11e path through _materialize_allocation_11e).

import { dictOf, gdIntOf, get } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import type { Change } from '../core/diff.ts';
import type { HookEnv } from '../codex/hooks.ts';
import type { DiceRng } from '../rules/dice.ts';
import { gdFormat, str } from '../compat/format.ts';
import { arrOf } from '../missions/util.ts';
import { applyMortalWounds11e } from './allocation.ts';
import { applyDamageToUnitPool, materializeAllocation11e } from './damage.ts';
import { getUnitFnpVs, mortalWoundsAfterFnp, rollFeelNoPain } from './fnp.ts';
import { engineAutoPreference } from './casualty-preference.ts';

const isEmpty = (d: Dict): boolean => Object.keys(d).length === 0;
const unitOf = (board: Dict, id: string): Dict => dictOf(get(dictOf(get(board, 'units', {})), id, {}));

export interface MortalApplyResult {
  diffs: Change[];
  casualties: number;
  wounds_applied: number;
  fnp_rolls: number[];
}

/**
 * GODOT DEFECT (D-DMG-1, .llm/godot-defects-copied.md): the pool allocation
 * (_find_allocation_target_model) takes any wounded model first, then the
 * lowest index — a CHARACTER model can take mortal wounds before the other
 * models, against 06.02 (apply_mortal_wounds_to_unit gets this right). Used
 * by Deadly Demise, emergency-disembark hazards and stratagem mortal wounds.
 *
 * RulesEngine.apply_mortal_wounds: FNP vs mortal wounds (only when an rng is
 * given — Godot skips FNP for a null rng), then pool damage with the
 * defender's auto casualty preference. `env.state` must be the board.
 */
export function applyMortalWounds(env: HookEnv, targetUnitId: string, mortalWounds: number, board: Dict, rng: DiceRng | null): MortalApplyResult {
  const target = unitOf(board, targetUnitId);
  if (isEmpty(target)) return { diffs: [], casualties: 0, wounds_applied: 0, fnp_rolls: [] };
  const models = arrOf(get(target, 'models', [])) as Dict[];
  const fnp = getUnitFnpVs(target, false, true, env);
  let actual = mortalWounds;
  let fnpRolls: number[] = [];
  if (fnp > 0 && rng !== null) {
    const fr = rollFeelNoPain(mortalWounds, fnp, rng, (l) => env.ctx.logger.debug(l));
    actual = fr.wounds_remaining;
    fnpRolls = fr.rolls;
  }
  if (actual <= 0) return { diffs: [], casualties: 0, wounds_applied: 0, fnp_rolls: fnpRolls };
  const preferred = engineAutoPreference(target, { ctx: env.ctx, state: board });
  const dr = applyDamageToUnitPool(targetUnitId, actual, models, board, preferred, (l) => env.ctx.logger.debug(l));
  return { diffs: dr.diffs, casualties: dr.casualties, wounds_applied: actual, fnp_rolls: fnpRolls };
}

export interface MortalUnitResult {
  diffs: Change[];
  mortal_wounds: number;
  casualties: number;
  dice: Dict[];
}

/** RulesEngine.apply_mortal_wounds_to_unit: FNP vs mortal wounds, then 06.02 allocation. */
export function applyMortalWoundsToUnit(env: HookEnv, targetUnitId: string, mw: number, board: Dict, rng: DiceRng): MortalUnitResult {
  const result: MortalUnitResult = { diffs: [], mortal_wounds: mw, casualties: 0, dice: [] };
  const target = unitOf(board, targetUnitId);
  if (mw <= 0 || isEmpty(target)) return result;
  const left = mortalWoundsAfterFnp(target, mw, rng, result.dice, env);
  const out = applyMortalWounds11e(target, left, engineAutoPreference(target, { ctx: env.ctx, state: board }));
  materializeAllocation11e(result, target, targetUnitId, out.remaining, out.models_destroyed, (l) => env.ctx.logger.debug(l));
  result.casualties = out.models_destroyed.length;
  return result;
}

/** RulesEngine.resolve_explosives_11e (15.05): 6D6, each 4+ is a mortal wound on the target (06.02). */
export function resolveExplosives11e(env: HookEnv, targetUnitId: string, board: Dict, rng: DiceRng): Dict {
  const rolls = rng.rollD6(6);
  let mw = 0;
  for (const r of rolls) if (r >= 4) mw++;
  const result: Dict = { diffs: [], dice: [{ context: 'explosives_11e', rolls, mortal_wounds: mw }], mortal_wounds: mw, casualties: 0 };
  const target = unitOf(board, targetUnitId);
  if (mw > 0 && !isEmpty(target)) {
    const left = mortalWoundsAfterFnp(target, mw, rng, result.dice, env, false, 'explosives_11e');
    const out = applyMortalWounds11e(target, left, engineAutoPreference(target, { ctx: env.ctx, state: board }));
    materializeAllocation11e(result as { diffs: Change[] }, target, targetUnitId, out.remaining, out.models_destroyed);
    result.casualties = out.models_destroyed.length;
  }
  env.ctx.logger.debug(gdFormat('RulesEngine: [15.05] EXPLOSIVES vs %s — rolls %s -> %d mortal wound(s)', [targetUnitId, str(rolls), mw]));
  return result;
}

/**
 * RulesEngine.resolve_crushing_impact_11e (15.06): T dice for the unit — each 1
 * is a mortal wound on itself, each 5+ on the enemy (max 6 each); the enemy's
 * wounds resolve first.
 */
export function resolveCrushingImpact11e(env: HookEnv, unitId: string, targetUnitId: string, board: Dict, rng: DiceRng): Dict {
  const unit = unitOf(board, unitId);
  const target = unitOf(board, targetUnitId);
  const toughness = gdIntOf(get(dictOf(get(dictOf(get(unit, 'meta', {})), 'stats', {})), 'toughness', 6));
  const rolls = rng.rollD6(toughness);
  let selfMw = 0;
  let enemyMw = 0;
  for (const r of rolls) {
    if (r === 1) selfMw++;
    else if (r >= 5) enemyMw++;
  }
  selfMw = Math.min(selfMw, 6);
  enemyMw = Math.min(enemyMw, 6);
  const result: Dict = { diffs: [], dice: [{ context: 'crushing_impact_11e', rolls, self_mortals: selfMw, enemy_mortals: enemyMw }], self_mortals: selfMw, enemy_mortals: enemyMw, casualties: 0 };
  if (enemyMw > 0 && !isEmpty(target)) {
    const left = mortalWoundsAfterFnp(target, enemyMw, rng, result.dice, env, false, 'crushing_impact_11e');
    const out = applyMortalWounds11e(target, left, engineAutoPreference(target, { ctx: env.ctx, state: board }));
    materializeAllocation11e(result as { diffs: Change[] }, target, targetUnitId, out.remaining, out.models_destroyed);
    result.casualties += out.models_destroyed.length;
  }
  if (selfMw > 0 && !isEmpty(unit)) {
    const left = mortalWoundsAfterFnp(unit, selfMw, rng, result.dice, env, false, 'crushing_impact_11e');
    const out = applyMortalWounds11e(unit, left, engineAutoPreference(unit, { ctx: env.ctx, state: board }));
    materializeAllocation11e(result as { diffs: Change[] }, unit, unitId, out.remaining, out.models_destroyed);
    result.casualties += out.models_destroyed.length;
  }
  env.ctx.logger.debug(gdFormat('RulesEngine: [15.06] CRUSHING IMPACT %s vs %s — T%d rolls %s -> %d enemy / %d self mortal wound(s)', [unitId, targetUnitId, toughness, str(rolls), enemyMw, selfMw]));
  return result;
}
