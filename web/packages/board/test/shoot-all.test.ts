// "Shoot All Remaining" (ShootingController._build_auto_shoot_plan, T5-UX3): flows.autoShootPlan on cf_g01's
// first live SHOOTING (P2 Orks, human seats). The button / confirmation / queue clicks are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availableActionsFor, liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import * as F from '../src/flows.ts';
import { FIXED_DEFECT_IDS } from '@w40k/engine/engine';
import { getEligibleTargets } from '@w40k/engine/targeting';
import { previewEnv } from '@w40k/engine/preview/shooting';
import { modelDistancePxState } from '@w40k/engine/rules/state-geometry';
import { B, engineTables } from './support/cf-g01.ts';

import type { Dict } from '../src/flows.ts';

test('autoShootPlan: each offered shooter, its nearest eligible target, every weapon in range with its bearers', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'shooting'), { seats: 'human' });
  const st = s.state;
  const offered = availableActionsFor(s.ctx, st).actions;
  const plan = F.autoShootPlan(s.ctx, st, offered);
  const shooters = offered.filter((a) => a.type === 'SELECT_SHOOTER').map((a) => String(a.actor_unit_id));
  assert.ok(plan.length > 0 && plan.every((e) => shooters.includes(e.unitId)), JSON.stringify(plan.map((e) => e.unitId)));
  for (const e of plan) {
    const eligible = getEligibleTargets(e.unitId, st as never, previewEnv(s.ctx, st).targeting as never) as Dict;
    assert.ok(Object.hasOwn(eligible, e.targetId), `${e.unitId} -> ${e.targetId} eligible`);
    const dist = (tid: string): number => Math.min(...(st.units[e.unitId].models as Dict[]).filter((m) => m.alive !== false).flatMap((a) => (st.units[tid].models as Dict[]).filter((m) => m.alive !== false).map((b) => modelDistancePxState(a, b))));
    for (const other of Object.keys(eligible)) assert.ok(dist(e.targetId) <= dist(other), `${e.targetId} is the nearest (vs ${other})`);
    const inRange = eligible[e.targetId].weapons_in_range as string[];
    assert.ok(e.assignments.length > 0 && e.assignments.every((a) => a.target_unit_id === e.targetId && inRange.includes(a.weapon_id) && a.model_ids.length > 0));
    assert.equal(new Set(e.assignments.map((a) => a.weapon_id)).size, e.assignments.length, 'one assignment per weapon');
    assert.ok(s.validate({ type: 'SHOOT', actor_unit_id: e.unitId, payload: { assignments: e.assignments } }).valid, `${e.unitId}'s SHOOT is accepted`);
  }
});

test('autoShootPlan: a unit that has shot is no longer in the plan', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'shooting'), { seats: 'human' });
  const first = F.autoShootPlan(s.ctx, s.state, availableActionsFor(s.ctx, s.state).actions)[0];
  assert.ok(s.dispatch({ type: 'SHOOT', actor_unit_id: first.unitId, payload: { assignments: first.assignments } }).success);
  for (let i = 0; i < 6 && availableActionsFor(s.ctx, s.state).actions.some((a) => a.type === 'APPLY_SAVES'); i++) assert.ok(s.dispatch({ type: 'ALLOCATE_SAVES', payload: {} }).success);
  const after = F.autoShootPlan(s.ctx, s.state, availableActionsFor(s.ctx, s.state).actions);
  assert.ok(!after.some((e) => e.unitId === first.unitId), JSON.stringify(after.map((e) => e.unitId)));
});

test('shootingActionButtons: Perform Action (the best secondary-mission action) and the Start Action list for the shooter', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'smokescreen'), { seats: 'human' });
  const b = F.shootingActionButtons(s.ctx, s.state, 'U_CUSTODIAN_GUARD_D');
  assert.ok(b.perform, 'Plunder offered');
  assert.equal(b.perform!.action.type, 'PERFORM_SECONDARY_ACTION');
  assert.equal(b.perform!.action.payload.mission_id, 'plunder');
  assert.match(b.perform!.label, /^Plunder .*\(5 VP\)$/);
  // Y4 1fbf923e5 wired START_ACTION to the engine ActionsManager: the query answers (was: blocked, UnportedRuleError).
  assert.equal(b.blocked, '', 'the 11e Start Action query answers');
  assert.deepEqual(b.start.map((x) => [x.label, x.action.type, x.action.payload.action_id]), [['Start Action: Hold Position', 'START_ACTION', 'hold_position']]);
  assert.equal(b.burn, null, 'not a Scorched Earth mission');
  assert.equal(F.shootingActionButtons(s.ctx, s.state, 'U_CUSTODIAN_GUARD_A').perform, null);
});

test('shootingActionButtons in a Scorched Earth mission: the unported burn query (Godot defect R1-5) offers no button and does not throw', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'smokescreen'), { seats: 'human' });
  const st = structuredClone(s.state);
  st.mission_manager = { ...(st.mission_manager ?? {}), current_mission: { ...(st.mission_manager?.current_mission ?? {}), id: 'scorched_earth' } };
  const b = F.shootingActionButtons(s.ctx, st, 'U_CUSTODIAN_GUARD_D');
  assert.equal(b.burn, null, 'no Burn Objective button (Godot never offers BURN_OBJECTIVE either)');
  assert.ok(b.perform, 'the other options are still there');
  assert.doesNotMatch(b.blocked, /burnable/, 'the burn query is not reported as a Start Action blocker');
});

test('autoShootPlan: a model fires one profile of each gun (04.01.03)', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'shooting'), { seats: 'human' });
  const offered = availableActionsFor(s.ctx, s.state).actions;
  s.state.meta.rules_profile = { fixed: FIXED_DEFECT_IDS }; // the recording plays Godot's rules; new games play these
  for (const e of F.autoShootPlan(s.ctx, s.state, offered)) {
    const used = e.assignments.flatMap((a) => a.model_ids.map((m) => `${m}|${a.weapon_id.split('___')[0]}`));
    assert.equal(new Set(used).size, used.length, `${e.unitId}: ${e.assignments.map((a) => a.weapon_id).join(' ')}`);
  }
});
