// One version of the new AI against another. Every pairing is played twice on the same board with the same dice seed,
// each version once with each army, so that neither the board nor the stronger army decides it.
//   node scripts/match.ts <version> <version> <first seed> <pairs> [--lists=mixed|exam] [--rounds=2]
// --rounds: stops after so many rounds and has the general judge say how likely the first version is to win from there (`chance`): many more
// games an hour and less luck in each, to choose settings with. Not a proof of playing better: that takes whole games.
// --lists: random lists of the armies the general nets practise with (mixed), or Space Wolves and units they never saw (exam);
// "as Custodes" then means with the first list. Without it: the two default lists.
// A version: hand | learned:<weights.json> | blend:<share of the learned one>:<weights.json>, or the general judge:
// general:<weights.json> | mix:<share of the general one>:<weights.json>, then optional settings:
//   +think:<steps>x<dice>   takes a longer look at its best few steps (src/think.ts)
//   +within:<win chance>    only at steps this close to the best (default 0.05)
//   +quick:1                moves in a hurry (quickMovement)
//   +halve:0                looks at every step equally long
//   +reply:1                plays the enemy's next turn too
//   +lean:<leanings.json>   what the experts learned by playing
//   +inside:<judge>         plays inside the imagined turn (default hand, the fastest)
//                           (the preferences of +lean count there too)
//   +set:<weights>[:<keep>]  the trained setup model scores the deployments, the best <keep> (6) go to the judge; setup nudges off
//   +move:<weights>[:<keep>] the trained movement model scores the moves, the best <keep> (3) go to the judge; movement nudges off
//   +charge:<weights>[:<keep>[:<declare>]]   the trained charge model; <declare> 1: it alone says who declares a charge, 2: the judge does
//   +shoot:<weights>[:<keep>]  +fight:<weights>[:<keep>]  +command:<weights>[:<keep>]   the trained model of that phase (src/acts) scores its moves, the
//                           best <keep> (3) go to the judge; that phase's nudges off
//   +danger                 reads the danger after the enemy's move from the danger map (facts/danger.ts) instead of guessing it
//   +boost:<expert>:<times>:<steps>x<dice>[:<turns>]   only this expert gets many times its ideas and a long look at the best
//                           (design section 8, finding the weak section; the others play as without it)
//   +code:<folder>          as another checkout of web/packages/new-ai plays it (its engine must be this one: link its node_modules here)
//   +sure:<n>  +phases:7,9  +end:<judge>  (what scores the end of the imagined turn; default the version's own judge)
import { readFileSync } from 'node:fs';
import { createActExpert, createActModel, createChargeExpert, createGeneralMoveModel, createJudge, createLeaning, createMovementExpert, createMoveModel, createSetupExpert, createThinker, withoutNudges, worthALook } from '../src/index.ts';
import type { ActModel, ActPhase, BrainOptions, ExpertTeam, Judge, Leanings, MoveModel, Seat } from '../src/index.ts';
import { createBlend } from '../src/judge/blend.ts';
import { createGeneralJudge } from '../src/judge/general.ts';
import { createLearnedJudge } from '../src/judge/learned.ts';
import { quickMovement } from '../src/experts/movement.ts';
import type { ArmyId } from '../test/support/game.ts';
import type { GameSetup } from '../test/support/game.ts';
import { newRoom } from '../test/support/game.ts';
import { roomHost } from '../test/support/play.ts';
import { createBrain, NewAiSeat, redact } from '../src/index.ts';
import { tableOf } from '../src/facts/table.ts';
import { readWorld } from '../src/facts/world.ts';
import { Rules } from '../src/rules.ts';
import { settingFor } from './practice.ts';

const judges = new Map<string, Judge>();
export function judgeOf(name: string): Judge {
  let j = judges.get(name);
  if (!j && name.startsWith('blend:')) { const [, share, ...file] = name.split(':'); judges.set(name, (j = createBlend([[judgeOf(`learned:${file.join(':')}`), Number(share)], [judgeOf('hand'), 1 - Number(share)]]))); }
  if (!j && name.startsWith('mix:')) { const [, share, ...file] = name.split(':'); judges.set(name, (j = createBlend([[judgeOf(`general:${file.join(':')}`), Number(share)], [judgeOf('hand'), 1 - Number(share)]]))); }
  if (!j && name.startsWith('general:')) judges.set(name, (j = createGeneralJudge(JSON.parse(readFileSync(name.slice(8), 'utf8')) as never)));
  if (!j) judges.set(name, (j = name.startsWith('learned:') ? createLearnedJudge(JSON.parse(readFileSync(name.slice(8), 'utf8')) as never) : createJudge()));
  return j;
}

const models = new Map<string, MoveModel>();
/** The weights say which kind of model they belong to. */
export function moveModel(file: string): MoveModel {
  let m = models.get(file);
  if (!m) { const k = JSON.parse(readFileSync(file, 'utf8')) as { kind: string; judge?: { file: string } }; models.set(file, (m = k.kind === 'general movement' ? createGeneralMoveModel(k as never, k.judge ? judgeOf(`general:${file.replace(/[^/]*$/, '')}${k.judge.file}`) : null) : createMoveModel(k as never))); }
  return m;
}

