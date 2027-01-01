// A unit the game makes arrive this phase (Archeotech Teleport-shunter) goes wherever it fits. In seed 15436012 none of the best few places had room
// for the whole unit, and the game does not let the Movement phase end without it: nobody could go on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { settingFor } from '../scripts/practice.ts';
import { bestParts, createBrain } from '../src/index.ts';
import { Rules } from '../src/rules.ts';
import { newRoom } from './support/game.ts';

test('a unit that must arrive this phase finds a place, also when the best few have no room', () => {
  const state = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/must-arrive-15436012.json.gz', import.meta.url))).toString()) as never;
  const { ctx } = newRoom(settingFor(15436012, true).setup, true);
  const rules = new Rules(ctx.data as never, state);
  assert.match(String(rules.refusal({ type: 'END_MOVEMENT', player: 2 })), /must make an ingress move/);
  const step = createBrain({ data: ctx.data as never, seat: 2, seed: 1, ...bestParts() }).next(state);
  assert.equal(step?.actions[0]?.type, 'PLACE_REINFORCEMENT');
  assert.ok(rules.rehearse(step!.actions).ok);
});
