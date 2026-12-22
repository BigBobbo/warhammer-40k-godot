// Parity: checklist 2.1 effects/modifiers share against Godot.
// Fixture: test/fixtures/godot-effects-modifiers-goldens.json.gz, written by
//   godot --headless --path 40k -s tools/parity/export_effects_modifiers_goldens.gd -- --require-clean --out=<file>
// then gzip -9 -n. Every value Godot returned is compared bit-exactly (ints vs
// floats, key order). Functions the port does not own (weapon profiles,
// AbilityRegistry, engagement / LoS / range queries, …) answer from the
// per-case `deps` Godot recorded; asking anything not recorded throws.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertGoldenEqual, GoldenFloat, plain, readGolden } from './support/godot-golden.ts';
import type { Golden } from './support/godot-golden.ts';
import { GodotRng } from '../src/rng/index.ts';
import { GodotFloat } from '../src/rng/godot-hash.ts';
import * as E from '../src/effects/index.ts';
import * as L from '../src/rules/modifier-ledger.ts';
import { attackIgnoresCover, collectHitContext11e, heavyApplies11e, ModifierStack, plungingFireApplies, DICE_ROLL_TYPES } from '../src/rules/modifier-stack.ts';
import { applyHitModifiers, applyWoundModifiers, HitModifier, nonCritHitRerollBits, REROLL_HITS_SCOPE_NON_CRIT, WoundModifier } from '../src/rules/modifiers.ts';
import { evaluateHitRoll, evaluateWoundRoll, hitProbability, saveProbability, woundProbability, woundThreshold } from '../src/attack/sequence.ts';
import { attackIdentityKey, gatherIdenticalAttacks, NON_RESOLUTION_ABILITIES } from '../src/attack/gather.ts';
import * as T from '../src/rules/thresholds.ts';
import * as K from '../src/rules/attack-keywords.ts';
import * as W from '../src/weapons/parse.ts';
import { parseConversionFromString } from '../src/weapons/keywords.ts';
import { rollVariableCharacteristic } from '../src/rules/dice.ts';
import { unitHasCover11e } from '../src/geometry/terrain.ts';

type G = { [k: string]: Golden };
type O = { [k: string]: any };

const GOLD = readGolden('godot-effects-modifiers-goldens.json.gz') as G;
const sec = (name: string): G => GOLD[name] as G;
const P = (g: Golden): any => plain(g);

/** A golden value with Godot floats as compat GodotFloat (so str() prints "3.0"). */
function typed(g: Golden): any {
  if (g instanceof GoldenFloat) return new GodotFloat(g.value);
  if (Array.isArray(g)) return g.map(typed);
  if (g !== null && typeof g === 'object') {
    const o: O = {};
    for (const k of Object.keys(g)) o[k] = typed((g as G)[k]);
    return o;
  }
  return g;
}

function lookup(table: any, key: string, what: string): any {
  if (!Object.hasOwn(table, key)) throw new Error(`${what}: no recorded answer for ${JSON.stringify(key)}`);
  return table[key];
}

test('fixture header: 11e, Godot 4.4, clean commit, codex-free context', () => {
  assert.equal(GOLD.format, 'w40k-effects-modifiers-goldens');
  assert.equal(GOLD.version, 1);
  assert.equal(GOLD.edition, 11);
  assert.match(GOLD.godot_version as string, /^4\.4/);
  assert.match(GOLD.git_commit as string, /^[0-9a-f]{40}$/, 'exported from a clean tree (--require-clean)');
  assertGoldenEqual({ terrain_manager: true, terrain_features: 0, character_attachment_manager: true }, GOLD.context, 'context');
});

// ── effects ──────────────────────────────────────────────────────────────────

