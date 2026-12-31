// The networks that read cards (build.ts), as training/general.py writes them. The numbers of a card are standardised inside the
// first layer, so that a zero on a card costs nothing: most of a card is zeros. What a card is turned into is kept with the card:
// an imagined move changes the cards of one unit, and the others are the same objects as before.
import { NAMES } from './build.ts';
import type { Kind, SideCards } from './build.ts';

/** float32 numbers, little end first, in base64. */
type Packed = string;
export interface PackedLayer { readonly n: number; readonly w: Packed; readonly b: Packed }
/** What training/general.py writes. */
export interface CardWeights {
  readonly kind: string;
  readonly games: number;
  readonly names: Readonly<Record<Kind, readonly string[]>>;
  /** mean, spread, and 0 for the numbers that are left out. */
  readonly scale: Readonly<Record<Kind, readonly [Packed, Packed, Packed]>>;
  readonly members: readonly Readonly<Record<Exclude<Kind, 'battle'> | 'head', readonly PackedLayer[]>>[];
}

function unpack(s: Packed): Float32Array {
  const raw = atob(s);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}

/** A layer with its weights by input, so that inputs that are zero can be passed over. */
interface Layer { readonly ins: number; readonly n: number; readonly w: Float32Array; readonly b: Float32Array }
/** The start of a net on a card: within [lo, hi] a number counts, beyond it as much as the bound (five spreads from the mean). */
interface Reader { readonly layers: readonly Layer[]; readonly lo: Float32Array; readonly hi: Float32Array; readonly from: number }

function turn(l: PackedLayer): Layer {
  const [w, b] = [unpack(l.w), unpack(l.b)];
  const ins = w.length / l.n;
  const by = new Float32Array(w.length);
  for (let i = 0; i < l.n; i++) for (let j = 0; j < ins; j++) by[j * l.n + i] = w[i * ins + j];
  return { ins, n: l.n, w: by, b };
}

function add(out: Float32Array, l: Layer, j: number, x: number): void {
  const { n, w } = l;
  for (let i = 0, at = j * n; i < n; i++) out[i] += w[at + i] * x;
}
const relu = (v: Float32Array): Float32Array => { for (let i = 0; i < v.length; i++) if (v[i] < 0) v[i] = 0; return v; };
function through(layers: readonly Layer[], v: Float32Array, last: boolean): Float32Array {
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

export function readCards(k: CardWeights): readonly Member[] {
  for (const kind of Object.keys(k.names) as Kind[]) if (NAMES[kind].length > 0 && NAMES[kind].join() !== k.names[kind].join()) throw new Error(`the network was trained on other ${kind} cards`);
  /** `at`: where the card's numbers begin among the layer's inputs. */
  const reader = (kind: Kind, packed: readonly PackedLayer[], at = 0): Reader => {
    const layers = packed.map(turn);
    const [mean, spread, keep] = k.scale[kind].map(unpack);
    const [first] = layers;
    const [lo, hi] = [mean.map((m, j) => m - 5 * spread[j]), mean.map((m, j) => m + 5 * spread[j])];
    for (let j = 0; j < mean.length; j++) for (let i = 0, q = (at + j) * first.n; i < first.n; i++, q++) { first.w[q] *= keep[j] / spread[j]; first.b[i] -= first.w[q] * mean[j]; }
    return { layers, lo, hi, from: at };
  };
  /** Adds a card to what the first layer gives. */
  const read = (out: Float32Array, r: Reader, x: Float32Array): void => {
    const l = r.layers[0];
    for (let j = 0; j < x.length; j++) { const v = x[j] < r.lo[j] ? r.lo[j] : x[j] > r.hi[j] ? r.hi[j] : x[j]; if (v !== 0) add(out, l, r.from + j, v); }
  };

  return k.members.map((m) => {
    const small = (kind: Exclude<Kind, 'battle'>): ((x: Float32Array) => Float32Array) => {
      const r = reader(kind, m[kind]);
      const rest = r.layers.slice(1);
      const known = new WeakMap<Float32Array, Float32Array>();
      return (x) => {
        let v = known.get(x);
        if (!v) { v = Float32Array.from(r.layers[0].b); read(v, r, x); v = through(rest, relu(v), true); known.set(x, v); }
        return v;
      };
    };
    const nets = { weapon: small('weapon'), friend: small('friend'), foe: small('foe'), claim: small('claim'), goal: small('goal'), area: small('area') };
    const width = (kind: keyof typeof nets): number => m[kind].at(-1)!.n;
    const unit = reader('unit', m.unit);
    const units = m.unit.at(-1)!.n;
    const inHead = 4 * units + 2 * width('goal') + width('area');
    const head = reader('battle', m.head, inHead);
    const unitRest = unit.layers.slice(1);
    const headRest = head.layers.slice(1);

    /** Adds a pile of read cards to a layer: their sum divided by the usual number, and if asked the strongest of each. */
    const pile = (out: Float32Array, l: Layer, from: number, cards: readonly Float32Array[], net: (x: Float32Array) => Float32Array, n: number, usual: number, strongest: boolean): number => {
      const sum = new Float32Array(n);
      const top = strongest ? new Float32Array(n) : sum;
      for (const c of cards) { const v = net(c); for (let i = 0; i < n; i++) { sum[i] += v[i]; if (strongest && v[i] > top[i]) top[i] = v[i]; } }
      for (let i = 0; i < n; i++) if (sum[i] !== 0) add(out, l, from + i, sum[i] / usual);
      if (strongest) for (let i = 0; i < n; i++) if (top[i] !== 0) add(out, l, from + n + i, top[i]);
      return from + (strongest ? 2 * n : n);
    };
    const own = k.names.unit.length;
    const readings = new WeakMap<SideCards, [Float32Array, Float32Array]>();
    /** All units of a side: added up, and the strongest of each. */
    const army = (s: SideCards): [Float32Array, Float32Array] => {
      const old = readings.get(s);
      if (old) return old;
      const [sum, top] = [new Float32Array(units), new Float32Array(units)];
      for (const u of s.units) {
        const l = unit.layers[0];
        const first = Float32Array.from(l.b);
        read(first, unit, u.card);
        let at = pile(first, l, own, u.weapons, nets.weapon, width('weapon'), 2, false);
        at = pile(first, l, at, u.friends, nets.friend, width('friend'), 6, false);
        at = pile(first, l, at, u.foes, nets.foe, width('foe'), 6, true);
        pile(first, l, at, u.claims, nets.claim, width('claim'), 4, true);
        const v = through(unitRest, relu(first), true);
        for (let i = 0; i < units; i++) { sum[i] += v[i] / 6; if (v[i] > top[i]) top[i] = v[i]; }
      }
      const got: [Float32Array, Float32Array] = [sum, top];
      readings.set(s, got);
      return got;
    };
    return {
      side(mine, theirs) {
        const l = head.layers[0];
        const first = Float32Array.from(l.b);
        let at = 0;
        for (const v of [...army(mine), ...army(theirs)]) { for (let i = 0; i < units; i++) if (v[i] !== 0) add(first, l, at + i, v[i]); at += units; }
        at = pile(first, l, at, mine.goals, nets.goal, width('goal'), 4, true);
        pile(first, l, at, mine.areas, nets.area, width('area'), 6, false);
        read(first, head, mine.battle);
        return through(headRest, relu(first), false)[0];
      },
    };
  });
}
