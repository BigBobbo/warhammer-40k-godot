// Ported asserts of the four Godot tests named by checklist item 2.2:
//   40k/tests/test_iss048_shooting_types_11e.gd        (11e shooting types; 10e asserts dropped, §10.1)
//   40k/tests/test_indirect_fire_band_11e.gd            (spotter / fail band; the live-resolve and 10e
//                                                        asserts belong to the attack pipeline, item 2.6)
//   40k/tests/test_los_overlay_targeting_agreement.gd   (unit sight line vs target list)
//   40k/tests/test_charge_target_ineligibility_reason.gd
// Boards are the Godot tests' own (px positions, 40 px = 1").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { targetingDeps } from './support/targeting-deps.ts';
import * as T from '../src/rules/targeting.ts';
import { unitSightLine, hasLosToTargetUnit } from '../src/rules/visibility.ts';
import { indirectHitFailBand11e } from '../src/rules/thresholds.ts';
import { availableShootingTypes, getShootingType } from '../src/rules/shootingtypes/index.ts';
import { collectHitContext11e } from '../src/rules/modifier-stack.ts';
import { fromWeapon } from '../src/weapons/index.ts';
import { unitHas } from '../src/rules/unit-abilities.ts';
import { chargeTargetIneligibilityReason, chargeTargetsWithin12 } from '../src/rules/charge-targets.ts';

type Obj = { [k: string]: any };

// ── test_iss048_shooting_types_11e ──────────────────────────────────────

const w = (name: string, special: string): Obj => ({ name, type: 'Ranged', range: '24', attacks: '2', ballistic_skill: '3', strength: '4', ap: '0', damage: '1', special_rules: special });
const model = (id: string, x: number, y: number): Obj => ({ id, alive: true, wounds: 2, current_wounds: 2, base_mm: 32, base_type: 'circular', position: { x, y } });

function iss048Board(squadFlags: Obj = {}, tankPos: Obj = { x: 400, y: 1400 }): Obj {
  return {
    units: {
      U_SQUAD: { id: 'U_SQUAD', owner: 1, flags: squadFlags, meta: { name: 'Squad', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3, wounds: 2 }, weapons: [w('Boltgun', ''), w('Hand Pistol', 'pistol'), w('Assault Rifle', 'assault'), w('Frag Launcher', 'blast'), w('Mortar', 'indirect fire')] }, models: [model('m0', 400, 400)] },
      U_TANK: { id: 'U_TANK', owner: 1, flags: {}, meta: { name: 'Tank', keywords: ['VEHICLE'], stats: { toughness: 9, save: 3, wounds: 12 }, weapons: [w('Battle Cannon', ''), w('Hull Stubber', 'close quarters'), w('Demolisher', 'blast')] }, models: [{ id: 't0', alive: true, wounds: 12, current_wounds: 12, base_mm: 100, base_type: 'circular', position: tankPos }] },
      U_FOE: { id: 'U_FOE', owner: 2, flags: {}, meta: { name: 'Foe', keywords: ['INFANTRY'], stats: { toughness: 4, save: 5, wounds: 1 } }, models: [model('f0', 470, 400)] },
      U_FOE_TANK: { id: 'U_FOE_TANK', owner: 2, flags: {}, meta: { name: 'Foe Tank', keywords: ['VEHICLE'], stats: { toughness: 9, save: 3, wounds: 12 } }, models: [{ id: 'ft0', alive: true, wounds: 12, current_wounds: 12, base_mm: 100, base_type: 'circular', position: { x: 1400, y: 400 } }] },
      U_FOE_FAR: { id: 'U_FOE_FAR', owner: 2, flags: {}, meta: { name: 'Far Foe', keywords: ['INFANTRY'], stats: { toughness: 4, save: 5, wounds: 1 } }, models: [model('ff0', 400, 2000)] },
    },
    terrain_features: [{ id: 'dummy_low', height_category: 'low', polygon: [], walls: [] }],
    meta: {},
  };
}

function engTankBoard(): Obj {
  const b = iss048Board();
  b.units.U_FOE.models[0].position = { x: 400, y: 2400 };
  b.units.U_TANK.models[0].position = { x: 1290, y: 400 };
  return b;
}

