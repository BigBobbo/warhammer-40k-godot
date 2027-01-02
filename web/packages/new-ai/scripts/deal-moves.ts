// Plays the teacher's games (scripts/moves.ts) again and writes down the cards of every position and every move, for training/movement.py.
//   node scripts/deal-moves.ts <out file> [--judge=<weights>] [--check=<weights>:<answers of movement.py>] <games.jsonl.xz or p*.json.gz ...>
// The same layout as scripts/deal.ts; besides the whole table it holds, for every move, two cards of the unit: as listed, and as it really ends,
// and what the general judge (`--judge`, weights/general-judge-2.json) makes of both, compared with the position as it stands.
import { readFileSync } from 'node:fs';
import { cardsOf, dealer, NAMES } from '../src/cards/build.ts';
import type { UnitCard } from '../src/cards/build.ts';
import { tableOf } from '../src/facts/table.ts';
import { placed, readWorld } from '../src/facts/world.ts';
import type { Body, World } from '../src/facts/world.ts';
import { createGeneralJudge } from '../src/judge/general.ts';
import { createGeneralMoveModel, estimate, GeneralReader, MOVE_NAMES } from '../src/models/general-movement.ts';
import type { GeneralMoveWeights } from '../src/models/general-movement.ts';
import { redact } from '../src/position.ts';
import type { Dict } from '../src/position.ts';
import { Deck, f32, i32, linesOf } from './deck.ts';
import type { MoveGame } from './moves.ts';
import { sameLists, settingFor } from './practice.ts';
import { replay, settingOf } from './selfplay.ts';

const [out = '', ...files] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const check = process.argv.find((a) => a.startsWith('--check='))?.slice(8).split(':');
const judge = createGeneralJudge(JSON.parse(readFileSync(process.argv.find((a) => a.startsWith('--judge='))?.slice(8) ?? new URL('../weights/general-judge-2.json', import.meta.url), 'utf8')) as never);
const model = check ? createGeneralMoveModel(JSON.parse(readFileSync(check[0]!, 'utf8')) as GeneralMoveWeights, judge) : null;
const deck = new Deck();
/** For every move: decision, the unit rows of the rough and the exact place, the unit's row in the position. */
const moveOf = i32();
const move = f32();
/** For every decision: the moment, the seat, the unit's row in the position, how many moves. */
const decisionOf = i32();
/** First impression, what the brain makes of it, the play-outs (end of the own turn, of the enemy's), the general judge's estimate (rough, exact). */
const values = f32();
const info: Dict[] = [];
const said: number[] = [];
let moves = 0;

for (const line of linesOf(files)) {
  const g = JSON.parse(line) as MoveGame;
  const { setup } = g.standard ? settingOf(g.seed) : settingFor(g.seed, g.exam);
  if (!sameLists(setup, g.lists)) { console.log(`game ${g.seed} was played with other lists (code of ${g.commit})`); continue; }
  const at = new Map<number, (typeof g.decisions)[number][]>();
  for (const d of g.decisions) at.set(d.step, [...(at.get(d.step) ?? []), d]);
  const game = deck.games.length;
  let world: World | undefined;
  replay({ setup, actions: g.actions } as never, (room, step) => {
    for (const d of at.get(step) ?? []) {
      const seen = redact(room.state, d.seat);
      world = readWorld(room.ctx, seen, tableOf(seen.board as Dict), world, true);
      const b = world.bodies.get(d.unit);
      if (!b || b.models.length !== d.tried[0]!.rough.length) { console.log(`game ${g.seed} step ${step}: no such unit`); continue; }
      const cards = cardsOf(world);
      const first = deck.position(cards, [game, world.round, world.phase, world.turn, world.vp[1], world.vp[2]]);
      const row = first + [...cards[1].units, ...cards[2].units].findIndex((u) => u.body.id === b.id);
      const now = dealer(world);
      const readers = new Map<string, { b: Body; row: number; reader: GeneralReader }>();
      // the moves of one deployment are not all of the same unit
      const about = (id: string): { b: Body; row: number; reader: GeneralReader } => {
        let r = readers.get(id);
        if (!r) { const u = id === b.id ? b : world!.bodies.get(id)!; readers.set(id, (r = { b: u, row: first + [...cards[1].units, ...cards[2].units].findIndex((x) => x.body.id === id), reader: new GeneralReader(world!, u, now) })); }
        return r;
      };
      const score = model?.scorer(world);
      const odds = judge.winChance(world, d.seat);
      decisionOf.add([deck.moments - 1, d.seat, row, d.tried.length]);
      for (const t of d.tried) {
        const { b, row, reader } = about(t.unit ?? d.unit);
        const body = (s: typeof t.rough): Body => (t.kind === 'STAY' ? { ...b, flags: { ...b.flags, ...t.flags } } : placed(b, s.map(([x, y, rot]) => ({ x, y, rot })), { ...t.flags }));
        const put = (u: UnitCard): number => deck.loose(u);
        const [rough, exact] = [t.rough, t.exact].map((s) => reader.read(body(s), t.kind as never, t.flying, t.can));
        moveOf.add([decisionOf.n / 4 - 1, put(rough!.unit), put(exact!.unit), row]);
        move.add(rough!.move); move.add(exact!.move);
        const mean = (i: number): number => t.v.reduce((a, v) => a + v[Math.min(i, v.length - 1)]!, 0) / t.v.length;
        values.add([t.first ?? -1, t.now ?? -1, mean(0), mean(1), ...[t.rough, t.exact].map((s) => estimate(judge, world!, odds, b, body(s)))]);
        if (score) said.push(score(b, body(t.rough), t.kind as never, t.flying, t.can));
        moves++;
      }
      info.push({ seed: g.seed, unit: b.name, type: d.type, round: d.round, listed: d.listed, from: d.tried.map((t) => t.from), kind: d.tried.map((t) => t.kind), v: d.tried.map((t) => t.v) });
    }
  });
  deck.games.push({ seed: g.seed, vp: g.vp, factions: g.factions, exam: g.exam, standard: g.standard });
}
deck.write(out, { names: { ...NAMES, move: MOVE_NAMES }, judge: judge.name, decisions: info }, [
  { name: 'moveOf', type: 'i4', cols: 4, pile: moveOf }, { name: 'move', type: 'f4', cols: Math.max(1, MOVE_NAMES.length), pile: move },
  { name: 'decisionOf', type: 'i4', cols: 4, pile: decisionOf }, { name: 'values', type: 'f4', cols: 6, pile: values },
]);
console.log(`${deck.games.length} games, ${info.length} decisions, ${moves} moves`);
if (check) {
  const theirs = JSON.parse(readFileSync(check[1]!, 'utf8')) as number[];
  // what matters is which move is better: the pair cards are kept in fiftieths, so the last digits differ
  console.log(`the network here and in training: at most ${Math.max(...said.map((x, i) => Math.abs(x - theirs[i]!))).toFixed(4)} apart over ${said.length} moves; answers from ${Math.min(...theirs)} to ${Math.max(...theirs)}`);
}
