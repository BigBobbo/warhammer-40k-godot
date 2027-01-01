// What people play against (src/best.ts) is what won its matches: the trained setup and movement models score the deployments and the moves in both versions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestParts, createBrain, NewAiSeat } from '../src/index.ts';
import type { BrainOptions, Seat, Step } from '../src/index.ts';
import { version } from '../scripts/match.ts';
import { newRoom } from './support/game.ts';
import { roomHost } from './support/play.ts';

const PROVEN = 'blend:0.5:weights/judge-3.json+lean:weights/leanings-1.json+move:weights/general-movement-3.json+set:weights/general-setup-1.json:2';

/** The first `n` steps of a game. */
function steps(parts: (seat: Seat, data: unknown) => Partial<BrainOptions>, n: number): string[] {
  const room = newRoom({ board: 'A', first: 'orks', seed: 77 }, true);
  room.start();
  const out: string[] = [];
  const seats = ([1, 2] as const).map((seat) => ({ ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: 770 + seat, ...parts(seat, room.ctx.data) }), (s: Step) => out.push(`${seat} ${s.by} ${s.label} ${s.chance.toFixed(6)}`)), host: roomHost(room, seat) }));
  while (out.length < n && seats.some((s) => s.ai.act(s.host)));
  return out.slice(0, n);
}

test('the quick version plays step for step like the one that passed the checks', () => {
  const mine = steps(() => bestParts(), 60);
  assert.ok(mine.filter((s) => / movement /.test(s)).length >= 10, 'the steps reach the Movement phase');
  assert.deepEqual(mine, steps((seat, data) => version(PROVEN, data, 770 + seat), 60));
  assert.ok(bestParts().experts?.movement?.name.includes('general movement model'));
  assert.ok(mine.filter((s) => / setup /.test(s)).length >= 10, 'and it deployed');
  assert.ok(bestParts().experts?.setup, 'the setup expert is the one with the trained model');
});

test('the version that thinks ahead plays step for step like the one that won its match', () => {
  const mine = steps((seat, data) => bestParts({ data: data as never, seed: 770 + seat }), 42);
  assert.ok(mine.filter((s) => / movement /.test(s)).length >= 1, 'the steps reach the Movement phase');
  assert.deepEqual(mine, steps((seat, data) => version(`${PROVEN}+think:4x6`, data, 770 + seat), 42));
});
