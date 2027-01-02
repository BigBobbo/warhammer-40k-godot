// Several networks of the same shape read one position and its moves side by side: every number is kept once for each network, next to
// each other, and worked out four at a time (lanes.wat). A crowd (movement, set-up) gives the answers of net.ts up to rounding, several
// times faster; a panel (the general judge) gives them to the last digit. Where the browser can't do this, net.ts does the work.
import { LANES } from './lanes-bytes.ts';
import { unpack } from './net.ts';
import type { CardNets, CardScales, CardWeights, PackedLayer } from './net.ts';
import type { Kind, SideCards, UnitCard } from './build.ts';

interface Sums {
  read(x: number, n: number, lo: number, hi: number, w: number, row: number, out: number): void;
  pass(h: number, n: number, w: number, row: number, lanes: number, out: number): void;
  relu(p: number, len: number): void;
  pile(v: number, sum: number, top: number, len: number): void;
  share(p: number, len: number, by: number): void;
  less(a: number, b: number, out: number, len: number): void;
  readExact(x: number, n: number, lo: number, hi: number, w: number, row: number, out: number): void;
  passExact(h: number, was: number, n: number, w: number, row: number, lanes: number, out: number): void;
  dot(w: number, v: number, n: number): number;
  rows(w: number, b: number, v: number, n: number, out: number, rows: number): void;
  strongest(v: number, top: number, len: number): void;
  addShare(v: number, out: number, len: number, by: number): void;
  deal(x: number, n: number, lo: number, hi: number, lanes: number, out: number): void;
  differ(a: number, b: number, len: number, lanes: number, out: number): void;
}
export interface Floor { readonly sums: Sums; f: Float32Array; take(numbers: number): number }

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

