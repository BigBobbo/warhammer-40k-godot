// The battlefield as the AI reads it: sight blockers, objectives and deployment zones. Fixed for the
// whole game, so it is worked out once.
import { halfSpan, hypot, inPolygon, pointToPolygon, segmentTouches, PX } from './geometry.ts';
import type { Base, Pt } from './geometry.ts';
import { other } from '../position.ts';
import type { Dict, Seat } from '../position.ts';

export interface Piece { readonly id: string; readonly group: string; readonly area: boolean; readonly dense: boolean; readonly solid: boolean; readonly poly: readonly Pt[]; readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number }

export interface Objective {
  readonly id: string;
  readonly at: Pt;
  /** The terrain area(s) that are the objective (14.01); empty: the marker itself. */
  readonly areas: readonly (readonly Pt[])[];
  /** Whose home objective it is, 0 for none. */
  readonly home: number;
  readonly central: boolean;
  readonly noMansLand: boolean;
}

const HALF = PX / 2;
/** The points of the grid that sight is checked on, x and y in turns; the same point is not named twice. */
export function gridPoints(all: readonly Pt[]): readonly number[] {
  const out: number[] = [];
  for (const p of all) {
    const x = Math.round(p.x / HALF), y = Math.round(p.y / HALF);
    let known = false;
    for (let i = 0; i < out.length; i += 2) if (out[i] === x && out[i + 1] === y) known = true;
    if (!known) out.push(x, y);
  }
  return out;
}

const pts = (v: unknown): Pt[] => (Array.isArray(v) ? v : ((v as Dict)?.data ?? [])).map((p: Dict | number[]) => (Array.isArray(p) ? { x: Number(p[0]), y: Number(p[1]) } : { x: Number(p.x), y: Number(p.y) }));

export class Table {
  readonly width: number;
  readonly height: number;
  readonly objectives: readonly Objective[];
  readonly zones: Readonly<Record<Seat, readonly Pt[]>>;
  private readonly pieces: readonly Piece[];
  private readonly areas: readonly Piece[];
  private readonly sightCache = new Map<number, boolean>();

