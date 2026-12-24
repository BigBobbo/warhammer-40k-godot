// The MainMenu model (src/menu-start.ts) against Godot: the default menu's Start config as Godot 4.4.1 printed it
// ("MainMenu: Starting game with config: ..." in custodes_lions_vs_recon, R1's run at 0d5f65bfd), the terrain variant
// cascade (search_and_destroy_orientation_11e's steps 2-5) and the game Start builds (custodes_lions_vs_recon's counts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Interpreter, parseScript } from '@w40k/engine/testing/scenarios';
import { MainMenuModel, armyListManagerHost, menuGameStateHost, menuTree, menuUiGlobals, UnsupportedMenuScript } from '../src/menu-start.ts';
import { REPO } from '../scripts/host-server.ts';

test('the default menu: Start config as Godot prints it', () => {
  const m = new MainMenuModel(REPO);
  assert.deepEqual(m.config(), {
    terrain: 'disruption_vs_reconnaissance_1', mission: 'take_and_hold', deployment: 'tipping_point',
    player1_army: 'recon_stomps', player2_army: 'custodes_lions', player1_type: 'HUMAN', player2_type: 'AI', ai_speed: 1,
    player1_secondary_mode: 'tactical', player2_secondary_mode: 'tactical', player1_fixed_missions: [], player2_fixed_missions: [],
    player1_disposition: 'reconnaissance', player2_disposition: 'disruption', player1_name: '', player2_name: '', player1_plan: '', player2_plan: '',
  });
});

test('terrain variant 3 brings its deployment; P2 to Human; the started game', () => {
  const m = new MainMenuModel(REPO);
  m.terrain_dropdown.callMethod('select', [2]);
  (m.terrain_dropdown.getMember('item_selected') as { callMethod(n: string, a: unknown[]): unknown }).callMethod('emit', [2]);
  assert.equal(m.config().terrain, 'disruption_vs_reconnaissance_3');
  assert.equal(m.config().deployment, 'search_and_destroy');
  m.player2_type_dropdown.callMethod('select', [0]);
  assert.equal(m.config().player2_type, 'HUMAN');
  const g = new MainMenuModel(REPO).startState(0);
  assert.equal(Object.keys(g.state.units).length, 26);
  assert.equal(g.state.factions['2'].detachment, 'Lions of the Emperor');
  assert.equal(g.state.meta.game_config.player2_type, 'AI');
});

test('ArmyListManager: the allowlist hides a bundled army unless show_all_armies; load_army_list', () => {
  const m = new MainMenuModel(REPO);
  const alm = armyListManagerHost(m);
  assert.ok((alm.callMethod('get_available_armies', []) as string[]).includes('ork11e_codex_test'));
  assert.equal(alm.callMethod('is_army_selectable', ['ork11e_codex_test']), false);
  alm.setMember('show_all_armies', true);
  assert.equal(alm.callMethod('is_army_selectable', ['ork11e_codex_test']), true);
  assert.equal(alm.callMethod('is_army_selectable', ['tutorial_orks']), false);
  const a = alm.callMethod('load_army_list', ['custodes_lions', 1]) as { units: Record<string, { owner: number }> };
  assert.ok(Object.keys(a.units).length > 0 && Object.values(a.units).every((u) => u.owner === 1));
});

/** custodes_custodian_guard_deep_strike's step 2: the REAL FormationsDeclarationDialog built on the menu, walked for a unit's reserve_type. */
const dialogScript = (army: string, unit: string): string => (JSON.parse(readFileSync(join(REPO, '40k/tests/scenarios/sp/custodes_custodian_guard_deep_strike.json'), 'utf8')).steps[2].script as string)
  .replace('custodes_web_built_repro', army).replace('U_CUSTODIAN_GUARD_A', unit);
const menuInterp = (m: MainMenuModel): Interpreter => {
  const gs = menuGameStateHost(m);
  return new Interpreter({ main: m, tree: menuTree(m), ArmyListManager: armyListManagerHost(m), GameState: gs, ...menuUiGlobals(m, gs) });
};

test('FormationsDeclarationDialog on the menu: the reserves CheckBoxes carry reserve_type (Deep Strike backfilled for Custodian Guard)', () => {
  const m = new MainMenuModel(REPO);
  assert.equal(menuInterp(m).run(parseScript(dialogScript('custodes_web_built_repro', 'U_CUSTODIAN_GUARD_A'), true)), 'deep_strike');
  // a unit the dialog does not list (no such id): the walk finds nothing
  assert.equal(menuInterp(new MainMenuModel(REPO)).run(parseScript(dialogScript('custodes_web_built_repro', 'U_NOPE'), true)), 'NOT_FOUND');
});

test('FormationsDeclarationDialog on the menu: an army with a transport stops the script (its embarkation CheckBoxes are not modelled)', () => {
  const m = new MainMenuModel(REPO);
  assert.throws(() => menuInterp(m).run(parseScript(dialogScript('recon_stomps', 'U_X'), true)), (e: unknown) => e instanceof UnsupportedMenuScript && /TRANSPORT EMBARKATION/.test((e as Error).message));
});
