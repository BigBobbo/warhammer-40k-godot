// Base shapes: Measurement.create_base_shape + scripts/bases/{Base,Circular,Oval,Rectangular}Base.gd.
// Spec §4.2. All kernels work in Godot px (V); shape members are doubles like
// the GDScript typed members.

import { segmentIntersectsSegmentPx } from './godot2d.ts';
import { add, clamp, dist, dot, f, gdInt, gdMax, gdMin, length, lengthSq, lerp, maxf, mulS, normalized, project, sub, TAU, vec, ZERO } from './f32.ts';
import type { Point, V } from './f32.ts';

export type BaseType = 'circular' | 'oval' | 'rectangular';

/** A model as the geometry layer reads it (Godot model dict keys; position in inches). */
export interface GeomModel {
  id?: string | number;
  position?: Point | null;
  base_type?: string;
  base_mm?: number;
  base_dimensions?: { length?: number; width?: number } | null;
  /** radians */
  rotation?: number;
  /** Measurement (coherency / engagement) vertical key. */
  elevation?: number;
  /** TerrainManager / EnhancedLineOfSight vertical key. */
  elevation_inches?: number;
  alive?: boolean;
  keywords?: string[];
}

export type Shape =
  | { type: 'circular'; radius: number }
  /** a, b: HALF axes (OvalBase stores length/2, width/2). */
  | { type: 'oval'; a: number; b: number }
  /** full length (local x) and width (local y). */
  | { type: 'rectangular'; length: number; width: number };

/** Rect2 (float32 components): [x, y, w, h]. */
export type Rect = [number, number, number, number];

// ── units (Measurement.gd:13-28) ─────────────────────────────────────────

export function inchesToPx(inches: number): number {
  return inches * 40;
}

export function pxToInches(px: number): number {
  return px / 40;
}

export function mmToPx(mm: number): number {
  return inchesToPx(mm / 25.4);
}

export function pxToMm(px: number): number {
  return pxToInches(px) * 25.4;
}

/** base_radius_px(base_mm: int): a float base_mm is converted by the typed int parameter (gdInt). */
export function baseRadiusPx(baseMm: number): number {
  return mmToPx(gdInt(baseMm)) / 2;
}

export function mmToIn(mm: number): number {
  return mm / 25.4;
}

/** Circular-approximation base radius in inches (base_radius_px / 40). */
export function baseRadiusIn(baseMm: number): number {
  return baseRadiusPx(baseMm) / 40;
}

// ── shape construction ───────────────────────────────────────────────────

/** Measurement.create_base_shape (Measurement.gd:91). Unknown base_type -> circular. */
export function makeShape(m: GeomModel): Shape {
  const baseType = m.base_type ?? 'circular';
  const baseMm = m.base_mm ?? 32;
  const dims = m.base_dimensions ?? {};
  if (baseType === 'rectangular' || baseType === 'oval') {
    const lengthMm = dims.length ?? baseMm;
    const widthMm = dims.width ?? baseMm * 0.6;
    const lengthPx = mmToPx(lengthMm);
    const widthPx = mmToPx(widthMm);
    if (baseType === 'rectangular') return { type: 'rectangular', length: lengthPx, width: widthPx };
    return { type: 'oval', a: lengthPx / 2, b: widthPx / 2 };
  }
  return { type: 'circular', radius: baseRadiusPx(baseMm) };
}

/** get_bounds(): the unrotated local AABB as a float32 Rect2. */
export function shapeBounds(s: Shape): Rect {
  switch (s.type) {
    case 'circular':
      return [f(-s.radius), f(-s.radius), f(s.radius * 2), f(s.radius * 2)];
    case 'oval':
      return [f(-s.a), f(-s.b), f(s.a * 2), f(s.b * 2)];
    default:
      return [f(-s.length / 2), f(-s.width / 2), f(s.length), f(s.width)];
  }
}

/** Measurement.base_extent_px (Measurement.gd:30): circumscribed radius. */
export function baseExtentPx(s: Shape): number {
  const b = shapeBounds(s);
  if (s.type === 'rectangular') return length({ x: b[2], y: b[3] }) * 0.5;
  return maxf(b[2], b[3]) * 0.5;
}

// ── transforms (BaseShape.gd:35-50) ──────────────────────────────────────

