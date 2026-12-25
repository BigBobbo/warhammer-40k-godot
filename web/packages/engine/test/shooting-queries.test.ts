// Shooting phase read-only queries (src/phases/shooting/queries.ts) and the
// proactive USE_STRATAGEM path (src/phases/shooting/stratagem.ts) on small
// hand-built states: get_available_actions (ShootingPhase.gd:6201-6404),
// get_phase_shooting_summary (6009), get_current_shooting_state (6435),
// has_unit_acted_this_phase (6097), validate_loaded_state (6461),
// _validate_use_stratagem / _process_use_stratagem (8140-8177).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { Tx } from '../src/core/tx.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { Phase } from '../src/state/schema.ts';
import { usageCount } from '../src/stratagems/registry.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import { availableActions, currentShootingState, hasUnitActedThisPhase, phaseShootingSummary, validateLoadedState } from '../src/phases/shooting/queries.ts';
import { processUseStratagem, validateUseStratagem } from '../src/phases/shooting/stratagem.ts';

type Obj = { [k: string]: any };

function unit(id: string, owner: number, x: number, y: number, meta: Obj = {}): Obj {
  return {
    id, owner, status: 2, flags: {},
    meta: {
      name: id, keywords: ['INFANTRY'], stats: { wounds: 1, toughness: 4, save: 4 },
      weapons: [{ name: 'gun', type: 'Ranged', range: '24', attacks: '1', ballistic_skill: '3', strength: '4', ap: '0', damage: '1' }],
      ...meta,
    },
    models: [{ id: 'm1', alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x, y } }],
  };
}

/** P1 A sees P2 X (10"); P1 B is 40" away from everything. */
function game(): Obj {
  return {
    meta: { phase: Phase.SHOOTING, active_player: 1, battle_round: 1 },
    players: { '1': { cp: 5 }, '2': { cp: 5 } },
    factions: {}, board: {}, phase_log: [],
    units: { A: unit('A', 1, 400, 400, { display_name: 'Alpha' }), B: unit('B', 1, 400, 2000), X: unit('X', 2, 800, 400) },
  };
}

function spFor(state: Obj) {
  const ctx = createContext({ registry: new PhaseRegistry([]), data: nodeEngineData() });
  const tx = new Tx(state);
  return { sp: shootingFor(ctx, state, tx), tx };
}

const types = (acts: Obj[]): string[] => acts.map((a) => `${a.type}${a.actor_unit_id !== undefined ? ':' + a.actor_unit_id : ''}`);

// ── get_available_actions ────────────────────────────────────────────────

test('available actions: a unit with an eligible target can be selected or skipped; END_SHOOTING always', () => {
  const { sp } = spFor(game());
  const acts = availableActions(sp);
  assert.deepEqual(types(acts), ['SELECT_SHOOTER:A', 'SKIP_UNIT:A', 'END_SHOOTING']);
  assert.equal(acts[0].description, 'Select Alpha for shooting', 'display_name wins over name');
  assert.equal(acts[1].description, 'Skip shooting for Alpha');
});

test('available actions: units that shot / have_shot / are embarked are not offered', () => {
  const state = game();
  const { sp } = spFor(state);
  sp.L.units_that_shot.push('A');
  assert.deepEqual(types(availableActions(sp)), ['END_SHOOTING']);
  sp.L.units_that_shot.length = 0;
  state.units.A.flags.has_shot = true;
  assert.deepEqual(types(availableActions(sp)), ['END_SHOOTING']);
  state.units.A.flags.has_shot = false;
  state.units.A.embarked_in = 'T';
  assert.deepEqual(types(availableActions(sp)), ['END_SHOOTING']);
});

test('available actions: DEFENDER CONTROL LOCK — pending saves offer only APPLY_SAVES', () => {
  const { sp } = spFor(game());
  sp.L.active_shooter_id = 'A';
  sp.L.confirmed_assignments.push({ weapon_id: 'gun_ranged', target_unit_id: 'X' });
  sp.L.pending_save_data.push({ target_unit_id: 'X' });
  assert.deepEqual(availableActions(sp), [{ type: 'APPLY_SAVES', description: 'Apply pending saves' }]);
});

test('available actions: pending / confirmed assignments of the active shooter', () => {
  const { sp } = spFor(game());
  sp.L.active_shooter_id = 'A';
  sp.L.pending_assignments.push({ weapon_id: 'gun_ranged', target_unit_id: 'X' });
  assert.deepEqual(types(availableActions(sp)).slice(0, 2), ['CONFIRM_TARGETS', 'CLEAR_ALL_ASSIGNMENTS']);
  sp.L.pending_assignments.length = 0;
  sp.L.confirmed_assignments.push({ weapon_id: 'gun_ranged', target_unit_id: 'X' });
  const acts = availableActions(sp);
  assert.deepEqual(acts[0], { type: 'RESOLVE_SHOOTING', actor_unit_id: 'A', description: 'Resolve shooting' });
  // Pending assignments without an active shooter are not confirmable.
  sp.L.active_shooter_id = '';
  sp.L.confirmed_assignments.length = 0;
  sp.L.pending_assignments.push({ weapon_id: 'gun_ranged', target_unit_id: 'X' });
  assert.deepEqual(types(availableActions(sp)), ['SELECT_SHOOTER:A', 'SKIP_UNIT:A', 'END_SHOOTING']);
});

