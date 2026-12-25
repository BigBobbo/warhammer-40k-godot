// The Charge phase (checklist 2.14) through the real pipeline, with the asserts
// of the Godot tests named in the 2.14 row ported (11th edition only, plan
// §10.1; the 10e branches and the AI / UI / ChargeController parts are listed
// as not ported where they occur):
//   40k/tests/test_charge_target_within_roll_11e.gd
//   40k/tests/test_charge_multitarget_reachability.gd (11e parts)
//   40k/tests/test_iss049_charge_11e.gd (phase-level: the ChargeMove11e
//     template asserts are in movement-fight-gut-ports.test.ts, item 2.7)
//   40k/tests/test_t004_heroic_intervention_arch.gd (charge-phase parts)
//   40k/tests/unit/test_heroic_intervention.gd (11e parts)
//   40k/tests/unit/test_tank_shock.gd (11e parts; Godot's verdicts at 11e,
//     GODOT DEFECT D-STRAT-2 included)
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/engine/context.ts';
import type { EngineContext } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import type { Action, State } from '../src/core/registry.ts';
import { dispatch, startPhase } from '../src/core/pipeline.ts';
import { GodotRng } from '../src/rng/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { engineDataTables } from '../src/replay/engine-data.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { selectableDistanceCeiling, CHARGE_WITHIN_TOLERANCE_INCHES, chargeTargetsWithin } from '../src/rules/movetypes/charge-move.ts';
import { MOVEMENT_CAP_EPSILON, chargeTargetsWithin12, chargeTargetIneligibilityReason, chargeUnitModels, minDistanceToTarget } from '../src/rules/charge.ts';
import { distIn } from '../src/rules/movetypes/common.ts';
import {
  CHARGE_ACTIONS,
  CHARGE_PHASE_HANDLER,
  chargeAvailableActions,
  chargeEnv,
  chargeFailureTooltip,
  chargeLocal,
  eligibleTargetsForUnit,
  isChargeRollSufficient,
  perTargetChargeRequirements,
} from '../src/phases/charge/index.ts';
import { CHARGE_DEFAULT } from '../src/phases/state.generated.ts';
import { heroicInterventionEligibleUnits11e, isHeroicInterventionAvailable, executeTankShock, isTankShockAvailable, tankShockEligibleTargets } from '../src/stratagems/core/charge-fight.ts';
import { useStratagem } from '../src/stratagems/use.ts';
import { canUseStratagem } from '../src/stratagems/validate.ts';
import { getStratagem } from '../src/stratagems/registry.ts';
import { Tx } from '../src/core/tx.ts';
import { godotDefectsWithout } from '../src/engine/defects.ts';
import { add, mulS, vec } from '../src/compat/f32.ts';

type Dict = { [key: string]: any };
const PX = 40.0;
const R32 = ((32.0 / 25.4) * 40.0) / 2.0;
/** Centre gap (px) for two 32mm bases whose edges are `edge` inches apart. */
const gapPx = (edge: number): number => edge * PX + 2.0 * R32;

// RNGService.new(seed).roll_d6(2) totals -> the first seed producing each.
const SEED_BY_TOTAL: { [total: number]: number } = {};
for (let s = 0; s < 200; s++) {
  const d = new GodotRng(s).rollD6(2);
  const t = d[0] + d[1];
  if (!(t in SEED_BY_TOTAL)) SEED_BY_TOTAL[t] = s;
}

function makeCtx(): EngineContext {
  const ctx = createContext({ registry: new PhaseRegistry([CHARGE_PHASE_HANDLER]), data: engineDataTables(), seeds: new SeedSource(), codex: new CodexHooks() });
  ctx.stratagemRules = liveStratagemRules(ctx);
  return ctx;
}

function model(id: string, x: number, y: number, wounds = 1): Dict {
  return { id, alive: true, current_wounds: wounds, wounds, base_mm: 32, base_type: 'circular', position: { x, y } };
}

function unit(id: string, owner: number, positions: Array<[number, number]>, keywords: string[] = ['INFANTRY'], wounds = 1): Dict {
  return {
    id,
    squad_id: id,
    owner,
    status: UnitStatus.DEPLOYED,
    flags: {},
    attached_to: null,
    attachment_data: { attached_characters: [] },
    meta: { name: id, keywords, stats: { move: 6, toughness: 4, save: 4, wounds } },
    models: positions.map(([x, y], i) => model(`m${i + 1}`, x, y, wounds)),
    embarked_in: null,
  };
}

function stateWith(units: Dict, cp = 0, active = 2): State {
  return {
    meta: { phase: Phase.CHARGE, active_player: active, battle_round: 2, turn_number: 2, game_id: 'charge_test' },
    units,
    players: { '1': { cp, vp: 0 }, '2': { cp, vp: 0 } },
    // One objective far from the action (MissionManager.check_all_objectives needs a board with objectives).
    board: { terrain: [], objectives: [{ id: 'obj_far', position: { x: 3000, y: 3000 }, radius_mm: 40 }] },
    phase_log: [],
  };
}

/** A fresh Charge phase entered on `state` (ChargePhase._on_phase_enter). */
function enter(units: Dict, cp = 0, active = 2): { ctx: EngineContext; state: State } {
  const ctx = makeCtx();
  const state = stateWith(units, cp, active);
  const r = startPhase(ctx, state);
  assert.ok(r.success);
  return { ctx, state };
}

function act(ctx: EngineContext, state: State, action: Action): Dict {
  const r = dispatch(ctx, state, action);
  return { ...(r.result ?? {}), success: r.success, error: r.error, errors: r.errors, events: r.events };
}

const ORIGIN: [number, number] = [700.0, 1200.0];
const pair = (edge: number): Dict => ({ U_CHG: unit('U_CHG', 2, [ORIGIN]), U_TGT: unit('U_TGT', 1, [[ORIGIN[0] + gapPx(edge), ORIGIN[1]]]) });
const edgeIn = (state: State, a: string, b: string): number => distIn(state.units[a].models[0], state.units[b].models[0]);

function declareAndRoll(ctx: EngineContext, state: State, targets: string[], total: number, unitId = 'U_CHG'): { declare: Dict; roll: Dict } {
  const declare = act(ctx, state, { type: 'DECLARE_CHARGE', actor_unit_id: unitId, payload: { target_unit_ids: targets } });
  const roll = declare.success ? act(ctx, state, { type: 'CHARGE_ROLL', actor_unit_id: unitId, payload: { rng_seed: SEED_BY_TOTAL[total] } }) : {};
  return { declare, roll };
}