/** Double trig and products, one float32 round in the Vector2 constructor. */
export function rotatePoint(p: V, angle: number): V {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return vec(p.x * c - p.y * s, p.x * s + p.y * c);
}

export function toWorld(local: V, pos: V, rot: number): V {
  return add(pos, rotatePoint(local, rot));
}

export function toLocal(world: V, pos: V, rot: number): V {
  return rotatePoint(sub(world, pos), -rot);
}

// ── contains_point ───────────────────────────────────────────────────────

export function shapeContainsPx(s: Shape, point: V, pos: V, rot: number): boolean {
  switch (s.type) {
    case 'circular':
      return dist(point, pos) <= s.radius;
    case 'oval': {
      const l = toLocal(point, pos, rot);
      const nx = l.x / s.a;
      const ny = l.y / s.b;
      return nx * nx + ny * ny <= 1.0;
    }
    default: {
      const l = toLocal(point, pos, rot);
      return Math.abs(l.x) <= s.length / 2 && Math.abs(l.y) <= s.width / 2;
    }
  }
}

// ── get_closest_edge_point ───────────────────────────────────────────────

/**
 * Circle: along centre->point (centre -> (+r, 0)). Oval: eccentric-angle projection
 * atan2(y/b, x/a), NOT the true closest point (spec §3.4). Rect: clamp; inside snaps
 * to the nearest side (ties: right, left, bottom, top).
 */
export function closestEdgePointPx(s: Shape, from: V, pos: V, rot: number): V {
  switch (s.type) {
    case 'circular': {
      const d = sub(from, pos);
      if (length(d) === 0) return add(pos, vec(s.radius, 0));
      return add(pos, mulS(normalized(d), s.radius));
    }
    case 'oval': {
      const l = toLocal(from, pos, rot);
      if (length(l) < 0.01) return toWorld(vec(s.a, 0), pos, rot);
      const angle = Math.atan2(l.y / s.b, l.x / s.a);
      return toWorld(vec(s.a * Math.cos(angle), s.b * Math.sin(angle)), pos, rot);
    }
    default: {
      const l = toLocal(from, pos, rot);
      const hl = s.length / 2;
      const hw = s.width / 2;
      let cx = f(clamp(l.x, -hl, hl));
      let cy = f(clamp(l.y, -hw, hw));
      if (Math.abs(l.x) < hl && Math.abs(l.y) < hw) {
        const dr = hl - l.x;
        const dl = l.x + hl;
        const db = hw - l.y;
        const dt = l.y + hw;
        const m = gdMin(dr, gdMin(dl, gdMin(db, dt)));
        if (m === dr) cx = f(hl);
        else if (m === dl) cx = f(-hl);
        else if (m === db) cy = f(hw);
        else cy = f(-hw);
      }
      return toWorld({ x: cx, y: cy }, pos, rot);
    }
  }
}

// ── get_edge_point (TransportManager disembark sampling) ─────────────────

export function edgePointPx(s: Shape, from: V, to: V, pos: V, rot: number): V {
  switch (s.type) {
    case 'circular': {
      const direction = normalized(sub(to, from));
      if (length(direction) === 0) return pos;
      const projection = project(sub(from, pos), direction);
      const closestOnLine = sub(from, projection);
      if (dist(closestOnLine, pos) < 0.01) return add(pos, mulS(direction, s.radius));
      return add(pos, mulS(normalized(sub(from, pos)), s.radius));
    }
    case 'oval': {
      const lf = toLocal(from, pos, rot);
      const lt = toLocal(to, pos, rot);
      let direction = sub(lt, lf);
      if (length(direction) === 0) return pos;
      direction = normalized(direction);
      const a = s.a;
      const b = s.b;
      const dx = direction.x;
      const dy = direction.y;
      const px = lf.x;
      const py = lf.y;
      const A = (dx * dx) / (a * a) + (dy * dy) / (b * b);
      const B = 2.0 * ((px * dx) / (a * a) + (py * dy) / (b * b));
      const C = (px * px) / (a * a) + (py * py) / (b * b) - 1.0;
      const disc = B * B - 4.0 * A * C;
      if (disc < 0) return pos;
      const t1 = (-B - Math.sqrt(disc)) / (2.0 * A);
      const t2 = (-B + Math.sqrt(disc)) / (2.0 * A);
      let t = -1.0;
      if (t1 >= 0) t = t1;
      else if (t2 >= 0) t = t2;
      if (t < 0) return pos;
      return toWorld(add(lf, mulS(direction, t)), pos, rot);
    }
    default: {
      const lf = toLocal(from, pos, rot);
      const lt = toLocal(to, pos, rot);
      const direction = sub(lt, lf);
      if (length(direction) === 0) return pos;
      const hl = s.length / 2;
      const hw = s.width / 2;
      let edge = lf;
      const edges: Array<[V, number]> = [
        [{ x: 1, y: 0 }, hl],
        [{ x: -1, y: 0 }, hl],
        [{ x: 0, y: 1 }, hw],
        [{ x: 0, y: -1 }, hw],
      ];
      for (const [normal, d] of edges) {
        const den = dot(direction, normal);
        if (Math.abs(den) > 0.001) {
          const t = (d - dot(lf, normal)) / den;
          if (t >= 0 && t <= 1) {
            const hit = add(lf, mulS(direction, t));
            if (Math.abs(hit.x) <= hl + 0.01 && Math.abs(hit.y) <= hw + 0.01) edge = hit;
          }
        }
      }
      return toWorld(edge, pos, rot);
    }
  }
}

