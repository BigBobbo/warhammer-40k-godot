// Measurement on state models. Canonical state keeps Godot px through Phase 3
// (plan §10 decision 4), while src/geometry's model API reads positions in
// inches. These helpers build geometry's prepared px model straight from a
// state model, exactly as Measurement.model_to_model_distance_px reads it
// (position dict -> float32 Vector2, missing/null -> ZERO, rotation default 0.0),
// so no px -> inch -> px round trip can change a bit.

import { vec, ZERO } from '../compat/f32.ts';
import type { V } from '../compat/f32.ts';
import { baseRadiusPx, makeShape, toWorld } from '../geometry/bases.ts';
import type { GeomModel, PxModel } from '../geometry/bases.ts';
import { modelDistancePxPrepared } from '../geometry/measure.ts';

type Dict = { [key: string]: any };

/** A state model (position in px) as geometry's prepared model. */
export function pxModelFromState(m: Dict): PxModel {
  const p = Object.hasOwn(m, 'position') ? m.position : null;
  const pos = p === null || p === undefined ? ZERO : vec(Number(p.x ?? 0), Number(p.y ?? 0));
  return { pos, rot: Object.hasOwn(m, 'rotation') ? Number(m.rotation) : 0.0, shape: makeShape(m as GeomModel) };
}

/** Measurement.model_to_model_distance_px for two state models (px positions). */
export function modelDistancePxState(m1: Dict, m2: Dict): number {
  const r1 = circleRadiusPxOf(m1);
  const r2 = circleRadiusPxOf(m2);
  if (r1 !== null && r2 !== null) return circlesDistancePx(m1, r1, m2, r2);
  return modelDistancePxPrepared(pxModelFromState(m1), pxModelFromState(m2));
}

/** The outline of a base as points on it (an oval's is its ellipse). */
function outline(m: PxModel): V[] {
  const s = m.shape;
  const local = s.type === 'rectangular'
    ? [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => vec(x! * s.length / 2, y! * s.width / 2))
    : Array.from({ length: 72 }, (_, i) => vec((s.type === 'oval' ? s.a : s.radius) * Math.cos((i * Math.PI) / 36), (s.type === 'oval' ? s.b : s.radius) * Math.sin((i * Math.PI) / 36)));
  return local.map((p) => toWorld(p, m.pos, m.rot));
}

/**
 * The distance between two bases as drawn, px. Not Godot's: modelDistancePxState reads up to 0.14" long between bases that
 * are not round, which decides wrongly whether an enemy is "within 3"". Two round bases: the same number.
 */