const pendingOf = (state: State, id = 'U_CHG'): Dict => chargeLocal(state).pending_charges[id] ?? {};

test('seeds exist for every 2D6 total 2..12', () => {
  assert.equal(Object.keys(SEED_BY_TOTAL).length, 11);
});

// ───────────────────────────── test_charge_target_within_roll_11e ──

test('within_roll: ceiling = min(12, roll); 0.02" tolerance', () => {
  assert.equal(selectableDistanceCeiling(7.0), 7.0, 'ER does not extend it');
  assert.equal(selectableDistanceCeiling(2.0), 2.0);
  assert.equal(selectableDistanceCeiling(12.0), 12.0);
  assert.equal(selectableDistanceCeiling(14.0), 12.0, '12" cap');
  assert.equal(CHARGE_WITHIN_TOLERANCE_INCHES, 0.02);
  assert.equal(MOVEMENT_CAP_EPSILON, CHARGE_WITHIN_TOLERANCE_INCHES, 'the same as ChargePhase.MOVEMENT_CAP_EPSILON');
});

test('within_roll: roll 7 at the boundary (DECLARE{[]} -> CHARGE_ROLL)', () => {
  for (const e of [6.9, 7.0, 7.01, 7.03, 7.1, 8.9]) {
    const { ctx, state } = enter(pair(e));
    assert.ok(Math.abs(edgeIn(state, 'U_CHG', 'U_TGT') - e) < 0.005, `fixture ${e}`);
    const res = declareAndRoll(ctx, state, [], 7);
    assert.ok(res.declare.success && res.roll.success, `${e}: declare + roll accepted ${JSON.stringify(res.roll.error ?? res.declare.error)}`);
    assert.equal(res.roll.dice[0].total, 7, `${e}: seeded roll is 7`);
    if (e <= 7.01) {
      assert.equal(res.roll.charge_failed, false, `${e}: within the roll -> continues`);
      assert.deepEqual(pendingOf(state).selectable_targets, ['U_TGT'], `${e}: selectable`);
      assert.deepEqual(res.roll.selectable_targets, ['U_TGT'], `${e}: result carries selectable_targets`);
    } else {
      assert.equal(res.roll.charge_failed, true, `${e}: beyond the roll -> fails`);
      assert.ok(!(`U_CHG` in chargeLocal(state).pending_charges), `${e}: no pending charge left`);
      const attempts = chargeLocal(state).failed_charge_attempts as Dict[];
      assert.ok(attempts.length === 1 && attempts[0].primary_category === 'INSUFFICIENT_ROLL', `${e}: INSUFFICIENT_ROLL recorded`);
      const det = String(attempts[0].errors[0]);
      assert.ok(det.includes(`${e.toFixed(1)}"`) && !det.includes('inf'), `${e}: reports the nearest enemy distance: ${det}`);
    }
  }
});

test('within_roll: roll 7 vs a target exactly 7.0" away engages', () => {
  const { ctx, state } = enter(pair(7.0));
  declareAndRoll(ctx, state, [], 7);
  assert.ok('U_CHG' in chargeLocal(state).pending_charges, 'roll leaves a pending charge');
  const end = [ORIGIN[0] + 6.95 * PX, ORIGIN[1]];
  const mv = act(ctx, state, { type: 'APPLY_CHARGE_MOVE', actor_unit_id: 'U_CHG', payload: { target_unit_ids: ['U_TGT'], per_model_paths: { m1: [ORIGIN, end] }, per_model_rotations: {} } });
  assert.ok(mv.success, JSON.stringify(mv.errors ?? mv.error));
  assert.ok(Math.abs(edgeIn(state, 'U_CHG', 'U_TGT') - 0.05) < 0.01, 'charger ends 0.05" from the target');
  assert.equal(state.units.U_CHG.flags.charged_this_turn, true);
  // iss049: chargers gain Fights First; the target "has been charged".
  assert.equal(state.units.U_CHG.flags.fights_first, true);
  assert.equal(state.units.U_TGT.flags.has_been_charged, true);
  // MissionManager.call_deferred(check_all_objectives): pending until the next action.
  assert.equal(chargeLocal(state)._deferred_objective_check, true);
  const done = act(ctx, state, { type: 'COMPLETE_UNIT_CHARGE', actor_unit_id: 'U_CHG' });
  assert.ok(done.success);
  assert.equal(chargeLocal(state)._deferred_objective_check, false);
  assert.deepEqual(chargeLocal(state).completed_charges, ['U_CHG']);
});

test('within_roll: pre-declared target 7.1" away on a 7 is dropped; failure names the roll', () => {
  const { ctx, state } = enter(pair(7.1));
  const { roll } = declareAndRoll(ctx, state, ['U_TGT'], 7);
  assert.equal(roll.charge_failed, true);
  const det = String((chargeLocal(state).failed_charge_attempts[0] as Dict).errors[0]);
  assert.ok(det.includes('Rolled 7"') && det.includes('7.1"'), det);
  assert.ok(det.includes('within the charge roll') && det.includes('11.04'), det);
  assert.ok(!det.includes('close to within'), det);
  const tip = chargeFailureTooltip('INSUFFICIENT_ROLL');
  assert.ok(tip.includes('within 12" AND within the charge roll') && tip.includes('never succeeds'), tip);
});

test('within_roll: a roll of 2 never succeeds (target 2.5" away)', () => {
  const { ctx, state } = enter(pair(2.5));
  const { roll } = declareAndRoll(ctx, state, [], 2);
  assert.equal(roll.dice[0].total, 2);
  assert.equal(roll.charge_failed, true);
  assert.ok(!('U_CHG' in chargeLocal(state).pending_charges));
});

test('within_roll: the old Deffkopta case — 9 vs 9.6" fails, 9 vs 9.0" succeeds', () => {
  let { ctx, state } = enter(pair(9.6));
  assert.equal(declareAndRoll(ctx, state, ['U_TGT'], 9).roll.charge_failed, true);
  ({ ctx, state } = enter(pair(9.0)));
  assert.equal(declareAndRoll(ctx, state, ['U_TGT'], 9).roll.charge_failed, false);
  assert.deepEqual(pendingOf(state).targets, ['U_TGT']);
});

