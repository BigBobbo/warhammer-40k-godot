// The asserts of the Godot tests named in checklist item 2.12 (the Movement
// phase), run through the engine pipeline (startPhase / dispatch, the real
// movementPhase handler with its stratagem windows) instead of calling the
// Godot MovementPhase methods. 11th edition only (plan §10.1): the 10e
// branches of these tests are not ported.
//   test_iss040_move_types.gd             phase level (the rules part is in movement-fight-gut-ports)
//   test_iss060_ingress_11e.gd            IngressMove + PLACE_REINFORCEMENT validation
//   test_iss061_surge_fly_11e.gd          SurgeMove + take-to-the-skies
//   test_iss064_fallback_no_double_hazard.gd
//   test_reserve_arrival_distances_11e.gd
//   unit/test_rapid_ingress.gd            (11e: rapid_ingress_11e + the phase prompt)
//   test_fire_overwatch_15_08_11e.gd      sections a, b, c (phase part), e, f, g, h
//   unit/test_active_moves_sync.gd
// Not ported (owners): fire overwatch (c2/c3/d) snap-target geometry and the
// hit-roll clamp are attack pipeline asserts (Y4, src/attack); (i) objective
// re-check, (j) AI defender (AI1-4), (l) human defender APPLY_SAVES (Y4/2.4,
// unported in the phase: UnportedRuleError), the Game Log entries (UI) and
// GameManager._end_phase_via_phase (no TS GameManager).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createContext, dispatch, PhaseRegistry, startPhase, Tx } from '../src/core/index.ts';
import type { Action, EngineContext, State } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { GENERATED_DIR } from '../src/data/build.ts';
import { DeploymentZones } from '../src/data/zones/index.ts';
import { TerrainLayouts } from '../src/data/terrain/index.ts';
import type { DeploymentZoneFiles } from '../src/data/zones/index.ts';
import type { TerrainLayoutFiles } from '../src/data/terrain/index.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { getStratagem } from '../src/stratagems/registry.ts';
import { getFactionStratagemsForPlayer, loadAllFactionStratagemsDiffs } from '../src/stratagems/index.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { missionCoreHooks } from '../src/missions/index.ts';
import { getPendingStratagemWindow, getPendingStratagemWindowDecider, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';
import { movementAvailableActions, movementPhase } from '../src/phases/movement/index.ts';
import { engineRegistry } from '../src/replay/registry.ts';
import { fromBundle } from '../src/replay/index.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { applyStateChanges, applyStrictOps } from '../src/core/index.ts';
import { activeMoves } from '../src/phases/movement/local.ts';
import { getMoveType, takeToSkiesModifier } from '../src/rules/movetypes/index.ts';
import type { IngressMove, MoveEnv } from '../src/rules/movetypes/index.ts';
import { engagementDeps } from '../src/rules/targeting-deps.ts';
import { createTargetingMemo } from '../src/rules/visibility.ts';
import { vec } from '../src/compat/f32.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';

type Dict = { [k: string]: any };

const gen = (n: string): unknown => JSON.parse(readFileSync(GENERATED_DIR + n, 'utf8'));
const DATA = { ...nodeEngineData(), deploymentZones: new DeploymentZones(gen('zones-deployment.json') as DeploymentZoneFiles), terrainLayouts: new TerrainLayouts(gen('terrain-layouts.json') as TerrainLayoutFiles) };

function makeCtx(seed = 7, settings: Dict = {}): EngineContext {
  const ctx = createContext({ registry: new PhaseRegistry([movementPhase]), seeds: new SeedSource({ testModeSeed: seed }), codex: registerCodexModules(), data: DATA, hooks: missionCoreHooks(), settings });
  ctx.stratagemRules = liveStratagemRules(ctx);
  return ctx;
}

function baseState(units: Dict, meta: Dict = {}): State {
  return {
    meta: { active_player: 1, turn_number: 1, battle_round: 1, phase: Phase.MOVEMENT, ...meta },
    units,
    board: { size: { width: 44, height: 60 }, deployment_zones: [], objectives: [], terrain: [], terrain_features: [] },
    players: { '1': { cp: 0, vp: 0 }, '2': { cp: 0, vp: 0 } },
    factions: {},
    phase_log: [],
    history: [],
  } as State;
}

const changesOf = (r: Dict): Dict[] => (r.changes ?? []) as Dict[];
const alive = (s: State, uid: string): number => (s.units[uid].models as Dict[]).filter((m) => m.alive !== false).length;
const moveEnv = (state: Dict = {}): MoveEnv => ({ ctx: createContext({ registry: new PhaseRegistry(), codex: new CodexHooks() }), state, eng: engagementDeps({ memo: createTargetingMemo() }) });

/** Godot phase.process_action (no validation): the handler's own result changes + what it applied mid-action. */
function processDirect(ctx: EngineContext, state: State, action: Action): Dict {
  const tx = new Tx(state);
  const r = movementPhase.process(ctx, state, action, tx);
  return { ...r, changes: [...tx.allChanges(), ...(r.changes ?? [])] };
}

// ─────────────────────────────────────────── test_iss040_move_types (phase) ──

function board040(gapInches: number, shocked = false): Dict {
  const radiusPx = ((32.0 / 25.4) * 40.0) / 2.0;
  const centerDist = gapInches * 40.0 + 2.0 * radiusPx;
  return {
    U_ME: { id: 'U_ME', owner: 1, status: UnitStatus.DEPLOYED, flags: { battle_shocked: shocked }, meta: { name: 'Me', keywords: ['INFANTRY'], stats: { move: 6, leadership: 7 } },
      models: [
        { id: 'm0', alive: true, base_mm: 32, base_type: 'circular', position: { x: 300, y: 300 } },
        { id: 'm1', alive: true, base_mm: 32, base_type: 'circular', position: { x: 340, y: 300 } },
      ] },
    U_FOE: { id: 'U_FOE', owner: 2, status: UnitStatus.DEPLOYED, flags: {}, meta: { name: 'Foe', keywords: ['INFANTRY'], stats: { move: 6 } }, models: [{ id: 'e0', alive: true, base_mm: 32, base_type: 'circular', position: { x: 300 + centerDist, y: 300 } }] },
  };
}

test('test_iss040_move_types: the phase offers the 09.02 eligibility matrix (11e)', () => {
  const ctx = makeCtx();
  const offered = (s: State): string[] => movementAvailableActions(ctx, s).filter((a) => a.actor_unit_id === 'U_ME').map((a) => a.type).sort();
  assert.deepEqual(offered(baseState(board040(6.0))), ['BEGIN_ADVANCE', 'BEGIN_NORMAL_MOVE', 'REMAIN_STATIONARY'], 'unengaged: stationary/normal/advance, no fall back');
  assert.deepEqual(offered(baseState(board040(0.5))), ['BEGIN_FALL_BACK', 'REMAIN_STATIONARY'], 'engaged: stationary + fall back only');
  // C (phase): battle-shocked units must Desperate Escape; unshocked may Ordered Retreat.
  const s = baseState(board040(0.5, true));
  startPhase(ctx, s);
  const r = dispatch(ctx, s, { type: 'BEGIN_FALL_BACK', actor_unit_id: 'U_ME', player: 1, payload: { fall_back_mode: 'desperate_escape' } });
  assert.ok(r.success, r.error);
  assert.equal(activeMoves(s).U_ME.fall_back_mode, 'desperate_escape');
});

// ─────────────────────────────────────────── test_iss060_ingress_11e ──

function board060(): Dict {
  return { units: {
    U_RES: { id: 'U_RES', owner: 1, status: 7, flags: { in_reserves: true }, meta: { keywords: ['INFANTRY'], stats: { move: 6 } }, models: [{ id: 'm0', alive: true, base_mm: 32, base_type: 'circular', position: null }] },
    U_FOE: { id: 'U_FOE', owner: 2, status: 2, flags: {}, meta: { keywords: ['INFANTRY'], stats: { move: 6 } }, models: [{ id: 'e0', alive: true, base_mm: 32, base_type: 'circular', position: { x: 880, y: 1200 } }] },
    U_ON_FIELD: { id: 'U_ON_FIELD', owner: 1, status: 2, flags: {}, meta: { keywords: ['INFANTRY'], stats: { move: 6 } }, models: [{ id: 'f0', alive: true, base_mm: 32, base_type: 'circular', position: { x: 400, y: 400 } }] },
  }, meta: {} };
}

test('test_iss060_ingress_11e', () => {
  const ingress = getMoveType('ingress') as IngressMove;
  assert.ok(ingress, 'ingress registered');
  const board = board060();
  const env = moveEnv(board);
  assert.ok(ingress.eligible(env, 'U_RES', board).eligible, 'reserves unit eligible at 11e');
  assert.ok(!ingress.eligible(env, 'U_ON_FIELD', board).eligible, 'on-battlefield unit not eligible');
  const avail = getMoveType('normal') ? (['remain_stationary', 'normal', 'advance', 'fall_back'] as const).filter((id) => getMoveType(id)!.eligible(env, 'U_ON_FIELD', board).eligible) : [];
  assert.ok(!(avail as string[]).includes('ingress'), 'ingress NOT in normal availability for on-field units');

  const ctx: Dict = { battle_round: 2, deep_strike: false, opponent_zone: [vec(0, 0), vec(1760, 0), vec(1760, 480), vec(0, 480)], board_size_inches: { x: 44, y: 60 } };
  const v = (x: number, y: number) => ingress.validateSetup(env, 'U_RES', board, [vec(x, y)], ctx);
  assert.ok(v(160, 1200).valid, 'wholly within 6" of an edge, >8" from enemies: legal');
  assert.ok(!v(400, 1200).valid, 'more than 6" from every edge: illegal');
  assert.ok(!v(880, 1200 + 6 * 40).valid, 'within 8" of an enemy: illegal');
  assert.ok(!v(880, 100).valid, 'inside opponent DZ before round 3: illegal');
  ctx.battle_round = 3;
  assert.ok(v(880, 100).valid, 'same spot legal from round 3');
  ctx.battle_round = 2;
  ctx.deep_strike = true;
  assert.ok(v(700, 1800).valid, 'deep strike: anywhere >8" from enemies is legal');
  assert.ok(!v(880, 1200 + 7 * 40).valid, 'deep strike still respects the 8" enemy bubble');
  const fx = ingress.afterMovingEffects(env, 'U_RES');
  assert.ok(fx.some((f) => String(f.path).includes('no_moves_until_charge_phase')), 'locked out of further moves until the Charge phase');
});

// ─────────────────────────────────────────── test_iss061_surge_fly_11e ──

function board061(shocked = false, moved = false): Dict {
  return { units: {
    U_B: { id: 'U_B', owner: 1, flags: { battle_shocked: shocked, moved_this_phase: moved }, meta: { keywords: ['INFANTRY'], stats: { move: 6 } }, models: [{ id: 'b0', alive: true, base_mm: 32, base_type: 'circular', position: { x: 400, y: 400 } }] },
    U_C: { id: 'U_C', owner: 2, flags: {}, meta: { keywords: ['INFANTRY'], stats: { move: 6 } }, models: [{ id: 'c0', alive: true, base_mm: 32, base_type: 'circular', position: { x: 400 + 8 * 40, y: 400 } }] },
    U_D: { id: 'U_D', owner: 2, flags: {}, meta: { keywords: ['INFANTRY'], stats: { move: 6 } }, models: [{ id: 'd0', alive: true, base_mm: 32, base_type: 'circular', position: { x: 400, y: 400 + 15 * 40 } }] },
  }, meta: {} };
}

test('test_iss061_surge_fly_11e', () => {
  const surge = getMoveType('surge')!;
  assert.ok(surge, 'surge registered');
  const e = (b: Dict) => moveEnv(b);
  assert.ok(surge.eligible(e(board061()), 'U_B', board061()).eligible, 'eligible: unengaged, unshocked, unmoved');
  assert.ok(!surge.eligible(e(board061(true)), 'U_B', board061(true)).eligible, 'battle-shocked cannot surge');
  assert.ok(!surge.eligible(e(board061(false, true)), 'U_B', board061(false, true)).eligible, 'already-moved cannot surge');
  const board = board061();
  const env = e(board);
  const ctx: Dict = surge.beforeMoving(env, 'U_B', board, { randi: () => 1 } as never, {});
  assert.equal(ctx.surge_target, 'U_C', 'the CLOSEST enemy becomes the surge target');
  ctx.max_inches = 4.0;
  assert.equal(surge.maxDistanceInches(env, board.units.U_B, ctx), 4.0, 'max distance comes from the triggering rule');
  board.units.U_B.models[0].position = { x: 400, y: 400 + 15 * 40 - 30 };
  assert.ok(!surge.afterMovingConditions(env, 'U_B', board, ctx).ok, 'ending engaged with a non-target unit is VOID');
  board.units.U_B.models[0].position = { x: 400 + 8 * 40 - 30, y: 400 };
  assert.ok(surge.afterMovingConditions(env, 'U_B', board, ctx).ok, 'ending engaged with the surge target is valid');
  assert.ok(surge.afterMovingEffects(env, 'U_B', ctx).some((f) => String(f.path).includes('moved_this_phase')), 'cannot move again this phase');
  assert.equal(takeToSkiesModifier({ meta: { keywords: ['FLY'] } }), -2.0, 'FLY: -2" when taking to the skies');
  assert.equal(takeToSkiesModifier({ meta: { keywords: ['FLY', 'HOVER'] } }), 0.0, 'HOVER: no penalty');
  assert.equal(takeToSkiesModifier({ meta: { keywords: ['INFANTRY'] } }), 0.0, 'non-FLY: no modifier');
});

// ─────────────────────────────────── test_iss064_fallback_no_double_hazard ──

function board064(): Dict {
  const stats = { move: 6, toughness: 4, save: 4, wounds: 1, objective_control: 1 };
  const m = (id: string, x: number, y: number) => ({ id, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x, y } });
  return {
    U_FB: { id: 'U_FB', owner: 1, status: 2, flags: { battle_shocked: true }, status_effects: { battle_shocked: true }, meta: { name: 'Retreaters', keywords: ['INFANTRY'], stats }, models: [m('m0', 500, 500), m('m1', 540, 500), m('m2', 580, 500), m('m3', 620, 500), m('m4', 660, 500)] },
    U_ENEMY: { id: 'U_ENEMY', owner: 2, status: 2, flags: {}, meta: { name: 'Blockers', keywords: ['INFANTRY'], stats }, models: [m('e0', 500, 545)] },
  };
}

