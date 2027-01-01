// The general models of the phases whose moves are "this unit does this, to that unit or those units" (.llm/new-ai-phase-models.md): shooting,
// fight and command. One network for each of them, with its own weights file; only its shape is shared. It is shown the position (the same
// cards as the movement model, nothing added) and ONE possible move: the cards of the unit that acts and of the units it acts on, as they
// are now and as they are expected to be afterwards, the card between each two of them, and the card of the move itself. The answer is one
// number: how promising that move is in this position.
// What a move is, and what it is expected to lead to, each phase says in a file of its own (src/acts): an ActCard.
import { chanceToLose } from '../facts/attack.ts';
import type { Damage } from '../facts/attack.ts';
import { onTable } from '../facts/world.ts';
import type { Body, World } from '../facts/world.ts';
import { createActCrowd } from '../cards/act-lanes.ts';
import { areaAt, dealer, NAMES } from '../cards/build.ts';
import type { Dealer, SideCards, UnitCard } from '../cards/build.ts';
import { add, createEncoder, readRaw, relu, scaledReader, through } from '../cards/net.ts';
import type { CardNets, CardScales, Layer, PackedLayer } from '../cards/net.ts';
import { other } from '../position.ts';
import type { Dict, Seat } from '../position.ts';
import type { Rules } from '../rules.ts';
import { GeneralReader, MOVE_NAMES } from './general-movement.ts';

export type ActPhase = 'shooting' | 'fight' | 'command';

/** One possible move as plain data, in the phase's own words: what a lesson file keeps of it, so that its cards can be made again. */
export type Plan = Dict & { readonly kind: string };
/** What a plan is read against: what the seat may know of the game (a Look is one). */
export interface Sight { readonly world: World; readonly seat: Seat; readonly rules: Rules }

/** What a move is aimed at: a unit, an objective or a terrain area. */
export interface ActTarget {
  readonly unit?: string;
  readonly objective?: string;
  /** A terrain piece of the area. */
  readonly area?: string;
  /** Share of the acting unit's guns, or models, that attack it. */
  readonly sent?: number;
  /** What exactly these attacks are expected to do to it (facts/attack.ts). */
  readonly damage?: Damage;
}

/** A move with what it is expected to lead to, before any dice. */
export interface Act {
  readonly kind: string;
  /** The unit that acts; null: nobody (ending the phase, a mission card). */
  readonly unit: string | null;
  readonly targets: readonly ActTarget[];
  /** The battle as it is expected to be right after the move: made from the sight's world with withBodies, placed, hurt ... What the
   *  move costs and pays (Command Points, points) is read from it as well. */
  readonly after: World;
  /** What the unit may still do this turn. */
  readonly can?: { readonly shoot?: boolean; readonly charge?: boolean; readonly act?: boolean };
  /** The phase's own numbers, by name (ActCard.more); what is not named is 0. */
  readonly more?: Readonly<Record<string, number>>;
}

/** The groups of numbers the user approved (.llm/new-ai-general-inputs.md, sections 1 to 5): a unit, its weapons, a pair of units, the board and the battle, the move itself. */
export type Group = 1 | 2 | 3 | 4 | 5;
export interface ActNumber { readonly name: string; readonly group: Group; readonly what: string }

/** What one phase adds to the shared shape. */
export interface ActCard {
  readonly phase: ActPhase;
  /** Every kind of move the phase has. Weights belong to this list: change it and the network has to be trained again. */
  readonly kinds: readonly string[];
  /** Numbers about the move only this phase has. Never a worth of it: no bonus, no nudge, no judge. */
  readonly more: readonly ActNumber[];
  /** The numbers of the battle card whose change by the move is shown as well, by name; empty: none. Only what the user has said yes to. */
  readonly battle: readonly string[];
  readonly actOf: (s: Sight, p: Plan) => Act;
}

// ── the cards of one move ───────────────────────────────────────────────

