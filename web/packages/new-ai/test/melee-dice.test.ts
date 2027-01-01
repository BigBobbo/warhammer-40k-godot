// Every strike the AI orders must roll its dice. The dice step once found none of the models the AI named, and nothing complained.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBrain, NewAiSeat } from '../src/index.ts';
import type { Seat } from '../src/index.ts';
import { quickMovement } from '../src/experts/movement.ts';
import { newRoom } from './support/game.ts';
import type { GameSetup } from './support/game.ts';
import { roomHost } from './support/play.ts';

test('no melee weapon the AI orders is left without dice, and none is counted twice', () => {
  let rolled = 0;
  const wrong: string[] = [];
  for (const [board, first, seed] of [['A', 'custodes', 41], ['B', 'orks', 42], ['C', 'custodes', 43]] as const) {
    const room = newRoom({ board, first, seed } as GameSetup, true);
    const hear = (m: unknown): void => {
      const text = String(typeof m === 'function' ? (m as () => unknown)() : m);
      if (/No valid attacking models/.test(text)) wrong.push(`seed ${seed}: ${text}`);
      if (Number(room.state.meta.phase) === 10 && /To Hit:/.test(text)) rolled++;
    };
    (room.ctx as unknown as { logger: unknown }).logger = { debug: hear, info: hear, warn: hear, error: hear };
    room.start();
    const seats = ([1, 2] as const).map((seat: Seat) => {
      const host = roomHost(room, seat);
      const send = host.send.bind(host);
      // what is waiting for its dice just before they are rolled: each weapon of a unit once per target
      host.send = ((a: { type?: string }) => {
        const r = send(a as never);
        if (a.type === 'CONFIRM_AND_RESOLVE_ATTACKS') {
          const mine = ordered.splice(0);
          if (new Set(mine).size !== mine.length) wrong.push(`seed ${seed}: ordered twice ${mine.join()}`);
        } else if (a.type === 'ASSIGN_ATTACKS') {
          const x = a as unknown as { unit_id: string; weapon_id: string; target_id: string; attacking_models: string[] };
          ordered.push(`${x.unit_id}|${x.weapon_id}|${x.target_id}`);
          if (!/_melee$/.test(x.weapon_id) || !x.attacking_models.every((m) => /^\d+$/.test(m))) wrong.push(`seed ${seed}: ${JSON.stringify(x)}`);
        }
        return r;
      }) as typeof host.send;
      const ordered: string[] = [];
      return { ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: seed * 10 + seat, experts: { movement: quickMovement() } })), host };
    });
    for (let n = 0; !room.state.meta.game_ended && n < 6000 && seats.some((s) => s.ai.act(s.host)); n++);
    assert.ok(room.state.meta.game_ended, `seed ${seed} did not end`);
  }
  assert.deepEqual(wrong, []);
  assert.ok(rolled > 0, 'no melee dice in three games: the test proves nothing');
});
