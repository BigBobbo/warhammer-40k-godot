// Plain board geometry for the AI's own estimates. Positions are board pixels (40 px = 1").
// Legality is never decided here: the placement tool asks the engine's rules for that.
import { modelDistancePxState } from '@w40k/engine/rules/state-geometry';
import { placement } from '@w40k/engine/phases/setup';
import type { Dict } from '../position.ts';

export const PX = 40;
export const MM = PX / 25.4;

export interface Pt { readonly x: number; readonly y: number }

/** Math.hypot for two numbers, to the last digit (test/facts.test.ts), without the list of arguments it makes each time: five times as fast. */
export function hypot(x: number, y: number): number {
  const a = Math.abs(x), b = Math.abs(y);
  const most = a > b ? a : b;
  if (!(a + b < Infinity)) return Math.hypot(x, y);
  if (most === 0) return 0;
  const p = a / most, q = b / most;
  return Math.sqrt(p * p + q * q) * most;
}

export const dist = (a: Pt, b: Pt): number => hypot(a.x - b.x, a.y - b.y);
export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

export function inPolygon(p: Pt, poly: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function pointToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0, 1) : 0;
  return hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** 0 inside the polygon, else the distance to its nearest edge. */
export function pointToPolygon(p: Pt, poly: readonly Pt[]): number {
  if (inPolygon(p, poly)) return 0;
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    // pointToSegment, but the root only for an edge that may be nearer than the nearest so far
    const a = poly[j];
    const dx = poly[i].x - a.x, dy = poly[i].y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0, 1) : 0;
    const x = p.x - a.x - t * dx, y = p.y - a.y - t * dy;
    if (x * x + y * y > best * best * 1.000001) continue;
    const d = hypot(x, y);
    if (d < best) best = d;
  }
  return best;
}

export function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o = (p: Pt, q: Pt, r: Pt): number => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

export function segmentTouches(a: Pt, b: Pt, poly: readonly Pt[]): boolean {
  if (inPolygon(a, poly) || inPolygon(b, poly)) return true;
  for (let i = 0; i < poly.length; i++) if (segmentsCross(a, b, poly[i], poly[(i + 1) % poly.length])) return true;
  return false;
}

/** One model's footprint at a position. `r` is the radius of the circle round the whole base. */
export interface Base {
  readonly x: number;
  readonly y: number;
  readonly rot: number;
  readonly round: boolean;
  readonly r: number;
  readonly geo: Dict;
}

export function baseOf(m: Dict, at?: Pt, rot?: number): Base {
  const p = at ?? m.position ?? { x: 0, y: 0 };
  const type = String(m.base_type ?? 'circular');
  const round = type !== 'oval' && type !== 'rectangular';
  const d = m.base_dimensions ?? {};
  const w = Number(d.width ?? m.base_mm ?? 32);
  const l = Number(d.length ?? m.base_mm ?? 32);
  const r = round ? (Number(m.base_mm ?? 32) / 2) * MM : (type === 'oval' ? Math.max(w, l) / 2 : hypot(w, l) / 2) * MM;
  const rotation = Number(rot ?? m.rotation ?? 0);
  return { x: Number(p.x), y: Number(p.y), rot: rotation, round, r, geo: { base_mm: m.base_mm, base_type: type, base_dimensions: d, elevation_inches: m.elevation_inches ?? 0 } };
}

export const moveBase = (b: Base, at: Pt, rot = b.rot): Base => ({ ...b, x: at.x, y: at.y, rot });

/** Half the width and height of the smallest upright box round the base, turned as it is. */
export function halfSpan(b: Base): Pt {
  if (b.round) return { x: b.r, y: b.r };
  const d = b.geo.base_dimensions as Dict;
  const l = (Number(d.length ?? b.geo.base_mm) / 2) * MM;
  const w = (Number(d.width ?? b.geo.base_mm) / 2) * MM;
  const c = Math.abs(Math.cos(b.rot));
  const s = Math.abs(Math.sin(b.rot));
  return b.geo.base_type === 'rectangular' ? { x: l * c + w * s, y: l * s + w * c } : { x: hypot(l * c, w * s), y: hypot(l * s, w * c) };
}

