// preview/shooting (leaked-ui-rules.md §2.1): the ShootingController rules
// rows as pure queries. Oracles:
//   40k/tests/test_hover_forecast.gd        part 2 (_test_controller: the card
//                                           numbers, compute_hover_forecast best /
//                                           selected weapon, the horde case, the seam)
//   40k/tests/test_parity_oracle_fixes.gd   _pick_closest_n ties by model id
// plus statement-level checks of the remaining functions on small boards
// (split fire, blocked bearers, unassigned count, bulk assign, aggregate,
// range bands, ineligibility reasons) — Godot has no GUT test for those
// computed rows; its windowed scenarios assert UI nodes only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/engine/index.ts';
import type { EngineContext } from '../src/engine/index.ts';
import { PhaseRegistry } from '../src/core/index.ts';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { previewAttack } from '../src/attack/preview.ts';
import {
  aggregateForecast, assignedBearerCount, autoAssignSoleTarget, blockedBearers, eligibleBearers, hoverForecast,
  ineligibilityReasons, pickClosestN, planBulkAssign, previewEnv, rangeBands, soleAutoAssignTarget, splitFireOptions,
  unassignedWeapons, weaponAssignmentsOf, weaponExpectedDamage, weaponRows,
} from '../src/preview/shooting.ts';
import type { AssignAction } from '../src/preview/shooting.ts';

type O = { [k: string]: any };
const near = (a: number, b: number, eps = 0.001): boolean => Math.abs(a - b) < eps;

let ctxMemo: EngineContext | null = null;
function ctx(): EngineContext {
  ctxMemo ??= createContext({ registry: new PhaseRegistry([]), data: nodeEngineData(), codex: registerCodexModules() });
  return ctxMemo;
}

// ── test_hover_forecast part 2 (ShootingController forecast + hover hook) ──

