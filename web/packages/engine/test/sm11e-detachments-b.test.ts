// Port of 40k/tests/test_sm11e_detachments_b.gd (Codex: Space Marines 11e,
// generic detachments group B: SMDetachmentsB.gd -> src/codex/space_marines/
// detachments-b.ts) against the same fixture, tests/saves/
// sm11e_m2b_marines_active.w40ksave (P1 Space Marines with all eight group-B
// detachments vs P2 Orks, round 2, P1's Command phase).
//
// Every check that exercises SMDetachmentsB's logic is ported, through the
// engine query Godot's check went through (the attack-mod aggregator,
// stratagem offers / use / CP preview, OC, scouts, -1 D, wound penalty, real
// ranged / melee resolution A/B). NOT PORTED (and why):
//   A. EnhancementRules11e bearer restrictions: data layer
//      (src/data/army/enhancement-rules.ts), not this module.
//   E. MovementPhase.get_available_actions reinforcement listing (2.12, Y3).
//   J. GameState.get_scout_units_for_player (not ported; unit_has_scout /
//      get_scout_distance are).
//   V. FactionAbilityManager's redeploy table (get_redeploy_enhancement_name,
//      get_razgit_eligible_units: unported 2.8 manager): the codex half
//      (redeploy_enhancement) is checked.
//   X. "edition 10: nothing": the JS engine is 11e only (plan §10.1).
//   Y. AIDecisionMaker.decide_window_stratagem (Phase 4): this module's
//      ai_decide is checked. "Game Log line" checks read the module's
//      debug-log line (GameEventLog is UI, Phase 5).
// Driven through the real phases (test/support/sm11e.ts phaseCtx): C
// DECLARE_CHARGE + CHARGE_ROLL (seed 3: 9, not failed), L BEGIN_ADVANCE
// (Honour of Vigilance free re-roll), W CommandPhase._handle_battle_shock_test.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ork11eAbMods, ork11eAbWoundPenalty, ork11eAbWoundPenaltyName } from '../src/attack/faction.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import { resolveMeleeAttacks } from '../src/attack/melee.ts';
import { resolveShoot } from '../src/attack/ranged.ts';
import { forceBattleShockTest } from '../src/abilities/faction.ts';
import { availableDoctrines, doctrineAvailable, doctrineLimit, fallBackAllowsShoot, selectDoctrineDiffs } from '../src/codex/astartes/doctrines.ts';
import { activeDoctrines, doctrineActive, groupInRangeOfAnyObjective, isSmArmy } from '../src/codex/astartes/common.ts';
import { unitDistanceInches } from '../src/codex/common.ts';
import * as B from '../src/codex/space_marines/detachments-b.ts';
import { Tx } from '../src/core/tx.ts';
import { getUnitWeapons } from '../src/data/loadout/stamping.ts';
import { getEffectMinusDamage } from '../src/effects/query.ts';
import { modelOc } from '../src/missions/oc.ts';
import { baseEnter } from '../src/phases/base.ts';
import { scoutDistance, unitHasScout } from '../src/phases/setup/queries.ts';
import { nodeLoadoutContext } from '../src/replay/godot-ui-effects.ts';
import { GodotRng } from '../src/rng/index.ts';
import { countModelsInHalfRange } from '../src/rules/targeting.ts';
import { getAllWindowOffers, getWindowOffers } from '../src/stratagems/offers.ts';
import { useStratagem } from '../src/stratagems/use.ts';
import { canUseStratagem, previewCpCost } from '../src/stratagems/validate.ts';
import { act, applyDiffs, declineWindows, enterPhase, env, fac, flagsOf, loadFixture, phaseCtx, recordingLogger, smCtx, unitOf } from './support/sm11e.ts';
import { handleBattleShockTest } from '../src/phases/command/battle-shock.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import { CODEX_MODULES, registerCodexModules } from '../src/codex/register.ts';
import { snapShootingTargets11e } from '../src/attack/overwatch.ts';
import { checkUnitsInEngagementRange, isUnitEngaged } from '../src/rules/engagement.ts';
import { getWeaponProfile } from '../src/weapons/catalog.ts';
import type { EngineContext } from '../src/engine/context.ts';
import type { Obj } from './support/sm11e.ts';

const FIXTURE = 'sm11e_m2b_marines_active';
const PHASE_COMMAND = 6;
const PHASE_MOVEMENT = 7;
const PHASE_SHOOTING = 8;
const PHASE_CHARGE = 9;
const PX = 40.0;

const ALL_DETS = ['Terminator Storm Force', 'Assault Brethren', 'Gravis Linebreaker Force', 'Devastator Brethren', 'Gravis Siege Force', 'Tactical Brethren', 'Ironclad Champions', 'Tacticus Firestorm Force'];

const AINT = 'U_ASSAULT_INTERCESSOR_SQUAD_A';
const BOYZ = 'U_BOYZ_B';
const REDEMPTOR = 'U_REDEMPTOR_DREADNOUGHT_A';
const DREAD = 'U_DEFF_DREAD_A';
const GRETS = 'U_GRETCHIN_C';
const TERMS = 'U_TERMINATOR_SQUAD_A';
const LT_COMBI = 'U_LIEUTENANT_WITH_COMBI_WEAPON_A';
const INT = 'U_INTERCESSOR_SQUAD_A';
const MEGA = 'U_MEGANOBZ_A';
const JUDICIAR = 'U_JUDICIAR_A';
const LT = 'U_LIEUTENANT_A';
const BALLISTUS = 'U_BALLISTUS_DREADNOUGHT_A';
const HINT = 'U_HEAVY_INTERCESSOR_SQUAD_A';
const CAP_GRAVIS = 'U_CAPTAIN_IN_GRAVIS_ARMOUR_A';
const BIOLOGIS = 'U_APOTHECARY_BIOLOGIS_A';
const CAPTAIN = 'U_CAPTAIN_A';
const ANCIENT = 'U_ANCIENT_A';
const CAP_TERM = 'U_CAPTAIN_IN_TERMINATOR_ARMOUR_A';
const LIB_TERM = 'U_LIBRARIAN_IN_TERMINATOR_ARMOUR_A';

// RulesEngine.make_rng() for the codex dice: a seeded RNGService.
let diceSeed = 7;
const logger = recordingLogger();
const ctx = smCtx({
  logger,
  stratagemRules: {
    make_rng: () => {
      const r = new GodotRng(BigInt(diceSeed));
      return { roll_d6: (n: number) => r.rollD6(n) };
    },
  },
});
const LOADOUT = nodeLoadoutContext();
/**
 * Every ported codex module (CODEX_MODULES, Space Marines included) with the
 * FIRE OVERWATCH rules queries wired to their ports (the name predates the SM
 * stratagem groups' port, when the dispatcher was left out).
 */
