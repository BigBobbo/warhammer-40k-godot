// Port of 40k/tests/test_ork_army_rules_11e.gd (Codex: Orks 11e army rules,
// OrkArmyRules11e.gd + the FactionAbilityManager Waaagh! parts), against the
// same fixture tests/saves/ork11e_o34_active.w40ksave.
//
// Ported: A (Waaagh! riled up), B (War Cry expiry), C (window entries /
// offers / use, as functions), D (free advance re-roll source, AI policy),
// E (Da Boss), F (Unstable Energies budget, as functions).
// Not ported (reason):
//   * every 10e assert (`GS.set_edition(10)`): 11e only (plan §10.1)
//   * C phase flow (END_COMMAND pausing on the War Cry window, USE / DECLINE
//     through CommandPhase, the AI decider): Command phase = 2.11 (Y2); the
//     window framework itself is tested in windows.test.ts
//   * D BEGIN_ADVANCE / USE_COMMAND_REROLL / DECLINE_COMMAND_REROLL through
//     MovementPhase: 2.12 (Y3)
//   * E PM.transition_to_phase CP totals (core +1 CP): Command phase (Y2);
//     the Da Boss diffs themselves are asserted
//   * E Game Log line: GameEventLog is UI (logged through ctx.logger)
//   * F the Da Jump window path (SM.get_all_window_offers / use_stratagem on
//     ork11e_ab_da_jump): OrkAbilities11e window offers + Movement phase

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { Tx } from '../src/core/tx.ts';
import { applyChanges } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/index.ts';
import { detectFactionAbilities, onCommandPhaseStart } from '../src/abilities/faction.ts';
import * as AR from '../src/codex/orks/army-rules.ts';

type Dict = { [k: string]: any };
const FIXTURE = new URL('../../../../40k/tests/saves/ork11e_o34_active.w40ksave', import.meta.url);
const PHASE_COMMAND = 6;
const PHASE_MOVEMENT = 7;
const PHASE_SHOOTING = 8;
const noEnh = (_u: Dict): number => 0;

const codex = registerCodexModules();
const ctx = createContext({ registry: new PhaseRegistry([]), codex });

