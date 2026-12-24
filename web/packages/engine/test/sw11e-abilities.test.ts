// Port of 40k/tests/test_sw11e_abilities.gd (WP-S4, Codex: Space Marines 11e
// Space Wolves datasheet + wargear abilities and the Librarius psyker-level
// budget, scripts/codex/space_wolves/SWAbilities11e.gd; checklist 3.7, session
// Z3b), on the same board: tests/saves/cus11e_c5_active with its units
// replaced by P1 = armies/sw11e_codex_test.json and P2 =
// armies/ork11e_codex_test.json, both through the army loader
// (ArmyListManager.load_army_list -> src/data/army loadArmyList). Every check
// goes through the registered codex hooks (ctx.codex) or the ported engine
// call sites (RulesEngine.ork11e_ab_mods = attack/faction.ts ork11eAbMods,
// SM.use_stratagem = stratagems/use.ts useStratagem, FormationsPhase
// validate / process, EffectPrimitives queries, MissionManager.model_oc).
//
// Not ported (reason):
//   * the A/B attack resolutions (2 War Howl sustained hits, 4 suppressed
//     hits, 19 melee [PRECISION]): RulesEngine.resolve_melee_attacks with a
//     whole SW/Ork roster loadout — the modifier each A/B proves is asserted
//     on the aggregator (ork11e_ab_mods) and the bit consumers instead.
//   * 0 UnitAbilityManager.is_ability_implemented / the core-ability rows
//     (Deep Strike, FNP, Leader, Scouts): not SWAbilities11e.
//   * 1 RulesEngine._get_model_effective_invuln: the model's invuln field
//     (the list-build result it reads) is asserted.
//   * 4 SM.get_reactive_stratagems_for_shooting fold-in and
//     SM.fire_overwatch_shooter_reason_11e: the Storm Caller offer and
//     snap_shooting_block_reason are asserted on the hooks.
//   * 10 MoveTypes fall_back select_mode: the hook savage_frenzy_source it reads is asserted.
//   * 12 MovementPhase.get_available_actions reinforcement in round 1: the hook
//     high_king_first_round_units it reads is asserted.
//   * 13 FightPhase._ork11e_fod_intercept: the hook fod_rule it reads is asserted.
//   * 20 SM.window_when_text: stratagems registry text (not SW).
//   * 23 "10e: no Space Wolves rules" and offers_suppressed: the JS engine is
//     11e only (plan §10.1) and has no ScenarioRunner switch.
//   * 3b/16b the real MovementPhase BEGIN_ADVANCE, 24 AIDecisionMaker /
//     AIPlayer: MovementPhase advance + Phase 4 AI; ai_score and the
//     get_all_window_offers fold-in are asserted.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { withGameLogSink } from '../src/core/game-log.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { REPO_ROOT, GENERATED_DIR } from '../src/data/build.ts';
import { loadArmyList } from '../src/data/army/index.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import { SeedSource } from '../src/rng/index.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { registerOrks } from '../src/codex/orks/index.ts';
import { registerCustodes } from '../src/codex/custodes/index.ts';
import { registerAstartes, activeDoctrines, doctrineActiveId, groupInRangeOfAnyObjective, objectives } from '../src/codex/astartes/index.ts';
import { registerSwAbilities } from '../src/codex/space_wolves/abilities.ts';
import * as SW from '../src/codex/space_wolves/abilities.ts';
import { applyListBuild } from '../src/data/army/listbuild/sw-abilities.ts';
import { ork11eAbHitBits, ork11eAbMods, ork11eAbWoundPenalty, ork11eAbWoundPenaltyName, sw11eIgnoreWoundPenalties } from '../src/attack/faction.ts';
import { HitModifier, WoundModifier } from '../src/rules/modifiers.ts';
import { hasEffectAdvanceAndCharge, hasEffectAdvanceAndShoot, hasEffectRerollAdvance, hasEffectRerollCharge } from '../src/effects/query.ts';
import { hasLoneOperative } from '../src/rules/targeting.ts';
import { unitHas } from '../src/rules/unit-abilities.ts';
import { modelOc } from '../src/missions/oc.ts';
import type { MissionCtx } from '../src/missions/oc.ts';
import { useStratagem } from '../src/stratagems/use.ts';
import { getAllWindowOffers } from '../src/stratagems/offers.ts';
import { isOncePerBattleUsed } from '../src/abilities/unit.ts';
import { formationsAvailableActions, formationsPhase } from '../src/phases/setup/formations.ts';
import { DATA } from './support/stratagem-goldens.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

type Dict = { [k: string]: any };

const P_FORM = 0;
const P_CMD = 6;
const P_MOV = 7;
const P_SHOOT = 8;
const P_CHG = 9;
const P_FIGHT = 10;
const PX = 40.0;

// ---------------------------------------------------------------------------- board

const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
const SW_ARMY = loadArmyList(readFileSync(join(REPO_ROOT, '40k/armies/sw11e_codex_test.json'), 'utf8'), 1, { tables }, 'sw11e_codex_test');
const ORK_ARMY = loadArmyList(readFileSync(join(REPO_ROOT, '40k/armies/ork11e_codex_test.json'), 'utf8'), 2, { tables }, 'ork11e_codex_test');
const FIXTURE = readFileSync(join(REPO_ROOT, '40k/tests/saves/cus11e_c5_active.w40ksave'));

/** The codex: Orks, Custodes, Astartes (SWCommon / SWArmyRules11e) and SWAbilities11e. */
const codex = registerCodexModules(new CodexHooks(), [registerOrks, registerCustodes, registerAstartes, registerSwAbilities]);
const ctx = createContext({ registry: new PhaseRegistry([]), codex, data: { ...DATA, loadout: loadoutCtx() } });

let S: Dict = {};
const E = (): HookEnv => ({ ctx, state: S });
const U = (uid: string): Dict => S.units[uid] ?? {};

function setTestSeed(seed: number): void {
  ctx.seeds = seed < 0 ? new SeedSource({ freshSeed: () => 4242 }) : new SeedSource({ testModeSeed: seed });
}

/** _seed_where(n, pred): a test seed whose first make_rng() rolls n D6 satisfying pred; leaves that seed set. */
function seedWhere(n: number, pred: (r: number[]) => boolean): number {
  for (let s = 1; s < 800; s++) {
    if (pred(new SeedSource({ testModeSeed: s }).make().rollD6(n))) {
      setTestSeed(s);
      return s;
    }
  }
  setTestSeed(-1);
  return -1;
}

function resetUnit(u: Dict): void {
  u.flags = {};
  u.status = 0;
  delete u.attached_to;
  delete u.embarked_in;
  u.attachment_data = { attached_characters: [] };
  for (const m of u.models ?? []) {
    m.alive = true;
    m.position = null;
    m.current_wounds = Math.trunc(Number(m.wounds ?? 1));
  }
}

/** _fresh(phase, active, battle_round): both armies off the table (UNDEPLOYED), CP 6, no usage. */
function fresh(phase = P_SHOOT, active = 1, battleRound = 2): void {
  const r = loadSave(FIXTURE, { codec: nodeGzipCodec });
  if (!r.ok) throw new Error('fixture does not load');
  S = r.state as unknown as Dict;
  setTestSeed(-1);
  S.units = {};
  for (const [army, owner] of [[SW_ARMY, 1], [ORK_ARMY, 2]] as Array<[Dict, number]>) {
    for (const k of Object.keys(army.units ?? {})) {
      const u: Dict = cloneValue(army.units[k]);
      u.id = k;
      u.owner = owner;
      resetUnit(u);
      S.units[k] = u;
    }
  }
  S.factions['1'] = cloneValue(SW_ARMY.faction ?? {});
  S.factions['2'] = cloneValue(ORK_ARMY.faction ?? {});
  S.meta.phase = phase;
  S.meta.active_player = active;
  S.meta.battle_round = battleRound;
  for (const p of ['1', '2']) {
    S.players[p].cp = 6;
    delete S.players[p][SW.ARMY_USES];
  }
  delete S.unit_ability_manager;
  delete S.unit_ability_ledgers;
}

function flags(uid: string): Dict {
  const u = U(uid);
  if (u.flags === undefined || u.flags === null) u.flags = {};
  return u.flags;
}

/** Every model of `uid` in a row starting at (x, y) inches. */
function place(uid: string, x: number, y: number): void {
  const u = S.units[uid];
  u.status = 2;
  delete u.embarked_in;
  let cx = x;
  for (const m of u.models ?? []) {
    const r = Number(m.base_mm ?? 32) / 25.4;
    m.position = { x: (cx + r / 2.0) * PX, y: y * PX };
    cx += r + 0.2;
  }
}

function reserve(uid: string): void {
  const u = S.units[uid];
  u.status = 7;
  u.reserve_type = 'strategic_reserves';
  for (const m of u.models ?? []) m.position = null;
}

function attach(charId: string, bodyguardId: string): void {
  S.units[bodyguardId].attachment_data = { attached_characters: [charId] };
  S.units[charId].attached_to = bodyguardId;
}

function phase(p: number, active = 1): void {
  S.meta.phase = p;
  S.meta.active_player = active;
}

const sid = (slug: string): string => SW.sidOf(slug);

/** _offer: the SW offer of `slug` in that window ({} = none), through the registered hook. */
function offer(player: number, windowId: string, c: Dict, slug: string): Dict {
  const cc: Dict = { ...cloneValue(c), window_id: windowId };
  for (const o of ctx.codex.concatOf('window_offers', ['SWAbilities11e'], E(), player, windowId, cc) as Dict[]) if (o.stratagem_id === sid(slug)) return o;
  return {};
}

const offerUnits = (o: Dict): string[] => (o.targets ?? []).map((t: Dict) => String(t.unit_id ?? ''));

function secondaryIds(o: Dict, uid: string): string[] {
  for (const t of o.targets ?? []) if (t.unit_id === uid) return (t.secondary?.options ?? []).map((x: Dict) => String(x.id ?? ''));
  return [];
}

