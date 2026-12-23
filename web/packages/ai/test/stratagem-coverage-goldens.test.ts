// Orks / Custodes stratagem AI parity for EVERY detachment (session AI1): the recorded games play
// only five detachments, so most detachment stratagems are never offered there (R1's
// .llm/orks-custodes-rule-coverage.md: 9 of 81 fire). Fixture:
// 40k/tools/parity/export_ai_stratagem_coverage_goldens.gd over the recorded Orks / Custodes
// bundles, with the decider's detachment swapped to each of its codex's (and a 6 CP + gating
// keywords variant): Godot's AIDecisionMaker answers at every recorded AI window decision
// (recorded ctx, offers recomputed on the swapped state; then each offer alone) and the proactive
// Command / Movement / Fight passes at every phase entry. The TS AI must answer each call as Godot
// did, and the TS engine must offer the same ids (getAllWindowOffers). See
// test/support/stratagem-coverage-goldens.ts. The Shooting phase has its own fixture
// (shooting-window-goldens.test.ts). A second fixture (--mode=synth) asks the windows the recorded
// games never opened with an offer, ctx built per unit as the phases build it; more fixtures cover
// fight_phase_start / phase_start, R1's coverage games and really destroyed / battle-shocked units
// (STRATAGEM_COVERAGE_FIXTURES).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coverageBundles, loadGz, runCoverageGoldens, STRATAGEM_COVERAGE_FIXTURES } from './support/stratagem-coverage-goldens.ts';

const fixtures = STRATAGEM_COVERAGE_FIXTURES.map((f) => ({ ...f, golden: loadGz(f.file) }));
test('AI stratagem coverage goldens fixtures are present', () => assert.deepEqual(fixtures.filter((f) => f.golden === null).map((f) => f.file), []));

for (const { name, golden, min } of fixtures) for (const bundle of golden === null ? [] : coverageBundles(golden)) {
  test(`Ork / Custodes stratagem answers (every detachment, ${name}) == Godot: ${bundle}`, () => {
    const checks = runCoverageGoldens(golden!, bundle);
    assert.ok(checks.length >= min, `only ${checks.length} calls`);
    assert.deepEqual(checks.filter((c) => !c.ok).slice(0, 10).map((c) => `s${c.sample} c${c.call} ${c.detachment}/${c.variant} ${c.window} [${c.offered.join(', ')}]: ${c.detail}`), []);
    assert.deepEqual(checks.filter((c) => c.offersDetail !== '').slice(0, 10).map((c) => `s${c.sample} ${c.detachment}/${c.variant} ${c.window}: ${c.offersDetail}`), []);
  });
}