// ── overlaps_with (asymmetric for mixed shapes, spec §3.6) ───────────────

/**
 * Radius of the circle about the centre that holds the whole base: |radius|, the
 * larger |half axis|, the half diagonal. NaN for a NaN dimension.
 */
export function shapeBoundRadiusPx(s: Shape): number {
  switch (s.type) {
    case 'circular':
      return Math.abs(s.radius);
    case 'oval':
      return Math.max(Math.abs(s.a), Math.abs(s.b));
    default:
      return Math.hypot(s.length / 2, s.width / 2);
  }
}

/**
 * Slack of the bounding rejects below (px), far above the float32 rounding of the
 * exact tests. The rejects are speed-ups only: every exact test needs a point of one
 * base (or of the segment) within the other base's bounding circle, so a pair farther
 * apart than the two bounding radii plus this slack cannot be true. A NaN anywhere
 * fails every comparison and falls through to the exact test. Only on board-sized
 * coordinates (BOUND_REJECT_LIMIT_PX): far out, float32 rounding of the exact tests
 * exceeds any slack (Godot's fuzz goldens: two bases 227 px apart at x = 1e20 overlap).
 */
const BOUND_SLACK_PX = 1.0;
const BOUND_REJECT_LIMIT_PX = 1.0e5;

function boundable(p: V): boolean {
  return Math.abs(p.x) <= BOUND_REJECT_LIMIT_PX && Math.abs(p.y) <= BOUND_REJECT_LIMIT_PX;
}

/** boundable() for callers outside this module (the bounding rejects' coordinate domain). */
export function boundablePx(p: V): boolean {
  return boundable(p);
}

/**
 * The distance beyond which no segment can touch the base at `pos` (shapeHitsSegmentPx is false for
 * every segment whose distance from `pos` exceeds it): the bounding radius plus BOUND_SLACK_PX. NaN
 * (= never reject) outside the bounding rejects' domain (an unboundable centre, a reach over the limit,
 * a NaN dimension), as the rejects in shapeHitsSegmentPx. Perf only.
 */
export function segmentRejectReachPx(s: Shape, pos: V): number {
  const reach = shapeBoundRadiusPx(s) + BOUND_SLACK_PX;
  return boundable(pos) && reach <= BOUND_REJECT_LIMIT_PX ? reach : NaN;
}

export function rectWorldCorners(s: { length: number; width: number }, pos: V, rot: number): V[] {
  const hl = s.length / 2;
  const hw = s.width / 2;
  return [vec(-hl, -hw), vec(hl, -hw), vec(hl, hw), vec(-hl, hw)].map((c) => toWorld(c, pos, rot));
}

function unitDir(angle: number): V {
  return vec(Math.cos(angle), Math.sin(angle));
}

function ovalRim(s: { a: number; b: number }, i: number, n: number, pos: V, rot: number): V {
  const angle = (i * TAU) / n;
  return toWorld(vec(s.a * Math.cos(angle), s.b * Math.sin(angle)), pos, rot);
}