/** _use: SM.use_stratagem on the ability id (the engine's use path). */
function use(player: number, slug: string, uid: string, windowId: string, c: Dict = {}, secondary = ''): Dict {
  const cc: Dict = { ...cloneValue(c), window_id: windowId };
  if (secondary !== '') cc.secondary_id = secondary;
  return useStratagem(ctx, S, new Tx(S), player, sid(slug), uid, cc) as unknown as Dict;
}

/** _mods: RulesEngine.ork11e_ab_mods. */
function mods(actor: string, target: string, melee: boolean, wname = ''): Dict {
  const prof = { name: wname, type: melee ? 'Melee' : 'Ranged', range: melee ? 0 : 24 };
  return ork11eAbMods(E(), U(actor), U(target), prof, melee, S);
}

const names = (m: Dict): string[] => (m.sources ?? []).map((x: Dict) => String(x.name ?? ''));

function woundsLeft(uid: string): number {
  let n = 0;
  for (const m of U(uid).models ?? []) if (m.alive ?? true) n += Number(m.current_wounds ?? m.wounds ?? 1);
  return n;
}

/** PhaseManager.transition_to_phase's codex expiry: every on_phase_transition implementation, applied in turn. */
function onPhaseTransition(from: number, to: number): void {
  ctx.codex.eachApplied('on_phase_transition', E(), (d) => applyChanges(S, d), from, to);
}

const has = (uid: string, slug: string): boolean => SW.has(S, U(uid), slug);
const hasFlag = (uid: string, f: string): boolean => Object.prototype.hasOwnProperty.call(flags(uid), f);

// ---------------------------------------------------------------------------- 0. names

test('0. every Space Wolves datasheet/wargear ability folds to a module slug', () => {
  fresh();
  const skip = ['combat doctrines', 'transhuman strategist', 'curse of the wulfen', 'leader', 'deep strike', 'infiltrators', 'objective secured', 'target elimination'];
  const known = new Set(Object.values(SW.NAMES));
  const unknown: string[] = [];
  for (const uid of Object.keys(SW_ARMY.units)) {
    const u = SW_ARMY.units[uid];
    if (!(u.meta?.keywords ?? []).some((k: unknown) => String(k).toUpperCase() === 'SPACE WOLVES')) continue;
    for (const ab of u.meta?.abilities ?? []) {
      const n = SW.fold(typeof ab === 'string' ? ab : String(ab?.name ?? ''));
      if (skip.includes(n) || n.startsWith('feel no pain') || n.startsWith('deadly demise') || n.startsWith('scouts')) continue;
      if (!known.has(n) && !unknown.includes(n)) unknown.push(n);
    }
  }
  assert.deepEqual(unknown, [], 'every Space Wolves datasheet/wargear ability has a module slug');
});

// ---------------------------------------------------------------------------- 1. list build

test('1. Storm Shield / Blizzard Shield (army load)', () => {
  fresh();
  const tb: Dict[] = SW_ARMY.units.U_WOLF_GUARD_TERMINATORS_B.models;
  assert.equal(tb.filter((m) => Number(m.wounds) === 4).length, 4, 'Wolf Guard Terminators B: 4 Storm Shield bearers have 4 W');
  assert.ok(SW_ARMY.units.U_WOLF_GUARD_TERMINATORS_A.models.every((m: Dict) => Number(m.wounds) === 3), 'Terminators A: every model 3 W');
  assert.equal(Number(SW_ARMY.units.U_WOLF_GUARD_BATTLE_LEADER_B.models[0].wounds), 6, 'Battle Leader B (Storm Shield): 6 W');
  assert.equal(Number(SW_ARMY.units.U_WOLF_GUARD_BATTLE_LEADER_A.models[0].wounds), 5, 'Battle Leader A: 5 W');
  assert.equal(SW_ARMY.units.U_THUNDERWOLF_CAVALRY_B.models.filter((m: Dict) => Number(m.invuln ?? 0) === 4).length, 2, 'Thunderwolf Cavalry B: 2 bearers 4+ invuln');
  assert.ok(SW_ARMY.units.U_THUNDERWOLF_CAVALRY_A.models.every((m: Dict) => Number(m.invuln ?? 0) === 0), 'Thunderwolf Cavalry A: no invuln');
  const ht: Dict[] = SW_ARMY.units.U_WOLF_GUARD_HEADTAKERS_B.models;
  assert.ok(ht.filter((m) => Number(m.invuln ?? 0) === 4 && Number(m.wounds ?? 1) > 1).length === 3 && ht.filter((m) => Number(m.invuln ?? 0) === 4 && Number(m.wounds ?? 1) === 1).length === 0, 'Headtakers B: the 3 Headtakers have 4+ invuln');
  assert.equal(Number(SW_ARMY.units.U_VENERABLE_DREADNOUGHT_B.models[0].invuln ?? 0), 4, 'Venerable Dreadnought B (Blizzard Shield): 4+');
  assert.equal(Number(SW_ARMY.units.U_WULFEN_DREADNOUGHT_B.models[0].invuln ?? 0), 4, 'Wulfen Dreadnought B (Blizzard Shield): 4+');
  assert.equal(Number(SW_ARMY.units.U_VENERABLE_DREADNOUGHT_A.models[0].invuln ?? 0), 0, 'Venerable Dreadnought A: no invuln');
  const copy: Dict = cloneValue(SW_ARMY.units.U_WOLF_GUARD_TERMINATORS_B);
  ctx.codex.each('apply_list_build', E(), 'U_WOLF_GUARD_TERMINATORS_B', copy);
  applyListBuild('U_WOLF_GUARD_TERMINATORS_B', copy);
  assert.equal(copy.models.filter((m: Dict) => Number(m.wounds) === 5).length, 0, 'list build is idempotent (no second +1 W)');
});

// ---------------------------------------------------------------------------- 2. Ragnar

test('2. Ragnar: Battle-lust, War Howl', () => {
  fresh(P_FIGHT);
  place('U_BLOOD_CLAWS_A', 10, 30);
  place('U_RAGNAR_BLACKMANE_A', 10, 31.5);
  place('U_BOYZ_B', 10, 28.6);
  assert.equal(mods('U_RAGNAR_BLACKMANE_A', 'U_BOYZ_B', true).attacks, 0, 'Battle-lust: no +A without a charge');
  flags('U_RAGNAR_BLACKMANE_A').charged_this_turn = true;
  const m1 = mods('U_RAGNAR_BLACKMANE_A', 'U_BOYZ_B', true);
  assert.ok(m1.attacks === 2 && names(m1).includes('Battle-lust'), 'Battle-lust: charged -> +2 A');
  assert.equal(mods('U_RAGNAR_BLACKMANE_A', 'U_BOYZ_B', false).attacks, 0, 'Battle-lust: not ranged');
  assert.equal(mods('U_BLOOD_CLAWS_A', 'U_BOYZ_B', true).attacks, 0, "Battle-lust: 'this model' only");
  delete flags('U_RAGNAR_BLACKMANE_A').charged_this_turn;
  assert.ok(!names(mods('U_BLOOD_CLAWS_A', 'U_BOYZ_B', true)).includes('War Howl'), 'War Howl: unattached -> nothing');
  attach('U_RAGNAR_BLACKMANE_A', 'U_BLOOD_CLAWS_A');
  const mb1 = mods('U_BLOOD_CLAWS_A', 'U_BOYZ_B', true);
  assert.ok(mb1.strength === 1 && mb1.sustained === 1, `War Howl leading Blood Claws: +1 S, [SUSTAINED HITS 1] ${JSON.stringify(mb1)}`);
  assert.equal(mods('U_RAGNAR_BLACKMANE_A', 'U_BOYZ_B', true).strength, 1, "War Howl: Ragnar's own melee too");
  assert.equal(mods('U_BLOOD_CLAWS_A', 'U_BOYZ_B', false).strength, 0, 'War Howl: not ranged');
  assert.equal(SW.warHowlMode(S, 'U_BLOOD_CLAWS_A'), 'blood_claws');
  place('U_WOLF_GUARD_HEADTAKERS_A', 30, 40);
  assert.ok(!hasEffectAdvanceAndCharge(U('U_WOLF_GUARD_HEADTAKERS_A'), E()), 'Headtakers alone: advance blocks the charge');
  attach('U_RAGNAR_BLACKMANE_A', 'U_WOLF_GUARD_HEADTAKERS_A');
  assert.ok(hasEffectAdvanceAndCharge(U('U_WOLF_GUARD_HEADTAKERS_A'), E()), 'War Howl leading Headtakers: advance-and-charge');
  assert.equal(mods('U_WOLF_GUARD_HEADTAKERS_A', 'U_BOYZ_B', true).strength, 0, 'War Howl leading Headtakers: no melee +1 S');
});

// ---------------------------------------------------------------------------- 3. Wind Walker

test('3. Wind Walker', () => {
  fresh(P_MOV);
  place('U_GREY_HUNTERS_A', 10, 40);
  place('U_NJAL_STORMCALLER_A', 10, 41.5);
  assert.ok(!hasEffectAdvanceAndShoot(U('U_GREY_HUNTERS_A'), E()), 'Grey Hunters alone: no [ASSAULT]');
  attach('U_NJAL_STORMCALLER_A', 'U_GREY_HUNTERS_A');
  assert.ok(hasEffectAdvanceAndShoot(U('U_GREY_HUNTERS_A'), E()) && hasEffectAdvanceAndShoot(U('U_NJAL_STORMCALLER_A'), E()), "Wind Walker: Njal's unit has [ASSAULT]");
  assert.ok(ctx.codex.any('advance_roll_six', E(), 'U_GREY_HUNTERS_A'), 'Wind Walker: advance roll changed to a 6');
  assert.ok(!ctx.codex.any('advance_roll_six', E(), 'U_BLOOD_CLAWS_A'), 'Wind Walker: not for another unit');
});

// ---------------------------------------------------------------------------- 4. Librarius