const ctxNoDispatcher: EngineContext = smCtx({
  logger,
  codex: registerCodexModules(new CodexHooks()),
  // The rules queries of the FIRE OVERWATCH offer, wired to their ports (2.2 / 2.6 / 2.1).
  stratagemRules: {
    is_unit_engaged: (id: string, board: Obj) => isUnitEngaged(id, board),
    check_units_in_engagement_range: (a: Obj, b: Obj, board: Obj) => checkUnitsInEngagementRange(a, b, board),
    snap_shooting_targets_11e: (id: string, board: Obj) => snapShootingTargets11e(createAttackEnv(ctxNoDispatcher, board, LOADOUT), id, board) as never,
    // StratagemManager.gd:4253-4263: any weapon whose profile type is not melee.
    unit_has_ranged_weapon_11e: (id: string, board: Obj) => {
      const w = getUnitWeapons(id, board, LOADOUT);
      return Object.keys(w).some((mid) => w[mid].some((wid) => String((getWeaponProfile(wid, board, { legacy: LOADOUT.legacy }) as Obj).type ?? '').toLowerCase() !== 'melee'));
    },
  },
});

/** The Godot test's _restore(): the fixture as loaded, then its normalisation. */
function fresh(): Obj {
  const s = loadFixture(FIXTURE);
  for (const uid of Object.keys(s.units)) {
    const u = s.units[uid];
    for (const m of u.models) {
      m.alive = true;
      m.current_wounds = m.wounds ?? 1;
    }
    u.flags = {};
    u.status = 2;
    delete u.attached_to;
    if (Object.hasOwn(u, 'attachment_data')) u.attachment_data = { attached_characters: [] };
  }
  s.meta.active_player = 1;
  s.meta.battle_round = 2;
  s.meta.phase = PHASE_COMMAND;
  for (const p of ['1', '2']) {
    for (const k of Object.keys(s.factions[p])) if (k.startsWith('sw11e_') || k.startsWith('sm11e_')) delete s.factions[p][k];
    s.players[p].cp = 6;
  }
  setDets(s, 1, [...ALL_DETS]);
  return s;
}

function setDets(s: Obj, p: number, dets: string[]): void {
  fac(s, p).detachment = dets[0];
  fac(s, p).detachments = dets;
}
const without = (det: string): string[] => ALL_DETS.filter((d) => d !== det);
function attach(s: Obj, charId: string, bodyId: string): void {
  unitOf(s, charId).attached_to = bodyId;
  unitOf(s, bodyId).attachment_data = { attached_characters: [charId] };
}
function moveTo(s: Obj, uid: string, x: number, y: number): void {
  const ms = s.units[uid].models;
  let cx = 0;
  let cy = 0;
  for (const m of ms) {
    cx += Number(m.position.x);
    cy += Number(m.position.y);
  }
  const dx = x * PX - cx / ms.length;
  const dy = y * PX - cy / ms.length;
  for (const m of ms) m.position = { x: Number(m.position.x) + dx, y: Number(m.position.y) + dy };
}
const E = (s: Obj) => env(ctx, s);
const mods = (s: Obj, atk: string, tgt: string, melee: boolean, wp: Obj = { name: 'test' }): Obj => ork11eAbMods(E(s), unitOf(s, atk), unitOf(s, tgt), wp, melee, s);
const srcNames = (m: Obj): string[] => (m.sources ?? []).map((x: Obj) => String(x.name ?? ''));
const logged = (needle: string): boolean => logger.lines.some((l) => l.includes(needle));

function meleeWeapon(s: Obj, uid: string): string {
  for (const w of unitOf(s, uid).meta.weapons) if (String(w.type ?? '').toLowerCase() === 'melee') return String(w.name);
  return '';
}
function rangedWeaponId(s: Obj, uid: string, nameHas: string): string {
  const w = getUnitWeapons(uid, s, LOADOUT);
  for (const mid of Object.keys(w)) {
    for (const wid of w[mid]) {
      if (String(wid).endsWith('_melee')) continue;
      if (nameHas === '' || String(wid).toLowerCase().includes(nameHas.toLowerCase())) return String(wid);
    }
  }
  return '';
}
function melee(s: Obj, atk: string, tgt: string, weapon: string, seed: number): Obj[] {
  const board = structuredClone(s);
  const res = resolveMeleeAttacks(createAttackEnv(ctx, board, LOADOUT), { type: 'FIGHT', actor_unit_id: atk, payload: { assignments: [{ attacker: atk, target: tgt, weapon }] } }, board, new GodotRng(BigInt(seed)));
  return (res.dice ?? []) as Obj[];
}
function shoot(s: Obj, atk: string, tgt: string, weaponId: string, seed: number): Obj {
  const board = structuredClone(s);
  const modelIds = board.units[atk].models.map((m: Obj) => String(m.id));
  return resolveShoot(createAttackEnv(ctx, board, LOADOUT), { type: 'SHOOT', actor_unit_id: atk, payload: { assignments: [{ weapon_id: weaponId, target_unit_id: tgt, model_ids: modelIds }] } }, board, new GodotRng(BigInt(seed))) as Obj;
}
const diceOf = (blocks: Obj[], prefix: string): Obj[] => blocks.filter((b) => b !== null && typeof b === 'object' && String(b.context ?? '').startsWith(prefix));
function ledgerHas(blocks: Obj[], needle: string): boolean {
  for (const b of blocks) {
    if (b === null || typeof b !== 'object') continue;
    for (const e of b.modifier_ledger ?? []) if (String(e.source ?? '').includes(needle)) return true;
  }
  return false;
}
const rollCount = (blocks: Obj[]): number => diceOf(blocks, 'to_hit').reduce((n, b) => n + (b.rolls_raw ?? b.rolls ?? []).length, 0);

test('gating: P1 is a Space Marine army, P2 (Orks) is not', () => {
  const s = fresh();
  assert.ok(isSmArmy(s, 1));
  assert.ok(!isSmArmy(s, 2));
});

