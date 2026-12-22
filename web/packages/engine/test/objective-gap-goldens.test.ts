// MissionManager.model_gap_to_objective_range_px / model_distance_to_objective_px
// parity (edition 11): test/fixtures/godot-objective-gap-goldens.json.gz, written
// by 40k/tools/parity/export_objective_gap_goldens.gd from Godot's REAL
// MissionManager over the committed replay bundles' snapshots (sampled pairs,
// one snapshot in full) plus synthetic models of every base shape at seeded
// random positions on each bundle's initial board. Every value compares with
// === (the px values the AI objective evaluator reads; they were an ulp off when
// computed as inches * 40).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { oracleBundleUrl } from './support/bundle-path.ts';
import { modelDistanceToObjectivePx, modelGapToObjectiveRangePx, modelInObjectiveRange } from '../src/missions/objectiveRange.ts';
import { stateTerrainPieces } from '../src/missions/util.ts';
import type { Dict } from '../src/missions/index.ts';

const gz = (url: URL): any => JSON.parse(gunzipSync(readFileSync(url)).toString('utf8'));
const G = gz(new URL('./fixtures/godot-objective-gap-goldens.json.gz', import.meta.url));

test('golden: exported from Godot at edition 11, every bundle, both case kinds', () => {
  assert.equal(G.format, 'w40k-objective-gap-goldens');
  assert.equal(G.edition, 11);
  assert.ok(G.bundles.length >= 17);
  for (const k of ['snap', 'synth']) assert.ok(G.cases.some((c: Dict) => c.kind === k), k);
});

const bundles = new Map<string, any>();
function snapshot(file: string, key: string): Dict {
  if (!bundles.has(file)) {
    // Snapshots are addressed by index: the 2.0.0 recording the goldens were exported against wins (oracleBundleUrl).
    const u = oracleBundleUrl(file);
    if (u === null) throw new Error(`bundle not found: ${file}`);
    bundles.set(file, gz(u));
  }
  const b = bundles.get(file);
  return key === 'initial' ? b.initial_snapshot : key === 'final' ? b.final_snapshot : b.snapshots[key];
}

for (const file of G.bundles as string[]) {
  test(`gap / distance px: ${file}`, () => {
    let n = 0;
    const bad: string[] = [];
    for (const c of G.cases as Dict[]) {
      if (c.bundle !== file) continue;
      const st = snapshot(file, c.snapshot);
      const feats = stateTerrainPieces(st);
      const objs = new Map<string, Dict>((st.board.objectives ?? []).map((o: Dict) => [String(o.id), o]));
      for (const [uid, mi, oid, gap, dist, inRange] of c.pairs as [string, number, string, number, number, boolean][]) {
        const m = c.kind === 'synth' ? c.models[mi] : st.units[uid].models[mi];
        const o = objs.get(oid)!;
        n++;
        const g = modelGapToObjectiveRangePx(m, o, feats);
        const d = modelDistanceToObjectivePx(m, o, feats);
        const r = modelInObjectiveRange(m, o, feats);
        if (g !== gap || d !== dist || r !== inRange) bad.push(`${c.snapshot} ${uid}[${mi}] ${oid}: gap ${g} vs ${gap}, dist ${d} vs ${dist}, in ${r} vs ${inRange}`);
      }
    }
    assert.ok(n > 0);
    assert.deepEqual(bad.slice(0, 10), [], `${bad.length}/${n} pairs differ`);
  });
}