test("4. Librarius: Murderous Hurricane, Storm Caller, Tempest's Wrath", () => {
  fresh(P_MOV, 1, 2);
  place('U_NJAL_STORMCALLER_A', 20, 40);
  place('U_BOYZ_B', 20, 30);
  place('U_GRETCHIN_C', 5, 26);
  place('U_DEFF_DREAD_A', 38, 20);
  assert.equal(SW.psykerLevel(S, U('U_NJAL_STORMCALLER_A')), 3, 'High Rune Priest: psyker level 3');
  const o = offer(1, 'phase_start', { phase: 'movement' }, 'murderous_hurricane');
  assert.ok(offerUnits(o).includes('U_NJAL_STORMCALLER_A'), 'Murderous Hurricane offered at the start of your Movement phase');
  const sec = secondaryIds(o, 'U_NJAL_STORMCALLER_A');
  assert.ok(sec.includes('U_BOYZ_B') && !sec.includes('U_GRETCHIN_C') && !sec.includes('U_DEFF_DREAD_A'), `visible enemies within 12" only ${sec}`);
  assert.deepEqual(offer(1, 'phase_start', { phase: 'movement' }, 'tempests_wrath'), {}, "Tempest's Wrath not offered in the Movement phase");
  phase(P_MOV, 2);
  assert.deepEqual(offer(1, 'phase_start', {}, 'murderous_hurricane'), {}, "not in the opponent's Movement phase");
  phase(P_MOV, 1);
  const s6 = seedWhere(1, (r) => r[0] >= 2);
  const r1 = use(1, 'murderous_hurricane', 'U_NJAL_STORMCALLER_A', 'phase_start', { phase: 'movement' }, 'U_BOYZ_B');
  assert.ok(r1.success && Number(S.players['1'].cp) === 6, `Murderous Hurricane resolves (no CP) ${JSON.stringify(r1.error ?? '')}`);
  assert.notEqual(String(ctx.codex.first('snap_shooting_block_reason', E(), 'U_BOYZ_B') ?? ''), '', 'that unit cannot make snap-shooting attacks');
  assert.ok(!U('U_NJAL_STORMCALLER_A').flags?.battle_shocked, `psychic roll (seed ${s6}) not a 1: Njal not battle-shocked`);
  assert.equal(SW.psychicLevelsUsed(S, U('U_NJAL_STORMCALLER_A')), 1, 'Librarius: 1 of 3 used');
  assert.deepEqual(offer(1, 'phase_start', { phase: 'movement' }, 'murderous_hurricane'), {}, 'same power not twice in a phase');
  // Storm Caller (opponent's Shooting phase).
  phase(P_SHOOT, 2);
  assert.ok(Object.keys(offer(1, 'enemy_targets_unit_shooting', { target_unit_ids: ['U_NJAL_STORMCALLER_A'] }, 'storm_caller')).length > 0, 'Storm Caller offered when Njal is targeted');
  assert.deepEqual(offer(1, 'enemy_targets_unit_shooting', { target_unit_ids: ['U_BLOOD_CLAWS_A'] }, 'storm_caller'), {}, 'Storm Caller not offered when another unit is targeted');
  seedWhere(1, (r) => r[0] === 1);
  const r2 = useStratagem(ctx, S, new Tx(S), 1, sid('storm_caller'), 'U_NJAL_STORMCALLER_A', { window_id: 'enemy_targets_unit_shooting', target_unit_ids: ['U_NJAL_STORMCALLER_A'] }) as unknown as Dict;
  assert.ok(r2.success, `Storm Caller resolves ${JSON.stringify(r2.error ?? '')}`);
  assert.equal(ctx.codex.sum('detection_range_bonus', E(), U('U_NJAL_STORMCALLER_A')), -3, 'Storm Caller: -3" detection range');
  assert.ok(U('U_NJAL_STORMCALLER_A').flags?.battle_shocked === true, 'psychic roll 1: Njal is battle-shocked');
  onPhaseTransition(P_SHOOT, P_CHG);
  assert.equal(ctx.codex.sum('detection_range_bonus', E(), U('U_NJAL_STORMCALLER_A')), 0, 'Storm Caller expires at the end of the phase');
  phase(P_SHOOT, 1);
  assert.deepEqual(offer(1, 'phase_start', { phase: 'shooting' }, 'tempests_wrath'), {}, "battle-shocked: Tempest's Wrath not offered");
  delete flags('U_NJAL_STORMCALLER_A').battle_shocked;
  const s3 = secondaryIds(offer(1, 'phase_start', { phase: 'shooting' }, 'tempests_wrath'), 'U_NJAL_STORMCALLER_A');
  assert.ok(s3.includes('U_GRETCHIN_C') && s3.includes('U_BOYZ_B'), `Tempest's Wrath within 18" ${s3}`);
  seedWhere(1, (r) => r[0] >= 2);
  const r3 = use(1, 'tempests_wrath', 'U_NJAL_STORMCALLER_A', 'phase_start', { phase: 'shooting' }, 'U_BOYZ_B');
  assert.ok(r3.success, "Tempest's Wrath resolves");
  assert.equal(SW.psychicLevelsUsed(S, U('U_NJAL_STORMCALLER_A')), 3, 'Librarius: 3 of 3 used this battle round');
  const mt = mods('U_BOYZ_B', 'U_NJAL_STORMCALLER_A', true);
  assert.ok(mt.hit_minus && names(mt).includes("Tempest's Wrath"), 'suppressed: -1 to hit');
  assert.ok(mods('U_BOYZ_B', 'U_BLOOD_CLAWS_A', false).hit_minus, 'suppressed: any target, ranged too');
  phase(P_MOV, 1);
  assert.deepEqual(offer(1, 'phase_start', { phase: 'movement' }, 'murderous_hurricane'), {}, 'budget spent for the rest of the round');
  S.meta.active_player = 2;
  onPhaseTransition(P_FIGHT, P_CMD);
  assert.ok(hasFlag('U_BOYZ_B', SW.F_SUPPRESSED), "suppression lasts through the opponent's turn");
  assert.equal(String(ctx.codex.first('snap_shooting_block_reason', E(), 'U_BOYZ_B') ?? ''), '', 'Murderous Hurricane ends with the turn');
  S.meta.active_player = 1;
  S.meta.battle_round = 3;
  onPhaseTransition(P_FIGHT, P_CMD);
  assert.ok(!hasFlag('U_BOYZ_B', SW.F_SUPPRESSED), 'suppression ends at the start of your next turn');
  phase(P_MOV, 1);
  assert.ok(SW.psychicLevelsUsed(S, U('U_NJAL_STORMCALLER_A')) === 0 && Object.keys(offer(1, 'phase_start', { phase: 'movement' }, 'murderous_hurricane')).length > 0, 'a new battle round resets the budget');
});

// ---------------------------------------------------------------------------- 5. Ulrik

test("5. Ulrik: Slayer's Oath, Oathbound", () => {
  fresh(P_CMD, 1, 1);
  place('U_ULRIK_THE_SLAYER_A', 10, 45);
  place('U_BLOOD_CLAWS_A', 10, 46.5);
  attach('U_ULRIK_THE_SLAYER_A', 'U_BLOOD_CLAWS_A');
  place('U_WARBOSS_A', 10, 20);
  place('U_BOYZ_B', 20, 20);
  place('U_DEFF_DREAD_A', 30, 20);
  const o = offer(1, 'phase_start', { phase: 'command' }, 'slayers_oath');
  const sec = secondaryIds(o, 'U_ULRIK_THE_SLAYER_A');
  assert.ok(Object.keys(o).length > 0, "Slayer's Oath offered at the start of battle round 1");
  assert.ok(sec.includes('U_WARBOSS_A') && sec.includes('U_DEFF_DREAD_A') && !sec.includes('U_BOYZ_B'), `CHARACTER/MONSTER/VEHICLE only ${sec}`);
  assert.deepEqual(offer(2, 'phase_start', { phase: 'command' }, 'slayers_oath'), {}, 'not offered to the opponent');
  const r = use(1, 'slayers_oath', 'U_ULRIK_THE_SLAYER_A', 'phase_start', { phase: 'command' }, 'U_DEFF_DREAD_A');
  assert.ok(r.success, "Slayer's Oath resolves");
  assert.deepEqual(offer(1, 'phase_start', { phase: 'command' }, 'slayers_oath'), {}, 'chosen once');
  phase(P_FIGHT, 1);
  const mo = mods('U_BLOOD_CLAWS_A', 'U_DEFF_DREAD_A', true);
  assert.ok(mo.ignore_hit_penalties, 'vs the oath: hit modifiers ignored (whole Attached unit)');
  assert.ok(mo.hit_plus && mo.wound_plus, 'Oathbound vs the oath: +1 hit, +1 wound');
  const mn = mods('U_BLOOD_CLAWS_A', 'U_BOYZ_B', true);
  assert.ok(mn.hit_plus && !mn.wound_plus && !mn.ignore_hit_penalties, 'Oathbound vs another unit: +1 hit only');
  assert.ok(!mods('U_BLOOD_CLAWS_A', 'U_BOYZ_B', false).hit_plus, 'Oathbound: not ranged');
  assert.ok(mods('U_BLOOD_CLAWS_A', 'U_DEFF_DREAD_A', false).ignore_hit_penalties, "Slayer's Oath: ranged too");
  flags('U_BLOOD_CLAWS_A')[SW.F_SUPPRESSED] = { player: 2, source: 'Test' };
  const bits = ork11eAbHitBits(E(), 0, [], mods('U_BLOOD_CLAWS_A', 'U_DEFF_DREAD_A', true));
  assert.ok(!(bits & HitModifier.MINUS_ONE) && (bits & HitModifier.PLUS_ONE), `a -1 to hit is ignored against the oath (${bits})`);
  fresh(P_CMD, 1, 2);
  place('U_ULRIK_THE_SLAYER_A', 10, 45);
  place('U_WARBOSS_A', 10, 20);
  assert.deepEqual(offer(1, 'phase_start', { phase: 'command' }, 'slayers_oath'), {}, "battle round 2: Slayer's Oath not offered");
});

// ---------------------------------------------------------------------------- 6. Tenacity / Tactician / Kingsguard

