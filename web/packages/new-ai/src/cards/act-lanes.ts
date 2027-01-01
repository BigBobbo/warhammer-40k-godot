// The networks of models/general-action.ts side by side, four at a time, in the memory and with the sums of lanes.ts: the answers of the plain
// networks there up to rounding, several times faster. Where the browser can't do this (null), the plain ones do the work.
import { theFloor } from './lanes.ts';
import { unpack } from './net.ts';
import type { Kind, SideCards, UnitCard } from './build.ts';
import type { PackedLayer } from './net.ts';
import type { ActCards, GeneralActionWeights } from '../models/general-action.ts';

type Scale = readonly [string, string, string];
/** The layers of one net of every member: by input, then by output, then by network. `raw`: where the numbers begin that are brought to size inside the first layer. */
interface Laid { readonly raw: number; readonly lo: number; readonly hi: number; readonly layers: readonly { readonly ins: number; readonly n: number; readonly w: number; readonly b: number; readonly row: number; readonly out: number }[] }

export function createActCrowd(k: GeneralActionWeights): ((mine: SideCards, theirs: SideCards) => (c: ActCards) => number) | null {
  const g = theFloor();
  if (!g) return null;
  const { sums } = g;
  const { members } = k;
  const L = (members.length + 3) & ~3;
  const lane = L * 4;
  const put = (v: Float32Array): number => { const at = g.take(v.length); g.f.set(v, at / 4); return at; };
  const copy = (to: number, from: number, len: number): void => { g.f.copyWithin(to / 4, from / 4, (from + len) / 4); };
  const clear = (at: number, len: number): void => { g.f.fill(0, at / 4, (at + len) / 4); };
  const lay = (name: Exclude<Kind, 'battle'> | 'position' | 'target' | 'head', scale: Scale, raw: number): Laid => {
    const [mean, spread, keep] = scale.map(unpack) as [Float32Array, Float32Array, Float32Array];
    const layers = members[0]![name].map((_l, i) => {
      const { n } = members[0]![name][i]!;
      const ins = unpack(members[0]![name][i]!.w).length / n;
      const [w, b] = [new Float32Array(ins * n * L), new Float32Array(n * L)];
      members.forEach((m, q) => {
        const l: PackedLayer = m[name][i]!;
        const [lw, lb] = [unpack(l.w), unpack(l.b)];
        for (let o = 0; o < n; o++) {
          b[o * L + q] = lb[o]!;
          for (let j = 0; j < ins; j++) {
            const at = (j * n + o) * L + q;
            w[at] = lw[o * ins + j]!;
            const z = i === 0 ? j - raw : -1;
            if (z >= 0 && z < mean.length) { w[at]! *= keep[z]! / spread[z]!; b[o * L + q]! -= w[at]! * mean[z]!; }
          }
        }
      });
      return { ins, n, w: put(w), b: put(b), row: n * lane, out: g.take(n * L) };
    });
    return { raw, lo: put(mean.map((m, j) => m - 5 * spread[j]!)), hi: put(mean.map((m, j) => m + 5 * spread[j]!)), layers };
  };
  const X = g.take(1024);
  /** Numbers other nets have given, `n` for each network, into the first layer from input `at` on. */
  const pass = (l: Laid, at: number, from: number, n: number): void => { const f = l.layers[0]!; sums.pass(from, n, f.w + at * f.row, f.row, lane, f.out); };
  /** The numbers of a card into the first layer. */
  const read = (l: Laid, x: Float32Array): void => { const f = l.layers[0]!; g.f.set(x, X / 4); sums.read(X, x.length, l.lo, l.hi, f.w + l.raw * f.row, f.row, f.out); };
  const begin = (l: Laid): void => { const f = l.layers[0]!; copy(f.out, f.b, f.row); };
  /** The rest of the net; where its answer is. `last`: negative answers count as 0 as well. */
  const finish = (l: Laid, last = true): number => {
    l.layers.forEach((f, i) => {
      if (i > 0) { const was = l.layers[i - 1]!; copy(f.out, f.b, f.row); sums.pass(was.out, was.n, f.w, f.row, lane, f.out); }
      if (last || i < l.layers.length - 1) sums.relu(f.out, f.row);
    });
    return l.layers.at(-1)!.out;
  };
  const width = (l: Laid): number => l.layers.at(-1)!.n;

  const small = { weapon: lay('weapon', k.scale.weapon, 0), friend: lay('friend', k.scale.friend, 0), foe: lay('foe', k.scale.foe, 0), claim: lay('claim', k.scale.claim, 0), goal: lay('goal', k.scale.goal, 0), area: lay('area', k.scale.area, 0) };
  const card = (l: Laid, x: Float32Array): number => { begin(l); read(l, x); return finish(l); };
  const own = k.names.unit.length;
  const unit = lay('unit', k.scale.unit, 0);
  const n = width(unit);
  const places = 2 * width(small.goal) + width(small.area);
  const position = lay('position', k.scale.battle, 4 * n + places);
  const target = lay('target', k.targetScale, 3 * n + 2 * width(small.foe) + 2 * width(small.friend) + width(small.goal) + width(small.claim) + width(small.area));
  const [spot, wide] = [width(position), width(target)];
  const head = lay('head', k.actScale, spot + 3 * n + 2 * wide);
  const row = n * lane;
  const [piles, table, before, after, diff, seen] = [g.take((unit.layers[0]!.ins - own) * L), g.take((4 * n + places) * L), g.take(n * L), g.take(n * L), g.take(n * L), g.take(2 * wide * L)];

  /** Cards on a pile at `to`: their sum divided by the usual number, and if asked the strongest of each. Where the next may go. */
  const pile = (l: Laid, cards: readonly Float32Array[], to: number, usual: number, strongest: boolean): number => {
    const len = width(l) * lane;
    clear(to, len * (strongest ? 2 : 1));
    for (const c of cards) sums.pile(card(l, c), to, strongest ? to + len : 0, len);
    sums.share(to, len, usual);
    return to + len * (strongest ? 2 : 1);
  };
  const known = new WeakMap<UnitCard, Float32Array>();
  /** Leaves a unit at `to`; nothing there is zeros. */
  const readUnit = (u: UnitCard | null, to: number): void => {
    if (!u) { clear(to, row); return; }
    const had = known.get(u);
    if (had) { g.f.set(had, to / 4); return; }
    let at = pile(small.weapon, u.weapons, piles, 2, false);
    at = pile(small.friend, u.friends, at, 6, false);
    at = pile(small.foe, u.foes, at, 6, true);
    pile(small.claim, u.claims, at, 4, true);
    begin(unit); read(unit, u.card); pass(unit, own, piles, unit.layers[0]!.ins - own);
    copy(to, finish(unit), row);
    known.set(u, g.f.slice(to / 4, (to + row) / 4));
  };
  /** A unit before, after, and what changed. */
  const both = (l: Laid, at: number, a: UnitCard | null, b: UnitCard | null): void => {
    if (!a && !b) return;
    readUnit(a, before); readUnit(b, after); sums.less(after, before, diff, row);
    pass(l, at, before, n); pass(l, at + n, after, n); pass(l, at + 2 * n, diff, n);
  };
  const army = (s: SideCards, to: number): void => { clear(to, 2 * row); for (const u of s.units) { readUnit(u, after); sums.pile(after, to, to + row, row); } sums.share(to, row, 6); };

  return (mine, theirs) => {
    army(mine, table); army(theirs, table + 2 * row);
    pile(small.area, mine.areas, pile(small.goal, mine.goals, table + 4 * row, 4, true), 6, false);
    begin(position); pass(position, 0, table, 4 * n + places); read(position, mine.battle);
    const first = finish(position);
    // what the head makes of the position, before any move
    const h = head.layers[0]!;
    begin(head); pass(head, 0, first, spot);
    const start = g.f.slice(h.out / 4, (h.out + h.row) / 4);
    return (c) => {
      // the targets, whatever their number and order: added up, and the strongest of each
      const len = wide * lane;
      clear(seen, 2 * len);
      for (const t of c.targets) {
        begin(target);
        both(target, 0, t.before, t.after);
        let at = 3 * n;
        for (const [l, x] of [[small.foe, t.foe[0]], [small.foe, t.foe[1]], [small.friend, t.friend[0]], [small.friend, t.friend[1]], [small.goal, t.goal], [small.claim, t.claim], [small.area, t.area]] as const) { if (x) pass(target, at, card(l, x), width(l)); at += width(l); }
        read(target, t.numbers);
        sums.pile(finish(target), seen, seen + len, len);
      }
      g.f.set(start, h.out / 4);
      both(head, spot, c.before, c.after);
      if (c.targets.length > 0) pass(head, spot + 3 * n, seen, 2 * wide);
      read(head, c.act);
      const out = finish(head, false) / 4;
      let total = 0;
      for (let m = 0; m < members.length; m++) total += g.f[out + m]!;
      return total / members.length;
    };
  };
}
