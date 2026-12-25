// Port of 40k/tests/test_sm11e_abilities_a.gd (WP-M4a: Codex: Space Marines
// 11e datasheet + wargear abilities, scripts/codex/space_marines/SMAbilitiesA.gd
// -> src/codex/space_marines/abilities-a*.ts).
//
// Board as in Godot: the tests/saves/cus11e_c5_active shell with its units
// replaced by P1 = armies/sm11e_codex_test.json and P2 =
// armies/ork11e_codex_test.json (both through the TS load_army_list port),
// every unit off the table; each section places what it needs. The module's
// hooks are called the way Godot's test calls SMAbilitiesA (window_offers /
// use / on_phase_transition directly; mods through the RulesEngine
// ork11e_ab_mods aggregator; A/B attack resolutions through the TS attack
// pipeline with the same seed).
//
// NOT PORTED (and why):
//   0. UnitAbilityManager.is_ability_implemented (the ABILITY_EFFECTS table, not
//      this module), the core-ability checks (Deep Strike / FNP / Lone Operative
//      / Scouts / Leader / transport capacity / SUPREME COMMANDER: generic
//      engine + FormationsPhase, not SMAbilitiesA).
//   1. the per-model weapon checks of the list build (_per_model:
//      RulesEngine._ensure_loadout_resolved / _get_model_weapon_ids, the loadout
//      resolver of src/data); the SMAbilitiesA part (Relic / Storm / Combat
//      Shield wounds + invuln, default kit stamping, idempotence) is ported.
//   8. the FIRE OVERWATCH StratagemManager integration (usage history,
//      get_window_offers, use_stratagem) and the snap-shooting A/B (overwatch
//      resolver path): the module's override / threshold are checked directly.
//   9. StratagemManager.preview_cp_cost (Brutalis): the override is checked.
//  11. MovementPhase._cus11e_lightning_descent_reserves, the live AI Drop Pod
//      set-up (_process_place_reinforcement), TransportManager.can_embark.
//  12. StratagemManager.preview_cp_cost (Teleport Homer): the discount hook is checked.
//  17. GameState.get_omni_scrambler_positions / the AI's omni-scrambler planner (10e).
//  21. the edition-10 gate (the engine is 11e only) and offers_suppressed (a
//      ScenarioRunner policy switch, constant false here).
//  22. AIDecisionMaker.decide_window_stratagem (Phase 4): ai_score is checked.

import { resolveAdvanceRoll } from '../src/phases/movement/advance.ts';
import { mctx } from '../src/phases/movement/context.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, GENERATED_DIR } from '../src/data/build.ts';
import { loadArmyList } from '../src/data/army/index.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import { applyListBuild } from '../src/data/army/listbuild/sm-abilities-a.ts';
import { inPlaceDiffs } from '../src/codex/common.ts';
import { doctrineActiveId, isEngaged } from '../src/codex/astartes/common.ts';
import * as SMA from '../src/codex/space_marines/abilities-a.ts';
import { ork11eAbMods, ork11eAbWoundPenalty, ork11eAbWoundPenaltyName } from '../src/attack/faction.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import { resolveShoot } from '../src/attack/ranged.ts';
import { resolveMeleeAttacks } from '../src/attack/melee.ts';
import { getUnitWeapons } from '../src/data/loadout/stamping.ts';
import { getUnitMeleeWeapons, getWeaponProfile } from '../src/weapons/catalog.ts';
import { getUnitFnpVs } from '../src/damage/fnp.ts';
import { hasEffectRerollAdvance, hasEffectRerollCharge } from '../src/effects/query.ts';
import { disembarkSelectMode } from '../src/rules/disembark-move.ts';
import { GodotRng } from '../src/rng/pcg32.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { nodeLoadoutContext } from '../src/replay/godot-ui-effects.ts';
import { applyDiffs, env, loadFixture, phaseCtx, smCtx } from './support/sm11e.ts';
import { Tx } from '../src/core/tx.ts';
import type { Obj } from './support/sm11e.ts';

const PX = 40.0;
const P_FORM = 0;
const P_CMD = 6;
const P_MOV = 7;
const P_SHOOT = 8;
const P_CHG = 9;
const P_FIGHT = 10;

const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
const SM_ARMY = loadArmyList(readFileSync(join(REPO_ROOT, '40k/armies/sm11e_codex_test.json'), 'utf8'), 1, { tables }, 'sm11e_codex_test');
const ORK_ARMY = loadArmyList(readFileSync(join(REPO_ROOT, '40k/armies/ork11e_codex_test.json'), 'utf8'), 2, { tables }, 'ork11e_codex_test');
const SHELL = loadFixture('cus11e_c5_active');
const LOADOUT = nodeLoadoutContext();

// ---------------------------------------------------------------------------
// harness (the Godot test's helpers)
// ---------------------------------------------------------------------------

let S: Obj = {};
let CTX = smCtx();
const E = () => env(CTX, S);

function resetUnit(u: Obj): void {
  u.flags = {};
  u.status = 0;
  delete u.attached_to;
  delete u.embarked_in;
  delete u.arrived_from_reserves_turn;
  u.attachment_data = { attached_characters: [] };
  if (u.transport_data) u.transport_data.embarked_units = [];
  for (const m of u.models ?? []) {
    m.alive = true;
    m.position = null;
    m.current_wounds = Number(m.wounds ?? 1);
  }
}

/** _fresh: both armies off the table (UNDEPLOYED), CP 6, no usage. */
function fresh(phase = P_SHOOT, active = 1, round = 2): void {
  S = structuredClone(SHELL);
  S.units = {};
  for (const [army, owner] of [[SM_ARMY, 1], [ORK_ARMY, 2]] as Array<[Obj, number]>) {
    for (const k of Object.keys(army.units)) {
      const u = structuredClone(army.units[k]);
      u.id = k;
      u.owner = owner;
      resetUnit(u);
      S.units[k] = u;
    }
  }
  S.factions = { ...(S.factions ?? {}), '1': structuredClone(SM_ARMY.faction ?? {}), '2': structuredClone(ORK_ARMY.faction ?? {}) };
  S.meta.phase = phase;
  S.meta.active_player = active;
  S.meta.battle_round = round;
  for (const p of ['1', '2']) {
    S.players[p].cp = 6;
    delete S.players[p][SMA.ARMY_STATE];
  }
  delete S.unit_ability_manager;
  delete S.unit_ability_ledgers;
  delete S.phase_state;
  S.board.terrain_features = [];
  // RulesEngine.set_test_seed(-1): unseeded make_rng(); here a deterministic fresh-seed counter.
  let n = 1000;
  CTX = smCtx({ seeds: new SeedSource({ freshSeed: () => n++ }) });
}

const u = (uid: string): Obj => S.units[uid] ?? {};
function flags(uid: string): Obj {
  if (!u(uid).flags) u(uid).flags = {};
  return u(uid).flags;
}

/** _place: every model in a row starting at (x, y) inches. */
function place(uid: string, x: number, y: number): void {
  const un = S.units[uid];
  un.status = 2;
  delete un.embarked_in;
  let cx = x;
  for (const m of un.models ?? []) {
    const r = Number(m.base_mm ?? 32) / 25.4;
    m.position = { x: (cx + r / 2.0) * PX, y: y * PX };
    cx += r + 0.2;
  }
}

function reserve(uid: string): void {
  const un = S.units[uid];
  un.status = 7;
  un.reserve_type = 'strategic_reserves';
  for (const m of un.models ?? []) m.position = null;
}

function attach(charId: string, bodyguardId: string): void {
  S.units[bodyguardId].attachment_data = { attached_characters: [charId] };
  S.units[charId].attached_to = bodyguardId;
}

function embark(uid: string, transportId: string): void {
  const un = S.units[uid];
  un.embarked_in = transportId;
  un.status = 2;
  for (const m of un.models ?? []) m.position = null;
  const t = S.units[transportId];
  if (!t.transport_data) t.transport_data = {};
  const emb: string[] = t.transport_data.embarked_units ?? [];
  if (!emb.includes(uid)) emb.push(uid);
  t.transport_data.embarked_units = emb;
}

function phase(p: number, active = 1): void {
  S.meta.phase = p;
  S.meta.active_player = active;
}

const sid = (slug: string): string => SMA.sidOf(slug);

function offer(player: number, windowId: string, ctx: Obj, slug: string): Obj {
  const c = { ...structuredClone(ctx), window_id: windowId };
  for (const o of SMA.windowOffers(E(), player, windowId, c)) if (o.stratagem_id === sid(slug)) return o;
  return {};
}

const offerUnits = (o: Obj): string[] => (o.targets ?? []).map((t: Obj) => String(t.unit_id ?? ''));

function secondaryIds(o: Obj, uid: string): string[] {
  for (const t of o.targets ?? []) if (t.unit_id === uid) return (t.secondary?.options ?? []).map((x: Obj) => String(x.id ?? ''));
  return [];
}

/** _use: SM.use_stratagem -> SMAbilitiesA.use (its diffs applied, as Godot's use applied them). */
function use(player: number, slug: string, uid: string, windowId: string, ctx: Obj = {}, secondary = '', variant = ''): Obj {
  const c: Obj = { ...structuredClone(ctx), window_id: windowId };
  if (secondary !== '') c.secondary_id = secondary;
  if (variant !== '') c.variant_id = variant;
  const r = CTX.codex.first('use', E(), player, sid(slug), uid, c) as Obj;
  if (r?.success) applyDiffs(S, r.diffs);
  return r;
}

/** _mods: RulesEngine.ork11e_ab_mods (every module's merge_attack_mods). */
function mods(actor: string, target: string, melee: boolean, wname = ''): Obj {
  const prof = { name: wname, type: melee ? 'Melee' : 'Ranged', range: melee ? 0 : 24 };
  return ork11eAbMods(E(), u(actor), u(target), prof, melee, S);
}

const names = (m: Obj): string[] => (m.sources ?? []).map((x: Obj) => String(x.name ?? ''));
const alive = (uid: string): number => (u(uid).models ?? []).filter((m: Obj) => m.alive ?? true).length;
function woundsLeft(uid: string): number {
  let n = 0;
  for (const m of u(uid).models ?? []) if (m.alive ?? true) n += Number(m.current_wounds ?? m.wounds ?? 1);
  return n;
}

function weapon(uid: string, namePart: string, melee: boolean): string {
  const ws = melee ? getUnitMeleeWeapons(uid, S, LOADOUT) : getUnitWeapons(uid, S, LOADOUT);
  for (const mid of Object.keys(ws)) {
    for (const wid of ws[mid] as string[]) {
      const prof = getWeaponProfile(String(wid), S, LOADOUT) as Obj;
      if (String(prof.name ?? '').toLowerCase().includes(namePart.toLowerCase())) return String(wid);
    }
  }
  return '';
}

function assign(uid: string, wid: string, tid: string): Obj {
  const modelIds: string[] = [];
  const w = getUnitWeapons(uid, S, LOADOUT);
  for (const mid of Object.keys(w)) if (w[mid].includes(wid)) modelIds.push(mid);
  return { weapon_id: wid, target_unit_id: tid, model_ids: modelIds };
}

/** _shoot: ranged hits / sustained bonus hits / lethal of one batch (RNGService.new(seed)). */
function shoot(uid: string, wid: string, tid: string, seed: number): Obj {
  const board = structuredClone(S);
  const res = resolveShoot(createAttackEnv(CTX, board, LOADOUT), { type: 'SHOOT', actor_unit_id: uid, payload: { assignments: [assign(uid, wid, tid)] } }, board, new GodotRng(BigInt(seed))) as Obj;
  const out = { hits: 0, bonus: 0, lethal: false, wounds: 0, attacks: 0, res };
  for (const d of res.dice ?? []) {
    const c = String(d.context ?? '');
    if (c === 'to_hit' || c === 'hit_roll') {
      out.hits += Number(d.successes ?? 0);
      out.bonus += Number(d.sustained_bonus_hits ?? 0);
      out.attacks += Number(d.total_attacks ?? (d.rolls_raw ?? []).length);
      out.lethal = out.lethal || Boolean(d.lethal_hits_weapon ?? false);
    } else if (c === 'to_wound') out.wounds += Number(d.successes ?? 0);
  }
  return out;
}

