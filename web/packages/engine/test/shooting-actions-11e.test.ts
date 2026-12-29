// ShootingPhase.gd's "actions instead of shooting" (src/phases/shooting/actions-11e.ts):
// BURN_OBJECTIVE / PERFORM_RITUAL_ACTION / PERFORM_TERRAFORM_ACTION (ShootingPhase.gd:2240-2596),
// START_ACTION and get_startable_11e_actions (2718-2780), _get_secondary_action_options
// (2782-2914), _friendly_objective_name (2916) and unit_has_shooting_phase_activity (4936),
// each on a small hand-built state. The unported managers (ActionsManager, the
// MissionManager mission-action calls) are injected through ctx.services; with nothing
// injected they raise UnportedRuleError, which is asserted too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/engine/context.ts';
import type { Logger } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import type { EngineContext } from '../src/core/registry.ts';
import { Tx } from '../src/core/tx.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { GodotPackedVector2Array, GodotVector2, Phase } from '../src/state/schema.ts';
import { UnportedRuleError } from '../src/phases/unported.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import type { ShootingPhase } from '../src/phases/shooting/phase.ts';
import { getStartableActions } from '../src/missions/primary/actions.ts';
import * as A from '../src/phases/shooting/actions-11e.ts';

type Dict = { [key: string]: any };

// ── fixtures ────────────────────────────────────────────────────────────

function unit(id: string, owner: number, positions: Array<[number, number]>, extra: Dict = {}): Dict {
  return {
    id,
    owner,
    status: 2, // DEPLOYED
    flags: {},
    attached_to: null,
    attachment_data: { attached_characters: [] },
    embarked_in: null,
    meta: { name: id, keywords: ['INFANTRY'], stats: { objective_control: 2, toughness: 4, save: 3, wounds: 1, move: 6 }, weapons: [] },
    models: positions.map(([x, y], i) => ({ id: `m${i + 1}`, alive: true, current_wounds: 1, wounds: 1, base_mm: 32, base_type: 'circular', position: { x, y } })),
    ...extra,
  };
}

/** Board 44" x 60"; player 2's deployment zone is y 48"-60" (px 1920-2400); centre (880, 1200). */
function mkState(units: Dict, extra: Dict = {}): Dict {
  return {
    meta: { phase: Phase.SHOOTING, active_player: 1, battle_round: 2, turn_number: 3 },
    board: {
      size: { width: 44, height: 60 },
      objectives: [],
      terrain_features: [],
      deployment_zones: [
        { player: 1, poly: [{ x: 0, y: 0 }, { x: 44, y: 0 }, { x: 44, y: 12 }, { x: 0, y: 12 }] },
        { player: 2, poly: [{ x: 0, y: 48 }, { x: 44, y: 48 }, { x: 44, y: 60 }, { x: 0, y: 60 }] },
      ],
    },
    units,
    players: { '1': { cp: 3, vp: 0 }, '2': { cp: 3, vp: 0 } },
    mission_manager: { current_mission: { id: 'take_and_hold' } },
    ...extra,
  };
}

interface Rig {
  sp: ShootingPhase;
  state: Dict;
  tx: Tx;
  ctx: EngineContext;
  logs: string[];
}

function rig(state: Dict, services: Dict = {}, codex: CodexHooks = new CodexHooks()): Rig {
  const logs: string[] = [];
  const logger: Logger = { debug: (m) => logs.push(m as string), info: (m) => logs.push(m as string), warn: (m) => logs.push(m as string), error: (m) => logs.push(m as string) };
  const ctx = createContext({ registry: new PhaseRegistry(), data: nodeEngineData(), logger, codex, services: services as never });
  const tx = new Tx(state);
  return { sp: shootingFor(ctx, state, tx), state, tx, ctx, logs };
}

const twoUnits = (): Dict => ({
  U1: unit('U1', 1, [[400, 400], [430, 400]]),
  E1: unit('E1', 2, [[400, 2300]]),
});

function throwsUnported(fn: () => unknown, site: string): void {
  assert.throws(fn, (e: unknown) => e instanceof UnportedRuleError && e.site === site);
}

/** A MissionManager stub that records the register calls. */
function mmStub(over: Dict = {}): { mm: Dict; calls: Dict[] } {
  const calls: Dict[] = [];
  const mm: Dict = {
    get_burnable_objectives_for_unit: (_c: unknown, _sp: unknown, uid: string) => (uid === 'U1' ? [{ objective_id: 'obj_nml_a', zone: 'nml', burn_vp: 3, position: { x: 1, y: 1 } }] : []),
    register_burn_action: (_c: unknown, _sp: unknown, uid: string, oid: string) => (calls.push({ fn: 'burn', uid, oid }), true),
    get_ritual_objectives_for_unit: () => [{ objective_id: 'obj_center', position: { x: 880, y: 1200 } }],
    register_ritual_action: (_c: unknown, _sp: unknown, uid: string, oid: string) => (calls.push({ fn: 'ritual', uid, oid }), true),
    get_terraformable_objectives_for_unit: () => [{ objective_id: 'obj_home_1', zone: 'player1', position: { x: 1, y: 1 }, is_flip: false }],
    register_terraform_action: (_c: unknown, _sp: unknown, uid: string, oid: string) => (calls.push({ fn: 'terraform', uid, oid }), true),
    on_mission_action_started_11e: (_c: unknown, _sp: unknown, aid: string, uid: string, p: number) => calls.push({ fn: 'mission_started', aid, uid, p }),
    ...over,
  };
  return { mm, calls };
}

// ── _friendly_objective_name ────────────────────────────────────────────

