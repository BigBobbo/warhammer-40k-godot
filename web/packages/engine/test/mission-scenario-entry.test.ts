// The scenario-step entry points of the mission managers (Y2's scenario harness binds them):
//   SecondaryMissionManager.setup_tactical_deck(player) -> smmSetupTacticalDeck(ctx, state, player)
//   MissionManager.check_all_objectives(phase_end)      -> mmCheckAllObjectives(ctx, state, phaseEnd)
// Each applies to the state directly (a fresh Tx), exactly what the Tx forms the phases run do
// (setupTacticalDeckTx: Godot deck-order goldens, test/secondary-deck-goldens; checkAllObjectives:
// Godot objective goldens, test/objective-goldens).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cloneValue, createContext, PhaseRegistry } from '../src/core/index.ts';
import { Tx } from '../src/core/tx.ts';
import { applyObjectiveCheck } from '../src/missions/hooks.ts';
import { checkAllObjectives } from '../src/missions/control.ts';
import { initializeMission, initializeSecondariesForGame, mmCheckAllObjectives, smmSetupTacticalDeck } from '../src/missions/init.ts';
import { setupTacticalDeckTx } from '../src/missions/secondary/deck.ts';
import { newGameState } from '../src/phases/setup/new-game.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { stampTokenLoadouts } from '../src/replay/token-stamping.ts';
import { SeedSource } from '../src/rng/index.ts';

type Dict = { [k: string]: any };
const DATA = nodeEngineData();
const GOLD = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-new-game-mission-goldens.json.gz', import.meta.url))).toString());
// a scenario runs in test mode (RulesEngine.set_test_seed): the deck RNG's seed comes from it when there is no meta.game_seed
const ctx = () => createContext({ registry: new PhaseRegistry([]), data: DATA, seeds: new SeedSource({ testModeSeed: 7 }) });

function newGame(config: Dict): Dict {
  const c = ctx();
  const state = newGameState({
    deploymentType: config.deployment, gameId: '', createdAt: 0, gameConfig: config,
    terrainLayout: config.terrain === '' ? undefined : config.terrain, zones: DATA.deploymentZones!, layouts: DATA.terrainLayouts!,
    initMission: (s) => initializeMission(c, s, new Tx(s), String(config.mission)),
  });
  initializeSecondariesForGame(c, state, new Tx(state));
  return state;
}

test('smmSetupTacticalDeck(player) = SMM.setup_tactical_deck: the Command-phase deck set-up, applied', () => {
  const g = (GOLD.cases as Dict[]).find((x) => x.config.player1_secondary_mode !== 'fixed' && x.config.player2_secondary_mode !== 'fixed')!;
  for (const player of [1, 2]) {
    const a = newGame(g.config);
    const b = cloneValue(a);
    const before = JSON.stringify(a.secondary_missions.player_state[String(player)]);
    smmSetupTacticalDeck(ctx(), a, player);
    setupTacticalDeckTx(ctx(), b, new Tx(b), player);
    assert.deepEqual(a, b, `P${player}: same writes as setupTacticalDeckTx`);
    const ps = a.secondary_missions.player_state[String(player)];
    assert.notEqual(JSON.stringify(ps), before, `P${player}: the deck was set up`);
    assert.equal(ps.mode, 'tactical');
    assert.ok(Array.isArray(ps.deck) && ps.deck.length > 0, 'a shuffled deck');
    assert.deepEqual([ps.active, ps.discard], [[], []]);
  }
});

test('mmCheckAllObjectives(phase_end) = MissionManager.check_all_objectives: control applied, one event per changed objective', () => {
  const fixture = (): Dict => {
    const s = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/z1-oc-cloned-terrain-r2.json.gz', import.meta.url))).toString()) as Dict;
    stampTokenLoadouts(s as never, DATA.loadout);
    return s;
  };
  const a = fixture();
  const tx = new Tx(a);
  mmCheckAllObjectives(ctx(), a, true, tx);
  const b = fixture();
  const txb = new Tx(b);
  applyObjectiveCheck(ctx(), b, txb, 'check_all_objectives');
  assert.deepEqual(a, b, 'same as the phase-end hook');
  assert.equal(a.mission_manager.objective_control_state.obj_home_1, 1);
  assert.equal(a.mission_manager.objective_control_state.obj_home_2, 2);
  assert.deepEqual(tx.events.map((e: Dict) => e.objectiveId).sort(), ['obj_home_1', 'obj_home_2'], 'objective_control_changed for the two that changed');

  // phase_end false: the mid-phase refresh's writes
  const c = fixture();
  const want = checkAllObjectives(fixture(), ctx(), { phaseEnd: false });
  mmCheckAllObjectives(ctx(), c, false);
  assert.deepEqual(c.mission_manager.objective_control_state, want.control);
  // a second call changes nothing (idempotent once applied)
  const tx2 = new Tx(a);
  mmCheckAllObjectives(ctx(), a, true, tx2);
  assert.equal(tx2.events.length, 0);
});
