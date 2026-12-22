// Measurement on state models. Canonical state keeps Godot px through Phase 3
// (plan §10 decision 4), while src/geometry's model API reads positions in
// inches. These helpers build geometry's prepared px model straight from a
// state model, exactly as Measurement.model_to_model_distance_px reads it
// (position dict -> float32 Vector2, missing/null -> ZERO, rotation default 0.0),
// so no px -> inch -> px round trip can change a bit.

import { vec, ZERO } from '../compat/f32.ts';
import { baseRadiusPx, makeShape } from '../geometry/bases.ts';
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

/** pxModelFromState(m).pos.x / .y (missing / null position: ZERO). */
function posX(m: Dict): number {
  const p = Object.hasOwn(m, 'position') ? m.position : null;
  return p === null || p === undefined ? 0 : f(Number(p.x ?? 0));
}
function posY(m: Dict): number {
  const p = Object.hasOwn(m, 'position') ? m.position : null;
  return p === null || p === undefined ? 0 : f(Number(p.y ?? 0));
}

// closestEdgePointPx's result (scratch: no object per call).
let edgeX = 0;
let edgeY = 0;

/** closestEdgePointPx({ type: 'circular', radius: r }, from, pos, rot) into edgeX / edgeY. */
function circleEdge(fromX: number, fromY: number, posX_: number, posY_: number, r: number): void {
  const dx = f(fromX - posX_);
  const dy = f(fromY - posY_);
  const l2 = f(f(dx * dx) + f(dy * dy));
  const t = f(r);
  if (f(Math.sqrt(l2)) === 0) {
    // add(pos, vec(radius, 0))
    edgeX = f(posX_ + t);
    edgeY = f(posY_ + 0);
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
  edgeX = f(posX_ + f(nx * t));
  edgeY = f(posY_ + f(ny * t));
}

/** dist(a, b): length(sub(a, b)). */
function distXY(ax: number, ay: number, bx: number, by: number): number {
  const dx = f(ax - bx);
  const dy = f(ay - by);
  return f(Math.sqrt(f(f(dx * dx) + f(dy * dy))));
}

/** modelDistancePxPrepared for two circles (the same iteration, on scalars). */
function circlesDistancePx(m1: Dict, r1: number, m2: Dict, r2: number): number {
  const p1x = posX(m1);
  const p1y = posY(m1);
  const p2x = posX(m2);
  const p2y = posY(m2);
  circleEdge(p2x, p2y, p1x, p1y, r1);
  let e1x = edgeX;
  let e1y = edgeY;
  circleEdge(e1x, e1y, p2x, p2y, r2);
  let e2x = edgeX;
  let e2y = edgeY;
  for (let i = 0; i < 4; i++) {
    circleEdge(e2x, e2y, p1x, p1y, r1);
    const n1x = edgeX;
    const n1y = edgeY;
    circleEdge(n1x, n1y, p2x, p2y, r2);
    const n2x = edgeX;
    const n2y = edgeY;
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
