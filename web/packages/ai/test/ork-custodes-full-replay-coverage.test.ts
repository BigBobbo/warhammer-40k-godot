// The rule-coverage games (engine test/fixtures/replay-coverage/, rows g101-g126, R1: one Orks and one
// Custodes list per Codex 11e detachment the corpus never played; README.md there) in engine mode with
// the AI installed (support/full-replay-ai.ts). COMPLETE and hash-exact, except the pinned stops below.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatReport } from '@w40k/engine/replay';
import { bundlesIn, fullReplayWithAi } from './support/full-replay-ai.ts';

const FILES = bundlesIn('replay-coverage', /^g1[0-2]\d_/);
/**
 * Not yet COMPLETE (R1, 2026-12-23): the first stop and its owner. Tighten (remove) when fixed.
 *   g110 action 173: Orks DUBIOUS RESTRAINT (Taktikal Brigade), AI-chosen at movement_phase_end; the
 *        engine does not set units.U_KOMMANDOS_A.flags.ork11e_dubious_restraint (Z1).
 *   g118 action 102: Custodes IMPENETRABLE BASTION (Emperor's Chosen), AI-chosen at movement_phase_end;
 *        the engine does not set units.U_ALLARUS_CUSTODIANS_A.flags.cus11e_impenetrable_bastion (Z4).
 */
const STOPS: { [id: string]: { actions: number; reason: string } } = {
  g110: { actions: 173, reason: 'hash_mismatch' },
  g118: { actions: 102, reason: 'hash_mismatch' },
};

test('the 14 committed rule-coverage games are all here', () => {
  assert.equal(FILES.length, 14, FILES.join(', '));
  for (const id of Object.keys(STOPS)) assert.ok(FILES.some((f) => f.startsWith(`${id}_`)), id);
});

for (const file of FILES) {
  const want = STOPS[file.slice(0, 4)];
  test(`${file}: full replay with the AI installed is ${want ? `pinned at action ${want.actions}` : 'COMPLETE, hash-exact'}`, () => {
    const { report, bundle } = fullReplayWithAi('replay-coverage', file);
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
