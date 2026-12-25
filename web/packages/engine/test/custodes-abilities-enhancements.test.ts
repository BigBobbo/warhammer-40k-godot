// Codex: Adeptus Custodes (11e) datasheet abilities + enhancements, checklist 3.3.
// Hook-level ports of 40k/tests/test_custodes_abilities_11e.gd (WP-C7) and
// 40k/tests/test_custodes_enhancements_11e.gd (WP-C46) on synthetic boards
// (positions in inches as the Godot tests' _place). The A/B dice comparisons
// through the attack resolvers and the phase-driven checks belong to the
// attack / phase ports and are not repeated here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { makeCtx } from './support/stratagem-goldens.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import * as A from '../src/codex/custodes/abilities.ts';
import * as E from '../src/codex/custodes/enhancements.ts';
import * as D from '../src/codex/custodes/detachments.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { getEffectInvuln, getEffectWorsenAp, getEffectMinusDamage } from '../src/effects/query.ts';
import { Tx } from '../src/core/tx.ts';
import { withGameLogSink } from '../src/core/game-log.ts';

type Dict = { [key: string]: any };

let nextId = 0;
function unitAt(id: string, owner: number, xIn: number, yIn: number, opts: { abilities?: string[]; keywords?: string[]; base?: number; models?: number; wounds?: number; enh?: string[]; t?: number; ld?: number; flags?: Dict } = {}): Dict {
  const n = opts.models ?? 1;
  const models: Dict[] = [];
  for (let i = 0; i < n; i++) models.push({ id: `m${++nextId}`, alive: true, base_mm: opts.base ?? 40, wounds: opts.wounds ?? 3, current_wounds: opts.wounds ?? 3, position: { x: (xIn + i * 1.8) * 40, y: yIn * 40 } });
  return {
    id, owner, status: 2, flags: opts.flags ?? {}, attachment_data: { attached_characters: [] },
    meta: { name: id, abilities: (opts.abilities ?? []).map((a) => ({ name: a })), keywords: opts.keywords ?? ['ADEPTUS CUSTODES', 'INFANTRY'], enhancements: opts.enh ?? [], stats: { toughness: opts.t ?? 6, leadership: opts.ld ?? 6 }, points: 100 },
    models,
  };
}

function board(units: Dict[], meta: Dict = {}): Dict {
  const u: Dict = {};
  for (const x of units) u[x.id] = x;
  return { meta: { battle_round: 2, active_player: 1, phase: 8, ...meta }, units: u, players: { '1': { cp: 6 }, '2': { cp: 6 } }, factions: { '1': { detachment: 'Guardians of the Throne' }, '2': { detachment: 'War Horde' } }, board: { objectives: [{ id: 'obj_a', position: { x: 800, y: 800 } }], terrain_features: [] } };
}

/** The Game Log entries (core gameLog game_log events) `fn` writes, as [player, text]. */
function gameLogOf<T>(s: Dict, fn: () => T): { out: T; entries: Array<[number, string]> } {
  const tx = new Tx(s as never);
  const out = withGameLogSink(tx, fn);
  return { out, entries: tx.events.filter((e) => e.type === 'game_log').map((e) => [(e as { player: number }).player, (e as { text: string }).text] as [number, string]) };
}

function envOf(s: Dict, seed = 99): HookEnv {
  // ctx.data (stratagem tables): use() re-offers a REOFFER window through StratagemManager.get_all_window_offers.
  return { ctx: makeCtx({ codex: registerCodexModules(new CodexHooks()), seeds: new SeedSource({ testModeSeed: BigInt(seed) }) }), state: s };
}

const names = (m: Dict): string[] => (m.sources as Dict[]).map((x) => x.name);
const boyz = (x = 10, y = 20): Dict => unitAt('BOYZ', 2, x, y, { keywords: ['ORKS', 'INFANTRY'], models: 5, base: 32, wounds: 1, t: 5, ld: 7 });

// ------------------------------------------------------------------ abilities

