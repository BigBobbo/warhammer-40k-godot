// AI5-ROUTE (AI quality, not a Godot port): route a unit that cannot cross dense terrain AROUND it.
//
// Godot's planner is greedy: when solid terrain blocks the straight line it turns the line, or takes one dogleg, and
// keeps the end that is nearest to the target AS THE CROW FLIES. A big base (Stompa, bikes) then parks in the corner
// of a ruin and stays there for the rest of the game. Here the end of the move is chosen by the length of the
// remaining ROUTE: a distance field over a 1" grid on which this base fits, spread out from the target. Moves are
// straight or one dogleg (what the driver can stage), as one block or, in a crowd, with each model on its own spot near
// its place in the block; every leg is checked against the same rules the Movement phase validates. The caller keeps its own plan unless the route is really shorter.

import { add, dist, mulS, str, sub, vec, type V } from '@w40k/engine/compat';
import { godotDefect } from '@w40k/engine/engine';
import { legCostInches } from '@w40k/engine/preview/movement';
import type { TerrainPiece } from '@w40k/engine/geometry';
import type { AiContext } from '../context.ts';
import { gdInt, get, type Dict } from '../gd.ts';
import { BOARD_HEIGHT_PX, BOARD_WIDTH_PX, PIXELS_PER_INCH } from '../util.ts';
import { getModelPosition, getUnitCentroid } from '../eval/damage.ts';
import { getDeployedModelsExcludingUnit } from '../phases/scout.ts';
import { destReallyOverlaps, edgeMarginPx, exactFormationIncoherent, enemyPathTester, getMonsterVehicleModels, moverRotation, pathCrossesMonsterVehicle, type MoveObstacle } from './collision.ts';
import { destOverlapsWall, getAliveModelsWithPositions, isPositionNearEnemy, pathBlockedBySolidTerrainDirect } from './compute.ts';

const COLS = Math.floor(BOARD_WIDTH_PX / PIXELS_PER_INCH) + 1;
const ROWS = Math.floor(BOARD_HEIGHT_PX / PIXELS_PER_INCH) + 1;
/** 16 directions: straight, diagonal and knight steps (path lengths within ~3% of the true ones). */
const STEPS: readonly (readonly [number, number])[] = [
  [1, 0], [0, 1], [1, 1], [1, -1], [1, 2], [2, 1], [2, -1], [1, -2],
  [-1, 0], [0, -1], [-1, -1], [-1, 1], [-1, -2], [-2, -1], [-2, 1], [-1, 2],
];
const STEP_LEN = STEPS.map(([x, y]) => Math.hypot(x, y));
/** An inch left between the end of the route and the target counts as this many inches of route. */
const STANDOFF_WEIGHT = 3.0;
/** The route replaces the caller's plan only when it leaves the unit at least this much closer (inches of route). */
export const ROUTE_MIN_GAIN = 0.5;
const MAX_TRIES = 6000;
/** Loose placement: how many ends are tried, how far a model may stand from its place in the block (inches). */
const LOOSE_TRIES = 60;
const LOOSE_RADIUS = 3;
/** A loose placement is used only when it leaves the unit at least this much closer than the best rigid one. */
const LOOSE_MIN_GAIN = 1.0;

interface Base { mm: number; type: string; dims: Dict }

/** The grid of one base shape on one board: which nodes it fits on and (lazily) which steps are clear. */
class Grid {
  readonly free = new Uint8Array(COLS * ROWS);
  readonly edges = new Int8Array(COLS * ROWS * 8); // 0 = not asked yet, 1 = clear, -1 = blocked
  readonly fields = new Map<string, Float64Array>();
  private readonly base: Base;
  private readonly kw: readonly unknown[];

