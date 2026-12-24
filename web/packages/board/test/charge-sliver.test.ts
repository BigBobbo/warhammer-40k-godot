// G5 (AI4's strict app gate, phone t7): Witchseekers charge Boyz (U_BOYZ_E, roll 11) whose models stand within an inch of
// two non-target Ork units (U_BOYZ_K, U_BOYZ_F). The only legal end spots are a ~0.02" sliver just inside a Boyz E
// model's engagement range and just outside every non-target's. The per-model snap stops short; the compact block finds
// the sliver (circle crossings, true-shape non-target check) and the phase accepts it.
// Fixture: __game.getState() at the gap (app-turn --strict --viewport phone), gzipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as F from '../src/flows.ts';
import type { Dict } from '../src/flows.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { compactChargeMoveActions } from '../src/charge-fallback.ts';
import { engineTables } from './support/cf-g01.ts';

const U = 'U_WITCHSEEKERS_C';

function session() {
  const st = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/g5-sliver-charge.json.gz', import.meta.url))).toString('utf8')) as Dict;
  return liveSessionFromRecipe(engineTables() as never, { entry: st, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human' as const, prologue: 'none' as const });
}

test('G5 sliver: the per-model snap is refused (the gap AI4 saw)', () => {
  const s = session();
  const r = F.snapToContact(s.ctx, s.state, U);
  const snap = (r.actions ?? []).filter((a) => a.type !== 'COMPLETE_UNIT_CHARGE');
  assert.equal(s.trial(snap).valid, false);
});

test('G5 sliver: the compact block ends the charge in engagement range of Boyz and out of every other unit\'s', () => {
  const s = session();
  const refusal = (apply: Dict): string | null => {
    const t = s.trial([apply]);
    return t.valid ? null : t.reason;
  };
  const cc = compactChargeMoveActions(s.ctx, s.state, U, refusal);
  assert.ok(cc);
  const move = cc.filter((a) => a.type !== 'COMPLETE_UNIT_CHARGE');
  const v = s.trial(move);
  assert.ok(v.valid, v.reason);
  assert.ok(s.dispatchAll(cc).valid);
  assert.ok(((s.state.phase_state?.charge?.units_that_charged ?? []) as string[]).includes(U) || !!s.state.units[U].flags?.charged_this_turn);
});
