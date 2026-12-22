// Effect queries (EffectPrimitives.gd:611-960): what the rules read from a
// unit's `flags`. Godot folds codex contributions into several of them through
// late-loaded codex scripts (`_ork_abilities().defence_mods_now(unit)`, …);
// here those are codex hooks (src/codex/hooks.ts), called only when an `env`
// (injected context + live state) is given. Without one, or with no codex
// registered, every hook returns its neutral value: the codex-free result.
//
// Hook sites (Godot line -> hook, combination):
//   619/623  get_effect_invuln          defence_mods_now (first)  .invuln
//   735      minus_one_wound_defense    incoming_minus_one_wound (any)
//   749/750  get_effect_worsen_ap       defence_mods_now .ap_worsen; 751 ap_worsen (sum)
//   799/800  get_effect_minus_damage    defence_mods_now .damage_minus; 802/804 damage_minus (sum)
//   820-823  fall_back_and_shoot        fall_back_allows_shoot (any), grants (any)
//   831-834  fall_back_and_charge       fall_back_allows_charge (any), grants
//   842-848  advance_and_charge         advance_allows_charge (any), grants
//   855-859  advance_and_shoot          ranged_attacks_have_assault (any), grants
//   891      _cus11e_grants             grants (any)
//   896-899  reroll_charge              charge_reroll_source (first, ""), reroll_source (first, "")
//   904/905  reroll_advance             advance_reroll_source (first), reroll_source
// PHASE 3 NOTE: Godot reads `defence_mods_now` from TWO codex modules (Orks,
// Custodes) and keeps the best value (lowest invuln, highest AP worsen / -D),
// and takes the max (not the sum) of the `damage_minus` / `ap_worsen` modules.
// The hook registry combines those as `first` / `sum`; with one implementation
// registered the result is the same. Phase 3 must check this when a second
// implementation is registered for the same unit.

import type { HookEnv } from '../codex/hooks.ts';
import * as V from './vocabulary.ts';
import { flagsOf, get, gtZero, isEmpty, truthy, vBool, vInt } from './variant.ts';
import type { Dict } from './variant.ts';

/** Context for the codex hooks; undefined = codex-free (no hooks). */
export type EffectEnv = HookEnv | undefined;

type Unit = Dict;

function flag(unit: Unit, name: string, dflt: unknown): any {
  return get(flagsOf(unit), name, dflt);
}

/**
 * The codex defence_mods_now dicts in Godot's order: EffectPrimitives asks
 * OrkAbilities11e, then CustodesAbilities, by name, and combines the fields
 * (invuln: best in turn; ap_worsen / damage_minus: max), so both are read
 * when both armies are in the game (one hook name, `first` would stop at Orks).
 */
function defenceModsList(env: EffectEnv, unit: Unit): Dict[] {
  if (env === undefined || !env.ctx.codex.has('defence_mods_now')) return [];
  const out: Dict[] = [];
  for (const script of ['OrkAbilities11e', 'CustodesAbilities']) {
    const r = env.ctx.codex.firstOf('defence_mods_now', [script], env, unit);
    if (r !== null && typeof r === 'object') out.push(r as Dict);
  }
  return out;
}

function maxDefenceField(env: EffectEnv, unit: Unit, field: 'ap_worsen' | 'damage_minus'): number {
  let best = 0;
  for (const m of defenceModsList(env, unit)) best = Math.max(best, vInt(get(m, field, 0)));
  return best;
}

function any(env: EffectEnv, name: Parameters<NonNullable<EffectEnv>['ctx']['codex']['any']>[0], ...args: any[]): boolean {
  if (env === undefined) return false;
  return (env.ctx.codex.any as (n: typeof name, e: HookEnv, ...a: any[]) => boolean)(name, env, ...args);
}

function sum(env: EffectEnv, name: 'ap_worsen' | 'damage_minus', unit: Unit): number {
  if (env === undefined) return 0;
  return env.ctx.codex.sum(name, env, unit);
}

function source(env: EffectEnv, name: 'charge_reroll_source' | 'reroll_source' | 'advance_reroll_source', unit: Unit): string {
  if (env === undefined) return '';
  const r = env.ctx.codex.first(name, env, unit);
  return r === undefined || r === null ? '' : String(r);
}

export function hasEffectInvuln(unit: Unit): boolean {
  return gtZero(flag(unit, V.FLAG_INVULN, 0));
}

export function getEffectInvuln(unit: Unit, env?: EffectEnv): number {
  let inv = vInt(flag(unit, V.FLAG_INVULN, 0));
  // WP-O6 Kustom Force Field (Orks), WP-C7 Moment Shackle (Custodes): codex hooks.
  for (const m of defenceModsList(env, unit)) {
    const codexInv = vInt(get(m, 'invuln', 0));
    if (codexInv > 0 && (inv === 0 || codexInv < inv)) inv = codexInv;
  }
  return inv;
}

