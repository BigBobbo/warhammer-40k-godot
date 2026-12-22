// Parity for the rules leaf kernels (checklist 2.1: dice, weapons, model stats,
// attached units, unit abilities, stat thresholds) against Godot.
//
// Oracle: test/fixtures/godot-rules-kernels.json.gz, written by
//   godot --headless --path 40k -s tools/parity/export_rules_kernels_goldens.gd -- --out=<file>
//   gzip -9 -n -c <file> > test/fixtures/godot-rules-kernels.json.gz
// (from a clean 40k/ tree; the header records the commit). Every army in
// 40k/armies is loaded by Godot's ArmyListManager; the loaded units are the
// INPUT here, so this test does not depend on the army-loader port.
// Queries run in the exporter's order on a fresh copy of the input, because
// get_unit_weapons stamps loadouts in place and get_weapon_profile can append
// keywords in place (D-CAT-3): the board after the queries is compared too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readGolden, plain, assertGoldenEqual } from './support/godot-golden.ts';
import type { Golden } from './support/godot-golden.ts';
import { GENERATED_DIR } from '../src/data/build.ts';
import { LoadoutResolver } from '../src/data/loadout/index.ts';
import type { LoadoutContext, LegacyWeaponTables, LoadoutIndex } from '../src/data/loadout/index.ts';
import { GodotRng } from '../src/rng/index.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import { createContext } from '../src/engine/index.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import * as R from '../src/rules/index.ts';
import * as W from '../src/weapons/index.ts';
import type { DiceRng } from '../src/rules/index.ts';

type Obj = { [k: string]: any };

const G = readGolden('godot-rules-kernels.json.gz') as Obj;
const P = plain(G) as Obj;
const gen = G.generated as Obj;
const genP = P.generated as Obj;
const genJson = (name: string): any => JSON.parse(readFileSync(GENERATED_DIR + name, 'utf8'));
const legacy = genJson('loadout-legacy-weapons.json') as LegacyWeaponTables;
const index = genJson('loadout-index.json') as LoadoutIndex;
const freshCtx = (): LoadoutContext => ({ resolver: new LoadoutResolver(index, { edition: 11 }), legacy });

const eq = (actual: unknown, golden: Golden, what: string): void => {
  assertGoldenEqual(actual, golden, what);
};

/** A GodotRng that logs every draw like 40k/tools/parity/attack_golden_rng.gd. */
class RecordingRng implements DiceRng {
  readonly rng: GodotRng;
  readonly calls: unknown[][] = [];
  constructor(seed: number) {
    this.rng = new GodotRng(BigInt(seed));
  }
  rollD6(count: number): number[] {
    const v = this.rng.rollD6(count);
    this.calls.push(['roll_d6', count, v.slice()]);
    return v;
  }
  randiRange(from: number, to: number): number {
    const v = this.rng.randiRange(from, to);
    this.calls.push(['randi_range', from, to, v]);
    return v;
  }
  randi(): number {
    const v = this.rng.randi();
    this.calls.push(['randi', v]);
    return v;
  }
  randf(): number {
    const v = this.rng.randf();
    this.calls.push(['randf', v]);
    return v;
  }
  randfRange(from: number, to: number): number {
    const v = this.rng.randfRange(from, to);
    this.calls.push(['randf_range', from, to, v]);
    return v;
  }
  /** Godot prints rng.state as a signed int64. */
  get stateText(): string {
    return BigInt.asIntN(64, this.rng.state).toString();
  }
}

test('oracle header: 11e, clean Godot tree', () => {
  assert.equal(P.format_name, 'w40k-rules-kernels-goldens');
  assert.equal(P.edition, 11);
  assert.ok(!String(P.git_commit).endsWith('-dirty'), `golden from a dirty tree: ${P.git_commit}`);
  assert.equal(P.armies.length, 17);
});

// ---------------------------------------------------------------- generated

