// The movement model (.llm/new-ai-phase-models.md): a small neural network that is shown the position and one possible
// move, and answers with one number: how promising that move is in this position. It has a weights file of its own.
// The position is the same description every phase uses (judge/features.ts); the move is described here.
import { chanceToLose, NO_DAMAGE, addDamage } from '../facts/attack.ts';
import type { Damage } from '../facts/attack.ts';
import { twoD6 } from '../facts/dice.ts';
import { dist, PX } from '../facts/geometry.ts';
import { afterMove, bodyGap, brawl, covered, engaged, ENGAGED, gunsAt, nextTurn, sees, small, volley } from '../facts/threat.ts';
import type { Tie } from '../facts/threat.ts';
import { centre, isAircraft, onTable, withBodies } from '../facts/world.ts';
import type { Body, World } from '../facts/world.ts';
import { features, frameOf, UNITS } from '../judge/features.ts';
import type { Frame } from '../judge/features.ts';
import { assess } from '../judge/index.ts';
import type { Assessment } from '../judge/index.ts';
import { other } from '../position.ts';

export type MoveKind = 'STAY' | 'NORMAL' | 'ADVANCE' | 'FALL_BACK' | 'ARRIVE' | 'DISEMBARK';
const KINDS: readonly MoveKind[] = ['STAY', 'NORMAL', 'ADVANCE', 'FALL_BACK', 'ARRIVE', 'DISEMBARK'];
/** What the unit may still do this turn after the move. */
export interface After { readonly guns: 'all' | 'assault' | 'none'; readonly charge: boolean }

const SLOT: ReadonlyMap<string, number> = new Map(UNITS.map((u, i) => [u as string, i]));
const OBJECTIVES = 8;

const names: string[] = [];
let naming = true;
/** The names of the numbers that describe a move, in order (known once a move has been described). */
export const moveNames = (): readonly string[] => names;

const share = (d: Damage, b: Body): number => Math.min(1, d.mean / Math.max(1, b.wounds));

/** What is the same for every move of one unit in one position, worked out once. */
export class MoveReader {
  private readonly w: World;
  private readonly b: Body;
  private readonly frame: Frame;
  private readonly foes: readonly Body[];
  private readonly friends: readonly Body[];
  /** Control numbers of both sides at each objective, without the unit. */
  private readonly hold: readonly { mine: number; theirs: number }[];
  private readonly slots: readonly number[];
  private readonly hides: boolean;
  /** Enemies engaged with another of our units (04.02, 10.06). */
  private readonly fighting: ReadonlySet<Body>;
  private readonly before: readonly number[];
  /** The position as its description reads it (judge/features.ts), before the move. */
  private readonly read0: Assessment;

  constructor(w: World, b: Body, frame: Frame) {
    this.w = w;
    this.b = b;
    this.frame = frame;
    const all = [...w.bodies.values()].filter((x) => onTable(x) && x.id !== b.id);
    this.foes = all.filter((x) => x.owner !== b.owner);
    this.friends = all.filter((x) => x.owner === b.owner);
    this.hold = frame.order.map((i) => {
      const o = w.table.objectives[i];
      let mine = 0;
      let theirs = 0;
      for (const x of all) if (!isAircraft(x)) for (const m of x.models) if (!x.shocked && w.table.toObjective(m.base, o) <= 0) { if (x.owner === b.owner) mine += m.oc; else theirs += m.oc; }
      return { mine, theirs };
    });
    this.slots = UNITS.map((u, i) => (b.parts.some((p) => SLOT.get(p) === i && u) ? 1 : 0));
    this.hides = small(b);
    this.fighting = new Set(this.foes.filter((f) => this.friends.some((x) => engaged(f, x))));
    this.read0 = assess(w);
    this.before = onTable(b) ? this.danger(b, !b.revealed) : [0, 0, 0, 0, 0, 0];
  }

  /** What the enemy may do to the unit standing there in its next turn: shooting (all, the worst, the chance to lose it, how many), then charges. */
  private danger(at: Body, quiet: boolean, each?: Float32Array): number[] {
    const { table } = this.w;
    const isHidden = quiet && this.hides && covered(at, table);
    let shot = NO_DAMAGE;
    let worst = 0;
    let count = 0;
    let hits = 0;
    let hit = 0;
    const held = this.foes.some((f) => engaged(f, at));
    for (const f of this.foes) {
      const tie: Tie = !held ? (this.fighting.has(f) ? 'stuck' : 'free') : engaged(f, at) ? 'with' : this.fighting.has(f) ? 'stuck' : 'held';
      const d = afterMove(f, at, table, isHidden, tie);
      const s = share(d, at);
      if (s > 0) { shot = addDamage(shot, d); worst = Math.max(worst, s); if (s > 0.08) count++; }
      const m = nextTurn(f, at, table, tie).melee;
      const c = share(m, at);
      hits += c;
      hit = Math.max(hit, c);
      if (each) for (const p of f.parts) { const i = SLOT.get(p); if (i !== undefined) each[i] = s; }
    }
    return [Math.min(2, shot.mean / Math.max(1, at.wounds)), worst, chanceToLose(shot, at.wounds), count / 5, Math.min(2, hits), hit];
  }

