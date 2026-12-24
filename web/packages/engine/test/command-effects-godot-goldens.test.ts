// Ork / Custodes COMMAND-phase rules' EFFECTS (session Z3, Orks / Custodes SHOOTING + COMMAND rule-effect
// parity): the goldens of 40k/tools/parity/export_command_effects_goldens.gd — Godot's real CommandPhase
// entered through PhaseManager on the Orks 11e / Custodes C5 test saves with units put below half strength:
// every Ork and Custodes detachment with every window and re-roll declined (the start-of-Command steps: CP
// gains, battle-shock clear, the tests, Martial Ka'tah readied, the detachment refreshes, the windows each
// detachment opens), then the used / declined / refused variants: Waaagh! (and a second call refused), DA
// BOSS IS WATCHIN', BREAKIN' HEADS (used, and not offered at 0 CP), the CONSERVAI ka'tah, the Ork War Cry,
// DREADFUL FOE, the Command Re-roll, INSANE BRAVERY (and its once-per-battle refusal), the Battle-shock
// step with and without the roll call. The engine replays every action Godot ran and must reproduce every
// digest exactly (test/support/command-oracle.ts): units' models and flags, CP, windows, the CommandPhase
// members, faction_ability_manager and the RNG counter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { runCommandCase } from './support/command-oracle.ts';

type Obj = { [k: string]: any };
const GOLDENS = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-command-effects-goldens.json.gz', import.meta.url))).toString('utf8')) as Obj;
const CASES = GOLDENS.cases as Obj[];

const byName = (n: string): Obj => CASES.find((c) => c.name === n)!;
const last = (c: Obj): Obj => (c.steps.length > 0 ? c.steps[c.steps.length - 1].digest : c.entry);
const step = (c: Obj, type: string, key = ''): Obj | undefined => (c.steps as Obj[]).find((s) => s.action.type === type && (key === '' || String(s.action.stratagem_id ?? '').includes(key)));
const cp = (d: Obj, p: string): number => Number(d.players[p].cp);
const flag = (d: Obj, uid: string, k: string): unknown => d.units[uid].flags[k];
const alive = (d: Obj, uid: string): number => (d.units[uid].models as Obj[]).filter((m) => m.alive).length;
const used = (c: Obj, id: string): Obj | undefined => (c.steps as Obj[]).find((s) => s.action.type === 'USE_WINDOW_STRATAGEM' && s.action.stratagem_id === id && s.success);
const refused = (c: Obj, id: string): boolean => (c.steps as Obj[]).some((s) => s.action.type === 'USE_WINDOW_STRATAGEM' && s.action.stratagem_id === id && !s.success);
const offered = (c: Obj, id: string): boolean => [c.entry, ...(c.steps as Obj[]).map((s) => s.digest)].some((d) => (d.window.offers ?? []).some((o: Obj) => o.stratagem_id === id));

test('the Godot command-effects goldens are present and from a clean tree', () => {
  assert.equal(GOLDENS.header?.format, 'w40k-command-effects-goldens');
  assert.ok(!String(GOLDENS.header?.git_commit ?? '').endsWith('-dirty'), String(GOLDENS.header?.git_commit));
  assert.equal(GOLDENS.header?.auto_allocate_wounds, false);
  assert.equal(CASES.length, 65);
  for (const c of CASES) assert.equal(c.phase_done, true, `${c.name}: Godot completed the Command phase`);
});