test('weapon stat parsing: notation, range, stat, AP, damage, special rules', () => {
  for (const n of Object.keys(genP.parse)) {
    const g = gen.parse[n];
    eq(W.parseDiceNotation(n), g.dice_notation, `dice_notation ${JSON.stringify(n)}`);
    eq(W.parseRange(n), g.range, `range ${JSON.stringify(n)}`);
    eq(W.parseStatValue(n), g.stat, `stat ${JSON.stringify(n)}`);
    eq(W.parseApValue(n), g.ap, `ap ${JSON.stringify(n)}`);
    eq(W.parseDamage(n), g.damage, `damage ${JSON.stringify(n)}`);
    eq(W.validateWeaponSpecialRules(n), g.validate_special_rules, `validate ${JSON.stringify(n)}`);
  }
  for (const [i, [input]] of (genP.parse_weapon_stats as [Obj, Obj][]).entries()) {
    eq(W.parseWeaponStats(input), gen.parse_weapon_stats[i][1], `parse_weapon_stats #${i}`);
  }
});

test('roll_variable_characteristic: values and every RNG draw', () => {
  let n = 0;
  for (const notation of Object.keys(genP.roll_variable_characteristic)) {
    for (const [i, c] of (genP.roll_variable_characteristic[notation] as Obj[]).entries()) {
      const rng = new RecordingRng(c.seed);
      const r = R.rollVariableCharacteristic(notation, rng);
      const what = `${JSON.stringify(notation)} seed ${c.seed}`;
      eq(r, gen.roll_variable_characteristic[notation][i].result, what);
      eq(rng.calls, gen.roll_variable_characteristic[notation][i].rng.calls, `${what} draws`);
      assert.equal(rng.stateText, c.rng.state, `${what} final PCG state`);
      n++;
    }
  }
  assert.ok(n >= 150);
  // D-DICE-1 pinned: Godot does not roll "2D6+2" attacks.
  assert.deepEqual(R.rollVariableCharacteristic('2D6+2', new GodotRng(1n)), { value: 262, rolled: false, notation: '', roll: 0 });
});

test('roll_sustained_hits: values and every RNG draw', () => {
  for (const [i, c] of (genP.roll_sustained_hits as Obj[]).entries()) {
    const rng = new RecordingRng(c.seed);
    const r = R.rollSustainedHits(c.crits, c.data, rng);
    const what = `sustained ${JSON.stringify(c.data)} x${c.crits} seed ${c.seed}`;
    eq(r, gen.roll_sustained_hits[i].result, what);
    eq(rng.calls, gen.roll_sustained_hits[i].rng.calls, `${what} draws`);
    assert.equal(rng.stateText, c.rng.state, `${what} state`);
  }
});

test('both D3 conventions draw like Godot (and differ from each other)', () => {
  let differ = 0;
  for (const c of genP.d3 as Obj[]) {
    const a = new GodotRng(BigInt(c.seed));
    const b = new GodotRng(BigInt(c.seed));
    const va: number[] = [];
    const vb: number[] = [];
    for (let k = 0; k < 6; k++) {
      va.push(R.rollD3FromD6(a).value);
      vb.push(R.rollD3Range(b));
    }
    assert.deepEqual(va, c.from_d6, `from_d6 seed ${c.seed}`);
    assert.deepEqual(vb, c.randi_range, `randi_range seed ${c.seed}`);
    assert.equal(BigInt.asIntN(64, a.state).toString(), c.state_a);
    assert.equal(BigInt.asIntN(64, b.state).toString(), c.state_b);
    if (va.join() !== vb.join()) differ++;
  }
  assert.ok(differ > 0, 'the two conventions must not be interchangeable');
  // ceil(d6/2) == ((d6-1)/2)+1 for every face; the codex helper uses the former.
  for (let d = 1; d <= 6; d++) assert.equal(R.d3FromD6(d), Math.ceil(d / 2));
  const x = new GodotRng(5n);
  const y = new GodotRng(5n);
  assert.deepEqual(R.rollDiceCodex(x, 4, 3), y.rollD6(4).map((d) => Math.ceil(d / 2)));
});

