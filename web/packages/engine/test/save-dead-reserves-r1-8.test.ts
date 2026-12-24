// R1-8: a model can be dead (alive=false) with wounds left, and the save loader brought it back to life.
// StateSerializer._validate_unit_data's alive/wounds repair ("alive=false but current_wounds > 0 -> alive=true",
// StateSerializer.gd:814-823, run by deserialize_game_state on every load) revives it on every save -> load; Godot does
// the same: a Godot defect, kept in the faithful profile and fixed behind meta.rules_profile { fixed: ['R1-8'] } (the
// loader keeps such a model dead, whatever rule killed it).
// The case that found it (coordinator / Z2, a room game at seq 439, round 4): the end-of-Round-3 reserves cull
// (ScoringPhase._destroy_remaining_reserves, 11e 20.04) writes only models.N.alive = false, its wounds stay (e.g. 4).
// R1-8 fixes the loader side, so any model saved dead with wounds left stays dead. The END_SCORING here is the real
// rule (dispatch -> scoring phase), not a hand-set alive flag.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '../src/core/registry.ts';
import { dispatch } from '../src/core/pipeline.ts';
import { Tx } from '../src/core/tx.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { DATA } from './support/stratagem-goldens.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { scoringPhase, CORE_TURN_ENDING_HOOKS } from '../src/phases/scoring/index.ts';
import { loadSave, serializeGameState } from '../src/state/serializer.ts';
import { computeStateHash } from '../src/state/hash.ts';
import { cloneValue } from '../src/core/diff.ts';
import { FIXED_DEFECT_IDS, godotDefectsForState } from '../src/engine/defects.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped state
type Dict = { [k: string]: any };

const W = 4;
const models = (n: number, x: number): Dict[] => Array.from({ length: n }, (_, i) => ({ id: `m${i + 1}`, alive: true, base_mm: 32, wounds: W, current_wounds: W, position: { x: x + i * 40, y: 400 } }));

/** The rules profiles: Godot-faithful; the loader fix alone; a new game of this build (every fix it has). */
const PROFILES = { faithful: null, r18: { fixed: ['R1-8'] }, newGame: { fixed: [...FIXED_DEFECT_IDS] } } as const;
type Profile = keyof typeof PROFILES;

function roundThreeState(profile: Profile): Dict {
  return {
    meta: {
      game_id: 'r1-8', turn_number: 6, phase: Phase.SCORING, active_player: 2, battle_round: 3, first_turn_player: 1, game_config: { player1_type: 'AI', player2_type: 'AI' },
      ...(PROFILES[profile] ? { rules_profile: cloneValue(PROFILES[profile]) } : {}),
    },
    board: { objectives: [{ id: 'obj_center', position: { x: 880, y: 1200 }, zone: 'no_mans_land', designation: 'center', radius_mm: 40 }], deployment_zones: [], terrain_features: [] },
    units: {
      // Warbikers that never arrived: in strategic reserves, no position, every model unhurt
      RES: { id: 'RES', owner: 1, status: UnitStatus.IN_RESERVES, reserve_type: 'strategic_reserves', meta: { name: 'Warbikers', keywords: ['MOUNTED', 'ORKS'] }, models: models(3, 0).map((m) => ({ ...m, position: null })), flags: {} },
      // a unit on the table: untouched by the cull, alive with full wounds before and after
      ON: { id: 'ON', owner: 2, status: UnitStatus.DEPLOYED, meta: { name: 'Custodian Guard', keywords: ['INFANTRY'] }, models: models(2, 400), flags: {} },
    },
    players: { '1': { cp: 0, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 }, '2': { cp: 0, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 } },
    factions: {},
    phase_log: [],
    history: [],
    phase_state: {},
  };
}