test('1. Captain-General (Aura): re-roll 1s within 6", not VEHICLE, not enemies', () => {
  const s = board([
    unitAt('TRAJANN', 1, 20, 40, { abilities: ['Captain-General', 'Moment Shackle'], keywords: ['ADEPTUS CUSTODES', 'INFANTRY', 'CHARACTER'] }),
    unitAt('GUARD_A', 1, 20, 44),
    unitAt('GUARD_B', 1, 34, 40),
    unitAt('TELEMON', 1, 26, 40, { keywords: ['ADEPTUS CUSTODES', 'VEHICLE'], base: 100 }),
    boyz(),
  ]);
  let m = A.attackMods(s, s.units.GUARD_A, s.units.BOYZ, {}, false);
  assert.equal(m.hit_reroll, 'ones');
  assert.equal(m.wound_reroll, 'ones');
  assert.ok(names(m).includes('Captain-General'));
  m = A.attackMods(s, s.units.GUARD_B, s.units.BOYZ, {}, false);
  assert.equal(m.hit_reroll, '');
  assert.ok(!names(A.attackMods(s, s.units.TELEMON, s.units.BOYZ, {}, false)).includes('Captain-General'));
  assert.ok(names(A.attackMods(s, s.units.TRAJANN, s.units.BOYZ, {}, true)).includes('Captain-General'), 'within his own aura');
  s.units.BOYZ.models[0].position = { x: 800, y: 1880 };
  assert.ok(!names(A.attackMods(s, s.units.BOYZ, s.units.GUARD_A, {}, true)).includes('Captain-General'));
  // merge into the aggregator (in place)
  const agg: Dict = { hit_reroll: 'failed', ap: 1, sources: [{ name: 'x' }] };
  A.mergeAttackMods(s, agg, s.units.GUARD_A, s.units.BOYZ, {}, false);
  assert.equal(agg.hit_reroll, 'failed', 'reroll_max keeps the better');
  assert.equal(agg.wound_reroll, 'ones');
  assert.equal(agg.sources.length, 3);
});

test('2. Moment Shackle: offered where it changes an attack; +3 A / 3+ InSv; once per battle, per army', () => {
  const s = board([unitAt('TRAJANN', 1, 20, 40, { abilities: ['Moment Shackle'], keywords: ['ADEPTUS CUSTODES', 'INFANTRY', 'CHARACTER'] }), boyz(20, 38.2)], { phase: 10 });
  const env = envOf(s);
  const ctx = { phase: 'fight', window_id: 'phase_start' };
  const offer = (): Dict | undefined => A.windowOffers(env, 1, 'phase_start', ctx).find((o) => o.stratagem_id === 'cus11e_ab_moment_shackle');
  const o = offer()!;
  assert.deepEqual(o.targets.map((t: Dict) => t.unit_id), ['TRAJANN']);
  assert.ok(o.targets[0].variants.length === 2 && o.targets[0].require_variant);
  for (const [ph, ap, ok] of [[10, 2, true], [8, 2, true], [9, 1, true], [8, 1, false], [7, 1, false], [6, 1, false], [9, 2, false]] as const) {
    s.meta.phase = ph;
    s.meta.active_player = ap;
    assert.equal(!!offer(), ok, `phase ${ph} P${ap}`);
  }
  s.meta.phase = 10;
  s.meta.active_player = 1;
  assert.ok(!A.use(env, 1, 'cus11e_ab_moment_shackle', 'TRAJANN', ctx)!.success, 'refused without an option');
  const res = A.use(env, 1, 'cus11e_ab_moment_shackle', 'TRAJANN', { ...ctx, variant_id: 'attacks' })!;
  assert.ok(res.success && res.cp_cost === 0, JSON.stringify(res));
  applyChanges(s, res.diffs);
  assert.equal(s.units.TRAJANN.flags.cus11e_ab_moment_shackle, 'attacks');
  assert.equal(s.units.TRAJANN.flags.moment_shackle_used, true);
  assert.equal(A.attackMods(s, s.units.TRAJANN, s.units.BOYZ, { name: "Watcher's Axe" }, true).attacks, 3);
  assert.equal(A.attackMods(s, s.units.TRAJANN, s.units.BOYZ, { name: "Eagle's Scream" }, false).attacks, 0);
  assert.equal(offer(), undefined, 'not offered again');
  s.units.TRAJANN.flags.cus11e_ab_moment_shackle = 'invuln';
  assert.equal(getEffectInvuln(s.units.TRAJANN, env), 3, 'EffectPrimitives sees the 3+ InSv');
  const cm: Dict = { invuln: 4 };
  A.decorateAllocModel(cm, s.units.TRAJANN);
  assert.deepEqual(cm, { invuln: 3, cus11e_src_unit_id: 'TRAJANN' });
  const w = cloneValue(s);
  A.onPhaseTransitionInPlace(null, w, 10, 11);
  assert.ok(!Object.hasOwn(w.units.TRAJANN.flags, 'cus11e_ab_moment_shackle') && w.units.TRAJANN.flags.moment_shackle_used, 'expires at the end of the phase; marker stays');
});