test('_friendly_objective_name (ShootingPhase.gd:2916)', () => {
  assert.equal(A.friendlyObjectiveName('obj_center'), 'Centre');
  assert.equal(A.friendlyObjectiveName('obj_nml_a'), "No Man's Land a");
  assert.equal(A.friendlyObjectiveName('obj_home_1'), 'Home 1');
  assert.equal(A.friendlyObjectiveName('obj_left_flank'), 'Left Flank');
  assert.equal(A.isHomeObjective({ zone: 'player2' }), true);
  assert.equal(A.isHomeObjective({ zone: 'no_mans_land' }), false);
});

// ── BURN_OBJECTIVE ──────────────────────────────────────────────────────

test('_validate_burn_objective: each refusal, then valid against the burnable list', () => {
  const { mm } = mmStub();
  const units = twoUnits();
  units.U2 = unit('U2', 1, [[600, 400]], { flags: { has_shot: true } });
  const { sp } = rig(mkState(units), { MissionManager: mm });
  assert.deepEqual(A.validateBurnObjective(sp, { type: 'BURN_OBJECTIVE' }), { valid: false, errors: ['Missing actor_unit_id'] });
  assert.deepEqual(A.validateBurnObjective(sp, { type: 'BURN_OBJECTIVE', actor_unit_id: 'NOPE' }), { valid: false, errors: ['Unit not found'] });
  assert.deepEqual(A.validateBurnObjective(sp, { type: 'BURN_OBJECTIVE', actor_unit_id: 'E1' }), { valid: false, errors: ['Unit does not belong to active player'] });
  assert.deepEqual(A.validateBurnObjective(sp, { type: 'BURN_OBJECTIVE', actor_unit_id: 'U2' }), { valid: false, errors: ['Unit is not eligible to perform burn action'] });
  assert.deepEqual(A.validateBurnObjective(sp, { type: 'BURN_OBJECTIVE', actor_unit_id: 'U1' }), { valid: false, errors: ['Missing objective_id'] });
  assert.deepEqual(A.validateBurnObjective(sp, { type: 'BURN_OBJECTIVE', actor_unit_id: 'U1', objective_id: 'obj_center' }), { valid: false, errors: ['Objective obj_center is not burnable by this unit'] });
  assert.deepEqual(A.validateBurnObjective(sp, { type: 'BURN_OBJECTIVE', actor_unit_id: 'U1', objective_id: 'obj_nml_a' }), { valid: true, errors: [] });
  // Already acted this phase (units_that_shot, the attached-group check).
  sp.L.units_that_shot.push('U1');
  assert.deepEqual(A.validateBurnObjective(sp, { type: 'BURN_OBJECTIVE', actor_unit_id: 'U1', objective_id: 'obj_nml_a' }), { valid: false, errors: ['Unit has already shot/acted this phase'] });
});

test('_validate_burn_objective: MissionManager.get_burnable_objectives_for_unit has no Godot implementation (GODOT DEFECT) -> UnportedRuleError', () => {
  const { sp } = rig(mkState(twoUnits()));
  throwsUnported(() => A.validateBurnObjective(sp, { type: 'BURN_OBJECTIVE', actor_unit_id: 'U1', objective_id: 'obj_nml_a' }), 'MissionManager.get_burnable_objectives_for_unit');
});

test('_process_burn_objective: gives up shooting, flags, clears the active shooter, mirrors to the attached character', () => {
  const { mm, calls } = mmStub();
  const units = twoUnits();
  units.U1.attachment_data = { attached_characters: ['C1'] };
  units.C1 = unit('C1', 1, [[415, 430]], { attached_to: 'U1' });
  const { sp, logs } = rig(mkState(units), { MissionManager: mm });
  sp.L.active_shooter_id = 'U1';
  sp.L.pending_assignments = [{ weapon_id: 'w' }] as never;
  sp.L.confirmed_assignments = [{ weapon_id: 'w' }] as never;
  const r = A.processBurnObjective(sp, { type: 'BURN_OBJECTIVE', actor_unit_id: 'U1', objective_id: 'obj_nml_a' });
  assert.equal(r.success, true);
  assert.deepEqual(r.changes, [
    { op: 'set', path: 'units.U1.flags.has_shot', value: true },
    { op: 'set', path: 'units.U1.flags.burned_objective', value: true },
    { op: 'set', path: 'units.C1.flags.has_shot', value: true },
    { op: 'set', path: 'units.C1.flags.burned_objective', value: true },
  ]);
  assert.deepEqual(sp.L.units_that_shot, ['U1', 'C1']);
  assert.equal(sp.L.active_shooter_id, '');
  assert.deepEqual(sp.L.pending_assignments, []);
  assert.deepEqual(sp.L.confirmed_assignments, []);
  assert.deepEqual(calls, [{ fn: 'burn', uid: 'U1', oid: 'obj_nml_a' }]);
  assert.ok(logs.includes('ShootingPhase: U1 burns objective obj_nml_a (gives up shooting)'));
  assert.ok(logs.includes("[8][INFO] SCORCHED EARTH: U1 burned No Man's Land a for Player 1"));
});

test('_process_burn_objective: a failed register logs the ERROR line and still succeeds', () => {
  const { mm } = mmStub({ register_burn_action: () => false });
  const { sp, logs } = rig(mkState(twoUnits()), { MissionManager: mm });
  const r = A.processBurnObjective(sp, { type: 'BURN_OBJECTIVE', actor_unit_id: 'U1', objective_id: 'obj_center' });
  assert.equal(r.success, true);
  assert.ok(logs.includes('[8][INFO] ERROR: Burn action failed for U1 on Centre'));
});