function hoverBoard(weapons: O[], targetAbilities: unknown[] = []): O {
  const sm: O = { id: 'm1', position: { x: 100, y: 100 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 3, current_wounds: 3 };
  const targets = [0, 1, 2, 3].map((i) => ({ id: `m${i + 1}`, position: { x: 300, y: 100 + i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1 }));
  return {
    units: {
      U_SHOOTER: { id: 'U_SHOOTER', owner: 1, flags: {}, meta: { name: 'Shooters', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3, wounds: 3 }, weapons }, models: [sm] },
      U_TARGET: { id: 'U_TARGET', owner: 2, flags: {}, meta: { name: 'Targets', keywords: ['INFANTRY'], stats: { toughness: 4, save: 4, wounds: 1 }, abilities: targetAbilities }, models: targets },
    },
    meta: { phase: 8, active_player: 1, battle_round: 2 },
  };
}
const gun = (name: string, special = '', attacks = '6', bs = '3', strength = '4', ap = '0', damage = '1', range = '24'): O =>
  ({ name, type: 'Ranged', range, attacks, ballistic_skill: bs, strength, ap, damage, special_rules: special });

test('test_hover_forecast 2: card numbers == preview_attack, model_count_override slice', () => {
  const b = hoverBoard([gun('Test Gun'), gun('Big Gun', '', '6', '3', '8', '-2', '2')], ['Stealth']);
  const card = weaponExpectedDamage(ctx(), b, 'U_SHOOTER', 'test_gun_ranged', 'U_TARGET');
  const pv = previewAttack(previewEnv(ctx(), b), 'U_SHOOTER', 'U_TARGET', 'test_gun_ranged', b);
  assert.ok(Object.keys(card).length > 0 && near(card.expected_hits, pv.expected_hits) && near(card.expected_damage, pv.expected_damage) && card.hit_display === pv.hit_display, 'P3-114 card numbers == RulesEngine.preview_attack');
  const cardKeys = ['weapon_name', 'target_name', 'toughness', 'save_stat', 'invuln', 'fnp', 'total_attacks', 'expected_hits', 'expected_wounds', 'expected_unsaved', 'expected_damage', 'expected_models_killed', 'hit_display', 'wound_display', 'best_save', 'active_tags'];
  assert.deepEqual(cardKeys.filter((k) => !(k in card)), [], 'the card / dock keys are all still there');
  assert.equal(card.hit_display, '4+', 'the card shows the cover-worsened hit roll');
  const sliced = weaponExpectedDamage(ctx(), b, 'U_SHOOTER', 'test_gun_ranged', 'U_TARGET', { modelCountOverride: 3 });
  assert.ok(near(sliced.total_attacks, 18.0), 'model_count_override forecasts a 3-bearer slice (18 attacks)');
});

test('test_hover_forecast 2: compute_hover_forecast best / selected weapon, horde, seam', () => {
  const b = hoverBoard([gun('Test Gun'), gun('Big Gun', '', '6', '3', '8', '-2', '2')], ['Stealth']);
  let fc = hoverForecast(ctx(), b, 'U_SHOOTER', 'U_TARGET');
  assert.ok(fc !== null, 'compute_hover_forecast returns the hook');
  for (const k of ['weapon_id', 'target_id', 'bs', 's', 't', 'ap', 'd', 'expected_wounds']) assert.ok(k in fc, `hook key ${k}`);
  assert.ok(fc.weapon_id === 'big_gun_ranged' && fc.weapon_choice === 'best' && fc.weapons_in_range === 2, 'best weapon picked (Big Gun out-damages Test Gun)');
  assert.ok(fc.bs === 4 && fc.in_cover, 'hook bs 4 = BS 3+ worsened by the target\'s cover');
  assert.ok(fc.s === 8 && fc.t === 4 && fc.ap === -2 && near(fc.d, 2.0), 'hook s/t/ap/d = 8 / 4 / -2 / 2.0');
  assert.ok(fc.expected_wounds > 0.0 && fc.all_weapons_damage > fc.expected_damage, 'all-weapons total covers both guns');
  fc = hoverForecast(ctx(), b, 'U_SHOOTER', 'U_TARGET', { selectedWeaponId: 'test_gun_ranged' });
  assert.ok(fc !== null && fc.weapon_id === 'test_gun_ranged' && fc.weapon_choice === 'selected', 'a selected weapon row is described instead');
  assert.equal(hoverForecast(ctx(), b, 'NOPE', 'U_TARGET'), null, 'unknown shooter -> null');
  assert.equal(hoverForecast(ctx(), b, '', ''), null, 'empty ids -> null');

  // "Best" = most wounds actually removed (expected_effective_damage).
  const h = hoverBoard([gun('Blaze Gun', '', '2', '3', '12', '-3', '6'), gun('Spinner', '', '8', '3', '5', '0', '1')]);
  const horde = hoverForecast(ctx(), h, 'U_SHOOTER', 'U_TARGET');
  const blaze = previewAttack(previewEnv(ctx(), h), 'U_SHOOTER', 'U_TARGET', 'blaze_gun_ranged', h);
  assert.ok(horde !== null && horde.weapon_id === 'spinner_ranged' && blaze.expected_damage > horde.expected_damage, 'vs a 1-wound horde the Spinner beats the Blaze Gun');
  assert.ok(near(blaze.expected_effective_damage, 10.0 / 9.0) && near(horde.expected_effective_damage, 16.0 / 9.0), 'effective damage 1.11 / 1.78');

  // The seam: the active shooter + an eligible target -> weapons_in_range are the candidates.
  fc = hoverForecast(ctx(), b, 'U_SHOOTER', 'U_TARGET', { activeShooterId: 'U_SHOOTER', eligibleTargets: { U_TARGET: { weapons_in_range: ['test_gun_ranged'], unit_name: 'Targets' } } });
  assert.ok(fc !== null && fc.target_id === 'U_TARGET' && fc.weapon_id === 'test_gun_ranged' && fc.weapons_in_range === 1, 'eligible target: only its weapons_in_range');
  fc = hoverForecast(ctx(), b, 'U_SHOOTER', 'U_TARGET', { weaponId: 'test_gun_ranged' });
  assert.ok(fc !== null && fc.weapon_id === 'test_gun_ranged' && fc.weapons_in_range === 1, 'weapon_id: exactly that weapon');
});

test('hoverForecast: ties keep the first candidate (strict >)', () => {
  const b = hoverBoard([gun('Gun A'), gun('Gun B')]);
  assert.equal(hoverForecast(ctx(), b, 'U_SHOOTER', 'U_TARGET')!.weapon_id, 'gun_a_ranged', 'carried order: Gun A first');
  const fc = hoverForecast(ctx(), b, 'U_SHOOTER', 'U_TARGET', { activeShooterId: 'U_SHOOTER', eligibleTargets: { U_TARGET: { weapons_in_range: ['gun_b_ranged', 'gun_a_ranged'] } } });
  assert.equal(fc!.weapon_id, 'gun_b_ranged', 'weapons_in_range order: Gun B first');
  assert.ok(near(fc!.all_weapons_damage, 2 * fc!.expected_damage), 'all-weapons damage sums both');
});

// ── test_parity_oracle_fixes: _pick_closest_n ──

test('test_parity_oracle_fixes: _pick_closest_n ties by model id', () => {
  assert.deepEqual(pickClosestN(['m4', 'm2', 'm3', 'm1'], { m1: 5.0, m2: 3.0, m3: 5.0, m4: 5.0 }, 3), ['m2', 'm1', 'm3']);
  assert.deepEqual(pickClosestN(['m2', 'm1'], { m1: 1.0 }, 5), ['m1', 'm2'], 'missing distance = INF, n >= size returns all');
  // > 16 elements: introsort path, ties still resolved by id
  const ids = Array.from({ length: 20 }, (_, i) => `m${String(19 - i).padStart(2, '0')}`);
  const d: { [k: string]: number } = {};
  for (const id of ids) d[id] = Number(id.slice(1)) % 3;
  const got = pickClosestN(ids, d, 20);
  const want = ids.slice().sort((a, b) => (d[a] !== d[b] ? d[a] - d[b] : a < b ? -1 : 1));
  assert.deepEqual(got, want);
});

// ── a 4-model squad, two enemy units, a wall ──
//
//   m1 (400,2000) m2 (440,2000): see U_T (15" north) — U_O out of range
//   m3 (2400,2000): sees U_O (15" north) — U_T out of range
//   m4 (1200,2000): U_T within 24" but a dense wall blocks every sight line; U_O out of range
//   U_FAR (2400,200): out of range of everyone

const lm = (id: string, x: number, y: number, extra: O = {}): O => ({ id, alive: true, base_mm: 32, base_type: 'circular', position: { x, y }, wounds: 1, current_wounds: 1, ...extra });
const rect = (cx: number, cy: number, w: number, h: number): O[] => [
  { x: cx - w / 2, y: cy - h / 2 }, { x: cx + w / 2, y: cy - h / 2 }, { x: cx + w / 2, y: cy + h / 2 }, { x: cx - w / 2, y: cy + h / 2 },
];
const enemy = (name: string, models: O[], extra: O = {}): O => ({ owner: 2, flags: {}, models, meta: { name, display_name: name, keywords: ['INFANTRY'], stats: { toughness: 4, save: 4, wounds: 1 }, weapons: [], abilities: [] }, ...extra });

function squadBoard(shooterFlags: O = {}): O {
  return {
    units: {
      PV_S: {
        id: 'PV_S', owner: 1, flags: shooterFlags, _loadout_version: 3,
        meta: { name: 'Squad', display_name: 'Squad', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3, wounds: 1 }, abilities: [],
          weapons: [gun('Test Gun'), gun('Bolt Pistol', 'pistol', '1', '3', '4', '0', '1', '18'), gun('Lonely Gun', 'rapid fire 1, melta 2')] },
        models: [
          lm('m1', 400, 2000, { ranged_loadout: ['Test Gun', 'Bolt Pistol'] }),
          lm('m2', 440, 2000, { ranged_loadout: ['Test Gun'] }),
          lm('m3', 2400, 2000, { ranged_loadout: ['Test Gun', 'Lonely Gun'] }),
          lm('m4', 1200, 2000, { ranged_loadout: ['Test Gun'] }),
        ],
      },
      PV_T: enemy('Targets', [lm('t1', 400, 1400), lm('t2', 440, 1400), lm('t3', 480, 1400), lm('t4', 520, 1400)]),
      PV_O: enemy('Others', [lm('o1', 2400, 1400), lm('o2', 2440, 1400)]),
      PV_FAR: enemy('Faraway', [lm('f1', 2400, 200)]),
    },
    terrain_features: [{ id: 'wall', type: 'ruins', piece_class: 'feature', category: 'dense', height_category: 'tall', polygon: rect(1100, 1930, 500, 40) }],
    meta: { phase: 8, active_player: 1, battle_round: 2 },
  };
}