test('effects: apply_effects + get_flag_names_for_effects (every effect type, scope, keyword, weapon filter)', () => {
  const cases = sec('effects_apply').cases as G[];
  assert.ok(cases.length > 600);
  for (const c of cases) {
    const effects = P(c.effects);
    assertGoldenEqual(E.applyEffects(effects, P(c.unit_id)), c.diffs, `apply ${JSON.stringify(effects)}`);
    assertGoldenEqual(E.getFlagNamesForEffects(effects), c.flag_names, `flag names ${JSON.stringify(effects)}`);
  }
});

test('effects: clear_effects / clear_all_effect_flags (in place, and as remove diffs)', () => {
  const cases = sec('effects_clear').cases as G[];
  for (const c of cases) {
    const effects = P(c.effects);
    const flags = P(c.flags);
    const changes = E.clearEffectsChanges(effects, 'U_C', flags);
    assert.deepEqual(flags, P(c.flags), 'the diff form does not touch the flags');
    const after = structuredClone(flags);
    E.clearEffects(effects, 'U_C', after);
    assertGoldenEqual(after, c.after, `clear ${JSON.stringify(effects)}`);
    // the remove diffs erase exactly what clear_effects erased
    const viaDiffs = structuredClone(flags);
    for (const ch of changes) delete viaDiffs[ch.path.split('.').slice(3).join('.')];
    assertGoldenEqual(viaDiffs, c.after, 'clear via diffs');
    for (const ch of changes) assert.match(ch.path, /^units\.U_C\.flags\./);
    const all = structuredClone(flags);
    E.clearAllEffectFlags(all);
    assertGoldenEqual(all, c.after_all, 'clear_all_effect_flags');
    const all2 = structuredClone(flags);
    for (const ch of E.clearAllEffectFlagsChanges('U_C', flags)) delete all2[ch.path.slice('units.U_C.flags.'.length)];
    assertGoldenEqual(all2, c.after_all, 'clear_all via diffs');
  }
});

const QUERIES: { [k: string]: (u: O) => unknown } = {
  has_effect_invuln: E.hasEffectInvuln,
  get_effect_invuln: (u) => E.getEffectInvuln(u),
  get_effect_invuln_source: E.getEffectInvulnSource,
  has_effect_cover: E.hasEffectCover,
  has_effect_stealth: E.hasEffectStealth,
  has_effect_fnp: E.hasEffectFnp,
  get_effect_fnp: E.getEffectFnp,
  has_effect_fnp_psychic_mortal: E.hasEffectFnpPsychicMortal,
  get_effect_fnp_psychic_mortal: E.getEffectFnpPsychicMortal,
  has_effect_precision_melee: E.hasEffectPrecisionMelee,
  has_effect_precision_ranged: E.hasEffectPrecisionRanged,
  has_effect_lethal_hits: E.hasEffectLethalHits,
  has_effect_sustained_hits: E.hasEffectSustainedHits,
  has_effect_devastating_wounds: E.hasEffectDevastatingWounds,
  has_effect_ignores_cover: E.hasEffectIgnoresCover,
  has_effect_plus_one_hit: E.hasEffectPlusOneHit,
  has_effect_minus_one_hit: E.hasEffectMinusOneHit,
  has_effect_plus_one_wound: E.hasEffectPlusOneWound,
  has_effect_minus_one_wound: E.hasEffectMinusOneWound,
  has_effect_minus_one_wound_defense: (u) => E.hasEffectMinusOneWoundDefense(u),
  has_effect_minus_one_hit_defense_melee: E.hasEffectMinusOneHitDefenseMelee,
  has_effect_worsen_ap: E.hasEffectWorsenAp,
  get_effect_worsen_ap: (u) => E.getEffectWorsenAp(u),
  has_effect_improve_ap: E.hasEffectImproveAp,
  get_effect_improve_ap: E.getEffectImproveAp,
  'get_effect_improve_ap_scoped.melee': (u) => E.getEffectImproveApScoped(u, 'melee'),
  'get_effect_improve_ap_scoped.ranged': (u) => E.getEffectImproveApScoped(u, 'ranged'),
  'get_effect_improve_ap_scoped.all': (u) => E.getEffectImproveApScoped(u, 'all'),
  get_effect_grant_rapid_fire: E.getEffectGrantRapidFire,
  has_effect_grant_blast: E.hasEffectGrantBlast,
  has_effect_lance: E.hasEffectLance,
  get_effect_plus_attacks_vs_psyker: E.getEffectPlusAttacksVsPsyker,
  has_effect_minus_damage: E.hasEffectMinusDamage,
  get_effect_minus_damage: (u) => E.getEffectMinusDamage(u),
  has_effect_crit_hit_on: E.hasEffectCritHitOn,
  get_effect_crit_hit_on: E.getEffectCritHitOn,
  has_effect_fall_back_and_shoot: (u) => E.hasEffectFallBackAndShoot(u),
  has_effect_fall_back_and_charge: (u) => E.hasEffectFallBackAndCharge(u),
  has_effect_advance_and_charge: (u) => E.hasEffectAdvanceAndCharge(u),
  has_effect_advance_and_shoot: (u) => E.hasEffectAdvanceAndShoot(u),
  has_effect_reroll_charge: (u) => E.hasEffectRerollCharge(u),
  has_effect_reroll_advance: (u) => E.hasEffectRerollAdvance(u),
  has_effect_counts_as_10: E.hasEffectCountsAs10,
  get_effect_plus_charge: E.getEffectPlusCharge,
  has_effect_flat_advance: E.hasEffectFlatAdvance,
  has_effect_auto_advance_6: E.hasEffectAutoAdvance6,
  has_effect_plus_attacks: E.hasEffectPlusAttacks,
  get_effect_plus_attacks: E.getEffectPlusAttacks,
  has_any_effect_flag: E.hasAnyEffectFlag,
};

