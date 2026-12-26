// GODOT DEFECT Y4-16 (copied): RESOLVE_SHOOTING at a staged-shooting pause. Godot's
// ShootingPhase._validate_resolve_shooting checks only confirmed_assignments, so the action is
// offered (get_available_actions) and accepted at the staged hit pause: it re-resolves the whole
// attack, the sequence stays mid-weapon, after the saves the unit is NOT in units_that_shot, and the
// same unit can then SHOOT again. Godot's human UI never sends RESOLVE_SHOOTING (only its AI does),
// so the board hides it while a sequence is under way (board flows.shootingHiddenActions).
//
// Oracle: 40k/tools/parity/probe_staged_resolve_shooting.gd on tests/saves/cus11e_c7_shoot.w40ksave,
// test seed 7 (Godot 4.4.1): the step-by-step validity / stage / pending saves / units_that_shot / SHOOT
// verdicts below are the ones it printed. Found in a web game (Z1, Orks vs Custodes: the Big Mek's
// Shokk Attack Gun fired twice, room log seq 78-84).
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
import { availableActions } from '../src/phases/shooting/queries.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import { gunzipSync } from 'node:zlib';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON
type Obj = { [k: string]: any };
const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

test('GODOT DEFECT Y4-16: RESOLVE_SHOOTING at the staged hit pause re-resolves, the unit is not marked shot, it can SHOOT again (as Godot)', () => {
  const files: Obj = {};
  for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(GENERATED_DIR + f, 'utf8'));
  const r = loadSave(readFileSync(join(REPO, '40k/tests/saves/cus11e_c7_shoot.w40ksave')), { codec: nodeGzipCodec }) as Obj;
  assert.ok(r.ok, r.error);
  const state: Obj = r.state;
  state.meta.phase = 8;
  const ctx = createEngineContext(engineDataFromJson(files as never), { initialState: state }, { seeds: new SeedSource({ testModeSeed: 7, counter: 0 }), seats: { isAi: () => false, networked: false } });
  assert.ok(startPhase(ctx, state as never).success);
  const go = (a: Obj): Obj => dispatch(ctx, state as never, a as never) as Obj;
  const L = (): Obj => state.phase_state.shooting;
  const decline = (): void => {
    for (let i = 0; i < 6; i++) if (!go({ type: 'DECLINE_WINDOW_STRATAGEM', player: 1 }).success && !go({ type: 'DECLINE_WINDOW_STRATAGEM', player: 2 }).success) return;
  };
  const U = 'U_GUARD_A';
  const assign = { weapon_id: 'guardian_spear___ranged_ranged', target_unit_id: 'U_BOYZ_B', model_ids: ['m1', 'm2', 'm3'] };
  assert.ok(go({ type: 'SELECT_SHOOTER', actor_unit_id: U, player: 1 }).success);
  decline(); // unit_selected_to_shoot (Godot: declined_window unit_selected_to_shoot)
  assert.ok(go({ type: 'ASSIGN_TARGET', actor_unit_id: U, player: 1, payload: assign }).success);
  assert.ok(go({ type: 'CONFIRM_TARGETS', actor_unit_id: U, player: 1 }).success);
  decline();
  const seq = go({ type: 'RESOLVE_WEAPON_SEQUENCE', actor_unit_id: U, player: 1, payload: { weapon_order: structuredClone(L().confirmed_assignments), fast_roll: false } });
  assert.ok(seq.success, seq.error);
  // Godot: staged_pause "hits", rs_mode sequential_staged, rs_stage hits_pending, rs_index 0
  assert.equal(seq.result.staged_pause, 'hits');
  assert.equal(L().resolution_state.mode, 'sequential_staged');
  assert.equal(L().resolution_state.stage, 'hits_pending');
  // Godot available_at_pause: RESOLVE_SHOOTING, CONTINUE_SEQUENCE, then the shooters' SELECT_SHOOTER / SKIP_UNIT, END_SHOOTING
  const offered = availableActions(shootingFor(ctx, state as never, null)).map((a: Obj) => a.type);
  assert.deepEqual(offered.slice(0, 2), ['RESOLVE_SHOOTING', 'CONTINUE_SEQUENCE'], JSON.stringify(offered));
  // RESOLVE_SHOOTING at the pause: valid, succeeds; saves pending; the stage is still hits_pending
  const rs1 = go({ type: 'RESOLVE_SHOOTING', actor_unit_id: U, player: 1 });
  assert.ok(rs1.success, rs1.error);
  assert.equal(L().pending_save_data.length, 1);
  assert.equal(L().resolution_state.stage, 'hits_pending');
  assert.deepEqual(L().units_that_shot, []);
  // a second one is refused while the saves are pending (Godot's message)
  const rs2 = go({ type: 'RESOLVE_SHOOTING', actor_unit_id: U, player: 1 });
  assert.equal(rs2.success, false);
  assert.match(String(rs2.error ?? (rs2.errors ?? []).join(' ')), /Saves are still pending for Boyz — resolve them before RESOLVE_SHOOTING/);
  // the saves (Godot APPLY_SAVES with save_results_list []): a sequential pause at index 1, the unit not marked shot
  const saves = go({ type: 'APPLY_SAVES', player: 2, payload: { save_results_list: [] } });
  assert.ok(saves.success, saves.error);
  assert.equal(saves.result.sequential_pause, true);
  assert.equal(L().pending_save_data.length, 0);
  assert.equal(L().resolution_state.current_index, 1);
  assert.deepEqual(L().units_that_shot, []);
  assert.notEqual(state.units[U].flags?.has_shot, true);
  // ...so the same unit may SHOOT again (Godot: SHOOT_again_validate valid, then executed as ai_atomic)
  const again = go({ type: 'SHOOT', actor_unit_id: U, player: 1, payload: { assignments: [assign] } });
  assert.ok(again.success, `the unit shoots a second time (copied): ${again.error}`);
  assert.equal(L().resolution_state.mode, 'ai_atomic');
});

