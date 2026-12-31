// Plays a whole game in a net Room with the new AI in both seats (or only one, against a given opponent).
import type { Room } from '@w40k/net';
import { createBrain, NewAiSeat } from '../../src/index.ts';
import type { BrainOptions, Host, Seat, SeatStats, Step } from '../../src/index.ts';
import { newRoom } from './game.ts';
import type { GameSetup } from './game.ts';
import { answerTo, questionsOf, waitingFor } from '../../src/one-device.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

export type Heard = (action: Dict, before: Dict, ok: boolean, reason: string) => void;

export function roomHost(room: Room, seat: Seat, onSend?: Heard): Host {
  const sent = (action: Dict, run: () => unknown): { ok: boolean; reason: string } => {
    const before = onSend ? structuredClone(room.state as Dict) : {};
    const r = run() as Dict;
    const out = { ok: Boolean(r.ok), reason: String(r.reason ?? r.error ?? '') };
    onSend?.(action, before, out.ok, out.reason);
    return out;
  };
  return {
    state: () => room.state,
    waitingOn: () => waitingFor(room),
    questions: () => questionsOf(room, seat),
    send: (action) => sent(action, () => room.submit(seat, action)),
    answer: (q, action) => sent(action, () => answerTo(room, seat, q, action)),
  };
}

export interface Report {
  readonly room: Room;
  readonly ended: boolean;
  readonly actions: number;
  readonly round: number;
  readonly vp: Record<Seat, number>;
  readonly stats: Record<Seat, SeatStats>;
  /** Options an expert offered that its own rehearsal turned down. */
  readonly turnedDown: string[];
  readonly seconds: number;
}

export interface PlayOptions {
  readonly limit?: number;
  /** Replace both players with new ones, who know only what is on the table, after every so many actions. */
  readonly swapEvery?: number;
  readonly brain?: (seat: Seat, data: unknown) => Partial<BrainOptions>;
  readonly onStep?: (seat: Seat, step: Step, room: Room) => void;
  readonly onSend?: (seat: Seat, action: Dict, before: Dict, room: Room, ok: boolean, reason: string) => void;
}

export function playGame(setup: GameSetup, o: PlayOptions = {}): Report {
  const t0 = performance.now();
  const room = newRoom(setup);
  room.start();
  const turnedDown: string[] = [];
  const make = (seat: Seat): { ai: NewAiSeat; host: Host } => ({
    ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: setup.seed * 10 + seat, onRefused: (x, why) => turnedDown.push(`${x.by} ${x.label} – ${why}`), ...o.brain?.(seat, room.ctx.data) }), (s) => o.onStep?.(seat, s, room)),
    host: roomHost(room, seat, o.onSend && ((a, b, ok, why) => o.onSend!(seat, a, b, room, ok, why))),
  });
  let seats = { 1: make(1), 2: make(2) };
  const total: Record<Seat, SeatStats> = { 1: { ...seats[1].ai.stats }, 2: { ...seats[2].ai.stats } };
  const swap = (): void => {
    for (const p of [1, 2] as const) {
      const [t, n] = [total[p], seats[p].ai.stats];
      total[p] = { steps: t.steps + n.steps, actions: t.actions + n.actions, fallbacks: t.fallbacks + n.fallbacks, refused: [...t.refused, ...n.refused], last: n.last };
    }
    seats = { 1: make(1), 2: make(2) };
  };
  let actions = 0;
  let last = '';
  let same = 0;
  while (!room.state.meta.game_ended && actions < (o.limit ?? 6000)) {
    const a = seats[1].ai.act(seats[1].host);
    const b = !a && seats[2].ai.act(seats[2].host);
    if (!a && !b) break;
    if (seats[1].ai.stats.refused.length + seats[2].ai.stats.refused.length > 60) break; // going round in circles
    actions++;
    const now = `${JSON.stringify(room.state.meta)}|${seats[1].ai.stats.last}|${seats[2].ai.stats.last}`;
    same = now === last ? same + 1 : 0;
    last = now;
    if (same > 20) break; // the same answer again and again: the game is not moving
    if (o.swapEvery && actions % o.swapEvery === 0) swap();
  }
  swap();
  const s = room.state as Dict;
  return {
    room, ended: Boolean(s.meta.game_ended), actions, round: Number(s.meta.battle_round),
    vp: { 1: Number(s.players['1'].vp), 2: Number(s.players['2'].vp) }, stats: total, turnedDown, seconds: (performance.now() - t0) / 1000,
  };
}
