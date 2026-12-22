// Ports of the Godot stratagem tests' asserts (the parts that do not need
// unported phase code or dice resolution, 11e only):
//   tests/test_core_stratagems_11e.gd, tests/test_iss056_stratagem_per_unit.gd,
//   tests/test_15_01_once_per_phase.gd, tests/unit/test_command_reroll_stratagem.gd,
//   tests/unit/test_insane_bravery_stratagem.gd, tests/unit/test_grenade_stratagem.gd,
//   tests/unit/test_go_to_ground_smokescreen.gd (unpinned = 11e testcases).
// Not ported (and why): the Charge/Command/Movement phase integration parts
// (HI window + charge move, END_CHARGE, battle-shock tests, reroll prompts:
// phases 2.11/2.12/2.14 not ported), EXPLOSIVES / CRUSHING IMPACT / GRENADE
// dice and RulesEngine.apply_mortal_wounds (2.4), the 10e-pinned GO TO
// GROUND / 10e SMOKESCREEN testcases (plan §10.1: 11e only), and the save-math
// testcases (RulesEngine, 2.4/2.6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tx } from '../src/core/tx.ts';
import { UnitStatus } from '../src/state/schema.ts';
import {
  canUseStratagem,
  checkUsageRestriction,
  executeCommandReroll,
  getReactiveStratagemsForShooting,
  getStratagem,
  grenadeEligibleUnits,
  isCommandRerollAvailable,
  onPhaseEnd,
  playerCp,
  resetForNewGameDiffs,
  resolveCoreId,
  useStratagem,
} from '../src/stratagems/index.ts';
import { applyStateChanges } from '../src/state/index.ts';
import { makeCtx } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';

const ctx = makeCtx();

function unit(id: string, owner: number, opts: { keywords?: string[]; x?: number; y?: number; models?: number; flags?: Obj; wounds?: number; base?: number } = {}): Obj {
  const models = [];
  for (let i = 0; i < (opts.models ?? 1); i++) {
    models.push({ id: `m${i + 1}`, alive: true, wounds: opts.wounds ?? 1, current_wounds: opts.wounds ?? 1, base_mm: opts.base ?? 25, base_type: 'circular', position: { x: (opts.x ?? 100) + i * 20, y: opts.y ?? 100 }, status_effects: [] });
  }
  return { id, squad_id: id, owner, status: UnitStatus.DEPLOYED, flags: { ...(opts.flags ?? {}) }, meta: { name: `Test Unit ${id}`, keywords: opts.keywords ?? ['INFANTRY'], stats: { move: 6, toughness: 4, save: 3, wounds: opts.wounds ?? 1, leadership: 7, objective_control: 1 }, weapons: [], abilities: [] }, models };
}

function game(units: Obj[], meta: Obj = {}): Obj {
  const s: Obj = { meta: { phase: 7, active_player: 1, battle_round: 1, ...meta }, players: { '1': { cp: 10 }, '2': { cp: 10 } }, factions: {}, board: {}, units: {} };
  for (const u of units) s.units[u.id] = u;
  return s;
}

const use = (s: Obj, p: number, sid: string, tid = '', c: Obj = {}) => useStratagem(ctx, s, new Tx(s), p, sid, tid, c);
const can = (s: Obj, p: number, sid: string, tid = '', c: Obj = {}) => canUseStratagem(ctx, s, p, sid, tid, c);
const history = (s: Obj, p: number, rows: Obj[]): void => {
  s.stratagem_manager = s.stratagem_manager ?? { usage_history: { '1': [], '2': [] }, active_effects: [], player_faction_stratagems: { '1': [], '2': [] } };
  s.stratagem_manager.usage_history[String(p)] = rows;
};

// ── test_core_stratagems_11e.gd ────────────────────────────────────────
test('core 11e: the retired 10e ids resolve to the 11e set (A4 alias)', () => {
  const s = game([unit('U_HI', 1, { x: 500, y: 500 }), unit('U_EN', 2, { x: 700, y: 500, flags: { charged_this_turn: true } })], { phase: 9, active_player: 2 });
  const hi = can(s, 1, 'heroic_intervention');
  assert.ok(hi.can_use, JSON.stringify(hi));
  assert.equal(resolveCoreId(ctx, s, 'smokescreen'), 'smokescreen_11e');
});