/** The settings of the phases that have a model of the shape of src/models/general-action.ts. */
const ACT_OPTIONS: Readonly<Record<string, ActPhase>> = { shoot: 'shooting', fight: 'fight', command: 'command' };
const acts = new Map<string, ActModel>();
export function actModel(phase: ActPhase, file: string): ActModel {
  let m = acts.get(`${phase} ${file}`);
  if (!m) acts.set(`${phase} ${file}`, (m = createActModel(phase, JSON.parse(readFileSync(file, 'utf8')) as never)));
  return m;
}

/** The long looks of the game being played: how many, how many steps they compared, how often another step than the first impression won. */
export const looks = { taken: 0, changed: 0, steps: 0 };

/** What a version is made of. */
export function version(text: string, data: unknown, seed: number): Partial<BrainOptions> {
  const [name = 'hand', ...more] = text.split('+');
  const opt = new Map(more.map((m) => { const i = m.indexOf(':') < 0 ? m.length : m.indexOf(':'); return [m.slice(0, i), m.slice(i + 1)] as const; }));
  const judge = judgeOf(name);
  const think = opt.get('think')?.split('x').map(Number);
  const [moves = '', keep = '3'] = opt.get('move')?.split(':') ?? [];
  const [sets = '', keepSets = '6'] = opt.get('set')?.split(':') ?? [];
  const setup = sets ? { setup: createSetupExpert({ model: moveModel(sets), guides: opt.get('guides') !== '0', keep: Number(keepSets) }) } : {};
  const [runs = '', keepRuns = '3', declare = '1'] = opt.get('charge')?.split(':') ?? [];
  const charge = runs ? { charge: createChargeExpert({ model: moveModel(runs), keep: Number(keepRuns), declare: declare === '2' ? 2 : 1 }) } : {};
  const actPhases = Object.entries(ACT_OPTIONS).filter(([name]) => opt.has(name)).map(([, phase]) => phase);
  const trained: Partial<ExpertTeam> = { ...setup, ...charge, ...Object.fromEntries(Object.entries(ACT_OPTIONS).filter(([name]) => opt.has(name)).map(([name, phase]) => { const [file = '', n = '3'] = opt.get(name)!.split(':'); return [phase, createActExpert(phase, actModel(phase, file), Number(n))]; })) };
  const some = Object.keys(trained).length > 0;
  const read = opt.has('lean') ? JSON.parse(readFileSync(opt.get('lean')!, 'utf8')) as Leanings : null;
  const unset = read && sets ? withoutNudges(read, 'setup') : read;
  const table = unset && runs ? withoutNudges(unset, 'charge') : unset;
  const lean = { ...(table ? { lean: createLeaning([...(moves ? ['movement'] : []), ...actPhases].reduce(withoutNudges, table)) } : {}), ...(opt.has('danger') ? { danger: true } : {}) };
  if (opt.has('boost')) {
    const [expert = '', times = '3', size = '8x6', turns = '1'] = opt.get('boost')!.split(':');
    const [steps = 8, dice = 6] = size.split('x').map(Number);
    const look = createThinker({ data: data as never, judge, dice, halve: true, turns: Number(turns), sure: Number(opt.get('sure') ?? 1), seed, inside: { judge: judgeOf(opt.get('inside') ?? 'hand'), ...lean }, onLook: (l, _v, pick) => { looks.taken++; looks.steps += l.length; if (pick !== 0) looks.changed++; } });
    return { judge, ...lean, wide: { expert: expert as 'movement', times: Number(times) }, think: { steps, within: Number(opt.get('within') ?? 0.15), // when moving, re-rolls and stratagem questions are many and come to the same (worthALook)
    choose: (c) => (c.steps[0]!.by !== expert || (expert === 'movement' && c.question !== null && c.question.kind !== 'rapid_ingress') ? 0 : look(c)) } };
  }
  if (!think && moves) return { judge, ...lean, experts: { ...trained, movement: createMovementExpert({ model: moveModel(moves), guides: opt.get('guides') !== '0', keep: Number(keep) }) } };
  if (!think) return { judge, ...lean, ...(opt.has('quick') || some ? { experts: { ...trained, ...(opt.has('quick') ? { movement: quickMovement() } : {}) } } : {}) };
  const phases = opt.get('phases')?.split(',').map(Number);
  const look = createThinker({ data: data as never, judge: judgeOf(opt.get('end') ?? name), dice: think[1]!, halve: opt.get('halve') !== '0', turns: opt.has('reply') ? 2 : 1, sure: Number(opt.get('sure') ?? 1), seed, inside: { judge: judgeOf(opt.get('inside') ?? 'hand'), ...(table ? { lean: createLeaning(table) } : lean) } }); // inside the head the hand-written expert moves, nudges and all
  return { judge, ...lean, ...(moves || some ? { experts: { ...trained, ...(moves ? { movement: createMovementExpert({ model: moveModel(moves), guides: opt.get('guides') !== '0', keep: Number(keep) }) } : {}) } } : {}), think: { steps: think[0]!, within: Number(opt.get('within') ?? 0.05), choose: (c) => (!worthALook(c, phases) ? 0 : look(c)) } };
}