test('_get_burn_objective_options: only on Scorched Earth, never for a battle-shocked unit', () => {
  const { mm } = mmStub();
  const units = twoUnits();
  units.U3 = unit('U3', 1, [[700, 400]], { flags: { battle_shocked: true } });
  // Not Scorched Earth: [] without reaching the (missing) MissionManager query.
  assert.deepEqual(A.burnObjectiveOptions(rig(mkState(units)).sp, 'U1'), []);
  const se = mkState(units, { mission_manager: { current_mission: { id: 'x', scoring_type: 'hold_and_burn' } } });
  const { sp } = rig(se, { MissionManager: mm });
  assert.deepEqual(A.burnObjectiveOptions(sp, 'NOPE'), []);
  assert.deepEqual(A.burnObjectiveOptions(sp, 'U3'), []);
  assert.deepEqual(A.burnObjectiveOptions(sp, 'U1').map((b) => b.objective_id), ['obj_nml_a']);
  // id 'scorched_earth' alone also selects it; with nothing injected the missing Godot query is reached.
  throwsUnported(() => A.burnObjectiveOptions(rig(mkState(units, { mission_manager: { current_mission: { id: 'scorched_earth' } } })).sp, 'U1'), 'MissionManager.get_burnable_objectives_for_unit');
});

// ── PERFORM_RITUAL_ACTION ───────────────────────────────────────────────

const RITUAL_MM = { current_mission: { id: 'the_ritual' } };

test('_validate_perform_ritual_action: Advance refusal, Favoured Conservai waiver (CustodesDetachments only), valid target', () => {
  const { mm } = mmStub();
  const units = twoUnits();
  units.ADV = unit('ADV', 1, [[800, 400]], { flags: { advanced: true } });
  const plain = rig(mkState(units, { mission_manager: RITUAL_MM }), { MissionManager: mm });
  // An Advanced unit without Assault weapons or the waiver is not eligible at all (_can_unit_perform_action).
  assert.deepEqual(A.validatePerformRitualAction(plain.sp, { type: 'PERFORM_RITUAL_ACTION', actor_unit_id: 'ADV', objective_id: 'obj_center' }), { valid: false, errors: ['Unit is not eligible to perform ritual action'] });
  assert.deepEqual(A.validatePerformRitualAction(plain.sp, { type: 'PERFORM_RITUAL_ACTION', actor_unit_id: 'U1', objective_id: 'obj_x' }), { valid: false, errors: ['Objective obj_x is not a valid ritual target for this unit'] });
  assert.deepEqual(A.validatePerformRitualAction(plain.sp, { type: 'PERFORM_RITUAL_ACTION', actor_unit_id: 'U1' }), { valid: false, errors: ['Missing objective_id'] });
  assert.deepEqual(A.validatePerformRitualAction(plain.sp, { type: 'PERFORM_RITUAL_ACTION', actor_unit_id: 'U1', objective_id: 'obj_center' }), { valid: true, errors: [] });

  // Favoured Conservai (CustodesDetachments.move_keeps_action_eligibility) waives the Advance bar.
  const cus = new CodexHooks();
  cus.register('move_keeps_action_eligibility', (_env, u) => u.id === 'ADV', 'CustodesDetachments.move_keeps_action_eligibility');
  const waived = rig(mkState(units, { mission_manager: RITUAL_MM }), { MissionManager: mm }, cus);
  assert.deepEqual(A.validatePerformRitualAction(waived.sp, { type: 'PERFORM_RITUAL_ACTION', actor_unit_id: 'ADV', objective_id: 'obj_center' }), { valid: true, errors: [] });
  assert.ok(waived.logs.includes('[8][INFO] Favoured Conservai (Emissaries Imperatus): ADV may perform actions despite Advancing'));

  // Both _can_unit_perform_action (ShootingPhase.gd:964) and the ritual's own Advance check
  // (2371) consult CustodesDetachments only (_cus11e_det()): another module's waiver does not
  // make the unit eligible, so the first gate refuses it.
  const other = new CodexHooks();
  other.register('move_keeps_action_eligibility', (_env, u) => u.id === 'ADV', 'OrkDetachments11e.move_keeps_action_eligibility');
  const notCus = rig(mkState(units, { mission_manager: RITUAL_MM }), { MissionManager: mm }, other);
  assert.deepEqual(A.validatePerformRitualAction(notCus.sp, { type: 'PERFORM_RITUAL_ACTION', actor_unit_id: 'ADV', objective_id: 'obj_center' }), { valid: false, errors: ['Unit is not eligible to perform ritual action'] });
});

test('_validate_perform_ritual_action: Fell Back (a unit that may still shoot after falling back)', () => {
  const { mm } = mmStub();
  const units = twoUnits();
  units.FB = unit('FB', 1, [[900, 400]], { flags: { fell_back: true, effect_fall_back_and_shoot: true } });
  const { sp } = rig(mkState(units, { mission_manager: RITUAL_MM }), { MissionManager: mm });
  assert.deepEqual(A.validatePerformRitualAction(sp, { type: 'PERFORM_RITUAL_ACTION', actor_unit_id: 'FB', objective_id: 'obj_center' }), { valid: false, errors: ['Unit Fell Back this turn and cannot perform actions'] });
});

test('_process_perform_ritual_action: flags, register, log', () => {
  const { mm, calls } = mmStub();
  const { sp, logs } = rig(mkState(twoUnits(), { mission_manager: RITUAL_MM }), { MissionManager: mm });
  const r = A.processPerformRitualAction(sp, { type: 'PERFORM_RITUAL_ACTION', actor_unit_id: 'U1', objective_id: 'obj_center' });
  assert.equal(r.success, true);
  assert.deepEqual(r.changes, [
    { op: 'set', path: 'units.U1.flags.has_shot', value: true },
    { op: 'set', path: 'units.U1.flags.performed_ritual', value: true },
  ]);
  assert.deepEqual(sp.L.units_that_shot, ['U1']);
  assert.deepEqual(calls, [{ fn: 'ritual', uid: 'U1', oid: 'obj_center' }]);
  assert.ok(logs.includes('[8][INFO] THE RITUAL: U1 performed ritual at Centre for Player 1'));
  // Default port: the missing Godot function.
  throwsUnported(() => A.processPerformRitualAction(rig(mkState(twoUnits())).sp, { type: 'PERFORM_RITUAL_ACTION', actor_unit_id: 'U1', objective_id: 'obj_center' }), 'MissionManager.register_ritual_action');
});