test('core 11e: SMOKESCREEN sets stratagem_cover + effect_cover, cleared at end of phase', () => {
  const s = game([unit('U_SMOKE', 1, { keywords: ['INFANTRY', 'SMOKE'], x: 200, y: 200 })], { phase: 8, active_player: 2 });
  const r = use(s, 1, 'smokescreen', 'U_SMOKE');
  assert.ok(r.success, JSON.stringify(r));
  assert.equal(s.units.U_SMOKE.flags.stratagem_cover, true);
  assert.equal(s.units.U_SMOKE.flags.effect_cover, true);
  onPhaseEnd(ctx, s, new Tx(s), 8);
  assert.ok(!s.units.U_SMOKE.flags.stratagem_cover);
  assert.ok(!s.units.U_SMOKE.flags.effect_cover);
});

test('core 11e: COUNTEROFFENSIVE grants fights_first and EPIC CHALLENGE precision; both cleared at end of phase', () => {
  const s = game([unit('U_CO', 1, { x: 300, y: 800 }), unit('U_EC', 1, { keywords: ['INFANTRY', 'CHARACTER'], x: 900, y: 200, wounds: 4, base: 40 })], { phase: 10, active_player: 2 });
  assert.ok(use(s, 1, 'counter_offensive', 'U_CO').success);
  assert.equal(s.units.U_CO.flags.fights_first, true);
  assert.ok(use(s, 1, 'epic_challenge', 'U_EC').success);
  assert.equal(s.units.U_EC.flags.effect_precision_melee, true);
  onPhaseEnd(ctx, s, new Tx(s), 10);
  assert.ok(!s.units.U_CO.flags.fights_first, 'no all-battle leak');
  assert.ok(!s.units.U_EC.flags.effect_precision_melee);
});

test('core 11e: RAPID INGRESS is blocked in battle round 1 and available from round 2', () => {
  const s = game([], { phase: 7, active_player: 2, battle_round: 1 });
  assert.ok(!can(s, 1, 'rapid_ingress').can_use);
  s.meta.battle_round = 2;
  const r = can(s, 1, 'rapid_ingress');
  assert.ok(r.can_use, JSON.stringify(r));
});

// ── test_iss056_stratagem_per_unit.gd ──────────────────────────────────
test('15.01 per unit: a second stratagem on the same unit this phase is refused; other unit / other player / other phase fine', () => {
  const s = game([], { phase: 7, active_player: 1, battle_round: 1 });
  history(s, 1, [{ stratagem_id: 'go_to_ground', player: 1, target_unit_id: 'U_TARGET', turn: 1, phase: 7, timestamp: 0 }]);
  const v = can(s, 1, 'command_re_roll_11e', 'U_TARGET');
  assert.ok(!v.can_use && v.reason.includes('15.01'), JSON.stringify(v));
  assert.ok(can(s, 1, 'command_re_roll_11e', 'U_OTHER').can_use);
  assert.ok(can(s, 2, 'command_re_roll_11e', 'U_TARGET').can_use, 'per player');
  s.stratagem_manager.usage_history['1'][0].phase = 8;
  assert.ok(can(s, 1, 'command_re_roll_11e', 'U_TARGET').can_use, 'other phase');
});

test('15.01 per unit: an Attached unit is one unit (bodyguard and leader ids)', () => {
  const bg = unit('U_BG', 1, { models: 3 });
  bg.attachment_data = { attached_characters: ['U_LEAD'] };
  const lead = unit('U_LEAD', 1, { keywords: ['CHARACTER'] });
  lead.attached_to = 'U_BG';
  const s = game([bg, lead], { phase: 7, active_player: 1, battle_round: 1 });
  history(s, 1, [{ stratagem_id: 'command_re_roll_11e', player: 1, target_unit_id: 'U_BG', turn: 1, phase: 7, active_player: 1 }]);
  const v = can(s, 1, 'epic_challenge_11e', 'U_LEAD', { bypass_phase_check: true });
  assert.ok(!v.can_use && v.reason.includes('15.01'), JSON.stringify(v));
});

