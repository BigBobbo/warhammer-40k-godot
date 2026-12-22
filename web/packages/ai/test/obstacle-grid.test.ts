// obstacleGrid (util.ts) answers exactly what positionCollidesWithDeployed's full scan
// answers, on dense random layouts with every base type, touching / coincident bases,
// negative gaps, non-finite and far-out (1e20 px) obstacle and query positions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vec } from '@w40k/engine/compat';
import { obstacleGrid, positionCollidesWithDeployed, type Obstacle } from '../src/util.ts';

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const BASES: Array<{ base_mm: number; base_type: string; base_dimensions: unknown }> = [
  { base_mm: 25, base_type: 'circular', base_dimensions: {} },
  { base_mm: 32, base_type: 'circular', base_dimensions: {} },
  { base_mm: 40, base_type: 'circular', base_dimensions: {} },
  { base_mm: 60, base_type: 'circular', base_dimensions: {} },
  { base_mm: 75, base_type: 'oval', base_dimensions: { length: 75, width: 42 } },
  { base_mm: 120, base_type: 'oval', base_dimensions: { length: 120, width: 92 } },
  { base_mm: 100, base_type: 'rectangular', base_dimensions: { length: 100, width: 60 } },
];

test('obstacleGrid = positionCollidesWithDeployed (fuzz)', () => {
  const rnd = lcg(20261222);
  let collisions = 0;
  let queries = 0;
  for (let layout = 0; layout < 60; layout++) {
    const n = Math.floor(rnd() * 120);
    const span = 200 + rnd() * 2000;
    const obstacles: Obstacle[] = [];
    for (let i = 0; i < n; i++) {
      const b = BASES[Math.floor(rnd() * BASES.length)];
      const r = rnd();
      const pos = r < 0.01 ? vec(NaN, 10) : r < 0.02 ? vec(Infinity, 0) : r < 0.04 ? vec(1e20, rnd() * 300) : vec(rnd() * span - 100, rnd() * span - 100);
      obstacles.push({ position: pos, ...b });
    }
    // Coincident / touching pairs.
    if (n > 2) obstacles.push({ ...obstacles[0] }, { ...obstacles[1], position: vec(obstacles[1].position.x + 50.39, obstacles[1].position.y) });
    const grid = obstacleGrid(obstacles);
    for (let q = 0; q < 400; q++) {
      const b = BASES[Math.floor(rnd() * BASES.length)];
      const gap = [1.0, 2.0, -1.0, 0][Math.floor(rnd() * 4)];
      const r = rnd();
      const pos = r < 0.005 ? vec(NaN, 0) : r < 0.015 ? vec(1e20, rnd() * 300) : r < 0.05 && obstacles.length > 0 ? { ...obstacles[Math.floor(rnd() * obstacles.length)].position } : vec(rnd() * span - 150, rnd() * span - 150);
      const want = positionCollidesWithDeployed(pos, b.base_mm, obstacles, gap, b.base_type, b.base_dimensions);
      const got = grid(pos, b.base_mm, gap, b.base_type, b.base_dimensions);
      assert.equal(got, want, `layout ${layout} query ${q} at (${pos.x}, ${pos.y}) gap ${gap} ${b.base_type} ${b.base_mm}`);
      queries++;
      if (want) collisions++;
    }
  }
  // Both answers are well represented.
  assert.ok(collisions > queries * 0.1 && collisions < queries * 0.9, `${collisions}/${queries} collide`);
});
