// Godot's ShootingController auto-actions (board behaviour, flows.shootingAutoAction): the
// phase-entry / next-shooter auto-select (SELECT_SHOOTER payload.auto_selected) and the one-weapon
// RESOLVE_WEAPON_SEQUENCE (no order to choose), for a human active player.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availableActionsFor, liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import type { LiveSession } from '../src/index.ts';
import * as F from '../src/flows.ts';
import { B, engineTables } from './support/cf-g01.ts';

import type { Dict } from '../src/flows.ts';
const human = () => true;
const entry = (): LiveSession => liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'shooting-entry'), { seats: 'human' });
const run = (s: LiveSession, a: Dict) => {
  const r = s.dispatch(a);
  assert.ok(r.success, `${a.type}: ${r.error}`);
  return r;
};

test('phase entry: the first shooter row that can shoot an eligible target is auto-selected (auto_selected), and only then', () => {
  const s = entry();
  assert.equal(s.phase, 8);
  assert.equal(String(s.state.phase_state?.shooting?.active_shooter_id ?? ''), '');
  const a = F.shootingAutoAction(s.ctx, s.state, human);
  assert.ok(a && a.type === 'SELECT_SHOOTER' && a.payload.auto_selected === true, JSON.stringify(a));
  // the first SELECT_SHOOTER the engine offers is the same unit (the list order)
  const offered = availableActionsFor(s.ctx, s.state).actions.filter((x) => x.type === 'SELECT_SHOOTER').map((x) => String(x.actor_unit_id ?? x.unit_id));
  assert.ok(offered.includes(String(a!.actor_unit_id)), `${a!.actor_unit_id} in ${offered}`);
  run(s, a!);
  assert.equal(String(s.state.phase_state.shooting.active_shooter_id), String(a!.actor_unit_id));
  assert.equal(F.shootingAutoAction(s.ctx, s.state, human), null, 'a shooter is active: nothing');
  assert.equal(F.shootingAutoAction(s.ctx, entry().state, () => false), null, 'an AI active player: the controller does nothing');
});

test('one weapon type confirmed: RESOLVE_WEAPON_SEQUENCE {weapon_order, fast_roll: false} starts the rolls; two types wait for the order', () => {
  const s = entry();
  const shooters = availableActionsFor(s.ctx, s.state).actions.filter((x) => x.type === 'SELECT_SHOOTER').map((x) => String(x.actor_unit_id ?? x.unit_id));
  let seen1 = false;
  let seenMany = false;
  for (const u of shooters) {
    const n = s.history.length;
    run(s, { type: 'SELECT_SHOOTER', actor_unit_id: u });
    const tgt = F.shootingTargets(s.ctx, s.state, u)[0];
    if (tgt) {
      const acts = F.shootingAssignActions(s.ctx, s.state, u, tgt);
      if (acts.length && s.dispatchAll(acts).valid && s.dispatch({ type: 'CONFIRM_TARGETS', actor_unit_id: u }).success) {
        const rs = s.state.phase_state.shooting.resolution_state ?? {};
        if (rs.phase === 'awaiting_weapon_order') {
          const kinds = new Set((rs.assignments as Dict[]).map((x) => String(x.weapon_id)));
          const a = F.shootingAutoAction(s.ctx, s.state, human);
          if (kinds.size === 1) {
            assert.ok(a && a.type === 'RESOLVE_WEAPON_SEQUENCE' && a.payload.fast_roll === false, JSON.stringify(a));
            assert.deepEqual(a!.payload.weapon_order, rs.assignments);
            run(s, a!);
            assert.notEqual(s.state.phase_state.shooting.resolution_state?.phase, 'awaiting_weapon_order', 'the rolls started');
            seen1 = true;
          } else {
            assert.equal(a, null, `${kinds.size} weapon types: the player orders them`);
            seenMany = true;
          }
        }
      }
    }
    s.undo(s.history.length - n);
    if (seen1 && seenMany) break;
  }
  assert.ok(seen1, 'a one-weapon shooter was found in cf_g01\'s shooting phase');
});

test('Fast Roll All between weapons: CONTINUE_SEQUENCE (ShootingPhase._auto_continue_next_weapon), which the engine returns as result.continuation', () => {
  // cf_g01's second shooting phase: the Deffkilla Wartrike has three weapon types
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'shooting'), { seats: 'human' });
  const shooters = availableActionsFor(s.ctx, s.state).actions.filter((x) => x.type === 'SELECT_SHOOTER').map((x) => String(x.actor_unit_id ?? x.unit_id));
  let checked = false;
  for (const u of shooters) {
    const n = s.history.length;
    run(s, { type: 'SELECT_SHOOTER', actor_unit_id: u });
    const tgt = F.shootingTargets(s.ctx, s.state, u)[0];
    const acts = tgt ? F.shootingAssignActions(s.ctx, s.state, u, tgt) : [];
    if (acts.length && s.dispatchAll(acts).valid && s.dispatch({ type: 'CONFIRM_TARGETS', actor_unit_id: u }).success) {
      const rs0 = s.state.phase_state.shooting.resolution_state ?? {};
      const order = (rs0.assignments ?? []) as Dict[];
      if (rs0.phase === 'awaiting_weapon_order' && new Set(order.map((x) => String(x.weapon_id))).size >= 2) {
        let r = run(s, { type: 'RESOLVE_WEAPON_SEQUENCE', payload: { weapon_order: structuredClone(order), fast_roll: true } });
        // the first weapon's saves (when it wounded), by the defender
        for (let i = 0; i < 4 && (s.state.phase_state.shooting.pending_save_data ?? []).length > 0; i++) {
          const sd = s.state.phase_state.shooting.pending_save_data[0];
          r = run(s, { type: 'ALLOCATE_SAVES', player: Number(s.state.units[String(sd.target_unit_id)].owner), payload: {} });
        }
        const rs = s.state.phase_state.shooting.resolution_state ?? {};
        if (rs.auto_continue === true && Number(rs.current_index) > 0 && Number(rs.current_index) < (rs.weapon_order ?? []).length) {
          assert.deepEqual((r as Dict).result?.continuation, { type: 'CONTINUE_SEQUENCE' }, 'the engine hands the deferred continue to the caller');
          const a = F.shootingAutoAction(s.ctx, s.state, human);
          assert.deepEqual(a, { type: 'CONTINUE_SEQUENCE' });
          const idx = Number(rs.current_index);
          run(s, a!);
          const after = s.state.phase_state.shooting.resolution_state ?? {};
          assert.ok(Number(after.current_index ?? 0) > idx || String(s.state.phase_state.shooting.active_shooter_id ?? '') === '' || (s.state.phase_state.shooting.pending_save_data ?? []).length > 0, 'the next weapon rolled');
          assert.equal(F.shootingAutoAction(s.ctx, entry().state, () => false), null, 'AI: nothing');
          checked = true;
        }
      }
    }
    s.undo(s.history.length - n);
    if (checked) break;
  }
  assert.ok(checked, 'a two-weapon shooter whose first weapon left a weapon to fast-roll in cf_g01\'s shooting phase');
});
