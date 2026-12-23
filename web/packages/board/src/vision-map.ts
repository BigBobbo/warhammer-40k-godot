// The vision map (Godot Shift+L, los_vision_map): VisionMapOverlay v2 + VisionMapPanel's unit list, as pure
// state + SVG. For ONE chosen unit, every spot of the board it can see (any range, terrain only) is shaded warm,
// the rest cool, as TRUE RAY-CAST GEOMETRY: from every observer point (each model's centre, plus base-rim points
// for small units) an angular sweep casts one ray at every terrain vertex (± a tiny twin angle, so corners are
// crisp) plus a sparse uniform fill, computes the exact visible intervals along each ray (13.10 Obscuring areas
// with their group's windows, 13.11 Solid dense features for ground-level observers, LoS-blocking walls), and
// stitches adjacent rays into triangle fans. pointStateAt is the exact per-point judge (the same branches as
// EnhancedLineOfSight._check_single_line_of_sight_11e for a point target); selfCheck holds the rendered fans to it.
// Godot computes the sweep frame-sliced; here it is computed at once (compute_now).
import { buildAreaGroupMap, baseRadiusPx, categoryOf, isPointInPolygonPx, segmentIntersectsSegmentPx } from '@w40k/engine/geometry';
import { GodotRng } from '@w40k/engine/rng';
import type { Dict } from './flows.ts';

export const STATE_UNKNOWN = 0;
export const STATE_VISIBLE = 1;
export const STATE_HIDDEN = 2;

const PX_PER_INCH = 40;
const EPS_ANG = 0.0002;
const UNIFORM_FILL_RAYS = 96;
const EPS_T = 0.05;
const TAU = Math.PI * 2;

interface P {
  x: number;
  y: number;
}
interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
interface Piece {
  id: string;
  polygon: P[];
  bbox: Rect;
  cat: string;
  pclass: string;
  group: string;
}
interface Wall {
  a: P;
  b: P;
  bbox: Rect;
}
interface Observer {
  pos: P;
  ground: boolean;
  groups: Set<string>;
  feats: Set<string>;
}
interface Blocker {
  polygon?: P[];
  wall?: { a: P; b: P };
  bbox: Rect;
  excl: Array<{ polygon: P[]; bbox: Rect }>;
  full: boolean;
  ref: number;
  lo: number;
  hi: number;
}
interface Sweep {
  obs: Observer;
  blockers: Blocker[];
  angles: number[];
  intervals: number[][][];
  tris: P[];
  gaps: number[];
}

const sub = (a: P, b: P): P => ({ x: a.x - b.x, y: a.y - b.y });
const ang = (v: P): number => Math.atan2(v.y, v.x);
const wrapPi = (d: number): number => {
  let x = (d + Math.PI) % TAU;
  if (x < 0) x += TAU;
  return x - Math.PI;
};

function bboxOf(pts: readonly P[]): Rect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return { x0, y0, x1, y1 };
}

function toP(v: unknown): P {
  if (Array.isArray(v) && v.length >= 2) return { x: Number(v[0]), y: Number(v[1]) };
  if (v && typeof v === 'object') return { x: Number((v as Dict).x ?? 0), y: Number((v as Dict).y ?? 0) };
  return { x: 0, y: 0 };
}

/** VisionMapOverlay._model_pos: (0, 0) for a model with no position. */
function modelPos(m: Dict): P {
  return m?.position ? toP(m.position) : { x: 0, y: 0 };
}

function segHitsPolygon(a: P, b: P, poly: readonly P[]): boolean {
  for (let i = 0; i < poly.length; i++) if (segmentIntersectsSegmentPx(a, b, poly[i], poly[(i + 1) % poly.length]) !== null) return true;
  return isPointInPolygonPx(a, poly) || isPointInPolygonPx(b, poly);
}

function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;
}