test('test_iss048_shooting_types_11e (11e asserts)', () => {
  const d = targetingDeps();
  const prof = (name: string, b: Obj): Obj => d.getWeaponProfile(name, b);
  assert.deepEqual(availableShootingTypes('U_SQUAD', iss048Board(), d), ['close_quarters'], 'engaged squad with [PISTOL]: close-quarters ONLY (10.06; 24.27)');
  assert.deepEqual(availableShootingTypes('U_TANK', iss048Board(), d), ['normal'], 'unengaged tank, no advance: normal');
  let b = iss048Board({ advanced: true });
  b.units.U_FOE.models[0].position = { x: 400, y: 2400 };
  assert.deepEqual(availableShootingTypes('U_SQUAD', b, d), ['assault'], 'unengaged squad that advanced: assault ONLY (10.05)');
  b = iss048Board();
  b.units.U_FOE.models[0].position = { x: 400, y: 2400 };
  assert.deepEqual(availableShootingTypes('U_SQUAD', b, d), ['normal', 'indirect'], 'normal + indirect');
  b = iss048Board();
  b.units.U_TANK.models[0].position = { x: 540, y: 400 };
  assert.deepEqual(availableShootingTypes('U_TANK', b, d), ['close_quarters'], 'engaged VEHICLE: close-quarters (10.06 M/V clause)');
  assert.equal(getShootingType('snap')!.eligible('U_SQUAD', iss048Board(), d).eligible, false, 'snap never freely selectable (15.09)');

  const board = iss048Board();
  const assault = getShootingType('assault')!;
  assert.ok(assault.weaponAllowed(prof('Assault Rifle', board), board.units.U_SQUAD, board, d).allowed);
  assert.ok(!assault.weaponAllowed(prof('Boltgun', board), board.units.U_SQUAD, board, d).allowed);
  const cq = getShootingType('close_quarters')!;
  assert.ok(cq.weaponAllowed(prof('Hand Pistol', board), board.units.U_SQUAD, board, d).allowed, '[PISTOL] counts as [CLOSE-QUARTERS]');
  assert.ok(!cq.weaponAllowed(prof('Boltgun', board), board.units.U_SQUAD, board, d).allowed);
  assert.ok(cq.targetAllowed('U_SQUAD', 'U_FOE', prof('Hand Pistol', board), board, d).allowed);
  assert.ok(!cq.targetAllowed('U_SQUAD', 'U_FOE_FAR', prof('Hand Pistol', board), board, d).allowed);
  const bt = iss048Board({}, { x: 540, y: 400 });
  assert.ok(!cq.targetAllowed('U_TANK', 'U_FOE', prof('Demolisher', bt), bt, d).allowed, 'FAQ: engaged M/V cannot [BLAST] its engaged unit');
  const normal = getShootingType('normal')!;
  const eb = engTankBoard();
  assert.ok(!normal.targetAllowed('U_SQUAD', 'U_FOE_TANK', prof('Frag Launcher', eb), eb, d).allowed, 'FAQ: [BLAST] vs engaged M/V (24.04 over 17.03)');
  assert.ok(!normal.targetAllowed('U_TANK', 'U_FOE', prof('Battle Cannon', board), board, d).allowed, '17.03 baseline');
  assert.ok(normal.targetAllowed('U_SQUAD', 'U_FOE_TANK', prof('Boltgun', eb), eb, d).allowed, '17.03: engaged enemy M/V IS targetable');

  assert.equal(cq.hitConsequences(prof('Battle Cannon', bt), 'U_TANK', 'U_FOE', bt, d).hit_roll_delta, -1);
  assert.equal(cq.hitConsequences(prof('Hull Stubber', bt), 'U_TANK', 'U_FOE', bt, d).hit_roll_delta, 0);
  const ind = getShootingType('indirect')!;
  let ic = ind.hitConsequences(prof('Mortar', board), 'U_SQUAD', 'U_FOE_FAR', board, d);
  assert.ok(ic.grants_target_cover && ic.no_hit_rerolls && ic.fail_band === 5, JSON.stringify(ic));
  const bs = iss048Board({ remained_stationary: true });
  ic = ind.hitConsequences(prof('Mortar', bs), 'U_SQUAD', 'U_FOE_FAR', bs, d);
  assert.equal(ic.fail_band, 3, 'stationary + friendly spotter -> 1-3 fails');
  const snap = getShootingType('snap')!;
  const sc = snap.hitConsequences(prof('Boltgun', board), 'U_SQUAD', 'U_FOE_FAR', board, d);
  assert.ok(sc.snap_only_6s && sc.no_hit_rerolls);
  assert.ok(!snap.targetAllowed('U_SQUAD', 'U_FOE_FAR', prof('Boltgun', board), board, d).allowed, 'beyond 24"');
  const sb = iss048Board();
  sb.units.U_FOE.models[0].position = { x: 400, y: 1200 };
  assert.ok(snap.targetAllowed('U_SQUAD', 'U_FOE', prof('Boltgun', sb), sb, d).allowed, 'visible unengaged within 24"');

  // ModifierStack integration with the real EngagementDeps.
  const hd = { fromWeapon: (p: Obj) => fromWeapon(p), unitHas, terrain: { unitHasCover11e: () => false, plungingFireApplies: () => false }, engagement: d };
  const mb = iss048Board({}, { x: 540, y: 400 });
  let st = collectHitContext11e(mb.units.U_TANK, mb.units.U_FOE_FAR, prof('Battle Cannon', mb), mb, hd);
  assert.ok(st.net('hit_roll') === -1 && st.sources('hit_roll').includes('close_quarters_monster_vehicle'), st.describe());
  st = collectHitContext11e(mb.units.U_TANK, mb.units.U_FOE, prof('Hull Stubber', mb), mb, hd);
  assert.equal(st.net('hit_roll'), 0, st.describe());
  st = collectHitContext11e(eb.units.U_SQUAD, eb.units.U_FOE_TANK, prof('Boltgun', eb), eb, hd);
  assert.ok(st.net('hit_roll') === -1 && st.sources('hit_roll').includes('engaged_monster_vehicle_target'), st.describe());
});

