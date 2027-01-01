// End of a turn with a split unit on both sides (03.03): the game asks each player about their own units, and goes on. In the web
// game it once asked only one of them, and the game stood still.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { createBrain, NewAiSeat } from '../src/index.ts';
import type { Seat } from '../src/index.ts';
import { quickMovement } from '../src/experts/movement.ts';
import { newRoom } from './support/game.ts';
import { roomHost } from './support/play.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

test('split units of both players at the end of one turn: each seat answers for its own', () => {
  const room = newRoom({ board: 'A', first: 'orks', seed: 41 }, true);
  room.start();
  const said: Obj[] = [];
  const seats = ([1, 2] as const).map((seat: Seat) => ({ ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: seat, experts: { movement: quickMovement() } })), host: roomHost(room, seat, (a) => said.push(a)) }));
  const until = (done: () => boolean): void => { let n = 0; while (!done() && n++ < 1500 && seats.some((s) => s.ai.act(s.host))); };
  const s = room.state as Obj;
  until(() => Number(s.meta.phase) === Phase.SCORING);
  const turn = `${s.meta.battle_round}-${s.meta.active_player}`;
  // one model of a unit on each side ends the turn far from the others
  const far: string[] = [];
  for (const owner of [1, 2]) {
    const u = Object.values(s.units as Obj).find((x: Obj) => x.owner === owner && x.models.length >= 3 && x.models.every((m: Obj) => m.alive && m.position) && !x.embarked_in) as Obj;
    u.models.at(-1).position = { x: owner === 1 ? 60 : 1700, y: 1200 };
    far.push(String(u.id));
  }
  said.length = 0;
  until(() => `${s.meta.battle_round}-${s.meta.active_player}` !== turn);
  assert.notEqual(`${s.meta.battle_round}-${s.meta.active_player}`, turn, 'the next turn begins');
  const gone = said.filter((a) => a.type === 'REMOVE_MODEL_FOR_COHERENCY');
  for (const [i, id] of far.entries()) assert.ok(gone.some((a) => a.unit_id === id && Number(a.player) === i + 1), `player ${i + 1} takes a model from ${id}`);
  assert.ok(gone.every((a) => Number(s.units[a.unit_id].owner) === Number(a.player)), 'nobody touches the other player\'s models');
  assert.deepEqual(seats.flatMap((x) => x.ai.stats.refused), []);
});
