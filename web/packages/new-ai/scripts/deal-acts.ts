// Plays the games of scripts/acts.ts again and writes down the cards of every position and every move, for training/movement.py.
//   node scripts/deal-acts.ts <out file> [--check=<weights>:<answers of movement.py>] <games.jsonl.xz or p*.json.gz ...>
// The same layout as scripts/deal-moves.ts for the positions. The cards of a move are made from its plan by the code that makes them in a game
// (src/models/general-action.ts), so a file has to be dealt again when a phase changes what its moves say. All games of one file are of one phase.
import { readFileSync } from 'node:fs';
import { ACTS, createActModel } from '../src/acts/index.ts';
import { NAMES } from '../src/cards/build.ts';
import type { Cards, UnitCard } from '../src/cards/build.ts';
import { tableOf } from '../src/facts/table.ts';
import { readWorld } from '../src/facts/world.ts';
import type { World } from '../src/facts/world.ts';
import { ActReader, actNumbers, TARGET_NUMBERS } from '../src/models/general-action.ts';
import type { ActPhase, Sight } from '../src/models/general-action.ts';
import { redact } from '../src/position.ts';
import type { Dict } from '../src/position.ts';
import { Rules } from '../src/rules.ts';
import type { ActGame } from './acts.ts';
import { Deck, f32, FINE, i32, i8, linesOf } from './deck.ts';
import { sameLists, settingFor } from './practice.ts';
import { replay, settingOf } from './selfplay.ts';

const [out = '', ...files] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const check = process.argv.find((a) => a.startsWith('--check='))?.slice(8).split(':');
const deck = new Deck();
/** For every decision: the moment, the seat, the unit's row in the position (-1: no one unit's), how many moves. */
const decisionOf = i32();
/** For every move: its decision, the row in the position of the unit that acts, the row of that unit afterwards (-1: nobody, or it is gone), how many targets. */
const actOf = i32();
const act = f32();
/** For every target: its row in the position, afterwards; its pair cards as they are and afterwards, its objective, claim and area card (rows of the arrays below; -1: none). */
const targetOf = i32();
const target = f32();
const cardsOf = { actFoe: i8(), actFriend: i8(), actGoal: f32(), actClaim: i8(), actArea: f32() };
const kindOf = { actFoe: 'foe', actFriend: 'friend', actGoal: 'goal', actClaim: 'claim', actArea: 'area' } as const;
/** Today's score, the judge's alone, and the play-outs: at the end of the last turn but one, and of the last. */
const values = f32();
const info: Dict[] = [];
const said: number[] = [];
let phase: ActPhase | undefined;
let moves = 0;
let model: ReturnType<typeof createActModel> | null = null;

/** The row of a card in one of the arrays; the same card is written down once. */
const rows = new Map<Float32Array, number>();
function put(name: keyof typeof cardsOf, x: Float32Array | null): number {
  if (!x) return -1;
  let r = rows.get(x);
  if (r === undefined) {
    const pile = cardsOf[name];
    rows.set(x, (r = pile.n / x.length));
    if (name === 'actGoal' || name === 'actArea') pile.add(x); else pile.add(x, FINE, -127, 127); // in fiftieths, as scripts/deck.ts keeps them
  }
  return r;
}

