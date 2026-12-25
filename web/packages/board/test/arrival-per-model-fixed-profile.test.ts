// The per-model reserves arrival in the FIXED rules profile (integrator, human-game --active --profile fixed, cf_g01
// seq 178 / 214: every click refused "Every model must be set up: no position for model(s) 1..5"). The board judges each
// click with a PLACE action that sets up the one model being placed (deploy-draft.judgeStep); AI4-RI-NULLPOS fixed
// (de1caca32, on main) refuses a set-up that leaves an alive model without a position. The probe carries
// per_model_check: the engine judges it by the per-model rules only, and never dispatches it; the set-up as confirmed
// still has to place every model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reinforcementPlacementPreview } from '@w40k/engine/preview/movement';
import { placement } from '@w40k/engine/phases/setup';
import { rulesProfileChange } from '@w40k/engine/engine';
import { liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import { arrivalPositions } from '../src/setup.ts';
import * as DD from '../src/deploy-draft.ts';
import { B, engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';

const U = 'U_DEFFKOPTAS_B';
const fixedSession = () =>
  liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'reserves'), {
    seats: 'human',
    editEntry: (e: Dict) => {
      for (const c of rulesProfileChange()) (e.meta as Dict).rules_profile = c.value;
    },
  });

test('fixed profile: AI4-RI-NULLPOS is on — an arrival that leaves models without a position is refused', () => {
  const s = fixedSession();
  assert.ok(Array.isArray((s.state.meta as Dict).rules_profile?.fixed) && (s.state.meta as Dict).rules_profile.fixed.includes('AI4-RI-NULLPOS'), 'the fixed profile is stamped');
  const rot = DD.defaultFacing(s.state, 2);
  let pos: Array<{ x: number; y: number }> = [];
  for (let y = 50; y < 2400 && pos.length === 0; y += 50) for (let x = 50; x < 1760 && pos.length === 0; x += 50) {
    const at = arrivalPositions(s.state, U, x, y, rot, 'deep_strike');
    if (reinforcementPlacementPreview(s.ctx, s.state as never, U, at, { rotations: at.map(() => rot), placementType: 'deep_strike' }).valid) pos = at;
  }
  assert.equal(pos.length, 6, 'a centre where the whole unit may arrive');
  const d = DD.placeStep(DD.newArrivalDraft(s.state, U, 'deep_strike'), DD.nextStep(s.state, DD.newArrivalDraft(s.state, U, 'deep_strike'), pos[0]));
  const partial = DD.draftAction(d, s.state);
  const v = s.validate(partial);
  assert.equal(v.valid, false);
  assert.match(String(v.reason), /Every model must be set up/);
  // the same one-model set-up as a per-model check is judged by the per-model rules, but is never a set-up itself
  const pv = s.validate({ ...partial, per_model_check: true });
  assert.equal(pv.valid, true, `the per-model check of a legal first model: ${pv.reason}`);
  assert.equal(s.trial([{ ...partial, per_model_check: true }]).valid, false, 'a per-model check is never dispatched');
});

for (const placementType of ['deep_strike', 'strategic_reserves'] as const) {
  test(`fixed profile, ${placementType}: at every centre the whole-unit verdict calls legal, clicking each model is legal and Confirm arrives`, () => {
    const s = fixedSession();
    const ms = s.state.units[U].models as Dict[];
    const rot = DD.defaultFacing(s.state, 2);
    let legal = 0;
    const short: string[] = [];
    for (let y = 50; y < 2400; y += 50) for (let x = 50; x < 1760; x += 50) {
      const pos = arrivalPositions(s.state, U, x, y, rot, placementType);
      const p = reinforcementPlacementPreview(s.ctx, s.state as never, U, pos, { rotations: pos.map(() => rot), placementType });
      if (!p.valid) continue;
      if (!placement.checkUnitCoherency(ms.map((m, i) => ({ ...m, position: pos[i], rotation: rot, alive: true })) as never).coherent) continue;
      legal++;
      let d = DD.newArrivalDraft(s.state, U, placementType);
      let why = '';
      for (const q of pos) {
        const step = DD.nextStep(s.state, d, q);
        const v = DD.judgeStep((a) => s.validate(a), s.state, d, step);
        if (!v.valid) {
          why = v.reason;
          break;
        }
        d = DD.placeStep(d, step);
      }
      const st = DD.coherencyStatus(s.state, d);
      if (DD.placedCount(d) !== 6 || !DD.draftCoherent(st) || !s.trial([DD.draftAction(d, s.state)]).valid) short.push(`(${x}, ${y}): ${DD.placedCount(d)}/6 ${why}`);
    }
    assert.ok(legal >= (placementType === 'deep_strike' ? 10 : 3), `legal centres: ${legal}`);
    assert.deepEqual(short.slice(0, 5), [], `whole-legal centres the per-model placement cannot finish (${short.length} of ${legal})`);
  });
}
