// GODOT DEFECT ATTACHED-RIDE: a leader nobody placed goes along with its unit. 19.01: one unit, so it keeps to the same
// rules (03.01, 03.03, 03.04, 11.04, 13.06). Godot only nudges it off other models.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rideAlong } from '../src/rules/ride-along.ts';
import type { Ride } from '../src/rules/ride-along.ts';
import { chargeAttachedCharacterChanges } from '../src/phases/charge/index.ts';
import { godotDefectsWithout } from '../src/engine/index.ts';
import { createContext } from '../src/core/registry.ts';
import { createEngineContext } from '../src/replay/context.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Tx } from '../src/core/index.ts';
import { mctx } from '../src/phases/movement/context.ts';
import { processConfirmUnitMove } from '../src/phases/movement/moves.ts';

type Obj = { [k: string]: any };
const man = (id: string, x: number, y: number, mm = 32): Obj => ({ id, alive: true, current_wounds: 1, base_mm: mm, position: { x, y } });
const wall = { id: 'w', type: 'ruins', height_category: 'tall', polygon: [{ x: 500, y: 380 }, { x: 700, y: 380 }, { x: 700, y: 420 }, { x: 500, y: 420 }], walls: [{ id: 'w1', start: { x: 500, y: 400 }, end: { x: 700, y: 400 } }] };
const table = (): any => ({
  meta: {},
  board: { size: { width: 44, height: 60 }, terrain_features: [wall] },
  units: {
    SQUAD: { id: 'SQUAD', owner: 1, attached_to: null, embarked_in: null, attachment_data: { attached_characters: ['LEADER'] }, meta: { keywords: ['INFANTRY'] }, models: [man('m1', 600, 600), man('m2', 660, 600)] },
    LEADER: { id: 'LEADER', owner: 1, attached_to: 'SQUAD', embarked_in: null, meta: { keywords: ['INFANTRY', 'CHARACTER'] }, models: [man('m1', 600, 670, 40)] },
    FOE: { id: 'FOE', owner: 2, attached_to: null, embarked_in: null, meta: { keywords: ['INFANTRY'] }, models: [man('m1', 640, 300)] },
    BYSTANDER: { id: 'BYSTANDER', owner: 2, attached_to: null, embarked_in: null, meta: { keywords: ['INFANTRY'] }, models: [man('m1', 200, 200)] },
  },
});
const inWall = (p: Obj, r: number): boolean => Math.hypot(Math.max(500 - p.x, 0, p.x - 700), p.y - 400) < r;
const R40 = (40 / 25.4 / 2) * 40;

function lead(fixed: boolean, distance: number, paths: Obj): Obj {
  const s = table();
  const ctx = createContext({} as never) as any;
  if (fixed) ctx.settings = { ...ctx.settings, godotDefects: godotDefectsWithout('ATTACHED-RIDE') };
  const ch = chargeAttachedCharacterChanges(ctx, s, 'SQUAD', paths, true, { targets: ['FOE'], distance });
  return ch.find((c) => c.path === 'units.LEADER.models.0.position')!.value as Obj;
}

// the squad goes 6.75" up, over the wall; the same step puts the leader on it
const charge = { m1: [[600, 600], [600, 330]], m2: [[660, 600], [660, 335]] };
test('Godot-faithful: the leader rides into the wall', () => {
  const at = lead(false, 9, charge);
  assert.deepEqual([at.x, at.y], [600, 400]);
  assert.ok(inWall(at, R40));
});
test('fixed (new games): the leader ends clear of the wall, within the roll, with its unit', () => {
  const at = lead(true, 9, charge);
  assert.ok(!inWall(at, R40), JSON.stringify(at));
  assert.ok(Math.hypot(at.x - 600, at.y - 670) <= 9 * 40 + 0.5);
  assert.ok(Math.min(Math.hypot(at.x - 600, at.y - 330), Math.hypot(at.x - 660, at.y - 335)) <= 2.05 * 40 + R40 + 26);
});
test('fixed: no legal spot leaves the leader where it is', () => {
  const at = lead(true, 0.5, charge);
  assert.deepEqual([at.x, at.y], [600, 670]);
});

const ride = (over: Partial<Ride>): Obj => rideAlong(createContext({} as never), table(), { model: man('m1', 100, 1000, 40), ideal: { x: 100, y: 900 }, keywords: ['INFANTRY'], mates: [], others: [], avoid: [], inches: 6, ...over });
test('rideAlong: a legal spot is kept as it is', () => assert.deepEqual({ ...ride({}) }, { x: 100, y: 900 }));
test('rideAlong: not over the table edge (03.01)', () => assert.ok(ride({ ideal: { x: 10, y: 900 } }).x >= R40 - 0.5));
test('rideAlong: not in engagement range of an enemy it did not charge (03.04)', () => {
  const at = ride({ avoid: [man('e', 100, 800)] });
  assert.ok(Math.hypot(at.x - 100, at.y - 800) > 2 * 40 + R40 + 25);
});

// the other way round: only the leader was given a place, and its unit goes along by the same step
function drag(fixed: boolean): Obj[] {
  const s = table();
  const ctx = createEngineContext(nodeEngineData(), { initialState: s, actions: [] } as never, { seeds: new SeedSource({ testModeSeed: 1n, counter: 0 }) }) as any;
  if (fixed) ctx.settings = { ...ctx.settings, godotDefects: godotDefectsWithout('ATTACHED-RIDE') };
  s.meta = { phase: 7, active_player: 1, battle_round: 2 };
  s.phase_state = { movement: { active_moves: { SQUAD: {
    mode: 'NORMAL', completed: false, move_cap_inches: 6, model_moves: [], model_distances: {}, accumulated_distance: 0,
    staged_moves: [{ model_id: 'm1', model_source_unit_id: 'LEADER', from: { x: 600, y: 670 }, dest: { x: 600, y: 470 }, rotation: 0 }],
  } } } };
  const res = processConfirmUnitMove(mctx(ctx, s, new Tx(s)), { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'SQUAD', player: 1 } as never) as Obj;
  const now = new Map<string, Obj>(res.changes.map((c: Obj) => [c.path, c.value]));
  return s.units.SQUAD.models.map((m: Obj, i: number) => now.get(`units.SQUAD.models.${i}.position`) ?? m.position);
}
test('a unit taken along by its leader: Godot-faithful into the wall, fixed clear of it, within its move and off the others', () => {
  assert.ok(drag(false).some((p) => inWall(p, 25)));
  const at = drag(true);
  assert.ok(!at.some((p) => inWall(p, 25)), JSON.stringify(at));
  assert.ok(Math.hypot(at[0].x - 600, at[0].y - 600) <= 240.5 && Math.hypot(at[1].x - 660, at[1].y - 600) <= 240.5);
  assert.ok(Math.hypot(at[0].x - at[1].x, at[0].y - at[1].y) >= 50);
});
