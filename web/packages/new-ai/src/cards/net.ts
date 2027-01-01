// The networks that read cards (build.ts), as training/general.py writes them. The numbers of a card are standardised inside the
// first layer, so that a zero on a card costs nothing: most of a card is zeros. What a card is turned into is kept with the card:
// an imagined move changes the cards of one unit, and the others are the same objects as before.
import { NAMES } from './build.ts';
import type { Kind, SideCards, UnitCard } from './build.ts';

/** float32 numbers, little end first, in base64. */
type Packed = string;
export interface PackedLayer { readonly n: number; readonly w: Packed; readonly b: Packed }
/** What training/general.py writes. */
export interface CardWeights extends CardScales {
  readonly kind: string;
  readonly games: number;
  /** `points`: what 20 points more are worth to the answer in each round, past the networks. */
  readonly members: readonly (CardNets & { readonly head: readonly PackedLayer[]; readonly points: readonly number[] })[];
}
/** The networks that turn cards into numbers: the same shape for every general model. */
export type CardNets = Readonly<Record<Exclude<Kind, 'battle'>, readonly PackedLayer[]>>;
export interface CardScales {
  readonly names: Readonly<Record<Kind, readonly string[]>>;
  /** mean, spread, and 0 for the numbers that are left out. */
  readonly scale: Readonly<Record<Kind, readonly [Packed, Packed, Packed]>>;
}

export function unpack(s: Packed): Float32Array {
  const raw = atob(s);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}

/** A layer with its weights by input, so that inputs that are zero can be passed over. */
export interface Layer { readonly ins: number; readonly n: number; readonly w: Float32Array; readonly b: Float32Array }
/** The start of a net on a card: within [lo, hi] a number counts, beyond it as much as the bound (five spreads from the mean). */
export interface Reader { readonly layers: readonly Layer[]; readonly lo: Float32Array; readonly hi: Float32Array; readonly from: number }

function turn(l: PackedLayer): Layer {
  const [w, b] = [unpack(l.w), unpack(l.b)];
  const ins = w.length / l.n;
  const by = new Float32Array(w.length);
  for (let i = 0; i < l.n; i++) for (let j = 0; j < ins; j++) by[j * l.n + i] = w[i * ins + j];
  return { ins, n: l.n, w: by, b };
}

export function add(out: Float32Array, l: Layer, j: number, x: number): void {
  const { n, w } = l;
  for (let i = 0, at = j * n; i < n; i++) out[i] += w[at + i] * x;
}
export const relu = (v: Float32Array): Float32Array => { for (let i = 0; i < v.length; i++) if (v[i] < 0) v[i] = 0; return v; };
export function through(layers: readonly Layer[], v: Float32Array, last: boolean): Float32Array {
  layers.forEach((l, k) => {
    const out = Float32Array.from(l.b);
    for (let j = 0; j < l.ins; j++) if (v[j] !== 0) add(out, l, j, v[j]);
    v = k < layers.length - 1 || last ? relu(out) : out;
  });
  return v;
}

export interface Member {
  /** The number for one side; the odds of seat 1 are the difference of the two. */
  readonly side: (mine: SideCards, theirs: SideCards) => number;
}

/** Readers for the first layer of a net that sees raw numbers: they are brought to the same size inside it. */
export function scaledReader(packed: readonly PackedLayer[], scale: readonly [Packed, Packed, Packed], at = 0): Reader {
  const layers = packed.map(turn);
  const [mean, spread, keep] = scale.map(unpack);
  const [first] = layers;
  const [lo, hi] = [mean.map((m, j) => m - 5 * spread[j]), mean.map((m, j) => m + 5 * spread[j])];
  for (let j = 0; j < mean.length; j++) for (let i = 0, q = (at + j) * first.n; i < first.n; i++, q++) { first.w[q] *= keep[j] / spread[j]; first.b[i] -= first.w[q] * mean[j]; }
  return { layers, lo, hi, from: at };
}
/** Adds raw numbers to what the first layer gives. */
export function readRaw(out: Float32Array, r: Reader, x: Float32Array): void {
  const l = r.layers[0];
  for (let j = 0; j < x.length; j++) { const v = x[j] < r.lo[j] ? r.lo[j] : x[j] > r.hi[j] ? r.hi[j] : x[j]; if (v !== 0) add(out, l, r.from + j, v); }
}

/** Throws when the cards are not those the networks were trained on. */
export function sameCards(k: CardScales): void {
  for (const kind of Object.keys(k.names) as Kind[]) if (NAMES[kind].length > 0 && NAMES[kind].join() !== k.names[kind].join()) throw new Error(`the network was trained on other ${kind} cards`);
}