test('5. Praesidium Shield: Shield-Captain -1 D per model; Sentinel Guard -1 to wound for S > T', () => {
  const s = board([
    unitAt('SC', 1, 20, 40, { abilities: ['Praesidium Shield'], keywords: ['ADEPTUS CUSTODES', 'INFANTRY', 'CHARACTER'] }),
    unitAt('SENT', 1, 30, 40, { abilities: ['Praesidium Shield'] }),
    boyz(),
  ]);
  const env = envOf(s);
  assert.deepEqual(A.allocatedDamage(env, 3, s.units.SC, s.units.SC.models[0]), { damage: 2, note: 'Praesidium Shield: -1 Damage (3 -> 2) — attack allocated to SC' });
  assert.equal(A.allocatedDamage(env, 1, s.units.SC, s.units.SC.models[0]).damage, 1, 'minimum 1');
  assert.equal(A.allocatedDamage(env, 3, s.units.SC, s.units.SC.models[0], 1).note, '', 'not cumulative with a unit -1 D');
  assert.equal(A.allocatedDamage(env, 3, s.units.SENT, s.units.SENT.models[0]).damage, 3, "the Sentinel Guard's shield is the other rule");
  assert.ok(A.incomingWoundPenalty(s, s.units.SENT, 7, 6) && !A.incomingWoundPenalty(s, s.units.SENT, 6, 6));
  assert.ok(!A.incomingWoundPenalty(s, s.units.SC, 7, 6), "the CHARACTER's shield gives no -1 to wound");
  assert.equal(A.incomingWoundPenaltySource(s, s.units.SENT, 7, 6), 'Praesidium Shield');
  // the pipe hook threads damage (RulesEngine.gd:3740-3747)
  const p = env.ctx.codex.pipe('allocated_damage', env, 3, s.units.SC, s.units.SC.models[0], 0);
  assert.equal(p.value, 2);
});

test('7. Sweeping Advance: eligible to fight at Fight entry (engaged or charged), candidates after', () => {
  const s = board([unitAt('JB', 1, 20, 40, { abilities: ['Sweeping Advance'] }), unitAt('JB2', 1, 40, 40, { abilities: ['Sweeping Advance'], flags: { charged_this_turn: true } }), unitAt('JB3', 1, 60, 40, { abilities: ['Sweeping Advance'] }), boyz(20, 41.9)], { phase: 9 });
  const env = envOf(s);
  const d = env.ctx.codex.each('on_phase_transition', env, 9, 10);
  applyChanges(s, d);
  assert.equal(s.units.JB.flags.cus11e_ab_fight_eligible, true, 'engaged at the start of the Fight phase');
  assert.equal(s.units.JB2.flags.cus11e_ab_fight_eligible, true, 'charged this turn');
  assert.ok(!s.units.JB3.flags.cus11e_ab_fight_eligible);
  s.units.BOYZ.models.forEach((m: Dict) => (m.position = { x: 2000, y: 2000 }));
  assert.deepEqual(A.sweepingAdvanceCandidates(s, []), ['JB', 'JB2'], 'eligible earlier this phase');
  assert.deepEqual(A.sweepingAdvanceCandidates(s, ['JB3']), ['JB', 'JB2', 'JB3'], 'fought');
  const w = cloneValue(s);
  A.onPhaseTransitionInPlace(null, w, 10, 11);
  assert.ok(!Object.hasOwn(w.units.JB.flags, 'cus11e_ab_fight_eligible'), 'cleared when the Fight phase ends');
});

