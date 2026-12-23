// eval/damage.ts getClosestModelPairInfo prunes far model pairs (unitB's per-model inputs read once;
// a pair whose centre distance minus both models' largest radius is past the running minimum by more
// than 0.01 px is not measured). Checked against the all-pairs version it replaces (kept verbatim
// below) for every ordered pair of units in the recorded snapshots: distance BIT FOR BIT (Object.is)
// and the same closest pair positions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { parseGodotJson } from '@w40k/engine/state';
import { getClosestModelPairInfo, getModelPosition, modelRadiusTowardPx } from '../src/eval/damage.ts';
import type { ClosestPair } from '../src/eval/damage.ts';
import { gdFloat, gdInt, get, truthy } from '../src/gd.ts';
import type { Dict } from '../src/gd.ts';
import { dist, sub } from '@w40k/engine/compat';

const FIX = new URL('../../engine/test/fixtures/', import.meta.url);
const PIXELS_PER_INCH = 40.0;

/** getClosestModelPairInfo before the pruning (verbatim). */
function allPairs(unitA: Dict, unitB: Dict): ClosestPair {
  let minDistPx = Infinity;
  let bestA: { x: number; y: number } | null = null, bestB: { x: number; y: number } | null = null;
  const bs = (get(unitB, 'models', []) as Dict[]).filter((m) => truthy(get(m, 'alive', true)));
  for (const ma of get(unitA, 'models', []) as Dict[]) {
    if (!truthy(get(ma, 'alive', true))) continue;
    const pa = getModelPosition(ma);
    if (pa === null) continue;
    const baseA = gdInt(get(ma, 'base_mm', 32)), typeA = get(ma, 'base_type', 'circular'), dimsA = get(ma, 'base_dimensions', {});
    const rotA = gdFloat(get(ma, 'rotation', 0.0));
    for (const mb of bs) {
      const pb = getModelPosition(mb);
      if (pb === null) continue;
      const baseB = gdInt(get(mb, 'base_mm', 32)), typeB = get(mb, 'base_type', 'circular'), dimsB = get(mb, 'base_dimensions', {});
      const rotB = gdFloat(get(mb, 'rotation', 0.0));
      const direction = sub(pb, pa);
      const ra = modelRadiusTowardPx(baseA, typeA, dimsA, direction, rotA);
      const rb = modelRadiusTowardPx(baseB, typeB, dimsB, { x: -direction.x, y: -direction.y }, rotB);
      const edge = dist(pa, pb) - ra - rb;
      if (edge < minDistPx) {
        minDistPx = edge;
        bestA = pa;
        bestB = pb;
      }
    }
  }
  if (minDistPx === Infinity) return { distance_inches: Infinity, pos_a: null, pos_b: null };
  return { distance_inches: Math.max(0.0, minDistPx) / PIXELS_PER_INCH, pos_a: bestA, pos_b: bestB };
}

function states(): Array<[string, Dict]> {
  const out: Array<[string, Dict]> = [];
  const files = [
    ...readdirSync(fileURLToPath(new URL('replay-astartes/', FIX))).filter((f) => f.endsWith('.json.gz')).map((f) => `replay-astartes/${f}`),
    ...readdirSync(fileURLToPath(new URL('replay/', FIX))).filter((f) => f.endsWith('.json.gz')).slice(0, 12).map((f) => `replay/${f}`),
  ];
  for (const f of files) {
    const b = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(fileURLToPath(new URL(f, FIX)))))) as Dict;
    for (const [i, snap] of Object.entries((b.snapshots ?? {}) as Record<string, Dict>)) out.push([`${f.split('/')[1].slice(0, 6)}@${i}`, snap]);
  }
  return out;
}

test('getClosestModelPairInfo pruning is exact: distance bit for bit and the same pair, every unit pair of recorded states', () => {
  let pairs = 0;
  let near = 0;
  for (const [label, s] of states()) {
    const units = (s.units ?? {}) as Dict;
    const ids = Object.keys(units);
    for (const u of ids) {
      for (const t of ids) {
        if (t === u) continue;
        const want = allPairs(units[u] as Dict, units[t] as Dict);
        const got = getClosestModelPairInfo(units[u] as Dict, units[t] as Dict);
        assert.ok(Object.is(got.distance_inches, want.distance_inches), `${label} ${u} -> ${t}: ${got.distance_inches} != ${want.distance_inches}`);
        assert.deepEqual([got.pos_a, got.pos_b], [want.pos_a, want.pos_b], `${label} ${u} -> ${t}: closest pair`);
        pairs++;
        if (want.distance_inches <= 12) near++;
      }
    }
  }
  assert.ok(pairs > 10000 && near > 500, `${pairs} pairs, ${near} within 12"`);
});
