// Plays the new AI against itself and writes down what a learned judge needs (design section 7): the picture at many
// moments of each game (src/judge/features.ts) and how the game ended.
//   node scripts/selfplay.ts <out folder> <first seed> <games> [--judge=<weights.json>] [--foe=<weights.json>|hand] [--stop=<file>]
// `--foe`: the other seat's judge, in turn seat 1 and seat 2, for games against an older version or the trap finder.
// One gzipped JSON file per game. The board, the seats and how much the players improvise follow from the seed.
// The actions are kept too, so that a game can be played again (`replay`) when the list of numbers changes.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Room } from '@w40k/net';
import { controller, createJudge } from '../src/judge/index.ts';
import type { Judge } from '../src/judge/index.ts';
import { custodesSeat, features } from '../src/judge/features.ts';
import { createLearnedJudge } from '../src/judge/learned.ts';
import { readWorld } from '../src/facts/world.ts';
import type { World } from '../src/facts/world.ts';
import { tableOf } from '../src/facts/table.ts';
import { createBrain, NewAiSeat, redact } from '../src/index.ts';
import type { BrainOptions, Host, Seat } from '../src/index.ts';
import { newRoom } from '../test/support/game.ts';
import type { GameSetup } from '../test/support/game.ts';
import { roomHost } from '../test/support/play.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

/** One moment: where in the game, and the picture. */
export interface Moment { readonly step: number; readonly round: number; readonly phase: number; readonly turn: number; readonly lead: number; readonly x: string }
export interface GameRecord {
  readonly setup: GameSetup;
  readonly noise: readonly [number, number];
  readonly custodes: Seat;
  readonly ended: boolean;
  /** Victory points of the Custodes and the Orks. */
  readonly vp: readonly [number, number];
  readonly primary: readonly [number, number];
  /** At the end of each player turn: round, turn, points and who holds each objective (by id). */
  readonly turns: readonly Dict[];
  /** Units alive at the end. */
  readonly alive: readonly string[];
  readonly moments: readonly Moment[];
  readonly actions: readonly (readonly [Seat, Dict | null, Dict])[];
  readonly seconds: number;
}

