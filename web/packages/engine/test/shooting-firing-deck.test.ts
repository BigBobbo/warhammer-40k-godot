// 24.14 Firing Deck (11e): src/phases/shooting/firing-deck.ts on small
// hand-built states. Ports the rule asserts of
// 40k/tests/test_iss071_firing_deck_11e.gd (FiringDeckDialog's offered list +
// one-weapon-per-model guard) and pins _compute_firing_deck_plan /
// _pick_firing_deck_weapon / _apply_firing_deck_loan /
// _on_firing_deck_models_selected / _clear_firing_deck_loan
// (ShootingPhase.gd:6496-6680).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { Tx } from '../src/core/tx.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { Phase } from '../src/state/schema.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';
import {
  applyFiringDeckLoan,
  clearFiringDeckLoan,
  computeFiringDeckPlan,
  fdNumericRank,
  firingDeckDialogSetup,
  firingDeckModelsSelected,
  modelAlreadyHasSelection,
  pickFiringDeckWeapon,
  validateFiringDeckSelect,
} from '../src/phases/shooting/firing-deck.ts';

type Obj = { [k: string]: any };

/** test_iss071_firing_deck_11e.gd _w(name, rules). */
function w(name: string, rules: string, over: Obj = {}): Obj {
  return { name, type: 'Ranged', range: '18', attacks: '2', ballistic_skill: '5', strength: '4', ap: '0', damage: '1', special_rules: rules, ...over };
}

const CHOPPA = { name: 'Choppa', type: 'Melee', range: 'Melee', attacks: '3', weapon_skill: '3', strength: '4', ap: '0', damage: '1', special_rules: '' };

function models(prefix: string, n: number, x = 100): Obj[] {
  const out: Obj[] = [];
  for (let i = 0; i < n; i++) out.push({ id: `${prefix}${i}`, alive: true, position: { x: x + 30 * i, y: 100 }, base_mm: 32 });
  return out;
}

function embarked(id: string, weapons: Obj[], n = 2, keywords: string[] = ['INFANTRY']): Obj {
  return { id, owner: 1, status: 2, flags: {}, embarked_in: 'U_T', meta: { name: id, keywords, weapons }, models: models('m', n) };
}

function game(units: Obj, firingDeck = 2, multipliers: Obj = { 'MEGA ARMOUR': 2, 'JUMP PACK': 2 }): Obj {
  const embarkedIds = Object.keys(units);
  return {
    meta: { phase: Phase.SHOOTING, active_player: 1, battle_round: 1 },
    players: { '1': { cp: 5 }, '2': { cp: 5 } },
    factions: {}, board: {}, phase_log: [],
    units: {
      ...units,
      U_T: {
        id: 'U_T', owner: 1, status: 2, flags: {},
        meta: { name: 'Wagon', keywords: ['VEHICLE', 'TRANSPORT'], weapons: [w('Big shoota', '', { strength: '5' })] },
        transport_data: { firing_deck: firingDeck, capacity: 22, capacity_multipliers: multipliers, embarked_units: embarkedIds },
        models: [{ id: 't0', alive: true, position: { x: 400, y: 400 }, base_mm: 100 }],
      },
    },
  };
}

function spFor(state: Obj) {
  const ctx = createContext({ registry: new PhaseRegistry([]), data: nodeEngineData() });
  const tx = new Tx(state);
  return { sp: shootingFor(ctx, state, tx), tx };
}

// ── ISS-071 (test_iss071_firing_deck_11e.gd) ─────────────────────────────

test('ISS-071: the dialog offers the normal ranged weapon, excludes [ONE SHOT] and melee', () => {
  const state = game({ U_EMB: embarked('U_EMB', [w('Shoota', ''), w('Rokkit', 'one shot'), CHOPPA]) });
  const { sp } = spFor(state);
  const setup = firingDeckDialogSetup(sp, 'U_T');
  assert.equal(setup.firing_deck_capacity, 2);
  assert.deepEqual(setup.embarked_unit_ids, ['U_EMB']);
  const names = setup.available_weapons.map((r) => r.weapon_name);
  assert.ok(names.includes('Shoota'), 'normal ranged weapon (Shoota) is offered');
  assert.ok(!names.includes('Rokkit'), '[ONE SHOT] weapon (Rokkit) is EXCLUDED (24.14)');
  assert.ok(!names.includes('Choppa'), 'melee weapon (Choppa) is NOT offered (ranged-only)');
  assert.deepEqual(setup.available_weapons.map((r) => [r.unit_id, r.model_idx, r.model_id, r.weapon_id]), [
    ['U_EMB', 0, 'm0', 'shoota_ranged'],
    ['U_EMB', 1, 'm1', 'shoota_ranged'],
  ]);
});

