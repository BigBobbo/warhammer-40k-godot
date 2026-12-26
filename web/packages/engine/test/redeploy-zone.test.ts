// GODOT DEFECT Y5-REDEPLOY-ZONE: RedeploymentPhase._is_in_deployment_zone reads zone["polygon"], but the board's
// deployment zones carry "poly", so SET_REDEPLOY_MODEL_POS never refuses a model set up outside its own deployment
// zone. Godot-faithful profile: copied (anywhere on the board passes); fixed profile (rules_profile fixed / the
// godotDefects switch): the zone's "poly" is read and an out-of-zone position is refused. A position inside the zone
// passes in both. State: 40k/tests/saves/audit_baseline_postdeploy.w40ksave (P1's zone: y 0-8", 0-14" for x 10-34"),
// Witchseekers C given a redeploy ability (Phantasm), as the game-test scenario web-only/redeploy_placement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cloneValue, dispatch, startPhase } from '../src/core/index.ts';
import type { State } from '../src/core/index.ts';
import { createEngineContext } from '../src/replay/context.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { DEFAULT_SETTINGS } from '../src/engine/context.ts';
import { GODOT_FAITHFUL, godotDefectsWithout } from '../src/engine/defects.ts';
import { Phase } from '../src/state/schema.ts';

const SAVE = new URL('../../../../40k/tests/saves/audit_baseline_postdeploy.w40ksave', import.meta.url);
const U = 'U_WITCHSEEKERS_C';
const data = nodeEngineData();

function begun(fixed: boolean) {
  const st = JSON.parse(readFileSync(SAVE, 'utf8')) as State;
  delete (st as { _serialization?: unknown })._serialization;
  st.units[U].meta.abilities[0] = { name: 'Phantasm' };
  st.meta.phase = Phase.REDEPLOYMENT;
  st.meta.active_player = 1;
  const ctx = createEngineContext(data, { initialState: st }, { settings: { ...DEFAULT_SETTINGS, godotDefects: fixed ? godotDefectsWithout('Y5-REDEPLOY-ZONE') : GODOT_FAITHFUL } });
  startPhase(ctx, st as never);
  const r = dispatch(ctx, st as never, { type: 'BEGIN_REDEPLOY', player: 1, unit_id: U } as never);
  assert.equal(r.success, true, `BEGIN_REDEPLOY: ${String(r.error ?? '')}`);
  return { ctx, st };
}
const setPos = (x: number, y: number) => ({ type: 'SET_REDEPLOY_MODEL_POS', player: 1, unit_id: U, model_id: 'm2', destination: { x, y } });

test('Y5-REDEPLOY-ZONE: the zones carry "poly" (not "polygon") — the shape the copied check misses', () => {
  const { st } = begun(false);
  const z = (st.board.deployment_zones as Array<{ player: number; poly?: unknown[]; polygon?: unknown }>).find((d) => Number(d.player) === 1)!;
  assert.ok(Array.isArray(z.poly) && z.poly.length >= 3, 'P1 zone has poly');
  assert.equal(z.polygon, undefined, 'no "polygon" key');
});

for (const fixed of [false, true]) {
  const profile = fixed ? 'fixed' : 'faithful';
  test(`Y5-REDEPLOY-ZONE ${profile}: inside the zone passes; mid-board (30") ${fixed ? 'is refused' : 'passes (Godot copied)'}`, () => {
    const { ctx, st } = begun(fixed);
    // inside: x 22.75", y 10" (the zone's notch, x 10-34" up to 14")
    const inside = dispatch(ctx, cloneValue(st) as never, setPos(910, 400) as never);
    assert.equal(inside.success, true, `inside: ${String(inside.error ?? '')}`);
    // outside: x 22.75", y 30" (mid-board, clear of every model)
    const s2 = cloneValue(st);
    const outside = dispatch(ctx, s2 as never, setPos(910, 1200) as never);
    if (fixed) {
      assert.equal(outside.success, false);
      assert.match(JSON.stringify(outside), /Model must be placed within own deployment zone/);
      assert.equal((s2 as State).phase_state?.redeploy?.active_redeploy?.[U]?.staged_positions?.['m2'], undefined, 'nothing staged');
    } else {
      assert.equal(outside.success, true, `faithful: ${String(outside.error ?? '')}`);
      assert.deepEqual((s2 as State).phase_state.redeploy.active_redeploy[U].staged_positions['m2'], { x: 910, y: 1200 });
    }
    // off the battlefield is refused in both (an unrelated check)
    const off = dispatch(ctx, cloneValue(st) as never, setPos(910, -20) as never);
    assert.equal(off.success, false);
  });
}

test('Y5-REDEPLOY-ZONE: a game whose rules_profile fixes it (meta.rules_profile) refuses; the default profile does not', () => {
  const st = JSON.parse(readFileSync(SAVE, 'utf8')) as State;
  delete (st as { _serialization?: unknown })._serialization;
  const withProfile = { ...st, meta: { ...st.meta, rules_profile: { fixed: ['Y5-REDEPLOY-ZONE'] } } };
  assert.equal(createEngineContext(data, { initialState: withProfile as never }).settings.godotDefects?.has('Y5-REDEPLOY-ZONE'), false);
  assert.equal(createEngineContext(data, { initialState: st }).settings.godotDefects?.has('Y5-REDEPLOY-ZONE'), true);
});
