// GODOT DEFECT Y3-STAGE-ROT (wave 12, found by AI2 in a phone fixed game, seq 564 Warbikers D m4/m5): Godot's
// MovementPhase._validate_stage_model_move checks the staged model's base at its STORED rotation (the model dict from
// GameState; payload.rotation is read only by CONFIRM_UNIT_MOVE, which writes it), and _position_overlaps_other_models
// reads every other staged model at its stored rotation too (other_model.duplicate() + the staged dest). Godot's human
// MovementController writes a Q/E / right-drag turn into GameState before it stages (_apply_rotation_to_model), so for
// a human the stored rotation IS the payload's; the AI stages with rotation 0.0 (AIPlayer.gd:2897-2915) and its oval
// is checked at the old angle, then ends the move at 0. Faithful: the stored rotation (every Godot golden / replay).
// Fixed: the rotation the model will end the move with (payload.rotation; a staged team-mate at its staged rotation).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, dispatch, PhaseRegistry } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import type { Action, EngineContext, State } from '../src/core/index.ts';
import { godotDefectsWithout, GODOT_DEFECT_IDS, FIXED_DEFECT_IDS } from '../src/engine/defects.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { missionCoreHooks } from '../src/missions/index.ts';
import { movementPhase } from '../src/phases/movement/index.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';

type Dict = { [k: string]: any };

function makeCtx(fixed: boolean): EngineContext {
  const ctx = createContext({ registry: new PhaseRegistry([movementPhase]), seeds: new SeedSource({ testModeSeed: 7, counter: 0 }), codex: registerCodexModules(), data: nodeEngineData(), hooks: missionCoreHooks(), settings: fixed ? { godotDefects: godotDefectsWithout('Y3-STAGE-ROT') } : {} });
  ctx.stratagemRules = liveStratagemRules(ctx);
  return ctx;
}

const X0 = 600, Y0 = 600, GAP = 73; // the team-mate 73 px right of the oval: clear of its 31.5 px half-width, not of its 55 px half-length
/** U_BIKES: m0 on a 70x40 mm oval at `rot`, m1 (round 40 mm) GAP px to its right; a foe far away. */
function board(rot: number): State {
  const oval = { id: 'm0', alive: true, wounds: 2, current_wounds: 2, base_type: 'oval', base_mm: 70, base_dimensions: { length: 70, width: 40 }, rotation: rot, position: { x: X0, y: Y0 } };
  const round = (id: string, x: number, y: number) => ({ id, alive: true, wounds: 2, current_wounds: 2, base_mm: 40, base_type: 'circular', rotation: 0, position: { x, y } });
  return {
    meta: { active_player: 1, turn_number: 1, battle_round: 1, phase: Phase.MOVEMENT },
    units: {
      U_BIKES: { id: 'U_BIKES', owner: 1, status: UnitStatus.DEPLOYED, flags: {}, meta: { name: 'Bikes', keywords: ['MOUNTED'], stats: { move: 12, leadership: 7 } }, models: [oval, round('m1', X0 + GAP, Y0)] },
      U_FOE: { id: 'U_FOE', owner: 2, status: UnitStatus.DEPLOYED, flags: {}, meta: { name: 'Foe', keywords: ['INFANTRY'], stats: { move: 6 } }, models: [round('e0', 1500, 2200)] },
    },
    board: { size: { width: 44, height: 60 }, deployment_zones: [], objectives: [], terrain: [], terrain_features: [] },
    players: { '1': { cp: 3, vp: 0 }, '2': { cp: 3, vp: 0 } },
    factions: {},
    phase_log: [],
    history: [],
  } as unknown as State;
}

const validate = (ctx: EngineContext, st: State, a: Action): Dict => movementPhase.validate(ctx, st, { ...a, player: 1 } as Action) as Dict;
const stage = (model: string, x: number, y: number, rotation: number): Action => ({ type: 'STAGE_MODEL_MOVE', actor_unit_id: 'U_BIKES', payload: { model_id: model, dest: [x, y], rotation }, player: 1 } as Action);

