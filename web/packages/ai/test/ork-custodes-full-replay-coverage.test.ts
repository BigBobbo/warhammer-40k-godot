// The rule-coverage games (engine test/fixtures/replay-coverage/, rows g101-g152, R1: one Orks and one
// Custodes list per Codex 11e detachment the corpus never played; README.md there) in engine mode with
// the AI installed (support/full-replay-ai.ts). COMPLETE and hash-exact, except the pinned stops below.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatReport } from '@w40k/engine/replay';
import { bundlesIn, fullReplayWithAi } from './support/full-replay-ai.ts';

const FILES = bundlesIn('replay-coverage', /^g1[0-5]\d_/);
/**
 * Not yet COMPLETE: the first stop and its owner. Tighten (remove) when fixed. Empty since cp14
 * (Z4's movement/end.ts fix, the form of Z1's b179e9dc7): g110 / g136 (Orks DUBIOUS RESTRAINT) and
 * g118 / g131 / g144 (Custodes IMPENETRABLE BASTION), AI-chosen at movement_phase_end, were pinned at
 * actions 173 / 409 / 102 / 277 / 255 before it.
 */
const STOPS: { [id: string]: { actions: number; reason: string } } = {};

test('the 21 committed rule-coverage games are all here', () => {
  assert.equal(FILES.length, 21, FILES.join(', '));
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