// What each case exists for, checked on Godot's own record.
const EXPECT: { [name: string]: (c: Obj) => boolean } = {
  ork_command_war_horde: (c) => offered(c, 'faction_ork_war_horde_breakin_heads') && step(c, 'DECLINE_WINDOW_STRATAGEM') !== undefined,
  custodes_command_auric_champions: (c) => offered(c, 'cus11e_rule_dreadful_foe') && offered(c, 'cus11e_katah_conservai'),
  // Battle-round start: AQUILA COMMANDER (P1 Shield-Captain warlord) and Da Boss (P2 Warboss warlord) +1CP each, on top of the Command phase's +1CP.
  custodes_command_solar_watch: (c) => cp(c.entry, '1') === 8 && cp(c.entry, '2') === 8,
  ork_command_kult_of_speed: (c) => cp(c.entry, '1') === 7 && cp(c.entry, '2') === 7,
  custodes_command_shield_host: (c) => offered(c, 'cus11e_katah_conservai') && offered(c, 'ork11e_rule_war_cry'),
  ork_call_waaagh: (c) => c.steps[0].success && !c.steps[1].success && last(c).faction_ability_manager.waaagh_active['1'] === true && flag(last(c), 'U_BOYZ_B', 'effect_invuln') === 5,
  ork_bully_boyz_da_boss_is_watchin: (c) => c.steps[0].success && !c.steps[1].success && !c.steps[2].success,
  ork_breakin_heads_used: (c) => {
    const s = step(c, 'USE_WINDOW_STRATAGEM', 'breakin_heads');
    return s !== undefined && s.success && cp(s.digest, '1') === cp(c.steps[2].digest, '1') - 1 && flag(s.digest, 'U_BOYZ_B', 'battle_shocked') === false && Number((flag(s.digest, 'U_BOYZ_B', 'ork11e_breakin_heads') as Obj).casualties) > 0;
  },
  ork_breakin_heads_no_cp: (c) => cp(c.entry, '1') === 0 && !offered(c, 'faction_ork_war_horde_breakin_heads') && step(c, 'USE_WINDOW_STRATAGEM') === undefined,
  ork_command_reroll_used: (c) => step(c, 'USE_COMMAND_REROLL')?.success === true && cp(last(c), '1') === cp(c.entry, '1') - 1,
  custodes_command_reroll_used: (c) => step(c, 'USE_COMMAND_REROLL')?.success === true && cp(last(c), '1') === cp(c.entry, '1') - 1,
  ork_insane_bravery: (c) => c.steps[0].success && !c.steps[1].success && last(c).members._units_auto_passed.includes('U_KOMMANDOS_A'),
  custodes_insane_bravery: (c) => c.steps[0].success && last(c).members._units_auto_passed.includes('U_WITCHSEEKERS_A'),
  ork_no_bss_step_begin: (c) => step(c, 'BEGIN_BATTLE_SHOCK_STEP') === undefined && step(c, 'BATTLE_SHOCK_TEST') !== undefined,
  ork_nothing_below_half: (c) => c.entry.members._units_needing_test.length === 0 && c.steps.length === 1,
  custodes_nothing_below_half: (c) => c.entry.members._units_needing_test.length === 0,
  custodes_conservai_used: (c) => step(c, 'USE_WINDOW_STRATAGEM', 'conservai')?.success === true && flag(last(c), 'U_CUSTODIAN_GUARD_A', 'cus11e_katah_conservai') === true,
  custodes_war_cry_used: (c) => step(c, 'USE_WINDOW_STRATAGEM', 'war_cry')?.success === true && last(c).faction_ability_manager.waaagh_active['2'] === true,
  // Batch 2 (gen_ork11e_z3_fixtures.gd boards, the WP-O6 / WP-C7 ability fixtures).
  z3_ab_command_declined: (c) => ['crude_surgery', 'fix_dat_armour_up', 'push_dat_bit_back_in', 'full_throttle'].every((a) => offered(c, `ork11e_ab_${a}`)) && !offered(c, 'ork11e_ab_shokk_attack_engine'),
  z3_ab_crude_surgery: (c) => refused(c, 'ork11e_ab_crude_surgery') && used(c, 'ork11e_ab_crude_surgery')?.action.context?.variant_id !== undefined,
  z3_ab_fix_dat_armour_up: (c) => used(c, 'ork11e_ab_fix_dat_armour_up') !== undefined,
  z3_ab_push_dat_bit_back_in: (c) => refused(c, 'ork11e_ab_push_dat_bit_back_in') && used(c, 'ork11e_ab_push_dat_bit_back_in')?.action.context?.secondary_id !== undefined,
  z3_ab_full_throttle: (c) => refused(c, 'ork11e_ab_full_throttle') && used(c, 'ork11e_ab_full_throttle')?.action.context?.variant_id === 'turbo',
  z3_ab_full_throttle_shokk: (c) => (flag(last(c), 'U_WAZDAKKA_GUTSMEK_A', 'ork11e_ab_engine') as Obj)?.engine === 'shokk' && offered(c, 'ork11e_ab_shokk_attack_engine'),
  z3_ab_full_throttle_pulse: (c) => (flag(last(c), 'U_WAZDAKKA_GUTSMEK_A', 'ork11e_ab_engine') as Obj)?.engine === 'pulse',
  z3_ab_shokk_attack_engine: (c) => used(c, 'ork11e_ab_shokk_attack_engine') !== undefined && flag(last(c), 'U_WAZDAKKA_GUTSMEK_A', 'repositioned_to_reserves') === true,
  z3_ab_thatll_learn_ya: (c) => used(c, 'ork11e_ab_thatll_learn_ya') !== undefined && alive(last(c), 'U_GRETCHIN_A') < alive(c.entry, 'U_GRETCHIN_A') && flag(last(c), 'U_GRETCHIN_A', 'battle_shocked') === false,
  z3_ab_thatll_learn_ya_declined: (c) => offered(c, 'ork11e_ab_thatll_learn_ya') && flag(last(c), 'U_GRETCHIN_A', 'battle_shocked') === true,
  z3_mob_mentality_declined: (c) => offered(c, 'faction_ork_green_tide_mob_mentality') && flag(last(c), 'U_BOYZ_D', 'battle_shocked') === true,
  z3_mob_mentality_used: (c) => refused(c, 'faction_ork_green_tide_mob_mentality') && last(c).members._units_auto_passed.includes('U_BOYZ_D') && cp(last(c), '1') === cp(c.entry, '1') - 1,
  z3_mob_mentality_no_cp: (c) => cp(c.entry, '1') === 0 && !offered(c, 'faction_ork_green_tide_mob_mentality'),
  z3_sword_of_the_throne_declined: (c) => offered(c, 'cus11e_ab_sword_of_the_throne'),
  z3_sword_of_the_throne_used: (c) => flag(last(c), 'U_BLADE_CHAMPION_A', 'cus11e_ab_mark') === 'U_BOYZ_B',
  z3_neutronium_declined: (c) => offered(c, 'cus11e_ab_neutronium_cascade_mine'),
  z3_neutronium_used: (c) => used(c, 'cus11e_ab_neutronium_cascade_mine') !== undefined && alive(last(c), 'U_GRETCHIN_C') < alive(c.entry, 'U_GRETCHIN_C'),
  // Da Boss for the ACTIVE Ork player (P1 Warboss warlord): 6 + 1 (Command phase) + 1.
  z3_da_boss_active: (c) => cp(c.entry, '1') === 8,
  // Tactical mode: the entry draws two cards from the deck (16 -> 14).
  z3_tactical_orks: (c) => c.entry.secondary['1'].mode === 'tactical' && c.entry.secondary['1'].deck.length === 14 && byName('ork_command_war_horde').entry.secondary['1'].deck.length === 16,
  z3_tactical_custodes: (c) => c.entry.secondary['1'].mode === 'tactical' && c.entry.secondary['1'].deck.length === 14,
  // GILDED CHAMPION (panel): Trajann's spent Moment Shackle given back (1 CP).
  z4_gilded_champion: (c) => c.steps[0].action.type === 'USE_STRATAGEM' && c.steps[0].success && flag(last(c), 'U_TRAJANN_A', 'cus11e_gilded_champion') === 'Moment Shackle'
    && flag(last(c), 'U_TRAJANN_A', 'moment_shackle_used') === undefined && cp(last(c), '1') === cp(c.entry, '1') - 1,
  z4_gilded_champion_declined: (c) => flag(last(c), 'U_TRAJANN_A', 'moment_shackle_used') === true,
  custodes_auric_dreadful_foe_used: (c) => step(c, 'USE_WINDOW_STRATAGEM', 'dreadful_foe')?.success === true && flag(last(c), 'U_BOYZ_B', 'cus11e_dreadful_foe_of') === 1,
};

test('each golden case shows the effect it exists for (on Godot\'s record)', () => {
  for (const [name, ok] of Object.entries(EXPECT)) assert.ok(ok(byName(name)), name);
  // Every detachment case tested its below-half-strength units.
  for (const c of CASES.filter((x) => /^(ork|custodes)_command_/.test(x.name))) assert.ok(c.entry.members._units_needing_test.length >= 3, c.name);
});

for (const c of CASES) test(`engine matches Godot: ${c.name}`, () => runCommandCase(c));