test('_get_ritual_action_options: mission gate, battle-shock, Advance (waiver), Fell Back', () => {
  const { mm } = mmStub();
  const units = twoUnits();
  units.BS = unit('BS', 1, [[700, 400]], { flags: { battle_shocked: true } });
  units.ADV = unit('ADV', 1, [[800, 400]], { flags: { advanced: true } });
  units.FB = unit('FB', 1, [[900, 400]], { flags: { fell_back: true } });
  assert.deepEqual(A.ritualActionOptions(rig(mkState(units), { MissionManager: mm }).sp, 'U1'), []);
  const st = mkState(units, { mission_manager: { current_mission: { scoring_type: 'ritual' } } });
  const { sp } = rig(st, { MissionManager: mm });
  assert.deepEqual(A.ritualActionOptions(sp, 'NOPE'), []);
  assert.deepEqual(A.ritualActionOptions(sp, 'BS'), []);
  assert.deepEqual(A.ritualActionOptions(sp, 'ADV'), []);
  assert.deepEqual(A.ritualActionOptions(sp, 'FB'), []);
  assert.deepEqual(A.ritualActionOptions(sp, 'U1').map((o) => o.objective_id), ['obj_center']);
  const cus = new CodexHooks();
  cus.register('move_keeps_action_eligibility', () => true, 'CustodesDetachments.move_keeps_action_eligibility');
  assert.deepEqual(A.ritualActionOptions(rig(st, { MissionManager: mm }, cus).sp, 'ADV').map((o) => o.objective_id), ['obj_center']);
});

// ── PERFORM_TERRAFORM_ACTION ────────────────────────────────────────────

const TF_MM = { current_mission: { id: 'terraform' } };

test('_validate_perform_terraform_action: refusals and a valid target', () => {
  const { mm } = mmStub();
  const units = twoUnits();
  units.ADV = unit('ADV', 1, [[800, 400]], { flags: { advanced: true } });
  const { sp } = rig(mkState(units, { mission_manager: TF_MM }), { MissionManager: mm });
  assert.deepEqual(A.validatePerformTerraformAction(sp, { type: 'PERFORM_TERRAFORM_ACTION' }), { valid: false, errors: ['Missing actor_unit_id'] });
  assert.deepEqual(A.validatePerformTerraformAction(sp, { type: 'PERFORM_TERRAFORM_ACTION', actor_unit_id: 'NOPE' }), { valid: false, errors: ['Unit not found'] });
  assert.deepEqual(A.validatePerformTerraformAction(sp, { type: 'PERFORM_TERRAFORM_ACTION', actor_unit_id: 'E1' }), { valid: false, errors: ['Unit does not belong to active player'] });
  assert.deepEqual(A.validatePerformTerraformAction(sp, { type: 'PERFORM_TERRAFORM_ACTION', actor_unit_id: 'ADV' }), { valid: false, errors: ['Unit is not eligible to perform terraform action'] });
  assert.deepEqual(A.validatePerformTerraformAction(sp, { type: 'PERFORM_TERRAFORM_ACTION', actor_unit_id: 'U1' }), { valid: false, errors: ['Missing objective_id'] });
  assert.deepEqual(A.validatePerformTerraformAction(sp, { type: 'PERFORM_TERRAFORM_ACTION', actor_unit_id: 'U1', objective_id: 'obj_nml_b' }), { valid: false, errors: ['Objective obj_nml_b is not a valid terraform target for this unit'] });
  assert.deepEqual(A.validatePerformTerraformAction(sp, { type: 'PERFORM_TERRAFORM_ACTION', actor_unit_id: 'U1', objective_id: 'obj_home_1' }), { valid: true, errors: [] });
  const cus = new CodexHooks();
  cus.register('move_keeps_action_eligibility', () => true, 'CustodesDetachments.move_keeps_action_eligibility');
  const w = rig(mkState(units, { mission_manager: TF_MM }), { MissionManager: mm }, cus);
  assert.deepEqual(A.validatePerformTerraformAction(w.sp, { type: 'PERFORM_TERRAFORM_ACTION', actor_unit_id: 'ADV', objective_id: 'obj_home_1' }), { valid: true, errors: [] });
});

test('_process_perform_terraform_action: terraform vs flip log, failed register', () => {
  const { mm, calls } = mmStub();
  const a = rig(mkState(twoUnits(), { mission_manager: TF_MM }), { MissionManager: mm });
  const r = A.processPerformTerraformAction(a.sp, { type: 'PERFORM_TERRAFORM_ACTION', actor_unit_id: 'U1', objective_id: 'obj_home_1' });
  assert.equal(r.success, true);
  assert.deepEqual(r.changes, [
    { op: 'set', path: 'units.U1.flags.has_shot', value: true },
    { op: 'set', path: 'units.U1.flags.performed_terraform', value: true },
  ]);
  assert.deepEqual(calls, [{ fn: 'terraform', uid: 'U1', oid: 'obj_home_1' }]);
  assert.ok(a.logs.includes('[8][INFO] TERRAFORM: U1 terraformed Home 1 for Player 1'));
  const b = rig(mkState(twoUnits(), { mission_manager: TF_MM }), { MissionManager: mm });
  A.processPerformTerraformAction(b.sp, { type: 'PERFORM_TERRAFORM_ACTION', actor_unit_id: 'U1', objective_id: 'obj_nml_a', is_flip: true });
  assert.ok(b.logs.includes("[8][INFO] TERRAFORM: U1 flipped No Man's Land a for Player 1"));
  const c = rig(mkState(twoUnits(), { mission_manager: TF_MM }), { MissionManager: mmStub({ register_terraform_action: () => false }).mm });
  A.processPerformTerraformAction(c.sp, { type: 'PERFORM_TERRAFORM_ACTION', actor_unit_id: 'U1', objective_id: 'obj_nml_a', is_flip: true });
  assert.ok(c.logs.includes("[8][INFO] ERROR: Terraform action failed for U1 at No Man's Land a"));
});

