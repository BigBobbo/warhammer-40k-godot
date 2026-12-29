// The placement tool: whatever it offers, the referee's own geometry agrees that the models may stand there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '../src/index.ts';
import { createPlacement } from '../src/placement/index.ts';
import type { Layout, MoveOptions } from '../src/placement/index.ts';
import { readWorld, Table } from '../src/facts/index.ts';
import type { Body } from '../src/facts/index.ts';
import { Rules } from '../src/rules.ts';
import { newRoom } from './support/game.ts';
import { dist, gap, overlaps, shapeOf, sweeps } from './support/shapes.ts';
import type { P } from './support/shapes.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON
const room = newRoom({ board: 'A', first: 'custodes', seed: 1 });
const fresh = room.state as Dict;
const walls = (fresh.board.terrain_features as Dict[]).filter((f) => f.piece_class === 'feature' && f.category === 'dense').map((f) => ((f.polygon?.data ?? f.polygon) as Dict[]).map((p): P => ({ x: p.x / 40, y: p.y / 40 })));

/** Units on the table at these places (inches); the rest are off it. */
function scene(units: Record<string, readonly (readonly [number, number])[]>): { s: Dict; tool: ReturnType<typeof createPlacement>; body: (id: string) => Body } {
  const s = redact(fresh as never, 1) as Dict;
  for (const u of Object.values(s.units) as Dict[]) {
    const at = units[u.id];
    u.status = at ? 2 : 0;
    u.models.forEach((m: Dict, i: number) => { m.alive = Boolean(at?.[i]); m.rotation = 0; m.position = at?.[i] ? { x: at[i][0] * 40, y: at[i][1] * 40 } : null; });
  }
  const rules = new Rules(room.ctx.data as never, s as never);
  const world = readWorld(rules.ctx, s as never, new Table(s.board));
  return { s, tool: createPlacement(rules, world), body: (id) => world.bodies.get(id)! };
}

function legal(s: Dict, b: Body, at: Layout, inches: number, what: string): void {
  const shapes = at.spots.map((p, i) => shapeOf(s.units[b.models[i].unit].models[b.models[i].index], { x: p.x / 40, y: p.y / 40 }, p.rot));
  const foes = (Object.values(s.units) as Dict[]).filter((u) => u.owner !== b.owner && u.status === 2).flatMap((u) => u.models.filter((m: Dict) => m.position).map((m: Dict) => shapeOf(m)));
  shapes.forEach((x, i) => {
    const m = s.units[b.models[i].unit].models[b.models[i].index];
    const len = at.paths[i].slice(1).reduce((a, p, k) => a + dist(at.paths[i][k], p) / 40, 0);
    assert.ok(len <= inches + 0.01, `${what}: model ${i} goes ${len.toFixed(2)}" of ${inches}"`);
    assert.ok(x.pts.every((p) => p.x >= -0.01 && p.y >= -0.01 && p.x <= 44.01 && p.y <= 60.01), `${what}: model ${i} is off the table`);
    assert.ok(!walls.some((w) => sweeps(m, x.c, x.c, at.spots[i].rot, w, 0.02)), `${what}: model ${i} is in a wall`);
    for (let j = 0; j < i; j++) assert.ok(!overlaps(x, shapes[j], 0.02), `${what}: models ${i} and ${j} overlap`);
    for (const f of foes) assert.ok(gap(x, f) > 2 - 0.01, `${what}: model ${i} ends engaged`);
    if (shapes.length > 1) assert.ok(shapes.some((y, j) => j !== i && gap(x, y) <= 2.01) && shapes.every((y) => gap(x, y) <= 9.01), `${what}: model ${i} is out of coherency`);
  });
}

const SQUAD = { U_PROSECUTOR_SQUAD_A: [[20, 28], [21.6, 28], [23.2, 28], [20, 29.6]] as const, U_STORMBOYZ_A: [[21, 38], [22.6, 38], [24.2, 38]] as const };

