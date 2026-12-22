// Ports of the Godot attack tests of checklist row 2.6 (11e parts), run on the
// TS attack pipeline:
//   40k/tests/test_iss041b_resolution_11e.gd  the resolve_shoot asserts (allocation
//       groups, devastating wounds per crit, gathered batches) on the boards and
//       seeds the 11e goldens recorded for them; the pure-helper asserts
//       (gather_identical_attacks, Allocation.apply_save_rolls) are ported in
//       test/attack-goldens-11e.test.ts / test/damage-*.test.ts; the edition-10
//       check is out of scope (plan §10.1)
//   40k/tests/test_hover_forecast.gd          part 1 (preview_attack 1a-1e at 11e);
//       1f is edition 10, parts 2-3 are UI (ShootingController / HoverForecast card)
//   40k/tests/test_twin_linked_pipeline.gd    every assert
//   40k/tests/test_keyword_pipeline.gd        every assert
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { GodotRng, SeedSource } from '../src/rng/index.ts';
import { createContext } from '../src/engine/index.ts';
import { PhaseRegistry } from '../src/core/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import type { AttackEnv } from '../src/attack/env.ts';
import { resolveShoot } from '../src/attack/ranged.ts';
import { previewAttack, PREVIEW_COVER_SAMPLE_MAX } from '../src/attack/preview.ts';
import { applyWoundModifiers, WoundModifier } from '../src/rules/modifiers.ts';
import { hasTwinLinked } from '../src/weapons/keywords.ts';
import { loadoutCtx, legacy } from './support/targeting-deps.ts';

type O = { [k: string]: any };
const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.001;

function envFor(board: O, ai = true): AttackEnv {
  const ctx = createContext({ registry: new PhaseRegistry([]), seats: { isAi: () => ai, networked: false } });
  return createAttackEnv(ctx, board, loadoutCtx());
}

const dice = (res: O, ctx: string): O[] => (res.dice as O[]).filter((d) => d.context === ctx);
const aliveFalse = (res: O): number[] =>
  (res.diffs as O[]).filter((d) => /\.alive$/.test(d.path) && d.value === false).map((d) => Number(String(d.path).split('.')[3]));

// ── test_iss041b_resolution_11e (11e resolve_shoot asserts) ──

const G = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-attack-goldens-11e.json.gz', import.meta.url))).toString('utf8')) as O;
const iss = new Map<string, O>((G.iss041b.cases as O[]).map((c) => [c.key, c]));

function runIss(key: string): { res: O; board: O; c: O } {
  const c = iss.get(key)!;
  const board = cloneValue(c.input.board) as O;
  const res = resolveShoot(envFor(board), cloneValue(c.input.action) as O, board, new GodotRng(BigInt(c.seed)));
  return { res, board, c };
}

test('test_iss041b_resolution_11e: allocation groups, CHARACTERs last', () => {
  // seed search as the GD test: 4 wounds from 6 torrent attacks
  let seed = -1;
  let expSaves: number[] = [];
  for (let s = 0; s < 500 && seed < 0; s++) {
    const rng = new GodotRng(BigInt(s));
    if (rng.rollD6(6).filter((r) => r >= 2).length === 4) {
      seed = s;
      expSaves = rng.rollD6(4);
    }
  }
  assert.notEqual(seed, -1, 'seed found (4 wounds from 6 attacks)');
  const { res, board, c } = runIss('iss041b.resolve_shoot|allocation groups, CHARACTERs last');
  assert.equal(c.seed, seed);
  assert.ok(res.success, 'resolve succeeds');
  const saves = dice(res, 'save');
  assert.equal(saves.length, 1, 'ONE batched save dice entry (05.03 step 3)');
  assert.deepEqual(saves[0].rolls_raw, expSaves, 'save batch matches the replicated dice stream');
  assert.ok(saves[0].allocation_11e && saves[0].allocation_11e.order.length === 2, 'allocation metadata exposed (order + per-roll events)');
  const dead = aliveFalse(res).sort();
  assert.deepEqual(dead, [0, 1], 'both W1 bodyguards destroyed FIRST (non-CHARACTER group first)');
  assert.ok(!dead.includes(2) && board.units.U_TARGET.models[2].current_wounds === 1, 'CHARACTER reached only after bodyguards: takes 2, survives on 1 wound');
});

