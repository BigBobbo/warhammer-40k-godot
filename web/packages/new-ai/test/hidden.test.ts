// The AI never sees hidden information (design section 2): whatever is secret can change without the AI noticing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrain, redact } from '../src/index.ts';
import type { Seat } from '../src/index.ts';
import { Phase } from '@w40k/engine/state';
import { newRoom } from './support/game.ts';
import { playGame } from './support/play.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

/** The first `count` moments when `seat` has to decide in the phases asked for. */
function moments(seat: Seat, phases: readonly number[], limit: number): { state: Dict; data: unknown }[] {
  const out: { state: Dict; data: unknown }[] = [];
  const seen = new Set<string>();
  playGame({ board: 'A', first: 'custodes', seed: 3 }, {
    limit,
    onSend: (who, _action, before, room) => {
      const key = `${before.meta.phase}:${before.meta.battle_round}`;
      if (who !== seat || !phases.includes(before.meta.phase) || seen.has(key)) return;
      seen.add(key);
      out.push({ state: before, data: room.ctx.data });
    },
  });
  return out;
}

const answer = (state: Dict, data: unknown, seat: Seat): string => JSON.stringify(createBrain({ data: data as never, seat, seed: 7 }).next(state as never));

/** Everything about the future or the opponent's cards that the table does not show. */
function scramble(state: Dict): Dict {
  const s = structuredClone(state);
  const sm = s.secondary_missions as Dict;
  for (const p of ['1', '2']) sm.player_state[p].deck = [...sm.player_state[p].deck].reverse();
  const twist = (v: Dict): void => {
    for (const [k, x] of Object.entries(v)) {
      if (x !== null && typeof x === 'object') { if ('seed' in x && 'state' in x && 'inc' in x) v[k] = { ...x, seed: '99', state: '987654321' }; else twist(x); }
    }
  };
  twist(s.phase_state ?? {});
  for (const o of [sm, s.meta]) for (const k of Object.keys(o)) if (/rng|seed/i.test(k)) o[k] = typeof o[k] === 'number' ? o[k] + 12345 : '12345';
  return s;
}

test('the order of the decks and the dice to come make no difference to any decision', () => {
  const found = moments(1, [Phase.DEPLOYMENT, Phase.COMMAND, Phase.MOVEMENT, Phase.SHOOTING, Phase.CHARGE], 260);
  assert.ok(found.length >= 4, `only ${found.length} moments`);
  const secret = found.filter(({ state }) => JSON.stringify(scramble(state)) !== JSON.stringify(state));
  assert.ok(secret.length >= 3, `only ${secret.length} moments with something to hide`);
  for (const { state, data } of secret) {
    const other = scramble(state);
    assert.equal(answer(other, data, 1), answer(state, data, 1), `phase ${state.meta.phase}`);
  }
});

test("the opponent's formations stay secret until both players have declared", () => {
  const room = newRoom({ board: 'A', first: 'custodes', seed: 1 });
  room.start();
  const s = room.state as Dict;
  assert.equal(s.meta.phase, Phase.FORMATIONS);
  const told = structuredClone(s);
  const theirs = told.phase_state.formations.player_formations['2'] as Dict;
  theirs.leader_attachments = { U_GHAZGHKULL_THRAKA_A: 'U_MEGANOBZ_A' };
  theirs.reserves = [{ unit_id: 'U_STORMBOYZ_A', reserve_type: 'deep_strike' }];
  told.units.U_GHAZGHKULL_THRAKA_A.attached_to = 'U_MEGANOBZ_A';
  told.units.U_MEGANOBZ_A.attachment_data = { attached_characters: ['U_GHAZGHKULL_THRAKA_A'] };
  assert.deepEqual(redact(told as never, 1), redact(s as never, 1), 'seat 1 cannot tell');
  assert.notDeepEqual(redact(told as never, 2), redact(s as never, 2), 'seat 2 knows its own');
  assert.equal(answer(told, room.ctx.data, 1), answer(s, room.ctx.data, 1));
});

test('the AI works on a copy: thinking never touches the game', () => {
  const [m] = moments(1, [Phase.MOVEMENT], 200);
  const before = JSON.stringify(m.state);
  answer(m.state, m.data, 1);
  assert.equal(JSON.stringify(m.state), before);
});