// ── test_indirect_fire_band_11e (band selection) ────────────────────────

function bandBoard(mortarFlags: Obj = {}, spotterPos: Obj = { x: 700, y: 1400 }): Obj {
  const fm = (id: string, x: number): Obj => ({ id, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x, y: 1400 } });
  return {
    units: {
      U_MORTAR: { id: 'U_MORTAR', owner: 1, flags: mortarFlags, meta: { name: 'Mortar Team', keywords: ['INFANTRY'], stats: { toughness: 4, save: 4, wounds: 2 }, weapons: [{ name: 'Mortar', type: 'Ranged', range: '48', attacks: '6', ballistic_skill: '4', strength: '4', ap: '0', damage: '1', special_rules: 'indirect fire' }] }, models: [{ id: 'm0', alive: true, wounds: 2, current_wounds: 2, base_mm: 32, base_type: 'circular', position: { x: 400, y: 400 } }] },
      U_SPOT: { id: 'U_SPOT', owner: 1, flags: {}, meta: { name: 'Spotter', keywords: ['INFANTRY'], stats: { toughness: 4, save: 4, wounds: 1 } }, models: [{ id: 's0', alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: spotterPos }] },
      U_FOE: { id: 'U_FOE', owner: 2, flags: {}, meta: { name: 'Foe', keywords: ['INFANTRY'], stats: { toughness: 4, save: 5, wounds: 1 } }, models: [fm('f0', 400), fm('f1', 440), fm('f2', 360)] },
    },
    terrain_features: [{ id: 'wall', type: 'ruins', height_category: 'tall', polygon: [{ x: 200, y: 690 }, { x: 600, y: 690 }, { x: 600, y: 710 }, { x: 200, y: 710 }] }],
    meta: {},
  };
}

test('test_indirect_fire_band_11e (geometry + band selection)', () => {
  const d = targetingDeps();
  const b = bandBoard();
  assert.equal(hasLosToTargetUnit('U_MORTAR', 'U_FOE', b, d), false, 'wall blocks mortar -> foe');
  assert.equal(hasLosToTargetUnit('U_SPOT', 'U_FOE', b, d), true, 'spotter sees the foe');
  assert.equal(indirectHitFailBand11e('U_MORTAR', 'U_FOE', b, d), 5, 'moved: fail band 5');
  assert.equal(indirectHitFailBand11e('U_MORTAR', 'U_FOE', bandBoard({ remained_stationary: true }), d), 3, 'stationary + spotter: band 3');
  assert.equal(indirectHitFailBand11e('U_MORTAR', 'U_FOE', bandBoard({ remained_stationary: true }, { x: 400, y: 400 }), d), 5, 'no spotter LoS: band 5');
});

// ── test_los_overlay_targeting_agreement ────────────────────────────────