export function getEffectInvulnSource(unit: Unit): string {
  return flag(unit, V.FLAG_INVULN_SOURCE, '') as string;
}

export function hasEffectCover(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_COVER, false));
}

export function hasEffectStealth(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_STEALTH, false));
}

export function hasEffectFnp(unit: Unit): boolean {
  return gtZero(flag(unit, V.FLAG_FNP, 0));
}

export function getEffectFnp(unit: Unit): number {
  return vInt(flag(unit, V.FLAG_FNP, 0));
}

export function hasEffectFnpPsychicMortal(unit: Unit): boolean {
  return gtZero(flag(unit, V.FLAG_FNP_PSYCHIC_MORTAL, 0));
}

export function getEffectFnpPsychicMortal(unit: Unit): number {
  return vInt(flag(unit, V.FLAG_FNP_PSYCHIC_MORTAL, 0));
}

export function hasEffectPrecisionMelee(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_PRECISION_MELEE, false));
}

export function hasEffectPrecisionRanged(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_PRECISION_RANGED, false));
}

export function hasEffectLethalHits(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_LETHAL_HITS, false));
}

export function hasEffectSustainedHits(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_SUSTAINED_HITS, false));
}

export function hasEffectDevastatingWounds(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_DEVASTATING_WOUNDS, false));
}

export function hasEffectIgnoresCover(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_IGNORES_COVER, false));
}

export function hasEffectPlusOneHit(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_PLUS_ONE_HIT, false));
}

export function hasEffectMinusOneHit(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_MINUS_ONE_HIT, false));
}

export function hasEffectPlusOneWound(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_PLUS_ONE_WOUND, false));
}

export function hasEffectMinusOneWound(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_MINUS_ONE_WOUND, false));
}

/** DEFENDER flag: attacks targeting this unit subtract 1 from Wound rolls ('ARD AS NAILS); + codex (WP-M4c). */
export function hasEffectMinusOneWoundDefense(unit: Unit, env?: EffectEnv): boolean {
  return truthy(flag(unit, V.FLAG_MINUS_ONE_WOUND_DEFENSE, false)) || any(env, 'incoming_minus_one_wound', unit);
}

/** DEFENDER flag: melee attacks targeting this unit subtract 1 from Hit rolls (UNWAVERING SENTINELS). */
export function hasEffectMinusOneHitDefenseMelee(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_MINUS_ONE_HIT_DEFENSE_MELEE, false));
}

export function hasEffectWorsenAp(unit: Unit): boolean {
  return gtZero(flag(unit, V.FLAG_WORSEN_AP, 0));
}

export function getEffectWorsenAp(unit: Unit, env?: EffectEnv): number {
  return Math.max(vInt(flag(unit, V.FLAG_WORSEN_AP, 0)), maxDefenceField(env, unit, 'ap_worsen'), vInt(sum(env, 'ap_worsen', unit)));
}

export function hasEffectImproveAp(unit: Unit): boolean {
  return gtZero(flag(unit, V.FLAG_IMPROVE_AP, 0));
}

export function getEffectImproveAp(unit: Unit): number {
  return vInt(flag(unit, V.FLAG_IMPROVE_AP, 0));
}

/** Unscoped FLAG_IMPROVE_AP plus the matching melee/ranged flag (Umbral Prosecution). */
export function getEffectImproveApScoped(unit: Unit, scope: string): number {
  let total = vInt(flag(unit, V.FLAG_IMPROVE_AP, 0));
  if (scope === 'melee') total += vInt(flag(unit, V.FLAG_IMPROVE_AP_MELEE, 0));
  else if (scope === 'ranged') total += vInt(flag(unit, V.FLAG_IMPROVE_AP_RANGED, 0));
  return total;
}

export function getEffectGrantRapidFire(unit: Unit): number {
  return vInt(flag(unit, V.FLAG_GRANT_RAPID_FIRE, 0));
}

export function hasEffectGrantBlast(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_GRANT_BLAST, false));
}

export function hasEffectLance(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_LANCE, false));
}

export function getEffectPlusAttacksVsPsyker(unit: Unit): number {
  return vInt(flag(unit, V.FLAG_PLUS_ATTACKS_VS_PSYKER, 0));
}

export function hasEffectMinusDamage(unit: Unit): boolean {
  return gtZero(flag(unit, V.FLAG_MINUS_DAMAGE, 0));
}

