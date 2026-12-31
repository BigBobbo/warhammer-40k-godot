// Plays practice games again and writes down the cards (src/cards) of some moments of each, for training/general.py.
//   node scripts/deal.ts <out file> <moments per game> [--part=i/n] [--check=<weights>:<answers of general.py>] <games.jsonl.xz or p*.json.gz ...>
// The games only fit the engine they were played with; see scripts/practice.ts. Layout: length of the header (uint32), the header
// (JSON: names of the numbers, the games, and name, type and shape of every array), then the arrays one after the other.
import { execFileSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, writeSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cardsOf, NAMES } from '../src/cards/build.ts';
import type { Cards, Kind } from '../src/cards/build.ts';
import { tableOf } from '../src/facts/table.ts';
import { readWorld } from '../src/facts/world.ts';
import type { World } from '../src/facts/world.ts';
import { redact } from '../src/position.ts';
import type { Dict } from '../src/position.ts';
import { dice } from '../test/support/roster.ts';
import { readCards } from '../src/cards/net.ts';
import type { CardWeights } from '../src/cards/net.ts';
import { fromLine } from './practice.ts';
import { replay } from './selfplay.ts';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const [out = '', each = '36', ...files] = args;
const [part, parts] = (process.argv.find((a) => a.startsWith('--part='))?.slice(7) ?? '0/1').split('/').map(Number);

/** A growing list of numbers. */
class Pile<T extends Float32Array | Int32Array | Int8Array> {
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
const f32 = (): Pile<Float32Array> => new Pile((n) => new Float32Array(n));
const i32 = (): Pile<Int32Array> => new Pile((n) => new Int32Array(n));
const i8 = (): Pile<Int8Array> => new Pile((n) => new Int8Array(n));
/** Pairs are nine tenths of it: a byte per number, fiftieths, up to 2.54. */
const FINE = 50;

const rows = { weapon: f32(), unit: f32(), friend: i8(), foe: i8(), claim: i8(), goal: f32(), area: f32(), battle: f32() } satisfies Record<Kind, unknown>;
const small = new Set<Kind>(['friend', 'foe', 'claim']);
const put = (k: Kind, x: Float32Array): void => (small.has(k) ? rows[k].add(x, FINE, -127, 127) : rows[k].add(x));
/** For every unit: moment, seat, loadout, and how many friend, foe and claim rows are its. For every loadout: how many weapons. */
const unitOf = i32();
const loadouts = i32();
/** For every moment: game, round, phase, turn, points of seats 1 and 2, number of objectives and of areas. */
const momentOf = i32();
const games: Dict[] = [];
const known = new Map<object, number>();
let moment = 0;
const checked: Cards[] = [];

function* lines(): Generator<string> {
  let i = 0;
  for (const f of files) {
    const text = f.endsWith('.xz') ? execFileSync('xz', ['-dc', f], { maxBuffer: 1 << 30 }).toString() : `${gunzipSync(readFileSync(f)).toString()}\n`;
    for (const l of text.split('\n')) if (l !== '' && i++ % parts === part) yield l;
  }
}
for (const line of lines()) {
  let g;
  try { g = fromLine(line); } catch (e) { console.log((e as Error).message); continue; }
  if (!g.ended) continue;
  const r = dice(g.seed + 11);
  const picked = new Set([...g.moments].sort(() => r() - 0.5).slice(0, Number(each)).map((m) => m[0]));
  const m = new Map(g.moments.map((x) => [x[0], x]));
  let world: World | undefined;
  try {
    replay(g as never, (room, step) => {
      if (!picked.has(step)) return;
      const seen = redact(room.state, 1);
      world = readWorld(room.ctx, seen, tableOf(seen.board as Dict), world, true);
      const cards = cardsOf(world);
      if (moment < 300) checked.push(cards);
      for (const s of [1, 2] as const) {
        for (const u of cards[s].units) {
          let l = known.get(u.body.core);
          if (l === undefined) { known.set(u.body.core, (l = known.size)); loadouts.add([u.weapons.length]); for (const w of u.weapons) put('weapon', w); }
          put('unit', u.card);
          for (const x of u.friends) put('friend', x);
          for (const x of u.foes) put('foe', x);
          for (const x of u.claims) put('claim', x);
          unitOf.add([moment, s - 1, l, u.friends.length, u.foes.length, u.claims.length]);
        }
        for (const x of cards[s].goals) put('goal', x);
        for (const x of cards[s].areas) put('area', x);
        put('battle', cards[s].battle);
      }
      const x = m.get(step)!;
      momentOf.add([games.length, x[1], x[2], x[3], x[4], x[5], cards[1].goals.length, cards[1].areas.length]);
      moment++;
    });
  } catch (e) { console.log(`game ${g.seed} does not play again: ${String((e as Error).stack).slice(0, 300)}`); break; }
  games.push({ seed: g.seed, vp: g.vp, factions: g.factions, board: g.setup.board, noise: g.noise, turns: g.turns });
}
const wide = (k: Kind): number => Math.max(1, NAMES[k].length);
const arrays = [
  ...(Object.keys(rows) as Kind[]).map((k) => ({ name: k, type: small.has(k) ? 'i1' : 'f4', cols: wide(k), pile: rows[k] as Pile<Float32Array> })),
  { name: 'unitOf', type: 'i4', cols: 6, pile: unitOf }, { name: 'loadouts', type: 'i4', cols: 1, pile: loadouts }, { name: 'momentOf', type: 'i4', cols: 8, pile: momentOf },
];
for (const a of arrays) if (a.pile.n % a.cols !== 0) throw new Error(`${a.name}: cards of different lengths`);
let head = JSON.stringify({ names: NAMES, fine: FINE, games, arrays: arrays.map((a) => ({ name: a.name, type: a.type, shape: [a.pile.n / a.cols, a.cols] })) });
head += ' '.repeat((4 - ((Buffer.byteLength(head) + 4) % 4)) % 4);
const file = openSync(out, 'w');
const size = Buffer.alloc(4);
size.writeUInt32LE(Buffer.byteLength(head));
writeSync(file, size); writeSync(file, head);
for (const a of arrays) { const b = a.pile.bytes(); for (let i = 0; i < b.length; i += 1 << 28) writeSync(file, b, i, Math.min(1 << 28, b.length - i)); const over = b.length % 4; if (over) writeSync(file, Buffer.alloc(4 - over)); }
closeSync(file);
console.log(`${games.length} games, ${moment} moments`);
const check = process.argv.find((a) => a.startsWith('--check='))?.slice(8).split(':');
if (check) {
  const nets = readCards(JSON.parse(readFileSync(check[0], 'utf8')) as CardWeights);
  const said = JSON.parse(readFileSync(check[1], 'utf8')) as number[];
  const mine = checked.map((c) => nets.reduce((a, n) => a + n.side(c[1], c[2]) - n.side(c[2], c[1]), 0) / nets.length);
  // the files hold the pair cards in fiftieths, so the last digits differ
  console.log(`the network here and in training: at most ${Math.max(...mine.map((x, i) => Math.abs(x - said[i]))).toFixed(4)} apart over ${mine.length} moments; answers from ${Math.min(...said)} to ${Math.max(...said)}`);
}
