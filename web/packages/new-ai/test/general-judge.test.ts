// The general judge (src/cards, src/judge/general.ts): one network that reads a card for every unit, whatever the army.
// That the network says here what it said while it was trained is checked against training/general.py by scripts/deal.ts --check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createGeneralJudge } from '../src/index.ts';
import type { CardWeights } from '../src/index.ts';
import { cardsOf, NAMES } from '../src/cards/build.ts';
import type { Cards, Kind, SideCards } from '../src/cards/build.ts';
import { createPanel, theFloor } from '../src/cards/lanes.ts';
import { readCards } from '../src/cards/net.ts';
import type { PackedLayer } from '../src/cards/net.ts';
import { centre, onTable, shifted, withBodies } from '../src/facts/world.ts';
import type { World } from '../src/facts/world.ts';
import { lookAt } from '../scripts/selfplay.ts';
import { madeUp, plain } from './support/card-weights.ts';
import { atMovement } from './support/start.ts';

const world = lookAt(atMovement(5));
const cards = cardsOf(world);

// ── networks with made-up weights, and the same networks written out in the plainest way ──
function plainly(k: CardWeights, mine: SideCards, theirs: SideCards): number {
  const m = k.members[0]!;
  const tidy = (kind: Kind, x: Float32Array): number[] => { const [mean, spread, keep] = k.scale[kind].map(plain) as [Float32Array, Float32Array, Float32Array]; return [...x].map((v, j) => Math.max(-5, Math.min(5, (v - mean[j]!) / spread[j]!)) * keep[j]!); };
  const run = (layers: readonly PackedLayer[], x: number[], last: boolean): number[] => layers.reduce((v, l, i) => { const [w, b] = [plain(l.w), plain(l.b)]; return [...b].map((c, o) => { const s = v.reduce((a, y, j) => a + y * w[o * v.length + j]!, c); return i < layers.length - 1 || last ? Math.max(0, s) : s; }); }, x);
  const pile = (kind: Exclude<Kind, 'battle' | 'unit'>, all: readonly Float32Array[], usual: number, strongest: boolean): number[] => {
    const read = all.map((c) => run(m[kind], tidy(kind, c), true));
    const n = m[kind].at(-1)!.n;
    const each = (f: (v: number[]) => number): number[] => Array.from({ length: n }, (_, i) => f(read.map((v) => v[i]!)));
    return [...each((v) => v.reduce((a, b) => a + b, 0) / usual), ...(strongest ? each((v) => Math.max(0, ...v)) : [])];
  };
  const army = (s: SideCards): number[] => {
    const read = s.units.map((u) => run(m.unit, [...tidy('unit', u.card), ...pile('weapon', u.weapons, 2, false), ...pile('friend', u.friends, 6, false), ...pile('foe', u.foes, 6, true), ...pile('claim', u.claims, 4, true)], true));
    const each = (f: (v: number[]) => number): number[] => Array.from({ length: 7 }, (_, i) => f(read.map((v) => v[i]!)));
    return [...each((v) => v.reduce((a, b) => a + b, 0) / 6), ...each((v) => Math.max(0, ...v))];
  };
  return run(m.head, [...army(mine), ...army(theirs), ...pile('goal', mine.goals, 4, true), ...pile('area', mine.areas, 6, false), ...tidy('battle', mine.battle)], false)[0]! + 0.1 * Math.round(mine.battle[0]! * 5) * mine.battle[NAMES.battle.indexOf('battle.lead')]!;
}

test('a card has a name for every number, and all of them are finite', () => {
  const every = (f: (s: SideCards) => readonly Float32Array[]): readonly Float32Array[] => [cards[1], cards[2]].flatMap(f);
  const all: Record<Kind, readonly Float32Array[]> = {
    unit: every((s) => s.units.map((u) => u.card)), weapon: every((s) => s.units.flatMap((u) => u.weapons)), friend: every((s) => s.units.flatMap((u) => u.friends)), foe: every((s) => s.units.flatMap((u) => u.foes)),
    claim: every((s) => s.units.flatMap((u) => u.claims)), goal: every((s) => s.goals), area: every((s) => s.areas), battle: every((s) => [s.battle]),
  };
  for (const kind of Object.keys(all) as Kind[]) {
    assert.ok(all[kind].length > 0, kind);
    assert.equal(new Set(NAMES[kind]).size, NAMES[kind].length, `${kind}: every name once`);
    for (const c of all[kind]) { assert.equal(c.length, NAMES[kind].length, kind); assert.ok(c.every((v) => Number.isFinite(v)), kind); }
  }
});