// GODOT DEFECT Y4-18: the Caladius's third weapon (twin lastrum bolt cannon -> Boyz Alpha) has no model
// left in range / LoS when the staged Fast-roll sequence reaches it, so resolve_shoot_hits returns
// hit_context {} and the wound stage reads keys off the empty dict (Godot: a GDScript error; the port
// throws). The room rejects CONTINUE_SEQUENCE and the shooter is stuck (app-turn gap G12; on cp15 the
// board's auto-continue retried it forever, G13). State: the page's room at that point
// (.llm/repro/g12-g13-continue-sequence-cp15.json.gz, copied to test/fixtures).
function noEligibleGame(fixed: boolean): { ctx: ReturnType<typeof createEngineContext>; state: Obj } {
  const files: Obj = {};
  for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(GENERATED_DIR + f, 'utf8'));
  const state: Obj = JSON.parse(gunzipSync(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/staged-no-eligible-models-cp15.json.gz'))).toString('utf8'));
  const ctx = createEngineContext(engineDataFromJson(files as never), { initialState: state }, { seeds: new SeedSource({ testModeSeed: 1, counter: 10 }), seats: { isAi: () => false, networked: false } });
  if (fixed) withGodotDefectsFixed(ctx, 'Y4-18');
  return { ctx, state };
}

// Faithful: Godot logs the SCRIPT ERROR (RulesEngine.gd:3096) and its typed resolve_shoot_wounds answers
// { dice [], no_wounds false, save_data_list [] } (verified headless, Godot 4.4.1, Y4 4b9e8f86b), so the
// weapon ends as one that caused no wounds; the port answers the same (it used to throw here).
test('GODOT DEFECT Y4-18 (faithful): CONTINUE_SEQUENCE onto a weapon with no eligible models answers as Godot (no dice, no saves) and the sequence ends', () => {
  const { ctx, state } = noEligibleGame(false);
  const rs = state.phase_state.shooting.resolution_state;
  assert.equal(rs.mode, 'sequential_staged');
  assert.equal(rs.auto_continue, true);
  assert.equal(rs.current_index, 2);
  const r = dispatch(ctx, state as never, { type: 'CONTINUE_SEQUENCE', player: 1 } as never) as Obj;
  assert.ok(r.success, r.error);
  assert.equal(state.phase_state.shooting.resolution_state.current_index, 3, 'past the third (last) weapon');
  assert.deepEqual(state.phase_state.shooting.pending_save_data ?? [], [], 'no saves: no wounds');
});

test('Y4-18 fixed: the weapon with no eligible models makes no attacks and the sequence moves on to its end', () => {
  const { ctx, state } = noEligibleGame(true);
  const r = dispatch(ctx, state as never, { type: 'CONTINUE_SEQUENCE', player: 1 } as never) as Obj;
  assert.ok(r.success, r.error);
  const rs = state.phase_state.shooting.resolution_state;
  assert.equal(rs.current_index, 3, 'past the third (last) weapon');
  assert.equal(r.result.weapons_remaining, 0);
  assert.equal(r.result.last_weapon_result.weapon_id, 'twin_lastrum_bolt_cannon_ranged');
  assert.deepEqual(state.phase_state.shooting.pending_save_data ?? [], [], 'no saves: no wounds');
  // the unit can now complete shooting (the dock's "Complete shooting")
  const done = dispatch(ctx, state as never, { type: 'COMPLETE_SHOOTING_FOR_UNIT', player: 1, actor_unit_id: 'U_CALADIUS_GRAV-TANK_E' } as never) as Obj;
  assert.ok(done.success, done.error);
});

// Y4-16 fixed: the same staged hit pause — RESOLVE_SHOOTING is neither offered nor accepted while the weapon sequence
// is under way (10.02 a unit is selected to shoot once; 04.03 each weapon makes its attacks once). The player goes on
// with the sequence (CONTINUE_TO_WOUNDS ...) as before.
test('Y4-16 fixed: no RESOLVE_SHOOTING at the staged hit pause (not offered, refused); the sequence goes on', () => {
  const files: Obj = {};
  for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(GENERATED_DIR + f, 'utf8'));
  const r = loadSave(readFileSync(join(REPO, '40k/tests/saves/cus11e_c7_shoot.w40ksave')), { codec: nodeGzipCodec }) as Obj;
  assert.ok(r.ok, r.error);
  const state: Obj = r.state;
  state.meta.phase = 8;
  const ctx = createEngineContext(engineDataFromJson(files as never), { initialState: state }, { seeds: new SeedSource({ testModeSeed: 7, counter: 0 }), seats: { isAi: () => false, networked: false } });
  withGodotDefectsFixed(ctx, 'Y4-16');
  assert.ok(startPhase(ctx, state as never).success);
  const go = (a: Obj): Obj => dispatch(ctx, state as never, a as never) as Obj;
  const L = (): Obj => state.phase_state.shooting;
  const decline = (): void => {
    for (let i = 0; i < 6; i++) if (!go({ type: 'DECLINE_WINDOW_STRATAGEM', player: 1 }).success && !go({ type: 'DECLINE_WINDOW_STRATAGEM', player: 2 }).success) return;
  };
  const U = 'U_GUARD_A';
  const assign = { weapon_id: 'guardian_spear___ranged_ranged', target_unit_id: 'U_BOYZ_B', model_ids: ['m1', 'm2', 'm3'] };
  assert.ok(go({ type: 'SELECT_SHOOTER', actor_unit_id: U, player: 1 }).success);
  decline();
  assert.ok(go({ type: 'ASSIGN_TARGET', actor_unit_id: U, player: 1, payload: assign }).success);
  assert.ok(go({ type: 'CONFIRM_TARGETS', actor_unit_id: U, player: 1 }).success);
  decline();
  // before the sequence starts (the weapon order step) RESOLVE_SHOOTING is still offered: only a running sequence refuses it
  assert.ok(availableActions(shootingFor(ctx, state as never, null)).some((a: Obj) => a.type === 'RESOLVE_SHOOTING'));
  const seq = go({ type: 'RESOLVE_WEAPON_SEQUENCE', actor_unit_id: U, player: 1, payload: { weapon_order: structuredClone(L().confirmed_assignments), fast_roll: false } });
  assert.ok(seq.success, seq.error);
  assert.equal(L().resolution_state.stage, 'hits_pending');
  const offered = availableActions(shootingFor(ctx, state as never, null)).map((a: Obj) => a.type);
  assert.ok(!offered.includes('RESOLVE_SHOOTING'), JSON.stringify(offered));
  assert.ok(offered.includes('CONTINUE_SEQUENCE'), JSON.stringify(offered));
  const rs1 = go({ type: 'RESOLVE_SHOOTING', actor_unit_id: U, player: 1 });
  assert.equal(rs1.success, false);
  assert.match(String(rs1.error ?? (rs1.errors ?? []).join(' ')), /already resolving/);
  assert.equal(L().resolution_state.stage, 'hits_pending', 'the pause is untouched');
  assert.equal((L().pending_save_data ?? []).length, 0, 'nothing re-resolved');
});