test('available actions: SWIFT AS THE EAGLE pending returns only use / decline', () => {
  const { sp } = spFor(game());
  sp.L.awaiting_swift_as_eagle = true;
  sp.L.swift_as_eagle_pending_unit = 'X';
  sp.L.swift_as_eagle_move_inches = 4;
  sp.L.swift_as_eagle_pending_strat = "GO GET 'EM!";
  assert.deepEqual(availableActions(sp), [
    { type: 'USE_SWIFT_AS_THE_EAGLE', actor_unit_id: 'X', player: 2, description: `GO GET 'EM! — X makes a Normal move of up to 4"` },
    { type: 'DECLINE_SWIFT_AS_THE_EAGLE', actor_unit_id: 'X', player: 2, description: "Decline GO GET 'EM! — X" },
  ]);
  // A missing unit falls back to its id and owner 0.
  sp.L.swift_as_eagle_pending_unit = 'GONE';
  assert.equal(availableActions(sp)[0].player, 0);
  assert.match(availableActions(sp)[0].description, /— GONE makes/);
});

test('available actions: Throat Slittas pending offers use / decline / end only', () => {
  const { sp } = spFor(game());
  sp.L.throat_slittas_pending_unit = 'A';
  assert.deepEqual(availableActions(sp), [
    { type: 'USE_THROAT_SLITTAS', actor_unit_id: 'A', description: 'Activate Throat Slittas — A deals mortal wounds' },
    { type: 'DECLINE_THROAT_SLITTAS', actor_unit_id: 'A', description: 'Decline Throat Slittas — A shoots normally' },
    { type: 'END_SHOOTING', description: 'End Shooting Phase' },
  ]);
});

test('available actions: sequential safety net — CONTINUE_SEQUENCE, then COMPLETE_SHOOTING_FOR_UNIT', () => {
  const { sp } = spFor(game());
  sp.L.units_that_shot.push('A');
  sp.L.active_shooter_id = 'A';
  for (const mode of ['sequential', 'sequential_staged', 'fast']) {
    sp.L.resolution_state = { mode, current_index: 0, weapon_order: [{}, {}] };
    assert.deepEqual(types(availableActions(sp)), ['CONTINUE_SEQUENCE', 'END_SHOOTING'], mode);
    sp.L.resolution_state.current_index = 2;
    assert.deepEqual(types(availableActions(sp)), ['COMPLETE_SHOOTING_FOR_UNIT:A', 'END_SHOOTING'], mode);
  }
  sp.L.resolution_state = { mode: 'single', current_index: 5, weapon_order: [] };
  assert.deepEqual(types(availableActions(sp)), ['END_SHOOTING'], 'other modes add nothing');
  sp.L.resolution_state = { phase: 'awaiting_confirmation' };
  assert.deepEqual(types(availableActions(sp)), ['COMPLETE_SHOOTING_FOR_UNIT:A', 'END_SHOOTING']);
  // Both safety nets can fire at once (Godot lists COMPLETE twice).
  sp.L.resolution_state = { mode: 'fast', current_index: 1, weapon_order: [{}], phase: 'awaiting_confirmation' };
  assert.deepEqual(types(availableActions(sp)), ['COMPLETE_SHOOTING_FOR_UNIT:A', 'COMPLETE_SHOOTING_FOR_UNIT:A', 'END_SHOOTING']);
});

test('available actions: only the current player\'s units', () => {
  const state = game();
  state.meta.active_player = 2;
  const { sp } = spFor(state);
  assert.deepEqual(types(availableActions(sp)), ['SELECT_SHOOTER:X', 'SKIP_UNIT:X', 'END_SHOOTING']);
});

// ── get_phase_shooting_summary / get_current_shooting_state ──────────────

test('phase shooting summary aggregates the T5-UX9 log per target', () => {
  const { sp } = spFor(game());
  sp.L.phase_shooting_log.push(
    { shooter_unit_id: 'A', shooter_unit_name: 'Alpha', target_unit_id: 'X', target_unit_name: 'Xeno', hits: 3, total_attacks: 4, wounds: 2, saves_failed: 1, casualties: 1 },
    { shooter_unit_id: 'B', shooter_unit_name: 'Bravo', target_unit_id: 'X', hits: 1, total_attacks: 2, wounds: 1, saves_failed: 1, casualties: 0 },
    { shooter_unit_id: 'A', shooter_unit_name: 'Alpha', target_unit_id: 'Y', hits: 0, total_attacks: 2 },
    { shooter_unit_id: 'C', shooter_unit_name: 'Charlie', target_unit_id: '', hits: 9 },
  );
  const s = phaseShootingSummary(sp);
  assert.deepEqual(s.by_target.X, { target_unit_id: 'X', target_unit_name: 'Xeno', hits: 4, total_attacks: 6, wounds: 3, saves_failed: 2, casualties: 1, shooters: ['Alpha', 'Bravo'] });
  assert.deepEqual(s.by_target.Y, { target_unit_id: 'Y', target_unit_name: 'Y', hits: 0, total_attacks: 2, wounds: 0, saves_failed: 0, casualties: 0, shooters: ['Alpha'] });
  assert.deepEqual(s.totals, { hits: 4, total_attacks: 8, wounds: 3, saves_failed: 2, casualties: 1 });
  assert.equal(s.shooters_count, 2, 'an entry with no target is skipped before its shooter is counted');
  assert.equal(s.targets_count, 2);
  assert.equal(s.weapon_entries, 4);
  assert.deepEqual(s.raw_entries, sp.L.phase_shooting_log);
  assert.notEqual(s.raw_entries, sp.L.phase_shooting_log, 'raw_entries is a deep copy');
});

