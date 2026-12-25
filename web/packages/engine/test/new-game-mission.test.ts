// New-game mission set-up (src/missions/init.ts) against Godot: the golden
// (40k/tools/parity/export_new_game_mission_goldens.gd) runs MainMenu._start_game's
// non-UI steps in the real autoloads for 87 configs — every 11e terrain layout
// with its matchup's dispositions (both seat orders), every deployment type
// without terrain, unknown mission / disposition, fixed secondaries — and the
// TS port must produce the same board.objectives, meta.mission_type /
// dispositions_11e, MissionManager.get_state_for_save() and
// SecondaryMissionManager.get_save_data() (and fixed set-up results).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createContext, PhaseRegistry } from '../src/core/registry.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { newGameState } from '../src/phases/setup/new-game.ts';
import { initializeMission, initializeSecondariesForGame, newGameMissionHooks, smmInitializeForGame } from '../src/missions/init.ts';
import { Tx } from '../src/core/tx.ts';
import { MISSION_SAVE_KEYS } from '../src/missions/state.ts';
import { applyChanges } from '../src/core/diff.ts';

type Dict = { [k: string]: any };
const GOLD = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-new-game-mission-goldens.json.gz', import.meta.url))).toString());
const DATA = nodeEngineData();
const json = (v: unknown): any => JSON.parse(JSON.stringify(v));

function run(config: Dict): { state: Dict; fixed: Dict } {
  const ctx = createContext({ registry: new PhaseRegistry([]), data: DATA });
  let fixed: Dict = {};
  const state = newGameState({
    deploymentType: config.deployment,
    gameId: '',
    createdAt: 0,
    gameConfig: config,
    terrainLayout: config.terrain === '' ? undefined : config.terrain,
    zones: DATA.deploymentZones!,
    layouts: DATA.terrainLayouts!,
    initMission: (s) => initializeMission(ctx, s, new Tx(s), String(config.mission)),
  });
  const r = initializeSecondariesForGame(ctx, state, new Tx(state));
  for (const p of ['1', '2']) if (r[p] !== null) fixed[p] = r[p];
  return { state, fixed };
}

test('the golden covers every layout, every deployment type and the edge cases', () => {
  assert.equal(GOLD.format, 'w40k-new-game-mission-goldens');
  assert.equal(GOLD.cases.length, 87);
  assert.ok(GOLD.cases.some((c: Dict) => c.result.mission_manager.relic_markers_11e.length > 0), 'some case places relic markers');
});

for (const c of GOLD.cases as Dict[]) {
  test(`new-game missions = Godot: ${c.id}`, () => {
    const { state, fixed } = run(c.config);
    const g = c.result;
    assert.deepEqual(json(state.board.objectives), g.objectives, 'board.objectives');
    assert.deepEqual({ mission_type: state.meta.mission_type ?? null, dispositions_11e: state.meta.dispositions_11e ?? null }, g.meta, 'meta');
    const mm: Dict = {};
    for (const k of MISSION_SAVE_KEYS) mm[k] = state.mission_manager?.[k];
    assert.deepEqual(json(mm), g.mission_manager, 'MissionManager.get_state_for_save()');
    const smm: Dict = {};
    for (const k of Object.keys(g.secondary_missions)) smm[k] = state.secondary_missions?.[k];
    assert.deepEqual(json(smm), g.secondary_missions, 'SecondaryMissionManager.get_save_data()');
    assert.deepEqual(fixed, g.fixed, 'fixed set-up results');
  });
}

test('newGameMissionHooks: initMission reads game_config.mission, afterArmies the secondaries (same as the explicit calls)', () => {
  const c = (GOLD.cases as Dict[]).find((x) => x.id === 'edge|both fixed')!;
  const ctx = createContext({ registry: new PhaseRegistry([]), data: DATA });
  const hooks = newGameMissionHooks(ctx);
  const state = newGameState({ deploymentType: c.config.deployment, gameId: '', createdAt: 0, gameConfig: c.config, terrainLayout: c.config.terrain, zones: DATA.deploymentZones!, layouts: DATA.terrainLayouts!, initMission: hooks.initMission });
  hooks.afterArmies(state);
  assert.deepEqual(json(state.secondary_missions.player_state), c.result.secondary_missions.player_state);
  assert.equal(state.meta.mission_type, 'take_and_hold');
});

test('smmInitializeForGame: SecondaryMissionManager.initialize_for_game() alone resets a set-up game to Godot\'s new-game defaults (no fixed set-up)', () => {
  const fixed = (GOLD.cases as Dict[]).find((x) => x.id === 'edge|both fixed')!;
  const tactical = (GOLD.cases as Dict[]).find((x) => x.config.player1_secondary_mode !== 'fixed' && x.config.player2_secondary_mode !== 'fixed')!;
  const ctx = createContext({ registry: new PhaseRegistry([]), data: DATA });
  const { state } = run(fixed.config);
  assert.notDeepEqual(json(state.secondary_missions.player_state), tactical.result.secondary_missions.player_state, 'the fixed set-up wrote its missions');
  // Poke through the applier (stored values may be owned, frozen ones: W40K_OWNED_FREEZE=1).
  applyChanges(state, [
    { op: 'set', path: 'secondary_missions.units_destroyed_this_turn', value: ['U1'] },
    { op: 'set', path: 'secondary_missions.active_actions', value: { '1': [{ id: 'x' }], '2': [] } },
  ]);
  smmInitializeForGame(ctx, state);
  assert.deepEqual(json(state.secondary_missions.player_state), tactical.result.secondary_missions.player_state, 'both players back to the default state (SMM:89-99)');
  assert.deepEqual(state.secondary_missions.units_destroyed_this_turn, []);
  assert.deepEqual(json(state.secondary_missions.active_actions), { '1': [], '2': [] });
  assert.deepEqual(json(state.secondary_missions.objective_control_at_turn_start), {});
});