test('_get_terraform_action_options: mission gate and battle-shock', () => {
  const { mm } = mmStub();
  const units = twoUnits();
  units.BS = unit('BS', 1, [[700, 400]], { flags: { battle_shocked: true } });
  assert.deepEqual(A.terraformActionOptions(rig(mkState(units), { MissionManager: mm }).sp, 'U1'), []);
  const { sp } = rig(mkState(units, { mission_manager: TF_MM }), { MissionManager: mm });
  assert.deepEqual(A.terraformActionOptions(sp, 'BS'), []);
  assert.deepEqual(A.terraformActionOptions(sp, 'U1').map((o) => o.objective_id), ['obj_home_1']);
  throwsUnported(() => A.terraformActionOptions(rig(mkState(units, { mission_manager: TF_MM })).sp, 'U1'), 'MissionManager.get_terraformable_objectives_for_unit');
});

// ── START_ACTION (16.00-16.01) ──────────────────────────────────────────

/** An ActionsManager stub: 'hold_position' (INFANTRY) and 'mission_sabotage'; unit NE is ineligible. */
function amStub(): { am: Dict; calls: Dict[] } {
  const calls: Dict[] = [];
  const defs: Dict = { hold_position: { id: 'hold_position', name: 'Hold Position' }, mission_sabotage: { id: 'mission_sabotage', name: 'Sabotage' } };
  const am: Dict = {
    get_startable_actions: (_c: unknown, uid: string, _b: unknown, player: number, turn: number) => {
      calls.push({ fn: 'startable', uid, player, turn });
      return uid === 'NE' ? [] : Object.values(defs).map((d) => ({ id: d.id, name: d.name, description: '' }));
    },
    can_start_action: (_c: unknown, uid: string) => (uid === 'NE' ? { eligible: false, reasons: ['battle-shocked units are not eligible to start an action'] } : { eligible: true, reasons: [] }),
    start_action: (_c: unknown, uid: string, aid: string, _b: unknown, player: number, turn: number) => {
      calls.push({ fn: 'start', uid, aid, player, turn });
      if (!(aid in defs)) return { success: false, errors: [`unknown action '${aid}'`, 'second'], changes: [] };
      return {
        success: true,
        errors: [],
        changes: [
          { op: 'set', path: `units.${uid}.flags.performing_action`, value: aid },
          { op: 'set', path: `units.${uid}.flags.action_started_turn`, value: turn },
          { op: 'set', path: `units.${uid}.flags.cannot_charge`, value: true },
          { op: 'set', path: `units.${uid}.flags.cannot_shoot`, value: true },
        ],
      };
    },
    get_action: (_c: unknown, aid: string) => defs[aid] ?? {},
  };
  return { am, calls };
}

test('get_startable_11e_actions: [] once the unit has shot; otherwise ActionsManager with player and battle round', () => {
  const { am, calls } = amStub();
  const units = twoUnits();
  units.SH = unit('SH', 1, [[700, 400]], { flags: { has_shot: true } });
  const { sp } = rig(mkState(units), { ActionsManager: am });
  assert.deepEqual(A.startable11eActions(sp, 'SH'), []);
  assert.deepEqual(A.startable11eActions(sp, 'U1').map((a) => a.id), ['hold_position', 'mission_sabotage']);
  assert.deepEqual(calls, [{ fn: 'startable', uid: 'U1', player: 1, turn: 2 }]);
  // Nothing injected: the ported ActionsManager (missions/primary/actions.ts). No primary card registers
  // a mission action here, so only the generic Hold Position (16.01) is startable.
  assert.deepEqual(A.startable11eActions(rig(mkState(twoUnits())).sp, 'U1'), [{ id: 'hold_position', name: 'Hold Position', description: 'Dig in on this position. The unit gives up shooting and cannot charge this turn; the action completes at the end of your turn.' }]);
  // Without an injected one, the engine's ActionsManager (Y1's port, missions/primary/actions.ts; was
  // UnportedRuleError before it was wired): no mission card on this state -> the default Hold Position.
  const real = rig(mkState(twoUnits()));
  const startable = A.startable11eActions(real.sp, 'U1');
  assert.deepEqual(startable, getStartableActions(real.ctx, 'U1', real.state as never, 1, 2) as unknown as Dict[]);
  assert.deepEqual(startable.map((a) => a.id), ['hold_position']);
});

test('_validate_start_action: refusals, startable, ineligible reasons, not available', () => {
  const { am } = amStub();
  const units = twoUnits();
  units.SH = unit('SH', 1, [[700, 400]], { flags: { has_shot: true } });
  units.NE = unit('NE', 1, [[800, 400]], { flags: { battle_shocked: true } });
  const { sp } = rig(mkState(units), { ActionsManager: am });
  assert.deepEqual(A.validateStartAction(sp, { type: 'START_ACTION', actor_unit_id: 'U1' }), { valid: false, errors: ['Missing actor_unit_id or action_id'] });
  assert.deepEqual(A.validateStartAction(sp, { type: 'START_ACTION', payload: { action_id: 'hold_position' } }), { valid: false, errors: ['Missing actor_unit_id or action_id'] });
  assert.deepEqual(A.validateStartAction(sp, { type: 'START_ACTION', actor_unit_id: 'E1', payload: { action_id: 'hold_position' } }), { valid: false, errors: ['Unit does not belong to active player'] });
  assert.deepEqual(A.validateStartAction(sp, { type: 'START_ACTION', actor_unit_id: 'SH', payload: { action_id: 'hold_position' } }), { valid: false, errors: ['Unit has already shot or acted this phase'] });
  assert.deepEqual(A.validateStartAction(sp, { type: 'START_ACTION', actor_unit_id: 'U1', payload: { action_id: 'hold_position' } }), { valid: true, errors: [] });
  assert.deepEqual(A.validateStartAction(sp, { type: 'START_ACTION', actor_unit_id: 'NE', payload: { action_id: 'hold_position' } }), { valid: false, errors: ['battle-shocked units are not eligible to start an action'] });
  assert.deepEqual(A.validateStartAction(sp, { type: 'START_ACTION', actor_unit_id: 'U1', payload: { action_id: 'dig' } }), { valid: false, errors: ["Action 'dig' is not available to this unit"] });
});