test('AbilityRegistry: parse_token, parse_special_rules, from_weapon, to_display_string, validate', () => {
  for (const t of Object.keys(genP.parse_token)) eq(W.parseToken(t), gen.parse_token[t], `parse_token ${JSON.stringify(t)}`);
  for (const s of Object.keys(genP.parse_special_rules)) eq(W.parseSpecialRules(s), gen.parse_special_rules[s], `parse_special_rules ${JSON.stringify(s)}`);
  for (const [i, c] of (genP.from_weapon as Obj[]).entries()) {
    const ab = W.fromWeapon(c.weapon);
    const g = gen.from_weapon[i];
    eq(ab, g.abilities, `from_weapon #${i}`);
    eq(W.toDisplayString(ab), g.display, `display #${i}`);
    eq(W.hasAbility(ab, 'lethal_hits'), g.has_lethal, `has_ability #${i}`);
    eq(W.getParam(ab, 'melta', 'x', -1), g.melta_x, `get_param melta #${i}`);
    eq(W.getParam(ab, 'sustained_hits', 'dice', 'none'), g.sustained_dice, `get_param dice #${i}`);
  }
  for (const [i, [input]] of (genP.to_display_string as [unknown[], string][]).entries()) {
    eq(W.toDisplayString(input), gen.to_display_string[i][1], `to_display_string #${i}`);
  }
  for (const [i, [text]] of (genP.validate as [string, string[]][]).entries()) {
    eq(W.validate(JSON.parse(text)), gen.validate[i][1], `validate ${text}`);
  }
});

test('AbilityRegistry: keyword scoping (24.01) and BLAST / CLEAVE dice', () => {
  const entries = genP.scoping.entries as Obj[];
  for (const [i, c] of (genP.scoping.cases as Obj[]).entries()) {
    eq(entries.map((e) => W.entryAppliesToTarget(e, c.keywords)), gen.scoping.cases[i].entry_applies, `entry_applies ${JSON.stringify(c.keywords)}`);
    eq(W.abilitiesVsTarget([...entries, 'junk'], c.keywords), gen.scoping.cases[i].abilities_vs_target, `abilities_vs_target ${JSON.stringify(c.keywords)}`);
  }
  for (const [x, n, blast, cleave1, cleave0] of genP.blast_cleave_dice as number[][]) {
    assert.equal(W.blastBonusDice(x, n), blast, `blast ${x} ${n}`);
    assert.equal(W.cleaveBonusDice(x, n, true), cleave1, `cleave ${x} ${n}`);
    assert.equal(W.cleaveBonusDice(x, n, false), cleave0, `cleave split ${x} ${n}`);
  }
});

test('string parsers, weapon ids, save / snap thresholds, shooting-type stamp', () => {
  for (const t of Object.keys(genP.string_parsers)) {
    const g = gen.string_parsers[t];
    eq(W.parseSustainedHitsFromString(t), g.sustained, `sustained ${JSON.stringify(t)}`);
    eq(W.parseAntiKeywordsFromString(t), g.anti, `anti ${JSON.stringify(t)}`);
    eq(W.parseConversionFromString(t), g.conversion, `conversion ${JSON.stringify(t)}`);
  }
  for (const [name, type, id] of genP.generate_weapon_id as string[][]) assert.equal(W.generateWeaponId(name, type), id, `${name}/${type}`);
  for (const [i, [base, ap, cover, inv]] of (genP.save_needed as [number, number, boolean, number, Obj][]).entries()) {
    eq(R.calculateSaveNeeded(base, ap, cover, inv), gen.save_needed[i][4], `save ${base} ${ap} ${cover} ${inv}`);
  }
  for (const [t, out] of genP.snap_crit as number[][]) assert.equal(R.snapCriticalHitThreshold11e(t), out);
  for (const [i, [assignments, action]] of (genP.stamp_shooting_type as [unknown[], Obj][]).entries()) {
    eq(R.stampShootingType(assignments, action), gen.stamp_shooting_type[i][2], `stamp #${i}`);
  }
});

test('one-shot bookkeeping, damaged profile, highest toughness, unit abilities', () => {
  for (const [i, c] of (genP.one_shot as Obj[]).entries()) {
    const g = gen.one_shot[i];
    eq([W.hasFiredOneShot(c.unit, 'm0', 'rokkit_ranged'), W.hasFiredOneShot(c.unit, 'm1', 'rokkit_ranged'), W.hasFiredOneShot(c.unit, 'm0', 'other')], g.has_fired, `has_fired #${i}`);
    eq(W.markOneShotFiredDiffs('U_X', c.unit, 'm0', 'rokkit_ranged'), g.mark_m0_rokkit, `mark m0 rokkit #${i}`);
    eq(W.markOneShotFiredDiffs('U_X', c.unit, 'm0', 'other'), g.mark_m0_other, `mark m0 other #${i}`);
    eq(W.markOneShotFiredDiffs('U_X', c.unit, 'm1', 'rokkit_ranged'), g.mark_m1_rokkit, `mark m1 rokkit #${i}`);
  }
  for (const [i, [u]] of (genP.damaged_profile as [Obj, boolean][]).entries()) eq(R.isDamagedProfileActive(u), gen.damaged_profile[i][1], `damaged #${i}`);
  for (const [i, [u]] of (genP.highest_toughness as [Obj, number][]).entries()) eq(R.unitHighestToughness(u), gen.highest_toughness[i][1], `toughness #${i}`);
  for (const [i, [u]] of (genP.unit_abilities as [Obj, ...boolean[]][]).entries()) {
    eq([R.unitHas(u, 'stealth'), R.unitHas(u, 'STEALTH'), R.unitHas(u, 'lone operative'), R.hasDatasheetAbility(u, 'Stealth'), R.isSuperHeavyWalker(u)], gen.unit_abilities[i].slice(1), `unit abilities #${i}`);
  }
});