/** _melee: melee hits / bonus / attacks / wounds of one batch. */
function melee(uid: string, wid: string, target: string, seed: number): Obj {
  const board = structuredClone(S);
  const act = { type: 'FIGHT', actor_unit_id: uid, payload: { assignments: [{ attacker: uid, target, weapon: wid }] } };
  const res = resolveMeleeAttacks(createAttackEnv(CTX, board, LOADOUT), act, board, new GodotRng(BigInt(seed))) as Obj;
  const out = { hits: 0, bonus: 0, attacks: 0, wounds: 0, crits: 0, res };
  for (const d of res.dice ?? []) {
    const c = String(d.context ?? '');
    if (c === 'hit_roll_melee') {
      out.hits += Number(d.successes ?? 0);
      out.bonus += Number(d.sustained_bonus_hits ?? 0);
      out.attacks += Number(d.total_attacks ?? 0);
      out.crits += Number(d.critical_hits ?? 0);
    } else if (c === 'wound_roll_melee') out.wounds += Number(d.successes ?? 0);
  }
  return out;
}

/** _seed_where: the first test seed (1..899) whose make_rng().roll_d6(n) satisfies pred. */
function seedWhere(n: number, pred: (r: number[]) => boolean): number {
  for (let s = 1; s < 900; s++) {
    const rolls = new SeedSource({ testModeSeed: BigInt(s) }).newRng().rollD6(n);
    if (pred(rolls)) return s;
  }
  return -1;
}
const count = (r: number[], v: number): number => r.filter((x) => x === v).length;

/** Make the next ctx.seeds.make() draw the test seed's first stream (RulesEngine.set_test_seed(seed)). */
function setTestSeed(seed: number): void {
  CTX = smCtx({ seeds: new SeedSource({ testModeSeed: BigInt(seed) }) });
}

/** _phase_transition: SMAbilitiesA.on_phase_transition, then meta.phase. */
function phaseTransition(oldP: number, newP: number): void {
  applyDiffs(S, inPlaceDiffs(S, (w) => SMA.onPhaseTransitionInPlace(E(), w, oldP, newP)));
  S.meta.phase = newP;
}

function withAbility(uid: string, ability: string, desc = ''): void {
  u(uid).meta.abilities.push({ name: ability, type: 'Wargear', description: desc });
}

function withoutAbility(uid: string, ability: string): void {
  u(uid).meta.abilities = (u(uid).meta.abilities ?? []).filter((a: unknown) => SMA.fold(typeof a === 'object' && a !== null ? String((a as Obj).name ?? '') : String(a)) !== SMA.fold(ability));
}

/** _built: a loaded copy of an army unit with roster wargear (list build re-run). */
function built(uid: string, wargear: string[], extraAbilities: Obj[] = []): Obj {
  const un = structuredClone(SM_ARMY.units[uid]);
  un.id = uid;
  un.meta.wargear = [...wargear];
  delete un.meta.sm11e_default_kit;
  for (const a of extraAbilities) un.meta.abilities.push(a);
  const m0 = SM_ARMY.units[uid].models[0];
  for (const m of un.models) {
    for (const k of ['sm11e_relic_shield', 'sw11e_shield', 'sm11e_combat_shield', 'ranged_loadout', 'melee_loadout']) delete m[k];
    m.wounds = Number(m0.wounds ?? 1) - (m0.sm11e_relic_shield ? 1 : 0);
    m.current_wounds = m.wounds;
    delete m.invuln;
  }
  delete un._loadout_version;
  delete un._loadout_checked;
  applyListBuild(uid, un);
  return un;
}

// ---------------------------------------------------------------------------
// 0. names
// ---------------------------------------------------------------------------
test('0. every M4a datasheet / wargear ability folds to a module slug', () => {
  fresh();
  const skip = ['combat doctrines', 'transhuman strategist', 'leader', 'deep strike', 'infiltrators', 'stealth', 'lone operative', 'support', 'librarius', 'transport', 'hover', 'supreme commander'];
  const known = new Set(Object.values(SMA.NAMES));
  const unknown: string[] = [];
  const covered = new Set<string>();
  for (const uid of Object.keys(SM_ARMY.units)) {
    const un = SM_ARMY.units[uid];
    const key = SMA.datasheetKey(un);
    if (!SMA.DATASHEETS.includes(key)) continue;
    covered.add(key);
    for (const ab of un.meta?.abilities ?? []) {
      const n = SMA.fold(typeof ab === 'object' ? String(ab.name ?? '') : String(ab));
      if (skip.includes(n) || n.startsWith('feel no pain') || n.startsWith('deadly demise') || n.startsWith('scouts') || n.startsWith('damaged')) continue;
      if (!known.has(n) && !unknown.includes(n)) unknown.push(n);
    }
  }
  assert.equal(covered.size, 29, 'all 29 M4a datasheets are in the test army');
  assert.deepEqual(unknown, [], 'every M4a datasheet/wargear ability has a module slug');
});

// ---------------------------------------------------------------------------
// 1. list build (the SMAbilitiesA part)
// ---------------------------------------------------------------------------
test('1. list build: Relic / Storm / Combat Shield, default kits, idempotent', () => {
  fresh();
  assert.equal(u('U_LAND_RAIDER_A').meta.sm11e_default_kit, true, 'Land Raider: no roster wargear -> default kit stamped');
  assert.deepEqual(u('U_LAND_RAIDER_A').meta.wargear, ['2x Godhammer Lascannon', '1x Twin Heavy Bolter', '1x Armoured Tracks']);
  const relic = { name: 'Relic Shield', type: 'Wargear', description: 'This model has +1 W.' };
  const capRs = built('U_CAPTAIN_A', ['1x Heavy Bolt Pistol', '1x Relic Shield', '1x Master-crafted Power Weapon'], [relic]);
  assert.equal(Number(capRs.models[0].wounds), 6, 'Captain + Relic Shield: 6 W (+1 W)');
  const again = structuredClone(capRs);
  applyListBuild('U_CAPTAIN_A', again);
  assert.equal(Number(again.models[0].wounds), 6, 'list build is idempotent (no second +1 W)');
  const cjp = built('U_CAPTAIN_WITH_JUMP_PACK_A', ['1x Thunder Hammer', '1x Relic Shield'], [relic]);
  assert.equal(Number(cjp.models[0].wounds), 6, 'Captain with Jump Pack + Relic Shield: 6 W');
  const cta = built('U_CHAPLAIN_IN_TERMINATOR_ARMOUR_A', ['1x Crozius Arcanum', '1x Relic Shield'], [relic]);
  assert.equal(Number(cta.models[0].wounds), 6, 'Chaplain in Terminator Armour + Relic Shield: 6 W');
  const tas = built('U_TERMINATOR_ASSAULT_SQUAD_A', ['2x Storm Shield', '2x Thunder Hammer', '3x Twin Lightning Claws'], [{ name: 'Storm Shield', type: 'Wargear', description: 'This model has +1 W.' }]);
  assert.equal(tas.models.filter((m: Obj) => Number(m.wounds) === 4).length, 2, 'Terminator Assault Squad: the 2 Storm Shield bearers have 4 W');
  assert.ok(u('U_TERMINATOR_ASSAULT_SQUAD_A').models.every((m: Obj) => Number(m.wounds) === 3), 'default kit: every model 3 W');
  const vv = built('U_VANGUARD_VETERAN_SQUAD_WITH_JUMP_PACKS_A', ['1x Thunder Hammer', '5x Combat Shield', '4x Master-crafted Power Weapon'], [{ name: 'Combat Shield', type: 'Wargear', description: 'This model has 5+ InSv.' }]);
  assert.ok(vv.models.every((m: Obj) => Number(m.invuln ?? 0) === 5), 'Vanguard Veterans: Combat Shields give every model a 5+ invulnerable save');
  assert.ok(u('U_VANGUARD_VETERAN_SQUAD_WITH_JUMP_PACKS_A').models.every((m: Obj) => Number(m.invuln ?? 0) === 0), 'Vanguard Veterans default kit: no invulnerable save');
});

