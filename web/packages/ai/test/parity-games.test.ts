// Fast CI subset of the AI parity check (scripts/parity-games.ts, .llm/ai-parity-report.md):
// the TS AI plays one recorded Godot AI-vs-AI game (both seats, from Godot's initial state
// and seeds) and must end in Godot's final state (hash, VP, winner, window decisions). Where
// a phase on the way is not playable yet in this tree (an unported handler or rule), the
// game must stop with the owner's NotPortedError / UnportedRuleError: reported, not hidden.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parityGame } from '../scripts/parity-games.ts';

const BUNDLE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'engine', 'test', 'fixtures', 'replay', 'cf_g06_cvc_priority_assets_vs_reconnaissance_1_4006.json.gz');

test('parity: the TS AI replays Godot game cf_g06 exactly (or stops at an owned unported rule)', (t) => {
  const g = parityGame(BUNDLE);
  if (!g.complete) {
    assert.match(g.stop, /NotPortedError|UnportedRuleError|NOT-PORTED|unported/, g.stop);
    t.diagnostic(`not playable to the end in this tree yet: ${g.stop.slice(0, 200)}`);
    return;
  }
  assert.equal(g.hashMatch, true, `final state differs from Godot's; first divergence ${JSON.stringify(g.firstDivergence)}`);
  assert.deepEqual(g.ts?.vp, g.godot.vp);
  assert.equal(g.ts?.winner, g.godot.winner);
  assert.equal(g.ts?.windowsUsed, g.godot.windowsUsed);
  t.diagnostic(`identical to Godot: VP ${g.godot.vp.join('-')}, ${g.godot.windowsUsed} windows used, ${g.ms.toFixed(0)} ms`);
});
