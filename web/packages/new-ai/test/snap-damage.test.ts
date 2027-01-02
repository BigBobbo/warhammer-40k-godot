// 15.09: the 6s that hit in snap shooting are not critical hits, so the expected damage of Fire Overwatch has none of [LETHAL HITS] or
// [SUSTAINED HITS].
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { damageOf, weaponFrom } from '../src/facts/attack.ts';
import type { Target } from '../src/facts/attack.ts';

const gun = (special_rules: string) => weaponFrom('g', { name: 'g', type: 'Ranged', range: 24, attacks: 6, bs: 3, strength: 4, ap: 0, damage: 1, special_rules });
const target: Target = { toughness: 4, save: 3, invuln: 0, fnp: 0, keywords: new Set(), wounds: Array(10).fill(2) };

test('snap shooting makes nothing of Lethal and Sustained Hits', () => {
  const plain = damageOf(gun(''), 5, target, { sixes: true }).mean;
  assert.equal(damageOf(gun('lethal hits, sustained hits 1'), 5, target, { sixes: true }).mean, plain);
  assert.ok(Math.abs(plain - 30 * (1 / 6) * (1 / 2) * (1 / 3)) < 1e-9);
  assert.ok(damageOf(gun('lethal hits'), 5, target).mean > damageOf(gun(''), 5, target).mean, 'other shooting is as before');
});