test('6. Legendary Tenacity, Rugged Resilience, Ancient Tactician, Champion of the Kingsguard', () => {
  fresh(P_SHOOT, 2);
  place('U_BJORN_THE_FELL_HANDED_A', 10, 40);
  place('U_WOLF_GUARD_TERMINATORS_A', 20, 40);
  place('U_ARJAC_ROCKFIST_A', 20, 41.8);
  attach('U_ARJAC_ROCKFIST_A', 'U_WOLF_GUARD_TERMINATORS_A');
  assert.ok(ork11eAbWoundPenalty(E(), U('U_BJORN_THE_FELL_HANDED_A'), 11, 10) && ork11eAbWoundPenaltyName(E(), U('U_BJORN_THE_FELL_HANDED_A'), 11, 10) === 'Legendary Tenacity', 'Legendary Tenacity: S11 vs T10');
  assert.ok(!ork11eAbWoundPenalty(E(), U('U_BJORN_THE_FELL_HANDED_A'), 10, 10), 'S10 vs T10: none');
  assert.ok(ork11eAbWoundPenalty(E(), U('U_WOLF_GUARD_TERMINATORS_A'), 7, 6) && ork11eAbWoundPenalty(E(), U('U_ARJAC_ROCKFIST_A'), 7, 6), 'Rugged Resilience (Attached unit too)');
  assert.ok(!ork11eAbWoundPenalty(E(), U('U_BLOOD_CLAWS_A'), 9, 5), 'no penalty without it');
  assert.equal(ctx.codex.sum('sw_ability_cp_discount', E(), 1, 'U_BJORN_THE_FELL_HANDED_A'), 1, 'Ancient Tactician: -1 CP on Bjorn');
  assert.equal(ctx.codex.sum('sw_ability_cp_discount', E(), 1, 'U_BLOOD_CLAWS_A'), 0, 'not on another unit');
  // SMOKESCREEN on Bjorn through the engine's use path (StratagemManager.use_stratagem :1371-1373).
  const before = Number(S.players['1'].cp);
  const res = useStratagem(ctx, S, new Tx(S), 1, 'smokescreen', 'U_BJORN_THE_FELL_HANDED_A', {}) as unknown as Dict;
  const cost = before - Number(S.players['1'].cp);
  assert.ok(res.success && cost === 0, `SMOKESCREEN (1 CP) on Bjorn costs 1 CP less: ${JSON.stringify(res.error ?? '')} cost=${cost}`);
  assert.equal(ctx.codex.sum('sw_ability_cp_discount', E(), 1, 'U_BJORN_THE_FELL_HANDED_A'), 0, 'Ancient Tactician: once per turn');
  S.meta.active_player = 1;
  assert.equal(ctx.codex.sum('sw_ability_cp_discount', E(), 1, 'U_BJORN_THE_FELL_HANDED_A'), 1, 'available again next turn');
  phase(P_FIGHT, 1);
  place('U_WARBOSS_A', 20, 38.5);
  place('U_BOYZ_B', 30, 38.5);
  const mc = mods('U_ARJAC_ROCKFIST_A', 'U_WARBOSS_A', true);
  assert.ok(mc.hit_reroll === 'ones' && mc.wound_reroll === 'ones', 'Champion of the Kingsguard vs CHARACTER');
  assert.equal(mods('U_ARJAC_ROCKFIST_A', 'U_BOYZ_B', true).hit_reroll, '', 'not vs a non-CHARACTER');
  assert.equal(mods('U_WOLF_GUARD_TERMINATORS_A', 'U_WARBOSS_A', true).wound_reroll, '', "'this model' only");
});

// ---------------------------------------------------------------------------- 7. Claws / Hunters / Thunderwolves

test('7. Berserk Charge, Cunning Hunters, Thunderous Charge', () => {
  fresh(P_FIGHT);
  place('U_BLOOD_CLAWS_A', 10, 40);
  assert.ok(hasEffectAdvanceAndCharge(U('U_BLOOD_CLAWS_A'), E()), 'Berserk Charge: advance does not prevent a charge');
  assert.ok(!hasEffectAdvanceAndCharge(U('U_GREY_HUNTERS_A'), E()), 'Grey Hunters: advance blocks the charge');
  const objs = objectives(S);
  assert.ok(objs.length > 0, 'fixture has objectives');
  const op = objs[0].position ?? {};
  const ox = Number(op.x ?? 0) / PX;
  const oy = Number(op.y ?? 0) / PX;
  place('U_GREY_HUNTERS_A', ox - 2.0, oy);
  place('U_BOYZ_B', ox - 2.0, oy - 1.3);
  const mh = mods('U_GREY_HUNTERS_A', 'U_BOYZ_B', true);
  assert.ok(mh.strength === 1 && mh.ap === 1, `Cunning Hunters: +1 S, +1 AP ${JSON.stringify(mh)}`);
  assert.equal(mods('U_GREY_HUNTERS_A', 'U_BOYZ_B', false).strength, 0, 'not ranged');
  phase(P_SHOOT);
  assert.equal(mods('U_GREY_HUNTERS_A', 'U_BOYZ_B', true).strength, 0, 'not outside the Fight phase');
  phase(P_FIGHT);
  let away = false;
  for (const [x, y] of [[2, 50], [36, 50], [2, 10], [36, 10], [20, 52], [20, 8]]) {
    place('U_GREY_HUNTERS_A', x, y);
    if (!groupInRangeOfAnyObjective(S, 'U_GREY_HUNTERS_A')) {
      away = true;
      break;
    }
  }
  assert.ok(away && mods('U_GREY_HUNTERS_A', 'U_BOYZ_B', true).ap === 0, 'not away from objectives');
  place('U_THUNDERWOLF_CAVALRY_A', 30, 40);
  assert.equal(mods('U_THUNDERWOLF_CAVALRY_A', 'U_BOYZ_B', true).damage, 0, 'Thunderous Charge: no charge -> nothing');
  flags('U_THUNDERWOLF_CAVALRY_A').charged_this_turn = true;
  const mt = mods('U_THUNDERWOLF_CAVALRY_A', 'U_BOYZ_B', true);
  assert.ok(mt.strength === 1 && mt.damage === 1, 'Thunderous Charge: charged -> +1 S, +1 D');
});

// ---------------------------------------------------------------------------- 8. splits

test('8. Old Greymanes / Let Loose the Wolves', () => {
  fresh(P_FORM);
  const can = ctx.codex.concat('splittable_units', E(), 1) as string[];
  assert.ok(can.includes('U_GREY_HUNTERS_A') && can.includes('U_WOLF_GUARD_HEADTAKERS_A') && !can.includes('U_BLOOD_CLAWS_A'), `splittable ${can}`);
  assert.notEqual(SW.splitBlockReason(S, 'U_GREY_HUNTERS_A', 2), '', "not the opponent's units");
  assert.notEqual(SW.splitBlockReason(S, 'U_GREY_HUNTERS_A', 1, { U_WOLF_PRIEST_A: 'U_GREY_HUNTERS_A' }), '', 'refused while a leader is declared on it');
  S.meta.formations_p1_confirmed = false;
  S.meta.formations_p2_confirmed = false;
  const v = formationsPhase.validate(ctx, S, { type: 'SW11E_SPLIT_UNIT', unit_id: 'U_GREY_HUNTERS_A', player: 1 });
  assert.ok(v.valid, `FormationsPhase validates SW11E_SPLIT_UNIT ${JSON.stringify(v)}`);
  const acts = formationsAvailableActions(ctx, S).filter((a) => a.type === 'SW11E_SPLIT_UNIT');
  assert.ok(acts.length >= 2, `FormationsPhase lists the split actions ${JSON.stringify(acts.map((a) => a.unit_id))}`);
  assert.deepEqual(acts.map((a) => [a.unit_id, a.description]).filter(([id]) => id === 'U_GREY_HUNTERS_A'), [['U_GREY_HUNTERS_A', `Split ${U('U_GREY_HUNTERS_A').meta.name} (Old Greymanes)`]], 'row shape (FormationsPhase.gd:1370-1371)');
  const splitTx = new Tx(S);
  const pr = withGameLogSink(splitTx, () => formationsPhase.process(ctx, S, { type: 'SW11E_SPLIT_UNIT', unit_id: 'U_GREY_HUNTERS_A', player: 1 }, splitTx)) as Dict;
  assert.ok(pr.success, `FormationsPhase processes SW11E_SPLIT_UNIT ${JSON.stringify(pr.error ?? '')}`);
  // FormationsPhase.gd:584-586: the split's log line is also the player's Game Log entry (GameEventLog.add_player_entry)
  const splitLogs = splitTx.events.filter((e) => (e as Dict).type === 'game_log') as Dict[];
  assert.equal(splitLogs.length, 1, `one Game Log entry for the split ${JSON.stringify(splitLogs)}`);
  assert.equal(splitLogs[0].player, 1);
  assert.ok(String(splitLogs[0].text).length > 0, 'a non-empty entry');
  assert.equal(splitLogs[0].text, String(SW.splitDiffs(cloneValue(S) as Dict, 'U_GREY_HUNTERS_A').log), "the text is split_diffs' log");
  applyChanges(S, (pr.changes ?? pr.diffs ?? []) as Change[]);
  const nid = String(U('U_GREY_HUNTERS_A').split_sibling_id ?? '');
  assert.ok(U('U_GREY_HUNTERS_A').models.length === 5 && nid !== '' && U(nid).models.length === 5, 'Old Greymanes: 10 -> 5 + 5');
  assert.ok(has(nid, 'cunning_hunters') && (U(nid).meta.keywords as string[]).includes('GREY HUNTERS'), 'both halves are Grey Hunters');
  assert.ok(U(nid).models[0].id === 'm1' && U(nid).owner === 1, 'new half: unique model ids and an owner');
  assert.ok(SW.splitKind(S, 'U_GREY_HUNTERS_A') === '' && SW.splitKind(S, nid) === '', 'a half cannot split again');
  const res = SW.splitDiffs(S, 'U_WOLF_GUARD_HEADTAKERS_A');
  applyChanges(S, res.diffs as Change[]);
  const wid = String(res.new_id);
  assert.ok(U('U_WOLF_GUARD_HEADTAKERS_A').models.length === 3 && U(wid).models.length === 3, 'Let Loose the Wolves: 3 + 3');
  assert.ok(U('U_WOLF_GUARD_HEADTAKERS_A').models.every((m: Dict) => Number(m.wounds) === 3) && !(U('U_WOLF_GUARD_HEADTAKERS_A').meta.keywords as string[]).includes('BEASTS'), 'Headtaker half: W3 models, no BEASTS');
  const ws = U(wid).meta.stats;
  assert.ok(ws.move === 10 && ws.toughness === 4 && ws.save === 6 && ws.objective_control === 0 && (U(wid).meta.keywords as string[]).includes('BEASTS') && !(U(wid).meta.keywords as string[]).includes('INFANTRY'), `Hunting Wolves half profile ${JSON.stringify(ws)}`);
  assert.ok(U(wid).meta.weapons.length === 1 && U(wid).meta.weapons[0].name === 'Teeth and Claws', 'Hunting Wolves half: Teeth and Claws only');
  assert.ok(has(wid, 'hunting_hounds') && !has(wid, 'headhunters'), 'Hunting Wolves half keeps Hunting Hounds, not Headhunters');
  U('U_GREY_HUNTERS_B').status = 2;
  assert.equal(SW.splitKind(S, 'U_GREY_HUNTERS_B'), '', 'DEPLOYED units cannot split');
});

