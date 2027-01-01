// A unit with an attached MONSTER (Mozrog with Squighog Boyz): its other models still fire pistols or their other guns, not
// both (24.07; "A model only has its own keywords"). The expert once read the attached unit's keywords for all of them,
// and the engine refused every such plan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { choose } from '../src/experts/shooting.ts';
import type { Aim } from '../src/experts/shooting.ts';
import type { Body } from '../src/facts/world.ts';

const target = { id: 'T', stats: { keywords: new Set<string>() } } as unknown as Body;
const aim = (id: string, closeQuarters: boolean, mean: number, models: string[]): Aim => ({ weapon: { id, gun: id, closeQuarters } as never, models, damage: { mean } as never, target });
const prices = { hit: (_t: Body, d: { mean: number }) => d.mean } as never;
const all = [aim('stikka', false, 2, ['m4']), aim('slugga', true, 1, ['m4']), aim('thump_gun', false, 3, ['boss:m1'])];

test('a unit whose own models are not MONSTER or VEHICLE: a model fires its pistol or its other guns', () => {
  assert.deepEqual(choose(prices, all, target, false, false).map((a) => a.weapon.id).sort(), ['stikka', 'thump_gun']);
});

test('a MONSTER or VEHICLE unit fires everything', () => {
  assert.equal(choose(prices, all, target, false, true).length, 3);
});
