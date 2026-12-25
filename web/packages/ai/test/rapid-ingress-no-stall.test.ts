// GODOT DEFECT AI3-RI1 (.llm/defect-fix-plan.md, wave 1): the human-active guard below is the FIXED rules
// (godotDefectsWithout('AI3-RI1'), as real games run); faithful (the default) keeps Godot's sequence and its stall.
// Z4-5 (Custodes web play-test): the Orks AI's Rapid Ingress placement failed coherency and the
// game waited on that player forever. Godot does the same (AIPlayer._execute_rapid_ingress_sequence
// only logs a failed PLACE_RAPID_INGRESS_REINFORCEMENT; after USE_RAPID_INGRESS the phase refuses
// DECLINE_RAPID_INGRESS, so the window never closes; evaluate_rapid_ingress never checks coherency).
// An AI active player then ends its phase regardless (Godot's recorded AI-vs-AI games: the unit
// stays in reserves), but a HUMAN active player is held waiting on the AI. With a human active
// player the TS driver now checks the placement against the Movement phase's own validation
// first, as if the unit were selected, and declines when it would be refused. These tests drive
// the real rapid_ingress handler with the real engine validation:
//   - human active, a placement the engine accepts: USE then PLACE (Godot's order);
//   - human active, one model pulled 10" away (incoherent): DECLINE only, no CP spent;
//   - AI active, the same incoherent placement: USE then PLACE, exactly Godot's (no pre-check).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type Action, type EngineContext, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { isUnitEngaged } from '@w40k/engine/targeting';
import { Phase, UnitStatus } from '@w40k/engine/state';
import { FIXED_DEFECT_IDS, godotDefectsWithout } from '@w40k/engine/engine';
import type { GodotDefectId } from '@w40k/engine/engine';
import { createAiContext, type AiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { enginePorts } from '../src/ports/engine.ts';
import { reactiveHandlerFor, type ReactiveDriver } from '../src/driver/reactive.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';
import { engineDataTables } from './support/engine-data.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- recorded bundle JSON

const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const BUNDLE = readBundle(FILE);
const DATA = loadAiData();

/** reactive-evaluators.test.ts's rig: an AiContext over the bundle's final snapshot, plus a deep-striking reserve for P1. */
function rig(fixed = true, fixes: GodotDefectId[] = ['AI3-RI1']): { c: AiContext; eng: EngineContext; state: State; logs: string[] } {
  const state: State = cloneValue(BUNDLE.final_snapshot);
  const s = state as Obj;
  const u = cloneValue(s.units.U_CUSTODIAN_GUARD_F) as Obj;
  u.id = 'U_TEST_RESERVE';
  u.status = UnitStatus.IN_RESERVES;
  u.reserve_type = 'deep_strike';
  for (const m of u.models) m.position = null;
  s.units.U_TEST_RESERVE = u;
  const eng: EngineContext = engineContextFor(fromBundle(BUNDLE, FILE), {
    data: engineDataTables() as never,
    stratagemRules: { is_unit_engaged: (id: string, board: Obj) => isUnitEngaged(id, board) },
    ...(fixed ? { settings: { godotDefects: godotDefectsWithout(...fixes) } } : {}),
  });
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  const logs: string[] = [];
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine: eng, state, log: (m) => logs.push(m), ports: enginePorts(eng, state, nodeLoadoutContext()) });
  return { c, eng, state, logs };
}

/** A ReactiveDriver over the rig: defer runs at once, submit records, validateOnCopy is the engine's (as AiDriver.validateOnCopy). */
function driver(r: ReturnType<typeof rig>, mangle: (a: Obj) => void, aiActive: boolean): { drv: ReactiveDriver; submitted: Obj[] } {
  const submitted: Obj[] = [];
  const handler = r.eng.registry.get(Phase.MOVEMENT)!;
  const drv: ReactiveDriver = {
    c: r.c,
    isAi: (p) => p === 1 || aiActive,
    snapshot: () => cloneValue(r.state) as Obj,
    unitName: (id) => String((r.state as Obj).units[id]?.meta?.name ?? id),
    submitReactive: (_p, d) => void submitted.push(d),
    defer: (fn) => fn(),
    submit: (a) => {
      submitted.push(a);
      if (a.type === 'PLACE_RAPID_INGRESS_REINFORCEMENT') mangle(a); // what the phase receives
      return { success: true };
    },
    bumpActions: () => {},
    gameOver: () => false,
    validateOnCopy: (action, prepare) => {
      const copy = cloneValue(r.state) as Obj;
      copy.meta.phase = Phase.MOVEMENT;
      prepare(copy);
      const a = cloneValue(action) as Obj;
      mangle(a);
      const v = handler.validate(r.eng, copy as State, a as Action);
      return { valid: !!v.valid, errors: (v.errors ?? []) as unknown[] };
    },
  };
  return { drv, submitted };
}

