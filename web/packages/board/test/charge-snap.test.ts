// The charge / Heroic Intervention drag's magnetic base-to-base snap (ChargeController._calculate_snap_to_base_contact,
// BoardUI #chargeDragAdjust) must leave the grabbed model where the charge validator accepts it. Wave-12 human game
// (cf_g01, --human 2 --active, seq 205): the AI's Heroic Intervention moves Deffkilla Wartrike Beta (150x95 mm oval) to
// 0.1" from Custodian Guard Gamma m1; a drag there snapped to a 0.005" gap, which the engine's overlap test (the
// validator's modelsOverlapPx, oval bases as polygons) calls an overlap, so the board refused the move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { engineContextFor } from '@w40k/engine/replay';
import { chargeModelDrop } from '@w40k/engine/preview/charge';
import { placement } from '@w40k/engine/phases/setup';
import { modelDistance } from '@w40k/engine/geometry';
import { snapToBaseContact } from '../src/charge-aids.ts';
import type { Dict } from '../src/flows.ts';

const D = JSON.parse(gunzipSync(readFileSync(new URL('fixtures/cf_g01-hi-move-seq205.json.gz', import.meta.url))).toString()) as Dict;
const st = D.before.state as Dict;
const grab = st.units.U_DEFFKILLA_WARTRIKE_B.models[0] as Dict;
const target = st.units.U_CUSTODIAN_GUARD_C.models[0] as Dict;
const at = (m: Dict, p: { x: number; y: number }): Dict => ({ ...m, position: { x: p.x, y: p.y } });
const inch = (m: Dict, p: { x: number; y: number }): never => ({ ...m, position: { x: p.x / 40, y: p.y / 40 } }) as never;

test('the snap leaves the Wartrike touching Custodian Guard Gamma m1, not overlapping it (the validator accepts the spot)', () => {
  const aiEnd = (D.aiAction.payload.per_model_paths.m1 as number[][])[1];
  const q = snapToBaseContact(grab, { x: aiEnd[0], y: aiEnd[1] }, target);
  assert.equal(placement.modelsOverlapPx(at(grab, q) as never, target as never), false, 'no overlap by the validator\'s test');
  const gap = modelDistance(inch(grab, q), inch(target, target.position));
  assert.ok(gap < 0.05, `still in base contact (gap ${gap.toFixed(4)}")`);
  // the Heroic Intervention's check, as the board runs it (its roll and targets as a pending charge, the defender active)
  const hi = st.phase_state.charge.heroic_intervention_pending_charge as Dict;
  const work = structuredClone(st);
  work.phase_state.charge.pending_charges = { U_DEFFKILLA_WARTRIKE_B: { distance: hi.distance, targets: hi.targets, declared_targets: hi.targets } };
  work.meta = { ...work.meta, active_player: 2 };
  const ctx = engineContextFor({ initialState: structuredClone(st) as never });
  const chk = chargeModelDrop(ctx, work as never, 'U_DEFFKILLA_WARTRIKE_B', 'm1', [{ x: grab.position.x, y: grab.position.y }, q]);
  assert.equal(chk.ok, true, JSON.stringify(chk.errors));
});
