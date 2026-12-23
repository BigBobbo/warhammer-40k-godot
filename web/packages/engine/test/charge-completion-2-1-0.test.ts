// Exporter 2.1.0 records the phase-completing action (phaseCompleting, after the phase step it
// caused): the CHARGE segments of the SM/SW 2.1.0 corpus never INFER a completion (ChargePhase's
// unrecordedCompletion — the END_CHARGE / Heroic Intervention move rebuild — is a 2.0.0 path),
// and a stop raised inside a recorded completion names it as recorded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fromBundle, replaySegments } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { Phase } from '../src/state/schema.ts';

const DIR = fileURLToPath(new URL('./fixtures/replay-astartes/', import.meta.url));

test('2.1.0 CHARGE segments infer no completion; stops inside one say "recorded phase-completing"', () => {
  let segments = 0;
  let hiMoves = 0;
  for (const f of readdirSync(DIR).filter((x) => x.endsWith('.json.gz')).sort()) {
    const src = fromBundle(readReplayFile(DIR + f) as never, f);
    assert.equal(src.recordsPhaseCompletions, true, `${f}: an exporter 2.1.0 bundle`);
    hiMoves += src.steps.filter((s) => s.phaseCompleting === true && /HEROIC_INTERVENTION_MOVE$/.test(String(s.action?.type ?? ''))).length;
    for (const r of replaySegments(src, Phase.CHARGE, { beforeAction: (s) => void applyTokenLoadoutStamping(s), assistUnportedEntry: true })) {
      segments++;
      assert.equal(r.inferredActions ?? 0, 0, `${f} CHARGE#${r.segment}: inferred ${r.inferredActions}`);
      if (r.stop) assert.doesNotMatch(r.stop.detail, /unrecorded \w*HEROIC_INTERVENTION_MOVE inferred/, `${f} CHARGE#${r.segment}`);
    }
  }
  assert.ok(segments > 50 && hiMoves > 0, `${segments} segments, ${hiMoves} recorded HI moves`);
});