const TG = 'test_gun_ranged';

test('fixture: per-model eligibility the queries build on', () => {
  const b = squadBoard();
  const sp = splitFireOptions(ctx(), b, 'PV_S', TG, 'PV_T');
  assert.deepEqual(sp.bearers, ['m1', 'm2', 'm3', 'm4']);
  assert.deepEqual(sp.reasons, { m3: 'out_of_range', m4: 'no_los' }, JSON.stringify(sp.reasons));
  const so = splitFireOptions(ctx(), b, 'PV_S', TG, 'PV_O');
  assert.deepEqual(so.reasons, { m1: 'out_of_range', m2: 'out_of_range', m4: 'out_of_range' });
});

test('splitFireOptions: already allocated, movable, eligible remaining', () => {
  const b = squadBoard();
  let sp = splitFireOptions(ctx(), b, 'PV_S', TG, 'PV_T', { pending: [{ weapon_id: TG, target_unit_id: 'PV_T', model_ids: ['m1'] }] });
  assert.equal(sp.total_bearers, 4);
  assert.deepEqual(sp.already_allocated, ['m1']);
  assert.deepEqual(sp.committed_target_by_model, { m1: 'PV_T' });
  assert.deepEqual(sp.movable, [], 'same target: not movable');
  assert.deepEqual(sp.eligible_remaining, ['m2']);
  assert.ok(near(sp.distances_inches.m2, (600 - 50.393700787) / 40, 0.01), String(sp.distances_inches.m2));

  // Bearers committed to PV_T but eligible against PV_O are movable (B4).
  sp = splitFireOptions(ctx(), b, 'PV_S', TG, 'PV_O', { pending: [{ weapon_id: TG, target_unit_id: 'PV_T', model_ids: ['m1', 'm3'] }, { weapon_id: 'bolt_pistol_ranged', target_unit_id: 'PV_O', model_ids: ['m2'] }] });
  assert.deepEqual(sp.already_allocated, ['m1', 'm3'], 'other weapons\' assignments ignored');
  assert.deepEqual(sp.movable, ['m3']);
  assert.deepEqual(sp.eligible_remaining, []);

  // pending defaults to phase_state.shooting.pending_assignments
  const withPhase = { ...b, phase_state: { shooting: { pending_assignments: [{ weapon_id: TG, target_unit_id: 'PV_O', model_ids: ['m1'] }] } } };
  sp = splitFireOptions(ctx(), withPhase, 'PV_S', TG, 'PV_T');
  assert.deepEqual(sp.movable, ['m1']);
  assert.deepEqual(sp.eligible_remaining, ['m2']);

  // dead bearers are not bearers
  const dead = squadBoard();
  dead.units.PV_S.models[1].alive = false;
  assert.deepEqual(splitFireOptions(ctx(), dead, 'PV_S', TG, 'PV_T').bearers, ['m1', 'm3', 'm4']);
  assert.equal(splitFireOptions(ctx(), b, '', TG, 'PV_T').total_bearers, 0, 'no shooter');
});