// ---------------------------------------------------------------------------
// 2. passive combat modifiers
// ---------------------------------------------------------------------------
test('2. passive combat modifiers', () => {
  fresh(P_SHOOT);
  place('U_HEAVY_INTERCESSOR_SQUAD_A', 10, 40);
  place('U_APOTHECARY_BIOLOGIS_A', 10, 42);
  place('U_BOYZ_B', 10, 30);
  place('U_BATTLEWAGON_A', 30, 30);
  assert.ok(!mods('U_HEAVY_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', false).lethal, 'Vivispectral: Heavy Intercessors alone — no [LETHAL HITS]');
  attach('U_APOTHECARY_BIOLOGIS_A', 'U_HEAVY_INTERCESSOR_SQUAD_A');
  const m1 = mods('U_HEAVY_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', false);
  assert.ok(m1.lethal && names(m1).includes('Vivispectral Analysis Targeting'), 'Vivispectral: with the Biologis attached — [LETHAL HITS]');
  assert.ok(mods('U_HEAVY_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', true).lethal, 'Vivispectral: melee attacks too');
  assert.ok(!mods('U_HEAVY_INTERCESSOR_SQUAD_A', 'U_BATTLEWAGON_A', false).lethal, 'Vivispectral: not against a VEHICLE');
  place('U_LAND_RAIDER_CRUSADER_A', 10, 20);
  place('U_GRETCHIN_C', 10, 14);
  place('U_GRETCHIN_D', 30, 2);
  assert.ok(mods('U_LAND_RAIDER_CRUSADER_A', 'U_GRETCHIN_C', false).lethal, 'Fury of the Machine Spirit: within 12" — [LETHAL HITS]');
  assert.ok(!mods('U_LAND_RAIDER_CRUSADER_A', 'U_GRETCHIN_D', false).lethal, 'Fury of the Machine Spirit: not beyond 12"');
  const wid = weapon('U_LAND_RAIDER_CRUSADER_A', 'hurricane', false);
  assert.ok(shoot('U_LAND_RAIDER_CRUSADER_A', wid, 'U_GRETCHIN_C', 21).lethal, 'Fury of the Machine Spirit live: the resolver flags the batch [LETHAL HITS]');
  place('U_BALLISTUS_DREADNOUGHT_A', 10, 50);
  assert.equal(mods('U_BALLISTUS_DREADNOUGHT_A', 'U_BOYZ_B', false).sustained, 1, 'Ballistus Strike: within 24" — [SUSTAINED HITS 1]');
  assert.equal(mods('U_BALLISTUS_DREADNOUGHT_A', 'U_GRETCHIN_D', false).sustained, 0, 'Ballistus Strike: beyond 24" — none');
  const bw = weapon('U_BALLISTUS_DREADNOUGHT_A', 'storm bolter', false);
  let seed = -1;
  let bWith: Obj = {};
  for (let sd = 1; sd < 200; sd++) {
    bWith = shoot('U_BALLISTUS_DREADNOUGHT_A', bw, 'U_BOYZ_B', sd);
    if (bWith.bonus > 0) {
      seed = sd;
      break;
    }
  }
  withoutAbility('U_BALLISTUS_DREADNOUGHT_A', 'Ballistus Strike');
  const bWithout = shoot('U_BALLISTUS_DREADNOUGHT_A', bw, 'U_BOYZ_B', Math.max(seed, 1));
  assert.ok(seed > 0 && bWith.bonus > 0 && bWithout.bonus === 0, `Ballistus Strike A/B (seed ${seed}): ${bWith.bonus} vs ${bWithout.bonus}`);

  // Hammerstrike.
  fresh(P_SHOOT);
  place('U_STORM_SPEEDER_HAMMERSTRIKE_A', 10, 40);
  place('U_BOYZ_B', 10, 30);
  assert.equal(mods('U_STORM_SPEEDER_HAMMERSTRIKE_A', 'U_BOYZ_B', false).sustained, 0, 'Hammerstrike: open ground — none');
  S.board.terrain_features = [{ id: 't_ruin_1', type: 'ruins', polygon: [{ x: 8 * PX, y: 28 * PX }, { x: 14 * PX, y: 28 * PX }, { x: 14 * PX, y: 32 * PX }, { x: 8 * PX, y: 32 * PX }] }];
  assert.equal(mods('U_STORM_SPEEDER_HAMMERSTRIKE_A', 'U_BOYZ_B', false).sustained, 1, 'Hammerstrike: target within a terrain area — [SUSTAINED HITS 1]');

  // Litany of Hate / Exhortation of Rage / Vanguard Assault / Terminatus Assault.
  fresh(P_FIGHT);
  place('U_ASSAULT_INTERCESSOR_SQUAD_A', 10, 30);
  place('U_CHAPLAIN_WITH_JUMP_PACK_A', 10, 31.5);
  place('U_BOYZ_B', 10, 28.6);
  attach('U_CHAPLAIN_WITH_JUMP_PACK_A', 'U_ASSAULT_INTERCESSOR_SQUAD_A');
  assert.ok(!mods('U_ASSAULT_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', true).wound_plus, 'Litany of Hate: no charge — no +1 to wound');
  flags('U_ASSAULT_INTERCESSOR_SQUAD_A').charged_this_turn = true;
  const lm = mods('U_ASSAULT_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', true);
  assert.ok(lm.wound_plus && names(lm).includes('Litany of Hate'), 'Litany of Hate: charged — melee [LANCE]');
  assert.ok(!mods('U_ASSAULT_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', false).wound_plus, 'Litany of Hate: not ranged');
  const aw = weapon('U_ASSAULT_INTERCESSOR_SQUAD_A', 'chainsword', true);
  const seed2 = seedWhere(30, (r) => count(r, 4) + count(r, 3) >= 6);
  const lWith = melee('U_ASSAULT_INTERCESSOR_SQUAD_A', aw, 'U_BOYZ_B', seed2);
  delete flags('U_ASSAULT_INTERCESSOR_SQUAD_A').charged_this_turn;
  const lWithout = melee('U_ASSAULT_INTERCESSOR_SQUAD_A', aw, 'U_BOYZ_B', seed2);
  assert.ok(lWith.wounds > lWithout.wounds, `Litany of Hate A/B (seed ${seed2}): ${lWith.wounds} vs ${lWithout.wounds}`);
  assert.equal(mods('U_ASSAULT_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', true).wound_reroll, '', 'Exhortation of Rage: full strength — no re-roll');
  const am = u('U_ASSAULT_INTERCESSOR_SQUAD_A').models;
  for (let i = 0; i < am.length; i++) if (i >= 2) am[i].alive = false;
  const em = mods('U_ASSAULT_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', true);
  assert.ok(em.wound_reroll === 'failed' && names(em).includes('Exhortation of Rage'), 'Exhortation of Rage: at/below half-strength — melee re-roll wound rolls');
  assert.equal(mods('U_ASSAULT_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', false).wound_reroll, '', 'Exhortation of Rage: not ranged');
  place('U_VANGUARD_VETERAN_SQUAD_WITH_JUMP_PACKS_A', 30, 30);
  place('U_GRETCHIN_C', 30, 28.6);
  assert.equal(mods('U_VANGUARD_VETERAN_SQUAD_WITH_JUMP_PACKS_A', 'U_GRETCHIN_C', true).attacks, 0, 'Vanguard Assault: no charge — no +A');
  flags('U_VANGUARD_VETERAN_SQUAD_WITH_JUMP_PACKS_A').charged_this_turn = true;
  assert.equal(mods('U_VANGUARD_VETERAN_SQUAD_WITH_JUMP_PACKS_A', 'U_GRETCHIN_C', true).attacks, 1, 'Vanguard Assault: charged — melee +1 A');
  const vw = weapon('U_VANGUARD_VETERAN_SQUAD_WITH_JUMP_PACKS_A', 'master-crafted', true);
  const vWith = melee('U_VANGUARD_VETERAN_SQUAD_WITH_JUMP_PACKS_A', vw, 'U_GRETCHIN_C', 5);
  delete flags('U_VANGUARD_VETERAN_SQUAD_WITH_JUMP_PACKS_A').charged_this_turn;
  const vWithout = melee('U_VANGUARD_VETERAN_SQUAD_WITH_JUMP_PACKS_A', vw, 'U_GRETCHIN_C', 5);
  const vvModels = u('U_VANGUARD_VETERAN_SQUAD_WITH_JUMP_PACKS_A').models.length;
  assert.ok(vWith.attacks > vWithout.attacks && vWith.attacks - vWithout.attacks <= vvModels, `Vanguard Assault A/B: ${vWith.attacks} vs ${vWithout.attacks}`);
  place('U_TERMINATOR_ASSAULT_SQUAD_A', 10, 45);
  place('U_GRETCHIN_D', 10, 43.4);
  place('U_KILLA_KANS_A', 25, 43.4);
  flags('U_TERMINATOR_ASSAULT_SQUAD_A').charged_this_turn = true;
  assert.equal(mods('U_TERMINATOR_ASSAULT_SQUAD_A', 'U_GRETCHIN_D', true, 'Twin Lightning Claws').sustained, 1, 'Terminatus Assault: Lightning Claws vs non-MONSTER/VEHICLE');
  assert.equal(mods('U_TERMINATOR_ASSAULT_SQUAD_A', 'U_KILLA_KANS_A', true, 'Twin Lightning Claws').sustained, 0, 'Terminatus Assault: Lightning Claws — none vs a VEHICLE');
  assert.equal(mods('U_TERMINATOR_ASSAULT_SQUAD_A', 'U_KILLA_KANS_A', true, 'Thunder Hammer').sustained, 1, 'Terminatus Assault: Thunder Hammer vs a VEHICLE');
  assert.equal(mods('U_TERMINATOR_ASSAULT_SQUAD_A', 'U_GRETCHIN_D', true, 'Thunder Hammer').sustained, 0, 'Terminatus Assault: Thunder Hammer — none vs infantry');
  delete flags('U_TERMINATOR_ASSAULT_SQUAD_A').charged_this_turn;
  assert.equal(mods('U_TERMINATOR_ASSAULT_SQUAD_A', 'U_GRETCHIN_D', true, 'Twin Lightning Claws').sustained, 0, 'Terminatus Assault: no charge — none');
  flags('U_TERMINATOR_ASSAULT_SQUAD_A').charged_this_turn = true;
  const tw = weapon('U_TERMINATOR_ASSAULT_SQUAD_A', 'lightning', true);
  const seed3 = seedWhere(25, (r) => count(r, 6) >= 2);
  const tWith = melee('U_TERMINATOR_ASSAULT_SQUAD_A', tw, 'U_GRETCHIN_D', seed3);
  delete flags('U_TERMINATOR_ASSAULT_SQUAD_A').charged_this_turn;
  const tWithout = melee('U_TERMINATOR_ASSAULT_SQUAD_A', tw, 'U_GRETCHIN_D', seed3);
  assert.ok(tWith.bonus > 0 && tWithout.bonus === 0, `Terminatus Assault A/B (seed ${seed3}): ${tWith.bonus} vs ${tWithout.bonus}`);

  // Rites of Tempering.
  fresh(P_SHOOT);
  place('U_IRON_FATHER_FEIRROS_A', 10, 40);
  assert.ok(ork11eAbWoundPenalty(E(), u('U_IRON_FATHER_FEIRROS_A'), 9, 5), 'Rites of Tempering: S > T — -1 to wound');
  assert.ok(!ork11eAbWoundPenalty(E(), u('U_IRON_FATHER_FEIRROS_A'), 5, 5), 'Rites of Tempering: S == T — none');
  assert.equal(ork11eAbWoundPenaltyName(E(), u('U_IRON_FATHER_FEIRROS_A'), 9, 5), 'Rites of Tempering', 'Rites of Tempering: ledger name');
  // Psychic Hood / Zealous Fortitude.
  place('U_TERMINATOR_SQUAD_A', 20, 40);
  place('U_LIBRARIAN_IN_TERMINATOR_ARMOUR_A', 20, 42);
  attach('U_LIBRARIAN_IN_TERMINATOR_ARMOUR_A', 'U_TERMINATOR_SQUAD_A');
  assert.equal(getUnitFnpVs(u('U_TERMINATOR_SQUAD_A'), true, false, E()), 4, 'Psychic Hood: FNP 4+ vs psychic attacks');
  assert.ok(getUnitFnpVs(u('U_TERMINATOR_SQUAD_A'), false, false, E()) === 0 && getUnitFnpVs(u('U_TERMINATOR_SQUAD_A'), false, true, E()) === 0, 'Psychic Hood: not vs mundane / mortal');
  place('U_CHAPLAIN_IN_TERMINATOR_ARMOUR_A', 30, 40);
  assert.equal(getUnitFnpVs(u('U_CHAPLAIN_IN_TERMINATOR_ARMOUR_A'), false, true, E()), 4, 'Zealous Fortitude: FNP 4+ vs mortal wounds');
  assert.equal(getUnitFnpVs(u('U_CHAPLAIN_IN_TERMINATOR_ARMOUR_A'), false, false, E()), 0, 'Zealous Fortitude: not vs normal attacks');
  // Power of the Machine Spirit: available per phase, spent by its consume diffs.
  place('U_LAND_RAIDER_A', 10, 30);
  place('U_BOYZ_B', 10, 20);
  assert.ok(SMA.machineSpiritAvailable(S, u('U_LAND_RAIDER_A'), 'hit') && SMA.machineSpiritAvailable(S, u('U_LAND_RAIDER_A'), 'wound'), 'Power of the Machine Spirit: available (hit / wound)');
  applyDiffs(S, CTX.codex.each('machine_spirit_consume', E(), u('U_LAND_RAIDER_A'), 'hit'));
  assert.ok(!SMA.machineSpiritAvailable(S, u('U_LAND_RAIDER_A'), 'hit'), 'Power of the Machine Spirit: the hit re-roll is spent for the phase');
  assert.ok(SMA.machineSpiritAvailable(S, u('U_LAND_RAIDER_A'), 'wound'), 'Power of the Machine Spirit: the wound re-roll is separate');
  phase(P_SHOOT, 2);
  assert.ok(SMA.machineSpiritAvailable(S, u('U_LAND_RAIDER_A'), 'hit'), 'Power of the Machine Spirit: available again in another phase');
});

// ---------------------------------------------------------------------------
// 3. Bladeguard
// ---------------------------------------------------------------------------
test('3. Bladeguard (once per turn): attack / defend', () => {
  fresh(P_FIGHT, 1);
  place('U_BLADEGUARD_VETERAN_SQUAD_A', 10, 30);
  place('U_BOYZ_B', 10, 28.6);
  const o = offer(1, 'unit_selected_to_fight', { unit_id: 'U_BLADEGUARD_VETERAN_SQUAD_A' }, 'bladeguard');
  assert.ok(offerUnits(o).includes('U_BLADEGUARD_VETERAN_SQUAD_A'), 'offered when the unit is selected to fight');
  assert.ok(o.targets[0].variants.length === 2 && o.targets[0].require_variant === true, 'two options');
  const r = use(1, 'bladeguard', 'U_BLADEGUARD_VETERAN_SQUAD_A', 'unit_selected_to_fight', { unit_id: 'U_BLADEGUARD_VETERAN_SQUAD_A' }, '', 'attack');
  assert.ok(r.success, JSON.stringify(r));
  const m = mods('U_BLADEGUARD_VETERAN_SQUAD_A', 'U_BOYZ_B', true);
  assert.ok(m.hit_plus && names(m).includes('Bladeguard'), 'attack: melee +1 to hit');
  assert.ok(!mods('U_BOYZ_B', 'U_BLADEGUARD_VETERAN_SQUAD_A', true).hit_minus, 'attack: attacks against the unit unchanged');
  assert.deepEqual(offer(1, 'enemy_targets_unit_fight', { target_unit_ids: ['U_BLADEGUARD_VETERAN_SQUAD_A'] }, 'bladeguard'), {}, 'once per turn');
  assert.ok(!use(1, 'bladeguard', 'U_BLADEGUARD_VETERAN_SQUAD_A', 'unit_selected_to_fight', { unit_id: 'U_BLADEGUARD_VETERAN_SQUAD_A' }, '', 'defend').success, 'second use refused');
  phaseTransition(P_FIGHT, P_CMD);
  assert.ok(!mods('U_BLADEGUARD_VETERAN_SQUAD_A', 'U_BOYZ_B', true).hit_plus, 'expires at the end of the phase');

  fresh(P_FIGHT, 2);
  place('U_BLADEGUARD_VETERAN_SQUAD_A', 10, 30);
  place('U_BOYZ_B', 10, 28.6);
  const ctx = { attacker_unit_id: 'U_BOYZ_B', target_unit_ids: ['U_BLADEGUARD_VETERAN_SQUAD_A'] };
  assert.ok(offerUnits(offer(1, 'enemy_targets_unit_fight', ctx, 'bladeguard')).includes('U_BLADEGUARD_VETERAN_SQUAD_A'), 'offered when an enemy unit targets it');
  assert.ok(use(1, 'bladeguard', 'U_BLADEGUARD_VETERAN_SQUAD_A', 'enemy_targets_unit_fight', ctx, '', 'defend').success, 'defend used');
  assert.ok(mods('U_BOYZ_B', 'U_BLADEGUARD_VETERAN_SQUAD_A', true).hit_minus, 'defend: -1 to hit');
  const bw = weapon('U_BOYZ_B', 'choppa', true);
  const seed = seedWhere(30, (r2) => count(r2, 3) >= 4);
  const withD = melee('U_BOYZ_B', bw, 'U_BLADEGUARD_VETERAN_SQUAD_A', seed);
  delete flags('U_BLADEGUARD_VETERAN_SQUAD_A')[SMA.F_BLADEGUARD];
  const withoutD = melee('U_BOYZ_B', bw, 'U_BLADEGUARD_VETERAN_SQUAD_A', seed);
  assert.ok(withD.hits < withoutD.hits, `defend A/B (seed ${seed}): ${withD.hits} vs ${withoutD.hits}`);
  assert.ok(!use(1, 'bladeguard', 'U_BLADEGUARD_VETERAN_SQUAD_A', 'unit_selected_to_fight', { unit_id: 'U_BLADEGUARD_VETERAN_SQUAD_A' }).success, 'no option given — refused');
});