/** TerrainManager._circle_overlaps_polygon (px): the centre inside, or an edge within r. */
function circleOverlapsPolygon(c: P, r: number, poly: readonly P[]): boolean {
  if (isPointInPolygonPx(c, poly)) return true;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const d = sub(b, a);
    const len2 = d.x * d.x + d.y * d.y;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((c.x - a.x) * d.x + (c.y - a.y) * d.y) / len2)) : 0;
    if (Math.hypot(a.x + d.x * t - c.x, a.y + d.y * t - c.y) <= r) return true;
  }
  return false;
}

function rayHitsRect(o: P, dir: P, tMax: number, r: Rect): boolean {
  let t0 = 0;
  let t1 = tMax;
  for (const [d, s, lo, hi] of [[dir.x, o.x, r.x0, r.x1], [dir.y, o.y, r.y0, r.y1]] as const) {
    if (Math.abs(d) < 1e-7) {
      if (s < lo || s > hi) return false;
    } else {
      let ta = (lo - s) / d;
      let tb = (hi - s) / d;
      if (ta > tb) [ta, tb] = [tb, ta];
      t0 = Math.max(t0, ta);
      t1 = Math.min(t1, tb);
      if (t0 > t1) return false;
    }
  }
  return true;
}

function polygonCrossings(o: P, end: P, dir: P, poly: readonly P[]): number[] {
  const ts: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const h = segmentIntersectsSegmentPx(o, end, poly[i], poly[(i + 1) % poly.length]);
    if (h) ts.push(Math.max((h.x - o.x) * dir.x + (h.y - o.y) * dir.y, 0));
  }
  ts.sort((a, b) => a - b);
  const out: number[] = [];
  for (const t of ts) if (out.length === 0 || t - out[out.length - 1] > EPS_T) out.push(t);
  return out;
}