function begun(fixed: boolean, rot: number): { ctx: EngineContext; st: State } {
  const ctx = makeCtx(fixed);
  const st = board(rot);
  const r = dispatch(ctx, st, { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_BIKES', player: 1 } as Action);
  assert.ok(r.success, String(r.error ?? ''));
  return { ctx, st };
}

describe('Y3-STAGE-ROT registry', () => {
  test('a copied defect that this build fixes', () => {
    assert.ok((GODOT_DEFECT_IDS as readonly string[]).includes('Y3-STAGE-ROT'));
    assert.ok((FIXED_DEFECT_IDS as readonly string[]).includes('Y3-STAGE-ROT'));
  });
});

describe('Y3-STAGE-ROT: the staged model is checked at its stored rotation (faithful) / its payload rotation (fixed)', () => {
  // the AI's case (seq 564): the stored oval (long axis along x) would cover the team-mate; the AI stages it at 0 rad -
  // here pi/2 is the clear angle and the stored one overlaps, so the AI's payload turn would make it fit
  const at = { x: X0, y: Y0 }; // staged in place: only the base's angle matters
  test('faithful (Godot): stored rotation 0 overlaps the team-mate, so a STAGE turning it to pi/2 is refused', () => {
    const { ctx, st } = begun(false, 0);
    const v = validate(ctx, st, stage('m0', at.x, at.y, Math.PI / 2));
    assert.equal(v.valid, false, 'checked at the stored 0 rad: the long axis reaches m1');
    assert.match(String(v.errors?.[0] ?? v.reason ?? ''), /Cannot end move on top of another model/);
  });
  test('fixed: the same STAGE is checked at pi/2, the rotation the model ends with: valid', () => {
    const { ctx, st } = begun(true, 0);
    const v = validate(ctx, st, stage('m0', at.x, at.y, Math.PI / 2));
    assert.equal(v.valid, true, JSON.stringify(v));
  });
  test('faithful: stored pi/2 is clear, so a STAGE turning it to 0 (the overlap) is accepted; fixed refuses it', () => {
    const f = begun(false, Math.PI / 2);
    assert.equal(validate(f.ctx, f.st, stage('m0', at.x, at.y, 0)).valid, true, 'faithful: the stored clear angle is checked');
    const x = begun(true, Math.PI / 2);
    const v = validate(x.ctx, x.st, stage('m0', at.x, at.y, 0));
    assert.equal(v.valid, false, 'fixed: the ending angle 0 overlaps m1');
    assert.match(String(v.errors?.[0] ?? v.reason ?? ''), /Cannot end move on top of another model/);
  });
  test('no payload rotation: both profiles check the stored base', () => {
    for (const fixed of [false, true]) {
      const { ctx, st } = begun(fixed, Math.PI / 2);
      const a = { type: 'STAGE_MODEL_MOVE', actor_unit_id: 'U_BIKES', payload: { model_id: 'm0', dest: [at.x, at.y] } } as Action;
      assert.equal(validate(ctx, st, a).valid, true, `${fixed ? 'fixed' : 'faithful'}: stored pi/2 is clear`);
    }
  });
});

describe('Y3-STAGE-ROT: a staged team-mate is read at its stored rotation (faithful) / its staged rotation (fixed)', () => {
  // m0 (stored pi/2, clear) is staged in place turned to 0 (in fixed mode its base now reaches right); then m1 is
  // staged back to its own spot: faithful reads m0 at the stored pi/2 (clear), fixed at the staged 0 (overlap)
  test('faithful: m1 staged next to the turned m0 is accepted (m0 read at its stored angle)', () => {
    const { ctx, st } = begun(false, Math.PI / 2);
    assert.ok(dispatch(ctx, st, stage('m0', X0, Y0, 0)).success, 'faithful: m0 stages (checked at stored pi/2)');
    assert.equal(validate(ctx, st, stage('m1', X0 + GAP, Y0 + 1, 0)).valid, true);
  });
  test('fixed: m0 cannot even stage turned to 0; staged at pi/12 it still lets m1 stand, at its staged angle', () => {
    const { ctx, st } = begun(true, Math.PI / 2);
    assert.equal(validate(ctx, st, stage('m0', X0, Y0, 0)).valid, false, 'fixed: m0 at 0 rad would cover m1');
    assert.ok(dispatch(ctx, st, stage('m0', X0, Y0, Math.PI / 2 - Math.PI / 12)).success, 'a 15° turn fits');
    assert.equal(validate(ctx, st, stage('m1', X0 + GAP, Y0 + 1, 0)).valid, true, 'm1 is clear of m0 at 75°');
  });
  test('fixed vs faithful differ on the staged team-mate: m0 staged far away and turned, m1 moved next to that spot', () => {
    // m0 staged 200 px up at 0 rad (long axis along x); m1 staged GAP px to the right of that spot
    const res: boolean[] = [];
    for (const fixed of [false, true]) {
      const { ctx, st } = begun(fixed, Math.PI / 2);
      assert.ok(dispatch(ctx, st, stage('m0', X0, Y0 - 200, 0)).success, `${fixed ? 'fixed' : 'faithful'}: m0 stages up there (nothing near it)`);
      res.push(validate(ctx, st, stage('m1', X0 + GAP, Y0 - 200, 0)).valid);
    }
    assert.deepEqual(res, [true, false], 'faithful reads m0 at its stored pi/2 (clear); fixed at its staged 0 (overlap)');
  });
});
