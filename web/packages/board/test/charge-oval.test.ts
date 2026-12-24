// G5 (AI4's strict app gate, desktop t8): Meganobz (U_MEGANOBZ_L, 3 x 40 mm) charge the Shield-Captain on Dawneagle
// Jetbike (an oval base) with a roll of 8. Snap to Contact was refused: "Must end within engagement range of all
// targets". Fixture by AI4 (claude/w40k-ai4-driver 5fb52bc3b, .llm/repro/g5-oval-desktop-t8): __game.getState() at the
// gap, gzipped. Finding (Z2): no model can end legally. Within 8" of each Meganob every spot in engagement range of the
// Jetbike is taken by a friendly unit (U_KOMMANDOS_H screens it), so the charge cannot be made with this roll; the board
// says so and offers Skip Charge (SKIP_CHARGE, accepted) instead of sending a move the phase refuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { modelDistance, modelsOverlap } from '@w40k/engine/geometry';
import * as F from '../src/flows.ts';
import type { Dict } from '../src/flows.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { compactChargeMoveActions } from '../src/charge-fallback.ts';
import { engineTables } from './support/cf-g01.ts';

const U = 'U_MEGANOBZ_L';
const T = 'U_SHIELD_CAPTAIN_JETBIKE_A';
const PX = 40;

function session() {
  const st = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/g5-oval-charge.json.gz', import.meta.url))).toString('utf8')) as Dict;
  return liveSessionFromRecipe(engineTables() as never, { entry: st, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human' as const, prologue: 'none' as const });
}

const inch = (m: Dict, x: number, y: number): never => ({ ...m, position: { x: x / PX, y: y / PX } }) as never;

test('G5 oval: the charge is pending (roll 8) against the Jetbike', () => {
  const s = session();
  const pend = s.state.phase_state?.charge?.pending_charges?.[U] as Dict;
  assert.deepEqual(pend.targets, [T]);
  assert.equal(pend.distance, 8);
});

test('G5 oval: no Meganob has a free spot in engagement range of the Jetbike within 8" (3 px grid)', () => {
  const st = session().state as Dict;
  const t = st.units[T].models[0];
  const others: Dict[] = [];
  for (const [id, u] of Object.entries(st.units as Dict)) if (id !== U && !(u as Dict).embarked_in) for (const m of ((u as Dict).models ?? []) as Dict[]) if (m.alive !== false && m.position) others.push(m);
  for (const m of (st.units[U].models as Dict[]).filter((x) => x.alive !== false)) {
    let free = 0;
    for (let x = t.position.x - 200; x < t.position.x + 200; x += 3)
      for (let y = t.position.y - 200; y < t.position.y + 200; y += 3) {
        if (Math.hypot(x - m.position.x, y - m.position.y) > 8 * PX - 1) continue;
        if (modelDistance(inch(m, x, y), inch(t, t.position.x, t.position.y)) > 2) continue;
        if (others.some((o) => Math.hypot(o.position.x - x, o.position.y - y) < 120 && modelsOverlap(inch(m, x, y), inch(o, o.position.x, o.position.y)))) continue;
        free++;
      }
    assert.equal(free, 0, `${String(m.id)} has ${free} free spot(s)`);
  }
});

test('G5 oval: the snap and the compact block are refused; SKIP_CHARGE is accepted', () => {
  const s = session();
  const r = F.snapToContact(s.ctx, s.state, U);
  const snap = (r.actions ?? []).filter((a) => a.type !== 'COMPLETE_UNIT_CHARGE');
  assert.equal(s.trial(snap).valid, false);
  const refusal = (apply: Dict): string | null => {
    const t = s.trial([apply]);
    return t.valid ? null : t.reason;
  };
  const cc = compactChargeMoveActions(s.ctx, s.state, U, refusal);
  if (cc) assert.equal(s.trial(cc.filter((a) => a.type !== 'COMPLETE_UNIT_CHARGE')).valid, false);
  assert.ok(s.validate({ type: 'SKIP_CHARGE', actor_unit_id: U }).valid);
});
