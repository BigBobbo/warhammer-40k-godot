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
// games never opened with an offer, ctx built per unit as the phases build it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coverageBundles, loadGz, runCoverageGoldens, STRATAGEM_COVERAGE_GOLDENS, STRATAGEM_COVERAGE_PHASE_ENTRY_GOLDENS, STRATAGEM_COVERAGE_SYNTH_GOLDENS } from './support/stratagem-coverage-goldens.ts';

const fixtures = [
  { name: 'recorded windows + proactive', golden: loadGz(STRATAGEM_COVERAGE_GOLDENS), min: 100 },
  // --mode=synth: movement_phase_start, enemy_ended_move, enemy_selected_to_fall_back, unit_ended_*_move,
  // ingress, charge windows, fight pile-in / consolidate / enemy_targets_unit_fight / enemy_has_fought,
  // battle_shock_step_start and the unit_destroyed / enemy_unit_has_attacked / unit_battle_shocked events.
  { name: 'synthesized windows', golden: loadGz(STRATAGEM_COVERAGE_SYNTH_GOLDENS), min: 100 },
  // fight_phase_start / phase_start: decided while the phase is entered, before its phase event, so the
  // state's meta.phase is poked to the window's phase (every 3rd record).
  { name: 'phase-entry windows', golden: loadGz(STRATAGEM_COVERAGE_PHASE_ENTRY_GOLDENS), min: 1 },
];
test('AI stratagem coverage goldens fixtures are present', () => assert.ok(fixtures.every((f) => f.golden !== null)));

for (const { name, golden, min } of fixtures) for (const bundle of golden === null ? [] : coverageBundles(golden)) {
  test(`Ork / Custodes stratagem answers (every detachment, ${name}) == Godot: ${bundle}`, () => {
    const checks = runCoverageGoldens(golden!, bundle);
    assert.ok(checks.length >= min, `only ${checks.length} calls`);
    assert.deepEqual(checks.filter((c) => !c.ok).slice(0, 10).map((c) => `s${c.sample} c${c.call} ${c.detachment}/${c.variant} ${c.window} [${c.offered.join(', ')}]: ${c.detail}`), []);
    assert.deepEqual(checks.filter((c) => c.offersDetail !== '').slice(0, 10).map((c) => `s${c.sample} ${c.detachment}/${c.variant} ${c.window}: ${c.offersDetail}`), []);
  });
}
