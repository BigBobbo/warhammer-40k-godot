// Several networks of the same shape read one position and its moves side by side: every number is kept once for each network, next to
// each other, and worked out four at a time (lanes.wat). The answers are those of net.ts up to rounding, several times faster.
// Where the browser can't do this, net.ts does the work.
import { LANES } from './lanes-bytes.ts';
import { unpack } from './net.ts';
import type { CardNets, CardScales, PackedLayer } from './net.ts';
import type { Kind, SideCards, UnitCard } from './build.ts';

interface Sums {
  read(x: number, n: number, lo: number, hi: number, w: number, row: number, out: number): void;
  pass(h: number, n: number, w: number, row: number, lanes: number, out: number): void;
  relu(p: number, len: number): void;
  pile(v: number, sum: number, top: number, len: number): void;
  share(p: number, len: number, by: number): void;
  less(a: number, b: number, out: number, len: number): void;
}
interface Floor { readonly sums: Sums; f: Float32Array; take(numbers: number): number }

let floor: Floor | null | undefined;
/** The memory the sums work in. Weights are put there once and stay; everything else only passes through. */
export function theFloor(): Floor | null {
  if (floor !== undefined) return floor;
  try {
    const raw = atob(LANES);
    const memory = new WebAssembly.Memory({ initial: 64 });
    const made = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(raw, (c) => c.charCodeAt(0))), { e: { m: memory } });
    let used = 16;
    const it: Floor = {
      sums: made.exports as unknown as Sums, f: new Float32Array(memory.buffer),
      take(numbers) {
        const at = used;
        used += (numbers * 4 + 15) & ~15;
        if (used > memory.buffer.byteLength) { memory.grow(Math.ceil((used - memory.buffer.byteLength) / 65536) + 16); it.f = new Float32Array(memory.buffer); }
        return at;
      },
    };
    floor = it;
  } catch { floor = null; }
  return floor;
}

/** A layer of all networks: by input, then by output, then by network. */
interface Laid { readonly ins: number; readonly n: number; readonly w: number; readonly b: number; readonly row: number }
interface Scaled { readonly at: number; readonly mean: Float32Array; readonly spread: Float32Array; readonly keep: Float32Array; readonly lo: number; readonly hi: number }

export interface Crowd {
  /** The score of a position's own part, per unit that may move; the numbers belong to the caller. */
  start(mine: SideCards, theirs: SideCards, before: UnitCard): Float32Array;
  /** The answers of all networks together (their average, without what a judge says). */
  score(start: Float32Array, unit: UnitCard, move: Float32Array): number;
}

