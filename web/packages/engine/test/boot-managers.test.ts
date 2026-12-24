// GameState.load_from_snapshot (GameState.gd:1770-1820) restores FactionAbilityManager / StratagemManager /
// MissionManager / UnitAbilityManager (and AIPlayer's turn history, the measuring tape) only when the save has
// their section, so a save without one keeps the process's state: in a fresh Godot process, the managers' boot
// state. The golden (40k/tools/parity/export_boot_manager_goldens.gd, one fresh process per committed fixture)
// holds the boot dumps and, per fixture and absent section, Godot's dump after SaveLoadManager.load_game.
//   - mission_manager: the boot take_and_hold mission (Battlefield Dominance for both players); the TS load
//     (loadSave + applyBootMissionManager) must give the same MissionManager.get_state_for_save().
//   - faction_ability_manager / unit_ability_manager / ai_turn_history / measuring_tape: boot = every value
//     empty, which is what the TS readers assume for an absent section (no copy needed).
//   - stratagem_manager: the boot ARMIES' faction stratagem lists (recon_stomps Kult of Speed / custodes_lions
//     Lions of the Emperor) — NOT copied here; see the note at its test.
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
const canon = (v: unknown): string => JSON.stringify(sanitizeForJson(v));
const ALL = JSON.parse(readFileSync(new URL('./fixtures/godot-boot-manager-goldens.json', import.meta.url), 'utf8')) as Dict;
// the mission view of the golden: the boot dump and, per fixture without the section, its after-load dump
const GOLD = {
  boot_mission_manager: ALL.boot.mission_manager as Dict,
  fixtures: Object.fromEntries(Object.entries(ALL.fixtures as Dict).filter(([, r]) => 'mission_manager' in (r as Dict)).map(([f, r]) => [f, { loaded: (r as Dict).loaded, dump_equals_boot: canon(ALL.dumps[(r as Dict).mission_manager]) === canon(ALL.boot.mission_manager) }])),
} as Dict;
const DATA = nodeEngineData();
const SAVES = new URL('../../../../40k/tests/saves/', import.meta.url);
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

const isEmptyDeep = (v: unknown): boolean => (Array.isArray(v) ? v.length === 0 : v !== null && typeof v === 'object' ? Object.values(v as Dict).every(isEmptyDeep) : v === false || v === 0 || v === '' || v === null);

test('faction / unit ability managers, AI turn history, measuring tape: the boot state is all-empty and every load without the section keeps it', () => {
  for (const key of ['faction_ability_manager', 'unit_ability_manager', 'ai_turn_history', 'measuring_tape']) {
    assert.ok(isEmptyDeep(ALL.boot[key]), `${key}: boot is empty values only`);
    for (const [name, row] of Object.entries(ALL.fixtures as Dict)) {
      if (!(key in row)) continue;
      assert.equal(canon(ALL.dumps[row[key]]), canon(ALL.boot[key]), `${name}: ${key} after load = boot`);
    }
  }
});

test('stratagem_manager: Godot keeps the BOOT armies\' faction stratagem lists for a save without the section (not copied yet: a Godot defect — the decision is with the coordinator)', () => {
  // GameState._load_default_armies: recon_stomps (Orks, Kult of Speed) for P1, custodes_lions (Lions of the Emperor)
  // for P2; ArmyListManager.apply_army_to_game_state -> load_faction_stratagems_for_player. No load_state runs for
  // such a save, so those lists (and definitions) stay — in all of the committed fixtures without the section the
  // saved armies differ from the boot ones.
  const sm = ALL.boot.stratagem_manager as Dict;
  assert.ok(sm.player_faction_stratagems['1'].every((id: string) => id.startsWith('faction_ork_kult_of_speed_')));
  assert.ok(sm.player_faction_stratagems['2'].every((id: string) => id.startsWith('faction_ac_lions_of_the_emperor_')));
  const without = Object.entries(ALL.fixtures as Dict).filter(([, r]) => 'stratagem_manager' in r);
  assert.ok(without.length > 0);
  for (const [name, row] of without) assert.equal(canon(ALL.dumps[row.stratagem_manager]), canon(sm), `${name}: the boot lists stay`);
});
