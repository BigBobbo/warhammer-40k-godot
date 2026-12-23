// Codex: Orks (11e) datasheet abilities — passive combat modifiers and the
// movement / charge / keyword-style passives (OrkAbilities11e.gd:286-322,
// 643-1126, 1184-1280):
//   attack_mods (attacker side), defence_mods / defence_mods_now (target side),
//   incoming_wound_penalty, charge / advance / move modifiers, Madcap
//   Artillery debuffs, conditional Lone Operative, detection range, Burna Bomb
//   (cannot be hidden), Drive-by Skorchin' (no Fire Overwatch), Tramplasquig
//   Charge (-1 CP), Never Too Busy to Fight, Get Out da Way!, Full Throttle
//   engines, Shokk-boosta, battle-shock rolls, strategic-reserves diffs.
//
// attack_mods: Godot ends with `_enh().merge_attack_mods(m, ...)` (WP-O5);
// the engine site (src/attack/faction.ts ork11eAbMods) calls the
// `merge_attack_mods` hook itself after this one, so it is not called here.

import type { Change } from '../../core/diff.ts';
import type { DiceRng } from '../../rules/dice.ts';
import type { HookEnv } from '../hooks.ts';
import { PH, orkD6, activePlayer, battleRound, currentPhase, gbool, gint, gstr, hasKeyword, isOnBattlefield, unit, unitName, units, attachedGroupIds } from '../common.ts';
import type { Dict } from '../common.ts';
import { group, groupHas, groupHasKeyword, groupHeadId, groupRiledUp, has, hasId } from './abilities.ts';
import { mergeAttackMods } from './enhancements.ts';
import {
  batchIsHolder,
  eachModelWithin,
  embarkedModelCount,
  friendlyHeads,
  highestToughness,
  isMonsterOrVehicleId,
  logInfo,
  unitInObjectiveRange,
  unitIsHidden,
  weaponName,
  within,
} from './abilities-helpers.ts';
import { enhConditionalLoneOperative, enhDetectionRangeBonus, enhLeadershipPenalty, enhMergeDefenceMods, enhMoveModifier } from './abilities-bridge.ts';
import {
  F_AMMO_RUNTS,
  F_BEASTSCENT,
  F_BOSS_AMMO_RUNT,
  F_BURNA_BOMBED,
  F_BUSTED,
  F_DA_JUMP_DS,
  F_ENGINE,
  F_FOUND_EM,
  F_KNOW_WOTZ,
  F_MADCAP,
  F_NO_OVERWATCH,
  F_PULSA_TARGET,
  F_ROKKIT_CHARGE,
  F_SHOKK_BOOSTA,
  F_SQUIG_COVERED,
  F_WARPATH,
  fold,
} from './abilities.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const uidOf = (u: Dict): string => gstr(u?.id ?? '');

// --- flag helpers (:292-322) ---------------------------------------------------

/** OrkAbilities11e._flag_set: set unless null or the bool false. */
export function flagSet(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === 'boolean') return v;
  return true;
}

/** OrkAbilities11e.group_flag: the first set value of `flag` on an alive component (null when none). */
export function groupFlag(state: Dict, unitId: string, flag: string): unknown {
  for (const gid of group(state, unitId)) {
    const v = dictOr(unit(state, gid).flags)[flag] ?? null;
    if (flagSet(v)) return v;
  }
  return null;
}

/** OrkAbilities11e._gf: the held unit dict's own flag first, then group_flag. */
export function gf(state: Dict, u: Dict, flag: string): unknown {
  const v = dictOr(u?.flags)[flag] ?? null;
  if (flagSet(v)) return v;
  return groupFlag(state, uidOf(u), flag);
}

// --- attack mods (:643-853) -------------------------------------------------------

/** OrkAbilities11e._empty_mods. */
export function emptyMods(): Dict {
  return {
    hit_plus: false, hit_minus: false, hit_reroll: '', ignore_hit_penalties: false,
    wound_plus: false, wound_reroll: '', ap: 0, damage: 0, strength: 0, attacks: 0,
    ws: 0, lethal: false, sustained: 0, ignores_cover: false, target_cover: false,
    hazardous: false, psychic: false, sources: [],
  };
}

