// The general judge (src/cards, src/judge/general.ts): one network that reads a card for every unit, whatever the army.
// That the network says here what it said while it was trained is checked against training/general.py by scripts/deal.ts --check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { createBrain, createGeneralJudge, NewAiSeat } from '../src/index.ts';
import type { CardWeights, Seat } from '../src/index.ts';
import { cardsOf, NAMES } from '../src/cards/build.ts';
import type { Cards, Kind, SideCards } from '../src/cards/build.ts';
import { readCards } from '../src/cards/net.ts';
import type { PackedLayer } from '../src/cards/net.ts';
import { centre, onTable, shifted, withBodies } from '../src/facts/world.ts';
import type { World } from '../src/facts/world.ts';
import { lookAt } from '../scripts/selfplay.ts';
import { newRoom } from './support/game.ts';
import { roomHost } from './support/play.ts';
import { dice, randomRoster } from './support/roster.ts';

/** Two random lists at the first Movement phase. */
function start(seed: number): World {
  const room = newRoom({ board: 'B', first: 'custodes', seed, lists: [randomRoster('marines', seed), randomRoster('orks', seed)] }, true);
  room.start();
  const seats = ([1, 2] as const).map((seat: Seat) => ({ ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: seat })), host: roomHost(room, seat) }));
  while (Number(room.state.meta.phase) !== Phase.MOVEMENT || room.openDecisions().length > 0) assert.ok(seats.some((s) => s.ai.act(s.host)));
  return lookAt(room);
}
const world = start(5);
const cards = cardsOf(world);

// ── networks with made-up weights, and the same networks written out in the plainest way ──
const pack = (v: Float32Array): string => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64');
const plain = (s: string): Float32Array => new Float32Array(new Uint8Array(Buffer.from(s, 'base64')).buffer);
function madeUp(seed: number): CardWeights {
  const r = dice(seed);
  const layer = (ins: number, n: number): PackedLayer => ({ n, w: pack(Float32Array.from({ length: ins * n }, () => (r() - 0.5) / Math.sqrt(ins) * 2)), b: pack(Float32Array.from({ length: n }, () => (r() - 0.5) / 4)) });
  const sizes = Object.fromEntries((Object.keys(NAMES) as Kind[]).map((k) => [k, NAMES[k].length])) as Record<Kind, number>;
  const net = (ins: number, ...ns: number[]): PackedLayer[] => ns.map((n, i) => layer(i ? ns[i - 1]! : ins, n));
  return {
    kind: 'general', games: 1, names: NAMES as CardWeights['names'],
    scale: Object.fromEntries((Object.keys(sizes) as Kind[]).map((k) => [k, [Float32Array.from({ length: sizes[k] }, () => r() / 3), Float32Array.from({ length: sizes[k] }, () => 0.2 + r()), Float32Array.from({ length: sizes[k] }, () => (r() < 0.1 ? 0 : 1))].map(pack)])) as never,
    members: [{
      weapon: net(sizes.weapon, 6, 4), friend: net(sizes.friend, 6, 4), foe: net(sizes.foe, 8, 5), claim: net(sizes.claim, 5, 3), goal: net(sizes.goal, 5, 3), area: net(sizes.area, 5, 3),
      unit: net(sizes.unit + 4 + 4 + 10 + 6, 12, 7), head: net(4 * 7 + 6 + 3 + sizes.battle, 9, 1),
      points: [0.1, 0.2, 0.3, 0.4, 0.5],
    }],
  };
}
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