test('test_iss041b_resolution_11e: devastating wounds per crit, max one model each', () => {
  let dseed = -1;
  let crits = 0;
  let regular = 0;
  for (let s = 0; s < 2000 && dseed < 0; s++) {
    const r = new GodotRng(BigInt(s)).rollD6(6);
    const c = r.filter((x) => x === 6).length;
    const g = r.filter((x) => x >= 2 && x < 6).length;
    if (c >= 1 && g >= 1 && c + g <= 3) {
      dseed = s;
      crits = c;
      regular = g;
    }
  }
  assert.notEqual(dseed, -1, 'dev seed found');
  const { res, c } = runIss('iss041b.resolve_shoot|devastating wounds per crit');
  assert.equal(c.seed, dseed);
  const dw = dice(res, 'devastating_wounds_11e');
  assert.ok(dw.length === 1 && dw[0].events.length === crits, 'devastating_wounds_11e dice entry with one event per crit');
  for (const ev of dw[0].events) assert.ok(ev.destroyed && ev.lost === 1 && ev.damage === 1, 'each crit damages AT MOST one model; excess lost');
  assert.equal(aliveFalse(res).length, regular + crits, 'casualties = regular fails + crits (saves impossible at Sv7)');
});

test('test_iss041b_resolution_11e: identical same-weapon batches merged (04.03)', () => {
  const { res } = runIss('iss041b.resolve_shoot|identical same-weapon batches merged');
  const tw = dice(res, 'to_wound');
  assert.ok(tw.length === 1 && dice(res, 'save').length <= 1, 'two identical assignments resolve as ONE gathered batch (04.03)');
  assert.equal(tw[0].rolls_raw.length, 4, 'gathered batch rolls all 4 attacks together');
});

// ── test_twin_linked_pipeline / test_keyword_pipeline (legacy WEAPON_PROFILES ids) ──

function pipelineBoard(): O {
  const shooters = [0, 1, 2, 3].map((i) => ({ id: `ms${i}`, position: { x: 0, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1 }));
  const targets = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ id: `mt${i}`, position: { x: 40, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1, stats: { toughness: 4, save: 4 } }));
  return {
    units: {
      U_SHOOTER: { id: 'U_SHOOTER', owner: 1, meta: { keywords: ['INFANTRY'], stats: { toughness: 4, save: 4, wounds: 1 } }, flags: {}, models: shooters },
      U_TARGET: { id: 'U_TARGET', owner: 2, meta: { keywords: ['INFANTRY'], stats: { toughness: 4, save: 4, wounds: 1 } }, flags: {}, models: targets },
    },
    meta: { phase: 8, active_player: 1, battle_round: 1 },
  };
}

/** _shoot: RulesEngine.set_test_seed(seed) then RNGService.new() (the test-mode counter). */
function shoot(weaponId: string, seed: number, extra: O = {}): O {
  const board = pipelineBoard();
  const rng = new SeedSource({ testModeSeed: seed }).newRng();
  const action = { type: 'SHOOT', actor_unit_id: 'U_SHOOTER', payload: { assignments: [{ weapon_id: weaponId, target_unit_id: 'U_TARGET', model_ids: ['ms0', 'ms1', 'ms2', 'ms3'], attacks_override: 60, ...extra }] } };
  return resolveShoot(envFor(board), action, board, rng);
}

const first = (res: O, ctx: string): O => dice(res, ctx)[0] ?? {};