// ---------------------------------------------------------------- per weapon

const PROFILE_PREDICATES: { [name: string]: (wid: string, board: Obj, t: W.WeaponTables) => unknown } = {
  is_pistol_weapon: W.isPistolWeapon,
  is_assault_weapon: W.isAssaultWeapon,
  is_heavy_weapon: W.isHeavyWeapon,
  is_one_shot_weapon: W.isOneShotWeapon,
  is_lance_weapon: W.isLanceWeapon,
  has_extra_attacks: W.hasExtraAttacks,
  get_melta_value: W.getMeltaValue,
  is_melta_weapon: W.isMeltaWeapon,
  get_rapid_fire_value: W.getRapidFireValue,
  is_rapid_fire_weapon: W.isRapidFireWeapon,
  has_precision: W.hasPrecision,
  get_anti_keyword_data: W.getAntiKeywordData,
  has_anti_keyword: W.hasAntiKeyword,
  get_conversion_threshold: W.getConversionThreshold,
  has_conversion: W.hasConversion,
  is_blast_weapon: W.isBlastWeapon,
  get_cleave_value: W.getCleaveValue,
  has_ignores_cover: W.hasIgnoresCover,
  is_torrent_weapon: W.isTorrentWeapon,
  is_hazardous_weapon: W.isHazardousWeapon,
  hunter_profile_target_keywords: W.hunterProfileTargetKeywords,
  get_sustained_hits_display: W.getSustainedHitsDisplay,
  has_lethal_hits: (w, b, t) => W.hasLethalHits(w, b, {}, t),
  get_sustained_hits_value: (w, b, t) => W.getSustainedHitsValue(w, b, {}, t),
  has_sustained_hits: (w, b, t) => W.hasSustainedHits(w, b, {}, t),
  has_devastating_wounds: (w, b, t) => W.hasDevastatingWounds(w, b, {}, t),
  has_twin_linked: (w, b, t) => W.hasTwinLinked(w, b, {}, t),
};
const TARGET_PREDICATES: { [name: string]: (wid: string, board: Obj, target: Obj, t: W.WeaponTables) => unknown } = {
  has_lethal_hits: W.hasLethalHits,
  get_sustained_hits_value: W.getSustainedHitsValue,
  has_sustained_hits: W.hasSustainedHits,
  has_devastating_wounds: W.hasDevastatingWounds,
  has_twin_linked: W.hasTwinLinked,
};
const SCOPE_TOKENS = ['lethal hits', 'sustained hits', 'devastating wounds', 'twin-linked', 'anti', 'melta'];

/** The exporter's per-weapon record, computed in the same order. */
function weaponRecord(wid: string, board: Obj, tables: W.WeaponTables, targets: string[] | null): Obj {
  const w: Obj = { profile: W.getWeaponProfile(wid, board, tables) };
  for (const [name, f] of Object.entries(PROFILE_PREDICATES)) w[name] = f(wid, board, tables);
  w.scope = Object.fromEntries(SCOPE_TOKENS.map((tok) => [tok, W.getWeaponAbilityScope(wid, board, tok, tables)]));
  if (targets) {
    const vs: Obj = {};
    for (const tid of targets) {
      const t = board.units[tid];
      const r: Obj = {};
      for (const [name, f] of Object.entries(TARGET_PREDICATES)) r[name] = f(wid, board, t, tables);
      r.can_target = W.weaponProfileCanTarget(wid, t, board, tables);
      r.crit_wound = R.getCriticalWoundThreshold(wid, t, board, R.defaultRulesDeps(tables));
      r.blast_bonus = W.calculateBlastBonus(wid, t, board, tables);
      r.blast_minimum = [W.calculateBlastMinimum(wid, 1, t, board, tables), W.calculateBlastMinimum(wid, 4, t, board, tables)];
      vs[tid] = r;
    }
    w.vs = vs;
  }
  return w;
}