export function src(m: Dict, name: string, kind: string, effect: string, note = ''): void {
  (m.sources as Dict[]).push({ name, kind, effect, note });
}

const RANK: { [k: string]: number } = { '': 0, ones: 1, failed: 2 };
export function rerollMax(a: string, b: string): string {
  return (RANK[a] ?? 0) >= (RANK[b] ?? 0) ? a : b;
}

/** OrkAbilities11e._flag_holder: the alive component whose flag is truthy, "__none__" when none. */
export function flagHolder(state: Dict, actorId: string, flag: string): string {
  for (const gid of group(state, actorId)) if (gbool(dictOr(unit(state, gid).flags)[flag] ?? false)) return gid;
  return '__none__';
}

/** OrkAbilities11e._made_ingress_this_turn. */
export function madeIngressThisTurn(state: Dict, unitId: string): boolean {
  for (const gid of group(state, unitId)) {
    const u = unit(state, gid);
    if (gint(u.owner, 0) !== activePlayer(state)) continue;
    if (gint(u.arrived_from_reserves_turn ?? -1, -1) === battleRound(state)) return true;
  }
  return false;
}

/** OrkAbilities11e._in_prophet_aura: a friendly ORKS unit within 6" of Ghazghkull's unit (or in it). */
export function inProphetAura(state: Dict, actorId: string, owner: number): boolean {
  for (const uid of Object.keys(units(state))) {
    const u = unit(state, uid);
    if (gint(u.owner, 0) !== owner || !has(state, u, 'prophet') || !isOnBattlefield(u)) continue;
    if (groupHeadId(state, uid) === groupHeadId(state, actorId)) return true;
    if (within(state, uid, actorId, 6.0)) return true;
  }
  return false;
}

/**
 * OrkAbilities11e.attack_mods as Godot returns it to a direct caller (the scenario harness's
 * static `load("res://scripts/codex/orks/OrkAbilities11e.gd").attack_mods(...)`): attackMods,
 * then OrkEnhancements11e.merge_attack_mods, except where Godot returns before its last line
 * (no actor, or the actor's group is not ORKS). The engine's own attack path keeps the two
 * hooks separate (src/attack/faction.ts ork11eAbMods).
 */
export function attackModsWithEnhancements(env: HookEnv, actorUnit: Dict, targetUnit: Dict, weaponProfile: Dict, isMelee: boolean, board: Dict = {}, bearerIds: unknown[] = []): Dict {
  const m = attackMods(env, actorUnit, targetUnit, weaponProfile, isMelee, board, bearerIds);
  const actorId = uidOf(actorUnit);
  if (actorId === '' || Object.keys(actorUnit ?? {}).length === 0 || !groupHasKeyword(env.state, actorId, 'ORKS')) return m;
  return mergeAttackMods(env.state, m, actorUnit, targetUnit, weaponProfile, isMelee, board, bearerIds);
}

