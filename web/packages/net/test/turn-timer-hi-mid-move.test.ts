// A turn timeout while a Heroic Intervention MOVE is pending (USE_HEROIC_INTERVENTION rolled; ChargePhase offers the
// intervening player APPLY / ABORT_HEROIC_INTERVENTION_MOVE and refuses DECLINE: "Not awaiting Heroic Intervention
// decision"). The room kept the decision open and the timer's DECLINE was refused, so an AFK defender held the game
// (Z1's Scatter! review, the same shape as Scatter! / Rapid Ingress). The timeout now gives the move up (ABORT).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Action, State } from '@w40k/engine/core';
import { Phase } from '@w40k/engine/state';
import { TurnTimer } from '../src/index.ts';
import { pendingHeroicInterventionMove, timeoutAnswer } from '../src/decisions.ts';
import { makeRoom, seats, toyPhase, toyState } from './support/toy.ts';
import type { Dict } from './support/toy.ts';

// ChargePhase's HI flow, reduced: the offer, the roll (the move pending), APPLY / ABORT; DECLINE only while offered
const charge = toyPhase(Phase.CHARGE, {
  actionTypes: new Set(['HI_OFFER', 'USE_HEROIC_INTERVENTION', 'DECLINE_HEROIC_INTERVENTION', 'APPLY_HEROIC_INTERVENTION_MOVE', 'ABORT_HEROIC_INTERVENTION_MOVE', 'END_CHARGE']),
  validate: (_c: unknown, state: State, a: Action) => {
    const ch = (state.phase_state?.charge ?? {}) as Dict;
    if (a.type === 'DECLINE_HEROIC_INTERVENTION' && ch.awaiting_heroic_intervention !== true) return { valid: false, errors: ['Not awaiting Heroic Intervention decision'] };
    if (a.type === 'ABORT_HEROIC_INTERVENTION_MOVE' && String(ch.heroic_intervention_unit_id ?? '') === '') return { valid: false, errors: ['No Heroic Intervention is pending'] };
    return { valid: true };
  },
  process: (_c: unknown, _state: State, a: Action, tx: { emit(e: Dict): void }) => {
    switch (a.type) {
      case 'HI_OFFER':
        tx.emit({ type: 'decision_required', kind: 'heroic_intervention', player: 2, data: { eligible_units: [{ unit_id: 'U2' }] } });
        return { success: true, changes: [{ op: 'set', path: 'phase_state.charge', value: { awaiting_heroic_intervention: true, heroic_intervention_unit_id: '', heroic_intervention_player: 2, heroic_intervention_pending_charge: {} } }] };
      case 'USE_HEROIC_INTERVENTION':
        return { success: true, changes: [{ op: 'set', path: 'phase_state.charge.awaiting_heroic_intervention', value: false }, { op: 'set', path: 'phase_state.charge.heroic_intervention_unit_id', value: 'U2' }, { op: 'set', path: 'phase_state.charge.heroic_intervention_pending_charge', value: { distance: 7 } }] };
      case 'ABORT_HEROIC_INTERVENTION_MOVE':
        return { success: true, changes: [{ op: 'set', path: 'phase_state.charge.heroic_intervention_unit_id', value: '' }, { op: 'set', path: 'phase_state.charge.heroic_intervention_pending_charge', value: {} }, { op: 'set', path: 'meta.hi_aborted', value: a.auto_timeout === true ? 'timeout' : 'player' }] };
      case 'DECLINE_HEROIC_INTERVENTION':
        return { success: true, changes: [{ op: 'set', path: 'phase_state.charge.awaiting_heroic_intervention', value: false }] };
      default:
        return { success: true, changes: [] };
    }
  },
} as never);

test('timeoutAnswer: the HI offer is declined; a pending HI move is given up (ABORT_HEROIC_INTERVENTION_MOVE)', () => {
  const d = { id: 'd1.1', kind: 'heroic_intervention', player: 2, actingPlayer: 2, phase: Phase.CHARGE, data: {}, responses: [], openedSeq: 1 } as never;
  const offered = { phase_state: { charge: { awaiting_heroic_intervention: true, heroic_intervention_unit_id: '', heroic_intervention_pending_charge: {} } } };
  assert.equal(timeoutAnswer(d, offered)?.type, 'DECLINE_HEROIC_INTERVENTION');
  assert.equal(timeoutAnswer(d)?.type, 'DECLINE_HEROIC_INTERVENTION', 'no state: as before');
  const moving = { phase_state: { charge: { awaiting_heroic_intervention: false, heroic_intervention_unit_id: 'U2', heroic_intervention_player: 2, heroic_intervention_pending_charge: { distance: 7 } } } };
  assert.deepEqual(pendingHeroicInterventionMove(moving), { unitId: 'U2', player: 2 });
  assert.deepEqual(timeoutAnswer(d, moving), { type: 'ABORT_HEROIC_INTERVENTION_MOVE', actor_unit_id: 'U2', player: 2, auto_timeout: true });
});

test('turn timer: a defender AFK in the middle of its Heroic Intervention move — the timeout gives the move up and the game goes on', () => {
  const room = makeRoom({ handler: charge, state: toyState(Phase.CHARGE) });
  const [a, b] = seats(room);
  a.client.submit({ type: 'HI_OFFER' });
  b.client.submit({ type: 'USE_HEROIC_INTERVENTION', unit_id: 'U2' });
  assert.equal(room.openDecisions()[0]?.kind, 'heroic_intervention', 'open while the move is pending');
  assert.equal(room.waitingOn(), 2);
  const c = { now: 0 };
  const t = new TurnTimer(room, { clock: () => c.now, maxConsecutiveTimeouts: 3 });
  t.start();
  c.now = t.deadline;
  const r = t.tick()!;
  assert.deepEqual({ player: r.player, outcome: r.outcome, actions: r.actions }, { player: 2, outcome: 'answered_decision', actions: ['ABORT_HEROIC_INTERVENTION_MOVE'] });
  assert.equal(room.state.meta.hi_aborted, 'timeout');
  assert.deepEqual(room.openDecisions(), []);
  assert.equal(room.waitingOn(), 1, 'the charging player has the phase back');
  t.stop();
});
