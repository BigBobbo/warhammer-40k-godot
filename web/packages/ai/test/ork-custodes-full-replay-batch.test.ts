// Every Orks / Custodes game of the replay batch (engine test/fixtures/replay/: 14 codex games and
// 4 codex-free twins, exporter 2.1.0) replays COMPLETE and hash-exact in engine mode with the AI
// installed (support/full-replay-ai.ts): every action, phase change, RNG counter and extended hash.
// R1 first-divergence table, 2026-12-22: 18/18; in tree since checkpoint 7 (epic-bell cb866cb19).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatReport } from '@w40k/engine/replay';
import { bundlesIn, fullReplayWithAi } from './support/full-replay-ai.ts';

const FILES = bundlesIn('replay', /^(cf_)?g\d+_[co]v[co]_/);

test('the Orks / Custodes batch games are all here', () => {
  assert.equal(FILES.length, 18, FILES.join(', '));
});

for (const file of FILES) {
  test(`${file}: full replay with the AI installed is COMPLETE, hash-exact`, () => {
    const { report, bundle } = fullReplayWithAi('replay', file);
    assert.equal(report.stop, null, formatReport(report));
    assert.equal(report.actionsReplayed, bundle.actions.length);
    assert.equal(report.phaseChangesMatched, bundle.phase_events.length);
  });
}