  constructor(board: Dict) {
    this.width = Number(board.size?.width ?? 44) * PX;
    this.height = Number(board.size?.height ?? 60) * PX;
    const zone = (p: Seat): Pt[] => pts(((board.deployment_zones ?? []) as Dict[]).find((z) => Number(z.player) === p)?.poly ?? []).map((q) => ({ x: q.x * PX, y: q.y * PX }));
    this.zones = { 1: zone(1), 2: zone(2) };
    const raw = (board.terrain_features ?? board.terrain ?? []) as Dict[];
    this.pieces = raw.map((t) => {
      const poly = pts(t.polygon);
      const xs = poly.map((p) => p.x);
      const ys = poly.map((p) => p.y);
      return {
        id: String(t.id),
        group: String(t.link_group ?? t.id),
        area: String(t.piece_class ?? 'area') !== 'feature',
        dense: t.category === 'dense',
        solid: t.category === 'light' || t.category === 'dense',
        poly,
        x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys),
      };
    }).filter((p) => p.poly.length >= 3 && p.solid);
    this.areas = this.pieces.filter((p) => p.area);
    this.objectives = ((board.objectives ?? []) as Dict[]).map((o) => {
      const src = new Set(((o.source_pieces ?? []) as unknown[]).map(String));
      return {
        id: String(o.id),
        at: { x: Number(o.position.x), y: Number(o.position.y) },
        areas: raw.filter((t) => src.has(String(t.id))).map((t) => pts(t.polygon)),
        home: o.designation === 'home' ? Number(String(o.zone).replace('player', '')) || 0 : 0,
        central: o.designation === 'central',
        noMansLand: String(o.zone) === 'no_mans_land',
      };
    });
  }

  /** The pieces that can block sight or movement. */
  blockers(): readonly Piece[] { return this.pieces; }

  /** Whether a straight line of sight between two points is clear (06.01, 13.10). Checked on a half-inch grid. */
  sees(a: Pt, b: Pt): boolean { return this.seesFrom(Math.round(a.x / HALF), Math.round(a.y / HALF), Math.round(b.x / HALF), Math.round(b.y / HALF)); }

  /** The same for two points of the half-inch grid. */
  seesFrom(ax: number, ay: number, bx: number, by: number): boolean {
    const g = HALF;
    const ka = ax * 128 + ay, kb = bx * 128 + by;
    const key = ka < kb ? ka * 16384 + kb : kb * 16384 + ka;
    let hit = this.sightCache.get(key);
    if (hit === undefined) {
      if (this.sightCache.size > 400000) this.sightCache.clear();
      hit = this.clear({ x: ax * g, y: ay * g }, { x: bx * g, y: by * g });
      this.sightCache.set(key, hit);
    }
    return hit;
  }

  private clear(a: Pt, b: Pt): boolean {
    const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
    const inside = new Set<string>();
    for (const p of this.areas) if ((this.near(p, a) && inPolygon(a, p.poly)) || (this.near(p, b) && inPolygon(b, p.poly))) inside.add(p.group);
    for (const p of this.pieces) {
      if (p.x1 < x0 || p.x0 > x1 || p.y1 < y0 || p.y0 > y1) continue;
      if (p.area ? inside.has(p.group) : !p.dense || inPolygon(a, p.poly) || inPolygon(b, p.poly)) continue;
      if (segmentTouches(a, b, p.poly)) return false;
    }
    return true;
  }

  private near(p: Piece, q: Pt): boolean {
    return q.x >= p.x0 && q.x <= p.x1 && q.y >= p.y0 && q.y <= p.y1;
  }

  /** The base touches a terrain area with light or dense terrain (13.08 cover, 13.09 hidden); `dense`: with dense terrain only. */
  inTerrain(b: Base, dense = false): boolean {
    for (const p of this.areas) {
      if ((dense && !p.dense) || b.x + b.r < p.x0 || b.x - b.r > p.x1 || b.y + b.r < p.y0 || b.y - b.r > p.y1) continue;
      if (pointToPolygon(b, p.poly) < b.r) return true;
    }
    return false;
  }

  /** px from the base's edge to being within range of the objective (0: within range, 14.02). */
  toObjective(b: Base, o: Objective): number {
    let best = Infinity;
    if (o.areas.length === 0) best = Math.max(0, hypot(b.x - o.at.x, b.y - o.at.y) - 3.8 * PX);
    else for (const a of o.areas) best = Math.min(best, pointToPolygon(b, a));
    return Math.max(0, best - (b.round ? b.r : b.r * 0.75));
  }

  onBoard(b: Base): boolean {
    const { x, y } = halfSpan(b);
    return b.x >= x && b.y >= y && b.x <= this.width - x && b.y <= this.height - y;
  }

  /** The middle of a seat's deployment zone. */
  zoneCentre(seat: Seat): Pt {
    const z = this.zones[seat];
    if (z.length === 0) return { x: this.width / 2, y: this.height / 2 };
    return { x: z.reduce((s, p) => s + p.x, 0) / z.length, y: z.reduce((s, p) => s + p.y, 0) / z.length };
  }

  /** px from the point to the enemy's deployment zone. */
  toEnemyZone(p: Pt, seat: Seat): number {
    return pointToPolygon(p, this.zones[other(seat)]);
  }
}

const tables = new WeakMap<object, Table>();
/** The table of a game; the same one, with all it has worked out, for every copy that shares the game's terrain. */
export function tableOf(board: Dict): Table {
  const key = board.terrain_features as object | undefined;
  if (key === undefined || key === null) return new Table(board);
  let t = tables.get(key);
  if (!t) tables.set(key, (t = new Table(board)));
  return t;
}
