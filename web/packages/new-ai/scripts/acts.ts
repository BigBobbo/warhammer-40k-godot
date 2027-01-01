// The teacher of the shooting, fight and command models (.llm/new-ai-phase-models.md): plays the new AI against itself, two random lists a game, and
// at some decisions of one phase takes several possible moves (which ones, the phase says: scripts/acts/<phase>.ts) and plays each of them out to the
// end of the enemy's next turn, with the same dice. Written down: the game, so that every position can be built again (scripts/deal-acts.ts), each move as
// a plan, today's score for it, and what every play-out came to. Like practice games it only fits the engine it was played with.
//   node scripts/acts.ts <out folder> <first seed> <games> --phase=shooting|fight|command --judge=<judge> [--exam|--default] [--share=0.2] [--mix=3,2,2] [--dice=2] [--turns=<n>] [--danger] [--stop=<file>]
// `--mix`: how many of each: today's best, others of the list, legal ones that are not on it; doing nothing always comes along where the phase has it.
// `--turns`: how many turns a play-out lasts; without it to the end of the enemy's next turn: two, or three when the question comes in the enemy's turn.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import type { Decision } from '@w40k/net';
import { createBrain, createJudge, createLeaning, FIRST_TEAM, imagineTurn, NewAiSeat, redact } from '../src/index.ts';
import type { Expert, ExpertTeam, Host, Look, Option, Seat } from '../src/index.ts';
import { quickMovement } from '../src/experts/movement.ts';
import { tableOf } from '../src/facts/table.ts';
import { readWorld } from '../src/facts/world.ts';
import { custodesSeat } from '../src/judge/features.ts';
import { keyOf } from '../src/leanings.ts';
import { ACTS } from '../src/acts/index.ts';
import { asJudged } from '../src/acts/part.ts';
import type { ActPhase, Plan } from '../src/models/general-action.ts';
import { Rules } from '../src/rules.ts';
import { newRoom } from '../test/support/game.ts';
import { roomHost } from '../test/support/play.ts';
import { HOOKS } from './acts/index.ts';
import { judgeOf } from './match.ts';
import { codeOfNow, print, settingFor } from './practice.ts';
import { settingOf } from './selfplay.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

/** One move: where the idea came from, the plan, today's score (nudges and all; -1: not on today's list), the judge's alone, and per play-out the
 *  win chance at the end of every turn. */
export interface TriedAct { readonly from: string; readonly plan: Plan; readonly now: number; readonly judge: number; readonly v: readonly (readonly number[])[] }
/** `step`: how many actions of the game came before it. */
export interface ActDecision { readonly step: number; readonly seat: Seat; readonly round: number; readonly unit: string | null; readonly type: string; readonly listed: number; readonly moves: readonly TriedAct[] }
export interface ActGame { readonly seed: number; readonly phase: ActPhase; readonly commit: string; readonly exam: boolean; readonly standard: boolean; readonly lists: string; readonly judge: string; readonly factions: readonly string[]; readonly vp: readonly number[]; readonly actions: readonly (readonly [Seat, Dict | null, Dict])[]; readonly decisions: readonly ActDecision[] }

