// GODOT DEFECT Z3-7 (.llm/godot-defects-copied.md): a Rapid Ingress pick that is still waiting for its set-up
// does not survive a save / load. Godot's load re-enters the saved phase (Main._refresh_after_load ->
// PhaseManager.transition_to_phase) and MovementPhase._on_phase_enter clears _rapid_ingress_unit_id
// (MovementPhase.gd:286-289), while the stratagem's use (StratagemManager usage history) and its CP stay spent.
// Live Godot check: .llm/evidence/z1-arrival-clicks/godot/ (scenario z3_ri_pick_save_load on Z1's g70 seq 132 dump):
// after the load the pick is "", PLACE_RAPID_INGRESS_REINFORCEMENT is refused ("No Rapid Ingress unit selected —
// use USE_RAPID_INGRESS first") and ending the Movement phase does not offer Rapid Ingress again.
// Here: ri_pretrigger (Godot fixture), END_MOVEMENT -> USE_RAPID_INGRESS, the state saved and loaded with the
// engine's own serializer, the saved phase entered again. Faithful = Godot's; Z3-7 fixed = the pick is kept and
// the set-up goes through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, dispatch, PhaseRegistry, startPhase } from '../src/core/index.ts';
import type { Action, EngineContext, State } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { loadSave, serializeGameState } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { missionCoreHooks } from '../src/missions/index.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';
import { movementPhase } from '../src/phases/movement/index.ts';
import { ml } from '../src/phases/movement/local.ts';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';

type Dict = { [key: string]: any };
const SAVES = new URL('../../../../40k/tests/saves/', import.meta.url);
const UNIT = 'U_CALADIUS_GRAV-TANK_E';

function makeCtx(): EngineContext {
  const ctx = createContext({ registry: new PhaseRegistry([movementPhase]), seeds: new SeedSource({ testModeSeed: 1, counter: 0 }), codex: registerCodexModules(), data: nodeEngineData(), hooks: missionCoreHooks() });
  ctx.stratagemRules = liveStratagemRules(ctx);
  return ctx;
}

function declineWindows(ctx: EngineContext, st: State): void {
  for (let i = 0; i < 4 && hasPendingStratagemWindow(st); i++) {
    const p = getPendingStratagemWindow(st) as Dict;
    assert.ok(dispatch(ctx, st, { type: 'DECLINE_WINDOW_STRATAGEM', player: Number(p.player) } as Action).success);
  }
}

/** ri_pretrigger after P1's USE_RAPID_INGRESS (the pick made, not set up), saved and loaded again. */
function pickedThenLoaded(): { saved: State; loaded: State } {
  const r = loadSave(readFileSync(new URL('ri_pretrigger.w40ksave', SAVES)), { codec: nodeGzipCodec });
  assert.ok(r.ok, 'load');
  const st = r.state as State;
  st.meta.phase = Phase.MOVEMENT;
  const ctx = makeCtx();
  startPhase(ctx, st);
  declineWindows(ctx, st);
  assert.ok(dispatch(ctx, st, { type: 'END_MOVEMENT', player: 2 } as Action).success, 'END_MOVEMENT');
  const use = dispatch(ctx, st, { type: 'USE_RAPID_INGRESS', unit_id: UNIT, player: 1 } as Action);
  assert.ok(use.success, `USE_RAPID_INGRESS: ${use.error}`);
  assert.equal(String(ml(st)._rapid_ingress_unit_id), UNIT, 'picked');
  const back = loadSave(serializeGameState(st, { compression: false }), { codec: nodeGzipCodec });
  assert.ok(back.ok, 'reload');
  return { saved: st, loaded: back.state as State };
}

/** A set-up the engine accepts for the unit: a spot near a battlefield edge (MovementPhase judges it). */
function legalPlacement(ctx: EngineContext, st: State): Action | null {
  const n = (st.units[UNIT].models as Dict[]).length;
  for (let y = 80; y <= 2320; y += 40)
    for (let x = 80; x <= 1680; x += 40) {
      if (x > 240 && x < 1520 && y > 240 && y < 2160) continue;
      const a = { type: 'PLACE_RAPID_INGRESS_REINFORCEMENT', player: 1, unit_id: UNIT, model_positions: Array.from({ length: n }, (_v, i) => ({ x, y: y + i * 120 })), model_rotations: Array.from({ length: n }, () => 0) } as Action;
      if (movementPhase.validate(ctx, st, a).valid) return a;
    }
  return null;
}

