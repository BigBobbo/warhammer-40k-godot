// The when-drawn card prompts a human seat answers (seat/prompts.ts): only in the Command phase, the one phase
// whose validation takes RESOLVE_* (C1: a stale Beacon prompt answered after END_COMMAND was refused as
// "RESOLVE_BEACON_UNIT is not ported for this phase").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { secondaryInteractionChoices } from '../src/seat/prompts.ts';

const state = (phase: number) => ({
  meta: { phase },
  board: { objectives: [{ id: 'obj_nml_1', zone: 'no_mans_land' }, { id: 'obj_home_1', zone: 'player1' }] },
  secondary_missions: { player_state: { '1': { active: [{ id: 'a_tempting_target', pending_interaction: true, interaction_type: 'opponent_selects_objective' }] } } },
});

test('a pending when-drawn card: the responder answers it in the Command phase, never after it', () => {
  const cmd = secondaryInteractionChoices({} as never, state(Phase.COMMAND) as never, 2);
  assert.deepEqual(cmd.map((c) => c.action), [{ type: 'RESOLVE_TEMPTING_TARGET', player: 1, objective_id: 'obj_nml_1' }]);
  assert.deepEqual(secondaryInteractionChoices({} as never, state(Phase.MOVEMENT) as never, 2), [], 'stale after END_COMMAND');
});