function leaderFrontUnits(): Dict {
  const tgt: [number, number] = [1500.0, 1200.0];
  const ldr: [number, number] = [tgt[0] - gapPx(6.5), tgt[1]];
  const bg: [number, number] = [ldr[0] - gapPx(1.5), ldr[1]];
  const u: Dict = { U_CHG: unit('U_CHG', 2, [bg]), U_LDR: unit('U_LDR', 2, [ldr], ['INFANTRY', 'CHARACTER']), U_TGT: unit('U_TGT', 1, [tgt]) };
  u.U_CHG.attachment_data = { attached_characters: ['U_LDR'] };
  u.U_LDR.attached_to = 'U_CHG';
  return u;
}

const posOf = (state: State, id: string): [number, number] => [state.units[id].models[0].position.x, state.units[id].models[0].position.y];

test('within_roll: attached CHARACTER in front — within-12" / within-roll measure from him (19.01)', () => {
  const { ctx, state } = enter(leaderFrontUnits());
  assert.ok(Math.abs(edgeIn(state, 'U_LDR', 'U_TGT') - 6.5) < 0.005);
  assert.ok(Math.abs(edgeIn(state, 'U_CHG', 'U_TGT') - 9.26) < 0.01);
  assert.deepEqual(chargeTargetsWithin('U_CHG', state, selectableDistanceCeiling(7.0)), ['U_TGT'], 'template sees the target through the leader');
  const { roll } = declareAndRoll(ctx, state, [], 7);
  assert.equal(roll.charge_failed, false);
  assert.deepEqual(pendingOf(state).selectable_targets, ['U_TGT']);
  assert.ok(Math.abs(Number(roll.dice[0].min_distance) - 6.5) < 0.01, 'min_distance measured from the leader');
  const l0 = posOf(state, 'U_LDR');
  const b0 = posOf(state, 'U_CHG');
  const mv = act(ctx, state, {
    type: 'APPLY_CHARGE_MOVE',
    actor_unit_id: 'U_CHG',
    payload: { target_unit_ids: ['U_TGT'], per_model_rotations: {}, per_model_paths: { m1: [b0, [b0[0] + 6.45 * PX, b0[1]]], 'U_LDR:m1': [l0, [l0[0] + 6.45 * PX, l0[1]]] } },
  });
  assert.ok(mv.success, JSON.stringify(mv.errors ?? mv.error));
  assert.ok(Math.abs(edgeIn(state, 'U_LDR', 'U_TGT') - 0.05) < 0.01, 'leader ends engaged');
  // The attached character gets the charge flags (dragged manually: no auto-ride).
  assert.equal(state.units.U_LDR.flags.charged_this_turn, true);
  assert.equal(state.units.U_LDR.flags.fights_first, true);
});

test('within_roll: attached leader, target declared before the roll (the UI path)', () => {
  let { ctx, state } = enter(leaderFrontUnits());
  const res = declareAndRoll(ctx, state, ['U_TGT'], 7);
  assert.ok(res.declare.success);
  assert.equal(res.roll.charge_failed, false, 'the leader can end engaged');
  assert.deepEqual(pendingOf(state).targets, ['U_TGT']);
  assert.deepEqual(chargeLocal(state).failed_charge_attempts, []);
  const env = chargeEnv(ctx, state);
  assert.ok(isChargeRollSufficient(env, 'U_CHG', 7, ['U_TGT']));
  const per = perTargetChargeRequirements(env, 'U_CHG', ['U_TGT'], 7.0).U_TGT;
  assert.ok(per.reachable && Math.abs(per.cost - 4.5) < 0.01, JSON.stringify(per));
  const l0 = posOf(state, 'U_LDR');
  const b0 = posOf(state, 'U_CHG');
  const mv = act(ctx, state, {
    type: 'APPLY_CHARGE_MOVE',
    actor_unit_id: 'U_CHG',
    payload: { target_unit_ids: ['U_TGT'], per_model_rotations: {}, per_model_paths: { m1: [b0, [b0[0] + 6.45 * PX, b0[1]]], 'U_LDR:m1': [l0, [l0[0] + 6.45 * PX, l0[1]]] } },
  });
  assert.ok(mv.success, JSON.stringify(mv.errors ?? mv.error));
  ({ ctx, state } = enter(leaderFrontUnits()));
  const r6 = declareAndRoll(ctx, state, ['U_TGT'], 6).roll;
  assert.equal(r6.charge_failed, true);
  const det = String((chargeLocal(state).failed_charge_attempts[0] as Dict).errors[0]);
  assert.ok(det.includes('Rolled 6" but the nearest charge target is 6.5" away') && !det.includes('terrain'), det);
});

test('within_roll: attached leader 10", bodyguard 12.5" — every pre-roll 12" check counts the leader', () => {
  const far: [number, number] = [1500.0, 600.0];
  const l2: [number, number] = [far[0] - gapPx(10.0), far[1]];
  const b2: [number, number] = [l2[0] - gapPx(1.24), l2[1]];
  const u: Dict = { U_CHG: unit('U_CHG', 2, [b2]), U_LDR: unit('U_LDR', 2, [l2], ['INFANTRY', 'CHARACTER']), U_TGT: unit('U_TGT', 1, [far]) };
  u.U_CHG.attachment_data = { attached_characters: ['U_LDR'] };
  u.U_LDR.attached_to = 'U_CHG';
  const { ctx, state } = enter(u);
  assert.ok(edgeIn(state, 'U_CHG', 'U_TGT') > 12.0 && Math.abs(edgeIn(state, 'U_LDR', 'U_TGT') - 10.0) < 0.005);
  const ui = chargeTargetsWithin12('U_CHG', state);
  assert.deepEqual(Object.keys(ui), ['U_TGT']);
  assert.ok(Math.abs(ui.U_TGT.distance - 10.0) < 0.01);
  assert.equal(chargeTargetIneligibilityReason('U_CHG', 'U_TGT', state), '');
  assert.equal(chargeUnitModels('U_CHG', state).length, 2);
  assert.ok(minDistanceToTarget('U_CHG', 'U_TGT', state) > 12.0, 'the shared shooting helper stays bodyguard-only');
  const el = eligibleTargetsForUnit(chargeEnv(ctx, state), 'U_CHG', 2);
  assert.ok('U_TGT' in el && Math.abs(el.U_TGT.distance - 10.0) < 0.01, JSON.stringify(el));
  const d = act(ctx, state, { type: 'DECLARE_CHARGE', actor_unit_id: 'U_CHG', payload: { target_unit_ids: ['U_TGT'] } });
  assert.ok(d.success, JSON.stringify(d.errors));
});