/** What the network reads about one target; null where there is nothing of the kind. Pairs: from the acting unit's side. */
export interface TargetCards {
  readonly before: UnitCard | null;
  readonly after: UnitCard | null;
  readonly foe: readonly [Float32Array | null, Float32Array | null];
  readonly friend: readonly [Float32Array | null, Float32Array | null];
  readonly goal: Float32Array | null;
  readonly claim: Float32Array | null;
  readonly area: Float32Array | null;
  readonly numbers: Float32Array;
}
/** What the network reads about one move. */
export interface ActCards {
  /** The acting unit, and as it is expected to be afterwards (null: it is gone, or nobody acts). */
  readonly unit: string | null;
  readonly before: UnitCard | null;
  readonly after: UnitCard | null;
  readonly act: Float32Array;
  readonly targets: readonly TargetCards[];
}

/** The numbers about one target, in order. */
export const TARGET_NUMBERS: readonly ActNumber[] = [
  { name: 'target.enemy', group: 1, what: 'it is an enemy unit' }, { name: 'target.friend', group: 1, what: 'it is a unit of ours' },
  { name: 'target.objective', group: 4, what: 'it is an objective' }, { name: 'target.area', group: 4, what: 'it is a terrain area' },
  { name: 'target.sent', group: 5, what: 'share of the acting unit\'s guns or models that attack it' },
  { name: 'target.damage', group: 3, what: 'wounds these attacks are expected to take, /10' }, { name: 'target.share', group: 3, what: 'the same as a share of the wounds it has left, at most 1.5' },
  { name: 'target.kill', group: 3, what: 'chance that these attacks destroy it' }, { name: 'target.gone', group: 1, what: 'it is expected to be destroyed or gone' },
];
const OWN: readonly ActNumber[] = [
  { name: 'act.hasUnit', group: 5, what: 'a unit acts' }, { name: 'act.targets', group: 5, what: 'how many targets, /3' },
  { name: 'act.cp', group: 5, what: 'Command Points it costs (less than 0) or brings, /3' }, { name: 'act.vp', group: 5, what: 'points it brings at once, /5' },
  { name: 'act.mayShoot', group: 5, what: 'the unit may still shoot this turn' }, { name: 'act.mayCharge', group: 5, what: 'it may still charge' }, { name: 'act.mayAct', group: 5, what: 'it may still start an action' },
];
/** How the movement models are told what a move of models changes (inches, sight, charges, objectives, friends); all 0 when nobody moves. */
const moving = (): string[] => MOVE_NAMES.slice(MOVE_NAMES.indexOf('move.inches'));

/** Every number on the card of a move, in order, with its approved group. Known once an ActReader has been made. */
export const actNumbers = (c: ActCard): ActNumber[] => [
  ...c.kinds.map((k): ActNumber => ({ name: `act.kind.${k}`, group: 5, what: `it is of the kind "${k}"` })), ...OWN,
  ...moving().map((name): ActNumber => ({ name, group: 5, what: 'as for the movement model' })),
  ...c.more.map((m) => ({ ...m, name: `act.${m.name}` })),
  ...c.battle.map((n): ActNumber => ({ name: `change.${n}`, group: 4, what: 'how much the move changes this number of the battle card' })),
];

const exactOf = new WeakMap<Body, Body>();
/** The same battle with the danger read from the danger map: how lessons are dealt, so how a model must be asked. */
export function exactly(w: World): World {
  let same = true;
  const bodies = new Map([...w.bodies].map(([id, b]) => {
    if (b.exact) return [id, b];
    same = false;
    let x = exactOf.get(b);
    if (!x) exactOf.set(b, (x = { ...b, exact: true }));
    return [id, x];
  }));
  return same ? w : { ...w, bodies };
}

/** Everything of a position that does not depend on the move is worked out once. */
export class ActReader {
  readonly sight: Sight;
  readonly sides: readonly [SideCards, SideCards];
  /** Names of the numbers of `act`, in order. */
  readonly names: readonly string[];
  private readonly card: ActCard;
  private readonly now: Dealer;
  private readonly units = new Map<string, UnitCard>();
  private readonly movers = new Map<string, GeneralReader>();
  private readonly still: number;
  /** Where on the battle card the numbers of card.battle are. */
  private readonly shown: readonly number[];

