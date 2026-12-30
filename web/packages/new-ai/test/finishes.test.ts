// Practice games that once never ended (about 1 in 170 of the first 6,300, mostly with players that improvise).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playAndRecord } from '../scripts/selfplay.ts';

/** Seeds of games that got stuck, and why. */
const STUCK: readonly (readonly [number, string])[] = [
  [202325, 'an aircraft was not in reserve when the player said it was ready (23.01)'],
  [502129, 'a unit had announced to fall back, a stratagem changed how far, and no place fitted any more'],
  [504037, 'the same, and the default answer began another unit\'s move again and again'],
];
for (const [seed, why] of STUCK) test(`seed ${seed} plays to the end: ${why}`, () => {
  const g = playAndRecord(seed);
  assert.ok(g.ended && g.turns.length === 9);
});