test('within_roll: a target at an exact whole inch (measured a hair over) is accepted on that roll', () => {
  // ORIGIN + Vector2(cos(0.3), sin(0.3)) * gap in Godot's float32 Vector2 maths.
  const v = add(vec(ORIGIN[0], ORIGIN[1]), mulS(vec(Math.cos(0.3), Math.sin(0.3)), gapPx(7.0)));
  const tgt: [number, number] = [v.x, v.y];
  const { ctx, state } = enter({ U_CHG: unit('U_CHG', 2, [ORIGIN]), U_TGT: unit('U_TGT', 1, [tgt]) });
  const d = edgeIn(state, 'U_CHG', 'U_TGT');
  assert.ok(d > 7.0 && d < 7.001, `fixture ${d}`);
  assert.equal(declareAndRoll(ctx, state, ['U_TGT'], 7).roll.charge_failed, false);
  // Not ported: the ChargeController / ChargeTrajectoryPreview 'Min roll' and the AI odds (UI, Phase 5; AI, Phase 4).
});

function hiPhase(units: Dict): { ctx: EngineContext; state: State } {
  const { ctx, state } = enter(units, 3, 2);
  state.phase_state.charge.awaiting_heroic_intervention = true;
  state.phase_state.charge.heroic_intervention_player = 1;
  return { ctx, state };
}
const useHi = (ctx: EngineContext, state: State, unitId: string, mode: string, total: number): Dict =>
  act(ctx, state, { type: 'USE_HEROIC_INTERVENTION', unit_id: unitId, player: 1, mode, payload: { rng_seed: SEED_BY_TOTAL[total] } });

test('within_roll: 15.11 Heroic Intervention targets must be within the roll', () => {
  const hi: [number, number] = [700.0, 600.0];
  const en: [number, number] = [hi[0] + gapPx(2.5), hi[1]];
  const mk = (): Dict => {
    const u: Dict = { U_HI: unit('U_HI', 1, [hi]), U_EN: unit('U_EN', 2, [en]) };
    u.U_EN.flags.charged_this_turn = true;
    return u;
  };
  let { ctx, state } = hiPhase(mk());
  assert.equal(useHi(ctx, state, 'U_HI', 'into_the_fray', 2).heroic_intervention_failed, true, 'Into the Fray 2 vs 2.5" fails');
  ({ ctx, state } = hiPhase(mk()));
  assert.equal(useHi(ctx, state, 'U_HI', 'into_the_fray', 3).heroic_intervention_roll_success, true, 'Into the Fray 3 vs 2.5" succeeds');
  const en2: [number, number] = [1400.0, 600.0];
  const ldr: [number, number] = [en2[0] - gapPx(4.5), en2[1]];
  const bg: [number, number] = [ldr[0] - gapPx(0.34), ldr[1]];
  const mk2 = (): Dict => {
    const u: Dict = { U_HI: unit('U_HI', 1, [bg]), U_HI_LDR: unit('U_HI_LDR', 1, [ldr], ['INFANTRY', 'CHARACTER']), U_EN: unit('U_EN', 2, [en2]) };
    u.U_HI.attachment_data = { attached_characters: ['U_HI_LDR'] };
    u.U_HI_LDR.attached_to = 'U_HI';
    u.U_EN.flags.charged_this_turn = true;
    return u;
  };
  ({ ctx, state } = hiPhase(mk2()));
  assert.equal(useHi(ctx, state, 'U_HI', 'leap_to_defend', 5).heroic_intervention_roll_success, true, 'Leap, roll 5: within the roll through the leader');
  ({ ctx, state } = hiPhase(mk2()));
  assert.equal(useHi(ctx, state, 'U_HI', 'leap_to_defend', 4).heroic_intervention_failed, true, 'Leap, roll 4 vs 4.5" fails');
});
// Not ported from test_charge_target_within_roll_11e: _test_client_failure_text_split
// (ChargeController, Phase 5), _test_ai_roll_needed / _test_ai_command_reroll_uses_edge_distance
// (AIDecisionMaker / AIPlayer, Phase 4), _test_10e_unchanged (10e, plan §10.1).

// ───────────────────────────── test_charge_multitarget_reachability (11e) ──

function threeUnits(x: number, y: number): Dict {
  return { U_CHG: unit('U_CHG', 2, [[x, y]], ['INFANTRY'], 4), U_NEAR: unit('U_NEAR', 1, [[x + 150.0, y]], ['INFANTRY'], 4), U_FAR: unit('U_FAR', 1, [[x + 370.0, y]], ['INFANTRY'], 4) };
}

test('multitarget: per-target decomposition (11e ER 2")', () => {
  const { ctx, state } = enter(threeUnits(700.0, 2150.0));
  const reqs = perTargetChargeRequirements(chargeEnv(ctx, state), 'U_CHG', ['U_NEAR', 'U_FAR'], 3.0);
  assert.ok('U_NEAR' in reqs && 'U_FAR' in reqs);
  assert.equal(reqs.U_NEAR.reachable, true);
  assert.equal(reqs.U_FAR.reachable, false);
  assert.ok(reqs.U_FAR.required > 5.5 && reqs.U_FAR.required < 6.5, `far required ≈ 6" (edge 8" − 2" ER): ${reqs.U_FAR.required}`);
});

test('multitarget: 11e subset charge drops the far target and reports it', () => {
  const { ctx, state } = enter(threeUnits(700.0, 2150.0));
  // DECLARE [NEAR, FAR], then a roll of 3 (Godot sets the pending charge by hand; here through the actions).
  const { roll } = declareAndRoll(ctx, state, ['U_NEAR', 'U_FAR'], 3);
  assert.equal(roll.charge_failed, false, '11e subset charge succeeds');
  const kept = pendingOf(state).targets as string[];
  assert.ok(!kept.includes('U_FAR') && kept.includes('U_NEAR'), JSON.stringify(kept));
  const lines = (roll.events as Dict[]).filter((e) => e.type === 'game_log').map((e) => String(e.text));
  assert.ok(lines.some((t) => t.includes('reaches') && t.includes('U_FAR') && t.includes('beyond')), JSON.stringify(lines));
});
// Not ported: _test_10e_overdeclare_fails, _test_10e_reaches_all_succeeds (10e).

