// The Orks / Custodes coverage games in engine test/fixtures/replay-extra/ (R1, exporter 2.1.0):
// g68 (Guardians of the Throne vs Orks: Sweeping Advance, the Custodes phase_end window), g70-g73
// (from FORMATIONS, Battlewagons with Firing Deck: disembarks, the Orks assault disembark /
// READIED BRAWLERS, lazy loadout stamping), g75, g77 and g79, g80 (Null Maiden Vigil: PURGATION
// SWEEP on Witchseeker Squads) and g83 (Lions of the Emperor, Allarus on the table) replay COMPLETE and hash-exact in engine
// mode with the AI installed (support/full-replay-ai.ts). g74 and g76 are manifest-only
// (replay-extra/MANIFEST.json); both also replayed COMPLETE from R1's local copies (872/872,
// 858/858). R1's first-divergence table, 2026-12-22 (with AI4 b65d3ec6a, Y3 f58beeef, Z1 e70f0e9f8,
// Z3 a0aede769).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatReport } from '@w40k/engine/replay';
import { bundlesIn, fullReplayWithAi } from './support/full-replay-ai.ts';

const FILES = bundlesIn('replay-extra', /^g(68|7[0-7]|79|80|83)_/);

test('the replay-extra Orks / Custodes games are all here', () => {
  assert.deepEqual(FILES.map((f) => f.slice(0, 3)), ['g68', 'g70', 'g71', 'g72', 'g73', 'g75', 'g77', 'g79', 'g80', 'g83']);
});

for (const file of FILES) {
  test(`${file}: full replay with the AI installed is COMPLETE, hash-exact`, () => {
    const { report, bundle } = fullReplayWithAi('replay-extra', file);
    assert.equal(report.stop, null, formatReport(report));
    assert.equal(report.actionsReplayed, bundle.actions.length);
    assert.equal(report.phaseChangesMatched, bundle.phase_events.length);
  });
}