/** OrkAbilities11e.attack_mods(actor_unit, target_unit, weapon_profile, is_melee, _board, bearer_ids) (without the enhancement merge: see the header). */
export function attackMods(env: HookEnv, actorUnit: Dict, targetUnit: Dict, weaponProfile: Dict, isMelee: boolean, _board: Dict = {}, bearerIds: unknown[] = []): Dict {
  const state = env.state;
  const m = emptyMods();
  const actorId = uidOf(actorUnit);
  if (actorId === '' || Object.keys(actorUnit ?? {}).length === 0) return m;
  const targetId = uidOf(targetUnit ?? {});
  const phase = currentPhase(state);
  const owner = gint(actorUnit.owner, 0);
  const ownTurn = owner === activePlayer(state);
  const flags = dictOr(actorUnit.flags);
  const charged = gbool(flags.charged_this_turn ?? false);
  const wname = weaponName(weaponProfile ?? {});
  const ranged = !isMelee;
  const ownShooting = ranged && ownTurn && phase === PH.SHOOTING;

  // --- debuffs on the attacker (any faction)
  if (gf(state, actorUnit, F_SQUIG_COVERED) !== null) {
    m.hit_minus = true;
    src(m, 'Squig Barrage', 'hit', 'minus_one', 'attacker is covered in Squigs');
  }
  const madcap = gf(state, actorUnit, F_MADCAP);
  if (ranged && isDict(madcap) && gstr(madcap.effect ?? '') === 'wobbled') {
    m.target_cover = true;
    src(m, 'Madcap Artillery (wobbled)', 'other', 'target_cover', "a wobbled unit's targets have the benefit of cover");
  }
  // --- target-side markers that help the attacker
  if (targetId !== '') {
    const bb = gf(state, targetUnit, F_BURNA_BOMBED);
    if (ranged && isDict(bb) && gint(bb.player, 0) === owner) {
      m.ignores_cover = true;
      src(m, 'Burna Bomb', 'other', 'ignores_cover', 'ranged attacks that target that unit have [IGNORES COVER]');
    }
    const busted = gf(state, targetUnit, F_BUSTED);
    if (isDict(busted) && gint(busted.player, 0) === owner && groupHasKeyword(state, actorId, 'SPEED FREEKS')) {
      m.lethal = true;
      src(m, "Bust 'Em", 'other', 'lethal_hits', 'target is busted');
    }
    const pulsa = gf(state, actorUnit, F_PULSA_TARGET);
    if (pulsa !== null && gstr(pulsa) !== '' && groupHeadId(state, gstr(pulsa)) === groupHeadId(state, targetId)) {
      m.ap += 1;
      m.lethal = true;
      src(m, 'Pulsa Rokkit', 'other', 'ap_lethal', '+1 AP and [LETHAL HITS] against the selected unit');
    }
  }
  if (!groupHasKeyword(state, actorId, 'ORKS')) return m;

  // --- flags left by activated abilities
  if (ranged && gf(state, actorUnit, F_AMMO_RUNTS) !== null) {
    m.hit_plus = true;
    src(m, 'Ammo Runts', 'hit', 'plus_one', 'used when selected to shoot');
  }
  if (ranged && batchIsHolder(actorId, flagHolder(state, actorId, F_BOSS_AMMO_RUNT), bearerIds)) {
    m.hit_plus = true;
    src(m, "Boss' Ammo Runt", 'hit', 'plus_one', "this model's ranged attacks");
  }
  if (isMelee && Object.prototype.hasOwnProperty.call(flags, F_ROKKIT_CHARGE)) {
    m.attacks += 1;
    m.strength += 1;
    m.hazardous = true;
    src(m, 'Rokkit Charge', 'other', 'a_s_hazardous', '+1 A, +1 S, [HAZARDOUS]');
  }
  const warpath = gstr(flags[F_WARPATH] ?? '');
  if (isMelee && warpath !== '') {
    m.psychic = true;
    if (warpath === 'kill_rig') {
      m.lethal = true;
      src(m, 'Warpath', 'other', 'lethal_hits', '[LETHAL HITS] and [PSYCHIC]');
    } else {
      m.wound_reroll = rerollMax(m.wound_reroll, 'ones');
      src(m, 'Warpath', 'wound', 'reroll_ones', 're-roll wound rolls of 1, [PSYCHIC]');
    }
  }
  if (gf(state, actorUnit, F_KNOW_WOTZ) !== null) {
    m.hit_plus = true;
    src(m, 'Clever Know-wotz', 'hit', 'plus_one', 'Mek-tuned vehicle');
  }
  if (targetId !== '' && gf(state, actorUnit, F_BEASTSCENT) !== null && isMonsterOrVehicleId(state, targetId)) {
    m.wound_plus = true;
    src(m, 'Beastscent', 'wound', 'plus_one', 'target is a MONSTER or VEHICLE');
  }

  // --- "this model" abilities
  if (isMelee && charged && has(state, actorUnit, 'might_is_right')) {
    m.attacks += 3;
    m.strength += 2;
    src(m, 'Might Is Right', 'other', 'a_s', '+3 A, +2 S after a charge move');
  }
  if (has(state, actorUnit, 'paired_krumpas') && wname.includes('kustom krumpa')) {
    m.hit_reroll = 'failed';
    m.wound_reroll = 'failed';
    src(m, 'Paired Krumpas', 'hit', 'reroll_failed', 'Kustom Krumpa');
    src(m, 'Paired Krumpas', 'wound', 'reroll_failed', 'Kustom Krumpa');
  }
  if (isMelee && wname.includes('butcha boyz') && has(state, actorUnit, 'fully_loaded_butchery')) {
    const fl = Math.min(22, 2 * embarkedModelCount(state, actorId));
    if (fl > 0) {
      m.attacks += fl;
      src(m, 'Fully Loaded Butchery', 'other', 'attacks', `+${fl} A (${Math.trunc(fl / 2)} embarked models)`);
    }
  }
  if (ownShooting && wname.includes('blitzkannon') && targetId !== '' && !isMonsterOrVehicleId(state, targetId) && has(state, actorUnit, 'blitz_dem_gitz')) {
    m.attacks += 6;
    src(m, 'Blitz Dem Gitz!', 'other', 'attacks', '+6 A against a non-MONSTER/VEHICLE unit');
  }

  // --- "this unit" abilities (whole Attached unit)
  const riled = groupRiledUp(state, actorId);
  let coverSrc = '';
  const COVER: { [k: string]: string } = { more_dakka: 'More Dakka', kustom_dakka: 'Kustom Dakka', nazdregs_know_wotz: "Nazdreg's Know-wotz" };
  for (const slug of ['more_dakka', 'kustom_dakka', 'nazdregs_know_wotz']) if (coverSrc === '' && groupHas(state, actorId, slug)) coverSrc = COVER[slug];
  if (ranged && coverSrc !== '') {
    m.ignores_cover = true;
    src(m, coverSrc, 'other', 'ignores_cover', 'ranged [IGNORES COVER]');
  }
  if (ranged && riled && (groupHas(state, actorId, 'more_dakka') || groupHas(state, actorId, 'even_more_dakka'))) {
    m.sustained = Math.max(m.sustained, 1);
    src(m, groupHas(state, actorId, 'more_dakka') ? 'More Dakka' : 'Even More Dakka', 'other', 'sustained_hits', 'riled up: [SUSTAINED HITS 1]');
  }
  if (isMelee && phase === PH.FIGHT && charged && groupHas(state, actorId, 'tide_of_muscle')) {
    m.lethal = true;
    src(m, 'Tide of Muscle', 'other', 'lethal_hits', 'charged this turn');
  }
  if (phase === PH.FIGHT && riled && groupHas(state, actorId, 'krumpin_time')) {
    m.hit_plus = true;
    src(m, "Krumpin' Time", 'hit', 'plus_one', 'riled up in the Fight phase');
  }
  if (targetId !== '' && groupHas(state, actorId, 'nowhere_to_hide') && unitIsHidden(env, targetId)) {
    m.hit_plus = true;
    src(m, 'Nowhere to Hide', 'hit', 'plus_one', 'target is hidden');
  }
  if (ownShooting && groupHas(state, actorId, 'deff_from_above') && madeIngressThisTurn(state, actorId)) {
    m.hit_plus = true;
    src(m, 'Deff from Above', 'hit', 'plus_one', 'made an ingress move this turn');
  }
  if (ownShooting && targetId !== '' && groupHas(state, actorId, 'strafing_run') && !groupHasKeyword(state, targetId, 'FLY')) {
    m.hit_plus = true;
    src(m, 'Strafing Run', 'hit', 'plus_one', 'target has no FLY');
  }
  if (ownShooting && targetId !== '' && groupHas(state, actorId, 'go_fer_da_weak_spot') && isMonsterOrVehicleId(state, targetId)) {
    m.wound_plus = true;
    src(m, 'Go fer da Weak Spot', 'wound', 'plus_one', 'target is a MONSTER or VEHICLE');
  }
  if (isMelee && charged && groupHas(state, actorId, 'high_speed_carnage')) {
    m.strength += 1;
    m.damage += 1;
    src(m, 'High-speed Carnage', 'other', 's_d', '+1 S and +1 D after a charge move');
  }
  if (targetId !== '' && groupHas(state, actorId, 'spiteful_power_trip') && highestToughness(state, targetId) < 7) {
    m.hit_plus = true;
    src(m, 'Spiteful Power Trip', 'hit', 'plus_one', 'target has no T7+ model');
  }
  if (ownShooting && groupHas(state, actorId, 'big_an_shooty')) {
    m.hit_reroll = rerollMax(m.hit_reroll, 'ones');
    src(m, "Big an' Shooty", 'hit', 'reroll_ones');
  }
  if (isMelee && groupHas(state, actorId, 'big_an_stompy')) {
    m.hit_reroll = rerollMax(m.hit_reroll, 'ones');
    src(m, "Big an' Stompy", 'hit', 'reroll_ones');
  }
  if (ownShooting && groupHas(state, actorId, 'mobile_arsenal')) {
    m.hit_reroll = rerollMax(m.hit_reroll, 'ones');
    src(m, 'Mobile Arsenal', 'hit', 'reroll_ones');
  }
  if (ownShooting && groupHas(state, actorId, 'finderz_keeperz') && targetId !== '' && (unitInObjectiveRange(state, actorId) || unitInObjectiveRange(state, targetId))) {
    m.ap += 1;
    src(m, 'Finderz Keeperz', 'other', 'ap', '+1 AP (within range of an objective)');
  }
  if (groupHas(state, actorId, 'walking_bastion')) {
    m.ignore_hit_penalties = true;
    src(m, 'Walking Bastion', 'hit', 'ignored', 'ignores modifiers to BS/WS and hit rolls');
  }
  if (wname.includes('scavenged shivs') && groupHas(state, actorId, 'super_runts')) {
    m.attacks += 1;
    m.ws += 1;
    m.strength += 1;
    src(m, 'Super Runts', 'other', 'a_ws_s', 'Scavenged Shivs +1 A, WS and S');
  }
  if (groupHas(state, actorId, 'dodge_dis')) {
    m.hit_plus = true;
    src(m, 'Dodge Dis!', 'hit', 'plus_one');
  }
  if (isMelee && targetId !== '' && groupHas(state, actorId, 'da_bigger_dey_iz') && isMonsterOrVehicleId(state, targetId)) {
    m.wound_reroll = 'failed';
    src(m, 'Da Bigger Dey Iz…', 'wound', 'reroll_failed', 'target is a MONSTER or VEHICLE');
  }
  if (charged && groupHas(state, actorId, 'brutal_impact')) {
    m.damage += 1;
    src(m, 'Brutal Impact', 'other', 'damage', '+1 D after a charge move');
  }
  if (isMelee && groupHas(state, actorId, 'sumfin_to_prove')) {
    m.hit_plus = true;
    src(m, "Sumfin' to Prove", 'hit', 'plus_one');
  }
  // --- auras
  if (isMelee && inProphetAura(state, actorId, owner)) {
    m.hit_plus = true;
    m.wound_plus = true;
    src(m, 'Prophet of da Great Waaagh!', 'hit', 'plus_one', 'within 6" of Ghazghkull');
    src(m, 'Prophet of da Great Waaagh!', 'wound', 'plus_one', 'within 6" of Ghazghkull');
  }
  return m;
}

