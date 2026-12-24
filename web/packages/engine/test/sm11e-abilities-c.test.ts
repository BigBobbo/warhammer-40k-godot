// Port of 40k/tests/test_sm11e_abilities_c.gd (WP-M4c: SMAbilitiesC.gd, the
// generic DATASHEET + WARGEAR abilities of the 29 M4c datasheets), against
// the same board: the tests/saves/cus11e_c5_active shell with its units
// replaced by P1 = armies/sm11e_codex_test.json and P2 =
// armies/ork11e_codex_test.json (both through the TS ArmyListManager port),
// every unit off the table until a section places it.
//
// Each Godot check is ported through the engine's port of the Godot entry
// point the GDScript test called (RulesEngine.ork11e_ab_mods ->
// attack/faction.ork11eAbMods, EffectPrimitives -> effects/query, get_unit_fnp
// -> damage/fnp, MissionManager.model_oc -> missions/oc, StratagemManager
// use / preview -> stratagems/, resolve_shoot / resolve_melee_attacks ->
// attack/, …) or, where the Godot caller is phase / UI / AI code that is not
// ported, through the codex hook that caller uses (noted per check).
//
// Through the ported phases: CommandPhase._get_effective_leadership (Vulkan,
// ctx.services.CommandPhase), ChargePhase._can_unit_charge (Purgation Run
// lock), ChargeMove11e._targets_within (Combat Embarkation),
// MovementPhase._o6_moves_through_models (Grapnel Launchers).
// NOT PORTED (owner, reason):
//   section 1 (per-model weapons): the data layer's loadout resolver /
//     listbuild sm-abilities-c (no SMAbilitiesC.gd logic involved).
//   section 0 "ABILITY_EFFECTS row … implemented" (UnitAbilityManager table, 2.8).
//   ShootingPhase._ork11e_post_shot_ctx (2.13), FormationsPhase
//     SM11E_FORMATION_GRANT validate/process + AI confirm (2.9 phase code: the
//     formation_* hooks are asserted), FactionAbilityManager
//     redeploy (2.8: the redeploy_entry hook is asserted),
//     AIDecisionMaker.decide_window_stratagem (Phase 4: the offers' ai_variant /
//     ai_score are asserted), TerrainManager.detection_range_inches_for (the
//     detection_range_bonus hook is asserted), edition 10 gating (11e only).
//   section 25 Aquilon A/B (30 seeds): the ranged resolver spends
//     cus11e_prime_target through CustodesCodex11e.auto_single_reroll_* hooks
//     (3.3 Custodes stratagems, session Z4): add it back once they are merged.
//   StratagemManager.use_stratagem: Godot's SMAbilitiesC.use applied its diffs
//     itself; the TS stratagems/use.ts codex branch returns them unapplied, so
//     these tests apply `r.diffs` after use.

import { commandPhaseService } from '../src/phases/command/services.ts';
import { canUnitCharge } from '../src/phases/charge/queries.ts';
import { o6MovesThroughModels } from '../src/phases/movement/geometry.ts';
import { chargeTargetsWithin } from '../src/rules/movetypes/charge-move.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAttackEnv } from '../src/attack/env.ts';
import { ork11eAbMods, ork11eAbWoundPenalty, ork11eAbWoundPenaltyName, hasStealthAbilityEnv } from '../src/attack/faction.ts';
import { resolveMeleeAttacks } from '../src/attack/melee.ts';
import { resolveShoot } from '../src/attack/ranged.ts';
import * as SWC from '../src/codex/astartes/common.ts';
import * as C from '../src/codex/space_marines/abilities-c.ts';
import { CodexHooks, HOOK_SPECS } from '../src/codex/hooks.ts';
import { applyStateChanges, scratchState } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { getUnitFnp } from '../src/damage/fnp.ts';
import { REPO_ROOT, GENERATED_DIR } from '../src/data/build.ts';
import { loadArmyListDetailed } from '../src/data/army/index.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import { hasEffectAdvanceAndCharge, hasEffectAdvanceAndShoot, hasEffectMinusOneWoundDefense, hasEffectRerollCharge } from '../src/effects/query.ts';
import type { EngineContext } from '../src/engine/context.ts';
import { checkAllObjectives } from '../src/missions/control.ts';
import { modelOc } from '../src/missions/oc.ts';
import { clearStickyObjectivesForPlayer, isObjectiveSecured } from '../src/missions/secured.ts';
import { eligibleBodyguardsForCharacter, scoutDistance, unitHasDeepStrike, unitHasScout } from '../src/phases/setup/queries.ts';
import { nodeLoadoutContext } from '../src/replay/godot-ui-effects.ts';
import { attachmentRole } from '../src/rules/attachments.ts';
import { eligibleToCharge } from '../src/rules/charge.ts';
import { isFightsFirst } from '../src/rules/fight-sequencer.ts';
import { engagementDeps } from '../src/rules/targeting-deps.ts';
import { createTargetingMemo } from '../src/rules/visibility.ts';
import { GodotRng, SeedSource } from '../src/rng/index.ts';
import { getAllWindowOffers } from '../src/stratagems/offers.ts';
import { loadAllFactionStratagemsDiffs } from '../src/stratagems/registry.ts';
import { useStratagem } from '../src/stratagems/use.ts';
import { previewCpCost } from '../src/stratagems/validate.ts';
import { getUnitMeleeWeapons, getUnitWeapons, getWeaponProfile } from '../src/weapons/catalog.ts';
import { loadFixture, smCtx } from './support/sm11e.ts';
import type { Obj } from './support/sm11e.ts';

const FIXTURE = 'cus11e_c5_active';
const PX = 40.0;
const P_FORM = 0;
const P_CMD = 6;
const P_MOV = 7;
const P_SHOOT = 8;
const P_CHG = 9;
const P_FIGHT = 10;

const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
const armyText = (name: string): string => readFileSync(join(REPO_ROOT, '40k/armies', `${name}.json`), 'utf8');
const SM_ARMY: Obj = loadArmyListDetailed(armyText('sm11e_codex_test'), 1, { tables }, 'sm11e_codex_test').army;
const ORK_ARMY: Obj = loadArmyListDetailed(armyText('ork11e_codex_test'), 2, { tables }, 'ork11e_codex_test').army;
const BASE: Obj = loadFixture(FIXTURE);
const LOADOUT = nodeLoadoutContext();

let S: Obj = {};
let ctx: EngineContext = smCtx();
const env = () => ({ ctx, state: S });

/** RulesEngine.set_test_seed(seed): the codex dice (make_rng) come from that seed's stream. */
function setTestSeed(seed: number): void {
  ctx = smCtx({ seeds: new SeedSource({ testModeSeed: seed }) });
}