/** RectangularBase._segment_intersects_circle: clamped projection in double, point in float32. */
function rectSegmentHitsCircle(a: V, b: V, c: V, r: number): boolean {
  const seg = sub(b, a);
  const toC = sub(c, a);
  const t = clamp(dot(toC, seg) / lengthSq(seg), 0.0, 1.0);
  return dist(add(a, mulS(seg, t)), c) <= r;
}

function rectsOverlapSat(c1: V[], c2: V[]): boolean {
  for (const corners of [c1, c2]) {
    for (let i = 0; i < 4; i++) {
      const edge = sub(corners[(i + 1) % 4], corners[i]);
      const axis = normalized({ x: -edge.y, y: edge.x });
      let min1 = Infinity;
      let max1 = -Infinity;
      let min2 = Infinity;
      let max2 = -Infinity;
      for (const c of c1) {
        const p = dot(c, axis);
        min1 = gdMin(min1, p);
        max1 = gdMax(max1, p);
      }
      for (const c of c2) {
        const p = dot(c, axis);
        min2 = gdMin(min2, p);
        max2 = gdMax(max2, p);
      }
      if (max1 < min2 || max2 < min1) return false;
    }
  }
  return true;
}

/** Every size of the shape is > 0 (the bounding-circle early-out below is exact only then: SAT over
 * zero-width rectangles can report far collinear segments as overlapping). */
function properShape(s: Shape): boolean {
  if (s.type === 'circular') return s.radius > 0;
  if (s.type === 'oval') return s.a > 0 && s.b > 0;
  return s.length > 0 && s.width > 0;
}

export function shapesOverlapPx(me: Shape, myPos: V, myRot: number, other: Shape, oPos: V, oRot: number): boolean {
  const reach = shapeBoundRadiusPx(me) + shapeBoundRadiusPx(other) + BOUND_SLACK_PX;
  const ddx = myPos.x - oPos.x;
  const ddy = myPos.y - oPos.y;
  if (boundable(myPos) && boundable(oPos) && reach <= BOUND_REJECT_LIMIT_PX && ddx * ddx + ddy * ddy > reach * reach && properShape(me) && properShape(other)) return false;
  if (me.type === 'circular') {
    if (other.type === 'circular') return dist(myPos, oPos) < me.radius + other.radius;
    if (shapeContainsPx(other, myPos, oPos, oRot)) return true;
    for (let i = 0; i < 8; i++) {
      const edge = add(myPos, mulS(unitDir((i * TAU) / 8), me.radius));
      if (shapeContainsPx(other, edge, oPos, oRot)) return true;
    }
    const closest = closestEdgePointPx(other, myPos, oPos, oRot);
    return dist(closest, myPos) < me.radius;
  }
  if (me.type === 'oval') {
    if (other.type === 'circular') {
      if (shapeContainsPx(me, oPos, myPos, myRot)) return true;
      for (let i = 0; i < 16; i++) {
        const edge = add(oPos, mulS(unitDir((i * TAU) / 16), other.radius));
        if (shapeContainsPx(me, edge, myPos, myRot)) return true;
      }
      for (let i = 0; i < 16; i++) {
        if (dist(ovalRim(me, i, 16, myPos, myRot), oPos) < other.radius) return true;
      }
      return false;
    }
    if (other.type === 'oval') {
      if (shapeContainsPx(me, oPos, myPos, myRot)) return true;
      if (shapeContainsPx(other, myPos, oPos, oRot)) return true;
      for (let i = 0; i < 24; i++) {
        if (shapeContainsPx(other, ovalRim(me, i, 24, myPos, myRot), oPos, oRot)) return true;
      }
      for (let i = 0; i < 24; i++) {
        if (shapeContainsPx(me, ovalRim(other, i, 24, oPos, oRot), myPos, myRot)) return true;
      }
      return false;
    }
    for (const corner of rectWorldCorners(other, oPos, oRot)) {
      if (shapeContainsPx(me, corner, myPos, myRot)) return true;
    }
    if (shapeContainsPx(me, oPos, myPos, myRot)) return true;
    for (let i = 0; i < 24; i++) {
      if (shapeContainsPx(other, ovalRim(me, i, 24, myPos, myRot), oPos, oRot)) return true;
    }
    return false;
  }
  // rectangular
  const mine = rectWorldCorners(me, myPos, myRot);
  if (other.type === 'circular') {
    for (const c of mine) if (dist(c, oPos) < other.radius) return true;
    if (shapeContainsPx(me, oPos, myPos, myRot)) return true;
    for (let i = 0; i < 4; i++) {
      if (rectSegmentHitsCircle(mine[i], mine[(i + 1) % 4], oPos, other.radius)) return true;
    }
    return false;
  }
  if (other.type === 'rectangular') return rectsOverlapSat(mine, rectWorldCorners(other, oPos, oRot));
  for (const c of mine) if (shapeContainsPx(other, c, oPos, oRot)) return true;
  if (shapeContainsPx(other, myPos, oPos, oRot)) return true;
  for (let i = 0; i < 4; i++) {
    const s = mine[i];
    const e = mine[(i + 1) % 4];
    for (let t = 1; t < 4; t++) {
      if (shapeContainsPx(other, lerp(s, e, t / 4.0), oPos, oRot)) return true;
    }
  }
  for (let i = 0; i < 16; i++) {
    if (shapeContainsPx(me, ovalRim(other, i, 16, oPos, oRot), myPos, myRot)) return true;
  }
  return false;
}