// --- defence (:855-890) ----------------------------------------------------------------

/** OrkAbilities11e.defence_mods(target_unit, is_melee): {ap_worsen, damage_minus, invuln, sources} (+ the enhancement merge). */
export function defenceMods(env: HookEnv, targetUnit: Dict, isMelee: boolean): Dict {
  const state = env.state;
  const d: Dict = { ap_worsen: 0, damage_minus: 0, invuln: 0, sources: [] };
  const tid = uidOf(targetUnit ?? {});
  if (tid === '' || Object.keys(targetUnit ?? {}).length === 0) return d;
  if (!groupHasKeyword(state, tid, 'ORKS')) return d;
  if (groupHas(state, tid, 'arrogant_invulnerability')) {
    d.ap_worsen = 1;
    d.sources.push('Arrogant Invulnerability');
  }
  if (!isMelee && groupHas(state, tid, 'kustom_force_field')) {
    d.invuln = 4;
    d.sources.push('Kustom Force Field');
  }
  if (groupHas(state, tid, 'blastajet_force_field')) {
    d.invuln = d.invuln === 0 ? 5 : Math.min(d.invuln, 5);
    d.sources.push('Blastajet Force Field');
  }
  if (groupHas(state, tid, 'dread_ard')) {
    d.damage_minus = 1;
    d.sources.push("Dread 'Ard");
  } else if (!isMelee && groupHas(state, tid, 'mobile_fortress')) {
    d.damage_minus = 1;
    d.sources.push('Mobile Fortress');
  }
  return enhMergeDefenceMods(env, d, targetUnit, isMelee); // WP-O5 Blitzboss (transport 5+ InSv)
}