export function getEffectMinusDamage(unit: Unit, env?: EffectEnv): number {
  return Math.max(vInt(flag(unit, V.FLAG_MINUS_DAMAGE, 0)), maxDefenceField(env, unit, 'damage_minus'), vInt(sum(env, 'damage_minus', unit)));
}

export function hasEffectCritHitOn(unit: Unit): boolean {
  return gtZero(flag(unit, V.FLAG_CRIT_HIT_ON, 0));
}

export function getEffectCritHitOn(unit: Unit): number {
  return vInt(flag(unit, V.FLAG_CRIT_HIT_ON, 0));
}

/** EffectPrimitives._cus11e_grants: Custodes stratagem turn-long grants (hook `grants`). */
export function cus11eGrants(unit: Unit, what: string, env?: EffectEnv): boolean {
  if (isEmpty(unit) || isEmpty(flagsOf(unit))) return false;
  return any(env, 'grants', unit, what);
}

export function hasEffectFallBackAndShoot(unit: Unit, env?: EffectEnv): boolean {
  return truthy(flag(unit, V.FLAG_FALL_BACK_AND_SHOOT, false)) || any(env, 'fall_back_allows_shoot', unit) || cus11eGrants(unit, 'fall_back_and_shoot', env);
}

export function hasEffectFallBackAndCharge(unit: Unit, env?: EffectEnv): boolean {
  return truthy(flag(unit, V.FLAG_FALL_BACK_AND_CHARGE, false)) || any(env, 'fall_back_allows_charge', unit) || cus11eGrants(unit, 'fall_back_and_charge', env);
}

export function hasEffectAdvanceAndCharge(unit: Unit, env?: EffectEnv): boolean {
  return truthy(flag(unit, V.FLAG_ADVANCE_AND_CHARGE, false)) || any(env, 'advance_allows_charge', unit) || cus11eGrants(unit, 'advance_and_charge', env);
}

export function hasEffectAdvanceAndShoot(unit: Unit, env?: EffectEnv): boolean {
  return truthy(flag(unit, V.FLAG_ADVANCE_AND_SHOOT, false)) || any(env, 'ranged_attacks_have_assault', unit) || cus11eGrants(unit, 'advance_and_shoot', env);
}

export function hasEffectRerollCharge(unit: Unit, env?: EffectEnv): boolean {
  return truthy(flag(unit, V.FLAG_REROLL_CHARGE, false)) || source(env, 'charge_reroll_source', unit) !== '' || source(env, 'reroll_source', unit) !== '';
}

export function hasEffectRerollAdvance(unit: Unit, env?: EffectEnv): boolean {
  return truthy(flag(unit, V.FLAG_REROLL_ADVANCE, false)) || source(env, 'advance_reroll_source', unit) !== '' || source(env, 'reroll_source', unit) !== '';
}

/** Green Tide: unit counts as containing 10+ models. */
export function hasEffectCountsAs10(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_COUNTS_AS_10, false));
}

/** Bonus to a unit's charge roll total ('ERE WE GO). */
export function getEffectPlusCharge(unit: Unit): number {
  return vInt(flag(unit, V.FLAG_PLUS_CHARGE, 0));
}

export function hasEffectFlatAdvance(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_FLAT_ADVANCE, false));
}

export function hasEffectAutoAdvance6(unit: Unit): boolean {
  return vBool(flag(unit, V.FLAG_AUTO_ADVANCE_6, false));
}

export function hasEffectPlusAttacks(unit: Unit): boolean {
  return gtZero(flag(unit, V.FLAG_PLUS_ATTACKS, 0));
}

export function getEffectPlusAttacks(unit: Unit): number {
  return vInt(flag(unit, V.FLAG_PLUS_ATTACKS, 0));
}

// ── MA-29 weapon-targeted effects ────────────────────────────────────────────

/** The weapon filter stored beside an effect flag ([] = the effect applies to every weapon). */
export function getWeaponFilterForFlag(unit: Unit, flagName: string): unknown[] {
  return flag(unit, flagName + V.WEAPON_FILTER_SUFFIX, []) as unknown[];
}

/** Whether a set effect flag applies to `weaponName` (false when the flag is not set at all). */
export function effectAppliesToWeapon(unit: Unit, flagName: string, weaponName: string): boolean {
  const flags = flagsOf(unit);
  if (!Object.hasOwn(flags, flagName)) return false;
  const weaponFilter = get(flags, flagName + V.WEAPON_FILTER_SUFFIX, []) as unknown[];
  if (isEmpty(weaponFilter)) return true;
  return weaponFilter.includes(weaponName);
}

export function hasAnyEffectFlag(unit: Unit): boolean {
  for (const key of Object.keys(flagsOf(unit))) if (key.startsWith('effect_')) return true;
  return false;
}