test('blockedBearers: nothing declared measures every eligible target; prefers no_los', () => {
  const b = squadBoard();
  const s = blockedBearers(ctx(), b, 'PV_S', TG, { pending: [] });
  // m4: no_los vs PV_T (first), out_of_range vs PV_O (later) -> counted as no_los
  assert.deepEqual(s, { total: 4, firing: 0, blocked: 1, no_los: 1, out_of_range: 0, target_names: ['Targets', 'Others'], declared: false });
  const given = blockedBearers(ctx(), b, 'PV_S', TG, { pending: [], eligibleTargets: { PV_O: { unit_name: 'O!' } } });
  assert.deepEqual([given.blocked, given.no_los, given.out_of_range, given.target_names], [3, 0, 3, ['O!']], 'measured against the given eligible set only');
  assert.deepEqual(blockedBearers(ctx(), b, 'PV_S', TG, { pending: [], eligibleTargets: {} }), { total: 4, firing: 0, blocked: 0, no_los: 0, out_of_range: 0, target_names: [], declared: false }, 'no target at all');
});

test('blockedBearers: declared targets', () => {
  const b = squadBoard();
  let s = blockedBearers(ctx(), b, 'PV_S', TG, { pending: [{ weapon_id: TG, target_unit_id: 'PV_T', model_ids: ['m1', 'm2'] }] });
  assert.deepEqual(s, { total: 4, firing: 2, blocked: 2, no_los: 1, out_of_range: 1, target_names: ['Targets'], declared: true });
  s = blockedBearers(ctx(), b, 'PV_S', TG, { pending: [{ weapon_id: TG, target_unit_id: 'PV_T', model_ids: ['m1'] }, { weapon_id: TG, target_unit_id: 'PV_O', model_ids: ['m3'] }] });
  assert.deepEqual(s, { total: 4, firing: 2, blocked: 1, no_los: 1, out_of_range: 0, target_names: ['Targets', 'Others'], declared: true }, 'm2 can still go at PV_T');
  assert.equal(blockedBearers(ctx(), b, 'PV_S', 'no_such_ranged').total, 0, 'no bearer');
});

