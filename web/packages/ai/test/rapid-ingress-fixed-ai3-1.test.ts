// GODOT DEFECT AI3-1 (.llm/defect-fix-plan.md, wave 1): AIDecisionMaker.evaluate_rapid_ingress tries a
// strategic-reserves unit with Deep Strike as 'deep_strike' first (P2-80), but when candidate 0 fails it
// validates the alternates with the unit's own reserve_type ('strategic_reserves': wholly within 6" of an
// edge, not in the opponent's zone before round 3) instead of the type being tried. Core rules 24.09 DEEP
// STRIKE: an ingress move (20.04) of a unit with Deep Strike "can be set up anywhere on the battlefield that
// is more than 8" horizontally from all enemy units, even if that is within your opponent's deployment zone".
//   faithful (the default, Godot's): an alternate is kept only if it also passes the strategic-reserves check;
//   fixed (AI3-1 off): the alternates are judged by the Deep Strike rules they are placed under, and the
//   placement the AI sends is one the Movement phase accepts as a Deep Strike set-up.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type Action, type EngineContext, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { isUnitEngaged } from '@w40k/engine/targeting';
import { Phase, UnitStatus } from '@w40k/engine/state';
import { createAiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { enginePorts } from '../src/ports/engine.ts';
import { godotDefectsWithout } from '@w40k/engine/engine';
import { evaluateRapidIngress } from '../src/phases/movement-reactive.ts';
import { evaluateRapidIngress as evaluateRapidIngressDriver } from '../src/reactive/evaluators.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';
import { engineDataTables } from './support/engine-data.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- recorded bundle JSON

const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const BUNDLE = readBundle(FILE);
const DATA = loadAiData();

/** A strategic-reserves copy of P1's Custodian Guard Zeta with Deep Strike, over the bundle's final board (P2 active). */
function decide(fixed: boolean, impl: typeof evaluateRapidIngress = evaluateRapidIngress): { eng: EngineContext; state: State; use: Obj } {
  const state: State = cloneValue(BUNDLE.final_snapshot);
  const s = state as Obj;
  const u = cloneValue(s.units.U_CUSTODIAN_GUARD_F) as Obj;
  u.id = 'U_TEST_RESERVE';
  u.status = UnitStatus.IN_RESERVES;
  u.reserve_type = 'strategic_reserves';
  u.meta.abilities = [...(u.meta.abilities ?? []), 'Deep Strike'];
  for (const m of u.models) { m.position = null; m.alive = true; }
  s.units.U_TEST_RESERVE = u;
  s.meta.active_player = 2;
  const eng: EngineContext = engineContextFor(fromBundle(BUNDLE, FILE), {
    data: engineDataTables() as never,
    stratagemRules: { is_unit_engaged: (id: string, board: Obj) => isUnitEngaged(id, board) },
    ...(fixed ? { settings: { godotDefects: godotDefectsWithout('AI3-1') } } : {}),
  });
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine: eng, state, log: () => {}, ports: enginePorts(eng, state, nodeLoadoutContext()) });
  const use = impl(c, 1, [{ unit_id: 'U_TEST_RESERVE', unit_name: 'Reserve' }], cloneValue(state) as Obj) as Obj;
  return { eng, state, use };
}

/** The Movement phase's own check of the placement, as the selected Rapid Ingress unit. */
function phaseAccepts(eng: EngineContext, state: State, placement: Obj): { valid: boolean; errors: unknown[] } {
  const copy = cloneValue(state) as Obj;
  copy.meta.phase = Phase.MOVEMENT;
  const ml = ((copy.phase_state ??= {}).movement ??= {}) as Obj;
  ml._rapid_ingress_unit_id = 'U_TEST_RESERVE';
  ml._rapid_ingress_player = 1;
  ml._awaiting_rapid_ingress = false;
  ml._rapid_ingress_eligible_units = [];
  const v = eng.registry.get(Phase.MOVEMENT)!.validate(eng, copy as State, { ...placement, player: 1 } as Action);
  return { valid: !!v.valid, errors: (v.errors ?? []) as unknown[] };
}

describe('faithful: AI3-1 (Godot)', () => {
  test('a Deep Strike alternate is kept only where the strategic-reserves check also passes (6" edge band)', () => {
    const { use } = decide(false);
    const p = use._placement_action as Obj;
    assert.equal(use.type, 'USE_RAPID_INGRESS');
    assert.equal(p.placement_type, 'deep_strike');
    assert.deepEqual(p.model_positions[0], { x: 66.49606323242188, y: 190 });
  });
});

describe('fixed: AI3-1 (24.09 DEEP STRIKE: anywhere more than 8" from enemy units)', () => {
  test('the alternates are judged by the Deep Strike rules they are placed under', () => {
    const faithful = decide(false).use._placement_action as Obj;
    const { eng, state, use } = decide(true);
    const p = use._placement_action as Obj;
    assert.equal(use.type, 'USE_RAPID_INGRESS');
    assert.equal(p.placement_type, 'deep_strike');
    assert.notDeepEqual(p.model_positions, faithful.model_positions, 'an earlier Deep Strike alternate is no longer skipped');
    assert.deepEqual(p.model_positions[0], { x: 282.81573486328125, y: 1473.5999755859375 });
    const v = phaseAccepts(eng, state, p);
    assert.ok(v.valid, `the Movement phase accepts it as a Deep Strike set-up: ${v.errors.join('; ')}`);
  });
});

// The driver's live copy (reactive/evaluators.ts evaluateRapidIngress, AIPlayer's reactive handler) had the same
// Godot behaviour unmarked; it now follows the AI3-1 switch too (wave 13).
describe('AI3-1 in the driver\'s evaluateRapidIngress (reactive/evaluators.ts)', () => {
  test('faithful: the same Godot alternate as phases/movement-reactive.ts', () => {
    const { use } = decide(false, evaluateRapidIngressDriver as typeof evaluateRapidIngress);
    assert.deepEqual((use._placement_action as Obj).model_positions[0], (decide(false).use._placement_action as Obj).model_positions[0]);
  });
  test('fixed: the alternates are judged by the Deep Strike rules, and the Movement phase accepts the set-up', () => {
    const faithful = decide(false, evaluateRapidIngressDriver as typeof evaluateRapidIngress).use._placement_action as Obj;
    const { eng, state, use } = decide(true, evaluateRapidIngressDriver as typeof evaluateRapidIngress);
    const p = use._placement_action as Obj;
    assert.equal(use.type, 'USE_RAPID_INGRESS');
    assert.equal(p.placement_type, 'deep_strike');
    assert.notDeepEqual(p.model_positions, faithful.model_positions);
    const v = phaseAccepts(eng, state, p);
    assert.ok(v.valid, v.errors.join('; '));
  });
});