test('the quick reading of the cards says the same as the plain one, also when units move', () => {
  const k = madeUp(3);
  const [net] = readCards(k);
  const agree = (c: Cards, what: string): void => { for (const [a, b] of [[1, 2], [2, 1]] as const) { const want = plainly(k, c[a], c[b]); assert.ok(Math.abs(net!.side(c[a], c[b]) - want) < 1e-3, `${what}: ${net!.side(c[a], c[b])} for ${want}`); } };
  agree(cards, 'as it stands');
  const spread = new Set<string>();
  for (const [i, b] of [...world.bodies.values()].filter(onTable).entries()) {
    if (i % 5 > 0) continue;
    const at = centre(b);
    const c = cardsOf(withBodies(world, [[b.id, shifted(b, { x: at.x + 90, y: at.y - 130 })]]));
    agree(c, b.name);
    spread.add(net!.side(c[1], c[2]).toFixed(4));
  }
  assert.ok(spread.size > 1, 'moving makes a difference');
  agree(cardsOf(world), 'and back again');
});

test('the networks read side by side say to the last digit what they say one after the other', () => {
  const sets: CardWeights[] = [1, 2, 3, 5].map((n) => ({ ...madeUp(4), members: Array.from({ length: n }, (_, i) => madeUp(4 + i).members[0]!) }));
  sets.push(JSON.parse(readFileSync(new URL('../weights/general-judge-2.json', import.meta.url), 'utf8')) as CardWeights);
  const units = [...world.bodies.values()].filter(onTable);
  for (const k of sets) {
    assert.ok(createPanel(k), 'the quick way works here');
    const [quick, slow] = [createGeneralJudge(k), createGeneralJudge(k, true)];
    let now = world;
    // what a judge says hangs on what it was asked before (net.ts): the same questions in the same order, with moves that stay made
    for (let i = 0; i < 120; i++) {
      const b = now.bodies.get(units[(i * 7) % units.length]!.id)!;
      const at = centre(b);
      const then = withBodies(now, [[b.id, shifted(b, { x: at.x + 40 * ((i % 9) - 4), y: at.y + 55 * ((i % 5) - 2) })]]);
      assert.equal(quick.winChance(then, 1), slow.winChance(then, 1), `${k.members.length} networks, question ${i}`);
      if (i % 4 === 0) now = then;
    }
  }
});

test('another judge from the same weights takes no more memory, and remembers only what it read itself', () => {
  const k = { ...madeUp(6), members: [4, 5].map((i) => madeUp(i).members[0]!) };
  const b = [...world.bodies.values()].filter(onTable)[0]!;
  const moved = (d: number): World => withBodies(world, [[b.id, shifted(b, { x: centre(b).x + d, y: centre(b).y })]]);
  createGeneralJudge(k).winChance(world, 1);
  const used = theFloor()!.take(0);
  const [one, two] = [createGeneralJudge(k), createGeneralJudge(k)];
  const [plainOne, plainTwo] = [createGeneralJudge(k, true), createGeneralJudge(k, true)];
  // turn about, so that one judge sits between the other's questions
  for (let i = 0; i < 20; i++) {
    const [a, c] = [moved(10 * i), moved(-25 * i)];
    assert.equal(one.winChance(a, 1), plainOne.winChance(a, 1), `first judge, question ${i}`);
    assert.equal(two.winChance(c, 1), plainTwo.winChance(c, 1), `second judge, question ${i}`);
  }
  assert.equal(theFloor()!.take(0), used);
});

test('both seats\' chances add up to one, points help, and a unit more or less is no trouble', () => {
  const j = createGeneralJudge(madeUp(8));
  assert.ok(Math.abs(j.winChance(world, 1) + j.winChance(world, 2) - 1) < 1e-9);
  assert.ok(j.winChance(world, 1, 5) > j.winChance(world, 1));
  const [gone] = [...world.bodies.values()].filter((b) => b.owner === 1 && onTable(b));
  const less = { ...world, bodies: new Map([...world.bodies].filter(([id]) => id !== gone!.id)) } as World;
  const v = j.winChance(less, 1);
  assert.ok(v > 0 && v < 1 && v !== j.winChance(world, 1));
});

test('weights for other cards are refused', () => {
  const k = madeUp(1);
  assert.throws(() => readCards({ ...k, names: { ...k.names, foe: ['something else'] } }), /other foe cards/);
});
