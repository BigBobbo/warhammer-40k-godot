// fixed: R1-5 — Scorched Earth's BURN_OBJECTIVE (10e mission pack; MissionData scorched_earth, scoring_type
// hold_and_burn). Godot commit 5085ea6ed (P2-82) added MissionManager.get_burnable_objectives_for_unit /
// register_burn_action / score_end_of_game_burn_bonus; a later rewrite lost the first two, so ShootingPhase's burn
// calls a nonexistent function (GODOT DEFECT R1-5, the burn slice of Y4-10). Faithful: UnportedRuleError (as Godot's
// SCRIPT ERROR); Y4-10 fixed alone: no burn options; R1-5 fixed: the 5085ea6ed functions (missions/primary/burn.ts).
// No Godot oracle exists (Godot has no working burn): these pin 5085ea6ed's behaviour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import { Tx } from '../src/core/tx.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { Phase } from '../src/state/schema.ts';
import { UnportedRuleError } from '../src/phases/unported.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import * as A from '../src/phases/shooting/actions-11e.ts';
import { endOfGameBurnBonus } from '../src/missions/primary/burn.ts';
import { GODOT_FAITHFUL, godotDefectsWithout } from '../src/engine/defects.ts';
import type { GodotDefectId } from '../src/engine/defects.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- test state

const unit = (id: string, owner: number, positions: Array<[number, number]>): Dict => ({
  id,
  owner,
  status: 2,
  flags: {},
  attached_to: null,
  attachment_data: { attached_characters: [] },
  embarked_in: null,
  meta: { name: id, keywords: ['INFANTRY'], stats: { objective_control: 2, toughness: 4, save: 3, wounds: 1, move: 6 }, weapons: [] },
  models: positions.map(([x, y], i) => ({ id: `m${i + 1}`, alive: true, current_wounds: 1, wounds: 1, base_mm: 32, base_type: 'circular', position: { x, y } })),
});

/** P1's U1 at (400, 400) px; objectives around it (px), P1 controls all but obj_nml_b. */
function mkState(): Dict {
  const obj = (id: string, x: number, y: number, zone: string): Dict => ({ id, position: { x, y }, zone, radius_mm: 40 });
  return {
    meta: { phase: Phase.SHOOTING, active_player: 1, battle_round: 2, turn_number: 3 },
    board: {
      size: { width: 44, height: 60 },
      objectives: [obj('obj_nml_a', 430, 480, 'no_mans_land'), obj('obj_home_1', 400, 440, 'player1'), obj('obj_home_2', 400, 520, 'player2'), obj('obj_nml_b', 430, 470, 'no_mans_land'), obj('obj_nml_far', 1200, 1200, 'no_mans_land')],
      terrain_features: [],
      deployment_zones: [],
    },
    units: { U1: unit('U1', 1, [[400, 400]]), E1: unit('E1', 2, [[400, 2300]]) },
    players: { '1': { cp: 3, vp: 0, primary_vp: 0 }, '2': { cp: 3, vp: 0, primary_vp: 0 } },
    mission_manager: {
      current_mission: { id: 'scorched_earth', scoring_type: 'hold_and_burn', scoring_rules: { burn_nml_vp: 5, burn_enemy_vp: 10 } },
      objective_control_state: { obj_nml_a: 1, obj_home_1: 1, obj_home_2: 1, obj_nml_b: 2, obj_nml_far: 1 },
      sticky_objectives: { obj_nml_a: { player: 1 } },
      burned_objectives_meta: {},
      burned_objectives_arr: [],
      removed_objectives: [],
    },
  };
}

function rig(defects: ReadonlySet<GodotDefectId>): { sp: ReturnType<typeof shootingFor>; state: Dict; tx: Tx } {
  const state = mkState();
  const quiet = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
  const ctx = createContext({ registry: new PhaseRegistry(), data: nodeEngineData(), logger: quiet, settings: { godotDefects: defects } } as never);
  const tx = new Tx(state as never);
  return { sp: shootingFor(ctx, state as never, tx), state, tx };
}

test('faithful: the burn query has no Godot implementation (UnportedRuleError); Y4-10 fixed alone: no options', () => {
  assert.throws(() => A.burnObjectiveOptions(rig(GODOT_FAITHFUL).sp, 'U1'), (e: unknown) => e instanceof UnportedRuleError);
  assert.deepEqual(A.burnObjectiveOptions(rig(godotDefectsWithout('Y4-10')).sp, 'U1'), []);
});

test('fixed R1-5: the burnable objectives — NML or the enemy zone, controlled, not burned, within 3.787" of a model', () => {
  const opts = A.burnObjectiveOptions(rig(godotDefectsWithout('Y4-10', 'R1-5')).sp, 'U1');
  assert.deepEqual(opts.map((o) => [o.objective_id, o.zone, o.burn_vp]), [
    ['obj_nml_a', 'no_mans_land', 5],
    ['obj_home_2', 'player2', 10],
  ]);
  // obj_home_1: own zone; obj_nml_b: P2 controls it; obj_nml_far: out of range
});

