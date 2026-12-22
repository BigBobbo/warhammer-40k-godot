// Charge / fight AI decisions against Godot (test/support/cf-decision-oracle.ts):
// every decision AIDecisionMaker made in a CHARGE / FIGHT stretch of the
// committed replay bundles, re-made by the TS decider on the same state with
// the same available actions, must be bit-exact (thinking / record keys aside).
//
// Codex-free games (godot-ai-charge-fight.json.gz): exact, in both memory
// modes; carry mode also checks the AI statics before every decision.
// Codex games (godot-ai-charge-fight-codex.json.gz): no decision may differ;
// the only misses allowed are the two paths not on this branch yet (fight-phase
// faction stratagems, owner U/AI4; AIPlayer's ability re-roll handler, AI4).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CF_GOLDENS, CF_GOLDENS_CODEX, loadCfGoldens, runCfDecisionOracle, summarize, type DecisionCheck } from './support/cf-decision-oracle.ts';
import type { Obj } from './support/cf-oracle.ts';

const quiet = (): void => {};
const show = (bad: readonly DecisionCheck[]): string => bad.slice(0, 5).map((c) => `#${c.index} ${c.kind} ${c.type}: ${c.detail.slice(0, 300)}`).join('\n');

const cf = loadCfGoldens(CF_GOLDENS);
test('charge / fight goldens fixture is present (codex-free)', () => assert.ok(cf, CF_GOLDENS));

for (const mode of ['inject', 'carry'] as const) {
  const totals = { n: 0, godot: 0, recorded: 0 };
  for (const entry of ((cf?.bundles ?? []) as Obj[])) {
    test(`cf decisions == Godot (${mode}): ${String(entry.file)}`, () => {
      const checks = runCfDecisionOracle(entry, { mode, log: quiet });
      const s = summarize(checks);
      totals.n += s.n; totals.godot += s.godot; totals.recorded += s.recorded;
      assert.equal(s.threw, 0, show(checks.filter((c) => c.stopped !== undefined)));
      assert.equal(s.godot, s.n, show(checks.filter((c) => !c.matchesGodot)));
      // TS differs from the recorded action exactly where Godot's own first decision did (it failed validation; AIPlayer fell back).
      assert.deepEqual(checks.filter((c) => c.matchesRecorded !== c.godotMatchesRecorded).map((c) => c.index), []);
      if (mode === 'carry') assert.equal(s.memory, s.n, show(checks.filter((c) => c.memoryMatches !== true)));
    });
  }
  test(`cf decisions == Godot (${mode}): totals`, () => {
    assert.deepEqual(totals, { n: 1111, godot: 1111, recorded: 1083 });
  });
}

const codex = loadCfGoldens(CF_GOLDENS_CODEX);
test('charge / fight goldens fixture is present (codex)', () => assert.ok(codex, CF_GOLDENS_CODEX));
const NOT_ON_BRANCH = [/^threw: NOT-PORTED \(U \(codex \/ faction & unit abilities\)\): AIDecisionMaker\.evaluate_proactive_faction_stratagems \(fight\)/, /^threw: reactive ability_reroll: /];
const codexTotals = { n: 0, godot: 0 };
for (const entry of ((codex?.bundles ?? []) as Obj[])) {
  test(`codex decisions: none differs from Godot: ${String(entry.file)}`, () => {
    const checks = runCfDecisionOracle(entry, { mode: 'inject', log: quiet });
    const s = summarize(checks);
    codexTotals.n += s.n; codexTotals.godot += s.godot;
    const wrong = checks.filter((c) => !c.matchesGodot && !NOT_ON_BRANCH.some((re) => re.test(c.detail)));
    assert.deepEqual(wrong.map((c) => c.index), [], show(wrong));
  });
}
test('codex decisions: totals', () => {
  assert.equal(codexTotals.n, 4678);
  assert.ok(codexTotals.godot >= 4298, `matched ${codexTotals.godot}`);
});
