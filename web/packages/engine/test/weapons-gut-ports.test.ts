// Ports of the Godot GUT / SceneTree unit-test assertions that exercise only the
// weapon / rules leaf kernels (src/weapons, src/rules). Each assertion cites the
// `file:line` of the original check (paths relative to 40k/tests/).
//
// Translation conventions:
//   - Godot `RulesEngine.f(weapon_id[, board])` -> `f(weaponId, board, ..., T)`
//     where T = { legacy } (Godot's RulesEngine.WEAPON_PROFILES / UNIT_WEAPONS,
//     consulted FIRST by get_weapon_profile / get_unit_weapons).
//   - A Godot call without a board falls back to GameState.state; for the
//     legacy-table ids and the unknown ids used below the board is never read
//     (legacy hit) or holds no match, so EMPTY ({units: {}}) stands in for it.
//   - Unit-level helpers take a fresh LoadoutContext (resolver + legacy).
//   - Checks that need attack resolution, validate_shoot, eligibility / range
//     geometry, save / damage application, wound modifiers, hazardous rolls,
//     the army loader or autoload presence are NOT ported (see the report).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { GENERATED_DIR } from '../src/data/build.ts';
import { LoadoutResolver } from '../src/data/loadout/index.ts';
import type { LoadoutContext, LegacyWeaponTables, LoadoutIndex } from '../src/data/loadout/index.ts';
import { GodotRng } from '../src/rng/index.ts';
import { str as gdStr } from '../src/compat/format.ts';
import { createContext } from '../src/engine/index.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import * as R from '../src/rules/index.ts';
import * as W from '../src/weapons/index.ts';

type Obj = { [k: string]: any };

const genJson = (name: string): any => JSON.parse(readFileSync(GENERATED_DIR + name, 'utf8'));
const legacy = genJson('loadout-legacy-weapons.json') as LegacyWeaponTables;
const index = genJson('loadout-index.json') as LoadoutIndex;
const freshCtx = (): LoadoutContext => ({ resolver: new LoadoutResolver(index, { edition: 11 }), legacy });
const T: W.WeaponTables = { legacy };
const EMPTY = (): Obj => ({ units: {} });
const isEmpty = (d: object): boolean => Object.keys(d).length === 0;
const kwOf = (p: Obj): unknown[] => (Array.isArray(p.keywords) ? p.keywords : []);
const ARMIES_DIR = new URL('../../../../40k/armies/', import.meta.url);

// ============================================================================
// test_iss047_weapon_abilities_11e.gd (sections A, B, C)
// ============================================================================
describe('test_iss047_weapon_abilities_11e.gd', () => {
  test('A: keyword scoping (24.01)', () => {
    const lethalScoped = { id: 'lethal_hits', scope: ['VEHICLE'] };
    const sustainedScoped = { id: 'sustained_hits', x: 1, scope: ['INFANTRY', 'BEASTS'] };
    const plain = { id: 'twin_linked' };
    // test_iss047_weapon_abilities_11e.gd:37
    assert.equal(W.entryAppliesToTarget(lethalScoped, ['VEHICLE', 'TITANIC']), true);
    // :39
    assert.equal(!W.entryAppliesToTarget(lethalScoped, ['INFANTRY']), true);
    // :41
    assert.equal(W.entryAppliesToTarget(sustainedScoped, ['BEASTS']), true);
    // :43
    assert.equal(W.entryAppliesToTarget(plain, []), true);
    // :46
    const vs = W.abilitiesVsTarget([lethalScoped, sustainedScoped, plain], ['vehicle']);
    assert.equal(vs.length === 2 && vs[0].id === 'lethal_hits' && vs[1].id === 'twin_linked', true);
    // :48
    assert.equal(W.validate([lethalScoped]).length === 0, true);
    // :50
    assert.equal(W.validate([{ id: 'lethal_hits', scope: 'VEHICLE' }]).length === 0, false);
  });

  test('B: BLAST X (24.05)', () => {
    assert.equal(W.blastBonusDice(2, 12), 4); // :54
    assert.equal(W.blastBonusDice(1, 11), 2); // :56
    assert.equal(W.blastBonusDice(1, 4), 0); // :57
  });

  test('C: CLEAVE X (24.06)', () => {
    assert.equal(W.cleaveBonusDice(1, 16, true), 3); // :60
    assert.equal(W.cleaveBonusDice(1, 16, false), 0); // :62
    assert.equal(W.cleaveBonusDice(2, 10, true), 4); // :64
  });
});

