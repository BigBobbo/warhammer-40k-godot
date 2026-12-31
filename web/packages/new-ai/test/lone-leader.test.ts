// A leader whose unit has just been wiped out stands where it stood: to be shot at, charged and walked round.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tableOf } from '../src/facts/table.ts';
import { readWorld } from '../src/facts/world.ts';
import { Rules } from '../src/rules.ts';
import { atMovement } from './support/start.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

test('the AI still sees a leader whose unit is dead', () => {
  const room = atMovement(7);
  const state = structuredClone(room.state) as Obj;
  const units = Object.values(state.units) as Obj[];
  const leader = units.find((u) => u.attached_to && u.models.some((m: Obj) => m.alive !== false && m.position));
  assert.ok(leader, 'these lists have a leader on the table with a unit');
  const read = (): ReturnType<typeof readWorld> => readWorld(new Rules(room.ctx.data as never, state as never).ctx, state as never, tableOf(state.board));
  const before = read().bodies.get(leader.attached_to)!;
  assert.equal(before.where, 'table');
  for (const m of state.units[leader.attached_to].models) { m.alive = false; m.current_wounds = 0; }
  const after = read().bodies.get(leader.attached_to);
  assert.ok(after, 'the unit is still there');
  assert.equal(after.where, 'table');
  assert.deepEqual(after.models.map((m) => m.unit), leader.models.map(() => leader.id));
});

test('a grounded unit is never planned to fly', () => {
  const room = atMovement(7);
  const state = structuredClone(room.state) as Obj;
  const flyer = (Object.values(state.units) as Obj[]).find((u) => u.meta.keywords.includes('FLY'));
  assert.ok(flyer, 'these lists have a unit that can fly');
  const { ctx } = new Rules(room.ctx.data as never, state as never);
  const grounded = (): boolean => ctx.codex.any('cannot_take_to_skies', { ctx, state } as never, flyer.id);
  assert.equal(grounded(), false);
  flyer.flags.ork11e_ab_madcap = { player: 1, effect: 'grounded' };
  assert.equal(grounded(), true, 'the question the movement expert asks');
});