/** The fixture, as `_reload` leaves it: loaded, FAM.load_state({}). */
function reload(): Dict {
  const r = loadSave(readFileSync(FIXTURE), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error('fixture does not load');
  const s = r.state as unknown as Dict;
  s.faction_ability_manager = {
    active_effects: { 1: {}, 2: {} },
    player_abilities: { 1: [], 2: [] },
    waaagh_used: { 1: false, 2: false },
    waaagh_active: { 1: false, 2: false },
    boss_watchin_used: { 1: false, 2: false },
    player_detachment: { 1: '', 2: '' },
    doctrines_used: { 1: [], 2: [] },
    active_doctrine: { 1: '', 2: '' },
    loot_objective: { 1: '', 2: '' },
    loot_objective_round: { 1: 0, 2: 0 },
    da_kaptin_used_round: { 1: 0, 2: 0 },
    bionik_workshop_results: {},
    bionik_workshop_resolved: false,
    razgit_redeploys_used: { 1: 0, 2: 0 },
    razgit_resolved: false,
    plant_waaagh_banner_used: {},
  };
  return s;
}

const env = (state: Dict, tx?: Tx) => ({ ctx, state, tx });
const flags = (s: Dict, uid: string): Dict => s.units[uid]?.flags ?? {};
const apply = (s: Dict, d: Change[]): void => void applyChanges(s, d);
function setTurn(s: Dict, round: number, active: number, phase: number): void {
  s.meta.battle_round = round;
  s.meta.active_player = active;
  s.meta.phase = phase;
}
function detect(s: Dict, p: number): void {
  detectFactionAbilities(s, new Tx(s), p);
}
function activate(s: Dict, p: number): Dict {
  const r = AR.activateWaaagh(env(s), p);
  apply(s, r.diffs);
  return r;
}
function commandStart(s: Dict, p: number): void {
  onCommandPhaseStart(ctx, s, new Tx(s), p);
}

test('fixture (test_ork_army_rules_11e header)', () => {
  const s = reload();
  assert.ok(s.units.U_WARBOSS_A.meta.is_warlord && AR.hasAbility(s.units.U_WARBOSS_A, 'Da Boss'), 'the Warboss is the WARLORD and carries Da Boss');
  assert.ok(AR.isBudgetedPsyker(s.units.U_WEIRDBOY_A), 'the Weirdboy is an ORKS PSYKER with Unstable Energies');
});

test('A. Waaagh! riled up (11e)', () => {
  const s = reload();
  setTurn(s, 2, 1, PHASE_COMMAND);
  detect(s, 1);
  assert.ok(AR.isWaaaghAvailable(s, 1), 'War Cry is available to the Orks');
  const res = activate(s, 1);
  assert.ok(res.success, 'War Cry (CALL_WAAAGH path) succeeds');
  const f = flags(s, 'U_KOMMANDOS_A');
  assert.ok(f.waaagh_active, 'riled up: waaagh_active');
  assert.equal(f.effect_invuln, 5, 'riled up: 5+ invulnerable save');
  assert.ok(f.effect_advance_and_charge, 'riled up: advancing does not prevent charging');
  assert.ok(f.effect_advance_and_shoot, 'riled up: ranged attacks have [ASSAULT]');
  assert.ok(!AR.waaaghMeleeBonusApplies(s.units.U_KOMMANDOS_A), 'no 10e +1 S / +1 A melee bonus at 11e');
  assert.ok(flags(s, 'U_WEIRDBOY_A').waaagh_active, 'the Weirdboy (Waaagh! ability) is riled up too');
  assert.ok(!flags(s, 'U_CUSTODIAN_GUARD_A').waaagh_active, 'Custodes are untouched');
  assert.equal(s.players['1'][AR.P_WAR_CRY_UNTIL], AR.turnIndex(s) + 1, 'expiry recorded: until the end of the next turn');
  assert.ok(!AR.isWaaaghAvailable(s, 1), 'once per battle: not available again');
});

test('B. War Cry expiry: until the end of the next turn', () => {
  let s = reload();
  setTurn(s, 2, 1, PHASE_COMMAND);
  detect(s, 1);
  activate(s, 1);
  assert.equal(AR.turnIndex(s), 2, 'turn index of R2 P1 is 2');
  setTurn(s, 2, 2, PHASE_COMMAND);
  commandStart(s, 2);
  assert.ok(AR.isWaaaghActive(s, 1) && flags(s, 'U_BOYZ_B').waaagh_active, "riled up through the opponent's next turn (turn #3)");
  setTurn(s, 3, 1, PHASE_COMMAND);
  commandStart(s, 1);
  assert.ok(!AR.isWaaaghActive(s, 1) && !flags(s, 'U_BOYZ_B').waaagh_active, 'ends once the next turn is over (start of turn #4)');
  assert.ok(!('effect_invuln' in flags(s, 'U_BOYZ_B')) && !flags(s, 'U_BOYZ_B').effect_advance_and_shoot, 'invuln / assault cleared with it');
  assert.ok(!(AR.P_WAR_CRY_UNTIL in s.players['1']), 'the expiry key is erased (Godot live.erase; a remove diff with a numeric segment would be dropped)');
  assert.ok(s.players['1'].cp !== undefined, 'the rest of the player dict is kept');

  s = reload();
  setTurn(s, 2, 2, PHASE_COMMAND);
  detect(s, 1);
  activate(s, 1);
  assert.equal(s.players['1'][AR.P_WAR_CRY_UNTIL], 4, 'expiry recorded: turn #4');
  setTurn(s, 3, 1, PHASE_COMMAND);
  commandStart(s, 1);
  assert.ok(AR.isWaaaghActive(s, 1) && flags(s, 'U_BOYZ_B').waaagh_active, "still riled up in the Orks' own next turn (turn #4)");
  setTurn(s, 3, 2, PHASE_COMMAND);
  commandStart(s, 2);
  assert.ok(!AR.isWaaaghActive(s, 1), 'ends at the start of turn #5');

  s = reload();
  setTurn(s, 2, 1, PHASE_COMMAND);
  detect(s, 1);
  activate(s, 1);
  delete s.players['1'][AR.P_WAR_CRY_UNTIL];
  setTurn(s, 2, 2, PHASE_COMMAND);
  commandStart(s, 2);
  assert.ok(AR.isWaaaghActive(s, 1), "legacy (no expiry key): not ended by the opponent's Command phase");
  setTurn(s, 3, 1, PHASE_COMMAND);
  commandStart(s, 1);
  assert.ok(!AR.isWaaaghActive(s, 1), "legacy (no expiry key): ends at its owner's next Command phase");
});

test('B. expiry diffs survive the ported applier (players.<n> numeric segment)', () => {
  const s = reload();
  setTurn(s, 2, 1, PHASE_COMMAND);
  detect(s, 1);
  activate(s, 1);
  const before = JSON.parse(JSON.stringify(s.players['1']));
  setTurn(s, 3, 1, PHASE_COMMAND);
  const d = AR.expireWarCryIfDue({ ctx, state: s });
  assert.ok(!d.some((c) => c.op === 'remove' && c.path.startsWith('players.')), 'no remove under players.<n>');
  apply(s, d);
  const expected = { ...before };
  delete expected[AR.P_WAR_CRY_UNTIL];
  assert.deepEqual(s.players['1'], expected, 'player 1 = before minus the expiry key');
  assert.equal(s.faction_ability_manager.waaagh_active['1'], false);
});

test("C. War Cry in the opponent's Command phase (entries / offers / use)", () => {
  const s = reload();
  s.meta.active_player = 2;
  s.meta.phase = PHASE_COMMAND;
  const tx = new Tx(s);
  const entries = AR.warCryWindowEntries(env(s, tx), 2);
  assert.ok(entries.length === 1 && entries[0].player === 1 && entries[0].window_id === AR.WINDOW_WAR_CRY, 'the non-active Orks get a War Cry window entry');
  // Through the registered hook (CommandPhase.gd:258 site).
  assert.deepEqual(codex.concat('war_cry_window_entries', env(s, tx), 2), entries, 'the hook returns the same entry');
  const offers = AR.warCryOffers(env(s, tx), 1, AR.WINDOW_WAR_CRY, { phase: 'command' });
  assert.ok(offers.length === 1 && offers[0].stratagem_id === AR.RULE_WAR_CRY && offers[0].rule === true && offers[0].cp_cost === 0, 'offer: WAR CRY, free rule offer');
  assert.deepEqual(AR.warCryOffers(env(s, tx), 2, AR.WINDOW_WAR_CRY, { phase: 'command' }), [], 'the Custodes are offered nothing');
  const cp1 = s.players['1'].cp;
  const use = AR.useWarCry(env(s, tx), 1);
  assert.ok(use.success, 'USE War Cry succeeds');
  apply(s, use.diffs);
  assert.ok(AR.isWaaaghActive(s, 1) && flags(s, 'U_BOYZ_B').effect_invuln === 5, "the Orks are riled up in the opponent's turn");
  assert.equal(s.players['1'].cp, cp1, 'no CP spent (an army rule, not a stratagem)');
  assert.equal(s.players['1'][AR.P_WAR_CRY_UNTIL], AR.turnIndex(s) + 1, "expiry: the end of the Orks' next turn");
  assert.ok((use.diffs as Change[]).some((d) => d.path === 'units.U_BOYZ_B.flags.waaagh_active'), 'the riled-up flags ride the action result (replay / network)');
  assert.deepEqual(AR.warCryOffers(env(s, tx), 1, AR.WINDOW_WAR_CRY, { phase: 'command' }), [], 'War Cry no longer offered (once per battle)');

  const s2 = reload();
  assert.deepEqual(AR.warCryWindowEntries(env(s2, new Tx(s2)), 1), [], "Custodes (no Waaagh!) get no entry in the Orks' phase");
});

test('C. the ability-cache write inside war_cry_available needs env.tx', () => {
  const s = reload();
  s.faction_ability_manager.player_abilities['1'] = [];
  assert.throws(() => AR.warCryWindowEntries(env(s), 2), /env\.tx/, 'no tx: the in-place cache write is not silently dropped');
  const tx = new Tx(s);
  AR.warCryWindowEntries(env(s, tx), 2);
  assert.deepEqual(s.faction_ability_manager.player_abilities['1'], ['Waaagh!'], 'the cache write lands through the tx');
});

test('D. Waaagh!: free advance re-roll (source, AI policy)', () => {
  const s = reload();
  assert.equal(AR.freeAdvanceRerollSource(s, s.units.U_KOMMANDOS_A), 'Waaagh!', 'source for Kommandos = Waaagh!');
  assert.equal(AR.freeAdvanceRerollSource(s, s.units.U_CUSTODIAN_GUARD_C), '', 'no source for Custodes');
  assert.equal(codex.first('free_advance_reroll_source', env(s), s.units.U_KOMMANDOS_A), 'Waaagh!', 'through the hook');
  s.meta.tutorial = true;
  assert.equal(AR.freeAdvanceRerollSource(s, s.units.U_KOMMANDOS_A), '', 'tutorial: no free re-roll source');
  delete s.meta.tutorial;
  assert.ok(AR.aiTakeFreeAdvanceReroll(1) && AR.aiTakeFreeAdvanceReroll(3) && !AR.aiTakeFreeAdvanceReroll(4), 'AI policy: re-roll a 1-3, keep a 4+');
});

test('E. Da Boss', () => {
  let s = reload();
  assert.equal(AR.daBossWarlord(s, 1).unit_id, 'U_WARBOSS_A', 'Da Boss warlord found (Warboss)');
  assert.deepEqual(AR.daBossWarlord(s, 2), {}, 'Custodes have no Da Boss warlord');
  s.meta.battle_round = 3;
  s.meta.active_player = 1;
  const cp1 = s.players['1'].cp;
  const cp2 = s.players['2'].cp;
  const d = codex.concat('on_battle_round_start', env(s), 3) as Change[];
  apply(s, d);
  assert.equal(s.players['1'].cp, cp1 + 1, 'start of battle round 3: Orks +1 Da Boss CP');
  assert.equal(s.players['2'].cp, cp2, 'Custodes: no Da Boss CP');
  assert.equal(s.players['1'][AR.P_DA_BOSS_ROUND], 3, 'round marker recorded');
  assert.deepEqual(AR.onBattleRoundStart(undefined, s, 3), [], 'once per battle round (a second call grants nothing)');

  s = reload();
  s.units.U_WARBOSS_A.meta.is_warlord = false;
  s.units.U_WEIRDBOY_A.meta.is_warlord = true;
  assert.deepEqual(AR.onBattleRoundStart(undefined, s, 4), [], 'a Da Boss model that is not the warlord grants nothing');
  s = reload();
  for (const m of s.units.U_WARBOSS_A.models) m.alive = false;
  assert.deepEqual(AR.onBattleRoundStart(undefined, s, 4), [], 'a destroyed warlord grants nothing');
  s = reload();
  const d5 = AR.onBattleRoundStart(undefined, s, 5);
  assert.ok(d5.length === 2 && d5[0].path === 'players.1.cp', 'warlord alive at 11e: diffs for the CP and the marker');
});

test('F. Unstable Energies', () => {
  const s = reload();
  const wb = s.units.U_WEIRDBOY_A;
  assert.equal(AR.psykerLevel(wb, noEnh), 1, 'Weirdboy psyker level 1 (Waaagh! Energy)');
  assert.ok(AR.psychicLevel('Da Jump') === 1 && AR.psychicLevel('Warpath') === 1 && AR.psychicLevel('Roar of Mork') === 1, 'psychic levels: Da Jump 1, Warpath 1, Roar of Mork 1');
  assert.equal(AR.psychicLevel('Da Jump (psychic level 2, once per army, per battle round)'), 2, 'level from a printed name');
  assert.equal(AR.psykerLevel({ meta: { abilities: ['Waaagh! Energy (psyker level 3)'] } }, noEnh), 3, 'psyker level from a printed name');
  assert.ok(!AR.isBudgetedPsyker(s.units.U_BOYZ_B) && AR.canUsePsychic(s, 'U_BOYZ_B', 'Warpath', noEnh).ok, 'a non-psyker is not budgeted');
  setTurn(s, 2, 1, PHASE_MOVEMENT);
  assert.ok(AR.canUsePsychic(s, 'U_WEIRDBOY_A', 'Warpath', noEnh).ok, 'fresh round: Warpath allowed');
  apply(s, AR.recordPsychicUse(undefined, s, 'U_WEIRDBOY_A', 'Roar of Mork', noEnh));
  assert.equal(AR.psychicLevelsUsed(s, s.units.U_WEIRDBOY_A), 1, '1 of 1 spent');
  const chk = AR.canUsePsychic(s, 'U_WEIRDBOY_A', 'Warpath', noEnh);
  assert.ok(!chk.ok && chk.code === 'budget' && String(chk.reason).includes('Unstable Energies'), 'over budget: Warpath refused');
  assert.equal(AR.canUsePsychic(s, 'U_WEIRDBOY_A', 'Roar of Mork', noEnh).code, 'same_phase', 'same ability again this phase: 22.03.01');
  setTurn(s, 2, 1, PHASE_SHOOTING);
  assert.ok(!AR.canUsePsychic(s, 'U_WEIRDBOY_A', 'Warpath', noEnh).ok, 'later phase, same round: still over budget');
  setTurn(s, 3, 1, PHASE_MOVEMENT);
  assert.ok(AR.canUsePsychic(s, 'U_WEIRDBOY_A', 'Warpath', noEnh).ok && AR.psychicLevelsUsed(s, s.units.U_WEIRDBOY_A) === 0, 'next battle round: budget reset');
  s.units.U_WEIRDBOY_A.flags[AR.F_PSYKER_LEVEL_OVERRIDE] = 2;
  apply(s, AR.recordPsychicUse(undefined, s, 'U_WEIRDBOY_A', 'Roar of Mork', noEnh));
  assert.ok(AR.canUsePsychic(s, 'U_WEIRDBOY_A', 'Warpath', noEnh).ok, 'psyker level 2: a second level-1 ability still fits');
  apply(s, AR.recordPsychicUse(undefined, s, 'U_WEIRDBOY_A', 'Warpath', noEnh));
  assert.ok(!AR.canUsePsychic(s, 'U_WEIRDBOY_A', 'Da Jump', noEnh).ok, 'psyker level 2: a third does not');
});