// ── overlaps_with_segment ────────────────────────────────────────────────

export function shapeHitsSegmentPx(s: Shape, pos: V, rot: number, a: V, b: V): boolean {
  const reach = shapeBoundRadiusPx(s) + BOUND_SLACK_PX;
  if (boundable(pos) && boundable(a) && boundable(b) && reach <= BOUND_REJECT_LIMIT_PX && (pos.x + reach < Math.min(a.x, b.x) || pos.x - reach > Math.max(a.x, b.x) || pos.y + reach < Math.min(a.y, b.y) || pos.y - reach > Math.max(a.y, b.y))) return false;
  switch (s.type) {
    case 'circular': {
      const seg = sub(b, a);
      if (lengthSq(seg) === 0) return dist(pos, a) <= s.radius;
      const t = clamp(dot(sub(pos, a), seg) / lengthSq(seg), 0.0, 1.0);
      return dist(add(a, mulS(seg, t)), pos) <= s.radius;
    }
    case 'oval': {
      if (shapeContainsPx(s, a, pos, rot) || shapeContainsPx(s, b, pos, rot)) return true;
      const ls = toLocal(a, pos, rot);
      const le = toLocal(b, pos, rot);
      const seg = sub(le, ls);
      if (lengthSq(seg) === 0) return shapeContainsPx(s, a, pos, rot);
      const A_ = s.a;
      const B_ = s.b;
      const dx = seg.x;
      const dy = seg.y;
      const px = ls.x;
      const py = ls.y;
      const A = (dx * dx) / (A_ * A_) + (dy * dy) / (B_ * B_);
      const B = 2.0 * ((px * dx) / (A_ * A_) + (py * dy) / (B_ * B_));
      const C = (px * px) / (A_ * A_) + (py * py) / (B_ * B_) - 1.0;
      const disc = B * B - 4.0 * A * C;
      if (disc < 0) return false;
      const t1 = (-B - Math.sqrt(disc)) / (2.0 * A);
      const t2 = (-B + Math.sqrt(disc)) / (2.0 * A);
      return (t1 >= 0.0 && t1 <= 1.0) || (t2 >= 0.0 && t2 <= 1.0);
    }
    default: {
      const corners = rectWorldCorners(s, pos, rot);
      if (shapeContainsPx(s, a, pos, rot) || shapeContainsPx(s, b, pos, rot)) return true;
      for (let i = 0; i < 4; i++) {
        if (segmentIntersectsSegmentPx(a, b, corners[i], corners[(i + 1) % 4]) !== null) return true;
      }
      return false;
    }
  }
}

// ── prepared models ──────────────────────────────────────────────────────

/** A model resolved to Godot px: position (null/absent -> (0,0), as Measurement does), rotation, shape. */
export interface PxModel {
  pos: V;
  rot: number;
  shape: Shape;
}

export function modelPosPx(m: GeomModel): V {
  const p = m.position;
  if (p === null || p === undefined) return ZERO;
  return { x: f(p.x * 40), y: f(p.y * 40) };
}

export function prepModel(m: GeomModel): PxModel {
  return { pos: modelPosPx(m), rot: m.rotation ?? 0.0, shape: makeShape(m) };
}