test('effects: every query helper over 500 generated flag sets (codex-free: no hooks)', () => {
  const cases = sec('effects_query').cases as G[];
  let checked = 0;
  for (const c of cases) {
    const unit = P(c.unit);
    const q = c.q as G;
    for (const name of Object.keys(q)) {
      if (name === 'weapon_filters') continue;
      const fn = lookup(QUERIES, name, 'query');
      assertGoldenEqual(fn(unit), q[name], `${name}(${JSON.stringify(unit.flags)})`);
      checked++;
    }
    for (const row of q.weapon_filters as Golden[][]) {
      const [flag, weapon, filter, applies] = row;
      assertGoldenEqual(E.getWeaponFilterForFlag(unit, flag as string), filter, 'get_weapon_filter_for_flag');
      assertGoldenEqual(E.effectAppliesToWeapon(unit, flag as string, weapon as string), applies, 'effect_applies_to_weapon');
    }
  }
  assert.equal(Object.keys(QUERIES).length, Object.keys((cases[0].q as G)).length - 1, 'every Godot query is mapped');
  assert.ok(checked > 20000);
});

test('effects: classification + get_all_persistent_flag_names', () => {
  const s = sec('effects_classify');
  for (const [t, instant, persistent] of s.rows as Golden[][]) {
    assert.equal(E.isInstantEffect(t as string), instant, `is_instant ${t}`);
    assert.equal(E.isPersistentEffect(t as string), persistent, `is_persistent ${t}`);
  }
  assertGoldenEqual(E.getAllPersistentFlagNames(), s.all_persistent_flag_names, 'all persistent flag names');
});

// ── modifiers ────────────────────────────────────────────────────────────────

test('modifiers: HitModifier / WoundModifier bit values', () => {
  assertGoldenEqual({ ...HitModifier }, (sec('hit_modifiers').enum as G), 'HitModifier');
  assertGoldenEqual({ ...WoundModifier }, (sec('wound_modifiers').enum as G), 'WoundModifier');
});

