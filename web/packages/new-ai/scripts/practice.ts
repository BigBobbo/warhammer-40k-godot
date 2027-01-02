// Practice games between all kinds of lists, for the general models: every action is kept, so that a game can be played again
// (`fromLine`, then scripts/selfplay.ts `replay`) and any picture read from it later. One gzipped JSON file per game, about 30 KB.
//   node scripts/practice.ts <out folder> <first seed> <games> [--stop=<file>] [--exam]
// Lists: mostly random against random (Custodes, Orks, Space Marines), some with one or both of the two default lists. Units
// kept for the exam (test/support/roster.ts isExamUnit) and all Space Wolves never play here; --exam plays only with those.
// The actions only fit the engine they were played with: the commit is written down.
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { controller } from '../src/judge/index.ts';
import type { World } from '../src/facts/world.ts';
import { bestParts, createBrain, NewAiSeat } from '../src/index.ts';
import type { Host, Seat } from '../src/index.ts';
import { ARMIES, newRoom } from '../test/support/game.ts';
import type { ArmyId, GameSetup, ListOf, OtherBoard } from '../test/support/game.ts';
import { roomHost } from '../test/support/play.ts';
import { datasheets, dice, isExamUnit, randomRoster } from '../test/support/roster.ts';
import type { Faction } from '../test/support/roster.ts';
import { lookAt } from './selfplay.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

/** One moment: the number of actions before it, round, phase, whose turn, points of seats 1 and 2. */
export type Moment = readonly [number, number, number, number, number, number];
export interface Practice {
  readonly seed: number;
  readonly commit: string;
  /** The setup follows from the seed (settingFor); what the files hold instead of it: a fingerprint of the two lists. */
  readonly setup: GameSetup;
  readonly exam: boolean;
  readonly noise: readonly [number, number];
  readonly factions: readonly [string, string];
  readonly ended: boolean;
  readonly vp: readonly [number, number];
  readonly turns: readonly Dict[];
  readonly moments: readonly Moment[];
  readonly actions: readonly (readonly [Seat, Dict | null, Dict])[];
  readonly seconds: number;
}

/** The five force dispositions, in the order the official boards name them. */
const MISSIONS = ['take_and_hold', 'purge_the_foe', 'disruption', 'priority_assets', 'reconnaissance'] as const;

/** The lists and the setting follow from the seed. */
export function settingFor(seed: number, exam = false): { setup: GameSetup; noise: [number, number]; factions: [string, string] } {
  const r = dice(seed * 2654435761);
  // three games in four on the boards of the default mission pairing, the others anywhere, so that the mission cards mean something
  const pair = [Math.floor(r() * 5), Math.floor(r() * 5)].sort().map((i) => MISSIONS[i]);
  const board = r() < 0.75 ? (['A', 'B', 'C'] as const)[seed % 3] : (`${pair[0]}_vs_${pair[1]}_${'abc'[seed % 3]}` as OtherBoard);
  const points = r() < 0.12 ? 1000 : 2000;
  const army = (at: number): { faction: string; list: ListOf } => {
    const known: Faction[] = ['custodes', 'orks', 'marines'];
    if (!exam && r() < 0.15) { const id: ArmyId = r() < 0.5 ? 'custodes' : 'orks'; return { faction: id, list: ARMIES[id].file }; }
    // the exam: half Space Wolves, half lists with some of the units nobody has practised with
    const faction = exam && r() < 0.5 ? 'wolves' : known[Math.floor(r() * 3)];
    const secret = exam && faction !== 'wolves' ? datasheets(faction).filter(isExamUnit).sort(() => r() - 0.5).slice(0, 3) : [];
    return { faction, list: randomRoster(faction, seed * 2 + at, exam ? { points, need: secret } : { points, without: isExamUnit }) };
  };
  const [a, b] = [army(0), army(1)];
  const k = r();
  const level = k < 0.4 ? 0 : k < 0.75 ? 0.008 : 0.025;
  const noise: [number, number] = r() < 0.8 ? [level, level] : r() < 0.5 ? [0, level] : [level, 0];
  return { setup: { board, first: r() < 0.5 ? 'custodes' : 'orks', seed, lists: [a.list, b.list] }, noise, factions: [a.faction, b.faction] };
}

