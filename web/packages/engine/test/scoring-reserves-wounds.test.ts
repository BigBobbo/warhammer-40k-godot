// GODOT DEFECT AI4-RESERVES-WOUNDS (.llm/godot-defects-copied.md): ScoringPhase._destroy_remaining_reserves (P1-37, end
// of battle round 3) marks the models of units still in reserves dead (alive=false) but keeps their current_wounds,
// and the load repair (StateSerializer.gd:820, serializer.ts validateUnitData: "alive=false but current_wounds>0 —
// setting alive=true") turns them back into living models on the next load (found by Z2 on cf_g01 seq 439:
// Deffkoptas B, Warbikers C / D).
//   - faithful (Godot): wounds kept; a save/load round trip revives the destroyed units;
//   - fixed (new games): current_wounds set to 0 with alive=false; the units stay destroyed across a save/load.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createContext, PhaseRegistry } from '../src/core/registry.ts';
import { dispatch } from '../src/core/pipeline.ts';
import { Tx } from '../src/core/tx.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { DATA } from './support/stratagem-goldens.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { scoringPhase, CORE_TURN_ENDING_HOOKS } from '../src/phases/scoring/index.ts';
import { destroyRemainingReserves } from '../src/phases/scoring/turn-end.ts';
import { FIXED_DEFECT_IDS, godotDefectsWithout } from '../src/engine/defects.ts';
import { loadSave, serializeGameState } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { createEngineContext } from '../src/replay/context.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts

const settings = (fixed: boolean) => (fixed ? { settings: { godotDefects: godotDefectsWithout('AI4-RESERVES-WOUNDS') } } : {});

// ---- turn-end unit test: END_SCORING closing round 3 --------------------------------------------------------------

function endOfRound3(fixed: boolean): Dict {
  const ctx = createContext({ registry: new PhaseRegistry([scoringPhase]), seeds: new SeedSource({ testModeSeed: 1 }), turnEndingHooks: CORE_TURN_ENDING_HOOKS, seats: { isAi: () => true, networked: false }, data: DATA, ...settings(fixed) });
  const model = (id: string, w: number) => ({ id, alive: true, current_wounds: w, wounds: 3, base_mm: 32, position: null });
  const state: Dict = {
    meta: { phase: Phase.SCORING, active_player: 2, battle_round: 3, first_turn_player: 1, game_config: { player1_type: 'AI', player2_type: 'AI' } },
    board: { objectives: [{ id: 'obj_center', position: { x: 880, y: 1200 }, zone: 'no_mans_land', designation: 'center', radius_mm: 40 }], deployment_zones: [], terrain_features: [] },
    units: {
      R: { owner: 1, status: UnitStatus.IN_RESERVES, meta: { name: 'R', keywords: ['INFANTRY'] }, models: [model('m1', 3), model('m2', 2)], flags: {} },
      D: { owner: 1, status: UnitStatus.DEPLOYED, meta: { name: 'D', keywords: ['INFANTRY'] }, models: [{ ...model('m1', 3), position: { x: 400, y: 400 } }], flags: {} },
    },
    players: { '1': { cp: 0, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 }, '2': { cp: 0, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 } },
    factions: {}, phase_log: [], history: [], phase_state: {},
  };
  scoringPhase.enter!(ctx, state as never, new Tx(state));
  const r = dispatch(ctx, state as never, { type: 'END_SCORING', player: 2 });
  assert.equal(r.success, true, r.error);
  assert.equal(state.meta.battle_round, 4);
  return state;
}

test('END_SCORING closing round 3, faithful (Godot): reserve models are marked dead and keep their wounds', () => {
  const s = endOfRound3(false);
  assert.deepEqual((s.units.R.models as Dict[]).map((m) => [m.alive, m.current_wounds]), [[false, 3], [false, 2]]);
  assert.deepEqual([s.units.D.models[0].alive, s.units.D.models[0].current_wounds], [true, 3], 'a deployed unit is untouched');
});

test('END_SCORING closing round 3, fixed: reserve models are marked dead with 0 wounds; a deployed unit is untouched', () => {
  const s = endOfRound3(true);
  assert.deepEqual((s.units.R.models as Dict[]).map((m) => [m.alive, m.current_wounds]), [[false, 0], [false, 0]]);
  assert.deepEqual([s.units.D.models[0].alive, s.units.D.models[0].current_wounds], [true, 3]);
});

// ---- save/load round trip on Z2's state ----------------------------------------------------------------------------

const FIX = JSON.parse(gunzipSync(readFileSync(new URL('../../ai/test/fixtures/z2-ri-dead-reserves-cf_g01-seq439.json.gz', import.meta.url))).toString()) as Dict;
const DEAD = ['U_DEFFKOPTAS_B', 'U_WARBIKERS_C', 'U_WARBIKERS_D'];

/** Z2's state rewound to the end of round 3 (P2's three reserve units alive again), the destruction run, then saved and loaded. */
function destroyedThenReloaded(fixed: boolean): { before: Dict; after: Dict } {
  const s = cloneValue(FIX.state) as Dict;
  for (const id of DEAD) for (const m of s.units[id].models as Dict[]) m.alive = true;
  s.meta.battle_round = 3;
  const ctx = createEngineContext(nodeEngineData(), { initialState: s as never }, { seeds: new SeedSource({ testModeSeed: 1, counter: 0 }), ...settings(fixed) });
  const changes = destroyRemainingReserves(ctx, s as never, new Tx(s));
  applyChanges(s, changes);
  const loaded = loadSave(serializeGameState(s as never, { codec: nodeGzipCodec } as never), { codec: nodeGzipCodec });
  assert.ok(loaded.ok, 'load');
  return { before: s, after: (loaded as Dict).state as Dict };
}

const aliveIn = (s: Dict, id: string): number => (s.units[id].models as Dict[]).filter((m) => m.alive !== false).length;

test('the fixture: P2\'s three reserve units were destroyed at the end of round 3 with wounds left (as Godot leaves them)', () => {
  for (const id of DEAD) {
    const ms = FIX.state.units[id].models as Dict[];
    assert.equal(Number(FIX.state.units[id].status), UnitStatus.IN_RESERVES);
    assert.ok(ms.every((m) => m.alive === false && Number(m.current_wounds) > 0), `${id}: dead with wounds`);
  }
});

test('save/load, faithful (Godot): the destroyed reserve units come back to life on load', () => {
  const { before, after } = destroyedThenReloaded(false);
  for (const id of DEAD) {
    assert.equal(aliveIn(before, id), 0, `${id} destroyed`);
    assert.equal(aliveIn(after, id), (after.units[id].models as unknown[]).length, `${id} revived by the load repair`);
  }
});

test('save/load, fixed: the destroyed reserve units stay destroyed (0 wounds)', () => {
  const { before, after } = destroyedThenReloaded(true);
  for (const id of DEAD) {
    assert.equal(aliveIn(before, id), 0, `${id} destroyed`);
    assert.equal(aliveIn(after, id), 0, `${id} still destroyed after load`);
    assert.ok((after.units[id].models as Dict[]).every((m) => Number(m.current_wounds) === 0));
  }
});

test('new games play it fixed: FIXED_DEFECT_IDS has AI4-RESERVES-WOUNDS', () => {
  assert.ok(FIXED_DEFECT_IDS.includes('AI4-RESERVES-WOUNDS'));
});
