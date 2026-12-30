// The movement model (models/movement.ts) and the guides (experts/guides.ts).
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newRoom } from './support/game.ts';
import { Rules } from '../src/rules.ts';
import { centre, readWorld, shifted } from '../src/facts/world.ts';
import { tableOf } from '../src/facts/table.ts';
import { dist, PX } from '../src/facts/geometry.ts';
import { createJudge } from '../src/judge/index.ts';
import { features } from '../src/judge/features.ts';
import { createMoveModel, moveNames, readerFor } from '../src/models/movement.ts';
import type { MoveWeights } from '../src/models/movement.ts';
import { createPlacement } from '../src/placement/index.ts';
import { moveIdeas } from '../src/experts/movement.ts';
import { enemies, Prices } from '../src/experts/shared.ts';
import type { Look } from '../src/experts/types.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

const room = newRoom({ board: 'A', first: 'custodes', seed: 1 });
const fresh = structuredClone(room.state) as Dict;
/** A battle with these units on the table, their first model there (inches) and the others in a row beside it. */
function look(at: Record<string, readonly [number, number]>, change: (s: Dict) => void = () => {}): Look {
  const s = structuredClone(fresh);
  for (const u of Object.values(s.units) as Dict[]) {
    const p = at[u.id];
    u.status = p ? 2 : 0;
    u.attached_to = null;
    u.models.forEach((m: Dict, i: number) => { m.alive = Boolean(p) && i < 3; m.position = p && i < 3 ? { x: (p[0] + i * 1.6) * PX, y: p[1] * PX } : null; });
  }
  s.meta.phase = 7; s.meta.battle_round = 2; s.meta.active_player = Number(s.units.U_PROSECUTOR_SQUAD_A.owner);
  change(s);
  const rules = new Rules(room.ctx.data as never, s as never);
  const world = readWorld(rules.ctx, s as never, tableOf(s.board), undefined, true);
  return { seat: s.meta.active_player, world, rules, judge: createJudge(), place: createPlacement(rules, world), offers: [], wide: 1, random: () => 0.5 };
}
const US = 'U_PROSECUTOR_SQUAD_A';
const here = { [US]: [20, 12], U_GUNWAGON_A: [22, 44], U_STORMBOYZ_A: [30, 40] } as const;

/** Weights made up on the spot: the shape is what counts here, not the sense. */
function anyWeights(l: Look): MoveWeights {
  const b = l.world.bodies.get(US)!;
  const np = features(l.world)!.length;
  const nm = readerFor(l.world, b)!.read(b, 'STAY', false, { guns: 'all', charge: true }).length;
  const side = (n: number) => ({ numbers: n, use: Array.from({ length: n }, (_x, i) => i), mean: Array(n).fill(0), scale: Array(n).fill(1) });
  let s = 5;
  const r = (): number => (s = (s * 48271) % 2147483647) / 2147483647 - 0.5;
  const layer = (n: number, from: number) => ({ n, w: Array.from({ length: n * from }, r), b: Array.from({ length: n }, r) });
  return { kind: 'movement', decisions: 0, position: side(np), move: side(nm), members: [{ layers: [layer(8, np + nm), layer(1, 8)] }] };
}
const trained = new URL('../weights/movement-1.json', import.meta.url);
const weights = (l: Look): MoveWeights => (existsSync(trained) ? JSON.parse(readFileSync(trained, 'utf8')) as MoveWeights : anyWeights(l));

test('check 1: the same move gets another score in another position', () => {
  const a = look(here);
  const model = createMoveModel(weights(a));
  const score = (l: Look): number => {
    const b = l.world.bodies.get(US)!;
    const to = shifted(b, { x: 21 * PX, y: 16 * PX }, { moved: true });
    return model.position(l.world)!(readerFor(l.world, b)!.read(to, 'NORMAL', false, { guns: 'all', charge: true }));
  };
  const one = score(a);
  assert.equal(score(look(here)), one, 'the same position: the same score');
  const others = [
    look({ ...here, U_GUNWAGON_A: [22, 26] }), // an enemy closer by
    look(here, (s) => { s.meta.battle_round = 4; }), // later in the battle
    look(here, (s) => { s.players['1'].vp = 40; }), // another score
    look({ ...here, U_STORMBOYZ_A: [8, 55] }),
  ];
  for (const o of others) assert.ok(Math.abs(score(o) - one) > 1e-6, 'another position: another score');
});

test('the quick sum gives what the network gives', () => {
  const l = look(here);
  const k = anyWeights(l);
  const b = l.world.bodies.get(US)!;
  const m = readerFor(l.world, b)!.read(b, 'STAY', false, { guns: 'all', charge: true });
  let v = [...features(l.world)!, ...m].map((x) => Math.max(-5, Math.min(5, x)));
  k.members[0].layers.forEach((q, i) => { const from = i ? v.map((x) => Math.max(0, x)) : v; v = Array.from({ length: q.n }, (_x, n) => q.b[n] + from.reduce((s, x, j) => s + x * q.w[n * from.length + j], 0)); });
  assert.ok(Math.abs(createMoveModel(k).position(l.world)!(m) - v[0]) < 1e-3);
});

test('a move is described from the danger map: behind a wall there is less of it', () => {
  const l = look(here);
  const b = l.world.bodies.get(US)!;
  const reader = readerFor(l.world, b)!;
  const names = (reader.read(b, 'STAY', false, { guns: 'all', charge: true }), moveNames());
  assert.equal(new Set(names).size, names.length);
  const i = names.indexOf('loud0');
  const values: number[] = [];
  for (let x = 4; x < 40; x += 3) for (let y = 4; y < 40; y += 3) values.push(reader.read(shifted(b, { x: x * PX, y: y * PX }), 'NORMAL', false, { guns: 'all', charge: true })[i]);
  assert.ok(values.some((v) => v === 0) && values.some((v) => v > 0.05));
});

test('guides only add to the list: every place that was on it still is, and what they add can be reached', () => {
  const l = look(here);
  const b = l.world.bodies.get(US)!;
  const prices = new Prices(l);
  const list = (on: boolean) => moveIdeas(l, prices, enemies(l), b, 'NORMAL', b.stats.move, { type: 'BEGIN_NORMAL_MOVE' }, on);
  const without = list(false);
  const with_ = list(true);
  const key = (i: (typeof with_)[number]): string => `${i.kind}${i.flying}${centre(i.at).x.toFixed(2)},${centre(i.at).y.toFixed(2)}`;
  const all = new Set(with_.filter((i) => !i.guide).map(key));
  assert.ok(without.every((i) => all.has(key(i))) && without.length === all.size);
  const extra = with_.filter((i) => i.guide);
  assert.ok(extra.length > 0, 'there are guides');
  for (const i of extra) assert.ok(dist(centre(i.at), centre(b)) <= b.stats.move * PX + 1, i.guide);
});
