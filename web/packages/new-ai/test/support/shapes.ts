// The referee's own geometry, in inches. It shares no code with the engine or the AI, so a mistake in
// theirs cannot hide itself. Bases are polygons (a round base: 48 sides, drawn through the true circle).
export interface P { readonly x: number; readonly y: number }
export interface Shape { readonly c: P; readonly r: number; readonly round: boolean; readonly pts: readonly P[] }

const PX = 40;
const inch = (mm: number): number => mm / 25.4;

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

export function shapeOf(model: Dict, at?: P, rot?: number): Shape {
  const c = at ?? { x: Number(model.position.x) / PX, y: Number(model.position.y) / PX };
  const a = Number(rot ?? model.rotation ?? 0);
  const type = model.base_type ?? 'circular';
  const l = inch(Number(model.base_dimensions?.length ?? model.base_mm)) / 2;
  const w = inch(Number(model.base_dimensions?.width ?? model.base_mm)) / 2;
  const turn = (x: number, y: number): P => ({ x: c.x + x * Math.cos(a) - y * Math.sin(a), y: c.y + x * Math.sin(a) + y * Math.cos(a) });
  if (type === 'rectangular') return { c, round: false, r: Math.hypot(l, w), pts: [turn(-l, -w), turn(l, -w), turn(l, w), turn(-l, w)] };
  const round = type !== 'oval';
  const [rx, ry] = round ? [inch(Number(model.base_mm)) / 2, inch(Number(model.base_mm)) / 2] : [l, w];
  const pts = Array.from({ length: 48 }, (_x, i) => turn(rx * Math.cos((i * Math.PI) / 24), ry * Math.sin((i * Math.PI) / 24)));
  return { c, round, r: Math.max(rx, ry), pts };
}

export const dist = (a: P, b: P): number => Math.hypot(a.x - b.x, a.y - b.y);

export function inside(p: P, poly: readonly P[]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

export function toSegment(p: P, a: P, b: P): number {
  const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2));
  return dist(p, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
}

function crossing(a: P, b: P, c: P, d: P): boolean {
  const s = (p: P, q: P, r: P): number => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  return s(a, b, c) * s(a, b, d) < 0 && s(c, d, a) * s(c, d, b) < 0;
}

const edges = (p: readonly P[]): [P, P][] => p.map((a, i) => [a, p[(i + 1) % p.length]]);

export function polygonGap(a: readonly P[], b: readonly P[]): number {
  if (inside(a[0], b) || inside(b[0], a)) return 0;
  let best = Infinity;
  for (const [p, q] of edges(a)) for (const [r, s] of edges(b)) {
    if (crossing(p, q, r, s)) return 0;
    best = Math.min(best, toSegment(p, r, s), toSegment(r, p, q));
  }
  return best;
}

/** Edge to edge, 0 when they touch or overlap. */
export function gap(a: Shape, b: Shape): number {
  const c = dist(a.c, b.c) - a.r - b.r;
  return (a.round && b.round) || c > 14 ? Math.max(0, c) : polygonGap(a.pts, b.pts);
}

/** How deep two bases overlap, roughly: how far apart they still touch when `a` is shrunk. */
export function overlaps(a: Shape, b: Shape, slack: number): boolean {
  if (dist(a.c, b.c) >= a.r + b.r) return false;
  const k = Math.max(0, 1 - slack / a.r);
  const small: Shape = { ...a, r: a.r * k, pts: a.pts.map((p) => ({ x: a.c.x + (p.x - a.c.x) * k, y: a.c.y + (p.y - a.c.y) * k })) };
  return gap(small, b) <= 0;
}

/** Whether a base, moved in a straight line, touches a polygon (sampled every tenth of an inch). */
export function sweeps(model: Dict, from: P, to: P, rot: number, poly: readonly P[], slack: number): boolean {
  const n = Math.max(1, Math.ceil(dist(from, to) / 0.1));
  for (let i = 0; i <= n; i++) {
    const s = shapeOf(model, { x: from.x + ((to.x - from.x) * i) / n, y: from.y + ((to.y - from.y) * i) / n }, rot);
    if (!inside(s.c, poly) && !poly.some((p) => dist(p, s.c) < s.r + 0.5) && !edges(poly).some(([a, b]) => toSegment(s.c, a, b) < s.r)) continue;
    const k = 1 - slack / s.r;
    if (polygonGap(s.pts.map((p) => ({ x: s.c.x + (p.x - s.c.x) * k, y: s.c.y + (p.y - s.c.y) * k })), poly) <= 0) return true;
  }
  return false;
}