test('ISS-071: one weapon per model (24.14)', () => {
  const selected = [{ unit_id: 'U_EMB', model_idx: 0, weapon_name: 'Shoota' }];
  assert.equal(modelAlreadyHasSelection(selected, 'U_EMB', 0), true, 'model 0 already has a selection');
  assert.equal(modelAlreadyHasSelection(selected, 'U_EMB', 1), false, 'model 1 has no selection yet');
});

test('the dialog skips embarked units that already shot and dead models', () => {
  const a = embarked('U_A', [w('Shoota', '')]);
  a.flags.has_shot = true;
  const b = embarked('U_B', [w('Slugga', 'pistol')], 3);
  b.models[1].alive = false;
  const { sp } = spFor(game({ U_A: a, U_B: b }));
  const rows = firingDeckDialogSetup(sp, 'U_T').available_weapons;
  assert.deepEqual(rows.map((r) => [r.unit_id, r.model_idx]), [['U_B', 0], ['U_B', 2]]);
});

// ── _compute_firing_deck_plan / _pick_firing_deck_weapon ─────────────────

test('plan: auto mode, one BASIC gun per model, [ONE SHOT] never loaned', () => {
  const { sp } = spFor(game({ U_EMB: embarked('U_EMB', [w('Shoota', ''), w('Rokkit', 'one shot'), CHOPPA]) }));
  assert.deepEqual(computeFiringDeckPlan(sp, 'U_T', ['U_EMB']), {
    mode: 'auto',
    loans: [
      { unit_id: 'U_EMB', model_id: 'm0', weapon_id: 'shoota_ranged' },
      { unit_id: 'U_EMB', model_id: 'm1', weapon_id: 'shoota_ranged' },
    ],
  });
});

test('plan: an over-capacity mob fires the first X models', () => {
  const { sp } = spFor(game({ U_EMB: embarked('U_EMB', [w('Shoota', '')], 5) }, 3));
  assert.deepEqual(computeFiringDeckPlan(sp, 'U_T', ['U_EMB']).loans.map((l) => l.model_id), ['m0', 'm1', 'm2']);
});

test('plan: MEGA ARMOUR / JUMP PACK / a transport multiplier keyword cost 2 slots', () => {
  const mega = embarked('U_MEGA', [w('Kustom shoota', '')], 2, ['INFANTRY', 'MEGA ARMOUR']);
  const boyz = embarked('U_BOYZ', [w('Shoota', '')], 3);
  const { sp } = spFor(game({ U_MEGA: mega, U_BOYZ: boyz }, 5));
  // 2 + 2 = 4 for the Meganobz, then one Boy fits the last slot.
  assert.deepEqual(computeFiringDeckPlan(sp, 'U_T', ['U_MEGA', 'U_BOYZ']).loans.map((l) => `${l.unit_id}:${l.model_id}`), ['U_MEGA:m0', 'U_MEGA:m1', 'U_BOYZ:m0']);

  const big = embarked('U_BIG', [w('Shoota', '')], 2, ['INFANTRY', 'GRAVIS']);
  const s2 = spFor(game({ U_BIG: big }, 3, { GRAVIS: 2, 'MEGA ARMOUR': 2 })).sp;
  assert.deepEqual(computeFiringDeckPlan(s2, 'U_T', ['U_BIG']).loans.map((l) => l.model_id), ['m0'], 'GRAVIS x2 from capacity_multipliers');
  // A multiplier of 1 does not add the keyword.
  const s3 = spFor(game({ U_BIG: big }, 3, { GRAVIS: 1 })).sp;
  assert.deepEqual(computeFiringDeckPlan(s3, 'U_T', ['U_BIG']).loans.map((l) => l.model_id), ['m0', 'm1']);
});

test('plan: a fitting later candidate still goes in after a 2-cost one did not fit', () => {
  const mega = embarked('U_MEGA', [w('Kustom shoota', '')], 1, ['INFANTRY', 'MEGA ARMOUR']);
  const boyz = embarked('U_BOYZ', [w('Shoota', '')], 1);
  const { sp } = spFor(game({ U_BOYZ: boyz, U_MEGA: mega }, 2));
  assert.deepEqual(computeFiringDeckPlan(sp, 'U_T', ['U_BOYZ', 'U_MEGA']).loans.map((l) => l.unit_id), ['U_BOYZ']);
  const s2 = spFor(game({ U_BOYZ: embarked('U_BOYZ', [w('Shoota', '')], 2), U_MEGA: mega }, 3)).sp;
  // In the argument's order: Mega (2) + Boy (1) = 3, then the second Boy does not fit.
  assert.deepEqual(computeFiringDeckPlan(s2, 'U_T', ['U_MEGA', 'U_BOYZ']).loans.map((l) => `${l.unit_id}:${l.model_id}`), ['U_MEGA:m0', 'U_BOYZ:m0']);
});

