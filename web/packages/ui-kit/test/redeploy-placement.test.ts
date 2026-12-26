// The Redeployment phase's set-up (web addition: Godot has no player UI for SET_REDEPLOY_MODEL_POS) on the
// audit_baseline_postdeploy save (the game-test scenario redeploy_placement's fixture): once BEGIN_REDEPLOY has run, the
// unit's owner gets a 'redeploy' board move; its draft is judged by the engine's own sequence (each model, then
// CONFIRM_REDEPLOY): a refused model is named; Confirm's sequence applied
// moves the models; "Keep in place" is SKIP_REDEPLOY.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cloneValue, dispatch, startPhase } from '@w40k/engine/core';
import { engineContextFor } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { redeployPlacementRequest } from '../src/forms.ts';
import { pendingRequests } from '../src/prompt.ts';
import type { State } from '../src/model.ts';
import { scenarios } from './scenarios.ts';

const SAVE = fileURLToPath(new URL('../../../../40k/tests/saves/audit_baseline_postdeploy.w40ksave', import.meta.url));
const ctx = engineContextFor(scenarios().source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
const U = 'U_WITCHSEEKERS_C';

function redeployState(): State {
  const st = JSON.parse(readFileSync(SAVE, 'utf8')) as State;
  delete st._serialization;
  st.units[U].meta.abilities[0] = { name: 'Phantasm' };
  st.meta.phase = Phase.REDEPLOYMENT;
  st.meta.active_player = 1;
  startPhase(ctx, st as never);
  return st;
}

test('no request before BEGIN_REDEPLOY; after it the owner\'s board move, judged by the engine', () => {
  const st = redeployState();
  assert.equal(st.meta.phase, Phase.REDEPLOYMENT);
  assert.equal(redeployPlacementRequest(ctx, st), null, 'nothing begun yet');
  assert.equal(dispatch(ctx, st as never, { type: 'BEGIN_REDEPLOY', player: 1, unit_id: U } as never).success, true);
  const req = redeployPlacementRequest(ctx, st)!;
  assert.equal(req.dialog, 'RedeployPlacement');
  assert.equal(req.player, 1);
  assert.ok(pendingRequests(ctx, st).some((r) => r.key === req.key), 'among the pending requests');
  const m = req.options[0].board!;
  assert.equal(m.kind, 'redeploy');
  assert.deepEqual(m.validate({}), { valid: true, errors: [] }, 'staying where they stand is legal');
  assert.deepEqual(m.validate({ '1': { x: 910, y: 400 } }), { valid: true, errors: [] }, 'inside the deployment zone');
  // the engine's refusals, each naming the model: off the battlefield, onto another unit's model (Custodian Guard B's
  // first model stands at 200,100). (Its deployment-zone check never refuses in this Godot-faithful context: GODOT
  // DEFECT Y5-REDEPLOY-ZONE — RedeploymentPhase._is_in_deployment_zone reads zone["polygon"], zones carry "poly"; the
  // fixed profile refuses: engine test/redeploy-zone.test.ts, e2e player-features step 7b.)
  assert.deepEqual(m.validate({ '1': { x: 910, y: -20 } }), { valid: false, errors: ['Model 2: Model must stay on the battlefield'] });
  assert.deepEqual(m.validate({ '2': { x: 200, y: 100 } }), { valid: false, errors: ['Model 3: Model cannot overlap with other models'] });
  const seq = m.sequence!({ '1': { x: 910, y: 400 } });
  assert.deepEqual(seq.map((a) => a.type), ['SET_REDEPLOY_MODEL_POS', 'SET_REDEPLOY_MODEL_POS', 'SET_REDEPLOY_MODEL_POS', 'SET_REDEPLOY_MODEL_POS', 'CONFIRM_REDEPLOY']);
  const s2 = cloneValue(st) as State;
  for (const a of seq) assert.equal(dispatch(ctx, s2 as never, a as never).success, true, String(a.type));
  assert.deepEqual(s2.units[U].models[1].position, { x: 910, y: 400 });
  assert.deepEqual(s2.units[U].models[0].position, st.units[U].models[0].position, 'a model not moved keeps its place');
  assert.deepEqual(req.decline!.action, { type: 'SKIP_REDEPLOY', player: 1, unit_id: U });
  assert.equal(dispatch(ctx, cloneValue(st) as never, req.decline!.action as never).success, true);
});