// ───────────────────────────── test_t004_heroic_intervention_arch (charge parts) ──

test('t004: the Charge phase routes the Heroic Intervention actions and keeps their state', () => {
  for (const t of ['USE_HEROIC_INTERVENTION', 'DECLINE_HEROIC_INTERVENTION', 'HEROIC_INTERVENTION_CHARGE_ROLL', 'APPLY_HEROIC_INTERVENTION_MOVE']) {
    assert.ok((CHARGE_ACTIONS as readonly string[]).includes(t) && CHARGE_PHASE_HANDLER.actionTypes.has(t), t);
  }
  for (const f of ['awaiting_heroic_intervention', 'heroic_intervention_player', 'heroic_intervention_charging_unit_id', 'heroic_intervention_unit_id', 'heroic_intervention_pending_charge']) {
    assert.ok(f in CHARGE_DEFAULT, f);
  }
  assert.equal(typeof heroicInterventionEligibleUnits11e, 'function');
  // Not ported: the FightPhase HEROIC_INTERVENTION redirect (item 2.15).
});

// ───────────────────────────── unit/test_heroic_intervention (11e parts) ──

function hiScenario(): Dict {
  const charger = unit('U_P1_CHARGER', 5, [], ['INFANTRY']);
  charger.models = Array.from({ length: 5 }, (_, i) => model(`m${i + 1}`, 200 + i * 20, 200));
  charger.flags = { charged_this_turn: true, fights_first: true };
  const near = unit('U_P2_NEAR', 2, []);
  near.models = Array.from({ length: 3 }, (_, i) => model(`m${i + 1}`, 200 + i * 20, 360));
  const far = unit('U_P2_FAR', 2, []);
  far.models = Array.from({ length: 3 }, (_, i) => model(`m${i + 1}`, 200 + i * 20, 800));
  const engaged = unit('U_P2_ENGAGED', 2, []);
  engaged.models = Array.from({ length: 3 }, (_, i) => model(`m${i + 1}`, 105 + i * 20, 200));
  return { U_P1_CHARGER: charger, U_P2_NEAR: near, U_P2_FAR: far, U_P2_ENGAGED: engaged };
}

test('heroic_intervention: Charge-phase validation and decline', () => {
  const { ctx, state } = enter(hiScenario(), 5, 1);
  assert.equal(CHARGE_PHASE_HANDLER.validate(ctx, state, { type: 'USE_HEROIC_INTERVENTION', unit_id: 'U_P2_NEAR', player: 2 }).valid, false, 'not awaiting HI');
  state.phase_state.charge.awaiting_heroic_intervention = true;
  assert.equal(CHARGE_PHASE_HANDLER.validate(ctx, state, { type: 'USE_HEROIC_INTERVENTION', unit_id: '', player: 2 }).valid, false, 'needs a unit_id');
  assert.equal(CHARGE_PHASE_HANDLER.validate(ctx, state, { type: 'DECLINE_HEROIC_INTERVENTION', player: 2 }).valid, true, 'decline valid while awaiting');
  state.phase_state.charge.heroic_intervention_player = 2;
  state.phase_state.charge.heroic_intervention_charging_unit_id = 'U_P1_CHARGER';
  const r = act(ctx, state, { type: 'DECLINE_HEROIC_INTERVENTION', player: 2 });
  assert.ok(r.success);
  const l = chargeLocal(state);
  assert.equal(l.awaiting_heroic_intervention, false);
  assert.equal(l.heroic_intervention_player, 0);
  assert.equal(l.heroic_intervention_charging_unit_id, '');
});

test('heroic_intervention: 11e end-of-phase eligibility (15.11 modes)', () => {
  const board = (offset: number, charged: boolean): State => {
    const def = unit('U_DEF', 2, []);
    def.models = Array.from({ length: 3 }, (_, i) => model(`m${i + 1}`, 1000 + i * 20, 1000));
    const en = unit('U_ENEMY', 1, []);
    en.models = Array.from({ length: 3 }, (_, i) => model(`m${i + 1}`, 1000 + i * 20, 1000 + offset * PX));
    if (charged) en.flags.charged_this_turn = true;
    return stateWith({ U_DEF: def, U_ENEMY: en }, 5, 1);
  };
  const ids = (s: State): string[] => heroicInterventionEligibleUnits11e(makeCtx(), s, 2).map((e) => String(e.unit_id));
  assert.ok(!ids(board(9.0, false)).includes('U_DEF'), 'uncharged enemy at 9": not eligible');
  assert.ok(ids(board(9.0, true)).includes('U_DEF'), 'charged enemy at 9": Leap');
  assert.ok(ids(board(4.0, false)).includes('U_DEF'), 'enemy at 4": Into the Fray');
  assert.ok(!ids(board(15.0, true)).includes('U_DEF'), 'charged enemy beyond 12": not eligible');
});

test('heroic_intervention: availability, 1 CP, once per phase', () => {
  const ctx = makeCtx();
  const state = stateWith(hiScenario(), 5, 1);
  assert.equal(isHeroicInterventionAvailable(ctx, state, 2).available, true, 'available with CP');
  const broke = stateWith(hiScenario(), 0, 1);
  assert.equal(isHeroicInterventionAvailable(ctx, broke, 2).available, false, 'not available with 0 CP');
  assert.ok(canUseStratagem(ctx, broke, 2, 'heroic_intervention', 'U_P2_NEAR').reason.includes('Not enough CP'));
  const tx = new Tx(state);
  const r1 = useStratagem(ctx, state, tx, 2, 'heroic_intervention', 'U_P2_NEAR');
  assert.ok(r1.success);
  assert.equal(state.players['2'].cp, 4, 'deducts exactly 1 CP');
  assert.equal(canUseStratagem(ctx, state, 2, 'heroic_intervention', 'U_P2_NEAR').can_use, false, 'once per phase');
  assert.equal(getStratagem(ctx, state, 'heroic_intervention_11e').cp_cost, 1);
});
// Not ported from unit/test_heroic_intervention: the 10e definition / per-charge
// eligibility (timing "after_enemy_charge_move", 6" list), the FightPhase priority
// asserts (item 2.15).