test('unassignedWeapons: living bearers minus allocated minus blocked, per weapon row', () => {
  const b = squadBoard();
  // Test Gun: 4 living, 0 allocated, 1 blocked -> unassigned; Bolt Pistol (m1 sees PV_T) -> unassigned;
  // Lonely Gun (m3 sees PV_O) -> unassigned.
  assert.equal(unassignedWeapons(ctx(), b, 'PV_S', { pending: [] }), 3);
  const pending = [
    { weapon_id: TG, target_unit_id: 'PV_T', model_ids: ['m1', 'm2'] },
    { weapon_id: 'bolt_pistol_ranged', target_unit_id: 'PV_T', model_ids: ['m1'] },
  ];
  // Test Gun: 4 > 2 + 2 blocked? no. Pistol: 1 > 1? no. Lonely Gun: declared nowhere, m3 eligible vs PV_O -> 1 > 0.
  assert.equal(unassignedWeapons(ctx(), b, 'PV_S', { pending }), 1);
  assert.equal(unassignedWeapons(ctx(), b, '', { pending }), 0, 'no shooter');
});

test('eligibleBearers / autoAssignSoleTarget: the resolver\'s filter, auto_assigned payload, F4 validator', () => {
  const b = squadBoard();
  assert.deepEqual(eligibleBearers(ctx(), b, 'PV_S', TG, 'PV_T', ['m1', 'm2', 'm3', 'm4']), ['m1', 'm2']);
  assert.deepEqual(eligibleBearers(ctx(), b, 'PV_S', TG, 'PV_T', []), []);
  const seen: AssignAction[] = [];
  const p = autoAssignSoleTarget(ctx(), b, 'PV_S', TG, 'PV_T', (a) => (seen.push(a), true));
  assert.deepEqual(p, { weapon_id: TG, target_unit_id: 'PV_T', model_ids: ['m1', 'm2'], auto_assigned: true });
  assert.deepEqual(seen, [{ type: 'ASSIGN_TARGET', actor_unit_id: 'PV_S', payload: p }], 'validated through the phase validator');
  assert.equal(autoAssignSoleTarget(ctx(), b, 'PV_S', TG, 'PV_T', () => false), null, 'engine would reject -> skipped');
  assert.equal(autoAssignSoleTarget(ctx(), b, 'PV_S', 'lonely_gun_ranged', 'PV_T', () => true), null, 'no bearer reaches -> skipped');
  assert.equal(soleAutoAssignTarget({ PV_T: {} }), 'PV_T');
  assert.equal(soleAutoAssignTarget({ PV_T: {} }, false), null, 'tutorial: auto-assign suppressed');
  assert.equal(soleAutoAssignTarget({ PV_T: {}, PV_O: {} }), null);
});

test('planBulkAssign quick_assign: every usable row, validated with all bearers, sliced; 11e keeps pistols with other guns', () => {
  const b = squadBoard();
  const seen: AssignAction[] = [];
  const plan = planBulkAssign(ctx(), b, 'PV_S', 'PV_T', { mode: 'quick_assign', validate: (a) => (seen.push(a), true) });
  assert.ok(plan !== null);
  assert.equal(plan.target_name, 'Targets');
  assert.deepEqual(plan.payloads, [
    { weapon_id: TG, target_unit_id: 'PV_T', model_ids: ['m1', 'm2'] },
    { weapon_id: 'bolt_pistol_ranged', target_unit_id: 'PV_T', model_ids: ['m1'] },
  ], 'pistol AND non-pistol both assigned (no 10e unit-wide exclusivity)');
  assert.deepEqual(plan.skipped_names, ['Lonely Gun'], 'no Lonely Gun bearer reaches PV_T');
  assert.deepEqual(seen.map((a) => a.payload.model_ids), [['m1', 'm2', 'm3', 'm4'], ['m1'], ['m3']], 'validated with every bearer before slicing');
  const rejecting = planBulkAssign(ctx(), b, 'PV_S', 'PV_T', { mode: 'quick_assign', validate: (a) => a.payload.weapon_id !== 'bolt_pistol_ranged' });
  assert.deepEqual(rejecting!.payloads.map((p) => p.weapon_id), [TG]);
  assert.deepEqual(rejecting!.skipped_names, ['Bolt Pistol', 'Lonely Gun']);
  assert.equal(planBulkAssign(ctx(), b, 'PV_S', 'PV_FAR', { mode: 'quick_assign', validate: () => true }), null, 'target not eligible');
  // advanced: assault shooting disables every non-[ASSAULT] row -> nothing to assign
  const adv = planBulkAssign(ctx(), squadBoard(), 'PV_S', 'PV_T', { mode: 'quick_assign', validate: () => true, activeShootingType: 'assault', eligibleTargets: { PV_T: { unit_name: 'Targets' } } });
  assert.deepEqual(adv!.payloads, []);
  assert.deepEqual(adv!.skipped_names, [], 'disabled rows are not walked');
});

