// randomPolicy: after a rejection it does not offer the rejected action again (the runner undoes
// it, so the state is the same), and with every legal action rejected it has nothing (null).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomPolicy } from '../src/policy.ts';
import type { DecisionView } from '../src/policy.ts';
import { policyRng } from '../src/seeds.ts';

const LEGAL = [{ type: 'CONFIRM_UNIT_MOVE' }, { type: 'RESET_UNIT_MOVE' }, { type: 'REMAIN_STATIONARY' }];
const view = (attempt: number): DecisionView => ({ ctx: {} as never, state: {} as never, player: 1, key: [1, 1, 7, 0], step: 0, rng: () => policyRng(7, [1, 1, 7, 0, attempt]), legal: () => LEGAL });

test('randomPolicy never re-offers an action rejected in the same state, and stops (null) when all were rejected', () => {
  const p = randomPolicy();
  const seen = new Set<string>();
  for (let attempt = 0; attempt < LEGAL.length; attempt++) {
    const a = p.decide(view(attempt))!;
    assert.ok(!seen.has(String(a.type)), `re-offered ${String(a.type)}`);
    seen.add(String(a.type));
    p.feedback!(a, { success: false, error: 'refused' });
  }
  assert.equal(seen.size, LEGAL.length);
  assert.equal(p.decide(view(LEGAL.length)), null, 'every legal action rejected: nothing left');
  // An accepted action clears the memory: the next state's list is offered whole again.
  p.feedback!(LEGAL[0], { success: true });
  assert.ok(p.decide(view(0)) !== null);
});
