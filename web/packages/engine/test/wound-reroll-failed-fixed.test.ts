// GODOT DEFECT I-1 (#1): RulesEngine.apply_wound_modifiers re-rolls a "failed" wound (REROLL_FAILED) by comparing
// the RAW roll with the threshold, ignoring the ±1 to wound: with +1 a raw 2 vs 3+ is re-rolled although it
// wounds, with -1 a raw 3 vs 3+ is kept although it fails. A game that plays the fix judges "failed" as the wound
// roll itself is judged (05.02: unmodified 1 fails, a critical wound succeeds, else the modified roll vs the threshold).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyWoundModifiers, WoundModifier } from '../src/rules/modifiers.ts';
import { evaluateWoundRoll } from '../src/attack/sequence.ts';
import { previewWoundProbs } from '../src/attack/preview.ts';
import { FIXED_DEFECT_IDS } from '../src/engine/defects.ts';

const R = WoundModifier.REROLL_FAILED;
const P1 = WoundModifier.PLUS_ONE;
const M1 = WoundModifier.MINUS_ONE;
const die = (v: number) => ({ rollD6: (n: number) => Array.from({ length: n }, () => v) });

test('faithful (Godot): the raw roll decides the re-roll', () => {
  assert.equal(applyWoundModifiers(2, R | P1, 3, die(6)).rerolled, true, '+1: raw 2 vs 3+ wounds (3) but is re-rolled');
  assert.equal(applyWoundModifiers(3, R | M1, 3, die(6)).rerolled, false, '-1: raw 3 vs 3+ fails (2) but is kept');
  assert.equal(evaluateWoundRoll(3, R | M1, 3, 6, die(6)).is_wound, false);
});

// fixed: I-1. 05.02 wound roll "equal to or greater than the required result" after modifiers.
test('fixed: I-1 (the modified roll decides; 1s and crits as the wound roll)', () => {
  const fix = { critThreshold: 6 };
  assert.equal(applyWoundModifiers(2, R | P1, 3, die(6), fix).rerolled, false, '+1: raw 2 -> 3 wounds, kept');
  assert.equal(applyWoundModifiers(3, R | M1, 3, die(6), fix).rerolled, true, '-1: raw 3 -> 2 fails, re-rolled');
  assert.equal(applyWoundModifiers(1, R | P1, 2, die(6), fix).rerolled, true, 'an unmodified 1 always fails');
  assert.equal(applyWoundModifiers(4, R, 5, die(6), { critThreshold: 4 }).rerolled, false, 'a critical wound (anti 4+) is kept');
  assert.equal(applyWoundModifiers(4, R, 5, die(6), fix).rerolled, true, 'no modifier: as before');
  const ev = evaluateWoundRoll(3, R | M1, 3, 6, die(6), true);
  assert.deepEqual([ev.rerolled, ev.reroll_from, ev.reroll_to, ev.is_wound], [true, 3, 6, true]);
  assert.ok((FIXED_DEFECT_IDS as readonly string[]).includes('I-1'));
});

test('fixed: I-1 preview probabilities follow the fix (-1 to wound, 3+, re-roll failed)', () => {
  // faithful: raw 1-2 re-rolled (then 4+ wounds), raw 3 kept and fails: 3/6 + 2/6 * 3/6 = 2/3.
  // fixed: raw 1-3 re-rolled: 3/6 + 3/6 * 3/6 = 3/4.
  assert.ok(Math.abs(previewWoundProbs(R | M1, 3, 6).wound - 2 / 3) < 1e-9);
  assert.ok(Math.abs(previewWoundProbs(R | M1, 3, 6, true).wound - 3 / 4) < 1e-9);
});
