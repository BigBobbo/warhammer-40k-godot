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
const offered = (c: Obj, id: string): boolean => [c.entry, ...(c.steps as Obj[]).map((s) => s.digest)].some((d) => (d.window.offers ?? []).some((o: Obj) => o.stratagem_id === id));

test('the Godot command-effects goldens are present and from a clean tree', () => {
  assert.equal(GOLDENS.header?.format, 'w40k-command-effects-goldens');
  assert.ok(!String(GOLDENS.header?.git_commit ?? '').endsWith('-dirty'), String(GOLDENS.header?.git_commit));
  assert.equal(GOLDENS.header?.auto_allocate_wounds, false);
  assert.equal(CASES.length, 43);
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
  custodes_auric_dreadful_foe_used: (c) => step(c, 'USE_WINDOW_STRATAGEM', 'dreadful_foe')?.success === true && flag(last(c), 'U_BOYZ_B', 'cus11e_dreadful_foe_of') === 1,
};

test('each golden case shows the effect it exists for (on Godot\'s record)', () => {
  for (const [name, ok] of Object.entries(EXPECT)) assert.ok(ok(byName(name)), name);
  // Every detachment case tested its below-half-strength units.
  for (const c of CASES.filter((x) => /_command_/.test(x.name))) assert.ok(c.entry.members._units_needing_test.length >= 3, c.name);
});

for (const c of CASES) test(`engine matches Godot: ${c.name}`, () => runCommandCase(c));