test('8. Vexilla, Seeker\'s Instincts, Swift Onslaught, Mobile Hunter lock, Assault Dropship', () => {
  const s = board([
    unitAt('VEX', 1, 20, 40, { abilities: ['Vexilla'] }),
    unitAt('KC', 1, 30, 40, { abilities: ["Seeker's Instincts"] }),
    unitAt('BC', 1, 40, 40, { abilities: ['Swift Onslaught'] }),
    unitAt('ORION', 1, 50, 40, { abilities: ['Assault Dropship'], keywords: ['ADEPTUS CUSTODES', 'VEHICLE', 'TRANSPORT'] }),
  ]);
  const env = envOf(s);
  assert.ok(A.ignoresLdModifiers(s, 'VEX') && !A.ignoresLdModifiers(s, 'KC'));
  assert.equal(A.moveModifier(s, s.units.KC), 2.0);
  assert.equal(A.chargeRerollSource(s, s.units.BC), 'Swift Onslaught');
  assert.equal(A.advanceRerollSource(s, s.units.KC), "Seeker's Instincts");
  assert.equal(env.ctx.codex.first('advance_reroll_source', env, s.units.KC), "Seeker's Instincts");
  assert.ok(!A.blocksCharge(s.units.BC));
  s.units.BC.flags.cus11e_ab_no_charge = true;
  assert.ok(A.blocksCharge(s.units.BC));
  assert.deepEqual(A.onDisembark(env, 'BC', 'ORION', 'combat'), [], 'tactical only');
  const d = A.onDisembark(env, 'BC', 'ORION', 'tactical');
  applyChanges(s, d);
  assert.ok(A.advanceAllowsCharge(s.units.BC));
});

test('9. Living Fortress / Guardian Eternal (EffectPrimitives through both Ork and Custodes modules)', () => {
  const s = board([unitAt('LF', 1, 20, 40, { abilities: ['Living Fortress', 'Guardian Eternal'], keywords: ['ADEPTUS CUSTODES', 'VEHICLE'] })]);
  const env = envOf(s);
  assert.equal(getEffectWorsenAp(s.units.LF, env), 1);
  assert.equal(getEffectMinusDamage(s.units.LF, env), 1, 'Shooting phase: ranged -1 D');
  s.meta.phase = 10;
  assert.equal(getEffectMinusDamage(s.units.LF, env), 0, 'Fight phase proxy: melee — no Guardian Eternal');
});

test('10. Sword of the Throne mark; Slayer of Tyrants; Stand Vigil / Impenetrable Defence on objectives', () => {
  const s = board([
    unitAt('BC', 1, 20, 20, { abilities: ['Sword of the Throne', 'Slayer of Tyrants'], keywords: ['ADEPTUS CUSTODES', 'INFANTRY', 'CHARACTER'], t: 6 }),
    unitAt('SV', 1, 20, 20.5, { abilities: ['Stand Vigil'] }),
    boyz(20, 24),
    unitAt('DREAD', 2, 40, 40, { keywords: ['ORKS', 'VEHICLE'], t: 9, base: 100 }),
  ], { phase: 6, battle_round: 1 });
  s.board.objectives[0].position = { x: 2400, y: 2400 };
  const env = envOf(s);
  const o = A.windowOffers(env, 1, 'phase_start', { phase: 'command', window_id: 'phase_start' }).find((x) => x.stratagem_id === 'cus11e_ab_sword_of_the_throne')!;
  assert.deepEqual(o.targets[0].secondary.options.map((x: Dict) => x.id), ['BOYZ', 'DREAD'], 'sorted by distance');
  const r = A.use(env, 1, 'cus11e_ab_sword_of_the_throne', 'BC', { phase: 'command', window_id: 'phase_start', secondary_id: 'DREAD' })!;
  assert.ok(r.success);
  applyChanges(s, r.diffs);
  assert.ok(A.attackMods(s, s.units.BC, s.units.DREAD, {}, false).wound_plus, 'mark: +1 to wound');
  assert.ok(!A.attackMods(s, s.units.BC, s.units.BOYZ, {}, false).wound_plus);
  assert.ok(A.attackMods(s, s.units.BC, s.units.DREAD, {}, true).sources.some((x: Dict) => x.name === 'Slayer of Tyrants'), 'T9 > T6');
  assert.ok(!A.attackMods(s, s.units.SV, s.units.BOYZ, {}, true).lethal, 'off objectives');
  s.units.SV.models[0].position = { x: 2400, y: 2400 };
  assert.ok(A.attackMods(s, s.units.SV, s.units.BOYZ, {}, true).lethal, 'Stand Vigil on an objective');
  assert.ok(!A.attackMods(s, s.units.SV, s.units.DREAD, {}, true).lethal, 'not vs VEHICLE');
});