/** Where the answers about cards that will be read again are left. When it is full the oldest make room: then the card is read once more. */
interface Shelf { /** The ticket of the next free place. */ next(bytes: number): number; /** Where what belongs to the ticket is, 0: gone. */ find(ticket: number | undefined): number }
const SHELF = 8 << 20;
let shelf: Shelf | null = null;
function theShelf(g: Floor): Shelf {
  if (shelf) return shelf;
  const at = g.take(SHELF / 4);
  let used = 0;
  shelf = {
    next(bytes) {
      if ((used % SHELF) + bytes > SHELF) used += SHELF - (used % SHELF);
      const ticket = used;
      used += bytes;
      return ticket;
    },
    find: (ticket) => (ticket === undefined || used > ticket + SHELF ? 0 : at + (ticket % SHELF)),
  };
  return shelf;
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

/** A net that reads a small card, and says where it left its answer: `len` bytes, `width` numbers for every network. */
interface Net { readonly width: number; readonly len: number; readonly read: (x: Float32Array) => number }
/** Lays the networks that read cards out on the floor: what a crowd and a panel have in common. `exact`: to the last digit. */
function layOut(g: Floor, k: CardScales, members: readonly CardNets[], exact: boolean) {
  const { sums } = g;
  const L = (members.length + 3) & ~3;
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
  const shelf = theShelf(g);
  /** `lasts`: the same card will be read again. */
  const small = (kind: Exclude<Kind, 'battle' | 'unit'>, lasts: boolean): Net => {
    const s = scaled(k.scale[kind], 0);
    const [one, two] = [lay(members.map((m) => m[kind][0]), s), lay(members.map((m) => m[kind][1]), null)];
    if (members.some((m) => m[kind].length !== 2)) throw new Error('only nets of two layers');
    const [h, out] = [g.take(one.n * L), g.take(two.n * L)];
    const none = g.take(one.n * L); // stays zero
    const tag = Symbol(kind);
    const len = two.row;
    return {
      width: two.n, len,
      read(x) {
        const card = x as Float32Array & Record<symbol, number | undefined>;
        const had = lasts ? shelf.find(card[tag]) : 0;
        if (had > 0) return had;
        let to = out;
        if (lasts) { card[tag] = shelf.next(len); to = shelf.find(card[tag]); }
        g.f.set(x, X / 4);
        copy(h, one.b, one.row); copy(to, two.b, len);
        if (exact) {
          sums.readExact(X, x.length, s.lo, s.hi, one.w, one.row, h); sums.relu(h, one.row);
          sums.passExact(h, none, one.n, two.w, len, lane, to); sums.relu(to, len);
        } else {
          sums.read(X, x.length, s.lo, s.hi, one.w, one.row, h); sums.relu(h, one.row);
          sums.pass(h, one.n, two.w, len, lane, to); sums.relu(to, len);
        }
        return to;
      },
    };
  };
  const nets = { weapon: small('weapon', true), friend: small('friend', exact), foe: small('foe', exact), claim: small('claim', false), goal: small('goal', false), area: small('area', false) };
  /** Reads cards onto a pile at `to`: their sum divided by the usual number, and if asked the strongest of each. Where the next may go. */
  const pile = (net: Net, cards: readonly Float32Array[], to: number, usual: number, strongest: boolean): number => {
    clear(to, net.len * (strongest ? 2 : 1));
    for (const c of cards) sums.pile(net.read(c), to, strongest ? to + net.len : 0, net.len);
    sums.share(to, net.len, usual);
    return to + net.len * (strongest ? 2 : 1);
  };
  return { L, lane, scaled, lay, copy, clear, X, nets, pile };
}

export function createCrowd(k: CardScales & { readonly moveScale: readonly [string, string, string] }, members: readonly (CardNets & { readonly position: readonly PackedLayer[]; readonly head: readonly PackedLayer[] })[]): Crowd | null {
  const g = theFloor();
  if (!g) return null;
  const { sums } = g;
  const M = members.length;
  const { L, lane, scaled, lay, copy, clear, X, nets, pile } = layOut(g, k, members, false);

  const own = k.names.unit.length;
  const us = scaled(k.scale.unit, 0);
  const [u1, u2] = [lay(members.map((m) => m.unit[0]), us), lay(members.map((m) => m.unit[1]), null)];
  const [piles, uh, unitOut] = [g.take((u1.ins - own) * L), g.take(u1.n * L), g.take(u2.n * L)];
  const piled = new WeakMap<readonly Float32Array[], Float32Array>();
  /** A pile that is kept with the list of cards: a unit is imagined at the same places again before every step of a turn. */
  const again = (net: Net, cards: readonly Float32Array[], to: number, usual: number, strongest: boolean): number => {
    const had = piled.get(cards);
    if (had) { g.f.set(had, to / 4); return to + had.length * 4; }
    const end = pile(net, cards, to, usual, strongest);
    piled.set(cards, g.f.slice(to / 4, end / 4));
    return end;
  };
  /** Leaves the unit at `unitOut`. */
  const readUnit = (u: UnitCard): void => {
    let at = pile(nets.weapon, u.weapons, piles, 2, false);
    at = again(nets.friend, u.friends, at, 6, false);
    at = again(nets.foe, u.foes, at, 6, true);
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

/** The general judge's networks, to the last digit what readCards (net.ts) gives: for every one of them the number for one side. */
export type Panel = (mine: SideCards, theirs: SideCards) => readonly number[];
/** What is put on the floor stays there for good: once for each set of weights, not once for every judge. */
const panels = new WeakMap<CardWeights, () => Panel>();
export function createPanel(k: CardWeights): Panel | null {
  const g = theFloor();
  if (!g || k.members.some((m) => m.unit.length !== 2 || m.head.length !== 2)) return null;
  let make = panels.get(k);
  if (!make) panels.set(k, (make = layPanel(g, k)));
  return make();
}
function layPanel(g: Floor, k: CardWeights): () => Panel {
  const { sums } = g;
  const { members } = k;
  const { L, lane, scaled, lay, copy, clear, X, nets, pile } = layOut(g, k, members, true);
  const own = k.names.unit.length;
  const us = scaled(k.scale.unit, 0);
  const [u1, u2] = [lay(members.map((m) => m.unit[0]), us), lay(members.map((m) => m.unit[1]), null)];
  const all = u1.ins * lane;
  /** Nothing but zeros, for what is not a difference. */
  const zero = g.take(Math.max(u1.ins, u1.n, 4 * u2.n + 2 * nets.goal.width + nets.area.width, members[0].head[0].n) * L);
  const [x, ref, first, unitOut, counts] = [g.take(u1.ins * L), g.take(u1.ins * L), g.take(u1.n * L), g.take(u2.n * L), g.take(L)];
  /** Where a unit's old numbers are brought back to. */
  const [oldX, none] = [g.take(u1.ins * L), new Float32Array(Math.max(u1.ins, u1.n) * L)];
  /** A unit as it was read before: see net.ts. Each network has its own lane in it, and keeps its own time. */
  interface Known { readonly x: Float32Array; readonly first: Float32Array; readonly out: Float32Array }
  const finish = (): number => {
    sums.relu(first, u1.row);
    copy(unitOut, u2.b, u2.row); sums.passExact(first, zero, u1.n, u2.w, u2.row, lane, unitOut); sums.relu(unitOut, u2.row);
    return unitOut;
  };
  /** Where the unit's numbers are. `known`: the units this judge has read, by name. */
  const readUnit = (u: UnitCard, known: Map<string, Known>): number => {
    g.f.set(u.card, X / 4);
    sums.deal(X, own, us.lo, us.hi, lane, x);
    let at = pile(nets.weapon, u.weapons, x + own * lane, 2, false);
    at = pile(nets.friend, u.friends, at, 6, false);
    at = pile(nets.foe, u.foes, at, 6, true);
    pile(nets.claim, u.claims, at, 4, true);
    const old = known.get(u.body.id);
    /** The networks for which too much has changed. */
    let afresh = members.map((_m, m) => m);
    if (old) {
      g.f.set(old.x, oldX / 4);
      sums.differ(x, oldX, all, lane, counts);
      const n = new Int32Array(g.f.buffer, counts, members.length);
      if (n.every((c) => c === 0)) { g.f.set(old.out, unitOut / 4); return unitOut; }
      afresh = afresh.filter((m) => n[m] >= 40);
      if (afresh.length === 0) {
        g.f.set(old.first, first / 4);
        sums.passExact(x, oldX, u1.ins, u1.w, u1.row, lane, first);
        return finish();
      }
    }
    const now = old ?? { x: new Float32Array(u1.ins * L), first: new Float32Array(u1.n * L), out: new Float32Array(u2.n * L) };
    const { f } = g;
    f.set(old?.x ?? none.subarray(0, u1.ins * L), ref / 4); f.set(old?.first ?? none.subarray(0, u1.n * L), first / 4);
    for (const m of afresh) { for (let j = m; j < u1.ins * L; j += L) f[ref / 4 + j] = 0; for (let i = m; i < u1.n * L; i += L) f[first / 4 + i] = f[u1.b / 4 + i]; }
    sums.passExact(x, ref, u1.ins, u1.w, u1.row, lane, first);
    const keep = (to: Float32Array, from: number): void => { for (const m of afresh) for (let i = m; i < to.length; i += L) to[i] = f[from / 4 + i]; };
    keep(now.x, x); keep(now.first, first);
    finish();
    keep(now.out, unitOut);
    known.set(u.body.id, now);
    return unitOut;
  };

  const places = 2 * nets.goal.width + nets.area.width;
  const bs = scaled(k.scale.battle, 4 * u2.n + places);
  const [h1, h2] = [lay(members.map((m) => m.head[0]), bs), lay(members.map((m) => m.head[1]), null)];
  const [table, head, answer] = [g.take((4 * u2.n + places) * L), g.take(h1.n * L), g.take(h2.n * L)];
  const [round, lead] = ['battle.round', 'battle.lead'].map((n) => k.names.battle.indexOf(n));
  // one judge: what it has read is its own, the weights and the room to work in are everybody's
  return () => {
  const known = new Map<string, Known>();
  const sides = new WeakMap<SideCards, Float32Array>();
  /** All units of a side: added up, and the strongest of each, at `to`. */
  const army = (s: SideCards, to: number): void => {
    const len = 2 * u2.row;
    const had = sides.get(s);
    if (had) { g.f.set(had, to / 4); return; }
    clear(to, len);
    for (const u of s.units) { const v = readUnit(u, known); sums.addShare(v, to, u2.row, 6); sums.strongest(v, to + u2.row, u2.row); }
    sides.set(s, g.f.slice(to / 4, (to + len) / 4));
  };
  return (mine, theirs) => {
    army(mine, table); army(theirs, table + 2 * u2.row);
    const at = pile(nets.goal, mine.goals, table + 4 * u2.row, 4, true);
    pile(nets.area, mine.areas, at, 6, false);
    copy(head, h1.b, h1.row);
    sums.passExact(table, zero, 4 * u2.n + places, h1.w, h1.row, lane, head);
    g.f.set(mine.battle, X / 4);
    sums.readExact(X, mine.battle.length, bs.lo, bs.hi, h1.w + bs.at * h1.row, h1.row, head);
    sums.relu(head, h1.row);
    copy(answer, h2.b, h2.row); sums.passExact(head, zero, h1.n, h2.w, h2.row, lane, answer);
    return members.map((m, i) => g.f[answer / 4 + i] + m.points[Math.max(1, Math.min(5, Math.round(mine.battle[round] * 5))) - 1] * mine.battle[lead]);
  };
  };
}
