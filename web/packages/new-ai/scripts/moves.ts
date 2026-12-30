// The movement model's teacher (.llm/new-ai-phase-models.md, step 2): plays the new AI against itself and at some
// decisions takes one unit, several of its moves (the best at first sight, guides, others from the grid, random legal
// ones that are not on the list) and plays each of them out to the end of the enemy's next turn, with the same dice.
// Written down: the position, each move, and what every play-out came to.
//   node scripts/moves.ts <out folder> <first seed> <games> [--again=<folder>] [--share=0.2] [--mix=3,2,2,2] [--dice=2] [--turns=2] [--danger] [--stop=<file>]
// `--mix`: how many of each: best at first sight, guides, grid, random. Staying put always comes along.
// `--again`: plays the same games again (same seeds and settings) to describe the same moves anew, after a change in how a move
// is described; what the play-outs came to is taken from the files in that folder. Stops if a move is not the same as then.
// One file per game: header length, header, then the numbers (x1000, 16 bits), row by row.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createBlend, createBrain, createJudge, createLeaning, createLearnedJudge, imagineTurn, NewAiSeat, redact } from '../src/index.ts';
import type { ExpertTeam, Look, Option, Seat } from '../src/index.ts';
import { arriveIdeas, begin, disembarkIdeas, movementExpert, moveIdeas, quickMovement, worth } from '../src/experts/movement.ts';
import type { Idea } from '../src/experts/movement.ts';
import { enemies, flag, Prices, step } from '../src/experts/shared.ts';
import { tableOf } from '../src/facts/table.ts';
import { centre, readWorld } from '../src/facts/world.ts';
import type { Body } from '../src/facts/world.ts';
import { PX } from '../src/facts/geometry.ts';
import { custodesSeat, featureNames, features } from '../src/judge/features.ts';
import { keyOf } from '../src/leanings.ts';
import { moveNames, readerFor } from '../src/models/movement.ts';
import { Rules } from '../src/rules.ts';
import { newRoom } from '../test/support/game.ts';
import { roomHost } from '../test/support/play.ts';
import { settingOf } from './selfplay.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

