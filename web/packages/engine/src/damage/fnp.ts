// Feel No Pain and half damage (checklist 2.4, rules/fnp).
// Port of RulesEngine.gd:16699-16869 (get_unit_fnp … roll_feel_no_pain) and
// :9945 get_named_fnp.
//
// Codex grants go through hooks (no-op for codex-free armies):
//   unit_fnp       CustodesDetachments.unit_fnp, SMAbilitiesC.unit_fnp   (:16715-16716)
//   fnp_vs         CustodesKatah.fnp_vs, SMAbilitiesA.fnp_vs             (:16755, :16763)
//   fnp_vs_mortal  SWCodex11e / SMCodex11e .fnp_vs_mortal                (:16758, :16760)
//   conditional_fnp SMAbilitiesB.conditional_fnp                         (:16761)
// Godot combines every codex value with _better_fnp (lowest positive wins).
// The generated hook kinds for these are 'sum'; with one implementation
// registered (or none, Phase 2) that equals Godot. HOOK-KIND GAP (for Phase 3):
// two implementations of one of these hooks must not be summed — either one
// call per implementation or a min-positive combination is needed.

import { arrOf, dictOf, gdIntOf, get, isDict } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import { getEffectFnp, getEffectFnpPsychicMortal } from '../effects/query.ts';
import type { HookEnv } from '../codex/hooks.ts';
import type { DiceRng } from '../rules/dice.ts';
import { isValidInt, toInt } from '../compat/strings.ts';
import { gdFormat, str } from '../compat/format.ts';

const metaOf = (u: Dict): Dict => dictOf(get(u, 'meta', {}));
const isEmpty = (d: Dict): boolean => Object.keys(d).length === 0;

/** RulesEngine.get_named_fnp: the best "Feel No Pain X+" datasheet ability (2..6), 0 if none. */
export function getNamedFnp(unit: Dict): number {
  let best = 0;
  for (const ab of arrOf(get(metaOf(unit), 'abilities', []))) {
    let nm = '';
    if (typeof ab === 'string') nm = ab;
    else if (isDict(ab)) nm = str(get(ab, 'name', ''));
    nm = nm.trim().toLowerCase();
    if (!nm.startsWith('feel no pain ')) continue;
    const digits = nm.substring(13).replaceAll('+', '').trim();
    if (isValidInt(digits) && toInt(digits) >= 2 && toInt(digits) <= 6) best = best === 0 ? toInt(digits) : Math.min(best, toInt(digits));
  }
  return best;
}

/** RulesEngine._better_fnp: the lower positive value (0 = none). */
export function betterFnp(a: number, b: number): number {
  if (a <= 0) return b;
  if (b <= 0) return a;
  return Math.min(a, b);
}

/** RulesEngine.get_unit_fnp: unconditional FNP (stats.fnp, named ability, effect flag, codex grants). */
export function getUnitFnp(unit: Dict, env: HookEnv): number {
  let baseFnp: any = get(dictOf(get(metaOf(unit), 'stats', {})), 'fnp', 0);
  const named = getNamedFnp(unit);
  if (named > 0 && (gdIntOf(baseFnp) <= 0 || named < gdIntOf(baseFnp))) baseFnp = named;
  let effectFnp = getEffectFnp(unit);
  effectFnp = betterFnp(effectFnp, env.ctx.codex.minPositive('unit_fnp', env, unit));
  if (baseFnp > 0 && effectFnp > 0) return Math.min(baseFnp, effectFnp);
  if (effectFnp > 0) return effectFnp;
  if (baseFnp > 0) return baseFnp;
  return 0;
}

/** RulesEngine._conditional_fnp: FNP grants that need a psychic attack or a mortal wound. */
export function conditionalFnp(unit: Dict, isPsychic: boolean, isMortal: boolean, env: HookEnv): number {
  if (!isPsychic && !isMortal) return 0;
  let best = gdIntOf(getEffectFnpPsychicMortal(unit));
  // CustodesKatah.fnp_vs (:16755) and SMAbilitiesA.fnp_vs (:16763) share the hook `fnp_vs` (kind min_positive = _better_fnp).
  const fnpVs = env.ctx.codex.minPositive('fnp_vs', env, unit, isPsychic, isMortal);
  best = betterFnp(best, fnpVs);
  if (isMortal) best = betterFnp(best, env.ctx.codex.minPositive('fnp_vs_mortal', env, unit));
  best = betterFnp(best, gdIntOf(env.ctx.codex.sum('conditional_fnp', env, unit, isPsychic, isMortal)));
  return best;
}