test('11. Purity of Execution (detected +3"), Corner the Quarry, Swift Ruin', () => {
  const s = board([unitAt('VIG', 1, 20, 20, { abilities: ['Purity of Execution'] }), boyz(20, 30), unitAt('KC', 1, 60, 60, { abilities: ['Corner the Quarry'] }), unitAt('VEN', 1, 70, 20, { abilities: ['Swift Ruin'] })]);
  const env = envOf(s);
  const ctx = { unit_id: 'VIG', window_id: 'unit_selected_to_shoot' };
  const o = A.windowOffers(env, 1, 'unit_selected_to_shoot', ctx);
  assert.deepEqual(o[0].targets[0].secondary.options.map((x: Dict) => x.id), ['BOYZ']);
  const r = A.use(env, 1, 'cus11e_ab_purity_of_execution', 'VIG', { ...ctx, secondary_id: 'BOYZ' })!;
  applyChanges(s, r.diffs);
  assert.equal(A.detectionRangeBonus(s, s.units.BOYZ), 3.0);
  assert.equal(A.windowOffers(env, 1, 'unit_selected_to_shoot', ctx).length, 0, 'once per phase');
  assert.equal(A.cornerTheQuarrySource(s, 'BOYZ'), '');
  s.units.BOYZ.models.forEach((m: Dict, i: number) => (m.position = { x: (60 + i * 0.9) * 40, y: 61.8 * 40 }));
  assert.equal(A.cornerTheQuarrySource(s, 'BOYZ'), 'KC');
  assert.equal(A.cornerTheQuarryHazardModifier(s, 'BOYZ'), 0);
  s.units.BOYZ.flags.battle_shocked = true;
  assert.equal(A.cornerTheQuarryHazardModifier(s, 'BOYZ'), -1);
  const ri = { name: 'RAPID INGRESS' };
  assert.ok(A.swiftRuinApplies(s, 1, ri, 'VEN') && !A.swiftRuinApplies(s, 1, { name: 'HEROIC INTERVENTION' }, 'VEN'));
  applyChanges(s, A.swiftRuinRecord(env, 1));
  assert.ok(!A.swiftRuinApplies(s, 1, ri, 'VEN'), 'once per phase, per army');
});

test('12. Neutronium Cascade Mine: once per battle (UnitAbilityManager ledger), mortal wounds', () => {
  const s = board([unitAt('DRAG', 1, 20, 20, { abilities: ['Neutronium Cascade Mine'], keywords: ['ADEPTUS CUSTODES', 'VEHICLE'], base: 100 }), boyz(20, 23.5)], { phase: 7 });
  const env = envOf(s, 5);
  const ctx = { phase: 'movement', window_id: 'phase_start' };
  const o = A.windowOffers(env, 1, 'phase_start', ctx).find((x) => x.stratagem_id === 'cus11e_ab_neutronium_cascade_mine')!;
  assert.deepEqual(o.targets[0].secondary.options.map((x: Dict) => x.id), ['BOYZ']);
  const r = A.use(env, 1, 'cus11e_ab_neutronium_cascade_mine', 'DRAG', { ...ctx, secondary_id: 'BOYZ' })!;
  assert.ok(r.success);
  applyChanges(s, r.diffs as Change[]);
  assert.equal(s.unit_ability_manager.once_per_battle_used['DRAG:Neutronium Cascade Mine'], true);
  assert.equal(A.windowOffers(env, 1, 'phase_start', ctx).filter((x) => x.stratagem_id === 'cus11e_ab_neutronium_cascade_mine').length, 0);
});

// ------------------------------------------------------------------ enhancements

test('E1. Bane of Abominations / Oblivion Knight / Radiant Mantle / Edge of the Blade', () => {
  const s = board([
    unitAt('BEARER', 1, 20, 20, { enh: ['Bane of Abominations'], keywords: ['ADEPTUS CUSTODES', 'INFANTRY', 'CHARACTER'] }),
    unitAt('OK', 1, 30, 20, { enh: ['Oblivion Knight'] }),
    unitAt('RM', 1, 40, 20, { enh: ['Radiant Mantle'] }),
    unitAt('EDGE', 1, 50, 20, { enh: ['Edge of the Blade'], flags: { charged_this_turn: true } }),
    boyz(),
    unitAt('DREAD', 2, 40, 40, { keywords: ['ORKS', 'VEHICLE'] }),
  ]);
  const kinds = (c: Dict[]): string[] => c.map((x) => `${x.kind}:${x.source}`);
  assert.deepEqual(kinds(D.woundEffects(s, s.units.BEARER, s.units.DREAD, true, 5, 5)), ['plus_one:Bane of Abominations']);
  assert.deepEqual(kinds(D.woundEffects(s, s.units.BEARER, s.units.BOYZ, true, 5, 5)), []);
  assert.deepEqual(kinds(D.woundEffects(s, s.units.BEARER, s.units.DREAD, false, 5, 5, undefined, { model_ids: ['X:m1'] })), [], 'a mixed ranged batch is not the bearer\'s');
  assert.deepEqual(kinds(D.hitEffects(s, s.units.OK, s.units.BOYZ, true)), ['plus_one:Oblivion Knight']);
  s.units.BOYZ.flags.battle_shocked = true;
  assert.ok(kinds(D.woundEffects(s, s.units.OK, s.units.BOYZ, true, 5, 5)).includes('plus_one:Oblivion Knight'));
  assert.deepEqual(kinds(D.hitEffects(s, s.units.BOYZ, s.units.RM, true)), ['minus_one:Radiant Mantle']);
  assert.deepEqual(kinds(D.hitEffects(s, s.units.EDGE, s.units.BOYZ, true)), ['reroll_ones:Edge of the Blade']);
  assert.deepEqual(kinds(D.woundEffects(s, s.units.EDGE, s.units.BOYZ, true, 5, 5)), ['reroll_ones:Edge of the Blade']);
});