  /** `sight` must be read exactly (exactly()). */
  constructor(sight: Sight, card: ActCard) {
    this.sight = sight;
    this.card = card;
    const w = sight.world;
    this.now = dealer(w);
    this.sides = [this.now.side(sight.seat), this.now.side(other(sight.seat))];
    for (const s of this.sides) for (const u of s.units) this.units.set(u.body.id, u);
    this.shown = card.battle.map((n) => {
      const i = NAMES.battle.indexOf(n);
      if (i < 0) throw new Error(`${card.phase}: no such number on the battle card: ${n}`);
      return i;
    });
    if (MOVE_NAMES.length === 0) { const b = w.bodies.values().next().value!; new GeneralReader(w, b, this.now).read(b, 'STAY', false, { guns: 'none', charge: false }); }
    this.still = moving().length;
    this.names = actNumbers(card).map((x) => x.name);
  }

  read(plan: Plan): ActCards {
    const { card, sight } = this;
    const w = sight.world;
    const act = card.actOf(sight, plan);
    if (!card.kinds.includes(act.kind)) throw new Error(`${card.phase}: no such kind of move: ${act.kind}`);
    for (const k of Object.keys(act.more ?? {})) if (!card.more.some((m) => m.name === k)) throw new Error(`${card.phase}: a number that is not on its card: ${k}`);
    const same = act.after === w;
    const then = same ? this.now : dealer(act.after);
    const unitThen = (id: string): UnitCard | null => { const b = act.after.bodies.get(id); return b ? (same ? this.units.get(id)! : then.unit(b)) : null; };
    const before = act.unit === null ? null : this.units.get(act.unit) ?? null;
    if (act.unit !== null && !before) throw new Error(`${card.phase}: no such unit: ${act.unit}`);
    const after = before ? unitThen(act.unit!) : null;
    const targets = act.targets.map((t) => this.target(t, before, after, act.after, unitThen));
    const s = sight.seat;
    const c = act.can ?? {};
    const moved = before && after && after.body.spot !== before.body.spot && after.body.models.length === before.body.models.length;
    const numbers = [
      ...card.kinds.map((k) => (k === act.kind ? 1 : 0)),
      before ? 1 : 0, targets.length / 3, (act.after.cp[s] - w.cp[s]) / 3, (act.after.vp[s] - w.vp[s]) / 5, c.shoot ? 1 : 0, c.charge ? 1 : 0, c.act ? 1 : 0,
      ...(moved ? this.mover(before.body).read(after.body, 'NORMAL', false, { guns: 'none', charge: false }).move.slice(-this.still) : new Array<number>(this.still).fill(0)),
      ...card.more.map((m) => act.more?.[m.name] ?? 0),
    ];
    if (this.shown.length > 0) { const was = this.sides[0].battle; const is = same ? was : then.side(s).battle; for (const i of this.shown) numbers.push(is[i]! - was[i]!); }
    return { unit: act.unit, before, after, targets, act: Float32Array.from(numbers, (x) => (Number.isFinite(x) ? x : 0)) };
  }

  private mover(b: Body): GeneralReader {
    let r = this.movers.get(b.id);
    if (!r) this.movers.set(b.id, (r = new GeneralReader(this.sight.world, b, this.now)));
    return r;
  }