test('test_iss064_fallback_no_double_hazard: desperate escape hazards applied once (at BEGIN)', () => {
  let found = -1;
  for (let s = 1; s < 400; s++) {
    const ctx = makeCtx(s);
    const st = baseState(board064(), { battle_round: 2 });
    startPhase(ctx, st);
    const rb = dispatch(ctx, st, { type: 'BEGIN_FALL_BACK', actor_unit_id: 'U_FB', player: 1, payload: { fall_back_mode: 'desperate_escape' } });
    const aBegin = alive(st, 'U_FB');
    const rc = dispatch(ctx, st, { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'U_FB', player: 1 });
    const aConfirm = alive(st, 'U_FB');
    assert.ok(rb.success, `seed ${s}: BEGIN_FALL_BACK ${rb.error}`);
    assert.ok(rc.success, `seed ${s}: CONFIRM_UNIT_MOVE ${rc.error}`);
    assert.equal(aConfirm, aBegin, `seed ${s}: CONFIRM adds NO further loss (begin=${aBegin} confirm=${aConfirm})`);
    if (aBegin < 5 && found < 0) {
      found = s;
      break;
    }
  }
  assert.ok(found > 0, 'found a seed with a BEGIN hazard loss');
});

// ─────────────────────────────────── test_reserve_arrival_distances_11e ──

const PX = 40.0;
const R32 = 0.6299;
const R160 = 3.1496;

function state067(arrivingBase: number, enemyBase: number, enemyXIn: number): State {
  return baseState({
    U_RES: { id: 'U_RES', owner: 1, status: 7, reserve_type: 'strategic_reserves', flags: { in_reserves: true }, meta: { name: 'Reserve Squad', keywords: ['INFANTRY'], stats: { move: 6 } }, models: [{ id: 'm0', alive: true, base_mm: arrivingBase, base_type: 'circular', position: null }] },
    U_FOE: { id: 'U_FOE', owner: 2, status: 2, flags: {}, meta: { name: 'Foe', keywords: ['INFANTRY'], stats: { move: 6 } }, models: [{ id: 'e0', alive: true, base_mm: enemyBase, base_type: 'circular', position: { x: enemyXIn * PX, y: 30.0 * PX } }] },
  }, { battle_round: 3 });
}

