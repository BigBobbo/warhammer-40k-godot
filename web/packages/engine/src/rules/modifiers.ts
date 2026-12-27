// Hit / wound roll modifiers (RulesEngine.gd:653-805): the HitModifier /
// WoundModifier bit sets and the per-die functions every attack path and the
// preview call. Dice consumption is a contract (port-inventory §6 N7): a
// re-roll draws exactly one d6 from the passed roller, before the numeric
// modifier is applied, and the ±1 cap is applied to the bits only.
//
// GDScript `enum` values are bit flags; TS has no `enum` here (erasable TS), so
// they are frozen objects with the same numbers.

import { clampi } from '../compat/math.ts';
import { FLAG_LETHAL_HITS, FLAG_LETHAL_HITS_MELEE, FLAG_SUSTAINED_HITS, FLAG_SUSTAINED_HITS_MELEE } from '../effects/vocabulary.ts';
import { flagsOf, get, truthy } from '../effects/variant.ts';
import type { Dict } from '../effects/variant.ts';
import type { WeaponDeps } from './deps.ts';

import type { D6Roller } from './dice.ts';

/** RulesEngine.HitModifier */
export const HitModifier = Object.freeze({
  NONE: 0,
  REROLL_ONES: 1,
  PLUS_ONE: 2,
  MINUS_ONE: 4,
  REROLL_FAILED: 8,
  /** Re-roll every hit roll that is not a critical hit (fishing for crits). */
  REROLL_NON_CRIT: 16,
});

/** RulesEngine.WoundModifier */
export const WoundModifier = Object.freeze({
  NONE: 0,
  REROLL_ONES: 1,
  REROLL_FAILED: 2,
  PLUS_ONE: 4,
  MINUS_ONE: 8,
  /** Re-roll wound rolls of 1 and 2 (Codex: Space Marines 11e EYE OF THE PACK). */
  REROLL_ONES_TWOS: 16,
});

/** The dictionary apply_hit_modifiers / apply_wound_modifiers return (Godot key order). */
export interface ModifiedRoll {
  original_roll: number;
  modified_roll: number;
  rerolled: boolean;
  reroll_value: number;
  modifier_applied: number;
}

/**
 * RulesEngine.apply_hit_modifiers: re-roll first (REROLL_ONES, else
 * REROLL_FAILED on a die that would fail after modifiers and the fail band,
 * else REROLL_NON_CRIT below the crit threshold), then the net ±1.
 */
export function applyHitModifiers(roll: number, modifiers: number, rng: D6Roller, hitThreshold = 0, failBand = 1, critThreshold = 6): ModifiedRoll {
  const result: ModifiedRoll = { original_roll: roll, modified_roll: roll, rerolled: false, reroll_value: 0, modifier_applied: 0 };
  let preNet = 0;
  if (modifiers & HitModifier.PLUS_ONE) preNet += 1;
  if (modifiers & HitModifier.MINUS_ONE) preNet -= 1;
  preNet = clampi(preNet, -1, 1);
  const wouldFail = roll <= failBand || (roll < critThreshold && roll + preNet < hitThreshold);
  if (modifiers & HitModifier.REROLL_ONES && roll === 1) {
    rerollInto(result, rng);
  } else if (modifiers & HitModifier.REROLL_FAILED && hitThreshold > 0 && wouldFail) {
    rerollInto(result, rng);
  } else if (modifiers & HitModifier.REROLL_NON_CRIT && roll < critThreshold) {
    rerollInto(result, rng);
  }
  let net = 0;
  if (modifiers & HitModifier.PLUS_ONE) net += 1;
  if (modifiers & HitModifier.MINUS_ONE) net -= 1;
  net = clampi(net, -1, 1);
  result.modifier_applied = net;
  result.modified_roll += net;
  return result;
}

/**
 * RulesEngine.apply_wound_modifiers: re-roll first (REROLL_ONES, else
 * REROLL_FAILED below the threshold, else REROLL_ONES_TWOS on a failing 1-2),
 * then the net ±1.
 */