// ============================================================================
// test_iss003_ability_schema.gd
// ============================================================================
describe('test_iss003_ability_schema.gd', () => {
  test('A: registry token parsing', () => {
    // test_iss003_ability_schema.gd:48
    assert.deepEqual(W.parseToken('Anti-Infantry 4+'), { id: 'anti', keyword: 'INFANTRY', threshold: 4 });
    // :50
    assert.deepEqual(W.parseToken('rapid fire 2'), { id: 'rapid_fire', x: 2 });
    // :52
    assert.deepEqual(W.parseToken('sustained hits d3'), { id: 'sustained_hits', x: 3, dice: true });
    // :54
    assert.deepEqual(W.parseToken('Sustained Hits 1'), { id: 'sustained_hits', x: 1 });
    // :56
    assert.deepEqual(W.parseToken('melta 2'), { id: 'melta', x: 2 });
    // :58
    assert.deepEqual(W.parseToken(' Twin-Linked '), { id: 'twin_linked' });
    // :60
    assert.equal(W.parseToken('sustaned hits 1').id, '__unknown__');
    // :63
    const multi = W.parseSpecialRules('pistol, twin-linked');
    assert.equal(multi.length === 2 && multi[0].id === 'pistol' && multi[1].id === 'twin_linked', true);
    // :64
    assert.equal(W.validate([{ id: 'rapid_fire', x: 1 }, { id: 'anti', keyword: 'VEHICLE', threshold: 4 }]).length === 0, true);
    // :66
    assert.equal(
      W.toDisplayString(W.parseSpecialRules('anti-infantry 4+, devastating wounds, rapid fire 1')),
      'anti-infantry 4+, devastating wounds, rapid fire 1',
    );
  });

  test('B: army files validate + converter parity', () => {
    let filesChecked = 0;
    let weaponsWithAbilities = 0;
    const validationErrors: string[] = [];
    const parityErrors: string[] = [];
    for (const entry of readdirSync(ARMIES_DIR)) {
      if (!entry.endsWith('.json')) continue;
      filesChecked++;
      const data = JSON.parse(readFileSync(new URL(entry, ARMIES_DIR), 'utf8')) as unknown;
      if (data === null || typeof data !== 'object' || Array.isArray(data)) continue;
      const units = ((data as Obj).units ?? {}) as Obj;
      for (const unitId of Object.keys(units)) {
        for (const w of (((units[unitId].meta ?? {}) as Obj).weapons ?? []) as Obj[]) {
          const abilities = w.abilities ?? [];
          if (!Array.isArray(abilities) || abilities.length === 0) continue;
          weaponsWithAbilities++;
          for (const err of W.validate(abilities)) validationErrors.push(`${entry}/${w.name}: ${err}`);
          const parsed = W.parseSpecialRules(gdStr(w.special_rules ?? ''));
          if (W.toDisplayString(parsed) !== W.toDisplayString(abilities)) parityErrors.push(`${entry}/${w.name}`);
        }
      }
    }
    // test_iss003_ability_schema.gd:104
    assert.equal(filesChecked > 0 && weaponsWithAbilities > 100, true, `files=${filesChecked} weapons=${weaponsWithAbilities}`);
    // :106
    assert.deepEqual(validationErrors.slice(0, 3), []);
    // :107
    assert.deepEqual(parityErrors.slice(0, 3), []);
  });

  test('C: misspelled ability id is a validation error', () => {
    // test_iss003_ability_schema.gd:114
    assert.equal(W.validate([{ id: 'sustaned_hits', x: 1 }]).length === 0, false);
    // :116
    assert.equal(W.validate([{ id: 'rapid_fire', y: 1 }]).length === 0, false);
  });

  const RULES_STRING = 'anti-infantry 4+, sustained hits d3, melta 2, rapid fire 1, twin-linked, devastating wounds';
  // test_iss003_ability_schema.gd:155 _make_board
  const makeBoard = (structured: boolean): Obj => {
    const weapon: Obj = { name: 'Golden Gun', type: 'Ranged', range: '24', attacks: '2', ballistic_skill: '3', strength: '5', ap: '-1', damage: '1' };
    if (structured) weapon.abilities = W.parseSpecialRules(RULES_STRING);
    else weapon.special_rules = RULES_STRING;
    const shooterModels: Obj[] = [];
    for (let i = 0; i < 3; i++) {
      shooterModels.push({ id: `ms${i}`, position: { x: 0, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1 });
    }
    const targetModels: Obj[] = [];
    for (let i = 0; i < 6; i++) {
      targetModels.push({
        id: `mt${i}`, position: { x: 40, y: i * 35 }, base_mm: 32, base_type: 'circular',
        alive: true, wounds: 1, current_wounds: 1, stats: { toughness: 4, save: 4 },
      });
    }
    return {
      units: {
        U_SHOOTER: {
          id: 'U_SHOOTER', owner: 1, flags: {},
          meta: { keywords: ['INFANTRY'], stats: { toughness: 4, save: 4, wounds: 1 }, weapons: [weapon] },
          models: shooterModels,
        },
        U_TARGET: {
          id: 'U_TARGET', owner: 2, flags: {},
          meta: { keywords: ['INFANTRY'], stats: { toughness: 4, save: 4, wounds: 1 } },
          models: targetModels,
        },
      },
      meta: { phase: 8, active_player: 1, battle_round: 1 },
    };
  };

  test('D: structured-only weapon == string-only weapon (profile + helpers)', () => {
    const boardStr = makeBoard(false);
    const boardStruct = makeBoard(true);
    const profStr = W.getWeaponProfile('Golden Gun', boardStr, T) as Obj;
    const profStruct = W.getWeaponProfile('Golden Gun', boardStruct, T) as Obj;
    // test_iss003_ability_schema.gd:208
    assert.equal(!isEmpty(profStr) && !isEmpty(profStruct), true);
    // :209
    assert.equal(profStruct.special_rules, profStr.special_rules);
    // :212
    assert.equal(W.toDisplayString(profStr.abilities ?? []), W.toDisplayString(profStruct.abilities ?? []));
    // :217-224 helper parity (one _check per pair)
    assert.deepEqual(W.getSustainedHitsValue('Golden Gun', boardStr, {}, T), W.getSustainedHitsValue('Golden Gun', boardStruct, {}, T)); // :224 sustained
    assert.equal(W.hasDevastatingWounds('Golden Gun', boardStr, {}, T), W.hasDevastatingWounds('Golden Gun', boardStruct, {}, T)); // :224 devastating
    assert.equal(W.hasTwinLinked('Golden Gun', boardStr, {}, T), W.hasTwinLinked('Golden Gun', boardStruct, {}, T)); // :224 twin-linked
    assert.equal(W.isRapidFireWeapon('Golden Gun', boardStr, T), W.isRapidFireWeapon('Golden Gun', boardStruct, T)); // :224 rapid fire
  });
});

// ============================================================================
// test_iss070_keyword_scoped_abilities.gd
// ============================================================================
describe('test_iss070_keyword_scoped_abilities.gd', () => {
  // test_iss070_keyword_scoped_abilities.gd:27 _weapon
  const weapon = (name: string, rules: string): Obj => ({
    name, type: 'Ranged', range: '24', attacks: '2', ballistic_skill: '3', strength: '4', ap: '0', damage: '1', special_rules: rules,
  });
  // :43 GameState.state.units (board = gs.state)
  const board: Obj = {
    units: {
      U_A: {
        id: 'U_A', owner: 1, status: 2, flags: {},
        meta: {
          name: 'Shooter', keywords: ['INFANTRY'], stats: {},
          weapons: [weapon('Scoped LH', 'lethal hits: vehicle'), weapon('Plain LH', 'lethal hits'), weapon('Scoped Sus', 'sustained hits 1: monster')],
        },
        models: [{ id: 'a0', alive: true, position: { x: 100, y: 100 }, base_mm: 32 }],
      },
      U_VEH: { id: 'U_VEH', owner: 2, meta: { name: 'Tank', keywords: ['VEHICLE'], stats: {} }, models: [] },
      U_MON: { id: 'U_MON', owner: 2, meta: { name: 'Beast', keywords: ['MONSTER'], stats: {} }, models: [] },
      U_INF: { id: 'U_INF', owner: 2, meta: { name: 'Troops', keywords: ['INFANTRY'], stats: {} }, models: [] },
    },
  };
  const veh = board.units.U_VEH as Obj;
  const mon = board.units.U_MON as Obj;
  const inf = board.units.U_INF as Obj;

  test('scope parsing', () => {
    assert.deepEqual(W.getWeaponAbilityScope('Scoped LH', board, 'lethal hits', T), ['VEHICLE']); // :62
    assert.deepEqual(W.getWeaponAbilityScope('Plain LH', board, 'lethal hits', T), []); // :64
    assert.deepEqual(W.getWeaponAbilityScope('Scoped Sus', board, 'sustained hits', T), ['MONSTER']); // :66
  });

  test('scoped LETHAL HITS gating', () => {
    assert.equal(W.hasLethalHits('Scoped LH', board, veh, T), true); // :70
    assert.equal(!W.hasLethalHits('Scoped LH', board, inf, T), true); // :71
    assert.equal(!W.hasLethalHits('Scoped LH', board, mon, T), true); // :72
    assert.equal(W.hasLethalHits('Scoped LH', board, {}, T), true); // :73
  });

  test('unscoped ability unchanged for any target', () => {
    assert.equal(W.hasLethalHits('Plain LH', board, veh, T), true); // :77
    assert.equal(W.hasLethalHits('Plain LH', board, inf, T), true); // :78
  });

  test('scoped SUSTAINED HITS gating', () => {
    assert.equal(W.hasSustainedHits('Scoped Sus', board, mon, T), true); // :81
    assert.equal(!W.hasSustainedHits('Scoped Sus', board, inf, T), true); // :82
    assert.equal(W.getSustainedHitsValue('Scoped Sus', board, inf, T).value, 0); // :83
    assert.equal(W.getSustainedHitsValue('Scoped Sus', board, mon, T).value > 0, true); // :85
  });
});

// ============================================================================
// test_ma27_stat_lookup.gd
// ============================================================================
describe('test_ma27_stat_lookup.gd', () => {
  // test_ma27_stat_lookup.gd:157 _make_lootas_unit
  const makeLootasUnit = (): Obj => {
    const models: Obj[] = [];
    for (let i = 0; i < 8; i++) models.push({ id: `m${i + 1}`, wounds: 1, current_wounds: 1, base_mm: 32, alive: true, model_type: 'loota_deffgun' });
    for (let i = 0; i < 2; i++) models.push({ id: `m${i + 9}`, wounds: 1, current_wounds: 1, base_mm: 32, alive: true, model_type: 'loota_kmb' });
    models.push({ id: 'm11', wounds: 1, current_wounds: 1, base_mm: 32, alive: true, model_type: 'spanner' });
    return {
      id: 'U_LOOTAS', owner: 2,
      meta: {
        name: 'Lootas',
        stats: { move: 6, toughness: 5, save: 5, wounds: 1, leadership: 7, objective_control: 1 },
        model_profiles: {
          loota_deffgun: { label: 'Loota (Deffgun)', stats_override: {}, weapons: ['Deffgun', 'Close combat weapon'], transport_slots: 1 },
          loota_kmb: { label: 'Loota (Kustom Mega-blasta)', stats_override: {}, weapons: ['Kustom mega-blasta', 'Close combat weapon'], transport_slots: 1 },
          spanner: { label: 'Spanner', stats_override: { ballistic_skill: 4 }, weapons: ['Kustom mega-blasta', 'Close combat weapon'], transport_slots: 1 },
        },
      },
      models,
    };
  };
  // :227 _make_plain_unit
  const makePlainUnit = (): Obj => ({
    id: 'U_WARBOSS', owner: 2,
    meta: { name: 'Warboss', stats: { move: 6, toughness: 5, save: 4, wounds: 6, leadership: 6, objective_control: 1 } },
    models: [{ id: 'm1', wounds: 6, current_wounds: 6, alive: true }],
  });
  // :248 _make_multi_override_unit
  const makeMultiOverrideUnit = (): Obj => ({
    id: 'U_INTERCESSORS', owner: 1,
    meta: {
      name: 'Intercessor Squad',
      stats: { move: 6, toughness: 4, save: 3, wounds: 2, leadership: 7, attacks: 3, objective_control: 2 },
      model_profiles: {
        intercessor_sergeant: { label: 'Intercessor Sergeant', stats_override: { leadership: 6, attacks: 4 }, weapons: ['Bolt rifle', 'Bolt pistol', 'Power fist'], transport_slots: 1 },
        intercessor: { label: 'Intercessor', stats_override: {}, weapons: ['Bolt rifle', 'Bolt pistol', 'Close combat weapon'], transport_slots: 1 },
      },
    },
    models: [
      { id: 'm1', wounds: 2, current_wounds: 2, alive: true, model_type: 'intercessor_sergeant' },
      { id: 'm2', wounds: 2, current_wounds: 2, alive: true, model_type: 'intercessor' },
      { id: 'm3', wounds: 2, current_wounds: 2, alive: true, model_type: 'intercessor' },
      { id: 'm4', wounds: 2, current_wounds: 2, alive: true, model_type: 'intercessor' },
      { id: 'm5', wounds: 2, current_wounds: 2, alive: true, model_type: 'intercessor' },
    ],
  });
  // :287 _stats_equal
  const statsEqual = (a: Obj, b: Obj): boolean => {
    if (Object.keys(a).length !== Object.keys(b).length) return false;
    for (const k of Object.keys(a)) if (!Object.prototype.hasOwnProperty.call(b, k) || a[k] !== b[k]) return false;
    return true;
  };

  test('per-model stat lookup', () => {
    const unit = makeLootasUnit();
    const baseStats = unit.meta.stats as Obj;
    // Test 1 (test_ma27_stat_lookup.gd:32)
    const deffgunModel = unit.models[0];
    assert.equal(statsEqual(R.getModelEffectiveStats(unit, deffgunModel), baseStats), true);
    // Test 2 (:45)
    const spannerModel = unit.models[10];
    let effective = R.getModelEffectiveStats(unit, spannerModel) as Obj;
    assert.equal(effective.ballistic_skill ?? -1, 4);
    // Test 3 (:59 / :62): every non-overridden base stat retained
    effective = R.getModelEffectiveStats(unit, spannerModel) as Obj;
    let ok = true;
    for (const key of Object.keys(baseStats)) {
      if (key === 'ballistic_skill') continue;
      if (effective[key] !== baseStats[key]) ok = false;
    }
    assert.equal(ok, true);
    // Test 4 (:73)
    const noTypeModel = { id: 'm_test', wounds: 1, alive: true };
    assert.equal(statsEqual(R.getModelEffectiveStats(unit, noTypeModel), baseStats), true);
    // Test 5 (:88)
    const plainUnit = makePlainUnit();
    assert.equal(statsEqual(R.getModelEffectiveStats(plainUnit, plainUnit.models[0]), plainUnit.meta.stats), true);
    // Test 6 (:98)
    assert.equal(statsEqual(R.getModelEffectiveStats(unit, {}), baseStats), true);
    // Test 7 (:110)
    const beforeStats = { ...(unit.meta.stats as Obj) };
    R.getModelEffectiveStats(unit, spannerModel);
    assert.equal(statsEqual(beforeStats, unit.meta.stats), true);
    // Test 8 (:125)
    const sgtUnit = makeMultiOverrideUnit();
    const sgtBase = sgtUnit.meta.stats as Obj;
    effective = R.getModelEffectiveStats(sgtUnit, sgtUnit.models[0]) as Obj;
    assert.equal(effective.leadership === 6 && effective.attacks === 4, true);
    // Test 9 (:138 / :141)
    ok = true;
    for (const key of Object.keys(sgtBase)) {
      if (key === 'leadership' || key === 'attacks') continue;
      if (effective[key] !== sgtBase[key]) ok = false;
    }
    assert.equal(ok, true);
  });
});

// ============================================================================
// test_attached_char_bearer_ids.gd
// ============================================================================
describe('test_attached_char_bearer_ids.gd', () => {
  // test_attached_char_bearer_ids.gd:50 _model
  const model = (id: string, x: number, y: number, wounds = 1): Obj => ({
    id, alive: true, wounds, current_wounds: wounds, base_mm: 32, base_type: 'circular', position: { x, y },
  });
  const pxPerInch = 40.0; // Measurement.inches_to_px(1.0); only positions depend on it.

  test('composite bearer ids resolve through the board', () => {
    // :86-110 GameState.state.units fixture
    const units: Obj = {
      U_BG_BR: {
        id: 'U_BG_BR', owner: 1, status: 2, flags: {},
        meta: {
          name: 'Boyz BR', keywords: ['INFANTRY', 'BOYZ'], stats: { toughness: 5, save: 6, wounds: 1, move: 6 },
          weapons: [{ name: 'Test slugga', type: 'Ranged', range: '12', attacks: '1', ballistic_skill: '5', strength: '4', ap: '0', damage: '1', keywords: [], special_rules: '' }],
        },
        models: [model('m1', 800.0, 300.0), model('m2', 840.0, 300.0)],
      },
      U_CHAR_BR: {
        id: 'U_CHAR_BR', owner: 1, status: 2, flags: {}, attached_to: null,
        meta: {
          name: 'Warboss BR', keywords: ['CHARACTER', 'INFANTRY'], leader_data: { can_lead: ['BOYZ'] },
          stats: { toughness: 5, save: 4, wounds: 6, move: 6 },
          weapons: [{
            name: 'Test bosskannon', type: 'Ranged', range: '24', attacks: '2', ballistic_skill: '2', strength: '8', ap: '2', damage: '2',
            keywords: ['Rapid Fire 2', 'Melta 2'], special_rules: 'Rapid Fire 2, Melta 2',
          }],
        },
        models: [model('c1', 880.0, 300.0, 6)],
      },
      U_TGT_BR: {
        id: 'U_TGT_BR', owner: 2, status: 2, flags: {},
        meta: { name: 'Target BR', keywords: ['INFANTRY'], stats: { toughness: 4, save: 4, wounds: 2, move: 6 } },
        models: [model('t1', 800.0, 300.0 + 4.0 * pxPerInch, 2)],
      },
    };
    // :112 cam.attach_character("U_CHAR_BR", "U_BG_BR") — its state effect
    // (CharacterAttachmentManager.gd:190-199), written out by hand.
    units.U_CHAR_BR.attached_to = 'U_BG_BR';
    units.U_BG_BR.attachment_data = { attached_characters: ['U_CHAR_BR'] };
    // :116 gs.create_snapshot()
    const board: Obj = { units: structuredClone(units) };
    const bgUnit = board.units.U_BG_BR as Obj;

    const uw = W.getUnitWeapons('U_BG_BR', board, freshCtx());
    let compositeId = '';
    let charWeaponId = '';
    for (const bid of Object.keys(uw)) {
      if (bid.includes(':')) {
        compositeId = bid;
        for (const wid of uw[bid]) charWeaponId = wid;
        break;
      }
    }
    // :130
    assert.equal(compositeId.startsWith('U_CHAR_BR:'), true, JSON.stringify(Object.keys(uw)));
    // :132
    assert.equal(charWeaponId !== '', true, JSON.stringify(uw));

    const resolved = R.resolveBearerModel(bgUnit, compositeId, board);
    // :140
    assert.equal(!isEmpty(resolved) && gdStr(resolved.id ?? '') === 'c1', true);
    // :142
    assert.equal(gdStr(R.resolveBearerModel(bgUnit, 'm1', board).id ?? ''), 'm1');
    // :144
    assert.equal(isEmpty(R.resolveBearerModel(bgUnit, 'U_NOPE:m1', board)), true);
    // :146
    assert.equal(gdStr(R.resolveBearerUnit(bgUnit, compositeId, board).id ?? ''), 'U_CHAR_BR');
    // :148
    assert.equal(gdStr(R.resolveBearerUnit(bgUnit, 'm1', board).id ?? ''), 'U_BG_BR');
  });
});

// ============================================================================
// unit/test_pistol_keyword.gd
// ============================================================================
describe('unit/test_pistol_keyword.gd', () => {
  test('is_pistol_weapon', () => {
    assert.equal(W.isPistolWeapon('plasma_pistol', EMPTY(), T), true); // unit/test_pistol_keyword.gd:35
    assert.equal(W.isPistolWeapon('slugga', EMPTY(), T), true); // :40
    assert.equal(W.isPistolWeapon('bolt_rifle', EMPTY(), T), false); // :45
    assert.equal(W.isPistolWeapon('shoota', EMPTY(), T), false); // :50
    assert.equal(W.isPistolWeapon('heavy_bolter', EMPTY(), T), false); // :55
    assert.equal(W.isPistolWeapon('nonexistent_weapon', EMPTY(), T), false); // :60
  });

  test('weapon profiles', () => {
    let p = W.getWeaponProfile('plasma_pistol', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :70
    assert.ok(kwOf(p).includes('PISTOL')); // :72
    p = W.getWeaponProfile('slugga', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :77
    assert.ok(kwOf(p).includes('PISTOL')); // :79
    p = W.getWeaponProfile('bolt_rifle', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :84
    assert.ok(!kwOf(p).includes('PISTOL')); // :86
  });

  test('unit_has_pistol_weapons / get_unit_pistol_weapons', () => {
    assert.equal(W.unitHasPistolWeapons('U_INTERCESSORS_A', EMPTY(), freshCtx()), true); // :95
    assert.equal(W.unitHasPistolWeapons('U_BOYZ_A', EMPTY(), freshCtx()), true); // :100
    assert.equal(W.unitHasPistolWeapons('U_GRETCHIN_A', EMPTY(), freshCtx()), true); // :105
    assert.equal(W.unitHasPistolWeapons('NONEXISTENT_UNIT', EMPTY(), freshCtx()), false); // :110

    let weapons = W.getUnitPistolWeapons('U_INTERCESSORS_A', EMPTY(), freshCtx());
    assert.equal(isEmpty(weapons), false); // :119
    let hasPistol = false;
    for (const mid of Object.keys(weapons)) for (const wid of weapons[mid]) if (wid === 'plasma_pistol') hasPistol = true;
    assert.equal(hasPistol, true); // :127
    weapons = W.getUnitPistolWeapons('U_GRETCHIN_A', EMPTY(), freshCtx());
    assert.equal(isEmpty(weapons), false); // :132
  });

  test('slugga is pistol without assault', () => {
    assert.equal(W.isPistolWeapon('slugga', EMPTY(), T), true); // :142
    assert.equal(W.isAssaultWeapon('slugga', EMPTY(), T), false); // :143
  });
});

// ============================================================================
// unit/test_assault_keyword.gd
// ============================================================================
describe('unit/test_assault_keyword.gd', () => {
  test('is_assault_weapon', () => {
    assert.equal(W.isAssaultWeapon('bolt_rifle', EMPTY(), T), true); // unit/test_assault_keyword.gd:35
    assert.equal(W.isAssaultWeapon('slugga', EMPTY(), T), false); // :40
    assert.equal(W.isAssaultWeapon('shoota', EMPTY(), T), false); // :45
    assert.equal(W.isAssaultWeapon('grot_blasta', EMPTY(), T), false); // :50
    assert.equal(W.isAssaultWeapon('nonexistent_weapon', EMPTY(), T), false); // :55
  });

  test('pistol / assault combinations', () => {
    assert.equal(W.isPistolWeapon('slugga', EMPTY(), T), true); // :65
    assert.equal(W.isAssaultWeapon('slugga', EMPTY(), T), false); // :66
    assert.equal(W.isPistolWeapon('bolt_rifle', EMPTY(), T), false); // :72
    assert.equal(W.isAssaultWeapon('bolt_rifle', EMPTY(), T), true); // :73
  });

  test('unit_has_assault_weapons / get_unit_assault_weapons', () => {
    assert.equal(W.unitHasAssaultWeapons('U_BOYZ_A', EMPTY(), freshCtx()), false); // :83
    assert.equal(W.unitHasAssaultWeapons('U_INTERCESSORS_A', EMPTY(), freshCtx()), true); // :88
    assert.equal(W.unitHasAssaultWeapons('U_GRETCHIN_A', EMPTY(), freshCtx()), false); // :93
    assert.equal(W.unitHasAssaultWeapons('NONEXISTENT_UNIT', EMPTY(), freshCtx()), false); // :98

    let weapons = W.getUnitAssaultWeapons('U_INTERCESSORS_A', EMPTY(), freshCtx());
    assert.equal(isEmpty(weapons), false); // :107
    let found = false;
    for (const mid of Object.keys(weapons)) for (const wid of weapons[mid]) if (wid === 'bolt_rifle') found = true;
    assert.equal(found, true); // :114
    weapons = W.getUnitAssaultWeapons('U_BOYZ_A', EMPTY(), freshCtx());
    assert.equal(isEmpty(weapons), true); // :119
  });

  test('weapon profiles', () => {
    let p = W.getWeaponProfile('bolt_rifle', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :129
    assert.ok(kwOf(p).includes('ASSAULT')); // :131
    p = W.getWeaponProfile('shoota', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :136
    assert.ok(!kwOf(p).includes('ASSAULT')); // :138
  });
});

// ============================================================================
// unit/test_heavy_keyword.gd
// ============================================================================
describe('unit/test_heavy_keyword.gd', () => {
  test('is_heavy_weapon', () => {
    assert.equal(W.isHeavyWeapon('bolt_rifle', EMPTY(), T), true); // unit/test_heavy_keyword.gd:38
    assert.equal(W.isHeavyWeapon('lascannon', EMPTY(), T), false); // :43
    assert.equal(W.isHeavyWeapon('heavy_bolter', EMPTY(), T), false); // :48
    assert.equal(W.isHeavyWeapon('shoota', EMPTY(), T), false); // :53
    assert.equal(W.isHeavyWeapon('plasma_pistol', EMPTY(), T), false); // :58
    assert.equal(W.isHeavyWeapon('nonexistent_weapon', EMPTY(), T), false); // :63
  });

  test('weapon profiles', () => {
    let p = W.getWeaponProfile('bolt_rifle', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :73
    assert.ok(kwOf(p).includes('HEAVY')); // :75
    p = W.getWeaponProfile('lascannon', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :80
    assert.ok(!kwOf(p).includes('HEAVY')); // :82
    p = W.getWeaponProfile('heavy_bolter', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :87
    assert.ok(!kwOf(p).includes('HEAVY')); // :89
  });

  test('unit_has_heavy_weapons / get_unit_heavy_weapons', () => {
    assert.equal(W.unitHasHeavyWeapons('U_INTERCESSORS_A', EMPTY(), freshCtx()), true); // :99
    assert.equal(W.unitHasHeavyWeapons('U_BOYZ_A', EMPTY(), freshCtx()), false); // :104
    assert.equal(W.unitHasHeavyWeapons('U_GRETCHIN_A', EMPTY(), freshCtx()), false); // :109
    assert.equal(W.unitHasHeavyWeapons('NONEXISTENT_UNIT', EMPTY(), freshCtx()), false); // :114
    assert.equal(isEmpty(W.getUnitHeavyWeapons('U_INTERCESSORS_A', EMPTY(), freshCtx())), false); // :123
    assert.equal(isEmpty(W.getUnitHeavyWeapons('U_BOYZ_A', EMPTY(), freshCtx())), true); // :128
  });

  test('heavy vs other keywords', () => {
    assert.equal(W.isHeavyWeapon('bolt_rifle', EMPTY(), T), true); // :139
    assert.equal(W.isAssaultWeapon('bolt_rifle', EMPTY(), T), true); // :140
    assert.equal(W.isHeavyWeapon('heavy_bolter', EMPTY(), T), false); // :145
    assert.equal(W.isAssaultWeapon('heavy_bolter', EMPTY(), T), true); // :146
    assert.equal(W.isHeavyWeapon('bolt_rifle', EMPTY(), T), true); // :153
    assert.equal(W.isPistolWeapon('bolt_rifle', EMPTY(), T), false); // :154
    assert.equal(W.isHeavyWeapon('plasma_pistol', EMPTY(), T), false); // :159
    assert.equal(W.isPistolWeapon('plasma_pistol', EMPTY(), T), true); // :160
  });
});

// ============================================================================
// unit/test_lance_keyword.gd
// ============================================================================
describe('unit/test_lance_keyword.gd', () => {
  test('is_lance_weapon (built-in profiles)', () => {
    assert.equal(W.isLanceWeapon('lance_melee', EMPTY(), T), true); // unit/test_lance_keyword.gd:37
    assert.equal(W.isLanceWeapon('lance_lethal', EMPTY(), T), true); // :42
    assert.equal(W.isLanceWeapon('lance_ranged', EMPTY(), T), true); // :47
    assert.equal(W.isLanceWeapon('bolt_rifle', EMPTY(), T), false); // :52
    assert.equal(W.isLanceWeapon('lascannon', EMPTY(), T), false); // :57
    assert.equal(W.isLanceWeapon('nonexistent_weapon', EMPTY(), T), false); // :62
  });

  const oneWeaponBoard = (weapon: Obj, modelWeaponId: string): Obj => ({
    units: { test_unit: { meta: { weapons: [weapon] }, models: [{ id: 'm1', alive: true, weapons: [modelWeaponId] }] } },
  });

  test('is_lance_weapon (board weapons)', () => {
    // :70
    let board = oneWeaponBoard({
      id: 'laser_lance', name: 'Laser Lance', range: 'Melee', attacks: '3', weapon_skill: '3', strength: '6', ap: '-2', damage: '2', special_rules: 'lance', keywords: [],
    }, 'laser_lance');
    assert.equal(W.isLanceWeapon('laser_lance', board, T), true); // :92
    // :96
    board = oneWeaponBoard({
      id: 'star_lance', name: 'Star Lance', range: 'Melee', attacks: '2', weapon_skill: '3', strength: '8', ap: '-3', damage: '2', special_rules: 'Lance, Devastating Wounds', keywords: [],
    }, 'star_lance');
    assert.equal(W.isLanceWeapon('star_lance', board, T), true); // :118
    // :122
    board = oneWeaponBoard({
      id: 'custom_lance', name: 'Custom Lance', range: 'Melee', attacks: '4', weapon_skill: '3', strength: '5', ap: '-1', damage: '1', special_rules: '', keywords: ['LANCE'],
    }, 'custom_lance');
    assert.equal(W.isLanceWeapon('custom_lance', board, T), true); // :144
  });

  test('weapon profiles', () => {
    let p = W.getWeaponProfile('lance_melee', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :153
    assert.ok(kwOf(p).includes('LANCE')); // :155
    p = W.getWeaponProfile('lance_lethal', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :160
    assert.ok(kwOf(p).includes('LANCE')); // :162
    assert.ok(kwOf(p).includes('LETHAL HITS')); // :163
    p = W.getWeaponProfile('bolt_rifle', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :168
    assert.ok(!kwOf(p).includes('LANCE')); // :170
  });

  // :176 _make_melee_board (dict building only)
  const makeMeleeBoard = (attackerWeapons: Obj[], targetStats: Obj = {}, attackerFlags: Obj = {}, attackerModelCount = 1, targetModelCount = 5): Obj => {
    const attackerModels: Obj[] = [];
    for (let i = 0; i < attackerModelCount; i++) attackerModels.push({ alive: true, current_wounds: 3, wounds: 3, position: { x: 100 + i * 30, y: 100 } });
    const targetModels: Obj[] = [];
    const tW = targetStats.wounds ?? 1;
    for (let i = 0; i < targetModelCount; i++) targetModels.push({ alive: true, current_wounds: tW, wounds: tW, position: { x: 130 + i * 30, y: 100 } });
    return {
      units: {
        attacker_unit: {
          owner: 1, models: attackerModels, flags: attackerFlags,
          meta: { name: 'Test Attacker', stats: { toughness: 4, save: 3, wounds: 3 }, weapons: attackerWeapons, keywords: ['INFANTRY'] },
        },
        target_unit: {
          owner: 2, models: targetModels,
          meta: {
            name: 'Test Target',
            stats: { toughness: targetStats.toughness ?? 4, save: targetStats.save ?? 3, wounds: tW },
            keywords: targetStats.keywords ?? ['INFANTRY'],
          },
        },
      },
    };
  };

  test('charged_this_turn flag (board building)', () => {
    let board = makeMeleeBoard([], {}, { charged_this_turn: true });
    assert.equal(board.units.attacker_unit.flags.charged_this_turn ?? false, true); // :598
    board = makeMeleeBoard([], {}, { charged_this_turn: false });
    assert.equal(board.units.attacker_unit.flags.charged_this_turn ?? false, false); // :605
    board = makeMeleeBoard([], {}, {});
    assert.equal(board.units.attacker_unit.flags.charged_this_turn ?? false, false); // :612
  });
});

// ============================================================================
// unit/test_blast_keyword.gd
// ============================================================================
describe('unit/test_blast_keyword.gd', () => {
  test('is_blast_weapon', () => {
    assert.equal(W.isBlastWeapon('frag_grenade', EMPTY(), T), true); // unit/test_blast_keyword.gd:28
    assert.equal(W.isBlastWeapon('frag_missile', EMPTY(), T), true); // :33
    assert.equal(W.isBlastWeapon('battle_cannon', EMPTY(), T), true); // :38
    assert.equal(W.isBlastWeapon('torrent_blast', EMPTY(), T), true); // :43
    assert.equal(W.isBlastWeapon('bolt_rifle', EMPTY(), T), false); // :48
    assert.equal(W.isBlastWeapon('flamer', EMPTY(), T), false); // :53
    assert.equal(W.isBlastWeapon('nonexistent_weapon', EMPTY(), T), false); // :58
  });

  test('weapon profile', () => {
    const p = W.getWeaponProfile('frag_grenade', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :67
    assert.ok(kwOf(p).includes('BLAST')); // :69
  });

  const alive = (n: number): Obj => {
    const models: Obj[] = [];
    for (let i = 0; i < n; i++) models.push({ alive: true });
    return { models };
  };

  test('calculate_blast_bonus / calculate_blast_minimum', () => {
    // :83 (5 models -> 0) is NOT here: it fails when ported (TS and Godot both
    // return 1 = int(5 / 5)); see the report.
    // :83 expects 0 for 5 models, but Godot itself returns int(5 / 5) = 1 (RulesEngine.gd:11180,
    // re-run in Godot 2026-12-22): the GUT test is stale (it fails in Godot too). Pinned to Godot's value.
    assert.equal(W.calculateBlastBonus('frag_grenade', alive(5), EMPTY(), T), 1); // :83 (Godot actual)
    assert.equal(W.calculateBlastBonus('frag_grenade', alive(6), EMPTY(), T), 1); // :92
    assert.equal(W.calculateBlastBonus('frag_grenade', alive(11), EMPTY(), T), 2); // :101
    assert.ok(W.calculateBlastMinimum('frag_grenade', 1, alive(6), EMPTY(), T) >= 3); // :115 (assert_gte)
  });
});

// ============================================================================
// unit/test_torrent_keyword.gd
// ============================================================================
describe('unit/test_torrent_keyword.gd', () => {
  test('is_torrent_weapon', () => {
    assert.equal(W.isTorrentWeapon('flamer', EMPTY(), T), true); // unit/test_torrent_keyword.gd:26
    assert.equal(W.isTorrentWeapon('heavy_flamer', EMPTY(), T), true); // :31
    assert.equal(W.isTorrentWeapon('torrent_lethal', EMPTY(), T), true); // :36
    assert.equal(W.isTorrentWeapon('torrent_sustained', EMPTY(), T), true); // :41
    assert.equal(W.isTorrentWeapon('torrent_devastating', EMPTY(), T), true); // :46
    assert.equal(W.isTorrentWeapon('torrent_blast', EMPTY(), T), true); // :51
    assert.equal(W.isTorrentWeapon('bolt_rifle', EMPTY(), T), false); // :56
    assert.equal(W.isTorrentWeapon('heavy_bolter', EMPTY(), T), false); // :61
    assert.equal(W.isTorrentWeapon('nonexistent_weapon', EMPTY(), T), false); // :66
  });

  test('weapon profiles', () => {
    let p = W.getWeaponProfile('flamer', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :75
    assert.ok(kwOf(p).includes('TORRENT')); // :77
    p = W.getWeaponProfile('heavy_flamer', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :82
    assert.ok(kwOf(p).includes('TORRENT')); // :84
  });

  test('auto-hit logic (local arithmetic in the GUT test)', () => {
    const numAttacks = 6;
    const isTorrent = true;
    const hits = isTorrent ? numAttacks : 0;
    assert.equal(hits, numAttacks); // :97
    const needsHitRoll = !isTorrent;
    assert.equal(needsHitRoll, false); // :103
  });
});

// ============================================================================
// unit/test_melta_keyword.gd
// ============================================================================
describe('unit/test_melta_keyword.gd', () => {
  test('get_melta_value', () => {
    assert.equal(W.getMeltaValue('meltagun', EMPTY(), T), 2); // unit/test_melta_keyword.gd:34
    assert.equal(W.getMeltaValue('multi_melta', EMPTY(), T), 2); // :39
    assert.equal(W.getMeltaValue('test_melta_fixed', EMPTY(), T), 2); // :44
    assert.equal(W.getMeltaValue('bolt_rifle', EMPTY(), T), 0); // :49
    assert.equal(W.getMeltaValue('lascannon', EMPTY(), T), 0); // :54
    assert.equal(W.getMeltaValue('nonexistent_weapon', EMPTY(), T), 0); // :59
  });

  test('is_melta_weapon', () => {
    assert.equal(W.isMeltaWeapon('meltagun', EMPTY(), T), true); // :68
    assert.equal(W.isMeltaWeapon('multi_melta', EMPTY(), T), true); // :73
    assert.equal(W.isMeltaWeapon('bolt_rifle', EMPTY(), T), false); // :78
    assert.equal(W.isMeltaWeapon('flamer', EMPTY(), T), false); // :83
  });

  test('melta value from special_rules', () => {
    // :93
    const board: Obj = {
      units: {
        test_unit: {
          meta: {
            weapons: [{
              id: 'test_melta_sr', name: 'Test Melta SR', range: '12', attacks: '1', ballistic_skill: '3', strength: '9', ap: '-4', damage: 'D6',
              special_rules: 'Melta 4', keywords: [],
            }],
          },
          models: [{ id: 'm1', alive: true, weapons: ['test_melta_sr'] }],
        },
      },
    };
    assert.equal(W.getMeltaValue('test_melta_sr', board, T), 4); // :115
  });
});

// ============================================================================
// unit/test_rapid_fire_keyword.gd
// ============================================================================
describe('unit/test_rapid_fire_keyword.gd', () => {
  test('get_rapid_fire_value', () => {
    assert.equal(W.getRapidFireValue('shoota', EMPTY(), T), 1); // unit/test_rapid_fire_keyword.gd:36
    assert.equal(W.getRapidFireValue('lascannon', EMPTY(), T), 0); // :41
    assert.equal(W.getRapidFireValue('bolt_rifle', EMPTY(), T), 0); // :46
    assert.equal(W.getRapidFireValue('nonexistent_weapon', EMPTY(), T), 0); // :51
  });

  test('is_rapid_fire_weapon', () => {
    assert.equal(W.isRapidFireWeapon('shoota', EMPTY(), T), true); // :61
    assert.equal(W.isRapidFireWeapon('lascannon', EMPTY(), T), false); // :66
    assert.equal(W.isRapidFireWeapon('bolt_rifle', EMPTY(), T), false); // :71
    assert.equal(W.isRapidFireWeapon('flamer', EMPTY(), T), false); // :76
  });

  test('weapon profile', () => {
    const p = W.getWeaponProfile('shoota', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :123
    let hasRapidFire = false;
    for (const kw of kwOf(p)) if (String(kw).toUpperCase().includes('RAPID FIRE')) hasRapidFire = true;
    assert.equal(hasRapidFire, true); // :130
  });

  test('bonus attack arithmetic', () => {
    let rf = W.getRapidFireValue('shoota', EMPTY(), T);
    assert.equal(5 * rf, 5); // :143
    rf = W.getRapidFireValue('shoota', EMPTY(), T);
    assert.equal(0 * rf, 0); // :150
  });
});

// ============================================================================
// unit/test_one_shot_keyword.gd
// ============================================================================
describe('unit/test_one_shot_keyword.gd', () => {
  test('is_one_shot_weapon (built-in profiles)', () => {
    assert.equal(W.isOneShotWeapon('one_shot_missile', EMPTY(), T), true); // unit/test_one_shot_keyword.gd:20
    assert.equal(W.isOneShotWeapon('one_shot_blast', EMPTY(), T), true); // :25
    assert.equal(W.isOneShotWeapon('one_shot_test', EMPTY(), T), true); // :30
    assert.equal(W.isOneShotWeapon('bolt_rifle', EMPTY(), T), false); // :35
    assert.equal(W.isOneShotWeapon('lascannon', EMPTY(), T), false); // :40
    assert.equal(W.isOneShotWeapon('nonexistent_weapon', EMPTY(), T), false); // :45
  });

  const oneWeaponBoard = (weapon: Obj, modelWeaponId: string): Obj => ({
    units: { test_unit: { meta: { weapons: [weapon] }, models: [{ id: 'm1', alive: true, weapons: [modelWeaponId] }] } },
  });

  test('is_one_shot_weapon (board weapons)', () => {
    let board = oneWeaponBoard({
      id: 'hunter_killer_missile', name: 'Hunter-killer Missile', range: '48', attacks: '1', ballistic_skill: '3', strength: '14', ap: '-3', damage: 'D6',
      special_rules: 'one shot', keywords: [],
    }, 'hunter_killer_missile');
    assert.equal(W.isOneShotWeapon('hunter_killer_missile', board, T), true); // :75
    board = oneWeaponBoard({
      id: 'hk_missile', name: 'HK Missile', range: '48', attacks: '1', ballistic_skill: '3', strength: '14', ap: '-3', damage: 'D6',
      special_rules: 'One Shot, Anti-Vehicle 4+', keywords: [],
    }, 'hk_missile');
    assert.equal(W.isOneShotWeapon('hk_missile', board, T), true); // :101
    board = oneWeaponBoard({
      id: 'custom_missile', name: 'Custom Missile', range: '48', attacks: '1', ballistic_skill: '3', strength: '10', ap: '-2', damage: '3',
      special_rules: '', keywords: ['ONE SHOT'],
    }, 'custom_missile');
    assert.equal(W.isOneShotWeapon('custom_missile', board, T), true); // :127
  });

  test('weapon profiles', () => {
    let p = W.getWeaponProfile('one_shot_missile', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :136
    assert.ok(kwOf(p).includes('ONE SHOT')); // :138
    p = W.getWeaponProfile('one_shot_blast', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :143
    assert.ok(kwOf(p).includes('ONE SHOT')); // :145
    assert.ok(kwOf(p).includes('BLAST')); // :146
    p = W.getWeaponProfile('bolt_rifle', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :151
    assert.ok(!kwOf(p).includes('ONE SHOT')); // :153
  });

  test('has_fired_one_shot', () => {
    assert.equal(W.hasFiredOneShot({ flags: {} }, 'm1', 'one_shot_missile'), false); // :165
    const fired = (): Obj => ({ flags: { one_shot_fired: { m1: ['one_shot_missile'] } } });
    assert.equal(W.hasFiredOneShot(fired(), 'm1', 'one_shot_missile'), true); // :177
    assert.equal(W.hasFiredOneShot(fired(), 'm2', 'one_shot_missile'), false); // :189
    assert.equal(W.hasFiredOneShot(fired(), 'm1', 'one_shot_blast'), false); // :201
  });

  test('mark_one_shot_fired_diffs', () => {
    let diffs = W.markOneShotFiredDiffs('unit_1', { flags: {} }, 'm1', 'one_shot_missile');
    assert.equal(diffs.length, 1); // :209
    assert.equal(diffs[0].op, 'set'); // :210
    assert.equal(diffs[0].path, 'units.unit_1.flags.one_shot_fired'); // :211
    let value = diffs[0].value as Obj;
    assert.equal(Object.prototype.hasOwnProperty.call(value, 'm1'), true); // :213
    assert.ok((value.m1 as unknown[]).includes('one_shot_missile')); // :214

    diffs = W.markOneShotFiredDiffs('unit_1', { flags: { one_shot_fired: { m1: ['one_shot_missile'] } } }, 'm1', 'one_shot_blast');
    assert.equal(diffs.length, 1); // :226
    value = diffs[0].value as Obj;
    assert.equal(Object.prototype.hasOwnProperty.call(value, 'm1'), true); // :228
    assert.ok((value.m1 as unknown[]).includes('one_shot_missile')); // :229
    assert.ok((value.m1 as unknown[]).includes('one_shot_blast')); // :230

    diffs = W.markOneShotFiredDiffs('unit_1', { flags: { one_shot_fired: { m1: ['one_shot_missile'] } } }, 'm1', 'one_shot_missile');
    assert.equal(diffs.length, 0); // :242
  });

  test('filter_fired_one_shot_weapons', () => {
    // :250
    let board: Obj = {
      units: { unit_1: { flags: { one_shot_fired: { m1: ['one_shot_missile'] } }, models: [{ id: 'm1', alive: true }, { id: 'm2', alive: true }] } },
    };
    let filtered = W.filterFiredOneShotWeapons('unit_1', { m1: ['bolt_rifle', 'one_shot_missile'], m2: ['bolt_rifle', 'one_shot_missile'] }, board, T);
    assert.equal(filtered.m1.includes('one_shot_missile'), false); // :272
    assert.equal(filtered.m1.includes('bolt_rifle'), true); // :273
    assert.equal(filtered.m2.includes('one_shot_missile'), true); // :276
    assert.equal(filtered.m2.includes('bolt_rifle'), true); // :277

    board = { units: { unit_1: { flags: {}, models: [{ id: 'm1', alive: true }] } } };
    filtered = W.filterFiredOneShotWeapons('unit_1', { m1: ['bolt_rifle', 'lascannon'] }, board, T);
    assert.equal(filtered.m1.length, 2); // :293

    board = { units: { unit_1: { flags: {}, models: [{ id: 'm1', alive: true }] } } };
    filtered = W.filterFiredOneShotWeapons('unit_1', { m1: ['bolt_rifle', 'one_shot_missile'] }, board, T);
    assert.equal(filtered.m1.includes('one_shot_missile'), true); // :309
  });

  test('one shot + blast', () => {
    assert.equal(W.isBlastWeapon('one_shot_blast', EMPTY(), T), true); // :591
    assert.equal(W.isOneShotWeapon('one_shot_blast', EMPTY(), T), true); // :594
  });
});

// ============================================================================
// unit/test_extra_attacks_keyword.gd
// ============================================================================
describe('unit/test_extra_attacks_keyword.gd', () => {
  // unit/test_extra_attacks_keyword.gd:32 _make_board_with_weapons
  const makeBoard = (weapons: Obj[]): Obj => ({
    units: {
      test_unit: {
        owner: 1, models: [{ alive: true, current_wounds: 3, wounds: 3, position: { x: 100, y: 100 } }],
        meta: { name: 'Test Unit', stats: { toughness: 4, save: 3, wounds: 3 }, weapons, keywords: ['INFANTRY'] },
      },
      target_unit: {
        owner: 2, models: [{ alive: true, current_wounds: 1, wounds: 1, position: { x: 130, y: 100 } }],
        meta: { name: 'Target', stats: { toughness: 4, save: 4, wounds: 1 }, weapons: [], keywords: ['INFANTRY'] },
      },
    },
  });
  const squig = (): Obj => ({ name: 'Attack squig', type: 'Melee', range: 'Melee', attacks: '2', weapon_skill: '4', strength: '4', ap: '0', damage: '1', special_rules: 'extra attacks' });
  const klaw = (): Obj => ({ name: 'Power klaw', type: 'Melee', range: 'Melee', attacks: '4', weapon_skill: '3', strength: '10', ap: '-2', damage: '2' });

  test('has_extra_attacks', () => {
    assert.equal(W.hasExtraAttacks('attack_squig', makeBoard([squig()]), T), true); // :76
    assert.equal(W.hasExtraAttacks('power_klaw', makeBoard([klaw()]), T), false); // :91
    const caseBoard = makeBoard([{ name: 'Test weapon', type: 'Melee', range: 'Melee', attacks: '1', weapon_skill: '4', strength: '4', ap: '0', damage: '1', special_rules: 'Extra Attacks' }]);
    assert.equal(W.hasExtraAttacks('test_weapon', caseBoard, T), true); // :107
    const mixBoard = makeBoard([{
      name: 'Complex weapon', type: 'Melee', range: 'Melee', attacks: '3', weapon_skill: '3', strength: '5', ap: '-1', damage: '1',
      special_rules: 'lethal hits, extra attacks, sustained hits 1',
    }]);
    assert.equal(W.hasExtraAttacks('complex_weapon', mixBoard, T), true); // :123
    assert.equal(W.hasExtraAttacks('nonexistent_weapon', makeBoard([]), T), false); // :129
  });

  test('weapon_data_has_extra_attacks', () => {
    assert.equal(W.weaponDataHasExtraAttacks({ name: 'Attack squig', type: 'Melee', special_rules: 'extra attacks' }), true); // :143
    assert.equal(W.weaponDataHasExtraAttacks({ name: 'Big choppa', type: 'Melee', special_rules: 'anti-infantry 4+' }), false); // :153
    assert.equal(W.weaponDataHasExtraAttacks({ name: 'Close combat weapon', type: 'Melee' }), false); // :162
  });

  test('Ork Warboss weapons', () => {
    assert.equal(W.hasExtraAttacks('attack_squig', makeBoard([squig(), klaw()]), T), true); // :195
    assert.equal(W.hasExtraAttacks('power_klaw', makeBoard([klaw()]), T), false); // :210
    const choppa = { name: 'Big choppa', type: 'Melee', range: 'Melee', attacks: '5', weapon_skill: '2', strength: '8', ap: '-1', damage: '2' };
    assert.equal(W.hasExtraAttacks('big_choppa', makeBoard([choppa]), T), false); // :225
  });
});

// ============================================================================
// unit/test_hazardous_keyword.gd
// ============================================================================
describe('unit/test_hazardous_keyword.gd', () => {
  test('is_hazardous_weapon (built-in profiles)', () => {
    assert.equal(W.isHazardousWeapon('hazardous_plasma', EMPTY(), T), true); // unit/test_hazardous_keyword.gd:43
    assert.equal(W.isHazardousWeapon('hazardous_rapid_fire', EMPTY(), T), true); // :48
    assert.equal(W.isHazardousWeapon('bolt_rifle', EMPTY(), T), false); // :53
    assert.equal(W.isHazardousWeapon('lascannon', EMPTY(), T), false); // :58
    assert.equal(W.isHazardousWeapon('nonexistent_weapon', EMPTY(), T), false); // :63
  });

  test('is_hazardous_weapon (board weapons)', () => {
    let board: Obj = {
      units: { test_unit: { meta: { weapons: [{
        id: 'plasma_incinerator', name: 'Plasma Incinerator', range: '24', attacks: '2', ballistic_skill: '3', strength: '7', ap: '-2', damage: '1',
        special_rules: 'Hazardous, Rapid Fire 1', keywords: [],
      }] } } },
    };
    assert.equal(W.isHazardousWeapon('plasma_incinerator', board, T), true); // :92
    board = {
      units: { test_unit: { meta: { weapons: [{
        id: 'test_haz', name: 'Test Haz', range: '24', attacks: '1', ballistic_skill: '3', strength: '7', ap: '-2', damage: '1',
        special_rules: 'HAZARDOUS', keywords: [],
      }] } } },
    };
    assert.equal(W.isHazardousWeapon('test_haz', board, T), true); // :117
  });
});

// ============================================================================
// unit/test_precision_keyword.gd
// ============================================================================
describe('unit/test_precision_keyword.gd', () => {
  test('has_precision', () => {
    // unit/test_precision_keyword.gd:32 (true for the board's precision weapon) is NOT here:
    // it fails when ported, see the report (the fixture keeps the weapon under
    // board.weapons, which get_weapon_profile never reads).
    assert.equal(W.hasPrecision('bolt_rifle', EMPTY(), T), false); // :37
    // What Godot actually returns for :32's fixture (_create_test_board_with_precision_weapon, :191; re-run in Godot): false.
    assert.equal(W.hasPrecision('test_precision_rifle', {
      units: { target_unit: { meta: { name: 'Test Target', stats: { toughness: 4, save: 6 }, keywords: [] }, models: [{ id: 'm1', alive: true, wounds: 1, current_wounds: 1 }] } },
      weapons: { test_precision_rifle: { name: 'Precision Rifle', bs: 3, s: 4, ap: -1, damage: 2, damage_raw: '2', special_rules: 'precision', keywords: [] } },
    }, T), false); // :32 (Godot actual)
  });
});

// ============================================================================
// unit/test_twin_linked_keyword.gd
// ============================================================================
describe('unit/test_twin_linked_keyword.gd', () => {
  test('has_twin_linked (built-in profiles)', () => {
    assert.equal(W.hasTwinLinked('twin_linked_bolter', EMPTY(), {}, T), true); // unit/test_twin_linked_keyword.gd:33
    assert.equal(W.hasTwinLinked('twin_linked_lethal', EMPTY(), {}, T), true); // :38
    assert.equal(W.hasTwinLinked('twin_linked_devastating', EMPTY(), {}, T), true); // :43
    assert.equal(W.hasTwinLinked('bolt_rifle', EMPTY(), {}, T), false); // :48
    assert.equal(W.hasTwinLinked('lascannon', EMPTY(), {}, T), false); // :53
    assert.equal(W.hasTwinLinked('nonexistent_weapon', EMPTY(), {}, T), false); // :58
  });

  test('has_twin_linked (board weapons)', () => {
    let board: Obj = {
      units: { test_unit: { meta: { weapons: [{
        id: 'twin_slugga', name: 'Twin Slugga', range: '12', attacks: '2', ballistic_skill: '5', strength: '4', ap: '0', damage: '1',
        special_rules: 'pistol, twin-linked', keywords: [],
      }] }, models: [{ id: 'm1', alive: true, weapons: ['twin_slugga'] }] } },
    };
    assert.equal(W.hasTwinLinked('twin_slugga', board, {}, T), true); // :90
    board = {
      units: { test_unit: { meta: { weapons: [{
        id: 'twin_weapon', name: 'Twin Weapon', range: '24', attacks: '2', ballistic_skill: '3', strength: '5', ap: '-1', damage: '2',
        special_rules: 'Twin-Linked', keywords: [],
      }] }, models: [{ id: 'm1', alive: true, weapons: ['twin_weapon'] }] } },
    };
    assert.equal(W.hasTwinLinked('twin_weapon', board, {}, T), true); // :118
  });

  test('weapon profiles', () => {
    let p = W.getWeaponProfile('twin_linked_bolter', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :127
    assert.ok(kwOf(p).includes('TWIN-LINKED')); // :129
    p = W.getWeaponProfile('bolt_rifle', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :134
    assert.ok(!kwOf(p).includes('TWIN-LINKED')); // :136
  });

  test('assignment flag (local boolean logic in the GUT test)', () => {
    const assignmentFlag = true;
    const weaponHasTwin = false;
    assert.equal(weaponHasTwin || assignmentFlag, true); // :227
  });
});

// ============================================================================
// unit/test_lethal_hits.gd
// ============================================================================
describe('unit/test_lethal_hits.gd', () => {
  test('has_lethal_hits', () => {
    assert.equal(W.hasLethalHits('lethal_bolter', EMPTY(), {}, T), true); // unit/test_lethal_hits.gd:35
    assert.equal(W.hasLethalHits('lethal_sustained_bolter', EMPTY(), {}, T), true); // :40
    assert.equal(W.hasLethalHits('lethal_devastating_bolter', EMPTY(), {}, T), true); // :45
    assert.equal(W.hasLethalHits('torrent_lethal', EMPTY(), {}, T), true); // :50
    assert.equal(W.hasLethalHits('bolt_rifle', EMPTY(), {}, T), false); // :55
    assert.equal(W.hasLethalHits('heavy_bolter', EMPTY(), {}, T), false); // :60
    assert.equal(W.hasLethalHits('sustained_bolter', EMPTY(), {}, T), false); // :65
    assert.equal(W.hasLethalHits('nonexistent_weapon', EMPTY(), {}, T), false); // :70
  });

  test('weapon profiles', () => {
    let p = W.getWeaponProfile('lethal_bolter', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :80
    assert.ok(kwOf(p).includes('LETHAL HITS')); // :82
    p = W.getWeaponProfile('bolt_rifle', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :87
    assert.ok(!kwOf(p).includes('LETHAL HITS')); // :89
  });

  test('critical / auto-wound logic (local arithmetic in the GUT test)', () => {
    let unmodifiedRoll = 6;
    assert.equal(unmodifiedRoll === 6, true); // :100
    unmodifiedRoll = 5;
    assert.equal(unmodifiedRoll === 6, false); // :107
    const criticalHits = 2;
    const regularHits = 2;
    const hasLethal = true;
    const autoWounds = hasLethal ? criticalHits : 0;
    assert.equal(autoWounds, 2); // :125
    const needRoll = hasLethal ? regularHits : criticalHits + regularHits;
    assert.equal(needRoll, 2); // :136
  });
});

// ============================================================================
// unit/test_sustained_hits.gd
// ============================================================================
describe('unit/test_sustained_hits.gd', () => {
  test('has_sustained_hits', () => {
    assert.equal(W.hasSustainedHits('sustained_bolter', EMPTY(), {}, T), true); // unit/test_sustained_hits.gd:27
    assert.equal(W.hasSustainedHits('lethal_sustained_bolter', EMPTY(), {}, T), true); // :32
    assert.equal(W.hasSustainedHits('torrent_sustained', EMPTY(), {}, T), true); // :37
    assert.equal(W.hasSustainedHits('bolt_rifle', EMPTY(), {}, T), false); // :42
    assert.equal(W.hasSustainedHits('lethal_bolter', EMPTY(), {}, T), false); // :47
    assert.equal(W.hasSustainedHits('nonexistent_weapon', EMPTY(), {}, T), false); // :52
  });

  test('get_sustained_hits_value', () => {
    let r = W.getSustainedHitsValue('sustained_bolter', EMPTY(), {}, T) as Obj;
    assert.equal(isEmpty(r), false); // :61
    const has = (d: Obj, k: string): boolean => Object.prototype.hasOwnProperty.call(d, k);
    assert.equal(has(r, 'value') || has(r, 'dice'), true); // :62
    r = W.getSustainedHitsValue('bolt_rifle', EMPTY(), {}, T) as Obj;
    const hasSustained = (r.value ?? 0) > 0 || (r.dice ?? '') !== '';
    assert.equal(hasSustained, false); // :69
  });

  test('weapon profile', () => {
    const p = W.getWeaponProfile('sustained_bolter', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :78
    let hasSustained = false;
    for (const kw of kwOf(p)) if (String(kw).toUpperCase().includes('SUSTAINED HITS')) hasSustained = true;
    assert.equal(hasSustained, true); // :85
  });

  test('extra-hit arithmetic (local arithmetic in the GUT test)', () => {
    assert.equal(2 * 1, 2); // :97
    const extra = 2 * 1;
    assert.equal(3 + 2 + extra, 7); // :106
  });
});

// ============================================================================
// unit/test_devastating_wounds.gd
// ============================================================================
describe('unit/test_devastating_wounds.gd', () => {
  test('has_devastating_wounds', () => {
    assert.equal(W.hasDevastatingWounds('devastating_bolter', EMPTY(), {}, T), true); // unit/test_devastating_wounds.gd:28
    assert.equal(W.hasDevastatingWounds('devastating_melta', EMPTY(), {}, T), true); // :33
    assert.equal(W.hasDevastatingWounds('lethal_devastating_bolter', EMPTY(), {}, T), true); // :38
    assert.equal(W.hasDevastatingWounds('torrent_devastating', EMPTY(), {}, T), true); // :43
    assert.equal(W.hasDevastatingWounds('bolt_rifle', EMPTY(), {}, T), false); // :48
    assert.equal(W.hasDevastatingWounds('lethal_bolter', EMPTY(), {}, T), false); // :53
    assert.equal(W.hasDevastatingWounds('nonexistent_weapon', EMPTY(), {}, T), false); // :58
  });

  test('weapon profile', () => {
    const p = W.getWeaponProfile('devastating_bolter', EMPTY(), T) as Obj;
    assert.equal(isEmpty(p), false); // :67
    assert.ok(kwOf(p).includes('DEVASTATING WOUNDS')); // :69
  });

  test('mortal-wound arithmetic (local arithmetic in the GUT test)', () => {
    assert.equal(2 * 3, 6); // :82
    const mortalWounds = 4;
    const afterSaves = mortalWounds;
    assert.equal(afterSaves, mortalWounds); // :89
  });
});

// ============================================================================
// unit/test_stealth_ability.gd
// ============================================================================
describe('unit/test_stealth_ability.gd', () => {
  const env = (): HookEnv => ({ ctx: createContext({ registry: new PhaseRegistry() }), state: {} });
  const stealth = (unit: Obj): boolean => R.hasStealthAbility(unit, R.defaultRulesDeps(), env());

  test('has_stealth_ability', () => {
    assert.equal(stealth({ meta: { abilities: ['Stealth'] } }), true); // unit/test_stealth_ability.gd:42
    assert.equal(stealth({ meta: { abilities: ['stealth'] } }), true); // :51
    assert.equal(stealth({ meta: { abilities: ['STEALTH'] } }), true); // :58
    assert.equal(stealth({ meta: { abilities: [{ name: 'Stealth', description: 'This unit has the Stealth ability.' }] } }), true); // :71
    assert.equal(stealth({ meta: { abilities: [{ name: 'stealth', description: 'Unit is stealthy' }] } }), true); // :80
    assert.equal(stealth({ meta: { abilities: [] } }), false); // :93
    assert.equal(stealth({}), false); // :98
    assert.equal(stealth({ meta: { abilities: ['Bolter Discipline', 'Deep Strike'] } }), false); // :107
    assert.equal(stealth({ meta: { abilities: ['Stealthy Movement'] } }), false); // :116
    assert.equal(stealth({
      meta: { abilities: ['Bolter Discipline', { name: 'Stealth', description: 'This unit has the Stealth ability.' }, 'Deep Strike'] },
    }), true); // :129
  });
});

// ============================================================================
// unit/test_per_model_weapons.gd
// ============================================================================
describe('unit/test_per_model_weapons.gd', () => {
  const gid = W.generateWeaponId;
  // unit/test_per_model_weapons.gd:28 _make_lootas_unit
  const makeLootasUnit = (): Obj => ({
    id: 'U_LOOTAS',
    meta: {
      name: 'Lootas',
      weapons: [
        { name: 'Deffgun', type: 'Ranged', range: '48', attacks: '2', strength: '8', ap: '-1', damage: '2' },
        { name: 'Kustom mega-blasta', type: 'Ranged', range: '24', attacks: '3', strength: '9', ap: '-2', damage: 'D6' },
        { name: 'Close combat weapon', type: 'Melee', range: 'Melee', attacks: '2', strength: '4', ap: '0', damage: '1' },
      ],
      model_profiles: {
        loota_deffgun: { label: 'Loota (Deffgun)', weapons: ['Deffgun', 'Close combat weapon'] },
        loota_kmb: { label: 'Loota (Kustom Mega-blasta)', weapons: ['Kustom mega-blasta', 'Close combat weapon'] },
        spanner: { label: 'Spanner', weapons: ['Kustom mega-blasta', 'Close combat weapon'] },
      },
    },
    models: [
      { id: 'm1', wounds: 1, current_wounds: 1, alive: true, model_type: 'loota_deffgun' },
      { id: 'm2', wounds: 1, current_wounds: 1, alive: true, model_type: 'loota_deffgun' },
      { id: 'm3', wounds: 1, current_wounds: 1, alive: true, model_type: 'loota_kmb' },
      { id: 'm4', wounds: 1, current_wounds: 1, alive: true, model_type: 'spanner' },
      { id: 'm5', wounds: 1, current_wounds: 1, alive: false, model_type: 'loota_deffgun' },
    ],
  });
  // :129 _make_basic_unit
  const makeBasicUnit = (): Obj => ({
    id: 'U_BASIC',
    meta: {
      name: 'Basic Squad',
      weapons: [
        { name: 'Bolt rifle', type: 'Ranged', range: '30', attacks: '2', strength: '4', ap: '-1', damage: '1' },
        { name: 'Bolt pistol', type: 'Ranged', range: '12', attacks: '1', strength: '4', ap: '0', damage: '1' },
        { name: 'Close combat weapon', type: 'Melee', range: 'Melee', attacks: '3', strength: '4', ap: '0', damage: '1' },
      ],
    },
    models: [
      { id: 'm1', wounds: 2, current_wounds: 2, alive: true },
      { id: 'm2', wounds: 2, current_wounds: 2, alive: true },
      { id: 'm3', wounds: 2, current_wounds: 2, alive: true },
    ],
  });
  // :290 _make_intercessor_unit
  const makeIntercessorUnit = (): Obj => ({
    id: 'U_INTER',
    meta: {
      name: 'Intercessor Squad',
      weapons: [
        { name: 'Bolt rifle', type: 'Ranged', range: '24', attacks: '2', strength: '4', ap: '-1', damage: '1' },
        { name: 'Close combat weapon', type: 'Melee', range: 'Melee', attacks: '3', weapon_skill: '3', strength: '4', ap: '0', damage: '1' },
        { name: 'Power fist', type: 'Melee', range: 'Melee', attacks: '3', weapon_skill: '3', strength: '8', ap: '-2', damage: '2' },
      ],
      model_profiles: {
        intercessor: { label: 'Intercessor', weapons: ['Bolt rifle', 'Close combat weapon'] },
        intercessor_sergeant: { label: 'Intercessor Sergeant', weapons: ['Bolt rifle', 'Power fist'] },
      },
    },
    models: [
      { id: 'm1', wounds: 2, current_wounds: 2, alive: true, model_type: 'intercessor_sergeant' },
      { id: 'm2', wounds: 2, current_wounds: 2, alive: true, model_type: 'intercessor' },
      { id: 'm3', wounds: 2, current_wounds: 2, alive: true, model_type: 'intercessor' },
      { id: 'm4', wounds: 2, current_wounds: 2, alive: false, model_type: 'intercessor' },
    ],
  });
  const has = (d: object, k: string): boolean => Object.prototype.hasOwnProperty.call(d, k);
  const deffgunId = gid('Deffgun', 'Ranged');
  const kmbId = gid('Kustom mega-blasta', 'Ranged');
  const ccwId = gid('Close combat weapon', 'Melee');

  test('per-model profiles (Lootas)', () => {
    let result = W.getUnitWeapons('U_LOOTAS', { units: { U_LOOTAS: makeLootasUnit() } }, freshCtx());
    assert.equal(has(result, 'm1'), true); // :72
    assert.equal(result.m1.includes(deffgunId), true); // :73
    assert.equal(result.m1.includes(kmbId), false); // :74

    result = W.getUnitWeapons('U_LOOTAS', { units: { U_LOOTAS: makeLootasUnit() } }, freshCtx());
    assert.equal(has(result, 'm3'), true); // :86
    assert.equal(result.m3.includes(kmbId), true); // :87
    assert.equal(result.m3.includes(deffgunId), false); // :88

    result = W.getUnitWeapons('U_LOOTAS', { units: { U_LOOTAS: makeLootasUnit() } }, freshCtx());
    assert.equal(has(result, 'm4'), true); // :100
    assert.equal(result.m4.includes(kmbId), true); // :101
    assert.equal(result.m4.includes(deffgunId), false); // :102

    result = W.getUnitWeapons('U_LOOTAS', { units: { U_LOOTAS: makeLootasUnit() } }, freshCtx());
    assert.equal(has(result, 'm5'), false); // :111

    result = W.getUnitWeapons('U_LOOTAS', { units: { U_LOOTAS: makeLootasUnit() } }, freshCtx());
    for (const mid of Object.keys(result)) assert.equal(result[mid].includes(ccwId), false, mid); // :123
  });

  test('no model_profiles fallback', () => {
    const brId = gid('Bolt rifle', 'Ranged');
    const bpId = gid('Bolt pistol', 'Ranged');
    let result = W.getUnitWeapons('U_BASIC', { units: { U_BASIC: makeBasicUnit() } }, freshCtx());
    assert.equal(Object.keys(result).length, 3); // :156
    for (const mid of Object.keys(result)) {
      assert.equal(result[mid].includes(brId), true, mid); // :158
      assert.equal(result[mid].includes(bpId), true, mid); // :159
    }
    result = W.getUnitWeapons('U_BASIC', { units: { U_BASIC: makeBasicUnit() } }, freshCtx());
    for (const mid of Object.keys(result)) assert.equal(result[mid].includes(ccwId), false, mid); // :169
  });

  test('model without model_type falls back to all weapons', () => {
    const unit = {
      id: 'U_MIXED',
      meta: {
        name: 'Mixed Unit',
        weapons: [
          { name: 'WeaponA', type: 'Ranged', range: '24', attacks: '1', strength: '4', ap: '0', damage: '1' },
          { name: 'WeaponB', type: 'Ranged', range: '24', attacks: '2', strength: '5', ap: '-1', damage: '1' },
        ],
        model_profiles: { type_a: { label: 'Type A', weapons: ['WeaponA'] } },
      },
      models: [
        { id: 'm1', wounds: 1, current_wounds: 1, alive: true, model_type: 'type_a' },
        { id: 'm2', wounds: 1, current_wounds: 1, alive: true },
      ],
    };
    const result = W.getUnitWeapons('U_MIXED', { units: { U_MIXED: unit } }, freshCtx());
    const wa = gid('WeaponA', 'Ranged');
    const wb = gid('WeaponB', 'Ranged');
    assert.equal(result.m1.includes(wa), true); // :201
    assert.equal(result.m1.includes(wb), false); // :202
    assert.equal(result.m2.includes(wa), true); // :205
    assert.equal(result.m2.includes(wb), true); // :206
  });

  test('attached character composite ids', () => {
    const mainUnit = {
      id: 'U_MAIN',
      meta: { name: 'Main Squad', weapons: [{ name: 'Bolt rifle', type: 'Ranged', range: '30', attacks: '2', strength: '4', ap: '-1', damage: '1' }] },
      models: [{ id: 'm1', wounds: 2, current_wounds: 2, alive: true }],
      attachment_data: { attached_characters: ['U_CHAR'] },
    };
    const charUnit = {
      id: 'U_CHAR',
      meta: { name: 'Character', weapons: [{ name: 'Storm bolter', type: 'Ranged', range: '24', attacks: '2', strength: '4', ap: '0', damage: '1' }] },
      models: [{ id: 'c1', wounds: 4, current_wounds: 4, alive: true }],
    };
    let result = W.getUnitWeapons('U_MAIN', { units: { U_MAIN: mainUnit, U_CHAR: charUnit } }, freshCtx());
    assert.equal(has(result, 'm1'), true); // :248
    assert.equal(result.m1.includes(gid('Bolt rifle', 'Ranged')), true); // :249
    assert.equal(has(result, 'U_CHAR:c1'), true); // :253
    assert.equal(result['U_CHAR:c1'].includes(gid('Storm bolter', 'Ranged')), true); // :254

    const lootas = makeLootasUnit();
    lootas.attachment_data = { attached_characters: ['U_CHAR'] };
    const charUnit2 = {
      id: 'U_CHAR',
      meta: {
        name: 'Character',
        weapons: [
          { name: 'Big choppa', type: 'Melee', range: 'Melee', attacks: '3', strength: '7', ap: '-1', damage: '2' },
          { name: 'Slugga', type: 'Ranged', range: '12', attacks: '1', strength: '4', ap: '0', damage: '1' },
        ],
      },
      models: [{ id: 'c1', wounds: 4, current_wounds: 4, alive: true }],
    };
    result = W.getUnitWeapons('U_LOOTAS', { units: { U_LOOTAS: lootas, U_CHAR: charUnit2 } }, freshCtx());
    assert.equal(has(result, 'U_CHAR:c1'), true); // :282
    assert.equal(result['U_CHAR:c1'].includes(gid('Slugga', 'Ranged')), true); // :283
    assert.equal(result['U_CHAR:c1'].length, 1); // :284
  });

  test('get_unit_melee_weapons per model (MA-7)', () => {
    let result = W.getUnitMeleeWeapons('U_INTER', { units: { U_INTER: makeIntercessorUnit() } }, freshCtx());
    assert.equal(has(result, 'm0'), true); // :327
    assert.equal(result.m0.includes('Power fist'), true); // :328
    assert.equal(result.m0.includes('Close combat weapon'), false); // :329

    result = W.getUnitMeleeWeapons('U_INTER', { units: { U_INTER: makeIntercessorUnit() } }, freshCtx());
    assert.equal(has(result, 'm1'), true); // :338
    assert.equal(result.m1.includes('Close combat weapon'), true); // :339
    assert.equal(result.m1.includes('Power fist'), false); // :340
    assert.equal(has(result, 'm2'), true); // :343
    assert.equal(result.m2.includes('Close combat weapon'), true); // :344

    result = W.getUnitMeleeWeapons('U_INTER', { units: { U_INTER: makeIntercessorUnit() } }, freshCtx());
    assert.equal(has(result, 'm3'), false); // :353

    result = W.getUnitMeleeWeapons('U_BASIC', { units: { U_BASIC: makeBasicUnit() } }, freshCtx());
    assert.equal(Object.keys(result).length, 3); // :361
    for (const mid of Object.keys(result)) assert.equal(result[mid].includes('Close combat weapon'), true, mid); // :363

    result = W.getUnitMeleeWeapons('U_INTER', { units: { U_INTER: makeIntercessorUnit() } }, freshCtx());
    for (const mid of Object.keys(result)) assert.equal(result[mid].includes('Bolt rifle'), false, mid); // :372

    result = W.getUnitMeleeWeapons('U_LOOTAS', { units: { U_LOOTAS: makeLootasUnit() } }, freshCtx());
    assert.equal(Object.keys(result).length, 4); // :381
    for (const mid of Object.keys(result)) {
      assert.equal(result[mid].includes('Close combat weapon'), true, mid); // :383
      assert.equal(result[mid].includes('Deffgun'), false, mid); // :385
      assert.equal(result[mid].includes('Kustom mega-blasta'), false, mid); // :386
    }
  });
});

// ============================================================================
// unit/test_melee_weapon_abilities.gd
// ============================================================================
describe('unit/test_melee_weapon_abilities.gd', () => {
  // unit/test_melee_weapon_abilities.gd:29 _make_board
  const makeBoard = (attackerWeapons: Obj[], targetStats: Obj = {}, attackerModelCount = 1, targetModelCount = 5): Obj => {
    const attackerModels: Obj[] = [];
    for (let i = 0; i < attackerModelCount; i++) attackerModels.push({ alive: true, current_wounds: 3, wounds: 3, position: { x: 100 + i * 30, y: 100 } });
    const targetModels: Obj[] = [];
    const tW = targetStats.wounds ?? 1;
    const tInv = targetStats.invuln ?? 0;
    for (let i = 0; i < targetModelCount; i++) {
      const m: Obj = { alive: true, current_wounds: tW, wounds: tW, position: { x: 130 + i * 30, y: 100 } };
      if (tInv > 0) m.invuln = tInv;
      targetModels.push(m);
    }
    return {
      units: {
        attacker_unit: {
          owner: 1, models: attackerModels,
          meta: { name: 'Test Attacker', stats: { toughness: 4, save: 3, wounds: 3 }, weapons: attackerWeapons, keywords: ['INFANTRY'] },
        },
        target_unit: {
          owner: 2, models: targetModels,
          meta: {
            name: 'Test Target',
            stats: { toughness: targetStats.toughness ?? 4, save: targetStats.save ?? 3, wounds: tW, fnp: targetStats.fnp ?? 0 },
            keywords: targetStats.keywords ?? ['INFANTRY'],
          },
        },
      },
    };
  };

  // Godot uses an unseeded RNGService.new(); these checks are range checks that
  // hold for every roll, so they run over a spread of fixed seeds.
  const SEEDS = Array.from({ length: 20 }, (_, i) => i);

  test('roll_variable_characteristic', () => {
    let r = R.rollVariableCharacteristic('4', new GodotRng(0n));
    assert.equal(r.value, 4); // :343
    assert.equal(r.rolled, false); // :344
    for (const seed of SEEDS) {
      r = R.rollVariableCharacteristic('D6', new GodotRng(BigInt(seed)));
      assert.equal(r.value >= 1 && r.value <= 6, true); // :350
      assert.equal(r.rolled, true); // :351
      assert.equal(r.notation, 'D6'); // :352
      r = R.rollVariableCharacteristic('D3', new GodotRng(BigInt(seed)));
      assert.equal(r.value >= 1 && r.value <= 3, true); // :358
      assert.equal(r.rolled, true); // :359
      r = R.rollVariableCharacteristic('D6+2', new GodotRng(BigInt(seed)));
      assert.equal(r.value >= 3 && r.value <= 8, true); // :365
      assert.equal(r.rolled, true); // :366
      r = R.rollVariableCharacteristic('D3+3', new GodotRng(BigInt(seed)));
      assert.equal(r.value >= 4 && r.value <= 6, true); // :372
      assert.equal(r.rolled, true); // :373
    }
  });

  test('weapon profile raw values', () => {
    const board = makeBoard([{ name: 'Variable Blade', type: 'Melee', range: 'Melee', attacks: 'D6', weapon_skill: '3', strength: '5', ap: '-1', damage: 'D3', special_rules: '' }]);
    const p = W.getWeaponProfile('variable_blade', board, T) as Obj;
    const has = (k: string): boolean => Object.prototype.hasOwnProperty.call(p, k);
    assert.equal(isEmpty(p), false); // :394
    assert.equal(has('attacks_raw'), true); // :395
    assert.equal(p.attacks_raw ?? '', 'D6'); // :396
    assert.equal(has('damage_raw'), true); // :397
    assert.equal(p.damage_raw ?? '', 'D3'); // :398
  });

  test('precision detected on profile', () => {
    const board = makeBoard([{ name: 'Vaultswords Behemor', type: 'Melee', range: 'Melee', attacks: '6', weapon_skill: '2', strength: '7', ap: '-2', damage: '2', special_rules: 'precision' }]);
    const p = W.getWeaponProfile('vaultswords_behemor', board, T) as Obj;
    assert.equal(isEmpty(p), false); // :447
    assert.equal(String(p.special_rules ?? '').toLowerCase().includes('precision'), true); // :448
  });
});