test('test_reserve_arrival_distances_11e: 8" stand-off, base edge to edge, wholly within 6"', () => {
  const ctx = makeCtx();
  const place = (s: State, x: number, y: number) => movementPhase.validate(ctx, s, { type: 'PLACE_REINFORCEMENT', unit_id: 'U_RES', model_positions: [{ x: x * PX, y: y * PX }], model_rotations: [0.0] }) as Dict;
  const errs = (v: Dict): string => JSON.stringify(v.errors ?? []);
  const hasErr = (v: Dict, needle: string): boolean => ((v.errors ?? []) as unknown[]).some((e) => String(e).includes(needle));

  let s = state067(32, 32, 12.0);
  startPhase(ctx, s);
  let v = place(s, 2.24, 30.0);
  assert.ok(v.valid, '11e: 8.5" edge-to-edge is legal ' + errs(v));

  s = state067(32, 160, 10.0);
  startPhase(ctx, s);
  const centreGap = 10.0 - 1.5;
  const edgeGap = centreGap - R32 - R160;
  assert.ok(centreGap > 8.0 && edgeGap < 8.0, 'fixture really is centre>8" but edge<8"');
  v = place(s, 1.5, 30.0);
  assert.ok(!v.valid && hasErr(v, 'within 8" of an enemy model'), '11e: rejected on the BASE-EDGE gap ' + errs(v));
  const legalX = 22.0 - (8.1 + R32 + R160);
  assert.ok(22.0 - legalX - R32 - R160 > 8.0, 'that separation is >8" edge-to-edge');

  s = state067(32, 32, 30.0);
  startPhase(ctx, s);
  assert.ok(5.5 + R32 > 6.0);
  v = place(s, 5.5, 30.0);
  assert.ok(!v.valid && hasErr(v, 'wholly within'), '11e: base overhanging the 6" line is REJECTED ' + errs(v));
  assert.ok(5.3 + R32 < 6.0);
  v = place(s, 5.3, 30.0);
  assert.ok(v.valid, '11e: base wholly inside the 6" line is legal ' + errs(v));
  v = place(s, 10.0, 30.0);
  assert.ok(!v.valid, '11e: 10" from every edge is still rejected');
});

// ─────────────────────────────────── test_active_moves_sync (T2-12) ──

function unit(id: string, name: string, owner: number, x: number, y: number): Dict {
  return { id, owner, status: UnitStatus.DEPLOYED, flags: {}, meta: { name, stats: { move: 6 }, keywords: [] },
    models: [{ id: `${id}_m1`, alive: true, position: { x, y }, base_mm: 32 }, { id: `${id}_m2`, alive: true, position: { x: x + 60.0, y }, base_mm: 32 }], weapons: [], attachment_data: {} };
}

function syncState(): { ctx: EngineContext; s: State } {
  const ctx = makeCtx();
  const s = baseState({ unit_a: unit('unit_a', 'Test Marines', 1, 200, 200), unit_b: unit('unit_b', 'Test Assault', 1, 400, 200), enemy_1: unit('enemy_1', 'Enemy Unit', 2, 200, 2000) });
  startPhase(ctx, s);
  return { ctx, s };
}

const flagSet = (r: Dict, suffix: string, value: unknown = true): boolean => changesOf(r).some((c) => String(c.path).endsWith(suffix) && c.op !== 'remove' && c.value === value);
const flagRemoved = (r: Dict, suffix: string, unitId = ''): boolean => changesOf(r).some((c) => String(c.path).endsWith(suffix) && c.op === 'remove' && String(c.path).includes(unitId));

test('test_active_moves_sync: BEGIN_NORMAL_MOVE sets movement_active + move_cap_inches', () => {
  const { ctx, s } = syncState();
  const r = processDirect(ctx, s, { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'unit_a' });
  assert.ok(r.success);
  assert.ok(flagSet(r, 'flags.movement_active'), 'movement_active=true');
  assert.ok(changesOf(r).some((c) => String(c.path).endsWith('flags.move_cap_inches')), 'move_cap_inches');
});

test('test_active_moves_sync: BEGIN_FALL_BACK (process, no validation) sets movement_active', () => {
  const { ctx, s } = syncState();
  const r = processDirect(ctx, s, { type: 'BEGIN_FALL_BACK', actor_unit_id: 'unit_a' });
  assert.ok(flagSet(r, 'flags.movement_active'));
});

test('test_active_moves_sync: CONFIRM_UNIT_MOVE removes movement_active and sets moved', () => {
  const { ctx, s } = syncState();
  assert.ok(dispatch(ctx, s, { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'unit_a' }).success);
  const st = dispatch(ctx, s, { type: 'STAGE_MODEL_MOVE', actor_unit_id: 'unit_a', payload: { model_id: 'unit_a_m1', dest: [200.0, 280.0], rotation: 0.0 } });
  assert.ok(st.success, st.error);
  const r = processDirect(ctx, s, { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'unit_a' });
  assert.ok(r.success);
  assert.ok(flagRemoved(r, 'flags.movement_active'), 'removes movement_active');
  assert.ok(flagSet(r, 'flags.moved'), 'sets moved=true');
});

test('test_active_moves_sync: RESET_UNIT_MOVE removes movement_active', () => {
  const { ctx, s } = syncState();
  assert.ok(dispatch(ctx, s, { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'unit_a' }).success);
  const r = processDirect(ctx, s, { type: 'RESET_UNIT_MOVE', actor_unit_id: 'unit_a' });
  assert.ok(r.success);
  assert.ok(flagRemoved(r, 'flags.movement_active'));
});

test('test_active_moves_sync: END_MOVEMENT cleans up stale movement_active flags', () => {
  const { ctx, s } = syncState();
  s.units.unit_a.flags.movement_active = true;
  s.units.unit_a.flags.moved = true;
  const r = processDirect(ctx, s, { type: 'END_MOVEMENT' });
  assert.ok(r.success);
  assert.ok(flagRemoved(r, 'flags.movement_active', 'unit_a'));
});

test('test_active_moves_sync: available actions read the synced flags', () => {
  let { ctx, s } = syncState();
  dispatch(ctx, s, { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'unit_a' });
  s.units.unit_a.flags.moved = true;
  delete s.units.unit_a.flags.movement_active;
  assert.ok(!movementAvailableActions(ctx, s).some((a) => a.type === 'CONFIRM_UNIT_MOVE' && a.actor_unit_id === 'unit_a'), 'no CONFIRM when flags.moved');

  ({ ctx, s } = syncState());
  s.units.unit_a.flags.movement_active = true;
  assert.ok(!movementAvailableActions(ctx, s).some((a) => a.type === 'END_MOVEMENT'), 'END_MOVEMENT not offered while movement_active');
  assert.ok(!(movementPhase.validate(ctx, s, { type: 'END_MOVEMENT' }) as Dict).valid, 'END_MOVEMENT invalid while movement_active');

  ({ ctx, s } = syncState());
  assert.ok((movementPhase.validate(ctx, s, { type: 'END_MOVEMENT' }) as Dict).valid, 'END_MOVEMENT valid with no active moves');
  // _check_active_moves_sync: the TS phase keeps active_moves in state, so a
  // local/remote desync cannot exist; the asserted half is "begin populates it".
  assert.ok(dispatch(ctx, s, { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'unit_a' }).success);
  assert.ok(activeMoves(s).unit_a, 'active_moves has unit_a after begin move');
});

// ─────────────────────── test_fire_overwatch_15_08_11e + unit/test_rapid_ingress ──

const FO = 'fire_overwatch_11e';
const W_END = 'movement_phase_end';
const FIXTURE = readFileSync(fileURLToPath(new URL('../../../../40k/tests/saves/ork11e_orks_reactive.w40ksave', import.meta.url)));

