// Scatter! (Grot Tanks, OA-42; MovementPhase._check_scatter_opportunity / _validate_ / _process_use_scatter /
// _process_decline_scatter / the CONFIRM_UNIT_MOVE Scatter! tail, MovementPhase.gd:5386-5625 and :3768-3784 — Godot runs
// it at 11e, no edition gate): an enemy unit ends a Normal move within 9" of a Grot Tanks unit -> the defender is
// offered a reactive 6" Normal move (free, once per turn per unit); USE sets up the unit's reactive active move
// (_reactive_move_owner = the defender), its CONFIRM marks it moved and clears the reactive state; DECLINE clears it.
// Before the port the check threw UnportedRuleError (reactive.ts:55) and the game stopped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, dispatch, PhaseRegistry, startPhase } from '../src/core/index.ts';
import type { EngineContext, State } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { GENERATED_DIR } from '../src/data/build.ts';
import { DeploymentZones } from '../src/data/zones/index.ts';
import { TerrainLayouts } from '../src/data/terrain/index.ts';
import type { DeploymentZoneFiles } from '../src/data/zones/index.ts';
import type { TerrainLayoutFiles } from '../src/data/terrain/index.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { missionCoreHooks } from '../src/missions/index.ts';
import { movementPhase } from '../src/phases/movement/index.ts';
import { activeMoves } from '../src/phases/movement/local.ts';
import { isScatterUsedThisTurn } from '../src/abilities/unit.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';

type Dict = { [k: string]: any };

const gen = (n: string): unknown => JSON.parse(readFileSync(GENERATED_DIR + n, 'utf8'));
const DATA = { ...nodeEngineData(), deploymentZones: new DeploymentZones(gen('zones-deployment.json') as DeploymentZoneFiles), terrainLayouts: new TerrainLayouts(gen('terrain-layouts.json') as TerrainLayoutFiles) };

function makeCtx(): EngineContext {
  const ctx = createContext({ registry: new PhaseRegistry([movementPhase]), seeds: new SeedSource({ testModeSeed: 7 }), codex: registerCodexModules(), data: DATA, hooks: missionCoreHooks() });
  ctx.stratagemRules = liveStratagemRules(ctx);
  return ctx;
}

const model = (id: string, x: number, y: number): Dict => ({ id, alive: true, base_mm: 32, base_type: 'circular', wounds: 1, current_wounds: 1, position: { x, y } });

/** P1's Custodian Guard (2 models) 12.5" from P2's Grot Tanks (Scatter!) — a 5" move ends them 7.5" away. */
function game(tanksAbilities: unknown[] = ['Scatter!'], tanksFlags: Dict = {}): State {
  return {
    meta: { active_player: 1, turn_number: 1, battle_round: 2, phase: Phase.MOVEMENT },
    units: {
      U_GUARD: { id: 'U_GUARD', owner: 1, status: UnitStatus.DEPLOYED, flags: {}, meta: { name: 'Custodian Guard', keywords: ['INFANTRY'], stats: { move: 6 } }, models: [model('g1', 400, 1000), model('g2', 450, 1000)] },
      U_GROT_TANKS: { id: 'U_GROT_TANKS', owner: 2, status: UnitStatus.DEPLOYED, flags: { ...tanksFlags }, meta: { name: 'Grot Tanks', keywords: ['VEHICLE', 'GROTS', 'ORKS'], stats: { move: 6 }, abilities: tanksAbilities }, models: [model('t1', 400, 1500), model('t2', 450, 1500)] },
    },
    board: { size: { width: 44, height: 60 }, deployment_zones: [], objectives: [], terrain: [], terrain_features: [] },
    players: { '1': { cp: 3, vp: 0 }, '2': { cp: 3, vp: 0 } },
    factions: {},
    phase_log: [],
    history: [],
  } as State;
}