  private target(t: ActTarget, before: UnitCard | null, after: UnitCard | null, then: World, unitThen: (id: string) => UnitCard | null): TargetCards {
    const w = this.sight.world;
    const was = t.unit === undefined ? null : this.units.get(t.unit) ?? null;
    if (t.unit !== undefined && !was) throw new Error(`${this.card.phase}: no such target: ${t.unit}`);
    const is = was ? unitThen(t.unit!) : null;
    const pair = (world: World, a: UnitCard | null, b: UnitCard | null): { foe: Float32Array | null; friend: Float32Array | null } => {
      if (!a || !b || a.body.id === b.body.id) return { foe: null, friend: null };
      const i = partners(world, a.body, a.body.owner !== b.body.owner).findIndex((x) => x.id === b.body.id);
      return a.body.owner !== b.body.owner ? { foe: a.foes[i] ?? null, friend: null } : { foe: null, friend: a.friends[i] ?? null };
    };
    const [p, q] = [pair(w, before, was), pair(then, after, is)];
    const o = t.objective === undefined ? -1 : w.table.objectives.findIndex((x) => x.id === t.objective);
    const a = t.area === undefined ? -1 : areaAt(w.table, t.area);
    if ((t.objective !== undefined && o < 0) || (t.area !== undefined && a < 0)) throw new Error(`${this.card.phase}: no such place: ${t.objective ?? t.area}`);
    const d = t.damage ?? { mean: 0, variance: 0 };
    const mine = was?.body.owner === this.sight.seat;
    return {
      before: was, after: is, foe: [p.foe, q.foe], friend: [p.friend, q.friend],
      goal: o < 0 ? null : this.sides[0].goals[o], claim: o < 0 ? null : before?.claims[o] ?? null, area: a < 0 ? null : this.sides[0].areas[a],
      numbers: Float32Array.from([was && !mine ? 1 : 0, was && mine ? 1 : 0, o < 0 ? 0 : 1, a < 0 ? 0 : 1, t.sent ?? 0, d.mean / 10, was ? Math.min(1.5, d.mean / was.body.wounds) : 0, was ? chanceToLose(d, was.body.wounds) : 0, was && !is ? 1 : 0]),
    };
  }
}

/** The units a unit has pair cards with, in the order of those cards (cards/build.ts). */
function partners(w: World, a: Body, foes: boolean): Body[] {
  const all = [...w.bodies.values()];
  if (foes) return onTable(a) ? all.filter((x) => x.owner !== a.owner && onTable(x)) : [];
  return all.filter((x) => x.owner === a.owner && x.id !== a.id && ((onTable(a) && onTable(x)) || x.inside === a.id || a.inside === x.id));
}

// ── the network ─────────────────────────────────────────────────────────

export type ActNets = CardNets & { readonly position: readonly PackedLayer[]; readonly target: readonly PackedLayer[]; readonly head: readonly PackedLayer[] };
/** What training/movement.py writes for lessons of this kind. */
export interface GeneralActionWeights extends CardScales {
  readonly kind: 'general action';
  readonly phase: ActPhase;
  /** Decisions it learned from. */
  readonly decisions: number;
  readonly actNames: readonly string[];
  readonly actScale: readonly [string, string, string];
  readonly targetNames: readonly string[];
  readonly targetScale: readonly [string, string, string];
  readonly members: readonly ActNets[];
}

export interface ActModel {
  readonly name: string;
  readonly phase: ActPhase;
  /** What its moves are, and what each is expected to lead to. */
  readonly card: ActCard;
  /** For one position; the answer scores one move after the other. */
  readonly scorer: (s: Sight) => (p: Plan) => number;
}

/** `plain`: one network after the other, as where the browser can't work on several numbers at once. */
export function createGeneralActionModel(k: GeneralActionWeights, card: ActCard, plain = false): ActModel {
  if (k.kind !== 'general action' || k.phase !== card.phase) throw new Error(`these weights are for ${k.kind} ${k.phase ?? ''}, not for the ${card.phase} model`);
  if (k.targetNames.join() !== TARGET_NUMBERS.map((x) => x.name).join()) throw new Error('the network was trained on other cards of targets');
  // known once a card of the kind has been written, so asked again when there is a position
  const sameCards = (): void => { for (const kind of Object.keys(k.names) as (keyof typeof NAMES)[]) if (NAMES[kind].length > 0 && NAMES[kind].join() !== k.names[kind].join()) throw new Error(`the network was trained on other ${kind} cards`); };
  sameCards();
  const read = (plain ? null : createActCrowd(k)) ?? nets(k);
  let known = false;
  return {
    name: `general ${k.phase} model, ${k.decisions} decisions`,
    phase: k.phase,
    card,
    scorer(s) {
      const reader = new ActReader({ world: exactly(s.world), seat: s.seat, rules: s.rules }, card);
      if (!known) {
        sameCards();
        if (reader.names.join() !== k.actNames.join()) throw new Error('the network was trained on other cards of moves');
        known = true;
      }
      const score = read(reader.sides[0], reader.sides[1]);
      return (p) => score(reader.read(p));
    },
  };
}