/** 03.03: more than 9" (less a hair) apart, measured from the oval itself even at that distance. */
export function beyondNine(a: Base, b: Base, hair: number): boolean {
  const d = gap(a, b);
  if (d > 9 * PX - hair) return true;
  if ((a.round && b.round) || d <= 6 * PX) return false;
  return modelDistancePxState(dictOf(a), dictOf(b)) > 9 * PX - hair;
}

/** Edge-to-edge distance in px (0 when the bases touch or overlap). */
export function gap(a: Base, b: Base): number {
  const c = hypot(a.x - b.x, a.y - b.y);
  if (a.round && b.round) return Math.max(0, c - a.r - b.r);
  const far = c - a.r - b.r;
  if (far > 6 * PX) return far; // far apart the circle round the base is close enough
  // the engine's distance is between outlines: it is above 0 for bases that overlap, so rule that out first
  if (a.geo.base_type === 'rectangular' && b.round) return toRectangle(a, b);
  if (b.geo.base_type === 'rectangular' && a.round) return toRectangle(b, a);
  if (modelsOverlap(a, b)) return 0;
  const d = modelDistancePxState(dictOf(a), dictOf(b));
  // the engine measures an oval between points along its rim: up to 0.14" too much, so bases that just overlap look apart
  return d < 0.2 * PX && (rimInside(a, b) || rimInside(b, a)) ? 0 : d;
}

/** 96 points round a rim, worked out once. */
const COS = Array.from({ length: 96 }, (_, i) => Math.cos((i * Math.PI) / 48));
const SIN = Array.from({ length: 96 }, (_, i) => Math.sin((i * Math.PI) / 48));

/** Is a point of the rim of `a` inside `b`? */
function rimInside(a: Base, b: Base): boolean {
  const half = (x: Base): [number, number] => { const d = x.geo.base_dimensions as Dict; return x.round ? [x.r, x.r] : [(Number(d.length ?? x.geo.base_mm) / 2) * MM, (Number(d.width ?? x.geo.base_mm) / 2) * MM]; };
  const [[l, w], [L, W]] = [half(a), half(b)];
  const [c, s, C, S] = [Math.cos(a.rot), Math.sin(a.rot), Math.cos(b.rot), Math.sin(b.rot)];
  const square = b.geo.base_type === 'rectangular', oblong = a.geo.base_type === 'rectangular';
  for (let i = 0; i < 96; i++) {
    let u = l * COS[i]!, v = w * SIN[i]!;
    if (oblong) { const k = Math.max(Math.abs(u) / l, Math.abs(v) / w); u /= k; v /= k; }
    const x = a.x + u * c - v * s - b.x;
    const y = a.y + u * s + v * c - b.y;
    const p = (x * C + y * S) / L;
    const q = (y * C - x * S) / W;
    if (square ? Math.max(Math.abs(p), Math.abs(q)) < 1 : p * p + q * q < 1) return true;
  }
  return false;
}

/** px from a round base to a rectangular hull. */
function toRectangle(hull: Base, o: Base): number {
  const c = Math.cos(-hull.rot);
  const s = Math.sin(-hull.rot);
  const dx = o.x - hull.x;
  const dy = o.y - hull.y;
  const d = hull.geo.base_dimensions as Dict;
  const u = Math.max(0, Math.abs(dx * c - dy * s) - (Number(d.length ?? hull.geo.base_mm) / 2) * MM);
  const v = Math.max(0, Math.abs(dx * s + dy * c) - (Number(d.width ?? hull.geo.base_mm) / 2) * MM);
  return Math.max(0, hypot(u, v) - o.r);
}

const dictOf = (b: Base): Dict => ({ ...b.geo, position: { x: b.x, y: b.y }, rotation: b.rot });
const modelsOverlap = (a: Base, b: Base): boolean => placement.modelsOverlapPx(dictOf(a) as never, dictOf(b) as never);
