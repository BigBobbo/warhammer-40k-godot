// The general movement model (.llm/new-ai-general-inputs.md): one network for any army and list. It is shown the position (the
// cards of every unit, objective and terrain area) and one possible move: all the cards of the moving unit as it stands now and as
// it would stand, and a card of the move itself. The answer is one number: how promising that move is in this position.
// Newer weights are also shown the trained general judge's win estimate for the move (approved by the user on 2026-12-31).
import { hypot, PX } from '../facts/geometry.ts';
import { centre, onTable, withBodies } from '../facts/world.ts';
import type { Body, World } from '../facts/world.ts';
import { dealer, NAMES } from '../cards/build.ts';
import type { Dealer, Kind, SideCards, Ties, UnitCard } from '../cards/build.ts';
import { add, createEncoder, readRaw, relu, scaledReader, through } from '../cards/net.ts';
import { createCrowd } from '../cards/lanes.ts';
import type { CardNets, CardScales, PackedLayer } from '../cards/net.ts';
import { other } from '../position.ts';
import type { Judge } from '../judge/index.ts';
import type { After, MoveKind, MoveModel } from './movement.ts';

const KINDS: readonly MoveKind[] = ['STAY', 'NORMAL', 'ADVANCE', 'FALL_BACK', 'ARRIVE', 'DISEMBARK'];
/** The names of the numbers on the card of a move, in order (known once one has been written). */
export const MOVE_NAMES: string[] = [];

type Foe = Omit<Ties['foes'][number], 'id'>;
/** An enemy and a unit that is not on the table yet. */
const NOTHING: Foe = { gap: 60, sees: false, could: false, seen: false };

/** What the network reads about one move. */
export interface MoveCards { readonly unit: UnitCard; readonly move: Float32Array }

/** What is the same for every move of one unit in one position, worked out once. */
export class GeneralReader {
  readonly before: UnitCard;
  private readonly w: World;
  private readonly b: Body;
  private readonly was: Ties;
  private readonly points: ReadonlyMap<string, number>;

  constructor(w: World, b: Body, now: Dealer = dealer(w)) {
    this.w = w;
    this.b = b;
    this.before = now.unit(b);
    this.was = now.ties(b);
    this.points = new Map([...w.bodies.values()].map((x) => [x.id, x.stats.points / 300]));
  }

  /** `at` is the unit as it would stand. */
  read(at: Body, kind: MoveKind, flying: boolean, can: After): MoveCards {
    const { w, b, was, points } = this;
    const then = dealer(at === b ? w : withBodies(w, [[b.id, at]]));
    const is = then.ties(at);
    const v: number[] = [];
    const naming = MOVE_NAMES.length === 0;
    const names: string[] = [];
    const put = (name: string, x: number): void => { v.push(Number.isFinite(x) ? x : 0); if (naming) names.push(`move.${name}`); };
    for (const k of KINDS) put(k, k === kind ? 1 : 0);
    put('flying', flying ? 1 : 0); put('allGuns', can.guns === 'all' ? 1 : 0); put('someGuns', can.guns === 'none' ? 0 : 1); put('mayCharge', can.charge ? 1 : 0); put('mayAct', kind === 'ADVANCE' || kind === 'FALL_BACK' ? 0 : 1);
    const placed = onTable(b);
    const [p, q] = [centre(placed ? b : at), centre(at)];
    // forward is towards the enemy's side
    const up = w.table.zoneCentre(other(b.owner)).y >= w.table.zoneCentre(b.owner).y ? 1 : -1;
    put('inches', hypot(q.x - p.x, q.y - p.y) / PX / 12); put('across', (up * (q.x - p.x)) / PX / 12); put('forward', (up * (q.y - p.y)) / PX / 12);
    // what it opens and what it closes: how many, and how much they are worth
    const both = (name: string, f: (x: Foe) => boolean): void => {
      let [won, lost, wonPoints, lostPoints] = [0, 0, 0, 0];
      for (let i = 0; i < is.foes.length; i++) {
        const x = is.foes[i];
        // the enemies stand still: they are in the same order, or none of them had anything to do with the unit
        const [a, c] = [f(was.foes[i] ?? NOTHING), f(x)];
        if (a === c) continue;
        const worth = points.get(x.id) ?? 0;
        if (c) { won++; wonPoints += worth; } else { lost++; lostPoints += worth; }
      }
      const at = naming ? name : '';
      put(`${at}Won`, won / 4); put(`${at}Lost`, lost / 4); put(`${at}WonPoints`, wonPoints / 3); put(`${at}LostPoints`, lostPoints / 3);
    };
    both('sees', (x) => x.sees);
    both('couldSee', (x) => x.could);
    both('seen', (x) => x.seen);
    both('charge', (x) => x.gap > 2 && x.gap <= 12);
    both('near', (x) => x.gap <= 18);
    both('engaged', (x) => x.gap <= 2);
    const nearer = (t: Ties): number => t.foes.reduce((a, x) => Math.min(a, x.gap), 60);
    put('nearer', placed ? (nearer(was) - nearer(is)) / 12 : 0);
    put('goalsWon', is.on.filter((x, i) => x && !was.on[i]).length); put('goalsLost', was.on.filter((x, i) => x && !is.on[i]).length);
    // friends it stops, or starts, standing by
    const by = (t: Ties): string[] => t.friends.filter((x) => x.gap <= 6).map((x) => x.id);
    const [f0, f1] = [by(was), by(is)];
    put('friendsLeft', f0.filter((x) => !f1.includes(x)).length / 4); put('friendsJoined', f1.filter((x) => !f0.includes(x)).length / 4);
    if (naming) MOVE_NAMES.push(...names);
    return { unit: then.unit(at), move: Float32Array.from(v) };
  }
}