test('plan: a model with only [ONE SHOT] / [HAZARDOUS] guns contributes nothing; missing units are skipped', () => {
  const { sp } = spFor(game({ U_EMB: embarked('U_EMB', [w('Rokkit', 'one shot'), w('Plasma', 'hazardous')]) }));
  assert.deepEqual(computeFiringDeckPlan(sp, 'U_T', ['U_EMB', 'U_GONE']), { mode: 'auto', loans: [] });
});

test('pick: prefers a non-Pistol, then the plainest gun (lowest Damage, then Strength, ties keep order)', () => {
  const weapons = [
    w('Slugga', 'pistol', { damage: '1', strength: '3' }),
    w('Big shoota', '', { damage: '1', strength: '5' }),
    w('Shoota', '', { damage: '1', strength: '4' }),
    w('Kannon', '', { damage: '3', strength: '2' }),
    w('Twin shoota', '', { damage: '1', strength: '4' }),
  ];
  const { sp } = spFor(game({ U_EMB: embarked('U_EMB', weapons, 1) }));
  const ids = sp.unitWeapons('U_EMB').m0;
  assert.equal(pickFiringDeckWeapon(sp, ids), 'shoota_ranged');
  assert.equal(pickFiringDeckWeapon(sp, ['slugga_ranged']), 'slugga_ranged', 'a Pistol is the fallback gun');
  assert.equal(pickFiringDeckWeapon(sp, []), '');
});

test('pick: a random Damage is averaged to an int by get_weapon_profile (GODOT DEFECT comment: D6 ranks 4, not high)', () => {
  const weapons = [w('Burna', '', { damage: 'D6', strength: '3' }), w('Shoota', '', { damage: '5', strength: '4' })];
  const { sp } = spFor(game({ U_EMB: embarked('U_EMB', weapons, 1) }));
  assert.equal(pickFiringDeckWeapon(sp, sp.unitWeapons('U_EMB').m0), 'burna_ranged');
});

test('Y4-6 fixed: the pick ranks the Damage string, so a random Damage (D6) sorts after a flat one', () => {
  const weapons = [w('Burna', '', { damage: 'D6', strength: '3' }), w('Shoota', '', { damage: '5', strength: '4' })];
  const state = game({ U_EMB: embarked('U_EMB', weapons, 1) });
  const ctx = withGodotDefectsFixed(createContext({ registry: new PhaseRegistry([]), data: nodeEngineData() }), 'Y4-6');
  const sp = shootingFor(ctx, state, new Tx(state));
  assert.equal(pickFiringDeckWeapon(sp, sp.unitWeapons('U_EMB').m0), 'shoota_ranged');
});

test('_fd_numeric_rank: plain integers by value, anything else 1 << 20', () => {
  assert.equal(fdNumericRank('3'), 3);
  assert.equal(fdNumericRank('-1'), -1);
  assert.equal(fdNumericRank('D6'), 1 << 20);
  assert.equal(fdNumericRank('2D6'), 1 << 20);
  assert.equal(fdNumericRank(''), 1 << 20);
});

// ── _apply_firing_deck_loan / _clear_firing_deck_loan ────────────────────

test('loan: marks each contributing unit as shot once and loans the guns as hull bearers', () => {
  const state = game({ U_A: embarked('U_A', [w('Shoota', '')]), U_B: embarked('U_B', [w('Shoota', '')]) }, 4);
  const { sp, tx } = spFor(state);
  const loans = computeFiringDeckPlan(sp, 'U_T', ['U_A', 'U_B']).loans;
  const changes = applyFiringDeckLoan(sp, 'U_T', loans);
  assert.deepEqual(changes.map((c) => c.path), ['units.U_A.flags.has_shot', 'units.U_B.flags.has_shot', 'units.U_T.flags.firing_deck_weapons']);
  assert.equal(state.units.U_A.flags.has_shot, true);
  assert.equal(state.units.U_B.flags.has_shot, true);
  assert.deepEqual(state.units.U_T.flags.firing_deck_weapons, loans);
  assert.equal(tx.batches.at(-1)?.source, 'mid_action', 'applied out of band (apply_state_changes)');
  // RulesEngine.get_unit_weapons now offers the loans as the transport's own weapons.
  assert.deepEqual(sp.unitWeapons('U_T'), {
    t0: ['big_shoota_ranged'],
    't0@fd0': ['shoota_ranged'],
    't0@fd1': ['shoota_ranged'],
    't0@fd2': ['shoota_ranged'],
    't0@fd3': ['shoota_ranged'],
  });
  clearFiringDeckLoan(sp, 'U_T');
  assert.equal('firing_deck_weapons' in state.units.U_T.flags, false);
  assert.deepEqual(sp.unitWeapons('U_T'), { t0: ['big_shoota_ranged'] });
  const n = tx.batches.length;
  clearFiringDeckLoan(sp, 'U_T');
  clearFiringDeckLoan(sp, 'U_NOPE');
  assert.equal(tx.batches.length, n, 'nothing to clear writes nothing');
});