test('modifiers: apply_hit_modifiers, every roll x 32 bit sets x threshold x fail band x crit (dice consumption included)', () => {
  const s = sec('hit_modifiers');
  for (const row of s.rows as Golden[][]) {
    const [roll, bits, thr, band, crit, seed, res, next] = row.map(P);
    const rng = new GodotRng(BigInt(seed));
    assertGoldenEqual(applyHitModifiers(roll, bits, rng, thr, band, crit), row[6], `hit ${row.slice(0, 5)}`);
    assert.equal(rng.randi(), next, `hit draws ${row.slice(0, 5)}`);
    void res;
  }
  for (const row of s.defaults as Golden[][]) {
    const [roll, bits, seed, , next] = row.map(P);
    const rng = new GodotRng(BigInt(seed));
    assertGoldenEqual(applyHitModifiers(roll, bits, rng), row[3], `hit default ${roll},${bits}`);
    assert.equal(rng.randi(), next);
  }
});

test('modifiers: apply_wound_modifiers, every roll x 32 bit sets x threshold', () => {
  for (const row of sec('wound_modifiers').rows as Golden[][]) {
    const [roll, bits, thr, seed, , next] = row.map(P);
    const rng = new GodotRng(BigInt(seed));
    assertGoldenEqual(applyWoundModifiers(roll, bits, thr, rng), row[4], `wound ${row.slice(0, 3)}`);
    assert.equal(rng.randi(), next);
  }
});

test('modifiers: _non_crit_hit_reroll_bits', () => {
  const s = sec('non_crit_bits');
  assert.equal(REROLL_HITS_SCOPE_NON_CRIT, s.scope);
  for (const c of s.cases as G[]) {
    const deps = P(c.deps);
    const d = {
      hasLethalHits: (w: string) => lookup(deps.has_lethal_hits, w, 'has_lethal_hits') as boolean,
      hasSustainedHits: (w: string) => lookup(deps.has_sustained_hits, w, 'has_sustained_hits') as boolean,
    };
    assertGoldenEqual(nonCritHitRerollBits(P(c.unit), P(c.weapon_id), {}, P(c.is_melee), d), c.bits, 'non crit bits');
  }
});

// ── AttackSequence ───────────────────────────────────────────────────────────

test('attack sequence: evaluate_hit_roll / evaluate_wound_roll', () => {
  const s = sec('evaluate');
  for (const row of s.hit as Golden[][]) {
    const [roll, thr, bits, crit, band, seed, , next] = row.map(P);
    const rng = new GodotRng(BigInt(seed));
    assertGoldenEqual(evaluateHitRoll(roll, thr, bits, crit, rng, band), row[6], `eval hit ${row.slice(0, 5)}`);
    assert.equal(rng.randi(), next);
  }
  for (const row of s.hit_default as Golden[][]) {
    const [roll, thr, bits, crit, seed, , next] = row.map(P);
    const rng = new GodotRng(BigInt(seed));
    assertGoldenEqual(evaluateHitRoll(roll, thr, bits, crit, rng), row[5], 'eval hit default band');
    assert.equal(rng.randi(), next);
  }
  for (const row of s.wound as Golden[][]) {
    const [roll, bits, thr, crit, seed, , next] = row.map(P);
    const rng = new GodotRng(BigInt(seed));
    assertGoldenEqual(evaluateWoundRoll(roll, bits, thr, crit, rng), row[5], `eval wound ${row.slice(0, 4)}`);
    assert.equal(rng.randi(), next);
  }
});

test('attack sequence: wound chart and probabilities (bit-exact doubles)', () => {
  const s = sec('probabilities');
  for (const row of s.wound_threshold as Golden[][]) {
    const [st, t] = row.map(P);
    assertGoldenEqual(woundThreshold(st, t), row[2], `S${st} T${t}`);
    assertGoldenEqual(T.calculateWoundThreshold(st, t), row[3], 'calc');
    assertGoldenEqual(woundProbability(st, t), row[4], 'p(wound)');
  }
  for (const row of s.hit_probability as Golden[][]) assertGoldenEqual(hitProbability(P(row[0])), row[1], `p(hit) ${P(row[0])}`);
  for (const row of s.save_probability as Golden[][]) assertGoldenEqual(saveProbability(P(row[0]), P(row[1]), P(row[2])), row[3], `p(save) ${row.slice(0, 3).map(P)}`);
  for (const row of s.save_probability_default as Golden[][]) assertGoldenEqual(saveProbability(P(row[0]), P(row[1])), row[2], 'p(save) default');
});