/** The code a version runs on: this one's, or another checkout's. */
type Code = { readonly version: typeof version; readonly createBrain: typeof createBrain; readonly NewAiSeat: typeof NewAiSeat };
const codes = new Map<string, Code>([['', { version, createBrain, NewAiSeat }]]);
const codeOf = (text: string): string => /[+]code:([^+]*)/.exec(text)?.[1] ?? '';
async function load(text: string): Promise<void> {
  const dir = codeOf(text);
  if (!codes.has(dir)) codes.set(dir, { ...(await import(`${dir}/src/index.ts`)) as Code, version: ((await import(`${dir}/scripts/match.ts`)) as Code).version });
}

/** How likely the seat is to win, as the general judge sees it: the average of what each side can see. */
function chanceOf(room: ReturnType<typeof newRoom>, seat: Seat): number {
  const judge = judgeOf('mix:0.5:weights/general-judge-2.json');
  const from = (s: Seat): number => {
    const seen = redact(room.state as never, s);
    return judge.winChance(readWorld(new Rules(room.ctx.data as never, seen).ctx, seen, tableOf((seen as Record<string, unknown>).board as never), undefined, false), s);
  };
  return (from(seat) + 1 - from(seat === 1 ? 2 : 1)) / 2;
}

/** `rounds`: how many are played, if not all. `chance`: of the first army to win, as the judge sees it where the game stops. */
export function playMatch(custodes: string, orks: string, setup: GameSetup, rounds = 0): { vp: [number, number]; ended: boolean; seconds: number; chance?: number } {
  const t0 = performance.now();
  const { seed } = setup;
  const room = newRoom(setup, true);
  room.start();
  const custodesSeat: Seat = setup.lists || setup.first === 'custodes' ? 1 : 2;
  const seats = ([1, 2] as const).map((seat: Seat) => {
    const text = seat === custodesSeat ? custodes : orks;
    const code = codes.get(codeOf(text))!;
    return { ai: new code.NewAiSeat(code.createBrain({ data: room.ctx.data as never, seat, seed: seed * 10 + seat, ...code.version(text, room.ctx.data, seed * 10 + seat) })), host: roomHost(room, seat) };
  });
  let n = 0;
  const over = (): boolean => Boolean(room.state.meta.game_ended) || (rounds > 0 && Number(room.state.meta.battle_round) > rounds);
  while (!over() && n < 6000 && seats.some((s) => s.ai.act(s.host))) n++;
  const p = room.state.players as Record<string, { vp?: number }>;
  return { vp: [Number(p[String(custodesSeat)]!.vp ?? 0), Number(p[String(3 - custodesSeat)]!.vp ?? 0)], ended: over(), seconds: (performance.now() - t0) / 1000, ...(rounds > 0 ? { chance: chanceOf(room, custodesSeat) } : {}) };
}

if (import.meta.main) {
  const [a = 'hand', b = 'hand', from = '1', pairs = '1'] = process.argv.slice(2).filter((x) => !x.startsWith('--'));
  const lists = process.argv.find((x) => x.startsWith('--lists='))?.slice(8);
  if (lists && lists !== 'mixed' && lists !== 'exam') throw new Error('--lists=mixed or --lists=exam');
  const rounds = Number(process.argv.find((x) => x.startsWith('--rounds='))?.slice(9) ?? 0);
  await load(a);
  await load(b);
  for (let seed = Number(from); seed < Number(from) + Number(pairs); seed++) {
    const board = (['A', 'B', 'C'] as const)[seed % 3]!;
    const first: ArmyId = Math.floor(seed / 3) % 2 === 0 ? 'custodes' : 'orks';
    const { setup, factions } = lists ? settingFor(seed, lists === 'exam') : { setup: { board, first, seed } as GameSetup, factions: undefined };
    const one = playMatch(a, b, setup, rounds);
    const two = playMatch(b, a, setup, rounds);
    const long = looks.taken > 0 ? { looks: { ...looks } } : {};
    Object.assign(looks, { taken: 0, changed: 0, steps: 0 });
    // from the first version's side: its points and the other's, with each army
    console.log(JSON.stringify({ seed, board: setup.board, first: setup.first, ...(factions ? { factions } : {}), asCustodes: one.vp, asOrks: [two.vp[1], two.vp[0]], ended: one.ended && two.ended, ...(one.chance !== undefined && two.chance !== undefined ? { chance: [one.chance, 1 - two.chance].map((x) => Math.round(x * 1e4) / 1e4) } : {}), seconds: [Math.round(one.seconds), Math.round(two.seconds)], ...long }));
  }
}
