// The human reactive move of a Shooting-phase window follow-up (ShootingPhase._ork11e_start_reactive_move /
// _ork11e_process_reactive_move_action) through the engine's dispatch pipeline: the Shooting handler accepts the
// ORK11E_REACTIVE_MOVE_* actions (they were refused as "not ported for phase 8" before). Board: the Godot fixture
// tests/saves/cus11e_c7_shoot, driven as the windowed scenario sp/cus11e_ab_mobile_hunter does (P2 0 CP, the
// Boyz' wounds inflated): the Pallas shoots the Boyz, Mobile Hunter is used from the unit_has_shot window
// (D6 normal move), the unit is dragged (40, 40) px and the move confirmed — the Pallas ends at (16, 47.07)",
// the position the Godot scenario asserts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENERATED_DIR } from '../src/data/build.ts';
import { ENGINE_DATA_FILES, createEngineContext, engineDataFromJson } from '../src/replay/context.ts';
import { dispatch, startPhase } from '../src/core/pipeline.ts';
import { SeedSource } from '../src/rng/index.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';

type Obj = { [k: string]: any };
const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

function session(): { ctx: ReturnType<typeof createEngineContext>; state: Obj } {
  const files: Obj = {};
  for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(GENERATED_DIR + f, 'utf8'));
  const r = loadSave(readFileSync(join(REPO, '40k/tests/saves/cus11e_c7_shoot.w40ksave')), { codec: nodeGzipCodec }) as Obj;
  assert.ok(r.ok, r.error);
  const state: Obj = r.state;
  // the scenario's transition_to_phase 8 + its setup privileges
  state.meta.phase = 8;
  state.players['2'].cp = 0;
  for (const m of state.units.U_BOYZ_B.models) {
    m.wounds = 99;
    m.current_wounds = 99;
  }
  const ctx = createEngineContext(engineDataFromJson(files as never), { initialState: state }, { seeds: new SeedSource({ testModeSeed: 7, counter: 0 }), seats: { isAi: () => false, networked: false } });
  assert.ok(startPhase(ctx, state as never).success);
  return { ctx, state };
}

test('Shooting: a window follow-up reactive move is staged and confirmed through dispatch (Mobile Hunter, cus11e_c7_shoot)', () => {
  const { ctx, state } = session();
  const go = (a: Obj): Obj => dispatch(ctx, state as never, a as never) as Obj;
  const ok = (a: Obj): Obj => {
    const r = go(a);
    assert.ok(r.success, `${a.type}: ${r.error}`);
    return r;
  };
  const decline = (): void => {
    for (let i = 0; i < 6; i++) {
      const r = go({ type: 'DECLINE_WINDOW_STRATAGEM', player: 1 });
      const r2 = r.success ? r : go({ type: 'DECLINE_WINDOW_STRATAGEM', player: 2 });
      if (!r2.success) return;
    }
  };
  // before any reactive move: its actions are the phase's own, refused by the gate (not "not ported")
  const early = go({ type: 'ORK11E_REACTIVE_MOVE_STAGE', player: 1, payload: { translation: { x: 0, y: 0 } } });
  assert.equal(early.success, false);
  assert.notEqual(early.failure, 'unported_action', early.error);
  assert.match(String(early.error), /No reactive move is in progress/);

  ok({ type: 'SELECT_SHOOTER', actor_unit_id: 'U_PALLAS_A' });
  decline();
  ok({ type: 'CLEAR_ALL_ASSIGNMENTS', player: 1 });
  ok({ type: 'ASSIGN_TARGET', actor_unit_id: 'U_PALLAS_A', payload: { weapon_id: 'twin_iliastus_accelerator_fusil_ranged', target_unit_id: 'U_BOYZ_B', model_ids: ['m1'] } });
  ok({ type: 'CONFIRM_TARGETS' });
  ok({ type: 'RESOLVE_SHOOTING' });
  ok({ type: 'ALLOCATE_SAVES', payload: {} }); // the defender's saves (engine allocation), as the board's save prompt sends
  ok({ type: 'COMPLETE_SHOOTING_FOR_UNIT', actor_unit_id: 'U_PALLAS_A' });

  const use = ok({ type: 'USE_WINDOW_STRATAGEM', player: 1, stratagem_id: 'cus11e_ab_mobile_hunter', target_unit_id: 'U_PALLAS_A' });
  assert.ok((use.events as Obj[]).some((e) => e.type === 'phase_signal' && e.signal === 'ork11e_reactive_move_started') || state.phase_state.shooting._ork11e_followup?.unit_id === 'U_PALLAS_A', 'the reactive move began');
  const fu = state.phase_state.shooting._ork11e_followup;
  assert.equal(fu.unit_id, 'U_PALLAS_A');
  assert.equal(fu.source, 'Mobile Hunter');
  assert.ok(Number(fu.max_inches) >= 1.42, `D6 = ${fu.max_inches}"`);
  assert.equal(state.units.U_PALLAS_A.flags.cus11e_ab_no_charge, true, 'not eligible to charge');

  // the gate: nothing else while the move is open
  const other = go({ type: 'SELECT_SHOOTER', actor_unit_id: 'U_PALLAS_A' });
  assert.equal(other.success, false);
  assert.match(String(other.error), /Waiting for Player 1 to finish the normal move \(Mobile Hunter\)/);

  const st = ok({ type: 'ORK11E_REACTIVE_MOVE_STAGE', player: 1, payload: { translation: { x: 40, y: 40 } } });
  const info = st.result.ork11e_reactive_move;
  assert.equal(info.valid, true, JSON.stringify(info.violations));
  assert.ok(Math.abs(info.moved_inches - Math.SQRT2) < 1e-3, `moved ${info.moved_inches}"`);
  ok({ type: 'ORK11E_REACTIVE_MOVE_CONFIRM', player: 1 });
  assert.deepEqual(state.phase_state.shooting._ork11e_followup ?? {}, {}, 'the move is over');
  const p = state.units.U_PALLAS_A.models[0].position;
  assert.ok(Math.abs(p.x / 40 - 16.0) < 0.3 && Math.abs(p.y / 40 - 47.07) < 0.3, `Pallas at (${p.x / 40}, ${p.y / 40})" — the Godot scenario's (16, 47.07)"`);
});