// ── ledger / stack ───────────────────────────────────────────────────────────

test('ledger: prettify_source (String.capitalize), effect_text, color_for', () => {
  const s = sec('ledger');
  for (const [id, pretty] of s.prettify as Golden[][]) assert.equal(L.prettifySource(id as string), pretty, `prettify ${JSON.stringify(id)}`);
  for (const [kind, effect, text, color] of s.effect_text as Golden[][]) {
    assert.equal(L.effectText(kind as string, effect as string), text);
    assert.equal(L.colorFor(effect as string), color);
  }
});

test('ledger: 150 random note / note_stack / mark_ignored scripts -> entries, lines, compact, has_source', () => {
  const s = sec('ledger');
  for (const c of s.scripts as G[]) {
    const led: L.LedgerEntry[] = [];
    for (const op of P(c.ops) as any[]) {
      if (op[0] === 'note') L.note(led, op[1], op[2], op[3], op[4]);
      else if (op[0] === 'note_stack') L.noteStack(led, op[1], op[2], op[3]);
      else L.markIgnored(led, op[1], op[2]);
    }
    assertGoldenEqual(led, c.ledger, 'ledger entries');
    assertGoldenEqual(L.lines(led), c.lines, 'lines');
    assertGoldenEqual(L.lines(led, L.KIND_HIT), c.lines_hit, 'lines hit');
    assertGoldenEqual(L.lines(led, L.KIND_WOUND), c.lines_wound, 'lines wound');
    assert.equal(L.compact(led), c.compact);
    assert.equal(L.compact(led, L.KIND_HIT), c.compact_hit);
    assert.equal(L.compact(led, L.KIND_WOUND), c.compact_wound);
    assertGoldenEqual([L.hasSource(led, 'Against All Odds'), L.hasSource(led, 'Benefit of cover'), L.hasSource(led, 'Nope')], c.has_source, 'has_source');
  }
  const nl = s.null_ledger as G;
  L.note(null, 'x', 'hit', 'plus_one');
  assertGoldenEqual(L.lines(null), nl.lines, 'null lines');
  assert.equal(L.compact(null), nl.compact);
  assert.equal(L.hasSource(null, 'x'), nl.has_source);
});

test('stack: add / raw_sum / net (±1 dice cap) / sources / describe', () => {
  const s = sec('stack');
  assertGoldenEqual([...DICE_ROLL_TYPES], s.dice_roll_types, 'DICE_ROLL_TYPES');
  for (const c of s.cases as G[]) {
    const st = new ModifierStack();
    for (const [type, value, source] of P(c.adds) as [string, number, string][]) st.add(type, value, source);
    for (const [type, row] of Object.entries(c.q as G)) {
      const [raw, net, sources] = row as Golden[];
      assertGoldenEqual(st.rawSum(type), raw, `raw ${type}`);
      assertGoldenEqual(st.net(type), net, `net ${type}`);
      assertGoldenEqual(st.sources(type), sources, `sources ${type}`);
    }
    assert.equal(st.describe(), c.describe);
    assertGoldenEqual(st.entries, c.entries, 'entries');
  }
});