test('_process_start_action: gives up shooting (16.01), mission_ actions notify MissionManager, failure message', () => {
  const { am, calls } = amStub();
  const { mm, calls: mmCalls } = mmStub();
  const units = twoUnits();
  units.U1.attachment_data = { attached_characters: ['C1'] };
  units.C1 = unit('C1', 1, [[415, 430]], { attached_to: 'U1' });
  const { sp, logs } = rig(mkState(units), { ActionsManager: am, MissionManager: mm });
  sp.L.active_shooter_id = 'U1';
  const r = A.processStartAction(sp, { type: 'START_ACTION', actor_unit_id: 'U1', payload: { action_id: 'mission_sabotage' } });
  assert.equal(r.success, true);
  assert.deepEqual(r.changes, [
    { op: 'set', path: 'units.U1.flags.performing_action', value: 'mission_sabotage' },
    { op: 'set', path: 'units.U1.flags.action_started_turn', value: 2 },
    { op: 'set', path: 'units.U1.flags.cannot_charge', value: true },
    { op: 'set', path: 'units.U1.flags.cannot_shoot', value: true },
    { op: 'set', path: 'units.U1.flags.has_shot', value: true },
    // 19.01 mirror: performing_action / action_started_turn stay on the acting unit only.
    { op: 'set', path: 'units.C1.flags.cannot_charge', value: true },
    { op: 'set', path: 'units.C1.flags.cannot_shoot', value: true },
    { op: 'set', path: 'units.C1.flags.has_shot', value: true },
  ]);
  assert.deepEqual(sp.L.units_that_shot, ['U1', 'C1']);
  assert.equal(sp.L.active_shooter_id, '');
  assert.deepEqual(calls.filter((c) => c.fn === 'start'), [{ fn: 'start', uid: 'U1', aid: 'mission_sabotage', player: 1, turn: 2 }]);
  assert.deepEqual(mmCalls, [{ fn: 'mission_started', aid: 'mission_sabotage', uid: 'U1', p: 1 }]);
  assert.ok(logs.includes("[8][INFO] U1 started action 'Sabotage' (16.01: gives up shooting, cannot charge; completes end of turn)"));

  // A generic action does not notify MissionManager (the default port would throw if it did).
  const g = rig(mkState(twoUnits()), { ActionsManager: amStub().am });
  assert.equal(A.processStartAction(g.sp, { type: 'START_ACTION', actor_unit_id: 'U1', payload: { action_id: 'hold_position' } }).success, true);
  // Without an injected MissionManager a mission_ action reaches the ported 11e hook
  // (MissionManager.on_mission_action_started_11e): no primary_state_11e for P1 here, so it returns.
  const h = rig(mkState(twoUnits()), { ActionsManager: amStub().am });
  assert.equal(A.processStartAction(h.sp, { type: 'START_ACTION', actor_unit_id: 'U1', payload: { action_id: 'mission_sabotage' } }).success, true);
  assert.equal(h.tx.allChanges().filter((c) => c.path.startsWith('mission_manager')).length, 0);

  const f = A.processStartAction(rig(mkState(twoUnits()), { ActionsManager: am }).sp, { type: 'START_ACTION', actor_unit_id: 'U1', payload: { action_id: 'dig' } });
  assert.deepEqual({ success: f.success, error: f.error }, { success: false, error: "Cannot start action: unknown action 'dig', second" });
  // Nothing injected: the ported ActionsManager.start_action (16.01 flags), then the phase gives up shooting.
  const d = A.processStartAction(rig(mkState(twoUnits())).sp, { type: 'START_ACTION', actor_unit_id: 'U1', payload: { action_id: 'hold_position' } });
  assert.equal(d.success, true);
  assert.deepEqual(d.changes, [
    { op: 'set', path: 'units.U1.flags.performing_action', value: 'hold_position' },
    { op: 'set', path: 'units.U1.flags.action_started_turn', value: 2 },
    { op: 'set', path: 'units.U1.flags.cannot_charge', value: true },
    { op: 'set', path: 'units.U1.flags.cannot_shoot', value: true },
    { op: 'set', path: 'units.U1.flags.has_shot', value: true },
  ]);
  // The engine's ActionsManager (was UnportedRuleError): Hold Position starts, the unit gives up shooting (16.01).
  const hp = A.processStartAction(rig(mkState(twoUnits())).sp, { type: 'START_ACTION', actor_unit_id: 'U1', payload: { action_id: 'hold_position' } });
  assert.equal(hp.success, true, String(hp.error ?? ''));
  assert.ok((hp.changes as Dict[]).some((c) => c.path === 'units.U1.flags.performing_action' && c.value === 'hold_position'), JSON.stringify(hp.changes));
  assert.ok((hp.changes as Dict[]).some((c) => c.path === 'units.U1.flags.has_shot' && c.value === true));
});

