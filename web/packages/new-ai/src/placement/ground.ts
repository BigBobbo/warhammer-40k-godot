// Where a base may stand and which way it may go, asked of the engine's own terrain rules.
import { placement as enginePlacement } from '@w40k/engine/phases/setup';
import { pathCrossesMonsterVehicleBases } from '@w40k/engine/phases/movement';
import { canMoveThrough11e, solidEndpointBlocker11e } from '@w40k/engine/geometry';
import { chargePathTerrainPenalty } from '@w40k/engine/rules/charge';
import { legCostInches } from '@w40k/engine/preview/movement';
import { gap, inPolygon, moveBase, pointToSegment, PX } from '../facts/geometry.ts';
import type { Base, Pt } from '../facts/geometry.ts';
import { ENGAGED } from '../facts/threat.ts';
import { has, isBig } from '../facts/world.ts';
import type { Body, Model, World } from '../facts/world.ts';
import type { Rules } from '../rules.ts';
import type { Dict } from '../position.ts';

/** A hair more than the rule asks, so rounding never decides legality. */
export const HAIR = 1.5;

export interface Spot extends Pt { readonly rot: number }

/** Which spots are in a wall, for each model: it never changes, so it is kept for the whole game. */
const walls = new WeakMap<object, Map<string, boolean>>();
const WALKS = ['INFANTRY', 'BEASTS', 'SWARM', 'MOBILE'];

export class Ground {
  private readonly friends: readonly { base: Base; body: Body }[];
  private readonly foes: readonly { base: Base; body: Body }[];
  private readonly kws: readonly string[];
  private readonly features: ReturnType<typeof enginePlacement.terrainFeatures>;
  private readonly solid: string[];
  private readonly wall: Map<string, boolean>;
  readonly walks: boolean;

  readonly rules: Rules;
  readonly world: World;
  readonly body: Body;

  constructor(rules: Rules, world: World, body: Body) {
    this.rules = rules;
    this.world = world;
    this.body = body;
    const others = [...world.bodies.values()].filter((b) => b.where === 'table' && b.id !== body.id);
    this.friends = others.filter((b) => b.owner === body.owner).flatMap((b) => b.models.map((m) => ({ base: m.base, body: b })));
    this.foes = others.filter((b) => b.owner !== body.owner).flatMap((b) => b.models.map((m) => ({ base: m.base, body: b })));
    this.wall = walls.get(world.table) ?? new Map<string, boolean>();
    if (this.wall.size > 300000) this.wall.clear();
    walls.set(world.table, this.wall);
    this.kws = [...body.stats.keywords];
    this.features = enginePlacement.terrainFeatures(rules.state);
    // 03.01, 13.06: INFANTRY and the like walk through walls, but nobody may end a move in one
    this.solid = this.kws.filter((k) => !WALKS.includes(k));
    this.walks = WALKS.some((k) => has(body, k));
  }

  /** The model as the engine's rules want it. */
  private dict(m: Model): Dict {
    const u = (this.rules.state.units as Dict)[m.unit] as Dict;
    return (u.models as Dict[])[m.index];
  }

  /** On the board, clear of every other unit's models and of walls it cannot stand in. */
  free(m: Model, at: Spot, others: readonly Base[] = []): boolean {
    const b = moveBase(m.base, at, at.rot);
    if (!this.world.table.onBoard(b)) return false; // the engine's own check forgets which way the base is turned
    for (const o of others) if (near(b, o, HAIR) && gap(b, o) < HAIR) return false;
    for (const f of this.friends) if (near(b, f.base, HAIR) && gap(b, f.base) < HAIR) return false;
    for (const f of this.foes) if (near(b, f.base, HAIR) && gap(b, f.base) < HAIR) return false;
    const key = `${m.unit}|${m.index}|${at.x.toFixed(1)}|${at.y.toFixed(1)}|${at.rot.toFixed(2)}`;
    let w = this.wall.get(key);
    if (w === undefined) this.wall.set(key, (w = enginePlacement.modelOverlapsAnyWall(this.rules.ctx, this.rules.state, this.dict(m), at, at.rot, this.solid)));
    return !w;
  }

