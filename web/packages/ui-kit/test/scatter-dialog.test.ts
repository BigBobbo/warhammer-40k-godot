// ScatterDialog (MovementController._on_scatter_opportunity, dialogs/ScatterDialog.gd) from the state alone: the reacting
// player's "Scatter! Available - Player N" card — one 'Scatter! (6" move)' per eligible unit (USE_SCATTER {payload.unit_id})
// and Decline (DECLINE_SCATTER); nothing when no Scatter! decision is open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { scatterRequest } from '../src/forms.ts';
import type { State } from '../src/model.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- hand-built state JSON
type Dict = { [k: string]: any };

const state = (awaiting: boolean): State => ({
  meta: { phase: Phase.MOVEMENT, active_player: 1, battle_round: 2 },
  units: {
    U_GUARD: { id: 'U_GUARD', owner: 1, meta: { name: 'Custodian Guard' }, models: [] },
    U_GROT_TANKS: { id: 'U_GROT_TANKS', owner: 2, meta: { name: 'Grot Tanks' }, models: [] },
  },
  players: { '1': { cp: 3 }, '2': { cp: 3 } },
  phase_state: { movement: { _awaiting_scatter: awaiting, _scatter_player: 2, _scatter_eligible_units: [{ unit_id: 'U_GROT_TANKS', unit_name: 'Grot Tanks', via_stratagem: false }], _scatter_trigger_unit_id: 'U_GUARD' } },
} as Dict as State);

test('the Scatter! card: Player 2, one Scatter! (6" move) per eligible unit, Decline', () => {
  const req = scatterRequest({} as never, state(true));
  assert.ok(req);
  assert.equal(req!.dialog, 'ScatterDialog');
  assert.equal(req!.player, 2);
  assert.equal(req!.title, 'Scatter! Available - Player 2');
  assert.match(req!.body ?? '', /Enemy unit Custodian Guard just ended a move within 9"/);
  assert.deepEqual(req!.options.map((o) => [o.label, o.group, o.action.type, (o.action.payload as Dict).unit_id]), [['Scatter! (6" move)', 'Grot Tanks', 'USE_SCATTER', 'U_GROT_TANKS']]);
  assert.equal(req!.decline?.action.type, 'DECLINE_SCATTER');
});

test('no card when no Scatter! decision is open', () => {
  assert.equal(scatterRequest({} as never, state(false)), null);
});