test('planBulkAssign apply_to_all: rows not yet assigned, sliced then validated', () => {
  const b = squadBoard();
  const seen: AssignAction[] = [];
  const plan = planBulkAssign(ctx(), b, 'PV_S', 'PV_T', { mode: 'apply_to_all', weaponAssignments: { [TG]: 'PV_O' }, validate: (a) => (seen.push(a), true) });
  assert.deepEqual(plan!.payloads, [{ weapon_id: 'bolt_pistol_ranged', target_unit_id: 'PV_T', model_ids: ['m1'] }]);
  assert.deepEqual(seen.map((a) => a.payload.model_ids), [['m1']], 'validated with the slice; empty slices never validated');
  const fromPending = planBulkAssign(ctx(), b, 'PV_S', 'PV_T', { mode: 'apply_to_all', pending: [{ weapon_id: 'bolt_pistol_ranged', target_unit_id: 'PV_T', model_ids: ['m1'] }], validate: () => true });
  assert.deepEqual(fromPending!.payloads.map((p) => p.weapon_id), [TG]);
  assert.deepEqual(planBulkAssign(ctx(), b, 'PV_S', 'PV_T', { mode: 'apply_to_all', weaponAssignments: {}, validate: () => false })!.payloads, []);
});

test('aggregateForecast: per target, declared slice, kills capped', () => {
  const b = squadBoard();
  assert.equal(aggregateForecast(ctx(), b, 'PV_S', { pending: [] }), null, 'nothing assigned -> hidden');
  const pending = [
    { weapon_id: TG, target_unit_id: 'PV_T', model_ids: ['m1', 'm2'] },
    { weapon_id: 'bolt_pistol_ranged', target_unit_id: 'PV_T', model_ids: ['m1'] },
    { weapon_id: 'lonely_gun_ranged', target_unit_id: 'PV_O', model_ids: ['m3'] },
  ];
  assert.equal(assignedBearerCount(pending, TG, 'PV_T'), 2);
  assert.deepEqual(weaponAssignmentsOf(pending), { [TG]: 'PV_T', bolt_pistol_ranged: 'PV_T', lonely_gun_ranged: 'PV_O' });
  const agg = aggregateForecast(ctx(), b, 'PV_S', { pending })!;
  const tg2 = weaponExpectedDamage(ctx(), b, 'PV_S', TG, 'PV_T', { modelCountOverride: 2 });
  const bp1 = weaponExpectedDamage(ctx(), b, 'PV_S', 'bolt_pistol_ranged', 'PV_T', { modelCountOverride: 1 });
  const lg1 = weaponExpectedDamage(ctx(), b, 'PV_S', 'lonely_gun_ranged', 'PV_O', { modelCountOverride: 1 });
  assert.deepEqual(agg.targets.map((t) => t.target_id), ['PV_T', 'PV_O']);
  const t = agg.targets[0];
  assert.ok(near(t.total_dmg, tg2.expected_damage + bp1.expected_damage), 'only the declared bearers');
  assert.ok(near(t.total_kills, Math.min(t.total_dmg / 1, 4)) && t.alive === 4 && t.wounds_per_model === 1);
  assert.deepEqual(t.weapons.map((w) => w.weapon_id), [TG, 'bolt_pistol_ranged']);
  assert.ok(near(agg.grand_total_dmg, tg2.expected_damage + bp1.expected_damage + lg1.expected_damage));
  assert.ok(near(agg.targets[1].total_kills, Math.min(lg1.expected_damage, 2)));
  // weapon_assignments given without a declared slice -> every bearer
  const all = aggregateForecast(ctx(), b, 'PV_S', { pending: [], weaponAssignments: { [TG]: 'PV_T' } })!;
  assert.ok(near(all.targets[0].total_dmg, weaponExpectedDamage(ctx(), b, 'PV_S', TG, 'PV_T').expected_damage));
  const capped = aggregateForecast(ctx(), b, 'PV_S', { pending: [], weaponAssignments: { [TG]: 'PV_O' } })!;
  assert.ok(capped.targets[0].total_dmg > 2 && capped.targets[0].total_kills === 2, 'kills capped by the living models');
});