const lm = (id: string, x: number, y: number): Obj => ({ id, alive: true, base_mm: 32, base_type: 'circular', position: { x, y } });
const shooter = (models: Obj[]): Obj => ({ owner: 1, flags: {}, models, meta: { name: 'Custodian Guard', display_name: 'Custodian Guard', keywords: ['INFANTRY'], stats: {}, weapons: [{ id: 'spear_bolt', name: 'Guardian spear', type: 'Ranged', range: '24', attacks: '2', ballistic_skill: '2', strength: '4', ap: '-1', damage: '2' }], abilities: [] } });
const orks = (models: Obj[], extra: Obj = {}): Obj => ({ owner: 2, flags: {}, models, meta: { name: 'Stormboyz', display_name: 'Stormboyz', keywords: ['INFANTRY'], stats: { toughness: 5, save: 5 }, weapons: [], abilities: [] }, ...extra });
const rect = (cx: number, cy: number, w: number, h: number): Obj[] => [
  { x: cx - w / 2, y: cy - h / 2 }, { x: cx + w / 2, y: cy - h / 2 }, { x: cx + w / 2, y: cy + h / 2 }, { x: cx - w / 2, y: cy + h / 2 },
];

test('test_los_overlay_targeting_agreement', () => {
  const d = targetingDeps();
  const sm = [lm('s1', 400, 2000), lm('s2', 400, 2045)];
  const nm = [lm('n1', 400, 1400), lm('n2', 400, 1355)];
  const fm = [lm('f1', 400, 720), lm('f2', 400, 675)];
  const board: Obj = { units: { U_CUST: shooter(sm), U_NEAR: orks(nm), U_FAR: orks(fm) }, terrain_features: [] };
  const slNear = unitSightLine('U_CUST', 'U_NEAR', board, d);
  const slFar = unitSightLine('U_CUST', 'U_FAR', board, d);
  assert.ok(slNear.has_los);
  assert.ok(slFar.has_los, 'range is not its business');
  assert.ok(!('block_at' in slFar));
  assert.deepEqual([slNear.from, slNear.to], [{ x: 400, y: 2000 }, { x: 400, y: 1400 }]);
  const elig = T.getEligibleTargets('U_CUST', board, d);
  assert.ok('U_NEAR' in elig);
  assert.ok(!('U_FAR' in elig));
  const whyFar = T.explainTargetIneligibility('U_CUST', 'U_FAR', board, d);
  assert.equal(whyFar.code, 'out_of_range');
  assert.ok(whyFar.reason.includes('out of range'), whyFar.reason);
  assert.equal(T.explainTargetIneligibility('U_CUST', 'U_NEAR', board, d).code, '');
  assert.equal(T.getTargetIneligibilityReason('U_CUST', 'U_FAR', board, d), whyFar.reason);

  const wallTerrain = [{ id: 'wall', type: 'ruins', piece_class: 'feature', category: 'dense', height_category: 'tall', polygon: rect(400, 1700, 900, 60) }];
  const walled: Obj = { units: { U_CUST: shooter(sm), U_NEAR: orks(nm) }, terrain_features: wallTerrain };
  const slW = unitSightLine('U_CUST', 'U_NEAR', walled, d);
  assert.ok(!slW.has_los, 'wall kills the sight line');
  assert.ok(slW.block_at !== undefined, JSON.stringify(slW));
  assert.ok(slW.block_at!.y < slW.from.y && slW.block_at!.y > slW.to.y, JSON.stringify(slW.block_at));
  assert.deepEqual([slW.from, slW.to], [{ x: 400, y: 2000 }, { x: 400, y: 1400 }]);
  assert.equal(T.explainTargetIneligibility('U_CUST', 'U_NEAR', walled, d).code, 'no_los');
  assert.equal(hasLosToTargetUnit('U_CUST', 'U_NEAR', walled, d), slW.has_los);

  const embarked: Obj = { units: { U_CUST: shooter(sm), U_NEAR: orks(nm, { embarked_in: 'U_TRUKK' }) }, terrain_features: [] };
  assert.ok(!('U_NEAR' in T.getEligibleTargets('U_CUST', embarked, d)));
  assert.equal(T.explainTargetIneligibility('U_CUST', 'U_NEAR', embarked, d).code, 'embarked');

  const lone: Obj = { units: { U_CUST: shooter(sm), U_NEAR: orks([lm('l1', 400, 1640)], { attachment_data: { attached_characters: [] } }) }, terrain_features: [] };
  lone.units.U_NEAR.meta.abilities = [{ name: 'Lone Operative 6"' }];
  assert.ok(!('U_NEAR' in T.getEligibleTargets('U_CUST', lone, d)));
  const whyLone = T.explainTargetIneligibility('U_CUST', 'U_NEAR', lone, d);
  assert.equal(whyLone.code, 'lone_operative');
  assert.ok(whyLone.reason.includes('6"'), whyLone.reason);

  assert.equal(T.maxRangedWeaponRangeInches('U_CUST', board, d), 24.0);
  assert.ok(T.unitWithinWeaponReach('U_CUST', 'U_NEAR', board, d));
  assert.ok(!T.unitWithinWeaponReach('U_CUST', 'U_FAR', board, d));
  for (const uid of Object.keys(T.getEligibleTargets('U_CUST', board, d))) assert.ok(T.unitWithinWeaponReach('U_CUST', uid, board, d));
  const melee: Obj = { units: { U_MELEE: { owner: 1, flags: {}, models: sm, meta: { name: 'Kustodian Blades', display_name: 'Kustodian Blades', keywords: ['INFANTRY'], stats: {}, weapons: [], abilities: [] } }, U_FAR: orks(fm) }, terrain_features: [] };
  assert.equal(T.maxRangedWeaponRangeInches('U_MELEE', melee, d), 0.0);
  assert.ok(T.unitWithinWeaponReach('U_MELEE', 'U_FAR', melee, d));

  for (const b of [board, walled, embarked, lone]) {
    const e = T.getEligibleTargets('U_CUST', b, d);
    for (const uid of Object.keys(b.units)) {
      if (uid === 'U_CUST') continue;
      assert.equal(uid in e, T.explainTargetIneligibility('U_CUST', uid, b, d).code === '', `disagreement on ${uid}`);
    }
  }
});

