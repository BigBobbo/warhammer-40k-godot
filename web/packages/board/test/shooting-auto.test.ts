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
  assert.ok(seen1, 'a one-weapon shooter was found in cf_g01\'s first shooting phase');
});