test('B. Assault / Devastator / Tactical Mastery (the doctrineExtraSource hook through doctrineLimit)', () => {
  const s = fresh();
  const e = E(s);
  setDets(s, 1, ['Assault Brethren']);
  assert.equal(doctrineLimit(e, 1, 'assault'), 2, 'Assault Brethren: assault doctrine 2 selections');
  assert.ok(doctrineLimit(e, 1, 'devastator') === 1 && doctrineLimit(e, 1, 'tactical') === 1, '... devastator / tactical 1');
  assert.equal(B.doctrineExtraSource(s, 1, 'assault'), 'Assault Mastery', 'extra source named Assault Mastery');
  assert.equal(ctx.codex.first('doctrine_extra_source', e, 1, 'assault'), 'Assault Mastery', '... through the hook');
  setDets(s, 1, ['Devastator Brethren']);
  assert.ok(doctrineLimit(e, 1, 'devastator') === 2 && doctrineLimit(e, 1, 'assault') === 1, 'Devastator Brethren: devastator 2, assault 1');
  setDets(s, 1, ['Tactical Brethren']);
  assert.ok(doctrineLimit(e, 1, 'tactical') === 2 && doctrineLimit(e, 1, 'devastator') === 1, 'Tactical Brethren: tactical 2');
  setDets(s, 1, ['Assault Brethren', 'Devastator Brethren']);
  assert.ok(doctrineLimit(e, 1, 'assault') === 2 && doctrineLimit(e, 1, 'devastator') === 2, 'both: assault 2 and devastator 2');
  setDets(s, 1, ['Gladius Task Force', 'Assault Brethren']);
  assert.equal(doctrineLimit(e, 1, 'assault'), 3, '+ Gladius: assault 3 (Mastery + Codex Discipline)');
  assert.equal(doctrineLimit(e, 1, 'tactical'), 2, '+ Gladius: tactical 2 (Codex Discipline)');
  fac(s, 1).sw11e_doctrines_used = { assault: 3 };
  assert.equal(doctrineLimit(e, 1, 'tactical'), 1, 'Codex Discipline spent on assault (3rd use): tactical back to 1');
  fac(s, 1).sw11e_doctrines_used = { assault: 2 };
  assert.equal(doctrineLimit(e, 1, 'tactical'), 2, 'assault used twice (Mastery only): Codex Discipline still free for tactical');
  fac(s, 1).sw11e_doctrines_used = { tactical: 2 };
  assert.equal(doctrineLimit(e, 1, 'assault'), 2, 'Codex Discipline spent on tactical: assault back to 2 (Mastery)');
  setDets(s, 1, ['Assault Brethren']);
  fac(s, 1).sw11e_doctrines_used = { assault: 1 };
  assert.ok(doctrineAvailable(e, 1, 'assault'), 'assault used once: still available (Assault Mastery)');
  fac(s, 1).sw11e_doctrines_used = { assault: 2 };
  assert.ok(!doctrineAvailable(e, 1, 'assault'), 'assault used twice: no more');
  setDets(s, 1, ['Ironclad Champions']);
  fac(s, 1).sw11e_doctrines_used = { assault: 1 };
  assert.ok(!doctrineAvailable(e, 1, 'assault'), 'without Assault Brethren: once');
  assert.equal(B.doctrineExtraSelections(s, 2, 'assault'), 0, 'Orks: no Mastery');
  // A real selection through the Space Wolves pipeline.
  const s2 = fresh();
  fac(s2, 1).name = 'Space Wolves';
  setDets(s2, 1, ['Assault Brethren']);
  fac(s2, 1).sw11e_doctrines_used = { assault: 1 };
  const r1 = selectDoctrineDiffs(E(s2), 1, 'assault');
  assert.ok(r1.success, `Space Wolves + Assault Brethren: second ASSAULT selection is valid ${JSON.stringify(r1)}`);
  fac(s2, 1).sw11e_doctrines_used = { assault: 2 };
  assert.ok(!selectDoctrineDiffs(E(s2), 1, 'assault').success, '... a third is refused');
});

test('C. Death Blow (Terminator Storm Force)', () => {
  let s = fresh();
  assert.equal(B.chargeRollBonus(s, unitOf(s, TERMS)), 1, 'Terminator Squad +1 to charge rolls');
  assert.equal(ctx.codex.sum('charge_roll_bonus', E(s), unitOf(s, TERMS)), 1, '... through the hook');
  assert.equal(B.chargeRollBonus(s, unitOf(s, INT)), 0, 'Intercessors: no');
  assert.equal(B.chargeRollBonus(s, unitOf(s, BOYZ)), 0, 'Orks: no');
  attach(s, CAP_TERM, INT);
  assert.equal(B.chargeRollBonus(s, unitOf(s, INT)), 1, 'an Attached unit with a TERMINATOR component: +1');
  s = fresh();
  setDets(s, 1, without('Terminator Storm Force'));
  assert.equal(B.chargeRollBonus(s, unitOf(s, TERMS)), 0, 'without Terminator Storm Force: none');
  // A real charge roll (seeded): the Terminators charge the Gretchin, +1 applied.
  s = fresh();
  const pctx = phaseCtx({ logger });
  enterPhase(pctx, s, PHASE_CHARGE);
  declineWindows(pctx, s, 6);
  const a = act(pctx, s, { type: 'DECLARE_CHARGE', actor_unit_id: TERMS, player: 1, payload: { target_unit_ids: [GRETS] } });
  assert.ok(a.success, `DECLARE_CHARGE Terminators -> Gretchin: ${a.error ?? JSON.stringify(a.errors ?? '')}`);
  declineWindows(pctx, s, 6);
  pctx.seeds = new SeedSource({ testModeSeed: 3 }); // RE.set_test_seed(3)
  let r = act(pctx, s, { type: 'CHARGE_ROLL', actor_unit_id: TERMS, player: 1 });
  if (r.result?.awaiting_reroll) r = act(pctx, s, { type: 'DECLINE_COMMAND_REROLL', actor_unit_id: TERMS, player: 1 });
  const cr: Obj = ((r.result?.dice ?? []) as Obj[])[0] ?? {};
  const rolls = (cr.rolls ?? [0, 0]) as number[];
  assert.ok(Number(cr.charge_bonus) === 1 && Number(cr.total) === Number(rolls[0]) + Number(rolls[1]) + 1, `the charge roll total is 2D6 + 1 (Death Blow): ${JSON.stringify(cr)}`);
  assert.equal(Number(cr.total), 9, `RE.set_test_seed(3): Godot rolls 8, +1 = 9 (${JSON.stringify(rolls)})`);
  assert.equal(cr.charge_failed, false, `8 + 1 = 9 reaches the Gretchin 9" away (charge not failed): ${JSON.stringify(cr)}`);
});

test('D. Champion of the First Company', () => {
  let s = fresh();
  const m = mods(s, CAP_TERM, BOYZ, true);
  assert.ok(m.lethal && srcNames(m).includes('Champion of the First Company'), `bearer's melee attacks have [LETHAL HITS] ${JSON.stringify(m)}`);
  assert.ok(!mods(s, CAP_TERM, BOYZ, false).lethal, 'not ranged');
  assert.ok(!mods(s, TERMS, BOYZ, true).lethal, 'Terminator Squad (unled): no');
  attach(s, CAP_TERM, TERMS);
  assert.ok(mods(s, TERMS, BOYZ, true).lethal, "led Terminator Squad: 'this unit' — the bodyguard's melee too");
  s = fresh();
  setDets(s, 1, without('Terminator Storm Force'));
  assert.ok(!mods(s, CAP_TERM, BOYZ, true).lethal, 'without Terminator Storm Force: no');
});

test('E. Corporeum Reliquary', () => {
  const s = fresh();
  s.meta.battle_round = 1;
  s.meta.phase = PHASE_MOVEMENT;
  unitOf(s, LIB_TERM).status = 1; // IN_RESERVES
  unitOf(s, LIB_TERM).reserve_type = 'deep_strike';
  assert.ok(B.canIngressFirstRound(s, unitOf(s, LIB_TERM)), 'round 1, own Movement phase: the bearer can make an ingress move');
  assert.ok(ctx.codex.any('can_ingress_first_round', E(s), unitOf(s, LIB_TERM)), '... through the hook');
  assert.ok(!B.canIngressFirstRound(s, unitOf(s, TERMS)), 'Terminator Squad (no bearer): no');
  attach(s, LIB_TERM, TERMS);
  assert.ok(B.canIngressFirstRound(s, unitOf(s, TERMS)), 'led Terminator Squad: the Attached unit can');
  s.meta.active_player = 2;
  assert.ok(!B.canIngressFirstRound(s, unitOf(s, TERMS)), "not in the opponent's Movement phase");
  s.meta.active_player = 1;
  s.meta.phase = PHASE_SHOOTING;
  assert.ok(!B.canIngressFirstRound(s, unitOf(s, TERMS)), 'not in the Shooting phase');
});