/** Turns cards into numbers. */
export interface Encoder {
  /** How many numbers a unit becomes, and the objectives and terrain areas together. */
  readonly units: number;
  readonly places: number;
  readonly unit: (u: UnitCard) => Float32Array;
  /** All units of a side: added up, and the strongest of each. */
  readonly army: (s: SideCards) => readonly [Float32Array, Float32Array];
  readonly table: (s: SideCards) => Float32Array;
  /** One small card. */
  readonly card: (kind: Exclude<Kind, 'battle' | 'unit'>, x: Float32Array) => Float32Array;
}
export function createEncoder(k: CardScales, m: CardNets): Encoder {
  sameCards(k);
  const small = (kind: Exclude<Kind, 'battle'>): ((x: Float32Array) => Float32Array) => {
    const r = scaledReader(m[kind], k.scale[kind]);
    const rest = r.layers.slice(1);
    // kept on the card itself: looking it up in a WeakMap costs more than the network
    const tag = Symbol(kind);
    return (x) => {
      const card = x as Float32Array & Record<symbol, Float32Array | undefined>;
      let v = card[tag];
      if (!v) { v = Float32Array.from(r.layers[0].b); readRaw(v, r, x); v = through(rest, relu(v), true); card[tag] = v; }
      return v;
    };
  };
  const nets = { weapon: small('weapon'), friend: small('friend'), foe: small('foe'), claim: small('claim'), goal: small('goal'), area: small('area') };
  const width = (kind: keyof typeof nets): number => m[kind].at(-1)!.n;
  const unit = scaledReader(m.unit, k.scale.unit);
  const units = m.unit.at(-1)!.n;
  const unitRest = unit.layers.slice(1);

  /** Writes a pile of read cards into `x`: their sum divided by the usual number, and if asked the strongest of each. */
  const pile = (x: Float32Array, from: number, cards: readonly Float32Array[], n: number, usual: number, strongest: boolean): number => {
    for (const v of cards) for (let i = 0; i < n; i++) x[from + i] += v[i];
    for (let i = 0; i < n; i++) x[from + i] /= usual;
    if (!strongest) return from + n;
    for (const v of cards) for (let i = 0, q = from + n; i < n; i++, q++) if (v[i] > x[q]) x[q] = v[i];
    return from + 2 * n;
  };
  const own = k.names.unit.length;
  const firstLayer = unit.layers[0];
  /** A unit as it was read before, by its name: an imagined move changes little about the units that stand still, so only the
   *  numbers that differ are worked through again. Always from the same reading, so that rounding does not add up. */
  interface Known { x: Float32Array; first: Float32Array; out: Float32Array; claims: readonly Float32Array[]; claimed: readonly Float32Array[] }
  const known = new Map<string, Known>();
  const same = (a: Float32Array, b: Float32Array): boolean => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
  const readUnit = (u: UnitCard): Float32Array => {
    const old = known.get(u.body.id);
    const x = new Float32Array(firstLayer.ins);
    const { lo, hi } = unit;
    for (let j = 0; j < own; j++) { const v = u.card[j]; x[j] = v < lo[j] ? lo[j] : v > hi[j] ? hi[j] : v; }
    let at = pile(x, own, u.weapons.map(nets.weapon), width('weapon'), 2, false);
    at = pile(x, at, u.friends.map(nets.friend), width('friend'), 6, false);
    at = pile(x, at, u.foes.map(nets.foe), width('foe'), 6, true);
    const claimed = u.claims.map((c, i) => (old && i < old.claims.length && same(c, old.claims[i]) ? old.claimed[i] : nets.claim(c)));
    pile(x, at, claimed, width('claim'), 4, true);
    let changed = 0;
    if (old) for (let j = 0; j < x.length; j++) if (x[j] !== old.x[j]) changed++;
    if (old && changed === 0) return old.out;
    if (old && changed < 40) {
      const first = Float32Array.from(old.first);
      for (let j = 0; j < x.length; j++) if (x[j] !== old.x[j]) add(first, firstLayer, j, x[j] - old.x[j]);
      return through(unitRest, relu(first), true);
    }
    const first = Float32Array.from(firstLayer.b);
    for (let j = 0; j < x.length; j++) if (x[j] !== 0) add(first, firstLayer, j, x[j]);
    const out = through(unitRest, relu(Float32Array.from(first)), true);
    known.set(u.body.id, { x, first, out, claims: u.claims, claimed });
    return out;
  };
  const readings = new WeakMap<SideCards, [Float32Array, Float32Array]>();
  /** All units of a side: added up, and the strongest of each. */
  const army = (s: SideCards): [Float32Array, Float32Array] => {
    const old = readings.get(s);
    if (old) return old;
    const [sum, top] = [new Float32Array(units), new Float32Array(units)];
    for (const u of s.units) {
      const v = readUnit(u);
      for (let i = 0; i < units; i++) { sum[i] += v[i] / 6; if (v[i] > top[i]) top[i] = v[i]; }
    }
    const got: [Float32Array, Float32Array] = [sum, top];
    readings.set(s, got);
    return got;
  };
  return {
    units, places: 2 * width('goal') + width('area'), unit: readUnit, army, card: (kind, x) => nets[kind](x),
    table(mine) {
      const x = new Float32Array(2 * width('goal') + width('area'));
      const at = pile(x, 0, mine.goals.map(nets.goal), width('goal'), 4, true);
      pile(x, at, mine.areas.map(nets.area), width('area'), 6, false);
      return x;
    },
  };
}

export function readCards(k: CardWeights): readonly Member[] {
  const [round, lead] = ['battle.round', 'battle.lead'].map((n) => k.names.battle.indexOf(n));
  return k.members.map((m) => {
    const cards = createEncoder(k, m);
    const inHead = 4 * cards.units + cards.places;
    const head = scaledReader(m.head, k.scale.battle, inHead);
    const [l, ...rest] = head.layers;
    return {
      side(mine, theirs) {
        const first = Float32Array.from(l.b);
        let at = 0;
        for (const v of [...cards.army(mine), ...cards.army(theirs), cards.table(mine)]) { for (let j = 0; j < v.length; j++) if (v[j] !== 0) add(first, l, at + j, v[j]); at += v.length; }
        readRaw(first, head, mine.battle);
        return through(rest, relu(first), false)[0] + m.points[Math.max(1, Math.min(5, Math.round(mine.battle[round] * 5))) - 1] * mine.battle[lead];
      },
    };
  });
}
