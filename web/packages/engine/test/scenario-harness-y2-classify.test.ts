// The scenario classifier's "mutates" check (Y2): container methods on a snippet's OWN literal containers are not
// game mutations (a Label tree walk, an ItemList read), the same methods on anything else still are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Scenario, ScenarioStep } from './support/scenarios/harness.ts';
import { classifyStep, gameMembers } from './support/scenarios/classify.ts';
import { parseScript } from './support/scenarios/gdscript.ts';

const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));
const scenario = (id: string): Scenario & { steps: ScenarioStep[] } => JSON.parse(readFileSync(SP + id + '.json', 'utf8'));

test('own literal containers: append / pop_front are not game members', () => {
  const m = gameMembers(parseScript('var q = [tree.root]\nvar found := []\nwhile not q.is_empty():\n\tvar c = q.pop_front()\n\tfound.append(c.text)\n\tfor ch in c.get_children():\n\t\tq.append(ch)\nreturn found.size()', true));
  assert.ok(!m.has('append') && !m.has('pop_front'));
  assert.ok(m.has('get_children') && m.has('text'));
});

test('the same methods on a non-literal (an alias of game state, a re-assigned local) still count', () => {
  assert.ok(gameMembers(parseScript('var ms = GameState.state.units\nms.erase("U_A")\nreturn true', true)).has('erase'));
  assert.ok(gameMembers(parseScript('var a = []\na = GameState.state.board.objectives\na.append(1)\nreturn true', true)).has('append'));
  assert.ok(gameMembers(parseScript('var q = [tree.root]\nvar c = q.pop_front()\nc.queue_free()\nreturn true', true)).has('queue_free'));
});

test('ork11e_enh_ardboyz step 7 (Label walk) and ork11e_det_da_big_hunt step 26 (ItemList read) are UI reads, not mutating cuts', () => {
  assert.equal(classifyStep(scenario('ork11e_enh_ardboyz').steps[7]).cls, 'ui_read');
  assert.equal(classifyStep(scenario('ork11e_enh_ardboyz').steps[11]).cls, 'ui_read');
  assert.equal(classifyStep(scenario('ork11e_det_da_big_hunt').steps[26]).cls, 'ui_read');
});