export const print = (g: GameSetup): string => createHash('sha256').update((g.lists ?? []).map((l) => (typeof l === 'string' ? l : l.text)).join('|')).digest('hex').slice(0, 12);
/** Are these the lists the game was played with? A made list carries the day it was made, which is the day the game was played: only that may differ. */
export function sameLists(g: GameSetup, lists: string): boolean {
  if (print(g) === lists) return true;
  const day = (ago: number): string => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
  const today = `"created_date":"${day(0)}"`;
  const texts = (g.lists ?? []).map((l) => (typeof l === 'string' ? l : l.text));
  if (!texts.some((x) => x.includes(today))) return false;
  for (let ago = 1; ago <= 60; ago++) {
    const then = `"created_date":"${day(ago)}"`;
    if (createHash('sha256').update(texts.map((x) => x.replace(today, then)).join('|')).digest('hex').slice(0, 12) === lists) return true;
  }
  return false;
}
/** A game as it is written down, one line of JSON. */
export const lineOf = (g: Practice): string => { const { setup, ...rest } = g; return JSON.stringify({ ...rest, lists: print(setup) }); };
/** And back. Only with the code it was played with: other list making gives other lists, and then this says so. */
export function fromLine(line: string): Practice {
  const { lists, ...rest } = JSON.parse(line) as Omit<Practice, 'setup'> & { lists: string };
  const { setup } = settingFor(rest.seed, rest.exam);
  if (!sameLists(setup, lists)) throw new Error(`game ${rest.seed} was played with other lists (code of ${rest.commit})`);
  return { ...rest, setup };
}

/** The commit of everything a game depends on. */
export const codeOfNow = (): string => execSync('git log -1 --format=%h -- ../engine/src ../board/src ../net/src ../sim/src src test/support scripts/practice.ts').toString().trim();

export function playPractice(seed: number, commit: string, exam = false): Practice {
  const t0 = performance.now();
  const { setup, noise, factions } = settingFor(seed, exam);
  const pick = dice(seed + 7e6);
  const room = newRoom(setup, true);
  room.start();
  const actions: [Seat, Dict | null, Dict][] = [];
  const seats = ([1, 2] as const).map((seat: Seat) => {
    const h = roomHost(room, seat);
    const host: Host = { ...h, send: (a) => { actions.push([seat, null, a]); return h.send(a); }, answer: (q, a) => { actions.push([seat, { id: q.id }, a]); return h.answer(q, a); } };
    return { ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: seed * 10 + seat, noise: noise[seat - 1], ...bestParts() })), host };
  });
  const moments: Moment[] = [];
  const turns: Dict[] = [];
  let world: World | undefined;
  let [phase, turn] = ['', ''];
  const state = room.state as Dict;
  const points = (s: Seat): number => Number(state.players[String(s)].vp ?? 0);
  let same = 0;
  while (!state.meta.game_ended && actions.length < 3000 && same < 40) {
    const p = Number(state.meta.phase);
    const [now, t] = [`${state.meta.battle_round}-${state.meta.active_player}-${p}`, `${state.meta.battle_round}-${state.meta.active_player}`];
    if (p >= 1 && (now !== phase || pick() < 0.12)) {
      if (t !== turn && turn !== '' && p >= 6) { world = lookAt(room, world); turns.push({ after: turn, vp: [points(1), points(2)], hold: Object.fromEntries(world.table.objectives.map((o) => [o.id, controller(world!, o)])) }); }
      moments.push([actions.length, Number(state.meta.battle_round), p, Number(state.meta.active_player), points(1), points(2)]);
      phase = now;
      if (p >= 6) turn = t;
    }
    const last = JSON.stringify(actions.at(-1));
    if (!seats.some((s) => s.ai.act(s.host))) break;
    same = JSON.stringify(actions.at(-1)) === last ? same + 1 : 0;
  }
  return { seed, commit, setup, exam, noise, factions, ended: Boolean(state.meta.game_ended), vp: [points(1), points(2)], turns, moments, actions, seconds: (performance.now() - t0) / 1000 };
}

if (import.meta.main) {
  const [out = '', from = '1', games = '1'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const stop = process.argv.find((a) => a.startsWith('--stop='))?.slice(7);
  const exam = process.argv.includes('--exam');
  const commit = codeOfNow();
  mkdirSync(out, { recursive: true });
  for (let seed = Number(from); seed < Number(from) + Number(games); seed++) {
    if (stop && existsSync(stop)) break;
    const file = `${out}/p${String(seed).padStart(7, '0')}.json.gz`;
    if (existsSync(file)) continue;
    try {
      const g = playPractice(seed, commit, exam);
      writeFileSync(`${file}.part`, gzipSync(lineOf(g), { level: 9 }));
      renameSync(`${file}.part`, file);
      console.log(`${seed} ${g.setup.board} ${g.factions.join('-')} ${g.ended ? '' : 'NOT COMPLETE '}${g.vp.join(':')} ${g.moments.length} moments ${g.actions.length} actions ${g.seconds.toFixed(0)}s`);
    } catch (e) { console.log(`${seed} THREW ${String((e as Error).stack).slice(0, 400)}`); }
  }
}
