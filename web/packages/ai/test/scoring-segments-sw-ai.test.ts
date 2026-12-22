// SCORING segment replay of the 8 Space Wolves games (engine test/fixtures/replay-astartes/,
// session R1) with the AI installed per segment: the engine's per-phase segment replay
// (replayPhaseSegments) starts every SCORING segment from Godot's own state; each segment's
// context is the engine's default (segmentContext: Godot's seed counter, the recorded AI
// window decisions, the secondary deck stream) plus installAi with windowDecider: false, so the
// recorded stratagem-window decisions stay and the AI only answers the in-action questions
// (AiDecider) and the Command phase's pending secondary cards (SecondaryInteractionResponder:
// a_tempting_target, beacon), as Godot's AIPlayer did in the recording. Lives in the ai
// package because the engine cannot import the AI.
//
// The count is exact, per game and per segment: EXPECTED is this tree's (53/80). With Y6's
// fight work (faf9384e) and Y3's rebuildLeavingPhaseState (7b82f2a4) on top of epic-bell
// e67878f70 all 80 are exact (measured by R1): when that lands this test fails on the newly
// exact segments; set every EXPECTED entry to ALL (the assertion then pins 80/80).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyTokenLoadoutStamping, formatSegment, fromBundle, replayPhaseSegments, segmentContext } from '@w40k/engine/replay';
import type { ReplaySource } from '@w40k/engine/replay';
import type { LoadoutContext } from '@w40k/engine/data';
import { parseGodotJson, Phase } from '@w40k/engine/state';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { installAi } from '../src/driver/install.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any };

const ASTARTES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'engine', 'test', 'fixtures', 'replay-astartes');
const SW_GAMES = [
  'g25_mvw_take_and_hold_vs_purge_the_foe_3_4025',
  'g26_wvm_purge_the_foe_vs_reconnaissance_2_4026',
  'g28_wvc_disruption_vs_purge_the_foe_1_4028',
  'g33_mvw_priority_assets_vs_priority_assets_3_4033',
  'g36_wvc_take_and_hold_vs_reconnaissance_2_4036',
  'g38_wvw_disruption_vs_reconnaissance_1_4038',
  'g39_ovw_priority_assets_vs_reconnaissance_3_4039',
  'g44_wvc_priority_assets_vs_reconnaissance_2_4044',
];
/** The SCORING segments (by index) that replay exactly in this tree; every game has 10. */
const ALL = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const EXPECTED: { [game: string]: number[] } = {
  // 53/80 in this tree (epic-bell e67878f70, without Y3/Y6). The 27 others diverge on their
  // state hash or stop at a step the leaving-phase rebuild cannot set up yet: all exact with
  // Y6 faf9384e + Y3 7b82f2a4 (R1, 2026-12-22) -> every entry becomes ALL.
  g25_mvw_take_and_hold_vs_purge_the_foe_3_4025: ALL,
  g26_wvm_purge_the_foe_vs_reconnaissance_2_4026: [0, 4, 6, 7, 8, 9],
  g28_wvc_disruption_vs_purge_the_foe_1_4028: [0, 1, 5, 9],
  g33_mvw_priority_assets_vs_priority_assets_3_4033: [0, 1, 3, 5, 6, 8, 9],
  g36_wvc_take_and_hold_vs_reconnaissance_2_4036: [0, 1, 2, 6, 9],
  g38_wvw_disruption_vs_reconnaissance_1_4038: [0, 1, 2, 6, 8, 9],
  g39_ovw_priority_assets_vs_reconnaissance_3_4039: [0, 1, 4, 5, 6, 8, 9],
  g44_wvc_priority_assets_vs_reconnaissance_2_4044: [0, 1, 2, 3, 5, 6, 7, 8],
};

const data = loadAiData();
type CtxFor = NonNullable<Parameters<typeof replayPhaseSegments>[2]>['ctxFor'];
const ctxFor: CtxFor = (source, entry) => {
  const ctx = segmentContext(source, entry);
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  installAi(ctx, { mem, data, abilityEffects: ABILITY_EFFECTS, loadout: ctx.data.loadout as LoadoutContext, isAi: () => true, windowDecider: false });
  return ctx;
};

const total = { exact: 0, segments: 0 };

for (const id of SW_GAMES) {
  test(`SCORING segments of ${id} with the AI installed per segment`, (t) => {
    const B = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(join(ASTARTES, `${id}.json.gz`))))) as Obj;
    const source: ReplaySource = fromBundle(B, id);
    const rs = replayPhaseSegments(source, [Phase.SCORING], { beforeAction: (s) => void applyTokenLoadoutStamping(s), ctxFor }).get(Phase.SCORING) ?? [];
    for (const r of rs) t.diagnostic(formatSegment(r));
    assert.equal(rs.length, 10, 'ten SCORING segments (five battle rounds, two turns each)');
    const exact = rs.flatMap((r, i) => (r.status === 'exact' ? [i] : []));
    assert.deepEqual(exact, EXPECTED[id], rs.filter((r) => r.status !== 'exact').map(formatSegment).join('\n'));
    total.exact += exact.length;
    total.segments += rs.length;
  });
}

test('the 8 SW games: SCORING segments exact with the AI installed', () => {
  const want = Object.values(EXPECTED).reduce((n, e) => n + e.length, 0);
  assert.equal(total.segments, 80);
  assert.equal(total.exact, want);
});
