// rules/visibility.ts computes hiddenModelVisibleTo's target-side inputs (isModelHidden per
// target model, the detection base and the codex detection_range_bonus) once per visibility
// query / pair scan instead of once per model pair. Checked here against a plain reference loop
// over the exported, uncached hiddenModelVisibleTo and checkLineOfSight, on layouts where hidden
// matters: INFANTRY targets inside dense areas, observers at 0-30" (around the 15" / 12" ranges),
// both on untracked boards (per-query cache) and on a tracked state (pair scan per epoch).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, trackState } from '../src/core/index.ts';
import { checkLineOfSight, checkTargetVisibilityCore, createTargetingMemo, hiddenModelVisibleTo } from '../src/rules/visibility.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const model = (id: string, x: number, y: number): Dict => ({ id, alive: true, base_mm: 32, position: { x, y }, wounds: 1, current_wounds: 1 });

function reference(b: Dict, rangeIn: number): boolean {
  const deps = { memo: createTargetingMemo() };
  // The rules' loop with the uncached hidden test: in model order, first passing pair within range.
  const { units } = b;
  for (const am of units.a.models) {
    if (am.alive === false || (am.position.x === 0 && am.position.y === 0)) continue;
    for (const tm of units.t.models) {
      if (tm.alive === false || (tm.position.x === 0 && tm.position.y === 0)) continue;
      if (!withinRange(am, tm, rangeIn, b)) continue;
      if (!hiddenModelVisibleTo(tm, units.t, am, b, deps)) continue;
      if (checkLineOfSight(am, tm, b, deps)) return true;
    }
  }
  return false;
}

/** The rules' range test for one pair (base-aware distance): the Indirect path of a one-model copy of each unit, which tests range only. */
function withinRange(am: Dict, tm: Dict, rangeIn: number, b: Dict): boolean {
  const a1 = { ...b.units.a, models: [am] };
  const t1 = { ...b.units.t, models: [tm] };
  return checkTargetVisibilityCore(a1, t1, rangeIn, true, 'gun', b, { memo: createTargetingMemo() }).visible;
}

function layout(rnd: () => number): Dict {
  const terrain: Dict[] = [];
  for (let k = 0; k < 3; k++) {
    const x = 500 + rnd() * 500;
    const y = 100 + rnd() * 700;
    terrain.push({ id: `area${k}`, type: 'ruins', piece_class: 'area', height_category: rnd() < 0.5 ? 'tall' : 'low', traits: ['dense'], polygon: [{ x, y }, { x: x + 200, y }, { x: x + 200, y: y + 240 }, { x, y: y + 240 }], walls: [] });
  }
  const t = terrain[0].polygon[0];
  return {
    meta: { phase: 8, battle_round: 2, active_player: 1 },
    board: { terrain_features: terrain },
    units: {
      a: { id: 'a', owner: 1, models: Array.from({ length: 1 + Math.floor(rnd() * 4) }, (_, i) => model(`a${i}`, rnd() * 400, rnd() * 900)), meta: { keywords: ['INFANTRY'] }, flags: {} },
      t: {
        id: 't',
        owner: 2,
        models: Array.from({ length: 1 + Math.floor(rnd() * 5) }, (_, i) => ({ ...model(`t${i}`, rnd() < 0.6 ? t.x + 20 + rnd() * 160 : 400 + rnd() * 800, rnd() < 0.6 ? t.y + 20 + rnd() * 200 : rnd() * 900), alive: rnd() > 0.1 })),
        meta: { keywords: rnd() < 0.85 ? ['INFANTRY'] : ['VEHICLE'], abilities: rnd() < 0.2 ? ['Detection Range 9"'] : [] },
        flags: rnd() < 0.15 ? { last_shot_idx: 4 } : {},
      },
    },
  };
}

test('hidden inputs per query / pair scan: checkTargetVisibilityCore = the uncached per-pair loop (untracked boards and a tracked state)', () => {
  const rnd = lcg(2026);
  let n = 0;
  let visible = 0;
  let hiddenSeen = 0;
  for (let g = 0; g < 150; g++) {
    const b = layout(rnd);
    for (const tm of b.units.t.models) if (hiddenModelVisibleTo(tm, b.units.t, b.units.a.models[0], b, { memo: createTargetingMemo() }) === false) hiddenSeen++;
    const tracked = structuredClone(b);
    trackState(tracked);
    for (let q = 0; q < 12; q++) {
      if (rnd() < 0.2) {
        const i = Math.floor(rnd() * tracked.units.t.models.length);
        const value = { x: 400 + rnd() * 800, y: rnd() * 900 };
        applyChanges(tracked, [{ op: 'set', path: `units.t.models.${i}.position`, value }]);
        b.units.t.models[i].position = { ...value };
      }
      const r = [6, 9, 12, 15, 18, 24, 30][Math.floor(rnd() * 7)];
      const want = reference(structuredClone(b), r);
      assert.equal(checkTargetVisibilityCore(b.units.a, b.units.t, r, false, 'gun', b, { memo: createTargetingMemo() }).visible, want, `untracked layout ${g} query ${q} range ${r}`);
      assert.equal(checkTargetVisibilityCore(tracked.units.a, tracked.units.t, r, false, 'gun', tracked, { memo: createTargetingMemo() }).visible, want, `tracked layout ${g} query ${q} range ${r}`);
      n++;
      if (want) visible++;
    }
  }
  assert.ok(hiddenSeen > 20, `${hiddenSeen} hidden-and-unseen pairs`);
  assert.ok(visible > n * 0.1 && visible < n * 0.9, `${visible}/${n} visible`);
});