// ── test_charge_target_ineligibility_reason ─────────────────────────────

function chargeUnit(id: string, owner: number, keywords: string[], positions: Array<[number, number] | null>, alive = true): Obj {
  return {
    id, squad_id: id, owner, flags: {}, meta: { name: id, keywords }, embarked_in: null,
    models: positions.map((p, i) => ({ id: `m${i + 1}`, alive, current_wounds: 2, wounds: 2, base_mm: 32, base_type: 'circular', position: p === null ? null : { x: p[0], y: p[1] } })),
  };
}

function chargeBoard(): Obj {
  return {
    units: {
      U_CHG: chargeUnit('U_CHG', 2, ['INFANTRY'], [[0, 0]]),
      U_CHG_FLY: chargeUnit('U_CHG_FLY', 2, ['INFANTRY', 'FLY'], [[0, 0]]),
      U_NEAR: chargeUnit('U_NEAR', 1, ['INFANTRY'], [[400, 0]]),
      U_FAR: chargeUnit('U_FAR', 1, ['INFANTRY'], [[1200, 0]]),
      U_PLANE: chargeUnit('U_PLANE', 1, ['AIRCRAFT'], [[300, 0]]),
      U_DEAD: chargeUnit('U_DEAD', 1, ['INFANTRY'], [[200, 0]], false),
      U_FRIEND: chargeUnit('U_FRIEND', 2, ['INFANTRY'], [[200, 0]]),
    },
  };
}

test('test_charge_target_ineligibility_reason', () => {
  const b = chargeBoard();
  assert.ok('U_NEAR' in chargeTargetsWithin12('U_CHG', b));
  assert.equal(chargeTargetIneligibilityReason('U_CHG', 'U_NEAR', b), '');
  assert.ok(!('U_FAR' in chargeTargetsWithin12('U_CHG', b)));
  const far = chargeTargetIneligibilityReason('U_CHG', 'U_FAR', b);
  assert.ok(far.includes('within 12') && far.includes('U_FAR') && far.includes('28.7'), far);
  const plane = chargeTargetIneligibilityReason('U_CHG', 'U_PLANE', b);
  assert.ok(plane.includes('AIRCRAFT') && plane.includes('FLY'), plane);
  assert.ok(!('U_PLANE' in chargeTargetsWithin12('U_CHG', b)));
  assert.equal(chargeTargetIneligibilityReason('U_CHG_FLY', 'U_PLANE', b), '');
  assert.ok('U_PLANE' in chargeTargetsWithin12('U_CHG_FLY', b));
  assert.ok(chargeTargetIneligibilityReason('U_CHG', 'U_FRIEND', b).includes('friendly'));
  assert.ok(chargeTargetIneligibilityReason('U_CHG', 'U_DEAD', b).includes('destroyed'));
  assert.notEqual(chargeTargetIneligibilityReason('U_CHG', 'U_NOPE', b), '');
  assert.notEqual(chargeTargetIneligibilityReason('U_NOPE', 'U_NEAR', b), '');
  for (const c of ['U_CHG', 'U_CHG_FLY']) {
    const e = chargeTargetsWithin12(c, b);
    for (const t of Object.keys(b.units)) {
      if (t === c) continue;
      assert.equal(t in e, chargeTargetIneligibilityReason(c, t, b) === '', `${c} -> ${t}`);
    }
  }
});