  /** The move described: `at` is the unit as it would stand. */
  read(at: Body, kind: MoveKind, flying: boolean, can: After): Float32Array {
    const { w, b, foes } = this;
    const t = w.table;
    const v: number[] = [];
    const add = (name: string, x: number): void => { v.push(Number.isFinite(x) ? x : 0); if (naming) names.push(name); };
    const list = (name: string, xs: ArrayLike<number>): void => { for (let i = 0; i < xs.length; i++) add(`${name}${i}`, xs[i]); };
    list('unit', this.slots);
    for (const k of KINDS) add(`kind${k}`, k === kind ? 1 : 0);
    add('flying', flying ? 1 : 0);
    const was = onTable(b);
    const c = centre(at);
    const p = was ? centre(b) : c;
    const { X, Y, order } = this.frame;
    add('toX', X(c.x)); add('toY', Y(c.y));
    add('fromX', was ? X(p.x) : 0); add('fromY', was ? Y(p.y) : 0);
    add('dX', (X(c.x) - X(p.x)) * 3); add('dY', (Y(c.y) - Y(p.y)) * 4);
    add('inches', dist(c, p) / PX / 10);
    add('wounds', b.wounds / Math.max(1, b.stats.startWounds)); add('models', b.models.length / 10); add('oc', b.oc / 10);
    add('points', b.stats.points / 300);
    // objectives, in the same order as in the position
    for (let k = 0; k < OBJECTIVES; k++) {
      const i = order[k];
      const o = i === undefined ? undefined : t.objectives[i];
      let near = 40;
      let oc = 0;
      if (o) for (const m of at.models) { const g = t.toObjective(m.base, o) / PX; near = Math.min(near, g); if (g <= 0) oc += m.oc; }
      const h = this.hold[k];
      const lead = h ? h.mine - h.theirs : 0;
      const mine = isAircraft(b) || b.shocked ? 0 : oc;
      add(`near${k}`, o ? Math.exp(-near / 6) : 0);
      add(`there${k}`, mine / 10);
      add(`turns${k}`, o ? Math.sign(lead + mine) - Math.sign(lead) : 0);
    }
    // what the enemy may do about it next turn, if the unit keeps quiet and if it shoots (13.09)
    const dense = at.models.filter((m) => t.inTerrain(m.base, !this.hides)).length / at.models.length;
    add('dense', dense);
    add('hides', this.hides && dense === 1 ? 1 : 0);
    const each = new Float32Array(UNITS.length);
    const quiet = this.danger(at, !b.revealed);
    const loud = this.hides && dense === 1 ? this.danger(at, false, each) : quiet;
    if (loud === quiet) this.danger(at, false, each);
    list('quiet', quiet);
    list('loud', loud);
    list('before', this.before);
    list('from', each);
    // what the unit itself can do from there, this turn and the next
    const shots = new Float32Array(UNITS.length);
    const charges = new Float32Array(UNITS.length);
    const busy = foes.some((f) => engaged(at, f));
    let bestShot = 0, kill = 0, sight = 0, bestCharge = 0, later = 0, laterCharge = 0, near = 60;
    for (const f of foes) {
      const g = bodyGap(at, f) / PX;
      near = Math.min(near, g);
      const worth = f.stats.points / 200;
      const tie: Tie = busy ? (engaged(at, f) ? 'with' : 'stuck') : this.fighting.has(f) ? 'held' : 'free';
      let shot = 0;
      if (can.guns !== 'none' && at.stats.ranged.length > 0) {
        const isHidden = !f.revealed && small(f) && covered(f, t);
        const guns = gunsAt(at, f, tie, can.guns);
        if (guns !== null && !(isHidden && g > 15) && sees(at, f, t)) {
          const d = volley(at, f, g, isHidden, guns);
          shot = share(d, f);
          if (shot > 0) { sight++; bestShot = Math.max(bestShot, shot * worth); kill = Math.max(kill, chanceToLose(d, f.wounds) * worth); }
        }
      }
      let charge = 0;
      if (can.charge && tie !== 'stuck' && !isAircraft(at) && !isAircraft(f) && at.stats.melee.length > 0 && g <= 12) {
        const get = g <= ENGAGED / PX ? 1 : twoD6(g - 1);
        if (get > 0) { charge = get; bestCharge = Math.max(bestCharge, get * share(brawl(at, f), f) * worth); }
      }
      const n = nextTurn(at, f, t, tie);
      later = Math.max(later, share(n.shoot, f) * worth);
      laterCharge = Math.max(laterCharge, share(n.melee, f) * worth);
      for (const x of f.parts) { const i = SLOT.get(x); if (i !== undefined) { shots[i] = shot; charges[i] = charge; } }
    }
    list('shot', shots);
    list('charge', charges);
    add('bestShot', bestShot); add('kill', kill); add('sight', sight / 5); add('bestCharge', bestCharge);
    add('later', later); add('laterCharge', laterCharge);
    add('mayShoot', can.guns === 'all' ? 1 : can.guns === 'assault' ? 0.5 : 0); add('mayCharge', can.charge ? 1 : 0);
    // company
    let friend = 60;
    for (const x of this.friends) friend = Math.min(friend, bodyGap(at, x) / PX);
    add('nearFoe', Math.exp(-near / 10)); add('close', near < 9 ? 1 : 0); add('engaged', near <= ENGAGED / PX ? 1 : 0); add('nearFriend', Math.exp(-friend / 6));
    add('edge', Math.min(c.x, c.y, t.width - c.x, t.height - c.y) / PX / 20);
    add('theirZone', Math.exp(-t.toEnemyZone(c, b.owner) / PX / 8));
    // what the move changes in the description of the position: points to come, objectives, and what each unit stands to lose
    const { read0 } = this;
    const next = withBodies(w, [[b.id, at]]);
    const then = assess(next);
    for (const [n, s] of [['my', b.owner], ['foe', other(b.owner)]] as const) {
      const [p0, p1] = [read0.sides[s], then.sides[s]];
      add(`${n}DTotal`, (p1.total - p0.total) / 5); add(`${n}DPoints`, (p1.points - p0.points) / 5); add(`${n}DLiving`, (p1.living - p0.living) / 200); add(`${n}DKill`, p1.kill - p0.kill);
      for (let k = 0; k < OBJECTIVES; k++) { const i = order[k]; add(`${n}DHold${k}`, i === undefined ? 0 : p1.hold[i] - p0.hold[i]); }
      const loss = new Float32Array(UNITS.length);
      for (const x of w.bodies.values()) if (x.owner === s) { const y = next.bodies.get(x.id) ?? x; const d = then.lossOf(y) - read0.lossOf(x); for (const q of x.parts) { const i = SLOT.get(q); if (i !== undefined) loss[i] = d; } }
      list(`${n}DLoss`, loss);
    }
    naming = false;
    return Float32Array.from(v);
  }
}