test('11e core definitions (incl. COUNTEROFFENSIVE at 2 CP, HI modes) and the grenade -> EXPLOSIVES alias', () => {
  const s = game([], { phase: 10 });
  assert.equal(getStratagem(ctx, s, 'counteroffensive_11e').cp_cost, 2);
  assert.ok(Object.keys(getStratagem(ctx, s, 'explosives')).length > 0);
  assert.ok(Object.keys(getStratagem(ctx, s, 'crushing_impact')).length > 0);
  assert.deepEqual(getStratagem(ctx, s, 'heroic_intervention_11e').effects[0].modes, ['leap_to_defend', 'into_the_fray']);
  const r = can(s, 1, 'grenade', '');
  assert.ok(!r.can_use && r.reason.includes('EXPLOSIVES'), JSON.stringify(r));
});

// ── test_15_01_once_per_phase.gd ───────────────────────────────────────
test('15.01 blanket once per phase, phase instance = (round, active player, phase)', () => {
  const s = game([], { phase: 8, active_player: 1, battle_round: 1 });
  assert.ok(can(s, 2, 'smokescreen_11e').can_use);
  history(s, 2, [{ stratagem_id: 'smokescreen_11e', player: 2, target_unit_id: 'U_A', turn: 1, phase: 8, active_player: 1, timestamp: 0 }]);
  let v = can(s, 2, 'smokescreen_11e');
  assert.ok(!v.can_use && v.reason.includes('once per phase'), JSON.stringify(v));
  assert.ok(!can(s, 2, 'smokescreen_11e', 'U_B').can_use, 'a different target does not bypass the cap');
  s.stratagem_manager.usage_history['2'].push({ stratagem_id: 'command_re_roll_11e', player: 2, target_unit_id: '', turn: 1, phase: 8, active_player: 1, timestamp: 0 });
  v = can(s, 2, 'command_re_roll_11e');
  assert.ok(!v.can_use && v.reason.includes('once per phase'));
  s.meta.active_player = 2;
  assert.ok(can(s, 2, 'command_re_roll_11e').can_use, "the other player's turn is another phase instance");
  s.meta.active_player = 1;
  s.meta.phase = 7;
  const fo10 = getStratagem(ctx, s, 'fire_overwatch');
  assert.equal(fo10.restrictions.once_per, 'turn');
  s.stratagem_manager.usage_history['2'].push({ stratagem_id: 'fire_overwatch', player: 2, target_unit_id: 'U_C', turn: 1, phase: 9, active_player: 1, timestamp: 0 });
  v = checkUsageRestriction(s, 2, 'fire_overwatch', fo10);
  assert.ok(!v.can_use && v.reason.includes('once per turn'), JSON.stringify(v));
  assert.ok(!Object.hasOwn(getStratagem(ctx, s, 'fire_overwatch_11e').restrictions, 'once_per'));
  s.stratagem_manager.usage_history['2'].push({ stratagem_id: 'fire_overwatch_11e', player: 2, target_unit_id: 'U_C', turn: 1, phase: 7, active_player: 1, timestamp: 0 });
  v = can(s, 2, 'fire_overwatch_11e', '', { window_id: 'movement_phase_end' });
  assert.ok(!v.can_use && v.reason.includes('once per phase'), JSON.stringify(v));
  s.stratagem_manager.usage_history['2'] = [{ stratagem_id: 'smokescreen_11e', player: 2, target_unit_id: 'U_A', turn: 1, phase: 8, timestamp: 0 }];
  s.meta.phase = 8;
  assert.ok(!can(s, 2, 'smokescreen_11e').can_use, 'a legacy record without active_player still blocks');
});