  /** Not within engagement range (03.04) of an enemy, other than the ones allowed. */
  clear(m: Model, at: Spot, allow: ReadonlySet<string> = new Set(), dist = ENGAGED): boolean {
    const b = moveBase(m.base, at, at.rot);
    for (const f of this.foes) {
      // the engine measures an oval base from points along its rim and reads up to 0.14" too much, twice that between two of them
      const far = dist + HAIR + ((b.round ? 0 : 0.15) + (f.base.round ? 0 : 0.15)) * PX;
      if (!allow.has(f.body.id) && near(b, f.base, far) && gap(b, f.base) <= far) return false;
    }
    return true;
  }

  /** A straight leg: nothing in the way that this unit cannot move through (03.01, 13.06, 17.01). */
  leg(m: Model, from: Spot, to: Spot, through: ReadonlySet<string> = new Set()): boolean {
    const r = m.base.r;
    const big = isBig(this.body);
    for (const f of this.foes) {
      if (through.has(f.body.id) && !isBig(f.body)) continue;
      // 17.01 lets MONSTER / VEHICLE units through lighter models; the AI goes round them instead, which is always legal
      if (pointToSegment(f.base, from, to) < r + f.base.r + HAIR && this.sweeps(m, from, to, f.base)) return false;
    }
    if (big || this.friends.some((f) => isBig(f.body))) {
      for (const f of this.friends) {
        if (!isBig(f.body)) continue;
        if (pointToSegment(f.base, from, to) < r + f.base.r + HAIR && pathCrossesMonsterVehicleBases(this.rules.ctx, this.rules.state, from as never, to as never, this.body.id, { ...this.dict(m), rotation: to.rot, position: { x: from.x, y: from.y } })) return false;
      }
    }
    if (this.walks) return true;
    // 03: turned before the line or after it. A turn that would put the base in a wall does not count: the engine lets a base
    // out of the piece it stands in
    const start = { x: from.x / PX, y: from.y / PX };
    return (from.rot === to.rot || m.base.round ? [to.rot] : [to.rot, from.rot]).some((rotation) => {
      const geo = { ...m.base.geo, position: start, rotation };
      if (rotation !== from.rot && solidEndpointBlocker11e(geo as never, this.kws, this.features) !== '') return false;
      return canMoveThrough11e(this.kws, start, { x: to.x / PX, y: to.y / PX }, this.features, [], geo as never, 11).allowed;
    });
  }

  /** Does this way brush a wall? The engine only samples a leg every inch or so, which misses a cut corner. */
  brushes(m: Model, path: readonly Spot[]): boolean {
    if (this.walks) return false;
    for (let i = 1; i < path.length; i++) {
      const [a, b] = [path[i - 1], path[i]];
      const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 4);
      for (let k = i === 1 ? 1 : 0; k <= steps; k++) {
        const at = { x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps };
        if (enginePlacement.modelOverlapsAnyWall(this.rules.ctx, this.rules.state, this.dict(m), at, b.rot, this.kws)) return true;
      }
    }
    return false;
  }

  private sweeps(m: Model, from: Spot, to: Spot, o: Base): boolean {
    const len = Math.hypot(to.x - from.x, to.y - from.y);
    const steps = Math.max(1, Math.ceil(len / 8));
    for (let i = 0; i <= steps; i++) {
      const at = { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps };
      if (gap(moveBase(m.base, at, to.rot), o) < HAIR / 2) return true;
    }
    return false;
  }

  /** Inches a leg costs, terrain included. */
  cost(from: Pt, to: Pt): number {
    return legCostInches(this.rules.ctx, this.rules.state, this.body.id, from as never, to as never, true);
  }

  chargeCost(path: readonly Pt[]): number {
    let s = 0;
    for (let i = 1; i < path.length; i++) s += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y) / PX;
    return s + chargePathTerrainPenalty({ ctx: this.rules.ctx, state: this.rules.state } as never, path as never, has(this.body, 'FLY'), this.kws);
  }

  whollyIn(m: Model, at: Spot, poly: readonly Pt[]): boolean {
    if (!inPolygon(at, poly)) return false;
    return enginePlacement.shapeWhollyInPolygon(at as never, this.dict(m), at.rot, poly as never);
  }

  foeModels(): readonly { base: Base; body: Body }[] { return this.foes; }
}

export const near = (a: Base, b: Base, d: number): boolean => Math.abs(a.x - b.x) <= a.r + b.r + d && Math.abs(a.y - b.y) <= a.r + b.r + d;