// ---------------------------------------------------------------------------- 9. Iron Priest

test('9. Iron Priest: Gift of the Iron Wolf, Lone Operative, Judgement of the Omnissiah', () => {
  fresh(P_MOV, 1);
  place('U_IRON_PRIEST_A', 10, 40);
  place('U_VENERABLE_DREADNOUGHT_A', 12.5, 40);
  place('U_BJORN_THE_FELL_HANDED_A', 30, 40);
  U('U_VENERABLE_DREADNOUGHT_A').models[0].current_wounds = 4;
  const c = { phase: 'movement', unit_id: 'U_IRON_PRIEST_A' };
  const o = offer(1, 'unit_selected_to_move', c, 'gift_of_the_iron_wolf');
  const sec = secondaryIds(o, 'U_IRON_PRIEST_A');
  assert.ok(Object.keys(o).length > 0, 'Gift offered when the Iron Priest is selected to move');
  assert.ok(sec.includes('U_VENERABLE_DREADNOUGHT_A') && !sec.includes('U_BJORN_THE_FELL_HANDED_A'), `VEHICLE models within 3" ${sec}`);
  assert.deepEqual(offer(1, 'unit_selected_to_move', { unit_id: 'U_BLOOD_CLAWS_A' }, 'gift_of_the_iron_wolf'), {}, 'not for another moving unit');
  assert.ok(Object.keys(offer(1, 'unit_ended_normal_move', c, 'gift_of_the_iron_wolf')).length > 0, 'also at the end of its move');
  const r = use(1, 'gift_of_the_iron_wolf', 'U_IRON_PRIEST_A', 'unit_selected_to_move', c, 'U_VENERABLE_DREADNOUGHT_A');
  const cw = Number(U('U_VENERABLE_DREADNOUGHT_A').models[0].current_wounds);
  assert.ok(r.success && cw >= 5 && cw <= 7, `Gift heals D3 (cw=${cw})`);
  assert.deepEqual(offer(1, 'unit_ended_normal_move', c, 'gift_of_the_iron_wolf'), {}, 'not again this phase');
  const mv = mods('U_VENERABLE_DREADNOUGHT_A', 'U_BOYZ_B', false);
  assert.ok(mv.ignore_hit_penalties && mv.ignore_wound_penalties, 'Gift: hit and wound modifiers ignored');
  const wb = sw11eIgnoreWoundPenalties(E(), WoundModifier.MINUS_ONE | WoundModifier.PLUS_ONE, [], mv);
  assert.ok(!(wb & WoundModifier.MINUS_ONE) && (wb & WoundModifier.PLUS_ONE), 'Gift: -1 to wound dropped, +1 kept');
  onPhaseTransition(P_MOV, P_SHOOT);
  assert.ok(hasFlag('U_VENERABLE_DREADNOUGHT_A', SW.F_GIFTED), 'Gift lasts past the phase');
  S.meta.active_player = 2;
  onPhaseTransition(P_CMD, P_MOV);
  assert.ok(hasFlag('U_VENERABLE_DREADNOUGHT_A', SW.F_GIFTED), "Gift lasts through the opponent's Movement phase");
  S.meta.active_player = 1;
  S.meta.battle_round = 3;
  onPhaseTransition(P_CMD, P_MOV);
  assert.ok(!hasFlag('U_VENERABLE_DREADNOUGHT_A', SW.F_GIFTED), 'Gift ends at the start of your next Movement phase');
  assert.ok(hasLoneOperative(U('U_IRON_PRIEST_A'), { unitHas, env: E() }), 'Iron Priest within 3" of a SW VEHICLE: Lone Operative');
  place('U_VENERABLE_DREADNOUGHT_A', 25, 20);
  assert.ok(!hasLoneOperative(U('U_IRON_PRIEST_A'), { unitHas, env: E() }), 'away from vehicles: no Lone Operative');
  phase(P_FIGHT);
  place('U_BOYZ_B', 25, 18.3);
  assert.equal(mods('U_IRON_PRIEST_A', 'U_BOYZ_B', true).wound_reroll, 'failed', 'Judgement: enemy engaged with a friendly SW VEHICLE');
  place('U_BOYZ_B', 40, 5);
  assert.equal(mods('U_IRON_PRIEST_A', 'U_BOYZ_B', true).wound_reroll, '', 'Judgement: not engaged -> nothing');
});

// ---------------------------------------------------------------------------- 10. Wulfen

test('10. Savage Frenzy, Death Totem, Bestial Fury, Force of Untamed Destruction', () => {
  fresh(P_MOV, 2);
  place('U_WULFEN_A', 10, 30);
  place('U_BOYZ_B', 10, 28.6);
  place('U_DEFF_DREAD_A', 30, 30);
  place('U_WULFEN_WITH_STORM_SHIELDS_B', 30, 31.6);
  assert.equal(String(ctx.codex.first('savage_frenzy_source', E(), 'U_BOYZ_B', S) ?? ''), 'U_WULFEN_A', 'Savage Frenzy: an engaged enemy must use desperate escape');
  assert.equal(String(ctx.codex.first('savage_frenzy_source', E(), 'U_DEFF_DREAD_A', S) ?? ''), '', 'not a MONSTER/VEHICLE');
  assert.equal(ctx.codex.sum('savage_frenzy_hazard_modifier', E(), 'U_BOYZ_B', S), 0, '-1 hazard only while battle-shocked');
  flags('U_BOYZ_B').battle_shocked = true;
  assert.equal(ctx.codex.sum('savage_frenzy_hazard_modifier', E(), 'U_BOYZ_B', S), -1, 'battle-shocked -> -1');
  phase(P_FIGHT, 1);
  const md = mods('U_WULFEN_A', 'U_BOYZ_B', true);
  assert.ok(md.hit_reroll === 'ones' && names(md).includes('Death Totem'), 'Death Totem: melee re-roll hit rolls of 1');
  assert.equal(mods('U_WULFEN_WITH_STORM_SHIELDS_B', 'U_DEFF_DREAD_A', true).hit_reroll, 'ones', 'Death Totem (Wulfen with Storm Shields B)');
  assert.equal(mods('U_WULFEN_WITH_STORM_SHIELDS_A', 'U_BOYZ_B', true).hit_reroll, '', 'not without the totem');
  place('U_MURDERFANG_A', 20, 45);
  assert.ok(hasEffectRerollCharge(U('U_MURDERFANG_A'), E()) && hasEffectRerollAdvance(U('U_MURDERFANG_A'), E()), 'Bestial Fury: re-roll charge and advance rolls');
  assert.ok(!hasEffectRerollCharge(U('U_WULFEN_A'), E()), 'no re-roll for another unit');
  assert.ok(SW.warlordBlockReason(S, U('U_MURDERFANG_A')) !== '' && SW.warlordBlockReason(S, U('U_LOGAN_GRIMNAR_A')) === '', 'Murderfang cannot be the WARLORD');
  S.meta.formations_p1_confirmed = false;
  const v = formationsPhase.validate(ctx, S, { type: 'DESIGNATE_WARLORD', unit_id: 'U_MURDERFANG_A', player: 1 });
  assert.ok(!v.valid && JSON.stringify(v.errors).includes('Force of Untamed Destruction'), `DESIGNATE_WARLORD refuses Murderfang ${JSON.stringify(v)}`);
  assert.ok(formationsPhase.validate(ctx, S, { type: 'DESIGNATE_WARLORD', unit_id: 'U_LOGAN_GRIMNAR_A', player: 1 }).valid, 'DESIGNATE_WARLORD accepts Logan');
});

// ---------------------------------------------------------------------------- 11. Guile

test('11. Guile of the Wolf', () => {
  fresh(P_CMD, 1);
  place('U_WOLF_GUARD_TERMINATORS_A', 10, 40);
  place('U_LOGAN_GRIMNAR_A', 10, 41.8);
  attach('U_LOGAN_GRIMNAR_A', 'U_WOLF_GUARD_TERMINATORS_A');
  assert.deepEqual(activeDoctrines(S, U('U_WOLF_GUARD_TERMINATORS_A')), [], 'before a phase starts: no extra doctrines');
  onPhaseTransition(P_CMD, P_MOV);
  const d1 = activeDoctrines(S, U('U_LOGAN_GRIMNAR_A'));
  assert.ok(d1.length === 3 && d1.includes('assault') && d1.includes('devastator') && d1.includes('tactical'), `Logan: three doctrines ${d1}`);
  assert.equal(activeDoctrines(S, U('U_WOLF_GUARD_TERMINATORS_A')).length, 3, '... and the unit he leads');
  assert.deepEqual(activeDoctrines(S, U('U_BLOOD_CLAWS_A')), [], 'other units unaffected');
  assert.ok(doctrineActiveId(S, 'U_WOLF_GUARD_TERMINATORS_A', 'tactical'), 'SWCommon.doctrine_active reads it');
  for (const m of U('U_LOGAN_GRIMNAR_A').models) m.alive = false;
  onPhaseTransition(P_MOV, P_SHOOT);
  assert.deepEqual(activeDoctrines(S, U('U_WOLF_GUARD_TERMINATORS_A')), [], 'Logan destroyed: no longer active');
});