test('heroic_intervention: END_CHARGE opens the 11e window, decline completes the phase', () => {
  const units = hiScenario();
  delete units.U_P2_ENGAGED;
  const { ctx, state } = enter(units, 5, 1);
  const end = act(ctx, state, { type: 'END_CHARGE' });
  assert.ok(end.success && end.trigger_heroic_intervention === true, JSON.stringify(end));
  assert.equal(state.meta.phase, Phase.CHARGE, 'phase waits for the HI decision');
  assert.ok(chargeAvailableActions(ctx, state).some((a) => a.type === 'USE_HEROIC_INTERVENTION'));
  const dec = dispatch(ctx, state, { type: 'DECLINE_HEROIC_INTERVENTION', player: 2 });
  assert.ok(dec.success);
  assert.equal(state.meta.phase, Phase.FIGHT, 'declining completes the Charge phase');
  assert.equal(dec.events.some((e) => e.type === 'action_taken'), false, 'the completing action is not recorded (Godot oracle gap)');
});

// ───────────────────────────── unit/test_tank_shock (11e) ──

function tankScenario(): State {
  const vehicle = unit('U_VEHICLE_A', 1, [[200, 200]], ['VEHICLE'], 12);
  vehicle.meta.stats.toughness = 9;
  vehicle.models[0].base_mm = 100;
  vehicle.flags.charged_this_turn = true;
  const close = unit('U_ENEMY_CLOSE', 2, []);
  close.models = Array.from({ length: 5 }, (_, i) => model(`m${i + 1}`, 200 + i * 20, 230));
  const far = unit('U_ENEMY_FAR', 2, []);
  far.models = Array.from({ length: 3 }, (_, i) => model(`m${i + 1}`, 100 + i * 20, 1000));
  const tough = unit('U_ENEMY_TOUGH', 2, [], ['INFANTRY'], 3);
  tough.meta.stats.toughness = 5;
  tough.models = Array.from({ length: 3 }, (_, i) => model(`m${i + 1}`, 200 + i * 20, 230, 3));
  return stateWith({ U_VEHICLE_A: vehicle, U_ENEMY_CLOSE: close, U_ENEMY_FAR: far, U_ENEMY_TOUGH: tough }, 5, 1);
}

test('tank_shock (11e: CRUSHING IMPACT validation, D-STRAT-2 recording)', () => {
  const ctx = makeCtx();
  ctx.seeds = new SeedSource({ testModeSeed: 77 });
  const state = tankScenario();
  assert.equal(isTankShockAvailable(ctx, state, 1).available, true, 'available with CP');
  assert.equal(isTankShockAvailable(ctx, stateWith(tankScenario().units, 0, 1), 1).available, false, 'not available without CP');
  const ids = tankShockEligibleTargets(state, 'U_VEHICLE_A').map((t) => t.unit_id);
  assert.ok(ids.includes('U_ENEMY_CLOSE') && ids.includes('U_ENEMY_TOUGH') && !ids.includes('U_ENEMY_FAR'), JSON.stringify(ids));
  for (const t of tankShockEligibleTargets(state, 'U_VEHICLE_A')) assert.equal(t.model_count, t.unit_id === 'U_ENEMY_CLOSE' ? 5 : 3);
  const tx = new Tx(state);
  const r = executeTankShock(ctx, state, tx, 1, 'U_VEHICLE_A', 'U_ENEMY_CLOSE');
  assert.ok(r.success, JSON.stringify(r));
  assert.equal(r.dice_count, 6, 'T9 capped at 6 dice');
  assert.equal(r.dice_rolls.length, 6);
  assert.equal(r.toughness, 9);
  assert.equal(r.mortal_wounds, (r.dice_rolls as number[]).filter((d) => d >= 5).length, 'mortal wounds = 5+ rolls');
  for (const d of r.dice_rolls as number[]) assert.ok(d >= 1 && d <= 6);
  assert.ok(!('effect_tank_shock' in state.units.U_VEHICLE_A.flags), 'no persistent flag');
});

// ───────────────────────────── flows the recorded games do not reach ──

test('Heroic Intervention move: APPLY moves the unit, charged but no Fights First, then the phase completes', () => {
  // P1 charged U_EN this turn; P2's U_HI is 3" away. END_CHARGE opens the window.
  const hi: [number, number] = [700.0, 600.0];
  const units: Dict = { U_HI: unit('U_HI', 2, [hi]), U_EN: unit('U_EN', 1, [[hi[0] + gapPx(3.0), hi[1]]]) };
  units.U_EN.flags.charged_this_turn = true;
  const { ctx, state } = enter(units, 3, 1);
  assert.ok(act(ctx, state, { type: 'END_CHARGE' }).trigger_heroic_intervention);
  const use = act(ctx, state, { type: 'USE_HEROIC_INTERVENTION', unit_id: 'U_HI', player: 2, mode: 'leap_to_defend', payload: { rng_seed: SEED_BY_TOTAL[6] } });
  assert.equal(use.heroic_intervention_roll_success, true, JSON.stringify(use));
  assert.equal(state.players['2'].cp, 2, 'HEROIC INTERVENTION costs 1 CP');
  const moves = chargeAvailableActions(ctx, state).map((a) => a.type);
  assert.deepEqual(moves, ['APPLY_HEROIC_INTERVENTION_MOVE', 'ABORT_HEROIC_INTERVENTION_MOVE']);
  const end: [number, number] = [hi[0] + 2.95 * PX, hi[1]];
  const mv = dispatch(ctx, state, { type: 'APPLY_HEROIC_INTERVENTION_MOVE', actor_unit_id: 'U_HI', player: 2, payload: { per_model_paths: { m1: [hi, end] } } });
  assert.ok(mv.success, JSON.stringify(mv.error));
  assert.ok(Math.abs(edgeIn(state, 'U_HI', 'U_EN') - 0.05) < 0.01);
  assert.equal(state.units.U_HI.flags.charged_this_turn, true);
  assert.equal(state.units.U_HI.flags.heroic_intervention, true);
  assert.equal(state.units.U_HI.flags.fights_first, undefined, 'Heroic Intervention does not grant Fights First');
  assert.equal(state.meta.phase, Phase.FIGHT, 'the end-of-phase window resolved: the phase completed');
});