for (const line of linesOf(files)) {
  const g = JSON.parse(line) as ActGame;
  const { setup } = g.standard ? settingOf(g.seed) : settingFor(g.seed, g.exam);
  if (!sameLists(setup, g.lists)) { console.log(`game ${g.seed} was played with other lists (code of ${g.commit})`); continue; }
  phase ??= g.phase;
  if (g.phase !== phase) throw new Error(`game ${g.seed} is about the ${g.phase} phase, the others about ${phase}`);
  if (check) model ??= createActModel(phase, JSON.parse(readFileSync(check[0]!, 'utf8')) as never);
  const { card } = ACTS[phase];
  const at = new Map<number, (typeof g.decisions)[number][]>();
  for (const d of g.decisions) at.set(d.step, [...(at.get(d.step) ?? []), d]);
  const game = deck.games.length;
  let world: World | undefined;
  replay({ setup, actions: g.actions } as never, (room, step) => {
    for (const d of at.get(step) ?? []) {
      const seen = redact(room.state, d.seat);
      const rules = new Rules(room.ctx.data as never, seen);
      world = readWorld(rules.ctx, seen, tableOf(seen.board as Dict), world, true);
      const sight: Sight = { world, seat: d.seat, rules };
      const reader = new ActReader(sight, card);
      const [mine, theirs] = reader.sides;
      const cards: Cards = d.seat === 1 ? { 1: mine, 2: theirs } : { 1: theirs, 2: mine };
      const first = deck.position(cards, [game, world.round, world.phase, world.turn, world.vp[1], world.vp[2]]);
      const row = new Map([...cards[1].units, ...cards[2].units].map((u, i) => [u.body.id, first + i]));
      const rowOf = (u: UnitCard | null): number => (u ? row.get(u.body.id)! : -1);
      const loose = new Map<UnitCard, number>();
      const after = (u: UnitCard | null): number => { if (!u) return -1; let r = loose.get(u); if (r === undefined) loose.set(u, (r = deck.loose(u))); return r; };
      const score = model?.scorer(sight);
      decisionOf.add([deck.moments - 1, d.seat, d.unit === null ? -1 : row.get(d.unit) ?? -1, d.moves.length]);
      for (const m of d.moves) {
        const c = reader.read(m.plan);
        actOf.add([decisionOf.n / 4 - 1, rowOf(c.before), after(c.after), c.targets.length]);
        act.add(c.act);
        for (const t of c.targets) {
          targetOf.add([rowOf(t.before), after(t.after), put('actFoe', t.foe[0]), put('actFoe', t.foe[1]), put('actFriend', t.friend[0]), put('actFriend', t.friend[1]), put('actGoal', t.goal), put('actClaim', t.claim), put('actArea', t.area)]);
          target.add(t.numbers);
        }
        const mean = (back: number): number => m.v.reduce((a, v) => a + v[Math.max(0, v.length - back)]!, 0) / m.v.length;
        values.add([m.now, m.judge, mean(2), mean(1)]);
        if (score) said.push(score(m.plan));
        moves++;
      }
      info.push({ seed: g.seed, unit: d.unit === null ? '' : world.bodies.get(d.unit)?.name ?? '', type: d.type, round: d.round, listed: d.listed, from: d.moves.map((m) => m.from), kind: d.moves.map((m) => m.plan.kind), v: d.moves.map((m) => m.v) });
    }
  });
  rows.clear();
  deck.games.push({ seed: g.seed, vp: g.vp, factions: g.factions, exam: g.exam, standard: g.standard });
}
if (!phase) throw new Error('no games');
const numbers = actNumbers(ACTS[phase].card);
// the phase is among the names: files of different phases are never put together
deck.write(out, { names: { ...NAMES, act: numbers.map((x) => x.name), target: TARGET_NUMBERS.map((x) => x.name), phase: [phase] }, decisions: info }, [
  { name: 'decisionOf', type: 'i4', cols: 4, pile: decisionOf }, { name: 'actOf', type: 'i4', cols: 4, pile: actOf }, { name: 'act', type: 'f4', cols: numbers.length, pile: act },
  { name: 'targetOf', type: 'i4', cols: 9, pile: targetOf }, { name: 'target', type: 'f4', cols: TARGET_NUMBERS.length, pile: target },
  ...(Object.keys(cardsOf) as (keyof typeof cardsOf)[]).map((k) => ({ name: k, type: k === 'actGoal' || k === 'actArea' ? 'f4' as const : 'i1' as const, cols: Math.max(1, NAMES[kindOf[k]].length), pile: cardsOf[k] })),
  { name: 'values', type: 'f4', cols: 4, pile: values },
]);
console.log(`${phase}: ${deck.games.length} games, ${info.length} decisions, ${moves} moves, ${targetOf.n / 9} targets`);
if (check) {
  const theirs = JSON.parse(readFileSync(check[1]!, 'utf8')) as number[];
  // what matters is which move is better: the pair cards are kept in fiftieths, so the last digits differ
  console.log(`the network here and in training: at most ${Math.max(...said.map((x, i) => Math.abs(x - theirs[i]!))).toFixed(4)} apart over ${said.length} moves; answers from ${Math.min(...theirs)} to ${Math.max(...theirs)}`);
}
