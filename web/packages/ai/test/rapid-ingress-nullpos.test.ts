// GODOT DEFECT AI4-RI-NULLPOS (.llm/godot-defects-copied.md), Z2's human-game --active (cf_g01, human P2, seq 439):
// P2's Deffkoptas B and Warbikers C / D were destroyed in reserves (every model dead) but keep status IN_RESERVES.
// Godot still offers them for RAPID INGRESS, its evaluator builds a formation for 0 alive models (vacuously valid),
// sends PLACE_RAPID_INGRESS_REINFORCEMENT with six null positions, and its validator accepts that (it skips nulls).
// Fixture: the live room state at the open rapid_ingress decision (d438.1).
//   - faithful (Godot): all three offered; the AI answers USE + an all-null placement; the validator accepts it;
//   - fixed (AI4-RI-NULLPOS): none offered; the AI declines; the validator refuses the all-null placement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cloneValue, dispatch, type DispatchResult, type State } from '@w40k/engine/core';
import { createEngineContext } from '@w40k/engine/engine-context';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { SeedSource } from '@w40k/engine/rng';
import { FIXED_DEFECT_IDS, godotDefectsWithout } from '@w40k/engine/engine';
import { nodeLoadoutContext } from '@w40k/engine/replay';
import { AiDriver } from '../src/driver/loop.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts

const FIX = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/z2-ri-dead-reserves-cf_g01-seq439.json.gz', import.meta.url))).toString()) as Dict;
const data = loadAiData();
const tables = nodeEngineData();

function ctxFor(s: State, fixed: boolean) {
  return createEngineContext(tables, { initialState: s }, {
    seeds: new SeedSource({ testModeSeed: 4001n, counter: 0 }),
    seats: { isAi: (p: number) => p !== 2, networked: false }, // the room: P2 human (the policy plays it)
    ...(fixed ? { settings: { godotDefects: godotDefectsWithout('AI4-RI-NULLPOS') } } : {}),
  });
}

/** The AI's answer to the open rapid_ingress decision (the driver's reactive handler), dispatched on a copy. */
function answer(fixed: boolean): Dict[] {
  const s = cloneValue(FIX.state) as State & Dict;
  // the dump is the room just after P2's USE_RAPID_INGRESS (Deffkoptas B selected, the PLACE pending); the AI's answer
  // starts one step earlier: the prompt open, nothing selected (MovementPhase's members before USE)
  Object.assign(s.phase_state.movement, { _awaiting_rapid_ingress: true, _rapid_ingress_unit_id: '', _rapid_ingress_eligible_units: FIX.openDecisions[0].data.eligible_units });
  // ... and the USE's own records undone: the usage entry (once per phase) and its active ingress effect
  const sm = s.stratagem_manager as Dict;
  sm.usage_history['2'] = (sm.usage_history['2'] as Dict[]).filter((u) => !(String(u.stratagem_id).startsWith('rapid_ingress') && Number(u.phase) === 7 && Number(u.turn) === Number(s.meta.battle_round)));
  sm.active_effects = (sm.active_effects as Dict[]).filter((e) => !String(e.stratagem_id).startsWith('rapid_ingress'));
  const ctx = ctxFor(s, fixed);
  const sent: Dict[] = [];
  const drv = new AiDriver({
    engine: ctx, state: s, mem: seededAiMemory(data, 1), data, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(), isAi: (p) => p === 2, installDecider: false,
    dispatch: (a) => {
      const r = dispatch(ctx, s, a as never) as DispatchResult & Dict;
      sent.push({ type: (a as Dict).type, unit: (a as Dict).unit_id, positions: (a as Dict).model_positions, ok: !!r.success, error: String(r.error ?? '') });
      return r;
    },
  });
  const dec = FIX.openDecisions[0] as Dict;
  drv.observe({ success: true, events: [{ type: 'decision_required', kind: dec.kind, player: dec.player, data: dec.data }], changes: [] } as unknown as DispatchResult);
  drv.drainDeferred();
  return sent;
}

const dead = (s: Dict, id: string): boolean => !(s.units[id].models as Dict[]).some((m) => m.alive !== false);

test('the fixture: the three offered reserve units have no model left, and are still IN_RESERVES', () => {
  const s = FIX.state as Dict;
  const offered = (FIX.openDecisions[0].data.eligible_units as Dict[]).map((e) => e.unit_id);
  assert.deepEqual(offered, ['U_DEFFKOPTAS_B', 'U_WARBIKERS_C', 'U_WARBIKERS_D']);
  for (const id of offered) {
    assert.ok(dead(s, id), `${id} all dead`);
    assert.equal(s.units[id].status, 7, `${id} IN_RESERVES`);
  }
  assert.deepEqual(FIX.policyAction.model_positions, [null, null, null, null, null, null], 'the policy sent six nulls');
});

// the offer (rapidIngressEligibleUnits) on this fixture: engine/test/movement-rapid-ingress-nullpos.test.ts

test('AI: faithful (Godot) sends USE then an all-null placement, which the phase accepts', () => {
  const sent = answer(false);
  assert.deepEqual(sent.map((a) => [a.type, a.ok]), [['USE_RAPID_INGRESS', true], ['PLACE_RAPID_INGRESS_REINFORCEMENT', true]], JSON.stringify(sent));
  assert.ok((sent[1].positions as unknown[]).every((p) => p === null), 'all null');
});

test('AI: fixed declines (no unit has a formation); no placement is sent', () => {
  const sent = answer(true);
  assert.deepEqual(sent.map((a) => a.type), ['DECLINE_RAPID_INGRESS'], JSON.stringify(sent));
  assert.ok(sent[0].ok, sent[0].error);
});

test('validator: faithful (Godot) accepts the all-null placement of a unit with no models left; fixed refuses it', () => {
  const f = cloneValue(FIX.state) as State & Dict;
  assert.equal(ctxFor(f, false).registry.get(Number(f.meta.phase))!.validate(ctxFor(f, false), f, FIX.policyAction).valid, true, 'faithful accepts');
  const s = cloneValue(FIX.state) as State & Dict;
  const ctx = ctxFor(s, true);
  // the dump as it is: just after USE_RAPID_INGRESS, Deffkoptas B selected, the room waiting on the PLACE
  assert.equal(s.phase_state.movement._rapid_ingress_unit_id, 'U_DEFFKOPTAS_B');
  const v = ctx.registry.get(Number(s.meta.phase))!.validate(ctx, s, FIX.policyAction);
  assert.equal(v.valid, false);
  assert.match(String(v.errors), /U_DEFFKOPTAS_B has no models left to set up/);
});

test('new games play it fixed: FIXED_DEFECT_IDS has AI4-RI-NULLPOS', () => {
  assert.ok(FIXED_DEFECT_IDS.includes('AI4-RI-NULLPOS'));
});
