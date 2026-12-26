// fixed: Y1-1 — strategic reserves units destroyed at the end of battle round 3 (20.04: "all strategic reserves units
// that have not made one or more ingress moves are destroyed") never reach SecondaryMissionManager in Godot: the
// alive=false writes are only returned (applied with the END_SCORING result), so check_and_report_unit_destroyed still
// sees every model alive and records nothing (the faithful default: scoring-phase.test.ts pins it). Fixed: the writes
// land before the report, so the SMM records them as destroyed units (units_destroyed_this_turn), as any other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '../src/core/registry.ts';
import { dispatch } from '../src/core/pipeline.ts';
import { Tx } from '../src/core/tx.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { DATA } from './support/stratagem-goldens.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { scoringPhase, CORE_TURN_ENDING_HOOKS } from '../src/phases/scoring/index.ts';
import { GODOT_FAITHFUL, godotDefectsWithout } from '../src/engine/defects.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- test state

function unit(owner: number, extra: Dict = {}): Dict {
  return { owner, status: UnitStatus.DEPLOYED, meta: { name: `U${owner}`, keywords: ['INFANTRY'] }, models: [{ id: 'm1', alive: true, base_mm: 32, position: { x: 400, y: 400 } }], flags: {}, ...extra };
}

function run(fixed: boolean): Dict {
  const ctx = createContext({ registry: new PhaseRegistry([scoringPhase]), seeds: new SeedSource({ testModeSeed: 1 }), turnEndingHooks: CORE_TURN_ENDING_HOOKS, seats: { isAi: () => true, networked: false }, data: DATA, settings: { godotDefects: fixed ? godotDefectsWithout('Y1-1') : GODOT_FAITHFUL } } as never);
  const state: Dict = {
    meta: { phase: Phase.SCORING, active_player: 2, battle_round: 3, first_turn_player: 1, game_config: { player1_type: 'AI', player2_type: 'AI' } },
    board: { objectives: [{ id: 'obj_center', position: { x: 880, y: 1200 }, zone: 'no_mans_land', designation: 'center', radius_mm: 40 }], deployment_zones: [], terrain_features: [] },
    units: { R: unit(1, { status: UnitStatus.IN_RESERVES }), E: unit(1, { status: UnitStatus.UNDEPLOYED, embarked_in: 'R' }), K: unit(2, { status: UnitStatus.IN_RESERVES, flags: { repositioned_to_reserves: true } }) },
    players: { '1': { cp: 0, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 }, '2': { cp: 0, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 } },
    factions: {},
    phase_log: [],
    history: [],
    phase_state: {},
  };
  scoringPhase.enter!(ctx, state as never, new Tx(state as never));
  const r = dispatch(ctx, state as never, { type: 'END_SCORING', player: 2 } as never);
  assert.equal(r.success, true, r.error);
  return state;
}

test('faithful: the reserves die but the SMM records nothing (Godot)', () => {
  const s = run(false);
  assert.equal(s.units.R.models[0].alive, false);
  assert.equal(s.units.E.models[0].alive, false);
  assert.deepEqual(s.secondary_missions?.units_destroyed_this_turn ?? [], []);
});

test('fixed Y1-1: the SMM records R and E as destroyed this turn; K (repositioned) untouched', () => {
  const s = run(true);
  assert.equal(s.units.R.models[0].alive, false);
  assert.equal(s.units.E.models[0].alive, false);
  assert.equal(s.units.K.models[0].alive, true);
  assert.equal(s.meta.battle_round, 4);
  assert.deepEqual(s.mission_manager.kills_this_round, { '1': 0, '2': 2 });
  const ids = ((s.secondary_missions?.units_destroyed_this_turn ?? []) as Dict[]).map((d) => String(d.unit_id)).sort();
  assert.deepEqual(ids, ['E', 'R']);
});
