// Charge / fight AI decisions against Godot on the 14 codex games (Orks /
// Custodes; godot-ai-charge-fight-codex.json.gz, the exporter run with --only=g).
// Same checks as test/cf-decision-oracle.test.ts: every decision bit-exact in
// both memory modes, AI statics equal before every decision in carry mode, and
// TS differs from the recorded action exactly where Godot's own first decision did.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CF_GOLDENS_CODEX, loadCfGoldens, runCfDecisionOracle, summarize, type DecisionCheck } from './support/cf-decision-oracle.ts';
import type { Obj } from './support/cf-oracle.ts';

const quiet = (): void => {};
const show = (bad: readonly DecisionCheck[]): string => bad.slice(0, 5).map((c) => `#${c.index} ${c.kind} ${c.type}: ${c.detail.slice(0, 300)}`).join('\n');

const codex = loadCfGoldens(CF_GOLDENS_CODEX);
test('charge / fight goldens fixture is present (codex)', () => assert.ok(codex, CF_GOLDENS_CODEX));

for (const mode of ['inject', 'carry'] as const) {
  const totals = { n: 0, godot: 0, recorded: 0 };
  for (const entry of ((codex?.bundles ?? []) as Obj[])) {
    test(`codex decisions == Godot (${mode}): ${String(entry.file)}`, () => {
      const checks = runCfDecisionOracle(entry, { mode, log: quiet });
      const s = summarize(checks);
      totals.n += s.n; totals.godot += s.godot; totals.recorded += s.recorded;
      assert.equal(s.threw, 0, show(checks.filter((c) => c.stopped !== undefined)));
      assert.equal(s.godot, s.n, show(checks.filter((c) => !c.matchesGodot)));
      assert.deepEqual(checks.filter((c) => c.matchesRecorded !== c.godotMatchesRecorded).map((c) => c.index), []);
      if (mode === 'carry') assert.equal(s.memory, s.n, show(checks.filter((c) => c.memoryMatches !== true)));
    });
  }
  test(`codex decisions == Godot (${mode}): totals`, () => {
    assert.equal(totals.n, 4678);
    assert.equal(totals.godot, 4678);
  });
}