/** OrkAbilities11e.defence_mods_now: the Fight phase resolves melee, every other phase ranged. */
export function defenceModsNow(env: HookEnv, targetUnit: Dict): Dict {
  return defenceMods(env, targetUnit, currentPhase(env.state) === PH.FIGHT);
}

/** OrkAbilities11e.incoming_wound_penalty: Hardy Bioniks (S > T: -1 to wound). */
export function incomingWoundPenalty(state: Dict, targetUnit: Dict, strength: number, toughness: number): boolean {
  if (strength <= toughness) return false;
  const tid = uidOf(targetUnit ?? {});
  return tid !== '' && groupHas(state, tid, 'hardy_bioniks');
}

// --- movement / charge / keyword-style passives (:932-1092) --------------------------------

/** OrkAbilities11e.charge_roll_bonus(unit_id): {bonus, sources} (Trophy Hunters, Waaagh! Banner, Thundering Stampede). */
export function chargeRollBonus(state: Dict, unitId: string): { bonus: number; sources: string[] } {
  const out = { bonus: 0, sources: [] as string[] };
  if (unitId === '' || !groupHasKeyword(state, unitId, 'ORKS')) return out;
  const NM: { [k: string]: string } = { trophy_hunters: 'Trophy Hunters', waaagh_banner: 'Waaagh! Banner' };
  for (const slug of ['trophy_hunters', 'waaagh_banner']) {
    if (groupHas(state, unitId, slug)) {
      out.bonus += 1;
      out.sources.push(NM[slug]);
    }
  }
  if (groupHasKeyword(state, unitId, 'BEAST SNAGGA')) {
    const owner = gint(unit(state, unitId).owner, 0);
    for (const uid of Object.keys(units(state))) {
      const u = unit(state, uid);
      if (gint(u.owner, 0) !== owner || !has(state, u, 'thundering_stampede') || !isOnBattlefield(u)) continue;
      if (groupHeadId(state, uid) === groupHeadId(state, unitId) || within(state, uid, unitId, 6.0)) {
        out.bonus += 1;
        out.sources.push('Thundering Stampede');
        break;
      }
    }
  }
  return out;
}