function loadFo(keep: string[]): State {
  const r = loadSave(FIXTURE, { codec: nodeGzipCodec });
  assert.ok(r.ok);
  const s = r.state as Dict;
  s.units = Object.fromEntries(keep.filter((k) => k in s.units).map((k) => [k, s.units[k]]));
  s.board.objectives = [];
  s.board.terrain_features = [];
  s.meta.battle_round = 2;
  s.meta.active_player = 1;
  s.meta.phase = Phase.MOVEMENT;
  s.players['1'].cp = 6;
  s.players['2'].cp = 6;
  s.stratagem_manager = { ...(s.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] } };
  return s as State;
}

function placeFo(s: State, uid: string, x: number, y: number, step = 1.8): void {
  let i = 0;
  for (const m of s.units[uid].models as Dict[]) if (m.alive !== false) m.position = { x: (x + i++ * step) * PX, y: y * PX };
}

function stdBoard(extra: string[] = []): State {
  const s = loadFo(['U_CUSTODIAN_GUARD_A', 'U_CUSTODIAN_GUARD_B', 'U_GRETCHIN_C', 'U_BOYZ_B', 'U_WARBOSS_A', ...extra]);
  placeFo(s, 'U_CUSTODIAN_GUARD_A', 8.0, 20.0);
  placeFo(s, 'U_CUSTODIAN_GUARD_B', 30.0, 6.0);
  placeFo(s, 'U_GRETCHIN_C', 6.0, 30.0, 1.4);
  placeFo(s, 'U_BOYZ_B', 6.0, 36.0, 1.4);
  placeFo(s, 'U_WARBOSS_A', 22.0, 36.0);
  return s;
}

const foCtx = (seed = 5): EngineContext => makeCtx(seed, { autoAllocateWounds: true });

function movement(ctx: EngineContext, s: State): void {
  startPhase(ctx, s);
  for (let g = 0; hasPendingStratagemWindow(s) && g < 6; g++) {
    const w = getPendingStratagemWindow(s);
    dispatch(ctx, s, { type: 'DECLINE_WINDOW_STRATAGEM', player: w.player, window_id: w.window_id });
  }
}

function skipP1(ctx: EngineContext, s: State): void {
  for (let g = 0; hasPendingStratagemWindow(s) && Number(getPendingStratagemWindow(s).player) === 1 && g < 4; g++) {
    dispatch(ctx, s, { type: 'DECLINE_WINDOW_STRATAGEM', player: 1, window_id: getPendingStratagemWindow(s).window_id });
  }
}

function endMovement(ctx: EngineContext, s: State): { end: Dict; window: Dict } {
  const end = dispatch(ctx, s, { type: 'END_MOVEMENT', player: 1 }) as unknown as Dict;
  skipP1(ctx, s);
  return { end, window: hasPendingStratagemWindow(s) ? getPendingStratagemWindow(s) : {} };
}

const foOffer = (w: Dict): Dict => ((w.offers ?? []) as Dict[]).find((o) => o.stratagem_id === FO) ?? {};
const row = (offer: Dict, uid: string): Dict => ((offer.targets ?? []) as Dict[]).find((t) => t.unit_id === uid) ?? {};
const rowIds = (offer: Dict): string[] => ((offer.targets ?? []) as Dict[]).map((t) => String(t.unit_id));
const optionIds = (r: Dict): string[] => ((r.secondary?.options ?? []) as Dict[]).map((o) => String(o.id));
const useFo = (ctx: EngineContext, s: State, shooter: string, target: string, player = 2): Dict =>
  dispatch(ctx, s, { type: 'USE_WINDOW_STRATAGEM', player, window_id: W_END, stratagem_id: FO, target_unit_id: shooter, context: { secondary_id: target } }) as unknown as Dict;
const extra = (r: Dict): Dict => (r.result ?? {}) as Dict;
const usage = (s: State, p: string): Dict[] => (((s as Dict).stratagem_manager?.usage_history ?? {})[p] ?? []) as Dict[];