test('fixed R1-5: BURN_OBJECTIVE burns at once — recorded, control and sticky dropped, no longer burnable', () => {
  const { sp, state } = rig(godotDefectsWithout('Y4-10', 'R1-5'));
  assert.deepEqual(A.validateBurnObjective(sp, { type: 'BURN_OBJECTIVE', actor_unit_id: 'U1', objective_id: 'obj_nml_a' } as never), { valid: true, errors: [] });
  const r = A.processBurnObjective(sp, { type: 'BURN_OBJECTIVE', actor_unit_id: 'U1', objective_id: 'obj_nml_a' } as never);
  assert.equal(r.success, true);
  const mm = state.mission_manager;
  assert.deepEqual(mm.burned_objectives_arr, ['obj_nml_a']);
  assert.deepEqual(mm.burned_objectives_meta, { obj_nml_a: { player: 1, unit_id: 'U1', zone: 'no_mans_land' } });
  assert.equal(Object.hasOwn(mm.objective_control_state, 'obj_nml_a'), false);
  assert.equal(Object.hasOwn(mm.sticky_objectives, 'obj_nml_a'), false);
  assert.deepEqual(A.burnObjectiveOptions(sp, 'U1').map((o) => o.objective_id), ['obj_home_2']);
});

test('fixed R1-5: the end-of-battle burn bonus — +5 per NML, +10 per enemy-zone objective burned, to the burner', () => {
  const { sp, state } = rig(godotDefectsWithout('Y4-10', 'R1-5'));
  assert.equal(A.missionActions(sp.ctx).register_burn_action(sp.ctx, sp, 'U1', 'obj_nml_a'), true);
  assert.equal(A.missionActions(sp.ctx).register_burn_action(sp.ctx, sp, 'U1', 'obj_home_2'), true);
  assert.equal(A.missionActions(sp.ctx).register_burn_action(sp.ctx, sp, 'U1', 'obj_nml_b'), false, 'not controlled by P1');
  const bonus = endOfGameBurnBonus(state);
  const writes = Object.fromEntries(bonus.changes.filter((c) => c.op === 'set').map((c) => [c.path, (c as Dict).value]));
  assert.deepEqual(writes, { 'players.1.primary_vp': 15, 'players.1.vp': 15 });
});

test('fixed R1-5: the final END_SCORING pays the burn bonus (faithful: nothing)', async () => {
  const { createContext: cc, PhaseRegistry: PR } = await import('../src/core/registry.ts');
  const { dispatch } = await import('../src/core/pipeline.ts');
  const { SeedSource } = await import('../src/rng/seeds.ts');
  const { DATA } = await import('./support/stratagem-goldens.ts');
  const { scoringPhase, CORE_TURN_ENDING_HOOKS } = await import('../src/phases/scoring/index.ts');
  const run = (defects: ReadonlySet<GodotDefectId>): Dict => {
    const ctx = cc({ registry: new PR([scoringPhase]), seeds: new SeedSource({ testModeSeed: 1 }), turnEndingHooks: CORE_TURN_ENDING_HOOKS, seats: { isAi: () => true, networked: false }, data: DATA, settings: { godotDefects: defects } } as never);
    const state: Dict = {
      meta: { phase: Phase.SCORING, active_player: 2, battle_round: 5, first_turn_player: 1, game_config: { player1_type: 'AI', player2_type: 'AI' } },
      board: { objectives: [{ id: 'obj_center', position: { x: 880, y: 1200 }, zone: 'no_mans_land', designation: 'center', radius_mm: 40 }], deployment_zones: [], terrain_features: [] },
      units: {},
      players: { '1': { cp: 0, vp: 0, primary_vp: 0, secondary_vp: 0 }, '2': { cp: 0, vp: 0, primary_vp: 0, secondary_vp: 0 } },
      factions: {},
      phase_log: [],
      history: [],
      phase_state: {},
      mission_manager: { current_mission: { id: 'scorched_earth', scoring_type: 'hold_and_burn', scoring_rules: { burn_nml_vp: 5, burn_enemy_vp: 10 } }, burned_objectives_meta: { obj_nml_a: { player: 1, unit_id: 'U1', zone: 'no_mans_land' } }, burned_objectives_arr: ['obj_nml_a'] },
    };
    scoringPhase.enter!(ctx, state as never, new Tx(state as never));
    const r = dispatch(ctx, state as never, { type: 'END_SCORING', player: 2 } as never);
    assert.equal(r.success, true, r.error);
    assert.equal(state.meta.game_ended, true);
    return state;
  };
  assert.equal(run(GODOT_FAITHFUL).players['1'].vp, 0);
  const fixed = run(godotDefectsWithout('Y4-10', 'R1-5'));
  assert.equal(fixed.players['1'].primary_vp, 5);
  assert.equal(fixed.meta.winner, 1);
});
