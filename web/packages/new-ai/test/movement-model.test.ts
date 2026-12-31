// The movement model (models/movement.ts) and the guides (experts/guides.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newRoom } from './support/game.ts';
import { anyWeights, trainedWeights } from './support/move-weights.ts';
import { Rules } from '../src/rules.ts';
import { centre, readWorld, shifted } from '../src/facts/world.ts';
import type { Body } from '../src/facts/world.ts';
import { afterMove, bodyGap, covered, nextTurn, sees, volley } from '../src/facts/threat.ts';
import { tableOf } from '../src/facts/table.ts';
import { dist, PX } from '../src/facts/geometry.ts';
import { createJudge } from '../src/judge/index.ts';
import { features } from '../src/judge/features.ts';
import { createMoveModel, moveNames, readerFor } from '../src/models/movement.ts';
import { createPlacement } from '../src/placement/index.ts';
import { moveIdeas, movementExpert } from '../src/experts/movement.ts';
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

const POSITION = features(look(here).world)!.length;
const MOVE = ((l: Look) => readerFor(l.world, l.world.bodies.get(US)!)!.read(l.world.bodies.get(US)!, 'STAY', false, { guns: 'all', charge: true }).length)(look(here));

test('check 1: the same move gets another score in another position', () => {
  const a = look(here);
  const model = createMoveModel(trainedWeights() ?? anyWeights(POSITION, MOVE));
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
  const k = anyWeights(POSITION, MOVE);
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

test('shooting guides: the most damage, and hidden now with a clear shot next turn', () => {
  const most = 'shoots for the most damage';
  const wait = 'hidden now, clear shot next turn';
  let asked = 0;
  let waiting = 0;
  for (const at of [[20, 12], [10, 20], [30, 22], [22, 26], [14, 30]] as const) {
    const l = look({ U_TELEMON_HEAVY_DREADNOUGHT_A: at, U_GUNWAGON_A: [22, 44], U_STORMBOYZ_A: [30, 40] });
    const b = l.world.bodies.get('U_TELEMON_HEAVY_DREADNOUGHT_A')!;
    const foes = enemies(l);
    const ideas = moveIdeas(l, new Prices(l), foes, b, 'NORMAL', b.stats.move, { type: 'BEGIN_NORMAL_MOVE' }, true);
    /** The best single volley from there, as a share of the target times its points. */
    const shot = (x: Body): number => Math.max(0, ...foes.map((f) => { const g = bodyGap(x, f) / PX; return sees(x, f, l.world.table) ? Math.min(1, volley(x, f, g, covered(f, l.world.table)).mean / f.wounds) * f.stats.points : 0; }));
    const best = (name: string): number => Math.max(...ideas.filter((i) => i.guide === name).map((i) => shot(i.at)), 0);
    if (ideas.some((i) => i.guide === most)) {
      asked++;
      const top = Math.max(...ideas.map((i) => shot(i.at)));
      assert.ok(best(most) >= top * 0.9, `from ${at}: ${best(most).toFixed(0)} against ${top.toFixed(0)} from the best place on the list`);
    }
    for (const i of ideas.filter((x) => x.guide === wait)) {
      waiting++;
      for (const f of foes) assert.ok(afterMove(f, i.at, l.world.table).mean / b.wounds < 0.12, `${f.name} can still shoot it`);
      assert.ok(foes.some((f) => nextTurn(i.at, f, l.world.table).shoot.mean > 0), 'there is a shot next turn');
    }
  }
  assert.ok(asked >= 2 && waiting >= 2, `${asked} positions with a shot, ${waiting} places to wait`);
});

test('a leader whose unit has just died makes the move the game gave it', () => {
  const LEADER = 'U_TRAJANN_VALORIS_A';
  const move = { mode: 'NORMAL', mode_locked: true, completed: false, took_to_skies: false, move_cap_inches: 3, model_moves: [], staged_moves: [], original_positions: {}, original_rotations: {}, model_distances: {}, group_moves: [], is_reactive_move: true };
  const l = look({ ...here, [LEADER]: [20, 12] }, (s) => {
    const u = s.units[LEADER];
    u.attached_to = US;
    s.units[US].attachment_data = { attached_characters: [LEADER] };
    for (const m of s.units[US].models) m.alive = false;
    const m1 = u.models[0];
    s.phase_state = { ...s.phase_state, movement: { ...s.phase_state?.movement, active_moves: { [LEADER]: { ...move, original_positions: { [`${LEADER}:${m1.id}`]: m1.position }, original_rotations: { [`${LEADER}:${m1.id}`]: 0 } } } } };
  });
  const options = movementExpert.suggest(l);
  assert.ok(options.length > 0, 'it has something to do');
  const sent = options.flatMap((o) => (o.finish?.() ?? o).actions);
  assert.ok(sent.length > 0 && sent.every((a) => a.actor_unit_id === LEADER), JSON.stringify(sent[0]));
});