/** OrkAbilities11e.advance_roll_bonus (Fuel-mixa Grot). */
export function advanceRollBonus(state: Dict, unitId: string): number {
  return unitId !== '' && groupHas(state, unitId, 'fuel_mixa_grot') ? 1 : 0;
}

/** OrkAbilities11e.move_modifier(unit): Runnin' wiv da Herd +4", Madcap "smashed" -2", + enhancements. */
export function moveModifier(env: HookEnv, u: Dict): number {
  const state = env.state;
  const uid = uidOf(u ?? {});
  if (uid === '') return 0.0;
  let mod = 0.0;
  const madcap = groupFlag(state, uid, F_MADCAP);
  if (isDict(madcap) && gstr(madcap.effect ?? '') === 'smashed') mod -= 2.0;
  if (has(state, u, 'runnin_wiv_da_herd')) {
    const bg = u.attached_to ?? null;
    if (bg !== null && gstr(bg) !== '' && hasKeyword(unit(state, gstr(bg)), 'MOUNTED')) mod += 4.0;
  }
  mod += enhMoveModifier(env, u); // WP-O5 Follow Me Ladz / Cybork Boosta / Blitzboss
  return mod;
}

/** OrkAbilities11e.cannot_take_to_skies (Madcap "grounded"). */
export function cannotTakeToSkies(state: Dict, unitId: string): boolean {
  const madcap = groupFlag(state, unitId, F_MADCAP);
  return isDict(madcap) && gstr(madcap.effect ?? '') === 'grounded';
}