/** Null: not a battle between the two default lists. */
export function readerFor(w: World, b: Body): MoveReader | null {
  const frame = frameOf(w);
  return frame && new MoveReader(w, b, frame);
}

interface Layer { readonly n: number; readonly w: readonly number[]; readonly b: readonly number[] }
export interface MoveWeights {
  readonly kind: 'movement';
  /** Decisions it learned from. */
  readonly decisions: number;
  readonly position: { readonly numbers: number; readonly use: readonly number[]; readonly mean: readonly number[]; readonly scale: readonly number[] };
  readonly move: { readonly numbers: number; readonly use: readonly number[]; readonly mean: readonly number[]; readonly scale: readonly number[] };
  /** Averaged. The first layer takes the position's numbers, then the move's. */
  readonly members: readonly { readonly layers: readonly Layer[] }[];
}

/** Scores the moves of one position. The part of the sum that belongs to the position is worked out once. */
export interface MoveModel { readonly name: string; position(w: World): MoveScorer | null }
export type MoveScorer = (move: Float32Array) => number;

function scaled(x: Float32Array, k: MoveWeights['position']): Float32Array {
  if (x.length !== k.numbers) throw new Error(`the movement model was trained on ${k.numbers} numbers, there are ${x.length}`);
  return Float32Array.from(k.use, (u, i) => Math.max(-5, Math.min(5, (x[u] - k.mean[i]) / k.scale[i])));
}
function sum(l: { n: number; w: Float32Array }, from: number, width: number, x: Float32Array, out: Float32Array): void {
  for (let i = 0; i < l.n; i++) { let s = 0; const at = i * width + from; for (let j = 0; j < x.length; j++) s += l.w[at + j] * x[j]; out[i] += s; }
}

export function createMoveModel(k: MoveWeights): MoveModel {
  const nets = k.members.map((m) => m.layers.map((l) => ({ n: l.n, w: Float32Array.from(l.w), b: Float32Array.from(l.b) })));
  const np = k.position.use.length;
  const width = np + k.move.use.length;
  return {
    name: `movement model, ${k.decisions} decisions`,
    position(w) {
      const x = features(w);
      if (x === null) return null;
      const pos = scaled(x, k.position);
      const starts = nets.map(([first]) => { const out = Float32Array.from(first.b); sum(first, 0, width, pos, out); return out; });
      return (move) => {
        const m = scaled(move, k.move);
        let total = 0;
        nets.forEach((layers, n) => {
          let v = Float32Array.from(starts[n]);
          sum(layers[0], np, width, m, v);
          for (let i = 1; i < layers.length; i++) {
            for (let j = 0; j < v.length; j++) if (v[j] < 0) v[j] = 0;
            const next = Float32Array.from(layers[i].b);
            sum(layers[i], 0, v.length, v, next);
            v = next;
          }
          total += v[0];
        });
        return total / nets.length;
      };
    },
  };
}