// ---------------------------------------------------------------------------- 12. High King

test('12. High King of Fenris', () => {
  fresh(P_MOV, 1, 1);
  place('U_LOGAN_GRIMNAR_A', 20, 50);
  reserve('U_BLOOD_CLAWS_A');
  reserve('U_INTERCESSOR_SQUAD_A');
  const o = offer(1, 'phase_start', { phase: 'movement' }, 'high_king_of_fenris');
  const sec = secondaryIds(o, 'U_LOGAN_GRIMNAR_A');
  assert.ok(Object.keys(o).length > 0, 'High King offered in your Movement phase');
  assert.ok(sec.includes('U_BLOOD_CLAWS_A') && !sec.includes('U_INTERCESSOR_SQUAD_A'), `SPACE WOLVES reserves only ${sec}`);
  assert.ok(ctx.codex.fold('ingress_battle_round', E(), U('U_BLOOD_CLAWS_A'), 1) === 1 && (ctx.codex.concat('high_king_first_round_units', E(), 1) as unknown[]).length === 0, 'round 1: reserves cannot arrive yet');
  const r = use(1, 'high_king_of_fenris', 'U_LOGAN_GRIMNAR_A', 'phase_start', { phase: 'movement' }, 'U_BLOOD_CLAWS_A');
  assert.ok(r.success, 'High King resolves');
  assert.equal(ctx.codex.fold('ingress_battle_round', E(), U('U_BLOOD_CLAWS_A'), 1), 2, 'ingresses as if battle round 2');
  assert.ok((ctx.codex.concat('high_king_first_round_units', E(), 1) as unknown[]).includes('U_BLOOD_CLAWS_A'), '... so it can arrive in round 1');
  assert.equal(ctx.codex.fold('ingress_battle_round', E(), U('U_INTERCESSOR_SQUAD_A'), 1), 1, 'other reserves unaffected');
  assert.deepEqual(offer(1, 'phase_start', { phase: 'movement' }, 'high_king_of_fenris'), {}, 'once per battle round');
  onPhaseTransition(P_MOV, P_SHOOT);
  assert.equal(ctx.codex.fold('ingress_battle_round', E(), U('U_BLOOD_CLAWS_A'), 1), 1, 'High King lasts for that phase');
  phase(P_MOV, 2);
  S.meta.battle_round = 2;
  assert.deepEqual(offer(1, 'phase_start', {}, 'high_king_of_fenris'), {}, "not in the opponent's Movement phase");
  phase(P_MOV, 1);
  assert.ok(Object.keys(offer(1, 'phase_start', { phase: 'movement' }, 'high_king_of_fenris')).length > 0, 'a new battle round: offered again');
});

// ---------------------------------------------------------------------------- 13. Fight On Death

test('13. Murder-maker, Anvil of Endurance, Heroic Last Stand', () => {
  fresh(P_FIGHT, 1);
  place('U_WOLF_GUARD_BATTLE_LEADER_A', 10, 40);
  place('U_WOLF_GUARD_TERMINATORS_A', 20, 40);
  place('U_ARJAC_ROCKFIST_A', 20, 41.8);
  attach('U_ARJAC_ROCKFIST_A', 'U_WOLF_GUARD_TERMINATORS_A');
  place('U_MURDERFANG_A', 32, 40);
  place('U_WULFEN_A', 32, 43);
  place('U_WULFEN_WITH_STORM_SHIELDS_A', 5, 55);
  const fod = (uid: string, idx: number): Dict => ctx.codex.firstOf('fod_rule', ['SWAbilities11e'], E(), uid, idx) as Dict;
  assert.deepEqual(fod('U_WOLF_GUARD_BATTLE_LEADER_A', 0), { source: 'Heroic Last Stand', pass: 2 }, 'Heroic Last Stand 2+');
  assert.equal(fod('U_WOLF_GUARD_TERMINATORS_A', 2).pass, 4, "Anvil of Endurance: a Terminator of Arjac's unit");
  assert.equal(fod('U_ARJAC_ROCKFIST_A', 0).pass, 4, 'Anvil of Endurance: Arjac himself');
  assert.equal(fod('U_WULFEN_A', 0).source, 'Murder-maker', 'Murder-maker: a WULFEN model within 6" of Murderfang');
  assert.deepEqual(fod('U_WULFEN_WITH_STORM_SHIELDS_A', 0), {}, 'far from Murderfang -> nothing');
  assert.deepEqual(fod('U_MURDERFANG_A', 0), {}, 'not Murderfang himself');
  assert.deepEqual(fod('U_BLOOD_CLAWS_A', 0), {}, 'no rule on another unit');
  phase(P_SHOOT);
  assert.deepEqual(fod('U_WOLF_GUARD_BATTLE_LEADER_A', 0), {}, 'only in the Fight phase');
});

// ---------------------------------------------------------------------------- 14. Predatory Instinct

test('14. Predatory Instinct', () => {
  fresh(P_MOV, 2);
  place('U_FENRISIAN_WOLVES_A', 20, 40);
  place('U_BOYZ_B', 20, 33);
  place('U_GRETCHIN_C', 5, 20);
  const c = { phase: 'movement', enemy_unit_id: 'U_BOYZ_B' };
  assert.ok(offerUnits(offer(1, 'enemy_ended_move', c, 'predatory_instinct')).includes('U_FENRISIAN_WOLVES_A'), 'offered when an enemy ends a move within 8"');
  assert.deepEqual(offer(1, 'enemy_ended_move', { enemy_unit_id: 'U_GRETCHIN_C' }, 'predatory_instinct'), {}, 'not further than 8"');
  phase(P_MOV, 1);
  assert.deepEqual(offer(1, 'enemy_ended_move', c, 'predatory_instinct'), {}, 'not in your own Movement phase');
  phase(P_MOV, 2);
  const r = use(1, 'predatory_instinct', 'U_FENRISIAN_WOLVES_A', 'enemy_ended_move', c);
  const fu = r.followup ?? {};
  assert.ok(r.success && fu.type === 'reactive_normal_move' && fu.max_inches >= 1 && fu.max_inches <= 6, `normal move of up to D6" ${JSON.stringify(fu)}`);
  assert.deepEqual(offer(1, 'enemy_ended_move', c, 'predatory_instinct'), {}, 'once per battle round');
  fresh(P_MOV, 2);
  place('U_FENRISIAN_WOLVES_A', 20, 40);
  place('U_BOYZ_B', 20, 38.6);
  assert.deepEqual(offer(1, 'enemy_ended_move', c, 'predatory_instinct'), {}, 'engaged: not offered');
});

// ---------------------------------------------------------------------------- 15. Hunting Hounds

test('15. Hunting Hounds', () => {
  fresh(P_CMD, 1);
  place('U_FENRISIAN_WOLVES_A', 10, 40);
  place('U_WOLF_SCOUTS_A', 20, 40);
  place('U_WOLF_PRIEST_A', 30, 50);
  const oc = (uid: string, i: number): number => modelOc(U(uid), U(uid).models[i], ctx as unknown as MissionCtx, S);
  assert.equal(oc('U_FENRISIAN_WOLVES_A', 0), 0, 'Fenrisian Wolves (OC 0): no SW CHARACTER within 6"');
  place('U_WOLF_PRIEST_A', 12, 43);
  assert.equal(oc('U_FENRISIAN_WOLVES_A', 0), 1, 'within 6" of a SW CHARACTER -> +1 OC');
  flags('U_FENRISIAN_WOLVES_A').battle_shocked = true;
  assert.ok(!SW.huntingHoundsActive(S, U('U_FENRISIAN_WOLVES_A')), 'battle-shocked: no Hunting Hounds');
  delete flags('U_FENRISIAN_WOLVES_A').battle_shocked;
  place('U_WOLF_PRIEST_A', 30, 50);
  place('U_WULFEN_A', 12, 43);
  place('U_MURDERFANG_A', 14, 43);
  assert.equal(oc('U_FENRISIAN_WOLVES_A', 0), 0, 'a WULFEN CHARACTER (Murderfang) does not count');
  const models: Dict[] = U('U_WOLF_SCOUTS_A').models;
  let wolf = -1;
  models.forEach((m, i) => {
    if (Number(m.wounds) === 1) wolf = i;
  });
  const scout = wolf !== 0 ? 0 : 2;
  assert.ok(wolf >= 0 && oc('U_WOLF_SCOUTS_A', wolf) === 0, 'Wolf Scouts: the Hunting Wolf has OC 0');
  assert.equal(oc('U_WOLF_SCOUTS_A', scout), 1, 'a Wolf Scout keeps OC 1');
  place('U_WOLF_GUARD_BATTLE_LEADER_A', 22, 43);
  assert.equal(oc('U_WOLF_SCOUTS_A', wolf), 1, 'near a SW CHARACTER: the Hunting Wolf +1 OC');
  assert.equal(oc('U_WOLF_SCOUTS_A', scout), 1, '... the Wolf Scouts unchanged');
});

// ---------------------------------------------------------------------------- 16. Fervour

test('16. Fervour of the Ancients', () => {
  fresh(P_MOV, 1);
  place('U_VENERABLE_DREADNOUGHT_A', 20, 40);
  place('U_BLOOD_CLAWS_A', 20, 44);
  place('U_GREY_HUNTERS_A', 5, 55);
  place('U_INTERCESSOR_SQUAD_A', 30, 43);
  const fv = (uid: string): number => Number((ctx.codex.first('fervour_bonus', E(), uid) as Dict).bonus);
  assert.equal(fv('U_BLOOD_CLAWS_A'), 1, 'a SW unit within 6": +1');
  assert.equal(fv('U_VENERABLE_DREADNOUGHT_A'), 1, 'the Dreadnought itself');
  assert.equal(fv('U_GREY_HUNTERS_A'), 0, 'further away: nothing');
  assert.equal(fv('U_INTERCESSOR_SQUAD_A'), 0, 'a non-SPACE WOLVES unit: nothing');
});