test('synthetic weapons: get_weapon_profile + every predicate (incl. the in-place keywords append)', () => {
  const sw = genP.synthetic_weapons as Obj;
  const board = structuredClone(sw.board);
  const out: Obj = {};
  const targets = Object.keys(board.units).filter((k) => k.startsWith('ZT_'));
  assert.ok(targets.includes('ZT_LD') && targets.includes('ZT_BG'));
  for (const wid of sw.ids as string[]) out[wid] = weaponRecord(wid, board, { legacy }, targets);
  for (const wid of sw.ids as string[]) eq(out[wid], gen.synthetic_weapons.results[wid], `synthetic ${wid}`);
  eq(board, gen.synthetic_weapons.board_after, 'board after the queries (D-CAT-3)');
  // The Anti-X attached-unit union (19.03): the bodyguard is crit-wounded on 2+ via its PSYKER leader.
  assert.equal(out.psy_gun_ranged.vs.ZT_BG.crit_wound, 2);
  assert.equal(out.psy_gun_ranged.vs.ZT_INF.crit_wound, 4);
  assert.equal(out.orb_gun_ranged.vs.ZT_VEH.crit_wound, 6);
  assert.equal(out.orb_gun_ranged.vs.ZT_INF.crit_wound, 2);
});

// ---------------------------------------------------------------- armies

const UNIT_WEAPON_HELPERS: { [name: string]: (uid: string, board: Obj, ctx: LoadoutContext) => unknown } = {
  unit_has_pistol_weapons: W.unitHasPistolWeapons,
  get_unit_pistol_weapons: W.getUnitPistolWeapons,
  unit_has_assault_weapons: W.unitHasAssaultWeapons,
  get_unit_assault_weapons: W.getUnitAssaultWeapons,
  unit_has_heavy_weapons: W.unitHasHeavyWeapons,
  get_unit_heavy_weapons: W.getUnitHeavyWeapons,
  unit_has_torrent_weapons: W.unitHasTorrentWeapons,
  get_unit_torrent_weapons: W.getUnitTorrentWeapons,
  unit_has_non_pistol_weapons: W.unitHasNonPistolWeapons,
};

function unitKey(units: Obj, u: Obj): string | null {
  for (const k of Object.keys(units)) if (units[k] === u) return k;
  return null;
}