test('test_twin_linked_pipeline', () => {
  const t = { legacy };
  assert.ok(hasTwinLinked('twin_linked_bolter', {}, {}, t), 'twin_linked_bolter is twin-linked');
  assert.ok(hasTwinLinked('twin_linked_lethal', {}, {}, t), 'twin_linked_lethal is twin-linked');
  assert.ok(hasTwinLinked('twin_linked_devastating', {}, {}, t), 'twin_linked_devastating is twin-linked');
  assert.ok(!hasTwinLinked('bolt_rifle', {}, {}, t), 'bolt_rifle is NOT twin-linked');
  assert.ok(!hasTwinLinked('lascannon', {}, {}, t), 'lascannon is NOT twin-linked');

  const wd = first(shoot('twin_linked_bolter', 12345), 'to_wound');
  assert.ok(Object.keys(wd).length > 0, 'to_wound dice record present');
  assert.equal(wd.twin_linked_weapon, true, 'wound record flagged twin_linked_weapon=true');
  assert.ok(Array.isArray(wd.wound_rerolls), 'wound_rerolls field present (Array)');
  assert.ok((wd.wound_modifiers_applied & WoundModifier.REROLL_FAILED) !== 0, 'REROLL_FAILED bit set in wound_modifiers_applied');

  let anyRerolls = false;
  let allFailed = true;
  for (const s of [12345, 22345, 32345, 42345, 52345]) {
    for (const r of first(shoot('twin_linked_bolter', s), 'to_wound').wound_rerolls ?? []) {
      anyRerolls = true;
      if (r.original >= 4) allFailed = false;
    }
  }
  assert.ok(anyRerolls, 'produced at least one reroll across 5 seeds');
  assert.ok(allFailed, 'every recorded reroll came from a failed wound roll (< 4)');

  const one = applyWoundModifiers(2, WoundModifier.REROLL_FAILED, 4, new GodotRng(99999n));
  assert.equal(one.rerolled, true, 'single failed roll produces single reroll');
  for (const s of [1, 7, 13, 31, 91]) {
    const r = applyWoundModifiers(1, WoundModifier.REROLL_FAILED, 4, new GodotRng(BigInt(s))) as O;
    assert.ok(!('second_reroll' in r) && !('nested_reroll' in r), 'no second/nested reroll field');
  }
  const pw = first(shoot('twin_linked_bolter', 12345), 'to_wound');
  assert.ok(pw.wound_rerolls.length <= pw.rolls_raw.length, 'rerolls count never exceeds wound rolls count');

  let normal = 0;
  let twin = 0;
  const rn = new GodotRng(12345n);
  const rt = new GodotRng(12345n);
  for (let i = 0; i < 1000; i++) {
    const a = rn.rollD6(1)[0];
    const x = applyWoundModifiers(a, WoundModifier.NONE, 4, rn);
    if (x.modified_roll >= 4 && a !== 1) normal += 1;
    const b = rt.rollD6(1)[0];
    const y = applyWoundModifiers(b, WoundModifier.REROLL_FAILED, 4, rt);
    const unmod = y.rerolled ? y.reroll_value : b;
    if (y.modified_roll >= 4 && unmod !== 1) twin += 1;
  }
  assert.ok(twin > normal, `twin-linked produces strictly more wounds (normal=${normal} twin=${twin})`);
  assert.ok(twin >= normal + Math.trunc((normal * 20) / 100), 'lift over baseline >= 20%');

  const af = first(shoot('bolt_rifle', 54321, { twin_linked: true }), 'to_wound');
  assert.equal(af.twin_linked_weapon, true, 'assignment flag: twin_linked_weapon=true');
  assert.ok((af.wound_modifiers_applied & WoundModifier.REROLL_FAILED) !== 0, 'assignment flag: REROLL_FAILED bit set');
});

test('test_keyword_pipeline', () => {
  const hd = first(shoot('sustained_bolter', 12345), 'to_hit');
  assert.ok(Object.keys(hd).length > 0, 'Sustained: to_hit dice record present');
  assert.equal(hd.sustained_hits_weapon, true);
  assert.equal(hd.sustained_hits_value, 1);
  assert.ok([12345, 22345, 32345, 42345, 52345].some((s) => first(shoot('sustained_bolter', s), 'to_hit').sustained_bonus_hits > 0), 'Sustained: a bonus hit across 5 seeds');

  const lr = shoot('lethal_bolter', 67890);
  assert.equal(first(lr, 'to_hit').lethal_hits_weapon, true, 'Lethal: to_hit flagged');
  assert.equal(first(lr, 'to_wound').lethal_hits_weapon, true, 'Lethal: to_wound flagged');
  assert.ok([67890, 77890, 87890, 97890, 107890].some((s) => first(shoot('lethal_bolter', s), 'to_wound').lethal_hits_auto_wounds > 0), 'Lethal: auto-wounds across 5 seeds');

  const dr = first(shoot('devastating_bolter', 13579), 'to_wound');
  assert.ok(Object.keys(dr).length > 0, 'Devastating: to_wound present');
  assert.equal(dr.devastating_wounds_weapon, true);
  assert.ok([13579, 23579, 33579, 43579, 53579].some((s) => first(shoot('devastating_bolter', s), 'to_wound').critical_wounds > 0), 'Devastating: a critical wound across 5 seeds');
  for (const s of [13579, 23579, 33579]) {
    const wd = first(shoot('devastating_bolter', s), 'to_wound');
    assert.equal(wd.critical_wounds + wd.regular_wounds, wd.wounds_from_rolls, 'critical + regular partition matches wounds_from_rolls');
  }
});

// ── test_hover_forecast part 1 (preview_attack, 11e) ──