function meleeSustained(s: Obj, atk: string, tgt: string, seed: number): { sustained: boolean; extra: number } {
  const blocks = melee(s, atk, tgt, meleeWeapon(s, atk), seed);
  const out = { sustained: false, extra: 0 };
  for (const b of diceOf(blocks, 'hit_roll')) {
    if (Number(b.sustained_bonus_hits ?? 0) > 0 || Number(b.sustained_hits_value ?? 0) > 0 || Boolean(b.sustained_hits_weapon ?? false)) out.sustained = true;
    out.extra += Number(b.sustained_bonus_hits ?? 0);
  }
  return out;
}

test('F. Furious Assault', () => {
  const s = fresh();
  const m = mods(s, AINT, BOYZ, true);
  assert.ok(Number(m.sustained) === 1 && srcNames(m).includes('Furious Assault'), `melee [SUSTAINED HITS 1] vs Boyz ${JSON.stringify(m)}`);
  assert.equal(Number(mods(s, AINT, DREAD, true).sustained ?? 0), 0, 'not vs a VEHICLE (Deff Dread)');
  assert.equal(Number(mods(s, AINT, BOYZ, false).sustained ?? 0), 0, 'not ranged');
  const withEnh = meleeSustained(s, AINT, BOYZ, 21);
  setDets(s, 1, without('Assault Brethren'));
  const withoutEnh = meleeSustained(s, AINT, BOYZ, 21);
  assert.ok(withEnh.sustained, `real melee A/B (seed 21): the hit roll block carries [SUSTAINED HITS 1] with the detachment ${JSON.stringify(withEnh)}`);
  assert.ok(!withoutEnh.sustained, `... and not without it ${JSON.stringify(withoutEnh)}`);
  assert.ok(withEnh.extra > 0 && withoutEnh.extra === 0, `... sustained bonus hits ${withEnh.extra} vs ${withoutEnh.extra}`);
});

test("G. Imperium's Sword (no weapon profile in the source)", () => {
  const s = fresh();
  unitOf(s, CAPTAIN).meta.enhancements = ["Imperium's Sword"];
  const m = mods(s, CAPTAIN, BOYZ, true);
  assert.equal(srcNames(m).filter((n) => n.includes('Imperium')).length, 0, 'no invented effect (the printed weapon profile is missing)');
  assert.ok(B.isGroupBEnhancement("Imperium's Sword"), 'it is a known group-B enhancement');
});

test('H. Walking Fortress (Gravis Linebreaker Force)', () => {
  let s = fresh();
  assert.ok(!mods(s, HINT, MEGA, false).hit_plus, 'no move: no bonus');
  flagsOf(s, HINT).moved = true;
  const m = mods(s, HINT, MEGA, false);
  assert.ok(m.hit_plus && srcNames(m).includes('Walking Fortress (Gravis Linebreaker Force)'), `normal move: ranged +1 to hit ${JSON.stringify(m)}`);
  assert.ok(!mods(s, HINT, MEGA, true).hit_plus, 'not melee');
  flagsOf(s, HINT).advanced = true;
  assert.ok(!mods(s, HINT, MEGA, false).hit_plus, 'advanced: no');
  delete flagsOf(s, HINT).advanced;
  flagsOf(s, HINT).fell_back = true;
  assert.ok(!mods(s, HINT, MEGA, false).hit_plus, 'fell back: no');
  delete flagsOf(s, HINT).fell_back;
  flagsOf(s, HINT).remained_stationary = true;
  assert.ok(!mods(s, HINT, MEGA, false).hit_plus, 'remained stationary: no');
  delete flagsOf(s, HINT).remained_stationary;
  flagsOf(s, INT).moved = true;
  assert.ok(!mods(s, INT, MEGA, false).hit_plus, 'a TACTICUS unit that moved: no');
  setDets(s, 1, without('Gravis Linebreaker Force'));
  assert.ok(!mods(s, HINT, MEGA, false).hit_plus, 'without Gravis Linebreaker Force: no');
  // A/B: a real ranged resolution after a normal move — the hit ledger names it.
  s = fresh();
  flagsOf(s, HINT).moved = true;
  flagsOf(s, HINT).moved_max_inches = 5.0;
  const wid = rangedWeaponId(s, HINT, 'heavy_bolt_rifle');
  assert.notEqual(wid, '', 'the Heavy Intercessors have a heavy bolt rifle');
  const withR = shoot(s, HINT, GRETS, wid, 9);
  setDets(s, 1, without('Gravis Linebreaker Force'));
  const withoutR = shoot(s, HINT, GRETS, wid, 9);
  assert.ok(ledgerHas(withR.dice ?? [], 'Walking Fortress'), `real shooting (${wid}): ledger names Walking Fortress`);
  assert.ok(!ledgerHas(withoutR.dice ?? [], 'Walking Fortress'), '... not without the detachment (same seed)');
});

test('I. Indefatigable Fortitude', () => {
  const s = fresh();
  unitOf(s, CAP_GRAVIS).meta.enhancements = ['Indefatigable Fortitude'];
  assert.ok(ork11eAbWoundPenalty(E(s), unitOf(s, CAP_GRAVIS), 7, 6), 'S7 vs the bearer (T6): -1 to wound');
  assert.equal(ork11eAbWoundPenaltyName(E(s), unitOf(s, CAP_GRAVIS), 7, 6), 'Indefatigable Fortitude', '... named for the ledger');
  assert.ok(!ork11eAbWoundPenalty(E(s), unitOf(s, CAP_GRAVIS), 6, 6), 'S6 vs T6: no');
  assert.equal(Object.keys(B.groupBearer(s, unitOf(s, HINT), B.INDEFATIGABLE)).length, 0, 'Heavy Intercessors (not led): no bearer');
  attach(s, CAP_GRAVIS, HINT);
  moveTo(s, HINT, 22.0, 46.0);
  assert.ok(ork11eAbWoundPenalty(E(s), unitOf(s, HINT), 7, 6), "led Heavy Intercessors: 'this unit' — S7 attacks -1 to wound");
  setDets(s, 1, without('Gravis Linebreaker Force'));
  assert.ok(!ork11eAbWoundPenalty(E(s), unitOf(s, HINT), 7, 6), 'without Gravis Linebreaker Force: no');
});

test('J. Relentless Advance (Scouts 5")', () => {
  const s = fresh();
  assert.ok(unitHasScout(ctx, s, CAP_GRAVIS) && Math.abs(scoutDistance(ctx, s, CAP_GRAVIS) - 5.0) < 1e-6, `the bearer has Scouts 5" (${scoutDistance(ctx, s, CAP_GRAVIS)})`);
  assert.ok(!unitHasScout(ctx, s, HINT), 'Heavy Intercessors (not led): no Scouts');
  attach(s, CAP_GRAVIS, HINT);
  assert.ok(unitHasScout(ctx, s, HINT) && Math.abs(scoutDistance(ctx, s, HINT) - 5.0) < 1e-6, 'led Heavy Intercessors: Scouts 5"');
  setDets(s, 1, without('Gravis Linebreaker Force'));
  assert.ok(!unitHasScout(ctx, s, HINT), 'without Gravis Linebreaker Force: no Scouts');
});