/** What the networks say together. What a position, a unit or a target is turned into is kept with its card. */
function nets(k: GeneralActionWeights): (mine: SideCards, theirs: SideCards) => (c: ActCards) => number {
  const all = k.members.map((m) => {
    const cards = createEncoder(k, m);
    const n = cards.units;
    const width = (kind: 'foe' | 'friend' | 'goal' | 'claim' | 'area'): number => m[kind].at(-1)!.n;
    const position = scaledReader(m.position, k.scale.battle, 4 * n + cards.places);
    const target = scaledReader(m.target, k.targetScale, 3 * n + 2 * width('foe') + 2 * width('friend') + width('goal') + width('claim') + width('area'));
    const [spot, wide] = [position.layers.at(-1)!.n, target.layers.at(-1)!.n];
    const head = scaledReader(m.head, k.actScale, spot + 3 * n + 2 * wide);
    const read = new WeakMap<UnitCard, Float32Array>();
    const unit = (u: UnitCard): Float32Array => { let v = read.get(u); if (!v) read.set(u, (v = cards.unit(u))); return v; };
    /** Puts numbers through a first layer from input `at` on. */
    const lay = (out: Float32Array, l: Layer, at: number, v: Float32Array): void => { for (let j = 0; j < v.length; j++) if (v[j] !== 0) add(out, l, at + j, v[j]); };
    /** A unit before, after, and what changed; nothing there counts as zeros. */
    const both = (out: Float32Array, l: Layer, at: number, a: UnitCard | null, b: UnitCard | null): void => {
      const [x, y] = [a && unit(a), b && unit(b)];
      if (x) lay(out, l, at, x);
      if (y) lay(out, l, at + n, y);
      if (x || y) for (let j = 0; j < n; j++) { const d = (y ? y[j] : 0) - (x ? x[j] : 0); if (d !== 0) add(out, l, at + 2 * n + j, d); }
    };
    return {
      /** What the head makes of the position, before any move. */
      start(mine: SideCards, theirs: SideCards): Float32Array {
        const [l, ...rest] = position.layers;
        const first = Float32Array.from(l.b);
        let at = 0;
        for (const v of [...cards.army(mine), ...cards.army(theirs), cards.table(mine)]) { lay(first, l, at, v); at += v.length; }
        readRaw(first, position, mine.battle);
        const out = Float32Array.from(head.layers[0].b);
        lay(out, head.layers[0], 0, through(rest, relu(first), true));
        return out;
      },
      score(start: Float32Array, c: ActCards): number {
        const [h, ...rest] = head.layers;
        const first = Float32Array.from(start);
        both(first, h, spot, c.before, c.after);
        // the targets, whatever their number and order: added up, and the strongest of each
        const [sum, top] = [new Float32Array(wide), new Float32Array(wide)];
        for (const t of c.targets) {
          const [l, ...more] = target.layers;
          const v = Float32Array.from(l.b);
          both(v, l, 0, t.before, t.after);
          let at = 3 * n;
          for (const [kind, x] of [['foe', t.foe[0]], ['foe', t.foe[1]], ['friend', t.friend[0]], ['friend', t.friend[1]], ['goal', t.goal], ['claim', t.claim], ['area', t.area]] as const) { if (x) lay(v, l, at, cards.card(kind, x)); at += width(kind); }
          readRaw(v, target, t.numbers);
          through(more, relu(v), true).forEach((x, i) => { sum[i] += x; if (x > top[i]) top[i] = x; });
        }
        lay(first, h, spot + 3 * n, sum);
        lay(first, h, spot + 3 * n + wide, top);
        readRaw(first, head, c.act);
        return through(rest, relu(first), false)[0];
      },
    };
  });
  return (mine, theirs) => {
    const starts = all.map((n) => n.start(mine, theirs));
    return (c) => all.reduce((sum, n, i) => sum + n.score(starts[i], c), 0) / all.length;
  };
}