test('Heroic Intervention: an invalid move fails the intervention and completes the phase', () => {
  const hi: [number, number] = [700.0, 600.0];
  const units: Dict = { U_HI: unit('U_HI', 2, [hi]), U_EN: unit('U_EN', 1, [[hi[0] + gapPx(3.0), hi[1]]]) };
  units.U_EN.flags.charged_this_turn = true;
  const { ctx, state } = enter(units, 3, 1);
  act(ctx, state, { type: 'END_CHARGE' });
  act(ctx, state, { type: 'USE_HEROIC_INTERVENTION', unit_id: 'U_HI', player: 2, mode: 'leap_to_defend', payload: { rng_seed: SEED_BY_TOTAL[6] } });
  // Moving away from the target: rejected by validation; the ABORT stands the intervention down.
  const away = dispatch(ctx, state, { type: 'APPLY_HEROIC_INTERVENTION_MOVE', actor_unit_id: 'U_HI', player: 2, payload: { per_model_paths: { m1: [hi, [hi[0] - 40, hi[1]]] } } });
  assert.equal(away.success, false);
  const abort = dispatch(ctx, state, { type: 'ABORT_HEROIC_INTERVENTION_MOVE', actor_unit_id: 'U_HI', player: 2 });
  assert.ok(abort.success);
  assert.equal(state.meta.phase, Phase.FIGHT);
  assert.deepEqual(state.units.U_HI.models[0].position, { x: hi[0], y: hi[1] }, 'the unit did not move');
});

test('ability re-roll (effect_reroll_charge): offered first, then no Command Re-roll (a dice is re-rolled once)', () => {
  const u = pair(7.5);
  u.U_CHG.flags.effect_reroll_charge = true;
  const { ctx, state } = enter(u, 3);
  const { roll } = declareAndRoll(ctx, state, ['U_TGT'], 7);
  assert.equal(roll.awaiting_ability_reroll, true);
  assert.deepEqual(chargeAvailableActions(ctx, state).map((a) => a.type), ['USE_ABILITY_REROLL', 'DECLINE_ABILITY_REROLL']);
  assert.equal(CHARGE_PHASE_HANDLER.validate(ctx, state, { type: 'CHARGE_ROLL', actor_unit_id: 'U_CHG' }).valid, false, 'no rolling while the decision is pending');
  const re = act(ctx, state, { type: 'USE_ABILITY_REROLL', actor_unit_id: 'U_CHG', payload: { rng_seed: SEED_BY_TOTAL[8] } });
  assert.ok(re.success);
  assert.equal(re.dice[0].total, 8);
  assert.equal(re.charge_failed, false, '8 reaches the 7.5" target');
  assert.equal(chargeLocal(state).awaiting_reroll_decision, false, 'no Command Re-roll after an ability re-roll');
  assert.equal(state.players['2'].cp, 3);
});

test('Command Re-roll: offered with CP, costs 1 CP, the re-rolled dice resolve the charge', () => {
  const { ctx, state } = enter(pair(7.5), 3);
  const { roll } = declareAndRoll(ctx, state, ['U_TGT'], 7);
  assert.equal(roll.awaiting_reroll, true);
  // command_reroll_opportunity(unit_id, player, roll_context), as MOVEMENT / COMMAND emit it.
  const ev = (roll.events as Dict[]).find((e) => e.type === 'decision_required' && e.kind === 'command_reroll');
  assert.deepEqual(Object.keys(ev?.data ?? {}).sort(), ['player', 'roll_context', 'unit_id']);
  assert.ok(ev!.data.unit_id === 'U_CHG' && ev!.data.player === 2 && ev!.player === 2, JSON.stringify(ev));
  const re = act(ctx, state, { type: 'USE_COMMAND_REROLL', actor_unit_id: 'U_CHG', payload: { rng_seed: SEED_BY_TOTAL[9] } });
  assert.ok(re.success);
  assert.equal(state.players['2'].cp, 2);
  assert.equal(re.dice[0].total, 9);
  assert.equal(re.dice[0].command_reroll, true);
  assert.equal(re.charge_failed, false);
});

test('CRUSHING IMPACT (tank shock) is offered after a VEHICLE charge move and resolves', () => {
  const v: [number, number] = [700.0, 600.0];
  const units: Dict = { U_VEH: unit('U_VEH', 2, [v], ['VEHICLE'], 12), U_TGT: unit('U_TGT', 1, [[v[0] + gapPx(5.0), v[1]]]) };
  units.U_VEH.meta.stats.toughness = 9;
  const { ctx, state } = enter(units, 3);
  ctx.seeds = new SeedSource({ testModeSeed: 5 });
  declareAndRoll(ctx, state, [], 6, 'U_VEH');
  assert.ok(act(ctx, state, { type: 'DECLINE_COMMAND_REROLL', actor_unit_id: 'U_VEH' }).success);
  const mv = act(ctx, state, { type: 'APPLY_CHARGE_MOVE', actor_unit_id: 'U_VEH', payload: { target_unit_ids: ['U_TGT'], per_model_paths: { m1: [v, [v[0] + 4.95 * PX, v[1]]] } } });
  assert.ok(mv.success, JSON.stringify(mv.errors ?? mv.error));
  assert.equal(mv.awaiting_tank_shock, true, JSON.stringify(mv));
  assert.deepEqual(chargeAvailableActions(ctx, state).map((a) => a.type), ['USE_TANK_SHOCK', 'DECLINE_TANK_SHOCK']);
  const ts = act(ctx, state, { type: 'USE_TANK_SHOCK', actor_unit_id: 'U_VEH', payload: { target_unit_id: 'U_TGT' } });
  assert.ok(ts.success);
  assert.equal(chargeLocal(state).awaiting_tank_shock, false);
  assert.ok(state.players['2'].cp < 3, 'CP paid');
});

// ───────────────────────────── preview/charge (the ChargeController copies, as engine queries) ──