export function createCrowd(k: CardScales & { readonly moveScale: readonly [string, string, string] }, members: readonly (CardNets & { readonly position: readonly PackedLayer[]; readonly head: readonly PackedLayer[] })[]): Crowd | null {
  const g = theFloor();
  if (!g) return null;
  const { sums } = g;
  const M = members.length;
  const L = (M + 3) & ~3;
  const lane = L * 4;
  const put = (v: Float32Array): number => { const at = g.take(v.length); g.f.set(v, at / 4); return at; };
  const scaled = (s: readonly [string, string, string], at: number): Scaled => {
    const [mean, spread, keep] = s.map(unpack);
    return { at, mean, spread, keep, lo: put(mean.map((m, j) => m - 5 * spread[j])), hi: put(mean.map((m, j) => m + 5 * spread[j])) };
  };
  /** `outs`: how many of its answers are wanted. */
  const lay = (layers: readonly PackedLayer[], s: Scaled | null, outs = layers[0].n): Laid => {
    const { n } = layers[0];
    const ins = unpack(layers[0].w).length / n;
    const [w, b] = [new Float32Array(ins * outs * L), new Float32Array(outs * L)];
    layers.forEach((l, m) => {
      const [lw, lb] = [unpack(l.w), unpack(l.b)];
      for (let i = 0; i < outs; i++) {
        b[i * L + m] = lb[i];
        for (let j = 0; j < ins; j++) {
          const q = (j * outs + i) * L + m;
          w[q] = lw[i * ins + j];
          const z = s ? j - s.at : -1;
          if (s && z >= 0 && z < s.mean.length) { w[q] *= s.keep[z] / s.spread[z]; b[i * L + m] -= w[q] * s.mean[z]; }
        }
      }
    });
    return { ins, n: outs, w: put(w), b: put(b), row: outs * lane };
  };
  const copy = (to: number, from: number, len: number): void => { g.f.copyWithin(to / 4, from / 4, (from + len) / 4); };
  const clear = (at: number, len: number): void => { g.f.fill(0, at / 4, (at + len) / 4); };

  const X = g.take(1024); // the numbers of one card
  /** A net that reads a small card: its answer is left at `out`. */
  const small = (kind: Exclude<Kind, 'battle' | 'unit'>, lasts: boolean): { width: number; len: number; out: number; read: (x: Float32Array) => void } => {
    const s = scaled(k.scale[kind], 0);
    const [one, two] = [lay(members.map((m) => m[kind][0]), s), lay(members.map((m) => m[kind][1]), null)];
    if (members.some((m) => m[kind].length !== 2)) throw new Error('only nets of two layers');
    const [h, out] = [g.take(one.n * L), g.take(two.n * L)];
    const tag = Symbol(kind);
    const len = two.row;
    return {
      width: two.n, len, out,
      read(x) {
        const card = x as Float32Array & Record<symbol, Float32Array | undefined>;
        const had = lasts ? card[tag] : undefined;
        if (had) { g.f.set(had, out / 4); return; }
        g.f.set(x, X / 4);
        copy(h, one.b, one.row); sums.read(X, x.length, s.lo, s.hi, one.w, one.row, h); sums.relu(h, one.row);
        copy(out, two.b, len); sums.pass(h, one.n, two.w, len, lane, out); sums.relu(out, len);
        if (lasts) card[tag] = g.f.slice(out / 4, (out + len) / 4);
      },
    };
  };
  const nets = { weapon: small('weapon', true), friend: small('friend', false), foe: small('foe', false), claim: small('claim', false), goal: small('goal', false), area: small('area', false) };
  type Net = (typeof nets)['weapon'];

  /** Reads cards onto a pile at `to`: their sum divided by the usual number, and if asked the strongest of each. Where the next may go. */
  const pile = (net: Net, cards: readonly Float32Array[], to: number, usual: number, strongest: boolean): number => {
    clear(to, net.len * (strongest ? 2 : 1));
    for (const c of cards) { net.read(c); sums.pile(net.out, to, strongest ? to + net.len : 0, net.len); }
    sums.share(to, net.len, usual);
    return to + net.len * (strongest ? 2 : 1);
  };

  const own = k.names.unit.length;
  const us = scaled(k.scale.unit, 0);
  const [u1, u2] = [lay(members.map((m) => m.unit[0]), us), lay(members.map((m) => m.unit[1]), null)];
  const [piles, uh, unitOut] = [g.take((u1.ins - own) * L), g.take(u1.n * L), g.take(u2.n * L)];
  /** Leaves the unit at `unitOut`. */
  const readUnit = (u: UnitCard): void => {
    let at = pile(nets.weapon, u.weapons, piles, 2, false);
    at = pile(nets.friend, u.friends, at, 6, false);
    at = pile(nets.foe, u.foes, at, 6, true);
    pile(nets.claim, u.claims, at, 4, true);
    g.f.set(u.card, X / 4);
    copy(uh, u1.b, u1.row);
    sums.read(X, own, us.lo, us.hi, u1.w, u1.row, uh);
    sums.pass(piles, u1.ins - own, u1.w + own * u1.row, u1.row, lane, uh);
    sums.relu(uh, u1.row);
    copy(unitOut, u2.b, u2.row); sums.pass(uh, u1.n, u2.w, u2.row, lane, unitOut); sums.relu(unitOut, u2.row);
  };

  const places = 2 * nets.goal.width + nets.area.width;
  const bs = scaled(k.scale.battle, 4 * u2.n + places);
  const [p1, p2] = [lay(members.map((m) => m.position[0]), bs), lay(members.map((m) => m.position[1]), null)];
  const ms = scaled(k.moveScale, p2.n + 3 * u2.n);
  const [h1, h2] = [lay(members.map((m) => m.head[0]), ms), lay(members.map((m) => m.head[1]), null, 1)];
  const [table, ph, pos, first, was, diff, answer] = [g.take((4 * u2.n + places) * L), g.take(p1.n * L), g.take(p2.n * L), g.take(h1.n * L), g.take(u2.n * L), g.take(u2.n * L), g.take(L)];
  const sides = new WeakMap<SideCards, Float32Array>();
  /** All units of a side: added up, and the strongest of each, at `to`. */
  const army = (s: SideCards, to: number): void => {
    const len = 2 * u2.row;
    const had = sides.get(s);
    if (had) { g.f.set(had, to / 4); return; }
    clear(to, len);
    const sum = new Float32Array(2 * u2.n * L);
    // added up the way net.ts does: each unit divided first
    for (const u of s.units) { readUnit(u); sums.pile(unitOut, to, to + u2.row, u2.row); }
    sums.share(to, u2.row, 6);
    sum.set(g.f.subarray(to / 4, (to + len) / 4));
    sides.set(s, sum);
  };
  return {
    start(mine, theirs, before) {
      army(mine, table); army(theirs, table + 2 * u2.row);
      const at = pile(nets.goal, mine.goals, table + 4 * u2.row, 4, true);
      pile(nets.area, mine.areas, at, 6, false);
      copy(ph, p1.b, p1.row);
      sums.pass(table, 4 * u2.n + places, p1.w, p1.row, lane, ph);
      g.f.set(mine.battle, X / 4);
      sums.read(X, mine.battle.length, bs.lo, bs.hi, p1.w + bs.at * p1.row, p1.row, ph);
      sums.relu(ph, p1.row);
      copy(pos, p2.b, p2.row); sums.pass(ph, p1.n, p2.w, p2.row, lane, pos); sums.relu(pos, p2.row);
      readUnit(before);
      copy(first, h1.b, h1.row);
      sums.pass(pos, p2.n, h1.w, h1.row, lane, first);
      sums.pass(unitOut, u2.n, h1.w + p2.n * h1.row, h1.row, lane, first);
      const out = new Float32Array((h1.n + u2.n) * L);
      out.set(g.f.subarray(first / 4, (first + h1.row) / 4));
      out.set(g.f.subarray(unitOut / 4, (unitOut + u2.row) / 4), h1.n * L);
      return out;
    },
    score(start, unit, move) {
      readUnit(unit);
      g.f.set(start.subarray(0, h1.n * L), first / 4);
      g.f.set(start.subarray(h1.n * L), was / 4);
      sums.pass(unitOut, u2.n, h1.w + (p2.n + u2.n) * h1.row, h1.row, lane, first);
      sums.less(unitOut, was, diff, u2.row);
      sums.pass(diff, u2.n, h1.w + (p2.n + 2 * u2.n) * h1.row, h1.row, lane, first);
      g.f.set(move, X / 4);
      sums.read(X, move.length, ms.lo, ms.hi, h1.w + ms.at * h1.row, h1.row, first);
      sums.relu(first, h1.row);
      copy(answer, h2.b, h2.row); sums.pass(first, h1.n, h2.w, h2.row, lane, answer);
      let total = 0;
      for (let m = 0; m < M; m++) total += g.f[answer / 4 + m];
      return total / M;
    },
  };
}
