// AttackSequence (40k/scripts/rules/AttackSequence.gd:38-142): the per-die hit
// and wound evaluation every attack path (ranged, overwatch, melee) and the
// preview share, and the analytic probabilities the AI uses. RNG use is
// exactly the re-roll inside applyHitModifiers / applyWoundModifiers.

import { clampf } from '../compat/math.ts';
import { applyHitModifiers, applyWoundModifiers } from '../rules/modifiers.ts';
import type { D6Roller } from '../rules/dice.ts';

/** evaluate_hit_roll result (Godot key order). */
export interface HitEval {
  final_roll: number;
  unmodified: number;
  rerolled: boolean;
  reroll_from: number;
  reroll_to: number;
  is_hit: boolean;
  is_crit: boolean;
}

/** evaluate_wound_roll result (Godot key order). */
export interface WoundEval {
  final_roll: number;
  unmodified: number;
  rerolled: boolean;
  reroll_from: number;
  reroll_to: number;
  auto_fail: boolean;
  is_wound: boolean;
  is_crit: boolean;
}

/**
 * AttackSequence.evaluate_hit_roll. threshold = BS/WS; modifiers = HitModifier
 * bits; critThreshold = unmodified crit value; failUnmodifiedAtOrBelow =
 * unmodified results that always miss (1; 3 or 5 for indirect fire). The miss
 * band is checked before the crit check.
 */
export function evaluateHitRoll(rawRoll: number, threshold: number, modifiers: number, critThreshold: number, rng: D6Roller, failUnmodifiedAtOrBelow = 1): HitEval {
  const mod = applyHitModifiers(rawRoll, modifiers, rng, threshold, failUnmodifiedAtOrBelow, critThreshold);
  const unmodified = mod.rerolled ? mod.reroll_value : rawRoll;
  const out: HitEval = {
    final_roll: mod.modified_roll,
    unmodified,
    rerolled: mod.rerolled,
    reroll_from: mod.rerolled ? mod.original_roll : 0,
    reroll_to: mod.rerolled ? mod.reroll_value : 0,
    is_hit: false,
    is_crit: false,
  };
  if (unmodified <= failUnmodifiedAtOrBelow) return out;
  if (unmodified >= critThreshold || out.final_roll >= threshold) {
    out.is_hit = true;
    out.is_crit = unmodified >= critThreshold;
  }
  return out;
}

/** AttackSequence.evaluate_wound_roll: unmodified 1 always fails; crits on the unmodified roll. */
export function evaluateWoundRoll(rawRoll: number, modifiers: number, woundThreshold: number, critThreshold: number, rng: D6Roller, fixI1 = false): WoundEval {
  // GODOT DEFECT I-1: fixI1 (the caller's !godotDefect(ctx,'I-1')) judges REROLL_FAILED on the modified roll.
  const mod = applyWoundModifiers(rawRoll, modifiers, woundThreshold, rng, fixI1 ? { critThreshold } : null);
  const unmodified = mod.rerolled ? mod.reroll_value : rawRoll;
  const out: WoundEval = {
    final_roll: mod.modified_roll,
    unmodified,
    rerolled: mod.rerolled,
    reroll_from: mod.rerolled ? mod.original_roll : 0,
    reroll_to: mod.rerolled ? mod.reroll_value : 0,
    auto_fail: unmodified === 1,
    is_wound: false,
    is_crit: false,
  };
  if (out.auto_fail) return out;
  const isCrit = unmodified >= critThreshold;
  if (isCrit || out.final_roll >= woundThreshold) {
    out.is_wound = true;
    out.is_crit = isCrit;
  }
  return out;
}

/** AttackSequence.wound_threshold: the S-vs-T chart (2..6). */
export function woundThreshold(strength: number, toughness: number): number {
  if (strength >= toughness * 2) return 2;
  if (strength > toughness) return 3;
  if (strength === toughness) return 4;
  if (strength * 2 <= toughness) return 6;
  return 5;
}

/** AttackSequence.hit_probability: clamped to [1/6, 5/6] (nat 1 misses, nat 6 hits). */
export function hitProbability(threshold: number): number {
  return clampf((7.0 - threshold) / 6.0, 1.0 / 6.0, 5.0 / 6.0);
}

/** AttackSequence.wound_probability */
export function woundProbability(strength: number, toughness: number): number {
  return clampf((7.0 - woundThreshold(strength, toughness)) / 6.0, 1.0 / 6.0, 5.0 / 6.0);
}

/** AttackSequence.save_probability: P(save passes); an invuln is used when better (it ignores AP). */
export function saveProbability(saveVal: number, ap: number, invuln = 0): number {
  let modifiedSave = saveVal + Math.abs(ap);
  if (invuln > 0 && invuln < modifiedSave) modifiedSave = invuln;
  return clampf((7.0 - modifiedSave) / 6.0, 0.0, 5.0 / 6.0);
}