test('preview: chargeTargetsFromMoves / chargeModelDrop / chargeRequirement', async () => {
  const { chargeModelDrop, chargeRequirement, chargeTargetsFromMoves } = await import('../src/preview/charge.ts');
  const { ctx, state } = enter(leaderFrontUnits());
  assert.ok(Math.abs(chargeRequirement(state, 'U_CHG', ['U_TGT']) - 6.5) < 0.01, '11e: the raw distance from the whole Attached unit');
  declareAndRoll(ctx, state, [], 7);
  const l0 = posOf(state, 'U_LDR');
  const b0 = posOf(state, 'U_CHG');
  const paths = { m1: [b0, [b0[0] + 6.45 * PX, b0[1]]], 'U_LDR:m1': [l0, [l0[0] + 6.45 * PX, l0[1]]] };
  assert.deepEqual(chargeTargetsFromMoves(state, 'U_CHG', paths), ['U_TGT']);
  assert.deepEqual(chargeTargetsFromMoves(state, 'U_CHG', { m1: [b0, [b0[0] + 40, b0[1]]] }), [], 'not engaged: no target');
  const okDrop = chargeModelDrop(ctx, state, 'U_CHG', 'U_LDR:m1', [{ x: l0[0], y: l0[1] }, { x: l0[0] + 6.45 * PX, y: l0[1] }], ['U_TGT']);
  assert.ok(okDrop.ok, JSON.stringify(okDrop.errors));
  const tooFar = chargeModelDrop(ctx, state, 'U_CHG', 'm1', [{ x: b0[0], y: b0[1] }, { x: b0[0] + 7.5 * PX, y: b0[1] + 2 * PX }], ['U_TGT']);
  assert.ok(!tooFar.ok && tooFar.errors.some((e) => e.category === 'DISTANCE'), JSON.stringify(tooFar.errors));
  const back = chargeModelDrop(ctx, state, 'U_CHG', 'm1', [{ x: b0[0], y: b0[1] }, { x: b0[0] - 2 * PX, y: b0[1] }], ['U_TGT']);
  assert.ok(!back.ok && back.errors.some((e) => e.category === 'DIRECTION'), JSON.stringify(back.errors));
});

test('CHARGE_PHASE_HANDLER.availableActions is ChargePhase.get_available_actions (the AI driver duck-type), every offer validates', () => {
  assert.equal(CHARGE_PHASE_HANDLER.availableActions, chargeAvailableActions);
  const { ctx, state } = enter(pair(8.0));
  const acts = CHARGE_PHASE_HANDLER.availableActions(ctx, state);
  const types = acts.map((a) => a.type);
  assert.ok(types.includes('DECLARE_CHARGE') && types.includes('SKIP_CHARGE') && types.includes('END_CHARGE'), JSON.stringify(acts));
  assert.equal(acts.find((a) => a.type === 'DECLARE_CHARGE')!.actor_unit_id, 'U_CHG', "the active player's unit within 12\" of an enemy");
  assert.ok(acts.every((a) => a.actor_unit_id === undefined || a.actor_unit_id === 'U_CHG'), 'never the enemy unit');
  for (const a of acts) assert.equal(CHARGE_PHASE_HANDLER.validate(ctx, state, a as Action).valid, true, `${a.type} validates`);
  // Out of range (13"): no DECLARE_CHARGE, still SKIP / END.
  const far = enter(pair(13.0));
  const farTypes = CHARGE_PHASE_HANDLER.availableActions(far.ctx, far.state).map((a) => a.type);
  assert.ok(!farTypes.includes('DECLARE_CHARGE') && farTypes.includes('END_CHARGE'), JSON.stringify(farTypes));
});

// ───────────────────────────── defect fix Y5-2 (wave 1) ──
// 15.02 COMMAND RE-ROLL: "WHEN: … just after you make … a Charge roll" (Core Rules txt:2651-2672): the re-roll decision
// comes before the charge move. Godot's _validate_apply_charge_move has no such check (GODOT DEFECT Y5-2).

describe('fixed: Y5-2', () => {
  /** A 7" roll vs a target 5" away with effect_reroll_charge: the ability re-roll is offered first; the move is otherwise legal. */
  function pendingReroll(fixed: boolean): { ctx: EngineContext; state: State; move: Action } {
    const u = pair(5.0);
    u.U_CHG.flags.effect_reroll_charge = true;
    const state = stateWith(u, 3, 2);
    const ctx = createContext({ registry: new PhaseRegistry([CHARGE_PHASE_HANDLER]), data: engineDataTables(), seeds: new SeedSource(), codex: new CodexHooks(), ...(fixed ? { settings: { godotDefects: godotDefectsWithout('Y5-2') } } : {}) });
    ctx.stratagemRules = liveStratagemRules(ctx);
    assert.ok(startPhase(ctx, state).success);
    const { roll } = declareAndRoll(ctx, state, ['U_TGT'], 7);
    assert.equal(roll.awaiting_ability_reroll, true, 'the re-roll decision is pending');
    const move = { type: 'APPLY_CHARGE_MOVE', actor_unit_id: 'U_CHG', payload: { target_unit_ids: ['U_TGT'], per_model_paths: { m1: [ORIGIN, [ORIGIN[0] + 4.95 * PX, ORIGIN[1]]] }, per_model_rotations: {} } } as Action;
    return { ctx, state, move };
  }

  test('fixed: APPLY_CHARGE_MOVE waits for the pending re-roll decision; after DECLINE the same move is accepted', () => {
    const { ctx, state, move } = pendingReroll(true);
    const v = CHARGE_PHASE_HANDLER.validate(ctx, state, move);
    assert.equal(v.valid, false);
    assert.match(JSON.stringify(v), /Awaiting re-roll decision/);
    assert.equal(dispatch(ctx, state, move).success, false);
    assert.ok(act(ctx, state, { type: 'DECLINE_ABILITY_REROLL', actor_unit_id: 'U_CHG' }).success);
    // A Command Re-roll can be offered next (3 CP): it is a pending decision too, and the move waits for it.
    if (chargeLocal(state).awaiting_reroll_decision) {
      assert.equal(dispatch(ctx, state, move).success, false, 'still waiting: the Command Re-roll decision');
      assert.ok(act(ctx, state, { type: 'DECLINE_COMMAND_REROLL', actor_unit_id: 'U_CHG' }).success);
    }
    const mv = act(ctx, state, move);
    assert.ok(mv.success, JSON.stringify(mv.errors ?? mv.error));
    assert.equal(state.units.U_CHG.flags.charged_this_turn, true);
  });

  test('faithful (Godot): the same move is accepted while the decision is pending', () => {
    const { ctx, state, move } = pendingReroll(false);
    assert.equal(CHARGE_PHASE_HANDLER.validate(ctx, state, move).valid, true);
  });
});