  constructor(c: AiContext, base: Base, kw: readonly unknown[]) {
    this.base = base;
    this.kw = kw;
    const edge = edgeMarginPx(c, base.mm, base.type, base.dims);
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const p = node(x, y);
        if (p.x < edge || p.y < edge || p.x > BOARD_WIDTH_PX - edge || p.y > BOARD_HEIGHT_PX - edge) continue;
        if (!destOverlapsWall(c, p, base.mm, base.type, base.dims, kw)) this.free[y * COLS + x] = 1;
      }
    }
  }

  clear(c: AiContext, x: number, y: number, k: number): boolean {
    let ax = x, ay = y, d = k;
    if (k >= 8) { // the reverse of step k - 8: one answer per pair
      ax = x + STEPS[k][0];
      ay = y + STEPS[k][1];
      d = k - 8;
    }
    const i = (ay * COLS + ax) * 8 + d;
    if (this.edges[i] === 0) {
      const from = node(ax, ay), to = node(ax + STEPS[d][0], ay + STEPS[d][1]);
      this.edges[i] = pathBlockedBySolidTerrainDirect(c, from, to, this.base.mm, this.base.type, this.base.dims, this.kw) ? -1 : 1;
    }
    return this.edges[i] === 1;
  }

  /** Inches of route left from every node to `target` (Infinity where the base does not fit). */
  field(c: AiContext, target: V): Float64Array {
    const key = `${Math.round(target.x)},${Math.round(target.y)}`;
    let d = this.fields.get(key);
    if (d !== undefined) return d;
    d = new Float64Array(COLS * ROWS).fill(Infinity);
    // Dial's buckets (0.25"): every free node is a possible end of the route, at the stand-off price.
    const buckets: number[][] = [];
    const push = (i: number, v: number): void => { (buckets[Math.floor(v * 4)] ??= []).push(i); };
    for (let i = 0; i < d.length; i++) {
      if (this.free[i] === 0) continue;
      d[i] = STANDOFF_WEIGHT * dist(node(i % COLS, Math.floor(i / COLS)), target) / PIXELS_PER_INCH;
      push(i, d[i]);
    }
    for (let b = 0; b < buckets.length; b++) {
      const bucket = buckets[b];
      if (bucket === undefined) continue;
      for (let n = 0; n < bucket.length; n++) {
        const i = bucket[n];
        if (Math.floor(d[i] * 4) !== b) continue; // reached more cheaply already
        const x = i % COLS, y = Math.floor(i / COLS);
        for (let k = 0; k < STEPS.length; k++) {
          const nx = x + STEPS[k][0], ny = y + STEPS[k][1];
          if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
          const j = ny * COLS + nx;
          const v = d[i] + STEP_LEN[k];
          if (this.free[j] === 0 || v >= d[j] - 1e-9 || !this.clear(c, x, y, k)) continue;
          d[j] = v;
          push(j, v);
        }
      }
    }
    if (this.fields.size > 64) this.fields.clear();
    this.fields.set(key, d);
    return d;
  }
}

const node = (x: number, y: number): V => vec(x * PIXELS_PER_INCH, y * PIXELS_PER_INCH);

const grids = new WeakMap<readonly TerrainPiece[], Map<string, Grid>>();
function gridFor(c: AiContext, base: Base, kw: readonly unknown[]): Grid {
  const features = c.terrain.terrainFeatures();
  let m = grids.get(features);
  if (m === undefined) grids.set(features, (m = new Map()));
  const key = `${base.mm}|${base.type}|${JSON.stringify(base.dims)}|${kw.join(',')}`;
  let g = m.get(key);
  if (g === undefined) m.set(key, (g = new Grid(c, base, kw)));
  return g;
}

/** Inches of route left from any point: the best of the nearby nodes. */
function routeLeft(field: Float64Array, p: V): number {
  const gx = p.x / PIXELS_PER_INCH, gy = p.y / PIXELS_PER_INCH;
  let best = Infinity;
  for (let y = Math.floor(gy); y <= Math.floor(gy) + 1; y++) {
    for (let x = Math.floor(gx); x <= Math.floor(gx) + 1; x++) {
      if (x < 0 || y < 0 || x >= COLS || y >= ROWS) continue;
      best = Math.min(best, field[y * COLS + x] + Math.hypot(gx - x, gy - y));
    }
  }
  return best;
}

export interface RoutePlan { dests: Dict; waypoints: Dict[]; left: number }

/** The target each unit was last routed to, so an Advance re-planned for its roll keeps going to the same place. */
const routeTargets = new WeakMap<object, Map<string, V>>();
export function routeTargetOf(c: AiContext, unitId: string): V | null {
  // GODOT DEFECT AI5-ROUTE: off = Godot's re-plan along the old heading.
  return godotDefect(c.engine, 'AI5-ROUTE') ? null : routeTargets.get(c.mem)?.get(unitId) ?? null;
}

/**
 * The best straight or one-dogleg move by remaining route, or null: the switch is off, the unit flies, the caller's
 * plan was held back on purpose (`cautious`) with the way open, or nothing beats `current` (the caller's destinations, {} = none) by ROUTE_MIN_GAIN.
 */