/** P1 moves the Guard 5" south (toward the Grot Tanks) and confirms. */
function moveGuard(ctx: EngineContext, s: State): Dict {
  startPhase(ctx, s);
  assert.ok(dispatch(ctx, s, { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_GUARD', player: 1 }).success);
  for (const [id, x] of [['g1', 400], ['g2', 450]] as const) {
    const r = dispatch(ctx, s, { type: 'STAGE_MODEL_MOVE', actor_unit_id: 'U_GUARD', player: 1, payload: { model_id: id, dest: [x, 1200], rotation: 0 } });
    assert.ok(r.success, r.error);
  }
  return dispatch(ctx, s, { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'U_GUARD', player: 1 }) as Dict;
}

const mv = (s: State): Dict => (s.phase_state as Dict).movement as Dict;

test("an enemy ending a move within 9\" of a Grot Tanks unit opens Scatter! for the defender (decision 'scatter')", () => {
  const ctx = makeCtx();
  const s = game();
  const r = moveGuard(ctx, s);
  assert.ok(r.success, r.error);
  assert.equal(mv(s)._awaiting_scatter, true);
  assert.equal(mv(s)._scatter_player, 2);
  assert.deepEqual((mv(s)._scatter_eligible_units as Dict[]).map((e) => e.unit_id), ['U_GROT_TANKS']);
  assert.equal(mv(s)._scatter_trigger_unit_id, 'U_GUARD');
  const ev = (r.events as Dict[]).find((e) => e.type === 'decision_required' && e.kind === 'scatter');
  assert.ok(ev, 'decision_required scatter emitted');
  assert.equal(ev!.player, 2);
});

test('USE_SCATTER: a 6" reactive Normal move for the Grot Tanks (P2 owns it), confirmed -> moved, used this turn, reactive state cleared', () => {
  const ctx = makeCtx();
  const s = game();
  moveGuard(ctx, s);
  const bad = dispatch(ctx, s, { type: 'USE_SCATTER', player: 2, actor_unit_id: 'U_GUARD', payload: { unit_id: 'U_GUARD' } });
  assert.equal(bad.success, false, 'a unit not in the eligible list is refused');
  const u = dispatch(ctx, s, { type: 'USE_SCATTER', player: 2, actor_unit_id: 'U_GROT_TANKS', payload: { unit_id: 'U_GROT_TANKS' } });
  assert.ok(u.success, u.error);
  assert.equal(mv(s)._awaiting_scatter, false);
  assert.equal(mv(s)._scatter_unit_id, 'U_GROT_TANKS');
  assert.equal(mv(s)._reactive_move_owner, 2);
  const md = activeMoves(s).U_GROT_TANKS as Dict;
  assert.equal(md.mode, 'NORMAL');
  assert.equal(md.move_cap_inches, 6);
  assert.equal(md.is_reactive_move, true);
  assert.equal(md.reactive_source, 'scatter');
  assert.equal(isScatterUsedThisTurn(s, 'U_GROT_TANKS'), true);
  // P2 moves the Grot Tanks 2" away (south) and confirms
  for (const [id, x] of [['t1', 400], ['t2', 450]] as const) {
    const r = dispatch(ctx, s, { type: 'STAGE_MODEL_MOVE', actor_unit_id: 'U_GROT_TANKS', player: 2, payload: { model_id: id, dest: [x, 1580], rotation: 0 } });
    assert.ok(r.success, r.error);
  }
  const c = dispatch(ctx, s, { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'U_GROT_TANKS', player: 2 });
  assert.ok(c.success, c.error);
  assert.equal(s.units.U_GROT_TANKS.flags.moved, true);
  assert.equal(s.units.U_GROT_TANKS.models[0].position.y, 1580);
  assert.equal(mv(s)._scatter_unit_id, '');
  assert.equal(mv(s)._reactive_move_owner, 0);
});

test('DECLINE_SCATTER clears the offer; a used, battle-shocked or ability-less unit is not offered', () => {
  {
    const ctx = makeCtx();
    const s = game();
    moveGuard(ctx, s);
    const d = dispatch(ctx, s, { type: 'DECLINE_SCATTER', player: 2, actor_unit_id: '' });
    assert.ok(d.success, d.error);
    assert.equal(mv(s)._awaiting_scatter, false);
    assert.deepEqual(mv(s)._scatter_eligible_units, []);
    assert.equal(isScatterUsedThisTurn(s, 'U_GROT_TANKS'), false, 'declining does not spend it');
  }
  for (const [what, s] of [['no Scatter! ability', game([])], ['battle-shocked', game(['Scatter!'], { battle_shocked: true })]] as const) {
    const ctx = makeCtx();
    const r = moveGuard(ctx, s);
    assert.ok(r.success, r.error);
    assert.notEqual(mv(s)._awaiting_scatter, true, `${what}: no offer`);
  }
});
