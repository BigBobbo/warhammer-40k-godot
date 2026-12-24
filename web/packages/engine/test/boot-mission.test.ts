// A save with no "mission_manager" section keeps the process's MissionManager state
// (GameState.load_from_snapshot calls load_state only when the section is there, GameState.gd:1790):
// in a fresh Godot process, the boot mission MissionManager._ready set up (initialize_default_mission:
// take_and_hold; 11e Battlefield Dominance for both players). The golden
// (40k/tools/parity/export_boot_mission_goldens.gd) holds that boot dump and, per committed fixture
// without the section, that Godot's dump after SaveLoadManager.load_game equals it; the TS load
// (loadSave + applyBootMissionManager) must give the same MissionManager.get_state_for_save().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, PhaseRegistry } from '../src/core/registry.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { loadSave, sanitizeForJson } from '../src/state/serializer.ts';
import { applyBootMissionManager, godotBootMissionDump } from '../src/missions/init.ts';
import { missionStateForSave } from '../src/missions/state.ts';

type Dict = { [k: string]: any };
const GOLD = JSON.parse(readFileSync(new URL('./fixtures/godot-boot-mission-goldens.json', import.meta.url), 'utf8')) as Dict;
const DATA = nodeEngineData();
const SAVES = new URL('../../../../40k/tests/saves/', import.meta.url);
const canon = (v: unknown): string => JSON.stringify(sanitizeForJson(v));
const ctx = () => createContext({ registry: new PhaseRegistry([]), data: DATA });

test('godotBootMissionDump is Godot\'s MissionManager boot state (get_state_for_save)', () => {
  const ours = godotBootMissionDump(ctx()) as Dict;
  const gold = GOLD.boot_mission_manager as Dict;
  assert.deepEqual(Object.keys(ours), Object.keys(gold));
  for (const k of Object.keys(gold)) assert.equal(canon(ours[k]), canon(gold[k]), k);
  assert.equal(ours.player_primary_missions['1'].name, 'Battlefield Dominance');
});

const fixtures = Object.entries(GOLD.fixtures as Dict);
test(`every committed fixture without the section (${fixtures.length}) loads with the boot mission, as in Godot`, () => {
  assert.ok(fixtures.length > 0);
  for (const [name, g] of fixtures) {
    assert.equal(g.loaded && g.dump_equals_boot, true, `${name}: Godot's load keeps the boot dump`);
    const r = loadSave(readFileSync(new URL(`${name}.w40ksave`, SAVES)), { codec: nodeGzipCodec }) as Dict;
    assert.ok(r.ok, `${name}: loads`);
    const state = r.state as Dict;
    assert.equal(Object.prototype.hasOwnProperty.call(state, 'mission_manager'), false, `${name}: no section`);
    assert.equal(applyBootMissionManager(ctx(), state as never), true);
    const dump = missionStateForSave(state);
    for (const k of Object.keys(GOLD.boot_mission_manager)) assert.equal(canon(dump[k]), canon(GOLD.boot_mission_manager[k]), `${name}: ${k}`);
  }
});

test('a save with a full section is left alone', () => {
  const state = { meta: {}, mission_manager: { current_mission: { id: 'x' }, player_primary_missions: {} } } as Dict;
  assert.equal(applyBootMissionManager(ctx(), state as never), false);
  assert.deepEqual(state.mission_manager, { current_mission: { id: 'x' }, player_primary_missions: {} });
});

test('a section without current_mission keeps the boot mission there only (load_state: data.get("current_mission", current_mission))', () => {
  const state = { meta: {}, mission_manager: { player_primary_missions: {} } } as Dict;
  assert.equal(applyBootMissionManager(ctx(), state as never), true);
  assert.equal(canon(state.mission_manager.current_mission), canon(GOLD.boot_mission_manager.current_mission));
  assert.deepEqual(Object.keys(state.mission_manager).sort(), ['current_mission', 'player_primary_missions']);
  assert.deepEqual(state.mission_manager.player_primary_missions, {}, 'every other key keeps load_state\'s own default');
});