test('K. Master-forged Firearms', () => {
  let s = fresh();
  const wp = { name: 'Combi-weapon – Bolter', type: 'Ranged', special_rules: 'rapid fire 1, assault' };
  const m = mods(s, LT_COMBI, GRETS, false, wp);
  assert.ok(Number(m.attacks) === 1 && Number(m.strength) === 1 && Number(m.ap) === 1, `ranged +1 A, +1 S, +1 AP ${JSON.stringify(m)}`);
  assert.equal(B.rangedDamageBonus(s, unitOf(s, LT_COMBI), wp), 1, '+1 D (ranged damage hook)');
  assert.equal(ctx.codex.sum('ranged_damage_bonus', E(s), unitOf(s, LT_COMBI), wp), 1, '... through the hook');
  assert.ok(Number(mods(s, LT_COMBI, GRETS, true).attacks ?? 0) === 0 && B.rangedDamageBonus(s, unitOf(s, LT_COMBI), { type: 'Melee' }) === 0, 'not melee');
  const psy = { name: 'Smite', type: 'Ranged', special_rules: 'psychic' };
  assert.ok(Number(mods(s, LT_COMBI, GRETS, false, psy).attacks ?? 0) === 0 && B.rangedDamageBonus(s, unitOf(s, LT_COMBI), psy) === 0, '[PSYCHIC] attacks excluded');
  attach(s, LT_COMBI, INT);
  assert.equal(Number(mods(s, INT, GRETS, false, wp).attacks ?? 0), 0, "'this model': the bodyguard's attacks get nothing");
  s = fresh();
  const wid = rangedWeaponId(s, LT_COMBI, 'bolter');
  assert.notEqual(wid, '');
  const hw = rollCount(shoot(s, LT_COMBI, GRETS, wid, 4).dice ?? []);
  setDets(s, 1, without('Devastator Brethren'));
  const hwo = rollCount(shoot(s, LT_COMBI, GRETS, wid, 4).dice ?? []);
  assert.equal(hw, hwo + 1, `real shooting A/B (${wid}): one more attack rolled with the enhancement (${hw} vs ${hwo})`);
});

test('L. Honour of Vigilance', () => {
  const s = fresh();
  const m = mods(s, ANCIENT, GRETS, false);
  assert.ok(m.lethal && srcNames(m).includes('Honour of Vigilance'), `ranged [LETHAL HITS] ${JSON.stringify(m)}`);
  assert.ok(!mods(s, ANCIENT, GRETS, true).lethal, 'not melee');
  assert.equal(B.freeAdvanceRerollSource(s, unitOf(s, ANCIENT)), '', 'no doctrine: no free advance re-roll');
  fac(s, 1).sw11e_doctrine = 'assault';
  assert.equal(B.freeAdvanceRerollSource(s, unitOf(s, ANCIENT)), '', 'assault doctrine: no');
  fac(s, 1).sw11e_doctrine = 'devastator';
  assert.equal(B.freeAdvanceRerollSource(s, unitOf(s, ANCIENT)), 'Honour of Vigilance', 'devastator doctrine active: can re-roll advance rolls');
  assert.equal(ctx.codex.first('free_advance_reroll_source', E(s), unitOf(s, ANCIENT)), 'Honour of Vigilance', '... through the hook (after SMDetachmentsA)');
  assert.equal(B.freeAdvanceRerollSource(s, unitOf(s, INT)), '', 'another unit: no');
  // A real advance (seeded) offers the free re-roll in the dialog context.
  let offered = false;
  for (let seed = 1; seed < 30 && !offered; seed++) {
    const t = fresh();
    const pctx = phaseCtx({ logger });
    fac(t, 1).sw11e_doctrine = 'devastator';
    enterPhase(pctx, t, PHASE_MOVEMENT);
    fac(t, 1).sw11e_doctrine = 'devastator';
    declineWindows(pctx, t, 6);
    act(pctx, t, { type: 'BEGIN_ADVANCE', actor_unit_id: ANCIENT, player: 1, payload: { rng_seed: seed } });
    const mvl = t.phase_state?.movement ?? {};
    if (mvl._awaiting_reroll_decision === true) {
      offered = String(mvl._reroll_pending_data?.free_ability ?? '') === 'Honour of Vigilance';
      act(pctx, t, { type: 'DECLINE_COMMAND_REROLL', player: 1 });
    }
  }
  assert.ok(offered, 'BEGIN_ADVANCE: the free re-roll is offered as HONOUR OF VIGILANCE');
});

test('M. Indomitable Defence (Gravis Siege Force)', () => {
  let s = fresh();
  assert.ok(groupInRangeOfAnyObjective(s, HINT), 'Heavy Intercessors start on obj_home_2');
  assert.ok(ork11eAbWoundPenalty(E(s), unitOf(s, HINT), 7, 6), 'on an objective: S7 vs T6 -1 to wound');
  assert.equal(ork11eAbWoundPenaltyName(E(s), unitOf(s, HINT), 7, 6), 'Indomitable Defence (Gravis Siege Force)', '... named for the ledger');
  assert.ok(!ork11eAbWoundPenalty(E(s), unitOf(s, HINT), 6, 6), 'S6 vs T6: no');
  moveTo(s, HINT, 22.0, 46.0);
  assert.ok(!ork11eAbWoundPenalty(E(s), unitOf(s, HINT), 7, 6), 'off the objective: no');
  s = fresh();
  assert.ok(!ork11eAbWoundPenalty(E(s), unitOf(s, INT), 7, 5), 'Intercessors (TACTICUS) on obj_nml_2: no');
  setDets(s, 1, without('Gravis Siege Force'));
  assert.ok(!ork11eAbWoundPenalty(E(s), unitOf(s, HINT), 7, 6), 'without Gravis Siege Force: no');
});

test('N. Immovable Conquerors (+1 OC through MissionManager.model_oc)', () => {
  let s = fresh();
  const u = unitOf(s, HINT);
  assert.equal(modelOc(u, u.models[0], ctx, s), 3, 'Heavy Intercessor model OC 2 + 1 = 3');
  setDets(s, 1, without('Gravis Siege Force'));
  assert.equal(modelOc(u, u.models[0], ctx, s), 2, 'without Gravis Siege Force: OC 2');
  s = fresh();
  attach(s, CAP_GRAVIS, HINT);
  assert.equal(modelOc(unitOf(s, CAP_GRAVIS), unitOf(s, CAP_GRAVIS).models[0], ctx, s), 2, "an attached leader's model +1 too ('this unit')");
});

