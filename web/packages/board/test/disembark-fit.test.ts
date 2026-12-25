// Parity gap 7 (AI2 tutorial T3): the disembark click formation is fitted wholly within 3" of the transport.
// Godot save grenade_dupes (P1: Kommandos embarked in a Battlewagon), started in the Movement phase: around the
// hull, the plain 2x5 grid (formationPositions) is often refused ("its base reaches 3.1" from the hull"), while
// disembarkFitPositions gives positions CONFIRM_DISEMBARK accepts for a click anywhere next to the hull.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import * as F from '../src/flows.ts';
import type { Dict } from '../src/flows.ts';
import { liveSessionFromRecipe, formationPositions } from '../src/setup.ts';
import { disembarkFitPositions } from '../src/disembark-fit.ts';
import { engineTables } from './support/cf-g01.ts';

const UNIT = 'U_KOMMANDOS_A';

function session() {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/grenade_dupes.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  r.state.meta.phase = F.Phase.MOVEMENT;
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human' as const, prologue: 'start' as const });
  for (let i = 0; i < 6; i++) {
    const w = F.pendingWindow(s.state);
    if (!w) break;
    assert.ok(s.dispatch(F.declineWindowAction(w)).success);
  }
  assert.ok(s.dispatch({ type: 'DISEMBARK_UNIT', actor_unit_id: UNIT }).success);
  return s;
}

const confirm = (pos: Array<{ x: number; y: number }>): Dict => ({ type: 'CONFIRM_DISEMBARK', player: 1, actor_unit_id: UNIT, payload: { positions: pos } });

test('disembark fit: a click beside the hull gives an accepted CONFIRM_DISEMBARK where the grid is refused', () => {
  const s = session();
  const st = s.state as Dict;
  const t = st.units[st.units[UNIT].embarked_in].models[0];
  const c = { x: Number(t.position.x), y: Number(t.position.y) };
  // clicks 2" outside the hull's long and short sides, and off a corner
  const clicks = [
    { x: c.x, y: c.y + 55 + 80 }, { x: c.x, y: c.y - 55 - 80 }, { x: c.x + 90 + 80, y: c.y }, { x: c.x - 90 - 80, y: c.y }, { x: c.x + 90 + 60, y: c.y + 55 + 60 },
  ];
  let gridRefused = 0;
  let fitAccepted = 0;
  for (const k of clicks) {
    const grid = formationPositions(st, UNIT, k.x, k.y);
    if (!s.validate(confirm(grid)).valid) gridRefused++;
    const fit = disembarkFitPositions(st, UNIT, k.x, k.y);
    const v = s.validate(confirm(fit));
    if (v.valid) fitAccepted++;
    else console.log('fit refused at', k, v.reason);
  }
  console.log(`grid refused ${gridRefused}/${clicks.length}, fit accepted ${fitAccepted}/${clicks.length}`);
  assert.ok(gridRefused > 0, 'the plain grid is refused somewhere (the gap)');
  assert.equal(fitAccepted, clicks.length);
});

test('disembark fit: a legal grid is kept as it is', () => {
  const s = session();
  const st = s.state as Dict;
  const t = st.units[st.units[UNIT].embarked_in].models[0];
  // search for a click whose plain grid is accepted, then check the fit leaves it untouched
  for (let dy = 100; dy <= 200; dy += 1) {
    const k = { x: Number(t.position.x), y: Number(t.position.y) + dy };
    const grid = formationPositions(st, UNIT, k.x, k.y);
    if (!s.validate(confirm(grid)).valid) continue;
    assert.deepEqual(disembarkFitPositions(st, UNIT, k.x, k.y), grid);
    return;
  }
  assert.fail('no accepted grid found');
});

test('disembark fit: the result confirms (the unit is on the table, out of the transport)', () => {
  const s = session();
  const st = s.state as Dict;
  const t = st.units[st.units[UNIT].embarked_in].models[0];
  const fit = disembarkFitPositions(st, UNIT, Number(t.position.x) + 170, Number(t.position.y));
  const r = s.dispatch(confirm(fit));
  assert.ok(r.success, String(r.error ?? ''));
  assert.equal(s.state.units[UNIT].embarked_in ?? null, null);
});