function hoverBoard(weapons: O[], targetAbilities: unknown[] = [], shooterFlags: O = {}, targetFlags: O = {}, elevation = 0.0, targetWounds = 1): O {
  const sm: O = { id: 'm1', position: { x: 100, y: 100 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 3, current_wounds: 3 };
  if (elevation > 0.0) sm.elevation_inches = elevation;
  const targets = [0, 1, 2, 3].map((i) => ({ id: `m${i + 1}`, position: { x: 300, y: 100 + i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: targetWounds, current_wounds: targetWounds }));
  return {
    units: {
      U_SHOOTER: { id: 'U_SHOOTER', owner: 1, flags: shooterFlags, meta: { name: 'Shooters', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3, wounds: 3 }, weapons }, models: [sm] },
      U_TARGET: { id: 'U_TARGET', owner: 2, flags: targetFlags, meta: { name: 'Targets', keywords: ['INFANTRY'], stats: { toughness: 4, save: 4, wounds: targetWounds }, abilities: targetAbilities }, models: targets },
    },
    meta: { phase: 8, active_player: 1, battle_round: 2 },
  };
}

const gun = (name: string, special = '', attacks = '6', bs = '3', strength = '4', ap = '0', damage = '1'): O =>
  ({ name, type: 'Ranged', range: '24', attacks, ballistic_skill: bs, strength, ap, damage, special_rules: special });
const pv = (board: O, weaponId = 'test_gun_ranged', opts = {}): O => previewAttack(envFor(board), 'U_SHOOTER', 'U_TARGET', weaponId, board, opts);

test('test_hover_forecast 1a-1b: plain chain, +1/-1 flags', () => {
  const b = hoverBoard([gun('Test Gun')]);
  let p = pv(b);
  assert.ok(Object.keys(p).length > 0, 'returns a forecast');
  assert.ok(near(p.total_attacks, 6.0), '6 attacks from the one bearer');
  assert.ok(p.bs === 3 && p.base_bs === 3 && p.hit_display === '3+', 'BS 3+, no modifiers');
  assert.ok(near(p.expected_hits, 4.0), 'hits = 6 x 4/6');
  assert.ok(p.wound_display === '4+' && near(p.expected_wounds, 2.0), 'S4 vs T4');
  assert.ok(p.best_save === 4 && near(p.expected_unsaved, 1.0) && near(p.expected_damage, 1.0) && near(p.expected_models_killed, 1.0), 'Sv 4+, AP0');
  assert.ok(!p.in_cover && p.cover_bs_delta === 0 && p.active_tags.length === 0, 'not in cover, no tags');
  assert.deepEqual(previewAttack(envFor(b), 'NOPE', 'U_TARGET', 'test_gun_ranged', b), {}, 'unknown shooter -> {}');
  assert.deepEqual(previewAttack(envFor(b), 'U_SHOOTER', 'NOPE', 'test_gun_ranged', b), {}, 'unknown target -> {}');
  assert.deepEqual(previewAttack(envFor(b), 'U_SHOOTER', 'U_TARGET', 'no_such_gun_ranged', b), {}, 'unknown weapon -> {}');
  p = pv(hoverBoard([gun('Test Gun')], [], { effect_plus_one_hit: true, effect_minus_one_hit: true }));
  assert.ok(p.hit_modifier === 0 && p.hit_display === '3+' && near(p.expected_hits, 4.0), '+1 and -1 net 0');
  p = pv(hoverBoard([gun('Test Gun')], [], { effect_plus_one_hit: true }));
  assert.ok(p.hit_modifier === 1 && p.bs === 3 && p.hit_display === '2+' && near(p.expected_hits, 5.0), '+1 alone');
});

test('test_hover_forecast 1c: benefit of cover (11e 13.08)', () => {
  let p = pv(hoverBoard([gun('Test Gun')], ['Stealth']));
  assert.ok(p.bs === 4 && p.bs_no_cover === 3 && p.base_bs === 3 && p.hit_display === '4+', 'STEALTH worsens BS');
  assert.ok(p.in_cover && near(p.cover_fraction, 1.0) && p.cover_bs_delta === 1 && p.active_tags.includes('Cover'), 'in cover');
  assert.ok(near(p.expected_hits, 3.0), 'hits = 6 x 3/6');
  assert.ok(p.best_save === 4 && p.modified_save === 4, 'cover does not improve the save');
  p = pv(hoverBoard([gun('Test Gun')], [], {}, { stratagem_cover: true }));
  assert.ok(p.bs === 4 && p.in_cover, 'stratagem_cover: bs 4');
  const big = hoverBoard([gun('Test Gun')], ['Stealth']);
  for (let i = 2; i <= 10; i++) big.units.U_SHOOTER.models.push({ id: `m${i}`, position: { x: 100, y: 100 + i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 3, current_wounds: 3 });
  const cache = new Map<string, boolean>();
  p = pv(big, 'test_gun_ranged', { cover_cache: cache });
  assert.ok(near(p.total_attacks, 60.0) && p.bs === 4 && near(p.cover_fraction, 1.0) && near(p.expected_hits, 30.0), '10 firing models');
  assert.ok(cache.size <= PREVIEW_COVER_SAMPLE_MAX && cache.size > 0, 'at most PREVIEW_COVER_SAMPLE_MAX terrain checks');
  p = pv(hoverBoard([gun('Test Gun', 'ignores cover')], ['Stealth']));
  assert.ok(p.bs === 3 && !p.in_cover && near(p.expected_hits, 4.0), '[IGNORES COVER]');
  p = pv(hoverBoard([gun('Test Gun', 'torrent, sustained hits 1')], ['Stealth']));
  assert.ok(p.is_torrent && !p.in_cover && p.hit_display === 'Auto', '[TORRENT] auto-hit, cover skipped');
  assert.ok(near(p.expected_hits, 6.0), '[TORRENT] never crits');
});

test('test_hover_forecast 1d: [HEAVY] (24.16) and plunging fire (22.05)', () => {
  let p = pv(hoverBoard([gun('Test Gun', 'heavy')], [], { remained_stationary: true }));
  assert.ok(p.hit_modifier === 1 && p.hit_display === '2+' && near(p.expected_hits, 5.0) && p.active_tags.includes('Heavy'), 'stationary +1');
  p = pv(hoverBoard([gun('Test Gun', 'heavy')], [], { moved_max_inches: 2.5 }));
  assert.equal(p.hit_modifier, 1, 'moved 2.5": Heavy still applies');
  p = pv(hoverBoard([gun('Test Gun', 'heavy')], [], { moved_max_inches: 5.0 }));
  assert.ok(p.hit_modifier === 0 && !p.active_tags.includes('Heavy'), 'moved 5": no Heavy');
  p = pv(hoverBoard([gun('Test Gun', 'heavy')], [], { remained_stationary: true, set_up_this_turn: true }));
  assert.equal(p.hit_modifier, 0, 'set up this turn: no Heavy');
  p = pv(hoverBoard([gun('Test Gun', 'heavy')], ['Stealth'], { remained_stationary: true }));
  assert.ok(p.bs === 4 && p.hit_modifier === 1 && p.hit_display === '3+' && near(p.expected_hits, 4.0), 'Heavy + cover');
  p = pv(hoverBoard([gun('Test Gun')], [], {}, {}, 3.0));
  assert.ok(p.bs === 2 && near(p.expected_hits, 5.0) && p.active_tags.includes('Plunging Fire'), 'plunging fire');
  p = pv(hoverBoard([gun('Test Gun')], ['Stealth'], {}, {}, 3.0));
  assert.ok(p.bs === 3 && p.in_cover && near(p.expected_hits, 4.0), 'plunging fire + cover cancel');
});

test('test_hover_forecast 1e: re-rolls, critical hits, overkill', () => {
  let p = pv(hoverBoard([gun('Test Gun', 'sustained hits 1')], [], { effect_reroll_hits: 'failed' }));
  assert.ok(near(p.expected_hits, (6.0 * 10.0) / 9.0), 're-roll failed hits + SH1');
  assert.ok(p.active_tags.includes('RR Hits') && p.active_tags.includes('SH 1'), 'tagged');
  p = pv(hoverBoard([gun('Test Gun', 'twin-linked')]));
  assert.ok(near(p.expected_wounds, 3.0) && p.active_tags.includes('Twin-Linked'), 'twin-linked');
  p = pv(hoverBoard([gun('Test Gun', '', '6', '3', '4', '-3', '3')]));
  assert.ok(p.best_save === 7 && near(p.expected_unsaved, 2.0) && near(p.expected_damage, 6.0), 'AP-3 leaves no save');
  assert.ok(near(p.expected_models_killed, 2.0), 'D3 into 1-wound models: 2.0 models');
  p = pv(hoverBoard([gun('Test Gun', '', '6', '3', '4', '-3', '1')], [], {}, {}, 0.0, 2));
  assert.ok(near(p.expected_models_killed, 1.0), 'D1 into 2-wound models');
});
