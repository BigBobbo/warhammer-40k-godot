// The COUNTER-OFFENSIVE (15.12) offer on an engine-built state (Godot scenario
// counter_offensive_attached_char_11e's player path): get_available_actions
// lists the offer's answers, and USE_COUNTER_OFFENSIVE resolves as the scenario
// asserts (2 CP, the Attached unit fights next with Fights First).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatch } from '../src/core/index.ts';
import type { Action } from '../src/core/index.ts';
import { Phase } from '../src/state/schema.ts';
import { counterOffensiveOfferState } from './support/fight-offers.ts';

type Dict = { [k: string]: unknown };

test('COUNTER-OFFENSIVE offer: availableActions lists one USE per eligible unit (Attached unit folded, 19.01) and DECLINE', () => {
  const { ctx, state } = counterOffensiveOfferState();
  const fp = state.phase_state!.fight as Dict;
  assert.equal(fp.awaiting_counter_offensive, true);
  assert.equal(fp.counter_offensive_player, 1);
  const h = ctx.registry.get(Phase.FIGHT) as unknown as { availableActions(c: typeof ctx, s: typeof state): Dict[] };
  const acts = h.availableActions(ctx, state);
  assert.deepEqual(acts.map((a) => [a.type, a.unit_id ?? null, a.player]), [
    ['USE_COUNTER_OFFENSIVE', 'U_CUSTODIAN_GUARD_B', 1],
    ['USE_COUNTER_OFFENSIVE', 'U_TELEMON_HEAVY_DREADNOUGHT_I', 1],
    ['DECLINE_COUNTER_OFFENSIVE', null, 1],
  ]);
  assert.match(String(acts[0].description), /Custodian Guard \+ Blade Champion/);
});

test('COUNTER-OFFENSIVE offer: USE on the Attached unit spends 2 CP and hands it the activation with Fights First', () => {
  const { ctx, state } = counterOffensiveOfferState();
  assert.equal(state.players['1'].cp, 4);
  const r = dispatch(ctx, state, { type: 'USE_COUNTER_OFFENSIVE', unit_id: 'U_CUSTODIAN_GUARD_B', player: 1 } as Action);
  assert.ok(r.success, r.error);
  const fp = state.phase_state!.fight as Dict;
  assert.equal(fp.awaiting_counter_offensive, false);
  assert.equal(fp.active_fighter_id, 'U_CUSTODIAN_GUARD_B');
  assert.equal(state.players['1'].cp, 2);
  assert.equal((state.units.U_CUSTODIAN_GUARD_B.flags as Dict).fights_first, true);
});

test('COUNTER-OFFENSIVE offer: DECLINE closes it without spending CP', () => {
  const { ctx, state } = counterOffensiveOfferState();
  const r = dispatch(ctx, state, { type: 'DECLINE_COUNTER_OFFENSIVE', player: 1 } as Action);
  assert.ok(r.success, r.error);
  assert.equal((state.phase_state!.fight as Dict).awaiting_counter_offensive, false);
  assert.equal(state.players['1'].cp, 4);
});