test('O. Narthecis Gauntlet', () => {
  let s = fresh();
  assert.equal(B.windowOffers(s, 1, 'phase_start', {}).length, 0, 'full wounds: no card');
  unitOf(s, BIOLOGIS).models[0].current_wounds = 1;
  const offers = B.windowOffers(s, 1, 'phase_start', {});
  assert.ok(offers.length === 1 && offers[0].stratagem_id === B.RULE_NARTHECIS, `wounded: NARTHECIS GAUNTLET card in the Command phase ${JSON.stringify(offers)}`);
  assert.ok(getWindowOffers(ctx, s, 1, 'phase_start', {}).some((o) => o.stratagem_id === B.RULE_NARTHECIS), 'StratagemManager lists it in phase_start');
  assert.ok(B.phaseStartEntries(E(s), PHASE_COMMAND, []).length > 0, 'BasePhase phase_start entry queued for the Command phase');
  assert.equal(B.phaseStartEntries(E(s), PHASE_COMMAND, [{ player: 1, window_id: 'phase_start' }]).length, 0, '... not when another module queued it already');
  assert.equal(B.windowOffers(s, 2, 'phase_start', {}).length, 0, 'not for the opponent');
  const cpBefore = Number(s.players['1'].cp);
  diceSeed = 7;
  const r = useStratagem(ctx, s, new Tx(s), 1, B.RULE_NARTHECIS, BIOLOGIS, { window_id: 'phase_start' });
  assert.ok(r.success && Number(s.players['1'].cp) === cpBefore, `use: success, free ${JSON.stringify(r)}`);
  applyDiffs(s, r.diffs);
  const cw = Number(unitOf(s, BIOLOGIS).models[0].current_wounds);
  assert.ok(cw >= 3 && cw <= 5, `healed D3+1 (2..4) wounds: 1 -> ${cw}`);
  assert.ok(logged('NARTHECIS GAUNTLET'), 'the (Game Log) line');
  unitOf(s, BIOLOGIS).models[0].current_wounds = 1;
  assert.equal(B.windowOffers(s, 1, 'phase_start', {}).length, 0, 'once per Command phase');
  assert.ok(!useStratagem(ctx, s, new Tx(s), 1, B.RULE_NARTHECIS, BIOLOGIS, { window_id: 'phase_start' }).success, 'a second use is refused');
  s = fresh();
  attach(s, BIOLOGIS, HINT);
  unitOf(s, HINT).models[0].current_wounds = 1;
  unitOf(s, BIOLOGIS).models[0].current_wounds = 5;
  assert.ok(B.windowOffers(s, 1, 'phase_start', {}).length > 0, 'led unit wounded: the card is offered for the bearer');
  const h = B.healDiffs(s, BIOLOGIS, 4);
  assert.equal(h.healed, 2, `heals over the Attached unit (the wounded Heavy Intercessor) ${JSON.stringify(h)}`);
  s = fresh();
  unitOf(s, BIOLOGIS).models[0].current_wounds = 1;
  s.meta.phase = PHASE_MOVEMENT;
  assert.equal(B.windowOffers(s, 1, 'phase_start', {}).length, 0, 'not in the Movement phase');
  s = fresh();
  unitOf(s, BIOLOGIS).models[0].current_wounds = 1;
  setDets(s, 1, without('Gravis Siege Force'));
  assert.equal(B.windowOffers(s, 1, 'phase_start', {}).length, 0, 'without Gravis Siege Force: no card');
});

test('P. Laurels of Vigilance', () => {
  let s = fresh();
  const d1 = unitDistanceInches(unitOf(s, LT), unitOf(s, INT));
  assert.ok(d1 <= 12.0, `the bearer is within 12" of the Intercessors (${d1.toFixed(1)}")`);
  assert.equal(previewCpCost(ctx, s, 1, 'fire_overwatch', INT), 0, 'FIRE OVERWATCH on the Intercessors (BATTLELINE): 0CP');
  assert.equal(previewCpCost(ctx, s, 1, 'heroic_intervention', INT), previewCpCost(ctx, s, 1, 'heroic_intervention', TERMS) - 1, 'HEROIC INTERVENTION on the Intercessors: base - 1');
  assert.ok(previewCpCost(ctx, s, 1, 'fire_overwatch', TERMS) >= 1, 'Terminators (not BATTLELINE): full cost');
  assert.ok(previewCpCost(ctx, s, 1, 'fire_overwatch', AINT) >= 1, 'Assault Intercessors (BATTLELINE, > 12" away): full cost');
  assert.equal(Object.keys(B.stratagemCpDiscount(s, 1, 'rapid_ingress', INT)).length, 0, 'a different stratagem: no');
  assert.ok(B.cpDiscountPossible(s, 1, 'fire_overwatch_11e'), 'a discount is possible this round (the 0CP window gate)');
  s.players['1'].cp = 0;
  s.meta.active_player = 2;
  s.meta.phase = PHASE_MOVEMENT;
  let foRows: string[] = [];
  const foOffers = getWindowOffers(ctxNoDispatcher, s, 1, 'movement_phase_end', {});
  for (const o of foOffers) if (o.stratagem_id === 'fire_overwatch_11e') foRows = (o.targets as Obj[]).map((t) => String(t.unit_id));
  assert.deepEqual(foRows, [INT], `0CP: FIRE OVERWATCH offered for the discounted Intercessors only ${JSON.stringify(foOffers)}`);
  s.players['1'].cp = 6;
  s.meta.active_player = 1;
  s.meta.phase = PHASE_COMMAND;
  const disc = B.stratagemCpDiscount(s, 1, 'fire_overwatch_11e', INT);
  applyDiffs(s, B.recordCpDiscount(E(s), disc));
  assert.ok(!B.cpDiscountPossible(s, 1, 'fire_overwatch'), 'after the use: no discount possible this round');
  assert.equal(Object.keys(B.stratagemCpDiscount(s, 1, 'fire_overwatch', INT)).length, 0, 'once per battle round: spent');
  assert.ok(logged('Laurels of Vigilance'), 'the (Game Log) line');
  s.meta.battle_round = 3;
  assert.ok(Object.keys(B.stratagemCpDiscount(s, 1, 'fire_overwatch', INT)).length > 0, 'next battle round: available again');
  s = fresh();
  setDets(s, 1, without('Tactical Brethren'));
  assert.equal(Object.keys(B.stratagemCpDiscount(s, 1, 'fire_overwatch', INT)).length, 0, 'without Tactical Brethren: no');
  s = fresh();
  s.players['1'].cp = 0;
  const cu = canUseStratagem(ctx, s, 1, 'fire_overwatch', INT, {});
  assert.ok(!String(cu.reason ?? '').toLowerCase().includes('cp'), `0CP: the CP check no longer blocks FIRE OVERWATCH on the Intercessors ${JSON.stringify(cu)}`);
  // SMDetachmentsB.record_cp_discount (its own hook, StratagemManager.gd:1405) records the round marker.
  s = fresh();
  applyDiffs(s, ctx.codex.concat('sm_detachment_record_cp_discount', E(s), ctx.codex.first('sm_detachment_cp_discount', E(s), 1, 'fire_overwatch', INT) as Obj));
  assert.equal(Number(fac(s, 1)[B.FK_LAURELS_ROUND]), 2, 'record_cp_discount hook: the round marker');
  // End to end through StratagemManager.use_stratagem (StratagemManager.gd:1401-1405): the discounted
  // FIRE OVERWATCH records the round marker, so a second one this round pays the full cost.
  s = fresh();
  s.players['1'].cp = 6;
  s.meta.active_player = 2;
  s.meta.phase = PHASE_MOVEMENT;
  const full = previewCpCost(ctxNoDispatcher, s, 1, 'fire_overwatch', AINT);
  const cheap = previewCpCost(ctxNoDispatcher, s, 1, 'fire_overwatch', INT);
  assert.equal(cheap, full - 1, 'Laurels: the Intercessors pay 1CP less');
  const tx = new Tx(s);
  const used = useStratagem(ctxNoDispatcher, s, tx, 1, 'fire_overwatch', INT, { window_id: 'movement_phase_end' });
  assert.ok(used.success, JSON.stringify(used));
  applyDiffs(s, used.diffs);
  assert.equal(Number(s.players['1'].cp), 6 - cheap, 'use_stratagem charges the discounted cost');
  assert.equal(Number(fac(s, 1)[B.FK_LAURELS_ROUND]), 2, 'use_stratagem records the Laurels round marker');
  assert.equal(previewCpCost(ctxNoDispatcher, s, 1, 'fire_overwatch', INT), full, 'the discount is spent for this battle round');
});