test('an empty loan still writes the (empty) flag, like Godot', () => {
  const state = game({ U_EMB: embarked('U_EMB', [w('Shoota', '')]) });
  const { sp } = spFor(state);
  assert.deepEqual(applyFiringDeckLoan(sp, 'U_T', []), [{ op: 'set', path: 'units.U_T.flags.firing_deck_weapons', value: [] }]);
  assert.deepEqual(state.units.U_T.flags.firing_deck_weapons, []);
});

// ── FIRING_DECK_SELECT (the dialog's confirm) ─────────────────────────────

test('FIRING_DECK_SELECT validation: active shooter, at least one, one per model, capacity, offered rows only', () => {
  const state = game({ U_EMB: embarked('U_EMB', [w('Shoota', ''), w('Rokkit', 'one shot'), w('Slugga', 'pistol')], 3) }, 2);
  const { sp } = spFor(state);
  const act = (sel: Obj[]) => ({ type: 'FIRING_DECK_SELECT', actor_unit_id: 'U_T', payload: { selected_weapons: sel } });
  const s = (mid: string, wid: string) => ({ unit_id: 'U_EMB', model_id: mid, weapon_id: wid });
  const err = (sel: Obj[]): string => (validateFiringDeckSelect(sp, act(sel)).errors ?? [])[0] ?? '';

  assert.deepEqual(validateFiringDeckSelect(sp, act([s('m0', 'shoota_ranged')])).errors, ['Unit is not the active shooter']);
  sp.L.active_shooter_id = 'U_T';
  assert.equal(validateFiringDeckSelect(sp, act([])).valid, false);
  assert.equal(validateFiringDeckSelect(sp, act([s('m0', 'shoota_ranged')])).valid, true);
  assert.equal(validateFiringDeckSelect(sp, act([s('m0', 'shoota_ranged'), s('m1', 'slugga_ranged')])).valid, true);
  assert.match(err([s('m0', 'shoota_ranged'), s('m0', 'slugga_ranged')]), /only ONE weapon/);
  assert.match(err([s('m0', 'shoota_ranged'), s('m1', 'shoota_ranged'), s('m2', 'shoota_ranged')]), /capacity/);
  assert.match(err([s('m0', 'rokkit_ranged')]), /cannot fire through the firing deck/, '[ONE SHOT] is not selectable');
  assert.equal(validateFiringDeckSelect(sp, { type: 'FIRING_DECK_SELECT', payload: {} }).valid, false);
});

test('FIRING_DECK_SELECT process: records the choice, loans the guns, resumes targeting', () => {
  const state = game({ U_EMB: embarked('U_EMB', [w('Shoota', ''), w('Slugga', 'pistol')]) });
  const { sp, tx } = spFor(state);
  sp.L.active_shooter_id = 'U_T';
  const selected = [
    { unit_id: 'U_EMB', model_id: 'm0', weapon_id: 'shoota_ranged', model_idx: 0, weapon_name: 'Shoota' },
    { unit_id: 'U_EMB', model_id: 'm1', weapon_id: 'slugga_ranged', model_idx: 1, weapon_name: 'Slugga' },
  ];
  const r = firingDeckModelsSelected(sp, 'U_T', selected);
  assert.equal(r.success, true);
  assert.deepEqual(r.changes, [], 'the loan was applied out of band');
  assert.deepEqual(sp.L.resolution_state.firing_deck_weapons, { U_T: selected });
  assert.deepEqual(state.units.U_T.flags.firing_deck_weapons, [
    { unit_id: 'U_EMB', model_id: 'm0', weapon_id: 'shoota_ranged' },
    { unit_id: 'U_EMB', model_id: 'm1', weapon_id: 'slugga_ranged' },
  ]);
  assert.equal(state.units.U_EMB.flags.has_shot, true);
  const signals = tx.events.filter((e: Obj) => e.type === 'phase_signal').map((e: Obj) => e.name);
  assert.deepEqual(signals, ['unit_selected_for_shooting', 'targets_available']);
});