// ── test_command_reroll_stratagem.gd ───────────────────────────────────
test('COMMAND RE-ROLL: definition, CP, availability, once per phase, execute', () => {
  const s = game([unit('U_TEST_A', 1, { models: 5 }), unit('U_TEST_B', 1, { models: 5 })], { phase: 9, active_player: 1, battle_round: 1 });
  const strat = getStratagem(ctx, s, 'command_re_roll');
  assert.equal(strat.name, 'COMMAND RE-ROLL');
  assert.equal(strat.cp_cost, 1);
  assert.equal(strat.timing.phase, 'any');
  assert.equal(strat.timing.turn, 'either');
  assert.equal(strat.restrictions.once_per, 'phase');
  s.players['1'].cp = 3;
  assert.ok(can(s, 1, 'command_re_roll', 'U_TEST_A').can_use);
  assert.deepEqual(isCommandRerollAvailable(ctx, s, 1), { available: true, reason: '' });
  s.players['1'].cp = 0;
  const z = can(s, 1, 'command_re_roll', 'U_TEST_A');
  assert.ok(!z.can_use && z.reason.includes('Not enough CP'));
  assert.equal(isCommandRerollAvailable(ctx, s, 1).available, false);
  assert.equal(executeCommandReroll(ctx, s, new Tx(s), 1, 'U_TEST_A', { roll_type: 'charge_roll' }).success, false, 'fails with 0 CP');
  s.players['1'].cp = 4;
  assert.ok(use(s, 1, 'command_re_roll', 'U_TEST_A').success);
  assert.equal(s.players['1'].cp, 3);
  assert.ok(!can(s, 1, 'command_re_roll', 'U_TEST_B').can_use, 'second use in the same phase blocked');
  const s2 = game([unit('U_TEST_A', 1)], { phase: 9, active_player: 1 });
  s2.players['1'].cp = 3;
  const r = executeCommandReroll(ctx, s2, new Tx(s2), 1, 'U_TEST_A', { roll_type: 'charge_roll', original_rolls: [2, 3], unit_name: 'Test Unit' });
  assert.ok(r.success);
  assert.equal(s2.players['1'].cp, 2);
  assert.equal(executeCommandReroll(ctx, s2, new Tx(s2), 1, 'U_TEST_A', {}).success, false, 'once per phase');
  assert.equal(s2.phase_log.at(-1).type, 'COMMAND_REROLL');
});

// ── test_insane_bravery_stratagem.gd ───────────────────────────────────
test('INSANE BRAVERY: definitions, CP, once per battle, unknown ids, reset', () => {
  const s = game([unit('U_TEST_A', 1, { models: 5 })], { phase: 6, active_player: 1 });
  assert.equal(getStratagem(ctx, s, 'insane_bravery').name, 'INSANE BRAVERY');
  assert.equal(getStratagem(ctx, s, 'insane_bravery').cp_cost, 1);
  for (const id of ['insane_bravery', 'command_re_roll', 'go_to_ground', 'smokescreen', 'epic_challenge', 'grenade', 'tank_shock', 'fire_overwatch', 'heroic_intervention', 'counter_offensive', 'rapid_ingress']) {
    assert.ok(Object.keys(getStratagem(ctx, s, id)).length > 0, id);
  }
  s.players['1'].cp = 5;
  assert.equal(playerCp(s, 1), 5);
  s.players['2'].cp = 2;
  assert.equal(playerCp(s, 2), 2);
  s.players['1'].cp = 3;
  assert.ok(can(s, 1, 'insane_bravery', 'U_TEST').can_use);
  s.players['1'].cp = 0;
  assert.ok(can(s, 1, 'insane_bravery', 'U_TEST').reason.includes('Not enough CP'));
  assert.ok(!can(s, 1, 'nonexistent_stratagem', 'U_TEST').can_use);
  s.players['1'].cp = 4;
  assert.ok(use(s, 1, 'insane_bravery', 'U_TEST_A').success);
  assert.equal(s.players['1'].cp, 3);
  const again = can(s, 1, 'insane_bravery', 'U_TEST_A');
  assert.ok(!again.can_use && again.reason.includes('once per battle'));
  applyStateChanges(s, resetForNewGameDiffs(s) as never);
  assert.ok(can(s, 1, 'insane_bravery', 'U_TEST_A').can_use, 'available again after reset');
});

test('GODOT DEFECT (copied): the INSANE BRAVERY battle-shock exemption checks the 10e id, so the 11e alias refuses a battle-shocked target', () => {
  const s = game([unit('U_A', 1, { flags: { battle_shocked: true } })], { phase: 6, active_player: 1 });
  const r = can(s, 1, 'insane_bravery', 'U_A');
  assert.deepEqual(r, { can_use: false, reason: 'Battle-shocked units cannot be targeted by Stratagems' });
});

