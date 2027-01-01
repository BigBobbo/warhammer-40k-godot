// What the AI tries out on its own copy of the game has to leave nothing behind: the next idea is checked on that copy, and an
// imagined turn starts from it. Some of the engine's damage (Tank Shock, mines, some shots) is written before its change is
// recorded, so the recorded way back led to the hurt model; taken back twice, a model stood "alive" with no wounds left.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { test } from 'node:test';
import { judgeOf } from '../scripts/match.ts';
import { tableOf } from '../src/facts/table.ts';
import { readWorld } from '../src/facts/world.ts';
import { Rules } from '../src/rules.ts';
import { newRoom } from './support/game.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON
/** From a game between random lists (seed 31600020): a Neutronium Cascade Mine against a Squiggoth, as the AI tried it out. */
const { state, actions } = JSON.parse(gunzipSync(readFileSync(new URL('fixtures/rehearse-mine.json.gz', import.meta.url))).toString()) as { state: Dict; actions: Dict[] };
const SQUIGGOTH = 'U_GARGANTUAN_SQUIGGOTH_A';
/** All of the state but the loadout the engine works out once and keeps. */
const all = (s: unknown): string => JSON.stringify(s, (k, v: unknown) => (/^_loadout|_loadout$/.test(k) ? undefined : v));
const wounds = (s: Dict): number => Number(s.units[SQUIGGOTH].models[0].current_wounds);

test('a mine tried out on the AI\'s copy leaves the target as it was, every time', () => {
  const rules = new Rules(newRoom({ board: 'A', first: 'custodes', seed: 1 }).ctx.data as never, state as never);
  const before = all(state);
  const whole = wounds(state);
  let hurt = 0;
  for (let i = 0; i < 10; i++) {
    const run = rules.rehearse(actions, (s) => { hurt += Number(wounds(s) < whole); });
    assert.ok(run.ok, run.error);
    assert.equal(all(rules.state), before, `try ${String(i)} left something behind`);
  }
  assert.ok(hurt > 0, 'no try hurt the target: the test says nothing');
});

test('a destroyed model that is still to fight does not take the judges\' sums away', () => {
  const s = structuredClone(state);
  s.units[SQUIGGOTH].models[0].current_wounds = 0; // "Too Arrogant to Die": alive until it has fought
  const rules = new Rules(newRoom({ board: 'A', first: 'custodes', seed: 1 }).ctx.data as never, s as never);
  const world = readWorld(rules.ctx, rules.state, tableOf(s.board as Dict));
  for (const j of ['hand', 'blend:0.5:weights/judge-3.json', 'mix:0.5:weights/general-judge-3.json']) for (const seat of [1, 2] as const) {
    const v = judgeOf(j).winChance(world, seat);
    assert.ok(v >= 0 && v <= 1, `${j}, seat ${String(seat)}: ${String(v)}`);
  }
});
