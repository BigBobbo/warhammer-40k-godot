// Mortal wounds (checklist 2.4, rules/mortal-wounds). Ports of RulesEngine.gd:
//   16870 apply_mortal_wounds          (stratagems / codex; pool spill, wounded first)
//   10725 apply_mortal_wounds_to_unit  (06.02 allocation: Supa-glowy Fing, Conniving Runts, …)
//   3867  resolve_explosives_11e       (15.05 core stratagem)
//   3891  resolve_crushing_impact_11e  (15.06 core stratagem)
//   3932  resolve_krunchin_descent    (Codex: Orks 10e Taktikal Brigade / Bully Boyz /
//         Da Big Hunt; reached at 11e only by the core CRUSHING IMPACT's fall-through,
//         GODOT DEFECT D-STRAT-3: StratagemManager._apply_ork_sweep_effects)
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
import { isZero } from '../compat/f32.ts';
import { effectiveEngagementRangePx } from '../rules/engagement.ts';
import { modelPosPx } from '../rules/targeting-geometry.ts';
import { pxModelFromState } from '../rules/state-geometry.ts';
import { modelDistancePxPrepared, ENGAGEMENT_RANGE_VERTICAL_INCHES } from '../geometry/measure.ts';
import { truthy } from '../effects/variant.ts';
import { godotDefect } from '../engine/defects.ts';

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
  // GODOT DEFECT D-DMG-1 (copied; fix plan .llm/defect-fix-plan.md): faithful keeps the pool order below; fixed uses the 11e order.
  if (!godotDefect(env.ctx, 'D-DMG-1')) {
    // Fixed D-DMG-1 (06.02 allocation: a wounded non-CHARACTER model first, else a non-CHARACTER model, a CHARACTER
    // last): the order apply_mortal_wounds_to_unit uses, one mortal wound at a time (each spills to the next model).
    const res = { diffs: [] as Change[] };
    const out = applyMortalWounds11e(target, actual, preferred);
    materializeAllocation11e(res, target, targetUnitId, out.remaining, out.models_destroyed, (l) => env.ctx.logger.debug(l));
    return { diffs: res.diffs, casualties: out.models_destroyed.length, wounds_applied: actual, fnp_rolls: fnpRolls };
  }
  // GODOT DEFECT D-DMG-1 (copied; fix plan .llm/defect-fix-plan.md): the pool takes any wounded model, then the lowest index (a CHARACTER can be first).
  const dr = applyDamageToUnitPool(targetUnitId, actual, models, board, preferred, (l) => env.ctx.logger.debug(l));
  return { diffs: dr.diffs, casualties: dr.casualties, wounds_applied: actual, fnp_rolls: fnpRolls };
}

/**
 * Mortal wounds on an Attached unit, the bodyguard first then its characters (06.02: "resolve ... for each of those
 * mortal wounds, until ... inflicted or that unit is destroyed"; 24.12 Feel No Pain: "Each time a model with this ability
 * would lose a wound, roll one D6"): each mortal wound is resolved against the current component one at a time, with that
 * component's own FNP (and its own RNG), until the component has no wounds left; the rest go to the next component.
 * The fixed-mode path of GODOT DEFECT Z5-A1 (SMAbilitiesA._mortal_wounds / SMCodexBAction._mortal_wounds), whose
 * Godot shape rolls FNP only for the first component, for every mortal wound at once, and spills post-FNP wounds.
 */
