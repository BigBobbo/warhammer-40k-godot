// Games stopped at a moment worth looking at.
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import type { Room } from '@w40k/net';
import { createBrain, NewAiSeat } from '../../src/index.ts';
import type { Seat } from '../../src/index.ts';
import { newRoom } from './game.ts';
import { roomHost } from './play.ts';
import { randomRoster } from './roster.ts';

/** Two random lists at the first Movement phase. */
export function atMovement(seed: number): Room {
  const room = newRoom({ board: 'B', first: 'custodes', seed, lists: [randomRoster('marines', seed), randomRoster('orks', seed)] }, true);
  room.start();
  const seats = ([1, 2] as const).map((seat: Seat) => ({ ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: seat })), host: roomHost(room, seat) }));
  while (Number(room.state.meta.phase) !== Phase.MOVEMENT || room.openDecisions().length > 0) assert.ok(seats.some((s) => s.ai.act(s.host)));
  return room;
}