test('current shooting state exposes the members', () => {
  const { sp } = spFor(game());
  sp.L.active_shooter_id = 'A';
  sp.L.units_that_shot.push('B');
  const cur = currentShootingState(sp);
  assert.deepEqual(cur, { active_shooter_id: 'A', pending_assignments: [], confirmed_assignments: [], units_that_shot: ['B'], eligible_targets: {} });
});

// ── has_unit_acted_this_phase / validate_loaded_state ───────────────────

test('has_unit_acted_this_phase: has_shot on one of the active player\'s units only', () => {
  const state = game();
  const { sp } = spFor(state);
  assert.equal(hasUnitActedThisPhase(sp, 'A'), false);
  state.units.A.flags.has_shot = true;
  assert.equal(hasUnitActedThisPhase(sp, 'A'), true);
  state.units.X.flags.has_shot = true; // Fire Overwatch earlier in the turn
  assert.equal(hasUnitActedThisPhase(sp, 'X'), false);
  state.units.B.flags = 'corrupt';
  assert.equal(hasUnitActedThisPhase(sp, 'B'), false);
  assert.equal(hasUnitActedThisPhase(sp, 'NOPE'), false);
});

test('validate_loaded_state: clears a missing / ineligible active shooter, checks assignment targets', () => {
  const state = game();
  const { sp } = spFor(state);
  assert.equal(validateLoadedState(sp), true);
  sp.L.active_shooter_id = 'GONE';
  assert.equal(validateLoadedState(sp), false);
  assert.equal(sp.L.active_shooter_id, '');
  state.units.A.flags.has_shot = true;
  sp.L.active_shooter_id = 'A';
  assert.equal(validateLoadedState(sp), false);
  assert.equal(sp.L.active_shooter_id, '');
  state.units.A.flags.has_shot = false;
  sp.L.active_shooter_id = 'A';
  sp.L.pending_assignments.push({ weapon_id: 'gun_ranged', target_unit_id: 'X' });
  assert.equal(validateLoadedState(sp), true);
  sp.L.pending_assignments.push({ weapon_id: 'gun_ranged', target_unit_id: 'NOPE' });
  assert.equal(validateLoadedState(sp), false);
  assert.equal(sp.L.active_shooter_id, 'A', 'a bad assignment keeps the shooter');
});

// ── USE_STRATAGEM (proactive) ─────────────────────────────────────────────

test('USE_STRATAGEM validation: missing id, unknown id, wrong phase, usable', () => {
  const { sp } = spFor(game());
  assert.deepEqual(validateUseStratagem(sp, { type: 'USE_STRATAGEM' }), { valid: false, errors: ['Missing stratagem_id'] });
  assert.deepEqual(validateUseStratagem(sp, { type: 'USE_STRATAGEM', stratagem_id: 'no_such_strat' }), { valid: false, errors: ['Unknown stratagem: no_such_strat'] });
  assert.deepEqual(validateUseStratagem(sp, { type: 'USE_STRATAGEM', stratagem_id: 'epic_challenge_11e' }), { valid: false, errors: ['EPIC CHALLENGE can only be used during the fight phase'] });
  assert.deepEqual(validateUseStratagem(sp, { type: 'USE_STRATAGEM', stratagem_id: 'command_re_roll_11e', target_unit_id: 'A' }), { valid: true, errors: [] });
});

test('USE_STRATAGEM process: spends CP, records the use, returns its diffs; a refused use fails', () => {
  const state = game();
  const { sp } = spFor(state);
  const before = usageCount(state, 1);
  const r = processUseStratagem(sp, { type: 'USE_STRATAGEM', stratagem_id: 'command_re_roll_11e', target_unit_id: 'A' });
  assert.equal(r.success, true);
  assert.equal(state.players['1'].cp, 4);
  assert.equal(usageCount(state, 1), before + 1);
  assert.ok((r.changes ?? []).some((c: Obj) => c.path === 'players.1.cp' && c.value === 4));
  assert.equal(r.log_text, 'Used COMMAND RE-ROLL');
  const bad = processUseStratagem(sp, { type: 'USE_STRATAGEM', stratagem_id: 'smokescreen_11e', target_unit_id: 'B' });
  assert.equal(bad.success, false);
  assert.equal(bad.error, "SMOKESCREEN can only be used on your opponent's turn");
});