test('Q. Tactical Insight', () => {
  let s = fresh();
  applyDiffs(s, B.onPhaseEnter(E(s), PHASE_COMMAND));
  assert.ok(doctrineActive(s, unitOf(s, CAPTAIN), 'tactical'), `the Captain has the tactical doctrine (in addition) ${JSON.stringify(flagsOf(s, CAPTAIN))}`);
  fac(s, 1).sw11e_doctrine = 'assault';
  assert.ok(doctrineActive(s, unitOf(s, CAPTAIN), 'assault') && doctrineActive(s, unitOf(s, CAPTAIN), 'tactical'), '... in addition to the army doctrine (assault + tactical)');
  assert.deepEqual(activeDoctrines(s, unitOf(s, INT)), ['assault'], 'Intercessors (not led): assault only');
  attach(s, CAPTAIN, INT);
  applyDiffs(s, B.onPhaseEnter(E(s), PHASE_MOVEMENT));
  assert.ok(doctrineActive(s, unitOf(s, INT), 'tactical'), "led Intercessors: tactical too ('this unit')");
  assert.ok(fallBackAllowsShoot(s, unitOf(s, INT)), 'TACTICAL effect reaches them: fall back and still shoot');
  unitOf(s, CAPTAIN).meta.enhancements = [];
  applyDiffs(s, B.onPhaseEnter(E(s), PHASE_SHOOTING));
  assert.ok(!doctrineActive(s, unitOf(s, INT), 'tactical') && !Object.hasOwn(flagsOf(s, INT), 'sm11e_tactical_insight'), 'enhancement gone: the extra doctrine is cleared');
  s = fresh();
  flagsOf(s, INT).sw11e_doctrine_extra = ['tactical'];
  applyDiffs(s, B.onPhaseEnter(E(s), PHASE_COMMAND));
  assert.deepEqual(flagsOf(s, INT).sw11e_doctrine_extra, ['tactical'], "another rule's extra doctrine is never cleared");
  s = fresh();
  setDets(s, 1, without('Tactical Brethren'));
  applyDiffs(s, B.onPhaseEnter(E(s), PHASE_COMMAND));
  assert.ok(!doctrineActive(s, unitOf(s, CAPTAIN), 'tactical'), 'without Tactical Brethren: no extra doctrine');
  // Real phase entry runs the sync (BasePhase.enter_phase: phases/base.ts baseEnter).
  s = fresh();
  s.phase_state = { ...(s.phase_state ?? {}), base: { _ev_deferred: [] } };
  s.meta.phase = PHASE_MOVEMENT;
  baseEnter(ctx, s, new Tx(s), PHASE_MOVEMENT);
  assert.ok(doctrineActive(s, unitOf(s, CAPTAIN), 'tactical'), 'entering the Movement phase wrote it (BasePhase hook)');
});

test('R. Enduring Vengeance (Ironclad Champions)', () => {
  const s = fresh();
  const m = mods(s, REDEMPTOR, DREAD, true);
  assert.ok(m.hit_reroll === 'ones' && srcNames(m).includes('Enduring Vengeance (Ironclad Champions)'), `DREADNOUGHT melee: re-roll hit rolls of 1 ${JSON.stringify(m)}`);
  assert.equal(mods(s, REDEMPTOR, MEGA, false).hit_reroll, 'ones', 'ranged too');
  assert.equal(String(mods(s, TERMS, GRETS, true).hit_reroll ?? ''), '', 'Terminators: no');
  assert.equal(String(mods(s, DREAD, REDEMPTOR, true).hit_reroll ?? ''), '', 'Deff Dread (Orks): no');
  const withR = melee(s, REDEMPTOR, DREAD, meleeWeapon(s, REDEMPTOR), 13);
  setDets(s, 1, without('Ironclad Champions'));
  const withoutR = melee(s, REDEMPTOR, DREAD, meleeWeapon(s, REDEMPTOR), 13);
  assert.ok(ledgerHas(withR, 'Enduring Vengeance'), 'real melee A/B: ledger names Enduring Vengeance');
  assert.ok(!ledgerHas(withoutR, 'Enduring Vengeance'), '... not without Ironclad Champions');
});

test('S. Artificer Sarcophagus (EffectPrimitives.get_effect_minus_damage)', () => {
  const s = fresh();
  assert.equal(getEffectMinusDamage(unitOf(s, REDEMPTOR) as never, E(s)), 1, 'attacks that target the Redemptor have -1 D');
  assert.equal(getEffectMinusDamage(unitOf(s, BALLISTUS) as never, E(s)), 0, 'Ballistus: no');
  setDets(s, 1, without('Ironclad Champions'));
  assert.equal(getEffectMinusDamage(unitOf(s, REDEMPTOR) as never, E(s)), 0, 'without Ironclad Champions: no');
});

test('T. Venerable Champion (Aura)', () => {
  const s = fresh();
  const d = B.groupDistance(s, unitOf(s, JUDICIAR), unitOf(s, BALLISTUS));
  const m = mods(s, JUDICIAR, MEGA, false);
  assert.ok((m.hit_reroll === 'ones') === d <= 6.0 && d <= 6.0, `Judiciar (INFANTRY, ${d.toFixed(1)}" from the Ballistus): re-roll hit rolls of 1 ${JSON.stringify(m)}`);
  assert.equal(String(mods(s, TERMS, GRETS, true).hit_reroll ?? ''), '', 'Terminators (far away): no');
  moveTo(s, TERMS, 30.0, 49.5);
  const dt = B.groupDistance(s, unitOf(s, TERMS), unitOf(s, BALLISTUS));
  assert.equal(mods(s, TERMS, GRETS, true).hit_reroll, 'ones', `Terminators moved within 6" (${dt.toFixed(1)}"): yes`);
  assert.ok(!srcNames(mods(s, BALLISTUS, MEGA, false)).includes('Venerable Champion (Aura)'), 'the Ballistus itself (not INFANTRY / MOUNTED): only Enduring Vengeance');
  setDets(s, 1, without('Ironclad Champions'));
  assert.equal(String(mods(s, TERMS, GRETS, true).hit_reroll ?? ''), '', 'without Ironclad Champions: no');
});