function resetUnit(u: Obj): void {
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

function fresh(phase = P_SHOOT, active = 1, round = 2): void {
  S = structuredClone(BASE);
  setTestSeed(424242);
  S.units = {};
  for (const [army, owner] of [[SM_ARMY, 1], [ORK_ARMY, 2]] as Array<[Obj, number]>) {
    for (const k of Object.keys(army.units ?? {})) {
      const u = structuredClone(army.units[k]);
      u.id = k;
      u.owner = owner;
      resetUnit(u);
      S.units[k] = u;
    }
  }
  S.factions['1'] = structuredClone(SM_ARMY.faction ?? {});
  S.factions['2'] = structuredClone(ORK_ARMY.faction ?? {});
  delete S.factions['1'].sw11e_doctrine;
  applyStateChanges(S, loadAllFactionStratagemsDiffs(ctx, S));
  S.meta.phase = phase;
  S.meta.active_player = active;
  S.meta.battle_round = round;
  for (const p of ['1', '2']) {
    S.players[p].cp = 6;
    delete S.players[p][C.ARMY_USES];
  }
  if (S.stratagem_manager) S.stratagem_manager.usage_history = { '1': [], '2': [] };
}

const U = (uid: string): Obj => S.units[uid] ?? {};
const isDictLike = (v: unknown): boolean => v !== null && typeof v === 'object' && !Array.isArray(v);
function flags(uid: string): Obj {
  const u = U(uid);
  if (!u.flags) u.flags = {};
  return u.flags;
}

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

function attach(charId: string, bodyguardId: string): void {
  const ad = S.units[bodyguardId].attachment_data ?? { attached_characters: [] };
  const arr: string[] = ad.attached_characters ?? [];
  if (!arr.includes(charId)) arr.push(charId);
  S.units[bodyguardId].attachment_data = { attached_characters: arr };
  S.units[charId].attached_to = bodyguardId;
}

function detach(charId: string, bodyguardId: string): void {
  S.units[bodyguardId].attachment_data = { attached_characters: [] };
  delete S.units[charId].attached_to;
}

function phase(p: number, active = 1): void {
  S.meta.phase = p;
  S.meta.active_player = active;
}

const sid = (slug: string): string => C.sidOf(slug);

function offer(player: number, windowId: string, c: Obj, slug: string): Obj {
  const cc = structuredClone(c);
  cc.window_id = windowId;
  for (const o of C.windowOffers(env(), player, windowId, cc)) if (o.stratagem_id === sid(slug)) return o;
  return {};
}
const empty = (o: Obj): boolean => Object.keys(o).length === 0;
const offerUnits = (o: Obj): string[] => (o.targets ?? []).map((t: Obj) => String(t.unit_id ?? ''));
const target = (o: Obj, uid: string): Obj => (o.targets ?? []).find((t: Obj) => t.unit_id === uid) ?? {};
const secondaryIds = (o: Obj, uid: string): string[] => (target(o, uid).secondary?.options ?? []).map((x: Obj) => String(x.id ?? ''));

/** StratagemManager.use_stratagem: the module's use() diffs are applied by use_stratagem (self_applied, as Godot's module did). */
function use(player: number, slug: string, uid: string, windowId: string, c: Obj = {}, secondary = '', variant = ''): Obj {
  const cc = structuredClone(c);
  cc.window_id = windowId;
  if (secondary !== '') cc.secondary_id = secondary;
  if (variant !== '') cc.variant_id = variant;
  const before = JSON.stringify(S);
  const r = useStratagem(ctx, S, new Tx(S), player, sid(slug), uid, cc) as Obj;
  if (r.success) {
    assert.equal(r.self_applied, true, `${slug}: SMAbilitiesC.use applies its own diffs`);
    if ((r.diffs ?? []).length > 0) assert.notEqual(JSON.stringify(S), before, `${slug}: the state changed inside use_stratagem`);
  }
  return r;
}

/** RulesEngine.ork11e_ab_mods(actor, target, profile, melee, state). */
function mods(actor: string, tgt: string, melee: boolean, wname = '', kws: string[] = []): Obj {
  const prof = { name: wname, type: melee ? 'Melee' : 'Ranged', range: melee ? 0 : 24, keywords: kws };
  return ork11eAbMods(env(), U(actor), U(tgt), prof, melee, S);
}
const names = (m: Obj): string[] => (m.sources ?? []).map((x: Obj) => String(x.name ?? ''));

function alive(uid: string): number {
  return (U(uid).models ?? []).filter((m: Obj) => m.alive ?? true).length;
}
function woundsLeft(uid: string): number {
  let n = 0;
  for (const m of U(uid).models ?? []) if (m.alive ?? true) n += Math.trunc(Number(m.current_wounds ?? m.wounds ?? 1));
  return n;
}

function weapon(uid: string, namePart: string, melee: boolean): string {
  const ws: Obj = melee ? getUnitMeleeWeapons(uid, S, LOADOUT) : getUnitWeapons(uid, S, LOADOUT);
  for (const mid of Object.keys(ws)) {
    for (const wid of ws[mid]) {
      if (!melee && String(wid).endsWith('_melee')) continue;
      const prof = getWeaponProfile(String(wid), S, LOADOUT) as Obj;
      if (String(prof.name ?? '').toLowerCase().includes(namePart.toLowerCase())) return String(wid);
    }
  }
  return '';
}

function melee(uid: string, wid: string, tgt: string, seed: number): Obj {
  const act = { type: 'FIGHT', actor_unit_id: uid, payload: { assignments: [{ attacker: uid, target: tgt, weapon: wid }] } };
  setTestSeed(seed);
  const board = structuredClone(S);
  const res = resolveMeleeAttacks(createAttackEnv(ctx, board, LOADOUT), act, board, new GodotRng(BigInt(seed)));
  const out = { hits: 0, bonus: 0, attacks: 0, wounds: 0, res };
  for (const d of res.dice ?? []) {
    const c = String(d.context ?? '');
    if (c === 'hit_roll_melee') {
      out.hits += Math.trunc(Number(d.successes ?? 0));
      out.bonus += Math.trunc(Number(d.sustained_bonus_hits ?? 0));
      out.attacks += Math.trunc(Number(d.total_attacks ?? 0));
    } else if (c === 'wound_roll_melee') out.wounds += Math.trunc(Number(d.successes ?? 0));
  }
  return out;
}

function assign(board: Obj, uid: string, wid: string, tid: string): Obj {
  const modelIds: string[] = [];
  const w = getUnitWeapons(uid, board, LOADOUT);
  for (const mid of Object.keys(w)) if (w[mid].includes(wid)) modelIds.push(mid);
  return { weapon_id: wid, target_unit_id: tid, model_ids: modelIds };
}

function shoot(board: Obj, uid: string, wid: string, tid: string, seed: number): Obj {
  setTestSeed(seed);
  const res = resolveShoot(createAttackEnv(ctx, board, LOADOUT), { type: 'SHOOT', actor_unit_id: uid, payload: { assignments: [assign(board, uid, wid, tid)] } }, board, new GodotRng(BigInt(seed))) as Obj;
  const out = { hits: 0, wounds: 0, attacks: 0, res };
  for (const d of res.dice ?? []) {
    const c = String(d.context ?? '');
    if (c === 'to_hit' || c === 'hit_roll') {
      out.hits += Math.trunc(Number(d.successes ?? 0));
      out.attacks += Math.trunc(Number(d.total_attacks ?? (d.rolls_raw ?? []).length));
    } else if (c === 'to_wound') out.wounds += Math.trunc(Number(d.successes ?? 0));
  }
  return out;
}

function objPos(i = 0): { x: number; y: number } {
  const op = SWC.objectives(S)[i].position;
  return { x: Number(op.x) / PX, y: Number(op.y) / PX };
}

/** PhaseManager -> SMAbilitiesC.on_phase_transition (Godot wrote in place; the diffs applied). */
function transition(o: number, n: number): void {
  applyStateChanges(S, C.onPhaseTransition(env(), o, n));
}

const moveEnv = () => ({ ctx, state: S, eng: engagementDeps({ memo: createTargetingMemo(), env: env() }) });
const abilityName = (a: unknown): string => String(typeof a === 'object' && a !== null ? (a as Obj).name ?? '' : a);

// ---------------------------------------------------------------------------
test('0. names + core abilities', () => {
  fresh();
  const skip = ['combat doctrines', 'transhuman strategist', 'leader', 'deep strike', 'lone operative', 'stealth', 'support', 'fights first', 'transport', 'firing deck 2'];
  const known: Obj = {};
  for (const slug of Object.keys(C.ABILITIES)) known[C.ABILITIES[slug][0]] = slug;
  const unknown: string[] = [];
  const sheets: Obj = {};
  for (const uid of Object.keys(SM_ARMY.units)) {
    const u = SM_ARMY.units[uid];
    if (!C.isM4cSheet(u)) continue;
    sheets[C.sheetOf(u)] = true;
    for (const ab of u.meta?.abilities ?? []) {
      const n = C.fold(abilityName(ab));
      if (skip.includes(n) || n.startsWith('feel no pain') || n.startsWith('deadly demise') || n.startsWith('scouts') || n.startsWith('damaged')) continue;
      if (!Object.hasOwn(known, n) && !unknown.includes(n)) unknown.push(n);
    }
  }
  assert.equal(Object.keys(sheets).length, 29, 'all 29 M4c datasheets are in the test army');
  assert.deepEqual(unknown, [], 'every M4c datasheet/wargear ability has a module slug');
  assert.ok(unitHasDeepStrike(ctx, S, 'U_KAYVAAN_SHRIKE_A'), 'core: Kayvaan Shrike has Deep Strike');
  assert.ok(unitHasDeepStrike(ctx, S, 'U_LAND_SPEEDER_A'), 'core: Land Speeder has Deep Strike');
  assert.ok(unitHasDeepStrike(ctx, S, 'U_ASSAULT_INTERCESSORS_WITH_JUMP_PACKS_A'), 'core: Jump Pack Assault Intercessors have Deep Strike');
  assert.equal(getUnitFnp(U('U_VULKAN_HE_STAN_A'), env()), 6, "core: Vulkan He'stan Feel No Pain 6+");
  assert.ok(getUnitFnp(U('U_CAANOK_VAR_A'), env()) === 5 && getUnitFnp(U('U_CAPTAIN_TITUS_A'), env()) === 5, 'core: Caanok Var / Captain Titus Feel No Pain 5+');
  assert.equal(scoutDistance(ctx, S, 'U_REIVER_SQUAD_A'), 6.0, 'core: Reiver Squad Scouts 6"');
  assert.ok(hasStealthAbilityEnv(env(), U('U_AETHON_SHAAN_A')), 'core: Aethon Shaan has Stealth');
  for (const id of ['U_JUDICIAR_A', 'U_APOTHECARY_A', 'U_ANCIENT_A', 'U_KAIUS_KONORIUS_A']) assert.equal(attachmentRole(env(), U(id)), 'support', `core: ${id} attaches as Support`);
  assert.ok(eligibleBodyguardsForCharacter(ctx, S, 'U_CAPTAIN_ON_BIKE_A').includes('U_OUTRIDER_SQUAD_A'), 'core: Captain on Bike can lead an Outrider Squad');
  assert.ok(SWC.groupHasKeyword(S, 'U_RHINO_A', 'TRANSPORT'), 'core: the Rhino is a TRANSPORT');
});

// ---------------------------------------------------------------------------
test("2. Trophy Taker, For the Khan!, Full-throttle Assault, Executioner, Aggressive Reconnaissance, Press the Attack, Calgar's Champion, Into the Fray", () => {
  fresh(P_FIGHT);
  place('U_KOR_SARRO_KHAN_A', 10, 30);
  place('U_WARBOSS_A', 10, 31.3);
  place('U_BOYZ_B', 20, 31.3);
  const tt = mods('U_KOR_SARRO_KHAN_A', 'U_WARBOSS_A', true);
  assert.ok(tt.hit_reroll === 'ones' && tt.wound_reroll === 'ones' && names(tt).includes('Trophy Taker'), `Trophy Taker vs CHARACTER: ${JSON.stringify(tt)}`);
  const tt2 = mods('U_KOR_SARRO_KHAN_A', 'U_BOYZ_B', true);
  assert.ok(!names(tt2).includes('Trophy Taker'), 'Trophy Taker: not vs a non-CHARACTER unit');
  assert.ok(!tt2.wound_plus, 'For the Khan!: melee [LANCE] only after a charge move');
  flags('U_KOR_SARRO_KHAN_A').charged_this_turn = true;
  assert.ok(mods('U_KOR_SARRO_KHAN_A', 'U_BOYZ_B', true).wound_plus, 'For the Khan!: charged -> +1 to wound');
  assert.ok(!mods('U_KOR_SARRO_KHAN_A', 'U_BOYZ_B', false).wound_plus, 'For the Khan!: melee only');
  assert.ok(hasEffectAdvanceAndShoot(U('U_KOR_SARRO_KHAN_A'), env()), 'For the Khan!: ranged [ASSAULT]');
  assert.ok(!hasEffectAdvanceAndShoot(U('U_CAPTAIN_A'), env()), 'no [ASSAULT] for a Captain');
  place('U_OUTRIDER_SQUAD_A', 20, 30);
  assert.ok(!names(mods('U_OUTRIDER_SQUAD_A', 'U_BOYZ_B', true, 'Chainsword')).includes('Full-throttle Assault'), 'Full-throttle Assault: nothing without a charge');
  flags('U_OUTRIDER_SQUAD_A').charged_this_turn = true;
  const ft1 = mods('U_OUTRIDER_SQUAD_A', 'U_BOYZ_B', true, 'Chainsword');
  assert.ok(ft1.damage === 1 && ft1.sustained === 1 && !ft1.hit_plus, `Full-throttle Assault: +1 D and [SUSTAINED HITS 1]: ${JSON.stringify(ft1)}`);
  const ft2 = mods('U_OUTRIDER_SQUAD_A', 'U_BOYZ_B', true, 'Thunder Hammer');
  assert.ok(ft2.hit_plus && ft2.sustained === 1 && ft2.damage === 0, `Full-throttle Assault Thunder Hammer: ${JSON.stringify(ft2)}`);
  const wid = weapon('U_OUTRIDER_SQUAD_A', 'chainsword', true);
  assert.notEqual(wid, '', 'Outrider chainsword weapon id');
  const withFt = melee('U_OUTRIDER_SQUAD_A', wid, 'U_BOYZ_B', 4242);
  delete flags('U_OUTRIDER_SQUAD_A').charged_this_turn;
  const without = melee('U_OUTRIDER_SQUAD_A', wid, 'U_BOYZ_B', 4242);
  assert.ok(withFt.hits === without.hits && withFt.bonus >= without.bonus, `Full-throttle Assault A/B (seed 4242): ${withFt.hits}/${withFt.bonus} vs ${without.hits}/${without.bonus}`);
  let sustSeen = false;
  for (let sd = 1; sd < 40; sd++) {
    flags('U_OUTRIDER_SQUAD_A').charged_this_turn = true;
    if (melee('U_OUTRIDER_SQUAD_A', wid, 'U_BOYZ_B', sd).bonus > 0) {
      sustSeen = true;
      break;
    }
  }
  assert.ok(sustSeen, 'Full-throttle Assault: [SUSTAINED HITS 1] produces bonus hits in the resolver');
  U('U_CAPTAIN_ON_BIKE_A').meta.wargear = ['1x Plasma Pistol', '1x Thunder Hammer', '1x Twin Bolt Rifle'];
  delete U('U_CAPTAIN_ON_BIKE_A').models[0].melee_loadout;
  delete U('U_CAPTAIN_ON_BIKE_A')._loadout_version;
  place('U_CAPTAIN_ON_BIKE_A', 24, 30);
  place('U_BOYZ_B', 20, 31.3);
  attach('U_CAPTAIN_ON_BIKE_A', 'U_OUTRIDER_SQUAD_A');
  const th = weapon('U_CAPTAIN_ON_BIKE_A', 'thunder hammer', true);
  let more = 0;
  let fewer = 0;
  for (let sd = 100; sd < 140; sd++) {
    flags('U_OUTRIDER_SQUAD_A').charged_this_turn = true;
    const h1 = melee('U_CAPTAIN_ON_BIKE_A', th, 'U_BOYZ_B', sd);
    delete flags('U_OUTRIDER_SQUAD_A').charged_this_turn;
    const h0 = melee('U_CAPTAIN_ON_BIKE_A', th, 'U_BOYZ_B', sd);
    if (h1.hits > h0.hits) more++;
    else if (h1.hits < h0.hits) fewer++;
  }
  assert.ok(more > 0 && fewer === 0, `Full-throttle Assault A/B (40 seeds): the attached Captain's Thunder Hammer +1 to hit (more ${more}, fewer ${fewer}) ${th}`);
  detach('U_CAPTAIN_ON_BIKE_A', 'U_OUTRIDER_SQUAD_A');
  phase(P_SHOOT);
  place('U_REPULSOR_EXECUTIONER_A', 30, 20);
  const ex = mods('U_REPULSOR_EXECUTIONER_A', 'U_BOYZ_B', false);
  assert.ok(ex.hit_plus && names(ex).includes('Executioner'), `Executioner: ${JSON.stringify(ex)}`);
  const boyz: Obj[] = U('U_BOYZ_B').models;
  for (let i = 0; i < boyz.length; i++) if (i < Math.ceil(boyz.length / 2.0) + 1) boyz[i].alive = false;
  assert.ok(!names(mods('U_REPULSOR_EXECUTIONER_A', 'U_BOYZ_B', false)).includes('Executioner'), 'Executioner: not vs a unit below half-strength');
  assert.ok(!names(mods('U_REPULSOR_EXECUTIONER_A', 'U_WARBOSS_A', true)).includes('Executioner'), 'Executioner: ranged only');
  for (const m of boyz) m.alive = true;
  place('U_INVADER_ATVS_A', 30, 40);
  place('U_DEFF_DREAD_A', 36, 50);
  place('U_BOYZ_B', 2, 50);
  place('U_WARBOSS_A', 2, 52);
  const ar = mods('U_INVADER_ATVS_A', 'U_DEFF_DREAD_A', false);
  assert.ok(ar.wound_plus && names(ar).includes('Aggressive Reconnaissance'), `Aggressive Reconnaissance: ${JSON.stringify(ar)}`);
  assert.ok(!mods('U_INVADER_ATVS_A', 'U_BOYZ_B', false).wound_plus, 'Aggressive Reconnaissance: not vs a unit within 6" of another enemy');
  phase(P_SHOOT, 2);
  assert.ok(!mods('U_INVADER_ATVS_A', 'U_DEFF_DREAD_A', false).wound_plus, "Aggressive Reconnaissance: not in the opponent's Shooting phase");
  phase(P_FIGHT);
  place('U_CAPTAIN_TITUS_A', 2, 49);
  const pa = mods('U_CAPTAIN_TITUS_A', 'U_BOYZ_B', true);
  assert.ok(pa.sustained === 1 && names(pa).includes('Press the Attack'), `Press the Attack: ${JSON.stringify(pa)}`);
  assert.equal(mods('U_CAPTAIN_TITUS_A', 'U_DEFF_DREAD_A', true).sustained, 0, 'Press the Attack: not vs a VEHICLE');
  flags('U_CAPTAIN_TITUS_A').sw11e_doctrine = 'assault';
  assert.equal(mods('U_CAPTAIN_TITUS_A', 'U_DEFF_DREAD_A', true).sustained, 1, 'Press the Attack: assault doctrine -> vs a VEHICLE too');
  delete flags('U_CAPTAIN_TITUS_A').sw11e_doctrine;
  assert.equal(mods('U_CAPTAIN_TITUS_A', 'U_BOYZ_B', false).sustained, 0, 'Press the Attack: ranged unaffected');
  place('U_KAIUS_KONORIUS_A', 3, 49);
  place('U_MARNEUS_CALGAR_A', 4.5, 49);
  const cc = mods('U_KAIUS_KONORIUS_A', 'U_WARBOSS_A', true);
  assert.ok(cc.hit_reroll === 'ones' && cc.wound_reroll === 'ones', `Calgar's Champion: ${JSON.stringify(cc)}`);
  attach('U_KAIUS_KONORIUS_A', 'U_VICTRIX_HONOUR_GUARD_A');
  place('U_VICTRIX_HONOUR_GUARD_A', 5, 47);
  assert.ok(!names(mods('U_VICTRIX_HONOUR_GUARD_A', 'U_WARBOSS_A', true)).includes("Calgar's Champion"), "Calgar's Champion: 'this model' only");
  attach('U_CAPTAIN_ON_BIKE_A', 'U_OUTRIDER_SQUAD_A');
  delete flags('U_OUTRIDER_SQUAD_A').charged_this_turn;
  assert.equal(C.meleeCleave(env(), U('U_OUTRIDER_SQUAD_A')), 0, 'Into the Fray: no [CLEAVE] without a charge');
  flags('U_OUTRIDER_SQUAD_A').charged_this_turn = true;
  assert.ok(C.meleeCleave(env(), U('U_OUTRIDER_SQUAD_A')) === 1 && C.meleeCleave(env(), U('U_CAPTAIN_ON_BIKE_A')) === 1, 'Into the Fray: charged -> [CLEAVE 1] for the Attached unit');
  const b10 = melee('U_OUTRIDER_SQUAD_A', wid, 'U_BOYZ_B', 77);
  delete flags('U_OUTRIDER_SQUAD_A').charged_this_turn;
  detach('U_CAPTAIN_ON_BIKE_A', 'U_OUTRIDER_SQUAD_A');
  const b0 = melee('U_OUTRIDER_SQUAD_A', wid, 'U_BOYZ_B', 77);
  assert.equal(b10.attacks - b0.attacks, Math.trunc(alive('U_BOYZ_B') / 5), `Into the Fray A/B (seed 77): ${b10.attacks} vs ${b0.attacks}`);
});

// ---------------------------------------------------------------------------
test('3. Duty Eternal, Command Squad, Honour Guard of Macragge, Veteran Bodyguard', () => {
  fresh(P_SHOOT, 2);
  assert.ok(ork11eAbWoundPenalty(env(), U('U_REDEMPTOR_DREADNOUGHT_A'), 12, 10) && ork11eAbWoundPenaltyName(env(), U('U_REDEMPTOR_DREADNOUGHT_A'), 12, 10) === 'Duty Eternal', 'Duty Eternal: S > T -> -1 to wound');
  assert.ok(!ork11eAbWoundPenalty(env(), U('U_REDEMPTOR_DREADNOUGHT_A'), 10, 10), 'Duty Eternal: S = T no penalty');
  assert.ok(hasEffectMinusOneWoundDefense(U('U_COMPANY_HEROES_A'), env()), 'Command Squad');
  assert.ok(hasEffectMinusOneWoundDefense(U('U_VICTRIX_HONOUR_GUARD_A'), env()), 'Honour Guard of Macragge');
  attach('U_CAPTAIN_A', 'U_COMPANY_HEROES_A');
  assert.ok(hasEffectMinusOneWoundDefense(U('U_CAPTAIN_A'), env()), 'Command Squad: the whole Attached unit');
  assert.ok(!hasEffectMinusOneWoundDefense(U('U_INTERCESSOR_SQUAD_A'), env()), 'not on an Intercessor Squad');
  place('U_VICTRIX_HONOUR_GUARD_A', 20, 20);
  place('U_INTERCESSOR_SQUAD_A', 26, 20);
  place('U_BOYZ_B', 20, 28);
  const bw = weapon('U_BOYZ_B', 'slugga', false);
  let vw = 0;
  let iw = 0;
  for (let sd = 1; sd < 25; sd++) {
    vw += shoot(structuredClone(S), 'U_BOYZ_B', bw, 'U_VICTRIX_HONOUR_GUARD_A', sd).wounds;
    iw += shoot(structuredClone(S), 'U_BOYZ_B', bw, 'U_INTERCESSOR_SQUAD_A', sd).wounds;
  }
  assert.ok(vw < iw, `Honour Guard of Macragge A/B (24 seeds): ${vw} vs ${iw}`);
  fresh(P_FIGHT);
  place('U_VICTRIX_HONOUR_GUARD_A', 10, 10);
  place('U_KAIUS_KONORIUS_A', 10, 11.5);
  place('U_MARNEUS_CALGAR_A', 12, 11.5);
  assert.equal(getUnitFnp(U('U_MARNEUS_CALGAR_A'), env()), 0, 'Veteran Bodyguard: Kaius not attached');
  attach('U_KAIUS_KONORIUS_A', 'U_VICTRIX_HONOUR_GUARD_A');
  attach('U_MARNEUS_CALGAR_A', 'U_VICTRIX_HONOUR_GUARD_A');
  assert.equal(getUnitFnp(U('U_MARNEUS_CALGAR_A'), env()), 4, 'Veteran Bodyguard: Calgar has FNP 4+');
  assert.ok(getUnitFnp(U('U_KAIUS_KONORIUS_A'), env()) === 0 && getUnitFnp(U('U_VICTRIX_HONOUR_GUARD_A'), env()) === 0, 'Veteran Bodyguard: not Kaius, not the bodyguard');
});

// ---------------------------------------------------------------------------
test('4. Strategic Acumen', () => {
  fresh(P_CMD);
  place('U_CAPTAIN_ON_BIKE_A', 10, 40);
  place('U_CAPTAIN_A', 20, 40);
  const o = offer(1, 'phase_start', { phase: 'command' }, 'strategic_acumen');
  assert.deepEqual(offerUnits(o), ['U_CAPTAIN_ON_BIKE_A'], 'offered at the start of your Command phase');
  assert.ok(!offerUnits(o).includes('U_CAPTAIN_A'), 'scoped to the M4c datasheet');
  const t = target(o, 'U_CAPTAIN_ON_BIKE_A');
  assert.ok(t.require_variant && t.variants.length === 3, 'three doctrine options, one required');
  assert.ok(empty(offer(2, 'phase_start', { phase: 'command' }, 'strategic_acumen')), "not in the opponent's Command phase");
  phase(P_MOV);
  assert.ok(empty(offer(1, 'phase_start', { phase: 'movement' }, 'strategic_acumen')), 'not in the Movement phase');
  phase(P_CMD);
  assert.ok(!use(1, 'strategic_acumen', 'U_CAPTAIN_ON_BIKE_A', 'phase_start', { phase: 'command' }).success, 'refused without a doctrine');
  const r = use(1, 'strategic_acumen', 'U_CAPTAIN_ON_BIKE_A', 'phase_start', { phase: 'command' }, '', 'tactical');
  assert.ok(r.success && S.players['1'].cp === 6, `used: free ${JSON.stringify(r)}`);
  assert.ok(SWC.doctrineActiveId(S, 'U_CAPTAIN_ON_BIKE_A', 'tactical'), 'tactical doctrine active for the unit');
  assert.ok(!SWC.doctrineActiveId(S, 'U_CAPTAIN_A', 'tactical'), 'not for another unit');
  assert.ok(empty(offer(1, 'phase_start', { phase: 'command' }, 'strategic_acumen')), 'once per phase');
  transition(P_CMD, P_MOV);
  assert.ok(SWC.doctrineActiveId(S, 'U_CAPTAIN_ON_BIKE_A', 'tactical'), "still active in the opponent's turn");
  phase(P_FIGHT, 2);
  phase(P_FIGHT, 1);
  transition(P_FIGHT, P_CMD);
  assert.ok(!SWC.doctrineActiveId(S, 'U_CAPTAIN_ON_BIKE_A', 'tactical') && !Object.hasOwn(flags('U_CAPTAIN_ON_BIKE_A'), C.F_DOCTRINE_SRC), 'expires at the start of your next Command phase');
});

// ---------------------------------------------------------------------------
test('5. Narthecium', () => {
  fresh(P_CMD);
  place('U_INTERCESSOR_SQUAD_A', 10, 10);
  place('U_APOTHECARY_A', 10, 11.5);
  attach('U_APOTHECARY_A', 'U_INTERCESSOR_SQUAD_A');
  assert.ok(empty(offer(1, 'phase_start', { phase: 'command' }, 'narthecium')), 'not offered while nobody is wounded');
  const ms: Obj[] = U('U_INTERCESSOR_SQUAD_A').models;
  ms[0].alive = false;
  ms[1].current_wounds = 1;
  assert.deepEqual(offerUnits(offer(1, 'phase_start', { phase: 'command' }, 'narthecium')), ['U_INTERCESSOR_SQUAD_A'], 'offered (the unit lost wounds)');
  const before = woundsLeft('U_INTERCESSOR_SQUAD_A');
  setTestSeed(3);
  const r = use(1, 'narthecium', 'U_INTERCESSOR_SQUAD_A', 'phase_start', { phase: 'command' });
  const healed = woundsLeft('U_INTERCESSOR_SQUAD_A') - before;
  assert.ok(r.success && healed >= 2 && healed <= 4, `heals D3+1 (2-4): +${healed}`);
  assert.ok(ms[1].current_wounds === 2 && (healed < 2 || ms[0].alive || healed === 1), 'the wounded model first, then a destroyed model returns');
  assert.ok(empty(offer(1, 'phase_start', { phase: 'command' }, 'narthecium')), 'once per phase');
  phase(P_CMD, 2);
  assert.ok(empty(offer(1, 'phase_start', { phase: 'command' }, 'narthecium')), "not in the opponent's Command phase");
});

// ---------------------------------------------------------------------------
test('6. Master of Shadows', () => {
  fresh(P_CMD);
  place('U_AETHON_SHAAN_A', 10, 10);
  place('U_ASSAULT_INTERCESSOR_SQUAD_A', 14, 10);
  place('U_REDEMPTOR_DREADNOUGHT_A', 20, 10);
  place('U_BOYZ_B', 14, 20);
  const opts = secondaryIds(offer(1, 'phase_start', { phase: 'command' }, 'master_of_shadows'), 'U_AETHON_SHAAN_A');
  assert.ok(opts.includes('U_ASSAULT_INTERCESSOR_SQUAD_A') && !opts.includes('U_REDEMPTOR_DREADNOUGHT_A'), `INFANTRY options ${opts}`);
  assert.ok(!hasEffectRerollCharge(U('U_ASSAULT_INTERCESSOR_SQUAD_A'), env()), 'no charge re-roll before');
  assert.ok(use(1, 'master_of_shadows', 'U_AETHON_SHAAN_A', 'phase_start', { phase: 'command' }, 'U_ASSAULT_INTERCESSOR_SQUAD_A').success, 'used');
  assert.ok(hasEffectRerollCharge(U('U_ASSAULT_INTERCESSOR_SQUAD_A'), env()) && C.chargeRerollSource(env(), U('U_ASSAULT_INTERCESSOR_SQUAD_A')) === 'Master of Shadows', 'the unit can re-roll charge rolls');
  assert.ok(empty(offer(1, 'phase_start', { phase: 'command' }, 'master_of_shadows')), 'once per phase');
  transition(P_CMD, P_MOV);
  phase(P_CMD, 2);
  transition(P_FIGHT, P_CMD);
  assert.notEqual(C.chargeRerollSource(env(), U('U_ASSAULT_INTERCESSOR_SQUAD_A')), '', "still active in the opponent's turn");
  phase(P_CMD, 1);
  transition(P_FIGHT, P_CMD);
  assert.equal(C.chargeRerollSource(env(), U('U_ASSAULT_INTERCESSOR_SQUAD_A')), '', 'expires at the start of your next Command phase');
});

// ---------------------------------------------------------------------------
test('7. Seeker of the Unfound', () => {
  fresh(P_CMD);
  assert.ok(empty(offer(1, 'phase_start', { phase: 'command' }, 'seeker_of_the_unfound')), 'not offered while Vulkan is not on the battlefield');
  const op = objPos(0);
  place('U_VULKAN_HE_STAN_A', op.x + 1.0, op.y);
  const opts = secondaryIds(offer(1, 'phase_start', { phase: 'command' }, 'seeker_of_the_unfound'), 'U_VULKAN_HE_STAN_A');
  assert.ok(opts.length === SWC.objectives(S).length && opts[0] === String(SWC.objectives(S)[0].id), `objective picker (nearest first): ${opts}`);
  phase(P_MOV, 2);
  assert.ok(!empty(offer(1, 'phase_start', { phase: 'movement' }, 'seeker_of_the_unfound')), 'offered at any phase start until chosen');
  const oc0 = modelOc(U('U_VULKAN_HE_STAN_A'), U('U_VULKAN_HE_STAN_A').models[0], ctx, S);
  assert.ok(use(1, 'seeker_of_the_unfound', 'U_VULKAN_HE_STAN_A', 'phase_start', { phase: 'movement' }, opts[0]).success, 'chosen');
  assert.ok(empty(offer(1, 'phase_start', { phase: 'movement' }, 'seeker_of_the_unfound')), 'never offered again');
  assert.equal(modelOc(U('U_VULKAN_HE_STAN_A'), U('U_VULKAN_HE_STAN_A').models[0], ctx, S), 10, `within range: OC ${oc0} -> 10`);
  assert.equal(getUnitFnp(U('U_VULKAN_HE_STAN_A'), env()), 4, 'within range: FNP 4+');
  const ld = (): number => ctx.codex.fold('leadership', env(), U('U_VULKAN_HE_STAN_A'), Number(U('U_VULKAN_HE_STAN_A').meta.stats.leadership)) as number;
  assert.equal(ld(), 5, 'within range: Ld 5+ (the CommandPhase leadership hook)');
  const cpLd = (): number => commandPhaseService(ctx)._get_effective_leadership(S, 'U_VULKAN_HE_STAN_A');
  assert.equal(cpLd(), 5, 'within range: CommandPhase._get_effective_leadership 5+');
  place('U_VULKAN_HE_STAN_A', 2, 2);
  assert.ok(modelOc(U('U_VULKAN_HE_STAN_A'), U('U_VULKAN_HE_STAN_A').models[0], ctx, S) === oc0 && getUnitFnp(U('U_VULKAN_HE_STAN_A'), env()) === 6 && ld() === 6 && cpLd() === 6, 'out of range: printed OC, FNP 6+, Ld 6+ (CommandPhase._get_effective_leadership)');
});

// ---------------------------------------------------------------------------
test('8. Forgefather', () => {
  fresh(P_SHOOT);
  place('U_VULKAN_HE_STAN_A', 10, 10);
  place('U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A', 12, 10);
  place('U_DEFF_DREAD_A', 10, 25);
  place('U_BOYZ_B', 30, 55);
  const opts = secondaryIds(offer(1, 'phase_start', { phase: 'shooting' }, 'forgefather'), 'U_VULKAN_HE_STAN_A');
  assert.ok(opts.includes('U_DEFF_DREAD_A') && !opts.includes('U_BOYZ_B'), `visible enemies within 24": ${opts}`);
  phase(P_SHOOT, 2);
  assert.ok(empty(offer(1, 'phase_start', { phase: 'shooting' }, 'forgefather')), "not in the opponent's Shooting phase");
  phase(P_SHOOT, 1);
  assert.equal(mods('U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A', 'U_DEFF_DREAD_A', false, 'Melta Rifle', ['MELTA 2']).strength, 0, 'no +S before');
  assert.ok(use(1, 'forgefather', 'U_VULKAN_HE_STAN_A', 'phase_start', { phase: 'shooting' }, 'U_DEFF_DREAD_A').success, 'used');
  const mm = mods('U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A', 'U_DEFF_DREAD_A', false, 'Melta Rifle', ['MELTA 2']);
  assert.ok(mm.strength === 2 && names(mm).includes('Forgefather'), `[MELTA] +2 S: ${JSON.stringify(mm)}`);
  assert.equal(mods('U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A', 'U_DEFF_DREAD_A', false, 'Heavy Flamer', ['TORRENT']).strength, 2, '[TORRENT] too');
  assert.equal(mods('U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A', 'U_DEFF_DREAD_A', false, 'Bolt Pistol', ['PISTOL']).strength, 0, 'not other weapons');
  assert.equal(mods('U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A', 'U_BOYZ_B', false, 'Melta Rifle', ['MELTA 2']).strength, 0, 'not vs another target');
  assert.ok(empty(offer(1, 'phase_start', { phase: 'shooting' }, 'forgefather')), 'once per phase');
  transition(P_SHOOT, P_CHG);
  phase(P_CHG);
  assert.ok(!Object.hasOwn(flags('U_DEFF_DREAD_A'), C.F_FORGEFATHER), 'expires at the end of the phase');
});

// ---------------------------------------------------------------------------
test('9. Overlapping Destruction', () => {
  fresh(P_SHOOT);
  place('U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A', 10, 10);
  place('U_BOYZ_B', 10, 25);
  const cs = { phase: 'shooting', unit_id: 'U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A' };
  assert.deepEqual(offerUnits(offer(1, 'unit_selected_to_shoot', cs, 'overlapping_destruction')), ['U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A'], 'offered when selected to shoot');
  assert.ok(empty(offer(1, 'unit_selected_to_shoot', { phase: 'shooting', unit_id: 'U_INTERCESSOR_SQUAD_A' }, 'overlapping_destruction')), 'not for another shooter');
  assert.ok(!empty(offer(1, 'phase_start', { phase: 'shooting' }, 'overlapping_destruction')), 'also at the start of your Shooting phase');
  assert.ok(use(1, 'overlapping_destruction', 'U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A', 'unit_selected_to_shoot', cs, 'U_BOYZ_B').success, 'used');
  const n = alive('U_BOYZ_B');
  const md = mods('U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A', 'U_BOYZ_B', false, 'Heavy Bolter');
  assert.equal(md.attacks, Math.trunc(n / 5), `[BLAST 1] +${Math.trunc(n / 5)}: ${JSON.stringify(md)}`);
  assert.equal(mods('U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A', 'U_BOYZ_B', false, 'Bolt Pistol').attacks, 0, 'not the Bolt Pistols');
  const hb = weapon('U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A', 'heavy bolter', false);
  const on = shoot(structuredClone(S), 'U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A', hb, 'U_BOYZ_B', 11);
  const boardOff = structuredClone(S);
  delete boardOff.units.U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A.flags[C.F_OVERLAP];
  delete flags('U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A')[C.F_OVERLAP];
  const off = shoot(boardOff, 'U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A', hb, 'U_BOYZ_B', 11);
  assert.equal(on.attacks, off.attacks + 3 * Math.trunc(n / 5), `A/B (seed 11): ${on.attacks} vs ${off.attacks}`);
});

// ---------------------------------------------------------------------------
test('10. Master Tactician, Codex Adept', () => {
  fresh(P_MOV);
  place('U_MARNEUS_CALGAR_A', 10, 10);
  place('U_INTERCESSOR_SQUAD_A', 14, 10);
  place('U_HELLBLASTER_SQUAD_A', 30, 40);
  const units = offerUnits(offer(1, 'phase_start', { phase: 'movement' }, 'master_tactician'));
  assert.ok(units.includes('U_INTERCESSOR_SQUAD_A') && !units.includes('U_HELLBLASTER_SQUAD_A'), `within 9": ${units}`);
  const r = use(1, 'master_tactician', 'U_INTERCESSOR_SQUAD_A', 'phase_start', { phase: 'movement' }, '', 'assault');
  assert.ok(r.success && SWC.doctrineActiveId(S, 'U_INTERCESSOR_SQUAD_A', 'assault'), `assault doctrine active: ${JSON.stringify(r)}`);
  assert.ok(empty(offer(1, 'phase_start', { phase: 'movement' }, 'master_tactician')), 'once per phase');
  transition(P_MOV, P_SHOOT);
  assert.equal(SWC.activeDoctrines(S, U('U_MARNEUS_CALGAR_A')).length, 3, 'Codex Adept: all three doctrines for Calgar');
  attach('U_MARNEUS_CALGAR_A', 'U_VICTRIX_HONOUR_GUARD_A');
  transition(P_SHOOT, P_CHG);
  assert.equal(SWC.activeDoctrines(S, U('U_VICTRIX_HONOUR_GUARD_A')).length, 3, 'Codex Adept: the Attached unit too');
  for (const m of U('U_MARNEUS_CALGAR_A').models) m.alive = false;
  transition(P_CHG, P_FIGHT);
  assert.ok(SWC.activeDoctrines(S, U('U_VICTRIX_HONOUR_GUARD_A')).length <= 1, 'Codex Adept: removed once Calgar is destroyed');
  phase(P_FIGHT);
  transition(P_FIGHT, P_CMD);
  assert.ok(!SWC.doctrineActiveId(S, 'U_INTERCESSOR_SQUAD_A', 'assault'), 'Master Tactician expires at the start of your next Command phase');
});

// ---------------------------------------------------------------------------
test('11. Cold and Calculating', () => {
  fresh(P_SHOOT);
  place('U_CAANOK_VAR_A', 10, 10);
  place('U_DEFF_DREAD_A', 10, 25);
  place('U_BOYZ_B', 20, 25);
  const cs = { phase: 'shooting', unit_id: 'U_CAANOK_VAR_A' };
  assert.equal(target(offer(1, 'unit_selected_to_shoot', cs, 'cold_and_calculating'), 'U_CAANOK_VAR_A').variants.length, 2, 'two options');
  phase(P_SHOOT, 2);
  assert.ok(empty(offer(1, 'unit_selected_to_shoot', cs, 'cold_and_calculating')), "not in the opponent's Shooting phase");
  phase(P_SHOOT, 1);
  assert.ok(use(1, 'cold_and_calculating', 'U_CAANOK_VAR_A', 'unit_selected_to_shoot', cs, '', 'lethal').success, 'used (lethal)');
  assert.ok(mods('U_CAANOK_VAR_A', 'U_DEFF_DREAD_A', false).lethal, '[LETHAL HITS] vs a VEHICLE');
  assert.ok(mods('U_CAANOK_VAR_A', 'U_BOYZ_B', false).sustained === 0 && !mods('U_CAANOK_VAR_A', 'U_BOYZ_B', false).lethal, 'nothing vs infantry with lethal');
  assert.ok(empty(offer(1, 'unit_selected_to_shoot', cs, 'cold_and_calculating')), 'once per phase');
  transition(P_SHOOT, P_CHG);
  assert.ok(!Object.hasOwn(flags('U_CAANOK_VAR_A'), C.F_COLD), 'expires at the end of the phase');
  phase(P_FIGHT);
  flags('U_CAANOK_VAR_A').sw11e_doctrine = 'tactical';
  const cf = { phase: 'fight', unit_id: 'U_CAANOK_VAR_A' };
  const t2 = target(offer(1, 'unit_selected_to_fight', cf, 'cold_and_calculating'), 'U_CAANOK_VAR_A');
  assert.ok(t2.variants.length === 3 && t2.ai_variant === 'both', 'tactical doctrine: a third option (both)');
  use(1, 'cold_and_calculating', 'U_CAANOK_VAR_A', 'unit_selected_to_fight', cf, '', 'both');
  assert.ok(mods('U_CAANOK_VAR_A', 'U_DEFF_DREAD_A', true).lethal && mods('U_CAANOK_VAR_A', 'U_BOYZ_B', true).sustained === 1, 'both (melee)');
});

// ---------------------------------------------------------------------------
test('12. Purgation Run', () => {
  fresh(P_SHOOT);
  place('U_LAND_SPEEDER_A', 10, 10);
  place('U_BOYZ_B', 10, 30);
  const cs = { phase: 'shooting', unit_id: 'U_LAND_SPEEDER_A' };
  assert.deepEqual(offerUnits(offer(1, 'unit_has_shot', cs, 'purgation_run')), ['U_LAND_SPEEDER_A'], 'offered when the Land Speeder has shot');
  assert.ok(empty(offer(1, 'unit_has_shot', { phase: 'shooting', unit_id: 'U_INTERCESSOR_SQUAD_A' }, 'purgation_run')), 'not for another unit');
  assert.ok(empty(offer(1, 'unit_selected_to_shoot', cs, 'purgation_run')), 'not when selected to shoot');
  assert.ok(!C.blocksCharge(env(), U('U_LAND_SPEEDER_A')), 'not locked before');
  setTestSeed(5);
  const fu = use(1, 'purgation_run', 'U_LAND_SPEEDER_A', 'unit_has_shot', cs).followup ?? {};
  assert.ok(fu.type === 'reactive_normal_move' && fu.max_inches >= 1 && fu.max_inches <= 6, `follow-up D6" normal move: ${JSON.stringify(fu)}`);
  assert.ok(C.blocksCharge(env(), U('U_LAND_SPEEDER_A')), 'then not eligible to declare a charge');
  phase(P_CHG);
  assert.ok(!canUnitCharge(moveEnv(), U('U_LAND_SPEEDER_A'), Number(S.meta.active_player)), 'ChargePhase refuses the charge (hard lock)');
  assert.ok(!eligibleToCharge(moveEnv(), 'U_LAND_SPEEDER_A', S), 'RulesEngine refuses the charge (hard lock)');
  S.meta.battle_round = 3;
  assert.ok(!C.blocksCharge(env(), U('U_LAND_SPEEDER_A')), 'lock ends with the turn');
});

// ---------------------------------------------------------------------------
test('13. Righteous Fury, Honour of Ultramar', () => {
  fresh(P_FIGHT);
  place('U_INTERCESSOR_SQUAD_A', 10, 10);
  place('U_CAPTAIN_TITUS_A', 10, 11.4);
  attach('U_CAPTAIN_TITUS_A', 'U_INTERCESSOR_SQUAD_A');
  place('U_WARBOSS_A', 10, 12.6);
  const cf = { phase: 'fight', unit_id: 'U_INTERCESSOR_SQUAD_A' };
  assert.deepEqual(offerUnits(offer(1, 'unit_selected_to_fight', cf, 'righteous_fury')), ['U_INTERCESSOR_SQUAD_A'], "offered when Titus's unit is selected to fight");
  assert.ok(empty(offer(1, 'unit_selected_to_shoot', { phase: 'shooting', unit_id: 'U_INTERCESSOR_SQUAD_A' }, 'righteous_fury')), 'not when selected to shoot');
  U('U_CAPTAIN_TITUS_A').models[0].current_wounds = 2;
  assert.ok(use(1, 'righteous_fury', 'U_INTERCESSOR_SQUAD_A', 'unit_selected_to_fight', cf).success, 'used');
  assert.ok(mods('U_CAPTAIN_TITUS_A', 'U_WARBOSS_A', true).strength === 1 && mods('U_INTERCESSOR_SQUAD_A', 'U_WARBOSS_A', true).strength === 1, 'melee +1 S (the whole unit)');
  assert.ok(empty(offer(1, 'unit_selected_to_fight', cf, 'righteous_fury')), 'once per battle');
  setTestSeed(2);
  applyStateChanges(S, C.onUnitHasFought(env(), 'U_INTERCESSOR_SQUAD_A'));
  const cw = U('U_CAPTAIN_TITUS_A').models[0].current_wounds;
  assert.ok(cw >= 3 && cw <= 5, `heals D3 (no kill): 2 -> ${cw}`);
  applyStateChanges(S, C.onUnitHasFought(env(), 'U_INTERCESSOR_SQUAD_A'));
  assert.equal(U('U_CAPTAIN_TITUS_A').models[0].current_wounds, cw, 'heals only once');
  fresh(P_FIGHT);
  place('U_CAPTAIN_TITUS_A', 10, 11.4);
  place('U_BOYZ_B', 10, 12.6);
  U('U_CAPTAIN_TITUS_A').models[0].current_wounds = 1;
  use(1, 'righteous_fury', 'U_CAPTAIN_TITUS_A', 'unit_selected_to_fight', { phase: 'fight', unit_id: 'U_CAPTAIN_TITUS_A' });
  U('U_BOYZ_B').models[0].alive = false;
  applyStateChanges(S, C.onUnitHasFought(env(), 'U_CAPTAIN_TITUS_A'));
  assert.ok(U('U_CAPTAIN_TITUS_A').models[0].current_wounds >= 3, 'a kill: heals 2D3 (>= 2)');
  transition(P_FIGHT, P_CMD);
  assert.equal(mods('U_CAPTAIN_TITUS_A', 'U_BOYZ_B', true).strength, 0, '+1 S expires at the end of the phase');
  phase(P_FIGHT);
  assert.equal(C.fodRule(env(), 'U_CAPTAIN_TITUS_A', 0).pass, 2, 'Honour of Ultramar: Fight On Death 2+');
  assert.deepEqual(C.fodRule(env(), 'U_INTERCESSOR_SQUAD_A', 0), {}, 'not his bodyguard');
  phase(P_SHOOT);
  assert.deepEqual(C.fodRule(env(), 'U_CAPTAIN_TITUS_A', 0), {}, 'not outside the Fight phase');
});

// ---------------------------------------------------------------------------
test('14. Banner of Macragge', () => {
  fresh(P_FIGHT);
  place('U_VICTRIX_HONOUR_GUARD_A', 10, 10);
  place('U_BOYZ_B', 10, 11.4);
  const cf = { phase: 'fight', unit_id: 'U_VICTRIX_HONOUR_GUARD_A' };
  assert.deepEqual(offerUnits(offer(1, 'unit_selected_to_fight', cf, 'banner_of_macragge')), ['U_VICTRIX_HONOUR_GUARD_A'], 'offered when selected to fight');
  const r = use(1, 'banner_of_macragge', 'U_VICTRIX_HONOUR_GUARD_A', 'unit_selected_to_fight', cf);
  const mb = mods('U_VICTRIX_HONOUR_GUARD_A', 'U_BOYZ_B', true);
  assert.ok(r.success && mb.attacks === 1 && mb.strength === 1, `+1 A and +1 S: ${JSON.stringify(mb)}`);
  assert.ok(empty(offer(1, 'unit_selected_to_fight', cf, 'banner_of_macragge')), 'once per battle');
  transition(P_FIGHT, P_CMD);
  assert.equal(mods('U_VICTRIX_HONOUR_GUARD_A', 'U_BOYZ_B', true).attacks, 0, 'expires at the end of the phase');
});

// ---------------------------------------------------------------------------
test('15. Hammer of Wrath', () => {
  fresh(P_CHG);
  place('U_ASSAULT_INTERCESSORS_WITH_JUMP_PACKS_A', 10, 10);
  place('U_BOYZ_B', 10, 11.3);
  const cc = { phase: 'charge', unit_id: 'U_ASSAULT_INTERCESSORS_WITH_JUMP_PACKS_A' };
  assert.deepEqual(secondaryIds(offer(1, 'unit_ended_charge_move', cc, 'hammer_of_wrath'), 'U_ASSAULT_INTERCESSORS_WITH_JUMP_PACKS_A'), ['U_BOYZ_B'], 'engaged enemy picker');
  place('U_BOYZ_B', 10, 30);
  assert.ok(empty(offer(1, 'unit_ended_charge_move', cc, 'hammer_of_wrath')), 'not when nothing is engaged');
  place('U_BOYZ_B', 10, 11.3);
  const before = woundsLeft('U_BOYZ_B');
  setTestSeed(9);
  const r = use(1, 'hammer_of_wrath', 'U_ASSAULT_INTERCESSORS_WITH_JUMP_PACKS_A', 'unit_ended_charge_move', cc, 'U_BOYZ_B');
  const lost = before - woundsLeft('U_BOYZ_B');
  const cap = C.engagedModelCount(env(), 'U_ASSAULT_INTERCESSORS_WITH_JUMP_PACKS_A', 'U_BOYZ_B');
  assert.ok(r.success && lost >= 0 && lost <= cap, `lost ${lost} (<= ${cap}) ${JSON.stringify(r)}`);
  let anyMw = false;
  for (let sd = 1; sd < 30; sd++) {
    fresh(P_CHG);
    place('U_ASSAULT_INTERCESSORS_WITH_JUMP_PACKS_A', 10, 10);
    place('U_BOYZ_B', 10, 11.3);
    setTestSeed(sd);
    const b = woundsLeft('U_BOYZ_B');
    use(1, 'hammer_of_wrath', 'U_ASSAULT_INTERCESSORS_WITH_JUMP_PACKS_A', 'unit_ended_charge_move', cc, 'U_BOYZ_B');
    if (woundsLeft('U_BOYZ_B') < b) {
      anyMw = true;
      break;
    }
  }
  assert.ok(anyMw, 'mortal wounds are inflicted on some seed');
});

// ---------------------------------------------------------------------------
test('16. Knight Champion of Macragge', () => {
  fresh(P_MOV, 2);
  place('U_CATO_SICARIUS_A', 10, 10);
  place('U_BOYZ_B', 10, 17);
  const c = { phase: 'movement', enemy_unit_id: 'U_BOYZ_B' };
  assert.deepEqual(offerUnits(offer(1, 'enemy_ended_move', c, 'knight_champion_of_macragge')), ['U_CATO_SICARIUS_A'], 'enemy within 8"');
  place('U_BOYZ_B', 10, 30);
  assert.ok(empty(offer(1, 'enemy_ended_move', c, 'knight_champion_of_macragge')), 'not beyond 8"');
  place('U_BOYZ_B', 10, 11.2);
  assert.ok(empty(offer(1, 'enemy_ended_move', c, 'knight_champion_of_macragge')), 'not while engaged');
  place('U_BOYZ_B', 10, 16);
  const r = use(1, 'knight_champion_of_macragge', 'U_CATO_SICARIUS_A', 'enemy_ended_move', c);
  assert.ok(r.followup?.type === 'reactive_normal_move' && r.followup.max_inches === 6.0, `6" normal move: ${JSON.stringify(r)}`);
  assert.ok(empty(offer(1, 'enemy_ended_move', c, 'knight_champion_of_macragge')), 'once per phase (per army)');
  phase(P_MOV, 1);
  assert.ok(empty(offer(1, 'enemy_ended_move', c, 'knight_champion_of_macragge')), 'not in your own Movement phase');
});

// ---------------------------------------------------------------------------
test('17. Glory of Ultramar', () => {
  fresh(P_SHOOT, 2);
  place('U_VICTRIX_HONOUR_GUARD_A', 10, 10);
  place('U_BOYZ_B', 10, 25);
  const c: Obj = { phase: 'shooting', attacker_unit_id: 'U_BOYZ_B', wounded_unit_ids: ['U_VICTRIX_HONOUR_GUARD_A'], models_destroyed_unit_ids: [] };
  assert.ok(empty(offer(1, 'enemy_has_shot', c, 'glory_of_ultramar')), 'not when it only lost wounds');
  c.models_destroyed_unit_ids = ['U_VICTRIX_HONOUR_GUARD_A'];
  assert.deepEqual(offerUnits(offer(1, 'enemy_has_shot', c, 'glory_of_ultramar')), ['U_VICTRIX_HONOUR_GUARD_A'], 'offered when a model was destroyed');
  const r = use(1, 'glory_of_ultramar', 'U_VICTRIX_HONOUR_GUARD_A', 'enemy_has_shot', c);
  assert.equal(r.followup?.type, 'surge_move', `surge move follow-up: ${JSON.stringify(r)}`);
  assert.ok(empty(offer(1, 'enemy_has_shot', c, 'glory_of_ultramar')), 'once per phase');
  phase(P_SHOOT, 1);
  assert.ok(empty(offer(1, 'enemy_has_shot', c, 'glory_of_ultramar')), 'not in your own Shooting phase');
});

// ---------------------------------------------------------------------------
test('18. Echo of the Ravenspire', () => {
  fresh(P_FIGHT, 2);
  place('U_KAYVAAN_SHRIKE_A', 10, 10);
  place('U_BOYZ_B', 10, 30);
  assert.deepEqual(offerUnits(offer(1, 'fight_phase_end', { phase: 'fight' }, 'echo_of_the_ravenspire')), ['U_KAYVAAN_SHRIKE_A'], "end of your opponent's Fight phase");
  phase(P_FIGHT, 1);
  assert.ok(empty(offer(1, 'fight_phase_end', { phase: 'fight' }, 'echo_of_the_ravenspire')), 'not at the end of your own');
  phase(P_FIGHT, 2);
  place('U_BOYZ_B', 10, 11.2);
  assert.ok(empty(offer(1, 'fight_phase_end', { phase: 'fight' }, 'echo_of_the_ravenspire')), 'not while engaged');
  place('U_BOYZ_B', 10, 30);
  const r = use(1, 'echo_of_the_ravenspire', 'U_KAYVAAN_SHRIKE_A', 'fight_phase_end', { phase: 'fight' });
  assert.equal(r.followup?.type, 'strategic_reserves', `strategic reserves: ${JSON.stringify(r)}`);
});

// ---------------------------------------------------------------------------
test('19. Combat Embarkation', () => {
  fresh(P_CHG, 2);
  place('U_REPULSOR_A', 10, 10);
  place('U_INTERCESSOR_SQUAD_A', 9, 12.8);
  place('U_HELLBLASTER_SQUAD_A', 30, 30);
  place('U_BOYZ_B', 10, 22);
  const c = { phase: 'charge', unit_id: 'U_BOYZ_B', enemy_unit_id: 'U_BOYZ_B', target_unit_ids: ['U_INTERCESSOR_SQUAD_A', 'U_HELLBLASTER_SQUAD_A'] };
  assert.deepEqual(secondaryIds(offer(1, 'enemy_declares_charge', c, 'combat_embarkation'), 'U_REPULSOR_A'), ['U_INTERCESSOR_SQUAD_A'], 'a charge target within 3"');
  phase(P_CHG, 1);
  assert.ok(empty(offer(1, 'enemy_declares_charge', c, 'combat_embarkation')), 'not in your own Charge phase');
  phase(P_CHG, 2);
  assert.ok(use(1, 'combat_embarkation', 'U_REPULSOR_A', 'enemy_declares_charge', c, 'U_INTERCESSOR_SQUAD_A').success, 'used');
  assert.ok(U('U_INTERCESSOR_SQUAD_A').embarked_in === 'U_REPULSOR_A' && U('U_INTERCESSOR_SQUAD_A').models[0].position === null && U('U_REPULSOR_A').transport_data.embarked_units.includes('U_INTERCESSOR_SQUAD_A'), 'embarked (off the battlefield)');
  assert.ok(!chargeTargetsWithin('U_BOYZ_B', S, 12.0).includes('U_INTERCESSOR_SQUAD_A'), 'the charger can no longer select it as a target (ChargeMove11e._targets_within)');
});

// ---------------------------------------------------------------------------
test('20. Terror Troops, Fearsome Assault, Grapnel Launchers, Grav-chutes', () => {
  fresh(P_CMD);
  place('U_BOYZ_B', 10, 10);
  const oc = (uid: string): number => modelOc(U(uid), U(uid).models[0], ctx, S);
  const oc0 = oc('U_BOYZ_B');
  place('U_REIVER_SQUAD_A', 10, 12);
  const oc1 = oc('U_BOYZ_B');
  assert.ok(oc1 === Math.max(oc0 - 1, 0) && oc0 > 0, `Terror Troops: ${oc0} -> ${oc1}`);
  place('U_REIVER_SQUAD_A', 10, 30);
  assert.equal(oc('U_BOYZ_B'), oc0, 'Terror Troops: beyond 3" no change');
  assert.equal(oc('U_REIVER_SQUAD_A'), Number(U('U_REIVER_SQUAD_A').meta.stats.objective_control), 'friendly models unaffected');
  fresh(P_FIGHT);
  place('U_REIVER_SQUAD_A', 10, 10);
  place('U_BOYZ_B', 10, 11.2);
  place('U_WARBOSS_A', 30, 30);
  let shocked = false;
  for (let sd = 1; sd < 40; sd++) {
    delete flags('U_BOYZ_B').battle_shocked;
    setTestSeed(sd);
    applyStateChanges(S, C.onFightPhaseStart(env()));
    if (flags('U_BOYZ_B').battle_shocked) {
      shocked = true;
      break;
    }
  }
  assert.ok(shocked, 'Fearsome Assault: the engaged enemy tests (battle-shocked on some seed)');
  assert.ok(!flags('U_WARBOSS_A').battle_shocked, 'an unengaged enemy does not test');
  let modOk = false;
  for (let sd = 1; sd < 200; sd++) {
    const rr = new GodotRng(BigInt(sd));
    const probe = new GodotRng(BigInt(sd));
    const dd = [probe.rollD6(1)[0], probe.rollD6(1)[0]];
    if (C.battleShockRoll(env(), 'U_BOYZ_B', -1, rr).total === dd[0] + dd[1] - 1) {
      modOk = true;
      break;
    }
  }
  assert.ok(modOk, 'Fearsome Assault: -1 to that battle-shock roll');
  fresh(P_MOV);
  assert.ok(!unitHasDeepStrike(ctx, S, 'U_REIVER_SQUAD_A') && !C.movesThroughModels(env(), 'U_REIVER_SQUAD_A'), 'without the wargear: neither');
  U('U_REIVER_SQUAD_A').meta.wargear = ['1x Grav-chutes', '1x Grapnel Launchers'];
  assert.ok(unitHasDeepStrike(ctx, S, 'U_REIVER_SQUAD_A'), 'Grav-chutes: Deep Strike');
  assert.ok(C.movesThroughModels(env(), 'U_REIVER_SQUAD_A') && C.ignoresVerticalDistance(env(), 'U_REIVER_SQUAD_A'), 'Grapnel Launchers');
  assert.ok(ctx.codex.any('moves_through_models', env(), 'U_REIVER_SQUAD_A'), 'the MovementPhase hook reads it');
  assert.ok(o6MovesThroughModels(ctx, S, 'U_REIVER_SQUAD_A', { mode: 'NORMAL' }), 'MovementPhase._o6_moves_through_models reads it (move through models)');
});

// ---------------------------------------------------------------------------
test('21. Thunderhawk Insertion, Cerebrex Logic Engine (codex side; FormationsPhase not ported)', () => {
  fresh(P_FORM);
  const ch = C.formationChoices(env(), 1);
  assert.ok(JSON.stringify(ch.U_MARNEUS_CALGAR_A) === '["thunderhawk_insertion"]' && JSON.stringify(ch.U_CAANOK_VAR_A) === '["cerebrex_logic_engine"]', JSON.stringify(ch));
  const th = C.formationCandidates(env(), 'U_MARNEUS_CALGAR_A', 'thunderhawk_insertion');
  assert.ok(th.includes('U_INTERCESSOR_SQUAD_A') && th.includes('U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A') && !th.includes('U_REDEMPTOR_DREADNOUGHT_A') && !th.includes('U_TERMINATOR_SQUAD_A'), 'GRAVIS/PHOBOS/TACTICUS only');
  assert.notEqual(C.formationBlockReason(env(), 1, 'U_MARNEUS_CALGAR_A', 'thunderhawk_insertion', 'U_REDEMPTOR_DREADNOUGHT_A'), '', 'refused for an ineligible unit');
  assert.ok(!unitHasDeepStrike(ctx, S, 'U_INTERCESSOR_SQUAD_A'), 'no Deep Strike before');
  assert.equal(C.formationBlockReason(env(), 1, 'U_MARNEUS_CALGAR_A', 'thunderhawk_insertion', 'U_INTERCESSOR_SQUAD_A'), '', 'valid for an Intercessor Squad');
  applyStateChanges(S, C.formationDiffs(env(), 'U_MARNEUS_CALGAR_A', 'thunderhawk_insertion', 'U_INTERCESSOR_SQUAD_A').diffs);
  assert.ok(unitHasDeepStrike(ctx, S, 'U_INTERCESSOR_SQUAD_A'), 'Thunderhawk Insertion: Deep Strike');
  assert.notEqual(C.formationBlockReason(env(), 1, 'U_MARNEUS_CALGAR_A', 'thunderhawk_insertion', 'U_HELLBLASTER_SQUAD_A'), '', 'used once');
  assert.ok(!unitHasScout(ctx, S, 'U_HELLBLASTER_SQUAD_A'), 'no Scouts before');
  applyStateChanges(S, C.formationDiffs(env(), 'U_CAANOK_VAR_A', 'cerebrex_logic_engine', 'U_HELLBLASTER_SQUAD_A').diffs);
  assert.ok(unitHasScout(ctx, S, 'U_HELLBLASTER_SQUAD_A') && scoutDistance(ctx, S, 'U_HELLBLASTER_SQUAD_A') === 6.0, 'Cerebrex Logic Engine: Scouts 6"');
  assert.deepEqual(C.formationChoices(env(), 1), {}, 'no further choices');
  fresh(P_FORM);
  const pick = C.aiFormationPick(env(), 'U_MARNEUS_CALGAR_A', 'thunderhawk_insertion');
  assert.ok(pick !== '' && !unitHasDeepStrike(ctx, S, pick), `AI pick: ${pick}`);
});

// ---------------------------------------------------------------------------
test('22. Spear of Chogoris, Skilled Riders', () => {
  fresh(P_MOV);
  place('U_OUTRIDER_SQUAD_A', 10, 10);
  place('U_SUBODEN_KHAN_A', 10, 12);
  assert.ok(!hasEffectAdvanceAndCharge(U('U_OUTRIDER_SQUAD_A'), env()), 'Outriders alone');
  attach('U_SUBODEN_KHAN_A', 'U_OUTRIDER_SQUAD_A');
  assert.ok(hasEffectAdvanceAndCharge(U('U_OUTRIDER_SQUAD_A'), env()), 'Spear: advance and charge');
  assert.ok(hasEffectAdvanceAndShoot(U('U_OUTRIDER_SQUAD_A'), env()), 'Spear: ranged [ASSAULT]');
  assert.equal(C.rollBonus(env(), 'U_OUTRIDER_SQUAD_A').bonus, 0, 'no roll bonus without the assault doctrine');
  flags('U_SUBODEN_KHAN_A').sw11e_doctrine = 'assault';
  assert.equal(C.rollBonus(env(), 'U_OUTRIDER_SQUAD_A').bonus, 1, 'assault doctrine: +1');
  transition(P_CMD, P_MOV);
  assert.ok(flags('U_OUTRIDER_SQUAD_A').ork11e_mobile && flags('U_SUBODEN_KHAN_A').ork11e_mobile, 'Skilled Riders: Mobile');
  detach('U_SUBODEN_KHAN_A', 'U_OUTRIDER_SQUAD_A');
  transition(P_MOV, P_SHOOT);
  assert.ok(!flags('U_OUTRIDER_SQUAD_A').ork11e_mobile && flags('U_SUBODEN_KHAN_A').ork11e_mobile, 'Skilled Riders: removed from the bodyguard');
});

// ---------------------------------------------------------------------------
test('23. Captain of the Honour Guard, Honour or Death, Blackwing Mantle, Veiling Smoke', () => {
  fresh(P_CHG, 2);
  assert.equal(attachmentRole(env(), U('U_CATO_SICARIUS_A')), 'support', 'Calgar in the army -> Support');
  for (const m of U('U_MARNEUS_CALGAR_A').models) m.alive = false;
  assert.equal(attachmentRole(env(), U('U_CATO_SICARIUS_A')), 'leader', 'no Calgar -> Leader');
  for (const m of U('U_MARNEUS_CALGAR_A').models) m.alive = true;
  const base = previewCpCost(ctx, S, 1, 'heroic_intervention_11e', 'U_INTERCESSOR_SQUAD_A');
  assert.equal(previewCpCost(ctx, S, 1, 'heroic_intervention_11e', 'U_CATO_SICARIUS_A'), Math.max(base - 1, 0), 'Honour or Death: -1 CP');
  assert.ok(C.stratagemOverride(env(), 1, 'heroic_intervention_11e', 'U_AETHON_SHAAN_A').applies && previewCpCost(ctx, S, 1, 'heroic_intervention_11e', 'U_AETHON_SHAAN_A') === Math.max(base - 1, 0), 'Blackwing Mantle');
  flags('U_AETHON_SHAAN_A').sm11e_abc_blackwing_stamp = C.phaseKey(env());
  assert.ok(!C.stratagemOverride(env(), 1, 'heroic_intervention_11e', 'U_AETHON_SHAAN_A').applies, 'Blackwing Mantle: once per phase');
  phase(P_SHOOT, 2);
  const sbase = previewCpCost(ctx, S, 1, 'smokescreen_11e', 'U_INTERCESSOR_SQUAD_A');
  assert.equal(previewCpCost(ctx, S, 1, 'smokescreen_11e', 'U_RHINO_A'), Math.max(sbase - 1, 0), 'Veiling Smoke: -1 CP');
  const ov = C.stratagemOverride(env(), 1, 'smokescreen_11e', 'U_RHINO_A');
  assert.ok(ov.applies && ov.source === 'Veiling Smoke', 'Veiling Smoke: override');
  flags('U_RHINO_A').sm11e_abc_veiling_smoke_stamp = C.phaseKey(env());
  assert.ok(!C.stratagemOverride(env(), 1, 'smokescreen_11e', 'U_RHINO_A').applies, 'Veiling Smoke: once per phase');
  assert.ok(!C.stratagemOverride(env(), 1, 'smokescreen_11e', 'U_REPULSOR_A').applies, 'not on another unit');
});

// ---------------------------------------------------------------------------
test('24. Tempormortis, Trifold Path of Shadow', () => {
  fresh(P_FIGHT);
  assert.ok(!isFightsFirst(moveEnv(), U('U_INTERCESSOR_SQUAD_A')), 'Intercessors alone');
  attach('U_JUDICIAR_A', 'U_INTERCESSOR_SQUAD_A');
  assert.ok(isFightsFirst(moveEnv(), U('U_INTERCESSOR_SQUAD_A')) && isFightsFirst(moveEnv(), U('U_JUDICIAR_A')), 'Tempormortis: the Attached unit');
  place('U_KAYVAAN_SHRIKE_A', 10, 10);
  assert.ok(hasStealthAbilityEnv(env(), U('U_KAYVAAN_SHRIKE_A')), 'Trifold: Stealth');
  attach('U_KAYVAAN_SHRIKE_A', 'U_ASSAULT_INTERCESSOR_SQUAD_A');
  assert.ok(hasStealthAbilityEnv(env(), U('U_ASSAULT_INTERCESSOR_SQUAD_A')), 'Trifold: the Attached unit');
  assert.ok(C.detectionRangeBonus(env(), U('U_KAYVAAN_SHRIKE_A')) === -3.0 && C.detectionRangeBonus(env(), U('U_INTERCESSOR_SQUAD_A')) === 0.0, 'Trifold: -3" detection range');
});

// ---------------------------------------------------------------------------
test('25. Aquilon Optics, Total Obliteration', () => {
  fresh(P_SHOOT);
  place('U_GLADIATOR_LANCER_A', 10, 10);
  place('U_DEFF_DREAD_A', 10, 30);
  place('U_BOYZ_B', 20, 30);
  mods('U_GLADIATOR_LANCER_A', 'U_DEFF_DREAD_A', false);
  let pt = flags('U_GLADIATOR_LANCER_A').cus11e_prime_target;
  assert.ok(pt && pt.hit && pt.wound && pt.damage, `vs a VEHICLE: ${JSON.stringify(pt)}`);
  mods('U_GLADIATOR_LANCER_A', 'U_BOYZ_B', false);
  assert.ok(!Object.hasOwn(flags('U_GLADIATOR_LANCER_A'), 'cus11e_prime_target'), 'vs INFANTRY: none');
  mods('U_GLADIATOR_LANCER_A', 'U_DEFF_DREAD_A', false);
  // CustodesCodex11e.single_reroll_spend_diffs(uid, "hit") (3.3, not ported): its write.
  applyStateChanges(S, [{ op: 'set', path: 'units.U_GLADIATOR_LANCER_A.flags.cus11e_prime_target.hit', value: false }]);
  mods('U_GLADIATOR_LANCER_A', 'U_BOYZ_B', false);
  mods('U_GLADIATOR_LANCER_A', 'U_DEFF_DREAD_A', false);
  pt = flags('U_GLADIATOR_LANCER_A').cus11e_prime_target ?? {};
  assert.ok(!(pt.hit ?? true) && pt.wound, `a spent re-roll stays spent: ${JSON.stringify(pt)}`);
  transition(P_SHOOT, P_CHG);
  assert.ok(!Object.hasOwn(flags('U_GLADIATOR_LANCER_A'), 'cus11e_prime_target'), 'expires at the end of the phase');
  // The projection is written through the core applier on the board that holds each unit
  // (GODOT DEFECT Z5-C1's writes, freeze-safe): a query on a scratch copy cannot reach the live board.
  {
    const live = JSON.stringify(S);
    const scratch = scratchState(S) as Obj;
    assert.ok(!Object.hasOwn(flags('U_GLADIATOR_LANCER_A'), 'cus11e_prime_target'), 'setup: no grant on the live unit');
    ork11eAbMods({ ctx, state: scratch }, scratch.units.U_GLADIATOR_LANCER_A, scratch.units.U_DEFF_DREAD_A, { name: '', type: 'Ranged', range: 24, keywords: [] }, false, scratch);
    assert.ok(isDictLike(scratch.units.U_GLADIATOR_LANCER_A.flags.cus11e_prime_target), 'vs a VEHICLE on the scratch: the grant is projected there');
    assert.equal(JSON.stringify(S), live, 'a query on scratchState(S) leaves the live state untouched');
    // A shooting-style board copy (the attacker's own unit copy): both the board unit and the live unit get the projection (Godot mirrors it).
    const bu = structuredClone(S.units.U_GLADIATOR_LANCER_A);
    const board = { ...S, units: { ...S.units, U_GLADIATOR_LANCER_A: bu } };
    ork11eAbMods(env(), bu, U('U_DEFF_DREAD_A'), { name: '', type: 'Ranged', range: 24, keywords: [] }, false, board);
    assert.ok(isDictLike(board.units.U_GLADIATOR_LANCER_A.flags.cus11e_prime_target) && isDictLike(flags('U_GLADIATOR_LANCER_A').cus11e_prime_target), 'vs a VEHICLE: the board copy and the live unit carry the grant');
  }
  // (The 30-seed Aquilon A/B resolution check is NOT PORTED: the resolver consumes
  // cus11e_prime_target only through CustodesCodex11e.auto_single_reroll_hit /
  // _wound / _damage, the Custodes stratagem hooks of item 3.3 (session Z4).)
  const rng = new GodotRng(1n);
  const low = { value: 1, rolled: true };
  const ERA = U('U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A');
  assert.ok(Object.hasOwn(C.rerollDamage(env(), low, 'D6', ERA, rng, false), 'sm11e_reroll_from'), 'a low damage roll is re-rolled');
  assert.ok(!Object.hasOwn(C.rerollDamage(env(), { value: 5, rolled: true }, 'D6', ERA, rng, false), 'sm11e_reroll_from'), 'above average kept');
  assert.ok(!Object.hasOwn(C.rerollDamage(env(), low, 'D6', ERA, rng, true), 'sm11e_reroll_from') && !Object.hasOwn(C.rerollDamage(env(), low, 'D6', U('U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A'), rng, false), 'sm11e_reroll_from'), 'never melee, never another unit');
  assert.ok(!Object.hasOwn(C.rerollDamage(env(), { value: 2, rolled: false }, '2', ERA, rng, false), 'sm11e_reroll_from'), 'a fixed value is not a roll');
  place('U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A', 10, 20);
  const mr = weapon('U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A', 'melta rifle', false);
  let on = 0;
  let off = 0;
  for (let sd = 500; sd < 540; sd++) {
    const b1 = structuredClone(S);
    const b2 = structuredClone(S);
    b2.units.U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A.meta.abilities = b2.units.U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A.meta.abilities.filter((a: unknown) => abilityName(a) !== 'Total Obliteration');
    on += Math.trunc(Number(shoot(b1, 'U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A', mr, 'U_DEFF_DREAD_A', sd).res.damage_applied ?? 0));
    off += Math.trunc(Number(shoot(b2, 'U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A', mr, 'U_DEFF_DREAD_A', sd).res.damage_applied ?? 0));
  }
  assert.ok(on >= off, `Total Obliteration A/B (40 seeds): ${on} vs ${off}`);
});

// ---------------------------------------------------------------------------
test('26. Raise the Banner, Honour of the Company', () => {
  fresh(P_MOV);
  const op = objPos(0);
  const oid = String(SWC.objectives(S)[0].id);
  place('U_ANCIENT_A', op.x, op.y);
  assert.equal(modelOc(U('U_ANCIENT_A'), U('U_ANCIENT_A').models[0], ctx, S), Number(U('U_ANCIENT_A').meta.stats.objective_control) + 1, 'Honour of the Company: +1 OC');
  attach('U_ANCIENT_A', 'U_INTERCESSOR_SQUAD_A');
  place('U_INTERCESSOR_SQUAD_A', op.x - 3, op.y + 1);
  assert.equal(modelOc(U('U_INTERCESSOR_SQUAD_A'), U('U_INTERCESSOR_SQUAD_A').models[0], ctx, S), Number(U('U_INTERCESSOR_SQUAD_A').meta.stats.objective_control) + 1, 'the Attached unit too');
  applyStateChanges(S, checkAllObjectives(S, ctx).changes);
  assert.equal(SWC.objectiveController(S, oid), 1, 'P1 controls the objective');
  assert.ok(!isObjectiveSecured(S, oid).secured, 'not secured before');
  applyStateChanges(S, C.onMovementPhaseEnd(env(), 1));
  assert.ok(isObjectiveSecured(S, oid).secured && isObjectiveSecured(S, oid).player === 1, 'Raise the Banner: secured');
  applyStateChanges(S, clearStickyObjectivesForPlayer(S, 1));
  applyStateChanges(S, C.onMovementPhaseEnd(env(), 2));
  assert.ok(!isObjectiveSecured(S, oid).secured, "not at the end of the opponent's Movement phase");
  flags('U_ANCIENT_A').battle_shocked = true;
  applyStateChanges(S, C.onMovementPhaseEnd(env(), 1));
  assert.ok(!isObjectiveSecured(S, oid).secured, 'not while battle-shocked');
});

// ---------------------------------------------------------------------------
test('27. Strategium Command (redeploy_entry hook; FactionAbilityManager 2.8 not ported)', () => {
  fresh(P_FORM);
  place('U_WARDENS_OF_ULTRAMAR_A', 10, 5);
  place('U_INTERCESSOR_SQUAD_A', 14, 5);
  const e = ctx.codex.first('redeploy_entry', env(), 1) as Obj;
  assert.equal(e.name, 'Strategium Command', JSON.stringify(e));
  assert.ok(e.ignore_reserve_cap && JSON.stringify(e.keywords) === '["ADEPTUS ASTARTES"]', 'ADEPTUS ASTARTES units, ignoring the reserves cap');
});

// ---------------------------------------------------------------------------
test('28. gating', () => {
  fresh(P_FIGHT);
  const copy = structuredClone(U('U_KOR_SARRO_KHAN_A'));
  copy.id = 'X_KOR';
  copy.owner = 2;
  S.units.X_KOR = copy;
  place('X_KOR', 10, 10);
  place('U_WARBOSS_A', 10, 11.3);
  assert.ok(!C.has(env(), copy, 'trophy_taker') && !names(mods('X_KOR', 'U_WARBOSS_A', true)).includes('Trophy Taker'), 'an M4c datasheet in a non-Space Marine army has no codex ability');
  delete S.units.X_KOR;
  ctx = smCtx({ settings: { ...ctx.settings, offersSuppressed: true } });
  phase(P_CMD);
  place('U_CAPTAIN_ON_BIKE_A', 10, 40);
  assert.deepEqual(C.windowOffers(env(), 1, 'phase_start', { phase: 'command' }), [], 'offers suppressed -> no cards');
  setTestSeed(424242);
  assert.deepEqual(C.phaseStartEntries(env(), P_CMD).map((e) => e.player), [1], 'phase_start_entries: queued for P1');
});

// ---------------------------------------------------------------------------
test('29. AI (scores and ai_variant; AIDecisionMaker is Phase 4)', () => {
  fresh(P_CMD);
  place('U_CAPTAIN_ON_BIKE_A', 10, 40);
  place('U_BOYZ_B', 10, 50);
  const offers = getAllWindowOffers(ctx, S, 1, 'phase_start', { phase: 'command' }) as unknown as Obj[];
  const sa = offers.find((o) => o.stratagem_id === sid('strategic_acumen')) ?? {};
  const t = (sa.targets ?? [])[0] ?? {};
  assert.ok((SWC.DOCTRINES as readonly string[]).includes(t.ai_variant) && C.aiScore(env(), 1, sid('strategic_acumen'), t.unit_id, 'phase_start', {}) >= 1.0, `Strategic Acumen card with an AI doctrine: ${JSON.stringify(t)}`);
  assert.ok(['assault', 'devastator'].includes(C.aiDoctrine(env(), 'U_CAPTAIN_ON_BIKE_A')), 'AI doctrine pick');
  assert.ok(use(1, 'strategic_acumen', t.unit_id, 'phase_start', { phase: 'command' }, '', t.ai_variant).success, "the AI's choice is a legal use");
  fresh(P_SHOOT);
  place('U_VULKAN_HE_STAN_A', 10, 10);
  place('U_DEFF_DREAD_A', 10, 25);
  flags('U_VULKAN_HE_STAN_A')[C.F_SEEKER_OBJ] = String(SWC.objectives(S)[0].id);
  assert.equal(secondaryIds(offer(1, 'phase_start', { phase: 'shooting' }, 'forgefather'), 'U_VULKAN_HE_STAN_A')[0], 'U_DEFF_DREAD_A', 'Forgefather: the VEHICLE first');
  fresh(P_FIGHT);
  place('U_CAPTAIN_TITUS_A', 10, 10);
  place('U_BOYZ_B', 30, 30);
  place('U_WARBOSS_A', 10, 11.3);
  assert.ok(C.aiScore(env(), 1, sid('righteous_fury'), 'U_CAPTAIN_TITUS_A', 'unit_selected_to_fight', {}) >= 1.0, 'Righteous Fury vs an engaged CHARACTER');
  assert.ok(C.aiScore(env(), 1, sid('purgation_run'), '', '', {}) === 0.0 && C.aiScore(env(), 1, sid('glory_of_ultramar'), '', '', {}) === 0.0, 'repositioning cards score 0');
  fresh(P_FIGHT, 2);
  place('U_KAYVAAN_SHRIKE_A', 2, 2);
  place('U_BOYZ_B', 40, 58);
  assert.ok(C.aiScore(env(), 1, sid('echo_of_the_ravenspire'), 'U_KAYVAAN_SHRIKE_A', 'fight_phase_end', {}) >= 1.0, 'Echo of the Ravenspire');
});

test('registration: every SMAbilitiesC impl in HOOK_SPECS is registered', () => {
  const reg = C.registerSmAbilitiesC(new CodexHooks());
  const want = Object.entries(HOOK_SPECS).filter(([, s]) => (s.impls as readonly string[]).some((i) => i.includes('/SMAbilitiesC.gd:'))).map(([n]) => n).sort();
  const got = want.filter((n) => reg.sources(n as never).some((s) => s.startsWith('SMAbilitiesC.')));
  assert.deepEqual(got, want);
});