if (import.meta.main) {
  const [out = '', from = '1', games = '1'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const opt = (name: string, or = ''): string => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? or;
  const has = (name: string): boolean => process.argv.includes(`--${name}`);
  const phase = opt('phase') as ActPhase;
  const hook = HOOKS[phase];
  if (!hook) throw new Error(`--phase=${Object.keys(HOOKS).join('|')}`);
  const danger = has('danger');
  const share = Number(opt('share', '0.2'));
  const [first = 3, grid = 2, chance = 2] = opt('mix', '3,2,2').split(',').map(Number);
  const nDice = Number(opt('dice', '2'));
  const judge = judgeOf(opt('judge', 'hand'));
  const commit = codeOfNow();
  const lean = createLeaning(JSON.parse(readFileSync(new URL('../weights/leanings-1.json', import.meta.url), 'utf8')) as never);
  const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;
  const r5 = (x: number): number => Math.round(x * 1e5) / 1e5;
  mkdirSync(out, { recursive: true });

  for (let seed = Number(from); seed < Number(from) + Number(games); seed++) {
    if (opt('stop') && existsSync(opt('stop'))) break;
    const file = `${out}/p${String(seed).padStart(7, '0')}.json.gz`;
    if (existsSync(file)) continue;
    const t0 = performance.now();
    const [exam, standard] = [has('exam'), has('default')];
    const { setup, noise, factions } = standard ? { ...settingOf(seed), factions: ['default', 'default'] } : settingFor(seed, exam);
    const actions: [Seat, Dict | null, Dict][] = [];
    const room = newRoom(setup, true);
    room.start();
    const data = room.ctx.data as never;
    const decisions: ActDecision[] = [];
    let s = (seed % 2147483646) + 1;
    const random = (): number => (s = (s * 48271) % 2147483647) / 2147483647;
    for (let i = 0; i < 5; i++) random();
    let playing = 0;

    /** What the judge, and what today's brain, makes of an option. */
    const plain = (look: Look, o: Option): number => o.outcomes.reduce((q, x) => q + x.p * look.judge.winChance(x.world, look.seat), 0);
    const nudged = (look: Look) => (o: Option): number => {
      const c = custodesSeat(look.world);
      const army = c === 0 ? '' : c === look.seat ? 'custodes' : 'orks';
      const [times, add] = army === '' ? [1, 0] : [1 + lean.bonus(`${army}|${o.by}`), lean.add(keyOf(army, o.by, o.label))];
      return o.outcomes.reduce((q, x) => q + x.p * (look.judge.winChance(x.world, look.seat) + (x.bonus ?? 0) * times), 0) + add;
    };
    const legal = (look: Look) => (o: Option): Option | null => {
      const exact = o.finish ? o.finish() : o;
      if (!exact || exact.actions.length === 0) return null;
      const run = look.rules.rehearse(exact.actions);
      return run.ok ? { ...exact, actions: exact.actions.slice(0, run.played), finish: undefined } : null;
    };
    /** Plays an option out with each of the throws: the win chance at the end of every turn. */
    const playOut = (look: Look, question: Decision | null, base: number, own: Partial<ExpertTeam> = {}) => {
      const { seat, rules: { state } } = look;
      const turns = Number(opt('turns', look.world.turn === seat ? '2' : '3'));
      const winning = (end: Dict): number => {
        if (end.meta.game_ended) { const [x, y] = [Number(end.players[String(seat)].vp), Number(end.players[String(3 - seat)].vp)]; return x > y ? 1 : x < y ? 0 : 0.5; }
        const seen = redact(end as never, seat);
        return judge.winChance(readWorld(new Rules(data, seen).ctx, seen, tableOf((seen as Dict).board as Dict), undefined, danger), seat);
      };
      return (o: Option): number[][] => Array.from({ length: nDice }, (_x, d) => {
        const ends: number[] = [];
        const end = imagineTurn(state, { data, dice: base + d, turns, byUnit: hook.byUnit ?? false, ...(question ? { questions: [question] } : {}),
          first: { seat, step: { actions: o.actions, by: o.by, label: o.label, chance: 0, fallback: false } },
          onTurnEnd: (q) => { if (ends.length < turns) ends.push(winning(q as Dict)); }, brain: (s) => ({ judge: createJudge(), lean, danger, experts: { movement: quickMovement(), ...(s === seat ? own : {}) } }) });
        // the battle ended before that, or the play-out did
        while (ends.length < turns) ends.push(winning(end.state as Dict));
        return ends.map(r4);
      });
    };

    const seats = ([1, 2] as const).map((seat: Seat) => {
      const h = roomHost(room, seat);
      const done = new Set<string>();
      let turn = '';
      const consider = (look: Look, question: Decision | null): void => {
        const now = `${look.world.round} ${look.world.turn}`;
        if (now !== turn) { turn = now; done.clear(); }
        // a battle that is as good as over teaches nothing
        const odds = look.judge.winChance(look.world, seat);
        if (odds < 0.04 || odds > 0.96) return;
        const lesson = hook.consider({ look, seat, question, today: nudged(look), legal: legal(look), random, due: (name) => { if (done.has(name)) return false; done.add(name); return random() < share; }, mix: { first, grid, random: chance } });
        if (!lesson) return;
        const t1 = performance.now();
        const play = playOut(look, question, Math.floor(random() * 1e9), lesson.experts);
        decisions.push({ step: actions.length, seat, round: look.world.round, unit: lesson.unit, type: lesson.type, listed: lesson.listed, moves: lesson.moves.map((m): TriedAct => ({ from: m.from, plan: m.plan, now: r5(m.now), judge: r5(plain(look, asJudged(look, ACTS[phase].card, m))), v: play(m.option) })) });
        playing += performance.now() - t1;
      };
      /** Today's expert, whose decisions are looked at before it makes them: every one of this phase's, and the questions the model claims elsewhere. */
      const watched = (e: Expert, own: boolean): Expert => ({ ...e, ...(own ? { suggest: (look) => { consider(look, null); return e.suggest(look); } } : {}), ...(e.answer ? { answer: (look, d) => { if (own || hook.claims?.(d, look.world)) consider(look, d); return e.answer!(look, d); } } : {}) });
      const team = { ...FIRST_TEAM, movement: quickMovement() };
      const experts = Object.fromEntries(Object.entries(team).map(([k, e]) => [k, watched(e, k === phase)]));
      const host = { ...h, send: (x: Dict) => { actions.push([seat, null, x]); return h.send(x); }, answer: (q: { id: unknown }, x: Dict) => { actions.push([seat, { id: q.id }, x]); return h.answer(q as never, x); } } as Host;
      // the game between the lessons: one unit's moves at a time instead of everyone's before every move, several times faster
      return { ai: new NewAiSeat(createBrain({ data, seat, seed: seed * 10 + seat, judge, lean, danger, noise: noise[seat - 1], experts })), host };
    });
    try { for (let n = 0; !room.state.meta.game_ended && n < 6000 && seats.some((x) => x.ai.act(x.host)); n++); } catch (e) { console.log(`${seed} THREW ${String((e as Error).stack).slice(0, 600)}`); continue; }
    if (decisions.length === 0) continue;
    const vp = Object.values(room.state.players as Dict).map((q) => Number((q as Dict).vp));
    const game: ActGame = { seed, phase, commit, exam, standard, lists: print(setup), judge: opt('judge', 'hand').replace(/[^:]*\//g, ''), factions, vp, actions, decisions };
    writeFileSync(`${file}.part`, gzipSync(JSON.stringify(game), { level: 9 }));
    renameSync(`${file}.part`, file);
    console.log(`${seed} ${decisions.length} decisions, ${decisions.reduce((a, d) => a + d.moves.length, 0)} moves, ${((performance.now() - t0) / 1000).toFixed(0)}s (${(playing / 1000).toFixed(0)}s of it play-outs), vp ${vp.join('-')}`);
  }
}
