// The danger map (facts/danger.ts): from where, and how close, an enemy could shoot at a spot after its next move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { newRoom } from './support/game.ts';
import { Rules } from '../src/rules.ts';
import { readWorld, shifted } from '../src/facts/world.ts';
import type { Body } from '../src/facts/world.ts';
import { tableOf } from '../src/facts/table.ts';
import { closestShot, DangerGrid, dangerMap, gridOf, SAFE } from '../src/facts/danger.ts';
import { hidden, nextTurn, sees } from '../src/facts/threat.ts';
import { dist, PX, segmentTouches } from '../src/facts/geometry.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

const room = newRoom({ board: 'A', first: 'custodes', seed: 1 });
const fresh = structuredClone(room.state) as Dict;
const put = (at: Record<string, readonly [number, number]>, change: (s: Dict) => void = () => {}) => {
  const s = structuredClone(fresh);
  for (const u of Object.values(s.units) as Dict[]) {
    const p = at[u.id];
    u.status = p ? 2 : 0;
    u.attached_to = null;
    u.models.forEach((m: Dict, i: number) => { m.alive = Boolean(p) && i < 2; m.position = p && i < 2 ? { x: (p[0] + i * 1.6) * PX, y: p[1] * PX } : null; });
  }
  s.meta.phase = 7; s.meta.battle_round = 2; s.meta.active_player = 1;
  change(s);
  return readWorld(new Rules(room.ctx.data as never, s as never).ctx, s as never, tableOf(s.board), undefined, true);
};

test('the sight table says the same as drawing the lines one by one', () => {
  const table = tableOf(fresh.board);
  const grid = new DangerGrid(table);
  const all = grid.w * grid.h;
  let wrong = 0;
  let n = 0;
  for (let k = 0; k < 60; k++) {
    const s = (k * 997) % all;
    const a = grid.middle(s);
    const row = grid.row(s);
    for (let t = k % 7; t < all; t += 7) {
      const b = grid.middle(t);
      const groups = new Set(table.blockers().filter((p) => p.area && (segmentTouches(a, a, p.poly) || segmentTouches(b, b, p.poly))).map((p) => p.group));
      const clear = !table.blockers().some((p) => (p.area ? !groups.has(p.group) : p.dense && !segmentTouches(a, a, p.poly) && !segmentTouches(b, b, p.poly)) && segmentTouches(a, b, p.poly));
      n++;
      if ((row[t] === 1) !== clear) wrong++;
    }
  }
  assert.ok(n > 20000);
  // lines that just graze a corner may go either way
  assert.ok(wrong / n < 0.003, `${wrong} of ${n} differ`);
});

test('a spot behind a wall is safe from an enemy that cannot get round it, and not from one that can', () => {
  const w = put({ U_PROSECUTOR_SQUAD_A: [22, 12] });
  const a = w.bodies.get('U_PROSECUTOR_SQUAD_A')!;
  const grid = gridOf(w.table);
  const map = dangerMap(a, w.table);
  const still = new Uint8Array(grid.w * grid.h);
  for (const m of a.models) grid.row(grid.cell(m.base.x, m.base.y)).forEach((v, i) => { still[i] |= v; });
  let shown = 0;
  let safe = 0;
  for (let c = 0; c < map.length; c++) {
    if (dist(grid.middle(c), a.models[0].base) / PX > 22) continue;
    if (still[c] === 0 && map[c] !== SAFE) shown++;
    if (map[c] === SAFE) safe++;
  }
  assert.ok(shown > 50, `moving opens up ${shown} spots`);
  assert.ok(safe > 50, `${safe} spots stay safe`);
  // with no move at all it sees no more than from where it stands
  const stuck: Body = { ...a, spot: {}, stats: { ...a.stats, move: 0 } };
  const none = dangerMap(stuck, w.table);
  assert.ok([...none].filter((v) => v !== SAFE).length < [...map].filter((v) => v !== SAFE).length);
});