/** The judge's win estimate for a move: how much better or worse than the position as it stands. */
export const estimate = (judge: Judge, w: World, now: number, b: Body, at: Body): number => (at === b ? 0 : judge.winChance(withBodies(w, [[b.id, at]]), b.owner) - now);

export interface GeneralMoveWeights extends CardScales {
  readonly kind: 'general movement';
  /** Decisions it learned from. */
  readonly decisions: number;
  readonly moveNames: readonly string[];
  readonly moveScale: readonly [string, string, string];
  /** The general judge whose estimate comes after the numbers of the move: its file in weights/ and its name. */
  readonly judge?: { readonly file: string; readonly name: string };
  readonly members: readonly (CardNets & { readonly position: readonly PackedLayer[]; readonly head: readonly PackedLayer[];
    /** What the judge's estimate is worth to the answer, past the network. */ readonly trust?: number })[];
}

/** `judge`: the general judge the weights name, if they name one. `plain`: one network after the other, as where the browser can't work on several numbers at once. */
export function createGeneralMoveModel(k: GeneralMoveWeights, judge: Judge | null = null, plain = false): MoveModel {
  if (k.judge && judge?.name !== k.judge.name) throw new Error(`the network was trained with another judge: ${k.judge.name}, not ${judge?.name ?? 'none'}`);
  const crowd = plain || k.judge ? null : createCrowd(k, k.members);
  const nets = crowd ? [] : k.members.map((m) => {
    const cards = createEncoder(k, m);
    // the whole table in one net, once per position; the unit before and after, what changes about it, and the move in another
    const position = scaledReader(m.position, k.scale.battle, 4 * cards.units + cards.places);
    const width = position.layers.at(-1)!.n;
    const head = scaledReader(m.head, k.moveScale, width + 3 * cards.units);
    return { cards, position, head };
  });
  let known = false;
  return {
    name: `general movement model, ${k.decisions} decisions`,
    scorer(w) {
      const now = dealer(w);
      const sides = new Map<number, readonly SideCards[]>();
      const odds = new Map<number, number>();
      const readers = new Map<string, { reader: GeneralReader; starts: Float32Array[]; before: Float32Array[] }>();
      for (const kind of Object.keys(k.names) as Kind[]) if (NAMES[kind].length > 0 && NAMES[kind].join() !== k.names[kind].join()) throw new Error(`the network was trained on other ${kind} cards`);
      return (b, at, kind, flying, can) => {
        let r = readers.get(b.id);
        if (!r) {
          const reader = new GeneralReader(w, b, now);
          let s = sides.get(b.owner);
          if (!s) sides.set(b.owner, (s = [now.side(b.owner), now.side(other(b.owner))]));
          const before = nets.map((n) => n.cards.unit(reader.before));
          const starts = crowd ? [crowd.start(s[0], s[1], reader.before)] : nets.map((n, i) => {
            const [l, ...rest] = n.position.layers;
            const first = Float32Array.from(l.b);
            let j = 0;
            for (const v of [...n.cards.army(s![0]), ...n.cards.army(s![1]), n.cards.table(s![0])]) { for (const x of v) { if (x !== 0) add(first, l, j, x); j++; } }
            readRaw(first, n.position, s![0].battle);
            const v = through(rest, relu(first), true);
            const h = n.head.layers[0];
            const out = Float32Array.from(h.b);
            v.forEach((x, q) => { if (x !== 0) add(out, h, q, x); });
            before[i].forEach((x, q) => { if (x !== 0) add(out, h, v.length + q, x); });
            return out;
          });
          readers.set(b.id, (r = { reader, starts, before }));
        }
        const c = r.reader.read(at, kind, flying, can);
        if (!known) { if (MOVE_NAMES.join() !== k.moveNames.join()) throw new Error('the network was trained on other cards of moves'); known = true; }
        if (crowd) return crowd.score(r.starts[0], c.unit, c.move);
        let say = 0;
        let x = c.move;
        if (k.judge) {
          let q = odds.get(b.owner);
          if (q === undefined) odds.set(b.owner, (q = judge!.winChance(w, b.owner)));
          say = estimate(judge!, w, q, b, at);
          x = Float32Array.from([...c.move, say]);
        }
        let total = 0;
        nets.forEach((n, i) => {
          const [h, ...rest] = n.head.layers;
          const first = Float32Array.from(r.starts[i]);
          const after = n.cards.unit(c.unit);
          const from = n.head.from - 2 * n.cards.units;
          after.forEach((x, q) => { if (x !== 0) add(first, h, from + q, x); const d = x - r.before[i][q]; if (d !== 0) add(first, h, from + n.cards.units + q, d); });
          readRaw(first, n.head, x);
          total += through(rest, relu(first), false)[0] + (k.members[i].trust ?? 0) * say;
        });
        return total / nets.length;
      };
    },
  };
}