test('_process_start_action: CONSERVAI (CustodesKatah) keeps the unit eligible to shoot', () => {
  const { am } = amStub();
  const cus = new CodexHooks();
  cus.register('conservai_active', (_env, u) => u.id === 'U1', 'CustodesKatah.conservai_active');
  const { sp, logs } = rig(mkState(twoUnits()), { ActionsManager: am }, cus);
  sp.L.active_shooter_id = 'U1';
  const r = A.processStartAction(sp, { type: 'START_ACTION', actor_unit_id: 'U1', payload: { action_id: 'hold_position' } });
  assert.equal(r.success, true);
  assert.equal((r.changes ?? []).some((c) => (c as Dict).path === 'units.U1.flags.has_shot'), false);
  assert.deepEqual(sp.L.units_that_shot, []);
  assert.equal(sp.L.active_shooter_id, 'U1');
  assert.ok(logs.includes("[8][INFO] U1 started action 'Hold Position' (CONSERVAI: the unit can still shoot this phase; cannot charge; completes end of turn)"));
});

// ── _get_secondary_action_options ────────────────────────────────────────

function withMissions(state: Dict, ids: string[], activeActions: Dict[] = []): Dict {
  const names: Dict = { establish_locus: 'Establish Locus', deploy_teleport_homer: 'Deploy Teleport Homer', cleanse: 'Cleanse', plunder: 'Plunder' };
  state.secondary_missions = {
    player_state: { '1': { active: ids.map((id) => ({ id, name: names[id] ?? id, requires_action: true, action: { name: names[id] ?? id, phase: 'shooting' } })) } },
    active_actions: { '1': activeActions, '2': [] },
  };
  return state;
}

test('_get_secondary_action_options: no action missions -> []', () => {
  const { sp, logs } = rig(mkState(twoUnits()));
  assert.deepEqual(A.secondaryActionOptions(sp, 'U1'), []);
  assert.ok(logs.includes('ShootingPhase: _get_secondary_action_options - no action missions for player 1'));
  const s2 = rig(withMissions(mkState(twoUnits()), ['establish_locus']));
  assert.deepEqual(A.secondaryActionOptions(s2.sp, 'NOPE'), []);
  assert.ok(s2.logs.includes('ShootingPhase: _get_secondary_action_options - unit NOPE is empty'));
});

test('_get_secondary_action_options: Establish Locus (opponent zone 5 VP / centre 3 VP / neither) and Deploy Teleport Homer', () => {
  const units = twoUnits();
  units.OPP = unit('OPP', 1, [[400, 2200], [430, 2200]]);
  units.MID = unit('MID', 1, [[880, 1300]]);
  const { sp } = rig(withMissions(mkState(units), ['establish_locus', 'deploy_teleport_homer']));
  assert.deepEqual(A.secondaryActionOptions(sp, 'OPP'), [
    { action_name: 'Establish Locus', location: 'opponent_zone', description: 'Establish Locus in opponent zone (5 VP)', mission_id: 'establish_locus', vp_value: 5 },
    { action_name: 'Deploy Teleport Homer', location: 'opponent_zone', description: 'Deploy Homer in opponent zone (5 VP)', mission_id: 'deploy_teleport_homer', vp_value: 5 },
  ]);
  assert.deepEqual(A.secondaryActionOptions(sp, 'MID'), [
    { action_name: 'Establish Locus', location: 'center', description: 'Establish Locus near center (3 VP)', mission_id: 'establish_locus', vp_value: 3 },
    { action_name: 'Deploy Teleport Homer', location: 'other', description: 'Deploy Teleport Homer (3 VP)', mission_id: 'deploy_teleport_homer', vp_value: 3 },
  ]);
  assert.deepEqual(A.secondaryActionOptions(sp, 'U1').map((o) => o.location), ['other']);
});

test('_get_secondary_action_options: Cleanse skips home and already-cleansed objectives, one per unit', () => {
  const units = twoUnits();
  units.U1 = unit('U1', 1, [[880, 1200]]);
  const objectives = [
    { id: 'obj_zero', position: { x: 0, y: 0 }, zone: 'no_mans_land' },
    { id: 'obj_home_1', position: { x: 880, y: 1200 }, zone: 'player1' },
    { id: 'obj_nml_a', position: { x: 880, y: 1210 }, zone: 'no_mans_land' },
    { id: 'obj_center', position: { x: 880, y: 1220 }, zone: 'no_mans_land' },
    { id: 'obj_nml_b', position: { x: 885, y: 1220 }, zone: 'no_mans_land' },
  ];
  const st = withMissions(mkState(units), ['cleanse'], [{ action_name: 'Cleanse', completed: true, objective_id: 'obj_nml_a' }]);
  st.board.objectives = objectives;
  const { sp, logs } = rig(st);
  assert.deepEqual(A.secondaryActionOptions(sp, 'U1'), [
    { action_name: 'Cleanse', location: 'objective', description: 'Cleanse Centre (2-5 VP)', mission_id: 'cleanse', vp_value: 2, objective_id: 'obj_center' },
  ]);
  assert.ok(logs.includes('ShootingPhase: Cleanse check - 5 objectives, control_radius=151.5px, unit=U1'));
  assert.ok(logs.includes('ShootingPhase: Cleanse - skipping objective with zero position'));
  assert.ok(logs.includes('ShootingPhase: Cleanse - obj_home_1 is a home objective (11e: non-home only)'));
  assert.ok(logs.includes('ShootingPhase: Cleanse - obj_nml_a already cleansed this turn'));
  // Out of range of everything.
  units.FAR = unit('FAR', 1, [[100, 100]]);
  assert.deepEqual(A.secondaryActionOptions(sp, 'FAR'), []);
  assert.ok(logs.includes('ShootingPhase: Cleanse - no objective in range for unit FAR'));
});