/** OrkAbilities11e.leadership_penalty (Madcap "zapped" + Enhanced Runt-maw). */
export function leadershipPenalty(env: HookEnv, unitId: string): number {
  const madcap = groupFlag(env.state, unitId, F_MADCAP);
  const zapped = isDict(madcap) && gstr(madcap.effect ?? '') === 'zapped' ? 1 : 0;
  return zapped + Math.trunc(enhLeadershipPenalty(env, unitId)); // WP-O5 Enhanced Runt-maw
}

/** OrkAbilities11e.conditional_lone_operative(unit) (24.24). */
export function conditionalLoneOperative(env: HookEnv, u: Dict): boolean {
  const state = env.state;
  const uid = uidOf(u ?? {});
  if (uid === '' || !isOnBattlefield(unit(state, uid))) return false;
  if (enhConditionalLoneOperative(env, u)) return true; // WP-O5 Dreadherder
  const owner = gint(u.owner, 0);
  if (has(state, u, 'grand_warlords_ladz') || has(state, u, 'support_shokka')) {
    const exclBmsag = has(state, u, 'support_shokka');
    for (const fid of friendlyHeads(state, owner)) {
      if (groupHeadId(state, fid) === groupHeadId(state, uid) || !groupHasKeyword(state, fid, 'ORKS') || !groupHasKeyword(state, fid, 'INFANTRY')) continue;
      if (exclBmsag && groupHasKeyword(state, fid, 'BIG MEK WITH SHOKK ATTACK GUN')) continue;
      if (within(state, uid, fid, 3.0)) return true;
    }
  }
  if (has(state, u, 'boss_of_da_hunt') || has(state, u, 'beast_snagga_following')) {
    for (const fid of friendlyHeads(state, owner)) {
      if (groupHeadId(state, fid) === groupHeadId(state, uid) || !groupHasKeyword(state, fid, 'BEAST SNAGGA')) continue;
      if (groupHasKeyword(state, fid, 'MONSTER') && groupHasKeyword(state, fid, 'CHARACTER')) continue;
      if (within(state, uid, fid, 3.0)) return true;
    }
  }
  if (has(state, u, 'speednob_support')) {
    for (const fid of friendlyHeads(state, owner)) {
      if (groupHeadId(state, fid) === groupHeadId(state, uid) || !groupHasKeyword(state, fid, 'SPEED FREEKS') || groupHasKeyword(state, fid, 'WARTRAKKS')) continue;
      if (eachModelWithin(state, uid, fid, 3.0)) return true;
    }
  }
  return false;
}

/** OrkAbilities11e.grants_deep_strike: Da Jump's Deep Strike. */
export function grantsDeepStrikeAb(u: Dict): boolean {
  return gbool(dictOr(u?.flags)[F_DA_JUMP_DS] ?? false);
}

/** OrkAbilities11e.detection_range_bonus: Found 'Em! +3" (+ Extra Sneaky -3"). */
export function detectionRangeBonus(env: HookEnv, u: Dict): number {
  const uid = uidOf(u ?? {});
  if (uid === '') return 0.0;
  return (groupFlag(env.state, uid, F_FOUND_EM) !== null ? 3.0 : 0.0) + enhDetectionRangeBonus(env, u);
}

/** OrkAbilities11e.cannot_be_hidden (Burna Bomb). */
export function cannotBeHidden(state: Dict, u: Dict): boolean {
  const uid = uidOf(u ?? {});
  return uid !== '' && groupFlag(state, uid, F_BURNA_BOMBED) !== null;
}

/** OrkAbilities11e.blocks_fire_overwatch (Drive-by Skorchin'). */
export function blocksFireOverwatch(state: Dict, unitId: string): boolean {
  return unitId !== '' && groupFlag(state, unitId, F_NO_OVERWATCH) !== null;
}

/** OrkAbilities11e.stratagem_cp_discount(strat_name, target_unit_id): Tramplasquig Charge, Crushing Impact -1 CP. */
export function stratagemCpDiscount(state: Dict, stratName: string, targetUnitId: string): number {
  if (targetUnitId === '') return 0;
  if (fold(stratName) !== 'crushing impact') return 0;
  return hasId(state, targetUnitId, 'tramplasquig_charge') ? 1 : 0;
}