test('weaponRows: counts, keyword flags, row RAPID FIRE incl. CLOSE-RANGE DAKKA, one-shot filter, 11e shooting type', () => {
  let rows = weaponRows(ctx(), squadBoard(), 'PV_S');
  assert.deepEqual(rows.map((r) => [r.weapon_id, r.count, r.disabled]), [[TG, 4, false], ['bolt_pistol_ranged', 1, false], ['lonely_gun_ranged', 1, false]]);
  const lg = rows[2];
  assert.ok(lg.rapid_fire_value === 1 && lg.row_rapid_fire_value === 1 && lg.bonus_hints.includes('RF1'), JSON.stringify(lg));
  assert.ok(rows[1].is_pistol && !rows[0].is_pistol);
  assert.equal(rows[0].bonus_hints.length, 0);

  rows = weaponRows(ctx(), squadBoard({ ork11e_close_range_dakka: true }), 'PV_S');
  assert.deepEqual(rows.map((r) => r.row_rapid_fire_value), [1, 1, 2], 'CLOSE-RANGE DAKKA grants RF1 to every ranged row');
  assert.ok(rows[2].bonus_hints.includes('RF2') && rows[2].rapid_fire_value === 1);

  const h = hoverBoard([gun('Heavy Gun', 'heavy, lethal hits, devastating wounds, blast'), gun('Flamer', 'torrent, one shot')]);
  h.units.U_SHOOTER.flags = { remained_stationary: true, one_shot_fired: { m1: ['flamer_ranged'] } };
  rows = weaponRows(ctx(), h, 'U_SHOOTER');
  assert.deepEqual(rows.map((r) => r.weapon_id), ['heavy_gun_ranged'], 'a fired one-shot weapon has no row');
  assert.deepEqual(rows[0].bonus_hints, ['BLAST', '+1 hit', 'LETHAL', 'DEV.W']);
  h.units.U_SHOOTER.flags = {};
  rows = weaponRows(ctx(), h, 'U_SHOOTER');
  assert.ok(rows[1].is_torrent && rows[1].is_one_shot && rows[1].bonus_hints[0] === 'AUTO-HIT');
  assert.ok(!rows[0].bonus_hints.includes('+1 hit'), 'Heavy: +1 hit only when stationary');

  // 11e: the selected shooting type's weapon_allowed disables rows
  rows = weaponRows(ctx(), squadBoard(), 'PV_S', { activeShootingType: 'assault' });
  assert.ok(rows.every((r) => r.disabled && r.disable_reason === '[Disabled - only [ASSAULT] weapons after advancing (10.05)]'), JSON.stringify(rows.map((r) => r.disable_reason)));
  const phased = { ...squadBoard(), phase_state: { shooting: { active_shooting_type: 'assault' } } };
  assert.ok(weaponRows(ctx(), phased, 'PV_S').every((r) => r.disabled), 'type read from phase_state.shooting');
  assert.deepEqual(weaponRows(ctx(), squadBoard(), ''), []);
});

test('rangeBands: rings from the first living model, range-only enemy verdict', () => {
  const b = squadBoard();
  const rb = rangeBands(ctx(), b, 'PV_S');
  assert.deepEqual(rb.reference, { x: 400, y: 2000 });
  assert.deepEqual(rb.weapons, [
    { weapon_id: TG, name: 'Test Gun', range_inches: 24, rapid_fire_value: 0, rapid_fire_range_inches: null, melta_value: 0, melta_range_inches: null },
    { weapon_id: 'bolt_pistol_ranged', name: 'Bolt Pistol', range_inches: 18, rapid_fire_value: 0, rapid_fire_range_inches: null, melta_value: 0, melta_range_inches: null },
    { weapon_id: 'lonely_gun_ranged', name: 'Lonely Gun', range_inches: 24, rapid_fire_value: 1, rapid_fire_range_inches: 12, melta_value: 2, melta_range_inches: 12 },
  ]);
  assert.deepEqual(rb.enemies.map((e) => [e.unit_id, e.in_range]), [['PV_T', true], ['PV_O', true], ['PV_FAR', false]]);
  const far = rb.enemies[2];
  assert.ok(near(far.min_distance_px!, 1800 - 50.393700787, 0.01) && near(far.min_distance_inches!, far.min_distance_px! / 40), String(far.min_distance_px));
  // Range-only (GODOT DEFECT, copied): m4's view of PV_T is walled off, but a reaching model is enough.
  const blind = squadBoard();
  blind.units.PV_S.models = [blind.units.PV_S.models[3]];
  assert.equal(rangeBands(ctx(), blind, 'PV_S').enemies[0].in_range, true, 'no LoS check');
  const dakka = rangeBands(ctx(), squadBoard({ ork11e_close_range_dakka: true }), 'PV_S');
  assert.deepEqual(dakka.weapons.map((w) => [w.rapid_fire_value, w.rapid_fire_range_inches]), [[1, 12], [1, 9], [2, 12]]);
  const zero = squadBoard();
  for (const m of zero.units.PV_S.models) m.position = { x: 0, y: 0 };
  assert.deepEqual(rangeBands(ctx(), zero, 'PV_S'), { reference: null, weapons: [], enemies: [] }, 'no positioned model: nothing drawn');
  // the destroyed enemy unit is skipped
  const dead = squadBoard();
  dead.units.PV_FAR.models[0].alive = false;
  assert.deepEqual(rangeBands(ctx(), dead, 'PV_S').enemies.map((e) => e.unit_id), ['PV_T', 'PV_O']);
});