test('Godot-faithful: the Rapid Ingress pick is lost on load and the unit cannot be set up (GODOT DEFECT Z3-7 copied)', () => {
  const { loaded } = pickedThenLoaded();
  const usedBefore = ((loaded as Dict).stratagem_manager.usage_history['1'] as Dict[]).filter((e) => e.stratagem_id === 'rapid_ingress_11e').length;
  const ctx = makeCtx();
  startPhase(ctx, loaded);
  declineWindows(ctx, loaded);
  assert.equal(String(ml(loaded)._rapid_ingress_unit_id), '', 'the pick is gone (MovementPhase._on_phase_enter)');
  assert.equal(Number(loaded.units[UNIT].status), UnitStatus.IN_RESERVES);
  assert.equal(((loaded as Dict).stratagem_manager.usage_history['1'] as Dict[]).filter((e) => e.stratagem_id === 'rapid_ingress_11e').length, usedBefore, 'the use stays recorded');
  const v = movementPhase.validate(ctx, loaded, { type: 'PLACE_RAPID_INGRESS_REINFORCEMENT', player: 1, unit_id: UNIT, model_positions: [{ x: 120, y: 1200 }] } as Action);
  assert.equal(v.valid, false);
  assert.match(String(v.errors?.[0] ?? ''), /No Rapid Ingress unit selected/);
});

test('Z3-7 fixed: the pick is kept across the load; the set-up is judged as before the save', () => {
  const { saved, loaded } = pickedThenLoaded();
  const ctx0 = makeCtx();
  const ctx = withGodotDefectsFixed(makeCtx(), 'Z3-7');
  startPhase(ctx, loaded);
  declineWindows(ctx, loaded);
  assert.equal(String(ml(loaded)._rapid_ingress_unit_id), UNIT, 'the pick is kept');
  assert.equal(Number(ml(loaded)._rapid_ingress_player), 1);
  assert.equal(Number(loaded.players['1'].cp), Number(saved.players['1'].cp), 'no CP refund or second charge');
  // the same verdict (valid, or the same geometric reason) for every spot, before the save and after the load
  let seen = 0;
  for (let y = 80; y <= 2320; y += 160)
    for (let x = 80; x <= 1680; x += 160) {
      const a = { type: 'PLACE_RAPID_INGRESS_REINFORCEMENT', player: 1, unit_id: UNIT, model_positions: [{ x, y }], model_rotations: [0] } as Action;
      const before = movementPhase.validate(ctx0, saved, a);
      const after = movementPhase.validate(ctx, loaded, a);
      assert.deepEqual({ valid: after.valid, errors: after.errors ?? [] }, { valid: before.valid, errors: before.errors ?? [] }, `spot ${x},${y}`);
      assert.doesNotMatch(String(after.errors?.[0] ?? ''), /No Rapid Ingress unit selected/);
      seen++;
    }
  assert.ok(seen > 100);
  // (ri_pretrigger's walls leave the Caladius no legal edge spot; the full set-up after a load is driven in the game
  // app on Z1's g70 seq 132 dump: web/apps/game/e2e/z3-arrival-clicks.ts RI_LOAD=z3-7)
  const a = legalPlacement(ctx, loaded);
  if (a !== null) {
    const r = dispatch(ctx, loaded, a);
    assert.ok(r.success, `PLACE_RAPID_INGRESS_REINFORCEMENT: ${r.error}`);
    assert.notEqual(Number(loaded.units[UNIT].status), UnitStatus.IN_RESERVES, 'on the board');
    assert.equal(String(ml(loaded)._rapid_ingress_unit_id), '', 'the pick is used up');
  }
});

test('Z3-7 fixed: a Movement phase entered normally does not invent a pick (another active player, or no unit in reserves)', () => {
  const { loaded } = pickedThenLoaded();
  loaded.meta.active_player = 1; // the next Movement phase belongs to the other player
  const ctx = withGodotDefectsFixed(makeCtx(), 'Z3-7');
  startPhase(ctx, loaded);
  assert.equal(String(ml(loaded)._rapid_ingress_unit_id), '');
});