// ---------------------------------------------------------------------------- 17. Wolf Priest

test('17. Healing Balms, Litany of Hate', () => {
  fresh(P_CMD, 1);
  place('U_BLOOD_CLAWS_A', 10, 40);
  place('U_WOLF_PRIEST_A', 10, 41.5);
  attach('U_WOLF_PRIEST_A', 'U_BLOOD_CLAWS_A');
  assert.deepEqual(offer(1, 'phase_start', { phase: 'command' }, 'healing_balms'), {}, 'not offered at full strength');
  const bc: Dict[] = U('U_BLOOD_CLAWS_A').models;
  bc[0].alive = false;
  bc[0].current_wounds = 0;
  bc[1].alive = false;
  bc[1].current_wounds = 0;
  bc[2].current_wounds = 1;
  assert.ok(offerUnits(offer(1, 'phase_start', { phase: 'command' }, 'healing_balms')).includes('U_BLOOD_CLAWS_A'), 'offered when the unit lost wounds');
  phase(P_CMD, 2);
  assert.deepEqual(offer(1, 'phase_start', {}, 'healing_balms'), {}, "not in the opponent's Command phase");
  phase(P_CMD, 1);
  const before = woundsLeft('U_BLOOD_CLAWS_A');
  const r = use(1, 'healing_balms', 'U_BLOOD_CLAWS_A', 'phase_start', { phase: 'command' });
  const after = woundsLeft('U_BLOOD_CLAWS_A');
  assert.ok(r.success && after - before >= 2 && after - before <= 4 && Number(U('U_BLOOD_CLAWS_A').models[2].current_wounds) === 2, `heals D3+1 (${before} -> ${after})`);
  assert.deepEqual(offer(1, 'phase_start', { phase: 'command' }, 'healing_balms'), {}, 'once per phase');
  phase(P_FIGHT);
  place('U_BOYZ_B', 10, 38.6);
  assert.ok(!mods('U_BLOOD_CLAWS_A', 'U_BOYZ_B', true).wound_plus, 'Litany of Hate: no charge -> nothing');
  flags('U_BLOOD_CLAWS_A').charged_this_turn = true;
  const ml = mods('U_BLOOD_CLAWS_A', 'U_BOYZ_B', true);
  assert.ok(ml.wound_plus && names(ml).includes('Litany of Hate') && mods('U_WOLF_PRIEST_A', 'U_BOYZ_B', true).wound_plus, 'Litany of Hate: charged -> +1 to wound, whole unit');
  assert.ok(!mods('U_BLOOD_CLAWS_A', 'U_BOYZ_B', false).wound_plus, 'not ranged');
});

// ---------------------------------------------------------------------------- 18. Tempered Ferocity

test('18. Tempered Ferocity', () => {
  fresh(P_SHOOT, 1);
  place('U_GREY_HUNTERS_A', 10, 40);
  place('U_WOLF_GUARD_BATTLE_LEADER_A', 10, 41.5);
  attach('U_WOLF_GUARD_BATTLE_LEADER_A', 'U_GREY_HUNTERS_A');
  place('U_BOYZ_B', 10, 36);
  place('U_GRETCHIN_C', 30, 20);
  const mn = mods('U_GREY_HUNTERS_A', 'U_BOYZ_B', false);
  assert.equal(mn.sustained, 1, '[SUSTAINED HITS 1]');
  assert.equal(mn.hit_reroll, 'ones', 'within 6": re-roll hit rolls of 1');
  const mf = mods('U_GREY_HUNTERS_A', 'U_GRETCHIN_C', false);
  assert.ok(mf.sustained === 1 && mf.hit_reroll === '', 'further than 6": sustained only');
  assert.equal(mods('U_BLOOD_CLAWS_A', 'U_BOYZ_B', false).sustained, 0, 'not without the Battle Leader');
});

// ---------------------------------------------------------------------------- 19. Headhunters

test('19. Headhunters', () => {
  fresh(P_CMD, 1, 1);
  place('U_WOLF_GUARD_HEADTAKERS_A', 10, 40);
  place('U_WARBOSS_A', 10, 20);
  place('U_BOYZ_B', 20, 20);
  const sec = secondaryIds(offer(1, 'phase_start', { phase: 'command' }, 'headhunters'), 'U_WOLF_GUARD_HEADTAKERS_A');
  assert.ok(sec.includes('U_WARBOSS_A') && sec.includes('U_BOYZ_B'), `any enemy unit ${sec}`);
  assert.ok(sec.length > 0 && sec[0] !== '', 'the picker lists the most valuable target first');
  const r = use(1, 'headhunters', 'U_WOLF_GUARD_HEADTAKERS_A', 'phase_start', { phase: 'command' }, 'U_BOYZ_B');
  assert.ok(r.success, 'Headhunters resolves');
  const mq = mods('U_WOLF_GUARD_HEADTAKERS_A', 'U_BOYZ_B', true);
  assert.ok(mq.devastating && mq.precision, 'vs the quarry: [DEVASTATING WOUNDS] and [PRECISION]');
  assert.ok(!mods('U_WOLF_GUARD_HEADTAKERS_A', 'U_WARBOSS_A', true).devastating, 'vs another unit: nothing');
  assert.ok(!offerUnits(offer(1, 'phase_start', { phase: 'command' }, 'headhunters')).includes('U_WOLF_GUARD_HEADTAKERS_A'), 'quarry alive: not offered again');
  for (const m of U('U_BOYZ_B').models) m.alive = false;
  S.meta.battle_round = 3;
  assert.ok(secondaryIds(offer(1, 'phase_start', { phase: 'command' }, 'headhunters'), 'U_WOLF_GUARD_HEADTAKERS_A').includes('U_WARBOSS_A'), 'the quarry was destroyed: a new quarry');
});

// ---------------------------------------------------------------------------- 20. Hammer Blow

test('20. Hammer Blow', () => {
  fresh(P_FIGHT, 1);
  place('U_WULFEN_WITH_STORM_SHIELDS_A', 20, 40);
  place('U_DEFF_DREAD_A', 20, 38.2);
  place('U_BOYZ_B', 30, 38.6);
  const hits = ctx.codex.concat('melee_hit_unit_ids', E(), [{ attacker: 'U_WULFEN_WITH_STORM_SHIELDS_A', target: 'U_DEFF_DREAD_A', weapon: 'w1' }, { target: 'U_BOYZ_B', weapon: 'w2' }], [{ context: 'hit_roll_melee', weapon: 'w1', successes: 2 }, { context: 'hit_roll_melee', weapon: 'w2', successes: 0 }]);
  assert.deepEqual(hits, ['U_DEFF_DREAD_A'], 'only targets of weapons that hit');
  const c = { phase: 'fight', unit_id: 'U_WULFEN_WITH_STORM_SHIELDS_A', hit_unit_ids: ['U_DEFF_DREAD_A', 'U_BOYZ_B'] };
  assert.deepEqual(secondaryIds(offer(1, 'unit_has_fought', c, 'hammer_blow'), 'U_WULFEN_WITH_STORM_SHIELDS_A'), ['U_DEFF_DREAD_A'], 'MONSTER/VEHICLE units hit only');
  assert.ok((ctx.codex.concat('unit_has_fought_entries', E(), 'U_WULFEN_WITH_STORM_SHIELDS_A', ['U_DEFF_DREAD_A']) as unknown[]).length > 0 && (ctx.codex.concat('unit_has_fought_entries', E(), 'U_WULFEN_WITH_STORM_SHIELDS_A', ['U_BOYZ_B']) as unknown[]).length === 0, 'FightPhase entry only with a MONSTER/VEHICLE hit');
  // Godot's static offers_suppressed (SWAbilities11e.gd:1582 / :1290) = ctx.settings.offersSuppressed: no entry, no card
  ctx.settings.offersSuppressed = true;
  assert.deepEqual(ctx.codex.concat('unit_has_fought_entries', E(), 'U_WULFEN_WITH_STORM_SHIELDS_A', ['U_DEFF_DREAD_A']), [], 'offers suppressed: no FightPhase entry');
  assert.equal(Object.keys(offer(1, 'unit_has_fought', c, 'hammer_blow')).length, 0, 'offers suppressed: no card');
  ctx.settings.offersSuppressed = false;
  phase(P_FIGHT, 2);
  assert.ok(Object.keys(offer(1, 'unit_has_fought', c, 'hammer_blow')).length > 0, "in the opponent's Fight phase too");
  phase(P_FIGHT, 1);
  const r = use(1, 'hammer_blow', 'U_WULFEN_WITH_STORM_SHIELDS_A', 'unit_has_fought', c, 'U_DEFF_DREAD_A');
  assert.ok(r.success && hasFlag('U_DEFF_DREAD_A', SW.F_SUPPRESSED), 'the Deff Dread is suppressed');
  assert.ok(mods('U_DEFF_DREAD_A', 'U_WULFEN_WITH_STORM_SHIELDS_A', true).hit_minus, 'suppressed: -1 to hit');
});

// ---------------------------------------------------------------------------- 21. Wulfen Dreadnought