test('E2. melee grants, Memento Moritoi, Not a Shell Wasted, FNP, Eagle\'s Eye (façade `enh`)', () => {
  const s = board([
    unitAt('FB', 1, 20, 20, { enh: ['Flawless Bladework', 'Auric Exemplar'] }),
    unitAt('HA', 1, 30, 20, { enh: ['From the Hall of Armouries (one per army)'] }),
    unitAt('MM', 1, 40, 20, { enh: ['Memento Moritoi'] }),
    unitAt('NS', 1, 50, 20, { enh: ['Not a Shell Wasted'] }),
    unitAt('GW', 1, 60, 20, { enh: ['Genalchemic Warding'] }),
    unitAt('EE', 1, 70, 20, { enh: ["Eagle's Eye"] }),
    boyz(),
  ]);
  const env = envOf(s);
  assert.deepEqual(D.meleeWeaponGrants(s, s.units.FB, s.units.BOYZ), { sustained: 'Flawless Bladework', lethal: '', devastating: '', cleave: 1, cleave_source: 'Auric Exemplar' });
  assert.equal(D.meleeWeaponGrants(s, s.units.HA, s.units.BOYZ).devastating, 'From the Hall of Armouries');
  const enh = env.ctx.codex.first('enh', env) as E.CustodesEnhancementsApi;
  assert.deepEqual(enh.melee_profile_bonus(s.units.MM), { a: 1, s: 1, d: 1, source: 'Memento Moritoi' });
  assert.equal(enh.ranged_attacks_bonus(s.units.NS), 1);
  assert.equal(enh.ranged_attacks_bonus(s.units.MM), 0);
  assert.equal(env.ctx.codex.minPositive('unit_fnp', env, s.units.GW), 5);
  // Eagle's Eye: offered when the bearer is targeted, 3+ InSv this phase, once per battle
  const ctx = { target_unit_ids: ['EE'] };
  const o = D.windowOffers(env, 1, 'enemy_targets_unit_shooting', ctx);
  assert.deepEqual(o.map((x) => x.stratagem_id), [E.RULE_EAGLES_EYE]);
  const r = D.useRuleOffer(env, 1, E.RULE_EAGLES_EYE, 'EE', ctx)!;
  applyChanges(s, r.diffs);
  assert.equal(D.invulnSave(s, s.units.EE, false), 3);
  assert.equal(D.windowOffers(env, 1, 'enemy_targets_unit_shooting', ctx).length, 0, 'once per battle');
  s.meta.phase = 9;
  assert.equal(D.invulnSave(s, s.units.EE, false), 0, 'this phase only');
});