const [out = '', from = '1', games = '1'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const opt = (name: string, or = ''): string => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? or;
const danger = process.argv.includes('--danger');
const share = Number(opt('share', '0.2'));
const [nFirst = 3, nGuide = 2, nGrid = 2, nRandom = 2] = opt('mix', '3,2,2,2').split(',').map(Number);
const nDice = Number(opt('dice', '2'));
const again = opt('again');
/** The decisions of a game played before, and the places the moves went to (see `toX`, `toY`). */
function recall(seed: number): { decisions: Decision[]; row: (i: number, name: string) => number } | null {
  const f = `${again}/m${String(seed).padStart(7, '0')}.moves.gz`;
  if (!existsSync(f)) return null;
  const raw = gunzipSync(readFileSync(f));
  const n = raw.readUInt32LE(0);
  const h = JSON.parse(raw.subarray(4, 4 + n).toString()) as Dict;
  const starts = [0];
  for (const c of h.lengths as string) starts.push(starts.at(-1)! + (c === '0' ? h.position.length : h.move.length));
  return { decisions: h.decisions, row: (i, name) => raw.readInt16LE(4 + n + 2 * (starts[i]! + (h.move as string[]).indexOf(name))) / 1000 };
}
const turns = Number(opt('turns', '2'));
const read = (f: string): never => JSON.parse(readFileSync(new URL(`../weights/${f}`, import.meta.url), 'utf8')) as never;
const judge = createBlend([[createJudge(), 0.5], [createLearnedJudge(read('judge-3.json')), 0.5]]);
const lean = createLeaning(read('leanings-1.json'));
mkdirSync(out, { recursive: true });

interface Tried { /** Where the idea came from, and which guide. */ readonly from: string; readonly kind: string; /** First impression of the rough idea; what the brain makes of the exact one, nudges included. */ readonly first: number; readonly now: number; /** Win chance at the end of this turn and of the enemy's, for each throw. */ readonly v: number[][] }
interface Decision { readonly round: number; readonly custodes: boolean; readonly unit: string; readonly type: string; readonly position: number; /** Rows: the moves as listed (rough), then as they really end. */ readonly moves: number; readonly listed: number; readonly tried: Tried[] }

for (let seed = Number(from); seed < Number(from) + Number(games); seed++) {
  if (opt('stop') && existsSync(opt('stop'))) break;
  const file = `${out}/m${String(seed).padStart(7, '0')}.moves.gz`;
  if (existsSync(file)) continue;
  const old = again ? recall(seed) : null;
  if (again && !old) continue;
  const t0 = performance.now();
  const { setup, noise } = settingOf(seed);
  const room = newRoom(setup, true);
  room.start();
  const data = room.ctx.data as never;
  const rows: Float32Array[] = [];
  const decisions: Decision[] = [];
  let s = (seed % 2147483646) + 1;
  const random = (): number => (s = (s * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < 5; i++) random();
  const some = <T>(list: T[], n: number): T[] => { const l = [...list]; const o: T[] = []; while (o.length < n && l.length > 0) o.push(l.splice(Math.floor(random() * l.length), 1)[0]!); return o; };

  const consider = (look: Look, seat: Seat): void => {
    // a battle that is as good as over teaches nothing
    const odds = look.judge.winChance(look.world, seat);
    if (odds < 0.04 || odds > 0.96) return;
    const prices = new Prices(look);
    const foes = enemies(look);
    const active = Object.entries((((look.rules.state as Dict).phase_state as Dict)?.movement?.active_moves ?? {}) as Dict).find(([, m]) => !m.completed);
    let b: Body | undefined;
    let ideas: Idea[] = [];
    let valueOf = (i: Idea): number => worth(look, prices, foes, b!, i.at, i.can);
    let stay: { at: Body; actions: Dict[] } | null = null;
    let type = '';
    /** Straight to any point it can get to, close together or spread out. */
    const anywhere = (u: Body) => (cap: number): { at: { x: number; y: number }; loose: boolean; guide: string }[] => Array.from({ length: nRandom * 12 }, () => {
      const a = random() * Math.PI * 2;
      const d = Math.sqrt(random()) * cap * PX;
      const c = centre(u);
      return { at: { x: c.x + Math.cos(a) * d, y: c.y + Math.sin(a) * d }, loose: random() < 0.4, guide: 'random' };
    });
    if (active) {
      const [id, m] = active as [string, Dict];
      b = look.world.bodies.get(id);
      if (!b || flag(b, 'moved') || ((m.staged_moves ?? []) as unknown[]).length > 0 || m.mode === 'FALL_BACK') return;
      type = String(m.mode);
      ideas = moveIdeas(look, prices, foes, b, m.mode, Number(m.move_cap_inches ?? 0), null, true, [{ flying: Boolean(m.took_to_skies) }], anywhere(b));
      stay = { at: { ...b, flags: { ...b.flags, moved: true, advanced: m.mode === 'ADVANCE' } }, actions: [{ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: id, player: seat }] };
    } else {
      const offers = look.offers.filter((a) => ['BEGIN_NORMAL_MOVE', 'BEGIN_FALL_BACK', 'PLACE_REINFORCEMENT', 'DISEMBARK_UNIT'].includes(String(a.type)));
      const a = some(offers, 1)[0];
      if (!a) return;
      const id = String(a.actor_unit_id ?? a.unit_id ?? '');
      b = look.world.bodies.get(id);
      type = String(a.type);
      if (!b || (type.startsWith('BEGIN_') && look.rules.refusal(begin(look, type, id)) !== null)) return;
      if (type.startsWith('BEGIN_')) {
        ideas = moveIdeas(look, prices, foes, b, type === 'BEGIN_FALL_BACK' ? 'FALL_BACK' : 'NORMAL', b.stats.move, begin(look, type, id), true, undefined, anywhere(b));
        stay = { at: b, actions: [{ type: 'REMAIN_STATIONARY', actor_unit_id: id, player: seat }] };
      } else if (type === 'PLACE_REINFORCEMENT') {
        ideas = arriveIdeas(look, prices, foes, b, type, true, () => Array.from({ length: nRandom * 12 }, () => ({ x: random() * look.world.table.width, y: random() * look.world.table.height })));
      } else ({ ideas, valueOf } = disembarkIdeas(look, prices, foes, b));
    }
    if (ideas.length < 4) return;
    const reader = readerFor(look.world, b)!;
    const army = custodesSeat(look.world) === seat ? 'custodes' : 'orks';
    const chance = (o: Option): number => o.outcomes.reduce((q, x) => q + x.p * (look.judge.winChance(x.world, seat) + (x.bonus ?? 0) * (1 + lean.bonus(`${army}|${o.by}`))), 0) + lean.add(keyOf(army, o.by, o.label));
    // works out the exact places and checks them against the rules; what the brain would send
    const ready = (o: Option | null): Option | null => {
      if (!o || o.actions.length === 0) return null;
      const run = look.rules.rehearse(o.actions);
      return run.ok ? { ...o, actions: o.actions.slice(0, run.played) } : null;
    };
    const chosen: { from: string; kind: string; first: number; rough: Float32Array; exact: Float32Array; option: Option }[] = [];
    const seen = new Set<string>();
    const take = (list: readonly Idea[], n: number, name: string): void => {
      let got = 0;
      for (const i of list) {
        if (got >= n) break;
        const o = ready(i.option().finish!());
        const at = o?.outcomes[0]!.world.bodies.get(b!.id);
        if (!o || !at) continue;
        const key = at.models.map((m) => `${Math.round(m.base.x / 20)},${Math.round(m.base.y / 20)}`).sort().join(' ') + i.kind;
        if (seen.has(key)) continue;
        seen.add(key);
        got++;
        chosen.push({ from: i.guide && i.guide !== 'random' ? `guide: ${i.guide}` : name, kind: i.kind + (i.flying ? '+' : ''), first: valueOf(i), rough: reader.read(i.at, i.kind, i.flying, i.can), exact: reader.read(at, i.kind, i.flying, i.can), option: o });
      }
    };
    const grid = ideas.filter((i) => !i.guide);
    if (stay) {
      const o = ready(step(look, 'movement', `${b.name} stays`, stay.actions, { ...look.world, bodies: new Map(look.world.bodies).set(b.id, stay.at) }));
      const x = reader.read(stay.at, 'STAY', false, { guns: type === 'ADVANCE' ? 'assault' : 'all', charge: type !== 'ADVANCE' });
      if (o) chosen.push({ from: 'stay', kind: 'STAY', first: look.judge.winChance(look.world, seat), rough: x, exact: x, option: o });
    }
    const value = new Map(grid.map((i) => [i, valueOf(i)]));
    const order = [...grid].sort((x, y) => value.get(y)! - value.get(x)!);
    // the best few that are not all the same place, as the expert does it
    const top: Idea[] = [];
    for (const i of order) { if (top.length >= nFirst * 3) break; if (top.every((o) => Math.hypot(centre(o.at).x - centre(i.at).x, centre(o.at).y - centre(i.at).y) > 1.2 * PX)) top.push(i); }
    take(top, nFirst, 'first');
    take(some(ideas.filter((i) => i.guide && i.guide !== 'random'), 20), nGuide, 'guide');
    take(some(grid, 40), nGrid, 'grid');
    take(ideas.filter((i) => i.guide === 'random'), nRandom, 'random');
    if (chosen.length < 3) return;

    const state = look.rules.state;
    const base = Math.floor(random() * 1e9);
    const units = [...new Set(look.offers.map((a) => String(a.actor_unit_id ?? a.unit_id ?? '')).filter((x) => x !== ''))];
    const winning = (end: Dict): number => {
      if (end.meta.game_ended) { const [x, y] = [Number(end.players[String(seat)].vp), Number(end.players[String(3 - seat)].vp)]; return x > y ? 1 : x < y ? 0 : 0.5; }
      const seenBy = redact(end as never, seat);
      return judge.winChance(readWorld(new Rules(data, seenBy).ctx, seenBy, tableOf((seenBy as Dict).board as Dict), undefined, danger), seat);
    };
    const then = old?.decisions[decisions.length];
    if (old) {
      const [x, y] = [moveNames().indexOf('toX'), moveNames().indexOf('toY')];
      const same = then && then.unit === b.id && then.tried.length === chosen.length && chosen.every((c, i) => Math.abs(old.row(then.moves + i, 'toX') - c.rough[x]!) < 0.002 && Math.abs(old.row(then.moves + i, 'toY') - c.rough[y]!) < 0.002);
      if (!same) throw new Error(`game ${seed}, decision ${decisions.length}: not the same as before`);
    }
    const tried = chosen.map((c, i): Tried => {
      if (then) return then.tried[i]!;
      const v: number[][] = [];
      for (let d = 0; d < nDice; d++) {
        const ends: number[] = [];
        const end = imagineTurn(state, { data, dice: base + d, turns, first: { seat, step: { actions: c.option.actions, by: 'movement', label: c.option.label, chance: 0, fallback: false } as never },
          onTurnEnd: (q) => { if (ends.length < turns) ends.push(winning(q as Dict)); }, brain: (q) => ({ judge: createJudge(), lean, danger, experts: { movement: quickMovement(q === seat ? units : undefined) } }) });
        while (ends.length < turns) ends.push(winning(end.state as Dict));
        v.push(ends.map((x) => Math.round(x * 1e4) / 1e4));
      }
      return { from: c.from, kind: c.kind, first: Math.round(c.first * 1e5) / 1e5, now: Math.round((c.from === 'stay' ? look.judge.winChance(look.world, seat) : chance(c.option)) * 1e5) / 1e5, v };
    });
    rows.push(features(look.world)!);
    decisions.push({ round: look.world.round, custodes: army === 'custodes', unit: b.id, type, position: rows.length - 1, moves: rows.length, listed: grid.length, tried });
    rows.push(...chosen.map((c) => c.rough), ...chosen.map((c) => c.exact));
  };

  const seats = ([1, 2] as const).map((seat: Seat) => {
    const plain = movementExpert;
    const teacher: ExpertTeam['movement'] = { ...plain, suggest: (look) => { if (random() < share) consider(look, seat); return plain.suggest(look); } };
    return { ai: new NewAiSeat(createBrain({ data, seat, seed: seed * 10 + seat, judge, lean, danger, noise: noise[seat - 1], experts: { movement: teacher } })), host: roomHost(room, seat) };
  });
  try { for (let n = 0; !room.state.meta.game_ended && n < 6000 && seats.some((x) => x.ai.act(x.host)); n++); } catch (e) { console.log(`${seed} THREW ${String((e as Error).stack).slice(0, 600)}`); continue; }
  if (decisions.length === 0) continue;
  const head = Buffer.from(JSON.stringify({ seed, position: featureNames(), move: moveNames(), lengths: rows.map((x) => x.length === featureNames().length ? 0 : 1).join(''), decisions }));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(head.length);
  const numbers = rows.map((x) => Buffer.from(Int16Array.from(x, (v) => Math.round(Math.max(-32, Math.min(32, v)) * 1000)).buffer));
  writeFileSync(`${file}.part`, gzipSync(Buffer.concat([size, head, ...numbers]), { level: 9 }));
  renameSync(`${file}.part`, file);
  console.log(`${seed} ${decisions.length} decisions, ${decisions.reduce((a, d) => a + d.tried.length, 0)} moves, ${((performance.now() - t0) / 1000).toFixed(0)}s, vp ${Object.values(room.state.players as Dict).map((p) => p.vp).join('-')}`);
}
