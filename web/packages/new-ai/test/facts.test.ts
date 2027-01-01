// The calculator: exact numbers worked out by hand from the published steps (05.02 hit, 05.03 wound, 05.04 save).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hypot, inPolygon, pointToPolygon, pointToSegment } from '../src/facts/geometry.ts';
import { baseOf, chanceToLose, damageOf, gap, moveBase, PX, spreadOf, twoD6, weaponFrom, woundRoll } from '../src/facts/index.ts';
import type { Pt } from '../src/facts/geometry.ts';
import type { Target } from '../src/facts/index.ts';
import { dice } from './support/roster.ts';

const near = (a: number, b: number, what = ''): void => assert.ok(Math.abs(a - b) < 1e-9, `${what} ${a} is not ${b}`);
const gun = (more: Record<string, unknown> = {}): ReturnType<typeof weaponFrom> => weaponFrom('gun', { name: 'Gun', type: 'Ranged', range: '24', attacks: '1', bs: 3, strength: '4', ap: '0', damage: '1', special_rules: '', ...more });
const target = (more: Partial<Target> = {}): Target => ({ toughness: 4, save: 4, invuln: 0, fnp: 0, keywords: new Set(['INFANTRY']), wounds: [2, 2, 2], ...more });

test('the wound roll follows strength against toughness', () => {
  assert.deepEqual([[8, 4], [5, 4], [4, 4], [3, 4], [2, 4]].map(([s, t]) => woundRoll(s, t)), [2, 3, 4, 5, 6]);
});

test('one plain shot: hit on 3+, wound on 4+, save on 4+', () => near(damageOf(gun(), 1, target()).mean, (4 / 6) * (3 / 6) * (3 / 6)));

test('ten models shoot ten times as hard', () => near(damageOf(gun(), 10, target()).mean, 10 * damageOf(gun(), 1, target()).mean));

test('AP worsens the save, but never an invulnerable one', () => {
  near(damageOf(gun({ ap: '-2' }), 1, target()).mean, (4 / 6) * (3 / 6) * (5 / 6));
  near(damageOf(gun({ ap: '-2' }), 1, target({ invuln: 4 })).mean, (4 / 6) * (3 / 6) * (3 / 6));
});

test('a model cannot lose more wounds than it has', () => {
  const big = damageOf(gun({ damage: '6' }), 1, target()).mean;
  near(big, 2 * (4 / 6) * (3 / 6) * (3 / 6), 'damage 6 into 2-wound models');
});

test('dice in a profile are averaged', () => {
  const m = (t: string): number => spreadOf(t).reduce((a, [v, p]) => a + v * p, 0);
  near(m('D6'), 3.5);
  near(m('D3+1'), 3);
  near(m('2D6'), 7);
});

test('the quick root is Math.hypot to the last digit, and the distance to a polygon that to its nearest edge', () => {
  const r = dice(3);
  const any = (): number => (r() - 0.5) * 10 ** Math.floor(r() * 9 - 3);
  for (let i = 0; i < 200000; i++) { const [x, y] = [any(), any()]; assert.equal(hypot(x, y), Math.hypot(x, y), `${x} ${y}`); }
  for (const [x, y] of [[0, 0], [-0, 0], [3, 0], [0, -4], [NaN, 1], [Infinity, NaN], [-Infinity, 2], [1e300, 1e300], [5e-324, 0]] as const) assert.equal(hypot(x, y), Math.hypot(x, y), `${x} ${y}`);
  const spot = (): Pt => ({ x: r() * 1760, y: r() * 2400 });
  for (let i = 0; i < 20000; i++) {
    const poly = Array.from({ length: 3 + Math.floor(r() * 4) }, spot);
    const p = spot();
    const edges = poly.map((a, j) => pointToSegment(p, a, poly[(j + 1) % poly.length]!));
    assert.equal(pointToPolygon(p, poly), inPolygon(p, poly) ? 0 : Math.min(...edges));
  }
});

test('the chance of a 2D6 roll', () => { near(twoD6(2), 1); near(twoD6(7), 21 / 36); near(twoD6(12), 1 / 36); });

test('the chance to lose wounds falls with the number asked for', () => {
  const d = damageOf(gun({ attacks: '3' }), 10, target());
  const p = [1, 3, 5, 8, 12].map((n) => chanceToLose(d, n));
  for (let i = 1; i < p.length; i++) assert.ok(p[i] < p[i - 1], p.join(' '));
  assert.ok(p[0] > 0.9 && p[4] < 0.2, p.join(' '));
});

test('the gap between bases is measured edge to edge', () => {
  const round = (x: number, y = 0): ReturnType<typeof baseOf> => baseOf({ base_mm: 32, base_type: 'circular', position: { x, y } });
  const r = ((32 / 25.4) * PX) / 2;
  near(Math.round(gap(round(0), round(200)) * 1000) / 1000, Math.round((200 - 2 * r) * 1000) / 1000, 'round to round');
  assert.ok(gap(round(0), round(20)) <= 0, 'overlapping bases have no gap');
  const box = baseOf({ base_mm: 180, base_type: 'rectangular', base_dimensions: { length: 100, width: 180 }, position: { x: 0, y: 0 } });
  assert.ok(gap(round(0, 0), box) <= 0, 'a model standing on a vehicle');
  const turned = moveBase(box, { x: 0, y: 0 }, Math.PI / 2);
  assert.ok(Math.abs(gap(round(400), box) - gap(round(400), turned)) > 10, 'turning a long base changes the gap');
});