/** A small generator, so that a seed always gives the same setting. */
function dice(seed: number): () => number {
  let a = (seed * 2654435761) >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function settingOf(seed: number): { setup: GameSetup; noise: [number, number] } {
  const r = dice(seed);
  const board = (['A', 'B', 'C'] as const)[seed % 3]!;
  const first = Math.floor(seed / 3) % 2 === 0 ? 'custodes' : 'orks';
  // most games by the book, some with players that improvise, a few with one that improvises more than the other
  const k = r();
  const level = k < 0.4 ? 0 : k < 0.75 ? 0.008 : 0.025;
  const noise: [number, number] = r() < 0.8 ? [level, level] : r() < 0.5 ? [0, level] : [level, 0];
  return { setup: { board, first, seed }, noise };
}

const bytes = (f: Float32Array): string => Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString('base64');

/** Reads the picture on the table, as either player sees it (nothing hidden is in it). */
export function lookAt(room: Room, before?: World): World {
  const seen = redact(room.state, 1);
  return readWorld(room.ctx, seen, tableOf(seen.board as Dict), before);
}

export function playAndRecord(seed: number, brain: (seat: Seat) => Partial<BrainOptions> = () => ({})): GameRecord {
  const t0 = performance.now();
  const { setup, noise } = settingOf(seed);
  const pick = dice(seed + 7e6);
  const room = newRoom(setup, true);
  room.start();
  const actions: [Seat, Dict | null, Dict][] = [];
  const seats = ([1, 2] as const).map((seat: Seat) => {
    const h = roomHost(room, seat);
    const host: Host = { ...h, send: (a) => { actions.push([seat, null, a]); return h.send(a); }, answer: (q, a) => { actions.push([seat, { id: q.id }, a]); return h.answer(q, a); } };
    return { ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: seed * 10 + seat, noise: noise[seat - 1], ...brain(seat) })), host };
  });
  const moments: Moment[] = [];
  const turns: Dict[] = [];
  let world: World | undefined;
  let custodes: Seat | 0 = 0;
  let phase = '';
  let turn = '';
  const state = room.state as Dict;
  const points = (s: Seat): number => Number(state.players[String(s)].vp ?? 0);
  while (!state.meta.game_ended && actions.length < 6000) {
    const p = Number(state.meta.phase);
    const [now, t] = [`${state.meta.battle_round}-${state.meta.active_player}-${p}`, `${state.meta.battle_round}-${state.meta.active_player}`];
    // every change of phase, and about one step in ten
    if (p >= 1 && (now !== phase || pick() < 0.1)) {
      world = lookAt(room, world);
      custodes ||= custodesSeat(world);
      if (t !== turn && turn !== '' && p >= 6) turns.push({ after: turn, vp: [points(1), points(2)], hold: Object.fromEntries(world.table.objectives.map((o) => [o.id, controller(world!, o)])) });
      const x = features(world);
      if (x) moments.push({ step: actions.length, round: world.round, phase: p, turn: world.turn, lead: custodes === 1 ? points(1) - points(2) : points(2) - points(1), x: bytes(x) });
      phase = now;
      if (p >= 6) turn = t;
    }
    if (!seats.some((s) => s.ai.act(s.host))) break;
  }
  const c = (custodes || 1) as Seat;
  const o: Seat = c === 1 ? 2 : 1;
  const primary = (s: Seat): number => Number(state.players[String(s)].primary_vp ?? 0);
  return {
    setup, noise, custodes: c, ended: Boolean(state.meta.game_ended), vp: [points(c), points(o)], primary: [primary(c), primary(o)], turns,
    alive: Object.values(state.units as Dict).filter((u: Dict) => u.models.some((m: Dict) => m.alive !== false)).map((u: Dict) => String(u.id)),
    moments, actions, seconds: (performance.now() - t0) / 1000,
  };
}

/** Plays a recorded game again, action by action; `look` sees the room before each one. */
export function replay(g: GameRecord, look: (room: Room, step: number) => void): Room {
  const room = newRoom(g.setup, true);
  room.start();
  g.actions.forEach(([seat, q, a], i) => { look(room, i); if (q) room.decide(seat, String(q.id), a); else room.submit(seat, a); });
  return room;
}

export const readGame = (file: string): GameRecord => JSON.parse(gunzipSync(readFileSync(file)).toString()) as GameRecord;

if (import.meta.main) {
  const [out = '', from = '1', games = '1'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const opt = (name: string): string | undefined => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const stop = opt('stop');
  const load = (f: string | undefined): Judge => (f && f !== 'hand' ? createLearnedJudge(JSON.parse(readFileSync(f, 'utf8')) as never) : createJudge());
  const judge = load(opt('judge'));
  const foe = opt('foe') ? load(opt('foe')) : judge;
  mkdirSync(out, { recursive: true });
  for (let seed = Number(from); seed < Number(from) + Number(games); seed++) {
    if (stop && existsSync(stop)) break;
    const file = `${out}/g${String(seed).padStart(6, '0')}.json.gz`;
    if (existsSync(file)) continue;
    try {
      const g = playAndRecord(seed, (seat) => ({ judge: (seat === 1) === (Math.floor(seed / 6) % 2 === 0) ? judge : foe }));
      writeFileSync(`${file}.part`, gzipSync(JSON.stringify(g)));
      renameSync(`${file}.part`, file);
      console.log(`${seed} ${g.setup.board} ${g.setup.first} noise ${g.noise.join('/')} ${g.ended ? '' : 'NOT COMPLETE '}C${g.vp[0]} O${g.vp[1]} ${g.moments.length} moments ${g.actions.length} actions ${g.seconds.toFixed(1)}s`);
    } catch (e) { console.log(`${seed} THREW ${String((e as Error).stack).slice(0, 400)}`); }
  }
}
