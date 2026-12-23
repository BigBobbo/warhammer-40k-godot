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

const FILES = bundlesIn('replay-extra', /^g(68|7[0-7]|79|80|83|1[0-2]\d)_/);
/**
 * Coverage games not yet COMPLETE (R1, 2026-12-23): the first stop and its owner. Tighten (remove)
 * when the owner lands the fix.
 *   g110 action 173: Orks DUBIOUS RESTRAINT (Taktikal Brigade) chosen at movement_phase_end; the
 *        engine does not set units.U_KOMMANDOS_A.flags.ork11e_dubious_restraint (Z1).
 *   g118 action 102: Custodes IMPENETRABLE BASTION (Emperor's Chosen) at movement_phase_end; the
 *        engine does not set units.U_ALLARUS_CUSTODIANS_A.flags.cus11e_impenetrable_bastion (Z4).
 */
const STOPS: { [id: string]: { actions: number; reason: string } } = {
  g110: { actions: 173, reason: 'hash_mismatch' },
  g118: { actions: 102, reason: 'hash_mismatch' },
};

test('the replay-extra Orks / Custodes games are all here', () => {
  assert.deepEqual(FILES.map((f) => f.slice(0, 3)).filter((x) => !/^g1\d/.test(x)), ['g68', 'g70', 'g71', 'g72', 'g73', 'g75', 'g77', 'g79', 'g80', 'g83']);
  assert.equal(FILES.filter((f) => /^g1\d\d_/.test(f)).length, 14, 'the 14 committed rule-coverage games');
});

for (const file of FILES) {
  test(`${file}: full replay with the AI installed is COMPLETE, hash-exact (or at its pinned stop)`, () => {
    const { report, bundle } = fullReplayWithAi('replay-extra', file);
    const want = STOPS[file.slice(0, 4)];
    if (want !== undefined) {
      assert.equal(report.actionsReplayed, want.actions, formatReport(report));
      assert.equal(report.stop?.reason, want.reason, formatReport(report));
      return;
    }
    assert.equal(report.stop, null, formatReport(report));
    assert.equal(report.actionsReplayed, bundle.actions.length);
    assert.equal(report.phaseChangesMatched, bundle.phase_events.length);
  });
}