/** OrkAbilities11e.engaged_can_start_action (Never Too Busy to Fight). */
export function engagedCanStartAction(state: Dict, unitId: string): boolean {
  return unitId !== '' && groupHas(state, unitId, 'never_too_busy');
}

/** OrkAbilities11e.charge_moves_through_models (Get Out da Way!). */
export function chargeMovesThroughModels(state: Dict, unitId: string): boolean {
  return unitId !== '' && groupHas(state, unitId, 'get_out_da_way');
}

/** OrkAbilities11e.engine_of (Full Throttle choice). */
export function engineOf(state: Dict, unitId: string): string {
  const e = dictOr(unit(state, unitId).flags)[F_ENGINE];
  return isDict(e) ? gstr(e.engine ?? '') : '';
}

/** OrkAbilities11e.shokk_boosta_active. */
export function shokkBoostaActive(state: Dict, unitId: string): boolean {
  return unitId !== '' && groupFlag(state, unitId, F_SHOKK_BOOSTA) !== null;
}

// --- battle-shock rolls (:1094-1126) ------------------------------------------------

/** OrkAbilities11e.best_leadership (+ leadership_penalty). */
export function bestLeadership(env: HookEnv, unitId: string): number {
  let best = 99;
  for (const gid of group(env.state, unitId)) best = Math.min(best, gint(dictOr(dictOr(unit(env.state, gid).meta).stats).leadership ?? 7));
  return (best < 99 ? best : 7) + leadershipPenalty(env, unitId);
}

/** OrkAbilities11e.battle_shock_roll(unit_id, mod, rng, source): {diffs, roll, total, ld, passed}. */
export function battleShockRoll(env: HookEnv, unitId: string, mod: number, rng: DiceRng, source: string): { diffs: Change[]; roll: [number, number]; total: number; ld: number; passed: boolean } {
  const d1 = orkD6(rng);
  const d2 = orkD6(rng);
  const total = d1 + d2 + mod;
  const ld = bestLeadership(env, unitId);
  const passed = total >= ld;
  const diffs: Change[] = [];
  if (!passed) for (const gid of group(env.state, unitId)) diffs.push({ op: 'set', path: `units.${gid}.flags.battle_shocked`, value: true } as Change);
  const modTxt = mod !== 0 ? ` ${mod >= 0 ? '+' : ''}${mod}` : '';
  logInfo(env, `OrkAbilities11e: ${source} — ${unitName(env.state, unitId)} battle-shock roll ${d1}+${d2}${modTxt} = ${total} vs Ld ${ld}+: ${passed ? 'passed' : 'FAILED (battle-shocked)'}`);
  return { diffs, roll: [d1, d2], total, ld, passed };
}

/** OrkAbilities11e.clear_battle_shock_diffs. */
export function clearBattleShockDiffs(state: Dict, unitId: string): Change[] {
  const diffs: Change[] = [];
  for (const gid of group(state, unitId)) if (gbool(dictOr(unit(state, gid).flags).battle_shocked ?? false)) diffs.push({ op: 'set', path: `units.${gid}.flags.battle_shocked`, value: false } as Change);
  return diffs;
}

/** OrkAbilities11e.strategic_reserves_diffs (status 7, reserve_type, positions wiped). */
export function strategicReservesDiffs(state: Dict, unitId: string): Change[] {
  const diffs: Change[] = [];
  for (const gid of attachedGroupIds(state, unitId)) {
    const u = unit(state, gid);
    if (Object.keys(u).length === 0) continue;
    diffs.push({ op: 'set', path: `units.${gid}.status`, value: 7 } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.reserve_type`, value: 'strategic_reserves' } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.flags.repositioned_to_reserves`, value: true } as Change);
    const models: unknown[] = u.models ?? [];
    for (let i = 0; i < models.length; i++) diffs.push({ op: 'set', path: `units.${gid}.models.${i}.position`, value: null } as Change);
  }
  return diffs;
}

