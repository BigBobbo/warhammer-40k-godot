// GODOT DEFECT IMMOBILE-MOVE: 02.02 "If a model has an M characteristic of '-', it can be set up on the battlefield but otherwise
// cannot be moved." A Hammerfall Bunker (Move 0 in a game) was offered an Advance, and declared charges.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import type { State } from '../src/core/index.ts';
import { godotDefectsWithout } from '../src/engine/defects.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { movementPhase } from '../src/phases/movement/index.ts';
import { canUnitCharge } from '../src/phases/charge/queries.ts';
import { eligibleToCharge } from '../src/rules/charge.ts';
import { hasNoMove } from '../src/rules/immobile.ts';
import { getMoveType } from '../src/rules/movetypes/index.ts';
import type { MoveEnv } from '../src/rules/movetypes/index.ts';
import { solveReactiveMove, currentPositions } from '../src/rules/reactive-move.ts';
import { engagementDeps } from '../src/rules/targeting-deps.ts';
import { createTargetingMemo } from '../src/rules/visibility.ts';
import { targetingDeps } from './support/targeting-deps.ts';

type Obj = { [k: string]: any };

const unit = (id: string, owner: number, move: number, x: number, flags: Obj = {}): Obj => ({
  id, owner, status: UnitStatus.DEPLOYED, flags,
  meta: { name: id, keywords: ['VEHICLE'], stats: { move, toughness: 10, save: 3, wounds: 14 } },
  models: [{ id: 'm1', alive: true, wounds: 14, current_wounds: 14, base_mm: 100, base_type: 'circular', position: { x, y: 500 } }],
});

/** `gap`: inches between the two bases' edges. */
function rig(fixed: boolean, gap: number, move = 0, flags: Obj = {}): { env: MoveEnv; s: State; ctx: ReturnType<typeof createContext> } {
  const registry = new PhaseRegistry();
  registry.register(movementPhase);
  const ctx = createContext({ registry, seeds: new SeedSource({ testModeSeed: 1, counter: 0 }) });
  if (fixed) ctx.settings = { ...ctx.settings, godotDefects: godotDefectsWithout('IMMOBILE-MOVE') };
  const x = 500 + (100 / 25.4 + gap) * 40;
  const s = { meta: { phase: Phase.MOVEMENT, active_player: 1, battle_round: 2 }, units: { U_BUNKER: unit('U_BUNKER', 1, move, 500, flags), U_FOE: unit('U_FOE', 2, 6, x) }, factions: {}, players: {}, board: { size: { width: 44, height: 60 }, deployment_zones: [], terrain_features: [] } } as unknown as State;
  const env = { ctx, state: s, eng: engagementDeps({ ...targetingDeps(), memo: createTargetingMemo() } as never) } as unknown as MoveEnv;
  return { env, s, ctx };
}
const able = (env: MoveEnv, s: State, id: string): boolean => getMoveType(id)!.eligible(env, 'U_BUNKER', s as unknown as Obj).eligible;
const offers = (ctx: ReturnType<typeof createContext>, s: State): string[] =>
  movementPhase.availableActions(ctx, s).filter((a) => a.actor_unit_id === 'U_BUNKER').map((a) => String(a.type));

test('Move 0 is the datasheet "-"; a missing stat is not', () => {
  assert.equal(hasNoMove({ meta: { stats: { move: 0 } } }), true);
  assert.equal(hasNoMove({ meta: { stats: { move: 6 } } }), false);
  assert.equal(hasNoMove({ meta: { stats: {} } }), false);
});

test('out of engagement it only remains stationary', () => {
  const { env, s, ctx } = rig(true, 6);
  assert.deepEqual(offers(ctx, s), ['REMAIN_STATIONARY']);
  for (const type of ['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE']) assert.equal(movementPhase.validate(ctx, s, { type, actor_unit_id: 'U_BUNKER', player: 1 }).valid, false, type);
  for (const id of ['normal', 'advance', 'charge', 'surge']) assert.equal(able(env, s, id), false, id);
  assert.equal(canUnitCharge(env, (s.units as Obj).U_BUNKER, 1), false);
  assert.equal(eligibleToCharge(env, 'U_BUNKER', s as unknown as Obj), false);
  const origin = currentPositions('U_BUNKER', s as unknown as Obj);
  assert.deepEqual(solveReactiveMove(env, 'normal', 'U_BUNKER', origin, 6, {}, s as unknown as Obj), origin);
});

test('engaged it does not fall back, pile in or consolidate', () => {
  const { env, s, ctx } = rig(true, 0.5, 0, { was_eligible_to_fight: true });
  assert.deepEqual(offers(ctx, s), ['REMAIN_STATIONARY']);
  assert.equal(movementPhase.validate(ctx, s, { type: 'BEGIN_FALL_BACK', actor_unit_id: 'U_BUNKER', player: 1 }).valid, false);
  for (const id of ['fall_back', 'pile_in', 'consolidation']) assert.equal(able(env, s, id), false, id);
});

test('a unit with a Move is as before', () => {
  const { env, s, ctx } = rig(true, 6, 5);
  assert.deepEqual(offers(ctx, s), ['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'REMAIN_STATIONARY']);
  assert.equal(able(env, s, 'charge'), true);
  assert.equal(canUnitCharge(env, (s.units as Obj).U_BUNKER, 1), true);
});

test('faithful (Godot): it advances and charges like any other', () => {
  const { env, s, ctx } = rig(false, 6);
  assert.deepEqual(offers(ctx, s), ['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'REMAIN_STATIONARY']);
  assert.equal(able(env, s, 'charge'), true);
  assert.equal(canUnitCharge(env, (s.units as Obj).U_BUNKER, 1), true);
});