test('nobody shoots at a unit no spot in reach can see, and everybody in the open is in danger', () => {
  const w = put({ U_PROSECUTOR_SQUAD_A: [22, 12], U_BOYZ_E: [22, 12], U_STORMBOYZ_A: [22, 12] });
  const a = w.bodies.get('U_PROSECUTOR_SQUAD_A')!;
  const d = [...w.bodies.values()].find((b) => b.owner !== a.owner && b.where === 'table')!;
  const grid = gridOf(w.table);
  const map = dangerMap(a, w.table);
  let safe = 0;
  let open = 0;
  for (let c = 0; c < map.length; c += 3) {
    const at = shifted(d, grid.middle(c));
    const e = closestShot(a, at, w.table);
    const shoot = nextTurn(a, at, w.table).shoot.mean;
    if (e === SAFE) { assert.equal(shoot, 0); safe++; }
    else if (e <= 15 && sees(a, at, w.table)) { assert.ok(shoot > 0); open++; }
  }
  assert.ok(safe > 50 && open > 20, `${safe} safe, ${open} open`);
});

test('13.09: a unit that shot this turn or the turn before is not hidden', () => {
  const id = 'U_PROSECUTOR_SQUAD_A';
  const table = tableOf(fresh.board);
  const area = table.blockers().find((p) => p.area && p.dense)!;
  const at = [(area.x0 + area.x1) / 2 / PX - 0.8, (area.y0 + area.y1) / 2 / PX] as const;
  const now = 2 * 2; // round 2, first player's turn
  const when = (idx: number | null, active = 1) => {
    const w = put({ [id]: at }, (s) => { s.meta.active_player = active; if (idx !== null) s.units[id].flags = { ...s.units[id].flags, last_shot_idx: idx }; });
    return hidden(w.bodies.get(id)!, w.table);
  };
  const mine = Number(fresh.units[id].owner) === 1 ? 1 : 2;
  const cur = mine === 1 ? now : now + 1;
  assert.equal(when(null, mine), true);
  assert.equal(when(cur, mine), false, 'shot this turn: seen in the opponent\'s next turn');
  assert.equal(when(cur - 1, mine), true, 'shot in the opponent\'s last turn: hidden again by its next one');
});

test('asking from the shooter\'s side and from the target\'s side gives the same answer', () => {
  const w = put({ U_PROSECUTOR_SQUAD_A: [22, 12], U_STORMBOYZ_A: [22, 40] });
  const a = w.bodies.get('U_PROSECUTOR_SQUAD_A')!;
  const d = w.bodies.get('U_STORMBOYZ_A')!;
  const grid = gridOf(w.table);
  let n = 0;
  let wrong = 0;
  for (let c = 5; c < grid.w * grid.h; c += 11) {
    const there = shifted(a, grid.middle(c));
    const x = closestShot(there, d, w.table);
    const y = closestShot({ ...there, spot: {}, stands: true }, d, w.table);
    n++;
    const reach = Math.max(...a.stats.ranged.map((q) => q.weapon.range));
    if ((x <= reach || y <= reach) && Math.abs(x - y) > 0.01) wrong++;
  }
  // only lines right through a corner may differ
  assert.ok(wrong / n < 0.02, `${wrong} of ${n} differ`);
});

test('a finished game can be forgotten: what is kept about its board does not hold on to it', async () => {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  // a board no other test has asked about: the grid is made for the first table of its board
  const { board } = newRoom({ board: 'C', first: 'orks', seed: 2 }).state as Dict;
  const play = () => { const table = tableOf(structuredClone(board)); gridOf(table).row(0); return { table: new WeakRef(table), grid: gridOf(table) }; };
  const { table, grid } = play();
  for (let i = 0; i < 5 && table.deref(); i++) { await new Promise((r) => setTimeout(r, 10)); gc(); }
  assert.equal(table.deref(), undefined, 'the table of a finished game is still held');
  assert.equal(gridOf(tableOf(structuredClone(board))), grid, 'the next game on the same board shares what was worked out');
});
