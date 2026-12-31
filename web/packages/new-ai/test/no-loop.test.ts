// A default answer that changes nothing (DISEMBARK_UNIT only opens a window) is not given over and over: another one comes next.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrain, type Expert } from '../src/index.ts';
import { settingFor } from '../scripts/practice.ts';
import { newRoom } from './support/game.ts';

test('the same default answer is not given twice while others are left', () => {
  const { setup } = settingFor(1_200_007);
  const room = newRoom(setup, true);
  room.start();
  const none: Expert = { name: 'none', suggest: () => [] };
  const seat = Number(room.waitingOn());
  const brain = createBrain({ data: room.ctx.data as never, seat: seat as never, seed: 1, experts: { setup: none } as never });
  const given = Array.from({ length: 6 }, () => brain.next(room.state as never)).map((s) => { assert.equal(s?.fallback, true); return JSON.stringify(s!.actions); });
  assert.ok(new Set(given).size > 1, given.join('\n'));
});
