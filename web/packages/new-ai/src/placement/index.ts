// The shared placement tool (design section 3): given a unit and a purpose, where can its models stand?
// It only returns legal set-ups as far as the engine's rules can tell; it never decides which is best.
import { beyondNine, dist, gap, moveBase, PX } from '../facts/geometry.ts';
import type { Base, Pt } from '../facts/geometry.ts';
import { ENGAGED, bodyGap } from '../facts/threat.ts';
import { centre, has } from '../facts/world.ts';
import type { Body, Model, World } from '../facts/world.ts';
import type { Rules } from '../rules.ts';
import { Ground, HAIR } from './ground.ts';
import type { Spot } from './ground.ts';
import { reachable } from './routes.ts';
import type { Reached } from './routes.ts';

export type { Spot } from './ground.ts';

/** Where each model of a unit ends (in the order of body.models) and the corners it turns on the way. */
export interface Layout { readonly spots: readonly Spot[]; readonly paths: readonly (readonly Spot[])[] }

export interface MoveSpot {
  readonly at: Pt;
  /** Unit's middle for a single model's route. */
  readonly route?: Reached;
  /** The models stand as far apart as coherency lets them, instead of as close together as they can. */
  readonly loose?: boolean;
  /** Where each model has to end (behind the wall, say). */
  readonly only?: (at: Pt) => boolean;
}

export interface SetupRules {
  /** Every base wholly inside this area. */
  readonly zone?: readonly Pt[];
  /** px every model must keep from enemy models. */
  readonly away?: number;
  /** Extra test for one model. */
  readonly test?: (m: Model, at: Spot) => boolean;
}

/** The placement tool's interface: swap the whole tool by giving the brain another maker. */
export interface PlacementTool {
  /** Places the middle of the unit can get to with `inches` of movement. */
  moveSpots(body: Body, inches: number, opts?: MoveOptions): MoveSpot[];
  move(body: Body, to: MoveSpot, inches: number, opts?: MoveOptions): Layout | null;
  /** Middles for setting a unit up from scratch, `spacing` inches apart. */
  setupSpots(body: Body, rules: SetupRules, spacing: number): Pt[];
  setup(body: Body, at: Pt, rules: SetupRules): Layout | null;
  /** The same tool in an imagined position. */
  inWorld(world: World): PlacementTool;
  /** Ways to end a charge move engaged with exactly `targets` (11.04). */
  /** `sides`: also tries ending on this many different sides of the enemy. */
  charge(body: Body, targets: readonly Body[], inches: number, sides?: number, more?: ChargeMore): Layout[];
  /** Up to `inches` closer to the closest of `targets` (12.03, 12.08); models that cannot get closer stay. */
  /** `lean`: rather on this side of the enemy models (a direction). */
  closeIn(body: Body, targets: readonly Body[], inches: number, lean?: Pt): Layout | null;
  /** Up to `inches` towards a point, ending unengaged. */
  shuffle(body: Body, to: Pt, inches: number, ok: (m: Model, at: Spot) => boolean): Layout | null;
}

export interface ChargeMore {
  /** Models that cannot get there in a straight line go round the corner. */
  readonly around?: boolean;
  /** This many ends picked by chance among the legal places, with this source of it. */
  readonly any?: { readonly count: number; readonly random: () => number };
}

export interface MoveOptions {
  /** 21.03: moving over everything. */
  readonly flying?: boolean;
  /** Models may move through these enemy units (falling back in desperate escape). */
  readonly through?: ReadonlySet<string>;
  /** Bases keep the way they are turned: a scout move cannot tell the game about a turn. */
  readonly still?: boolean;
}

export type PlacementMaker = (rules: Rules, world: World) => PlacementTool;

const TURNS = Array.from({ length: 24 }, (_, i) => (i * Math.PI) / 12);

export const createPlacement: PlacementMaker = (rules, world) => new Placement(rules, world);

class Placement implements PlacementTool {
  private readonly grounds = new Map<Body, Ground>();
  private readonly routes = new Map<string, Reached[]>();
  private readonly rules: Rules;
  private readonly world: World;

  constructor(rules: Rules, world: World) { this.rules = rules; this.world = world; }

  inWorld(world: World): PlacementTool { return new Placement(this.rules, world); }

  private ground(b: Body): Ground {
    let g = this.grounds.get(b);
    if (!g) this.grounds.set(b, (g = new Ground(this.rules, this.world, b)));
    return g;
  }

  // ── moving ────────────────────────────────────────────────────────────

