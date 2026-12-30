// The imagined turn (src/imagine.ts): the same game with or without the bookkeeping other players need, the same dice
// give the same turn, and the game it starts from is left alone.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { createBrain, imagineTurn, NewAiSeat, redact } from '../src/index.ts';
import type { Seat } from '../src/index.ts';
import { quickMovement } from '../src/experts/movement.ts';
import { SameDice } from '../src/same-dice.ts';
import { newRoom } from './support/game.ts';
import { roomHost } from './support/play.ts';

test('an imagined turn is the real rules, with nothing copied for other players', () => {
  const room = newRoom({ board: 'A', first: 'orks', seed: 3 });
  room.start();
  const seats = ([1, 2] as const).map((seat: Seat) => ({ ai: new NewAiSeat(createBrain({ data: room.ctx.data as never, seat, seed: 30 + seat })), host: roomHost(room, seat) }));
  const reached = (): boolean => Number(room.state.meta.battle_round) === 2 && Number(room.state.meta.phase) === Phase.MOVEMENT;
  while (!reached()) assert.ok(seats.some((s) => s.ai.act(s.host)), 'the game goes on');
  const from = redact(room.state, Number(room.state.meta.active_player) as Seat);
  const before = JSON.stringify(from);
  const run = (dice: number, followed = false): string => {
    const r = imagineTurn(from, { data: room.ctx.data as never, dice, followed, questions: room.openDecisions() });
    assert.ok(r.ended, 'to the end of the turn');
    assert.ok(r.actions > 10);
    return JSON.stringify(r.state);
  };
  const alone = run(1);
  assert.equal(alone, run(1, true), 'the bookkeeping changes nothing');
  assert.equal(alone, run(1), 'the same dice, the same turn');
  assert.notEqual(alone, run(2), 'other dice, another turn');
  assert.equal(JSON.stringify(from), before);
});

test('two turns: the enemy\'s reply is played as well', () => {
  const g = newRoom({ board: 'B', first: 'custodes', seed: 6 }, true);
  g.start();
  const seats = ([1, 2] as const).map((seat: Seat) => ({ ai: new NewAiSeat(createBrain({ data: g.ctx.data as never, seat, seed: seat })), host: roomHost(g, seat) }));
  while (Number(g.state.meta.phase) !== Phase.CHARGE) assert.ok(seats.some((s) => s.ai.act(s.host)));
  const me = Number(g.state.meta.active_player);
  const from = redact(g.state, 1);
  const run = (turns: number) => imagineTurn(from, { data: g.ctx.data as never, dice: 3, turns, questions: g.openDecisions() });
  const [one, two] = [run(1), run(2)];
  assert.ok(one.ended && two.ended && two.actions > one.actions);
  assert.deepEqual([one.state.meta.battle_round, one.state.meta.active_player, two.state.meta.battle_round, two.state.meta.active_player], [1, 3 - me, 2, me], 'whoever won the roll-off for the first turn');
});

test('the dice belong to what they are for, not to their place in the line', () => {
  const roll = (d: SameDice, unit: string, target: string): number[] => { d.about('2-1', { type: 'SHOOT', actor_unit_id: unit, payload: { assignments: [{ target_unit_id: target }] } }); return d.make().rollD6(6); };
  const [a, b] = [new SameDice(7), new SameDice(7)];
  const first = roll(a, 'X', 'T');
  roll(b, 'Y', 'T');
  roll(b, 'Z', 'T');
  assert.deepEqual(roll(b, 'X', 'T'), first, 'whoever shot before');
  assert.notDeepEqual(roll(new SameDice(8), 'X', 'T'), first, 'other dice');
  assert.notDeepEqual(roll(a, 'X', 'T'), first, 'a second roll is a new one');
  const saves = (d: SameDice): number[] => { d.about('2-1', { type: 'ALLOCATE_SAVES', payload: {} }); return d.make().rollD6(6); };
  assert.notDeepEqual(saves(a), saves(a));
});

test('a step the rules refuse is not tried over and over: a loaded transport next to the enemy (18.04)', () => {
  // taken from a match: the passengers were set up 6" from the hull, refused, and set up there again, 800 actions long
  const p = JSON.parse(gunzipSync(readFileSync(new URL('./positions/loaded-gunwagon.json.gz', import.meta.url))).toString());
  const data = newRoom({ board: 'A', first: 'orks', seed: 1 }).ctx.data as never;
  const refused: string[] = [];
  const r = imagineTurn(p.state, {
    data, dice: 1000, questions: p.question ? [p.question] : [], first: { seat: p.seat, step: p.step }, brain: (s) => ({ experts: { movement: quickMovement(s === p.seat ? p.units : undefined) } }),
    host: (h) => ({ ...h, send: (a) => { const x = h.send(a); if (x && !x.ok) refused.push(`${String(a.type)}: ${x.reason ?? ''}`); return x; } }),
  });
  assert.ok(r.ended, 'the turn comes to its end');
  assert.ok(r.actions < 200, `${r.actions} actions`);
  assert.deepEqual(refused.filter((x) => /DISEMBARK/.test(x)), []);
});