test('E3. Sally Forth / Auric Eagle / Combat Deployment / Anti-gravitic Mobility / Unstoppable Destroyer / Lightning Descent', () => {
  const s = board([
    unitAt('SF', 1, 20, 20, { enh: ['Sally Forth'], keywords: ['ADEPTUS CUSTODES', 'INFANTRY', 'CHARACTER'] }),
    unitAt('INF', 1, 20, 23, { flags: { advanced: true } }),
    unitAt('AE', 1, 30, 20, { enh: ['Auric Eagle (upgrade)'] }),
    unitAt('T', 1, 40, 20, { enh: ['Combat Deployment'], keywords: ['ADEPTUS CUSTODES', 'VEHICLE', 'TRANSPORT', 'GRAV-ASSAULT'] }),
    unitAt('AG', 1, 50, 20, { enh: ['Anti-gravitic Mobility'], keywords: ['ADEPTUS CUSTODES', 'VEHICLE', 'GRAV-ASSAULT'] }),
    unitAt('UD', 1, 60, 20, { enh: ['Unstoppable Destroyer'] }),
    unitAt('LD', 1, 70, 20, { enh: ['Lightning Descent'] }),
  ], { phase: 9 });
  const env = envOf(s);
  const o = D.windowOffers(env, 1, E.WINDOW_PHASE_START, {});
  const sf = o.find((x) => x.stratagem_id === E.RULE_SALLY_FORTH)!;
  assert.ok(sf.targets.some((t: Dict) => t.unit_id === 'INF' && t.advanced));
  assert.deepEqual(E.phaseStartWindowEntries(env).map((e) => e.player), [1]);
  const r = D.useRuleOffer(env, 1, E.RULE_SALLY_FORTH, 'INF', {})!;
  assert.ok(r.success && r.reopen_window === false);
  applyChanges(s, r.diffs);
  assert.ok(D.advanceAllowsCharge(s, s.units.INF));
  assert.equal(D.advanceRollBonus(s, s.units.AE), 1);
  assert.equal(D.chargeRollBonus(s, s.units.AE), 1);
  applyChanges(s, E.onUnitDisembarked(env, 'INF', 'T'));
  assert.equal(D.chargeRerollSource(s, s.units.INF), 'Combat Deployment');
  assert.ok(E.blocksSnapShooting(s, s.units.INF));
  assert.ok(D.fallBackAllowsShoot(s, s.units.AG));
  assert.equal(E.fightMoveCap(s, 'UD', 3.0), 4.0);
  assert.ok(E.anyConsolidationMode(s, 'UD'));
  s.meta.phase = 7;
  s.meta.battle_round = 1;
  assert.ok(D.canIngressFirstRound(s, s.units.LD));
  s.meta.active_player = 2;
  assert.ok(!D.canIngressFirstRound(s, s.units.LD));
  // next Command phase: stale turn flags go
  s.meta.battle_round = 3;
  s.meta.active_player = 1;
  applyChanges(s, D.onCommandPhaseStart(env, 1));
  assert.ok(!Object.hasOwn(s.units.INF.flags, E.F_SALLY_FORTH) && !Object.hasOwn(s.units.INF.flags, E.F_COMBAT_DEPLOYMENT));
});

test('E4. Leonine Ferocity / Celeritous Sentries: -1CP override, once per phase', () => {
  const s = board([unitAt('LF', 1, 20, 20, { enh: ['Leonine Ferocity'] }), unitAt('CS', 1, 30, 20, { enh: ['Celeritous Sentries'], keywords: ['ADEPTUS CUSTODES', 'INFANTRY', 'TRUSTED SENTINEL'] })]);
  const env = envOf(s);
  const ov = E.stratagemOverride(s, 1, 'rapid_ingress_11e', 'LF');
  assert.deepEqual(ov, { applies: true, source: 'Leonine Ferocity', cost_delta: -1, flag: E.F_LEONINE_STAMP, bearer_id: 'LF' });
  assert.equal(env.ctx.codex.first('stratagem_override', env, 1, 'rapid_ingress', 'LF')?.source, 'Leonine Ferocity');
  applyChanges(s, env.ctx.codex.concat('record_stratagem_override', env, ov) as Change[]);
  assert.equal(E.stratagemOverride(s, 1, 'rapid_ingress', 'LF').applies, false, 'once per phase, per army');
  assert.equal(E.stratagemOverride(s, 1, 'heroic_intervention', 'CS').source, 'Celeritous Sentries');
  assert.deepEqual(E.recordStratagemOverride(env, { applies: true, sw11e: true, flag: 'x', bearer_id: 'CS' }), [], 'an SW override is not recorded here');
});

test('E5. Superior Creation: 2+ back up with 3 wounds, once per battle (per army)', () => {
  const s = board([unitAt('SCR', 1, 20, 20, { enh: ['Superior Creation'], wounds: 6 }), boyz(20, 40)]);
  s.units.SCR.models[0].alive = false;
  s.units.SCR.models[0].current_wounds = 0;
  const env = envOf(s, 3);
  const out = E.resolveSuperiorCreation(env, { rollD6: () => [4] });
  const paths = out.diffs.map((d: Dict) => d.path);
  assert.deepEqual(paths, ['units.SCR.flags.cus11e_superior_creation_done', 'units.SCR.models.0.alive', 'units.SCR.models.0.current_wounds', 'units.SCR.models.0.position']);
  assert.equal(out.diffs[2].value, 3);
  applyChanges(s, out.diffs);
  assert.deepEqual(E.resolveSuperiorCreation(env, { rollD6: () => [6] }).diffs, [], 'spent');
  const s2 = board([unitAt('SCR', 1, 20, 20, { enh: ['Superior Creation'] })]);
  s2.units.SCR.models[0].alive = false;
  const fail = E.resolveSuperiorCreation(envOf(s2), { rollD6: () => [1] });
  assert.deepEqual(fail.diffs.map((d: Dict) => d.path), ['units.SCR.flags.cus11e_superior_creation_done']);
});

