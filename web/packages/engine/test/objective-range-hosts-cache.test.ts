// missions/objectiveRange.ts: modelWithinInchesOfObjective / modelDistanceToObjectivePx /
// modelGapToObjectiveRangePx read the objective's host areas from the objectiveHostAreas11e cache
// (perf: SIM's mid-game profile had objectiveHostAreas at 2.2% self, looked up per model). Exact:
// on every Godot-golden bundle's initial and final boards, every alive model x objective x radius
// gives the same value (Object.is) as the geometry functions doing their own lookup, also with the
// objectives' source_pieces dropped (the area_at fallback, where the per-model lookup cost 3.5x).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { oracleBundleUrl } from './support/bundle-path.ts';
import { distanceToObjectivePxOf, gapToObjectiveRangePx, withinOfObjective } from '../src/geometry/objectives.ts';
import { geomObjective, modelDistanceToObjectivePx, modelGapToObjectiveRangePx, modelWithinInchesOfObjective } from '../src/missions/objectiveRange.ts';
import { geomModel, stateTerrainPieces } from '../src/missions/util.ts';
import type { Dict } from '../src/missions/index.ts';

const gz = (u: URL): any => JSON.parse(gunzipSync(readFileSync(u)).toString());
const G = gz(new URL('./fixtures/godot-objective-gap-goldens.json.gz', import.meta.url));

test('cached host areas: within / distance / gap equal the uncached geometry on every golden bundle board', () => {
  let n = 0;
  const bad: string[] = [];
  for (const file of G.bundles as string[]) {
    const u = oracleBundleUrl(file);
    if (u === null) continue;
    const b = gz(u);
    // as recorded, and with source_pieces dropped (the area_at fallback: a point-in-polygon scan of every piece)
    const bare = (x: Dict | null): Dict | null => (x == null ? null : { ...x, board: { ...x.board, objectives: ((x.board?.objectives ?? []) as Dict[]).map(({ source_pieces: _sp, ...o }) => o) } });
    for (const s of [b.initial_snapshot, b.final_snapshot, bare(b.initial_snapshot), bare(b.final_snapshot)] as Dict[]) {
      if (s == null) continue;
      const feats = stateTerrainPieces(s);
      for (const obj of (s.board?.objectives ?? []) as Dict[]) {
        for (const unit of Object.values((s.units ?? {}) as Dict) as Dict[]) {
          for (const m of (unit.models ?? []) as Dict[]) {
            if (m.alive === false || m.position == null) continue;
            const gm = geomModel(m);
            const go = geomObjective(obj);
            for (const inches of [0, 1, 3, 6, 9, 12]) {
              n++;
              if (!Object.is(modelWithinInchesOfObjective(m, obj, inches, feats), withinOfObjective(gm, go, inches, feats, 11))) bad.push(`${file} ${obj.id} within ${inches}`);
            }
            n += 2;
            if (!Object.is(modelDistanceToObjectivePx(m, obj, feats), distanceToObjectivePxOf(gm, go, feats, 11))) bad.push(`${file} ${obj.id} distance`);
            if (!Object.is(modelGapToObjectiveRangePx(m, obj, feats), gapToObjectiveRangePx(gm, go, feats, 11))) bad.push(`${file} ${obj.id} gap`);
          }
        }
      }
    }
  }
  assert.ok(n > 10000, `compared ${n}`);
  assert.deepEqual(bad.slice(0, 10), [], `${bad.length} of ${n} differ`);
});