test('stack: collect_hit_context_11e over 260 boards (cover/stealth, plunging fire, close quarters, engaged targets, [HEAVY])', () => {
  let withEntries = 0;
  for (const c of sec('hit_context').cases as G[]) {
    const attacker = P(c.attacker);
    const target = P(c.target);
    const board = { units: { U_ATK: attacker, U_TGT: target }, meta: P(c.board_meta) };
    const deps = P(c.deps);
    const engagedIds: O = { U_ATK: deps.attacker_engaged, U_TGT: deps.target_engaged };
    const unitHas = (u: O, ability: string): boolean => {
      assert.equal(u.id, 'U_TGT');
      assert.equal(ability, 'stealth');
      return deps.unit_has_stealth;
    };
    const hc = {
      fromWeapon: () => deps.from_weapon,
      unitHas,
      terrain: {
        // the real ports: geometry's 13.08 cover (no terrain pieces) and 22.05 plunging fire
        unitHasCover11e: (u: O, atk: O) => unitHasCover11e(u as any, Object.keys(atk).length ? (atk as any) : null, [], { grantsCover: (uu) => unitHas(uu as O, 'stealth') }),
        plungingFireApplies,
      },
      engagement: {
        checkUnitsInEngagementRange: () => deps.engaged_with_target,
        isUnitEngaged: (id: string) => lookup(engagedIds, id, 'is_unit_engaged') as boolean,
        isUnitUnengaged: (id: string) => {
          assert.equal(id, 'U_ATK');
          return deps.attacker_unengaged as boolean;
        },
      },
    };
    const opts = P(c.opts);
    // the two terrain answers the port computes itself must equal TerrainManager's
    const coverAtk = ((opts.attacker_models ?? []) as O[]).find((m) => m.alive !== false) ?? {};
    assert.equal(hc.terrain.unitHasCover11e(target, coverAtk), deps.terrain_cover, 'unit_has_cover_11e');
    assert.deepEqual(((opts.attacker_models ?? []) as O[]).map((m) => plungingFireApplies(m, attacker, target)), deps.plunging, 'plunging_fire_applies');
    assert.equal(attackIgnoresCover(attacker, P(c.profile), hc, opts), c.ignores_cover);
    assert.equal(heavyApplies11e(attacker, board, hc.engagement), c.heavy_applies);
    const st = collectHitContext11e(attacker, target, P(c.profile), board, hc, opts);
    assertGoldenEqual(st.entries, c.entries, `hit context ${st.describe()}`);
    assert.equal(st.describe(), c.describe);
    assertGoldenEqual(st.net('bs'), c.net_bs, 'net bs');
    assertGoldenEqual(st.net('hit_roll'), c.net_hit, 'net hit');
    if (st.entries.length) withEntries++;
  }
  assert.ok(withEntries > 60, `cases with entries: ${withEntries}`);
});

// ── thresholds ───────────────────────────────────────────────────────────────

test('thresholds: highest / attached-unit Toughness (19.02)', () => {
  for (const c of sec('toughness').cases as G[]) {
    const board = P(c.board);
    assertGoldenEqual(T.unitHighestToughness(board.units.U_BG), c.highest_bg, 'highest bg');
    assertGoldenEqual(T.unitHighestToughness(board.units.U_CH), c.highest_ch, 'highest ch');
    assertGoldenEqual(T.getAttachedUnitToughness(board.units.U_CH, board), c.attached_ch, 'attached ch');
    assertGoldenEqual(T.getAttachedUnitToughness(board.units.U_BG, board), c.attached_bg, 'attached bg');
  }
});

test('thresholds: _calculate_save_needed (AP both signs, 2+ floor, invuln, 11e: cover never improves a save)', () => {
  for (const row of sec('save_needed').rows as Golden[][]) {
    const [base, ap, cover, inv] = row.map(P);
    assertGoldenEqual(T.calculateSaveNeeded(base, ap, cover, inv), row[4], `save ${row.slice(0, 4).map(P)}`);
  }
});