  private routesOf(b: Body, inches: number): Reached[] {
    const key = `${b.id}|${inches}|${b.models[0].base.x}|${b.models[0].base.y}`;
    let r = this.routes.get(key);
    if (!r) {
      const g = this.ground(b);
      const m = b.models[0];
      const turns = m.base.round ? [m.base.rot] : [m.base.rot, m.base.rot + Math.PI / 2];
      const start = { x: m.base.x, y: m.base.y };
      // the engine judges every corner as if the move ended there: within the distance and out of engagement range
      r = turns.flatMap((rot) => reachable(g, m, inches - 0.02, rot)).filter((x) => g.clear(m, x.spot) && x.path.every((p) => g.cost(start, p) <= inches && (p === x.path[0] || g.clear(m, p))));
      this.routes.set(key, r);
    }
    return r;
  }

  moveSpots(body: Body, inches: number, opts: MoveOptions = {}): MoveSpot[] {
    const g = this.ground(body);
    if (body.models.length === 1 && !opts.flying) return this.routesOf(body, inches).filter((x) => !opts.still || x.spot.rot === body.models[0].base.rot).map((route) => ({ at: route.spot, route }));
    const c = centre(body);
    const step = Math.max(1, inches / 6) * PX;
    const n = Math.ceil((inches * PX) / step);
    const lead = body.models[0];
    const out: MoveSpot[] = [];
    for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
      const at = { x: c.x + i * step, y: c.y + j * step };
      if (Math.hypot(i * step, j * step) > inches * PX) continue;
      const spot = { ...at, rot: lead.base.rot };
      if (g.free(lead, spot) && g.clear(lead, spot)) out.push({ at });
    }
    // the edge of every objective in reach is worth a look of its own
    for (const o of this.world.table.objectives) if (dist(c, o.at) < (inches + 2) * PX) {
      const k = Math.min(1, (inches * PX * 0.98) / Math.max(1, dist(c, o.at)));
      out.push({ at: { x: c.x + (o.at.x - c.x) * k, y: c.y + (o.at.y - c.y) * k } });
    }
    return out;
  }

  move(body: Body, to: MoveSpot, inches: number, opts: MoveOptions = {}): Layout | null {
    const g = this.ground(body);
    if (to.route) return g.brushes(body.models[0], to.route.path) ? null : { spots: [to.route.spot], paths: [to.route.path] };
    const reach = inches - 0.02;
    const goes = (m: Model, at: Spot): boolean => {
      const from = { x: m.base.x, y: m.base.y, rot: m.base.rot };
      if (dist(from, at) / PX > reach || (opts.still && at.rot !== from.rot) || !g.clear(m, at) || (to.only && !to.only(at))) return false;
      if (opts.flying) return true;
      return g.cost(from, at) <= reach && g.leg(m, from, at, opts.through);
    };
    const spots = this.pack(body, to.at, goes, (m, at) => dist(m.base, at) * 0.25, to.loose);
    return spots && { spots, paths: spots.map((s, i) => [{ x: body.models[i].base.x, y: body.models[i].base.y, rot: s.rot }, s]) };
  }

  // ── setting up ────────────────────────────────────────────────────────

  private rotations(m: Model): number[] { return m.base.round ? [0] : [0, Math.PI / 2]; }

  private allowed(g: Ground, r: SetupRules): (m: Model, at: Spot) => boolean {
    return (m, at) => (!r.zone || g.whollyIn(m, at, r.zone)) && (!r.away || g.clear(m, at, undefined, r.away)) && (!r.test || r.test(m, at));
  }

  setupSpots(body: Body, r: SetupRules, spacing: number): Pt[] {
    const g = this.ground(body);
    const ok = this.allowed(g, r);
    const m = body.models[0];
    const out: Pt[] = [];
    const { width, height } = this.world.table;
    for (let x = PX; x < width; x += spacing * PX) for (let y = PX; y < height; y += spacing * PX) {
      if (this.rotations(m).some((rot) => ok(m, { x, y, rot }) && g.free(m, { x, y, rot }))) out.push({ x, y });
    }
    return out;
  }

  setup(body: Body, at: Pt, r: SetupRules): Layout | null {
    const g = this.ground(body);
    const spots = this.pack(body, at, this.allowed(g, r), () => 0);
    return spots && { spots, paths: spots.map((s) => [s]) };
  }

  /**
   * Fits the whole unit round `middle`, one model at a time, each touching distance from one already
   * placed: always in coherency (03.03: within 2" of another and 9" of all).
   */
  private pack(body: Body, middle: Pt, ok: (m: Model, at: Spot) => boolean, cost: (m: Model, at: Spot) => number, loose = false): Spot[] | null {
    const g = this.ground(body);
    const order = body.models.map((m, i) => ({ m, i })).sort((a, b) => dist(a.m.base, middle) - dist(b.m.base, middle));
    const done: Base[] = [];
    const spots: Spot[] = new Array<Spot>(body.models.length);
    for (const { m, i } of order) {
      let best: Spot | null = null;
      let price = Infinity;
      const consider = (at: Pt): void => {
        for (const rot of this.moveRotations(m, body)) {
          const s = { x: at.x, y: at.y, rot };
          const c = dist(at, middle) + cost(m, s);
          if (c >= price) continue;
          if (done.length > 0 && !joins(moveBase(m.base, s, rot), done)) continue;
          if (!g.free(m, s, done) || !ok(m, s)) continue;
          best = s;
          price = c;
        }
      };
      if (done.length === 0) {
        consider(middle);
        for (let ring = 1; ring <= 6 && !best; ring++) for (let a = 0; a < 24; a += 2) consider({ x: middle.x + Math.cos(TURNS[a]) * ring * PX * 0.5, y: middle.y + Math.sin(TURNS[a]) * ring * PX * 0.5 });
      } else {
        consider(m.base);
        for (const room of loose ? [1.7 * PX, 0.8 * PX, HAIR + 2] : [HAIR + 2, 0.8 * PX, 1.7 * PX]) {
          for (const d of done) for (const a of TURNS) consider({ x: d.x + Math.cos(a) * (d.r + m.base.r + room), y: d.y + Math.sin(a) * (d.r + m.base.r + room) });
          if (best) break;
        }
      }
      if (!best) return null;
      spots[i] = best;
      done.push(moveBase(m.base, best, (best as Spot).rot));
    }
    return spots;
  }

  private moveRotations(m: Model, body: Body): number[] {
    if (m.base.round) return [m.base.rot];
    return body.where === 'table' ? [m.base.rot, m.base.rot + Math.PI / 2] : this.rotations(m);
  }

  // ── closing with the enemy ────────────────────────────────────────────

  /** Points where the model's base stands `off` px from the enemy model, all the way round. */
  private touching(m: Model, foe: Base, off: number): Spot[] {
    return TURNS.map((a) => {
      const u = { x: Math.cos(a), y: Math.sin(a) };
      let far = foe.r + m.base.r + off;
      if (!foe.round || !m.base.round) {
        // slide in along the ray until the bases are `off` apart
        let lo = 0;
        for (let k = 0; k < 14; k++) {
          const mid = (lo + far) / 2;
          if (gap(moveBase(m.base, { x: foe.x + u.x * mid, y: foe.y + u.y * mid }), foe) < off) lo = mid; else far = mid;
        }
      }
      return { x: foe.x + u.x * far, y: foe.y + u.y * far, rot: m.base.rot };
    });
  }

  /** Straight at the enemy model, stopping `off` px short. */
  private straight(m: Model, foe: Base, off: number): Spot {
    const len = dist(m.base, foe) || 1;
    const go = Math.max(0, gap(m.base, foe) - off);
    return { x: m.base.x + ((foe.x - m.base.x) * go) / len, y: m.base.y + ((foe.y - m.base.y) * go) / len, rot: m.base.rot };
  }

  private path(g: Ground, m: Model, at: Spot, inches: number, priced: boolean): Spot[] | null {
    const from = { x: m.base.x, y: m.base.y, rot: m.base.rot };
    const straight = dist(from, at) / PX;
    if (straight > inches) return null;
    if (g.leg(m, from, at) && !g.brushes(m, [from, at]) && (!priced || g.chargeCost([from, at]) <= inches)) return [from, at];
    return null;
  }

  charge(body: Body, targets: readonly Body[], inches: number, sides = 0, more: ChargeMore = {}): Layout[] {
    const g = this.ground(body);
    const ids = new Set(targets.map((t) => t.id));
    const foes = targets.flatMap((t) => t.models.map((m) => ({ base: m.base, id: t.id })));
    const closest = (b: Base): number => Math.min(...foes.map((f) => gap(b, f.base)));
    const reach = inches - 0.02;
    const out: Layout[] = [];
    const middle = foes.reduce((a, f) => ({ x: a.x + f.base.x / foes.length, y: a.y + f.base.y / foes.length }), { x: 0, y: 0 });
    const any = more.any;
    const routes = new Map<Model, Reached[]>();
    /** Round the corner: the shortest way over points the model can reach. */
    const round = (m: Model, s: Spot): Spot[] | null => {
      let all = routes.get(m);
      if (!all) routes.set(m, (all = reachable(g, m, reach, m.base.rot).filter((x) => x.path.length > 1).sort((a, b) => a.inches - b.inches)));
      let way: Spot[] | null = null;
      let least = reach;
      for (const x of all) {
        if (x.inches >= least) break;
        const total = x.inches + dist(x.spot, s) / PX;
        if (total >= least || !g.leg(m, x.spot, s)) continue;
        const path = [...x.path, s];
        if (g.brushes(m, path) || g.chargeCost(path) > reach) continue;
        way = path;
        least = total;
      }
      return way;
    };
    for (let bias = 0; bias < (any ? any.count : 3 + sides); bias++) {
      const lean = any || bias < 3 ? null : { x: Math.cos(((bias - 3) * 2 * Math.PI) / sides), y: Math.sin(((bias - 3) * 2 * Math.PI) / sides) };
      const order = body.models.map((m, i) => ({ m, i })).sort((a, b) => closest(a.m.base) - closest(b.m.base));
      if (any ? any.random() < 0.5 : bias === 1) order.reverse();
      const done: Base[] = [];
      const met = new Set<string>();
      const spots: Spot[] = new Array<Spot>(body.models.length);
      const paths: Spot[][] = new Array<Spot[]>(body.models.length);
      let fine = true;
      for (const { m, i } of order) {
        const start = closest(m.base);
        let best: { s: Spot; p: Spot[]; c: number } | null = null;
        const consider = (s: Spot, extra: number, bend = false): void => {
          const c = (any ? any.random() * 300 : dist(m.base, s)) + extra - (lean ? 3 * ((s.x - middle.x) * lean.x + (s.y - middle.y) * lean.y) : 0);
          if (best && c >= best.c) return;
          const b = moveBase(m.base, s, s.rot);
          if (dist(m.base, s) / PX > reach || closest(b) >= start - 0.5) return;
          if (!g.free(m, s, done) || !g.clear(m, s, ids)) return;
          const p = this.path(g, m, s, reach, true) ?? (bend ? round(m, s) : null);
          if (p) best = { s, p, c };
        };
        // base contact (counts as within 1", 11.04), then within 1", then engaged, then as close as it gets
        const offs = [HAIR + 0.2, PX * 0.6, PX * 1.3, PX * 1.95];
        if (any && any.random() < 0.5) offs.reverse();
        for (const bend of more.around ? [false, true] : [false]) {
          for (const off of offs) {
            for (const f of foes) {
              if (dist(m.base, f.base) - m.base.r - f.base.r > (inches + 0.5) * PX) continue;
              const wanted = met.has(f.id) || bias === 2 ? 0 : -400;
              for (const s of [this.straight(m, f.base, off), ...this.touching(m, f.base, off)]) consider(s, wanted + (done.length > 0 && !joins(moveBase(m.base, s, s.rot), done) ? 5000 : 0), bend);
            }
            if (best) break;
          }
          if (best) break;
        }
        if (!best) {
          // no room next to the enemy: follow the models in front
          for (const d of done) for (const a of TURNS) {
            const s = { x: d.x + Math.cos(a) * (d.r + m.base.r + HAIR + 1), y: d.y + Math.sin(a) * (d.r + m.base.r + HAIR + 1), rot: m.base.rot };
            consider(s, closest(moveBase(m.base, s)));
          }
        }
        if (!best && done.length === 0) { fine = false; break; }
        const b = best as { s: Spot; p: Spot[] } | null;
        spots[i] = b?.s ?? { x: m.base.x, y: m.base.y, rot: m.base.rot };
        paths[i] = b?.p ?? [];
        const at = moveBase(m.base, spots[i], spots[i].rot);
        done.push(at);
        for (const f of foes) if (gap(at, f.base) <= ENGAGED) met.add(f.id);
      }
      if (fine && targets.every((t) => met.has(t.id)) && coherent(done)) out.push({ spots, paths });
    }
    return out;
  }

  closeIn(body: Body, targets: readonly Body[], inches: number, lean?: Pt): Layout | null {
    const g = this.ground(body);
    const foes = targets.flatMap((t) => t.models.map((m) => m.base));
    if (foes.length === 0) return null;
    const allow = new Set(targets.map((t) => t.id));
    const closest = (b: Base): number => Math.min(...foes.map((f) => gap(b, f)));
    const to = (b: Base, t: Body): number => Math.min(...t.models.map((x) => gap(b, x.base)));
    const now: Base[] = body.models.map((m) => m.base);
    const spots: Spot[] = body.models.map((m) => ({ x: m.base.x, y: m.base.y, rot: m.base.rot }));
    const paths: Spot[][] = body.models.map(() => []);
    let moved = false;
    const order = body.models.map((m, i) => ({ m, i, d: closest(m.base) })).sort((a, b) => a.d - b.d);
    for (const { m, i, d } of order) {
      // the engine reads up to 0.14" too much between ovals: contact, and how much closer a model gets, with that much to spare
      const blur = m.base.round && foes.every((f) => f.round || gap(m.base, f) > ENGAGED) ? 0 : 0.15 * PX;
      if (d <= 0.05 * PX + blur) continue; // 12.03: a model in base contact stays
      const rest = now.filter((_, k) => k !== i);
      // 12.03: closer to the closest target, and still engaged with every enemy this model was engaged with
      // (all of them that may be the closest one: an oval's distance is not exact)
      const least = Math.min(...targets.map((t) => to(m.base, t)));
      const first = targets.filter((t) => to(m.base, t) <= least + blur);
      const held = targets.filter((t) => to(m.base, t) <= ENGAGED);
      let best: { s: Spot; p: Spot[]; c: number } | null = null;
      for (const off of [HAIR + 0.2, PX * 0.6, PX * 1.6]) {
        for (const f of foes) {
          if (gap(m.base, f) > (inches + 1.7) * PX) continue;
          for (const s of this.touching(m, f, off)) {
            const b = moveBase(m.base, s, s.rot);
            const far = dist(m.base, s);
            const c = far - (lean ? 3 * ((s.x - f.x) * lean.x + (s.y - f.y) * lean.y) : 0);
            if (far / PX > inches - 0.02 || (best && c >= best.c) || (blur > 0 ? first.some((t) => to(b, t) >= to(m.base, t) - 1 - blur) : first.every((t) => to(b, t) >= to(m.base, t) - 1)) || held.some((t) => to(b, t) > ENGAGED - HAIR)) continue;
            if (!g.free(m, s, rest) || !g.clear(m, s, allow)) continue;
            if (body.models.length > 1 && !coherent([...rest, b])) continue;
            const p = this.path(g, m, s, inches - 0.02, false);
            if (p) best = { s, p, c };
          }
        }
        if (best) break;
      }
      if (!best) continue;
      const b = best as { s: Spot; p: Spot[] };
      spots[i] = b.s;
      paths[i] = b.p;
      now[i] = moveBase(m.base, b.s, b.s.rot);
      moved = true;
    }
    return moved ? { spots, paths } : null;
  }

  shuffle(body: Body, to: Pt, inches: number, ok: (m: Model, at: Spot) => boolean): Layout | null {
    const spots = this.move(body, { at: to }, inches);
    return spots && spots.spots.every((s, i) => ok(body.models[i], s)) ? spots : null;
  }
}

