// The last unit down is two big bases, and only a few pairs of places in the zone take both. In practice seed 29524027 the
// trained setup model's grid (2" apart) had no such place, it then sent a bare DEPLOY_UNIT without positions, and nobody
// could go on. The places are there: the hand-written layouts look closer and find them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { settingFor } from '../scripts/practice.ts';
import { bestParts, createBrain } from '../src/index.ts';
import { Rules } from '../src/rules.ts';
import { newRoom } from './support/game.ts';

test('a unit with few places left in the deployment zone is still set up', () => {
  const state = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/deploy-squeeze-29524027.json.gz', import.meta.url))).toString()) as never;
  const { ctx } = newRoom(settingFor(29524027).setup, true);
  const step = createBrain({ data: ctx.data as never, seat: 1, seed: 1, ...bestParts() }).next(state);
  assert.equal(step?.actions[0]?.type, 'DEPLOY_UNIT');
  assert.ok(new Rules(ctx.data as never, state).rehearse(step!.actions).ok);
});