test("E6. Inspirational Exemplar / Pareldor's Caducatrix / Blinding Light (Orb ledger)", () => {
  const s = board([
    unitAt('IE', 1, 20, 20, { enh: ['Inspirational Exemplar'] }),
    unitAt('SHOCK', 1, 20, 25, { flags: { battle_shocked: true } }),
    unitAt('CAD', 1, 40, 20, { enh: ["Pareldor's Caducatrix"], wounds: 7 }),
    unitAt('ORB', 1, 50, 20, { enh: ['Auriferous Orb'] }),
    boyz(50, 28),
  ], { phase: 8 });
  s.units.CAD.models[0].current_wounds = 2;
  const env = envOf(s, 11);
  const ids = D.windowOffers(env, 1, E.WINDOW_PHASE_START, {}).map((o) => o.stratagem_id);
  assert.deepEqual(ids, [E.RULE_CADUCATRIX, E.RULE_INSPIRATIONAL]);
  const ie = gameLogOf(s, () => D.useRuleOffer(env, 1, E.RULE_INSPIRATIONAL, 'SHOCK', {})!);
  let r = ie.out;
  // CustodesEnhancements.gd:919-921: _log(msg) + _event(player, msg) — the Game Log entry is Godot's text
  assert.deepEqual(ie.entries, [[1, `INSPIRATIONAL EXEMPLAR — ${String(s.units.SHOCK.meta.name)} is no longer battle-shocked`]]);
  applyChanges(s, r.diffs);
  assert.equal(s.units.SHOCK.flags.battle_shocked, false);
  r = D.useRuleOffer(env, 1, E.RULE_CADUCATRIX, 'CAD', {})!;
  applyChanges(s, r.diffs);
  assert.ok(s.units.CAD.models[0].current_wounds >= 6 && s.units.CAD.models[0].current_wounds <= 7, String(s.units.CAD.models[0].current_wounds));
  assert.deepEqual(D.windowOffers(env, 1, E.WINDOW_PHASE_START, {}), [], 'both spent');
  // Blinding Light: the Orb's hits this phase feed the offer
  assert.deepEqual(D.windowOffers(env, 1, 'unit_has_shot', { unit_id: 'ORB' }), []);
  const before = cloneValue(s.phase_state ?? null);
  env.ctx.codex.each('note_ranged_hits', env, s.units.ORB, 'auriferous_orb', 'BOYZ', 2);
  assert.notDeepEqual(s.phase_state ?? null, before, 'the ledger write lands at once (Godot static)');
  const bl = D.windowOffers(env, 1, 'unit_has_shot', { unit_id: 'ORB' });
  assert.deepEqual(bl[0].targets[0].secondary.options.map((o: Dict) => o.id), ['BOYZ']);
  r = D.useRuleOffer(env, 1, E.RULE_BLINDING_LIGHT, 'ORB', { unit_id: 'ORB', secondary_id: 'BOYZ' })!;
  applyChanges(s, r.diffs);
  assert.ok(D.hitEffects(s, s.units.BOYZ, s.units.ORB, false).some((c) => c.source.startsWith('Blinding Light')));
  s.meta.active_player = 2;
  applyChanges(s, D.onCommandPhaseStart(env, 2));
  assert.equal(s.units.BOYZ.flags[E.F_BLINDING_LIGHT], 1, "lasts through the opponent's turn");
  s.meta.active_player = 1;
  applyChanges(s, D.onCommandPhaseStart(env, 1));
  assert.ok(!Object.hasOwn(s.units.BOYZ.flags, E.F_BLINDING_LIGHT), "ends at the start of the Orb player's next turn");
  applyChanges(s, env.ctx.codex.each('on_phase_end', env, 8));
  assert.deepEqual(E.orbHitUnitIds(s, 'ORB'), [], 'Orb ledger cleared at the end of the phase');
});
