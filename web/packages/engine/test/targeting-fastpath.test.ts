// The targeting fast paths must never change a verdict:
//  - checkUnitsInEngagementRange's pair pre-filter (src/rules/engagement.ts) vs the
//    statement-for-statement reference (Godot's loop order, barricade scan, no
//    pre-filter) over random round / oval / rectangular bases, rotations,
//    elevations and barricades near the 2" boundary;
//  - enhancedHasLos (src/rules/visibility.ts: bounding-box piece pre-filter, no
//    debug outputs) vs geometry's checkVisibility().hasLos on real 11e layouts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GodotRng } from '../src/rng/index.ts';
import { readFileSync } from 'node:fs';
import { checkUnitsInEngagementRange, checkUnitsInEngagementRangeReference } from '../src/rules/engagement.ts';
import { createTargetingMemo, checkLineOfSight } from '../src/rules/visibility.ts';
import { geomModel, terrainPieceInches } from '../src/rules/targeting-geometry.ts';
import { checkVisibility } from '../src/geometry/los.ts';
import { GENERATED_DIR } from '../src/data/build.ts';
import { TerrainLayouts } from '../src/data/terrain/index.ts';
import type { TerrainLayoutFiles } from '../src/data/terrain/index.ts';

type Obj = { [k: string]: any };

function model(rng: GodotRng, id: string, cx: number, cy: number): Obj {
  const kind = rng.randiRange(0, 2);
  const m: Obj = { id, alive: rng.randiRange(0, 9) > 0, position: { x: cx + rng.randfRange(-160, 160), y: cy + rng.randfRange(-160, 160) }, elevation: rng.randiRange(0, 4) === 0 ? rng.randfRange(4.5, 5.5) : 0.0 };
  if (kind === 0) Object.assign(m, { base_mm: [25, 32, 40, 50, 100][rng.randiRange(0, 4)], base_type: 'circular' });
  else Object.assign(m, { base_mm: 60, base_type: kind === 1 ? 'oval' : 'rectangular', base_dimensions: { length: rng.randfRange(40, 170), width: rng.randfRange(25, 105) }, rotation: rng.randfRange(0, 6.3) });
  return m;
}

test('engagement pre-filter agrees with the reference on 20,000 random unit pairs', () => {
  const rng = new GodotRng(2202n);
  let engagedPairs = 0;
  for (let i = 0; i < 20000; i++) {
    const n1 = rng.randiRange(1, 4);
    const n2 = rng.randiRange(1, 4);
    const u1 = { models: Array.from({ length: n1 }, (_, k) => model(rng, `a${k}`, 600, 600)) };
    const u2 = { models: Array.from({ length: n2 }, (_, k) => model(rng, `b${k}`, 600 + rng.randfRange(60, 260), 600)) };
    const board: Obj = { terrain_features: rng.randiRange(0, 1) === 0 ? [] : [{ id: 'bar', type: 'barricade', polygon: [{ x: 700, y: 400 }, { x: 706, y: 400 }, { x: 706, y: 800 }, { x: 700, y: 800 }] }] };
    const fast = checkUnitsInEngagementRange(u1, u2, board);
    assert.equal(fast, checkUnitsInEngagementRangeReference(u1, u2, board), `pair ${i}: ${JSON.stringify({ u1, u2 })}`);
    if (fast) engagedPairs++;
  }
  assert.ok(engagedPairs > 2000 && engagedPairs < 18000, `${engagedPairs} engaged pairs: the fuzz should straddle the boundary`);
});

function plainJson(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(plainJson);
  if (v !== null && typeof v === 'object') {
    const name = (v as object).constructor?.name ?? '';
    if (name === 'GodotPackedVector2Array') return ((v as Obj).data as Obj[]).map((p) => ({ x: p.x, y: p.y }));
    if (name === 'GodotVector2') return { x: (v as Obj).x, y: (v as Obj).y };
    const o: Obj = {};
    for (const k of Object.keys(v)) o[k] = plainJson((v as Obj)[k]);
    return o;
  }
  return v;
}

test('enhancedHasLos agrees with geometry checkVisibility on 6 layouts x 400 random model pairs', () => {
  const tl = new TerrainLayouts(JSON.parse(readFileSync(GENERATED_DIR + 'terrain-layouts.json', 'utf8')) as TerrainLayoutFiles);
  const rng = new GodotRng(1717n);
  let seen = 0;
  let clear = 0;
  for (const id of tl.getAllLayoutIds().slice(0, 6)) {
    const terrain = plainJson(tl.load(id).terrain_features) as Obj[];
    const board = { terrain_features: terrain };
    const features = terrain.map(terrainPieceInches);
    const memo = createTargetingMemo();
    for (let i = 0; i < 400; i++) {
      const a = model(rng, 'a', rng.randfRange(100, 1660), rng.randfRange(100, 2300));
      const b = model(rng, 'b', rng.randfRange(100, 1660), rng.randfRange(100, 2300));
      a.alive = b.alive = true;
      const want = checkVisibility(geomModel(a), geomModel(b), features).hasLos;
      assert.equal(checkLineOfSight(a, b, board, { memo }), want, `${id} pair ${i}: ${JSON.stringify({ a, b })}`);
      seen++;
      if (want) clear++;
    }
  }
  assert.ok(clear > seen * 0.1 && clear < seen * 0.9, `${clear}/${seen} clear: the fuzz should mix blocked and clear lines`);
});