export function outlineDistancePx(m1: Dict, m2: Dict): number {
  if (circleRadiusPxOf(m1) !== null && circleRadiusPxOf(m2) !== null) return modelDistancePxState(m1, m2);
  const [a, b] = [outline(pxModelFromState(m1)), outline(pxModelFromState(m2))];
  const toSide = (p: V, q: V, r: V): number => {
    const [dx, dy] = [r.x - q.x, r.y - q.y];
    const t = Math.max(0, Math.min(1, ((p.x - q.x) * dx + (p.y - q.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p.x - q.x - t * dx, p.y - q.y - t * dy);
  };
  let best = Infinity;
  for (const [from, on] of [[a, b], [b, a]] as const) for (const p of from) for (let i = 0; i < on.length; i++) best = Math.min(best, toSide(p, on[i]!, on[(i + 1) % on.length]!));
  return best;
}

/** A state model -> prepared px model lookup (see pxModelCache). */
export type PxOf = (m: Dict) => PxModel;

/**
 * Perf (not in Godot): one query's prepared models. pxModelFromState is a pure function of
 * the model dict, which nothing writes during a read-only query, so a model met again in the
 * same query reuses its first result; each model is still prepared at its first use (same
 * order and same errors as preparing it per pair). Keep a cache to ONE call: never across writes.
 */
export function pxModelCache(): PxOf {
  const memo = new Map<Dict, PxModel>();
  return (m) => {
    let r = memo.get(m);
    if (r === undefined) memo.set(m, (r = pxModelFromState(m)));
    return r;
  };
}

/** modelDistancePxState(m1, m2) through a pxModelCache (bit-identical); two round bases take the scalar path. */
/** modelDistancePxState(m1, m2) through a pxModelCache (bit-identical; two circles take the scalar path). */
export function modelDistancePxCached(px: PxOf, m1: Dict, m2: Dict): number {
  const r1 = circleRadiusPxOf(m1);
  const r2 = circleRadiusPxOf(m2);
  if (r1 !== null && r2 !== null) return circlesDistancePx(m1, r1, m2, r2);
  return modelDistancePxPrepared(px(m1), px(m2));
}

// ── circle / circle without allocation ───────────────────────────────────
//
// modelDistancePxPrepared(pxModelFromState(m1), pxModelFromState(m2)) for two circular bases, on
// scalars: the same float32 steps as closestEdgePointPx's circular case (sub, length, normalized,
// mulS, add) and as dist, with no Vector2 / shape / prepared-model objects. Bit-identical
// (engine test/state-geometry-scalar.test.ts compares Object.is on random and degenerate pairs).

const f = Math.fround;

/** makeShape(m)'s circle radius, or null for an oval / rectangular base. */
function circleRadiusPxOf(m: Dict): number | null {
  const baseType = m.base_type ?? 'circular';
  if (baseType === 'rectangular' || baseType === 'oval') return null;
  return baseRadiusPx(m.base_mm ?? 32);
}

// closestEdgePointPx's result (scratch: no object per call). A Float64Array, not two module
// `let`s: a double stored in a context slot is boxed (one heap number per write).
const EDGE = new Float64Array(2);

/** closestEdgePointPx({ type: 'circular', radius: r }, from, pos, rot) into EDGE. */
function circleEdge(fromX: number, fromY: number, posX_: number, posY_: number, r: number): void {
  const dx = f(fromX - posX_);
  const dy = f(fromY - posY_);
  const l2 = f(f(dx * dx) + f(dy * dy));
  const t = f(r);
  if (f(Math.sqrt(l2)) === 0) {
    // add(pos, vec(radius, 0))
    EDGE[0] = f(posX_ + t);
    EDGE[1] = f(posY_ + 0);
    return;
  }
  // add(pos, mulS(normalized(d), radius))
  let nx = dx;
  let ny = dy;
  if (l2 !== 0) {
    const l = f(Math.sqrt(l2));
    nx = f(dx / l);
    ny = f(dy / l);
  }
  EDGE[0] = f(posX_ + f(nx * t));
  EDGE[1] = f(posY_ + f(ny * t));
}

/** dist(a, b): length(sub(a, b)). */
function distXY(ax: number, ay: number, bx: number, by: number): number {
  const dx = f(ax - bx);
  const dy = f(ay - by);
  return f(Math.sqrt(f(f(dx * dx) + f(dy * dy))));
}

/** modelDistancePxPrepared for two circles (the same iteration, on scalars). */
function circlesDistancePx(m1: Dict, r1: number, m2: Dict, r2: number): number {
  // pxModelFromState(m).pos (missing / null position: ZERO), read inline (a double returned
  // from a helper is boxed).
  const q1 = Object.hasOwn(m1, 'position') ? m1.position : null;
  const q2 = Object.hasOwn(m2, 'position') ? m2.position : null;
  const none1 = q1 === null || q1 === undefined;
  const none2 = q2 === null || q2 === undefined;
  const p1x = none1 ? 0 : f(Number(q1.x ?? 0));
  const p1y = none1 ? 0 : f(Number(q1.y ?? 0));
  const p2x = none2 ? 0 : f(Number(q2.x ?? 0));
  const p2y = none2 ? 0 : f(Number(q2.y ?? 0));
  circleEdge(p2x, p2y, p1x, p1y, r1);
  let e1x = EDGE[0];
  let e1y = EDGE[1];
  circleEdge(e1x, e1y, p2x, p2y, r2);
  let e2x = EDGE[0];
  let e2y = EDGE[1];
  for (let i = 0; i < 4; i++) {
    circleEdge(e2x, e2y, p1x, p1y, r1);
    const n1x = EDGE[0];
    const n1y = EDGE[1];
    circleEdge(n1x, n1y, p2x, p2y, r2);
    const n2x = EDGE[0];
    const n2y = EDGE[1];
    if (distXY(n1x, n1y, e1x, e1y) < 0.1 && distXY(n2x, n2y, e2x, e2y) < 0.1) {
      e1x = n1x;
      e1y = n1y;
      e2x = n2x;
      e2y = n2y;
      break;
    }
    e1x = n1x;
    e1y = n1y;
    e2x = n2x;
    e2y = n2y;
  }
  return distXY(e1x, e1y, e2x, e2y);
}