/** RulesEngine.get_unit_fnp_vs: best of the unconditional and the conditional FNP for this attack kind. */
export function getUnitFnpVs(unit: Dict, isPsychic: boolean, isMortal: boolean, env: HookEnv): number {
  return betterFnp(getUnitFnp(unit, env), conditionalFnp(unit, isPsychic, isMortal, env));
}

/** RulesEngine.get_unit_fnp_for_attack (T-016 wrapper). */
export function getUnitFnpForAttack(unit: Dict, isPsychicOrMortal: boolean, env: HookEnv): number {
  return getUnitFnpVs(unit, isPsychicOrMortal, isPsychicOrMortal, env);
}

/** RulesEngine.get_model_fnp (MA-28): the model profile's stats_override.fnp, else the unit's. */
export function getModelFnp(unit: Dict, model: Dict, env: HookEnv): number {
  const unitFnp = getUnitFnp(unit, env);
  if (isEmpty(model)) return unitFnp;
  const modelType = get<unknown>(model, 'model_type', '');
  if (modelType === '') return unitFnp;
  const profiles = dictOf(get(metaOf(unit), 'model_profiles', {}));
  if (!Object.hasOwn(profiles, str(modelType))) return unitFnp;
  const overrideFnp = get<any>(dictOf(get(dictOf(profiles[str(modelType)]), 'stats_override', {})), 'fnp', -1);
  if (overrideFnp < 0) return unitFnp;
  if (overrideFnp === 0) return 0;
  const effectFnp = getEffectFnp(unit);
  if (effectFnp > 0) return Math.min(overrideFnp, effectFnp);
  return overrideFnp;
}

/** RulesEngine.get_model_fnp_vs. */
export function getModelFnpVs(unit: Dict, model: Dict, isPsychic: boolean, isMortal: boolean, env: HookEnv): number {
  return betterFnp(getModelFnp(unit, model, env), conditionalFnp(unit, isPsychic, isMortal, env));
}

/** RulesEngine.get_unit_half_damage: meta.stats.half_damage (the raw value; callers test truthiness). */
export function getUnitHalfDamage(unit: Dict): boolean {
  return get(dictOf(get(metaOf(unit), 'stats', {})), 'half_damage', false) as boolean;
}

/** RulesEngine.apply_half_damage: ceil(damage / 2). */
export function applyHalfDamage(damage: number): number {
  return Math.ceil(damage / 2.0);
}

export interface FnpRoll {
  rolls: number[];
  fnp_value: number;
  wounds_prevented: number;
  wounds_remaining: number;
}

/** RulesEngine.roll_feel_no_pain: one d6 per wound (one roll_d6(n) draw); >= fnp prevents it. */
export function rollFeelNoPain(woundsToLose: number, fnpValue: number, rng: DiceRng, log?: (line: string) => void): FnpRoll {
  const rolls = rng.rollD6(woundsToLose);
  let prevented = 0;
  for (const r of rolls) if (r >= fnpValue) prevented++;
  log?.(gdFormat('RulesEngine: Feel No Pain %d+ — rolled %s, prevented %d/%d wounds', [fnpValue, str(rolls), prevented, woundsToLose]));
  return { rolls, fnp_value: fnpValue, wounds_prevented: prevented, wounds_remaining: woundsToLose - prevented };
}

/**
 * RulesEngine.mortal_wounds_after_fnp: the mortal wounds left after the best
 * FNP vs a mortal wound; appends a feel_no_pain block to `dice` when rolled.
 * Godot falls back to an unseeded make_rng() when rng is null: the engine
 * always passes one.
 */
export function mortalWoundsAfterFnp(unit: Dict, mortalWounds: number, rng: DiceRng, dice: Dict[], env: HookEnv, isPsychic = false, source = 'mortal_wounds'): number {
  if (mortalWounds <= 0 || isEmpty(unit)) return mortalWounds;
  const fnp = getUnitFnpVs(unit, isPsychic, true, env);
  if (fnp <= 0) return mortalWounds;
  const fr = rollFeelNoPain(mortalWounds, fnp, rng, (l) => env.ctx.logger.debug(l));
  dice.push({ context: 'feel_no_pain', source, rolls: fr.rolls, fnp_value: fnp, wounds_prevented: fr.wounds_prevented, wounds_remaining: fr.wounds_remaining, total_wounds: mortalWounds });
  env.ctx.logger.debug(gdFormat('RulesEngine: %s vs %s — Feel No Pain %d+ prevented %d of %d mortal wound(s)', [source, str(get(unit, 'id', '?')), fnp, fr.wounds_prevented, mortalWounds]));
  return fr.wounds_remaining;
}
