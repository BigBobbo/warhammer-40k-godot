// REDEPLOY-RESERVES (.llm/defect-fix-plan.md). "After both armies have deployed, select up to three units ... you can set those units
// up in strategic reserves": they have to be able to arrive, and the game has to go on after the third.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dispatch, startPhase } from '../src/core/index.ts';
import type { State } from '../src/core/index.ts';
import { createEngineContext } from '../src/replay/context.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { DEFAULT_SETTINGS } from '../src/engine/context.ts';
import { GODOT_FAITHFUL, godotDefectsWithout } from '../src/engine/defects.ts';
import { redeploymentAvailableActions } from '../src/phases/setup/redeployment.ts';
import { Phase } from '../src/state/schema.ts';

const SAVE = new URL('../../../../40k/tests/saves/audit_baseline_postdeploy.w40ksave', import.meta.url);
const data = nodeEngineData();

function sendThree(fixed: boolean) {
  const st = JSON.parse(readFileSync(SAVE, 'utf8')) as State;
  delete (st as { _serialization?: unknown })._serialization;
  // the Orks of seat 2, with an enhancement that sends three units into reserve
  const orks = Object.values(st.units as Record<string, any>).filter((u) => Number(u.owner) === 2);
  orks[0].meta.enhancements = ["Razgit's Magik Map"];
  st.meta.phase = Phase.REDEPLOYMENT;
  const ctx = createEngineContext(data, { initialState: st, rng: { testModeSeed: 1, counter: 0 } } as never, { settings: { ...DEFAULT_SETTINGS, godotDefects: fixed ? godotDefectsWithout('REDEPLOY-RESERVES') : GODOT_FAITHFUL } });
  startPhase(ctx, st as never);
  const sent: string[] = [];
  for (let i = 0; i < 3; i++) {
    const a = redeploymentAvailableActions(ctx, st).find((x) => x.type === 'SEND_TO_STRATEGIC_RESERVES');
    assert.ok(a, `offer ${i + 1}`);
    const r = dispatch(ctx, st as never, { ...a, player: 2 } as never);
    assert.equal(r.success, true, String(r.error ?? ''));
    sent.push(String(a.unit_id));
  }
  return { ctx, st, sent };
}

test('GODOT DEFECT REDEPLOY-RESERVES (faithful): the units are gone and the phase is stuck', () => {
  const { ctx, st, sent } = sendThree(false);
  for (const id of sent) assert.equal(Number(st.units[id].status), 0);
  assert.equal(st.meta.phase, Phase.REDEPLOYMENT);
  assert.deepEqual(redeploymentAvailableActions(ctx, st), []);
});
test('REDEPLOY-RESERVES fixed (new games): they wait in strategic reserves and the game goes on', () => {
  const { st, sent } = sendThree(true);
  for (const id of sent) {
    assert.equal(Number(st.units[id].status), 7);
    assert.equal(st.units[id].reserve_type, 'strategic_reserves');
    for (const u of Object.values(st.units as Record<string, any>)) if (u.attached_to === id) assert.equal(Number(u.status), 7, `${u.id} goes with it`);
  }
  assert.notEqual(st.meta.phase, Phase.REDEPLOYMENT);
});

/** Seat 1 alone may redeploy, and seat 2 was the last to deploy. */
function firstTurn(fixed: boolean) {
  const st = JSON.parse(readFileSync(SAVE, 'utf8')) as State;
  delete (st as { _serialization?: unknown })._serialization;
  const mine = Object.values(st.units as Record<string, any>).find((u) => Number(u.owner) === 1 && Number(u.status) === 2 && !u.attached_to && !u.embarked_in);
  mine.meta.abilities = [...(mine.meta.abilities ?? []), { name: 'Phantasm' }];
  st.meta.phase = Phase.REDEPLOYMENT;
  st.meta.active_player = 2;
  const ctx = createEngineContext(data, { initialState: st, rng: { testModeSeed: 1, counter: 0 } } as never, { settings: { ...DEFAULT_SETTINGS, godotDefects: fixed ? godotDefectsWithout('REDEPLOY-TURN') : GODOT_FAITHFUL } });
  startPhase(ctx, st as never);
  return { ctx, st, unit: String(mine.id) };
}

test('GODOT DEFECT REDEPLOY-TURN (faithful): the turn stays with the seat that has nothing to redeploy', () => {
  const { ctx, st } = firstTurn(false);
  assert.equal(Number(st.meta.active_player), 2);
  assert.deepEqual(redeploymentAvailableActions(ctx, st), []);
});
test('REDEPLOY-TURN fixed (new games): the seat that may redeploy has the turn, and the game goes on', () => {
  const { ctx, st, unit } = firstTurn(true);
  assert.equal(Number(st.meta.active_player), 1);
  const skip = redeploymentAvailableActions(ctx, st).find((a) => a.type === 'SKIP_REDEPLOY' && a.unit_id === unit);
  assert.ok(skip);
  assert.equal(dispatch(ctx, st as never, { ...skip, player: 1 } as never).success, true);
  assert.notEqual(st.meta.phase, Phase.REDEPLOYMENT);
});