/** The end of Round 3 through the scoring phase: the reserves unit is destroyed (alive=false), its wounds untouched. */
function cull(profile: Profile): Dict {
  const ctx = createContext({ registry: new PhaseRegistry([scoringPhase]), seeds: new SeedSource({ testModeSeed: 1 }), turnEndingHooks: CORE_TURN_ENDING_HOOKS, seats: { isAi: () => true, networked: false }, data: DATA });
  const state = roundThreeState(profile);
  ctx.settings = { ...ctx.settings, godotDefects: godotDefectsForState(state) }; // the game's own profile, as a room's context
  scoringPhase.enter!(ctx, state as never, new Tx(state as never));
  const r = dispatch(ctx, state as never, { type: 'END_SCORING', player: 2 });
  assert.equal(r.success, true, r.error);
  assert.equal(state.meta.battle_round, 4);
  assert.deepEqual(state.units.RES.models.map((m: Dict) => [m.alive, m.current_wounds]), [[false, W], [false, W], [false, W]], `destroyed in reserves (${profile}): alive=false, wounds left (the rule writes only alive)`);
  return state;
}

const reload = (state: Dict): { state: Dict; repairs: string[]; warnings: string[] } => {
  const r = loadSave(serializeGameState(state as never)) as unknown as { ok: boolean; state: Dict; repairs: string[]; warnings: string[] };
  assert.equal(r.ok, true, JSON.stringify((r as unknown as Dict).error ?? (r as unknown as Dict).errors ?? r).slice(0, 600));
  return r;
};

test('R1-8 faithful (Godot): a unit destroyed in reserves comes back to life on save -> load (the copied defect)', () => {
  const back = reload(cull('faithful'));
  assert.deepEqual(back.state.units.RES.models.map((m: Dict) => m.alive), [true, true, true], "Godot's loader revives every model with wounds left");
  assert.equal(back.repairs.filter((r) => /RES.*set alive=true \(4 wounds remaining\)/.test(r)).length, 3, back.repairs.join('\n'));
  assert.deepEqual(back.state.units.ON.models.map((m: Dict) => [m.alive, m.current_wounds]), [[true, W], [true, W]]);
});

test('R1-8 fixed alone: the loader keeps the culled unit dead (wounds as saved) over two round trips', () => {
  const back = reload(cull('r18'));
  assert.deepEqual(back.state.units.RES.models.map((m: Dict) => [m.alive, m.current_wounds]), [[false, W], [false, W], [false, W]], 'kept dead, wounds as saved');
  assert.equal(back.repairs.filter((r) => /RES/.test(r)).length, 0, back.repairs.join('\n'));
  assert.equal(back.warnings.filter((w) => /RES.*kept dead/.test(w)).length, 3, back.warnings.join('\n'));
  // (the first load also fills save defaults a hand-built state lacks, e.g. meta.formations: compare loads with loads)
  const again = reload(back.state);
  assert.equal(computeStateHash(again.state as never), computeStateHash(back.state as never), 'stable over a second round trip');
  assert.deepEqual(again.state.units.RES, back.state.units.RES);
  assert.deepEqual(again.state.units.ON.models.map((m: Dict) => [m.alive, m.current_wounds]), [[true, W], [true, W]]);
});

test("R1-8 a new game (this build's fixes): the culled unit stays dead after load, wounds as saved", () => {
  const back = reload(cull('newGame'));
  assert.deepEqual(back.state.units.RES.models.map((m: Dict) => [m.alive, m.current_wounds]), [[false, W], [false, W], [false, W]]);
  assert.equal(back.repairs.filter((r) => /RES/.test(r)).length, 0, back.repairs.join('\n'));
  const again = reload(back.state);
  assert.deepEqual(again.state.units.RES, back.state.units.RES);
});

test('R1-8 both profiles: the other repair (alive=true with 0 wounds -> dead) is unchanged', () => {
  for (const profile of ['faithful', 'r18'] as const) {
    const state = roundThreeState(profile);
    state.units.ON.models[0].current_wounds = 0; // a hand-edited / corrupted save: alive with no wounds
    const back = reload(state);
    assert.equal(back.state.units.ON.models[0].alive, false, profile);
    assert.ok(back.repairs.some((r) => /ON.*set alive=false \(0 wounds\)/.test(r)), `${profile}: ${back.repairs.join('\n')}`);
  }
});