for (const [ai, armyP] of (P.armies as Obj[]).entries()) {
  test(`army ${armyP.name}: unit weapons, unit helpers, model stats, attached, abilities`, () => {
    const armyG = G.armies[ai] as Obj;
    const units = structuredClone(armyP.units) as Obj;
    const board = { units };
    const ctx = freshCtx();
    // has_stealth_ability's codex half: feed Godot's recorded codex answers through the hook.
    const codexAnswer = new Map<Obj, boolean>();
    const codex = new CodexHooks().register('grants_stealth', (_env, unit) => codexAnswer.get(unit as Obj) ?? false, 'golden');
    const env: HookEnv = { ctx: createContext({ registry: new PhaseRegistry(), codex }), state: board };
    for (const uid of Object.keys(units)) {
      const rec = armyP.unit_results[uid];
      if (!rec) continue;
      const u = units[uid];
      const g = armyG.unit_results[uid] as Obj;
      const r: Obj = {};
      r.unit_weapons = W.getUnitWeapons(uid, board, ctx);
      r.melee_weapons = W.getUnitMeleeWeapons(uid, board, ctx);
      for (const [name, f] of Object.entries(UNIT_WEAPON_HELPERS)) r[name] = f(uid, board, ctx);
      r.filter_fired_one_shot_weapons = W.filterFiredOneShotWeapons(uid, r.unit_weapons, board, ctx);
      r.is_monster_or_vehicle = W.isMonsterOrVehicle(u);
      r.big_guns_never_tire_applies = W.bigGunsNeverTireApplies(u);
      r.big_guns_never_tire_active = W.bigGunsNeverTireActive(u);
      r.unit_has_keyword = Object.fromEntries(Object.keys(rec.unit_has_keyword).map((k) => [k, W.unitHasKeyword(u, k)]));
      r.count_alive_models = W.countAliveModels(u);
      r.attached_unit_alive_model_count = R.attachedUnitAliveModelCount(uid, board);
      r.attached_unit_target_id = R.attachedUnitTargetId(uid, board);
      r.is_attached_character = R.isAttachedCharacter(uid, board);
      r.attached_unit_component_ids = R.attachedUnitComponentIds(uid, board);
      r.attached_character_ids = R.attachedCharacterIds(uid, board);
      r.attached_unit_models = R.attachedUnitModels(uid, board).map((m) => String(m.id ?? ''));
      r.cam_attached_unit_keywords = R.attachedUnitKeywords(uid, board);
      r.unit_highest_toughness = R.unitHighestToughness(u);
      r.attached_unit_toughness = R.getAttachedUnitToughness(u, board);
      r.is_damaged_profile_active = R.isDamagedProfileActive(u);
      codexAnswer.set(u, (rec.codex_grants_stealth as boolean[]).some(Boolean));
      r.has_stealth_ability = R.hasStealthAbility(u, R.defaultRulesDeps(), env);
      r.codex_grants_stealth = rec.codex_grants_stealth; // recorded input, not recomputed
      r.is_super_heavy_walker = R.isSuperHeavyWalker(u);
      r.unit_abilities = Object.fromEntries(Object.keys(rec.unit_abilities).map((n) => [n, [R.unitHas(u, n), R.hasDatasheetAbility(u, n)]]));
      r.models = (u.models as Obj[]).map((m) => ({
        label: R.getModelDisplayLabel(m, u),
        effective_stats: R.getModelEffectiveStats(u, m),
        bs: [R.getModelEffectiveBs(m, u, { bs: 3 }), R.getModelEffectiveBs(m, u, {})],
        ws: [R.getModelEffectiveWs(m, u, { ws: 2 }), R.getModelEffectiveWs(m, u, {})],
        save: [R.getModelEffectiveSave(m, u, 3), R.getModelEffectiveSave(m, u, 7)],
        invuln: [R.getModelEffectiveInvuln(m, u, 0), R.getModelEffectiveInvuln(m, u, 5)],
      }));
      r.model_stats_empty_model = [R.getModelEffectiveStats(u, {}), R.getModelEffectiveBs({}, u, { bs: 2 }), R.getModelEffectiveInvuln({}, u, 0)];
      const bearers: Obj = {};
      for (const bid of [...Object.keys(r.unit_weapons), 'm0@fd7', 'missing_unit:m0', ':m0', 'nope']) {
        const bm = R.resolveBearerModel(u, bid, board);
        const bu = R.resolveBearerUnit(u, bid, board);
        bearers[bid] = [Object.keys(bm).length ? (bm.id ?? null) : null, unitKey(units, bu)];
      }
      r.bearers = bearers;
      eq(r, g, `${armyP.name} unit ${uid}`);
    }
  });

  test(`army ${armyP.name}: every weapon id through get_weapon_profile and the keyword predicates`, () => {
    const armyG = G.armies[ai] as Obj;
    const units = structuredClone(armyP.units) as Obj;
    const board = { units };
    const ctx = freshCtx();
    for (const uid of Object.keys(units)) if (armyP.unit_results[uid]) W.getUnitWeapons(uid, board, ctx); // stamp like the exporter did first
    const targets = Object.keys(units).filter((k) => k.startsWith('ZT_'));
    let n = 0;
    for (const wid of armyP.weapon_ids as string[]) {
      eq(weaponRecord(wid, board, { legacy }, targets), armyG.weapons[wid], `${armyP.name} weapon ${JSON.stringify(wid)}`);
      n++;
    }
    assert.ok(n > 4);
  });
}

test('mega board: first-match profile lookup across every army (D-CAT-2)', () => {
  const board = { units: structuredClone(P.mega.units) };
  let n = 0;
  for (const wid of P.mega.weapon_ids as string[]) {
    eq(W.getWeaponProfile(wid, board, { legacy }), G.mega.profiles[wid], `mega ${JSON.stringify(wid)}`);
    n++;
  }
  assert.ok(n > 500, `only ${n} ids`);
});
