// Snap to Contact (ChargeController._on_auto_path_charge, T-092): flows.snapToContact on cf_g01's R2 P1 charge —
// Custodian Guard Gamma declares on Wazdakka Gutsmek + Stormboyz Gamma, re-rolls the 2D6 to 7". The button click
// is in scripts/e2e.ts.
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import * as F from '../src/flows.ts';
import { B, engineTables } from './support/cf-g01.ts';

import type { Dict } from '../src/flows.ts';
const CU = 'U_CUSTODIAN_GUARD_C';

test('snapToContact: models in base contact with the nearest target (else as close as the roll allows), accepted by the phase', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'charge'), { seats: 'human' });
  assert.equal(F.snapToContact(s.ctx, s.state, CU).actions, null, 'no charge declared yet: nothing to snap');
  assert.ok(s.dispatch({ type: 'DECLARE_CHARGE', actor_unit_id: CU, payload: { target_unit_ids: ['U_WAZDAKKA_GUTSMEK_A', 'U_STORMBOYZ_C'] } }).success);
  assert.ok(s.dispatch({ type: 'CHARGE_ROLL', actor_unit_id: CU }).success);
  assert.ok(s.dispatch({ type: 'USE_COMMAND_REROLL', actor_unit_id: CU }).success);
  const r = F.snapToContact(s.ctx, s.state, CU);
  assert.ok(r.actions, JSON.stringify(r));
  assert.equal(r.contact.length + r.closest.length + r.unplaced.length, 5);
  assert.ok(r.contact.length >= 1, `in contact: ${r.contact.join(',')}`);
  const paths = r.actions![0].payload.per_model_paths as Dict;
  const rad = (m: Dict) => (Number(m.base_mm ?? 32) / 2) * (40 / 25.4);
  const wz = (s.state.units.U_WAZDAKKA_GUTSMEK_A.models as Dict[]).filter((m) => m.alive !== false);
  for (const k of r.contact) {
    const m = (s.state.units[CU].models as Dict[]).find((x) => String(x.id) === k)!;
    const [, end] = paths[k] as number[][];
    const gap = Math.min(...wz.map((t) => Math.hypot(t.position.x - end[0], t.position.y - end[1]) - rad(t) - rad(m)));
    assert.ok(gap >= -0.5 && gap <= 0.9 * 40 + 0.5, `${k}: ${(gap / 40).toFixed(2)}" from Wazdakka`);
    assert.ok(Math.hypot(end[0] - m.position.x, end[1] - m.position.y) <= 7 * 40 + 0.5, `${k} within the 7" roll`);
  }
  // no spot ends inside an enemy base, not even by a rounding (the phase refuses that as an overlap)
  for (const k of [...r.contact, ...r.closest]) {
    const m = (s.state.units[CU].models as Dict[]).find((x) => String(x.id) === k)!;
    const [, end] = paths[k] as number[][];
    for (const [uid, u] of Object.entries(s.state.units as Dict)) {
      if (Number(u.owner) === Number(s.state.units[CU].owner)) continue;
      for (const t of (u.models as Dict[]).filter((x) => x.alive !== false && x.position)) {
        const gap = Math.hypot(t.position.x - end[0], t.position.y - end[1]) - rad(t) - rad(m);
        assert.ok(gap >= -1e-6, `${k} overlaps ${uid}/${String(t.id)} by ${(-gap).toFixed(4)} px`);
      }
    }
  }
  const v = s.trial(r.actions!);
  assert.ok(v.valid, v.reason);
});

// ork11e_det_taktikal_brigade (Y2's scenario harness, step 59): the charging Boyz' base-contact spots against the
// Custodian Guard, rounded to 0.01 px after the check, ended 0.001 px inside a Guard's base, and the phase refused
// the whole APPLY_CHARGE_MOVE ("Model m4 would overlap with U_CUSTODIAN_GUARD_A/m3"). The state trimmed to the
// charger, its Warboss and the target.
test('snapToContact: the spots are sent as checked, so a base-contact move is not refused as an overlap', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'charge'), { seats: 'human' });
  s.state = JSON.parse(readFileSync(new URL('./fixtures/snap-rounding-charge.json', import.meta.url), 'utf8')) as Dict;
  const r = F.snapToContact(s.ctx, s.state, 'U_BOYZ_B');
  assert.ok(r.actions && r.contact.length >= 1, JSON.stringify(r));
  const v = s.trial(r.actions!);
  assert.ok(v.valid, v.reason);
});