test('thresholds: snap crit clamp, indirect consequences / fail band, stamp_shooting_type, stealth, damaged profiles', () => {
  const s = sec('small_thresholds');
  for (const [c, r] of s.snap as Golden[][]) assertGoldenEqual(T.snapCriticalHitThreshold11e(P(c)), r, 'snap');
  for (const row of s.indirect_consequences as Golden[][]) assert.equal(T.indirectConsequencesApply(P(row[0]), P(row[1]), P(row[2])), row[3]);
  for (const row of s.stamp_shooting_type as Golden[][]) {
    const action = P(row[0]);
    const assignments = P(row[1]);
    const res = T.stampShootingType(assignments, action);
    assertGoldenEqual(res, row[2], 'stamp');
    assertGoldenEqual(assignments, row[1], 'stamp does not mutate');
  }
  for (const c of s.indirect_fail_band as G[]) {
    const los = P((c.deps as G).los);
    assertGoldenEqual(T.indirectHitFailBand11e('U_A', 'U_T', P(c.board), { hasLosToTargetUnit: (uid: string, tid: string) => (assert.equal(tid, 'U_T'), lookup(los, uid, 'los') as boolean) }), c.band, 'fail band');
  }
  for (const c of s.stealth as G[]) {
    const has = P((c.deps as G).unit_has_stealth);
    assert.equal(T.hasStealthAbility(P(c.unit), { unitHas: (_u, a) => (assert.equal(a, 'stealth'), has) }), c.result);
  }
  for (const [u, r] of s.damaged as Golden[][]) assert.equal(T.isDamagedProfileActive(P(u)), r, JSON.stringify(P(u)));
});

test('thresholds: get_critical_wound_threshold (ANTI-X, ANTI-non-X/Y, Attached-unit keyword union)', () => {
  let lowered = 0;
  for (const c of sec('crit_wound').cases as G[]) {
    const board = P(c.board);
    const deps = P(c.deps);
    const target = board.units[P(c.target_id)];
    const d = {
      getAntiKeywordData: (w: string) => (assert.equal(w, P(c.weapon_id)), deps.anti),
      unitHasKeyword: (u: O, kw: string) => (assert.equal(u, target), lookup(deps.has_kw, kw, 'unit_has_keyword') as boolean),
      attachedUnitKeywords: (id: string) => (assert.equal(id, target.id), deps.attached_keywords),
    };
    const r = T.getCriticalWoundThreshold(P(c.weapon_id), target, board, d);
    assertGoldenEqual(r, c.result, `crit wound ${JSON.stringify(deps)}`);
    if (r < 6) lowered++;
  }
  assert.ok(lowered > 30, `lowered thresholds: ${lowered}`);
});

test('thresholds: Conversion X+, _get_min_distance_to_target, get_critical_hit_threshold (BLITZA FIRE)', () => {
  const s = sec('crit_hit');
  for (const [text, r] of s.parse as Golden[][]) assertGoldenEqual(parseConversionFromString(text as string), r, `parse ${text}`);
  for (const c of s.cases as G[]) {
    const board = P(c.board);
    const deps = P(c.deps);
    const actor = board.units.U_A;
    const target = board.units.U_T;
    const d = {
      getWeaponProfile: (w: string) => (assert.equal(w, 'Conv Gun'), deps.profile),
      resolveBearerModel: (_a: O, mid: string) => lookup(deps.bearers, mid, 'resolve_bearer_model'),
      isTargetWithinRangeInches: (_a: O, _t: O, inches: number) => (assert.equal(inches, 9), deps.within9 as boolean),
    };
    const ids = P(c.model_ids);
    assertGoldenEqual(T.getConversionThreshold('Conv Gun', board, d), c.conversion, 'conversion');
    assert.equal(T.hasConversion('Conv Gun', board, d), c.has_conversion);
    assertGoldenEqual(T.getMinDistanceToTarget(actor, target, ids, board, d), c.min_distance, 'min distance');
    assertGoldenEqual(T.getCriticalHitThreshold('Conv Gun', actor, target, ids, board, d), c.result, 'crit hit');
  }
});