// ---------------------------------------------------------------------------
// 4. Strategic Acumen / Finest Hour
// ---------------------------------------------------------------------------
test('4. Strategic Acumen / Finest Hour', () => {
  fresh(P_CMD, 1);
  place('U_INTERCESSOR_SQUAD_A', 10, 40);
  place('U_CAPTAIN_A', 10, 42);
  attach('U_CAPTAIN_A', 'U_INTERCESSOR_SQUAD_A');
  place('U_BOYZ_B', 10, 25);
  const o = offer(1, 'command_phase_main', {}, 'strategic_acumen');
  assert.ok(offerUnits(o).includes('U_INTERCESSOR_SQUAD_A'), 'offered on the Attached unit');
  assert.equal(o.targets[0].variants.length, 3, 'three doctrine options');
  assert.deepEqual(offer(2, 'command_phase_main', {}, 'strategic_acumen'), {}, 'not in the opponent\'s Command phase');
  assert.ok(use(1, 'strategic_acumen', 'U_INTERCESSOR_SQUAD_A', 'command_phase_main', {}, '', 'devastator').success, 'used (devastator)');
  assert.ok(doctrineActiveId(S, 'U_INTERCESSOR_SQUAD_A', 'devastator') && doctrineActiveId(S, 'U_CAPTAIN_A', 'devastator'), 'devastator for every component');
  assert.deepEqual(offer(1, 'command_phase_main', {}, 'strategic_acumen'), {}, 'once per Command phase');
  assert.ok(!doctrineActiveId(S, 'U_HEAVY_INTERCESSOR_SQUAD_A', 'devastator'), 'other units unaffected');
  phaseTransition(P_CMD, P_MOV);
  assert.ok(doctrineActiveId(S, 'U_INTERCESSOR_SQUAD_A', 'devastator'), 'still active in the Movement phase');
  phase(P_FIGHT, 2);
  phaseTransition(P_FIGHT, P_CMD);
  assert.ok(doctrineActiveId(S, 'U_INTERCESSOR_SQUAD_A', 'devastator'), 'still active in the opponent\'s Command phase');
  phase(P_FIGHT, 2);
  S.meta.active_player = 1;
  phaseTransition(P_FIGHT, P_CMD);
  assert.ok(!doctrineActiveId(S, 'U_INTERCESSOR_SQUAD_A', 'devastator'), 'expires at the start of your next Command phase');

  fresh(P_FIGHT, 1);
  place('U_INTERCESSOR_SQUAD_A', 10, 30);
  place('U_CAPTAIN_A', 10, 31.6);
  attach('U_CAPTAIN_A', 'U_INTERCESSOR_SQUAD_A');
  place('U_BOYZ_B', 10, 28.6);
  assert.ok(offerUnits(offer(1, 'unit_selected_to_fight', { unit_id: 'U_INTERCESSOR_SQUAD_A' }, 'finest_hour')).includes('U_INTERCESSOR_SQUAD_A'), 'Finest Hour offered');
  assert.ok(use(1, 'finest_hour', 'U_INTERCESSOR_SQUAD_A', 'unit_selected_to_fight', { unit_id: 'U_INTERCESSOR_SQUAD_A' }).success, 'Finest Hour used');
  const mc = mods('U_CAPTAIN_A', 'U_BOYZ_B', true);
  assert.ok(mc.attacks === 3 && mc.devastating, 'the Captain\'s melee +3 A and [DEVASTATING WOUNDS]');
  assert.equal(mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', true).attacks, 0, '"this model" — not the Intercessors');
  assert.equal(mods('U_CAPTAIN_A', 'U_BOYZ_B', false).attacks, 0, 'not ranged');
  const cw = weapon('U_CAPTAIN_A', 'power weapon', true);
  const fWith = melee('U_CAPTAIN_A', cw, 'U_BOYZ_B', 9);
  const fh = flags('U_CAPTAIN_A')[SMA.F_FINEST_HOUR];
  delete flags('U_CAPTAIN_A')[SMA.F_FINEST_HOUR];
  const fWithout = melee('U_CAPTAIN_A', cw, 'U_BOYZ_B', 9);
  flags('U_CAPTAIN_A')[SMA.F_FINEST_HOUR] = fh;
  assert.equal(fWith.attacks, fWithout.attacks + 3, `Finest Hour A/B: ${fWith.attacks} vs ${fWithout.attacks}`);
  assert.equal(S.unit_ability_manager.once_per_battle_used['U_CAPTAIN_A:Finest Hour'], true, 'once per battle (ledger)');
  phaseTransition(P_FIGHT, P_CMD);
  phase(P_FIGHT, 2);
  assert.ok(mods('U_CAPTAIN_A', 'U_BOYZ_B', true).attacks === 0 && Object.keys(offer(1, 'unit_selected_to_fight', { unit_id: 'U_INTERCESSOR_SQUAD_A' }, 'finest_hour')).length === 0, 'expires and is not offered again');
});

// ---------------------------------------------------------------------------
// 5. Lieutenant with Combi-weapon
// ---------------------------------------------------------------------------
test('5. Priority Target Identified / Evade and Survive', () => {
  fresh(P_CMD, 1);
  place('U_LIEUTENANT_WITH_COMBI_WEAPON_A', 10, 40);
  place('U_BOYZ_B', 10, 30);
  S.board.terrain_features = [
    { id: 't_ruin_1', type: 'ruins', polygon: [{ x: 8 * PX, y: 28 * PX }, { x: 14 * PX, y: 28 * PX }, { x: 14 * PX, y: 32 * PX }, { x: 8 * PX, y: 32 * PX }] },
    { id: 't_crater_2', type: 'crater', polygon: [{ x: 30 * PX, y: 10 * PX }, { x: 34 * PX, y: 10 * PX }, { x: 34 * PX, y: 14 * PX }, { x: 30 * PX, y: 14 * PX }] },
  ];
  const opts = secondaryIds(offer(1, 'command_phase_main', {}, 'priority_target_identified'), 'U_LIEUTENANT_WITH_COMBI_WEAPON_A');
  assert.deepEqual(opts, ['t_ruin_1', 't_crater_2'], 'the terrain features, enemy-occupied first');
  const base = SMA.detectionRangeBonus(S, u('U_BOYZ_B'));
  assert.ok(use(1, 'priority_target_identified', 'U_LIEUTENANT_WITH_COMBI_WEAPON_A', 'command_phase_main', {}, 't_ruin_1').success, 'used');
  assert.equal(SMA.detectionRangeBonus(S, u('U_BOYZ_B')), base + 3.0, 'the Boyz in the ruin have +3" detection range');
  place('U_GRETCHIN_C', 30, 2);
  assert.equal(SMA.detectionRangeBonus(S, u('U_GRETCHIN_C')), 0.0, 'a unit outside it — none');
  assert.deepEqual(offer(1, 'command_phase_main', {}, 'priority_target_identified'), {}, 'once per battle');
  S.meta.active_player = 2;
  assert.equal(SMA.detectionRangeBonus(S, u('U_BOYZ_B')), 0.0, 'until the end of the turn');

  fresh(P_MOV, 2);
  place('U_LIEUTENANT_WITH_COMBI_WEAPON_A', 10, 40);
  place('U_BOYZ_B', 10, 34);
  place('U_GRETCHIN_C', 35, 5);
  assert.ok(offerUnits(offer(1, 'enemy_ended_move', { enemy_unit_id: 'U_BOYZ_B' }, 'evade_and_survive')).includes('U_LIEUTENANT_WITH_COMBI_WEAPON_A'), 'Evade and Survive within 8"');
  assert.deepEqual(offer(1, 'enemy_ended_move', { enemy_unit_id: 'U_GRETCHIN_C' }, 'evade_and_survive'), {}, 'not beyond 8"');
  phase(P_MOV, 1);
  assert.deepEqual(offer(1, 'enemy_ended_move', { enemy_unit_id: 'U_BOYZ_B' }, 'evade_and_survive'), {}, 'not in your own Movement phase');
  phase(P_MOV, 2);
  const re = use(1, 'evade_and_survive', 'U_LIEUTENANT_WITH_COMBI_WEAPON_A', 'enemy_ended_move', { enemy_unit_id: 'U_BOYZ_B' });
  const fu = re.followup ?? {};
  assert.ok(fu.type === 'reactive_normal_move' && fu.max_inches >= 4 && fu.max_inches <= 6, JSON.stringify(fu));
  assert.deepEqual(offer(1, 'enemy_ended_move', { enemy_unit_id: 'U_BOYZ_B' }, 'evade_and_survive'), {}, 'once per phase');
  place('U_BOYZ_B', 10, 39.0);
  delete flags('U_LIEUTENANT_WITH_COMBI_WEAPON_A')[SMA.F_PHASE_USES];
  assert.ok(isEngaged(S, 'U_LIEUTENANT_WITH_COMBI_WEAPON_A') && Object.keys(offer(1, 'enemy_ended_move', { enemy_unit_id: 'U_BOYZ_B' }, 'evade_and_survive')).length === 0, 'not while engaged');
});

// ---------------------------------------------------------------------------
// 6. Librarians
// ---------------------------------------------------------------------------
test('6. Librarius: Thunderous Force / Might of Heroes / Shrouding / Soul Sight', () => {
  fresh(P_SHOOT, 1);
  place('U_TERMINATOR_SQUAD_A', 10, 40);
  place('U_LIBRARIAN_IN_TERMINATOR_ARMOUR_A', 10, 42);
  attach('U_LIBRARIAN_IN_TERMINATOR_ARMOUR_A', 'U_TERMINATOR_SQUAD_A');
  place('U_BOYZ_B', 10, 25);
  assert.equal(SMA.psykerLevel(S, u('U_LIBRARIAN_IN_TERMINATOR_ARMOUR_A')), 1, 'psyker level 1');
  assert.ok(offerUnits(offer(1, 'phase_start', { phase: 'shooting' }, 'thunderous_force')).includes('U_TERMINATOR_SQUAD_A'), 'Thunderous Force at the start of your Shooting phase');
  assert.ok(Object.keys(offer(1, 'unit_selected_to_shoot', { unit_id: 'U_TERMINATOR_SQUAD_A' }, 'thunderous_force')).length > 0, 'also when selected to shoot');
  assert.deepEqual(offer(1, 'unit_selected_to_shoot', { unit_id: 'U_BLADEGUARD_VETERAN_SQUAD_A' }, 'thunderous_force'), {}, 'not for another shooter');
  const prof = getWeaponProfile(weapon('U_TERMINATOR_SQUAD_A', 'storm bolter', false), S, LOADOUT) as Obj;
  assert.ok(use(1, 'thunderous_force', 'U_TERMINATOR_SQUAD_A', 'phase_start', { phase: 'shooting' }).success, 'Thunderous Force used');
  assert.ok(CTX.codex.sum('range_bonus_inches', E(), u('U_TERMINATOR_SQUAD_A'), prof) === 6 && CTX.codex.sum('range_bonus_inches', E(), u('U_LIBRARIAN_IN_TERMINATOR_ARMOUR_A'), prof) === 6, '+6" Range for the Attached unit');
  assert.equal(SMA.rangeBonusInches(S, u('U_TERMINATOR_SQUAD_A'), { type: 'Melee' }), 0, 'not melee');
  assert.deepEqual(offer(1, 'phase_start', { phase: 'fight' }, 'might_of_heroes'), {}, 'psyker level spent — the other power is not offered');
  assert.ok(!SMA.psychicBudgetCheck(S, 'U_LIBRARIAN_IN_TERMINATOR_ARMOUR_A', 'might_of_heroes').ok, 'budget check refuses');
  phaseTransition(P_SHOOT, P_CHG);
  assert.equal(SMA.rangeBonusInches(S, u('U_TERMINATOR_SQUAD_A'), prof), 0, 'expires at the end of the phase');
  S.meta.battle_round = 3;
  phase(P_FIGHT, 2);
  for (const g of ['U_TERMINATOR_SQUAD_A', 'U_LIBRARIAN_IN_TERMINATOR_ARMOUR_A']) delete flags(g).battle_shocked; // the psychic roll may have been a 1
  assert.ok(offerUnits(offer(1, 'phase_start', { phase: 'fight' }, 'might_of_heroes')).includes('U_TERMINATOR_SQUAD_A'), 'Might of Heroes in either Fight phase (new round)');
  assert.ok(use(1, 'might_of_heroes', 'U_TERMINATOR_SQUAD_A', 'phase_start', { phase: 'fight' }).success, 'Might of Heroes used');
  assert.ok(mods('U_TERMINATOR_SQUAD_A', 'U_BOYZ_B', true).strength === 2 && mods('U_LIBRARIAN_IN_TERMINATOR_ARMOUR_A', 'U_BOYZ_B', true).strength === 2, 'melee +2 S');
  assert.equal(mods('U_TERMINATOR_SQUAD_A', 'U_BOYZ_B', false).strength, 0, 'not ranged');

  fresh(P_SHOOT, 1);
  place('U_TERMINATOR_SQUAD_A', 10, 40);
  place('U_LIBRARIAN_IN_TERMINATOR_ARMOUR_A', 10, 42);
  attach('U_LIBRARIAN_IN_TERMINATOR_ARMOUR_A', 'U_TERMINATOR_SQUAD_A');
  flags('U_TERMINATOR_SQUAD_A').battle_shocked = true;
  assert.deepEqual(offer(1, 'phase_start', { phase: 'shooting' }, 'thunderous_force'), {}, 'battle-shocked: no psychic ability');
  delete flags('U_TERMINATOR_SQUAD_A').battle_shocked;
  setTestSeed(seedWhere(1, (rr) => rr[0] === 1));
  const r1 = use(1, 'thunderous_force', 'U_TERMINATOR_SQUAD_A', 'phase_start', { phase: 'shooting' });
  assert.ok(r1.success && flags('U_TERMINATOR_SQUAD_A').battle_shocked === true && SMA.rangeBonusInches(S, u('U_TERMINATOR_SQUAD_A'), prof) === 6, 'a psychic 1: battle-shocked, the effect still resolves');

  fresh(P_SHOOT, 2);
  place('U_INFILTRATOR_SQUAD_A', 10, 40);
  place('U_LIBRARIAN_IN_PHOBOS_ARMOUR_A', 10, 42);
  attach('U_LIBRARIAN_IN_PHOBOS_ARMOUR_A', 'U_INFILTRATOR_SQUAD_A');
  place('U_FLASH_GITZ_A', 10, 25);
  const sctx = { attacker_unit_id: 'U_FLASH_GITZ_A', target_unit_ids: ['U_INFILTRATOR_SQUAD_A'] };
  assert.ok(offerUnits(offer(1, 'enemy_targets_unit_shooting', sctx, 'shrouding')).includes('U_INFILTRATOR_SQUAD_A'), 'Shrouding offered');
  assert.deepEqual(offer(1, 'enemy_targets_unit_shooting', { attacker_unit_id: 'U_FLASH_GITZ_A', target_unit_ids: ['U_TERMINATOR_SQUAD_A'] }, 'shrouding'), {}, 'not for another target');
  assert.ok((CTX.codex.first('can_use', E(), 1, sid('shrouding'), 'U_INFILTRATOR_SQUAD_A', { window_id: 'enemy_targets_unit_shooting', target_unit_ids: ['U_INFILTRATOR_SQUAD_A'] }) as Obj).can_use, 'can_use');
  assert.ok(use(1, 'shrouding', 'U_INFILTRATOR_SQUAD_A', 'enemy_targets_unit_shooting', sctx).success, 'Shrouding used');
  assert.ok(mods('U_FLASH_GITZ_A', 'U_INFILTRATOR_SQUAD_A', false).hit_minus && mods('U_FLASH_GITZ_A', 'U_LIBRARIAN_IN_PHOBOS_ARMOUR_A', false).hit_minus, '-1 to hit this phase');
  place('U_FLASH_GITZ_A', 10, 30);
  let fw = weapon('U_FLASH_GITZ_A', 'snazzgun', false);
  if (fw === '') fw = weapon('U_FLASH_GITZ_A', '', false);
  const pk = SMA.phaseKey(S);
  let seed5 = -1;
  let sWith: Obj = {};
  let sWithout: Obj = {};
  for (let sd = 1; sd < 200; sd++) {
    flags('U_INFILTRATOR_SQUAD_A')[SMA.F_SHROUDED] = pk;
    flags('U_LIBRARIAN_IN_PHOBOS_ARMOUR_A')[SMA.F_SHROUDED] = pk;
    sWith = shoot('U_FLASH_GITZ_A', fw, 'U_INFILTRATOR_SQUAD_A', sd);
    delete flags('U_INFILTRATOR_SQUAD_A')[SMA.F_SHROUDED];
    delete flags('U_LIBRARIAN_IN_PHOBOS_ARMOUR_A')[SMA.F_SHROUDED];
    sWithout = shoot('U_FLASH_GITZ_A', fw, 'U_INFILTRATOR_SQUAD_A', sd);
    if (sWith.hits !== sWithout.hits) {
      seed5 = sd;
      break;
    }
  }
  flags('U_INFILTRATOR_SQUAD_A')[SMA.F_SHROUDED] = pk;
  assert.ok(sWith.hits < sWithout.hits, `Shrouding A/B (seed ${seed5}): ${sWith.hits} vs ${sWithout.hits}`);
  phaseTransition(P_SHOOT, P_CHG);
  assert.ok(!mods('U_FLASH_GITZ_A', 'U_INFILTRATOR_SQUAD_A', false).hit_minus, 'expires at the end of the phase');
  phase(P_FIGHT, 2);
  assert.deepEqual(offer(1, 'enemy_targets_unit_fight', { target_unit_ids: ['U_INFILTRATOR_SQUAD_A'] }, 'shrouding'), {}, 'budget spent this round');
  S.meta.battle_round = 3;
  for (const g of ['U_INFILTRATOR_SQUAD_A', 'U_LIBRARIAN_IN_PHOBOS_ARMOUR_A']) delete flags(g).battle_shocked;
  assert.ok(Object.keys(offer(1, 'enemy_targets_unit_fight', { target_unit_ids: ['U_INFILTRATOR_SQUAD_A'] }, 'shrouding')).length > 0, 'offered in the Fight phase next round');

  fresh(P_SHOOT, 1);
  place('U_INFILTRATOR_SQUAD_A', 10, 40);
  place('U_LIBRARIAN_IN_PHOBOS_ARMOUR_A', 10, 42);
  attach('U_LIBRARIAN_IN_PHOBOS_ARMOUR_A', 'U_INFILTRATOR_SQUAD_A');
  place('U_BOYZ_B', 10, 25);
  place('U_TANKBUSTAS_A', 30, 30);
  assert.ok(secondaryIds(offer(1, 'phase_start', { phase: 'shooting' }, 'soul_sight'), 'U_INFILTRATOR_SQUAD_A').includes('U_BOYZ_B'), 'Soul Sight with visible enemies');
  assert.ok(use(1, 'soul_sight', 'U_INFILTRATOR_SQUAD_A', 'phase_start', { phase: 'shooting' }, 'U_BOYZ_B').success, 'Soul Sight used');
  place('U_INTERCESSOR_SQUAD_A', 20, 40);
  assert.ok(mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', false).ignores_cover, '[IGNORES COVER] vs the Boyz (any shooter)');
  assert.ok(!mods('U_INTERCESSOR_SQUAD_A', 'U_TANKBUSTAS_A', false).ignores_cover && !mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', true).ignores_cover, 'not other targets / not melee');
});

// ---------------------------------------------------------------------------
// 7. Angel's Wrath / Unstoppable Valour
// ---------------------------------------------------------------------------
test("7. Angel's Wrath / Unstoppable Valour", () => {
  fresh(P_MOV, 1);
  place('U_ASSAULT_INTERCESSORS_WITH_JUMP_PACKS_A', 10, 40);
  place('U_CAPTAIN_WITH_JUMP_PACK_A', 10, 42);
  assert.equal(SMA.rollBonus(S, 'U_CAPTAIN_WITH_JUMP_PACK_A').bonus, 1, "the Captain's own unit +1");
  assert.equal(SMA.rollBonus(S, 'U_ASSAULT_INTERCESSORS_WITH_JUMP_PACKS_A').bonus, 0, 'the Intercessors alone — none');
  attach('U_CAPTAIN_WITH_JUMP_PACK_A', 'U_ASSAULT_INTERCESSORS_WITH_JUMP_PACKS_A');
  assert.equal(SMA.rollBonus(S, 'U_ASSAULT_INTERCESSORS_WITH_JUMP_PACKS_A').bonus, 1, 'led — the whole Attached unit +1');
  {
    // The live MovementPhase._resolve_advance_roll (a fresh phase instance in Godot: the movement section starts empty).
    const pctx = phaseCtx();
    delete S.phase_state;
    resolveAdvanceRoll(mctx(pctx, S, new Tx(S)), 'U_ASSAULT_INTERCESSORS_WITH_JUMP_PACKS_A', 3, true);
    const adv = Number(S.phase_state?.movement?.active_moves?.U_ASSAULT_INTERCESSORS_WITH_JUMP_PACKS_A?.advance_roll ?? -1);
    assert.equal(adv, 4, `Angel's Wrath live: advance roll 3 +1 = 4 (MovementPhase hook) advance_roll=${adv}`);
  }
  assert.ok(hasEffectRerollCharge(u('U_CAPTAIN_IN_TERMINATOR_ARMOUR_A'), E()), 'Unstoppable Valour: re-roll charge rolls');
  place('U_TERMINATOR_SQUAD_A', 30, 40);
  assert.ok(!hasEffectRerollCharge(u('U_TERMINATOR_SQUAD_A'), E()), 'other units cannot');
  place('U_CAPTAIN_IN_TERMINATOR_ARMOUR_A', 30, 42);
  attach('U_CAPTAIN_IN_TERMINATOR_ARMOUR_A', 'U_TERMINATOR_SQUAD_A');
  assert.ok(hasEffectRerollCharge(u('U_TERMINATOR_SQUAD_A'), E()), 'led — the Attached unit re-rolls charge rolls');
  assert.ok(!hasEffectRerollAdvance(u('U_TERMINATOR_SQUAD_A'), E()), 'not advance rolls');
});

// ---------------------------------------------------------------------------
// 8. Sentinel Protocols (module part)
// ---------------------------------------------------------------------------
test('8. Sentinel Protocols: override, 4+ snap stamp, once per phase', () => {
  fresh(P_MOV, 2);
  place('U_FIRESTRIKE_SERVO_TURRETS_A', 10, 40);
  place('U_INTERCESSOR_SQUAD_A', 25, 40);
  place('U_BOYZ_B', 10, 25);
  const ov = CTX.codex.first('stratagem_override', E(), 1, 'fire_overwatch_11e', 'U_FIRESTRIKE_SERVO_TURRETS_A') as Obj;
  assert.ok(ov.applies && ov.source === 'Sentinel Protocols', JSON.stringify(ov));
  assert.ok(!(CTX.codex.first('stratagem_override', E(), 1, 'fire_overwatch_11e', 'U_INTERCESSOR_SQUAD_A') as Obj).applies, 'not another unit');
  assert.ok(CTX.codex.any('has_sentinel_holder', E(), 1), 'a Sentinel holder (FIRE OVERWATCH offer gate)');
  applyDiffs(S, CTX.codex.concat('record_stratagem_override', E(), ov));
  assert.equal(SMA.snapHitThreshold(S, u('U_FIRESTRIKE_SERVO_TURRETS_A')), 4, 'snap-shooting attacks hit on unmodified 4+');
  assert.ok(!(CTX.codex.first('stratagem_override', E(), 1, 'fire_overwatch_11e', 'U_FIRESTRIKE_SERVO_TURRETS_A') as Obj).applies, 'once per phase');
  assert.ok(!CTX.codex.any('has_sentinel_holder', E(), 1), 'no unused Sentinel holder left');
  phaseTransition(P_MOV, P_SHOOT);
  assert.equal(SMA.snapHitThreshold(S, u('U_FIRESTRIKE_SERVO_TURRETS_A')), 0, 'the 4+ stamp expires with the phase');
});

// ---------------------------------------------------------------------------
// 9. Brutalis Charge
// ---------------------------------------------------------------------------
test('9. Brutalis Charge', () => {
  fresh(P_CHG, 1);
  place('U_BRUTALIS_DREADNOUGHT_A', 10, 40);
  place('U_REDEMPTOR_DREADNOUGHT_A', 25, 40);
  const ov = SMA.stratagemOverride(S, 1, 'crushing_impact', 'U_BRUTALIS_DREADNOUGHT_A');
  assert.ok(ov.applies && ov.cost_delta === -1, JSON.stringify(ov));
  assert.ok(!SMA.stratagemOverride(S, 1, 'crushing_impact', 'U_REDEMPTOR_DREADNOUGHT_A').applies, 'not another unit');
  applyDiffs(S, SMA.recordStratagemOverride(E(), ov));
  assert.ok(!SMA.stratagemOverride(S, 1, 'crushing_impact', 'U_BRUTALIS_DREADNOUGHT_A').applies, 'once per phase');
  phase(P_FIGHT, 1);
  assert.ok(SMA.stratagemOverride(S, 1, 'crushing_impact', 'U_BRUTALIS_DREADNOUGHT_A').applies, 'available again next phase');
});

// ---------------------------------------------------------------------------
// 10. Assault Ramp / Aerial Assault
// ---------------------------------------------------------------------------
test('10. Assault Ramp / Aerial Assault', () => {
  fresh(P_MOV, 1);
  place('U_LAND_RAIDER_A', 10, 40);
  embark('U_INTERCESSOR_SQUAD_A', 'U_LAND_RAIDER_A');
  place('U_BOYZ_B', 10, 25);
  assert.ok(offerUnits(offer(1, 'unit_ended_normal_move', { unit_id: 'U_LAND_RAIDER_A' }, 'assault_ramp')).includes('U_LAND_RAIDER_A'), 'Assault Ramp offered');
  assert.deepEqual(offer(1, 'unit_ended_advance_move', { unit_id: 'U_LAND_RAIDER_A' }, 'assault_ramp'), {}, 'not after an advance move');
  flags('U_LAND_RAIDER_A').moved_this_phase = true;
  assert.equal(disembarkSelectMode(E(), 'U_INTERCESSOR_SQUAD_A').mode, 'rapid', 'after the transport moved: rapid');
  const r = use(1, 'assault_ramp', 'U_LAND_RAIDER_A', 'unit_ended_normal_move', { unit_id: 'U_LAND_RAIDER_A' });
  assert.equal(r.followup?.type, 'assault_disembark', JSON.stringify(r));
  assert.equal(disembarkSelectMode(E(), 'U_INTERCESSOR_SQUAD_A').mode, 'assault', 'ASSAULT DISEMBARK MOVE');
  applyDiffs(S, CTX.codex.concat('assault_disembark_off_diffs', E(), 'U_LAND_RAIDER_A'));
  assert.equal(disembarkSelectMode(E(), 'U_INTERCESSOR_SQUAD_A').mode, 'rapid', 'spent when the follow-up ends');
  assert.deepEqual(offer(1, 'unit_ended_normal_move', { unit_id: 'U_LAND_RAIDER_A' }, 'assault_ramp'), {}, 'once per phase');
  fresh(P_MOV, 1);
  place('U_LAND_RAIDER_CRUSADER_A', 10, 40);
  assert.deepEqual(offer(1, 'unit_ended_normal_move', { unit_id: 'U_LAND_RAIDER_CRUSADER_A' }, 'assault_ramp'), {}, 'nobody embarked');
  fresh(P_MOV, 1);
  place('U_THUNDERHAWK_GUNSHIP_A', 20, 40);
  embark('U_INTERCESSOR_SQUAD_A', 'U_THUNDERHAWK_GUNSHIP_A');
  assert.deepEqual(offer(1, 'unit_ended_normal_move', { unit_id: 'U_THUNDERHAWK_GUNSHIP_A' }, 'aerial_assault'), {}, 'Aerial Assault: no Deep Strike unit embarked');
  embark('U_TERMINATOR_SQUAD_A', 'U_THUNDERHAWK_GUNSHIP_A');
  assert.ok(Object.keys(offer(1, 'unit_ended_normal_move', { unit_id: 'U_THUNDERHAWK_GUNSHIP_A' }, 'aerial_assault')).length > 0, 'Aerial Assault offered');
  assert.ok(use(1, 'aerial_assault', 'U_THUNDERHAWK_GUNSHIP_A', 'unit_ended_normal_move', { unit_id: 'U_THUNDERHAWK_GUNSHIP_A' }).success, 'Aerial Assault used');
  assert.deepEqual(CTX.codex.concat('filter_assault_disembark', E(), 'U_THUNDERHAWK_GUNSHIP_A', ['U_INTERCESSOR_SQUAD_A', 'U_TERMINATOR_SQUAD_A']), ['U_TERMINATOR_SQUAD_A'], 'only the Deep Strike unit');
});

// ---------------------------------------------------------------------------
// 11. Drop Pod
// ---------------------------------------------------------------------------
test('11. Drop Pod Assault / Deployment Complete', () => {
  fresh(P_FORM, 1, 1);
  const forced = SMA.forcedReserves(E(), 1, []);
  assert.ok(forced.length === 1 && forced[0].unit_id === 'U_DROP_POD_A' && forced[0].reserve_type === 'strategic_reserves', JSON.stringify(forced));
  assert.deepEqual(SMA.forcedReserves(E(), 1, [{ unit_id: 'U_DROP_POD_A' }]), [], 'not added twice');
  assert.deepEqual(SMA.forcedReserves(E(), 2, []), [], 'the Ork player has none');
  fresh(P_MOV, 1, 1);
  reserve('U_DROP_POD_A');
  reserve('U_INCEPTOR_SQUAD_A');
  assert.ok(SMA.canIngressFirstRound(S, u('U_DROP_POD_A')), 'can ingress in round 1');
  assert.ok(!SMA.canIngressFirstRound(S, u('U_INCEPTOR_SQUAD_A')), 'other units cannot');
  embark('U_INTERCESSOR_SQUAD_A', 'U_DROP_POD_A');
  place('U_DROP_POD_A', 22, 40);
  place('U_BOYZ_B', 22, 25);
  const dp = SMA.dropPodLanded(E(), 'U_DROP_POD_A');
  assert.ok(JSON.stringify(dp.units) === JSON.stringify(['U_INTERCESSOR_SQUAD_A']) && dp.followup?.type === 'assault_disembark', JSON.stringify(dp));
  applyDiffs(S, dp.diffs);
  assert.ok(offerUnits(offer(1, 'sm11e_drop_pod_landed', { unit_id: 'U_DROP_POD_A' }, 'drop_pod_assault')).includes('U_DROP_POD_A'), 'card offered');
  assert.equal(disembarkSelectMode(E(), 'U_INTERCESSOR_SQUAD_A').mode, 'assault', 'an ASSAULT disembark move');
  const near = [{ x: 22.0 * PX, y: 33.0 * PX }];
  const far = [{ x: 22.0 * PX, y: 43.0 * PX }];
  assert.ok(SMA.disembarkSetupErrors(S, 'U_INTERCESSOR_SQUAD_A', near).length > 0, 'within 8" refused');
  assert.deepEqual(SMA.disembarkSetupErrors(S, 'U_INTERCESSOR_SQUAD_A', far), [], 'more than 8" fine');
  assert.ok(SMA.disembarkSetupErrors(S, 'U_INTERCESSOR_SQUAD_A', { 0: { x: 22.0 * PX, y: 33.0 * PX } }).length > 0, 'a model-indexed position map');
  assert.equal(SMA.embarkBlockReason(S, 'U_DROP_POD_A'), '', 'the pod still holds its unit');
  place('U_INTERCESSOR_SQUAD_A', 22, 44);
  u('U_DROP_POD_A').transport_data.embarked_units = [];
  assert.notEqual(SMA.embarkBlockReason(S, 'U_DROP_POD_A'), '', 'set up and emptied — no embarking');
  phaseTransition(P_MOV, P_SHOOT);
  assert.ok(disembarkSelectMode(E(), 'U_INTERCESSOR_SQUAD_A').mode !== 'assault' && SMA.disembarkSetupErrors(S, 'U_INTERCESSOR_SQUAD_A', near).length === 0, 'the grant / 8" stamp expire');
});

// ---------------------------------------------------------------------------
// 12. Teleport Homer
// ---------------------------------------------------------------------------
test('12. Teleport Homer', () => {
  fresh(P_CMD, 1, 1);
  reserve('U_TERMINATOR_ASSAULT_SQUAD_A');
  place('U_INTERCESSOR_SQUAD_A', 20, 40);
  place('U_BOYZ_B', 20, 10);
  const spots = secondaryIds(offer(1, 'phase_start', { phase: 'command' }, 'teleport_homer'), 'U_TERMINATOR_ASSAULT_SQUAD_A');
  assert.ok(spots.includes('unit_U_INTERCESSOR_SQUAD_A'), JSON.stringify(spots));
  const r = use(1, 'teleport_homer', 'U_TERMINATOR_ASSAULT_SQUAD_A', 'phase_start', { phase: 'command' }, 'unit_U_INTERCESSOR_SQUAD_A');
  assert.ok(r.success && SMA.homerPositionPx(S, 'U_TERMINATOR_ASSAULT_SQUAD_A') !== null, JSON.stringify(r));
  assert.deepEqual(offer(1, 'phase_start', { phase: 'command' }, 'teleport_homer'), {}, 'once per battle');
  S.meta.battle_round = 2;
  phase(P_MOV, 2);
  assert.equal(CTX.codex.sum('sm_ability_a_cp_discount', E(), 1, 'rapid_ingress', 'U_TERMINATOR_ASSAULT_SQUAD_A'), 1, 'Rapid Ingress -1 CP');
  assert.equal(SMA.stratagemCpDiscount(S, 1, 'rapid_ingress', 'U_INCEPTOR_SQUAD_A'), 0, 'no discount for another unit');
  applyDiffs(S, CTX.codex.each('sm_ability_a_record_cp_discount', E(), 1, 'U_TERMINATOR_ASSAULT_SQUAD_A'));
  const p = SMA.homerPositionPx(S, 'U_TERMINATOR_ASSAULT_SQUAD_A')!;
  const farPos: Obj[] = [];
  const nearPos: Obj[] = [];
  for (let i = 0; i < u('U_TERMINATOR_ASSAULT_SQUAD_A').models.length; i++) {
    farPos.push({ x: 5.0 * PX + i * 70.0, y: 55.0 * PX });
    nearPos.push({ x: p.x + i * 70.0, y: p.y + 60.0 });
  }
  assert.ok(SMA.homerSetupErrors(S, 'U_TERMINATOR_ASSAULT_SQUAD_A', farPos).length > 0, 'far set-up refused');
  assert.deepEqual(SMA.homerSetupErrors(S, 'U_TERMINATOR_ASSAULT_SQUAD_A', nearPos), [], 'within 3" fine');
  applyDiffs(S, SMA.onReinforcementSetUp(E(), 'U_TERMINATOR_ASSAULT_SQUAD_A'));
  assert.equal(SMA.homerPositionPx(S, 'U_TERMINATOR_ASSAULT_SQUAD_A'), null, 'the token is removed after that set-up');
  fresh(P_MOV, 2, 2);
  reserve('U_TERMINATOR_ASSAULT_SQUAD_A');
  flags('U_TERMINATOR_ASSAULT_SQUAD_A')[SMA.F_HOMER] = { x: 20.0 * PX, y: 30.0 * PX, player: 1 };
  place('U_BOYZ_B', 20, 30.6);
  assert.ok(!SMA.homerUsable(S, 'U_TERMINATOR_ASSAULT_SQUAD_A'), 'an enemy next to the token makes it unusable');
  assert.ok(SMA.checkHomersAfterMove(E(), S, 'U_BOYZ_B').length > 0, 'an enemy ending a move within 1" removes it');
});

// ---------------------------------------------------------------------------
// 13. Catechism of Fire / 14. Hailstrike, Driven from Cover
// ---------------------------------------------------------------------------
test('13. Catechism of Fire', () => {
  fresh(P_SHOOT, 1);
  place('U_OUTRIDER_SQUAD_A', 10, 40);
  place('U_CHAPLAIN_ON_BIKE_A', 10, 43);
  attach('U_CHAPLAIN_ON_BIKE_A', 'U_OUTRIDER_SQUAD_A');
  place('U_BOYZ_B', 10, 25);
  place('U_TANKBUSTAS_A', 30, 25);
  const opts = secondaryIds(offer(1, 'unit_selected_to_shoot', { unit_id: 'U_OUTRIDER_SQUAD_A', planned_target_unit_ids: ['U_TANKBUSTAS_A'] }, 'catechism_of_fire'), 'U_OUTRIDER_SQUAD_A');
  assert.ok(opts.length > 0 && opts[0] === 'U_TANKBUSTAS_A', JSON.stringify(opts));
  assert.deepEqual(offer(1, 'unit_selected_to_shoot', { unit_id: 'U_INTERCESSOR_SQUAD_A' }, 'catechism_of_fire'), {}, 'not at another unit\'s selection');
  assert.ok(use(1, 'catechism_of_fire', 'U_OUTRIDER_SQUAD_A', 'unit_selected_to_shoot', { unit_id: 'U_OUTRIDER_SQUAD_A' }, 'U_BOYZ_B').success, 'used');
  assert.ok(mods('U_OUTRIDER_SQUAD_A', 'U_BOYZ_B', false).devastating && mods('U_CHAPLAIN_ON_BIKE_A', 'U_BOYZ_B', false).devastating, '[DEVASTATING WOUNDS] (whole unit)');
  assert.ok(!mods('U_OUTRIDER_SQUAD_A', 'U_TANKBUSTAS_A', false).devastating && !mods('U_OUTRIDER_SQUAD_A', 'U_BOYZ_B', true).devastating, 'not vs another unit / melee');
  phaseTransition(P_SHOOT, P_CHG);
  assert.ok(!mods('U_OUTRIDER_SQUAD_A', 'U_BOYZ_B', false).devastating, 'until the end of the phase');
});

test('14. Hailstrike / Driven from Cover', () => {
  fresh(P_SHOOT, 1);
  place('U_INFERNUS_SQUAD_A', 10, 40);
  place('U_STORM_SPEEDER_HAILSTRIKE_A', 30, 40);
  place('U_INTERCESSOR_SQUAD_A', 20, 45);
  place('U_BOYZ_B', 10, 33);
  place('U_GRETCHIN_C', 30, 30);
  assert.ok(secondaryIds(offer(1, 'unit_has_shot', { unit_id: 'U_INFERNUS_SQUAD_A', hit_unit_ids: ['U_BOYZ_B'] }, 'driven_from_cover'), 'U_INFERNUS_SQUAD_A').includes('U_BOYZ_B'), 'Driven from Cover offered');
  assert.deepEqual(offer(1, 'unit_has_shot', { unit_id: 'U_INFERNUS_SQUAD_A', hit_unit_ids: [] }, 'driven_from_cover'), {}, 'nothing hit — no card');
  assert.ok(use(1, 'driven_from_cover', 'U_INFERNUS_SQUAD_A', 'unit_has_shot', { unit_id: 'U_INFERNUS_SQUAD_A', hit_unit_ids: ['U_BOYZ_B'] }, 'U_BOYZ_B').success, 'used');
  assert.ok(mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', false).ignores_cover, 'friendly AA ranged vs the Boyz [IGNORES COVER]');
  assert.ok(!mods('U_GRETCHIN_C', 'U_BOYZ_B', false).ignores_cover && !mods('U_INTERCESSOR_SQUAD_A', 'U_GRETCHIN_C', false).ignores_cover, 'not the enemy / other targets');
  assert.equal(secondaryIds(offer(1, 'unit_has_shot', { unit_id: 'U_STORM_SPEEDER_HAILSTRIKE_A', hit_unit_ids: ['U_GRETCHIN_C', 'U_BOYZ_B'] }, 'hailstrike'), 'U_STORM_SPEEDER_HAILSTRIKE_A').length, 2, 'Hailstrike with every unit hit');
  use(1, 'hailstrike', 'U_STORM_SPEEDER_HAILSTRIKE_A', 'unit_has_shot', { unit_id: 'U_STORM_SPEEDER_HAILSTRIKE_A', hit_unit_ids: ['U_GRETCHIN_C'] }, 'U_GRETCHIN_C');
  assert.ok(mods('U_INTERCESSOR_SQUAD_A', 'U_GRETCHIN_C', false).ignores_cover, 'Hailstrike vs the Gretchin');
  assert.deepEqual(offer(1, 'unit_has_shot', { unit_id: 'U_STORM_SPEEDER_HAILSTRIKE_A', hit_unit_ids: ['U_BOYZ_B'] }, 'hailstrike'), {}, 'once per phase');
  phaseTransition(P_SHOOT, P_CHG);
  assert.ok(!mods('U_INTERCESSOR_SQUAD_A', 'U_GRETCHIN_C', false).ignores_cover && !mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', false).ignores_cover, 'expire at the end of the phase');
});

// ---------------------------------------------------------------------------
// 15. Meteoric Descent / Parabolic Jetleap
// ---------------------------------------------------------------------------
test('15. Meteoric Descent / Parabolic Jetleap', () => {
  fresh(P_SHOOT, 1);
  place('U_INCEPTOR_SQUAD_A', 10, 40);
  place('U_BOYZ_B', 10, 30);
  assert.ok(!mods('U_INCEPTOR_SQUAD_A', 'U_BOYZ_B', false).hit_plus, 'no ingress — none');
  flags('U_INCEPTOR_SQUAD_A').arrived_from_reserves = true;
  const m = mods('U_INCEPTOR_SQUAD_A', 'U_BOYZ_B', false);
  assert.ok(m.hit_plus && names(m).includes('Meteoric Descent'), 'ingress — ranged +1 to hit');
  assert.ok(!mods('U_INCEPTOR_SQUAD_A', 'U_BOYZ_B', true).hit_plus, 'not melee');
  const iw = weapon('U_INCEPTOR_SQUAD_A', 'assault bolters', false);
  const seed = seedWhere(18, (r) => count(r, 2) >= 3);
  const withM = shoot('U_INCEPTOR_SQUAD_A', iw, 'U_BOYZ_B', seed);
  delete flags('U_INCEPTOR_SQUAD_A').arrived_from_reserves;
  const without = shoot('U_INCEPTOR_SQUAD_A', iw, 'U_BOYZ_B', seed);
  assert.ok(withM.hits > without.hits, `Meteoric Descent A/B (seed ${seed}): ${withM.hits} vs ${without.hits}`);
  fresh(P_FIGHT, 2);
  place('U_INCEPTOR_SQUAD_A', 10, 40);
  place('U_BOYZ_B', 10, 30);
  assert.ok(offerUnits(offer(1, 'fight_phase_end', { phase: 'fight' }, 'parabolic_jetleap')).includes('U_INCEPTOR_SQUAD_A'), 'Jetleap at the end of the opponent\'s Fight phase');
  phase(P_FIGHT, 1);
  assert.deepEqual(offer(1, 'fight_phase_end', { phase: 'fight' }, 'parabolic_jetleap'), {}, 'not in your own');
  phase(P_FIGHT, 2);
  place('U_BOYZ_B', 10, 39.0);
  assert.ok(isEngaged(S, 'U_INCEPTOR_SQUAD_A') && Object.keys(offer(1, 'fight_phase_end', { phase: 'fight' }, 'parabolic_jetleap')).length === 0, 'not while engaged');
  place('U_BOYZ_B', 10, 30);
  const r = use(1, 'parabolic_jetleap', 'U_INCEPTOR_SQUAD_A', 'fight_phase_end', { phase: 'fight' });
  assert.ok(r.success && u('U_INCEPTOR_SQUAD_A').status === 7 && u('U_INCEPTOR_SQUAD_A').reserve_type === 'strategic_reserves' && u('U_INCEPTOR_SQUAD_A').models[0].position === null, JSON.stringify(r));
});

// ---------------------------------------------------------------------------
// 16. Master of the Forge / Blessings / Lone Operative
// ---------------------------------------------------------------------------
test('16. Master of the Forge / Blessings of the Omnissiah / conditional Lone Operative', () => {
  fresh(P_MOV, 1);
  place('U_TECHMARINE_A', 10, 40);
  place('U_REDEMPTOR_DREADNOUGHT_A', 12.5, 40);
  place('U_IRON_FATHER_FEIRROS_A', 30, 40);
  place('U_BOYZ_B', 10, 25);
  u('U_REDEMPTOR_DREADNOUGHT_A').models[0].current_wounds = Number(u('U_REDEMPTOR_DREADNOUGHT_A').models[0].wounds) - 4;
  assert.ok(SMA.conditionalLoneOperative(S, u('U_TECHMARINE_A')), 'Techmarine near a VEHICLE: Lone Operative');
  assert.ok(!SMA.conditionalLoneOperative(S, u('U_IRON_FATHER_FEIRROS_A')), 'Iron Father alone: none');
  assert.ok(secondaryIds(offer(1, 'unit_selected_to_move', { unit_id: 'U_TECHMARINE_A' }, 'blessings_of_the_omnissiah'), 'U_TECHMARINE_A').includes('U_REDEMPTOR_DREADNOUGHT_A'), 'Blessings offered');
  assert.deepEqual(offer(1, 'unit_selected_to_move', { unit_id: 'U_BOYZ_B' }, 'blessings_of_the_omnissiah'), {}, 'not for another unit\'s move');
  const before = woundsLeft('U_REDEMPTOR_DREADNOUGHT_A');
  const r = use(1, 'blessings_of_the_omnissiah', 'U_TECHMARINE_A', 'unit_selected_to_move', { unit_id: 'U_TECHMARINE_A' }, 'U_REDEMPTOR_DREADNOUGHT_A');
  const healed = woundsLeft('U_REDEMPTOR_DREADNOUGHT_A') - before;
  assert.ok(r.success && healed >= 1 && healed <= 3, `healed ${healed}`);
  const mb = mods('U_REDEMPTOR_DREADNOUGHT_A', 'U_BOYZ_B', false);
  assert.ok(mb.ignore_hit_penalties && mb.ignore_wound_penalties, 'ignores hit and wound modifiers');
  assert.deepEqual(offer(1, 'unit_ended_normal_move', { unit_id: 'U_TECHMARINE_A' }, 'blessings_of_the_omnissiah'), {}, 'once per phase');
  place('U_GLADIATOR_LANCER_A', 32.5, 40);
  u('U_GLADIATOR_LANCER_A').models[0].current_wounds = Number(u('U_GLADIATOR_LANCER_A').models[0].wounds) - 5;
  assert.ok(SMA.conditionalLoneOperative(S, u('U_IRON_FATHER_FEIRROS_A')), 'Iron Father near a VEHICLE: Lone Operative');
  const b2 = woundsLeft('U_GLADIATOR_LANCER_A');
  const r2 = use(1, 'master_of_the_forge', 'U_IRON_FATHER_FEIRROS_A', 'unit_ended_normal_move', { unit_id: 'U_IRON_FATHER_FEIRROS_A' }, 'U_GLADIATOR_LANCER_A');
  assert.ok(r2.success && woundsLeft('U_GLADIATOR_LANCER_A') - b2 === 3, 'Master of the Forge heals 3');
  assert.ok(mods('U_GLADIATOR_LANCER_A', 'U_BOYZ_B', false).ignore_hit_penalties, 'ignores BS / hit / wound modifiers');
  assert.ok(Object.keys(offer(1, 'unit_ended_normal_move', { unit_id: 'U_IRON_FATHER_FEIRROS_A' }, 'master_of_the_forge')).length === 0, 'the same vehicle cannot be blessed twice in a phase');
  phaseTransition(P_MOV, P_SHOOT);
  assert.ok(mods('U_REDEMPTOR_DREADNOUGHT_A', 'U_BOYZ_B', false).ignore_hit_penalties, 'still active in your Shooting phase');
  phase(P_FIGHT, 2);
  phaseTransition(P_FIGHT, P_MOV);
  assert.ok(mods('U_REDEMPTOR_DREADNOUGHT_A', 'U_BOYZ_B', false).ignore_hit_penalties, 'still active in the opponent\'s Movement phase');
  S.meta.battle_round = 3;
  phase(P_CMD, 1);
  phaseTransition(P_CMD, P_MOV);
  assert.ok(!mods('U_REDEMPTOR_DREADNOUGHT_A', 'U_BOYZ_B', false).ignore_hit_penalties, 'expires at the start of your next Movement phase');
});

// ---------------------------------------------------------------------------
// 17. Omni-scramblers / Helix Gauntlet
// ---------------------------------------------------------------------------
test('17. Omni-scramblers / Helix Gauntlet', () => {
  fresh(P_SHOOT, 1);
  place('U_INFILTRATOR_SQUAD_A', 10, 40);
  place('U_BOYZ_B', 10, 25);
  place('U_GRETCHIN_C', 35, 2);
  const opts = secondaryIds(offer(1, 'phase_start', { phase: 'shooting' }, 'omni_scramblers'), 'U_INFILTRATOR_SQUAD_A');
  assert.ok(opts.includes('U_BOYZ_B') && !opts.includes('U_GRETCHIN_C'), JSON.stringify(opts));
  const base = SMA.detectionRangeBonus(S, u('U_BOYZ_B'));
  use(1, 'omni_scramblers', 'U_INFILTRATOR_SQUAD_A', 'phase_start', { phase: 'shooting' }, 'U_BOYZ_B');
  assert.equal(SMA.detectionRangeBonus(S, u('U_BOYZ_B')), base + 3.0, 'detected (+3" detection range)');
  assert.deepEqual(offer(1, 'phase_start', { phase: 'shooting' }, 'omni_scramblers'), {}, 'once per phase');
  phaseTransition(P_SHOOT, P_CHG);
  assert.equal(SMA.detectionRangeBonus(S, u('U_BOYZ_B')), 0.0, 'until the end of the phase');
  assert.ok(SMA.omniScramblersDenialRetired(S, u('U_INFILTRATOR_SQUAD_A')), 'the 10e 12" denial is retired for the SM army');
  fresh(P_CMD, 1);
  place('U_INFILTRATOR_SQUAD_A', 10, 40);
  assert.deepEqual(offer(1, 'command_phase_main', {}, 'helix_gauntlet'), {}, 'not on the unit that did not take it');
  withAbility('U_INFILTRATOR_SQUAD_A', 'Helix Gauntlet', 'In your Command phase, this unit heals D3 wounds.');
  assert.deepEqual(offer(1, 'command_phase_main', {}, 'helix_gauntlet'), {}, 'not at full wounds');
  const im = u('U_INFILTRATOR_SQUAD_A').models;
  im[1].alive = false;
  im[1].current_wounds = 0;
  im[1].position = { x: 12.0 * PX, y: 40.0 * PX };
  im[0].current_wounds = 1;
  assert.ok(offerUnits(offer(1, 'command_phase_main', {}, 'helix_gauntlet')).includes('U_INFILTRATOR_SQUAD_A'), 'offered when damaged');
  const r = use(1, 'helix_gauntlet', 'U_INFILTRATOR_SQUAD_A', 'command_phase_main', {});
  assert.ok(r.success && Number(u('U_INFILTRATOR_SQUAD_A').models[0].current_wounds) === 2, 'heals D3 (a wounded model first)');
  assert.deepEqual(offer(1, 'command_phase_main', {}, 'helix_gauntlet'), {}, 'once per phase');
});

// ---------------------------------------------------------------------------
// 18. Roboute Guilliman
// ---------------------------------------------------------------------------
test('18. Roboute Guilliman: Codex Adept, Primarch of the XIII, Author of the Codex, Leader of Astartes', () => {
  fresh(P_CMD, 1);
  place('U_ROBOUTE_GUILLIMAN_A', 20, 40);
  place('U_INTERCESSOR_SQUAD_A', 20, 44);
  place('U_HELLBLASTER_SQUAD_A', 38, 55);
  place('U_BOYZ_B', 20, 25);
  phaseTransition(P_CMD, P_MOV);
  assert.ok(['assault', 'devastator', 'tactical'].every((d) => doctrineActiveId(S, 'U_ROBOUTE_GUILLIMAN_A', d)), 'Codex Adept: all three doctrines');
  assert.ok(!doctrineActiveId(S, 'U_INTERCESSOR_SQUAD_A', 'assault'), 'only Guilliman');
  const m = mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', false);
  assert.ok(m.hit_reroll === 'ones' && m.wound_reroll === 'ones', JSON.stringify(m));
  assert.equal(mods('U_ROBOUTE_GUILLIMAN_A', 'U_BOYZ_B', true).hit_reroll, 'ones', "Guilliman's own attacks");
  assert.equal(mods('U_HELLBLASTER_SQUAD_A', 'U_BOYZ_B', false).hit_reroll, '', 'not beyond 6"');
  assert.equal(mods('U_BOYZ_B', 'U_INTERCESSOR_SQUAD_A', true).hit_reroll, '', 'not the enemy');
  place('U_INTERCESSOR_SQUAD_A', 20, 42);
  assert.ok(SMA.conditionalLoneOperative(S, u('U_ROBOUTE_GUILLIMAN_A')), 'Leader of Astartes: next to the Intercessors');
  place('U_INTERCESSOR_SQUAD_A', 30, 50);
  assert.ok(!SMA.conditionalLoneOperative(S, u('U_ROBOUTE_GUILLIMAN_A')), 'alone — none');
  place('U_INTERCESSOR_SQUAD_A', 20, 46);
  const opts = secondaryIds(offer(1, 'phase_start', { phase: 'movement' }, 'author_of_the_codex'), 'U_ROBOUTE_GUILLIMAN_A');
  assert.ok(opts.includes('U_INTERCESSOR_SQUAD_A') && !opts.includes('U_HELLBLASTER_SQUAD_A'), JSON.stringify(opts));
  assert.ok(use(1, 'author_of_the_codex', 'U_ROBOUTE_GUILLIMAN_A', 'phase_start', { phase: 'movement' }, 'U_INTERCESSOR_SQUAD_A', 'assault').success, 'used (assault)');
  S.factions['1'].sw11e_doctrine = 'tactical';
  assert.ok(doctrineActiveId(S, 'U_INTERCESSOR_SQUAD_A', 'assault') && doctrineActiveId(S, 'U_INTERCESSOR_SQUAD_A', 'tactical'), 'in addition to the army doctrine');
  assert.deepEqual(offer(1, 'phase_start', { phase: 'movement' }, 'author_of_the_codex'), {}, 'once per phase');
  phaseTransition(P_MOV, P_SHOOT);
  assert.ok(doctrineActiveId(S, 'U_INTERCESSOR_SQUAD_A', 'assault'), 'still active later in the turn');
  S.meta.active_player = 1;
  phaseTransition(P_FIGHT, P_CMD);
  assert.ok(!(flags('U_INTERCESSOR_SQUAD_A').sw11e_doctrine_extra ?? []).includes('assault') && doctrineActiveId(S, 'U_ROBOUTE_GUILLIMAN_A', 'assault'), 'expires at your next Command phase (Codex Adept stays)');
});

// ---------------------------------------------------------------------------
// 19. Thunderhawk Cluster Bombs / 20. Forward Assault Warsuit
// ---------------------------------------------------------------------------
test('19. Thunderhawk Cluster Bombs', () => {
  fresh(P_MOV, 1);
  place('U_THUNDERHAWK_GUNSHIP_A', 20, 20);
  place('U_BOYZ_B', 18, 30);
  place('U_GRETCHIN_C', 38, 30);
  const from = { m1: { x: 20.0 * PX, y: 45.0 * PX } };
  const over = SMA.movedOverEnemies(S, 'U_THUNDERHAWK_GUNSHIP_A', from);
  assert.ok(over.includes('U_BOYZ_B') && !over.includes('U_GRETCHIN_C'), JSON.stringify(over));
  assert.ok(secondaryIds(offer(1, 'unit_ended_normal_move', { unit_id: 'U_THUNDERHAWK_GUNSHIP_A', sm11e_from_positions: from }, 'thunderhawk_cluster_bombs'), 'U_THUNDERHAWK_GUNSHIP_A').includes('U_BOYZ_B'), 'offered after a normal move');
  assert.ok(Object.keys(offer(1, 'unit_ended_advance_move', { unit_id: 'U_THUNDERHAWK_GUNSHIP_A', sm11e_from_positions: from }, 'thunderhawk_cluster_bombs')).length > 0, 'after an advance move too');
  assert.deepEqual(offer(1, 'unit_ended_normal_move', { unit_id: 'U_THUNDERHAWK_GUNSHIP_A' }, 'thunderhawk_cluster_bombs'), {}, 'no path — no card');
  const before = alive('U_BOYZ_B');
  setTestSeed(seedWhere(6, (r) => count(r, 1) + count(r, 2) <= 1));
  const r = use(1, 'thunderhawk_cluster_bombs', 'U_THUNDERHAWK_GUNSHIP_A', 'unit_ended_normal_move', { unit_id: 'U_THUNDERHAWK_GUNSHIP_A', sm11e_from_positions: from }, 'U_BOYZ_B');
  assert.ok(r.success && alive('U_BOYZ_B') < before, `${before} -> ${alive('U_BOYZ_B')}`);
  assert.deepEqual(offer(1, 'unit_ended_advance_move', { unit_id: 'U_THUNDERHAWK_GUNSHIP_A', sm11e_from_positions: from }, 'thunderhawk_cluster_bombs'), {}, 'once per phase');
});

test('20. Forward Assault Warsuit', () => {
  fresh(P_CMD, 1, 1);
  place('U_INVICTOR_TACTICAL_WARSUIT_A', 10, 40);
  place('U_BOYZ_B', 10, 25);
  place('U_WARBOSS_A', 20, 25);
  assert.ok(offerUnits(offer(1, 'phase_start', { phase: 'command' }, 'forward_assault_warsuit')).includes('U_INVICTOR_TACTICAL_WARSUIT_A'), 'offered in round 1');
  use(1, 'forward_assault_warsuit', 'U_INVICTOR_TACTICAL_WARSUIT_A', 'phase_start', { phase: 'command' }, 'U_BOYZ_B');
  assert.equal(mods('U_INVICTOR_TACTICAL_WARSUIT_A', 'U_BOYZ_B', false).wound_reroll, 'ones', 'vs the mark: re-roll wound 1s');
  assert.equal(mods('U_INVICTOR_TACTICAL_WARSUIT_A', 'U_WARBOSS_A', true).wound_reroll, '', 'not vs another unit');
  assert.deepEqual(offer(1, 'phase_start', { phase: 'movement' }, 'forward_assault_warsuit'), {}, 'no new mark while it lives');
  for (const mm of u('U_BOYZ_B').models) mm.alive = false;
  S.meta.battle_round = 3;
  assert.ok(Object.keys(offer(1, 'phase_start', { phase: 'movement' }, 'forward_assault_warsuit')).length > 0, 'a new mark when destroyed');
});

// ---------------------------------------------------------------------------
// 21. gating / 22. AI
// ---------------------------------------------------------------------------
test('21. gating: non-SM army, chapter army, other datasheets', () => {
  fresh(P_SHOOT, 1);
  place('U_BALLISTUS_DREADNOUGHT_A', 10, 50);
  place('U_BOYZ_B', 10, 40);
  S.factions['1'].name = 'Orks';
  assert.equal(mods('U_BALLISTUS_DREADNOUGHT_A', 'U_BOYZ_B', false).sustained, 0, 'not a Space Marine army: no Ballistus Strike');
  assert.deepEqual(SMA.windowOffers(E(), 1, 'phase_start', { phase: 'shooting', window_id: 'phase_start' }), [], 'no ability cards');
  S.factions['1'].name = 'Ultramarines';
  assert.equal(mods('U_BALLISTUS_DREADNOUGHT_A', 'U_BOYZ_B', false).sustained, 1, 'a chapter army has them');
  S.factions['1'].name = 'Space Marines';
  place('U_REDEMPTOR_DREADNOUGHT_A', 30, 50);
  assert.ok(!SMA.isM4aUnit(S, u('U_REDEMPTOR_DREADNOUGHT_A')) && SMA.isM4aUnit(S, u('U_BALLISTUS_DREADNOUGHT_A')), 'an M4b/M4c datasheet does not get M4a rules');
});

test('22. AI scores (synchronous)', () => {
  fresh(P_SHOOT, 1);
  place('U_INFERNUS_SQUAD_A', 10, 40);
  place('U_BOYZ_B', 10, 33);
  assert.ok(SMA.aiScore(E(), 1, sid('driven_from_cover'), 'U_INFERNUS_SQUAD_A', 'unit_has_shot', {}) >= 1.0, 'Driven from Cover above the threshold');
  fresh(P_CMD, 1);
  place('U_INTERCESSOR_SQUAD_A', 10, 40);
  place('U_CAPTAIN_A', 10, 42);
  attach('U_CAPTAIN_A', 'U_INTERCESSOR_SQUAD_A');
  place('U_BOYZ_B', 10, 25);
  const o = offer(1, 'command_phase_main', { phase: 'command' }, 'strategic_acumen');
  assert.ok(['assault', 'devastator', 'tactical'].includes(o.targets[0].ai_variant), 'Strategic Acumen carries an AI doctrine variant');
  assert.ok(SMA.aiScore(E(), 1, sid('strategic_acumen'), 'U_INTERCESSOR_SQUAD_A', 'command_phase_main', {}) >= 1.0, 'Strategic Acumen above the threshold');
  for (const slug of ['teleport_homer', 'evade_and_survive', 'parabolic_jetleap']) assert.ok(SMA.aiScore(E(), 1, sid(slug), 'U_INTERCESSOR_SQUAD_A', '', {}) < 1.0, `AI declines ${slug}`);
  assert.equal(SMA.aiScore(E(), 1, sid('nope'), '', '', {}), 0.0, 'never scores an unknown card');
});
