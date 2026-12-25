// move/collision.ts tryMoveWithCollisionCheck tests every destination against its deployed models
// through destReallyOverlapsPre / positionCollidesPre: the deployed models' inputs (position, bound
// radius, movement radius) computed once per call (preObstacles) instead of per obstacle per query.
// They must equal destReallyOverlaps / positionCollidesWithDeployedP over [...deployed, ...rest]:
// the same answer, the same shape tests in the same order, and the same persist.prof counts
// (dro_calls / dro_iters / dro_shape / pcd_calls are mapped onto Godot's AI memory: memory-map.ts).
// Fuzzed over random circular / oval / rectangular bases, missing base fields (defaults), plain and Vector2 positions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { vec, type V } from '@w40k/engine/compat';
import type { AiContext } from '../src/context.ts';
import { destReallyOverlaps, destReallyOverlapsPre, positionCollidesPre, positionCollidesWithDeployedP, preObstacles, type MoveObstacle } from '../src/move/collision.ts';

let seed = 4711;
const rnd = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

/** A context with persist.prof and a recording shape test (a deterministic stand-in for Measurement.shapes_overlap). */
function ctx(): { c: AiContext; calls: string[] } {
  const calls: string[] = [];
  const c = {
    mem: { persist: { prof: new Map<string, number>() } },
    measurement: {
      shapesOverlap: (pa: V, a: { base_mm?: number }, ra: number, pb: V, b: { base_mm?: number }, rb: number): boolean => {
        calls.push(`${pa.x},${pa.y}|${pb.x},${pb.y}|${ra}|${rb}`);
        return Math.hypot(pa.x - pb.x, pa.y - pb.y) < ((a.base_mm ?? 32) + (b.base_mm ?? 32)) * 0.6;
      },
    },
  } as unknown as AiContext;
  return { c, calls };
}

function obstacle(): MoveObstacle {
  const kind = Math.floor(rnd() * 5);
  const ob: { [k: string]: unknown } = {};
  // Positions as Vector2 and as plain {x, y} (obPos converts both); never missing (positionCollidesWithDeployed reads it directly).
  ob.position = rnd() < 0.8 ? vec(rnd() * 1760, rnd() * 2400) : { x: rnd() * 1760, y: rnd() * 2400 };
  if (kind !== 4) ob.base_mm = [25, 32, 40, 50, 60, 100][Math.floor(rnd() * 6)];
  if (kind === 1) ob.base_type = 'oval';
  if (kind === 2) { ob.base_type = 'rectangular'; ob.base_dimensions = { length: 50 + rnd() * 100, width: 30 + rnd() * 60 }; }
  if (kind === 3) ob.base_type = 'circular';
  if (rnd() < 0.3) ob.rotation = rnd() * 6.28;
  return ob as unknown as MoveObstacle;
}

test('destReallyOverlapsPre / positionCollidesPre == the plain loops over [...deployed, ...rest] (answers, shape-test order, prof counts)', () => {
  let hits = 0;
  let misses = 0;
  for (let g = 0; g < 300; g++) {
    const deployed: MoveObstacle[] = [];
    for (let i = 0, n = Math.floor(rnd() * 120); i < n; i++) deployed.push(obstacle());
    const rest: MoveObstacle[] = [];
    for (let i = 0, n = Math.floor(rnd() * 12); i < n; i++) rest.push(obstacle());
    const pre = preObstacles(deployed);
    for (let q = 0; q < 20; q++) {
      const dest = vec(rnd() * 1760, rnd() * 2400);
      const baseMm = [25, 32, 40, 60][Math.floor(rnd() * 4)];
      const baseType = ['circular', 'oval', 'rectangular'][Math.floor(rnd() * 3)];
      const dims = baseType === 'rectangular' ? { length: 60, width: 35 } : {};
      const rot = rnd() * 6.28;
      const rf = [1.0, 0.9, 1.1][Math.floor(rnd() * 3)];
      const gap = rnd() < 0.5 ? 1.0 : 3.0;
      const a = ctx();
      const b = ctx();
      const want = destReallyOverlaps(a.c, dest, baseMm, baseType, dims, [...deployed, ...rest], rot);
      const got = destReallyOverlapsPre(b.c, dest, baseMm, baseType, dims, pre, rest, rot);
      assert.equal(got, want, `layout ${g} query ${q}: destReallyOverlaps`);
      assert.deepEqual(b.calls, a.calls, 'the same shape tests in the same order');
      const wantP = positionCollidesWithDeployedP(a.c, dest, baseMm, [...deployed, ...rest], gap, baseType, dims, rf);
      const gotP = positionCollidesPre(b.c, dest, baseMm, pre, rest, gap, baseType, dims, rf);
      assert.equal(gotP, wantP, `layout ${g} query ${q}: positionCollidesWithDeployed`);
      assert.deepEqual([...b.c.mem.persist.prof], [...a.c.mem.persist.prof], 'persist.prof counts and key order');
      if (want) hits++;
      else misses++;
    }
  }
  assert.ok(hits > 300 && misses > 300, `${hits} overlaps, ${misses} clear`);
});

test('destReallyOverlapsPre with obstacles missing a position: still counted in dro_iters, skipped like the plain loop', () => {
  for (let g = 0; g < 200; g++) {
    const deployed: MoveObstacle[] = [];
    for (let i = 0, n = 1 + Math.floor(rnd() * 60); i < n; i++) {
      const ob = obstacle() as unknown as { [k: string]: unknown };
      if (rnd() < 0.15) ob.position = rnd() < 0.5 ? null : undefined;
      deployed.push(ob as unknown as MoveObstacle);
    }
    const rest = [obstacle(), obstacle()];
    const pre = preObstacles(deployed);
    for (let q = 0; q < 10; q++) {
      const dest = vec(rnd() * 1760, rnd() * 2400);
      const a = ctx();
      const b = ctx();
      assert.equal(destReallyOverlapsPre(b.c, dest, 40, 'circular', {}, pre, rest), destReallyOverlaps(a.c, dest, 40, 'circular', {}, [...deployed, ...rest]));
      assert.deepEqual(b.calls, a.calls);
      assert.deepEqual([...b.c.mem.persist.prof], [...a.c.mem.persist.prof]);
    }
  }
});