export function applyMortalWoundsSpilling(env: HookEnv, componentIds: readonly string[], mortalWounds: number, board: Dict): { diffs: Change[]; casualties: number } {
  const out = { diffs: [] as Change[], casualties: 0 };
  let remaining = mortalWounds;
  for (const gid of componentIds) {
    if (remaining <= 0) break;
    const u = unitOf(board, gid);
    if (isEmpty(u)) continue;
    let pool = 0;
    for (const m of arrOf(get(u, 'models', [])) as Dict[]) if (m.alive !== false) pool += gdIntOf(m.current_wounds ?? m.wounds ?? 1);
    if (pool <= 0) continue;
    const fnp = getUnitFnpVs(u, false, true, env);
    const rng = env.ctx.seeds.make();
    let lost = 0;
    let consumed = 0;
    while (consumed < remaining && lost < pool) {
      consumed++;
      if (fnp > 0 && rollFeelNoPain(1, fnp, rng, (l) => env.ctx.logger.debug(l)).wounds_prevented > 0) continue;
      lost++;
    }
    if (lost > 0) {
      const res = applyMortalWounds({ ctx: env.ctx, state: board }, gid, lost, board, null);
      out.diffs.push(...res.diffs);
      out.casualties += res.casualties;
    }
    remaining -= consumed;
  }
  return out;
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

/**
 * RulesEngine.resolve_krunchin_descent (KRUNCHIN' DESCENT, Taktikal Brigade): one D6 per
 * model of the unit within Engagement Range of the enemy unit (er_only; every
 * alive placed model otherwise) plus bonus dice; each roll >= threshold is a mortal
 * wound on the enemy (max 6), after Feel No Pain, 06.02 allocation. CRUSHING IMPACT
 * (Bully Boyz) reuses it with threshold 5 (4 while a Waaagh! is active).
 */
export function resolveKrunchinDescent(env: HookEnv, unitId: string, targetUnitId: string, board: Dict, rng: DiceRng, threshold = 4, erOnly = true, bonusDice = 0): Dict {
  const unit = unitOf(board, unitId);
  const target = unitOf(board, targetUnitId);
  let diceCount = 0;
  for (const model of arrOf(get(unit, 'models', [])) as Dict[]) {
    if (!truthy(get(model, 'alive', true))) continue;
    const pos1 = modelPosPx(model);
    if (isZero(pos1)) continue;
    if (!erOnly) {
      diceCount++;
      continue;
    }
    for (const enemyModel of arrOf(get(target, 'models', [])) as Dict[]) {
      if (!truthy(get(enemyModel, 'alive', true))) continue;
      const pos2 = modelPosPx(enemyModel);
      if (isZero(pos2)) continue;
      // Measurement.is_in_engagement_range_shape_aware(model, enemy_model, _get_effective_engagement_range_rules(pos1, pos2, board))
      const er = effectiveEngagementRangePx(pos1, pos2, board);
      if (modelDistancePxPrepared(pxModelFromState(model), pxModelFromState(enemyModel)) > er * 40) continue;
      if (Math.abs(Number(get(model, 'elevation', 0.0)) - Number(get(enemyModel, 'elevation', 0.0))) > ENGAGEMENT_RANGE_VERTICAL_INCHES) continue;
      diceCount++;
      break;
    }
  }
  diceCount += Math.max(bonusDice, 0);
  const rolls = diceCount > 0 ? rng.rollD6(diceCount) : [];
  let mw = 0;
  for (const r of rolls) if (r >= threshold) mw++;
  mw = Math.min(mw, 6);
  const result: Dict = { diffs: [], dice: [{ context: 'krunchin_descent', rolls, mortal_wounds: mw }], mortal_wounds: mw, models_in_er: diceCount, casualties: 0 };
  if (mw > 0 && !isEmpty(target)) {
    const left = mortalWoundsAfterFnp(target, mw, rng, result.dice, env, false, 'krunchin_descent');
    const out = applyMortalWounds11e(target, left, engineAutoPreference(target, { ctx: env.ctx, state: board }));
    materializeAllocation11e(result as { diffs: Change[] }, target, targetUnitId, out.remaining, out.models_destroyed);
    result.casualties = out.models_destroyed.length;
  }
  env.ctx.logger.debug(gdFormat("RulesEngine: KRUNCHIN' DESCENT %s vs %s — %d model(s) in ER, rolls %s -> %d mortal wound(s)", [unitId, targetUnitId, diceCount, str(rolls), mw]));
  return result;
}