// ── test_grenade_stratagem.gd ──────────────────────────────────────────
test('GRENADE: 10e definition, validation (-> EXPLOSIVES), eligible units', () => {
  const s = game([
    unit('U_GRENADE_A', 1, { keywords: ['INFANTRY', 'GRENADES'], models: 5 }),
    unit('U_NO_GRENADE', 1, { models: 5 }),
    unit('U_ENEMY_CLOSE', 2, { models: 5, y: 300 }),
  ], { phase: 8, active_player: 1, battle_round: 2 });
  const g = getStratagem(ctx, s, 'grenade');
  assert.equal(g.name, 'GRENADE');
  assert.equal(g.cp_cost, 1);
  assert.equal(g.timing.turn, 'your');
  assert.equal(g.timing.phase, 'shooting');
  assert.equal(g.effects.length, 1);
  assert.equal(g.effects[0].type, 'mortal_wounds');
  assert.equal(g.effects[0].dice, 6);
  assert.equal(g.effects[0].threshold, 4);
  assert.equal(g.restrictions.once_per, 'phase');
  s.players['1'].cp = 5;
  assert.ok(can(s, 1, 'grenade', 'U_GRENADE_A').can_use);
  s.players['1'].cp = 0;
  assert.ok(can(s, 1, 'grenade', 'U_GRENADE_A').reason.includes('Not enough CP'));
  s.players['1'].cp = 5;
  s.units.U_GRENADE_A.flags.battle_shocked = true;
  assert.ok(!can(s, 1, 'grenade', 'U_GRENADE_A').can_use);
  delete s.units.U_GRENADE_A.flags.battle_shocked;
  const ids = (): string[] => grenadeEligibleUnits(ctx, s, 1).map((u) => u.unit_id);
  assert.ok(ids().includes('U_GRENADE_A'));
  assert.ok(!ids().includes('U_NO_GRENADE'));
  for (const f of ['advanced', 'fell_back', 'has_shot', 'in_engagement', 'battle_shocked']) {
    s.units.U_GRENADE_A.flags[f] = true;
    assert.ok(!ids().includes('U_GRENADE_A'), f);
    delete s.units.U_GRENADE_A.flags[f];
  }
});

// ── test_go_to_ground_smokescreen.gd (unpinned / 11e testcases) ────────
test('GO TO GROUND / SMOKESCREEN 10e definitions; 11e SMOKESCREEN usable on a SMOKE unit; no reactive offers for a VEHICLE / with 0 CP', () => {
  const s = game([
    unit('U_ATTACKER_A', 1, { models: 5 }),
    unit('U_DEFENDER_INF', 2, { models: 5 }),
    unit('U_DEFENDER_SMOKE', 2, { keywords: ['INFANTRY', 'SMOKE'], models: 3 }),
    unit('U_DEFENDER_VEH', 2, { keywords: ['VEHICLE'] }),
  ], { phase: 8, active_player: 1, battle_round: 2 });
  s.players['1'].cp = 5;
  s.players['2'].cp = 5;
  const gtg = getStratagem(ctx, s, 'go_to_ground');
  assert.equal(gtg.name, 'GO TO GROUND');
  assert.equal(gtg.timing.trigger, 'after_target_selected');
  assert.ok(gtg.effects.some((e: Obj) => e.type === 'grant_invuln' && e.value === 6) && gtg.effects.some((e: Obj) => e.type === 'grant_cover'));
  const sm = getStratagem(ctx, s, 'smokescreen');
  assert.equal(sm.name, 'SMOKESCREEN');
  assert.ok(sm.effects.some((e: Obj) => e.type === 'grant_cover') && sm.effects.some((e: Obj) => e.type === 'grant_stealth'));
  const r = can(s, 2, 'smokescreen', 'U_DEFENDER_SMOKE');
  assert.ok(r.can_use, r.reason);
  assert.equal(getReactiveStratagemsForShooting(ctx, s, 2, ['U_DEFENDER_VEH']).length, 0);
  s.players['2'].cp = 0;
  assert.equal(getReactiveStratagemsForShooting(ctx, s, 2, ['U_DEFENDER_INF']).length, 0);
});
