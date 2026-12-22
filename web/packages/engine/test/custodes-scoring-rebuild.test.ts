// SCORING segments of the exporter 2.1.0 Custodes v Space Wolves games (replay-astartes g28 / g36 /
// g44): each enters by completing FIGHT, so the FIGHT members are rebuilt by re-entering FIGHT from
// Godot's state after its entry step. That state already holds the ka'tah the AI used at
// fight_phase_start (g28 #74 / #75: DACATARAI on Custodian Guard A and B), and the re-entry must
// not see them as active (a ka'tah already active is not offered again): it starts from the entry
// step's writes reverted (Y3 + Z3, rebuildLeavingPhaseState). The ka'tah eligibility itself is
// Godot's (custodes-window-oracle.test.ts: every recorded window of these games, cards exact).
// Pinned: every FIGHT rebuild succeeds; g28 SCORING#4 (the R1 stop: "COMMAND after END_SCORING")
// is exact; the other stops are AI4's secondary-mission interaction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '../src/state/index.ts';
import { toReplaySource } from '../src/replay/source.ts';
import { formatSegment, replaySegments, segmentContext } from '../src/replay/segments.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { Phase } from '../src/state/schema.ts';

const DIR = new URL('./fixtures/replay-astartes/', import.meta.url);
const AI4 = /AIPlayer\._on_secondary_requires_interaction/;
const GAMES = ['g28_wvc_disruption_vs_purge_the_foe_1_4028.json.gz', 'g36_wvc_take_and_hold_vs_reconnaissance_2_4036.json.gz', 'g44_wvc_priority_assets_vs_reconnaissance_2_4044.json.gz'];

for (const f of GAMES) {
  test(`Custodes 2.1.0 SCORING segments: ${f.split('_')[0]} — every FIGHT rebuild succeeds (ka'tah used at fight_phase_start reverted), the other stops are AI4's`, () => {
    const src = toReplaySource(parseGodotJson(gunzipSync(readFileSync(new URL(f, DIR))).toString('utf8')) as never, f);
    let exact = 0;
    const reps = replaySegments(src, Phase.SCORING, { ctxFor: segmentContext, beforeAction: (s) => applyTokenLoadoutStamping(s) });
    for (const r of reps) {
      if (r.entry.fromPhase === Phase.FIGHT) assert.equal(r.leavingLocal, 'rebuilt', `${formatSegment(r)}: ${JSON.stringify(r.leavingLocalStop)}`);
      if (r.status === 'exact') exact++;
      else assert.match(String(r.stop?.detail ?? ''), AI4, formatSegment(r));
    }
    if (f.startsWith('g28')) assert.equal(reps[4].status, 'exact', `g28 SCORING#4 (window #74 DACATARAI on Custodian Guard A): ${formatSegment(reps[4])}`);
    console.log(`${f}: ${exact} / ${reps.length} SCORING segments exact`);
  });
}