test('keywords: [BLAST] bonus / minimum / display, [CLEAVE X], [IGNORES COVER], [TORRENT]', () => {
  for (const c of sec('weapon_keywords').cases as G[]) {
    const board = P(c.board);
    const deps = P(c.deps);
    const d = {
      getWeaponProfile: (w: string) => lookup(deps.profiles, w, 'get_weapon_profile'),
      getUnitWeapons: (uid: string) => lookup(deps.unit_weapons, uid, 'get_unit_weapons'),
    };
    const target = board.units.U_T;
    assertGoldenEqual(K.countAliveModels(target), c.count_alive, 'count alive');
    for (const [wid, r] of Object.entries(P(c.per_weapon) as O)) {
      const g = (c.per_weapon as G)[wid] as G;
      assert.equal(K.isBlastWeapon(wid, board, d), r.blast);
      assertGoldenEqual(K.calculateBlastBonus(wid, target, board, d), g.blast_bonus, 'blast bonus');
      assertGoldenEqual(K.calculateBlastMinimum(wid, r.base_attacks, target, board, d), g.blast_min, 'blast min');
      assert.equal(K.getBlastDisplay(wid, target, board, d), r.blast_display);
      assertGoldenEqual(K.getCleaveValue(wid, board, d), g.cleave, 'cleave');
      assert.equal(K.hasIgnoresCover(wid, board, d), r.ignores_cover);
      assert.equal(K.isTorrentWeapon(wid, board, d), r.torrent);
    }
    assert.equal(K.unitHasTorrentWeapons('U_A', board, d), c.unit_has_torrent);
    assertGoldenEqual(K.getUnitTorrentWeapons('U_A', board, d), c.unit_torrent, 'unit torrent weapons');
  }
});

test('weapon stats: parse_weapon_stats, get_unit_parsed_weapons, roll_variable_characteristic (draws), validate', () => {
  const s = sec('weapon_stats');
  for (const [w, r] of s.parse as Golden[][]) assertGoldenEqual(W.parseWeaponStats(P(w)), r, `parse ${JSON.stringify(P(w))}`);
  const up = s.unit_parsed as G;
  assertGoldenEqual(W.getUnitParsedWeapons(P(up.unit)), up.result, 'unit parsed');
  for (const row of s.roll_variable as Golden[][]) {
    const [n, seed, , next] = row.map(P);
    const rng = new GodotRng(BigInt(seed));
    assertGoldenEqual(rollVariableCharacteristic(n, rng), row[2], `roll ${JSON.stringify(n)}`);
    assert.equal(rng.randi(), next, `draws ${JSON.stringify(n)}`);
  }
  for (const [str, r] of s.validate as Golden[][]) assertGoldenEqual(W.validateWeaponSpecialRules(str as string), r, 'validate');
});

test('gather: attack_identity_key + gather_identical_attacks (04.03) over 220 assignment sets', () => {
  const s = sec('gather');
  assertGoldenEqual([...NON_RESOLUTION_ABILITIES], s.non_resolution, 'NON_RESOLUTION_ABILITIES');
  let multi = 0;
  for (const c of s.cases as G[]) {
    const deps = c.deps as G;
    const profiles = typed(deps.profiles) as O;
    const fromWeapon = typed(deps.from_weapon) as O;
    // from_weapon is asked with the profile object; map it back to its weapon id
    const byProfile = new Map<object, unknown>();
    for (const wid of Object.keys(profiles)) byProfile.set(profiles[wid], fromWeapon[wid]);
    const d = {
      getWeaponProfile: (w: string) => lookup(profiles, w, 'get_weapon_profile'),
      fromWeapon: (p: O) => {
        if (!byProfile.has(p)) throw new Error('from_weapon: unrecorded profile');
        return byProfile.get(p) as O[];
      },
    };
    for (const [k, key] of Object.entries(P(c.keys) as O)) {
      const [wid, tid] = k.split('|');
      assert.equal(attackIdentityKey(profiles[wid], tid, d), key, `identity key ${k}`);
    }
    const groups = gatherIdenticalAttacks(P(c.assignments), {}, d);
    assertGoldenEqual(groups, c.groups, 'groups');
    if (groups.some((g) => g.assignment_indices.length > 1)) multi++;
  }
  assert.ok(multi > 50, `cases that gather: ${multi}`);
});
