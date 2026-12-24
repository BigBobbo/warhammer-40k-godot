// Y1's human-game gap (seq 349): once a Rapid Ingress unit is chosen, a room keeps the decision open until the unit is
// placed, and the engine refuses USE / DECLINE then; the board offers no stale USE / DECLINE buttons (only "Set up").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decisionAnswers } from '../src/flows.ts';
import type { Decision, Dict } from '../src/flows.ts';

const d: Decision = { kind: 'rapid_ingress', player: 2, data: { eligible_units: [{ unit_id: 'U_A', unit_name: 'A' }] } };
const ok = (): { valid: boolean } => ({ valid: true });

test('rapid_ingress: the USE / DECLINE rows while nothing is chosen, none once a unit waits to be set up', () => {
  const before: Dict = { units: { U_A: { owner: 2, meta: {} } }, phase_state: { movement: {} } };
  assert.deepEqual(decisionAnswers(ok, [], d, before).map((a) => a.type), ['USE_RAPID_INGRESS', 'DECLINE_RAPID_INGRESS']);
  const chosen: Dict = { units: { U_A: { owner: 2, meta: {} } }, phase_state: { movement: { _rapid_ingress_unit_id: 'U_A', _rapid_ingress_player: 2 } } };
  assert.deepEqual(decisionAnswers(ok, [], d, chosen), []);
});