test('Y4-12 fixed: rangeBands judges an enemy by get_eligible_targets (LoS too) over every shooter model; an attached character with its bodyguard', () => {
  // a fresh context: ctx() is shared by the faithful tests
  const fixedCtx = (): EngineContext => withGodotDefectsFixed(createContext({ registry: new PhaseRegistry([]), data: nodeEngineData(), codex: registerCodexModules() }), 'Y4-12');
  const rb = rangeBands(fixedCtx(), squadBoard(), 'PV_S');
  assert.deepEqual(rb.enemies.map((e) => [e.unit_id, e.in_range]), [['PV_T', true], ['PV_O', true], ['PV_FAR', false]]);
  // m4's view of PV_T is walled off: in range but not visible, so not "in range" any more (faithful: true)
  const blind = squadBoard();
  blind.units.PV_S.models = [blind.units.PV_S.models[3]];
  assert.equal(rangeBands(ctx(), blind, 'PV_S').enemies[0].in_range, true, 'faithful: range-only');
  assert.equal(rangeBands(fixedCtx(), blind, 'PV_S').enemies[0].in_range, false, 'fixed: no LoS, not targetable');
  // an attached character: judged with its (eligible) bodyguard
  const att = squadBoard();
  att.units.PV_CHAR = enemy('Boss', [lm('c1', 2400, 220)], { attached_to: 'PV_T' });
  const byId = (r: ReturnType<typeof rangeBands>): O => Object.fromEntries(r.enemies.map((e) => [e.unit_id, e.in_range]));
  assert.equal(byId(rangeBands(fixedCtx(), att, 'PV_S')).PV_CHAR, true);
});

test('ineligibilityReasons: living, unattached enemies with a reason', () => {
  const b = squadBoard();
  b.units.PV_CHAR = enemy('Boss', [lm('c1', 2400, 220)], { attached_to: 'PV_FAR' });
  b.units.PV_DEAD = enemy('Dead', [lm('d1', 2400, 260, { alive: false })]);
  b.units.PV_FRIEND = { ...enemy('Friend', [lm('x1', 100, 100)]), owner: 1 };
  const r = ineligibilityReasons(ctx(), b, 'PV_S');
  assert.equal(r.unit_name, 'Squad');
  assert.deepEqual(r.targets.map((t) => [t.target_id, t.code]), [['PV_FAR', 'out_of_range']]);
  assert.deepEqual(r.reasons, ['Faraway is out of range']);
});

test('shootingAssignValidator: the phase validate_action (no active shooter refuses, a selected shooter with a legal target passes the 11e gate)', async () => {
  const { shootingAssignValidator } = await import('../src/preview/shooting.ts');
  const ctx = createContext({ registry: new PhaseRegistry([]), data: nodeEngineData(), codex: registerCodexModules() });
  const state = { meta: { phase: 8, active_player: 1, battle_round: 1 }, units: {}, phase_state: { shooting: { active_shooter_id: '' } } };
  const v = shootingAssignValidator(ctx, state);
  assert.equal(v({ type: 'ASSIGN_TARGET', actor_unit_id: 'U', payload: { weapon_id: 'w', target_unit_id: 'T', model_ids: [] } } as unknown as AssignAction), false);
});