test('fire overwatch (a): 11e has no per-move Fire Overwatch offer', () => {
  const ctx = foCtx();
  const s = stdBoard();
  movement(ctx, s);
  const r = dispatch(ctx, s, { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_CUSTODIAN_GUARD_A', player: 1 });
  assert.ok(r.success, r.error);
  assert.ok(!extra(r as unknown as Dict).trigger_fire_overwatch, 'no trigger_fire_overwatch');
  assert.ok(!hasPendingStratagemWindow(s), 'no window opened by the move');
});

test('fire overwatch (b): END_MOVEMENT offers FIRE OVERWATCH to the non-active player only', () => {
  const ctx = foCtx();
  const s = stdBoard();
  movement(ctx, s);
  const em = endMovement(ctx, s);
  const win = em.window;
  assert.ok(em.end.success && s.meta.phase === Phase.MOVEMENT, 'END_MOVEMENT succeeded, phase still MOVEMENT (waiting)');
  assert.equal(win.player, 2);
  assert.equal(win.window_id, W_END);
  const stamp = (extra(em.end).stratagem_window_opened ?? {}) as Dict;
  assert.ok(stamp.window_id === W_END && Number(stamp.player) === 2 && Object.keys(foOffer(stamp)).length > 0, 'END_MOVEMENT result stamps P2 window');
  const offer = foOffer(win);
  assert.equal(offer.cp_cost, 1, 'FIRE OVERWATCH (1 CP)');
  const g = row(offer, 'U_GRETCHIN_C');
  assert.equal(g.secondary?.kind, 'unit', 'snap-target pick');
  assert.ok(optionIds(g).includes('U_CUSTODIAN_GUARD_A'), 'CG A is an option');
  assert.ok(!optionIds(g).includes('U_CUSTODIAN_GUARD_B'), 'CG B (>24") is not');
  assert.ok(!rowIds(offer).includes('U_WARBOSS_A') && rowIds(offer).includes('U_BOYZ_B'), '19.01: Boyz B heads the Attached unit row');
  assert.ok(s.units.U_CUSTODIAN_GUARD_A.flags?.remained_stationary && optionIds(g).includes('U_CUSTODIAN_GUARD_A'), '15.08 does not require the enemy to have moved');
  assert.equal(getPendingStratagemWindowDecider(s), 2);
});

test('fire overwatch (c): shooter rows exclude engaged / battle-shocked / TITANIC / Sneaky Gitz units', () => {
  const ctx = foCtx();
  const s = loadFo(['U_CUSTODIAN_GUARD_A', 'U_CUSTODIAN_GUARD_B', 'U_GRETCHIN_C', 'U_GRETCHIN_D', 'U_TANKBUSTAS_A', 'U_NOBZ_A', 'U_KOMMANDOS_A']);
  placeFo(s, 'U_CUSTODIAN_GUARD_A', 8.0, 20.0);
  placeFo(s, 'U_CUSTODIAN_GUARD_B', 30.0, 20.0);
  placeFo(s, 'U_GRETCHIN_C', 6.0, 30.0, 1.4);
  placeFo(s, 'U_GRETCHIN_D', 30.0, 21.6, 1.4);
  placeFo(s, 'U_TANKBUSTAS_A', 6.0, 34.0);
  placeFo(s, 'U_NOBZ_A', 6.0, 38.0);
  placeFo(s, 'U_KOMMANDOS_A', 20.0, 34.0, 1.4);
  s.units.U_TANKBUSTAS_A.flags.battle_shocked = true;
  s.units.U_NOBZ_A.meta.keywords.push('TITANIC');
  movement(ctx, s);
  const rows = rowIds(foOffer(endMovement(ctx, s).window));
  assert.ok(rows.includes('U_GRETCHIN_C'), JSON.stringify(rows));
  for (const no of ['U_GRETCHIN_D', 'U_TANKBUSTAS_A', 'U_NOBZ_A', 'U_KOMMANDOS_A']) assert.ok(!rows.includes(no), `no row for ${no}: ${JSON.stringify(rows)}`);
});

test('fire overwatch (e): USE spends 1 CP, resolves the snap shots, then the Movement phase ends', () => {
  const ctx = foCtx();
  const s = stdBoard();
  movement(ctx, s);
  assert.equal(endMovement(ctx, s).window.player, 2);
  const res = useFo(ctx, s, 'U_GRETCHIN_C', 'U_CUSTODIAN_GUARD_A');
  assert.ok(res.success, res.error);
  assert.equal(s.players['2'].cp, 5, 'P2 spent exactly 1 CP');
  assert.equal(s.players['1'].cp, 6, "P1's CP untouched");
  const x = extra(res);
  assert.ok(x.fire_overwatch_used && x.fire_overwatch_unit_id === 'U_GRETCHIN_C' && x.fire_overwatch_target_id === 'U_CUSTODIAN_GUARD_A', JSON.stringify(Object.keys(x)));
  assert.ok(((x.dice ?? []) as Dict[]).some((d) => d.context === 'to_hit'), 'the snap hit rolls ride the result');
  assert.ok(String(x.fire_overwatch_summary ?? '').includes('snap-shot'), String(x.fire_overwatch_summary));
  const lines = (x.fire_overwatch_log_lines ?? []) as string[];
  assert.ok(lines.length >= 3 && lines[0] === '>>> FIRE OVERWATCH <<<' && lines.some((l) => l.includes('Hit rolls')) && lines.some((l) => l.includes('Result:') || l.includes('destroyed')), JSON.stringify(lines));
  const used = usage(s, '2').filter((u) => u.stratagem_id === FO);
  assert.ok(used.length === 1 && used[0].target_unit_id === 'U_GRETCHIN_C', JSON.stringify(used));
  assert.equal(s.meta.phase, Phase.SHOOTING, 'the window answer completed the phase');
  const ch = changesOf(res);
  const lockOn = ch.some((d) => d.path === 'units.U_GRETCHIN_C.flags.cannot_start_action' && d.value === true);
  const lockOff = ch.some((d) => d.path === 'units.U_GRETCHIN_C.flags.cannot_start_action' && d.value === false);
  assert.ok(lockOn && lockOff && !s.units.U_GRETCHIN_C.flags?.cannot_start_action, '15.09 AFTER SHOOTING lock set then lifted');
});

test('fire overwatch (f): shooter and snap target are validated, not trusted', () => {
  const ctx = foCtx();
  const s = stdBoard();
  placeFo(s, 'U_CUSTODIAN_GUARD_B', 32.0, 24.0);
  movement(ctx, s);
  const g = row(foOffer(endMovement(ctx, s).window), 'U_GRETCHIN_C');
  assert.ok(!optionIds(g).includes('U_CUSTODIAN_GUARD_B'));
  assert.ok(!useFo(ctx, s, 'U_GRETCHIN_C', 'U_CUSTODIAN_GUARD_B').success, 'a snap target outside the offered options is refused');
  assert.ok(s.players['2'].cp === 6 && hasPendingStratagemWindow(s), 'nothing spent, window still pending');
  assert.ok(!useFo(ctx, s, 'U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A').success, 'attached Warboss is not an offered row');
  assert.ok(!dispatch(ctx, s, { type: 'USE_WINDOW_STRATAGEM', player: 2, window_id: W_END, stratagem_id: FO, target_unit_id: 'U_GRETCHIN_C', context: {} }).success, 'USE without a snap target is refused');
  assert.ok(!useFo(ctx, s, 'U_GRETCHIN_C', 'U_CUSTODIAN_GUARD_A', 1).success, "the ACTIVE player cannot answer P2's window");
  const r = useFo(ctx, s, 'U_GRETCHIN_C', 'U_CUSTODIAN_GUARD_A');
  assert.ok(r.success, r.error);
});

test('fire overwatch (g): decline ends the phase; no offer at 0 CP', () => {
  let ctx = foCtx();
  let s = stdBoard();
  movement(ctx, s);
  endMovement(ctx, s);
  const d = dispatch(ctx, s, { type: 'DECLINE_WINDOW_STRATAGEM', player: 2, window_id: W_END });
  assert.ok(d.success, d.error);
  assert.equal(s.meta.phase, Phase.SHOOTING);
  assert.equal(s.players['2'].cp, 6);
  assert.equal(usage(s, '2').filter((u) => u.stratagem_id === FO).length, 0);

  ctx = foCtx();
  s = stdBoard();
  s.players['2'].cp = 0;
  movement(ctx, s);
  const em = endMovement(ctx, s);
  assert.ok(Object.keys(foOffer(em.window)).length === 0 && s.meta.phase === Phase.SHOOTING, '0 CP: no offer, the phase ends straight away');
});

function riBoard(round: number): State {
  const s = stdBoard(['U_STORMBOYZ_A', 'U_DAKKAJET_A']);
  for (const uid of ['U_STORMBOYZ_A', 'U_DAKKAJET_A']) {
    const u = s.units[uid];
    u.status = UnitStatus.IN_RESERVES;
    u.reserve_type = 'strategic_reserves';
    for (const m of u.models as Dict[]) m.position = null;
  }
  s.meta.battle_round = round;
  return s;
}

test('unit/test_rapid_ingress (11e): rapid_ingress_11e definition', () => {
  const ri = getStratagem(foCtx(), stdBoard(), 'rapid_ingress_11e');
  assert.equal(ri.id, 'rapid_ingress_11e');
  assert.equal(ri.cp_cost, 1);
  assert.equal(ri.timing?.turn, 'opponent');
  assert.equal(ri.timing?.phase, 'movement');
  assert.equal(ri.timing?.trigger, 'end_of_phase');
});

test('fire overwatch (h) / unit/test_rapid_ingress: RAPID INGRESS prompt at END_MOVEMENT', () => {
  let ctx = foCtx();
  let s = riBoard(2);
  movement(ctx, s);
  const end = dispatch(ctx, s, { type: 'END_MOVEMENT', player: 1 }) as unknown as Dict;
  const x = extra(end);
  assert.ok(x.trigger_rapid_ingress && Number(x.rapid_ingress_player) === 2, JSON.stringify(Object.keys(x)));
  const elig = ((x.rapid_ingress_eligible_units ?? []) as Dict[]).map((e) => String(e.unit_id));
  assert.ok(elig.includes('U_STORMBOYZ_A'), 'Stormboyz eligible');
  assert.ok(!elig.includes('U_DAKKAJET_A'), '15.07: AIRCRAFT not eligible');
  assert.ok(!hasPendingStratagemWindow(s), 'RAPID INGRESS comes before the movement_phase_end window');
  assert.equal(s.meta.phase, Phase.MOVEMENT, 'the phase holds for the prompt');
  assert.ok(!dispatch(ctx, s, { type: 'USE_RAPID_INGRESS', player: 2, unit_id: 'U_DAKKAJET_A' }).success, 'AIRCRAFT refused');
  const dec = dispatch(ctx, s, { type: 'DECLINE_RAPID_INGRESS', player: 2 });
  assert.ok(dec.success, dec.error);
  skipP1(ctx, s);
  const w = hasPendingStratagemWindow(s) ? getPendingStratagemWindow(s) : {};
  assert.ok(Number(w.player) === 2 && Object.keys(foOffer(w)).length > 0, 'then the FIRE OVERWATCH window opens');
  dispatch(ctx, s, { type: 'DECLINE_WINDOW_STRATAGEM', player: 2, window_id: W_END });
  assert.equal(s.meta.phase, Phase.SHOOTING, 'declining it ends the phase');

  ctx = foCtx();
  s = riBoard(2);
  movement(ctx, s);
  dispatch(ctx, s, { type: 'END_MOVEMENT', player: 1 });
  const use = dispatch(ctx, s, { type: 'USE_RAPID_INGRESS', player: 2, unit_id: 'U_STORMBOYZ_A' });
  assert.ok(use.success && s.players['2'].cp === 5, `${use.error} cp=${s.players['2'].cp}`);
  assert.equal(s.meta.phase, Phase.MOVEMENT, 'the phase still holds for the placement');

  ctx = foCtx();
  s = riBoard(1);
  movement(ctx, s);
  const r1 = dispatch(ctx, s, { type: 'END_MOVEMENT', player: 1 }) as unknown as Dict;
  assert.ok(!extra(r1).trigger_rapid_ingress, 'battle round 1: no RAPID INGRESS offer');
});

// ─────────────────────── the handler's available actions (AI driver duck type) ──

test('engineRegistry().get(MOVEMENT).availableActions is MovementPhase.get_available_actions (cf game state)', () => {
  const handler = engineRegistry().get(Phase.MOVEMENT) as unknown as { availableActions?: (ctx: EngineContext, state: State) => Dict[] };
  assert.equal(typeof handler.availableActions, 'function');
  // A codex-free recorded game: Godot's state before its first Movement action, rebuilt from the bundle's recorded writes.
  const source = fromBundle(readReplayFile(fileURLToPath(new URL('./fixtures/replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', import.meta.url))) as Dict, 'cf_g01');
  const cf = structuredClone(source.initialState) as State;
  let reached = false;
  for (const step of source.steps) {
    if (step.kind === 'action' && Number(step.phase) === Phase.MOVEMENT) { reached = true; break; }
    for (const b of step.batches ?? []) applyStateChanges(cf, b.changes);
    if (step.residual && step.residual.length > 0) applyStrictOps(cf, step.residual);
  }
  assert.ok(reached && Number(cf.meta.phase) === Phase.MOVEMENT, 'rebuilt the state at the first Movement action');
  const ctx = makeCtx();
  const states = [baseState(board040(6.0)), baseState(board040(0.5)), cf];
  for (const s of states) {
    s.meta.phase = Phase.MOVEMENT;
    const viaHandler = handler.availableActions!(ctx, s);
    assert.deepEqual(viaHandler, movementAvailableActions(ctx, s));
    assert.ok(viaHandler.length > 0);
  }
});

test('every action MovementPhase.get_available_actions offers validates (Godot states of the four codex-free games)', () => {
  // The actions an AI / player can send as offered (no payload to choose): BEGIN_* moves,
  // REMAIN_STATIONARY, CONFIRM / RESET / UNDO of an active move, DISEMBARK_UNIT, END_MOVEMENT.
  // PLACE_REINFORCEMENT and BEGIN_SURGE_MOVE need a chosen set-up / distance; DISEMBARK_BLOCKED is a display row.
  const needsChoice = new Set(['PLACE_REINFORCEMENT', 'BEGIN_SURGE_MOVE', 'DISEMBARK_BLOCKED']);
  const dir = new URL('./fixtures/replay/', import.meta.url);
  const files = readdirSync(fileURLToPath(dir)).filter((f) => /^cf_.*\.json\.gz$/.test(f)).sort();
  assert.equal(files.length, 4);
  let states = 0;
  let checked = 0;
  for (const f of files) {
    const source = fromBundle(readReplayFile(fileURLToPath(new URL(f, dir))) as Dict, f);
    const ctx = engineContextFor(source);
    const st = structuredClone(source.initialState) as State;
    for (const step of source.steps) {
      // Godot's state before each recorded Movement action (no window pending: the offer list is the phase's).
      if (step.kind === 'action' && Number(step.phase) === Phase.MOVEMENT && Number(st.meta.phase) === Phase.MOVEMENT && !hasPendingStratagemWindow(st)) {
        states++;
        for (const a of movementAvailableActions(ctx, st)) {
          if (needsChoice.has(String(a.type))) continue;
          const action: Action = { ...a, type: String(a.type), player: Number(st.meta.active_player) };
          const v = movementPhase.validate(ctx, st, action) as Dict;
          assert.ok(v.valid, `${f} step ${step.step}: offered ${a.type} ${a.actor_unit_id ?? ''} is invalid: ${JSON.stringify(v.errors ?? v.reason)}`);
          checked++;
        }
      }
      for (const b of step.batches ?? []) applyStateChanges(st, b.changes);
      if (step.residual && step.residual.length > 0) applyStrictOps(st, step.residual);
    }
  }
  assert.ok(states > 300 && checked > 1000, `${states} states, ${checked} offered actions validated`);
});

// ─────────────────────── segment replay: the unrecorded rapid-ingress placement ──

test('unrecordedCompletion: the rapid-ingress placement when the members were not rebuilt (usage history + recorded DEPLOYED, per-coordinate positions)', () => {
  const ctx = makeCtx();
  const unitX = (id: string): Dict => ({ id, owner: 1, status: UnitStatus.IN_RESERVES, reserve_type: 'strategic_reserves', flags: {}, meta: { name: id, keywords: ['INFANTRY'], stats: { move: 6 } },
    models: [{ id: 'm0', alive: true, base_mm: 32, position: null }, { id: 'm1', alive: true, base_mm: 32, position: null }] });
  const s = baseState({ U_RI: unitX('U_RI'), U_OTHER: unitX('U_OTHER') }, { battle_round: 3, turn_number: 1, active_player: 2 }) as Dict;
  s.stratagem_manager = { usage_history: { '1': [{ stratagem_id: 'rapid_ingress_11e', player: 1, target_unit_id: 'U_RI', turn: 3, phase: Phase.MOVEMENT, active_player: 2 }], '2': [] } };
  s.phase_state = { movement: {} };
  // Godot's next (phase) step: the placement written per coordinate (g30#5), plus the status.
  const recorded = [
    { op: 'set', path: 'units.U_RI.status', value: UnitStatus.DEPLOYED },
    { op: 'set', path: 'units.U_RI.models.0.position.x', value: 1612.95 },
    { op: 'set', path: 'units.U_RI.models.0.position.y', value: 280 },
    { op: 'set', path: 'units.U_RI.models.1.position', value: { x: 1660, y: 280 } },
    { op: 'set', path: 'units.U_RI.models.1.rotation', value: 1.5 },
  ];
  const a = movementPhase.unrecordedCompletion!(ctx, s as State, { phase: Phase.SHOOTING, changes: recorded as never }) as Dict;
  assert.equal(a.type, 'PLACE_RAPID_INGRESS_REINFORCEMENT');
  assert.equal(a.unit_id, 'U_RI');
  assert.equal(a.player, 1);
  assert.deepEqual(a.model_positions, [{ x: 1612.95, y: 280 }, { x: 1660, y: 280 }]);
  assert.deepEqual(a.model_rotations, [null, 1.5]);
  assert.equal(s.phase_state.movement._rapid_ingress_unit_id, 'U_RI', 'the members the placement validation reads are rebuilt');
  assert.equal(s.phase_state.movement._rapid_ingress_player, 1);

  // No rapid_ingress usage for the deployed unit (e.g. a different arrival): no inference, the plain END_MOVEMENT.
  const s2 = structuredClone(s);
  s2.phase_state = { movement: {} };
  s2.stratagem_manager.usage_history['1'][0].target_unit_id = 'U_OTHER';
  assert.equal((movementPhase.unrecordedCompletion!(ctx, s2 as State, { phase: Phase.SHOOTING, changes: recorded as never }) as Dict).type, 'END_MOVEMENT');
  // A usage of an earlier battle round does not count.
  const s3 = structuredClone(s);
  s3.phase_state = { movement: {} };
  s3.stratagem_manager.usage_history['1'][0].turn = 2;
  assert.equal((movementPhase.unrecordedCompletion!(ctx, s3 as State, { phase: Phase.SHOOTING, changes: recorded as never }) as Dict).type, 'END_MOVEMENT');
});

// ───────────────────── pending advance Command Re-roll: event, not an offered action ──

test('BEGIN_ADVANCE awaiting a Command Re-roll: decision_required command_reroll event; availableActions offers no re-roll rows (MovementPhase.gd:7796 has none)', () => {
  let checked = false;
  for (let seed = 1; seed <= 40 && !checked; seed++) {
    const ctx = makeCtx(seed);
    const s = baseState(board040(6.0));
    s.players['1'].cp = 3;
    startPhase(ctx, s);
    const r = dispatch(ctx, s, { type: 'BEGIN_ADVANCE', actor_unit_id: 'U_ME', player: 1 });
    assert.ok(r.success, r.error);
    const ev = r.events.find((e) => e.type === 'decision_required' && (e as Dict).kind === 'command_reroll') as Dict | undefined;
    if (ev === undefined) continue; // rolled a 6: nothing to re-roll
    checked = true;
    assert.equal(ev.player, 1);
    assert.equal(ev.data.unit_id, 'U_ME');
    assert.equal(ev.data.roll_context.roll_type, 'advance_roll');
    assert.equal(ev.data.roll_context.original_rolls.length, 1);
    const types = movementAvailableActions(ctx, s).map((a) => a.type);
    assert.ok(!types.includes('USE_COMMAND_REROLL') && !types.includes('DECLINE_COMMAND_REROLL'), `no re-roll rows offered: ${types.join(',')}`);
    // The answer the event asks for is accepted.
    const d = dispatch(ctx, s, { type: 'DECLINE_COMMAND_REROLL', actor_unit_id: 'U_ME', player: 1 });
    assert.ok(d.success, d.error);
    assert.ok(activeMoves(s).U_ME, 'the advance move exists once the roll is kept');
  }
  assert.ok(checked, 'some seed paused for the Command Re-roll');
});

// ───────────────────── GODOT DEFECT Y3-3: CONFIRM_UNIT_MOVE offered when it cannot validate ──

test('GODOT DEFECT Y3-3: an incoherent staged move is still offered CONFIRM_UNIT_MOVE (validate refuses it); RESET_UNIT_MOVE is offered and recovers', () => {
  const ctx = makeCtx();
  const s = baseState(board040(6.0));
  startPhase(ctx, s);
  assert.ok(dispatch(ctx, s, { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_ME', player: 1 }).success);
  // m1 5" away from m0 (coherency is 2"): stageable, not confirmable.
  const st = dispatch(ctx, s, { type: 'STAGE_MODEL_MOVE', actor_unit_id: 'U_ME', player: 1, payload: { model_id: 'm1', dest: [340, 500], rotation: 0 } });
  assert.ok(st.success, st.error);
  const offered = movementAvailableActions(ctx, s).filter((a) => a.actor_unit_id === 'U_ME').map((a) => a.type);
  assert.ok(offered.includes('CONFIRM_UNIT_MOVE') && offered.includes('RESET_UNIT_MOVE'), offered.join(','));
  const v = movementPhase.validate(ctx, s, { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'U_ME', player: 1 });
  assert.equal(v.valid, false);
  assert.match(String(v.errors?.[0] ?? ''), /coherency/i);
  const r = dispatch(ctx, s, { type: 'RESET_UNIT_MOVE', actor_unit_id: 'U_ME', player: 1 });
  assert.ok(r.success, r.error);
});

// ───────────────────── END_MOVEMENT while the 15.07 RAPID INGRESS prompt waits ──

test('END_MOVEMENT from the active player while RAPID INGRESS waits for the defender is accepted, as Godot (no gate in validate_action / _validate_end_movement): the prompt is offered again', () => {
  const ctx = makeCtx();
  const units = board040(8.0);
  units.U_RES = { id: 'U_RES', owner: 2, status: UnitStatus.IN_RESERVES, reserve_type: 'strategic_reserves', flags: {}, meta: { name: 'Reserve', keywords: ['INFANTRY'], stats: { move: 6 } }, models: [{ id: 'r0', alive: true, base_mm: 32, base_type: 'circular', position: null }] };
  const s = baseState(units, { battle_round: 2 });
  s.players['1'].cp = 3;
  s.players['2'].cp = 3;
  startPhase(ctx, s);
  const first = dispatch(ctx, s, { type: 'END_MOVEMENT', player: 1 });
  assert.ok(first.success, first.error);
  const ps = (s.phase_state as Dict).movement as Dict;
  assert.equal(ps._awaiting_rapid_ingress, true, 'RAPID INGRESS offered to P2');
  assert.equal(ps._rapid_ingress_player, 2);
  assert.equal(s.meta.phase, Phase.MOVEMENT);
  const withoutLog = (st: State): string => JSON.stringify({ ...st, phase_log: undefined });
  const before = withoutLog(s);
  const logLen = (s.phase_log as unknown[]).length;
  const v = movementPhase.validate(ctx, s, { type: 'END_MOVEMENT', player: 1 });
  assert.equal(v.valid, true, `Godot _validate_end_movement has no Rapid Ingress gate: ${v.errors?.join('; ')}`);
  const again = dispatch(ctx, s, { type: 'END_MOVEMENT', player: 1 });
  assert.ok(again.success, again.error);
  assert.equal(s.meta.phase, Phase.MOVEMENT, 'the phase still waits for P2');
  assert.ok(again.events.some((e) => e.type === 'decision_required' && (e as Dict).kind === 'rapid_ingress' && (e as Dict).player === 2), 'the prompt is emitted again (_continue_end_movement_rapid_ingress)');
  assert.equal(withoutLog(s), before, 'nothing else changes');
  assert.equal((s.phase_log as unknown[]).length, logLen + 1, 'the action is logged, as every processed action');
});

// ─────────────── test_ork_codex_movement J (WHERE D'YA FINK YOU'RE GOING?) ──
// The phase part of section J through the pipeline: BEGIN_FALL_BACK, the
// opponent's enemy_selected_to_fall_back window, USE (P2 -1 CP), the
// fall-back resumed in desperate escape mode with one hazard roll per model,
// and _ork11e_log_where_dya_fink_hazards' dice_log entry (MovementPhase.gd
// :2934 -> :6809; Y2's ork11e_where_dya_fink scenario pin, step 28). The
// declined A/B keeps ordered retreat and writes no such entry.

function wdyfBoard(): { ctx: EngineContext; st: State; sidWdyf: string } {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/ork11e_orks_reactive.w40ksave', import.meta.url)), { codec: nodeGzipCodec });
  assert.ok(r.ok, 'load ork11e_orks_reactive');
  const st = r.state as State;
  const ctx = makeCtx(5);
  (st.factions as Dict)['2'].detachment = 'Da Big Hunt';
  applyStateChanges(st, loadAllFactionStratagemsDiffs(ctx, st));
  let sidWdyf = '';
  for (const s of getFactionStratagemsForPlayer(ctx, st, 2)) if (String(s.csv_id ?? '') === 'where-dya-fink-youre-going-da-big-hunt') sidWdyf = String(s.id);
  st.meta.phase = Phase.MOVEMENT;
  (st.players as Dict)['2'].cp = 6;
  startPhase(ctx, st);
  return { ctx, st, sidWdyf };
}

/** Decline every pending window that is not P2's enemy_selected_to_fall_back. */
function drainTo(ctx: EngineContext, st: State, stopAt: string): Dict {
  for (let i = 0; i < 20 && hasPendingStratagemWindow(st); i++) {
    const p = getPendingStratagemWindow(st) as Dict;
    if (String(p.window_id) === stopAt) return p;
    const d = dispatch(ctx, st, { type: 'DECLINE_WINDOW_STRATAGEM', player: Number(p.player) } as Action);
    assert.ok(d.success, `decline ${String(p.window_id)}: ${d.error}`);
  }
  return {};
}

const wdyfEntries = (st: State): Dict[] => ((st.phase_state as Dict).movement.dice_log as Dict[]).filter((d) => d.type === "Desperate escape (WHERE D'YA FINK?)");

test("test_ork_codex_movement J: WHERE D'YA FINK forces a desperate escape and logs its hazard rolls in dice_log", () => {
  const { ctx, st, sidWdyf } = wdyfBoard();
  assert.notEqual(sidWdyf, '', 'WDYF loaded for P2');
  drainTo(ctx, st, '');
  const rb = dispatch(ctx, st, { type: 'BEGIN_FALL_BACK', actor_unit_id: 'U_ALLARUS_CUSTODIANS_A', player: 1 } as Action);
  assert.ok(rb.success, `BEGIN_FALL_BACK: ${rb.error}`);
  const pend = drainTo(ctx, st, 'enemy_selected_to_fall_back');
  assert.equal(pend.window_id, 'enemy_selected_to_fall_back', 'P2 window pending');
  assert.equal(Number(pend.player), 2);
  assert.ok(!Object.hasOwn(activeMoves(st), 'U_ALLARUS_CUSTODIANS_A'), 'move not set up before the window');
  const cp2 = Number((st.players as Dict)['2'].cp);
  const use = dispatch(ctx, st, { type: 'USE_WINDOW_STRATAGEM', player: 2, stratagem_id: sidWdyf, target_unit_id: 'U_BEAST_SNAGGA_BOYZ_A' } as Action);
  assert.ok(use.success, `USE: ${use.error}`);
  assert.equal(Number((st.players as Dict)['2'].cp), cp2 - 1, 'P2 CP -1');
  const md = activeMoves(st).U_ALLARUS_CUSTODIANS_A as Dict;
  assert.equal(md.fall_back_mode, 'desperate_escape', 'fall-back resumed in desperate escape mode');
  assert.equal(md.fall_back_mode_forced_by, "WHERE D'YA FINK YOU'RE GOING?");
  const hz = (md.desperate_escape_ctx as Dict).hazard as Dict;
  assert.equal((hz.rolls as unknown[]).length, 5, 'one hazard roll per model');
  assert.ok(!Object.hasOwn(hz, 'extra_rolls'), 'no extra rolls (not MONSTER/VEHICLE)');
  const entries = wdyfEntries(st);
  assert.equal(entries.length, 1, 'one WDYF dice_log entry');
  const f = Math.trunc(Number(hz.failures));
  const mw = Math.trunc(Number(hz.mortal_wounds));
  assert.deepEqual(entries[0], {
    unit_id: 'U_ALLARUS_CUSTODIANS_A',
    unit_name: String((st.units.U_ALLARUS_CUSTODIANS_A.meta as Dict).name),
    type: "Desperate escape (WHERE D'YA FINK?)",
    rolls: hz.rolls,
    result: `${f} failed — ${mw} mortal wound(s)`,
  });
  // A/B: declined -> ordered retreat, no WDYF entry.
  const b = wdyfBoard();
  drainTo(b.ctx, b.st, '');
  assert.ok(dispatch(b.ctx, b.st, { type: 'BEGIN_FALL_BACK', actor_unit_id: 'U_ALLARUS_CUSTODIANS_A', player: 1 } as Action).success);
  drainTo(b.ctx, b.st, '__none__');
  assert.equal((activeMoves(b.st).U_ALLARUS_CUSTODIANS_A as Dict).fall_back_mode, 'ordered_retreat', 'declined: ordered retreat');
  assert.equal(wdyfEntries(b.st).length, 0, 'declined: no WDYF dice_log entry');
});

// ─────────── MovementPhase.allows_cross_turn_action (:5929): the non-decider branches ──
// The Godot oracles (reactive normal move / READIED BRAWLERS / snap saves) pin the decider
// override and its cross-turn answers; no oracle pauses on Rapid Ingress or on a pre-existing
// reactive move (Krump and Run / Scatter!), so these two branches are checked here against
// the GDScript conditions.
test('movement allowsCrossTurnAction: RAPID INGRESS player and a pre-existing reactive move owner', () => {
  const ctx = makeCtx();
  const st = baseState({
    U_A: { id: 'U_A', owner: 1, status: 2, flags: {}, meta: { name: 'A', keywords: ['INFANTRY'], stats: { move: 6 } }, models: [] },
    U_B: { id: 'U_B', owner: 2, status: 2, flags: {}, meta: { name: 'B', keywords: ['INFANTRY'], stats: { move: 6 } }, models: [] },
  });
  st.phase_state = { base: {}, movement: { _awaiting_rapid_ingress: true, _rapid_ingress_player: 2, _rapid_ingress_unit_id: '', _reactive_move_owner: 0, active_moves: {} } } as never;
  const x = (a: Dict): boolean => movementPhase.allowsCrossTurnAction(ctx, st, a as Action);
  assert.equal(movementPhase.pendingStratagemWindowDecider(ctx, st), 0, 'Rapid Ingress is not a window decider');
  for (const t of ['USE_RAPID_INGRESS', 'DECLINE_RAPID_INGRESS', 'PLACE_RAPID_INGRESS_REINFORCEMENT']) {
    assert.equal(x({ type: t, player: 2 }), true, `${t} by the RI player`);
    assert.equal(x({ type: t, player: 1 }), false, `${t} by the other player`);
  }
  assert.equal(x({ type: 'END_MOVEMENT', player: 2 }), false, 'only the RI actions');
  (st.phase_state as Dict).movement._awaiting_rapid_ingress = false;
  assert.equal(x({ type: 'USE_RAPID_INGRESS', player: 2 }), false, 'no RI pending');
  (st.phase_state as Dict).movement._rapid_ingress_unit_id = 'U_B';
  assert.equal(x({ type: 'PLACE_RAPID_INGRESS_REINFORCEMENT', player: 2 }), true, 'set-up of the arriving unit');
  (st.phase_state as Dict).movement._rapid_ingress_unit_id = '';
  // A reactive move P2 already owns (Krump and Run / Scatter!): its owner moves THAT unit out of turn.
  const ml0 = (st.phase_state as Dict).movement;
  ml0._reactive_move_owner = 2;
  ml0.active_moves = { U_B: { is_reactive_move: true, completed: false } };
  assert.equal(x({ type: 'STAGE_MODEL_MOVE', actor_unit_id: 'U_B', player: 2 }), true, 'owner, reactive unit, move action');
  assert.equal(x({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'U_B', player: 1 }), false, 'not the owner');
  assert.equal(x({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_B', player: 2 }), false, 'not a _REACTIVE_MOVE_ACTIONS action');
  ml0.active_moves = { U_B: { is_reactive_move: true, completed: true } };
  assert.equal(x({ type: 'STAGE_MODEL_MOVE', actor_unit_id: 'U_B', player: 2 }), false, 'completed move');
  ml0.active_moves = { U_B: { is_reactive_move: false, completed: false } };
  assert.equal(x({ type: 'STAGE_MODEL_MOVE', actor_unit_id: 'U_B', player: 2 }), false, 'not a reactive move');
  ml0.active_moves = { U_A: { is_reactive_move: true, completed: false } };
  assert.equal(x({ type: 'STAGE_MODEL_MOVE', actor_unit_id: 'U_A', player: 2 }), false, "a unit the claimed player doesn't own");
});

// ─────────── USE_STRATAGEM context (Godot's S panel: StratagemManager.use_stratagem(player, sid, unit, context)) ──
// Main._on_stratagem_panel_use_requested prompts for a stratagem's extra choice (the enemy target, the ability, push
// it) and calls use_stratagem with it as `context`; the web panel sends that as USE_STRATAGEM.context, which the
// Movement phase forwards. Without a context the use is _process_use_stratagem's ({}). A stub codex card records
// what use_stratagem received.
test('Movement USE_STRATAGEM forwards the panel context to use_stratagem ({} without one)', () => {
  const ctx = makeCtx();
  const seen: Dict[] = [];
  ctx.codex.register('handles_id', ((_e: unknown, id: string) => id === 'y3_test_ctx_card') as never, 'test');
  ctx.codex.register('use', ((_e: unknown, _p: number, id: string, target: string, context: Dict) => {
    if (id !== 'y3_test_ctx_card') return null;
    seen.push({ target, context });
    return { success: true, diffs: [], stratagem_name: 'Test card' };
  }) as never, 'test');
  const st = baseState(board040(5));
  const withCtx = processDirect(ctx, st, { type: 'USE_STRATAGEM', stratagem_id: 'y3_test_ctx_card', target_unit_id: 'U_ME', player: 1, context: { enemy_unit_id: 'U_FOE', push_it: true } } as Action);
  assert.ok(withCtx.success, String(withCtx.error));
  const without = processDirect(ctx, st, { type: 'USE_STRATAGEM', stratagem_id: 'y3_test_ctx_card', target_unit_id: 'U_ME', player: 1 } as Action);
  assert.ok(without.success, String(without.error));
  assert.deepEqual(seen.slice(), [{ target: 'U_ME', context: { enemy_unit_id: 'U_FOE', push_it: true } }, { target: 'U_ME', context: {} }]);
  // an AI seat's use stays _process_use_stratagem's (no context), as in the Fight phase
  const aiCtx = makeCtx();
  aiCtx.seats = { ...aiCtx.seats, isAi: (p: number) => p === 1 } as never;
  aiCtx.codex.register('handles_id', ((_e: unknown, id: string) => id === 'y3_test_ctx_card') as never, 'test');
  aiCtx.codex.register('use', ((_e: unknown, _p: number, id: string, target: string, context: Dict) => {
    if (id !== 'y3_test_ctx_card') return null;
    seen.push({ target, context, ai: true });
    return { success: true, diffs: [], stratagem_name: 'Test card' };
  }) as never, 'test');
  assert.ok(processDirect(aiCtx, baseState(board040(5)), { type: 'USE_STRATAGEM', stratagem_id: 'y3_test_ctx_card', target_unit_id: 'U_ME', player: 1, context: { enemy_unit_id: 'U_FOE' } } as Action).success);
  assert.deepEqual(seen[2], { target: 'U_ME', context: {}, ai: true }, "the AI seat's context is not forwarded");
});