/** 03.03 for a new model against those already standing. */
function joins(b: Base, done: readonly Base[]): boolean {
  let close = false;
  for (const d of done) {
    if (beyondNine(b, d, 2)) return false;
    if (gap(b, d) <= 2 * PX - 2) close = true;
  }
  return close;
}

export function coherent(all: readonly Base[]): boolean {
  if (all.length < 2) return true;
  const seen = new Set<number>([0]);
  const queue = [0];
  while (queue.length > 0) {
    const i = queue.pop()!;
    for (let j = 0; j < all.length; j++) if (!seen.has(j) && gap(all[i], all[j]) <= 2 * PX - 1) { seen.add(j); queue.push(j); }
  }
  if (seen.size !== all.length) return false;
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) if (beyondNine(all[i], all[j], 1)) return false;
  return true;
}

/** Certainly out of engagement range (03.04) of every enemy: the engine reads up to 0.14" too much for every oval base in a pair. */
export const unengaged = (b: Body, w: World): boolean => ![...w.bodies.values()].some((o) => o.owner !== b.owner && o.where === 'table'
  && b.models.some((m) => o.models.some((x) => gap(m.base, x.base) <= ENGAGED + 1 + ((m.base.round ? 0 : 0.15) + (x.base.round ? 0 : 0.15)) * PX)));
export const engagedWith = (b: Body, w: World): Body[] => [...w.bodies.values()].filter((o) => o.owner !== b.owner && o.where === 'table' && b.where === 'table' && bodyGap(b, o) <= ENGAGED);
export const flies = (b: Body): boolean => has(b, 'FLY');
