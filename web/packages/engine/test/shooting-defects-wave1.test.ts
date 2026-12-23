// Defect fix wave 1 (.llm/defect-fix-plan.md §1), Shooting phase: Y4-10 and Y4-13 played FIXED (a context whose
// settings.godotDefects lacks the id). The Godot-faithful behaviour stays asserted where it was:
// test/shooting-actions-11e.test.ts (Y4-10: UnportedRuleError) and test/shooting-gut-ports.test.ts (Y4-13).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createContext } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import { Tx } from '../src/core/tx.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { Phase } from '../src/state/schema.ts';
import { dispatch } from '../src/core/index.ts';
import { godotDefectsWithout, GODOT_FAITHFUL } from '../src/engine/defects.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import * as A from '../src/phases/shooting/actions-11e.ts';
import { ScenarioRun } from './support/scenarios/harness.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Godot-shaped JSON state
type Dict = { [key: string]: any };

function unit(id: string, owner: number, positions: Array<[number, number]>): Dict {
  return {
    id, owner, status: 2, flags: {}, attached_to: null, attachment_data: { attached_characters: [] }, embarked_in: null,
    meta: { name: id, keywords: ['INFANTRY'], stats: { objective_control: 2, toughness: 4, save: 3, wounds: 1, move: 6 }, weapons: [] },
    models: positions.map(([x, y], i) => ({ id: `m${i + 1}`, alive: true, current_wounds: 1, wounds: 1, base_mm: 32, base_type: 'circular', position: { x, y } })),
  };
}

function mission(id: string): Dict {
  return {
    meta: { phase: Phase.SHOOTING, active_player: 1, battle_round: 2, turn_number: 3 },
    board: { size: { width: 44, height: 60 }, objectives: [], terrain_features: [], deployment_zones: [] },
    units: { U1: unit('U1', 1, [[400, 400], [430, 400]]), E1: unit('E1', 2, [[400, 2300]]) },
    players: { '1': { cp: 3, vp: 0 }, '2': { cp: 3, vp: 0 } },
    mission_manager: { current_mission: { id } },
  };
}

function fixedSp(state: Dict) {
  const ctx = createContext({ registry: new PhaseRegistry(), data: nodeEngineData(), codex: new CodexHooks(), settings: { godotDefects: godotDefectsWithout('Y4-10') } });
  return shootingFor(ctx, state as never, new Tx(state as never));
}

describe('fixed: Y4-10', () => {
  // 10e missions (Scorched Earth / The Ritual / Terraform) are not 11e content; Godot calls six MissionManager
  // functions that do not exist. Fixed: those missions offer no objective and refuse the action, nothing throws.
  test('Scorched Earth: no burn options, BURN_OBJECTIVE refused', () => {
    const sp = fixedSp(mission('scorched_earth'));
    assert.deepEqual(A.burnObjectiveOptions(sp, 'U1'), []);
    const v = A.validateBurnObjective(sp, { type: 'BURN_OBJECTIVE', actor_unit_id: 'U1', objective_id: 'obj_nml_a' });
    assert.equal(v.valid, false);
  });
  test('The Ritual: no ritual options, PERFORM_RITUAL_ACTION refused', () => {
    const sp = fixedSp(mission('the_ritual'));
    assert.deepEqual(A.ritualActionOptions(sp, 'U1'), []);
    assert.equal(A.validatePerformRitualAction(sp, { type: 'PERFORM_RITUAL_ACTION', actor_unit_id: 'U1', objective_id: 'obj_center' }).valid, false);
  });
  test('Terraform: no terraform options, PERFORM_TERRAFORM_ACTION refused', () => {
    const sp = fixedSp(mission('terraform'));
    assert.deepEqual(A.terraformActionOptions(sp, 'U1'), []);
    assert.equal(A.validatePerformTerraformAction(sp, { type: 'PERFORM_TERRAFORM_ACTION', actor_unit_id: 'U1', objective_id: 'obj_home_1' }).valid, false);
  });
});

// The live state of a Telemon Heavy Dreadnought between weapons 2 and 3 of its sequence (sequential_staged, no
// stage pending): the sequential pause. Only CONTINUE_SEQUENCE / COMPLETE_SHOOTING_FOR_UNIT move on from there.
const g12 = (): Dict => JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/g12-continue-sequence-state.json.gz', import.meta.url))).toString('utf8'));

function atPause(godotDefects: ReadonlySet<never> | typeof GODOT_FAITHFUL) {
  const run = new ScenarioRun({ id: 'y4-13', fixture: 'asym_orks_vs_custodes_postdeploy', rng_seed: 1, steps: [] } as never) as unknown as { ctx: Dict };
  const ctx = { ...run.ctx, settings: { ...run.ctx.settings, godotDefects } } as Dict;
  const st = g12();
  const offered = (ctx.registry.get(Phase.SHOOTING).availableActions(ctx, st) as Dict[]).map((a) => String(a.type));
  const r = dispatch(ctx as never, st as never, { type: 'RESOLVE_SHOOTING', actor_unit_id: 'U_TELEMON_HEAVY_DREADNOUGHT_I', player: 1 } as never) as Dict;
  return { offered, r, st };
}

describe('fixed: Y4-13', () => {
  // 04.03: each weapon makes its attacks once; re-rolling a resolved attack is not allowed (15.02 is the only full
  // re-roll). Fixed: RESOLVE_SHOOTING is neither offered nor accepted at the sequential pause.
  test('at the sequential pause RESOLVE_SHOOTING is not offered and is refused', () => {
    const { offered, r, st } = atPause(godotDefectsWithout('Y4-13') as never);
    assert.ok(!offered.includes('RESOLVE_SHOOTING'), offered.join(','));
    assert.ok(offered.includes('CONTINUE_SEQUENCE'), offered.join(','));
    assert.equal(r.success, false);
    assert.equal(st.phase_state.shooting.resolution_state.current_index, 2, 'the sequence is untouched');
  });
  test('Godot-faithful (the default): offered and accepted, as copied', () => {
    const { offered, r } = atPause(GODOT_FAITHFUL);
    assert.ok(offered.includes('RESOLVE_SHOOTING'));
    assert.equal(r.success, true, String(r.error ?? ''));
  });
});