function pointInTriangle(p: P, a: P, b: P, c: P): boolean {
  const s = (p1: P, p2: P, p3: P): number => (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
  const d1 = s(p, a, b);
  const d2 = s(p, b, c);
  const d3 = s(p, c, a);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

/** VisionMapOverlay for one unit. */
export class VisionMap {
  readonly sourceUnitId: string;
  readonly reason: string;
  readonly boardPx: P;
  #pieces: Piece[] = [];
  #walls: Wall[] = [];
  #groupPolys = new Map<string, Array<{ polygon: P[]; bbox: Rect }>>();
  #observers: Observer[] = [];
  #sweeps: Sweep[] = [];
  totalRays = 0;
  #seen = -1;

  constructor(state: Dict, unitId: string) {
    this.sourceUnitId = unitId;
    const size = state.board?.size ?? { width: 44, height: 60 };
    this.boardPx = { x: Number(size.width ?? 44) * PX_PER_INCH, y: Number(size.height ?? 60) * PX_PER_INCH };
    this.#prepareTerrain(state);
    this.#prepareObservers(state);
    const unit = state.units?.[unitId];
    this.reason = !unit ? 'Unit not found' : this.#observers.length === 0 ? 'No models on the board yet' : '';
    if (this.reason === '') {
      for (const o of this.#observers) this.#sweeps.push(this.#newSweep(o));
      for (const s of this.#sweeps) {
        this.totalRays += s.angles.length;
        s.intervals = s.angles.map((a) => this.#castRay(s, a));
        this.#finish(s);
      }
    }
  }

  get observerCount(): number {
    return this.#observers.length;
  }

  #prepareTerrain(state: Dict): void {
    const raw = (Array.isArray(state.board?.terrain_features) ? state.board.terrain_features : []) as Dict[];
    const groups = buildAreaGroupMap(raw as never);
    for (const piece of raw) {
      const poly = (Array.isArray(piece.polygon) ? piece.polygon : []).map(toP);
      const id = String(piece.id ?? '');
      if (poly.length >= 3) {
        const group = groups.get(id) ?? `id:${id}`;
        const e: Piece = { id, polygon: poly, bbox: bboxOf(poly), cat: categoryOf(piece as never), pclass: String(piece.piece_class ?? ''), group };
        this.#pieces.push(e);
        if (!this.#groupPolys.has(group)) this.#groupPolys.set(group, []);
        this.#groupPolys.get(group)!.push({ polygon: poly, bbox: e.bbox });
      }
      for (const w of (Array.isArray(piece.walls) ? piece.walls : []) as Dict[]) {
        if (w.blocks_los === false) continue;
        const a = toP(w.start);
        const b = toP(w.end);
        this.#walls.push({ a, b, bbox: bboxOf([a, b]) });
      }
    }
  }

  #prepareObservers(state: Dict): void {
    const unit = state.units?.[this.sourceUnitId];
    const models = ((unit?.models ?? []) as Dict[]).filter((m) => m && m.alive !== false && !(modelPos(m).x === 0 && modelPos(m).y === 0));
    const rim = models.length <= 2 ? 8 : models.length <= 5 ? 4 : 0;
    for (const m of models) {
      const pos = modelPos(m);
      const radius = baseRadiusPx(Number(m.base_mm ?? 32));
      const points = [pos];
      for (let i = 0; i < rim; i++) {
        const a = (TAU * i) / rim;
        points.push({ x: pos.x + Math.cos(a) * radius, y: pos.y + Math.sin(a) * radius });
      }
      const groups = new Set<string>();
      const feats = new Set<string>();
      for (const p of this.#pieces) {
        const bb = p.bbox;
        if (pos.x < bb.x0 - radius || pos.x > bb.x1 + radius || pos.y < bb.y0 - radius || pos.y > bb.y1 + radius) continue;
        const centre = isPointInPolygonPx(pos, p.polygon);
        if (centre || circleOverlapsPolygon(pos, radius, p.polygon)) {
          groups.add(p.group);
          if (centre) feats.add(p.id);
        }
      }
      const ground = Number(m.elevation_inches ?? 0) < 3;
      for (const p of points) this.#observers.push({ pos: p, ground, groups, feats });
    }
  }

  #span(e: Blocker, o: P, verts: readonly P[]): void {
    if (verts.length === 0) {
      e.full = true;
      return;
    }
    const ref = ang(sub(verts[0], o));
    let lo = 0;
    let hi = 0;
    for (const v of verts) {
      const d = wrapPi(ang(sub(v, o)) - ref);
      lo = Math.min(lo, d);
      hi = Math.max(hi, d);
    }
    if (hi - lo > Math.PI) {
      e.full = true;
      return;
    }
    e.full = false;
    e.ref = ref;
    e.lo = lo - EPS_ANG * 8;
    e.hi = hi + EPS_ANG * 8;
  }

  #newSweep(obs: Observer): Sweep {
    const blockers: Blocker[] = [];
    for (const p of this.#pieces) {
      if (p.pclass !== 'feature' && (p.cat === 'light' || p.cat === 'dense') && !obs.groups.has(p.group)) {
        const e: Blocker = { polygon: p.polygon, bbox: p.bbox, excl: this.#groupPolys.get(p.group) ?? [], full: true, ref: 0, lo: 0, hi: 0 };
        this.#span(e, obs.pos, p.polygon);
        blockers.push(e);
      }
      if (p.pclass !== 'area' && p.cat === 'dense' && obs.ground && !obs.feats.has(p.id)) {
        const e: Blocker = { polygon: p.polygon, bbox: p.bbox, excl: [{ polygon: p.polygon, bbox: p.bbox }], full: true, ref: 0, lo: 0, hi: 0 };
        this.#span(e, obs.pos, p.polygon);
        blockers.push(e);
      }
    }
    for (const w of this.#walls) {
      const e: Blocker = { wall: { a: w.a, b: w.b }, bbox: w.bbox, excl: [], full: true, ref: 0, lo: 0, hi: 0 };
      this.#span(e, obs.pos, [w.a, w.b]);
      blockers.push(e);
    }
    const raw: number[] = [];
    const o = obs.pos;
    for (const p of this.#pieces) for (const v of p.polygon) { const a = ang(sub(v, o)); raw.push(a - EPS_ANG, a + EPS_ANG); }
    for (const w of this.#walls) for (const v of [w.a, w.b]) { const a = ang(sub(v, o)); raw.push(a - EPS_ANG, a + EPS_ANG); }
    for (const c of [{ x: 0, y: 0 }, { x: this.boardPx.x, y: 0 }, this.boardPx, { x: 0, y: this.boardPx.y }]) raw.push(ang(sub(c, o)));
    for (let i = 0; i < UNIFORM_FILL_RAYS; i++) raw.push(-Math.PI + (TAU * i) / UNIFORM_FILL_RAYS);
    raw.sort((a, b) => a - b);
    const angles: number[] = [];
    let last = Infinity;
    for (const a of raw) {
      if (last === Infinity || Math.abs(a - last) > 0.00001) {
        angles.push(a);
        last = a;
      }
    }
    return { obs, blockers, angles, intervals: [], tris: [], gaps: [] };
  }

  #exitT(o: P, dir: P): number {
    let t = Infinity;
    if (dir.x > 0.00001) t = Math.min(t, (this.boardPx.x - o.x) / dir.x);
    else if (dir.x < -0.00001) t = Math.min(t, -o.x / dir.x);
    if (dir.y > 0.00001) t = Math.min(t, (this.boardPx.y - o.y) / dir.y);
    else if (dir.y < -0.00001) t = Math.min(t, -o.y / dir.y);
    return t === Infinity ? 0 : Math.max(t, 0);
  }

  /** _cast_ray: the visible [t0, t1] intervals along the ray, capped at the board edge. */
  #castRay(s: Sweep, a: number): number[][] {
    const o = s.obs.pos;
    const dir = { x: Math.cos(a), y: Math.sin(a) };
    const tMax = this.#exitT(o, dir);
    if (tMax <= 0) return [];
    const end = { x: o.x + dir.x * tMax, y: o.y + dir.y * tMax };
    const blocked: number[][] = [];
    for (const b of s.blockers) {
      if (!b.full) {
        const d = wrapPi(a - b.ref);
        if (d < b.lo || d > b.hi) continue;
      }
      if (!rayHitsRect(o, dir, tMax, b.bbox)) continue;
      if (b.wall) {
        const h = segmentIntersectsSegmentPx(o, end, b.wall.a, b.wall.b);
        if (h) blocked.push([Math.max((h.x - o.x) * dir.x + (h.y - o.y) * dir.y, 0), tMax]);
        continue;
      }
      const ts = polygonCrossings(o, end, dir, b.polygon!);
      if (ts.length === 0) continue;
      const tEnter = ts[0];
      const windows: number[][] = [];
      for (const ex of b.excl) {
        if (!rayHitsRect(o, dir, tMax, ex.bbox)) continue;
        const ets = polygonCrossings(o, end, dir, ex.polygon);
        if (ets.length === 0) continue;
        const bounds = [0, ...ets, tMax];
        for (let i = 0; i < bounds.length - 1; i++) {
          const lo = bounds[i];
          const hi = bounds[i + 1];
          if (hi - lo < EPS_T) continue;
          const mid = (lo + hi) * 0.5;
          if (isPointInPolygonPx({ x: o.x + dir.x * mid, y: o.y + dir.y * mid }, ex.polygon)) windows.push([lo, hi]);
        }
      }
      if (windows.length === 0) blocked.push([tEnter, tMax]);
      else {
        windows.sort((x, y) => x[0] - y[0]);
        let cursor = tEnter;
        for (const w of windows) {
          if (w[1] <= cursor) continue;
          if (w[0] > cursor) blocked.push([cursor, Math.min(w[0], tMax)]);
          cursor = Math.max(cursor, w[1]);
          if (cursor >= tMax) break;
        }
        if (cursor < tMax) blocked.push([cursor, tMax]);
      }
    }
    if (blocked.length === 0) return [[0, tMax]];
    blocked.sort((x, y) => x[0] - y[0]);
    const visible: number[][] = [];
    let open = 0;
    for (const b of blocked) {
      if (b[0] - open > EPS_T) visible.push([open, b[0]]);
      open = Math.max(open, b[1]);
    }
    if (tMax - open > EPS_T) visible.push([open, tMax]);
    return visible;
  }

  /** _finish_observer: stitch every overlapping interval pair of adjacent rays into a quad (two triangles). */
  #finish(s: Sweep): void {
    const o = s.obs.pos;
    const n = s.angles.length;
    for (let i = 0; i < n; i++) {
      s.gaps.push(s.tris.length / 3);
      const j = (i + 1) % n;
      const di = { x: Math.cos(s.angles[i]), y: Math.sin(s.angles[i]) };
      const dj = { x: Math.cos(s.angles[j]), y: Math.sin(s.angles[j]) };
      for (const a of s.intervals[i]) for (const b of s.intervals[j]) {
        if (a[0] >= b[1] - EPS_T || b[0] >= a[1] - EPS_T) continue;
        const a0 = { x: o.x + di.x * a[0], y: o.y + di.y * a[0] };
        const a1 = { x: o.x + di.x * a[1], y: o.y + di.y * a[1] };
        const b0 = { x: o.x + dj.x * b[0], y: o.y + dj.y * b[0] };
        const b1 = { x: o.x + dj.x * b[1], y: o.y + dj.y * b[1] };
        const cross = (p: P, q: P): number => p.x * q.y - p.y * q.x;
        if (Math.abs(cross(sub(a1, a0), sub(b1, a0))) > 0.5) s.tris.push(a0, a1, b1);
        if (Math.abs(cross(sub(b1, a0), sub(b0, a0))) > 0.5) s.tris.push(a0, b1, b0);
      }
    }
    s.gaps.push(s.tris.length / 3);
  }

  /** _line_blocked_11e_fast: the per-line judge for a point target. */
  #lineBlocked(a: P, b: P, obs: Observer, cellGroups: Set<string>, cellFeats: Set<string>): boolean {
    const seg = bboxOf([a, b]);
    for (const p of this.#pieces) {
      if (!rectsIntersect(seg, p.bbox) || !segHitsPolygon(a, b, p.polygon)) continue;
      if (p.pclass !== 'feature' && (p.cat === 'light' || p.cat === 'dense') && !obs.groups.has(p.group) && !cellGroups.has(p.group)) return true;
      if (p.pclass !== 'area' && p.cat === 'dense' && obs.ground && !obs.feats.has(p.id) && !cellFeats.has(p.id)) return true;
    }
    for (const w of this.#walls) if (rectsIntersect(seg, w.bbox) && segmentIntersectsSegmentPx(a, b, w.a, w.b) !== null) return true;
    return false;
  }

  /** point_state_at: the exact judge (STATE_VISIBLE when any observer point sees `pos`). */
  pointStateAt(pos: P): number {
    if (this.reason !== '' || this.#observers.length === 0) return STATE_UNKNOWN;
    if (pos.x < 0 || pos.y < 0 || pos.x > this.boardPx.x || pos.y > this.boardPx.y) return STATE_UNKNOWN;
    const cg = new Set<string>();
    const cf = new Set<string>();
    for (const p of this.#pieces) {
      if (pos.x >= p.bbox.x0 - 0.01 && pos.x <= p.bbox.x1 + 0.01 && pos.y >= p.bbox.y0 - 0.01 && pos.y <= p.bbox.y1 + 0.01 && isPointInPolygonPx(pos, p.polygon)) {
        cg.add(p.group);
        cf.add(p.id);
      }
    }
    for (const o of this.#observers) if (!this.#lineBlocked(o.pos, pos, o, cg, cf)) return STATE_VISIBLE;
    return STATE_HIDDEN;
  }

  /** sweep_point_visible: is P inside the RENDERED visible fans? */
  sweepPointVisible(p: P): boolean {
    for (const s of this.#sweeps) {
      const n = s.angles.length;
      if (n < 2) continue;
      const th = ang(sub(p, s.obs.pos));
      let gap: number;
      if (th < s.angles[0] || th >= s.angles[n - 1]) gap = n - 1;
      else {
        let lo = 0;
        let hi = n - 1;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (s.angles[mid] <= th) lo = mid;
          else hi = mid;
        }
        gap = lo;
      }
      for (let t = s.gaps[gap]; t < s.gaps[gap + 1]; t++) if (pointInTriangle(p, s.tris[t * 3], s.tris[t * 3 + 1], s.tris[t * 3 + 2])) return true;
    }
    return false;
  }

  /** seen_ratio: the share of the board in sight, by seeded point sampling through the exact judge. */
  seenRatio(samples = 500, seed = 1337): number {
    if (this.reason !== '') return 0;
    if (this.#seen >= 0) return this.#seen;
    const rng = new GodotRng(0);
    rng.seed = seed;
    let seen = 0;
    for (let i = 0; i < samples; i++) if (this.pointStateAt({ x: rng.randf() * this.boardPx.x, y: rng.randf() * this.boardPx.y }) === STATE_VISIBLE) seen++;
    this.#seen = seen / samples;
    return this.#seen;
  }

  /**
   * run_self_check part B: the rendered fans vs the exact judge over seeded points; points within a hair of a
   * shadow edge (detected by offset probing) are skipped. {checked, mismatches, skipped}.
   */
  selfCheck(samples = 100, seed = 1337): { checked: number; mismatches: number; skipped: number } {
    const rng = new GodotRng(0);
    rng.seed = seed;
    let checked = 0, mismatches = 0, skipped = 0;
    for (let i = 0; i < samples; i++) {
      const p = { x: rng.randf() * this.boardPx.x, y: rng.randf() * this.boardPx.y };
      const want = this.pointStateAt(p) === STATE_VISIBLE;
      const near = [[2, 0], [-2, 0], [0, 2], [0, -2]].some(([dx, dy]) => (this.pointStateAt({ x: p.x + dx, y: p.y + dy }) === STATE_VISIBLE) !== want);
      if (near) {
        skipped++;
        continue;
      }
      checked++;
      if (this.sweepPointVisible(p) !== want) mismatches++;
    }
    return { checked, mismatches, skipped };
  }

  /** The map as SVG: the hidden base and the visible fans, opaque inside one group faded together (GROUP_ALPHA). */
  svg(): string {
    if (this.reason !== '') return '';
    const f = (v: number): string => (Math.round(v * 10) / 10).toString();
    const paths = this.#sweeps.map((s) => {
      const d: string[] = [];
      for (let t = 0; t < s.tris.length; t += 3) d.push(`M${f(s.tris[t].x)} ${f(s.tris[t].y)}L${f(s.tris[t + 1].x)} ${f(s.tris[t + 1].y)}L${f(s.tris[t + 2].x)} ${f(s.tris[t + 2].y)}Z`);
      return `<path class="fan" d="${d.join('')}" fill="rgb(255,107,41)" stroke="rgb(255,107,41)" stroke-width="0.6"/>`;
    });
    return `<g class="vision-map" data-unit="${this.sourceUnitId}" data-observers="${this.#observers.length}" data-rays="${this.totalRays}" opacity="0.36" pointer-events="none"><rect x="0" y="0" width="${this.boardPx.x}" height="${this.boardPx.y}" fill="rgb(13,31,140)"/>${paths.join('')}</g>`;
  }
}

export interface VisionRow {
  uid: string;
  owner: number;
  name: string;
}

/** VisionMapPanel._on_board_units: deployed, not embarked, with a positioned model; sorted by owner, name, id. */
export function visionMapUnits(state: Dict): VisionRow[] {
  const rows: VisionRow[] = [];
  for (const [uid, u] of Object.entries((state.units ?? {}) as Dict)) {
    if (!u || typeof u !== 'object') continue;
    const st = u.status;
    if (st === 0 || st === 'UNDEPLOYED' || st === 7 || st === 'IN_RESERVES') continue;
    if (u.embarked_in !== null && u.embarked_in !== undefined) continue;
    if (!((u.models ?? []) as Dict[]).some((m) => m && m.alive !== false && !(modelPos(m).x === 0 && modelPos(m).y === 0))) continue;
    rows.push({ uid, owner: Number(u.owner ?? 0), name: String(u.meta?.name ?? uid) });
  }
  rows.sort((a, b) => (a.owner !== b.owner ? a.owner - b.owner : a.name !== b.name ? (a.name < b.name ? -1 : 1) : a.uid < b.uid ? -1 : 1));
  return rows;
}
