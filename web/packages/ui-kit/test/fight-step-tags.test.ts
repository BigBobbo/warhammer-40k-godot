// FightController's step-section tags and waiting note in the Pile In / Consolidate prompt (Y6 for the phone: the
// board panel's #fight-step section is under this prompt there): forms.fightStepTags + promptHtml's tag / waitingText.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fightStepTags } from '../src/forms.ts';
import { promptHtml } from '../src/prompt.ts';
import type { DecisionRequest } from '../src/prompt.ts';
import type { State } from '../src/model.ts';

test('fightStepTags: Pile In [Engaged] / [Charged] from the step data, and the waiting note; none outside the step', () => {
  const state = { meta: { phase: 10 }, units: {}, phase_state: { fight: { pile_in_step_11e: 1, _pending_pile_in_step_data: { piling_in_player: 2, eligible_units: { U_A: { name: 'Boyz', engaged: true }, U_B: { name: 'Stormboyz', engaged: false } } } } } } as unknown as State;
  const t = fightStepTags(undefined, state, 'PILE_IN', ['U_A', 'U_B', 'U_X']);
  assert.deepEqual(t.tags, { U_A: 'Engaged', U_B: 'Charged' });
  assert.equal(t.waiting?.(2), 'Waiting for Player 2 to finish their pile-in moves...');
  const overrun = fightStepTags(undefined, { ...state, phase_state: { fight: { pile_in_step_11e: 2 } } } as unknown as State, 'PILE_IN', ['U_A']);
  assert.deepEqual(overrun, { tags: {}, waiting: null }, 'the 12.06 overrun pile-in is not the step');
  assert.deepEqual(fightStepTags(undefined, state, 'CONSOLIDATE', ['U_A']), { tags: {}, waiting: null });
});

test('promptHtml: a board option shows its [tag]; the other seat sees the waiting text', () => {
  const req: DecisionRequest = {
    key: 'k', dialog: 'PileInDialog', variant: 'board', player: 1, title: 'Pile in', waitingText: 'Waiting for Player 1 to finish their pile-in moves...',
    options: [{ id: 'o', label: 'Pile in: Boyz', tag: 'Engaged', action: { type: 'PILE_IN', unit_id: 'U_A' }, board: { kind: 'pile_in', unitId: 'U_A', player: 1, maxInches: 3, notes: [], action: () => ({ type: 'PILE_IN' }), validate: () => ({ valid: true, errors: [] }) } as never }],
  };
  const mine = promptHtml(req, 1).html;
  assert.match(mine, /data-uk-tag="Engaged">Pile in: Boyz <span class="uk-step-tag">\[Engaged\]<\/span><\/button>/);
  const theirs = promptHtml(req, 2).html;
  assert.match(theirs, /<div class="uk-waiting">Waiting for Player 1 to finish their pile-in moves\.\.\.<\/div>/);
  const plain = promptHtml({ ...req, waitingText: undefined }, 2).html;
  assert.match(plain, /Waiting for Player 1…/, 'other prompts keep the short note');
});
