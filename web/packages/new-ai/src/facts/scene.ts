// What everybody who looks at a world needs first: who stands where, who is fighting whom, and who is how near to each objective.
// Most worlds are another one with a single unit moved (world.ts `movesOf`): then only what that unit changes is worked out again.
import { PX } from './geometry.ts';
import type { Table } from './table.ts';
import { engaged } from './threat.ts';
import type { Tie } from './threat.ts';
import { movesOf, onTable } from './world.ts';
import type { Body, World } from './world.ts';
import { other } from '../position.ts';
import type { Seat } from '../position.ts';

export interface Claim {
  /** From the nearest model to being within range of the objective, 0: within it (14.02). */
  readonly inches: number;
  /** The objective control it has there. */
  readonly oc: number;
}
const claims = new WeakMap<Body, readonly Claim[]>();
/** For every objective: how near the unit is, and what it has there. */
export function claimsOf(b: Body, t: Table): readonly Claim[] {
  let r = claims.get(b);
  if (!r) {
    r = t.objectives.map((o) => {
      let g = Infinity;
      let oc = 0;
      for (const m of b.models) { const d = t.toObjective(m.base, o); if (d < g) g = d; if (d <= 0) oc += m.oc; }
      return { inches: g / PX, oc: b.shocked ? 0 : oc };
    });
    claims.set(b, r);
  }
  return r;
}

type Count = Record<Seat, number[]>;
/** For every objective, by seat: the objective control on it, what could be there after a move, and the units on it. */
export interface Ground { readonly on: Readonly<Count>; readonly soon: Readonly<Count>; readonly heads: Readonly<Count> }

export interface Scene {
  readonly all: readonly Body[];
  /** The units on the table, by seat, in the order of the world. */
  readonly on: Readonly<Record<Seat, readonly Body[]>>;
  readonly ground: Ground;
  /** Who controls each objective (14.01, 14.02), 0: nobody. */
  readonly now: readonly number[];
}

const scenes = new WeakMap<World, Scene>();
export function sceneOf(w: World): Scene {
  let s = scenes.get(w);
  if (!s) scenes.set(w, (s = changed(w) ?? whole(w)));
  return s;
}

function whole(w: World): Scene {
  const all = [...w.bodies.values()];
  const on = { 1: all.filter((b) => b.owner === 1 && onTable(b)), 2: all.filter((b) => b.owner === 2 && onTable(b)) };
  const zero = (): Count => ({ 1: w.table.objectives.map(() => 0), 2: w.table.objectives.map(() => 0) });
  const ground = { on: zero(), soon: zero(), heads: zero() };
  for (const s of [1, 2] as const) for (const b of on[s]) count(ground, b, w.table, 1);
  return { all, on, ground, now: holders(ground) };
}

/** From the world it was made from, when nothing happened but units of the table moving (or losing wounds); null: start afresh. */
function changed(w: World): Scene | null {
  const made = movesOf(w);
  if (!made || made.moves.some(([was, is]) => !onTable(was) || !onTable(is))) return null;
  let { all, on, ground } = sceneOf(made.from);
  for (const [was, is] of made.moves) {
    const s = is.owner;
    all = all.map((b) => (b === was ? is : b));
    on = { ...on, [s]: on[s].map((b) => (b === was ? is : b)) };
    const own = { on: [...ground.on[s]], soon: [...ground.soon[s]], heads: [...ground.heads[s]] };
    ground = { on: { ...ground.on, [s]: own.on }, soon: { ...ground.soon, [s]: own.soon }, heads: { ...ground.heads, [s]: own.heads } };
    count(ground, was, w.table, -1);
    count(ground, is, w.table, 1);
  }
  return { all, on, ground, now: holders(ground) };
}

/** Objective control is in whole numbers, so that taking away what was added leaves nothing behind. */
function count(g: Ground, b: Body, t: Table, k: 1 | -1): void {
  const c = claimsOf(b, t);
  const [on, soon, heads] = [g.on[b.owner], g.soon[b.owner], g.heads[b.owner]];
  for (let i = 0; i < c.length; i++) {
    if (c[i].inches <= 0) { on[i] += k * c[i].oc; heads[i] += k; }
    if (c[i].inches <= b.stats.move) soon[i] += k * b.oc;
  }
}
const holders = (g: Ground): number[] => g.on[1].map((mine, i) => (mine > g.on[2][i] ? 1 : g.on[2][i] > mine ? 2 : 0));

const fights = new WeakMap<Scene, Fights>();
/**
 * Who is fighting whom in a world. Only what is asked is measured, and from the unit it is asked for: two bases are as far apart from
 * either side, but for the last digit of it (bodyGap), and whoever asks in the same order as before gets the very same numbers.
 * `from`: the seat whose units measure to see whether anybody fights at all; cards do that from seat 1, the judge from seat 2.
 */
export function fightsOf(w: World, from: Seat): Fights {
  const scene = sceneOf(w);
  let r = fights.get(scene);
  if (!r) fights.set(scene, (r = new Fights(w, scene, from)));
  return r;
}
export class Fights {
  /** Most of the time nobody fights, and then nothing else needs asking. */
  readonly any: boolean;
  private readonly on: Scene['on'];
  private readonly known = new Map<Body, boolean>();

  constructor(w: World, { on }: Scene, from: Seat) {
    this.on = on;
    const made = movesOf(w);
    // nobody did before the last move: then only those who moved can
    const moved = made && fightsKnown(made.from)?.any === false ? made.moves.map(([, is]) => is) : null;
    this.any = on[1].some((a) => on[2].some((b) => (!moved || moved.includes(a) || moved.includes(b)) && (from === 1 ? engaged(a, b) : engaged(b, a))));
  }

  /** Whether the unit is engaged with anybody, measured from the units of seat `from`. */
  busy(b: Body, from: Seat): boolean {
    if (!this.any) return false;
    let r = this.known.get(b);
    if (r === undefined) this.known.set(b, (r = this.on[other(b.owner)].some((x) => (from === b.owner ? engaged(b, x) : engaged(x, b)))));
    return r;
  }

  /** tieOf (threat.ts) for two enemies on the table, without asking everybody again. */
  tie(a: Body, d: Body): Tie { return !this.any ? 'free' : engaged(a, d) ? 'with' : this.busy(a, a.owner) ? 'stuck' : this.busy(d, a.owner) ? 'held' : 'free'; }
}
const fightsKnown = (w: World): Fights | undefined => { const s = scenes.get(w); return s && fights.get(s); };