// GODOT DEFECT I-1 (copied; fixed behind the switch, `fix` below): REROLL_FAILED judges "failed" on the raw wound roll, ignoring the +/-1 (#1).
/** I-1 fixed: judge "failed" as the wound roll is judged (05.02): unmodified 1 fails, a critical wound succeeds, else roll + net vs threshold. */
export interface WoundRerollFix {
  critThreshold: number;
}
export function applyWoundModifiers(roll: number, modifiers: number, woundThreshold: number, rng: D6Roller, fix: WoundRerollFix | null = null): ModifiedRoll {
  const result: ModifiedRoll = { original_roll: roll, modified_roll: roll, rerolled: false, reroll_value: 0, modifier_applied: 0 };
  const failed = fix === null
    ? roll < woundThreshold
    : roll === 1 || (roll < fix.critThreshold && roll + clampi(((modifiers & WoundModifier.PLUS_ONE) ? 1 : 0) - ((modifiers & WoundModifier.MINUS_ONE) ? 1 : 0), -1, 1) < woundThreshold);
  if (modifiers & WoundModifier.REROLL_ONES && roll === 1) {
    rerollInto(result, rng);
  } else if (modifiers & WoundModifier.REROLL_FAILED && failed) {
    // GODOT DEFECT (copied for parity, fix after the Phase 4 freeze): "failed"
    // is judged on the RAW roll, ignoring the ±1 the hit side accounts for
    // (r5:F6/F9 in apply_hit_modifiers): with +1 to wound a raw 2 vs 3+ is
    // re-rolled although it wounds, and with -1 a raw 3 vs 3+ is kept although it fails.
    rerollInto(result, rng);
  } else if (modifiers & WoundModifier.REROLL_ONES_TWOS && roll <= 2 && roll < woundThreshold) {
    rerollInto(result, rng);
  }
  let net = 0;
  if (modifiers & WoundModifier.PLUS_ONE) net += 1;
  if (modifiers & WoundModifier.MINUS_ONE) net -= 1;
  net = clampi(net, -1, 1);
  result.modifier_applied = net;
  result.modified_roll += net;
  return result;
}

function rerollInto(result: ModifiedRoll, rng: D6Roller): void {
  const r = rng.rollD6(1)[0];
  result.rerolled = true;
  result.reroll_value = r;
  result.modified_roll = r;
}

/** RulesEngine.REROLL_HITS_SCOPE_NON_CRIT: effect_reroll_hits scope of a "re-roll hit rolls" grant that fishes for crits. */
export const REROLL_HITS_SCOPE_NON_CRIT = 'non_crit';

/**
 * RulesEngine._non_crit_hit_reroll_bits: REROLL_FAILED always; also
 * REROLL_NON_CRIT when the weapon's crits pay off ([LETHAL HITS] / [SUSTAINED
 * HITS] from the weapon, else from the scope-matching effect flag).
 */
export function nonCritHitRerollBits(attackerUnit: Dict, weaponId: string, board: Dict, isMelee: boolean, deps: Pick<WeaponDeps, 'hasLethalHits' | 'hasSustainedHits'>): number {
  const flags = flagsOf(attackerUnit);
  let payoff = deps.hasLethalHits(weaponId, board) || deps.hasSustainedHits(weaponId, board);
  if (!payoff) {
    if (isMelee) payoff = truthy(get(flags, FLAG_LETHAL_HITS_MELEE, false)) || truthy(get(flags, FLAG_SUSTAINED_HITS_MELEE, false));
    else payoff = truthy(get(flags, FLAG_LETHAL_HITS, false)) || truthy(get(flags, FLAG_SUSTAINED_HITS, false));
  }
  return payoff ? HitModifier.REROLL_FAILED | HitModifier.REROLL_NON_CRIT : HitModifier.REROLL_FAILED;
}