export function planRoute(c: AiContext, unit: Dict, unitId: string, target: V, moveInches: number, snapshot: Dict, enemies: Dict, current: Dict, cautious: boolean): RoutePlan | null {
  // GODOT DEFECT AI5-ROUTE (switch; AI quality, not a rule): Godot steers by the straight-line distance only.
  if (godotDefect(c.engine, 'AI5-ROUTE')) return null;
  routeTargets.get(c.mem)?.delete(unitId);
  const kw = get(get(unit, 'meta', {}), 'keywords', []) as unknown[];
  if (kw.some((k) => str(k).toUpperCase() === 'FLY')) return null;
  const models = getAliveModelsWithPositions(c, unit);
  const centroid = getUnitCentroid(unit);
  if (models.length === 0 || centroid === null) return null;
  const base: Base = { mm: gdInt(get(models[0], 'base_mm', 32)), type: str(get(models[0], 'base_type', 'circular')), dims: get(models[0], 'base_dimensions', {}) as Dict };
  if (cautious && !pathBlockedBySolidTerrainDirect(c, centroid, target, base.mm, base.type, base.dims, kw)) return null;

  const field = gridFor(c, base, kw).field(c, target);
  let currentEnd = centroid;
  const ids = Object.keys(current);
  if (ids.length > 0) {
    let shift = vec(0, 0), n = 0;
    for (const m of models) {
      const d = current[str(get(m, 'id', ''))] as number[] | undefined;
      if (d === undefined) continue;
      shift = add(shift, sub(vec(d[0], d[1]), getModelPosition(m) as V));
      n += 1;
    }
    if (n > 0) currentEnd = add(centroid, mulS(shift, 1 / n));
  }
  const toBeat = Math.min(routeLeft(field, currentEnd), routeLeft(field, centroid)) - ROUTE_MIN_GAIN;

  // Every end within reach, best first; the rules are checked lazily until one is legal.
  const cap = moveInches - 0.05;
  const cands: { wp: V | null; end: V; left: number }[] = [];
  const consider = (wp: V | null, end: V): void => {
    const left = routeLeft(field, add(centroid, end));
    if (left < toBeat) cands.push({ wp, end, left: left + (wp === null ? 0 : 0.05) });
  };
  const legs = Math.floor(cap);
  const dir = (a: number): V => vec(Math.cos((a * Math.PI) / 12), Math.sin((a * Math.PI) / 12));
  for (let a = 0; a < 24; a++) {
    for (let l = 1; l <= legs; l++) consider(null, mulS(dir(a), l * PIXELS_PER_INCH));
    consider(null, mulS(dir(a), cap * PIXELS_PER_INCH));
    for (let l = 1; l < legs; l++) {
      const wp = mulS(dir(a), l * PIXELS_PER_INCH);
      for (let b = 0; b < 24; b++) {
        if (b === a) continue;
        for (const rest of [cap - l, (cap - l) * 0.6]) consider(wp, add(wp, mulS(dir(b), rest * PIXELS_PER_INCH)));
      }
    }
  }
  if (cands.length === 0) return null;
  cands.sort((p, q) => p.left - q.left);

  const others = getDeployedModelsExcludingUnit(snapshot, unitId) as readonly MoveObstacle[];
  const mv = getMonsterVehicleModels(c, snapshot, unitId);
  const crossesEnemy = enemyPathTester(c, unit);
  const shapes = models.map((m) => ({
    m, id: str(get(m, 'id', '')), pos: getModelPosition(m) as V, rot: moverRotation(c, m),
    mm: gdInt(get(m, 'base_mm', 32)), type: str(get(m, 'base_type', 'circular')), dims: get(m, 'base_dimensions', {}) as Dict,
  }));
  type Shape = (typeof shapes)[number];
  const at = (s: Shape, p: V): MoveObstacle => ({ position: p, base_mm: s.mm, base_type: s.type, base_dimensions: s.dims, rotation: s.rot });
  const stops = (s: Shape, p: V, own: readonly MoveObstacle[]): boolean => {
    const edge = edgeMarginPx(c, s.mm, s.type, s.dims);
    return p.x >= edge && p.y >= edge && p.x <= BOARD_WIDTH_PX - edge && p.y <= BOARD_HEIGHT_PX - edge
      && !isPositionNearEnemy(c, p, enemies, unit) && !destOverlapsWall(c, p, s.mm, s.type, s.dims, kw)
      && !destReallyOverlaps(c, p, s.mm, s.type, s.dims, others, s.rot) && !destReallyOverlaps(c, p, s.mm, s.type, s.dims, own, s.rot);
  };
  const legOk = (s: Shape, from: V, to: V): boolean =>
    !pathBlockedBySolidTerrainDirect(c, from, to, s.mm, s.type, s.dims, kw)
    && !(crossesEnemy !== null && crossesEnemy(from, to, s.m))
    && !(mv.length > 0 && pathCrossesMonsterVehicle(c, from, to, s.mm, s.type, s.dims, mv, s.rot));

  // One model's way to `end` (over the block's waypoint, or straight): legal, within its move, clear of `own`.
  const cost = (from: V, to: V): number => legCostInches(c.engine, c.gameState.state, unitId, from, to);
  const reaches = (s: Shape, wp: V | null, end: V, own: readonly MoveObstacle[]): boolean =>
    (wp === null ? cost(s.pos, end) : cost(s.pos, wp) + cost(wp, end)) <= moveInches && stops(s, end, own)
    && (wp === null ? legOk(s, s.pos, end) : stops(s, wp, own) && legOk(s, s.pos, wp) && legOk(s, wp, end));

  type Spot = { s: Shape; wp: V | null; end: V };
  const place = (cand: { wp: V | null; end: V }, loose: boolean): Spot[] | null => {
    // Staged front model first, each against where its unit's other models stand at that moment.
    const order = shapes.slice().sort((p, q) => (q.pos.x - p.pos.x) * cand.end.x + (q.pos.y - p.pos.y) * cand.end.y);
    const standing = new Map(order.map((s) => [s.id, at(s, s.pos)]));
    const out: Spot[] = [];
    for (const s of order) {
      standing.delete(s.id);
      const own = [...standing.values()];
      const wp = cand.wp === null ? null : add(s.pos, cand.wp);
      const ideal = add(s.pos, cand.end);
      let spot: Spot | null = null;
      const attempt = (end: V): boolean => {
        if (loose && out.length > 0 && !coheres(s, end, out)) return false;
        for (const w of wp === null || !loose ? [wp] : [wp, null]) {
          if (!reaches(s, w, end, own)) continue;
          spot = { s, wp: w, end };
          return true;
        }
        return false;
      };
      if (!attempt(ideal) && loose) {
        search: for (let ring = 1; ring <= LOOSE_RADIUS * 2; ring++) {
          for (let k = 0; k < 12; k++) if (attempt(add(ideal, mulS(dir(k * 2), ring * 0.5 * PIXELS_PER_INCH)))) break search;
        }
      }
      if (spot === null) return null;
      out.push(spot);
      standing.set(s.id, at(s, (spot as Spot).end));
    }
    if (loose && exactFormationIncoherent(c, unit, Object.fromEntries(out.map((o) => [o.s.id, [o.end.x, o.end.y]])))) return null;
    return out;
  };
  // Conservative: measured from the narrow side of the bases, within 2" of a placed model and 9" of all of them.
  const narrow = (s: Shape): number => {
    const sides = [Number(get(s.dims, 'length', s.mm)), Number(get(s.dims, 'width', s.mm)), s.mm].filter((v) => v > 0);
    return (Math.min(...sides) / 25.4) * PIXELS_PER_INCH;
  };
  const coheres = (s: Shape, end: V, placed: readonly Spot[]): boolean => {
    const near = narrow(s) + 1.9 * PIXELS_PER_INCH, far = narrow(s) + 8.8 * PIXELS_PER_INCH;
    return placed.some((o) => dist(end, o.end) <= near) && placed.every((o) => dist(end, o.end) <= far);
  };

  let best: { spots: Spot[]; left: number } | null = null;
  for (const cand of cands.slice(0, MAX_TRIES)) {
    const spots = place(cand, false);
    if (spots === null) continue;
    best = { spots, left: cand.left };
    break;
  }
  if (shapes.length > 1) {
    // Ends at least an inch apart, best first.
    const tried: V[] = [];
    for (const cand of cands) {
      if (tried.length >= LOOSE_TRIES || (best !== null && cand.left > best.left - LOOSE_MIN_GAIN)) break;
      if (tried.some((t) => dist(t, cand.end) < PIXELS_PER_INCH)) continue;
      tried.push(cand.end);
      const spots = place(cand, true);
      if (spots === null) continue;
      const mid = mulS(spots.reduce((t, o) => add(t, sub(o.end, o.s.pos)), vec(0, 0)), 1 / spots.length);
      const left = routeLeft(field, add(centroid, mid));
      if (left < (best === null ? toBeat : best.left - LOOSE_MIN_GAIN)) best = { spots, left };
    }
  }
  if (best === null) return null;
  const dests: Dict = {};
  const waypoints: Dict[] = [];
  for (const o of best.spots) {
    dests[o.s.id] = [o.end.x, o.end.y];
    if (o.wp !== null) waypoints.push({ model_id: o.s.id, dest: o.end, wp: o.wp });
  }
  let targets = routeTargets.get(c.mem);
  if (targets === undefined) routeTargets.set(c.mem, (targets = new Map()));
  targets.set(unitId, target);
  return { dests, waypoints, left: best.left };
}