test('U. Codex Fire-patterns (Tacticus Firestorm Force)', () => {
  const s = fresh();
  const wid = rangedWeaponId(s, INT, 'focused');
  assert.notEqual(wid, '', 'the Intercessors have a focused bolt rifle profile');
  const mids = unitOf(s, INT).models.map((m: Obj) => String(m.id));
  const deps = createAttackEnv(ctx, s, LOADOUT).targeting;
  const full = countModelsInHalfRange(unitOf(s, INT), unitOf(s, MEGA), wid, mids, s, deps, true);
  const melta = countModelsInHalfRange(unitOf(s, INT), unitOf(s, MEGA), wid, mids, s, deps);
  assert.equal(full, 5, 'Meganobz 18" away: every bolt rifle benefits from [RAPID FIRE] (5)');
  assert.equal(melta, 0, 'the MELTA/half-range count stays half range (0)');
  assert.ok(B.fullRangeRapidFire(s, unitOf(s, INT)), 'TACTICUS unit: full range');
  assert.ok(!B.fullRangeRapidFire(s, unitOf(s, HINT)), 'GRAVIS unit: no');
  const nw = rollCount(shoot(s, INT, MEGA, wid, 5).dice ?? []);
  setDets(s, 1, without('Tacticus Firestorm Force'));
  const nwo = rollCount(shoot(s, INT, MEGA, wid, 5).dice ?? []);
  assert.equal(nw, nwo + 5, `real shooting A/B: +5 attacks from [RAPID FIRE 1] at 18" (${nw} vs ${nwo})`);
});

test('V. Cyber-familiar (the codex half: redeploy_enhancement)', () => {
  let s = fresh();
  const want = { name: 'Cyber-familiar', keywords: ['ADEPTUS ASTARTES', 'INFANTRY'] };
  assert.deepEqual(B.redeployEnhancement(s, 1), want, 'redeploy enhancement: Cyber-familiar');
  assert.deepEqual(ctx.codex.first('redeploy_enhancement', E(s), 1), want, '... through the hook');
  s = fresh();
  setDets(s, 1, without('Tacticus Firestorm Force'));
  assert.deepEqual(B.redeployEnhancement(s, 1), {}, 'without Tacticus Firestorm Force: none');
});

test('W. Tempered in Battle (Aura)', () => {
  let s = fresh();
  assert.ok(B.battleShockRerollSource(s, INT).startsWith('Tempered in Battle'), 'Intercessors within 6" of the Judiciar: re-roll');
  assert.notEqual(B.battleShockRerollSource(s, JUDICIAR), '', "the bearer's own unit: yes");
  assert.equal(B.battleShockRerollSource(s, TERMS), '', 'Terminators (far): no');
  assert.equal(B.battleShockRerollSource(s, BOYZ), '', 'Orks: no');
  // FactionAbilityManager.force_battle_shock_test: Ld 13 always fails -> re-rolled.
  const g = new GodotRng(5n);
  const rng = { randi_range: (a: number, b: number) => g.randiRange(a, b) };
  const r = forceBattleShockTest(ctx, s, new Tx(s), INT, 13, rng);
  assert.ok(String(r.rerolled_by ?? '').startsWith('Tempered in Battle'), `forced test failed -> re-rolled by Tempered in Battle ${JSON.stringify(r)}`);
  s = fresh();
  const r2 = forceBattleShockTest(ctx, s, new Tx(s), INT, 2, rng);
  assert.equal(String(r2.rerolled_by ?? ''), '', 'a passed test is not re-rolled');
  s = fresh();
  assert.equal(String(forceBattleShockTest(ctx, s, new Tx(s), TERMS, 13, rng).rerolled_by ?? ''), '', 'outside the aura: no re-roll');
  // The Command phase battle-shock test (CommandPhase._handle_battle_shock_test, called directly as Godot does): forced dice [1, 1] (fail) are re-rolled.
  s = fresh();
  const pctx = phaseCtx({ logger });
  enterPhase(pctx, s, PHASE_COMMAND);
  let rerolled = false;
  for (let seed = 1; seed < 12 && !rerolled; seed++) {
    const res = handleBattleShockTest(pctx, s, new Tx(s), { type: 'BATTLE_SHOCK_TEST', unit_id: INT, dice_roll: [1, 1], payload: { rng_seed: seed } });
    rerolled = Number(res.die1 ?? 1) + Number(res.die2 ?? 1) > 2;
    delete flagsOf(s, INT).battle_shocked;
  }
  assert.ok(rerolled, 'Command phase test: the failed [1, 1] is re-rolled (free)');
  setDets(s, 1, without('Tacticus Firestorm Force'));
  const res2 = handleBattleShockTest(pctx, s, new Tx(s), { type: 'BATTLE_SHOCK_TEST', unit_id: INT, dice_roll: [1, 1], payload: { rng_seed: 3 } });
  assert.equal(Number(res2.die1 ?? 0) + Number(res2.die2 ?? 0), 2, `without Tacticus Firestorm Force: [1, 1] stands ${JSON.stringify(res2).slice(0, 200)}`);
});

test('X. gating (detachment, chapter army)', () => {
  let s = fresh();
  setDets(s, 1, ['Gladius Task Force']);
  assert.equal((mods(s, REDEMPTOR, DREAD, true).sources ?? []).filter((x: Obj) => String(x.name).includes('Ironclad') || String(x.name).includes('Venerable')).length, 0, 'no group-B detachment: no aggregator source');
  assert.ok(B.chargeRollBonus(s, unitOf(s, TERMS)) === 0 && B.damageMinus(s, unitOf(s, REDEMPTOR)) === 0 && B.ocBonus(s, unitOf(s, HINT)) === 0, 'no group-B detachment: no charge bonus / no -1 D / no OC');
  s = fresh();
  fac(s, 1).name = 'Space Wolves';
  assert.ok(B.chargeRollBonus(s, unitOf(s, TERMS)) === 1 && B.damageMinus(s, unitOf(s, REDEMPTOR)) === 1, 'a chapter army (Space Wolves) taking the detachments gets the rules');
  fac(s, 1).name = 'Adeptus Custodes';
  assert.equal(B.chargeRollBonus(s, unitOf(s, TERMS)), 0, 'a non-Space Marine faction: no');
});

test("Y. AI (this module's ai_decide) and Mastery in the doctrine list", () => {
  let s = fresh();
  unitOf(s, BIOLOGIS).models[0].current_wounds = 2;
  const offers = getAllWindowOffers(ctx, s, 1, 'phase_start', { phase: 'command' }) as Obj[];
  const pick = B.aiDecide(1, 'phase_start', offers, { phase: 'command' });
  assert.ok(pick.stratagem_id === B.RULE_NARTHECIS && pick.use, `AI uses the free NARTHECIS GAUNTLET card ${JSON.stringify(pick)}`);
  const res = useStratagem(ctx, s, new Tx(s), 1, String(pick.stratagem_id), String(pick.target_unit_id), { window_id: 'phase_start' });
  assert.ok(res.success, 'AI pick resolves');
  applyDiffs(s, res.diffs);
  const pick2 = B.aiDecide(1, 'phase_start', getAllWindowOffers(ctx, s, 1, 'phase_start', { phase: 'command' }) as Obj[], { phase: 'command' });
  assert.notEqual(String(pick2.stratagem_id ?? ''), B.RULE_NARTHECIS, 'afterwards the AI does not loop on it');
  s = fresh();
  setDets(s, 1, ['Assault Brethren']);
  fac(s, 1).sw11e_doctrines_used = { assault: 1 };
  assert.ok(availableDoctrines(E(s), 1).map((d) => d.key).includes('assault'), 'available doctrines include assault a second time');
});
