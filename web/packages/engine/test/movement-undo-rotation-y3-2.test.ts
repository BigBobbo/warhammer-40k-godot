// GODOT DEFECT Y3-2 (MovementPhase.gd:3229-3238, moves.ts processUndoLastModelMove): UNDO_LAST_MODEL_MOVE builds the
// diff that puts back a model's rotation from before its move (original_rotations) but, when the model has an original
// position (the normal case), Godot returns `create_result(true, [])` and drops it. Godot's MovementController writes a
// turn into the GameState model before it stages (_apply_rotation_to_model), so after an undo that turn stays on the
// model. Faithful: no restore; fixed: the undo returns the rotation-restore diff in both branches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, dispatch, PhaseRegistry } from '../src/core/index.ts';
import type { Action, EngineContext, State } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { godotDefectsWithout } from '../src/engine/defects.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { missionCoreHooks } from '../src/missions/index.ts';
import { movementPhase } from '../src/phases/movement/index.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';

type Dict = { [k: string]: any };

function makeCtx(fixed: boolean): EngineContext {
  const ctx = createContext({ registry: new PhaseRegistry([movementPhase]), seeds: new SeedSource({ testModeSeed: 7, counter: 0 }), codex: registerCodexModules(), data: nodeEngineData(), hooks: missionCoreHooks(), settings: fixed ? { godotDefects: godotDefectsWithout('Y3-2') } : {} });
  ctx.stratagemRules = liveStratagemRules(ctx);
  return ctx;
}

function board(): State {
  const bike = (id: string, x: number) => ({ id, alive: true, wounds: 2, current_wounds: 2, base_type: 'oval', base_mm: 70, base_dimensions: { length: 70, width: 40 }, rotation: 0.5, position: { x, y: 600 } });
  return {
    meta: { active_player: 1, turn_number: 1, battle_round: 1, phase: Phase.MOVEMENT },
    units: {
      U_BIKES: { id: 'U_BIKES', owner: 1, status: UnitStatus.DEPLOYED, flags: {}, meta: { name: 'Bikes', keywords: ['MOUNTED'], stats: { move: 12, leadership: 7 } }, models: [bike('m0', 600), bike('m1', 720)] },
      U_FOE: { id: 'U_FOE', owner: 2, status: UnitStatus.DEPLOYED, flags: {}, meta: { name: 'Foe', keywords: ['INFANTRY'], stats: { move: 6 } }, models: [{ id: 'e0', alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x: 1500, y: 2200 } }] },
    },
    board: { size: { width: 44, height: 60 }, deployment_zones: [], objectives: [], terrain: [], terrain_features: [] },
    players: { '1': { cp: 3, vp: 0 }, '2': { cp: 3, vp: 0 } },
    factions: {},
    phase_log: [],
    history: [],
  } as unknown as State;
}

/** BEGIN + STAGE m0 2" up (and m1, so a staged move is left after the undo), then the model turned to 1.2 rad in the
 *  game state (TEST SETUP: what Godot's controller writes before it stages), then UNDO_LAST_MODEL_MOVE twice. */
function run(fixed: boolean): { rot: number; changes: Dict[] } {
  const ctx = makeCtx(fixed);
  const st = board();
  const go = (a: Dict) => {
    const r = dispatch(ctx, st, { player: 1, ...a } as Action);
    assert.ok(r.success, `${a.type}: ${r.error}`);
    return r;
  };
  go({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_BIKES' });
  go({ type: 'STAGE_MODEL_MOVE', actor_unit_id: 'U_BIKES', payload: { model_id: 'm1', dest: [720, 520], rotation: 0.5 } });
  go({ type: 'STAGE_MODEL_MOVE', actor_unit_id: 'U_BIKES', payload: { model_id: 'm0', dest: [600, 520], rotation: 1.2 } });
  (st.units.U_BIKES.models as Dict[])[0].rotation = 1.2;
  const r = go({ type: 'UNDO_LAST_MODEL_MOVE', actor_unit_id: 'U_BIKES' });
  const md = (st.phase_state as Dict).movement.active_moves.U_BIKES;
  assert.equal(md.staged_moves.length, 1, 'm0 unstaged, m1 still staged');
  assert.equal(md.original_rotations['U_BIKES:m0'], undefined, 'm0\'s original rotation consumed by the undo');
  return { rot: Number((st.units.U_BIKES.models as Dict[])[0].rotation), changes: r.changes as Dict[] };
}

test('Y3-2 faithful (Godot): the undo returns no change for a model with an original position, so the written turn stays', () => {
  const f = run(false);
  assert.equal(f.rot, 1.2);
  assert.ok(!f.changes.some((c) => c.path === 'units.U_BIKES.models.0.rotation'));
});

test('Y3-2 fixed: the undo returns the rotation-restore diff, so m0 is back at its rotation from before the move', () => {
  const x = run(true);
  assert.equal(x.rot, 0.5);
  assert.ok(x.changes.some((c) => c.op === 'set' && c.path === 'units.U_BIKES.models.0.rotation' && c.value === 0.5));
});