test('_get_secondary_action_options: Plunder (terrain outside own territory, once per turn)', () => {
  const units = twoUnits();
  units.IN = unit('IN', 1, [[500, 1600]]);
  units.HOME = unit('HOME', 1, [[500, 300]]);
  const terrain = [
    { id: 'ruin_far', type: 'ruins', polygon: [{ x: 400, y: 1500 }, { x: 600, y: 1500 }, { x: 600, y: 1700 }, { x: 400, y: 1700 }] },
    { id: 'ruin_home', type: 'ruins', polygon: [{ x: 400, y: 200 }, { x: 600, y: 200 }, { x: 600, y: 400 }, { x: 400, y: 400 }] },
  ];
  const st = withMissions(mkState(units), ['plunder']);
  st.board.terrain_features = terrain;
  const { sp, logs } = rig(st);
  assert.deepEqual(A.secondaryActionOptions(sp, 'IN'), [
    { action_name: 'Plunder', location: 'terrain', description: 'Plunder Ruin Far (5 VP)', mission_id: 'plunder', vp_value: 5, terrain_id: 'ruin_far' },
  ]);
  assert.deepEqual(A.secondaryActionOptions(sp, 'HOME'), []);
  assert.ok(logs.includes('ShootingPhase: Plunder - HOME is not within an eligible terrain area'));
  const done = withMissions(mkState(units), ['plunder'], [{ action_name: 'Plunder', completed: true }]);
  done.board.terrain_features = terrain;
  const d = rig(done);
  assert.deepEqual(A.secondaryActionOptions(d.sp, 'IN'), []);
  assert.ok(d.logs.includes('ShootingPhase: Plunder - already performed this turn (once per turn)'));
});

test('Plunder on a board with its own territories: an area any part of which is in yours cannot be plundered', () => {
  const units = twoUnits();
  units.OUT = unit('OUT', 1, [[1600, 500]]);
  units.ASTRIDE = unit('ASTRIDE', 1, [[1010, 1100]]);
  const st = withMissions(mkState(units), ['plunder']);
  // territories split corner to corner: (1600, 500) is in the opponent's, though it is in the top half
  st.board.territories = [{ player: 1, poly: [{ x: 0, y: 0 }, { x: 1760, y: 0 }, { x: 0, y: 2400 }] }, { player: 2, poly: [{ x: 1760, y: 0 }, { x: 1760, y: 2400 }, { x: 0, y: 2400 }] }];
  const box = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  st.board.terrain_features = [{ id: 'far', piece_class: 'area', type: 'ruins', polygon: box(1500, 400, 1700, 600) }, { id: 'astride', piece_class: 'area', type: 'ruins', polygon: box(800, 1000, 1100, 1200) }];
  const { sp } = rig(st);
  assert.equal(sp.plunderTerrainForUnit('OUT', 1).id, 'far');
  assert.deepEqual(sp.plunderTerrainForUnit('ASTRIDE', 1), {});
});

test('Plunder reads the outline in each form a state holds it: a new game\'s packed array, its plain copy, and points', () => {
  // A new web game's room held the packed form, the AI's copy the points: the AI was offered an action the room refused.
  const pts = [[400, 1500], [600, 1500], [600, 1700], [400, 1700]];
  const packed = new GodotPackedVector2Array(pts.map(([x, y]) => new GodotVector2(x, y)));
  for (const polygon of [packed, { data: pts.map(([x, y]) => ({ x, y })) }, pts.map(([x, y]) => ({ x, y }))]) {
    const units = twoUnits();
    units.IN = unit('IN', 1, [[500, 1600]]);
    const st = withMissions(mkState(units), ['plunder']);
    st.board.terrain_features = [{ id: 'ruin_far', type: 'ruins', polygon }];
    const { sp } = rig(st);
    assert.equal(sp.plunderTerrainForUnit('IN', 1).id, 'ruin_far');
  }
});

test('_get_plunder_terrain_for_unit: a model on the edge two areas share is in the first listed (Geometry2D.is_point_in_polygon: on-edge is inside)', () => {
  // g08 (replay-extra) SHOOTING#4: Allarus at y=760, on the edge area-medium-27 (listed first, y 600..760)
  // shares with area-short-line-33 (y 760..1000). Godot plunders area-medium-27; a plain even-odd test
  // leaves the bottom edge out and picked area-short-line-33.
  const units = twoUnits();
  units.EDGE = unit('EDGE', 1, [[500, 1600]]);
  const st = withMissions(mkState(units), ['plunder']);
  st.board.terrain_features = [
    { id: 'upper', type: 'ruins', polygon: [{ x: 600, y: 1600 }, { x: 400, y: 1600 }, { x: 400, y: 1500 }, { x: 600, y: 1500 }] },
    { id: 'lower', type: 'ruins', polygon: [{ x: 450, y: 1600 }, { x: 450, y: 1800 }, { x: 400, y: 1800 }, { x: 400, y: 1600 }] },
  ];
  const { sp } = rig(st);
  assert.equal(sp.plunderTerrainForUnit('EDGE', 1).id, 'upper');
});

// ── unit_has_shooting_phase_activity ─────────────────────────────────────

test('unit_has_shooting_phase_activity: gate, no target, mission action', () => {
  const units = twoUnits();
  units.SH = unit('SH', 1, [[700, 400]], { flags: { has_shot: true } });
  units.MID = unit('MID', 1, [[880, 1300]]);
  // No weapons anywhere -> no eligible target; no action missions.
  const plain = rig(mkState(units));
  assert.equal(A.unitHasShootingPhaseActivity(plain.sp, 'NOPE'), false);
  assert.equal(A.unitHasShootingPhaseActivity(plain.sp, 'SH'), false);
  assert.equal(A.unitHasShootingPhaseActivity(plain.sp, 'MID'), false);
  // Establish Locus near the centre gives MID something to do.
  const withLocus = rig(withMissions(mkState(units), ['establish_locus']));
  assert.equal(A.unitHasShootingPhaseActivity(withLocus.sp, 'MID'), true);
  assert.equal(A.unitHasShootingPhaseActivity(withLocus.sp, 'U1'), false);
});
