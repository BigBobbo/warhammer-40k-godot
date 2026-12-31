// Plays practice games again and writes down the cards (src/cards) of some moments of each, for training/general.py.
//   node scripts/deal.ts <out file> <moments per game> [--part=i/n] [--check=<weights>:<answers of general.py>] <games.jsonl.xz or p*.json.gz ...>
// The games only fit the engine they were played with; see scripts/practice.ts. Layout: scripts/deck.ts.
import { readFileSync } from 'node:fs';
import { cardsOf } from '../src/cards/build.ts';
import type { Cards } from '../src/cards/build.ts';
import { tableOf } from '../src/facts/table.ts';
import { readWorld } from '../src/facts/world.ts';
import type { World } from '../src/facts/world.ts';
import { redact } from '../src/position.ts';
import type { Dict } from '../src/position.ts';
import { dice } from '../test/support/roster.ts';
import { readCards } from '../src/cards/net.ts';
import type { CardWeights } from '../src/cards/net.ts';
import { Deck, linesOf } from './deck.ts';
import { fromLine } from './practice.ts';
import { replay } from './selfplay.ts';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const [out = '', each = '36', ...files] = args;
const [part, parts] = (process.argv.find((a) => a.startsWith('--part='))?.slice(7) ?? '0/1').split('/').map(Number);

const deck = new Deck();
const checked: Cards[] = [];

for (const line of linesOf(files, part, parts)) {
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
      if (deck.moments < 300) checked.push(cards);
      const x = m.get(step)!;
      deck.position(cards, [deck.games.length, x[1], x[2], x[3], x[4], x[5]]);
    });
  } catch (e) { console.log(`game ${g.seed} does not play again: ${String((e as Error).stack).slice(0, 300)}`); break; }
  deck.games.push({ seed: g.seed, vp: g.vp, factions: g.factions, board: g.setup.board, noise: g.noise, turns: g.turns });
}
deck.write(out);
console.log(`${deck.games.length} games, ${deck.moments} moments`);
const check = process.argv.find((a) => a.startsWith('--check='))?.slice(8).split(':');
if (check) {
  const nets = readCards(JSON.parse(readFileSync(check[0], 'utf8')) as CardWeights);
  const said = JSON.parse(readFileSync(check[1], 'utf8')) as number[];
  const mine = checked.map((c) => nets.reduce((a, n) => a + n.side(c[1], c[2]) - n.side(c[2], c[1]), 0) / nets.length);
  // the files hold the pair cards in fiftieths, so the last digits differ
  console.log(`the network here and in training: at most ${Math.max(...mine.map((x, i) => Math.abs(x - said[i]))).toFixed(4)} apart over ${mine.length} moments; answers from ${Math.min(...said)} to ${Math.max(...said)}`);
}
