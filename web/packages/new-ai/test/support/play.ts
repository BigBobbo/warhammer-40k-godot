// Plays a whole game in a net Room with the new AI in both seats (or only one, against a given opponent).
import type { Room } from '@w40k/net';
import { createBrain, NewAiSeat } from '../../src/index.ts';
import type { BrainOptions, Host, Seat, SeatStats, Step } from '../../src/index.ts';
import { newRoom } from './game.ts';
import type { GameSetup } from './game.ts';

type Dict = Record<string, any>;

export function roomHost(room: Room, seat: Seat, onSend?: (action: Dict, before: Dict, ok: boolean, reason: string) => void): Host {
  return {
    state: () => room.state,
    waitingOn: () => room.waitingOn(),
    questions: () => room.openDecisions().filter((d) => d.player === seat),
    send: (action) => {
      const before = onSend ? structuredClone(room.state as Dict) : {};
      const r = room.submit(seat, action) as Dict;
      onSend?.(action, before, Boolean(r.ok), String(r.reason ?? r.error ?? ''));
      return { ok: Boolean(r.ok), reason: String(r.reason ?? r.error ?? '') };
    },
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
  readonly brain?: (seat: Seat) => Partial<BrainOptions>;
  readonly onStep?: (seat: Seat, step: Step, room: Room) => void;
  readonly onSend?: (seat: Seat, action: Dict, before: Dict, room: Room, ok: boolean, reason: string) => void;
}

export function playGame(setup: GameSetup, o: PlayOptions = {}): Report {
  const t0 = performance.now();
  const room = newRoom(setup);
  room.start();
  const turnedDown: string[] = [];
  const make = (seat: Seat): { ai: NewAiSeat; host: Host } => ({
    ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: setup.seed * 10 + seat, onRefused: (x, why) => turnedDown.push(`${x.by} ${x.label} – ${why}`), ...o.brain?.(seat) }), (s) => o.onStep?.(seat, s, room)),
    host: roomHost(room, seat, o.onSend && ((a, b, ok, why) => o.onSend!(seat, a, b, room, ok, why))),
  });
  const seats = { 1: make(1), 2: make(2) };
  let actions = 0;
  while (!room.gameOver && actions < (o.limit ?? 6000)) {
    const a = seats[1].ai.act(seats[1].host);
    const b = !a && seats[2].ai.act(seats[2].host);
    if (!a && !b) break;
    actions++;
  }
  const s = room.state as Dict;
  return {
    room, ended: Boolean(s.meta.game_ended), actions, round: Number(s.meta.battle_round),
    vp: { 1: Number(s.players['1'].vp), 2: Number(s.players['2'].vp) }, stats: { 1: seats[1].ai.stats, 2: seats[2].ai.stats }, turnedDown, seconds: (performance.now() - t0) / 1000,
  };
}
