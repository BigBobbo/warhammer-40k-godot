// rules/visibility.ts enhancedHasLos tests every shooter sample x target sample line with
// geometry/los.ts lineClear11ePxShared, which keeps each sample point's point-in-piece answers in
// a table shared by the lines through that point. Checked here against geometry's independent
// checkVisibility (every piece, the plain per-line tests) on real 11e layouts, with models placed
// in and around terrain pieces (end points inside pieces decide many lines) and multi-sample
// bases (ovals, rectangles, large rounds), so a wrong table (index, sharing) changes answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GodotRng } from '../src/rng/index.ts';
import { createTargetingMemo, checkLineOfSight } from '../src/rules/visibility.ts';
import { geomModel, terrainPieceInches } from '../src/rules/targeting-geometry.ts';
import { checkVisibility } from '../src/geometry/los.ts';
import { GENERATED_DIR } from '../src/data/build.ts';
import { TerrainLayouts } from '../src/data/terrain/index.ts';
import type { TerrainLayoutFiles } from '../src/data/terrain/index.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

const plainJson = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

function model(rng: GodotRng, id: string, x: number, y: number): Obj {
  const kind = rng.randiRange(0, 3);
  const m: Obj = { id, alive: true, position: { x, y }, elevation: 0.0 };
  if (kind === 0) Object.assign(m, { base_mm: [32, 50, 100, 130][rng.randiRange(0, 3)], base_type: 'circular' });
  else Object.assign(m, { base_mm: 60, base_type: kind === 1 ? 'oval' : 'rectangular', base_dimensions: { length: rng.randfRange(60, 170), width: rng.randfRange(35, 105) }, rotation: rng.randfRange(0, 6.3) });
  if (rng.randiRange(0, 5) === 0) m.elevation_inches = rng.randfRange(2.5, 6);
  return m;
}

test('enhancedHasLos (shared end-point tables) = geometry checkVisibility, models in and around terrain pieces', () => {
  const tl = new TerrainLayouts(JSON.parse(readFileSync(GENERATED_DIR + 'terrain-layouts.json', 'utf8')) as TerrainLayoutFiles);
  const rng = new GodotRng(90210n);
  let seen = 0;
  let clear = 0;
  for (const id of tl.getAllLayoutIds().slice(0, 10)) {
    // Plain polygon arrays: layouts wrap them as {data: [...]} (PackedVector2Array), which not every
    // tree's terrain converter unwraps yet; the comparison needs terrain that actually blocks.
    const terrain = (plainJson(tl.load(id).terrain_features) as Obj[]).map((t) => (Array.isArray(t.polygon) ? t : { ...t, polygon: t.polygon?.data ?? [] }));
    const board = { terrain_features: terrain };
    const features = terrain.map(terrainPieceInches);
    const memo = createTargetingMemo();
    // Anchor points: inside / on the edge of terrain pieces, and random board points.
    const anchors: Array<[number, number]> = [];
    for (const t of terrain) {
      const poly = t.polygon as Obj[];
      if (poly.length < 3) continue;
      const cx = poly.reduce((s, p) => s + Number(p.x), 0) / poly.length;
      const cy = poly.reduce((s, p) => s + Number(p.y), 0) / poly.length;
      anchors.push([cx, cy], [Number(poly[0].x), Number(poly[0].y)], [(Number(poly[0].x) + Number(poly[1].x)) / 2, (Number(poly[0].y) + Number(poly[1].y)) / 2]);
    }
    const at = (): [number, number] => {
      if (rng.randiRange(0, 3) === 0 || anchors.length === 0) return [rng.randfRange(100, 1660), rng.randfRange(100, 2300)];
      const [x, y] = anchors[rng.randiRange(0, anchors.length - 1)];
      return [x + rng.randfRange(-90, 90), y + rng.randfRange(-90, 90)];
    };
    for (let i = 0; i < 1500; i++) {
      const [ax, ay] = at();
      const [bx, by] = at();
      const a = model(rng, 'a', ax, ay);
      const b = model(rng, 'b', bx, by);
      const want = checkVisibility(geomModel(a), geomModel(b), features).hasLos;
      assert.equal(checkLineOfSight(a, b, board, { memo }), want, `${id} pair ${i}: ${JSON.stringify({ a, b })}`);
      seen++;
      if (want) clear++;
    }
  }
  assert.ok(clear > seen * 0.1 && clear < seen * 0.9, `${clear}/${seen} clear`);
});
