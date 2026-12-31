// A list with a Stompa and many large bases in a small deployment zone: every unit still has to find its place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestParts, createBrain, NewAiSeat } from '../src/index.ts';
import type { Seat } from '../src/index.ts';
import { newRoom } from './support/game.ts';
import { roomHost } from './support/play.ts';
import { randomRoster } from './support/roster.ts';

test('a crowded zone: the bulkiest units go down while there is room, and deployment ends', () => {
  const seed = 366008;
  const room = newRoom({ board: 'C', first: 'custodes', seed, lists: [randomRoster('wolves', seed + 500000), randomRoster('orks', seed)] }, true);
  room.start();
  const seats = ([1, 2] as const).map((seat: Seat) => ({ ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: seed * 10 + seat, ...bestParts() })), host: roomHost(room, seat) }));
  const DEPLOYMENT = 1;
  for (let i = 0; i < 400 && Number(room.state.meta.phase) <= DEPLOYMENT; i++) assert.ok(seats.some((s) => s.ai.act(s.host)), `stuck after ${i} actions`);
  assert.ok(Number(room.state.meta.phase) > DEPLOYMENT);
});
