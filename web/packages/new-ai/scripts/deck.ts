// Files of cards (src/cards) for the trainers in training/. Layout: length of the header (uint32), the header (JSON: names of the
// numbers, the games, and name, type and shape of every array), then the arrays one after the other.
import { execFileSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, writeSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { NAMES } from '../src/cards/build.ts';
import type { Cards, Kind, UnitCard } from '../src/cards/build.ts';
import type { Dict } from '../src/position.ts';

/** A growing list of numbers. */
export class Pile<T extends Float32Array | Int32Array | Int8Array = Float32Array | Int32Array | Int8Array> {
  private data: T;
  n = 0;
  private readonly make: (n: number) => T;
  constructor(make: (n: number) => T) { this.make = make; this.data = make(1 << 16); }
  add(x: ArrayLike<number>, scale = 1, least = -Infinity, most = Infinity): void {
    if (this.n + x.length > this.data.length) { const d = this.make(Math.max(this.data.length * 2, this.n + x.length)); d.set(this.data as never); this.data = d; }
    for (let i = 0; i < x.length; i++) this.data[this.n + i] = scale === 1 ? x[i] : Math.max(least, Math.min(most, Math.round(x[i] * scale)));
    this.n += x.length;
  }
  bytes(): Buffer { return Buffer.from(this.data.buffer, 0, this.n * this.data.BYTES_PER_ELEMENT); }
}
export const f32 = (): Pile<Float32Array> => new Pile((n) => new Float32Array(n));
export const i32 = (): Pile<Int32Array> => new Pile((n) => new Int32Array(n));
export const i8 = (): Pile<Int8Array> => new Pile((n) => new Int8Array(n));
/** Pairs are nine tenths of it: a byte per number, fiftieths, up to 2.54. */
export const FINE = 50;
const SMALL = new Set<string>(['friend', 'foe', 'claim']);

export interface Column { readonly name: string; readonly type: 'i1' | 'i4' | 'f4'; readonly cols: number; readonly pile: Pile<never> | Pile<Float32Array> | Pile<Int32Array> | Pile<Int8Array> }

export class Deck {
  readonly games: Dict[] = [];
  moments = 0;
  private readonly rows = { weapon: f32(), unit: f32(), friend: i8(), foe: i8(), claim: i8(), goal: f32(), area: f32(), battle: f32() } satisfies Record<Kind, unknown>;
  /** For every unit: moment, seat, loadout, and how many friend, foe and claim rows are its. For every loadout: how many weapons. */
  private readonly unitOf = i32();
  private readonly loadouts = i32();
  /** For every moment: what the caller says (game, round, phase, turn, points of seats 1 and 2), number of objectives and of areas. */
  private readonly momentOf = i32();
  /** Units that stand in no position of the file, only in a thought: loadout, and how many friend, foe and claim rows are its. */
  private readonly thought = { unit: f32(), friend: i8(), foe: i8(), claim: i8() };
  private readonly looseOf = i32();
  private readonly known = new Map<object, number>();

  private put(to: Pile<Float32Array> | Pile<Int8Array>, kind: string, x: Float32Array): void { if (SMALL.has(kind)) to.add(x, FINE, -127, 127); else to.add(x); }
  private loadout(u: UnitCard): number {
    let l = this.known.get(u.body.core);
    if (l === undefined) { this.known.set(u.body.core, (l = this.known.size)); this.loadouts.add([u.weapons.length]); for (const w of u.weapons) this.put(this.rows.weapon, 'weapon', w); }
    return l;
  }
  private pairs(to: { unit: Pile<Float32Array>; friend: Pile<Int8Array>; foe: Pile<Int8Array>; claim: Pile<Int8Array> }, u: UnitCard): number[] {
    this.put(to.unit, 'unit', u.card);
    for (const x of u.friends) this.put(to.friend, 'friend', x);
    for (const x of u.foes) this.put(to.foe, 'foe', x);
    for (const x of u.claims) this.put(to.claim, 'claim', x);
    return [u.friends.length, u.foes.length, u.claims.length];
  }

  /** Writes down a whole position; returns the row of its first unit (seat 1's units, then seat 2's). */
  position(cards: Cards, what: readonly [number, number, number, number, number, number]): number {
    const first = this.unitOf.n / 6;
    for (const s of [1, 2] as const) {
      for (const u of cards[s].units) { const l = this.loadout(u); this.unitOf.add([this.moments, s - 1, l, ...this.pairs(this.rows, u)]); }
      for (const x of cards[s].goals) this.put(this.rows.goal, 'goal', x);
      for (const x of cards[s].areas) this.put(this.rows.area, 'area', x);
      this.put(this.rows.battle, 'battle', cards[s].battle);
    }
    this.momentOf.add([...what, cards[1].goals.length, cards[1].areas.length]);
    this.moments++;
    return first;
  }

  /** Writes down one unit as it would stand; returns its row. */
  loose(u: UnitCard): number {
    const l = this.loadout(u);
    this.looseOf.add([l, ...this.pairs(this.thought, u)]);
    return this.looseOf.n / 4 - 1;
  }

  write(out: string, more: Dict = {}, columns: readonly Column[] = []): void {
    const wide = (k: Kind): number => Math.max(1, NAMES[k].length);
    const type = (k: string): 'i1' | 'f4' => (SMALL.has(k) ? 'i1' : 'f4');
    const arrays: Column[] = [
      ...(Object.keys(this.rows) as Kind[]).map((k): Column => ({ name: k, type: type(k), cols: wide(k), pile: this.rows[k] })),
      { name: 'unitOf', type: 'i4', cols: 6, pile: this.unitOf }, { name: 'loadouts', type: 'i4', cols: 1, pile: this.loadouts }, { name: 'momentOf', type: 'i4', cols: 8, pile: this.momentOf },
      ...(this.looseOf.n > 0 ? [...(Object.keys(this.thought) as (keyof typeof this.thought)[]).map((k): Column => ({ name: `${k}2`, type: type(k), cols: wide(k), pile: this.thought[k] })), { name: 'looseOf', type: 'i4', cols: 4, pile: this.looseOf } as Column] : []),
      ...columns,
    ];
    for (const a of arrays) if (a.pile.n % a.cols !== 0) throw new Error(`${a.name}: cards of different lengths`);
    let head = JSON.stringify({ names: NAMES, fine: FINE, games: this.games, ...more, arrays: arrays.map((a) => ({ name: a.name, type: a.type, shape: [a.pile.n / a.cols, a.cols] })) });
    head += ' '.repeat((4 - ((Buffer.byteLength(head) + 4) % 4)) % 4);
    const file = openSync(out, 'w');
    const size = Buffer.alloc(4);
    size.writeUInt32LE(Buffer.byteLength(head));
    writeSync(file, size);
    const all = Buffer.from(head);
    const put = (b: Buffer): void => { for (let i = 0; i < b.length;) i += writeSync(file, b, i, Math.min(1 << 28, b.length - i)); };
    put(all);
    for (const a of arrays) { const b = a.pile.bytes(); put(b); const over = b.length % 4; if (over) put(Buffer.alloc(4 - over)); }
    closeSync(file);
  }
}

/** One game a line, from packed files (.xz) or single ones (.gz). */
export function* linesOf(files: readonly string[], part = 0, parts = 1): Generator<string> {
  let i = 0;
  for (const f of files) {
    const text = f.endsWith('.xz') ? execFileSync('xz', ['-dc', f], { maxBuffer: 1 << 30 }).toString() : `${gunzipSync(readFileSync(f)).toString()}\n`;
    for (const l of text.split('\n')) if (l !== '' && i++ % parts === part) yield l;
  }
}