const run = (mangle: (a: Obj) => void, aiActive = false, fixed = true, fixes?: GodotDefectId[]) => {
  const r = rig(fixed, fixes);
  (r.state as Obj).meta.active_player = 2; // P1 (the AI) answers the opponent's end-of-Movement prompt
  const { drv, submitted } = driver(r, mangle, aiActive);
  const before = JSON.stringify(r.state);
  reactiveHandlerFor('rapid_ingress', Phase.MOVEMENT)!(drv, 1, { defending_player: 1, eligible_units: [{ unit_id: 'U_TEST_RESERVE', unit_name: 'Reserve' }] });
  assert.equal(JSON.stringify(r.state), before, 'the check writes nothing to the live state');
  return { r, submitted };
};

const incoherent = (a: Obj): void => {
  const p = a.model_positions as Obj[];
  p[0] = { x: p[0].x, y: p[0].y - 400 }; // 10" from the rest of the unit
};

// 15.07 RAPID INGRESS / 20.04 INGRESS MOVE: the unit is set up as an ingress move; 03.03 coherency applies to the set-up.
describe('fixed: AI3-RI1 (the human active player is never held waiting on a set-up the phase refuses)', () => {
  test('Rapid Ingress (human active): a placement the phase accepts is used and placed (USE, then PLACE)', () => {
    const { submitted } = run(() => {});
    assert.deepEqual(submitted.map((a) => a.type), ['USE_RAPID_INGRESS', 'PLACE_RAPID_INGRESS_REINFORCEMENT']);
    assert.equal(submitted[0].unit_id, 'U_TEST_RESERVE');
    assert.equal(submitted[1].player, 1);
  });

  test('Rapid Ingress (human active): a placement the phase would refuse (coherency) is declined, not used (no stall)', () => {
    const { r, submitted } = run(incoherent);
    assert.deepEqual(submitted.map((a) => a.type), ['DECLINE_RAPID_INGRESS']);
    assert.equal(submitted[0].player, 1);
    assert.match(String(submitted[0]._ai_description), /^AI declines Rapid Ingress \(placement invalid: .*oherency/i);
    assert.ok(r.logs.some((l) => l.includes('would be refused') && l.includes('declining instead of stalling')));
  });

  test('Rapid Ingress (AI active): no pre-check, the Godot sequence even for a placement the phase will refuse', () => {
    const { r, submitted } = run(incoherent, true);
    assert.deepEqual(submitted.map((a) => a.type), ['USE_RAPID_INGRESS', 'PLACE_RAPID_INGRESS_REINFORCEMENT']);
    assert.ok(!r.logs.some((l) => l.includes('would be refused')));
  });
});

test('faithful: AI3-RI1 (Godot) — human active, a placement the phase will refuse is still used then placed (the stall)', () => {
  const { r, submitted } = run(incoherent, false, false);
  assert.deepEqual(submitted.map((a) => a.type), ['USE_RAPID_INGRESS', 'PLACE_RAPID_INGRESS_REINFORCEMENT']);
  assert.ok(!r.logs.some((l) => l.includes('would be refused')));
});

// GODOT DEFECT AI4-RI-PLACE (.llm/defect-fix-plan.md §B): Godot spends the CP (USE_RAPID_INGRESS) before its one
// placement attempt, whoever is active; a refused placement leaves the unit in reserves with the CP gone. Fixed
// (godotDefectsWithout('AI4-RI-PLACE'), in FIXED_DEFECT_IDS: new games): the placement is checked for every seat first.
describe('fixed: AI4-RI-PLACE (the placement is checked before the CP is spent, for every seat)', () => {
  test('Rapid Ingress (AI active): a placement the phase would refuse is declined, no CP spent', () => {
    const { r, submitted } = run(incoherent, true, true, ['AI4-RI-PLACE']);
    assert.deepEqual(submitted.map((a) => a.type), ['DECLINE_RAPID_INGRESS']);
    assert.match(String(submitted[0]._ai_description), /^AI declines Rapid Ingress \(placement invalid: .*oherency/i);
    assert.ok(r.logs.some((l) => l.includes('would be refused') && l.includes('before spending the CP (AI4-RI-PLACE fixed)')));
  });

  test('Rapid Ingress (AI active): a placement the phase accepts is used and placed (USE, then PLACE)', () => {
    const { submitted } = run(() => {}, true, true, ['AI4-RI-PLACE']);
    assert.deepEqual(submitted.map((a) => a.type), ['USE_RAPID_INGRESS', 'PLACE_RAPID_INGRESS_REINFORCEMENT']);
  });

  test('new games play it fixed: FIXED_DEFECT_IDS has AI4-RI-PLACE (with AI3-RI1)', () => {
    assert.ok(FIXED_DEFECT_IDS.includes('AI4-RI-PLACE'));
    assert.ok(FIXED_DEFECT_IDS.includes('AI3-RI1'));
    const { submitted } = run(incoherent, false, true, [...FIXED_DEFECT_IDS]);
    assert.deepEqual(submitted.map((a) => a.type), ['DECLINE_RAPID_INGRESS'], 'human active, both fixes: declined');
  });
});

test('faithful: AI4-RI-PLACE (Godot) — AI active, a placement the phase will refuse is still used then placed (CP spent)', () => {
  const { r, submitted } = run(incoherent, true, false);
  assert.deepEqual(submitted.map((a) => a.type), ['USE_RAPID_INGRESS', 'PLACE_RAPID_INGRESS_REINFORCEMENT']);
  assert.ok(!r.logs.some((l) => l.includes('would be refused')));
});