test('21. Violent Fury, Bestial Rage', () => {
  fresh(P_FIGHT, 1);
  place('U_WULFEN_DREADNOUGHT_A', 10, 40);
  place('U_WULFEN_DREADNOUGHT_B', 30, 40);
  place('U_BOYZ_B', 10, 38.3);
  const ma = mods('U_WULFEN_DREADNOUGHT_A', 'U_BOYZ_B', true);
  assert.ok(ma.wound_reroll === 'failed' && names(ma).includes('Violent Fury'), 'Violent Fury: default kit -> [TWIN-LINKED]');
  assert.equal(mods('U_WULFEN_DREADNOUGHT_B', 'U_BOYZ_B', true).wound_reroll, '', 'Blizzard Shield instead of the Axe -> nothing');
  assert.equal(mods('U_WULFEN_DREADNOUGHT_A', 'U_BOYZ_B', false).wound_reroll, '', 'not ranged');
  fresh(P_SHOOT, 2);
  place('U_WULFEN_DREADNOUGHT_A', 20, 40);
  place('U_BOYZ_B', 20, 30);
  const c = { phase: 'shooting', wounded_unit_ids: ['U_WULFEN_DREADNOUGHT_A'], unit_id: 'U_BOYZ_B' };
  assert.ok(offerUnits(offer(1, 'enemy_has_shot', c, 'bestial_rage')).includes('U_WULFEN_DREADNOUGHT_A'), 'Bestial Rage offered after it lost a wound');
  assert.deepEqual(offer(1, 'enemy_has_shot', { wounded_unit_ids: [] }, 'bestial_rage'), {}, 'not when it lost no wound');
  flags('U_WULFEN_DREADNOUGHT_A').battle_shocked = true;
  assert.deepEqual(offer(1, 'enemy_has_shot', c, 'bestial_rage'), {}, 'battle-shocked: no surge move');
  delete flags('U_WULFEN_DREADNOUGHT_A').battle_shocked;
  const r = use(1, 'bestial_rage', 'U_WULFEN_DREADNOUGHT_A', 'enemy_has_shot', c);
  const fu = r.followup ?? {};
  assert.ok(r.success && fu.type === 'surge_move' && fu.roll_bonus === 1, 'a surge move of up to D6+1"');
});

// ---------------------------------------------------------------------------- 22. Wolf Scouts

test('22. Deadly Stalkers, Haywire Mine', () => {
  fresh(P_SHOOT, 1);
  place('U_WOLF_SCOUTS_B', 20, 40);
  place('U_BOYZ_B', 20, 35);
  place('U_GRETCHIN_C', 5, 10);
  place('U_DEFF_DREAD_A', 34, 36);
  const md = mods('U_WOLF_SCOUTS_B', 'U_GRETCHIN_C', false);
  assert.ok(md.wound_plus && names(md).includes('Deadly Stalkers'), 'Deadly Stalkers: isolated target -> +1 to wound');
  place('U_GRETCHIN_C', 26, 35);
  assert.ok(!mods('U_WOLF_SCOUTS_B', 'U_GRETCHIN_C', false).wound_plus, 'near another enemy unit -> nothing');
  place('U_GRETCHIN_C', 5, 10);
  const o = offer(1, 'phase_start', { phase: 'shooting' }, 'haywire_mine');
  const sec = secondaryIds(o, 'U_WOLF_SCOUTS_B');
  assert.ok(Object.keys(o).length > 0 && !offerUnits(o).includes('U_WOLF_SCOUTS_A'), 'Haywire Mine: the scouts with the mine only');
  assert.ok(sec.includes('U_BOYZ_B') && !sec.includes('U_GRETCHIN_C'), `visible enemies within 6" ${sec}`);
  assert.ok(Object.keys(offer(1, 'unit_selected_to_shoot', { unit_id: 'U_WOLF_SCOUTS_B' }, 'haywire_mine')).length > 0, 'also when selected to shoot');
  const before = woundsLeft('U_BOYZ_B');
  seedWhere(2, (r) => r[0] >= 2);
  const r = use(1, 'haywire_mine', 'U_WOLF_SCOUTS_B', 'phase_start', { phase: 'shooting' }, 'U_BOYZ_B');
  const lost = before - woundsLeft('U_BOYZ_B');
  assert.ok(r.success && lost >= 1 && lost <= 3, `Haywire Mine 2+: D3 mortal wounds (lost ${lost})`);
  assert.ok(isOncePerBattleUsed(S, 'U_WOLF_SCOUTS_B', 'Haywire Mine') && Object.keys(offer(1, 'phase_start', { phase: 'shooting' }, 'haywire_mine')).length === 0, 'once per battle (ledger)');
  fresh(P_SHOOT, 1);
  place('U_WOLF_SCOUTS_B', 20, 40);
  place('U_DEFF_DREAD_A', 20, 35);
  const hp = woundsLeft('U_DEFF_DREAD_A');
  seedWhere(3, (r) => r[0] >= 2);
  use(1, 'haywire_mine', 'U_WOLF_SCOUTS_B', 'phase_start', { phase: 'shooting' }, 'U_DEFF_DREAD_A');
  const l2 = hp - woundsLeft('U_DEFF_DREAD_A');
  assert.ok(l2 >= 2 && l2 <= 6, `vs a VEHICLE: 2D3 mortal wounds (${l2})`);
  fresh(P_SHOOT, 1);
  place('U_WOLF_SCOUTS_B', 20, 40);
  place('U_BOYZ_B', 20, 35);
  const b2 = woundsLeft('U_BOYZ_B');
  seedWhere(1, (r) => r[0] === 1);
  use(1, 'haywire_mine', 'U_WOLF_SCOUTS_B', 'phase_start', { phase: 'shooting' }, 'U_BOYZ_B');
  assert.ok(woundsLeft('U_BOYZ_B') === b2 && isOncePerBattleUsed(S, 'U_WOLF_SCOUTS_B', 'Haywire Mine'), 'roll of 1: no effect (still spent)');
});

// ---------------------------------------------------------------------------- 23. gating

test('23. gating: Space Wolves units of a Space Wolves army; phase_start entries', () => {
  fresh(P_FIGHT, 1);
  place('U_WULFEN_A', 10, 30);
  place('U_BOYZ_B', 10, 28.6);
  assert.equal(mods('U_WULFEN_A', 'U_BOYZ_B', true).hit_reroll, 'ones', 'Death Totem applies');
  const u = U('U_WULFEN_A');
  u.meta.keywords = (u.meta.keywords as string[]).filter((k) => k !== 'SPACE WOLVES');
  assert.equal(mods('U_WULFEN_A', 'U_BOYZ_B', true).hit_reroll, '', 'no SPACE WOLVES keyword: no datasheet rule (SW-D1)');
  assert.deepEqual(ctx.codex.concatOf('window_offers', ['SWAbilities11e'], E(), 2, 'phase_start', {}), [], 'the Ork player is never offered a card');
  fresh(P_CMD, 1, 1);
  place('U_ULRIK_THE_SLAYER_A', 10, 45);
  place('U_WARBOSS_A', 10, 20);
  const e1 = SW.phaseStartEntries(E(), P_CMD);
  assert.ok(e1.length === 1 && e1[0].player === 1, `phase_start entries: P1 ${JSON.stringify(e1)}`);
  assert.deepEqual(SW.phaseStartEntries(E(), P_CMD, e1), [], 'deduplicated against queued ones');
  // BasePhase.enter_phase calls the hook with the queued entries (kind accumulate, src/phases/base.ts).
  assert.deepEqual(ctx.codex.accumulate('phase_start_entries', E(), P_CMD, []), e1, 'the hook (BasePhase.enter_phase) gives the same entries');
  assert.deepEqual(ctx.codex.accumulate('phase_start_entries', E(), P_CMD, e1), [], '... and none already queued');
});

// ---------------------------------------------------------------------------- 24. AI

test('24. AI scores; get_all_window_offers carries the SW cards', () => {
  fresh(P_CMD, 1, 1);
  place('U_ULRIK_THE_SLAYER_A', 10, 45);
  place('U_WARBOSS_A', 10, 20);
  place('U_DEFF_DREAD_A', 30, 20);
  const offers = getAllWindowOffers(ctx, S, 1, 'phase_start', { phase: 'command', window_id: 'phase_start' }) as Dict[];
  assert.ok(offers.some((o) => o.stratagem_id === sid('slayers_oath')), 'get_all_window_offers carries the Space Wolves cards');
  for (const slug of ['high_king_of_fenris', 'predatory_instinct', 'bestial_rage', 'storm_caller']) assert.equal(SW.aiScore(1, sid(slug), 'x', '', {}), 0.0, `AI never spends ${slug}`);
  for (const slug of ['slayers_oath', 'headhunters', 'healing_balms', 'haywire_mine', 'hammer_blow', 'tempests_wrath']) assert.ok(SW.aiScore(1, sid(slug), 'x', '', {}) >= 1.0, `AI uses ${slug}`);
});

// ---------------------------------------------------------------------------- 25. Game Log

test("25. Game Log: an ability use's log text and the Ancient Tactician discount are Game Log entries (SWCommon.game_log)", () => {
  const entries = (fn: (tx: Tx) => void): Array<{ player: number; text: string }> => {
    const tx = new Tx(S);
    withGameLogSink(tx, () => fn(tx));
    return tx.events.filter((e) => e.type === 'game_log') as unknown as Array<{ player: number; text: string }>;
  };
  // SWAbilities11e.use (:1651-1653): log_info("SWAbilities11e: <log>") + _event_log(player, <log>)
  fresh(P_MOV, 1, 1);
  place('U_LOGAN_GRIMNAR_A', 20, 50);
  reserve('U_BLOOD_CLAWS_A');
  let res: Dict = {};
  const hk = entries((tx) => {
    res = useStratagem(ctx, S, tx, 1, sid('high_king_of_fenris'), 'U_LOGAN_GRIMNAR_A', { phase: 'movement', window_id: 'phase_start', secondary_id: 'U_BLOOD_CLAWS_A' }) as unknown as Dict;
  });
  assert.ok(res.success, 'High King resolves');
  assert.equal(hk.length, 1, `one entry: ${JSON.stringify(hk)}`);
  assert.equal(hk[0].player, 1);
  assert.match(hk[0].text, /Blood Claws/, 'the entry names the reserve unit');
  // record_cp_discount (:855-859): Ancient Tactician on SMOKESCREEN
  fresh(P_SHOOT, 2);
  place('U_BJORN_THE_FELL_HANDED_A', 10, 40);
  const at = entries((tx) => {
    res = useStratagem(ctx, S, tx, 1, 'smokescreen', 'U_BJORN_THE_FELL_HANDED_A', {}) as unknown as Dict;
  });
  assert.ok(res.success, 'SMOKESCREEN on Bjorn');
  assert.deepEqual(at.filter((e) => e.text.startsWith('Ancient Tactician:')).map((e) => [e.player, e.text]), [[1, 'Ancient Tactician: SMOKESCREEN on Bjorn the Fell-Handed Alpha is -1 CP (once per turn)']]);
});
