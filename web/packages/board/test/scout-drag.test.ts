// P5.2: the Scout move as a whole-unit drag (ScoutController; ScoutPhase BEGIN_SCOUT_MOVE / SET_SCOUT_MODEL_DEST /
// CONFIRM_SCOUT_MOVE). Godot save asym_orks_vs_custodes_postdeploy; TEST SETUP as Godot's scout_confirm_persists_to_state
// scenario: U_WITCHSEEKERS_C gains "Scouts 6"" before the Scout phase (4) is entered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import * as F from '../src/flows.ts';
import type { Dict } from '../src/flows.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { engineTables } from './support/cf-g01.ts';

const U = 'U_WITCHSEEKERS_C';

function scoutSession() {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/asym_orks_vs_custodes_postdeploy.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  r.state.meta.phase = F.Phase.SCOUT;
  r.state.units[U].meta.abilities = [...(r.state.units[U].meta.abilities ?? []), { name: 'Scouts 6"', type: 'Core', parameter: '6"' }];
  return liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human' as const, prologue: 'start' as const });
}

test('a whole-unit Scout drag is BEGIN + one SET_SCOUT_MODEL_DEST per model + CONFIRM, and the phase commits it', () => {
  const s = scoutSession();
  assert.equal(Number(s.state.meta.phase), F.Phase.SCOUT);
  assert.ok(s.validate({ type: 'BEGIN_SCOUT_MOVE', unit_id: U }).valid, 'the unit may Scout');
  const n = (s.state.units[U].models as Dict[]).filter((m) => m.alive !== false).length;
  // a 3" step that the phase takes (some direction stays on the table and > 8" from the enemy)
  let acts: Dict[] = [];
  let step = { dx: 0, dy: 0 };
  for (const [dx, dy] of [[0, 120], [0, -120], [120, 0], [-120, 0], [85, 85], [-85, 85]]) {
    acts = F.scoutMoveActions(s.state, U, dx, dy, true);
    if (s.trial(acts).valid) {
      step = { dx, dy };
      break;
    }
  }
  assert.ok(step.dx !== 0 || step.dy !== 0, 'a legal 3" Scout move exists');
  assert.deepEqual(acts.map((a) => a.type), ['BEGIN_SCOUT_MOVE', ...Array(n).fill('SET_SCOUT_MODEL_DEST'), 'CONFIRM_SCOUT_MOVE']);
  const before = (s.state.units[U].models as Dict[]).map((m) => ({ ...m.position }));
  for (const a of acts) assert.ok(s.dispatch(a).success, `${a.type}`);
  const after = (s.state.units[U].models as Dict[]).map((m) => m.position);
  for (const [i, p] of after.entries()) {
    assert.ok(Math.abs(p.x - before[i].x - step.dx) < 0.01 && Math.abs(p.y - before[i].y - step.dy) < 0.01, `model ${i} moved by the drag`);
  }
  // too far: 7" > Scouts 6"
  const s2 = scoutSession();
  const far = F.scoutMoveActions(s2.state, U, step.dx * (280 / 120), step.dy * (280 / 120), true);
  const v = s2.trial(far);
  assert.ok(!v.valid && /exceeds max distance/.test(String(v.reason)), String(v.reason));
});
