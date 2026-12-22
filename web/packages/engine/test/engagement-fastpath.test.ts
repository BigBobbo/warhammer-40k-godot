// checkUnitsInEngagementRange's pair pre-filter (src/rules/engagement.ts) must
// never change a verdict: fuzz it against the statement-for-statement reference
// (Godot's loop order, barricade scan, no pre-filter) over random round / oval /
// rectangular bases, rotations, elevations and barricades near the 2" boundary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GodotRng } from '../src/rng/index.ts';
import { checkUnitsInEngagementRange, checkUnitsInEngagementRangeReference } from '../src/rules/engagement.ts';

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
