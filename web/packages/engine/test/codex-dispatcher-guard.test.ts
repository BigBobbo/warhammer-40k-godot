// The unported-offer guard (CodexStratagemGroup.ported): a row Godot implements (its
// registry's IMPLEMENTED) that the TS group has not ported raises UnportedRuleError at its
// first use, instead of answering like an unknown row — e.g. a rule switch that falls
// through to "no targets", which would open the window without the offer Godot builds
// (a silent divergence). Groups that declare nothing behave as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexDispatcher } from '../src/codex/dispatcher.ts';
import type { CodexStratagemGroup } from '../src/codex/dispatcher.ts';
import { UnportedRuleError } from '../src/phases/unported.ts';

type Obj = { [key: string]: any };
const env = {} as never;
const row = (csv: string): Obj => ({ csv_id: csv, name: csv.toUpperCase(), effects: [{ type: 'custom:test11e' }] });

/** A group whose rule functions answer every row (a switch with a default), like a partly ported group. */
function group(ported?: string[]): CodexStratagemGroup {
  return {
    name: 'TestCodexFight',
    ids: ['ported-one', 'missing-one', 'not-in-godot'],
    implemented: { 'ported-one': true, 'missing-one': true, 'not-in-godot': false },
    ...(ported !== undefined ? { ported } : {}),
    eligibleTargets: (_e, strat) => (strat.csv_id === 'ported-one' ? [{ unit_id: 'U_A' }] : []),
    validate: () => ({ ok: true }),
    apply: () => [],
    aiScore: () => 1.0,
  };
}
const dispatcher = (g: CodexStratagemGroup) => new CodexDispatcher({ key: 'test', label: 'Test codex', script: 'TestCodex11e', marker: 'custom:test11e', groups: [g], item: '9.9 Test stratagems' });

test('a Godot-implemented row the group has not ported raises at its first use, naming it', () => {
  const d = dispatcher(group(['ported-one']));
  assert.deepEqual(d.eligibleTargets(env, row('ported-one'), 1, 'w', {}), [{ unit_id: 'U_A' }], 'a ported row answers');
  const named = (e: unknown): boolean => e instanceof UnportedRuleError && /MISSING-ONE/.test(String((e as Error).message)) && /missing-one/.test(String((e as Error).message)) && /TestCodex11e/.test(String((e as Error).message));
  assert.throws(() => d.eligibleTargets(env, row('missing-one'), 1, 'w', {}), named, 'window offer: raises instead of offering nothing');
  assert.throws(() => d.validate(env, row('missing-one'), 1, 'U_A', {}), named, 'validate');
  assert.throws(() => d.apply(env, row('missing-one'), 'U_A', {}), named, 'apply');
  assert.throws(() => d.aiScore(env, row('missing-one'), 1, 'U_A', 'w', {}), named, 'AI score');
  assert.deepEqual(d.eligibleTargets(env, row('not-in-godot'), 1, 'w', {}), [], 'a row Godot does not implement: no offer, no error (as Godot)');
});

test('a group that declares no ported list behaves as before (no guard)', () => {
  const d = dispatcher(group());
  assert.deepEqual(d.eligibleTargets(env, row('missing-one'), 1, 'w', {}), []);
  assert.deepEqual(d.validate(env, row('missing-one'), 1, 'U_A', {}), { ok: true });
});
