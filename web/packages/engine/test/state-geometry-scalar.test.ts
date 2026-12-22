// rules/state-geometry.ts modelDistancePxState computes two circular bases on scalars (no Vector2,
// shape or prepared-model objects). It must stay bit-identical to the allocating form it replaced,
// modelDistancePxPrepared(pxModelFromState(m1), pxModelFromState(m2)): compared with Object.is on
// random pairs (overlapping, touching, coincident centres, far apart, fractional / odd base sizes,
// missing / null / NaN / huge positions) and on oval / rectangular pairs (the allocating path).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modelDistancePxPrepared } from '../src/geometry/measure.ts';
import { modelDistancePxState, pxModelFromState } from '../src/rules/state-geometry.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const reference = (m1: Dict, m2: Dict): number => modelDistancePxPrepared(pxModelFromState(m1), pxModelFromState(m2));

test('modelDistancePxState (scalar circles) = modelDistancePxPrepared(pxModelFromState(...)) (fuzz, Object.is)', () => {
  const rnd = lcg(1234);
  const sizes = [25, 28, 32, 40, 50, 60, 100, 13.5, 0, -5];
  const pos = (near: Dict | null): unknown => {
    const r = rnd();
    if (r < 0.03) return undefined;
    if (r < 0.05) return null;
    if (r < 0.06) return { x: NaN, y: 3 };
    if (r < 0.07) return { x: 1e30, y: -1e30 };
    if (r < 0.1 && near !== null) return { ...near };
    if (r < 0.4 && near !== null) return { x: near.x + (rnd() - 0.5) * 80, y: near.y + (rnd() - 0.5) * 80 };
    return { x: rnd() * 2000, y: rnd() * 2000 };
  };
  const model = (near: Dict | null): Dict => {
    const m: Dict = { base_mm: sizes[Math.floor(rnd() * sizes.length)] };
    const k = rnd();
    if (k < 0.1) m.base_type = 'oval';
    else if (k < 0.2) m.base_type = 'rectangular';
    else if (k < 0.3) m.base_type = 'circular';
    else if (k < 0.32) m.base_type = 'square';
    if (m.base_type === 'oval' || m.base_type === 'rectangular') m.base_dimensions = rnd() < 0.8 ? { length: 30 + rnd() * 100, width: 20 + rnd() * 60 } : {};
    if (rnd() < 0.5) m.rotation = rnd() * 7;
    const p = pos(near);
    if (p !== undefined) m.position = p;
    if (rnd() < 0.05) delete m.base_mm;
    return m;
  };
  let n = 0;
  for (let i = 0; i < 200000; i++) {
    const a = model(null);
    const b = model((a.position as Dict) ?? null);
    const want = reference(a, b);
    const got = modelDistancePxState(a, b);
    assert.ok(Object.is(got, want), `${JSON.stringify(a)} / ${JSON.stringify(b)}: ${got} vs ${want}`);
    n++;
  }
  assert.equal(n, 200000);
});