for (const [name, opts] of [['on foot', {}], ['flying', { flying: true }]] as [string, MoveOptions][]) {
  test(`a squad moving ${name} always ends legally`, () => {
    const { s, tool, body } = scene(SQUAD);
    const b = body('U_PROSECUTOR_SQUAD_A');
    const spots = tool.moveSpots(b, 6, opts);
    assert.ok(spots.length > 30, `${spots.length} spots`);
    let placed = 0;
    for (const to of spots) {
      const at = tool.move(b, to, 6, opts);
      if (!at) continue;
      placed++;
      legal(s, b, at, 6, `to ${to.at.x.toFixed()},${to.at.y.toFixed()}`);
    }
    assert.ok(placed > spots.length / 3, `${placed} of ${spots.length} spots could be used`);
  });
}

test('a vehicle drives round walls and never through them', () => {
  const { s, tool, body } = scene({ U_GUNWAGON_A: [[25, 51]], U_PROSECUTOR_SQUAD_A: [[22, 36]] });
  const b = body('U_GUNWAGON_A');
  const m = s.units.U_GUNWAGON_A.models[0];
  let used = 0;
  let corners = 0;
  for (const to of tool.moveSpots(b, 10)) {
    const at = tool.move(b, to, 10);
    if (!at) continue;
    used++;
    legal(s, b, at, 10, 'the wagon');
    const way = at.paths[0];
    if (way.length > 2) corners++;
    for (let i = 1; i < way.length; i++) for (const w of walls) assert.ok(!sweeps(m, { x: way[i - 1].x / 40, y: way[i - 1].y / 40 }, { x: way[i].x / 40, y: way[i].y / 40 }, way[i].rot, w, 0.06), 'through a wall');
  }
  assert.ok(used > 20 && corners > 0, `${used} spots, ${corners} round a corner`);
});

test('a charge ends engaged with its targets, in coherency and within the roll', () => {
  const { s, tool, body } = scene({ U_PROSECUTOR_SQUAD_A: [[21, 32], [22.6, 32], [24.2, 32]], U_STORMBOYZ_A: SQUAD.U_STORMBOYZ_A });
  const b = body('U_PROSECUTOR_SQUAD_A');
  const foe = body('U_STORMBOYZ_A');
  const ways = tool.charge(b, [foe], 7);
  assert.ok(ways.length > 0);
  const them = s.units.U_STORMBOYZ_A.models.filter((m: Dict) => m.position).map((m: Dict) => shapeOf(m));
  for (const at of ways) {
    const us = at.spots.map((p, i) => shapeOf(s.units.U_PROSECUTOR_SQUAD_A.models[b.models[i].index], { x: p.x / 40, y: p.y / 40 }, p.rot));
    assert.ok(us.some((x) => them.some((f: typeof x) => gap(x, f) <= 2)), 'not engaged');
    us.forEach((x, i) => {
      assert.ok(dist(at.paths[i][0], at.spots[i]) / 40 <= 7.01, 'too far');
      assert.ok(them.every((f: typeof x) => !overlaps(x, f, 0.02)), 'on top of the enemy');
      assert.ok(us.some((y, j) => j !== i && gap(x, y) <= 2.01), 'out of coherency');
    });
  }
  assert.equal(tool.charge(b, [foe], 1).length, 0, 'an inch is not enough');
});

test('a wagon near the edge never hangs over it, whichever way it is turned', () => {
  const { s, tool, body } = scene({ U_GUNWAGON_A: [[39, 44]] });
  const b = body('U_GUNWAGON_A');
  const spots = tool.moveSpots(b, 10);
  assert.ok(new Set(spots.map((x) => x.route!.spot.rot)).size > 1, 'only ever one way round');
  for (const to of spots) {
    const at = tool.move(b, to, 10);
    if (at) legal(s, b, at, 10, `wagon to ${to.at.x.toFixed()},${to.at.y.toFixed()}`);
  }
});
