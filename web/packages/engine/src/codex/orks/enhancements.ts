// Codex: Orks (11e) enhancements (checklist 3.2, OrkEnhancements11e.gd, 1723 lines):
//   basics: has / holder / bearers / owns_name                 :160-311
//   data records + list build + army validation                 :313-605
//     (the list-build half and validation live in src/data/army/listbuild/
//      ork-enhancements.ts, which the army loader calls; the hooks here
//      delegate to it with ctx.data.armyTables)
//   passive combat: merge_attack_mods, anti_threshold,
//     merge_defence_mods, range_bonus, rapid_fire_grant          :607-812
//   movement / eligibility / grants                               :814-1041
//   psychic (Warphead), leadership (Enhanced Runt-maw)            :1043-1070
//   redeploy (Kaptin's Hat)                                       :1072-1080
//   activated enhancements (window offers / use / AI score)       :1082-1393
//   shooting hooks: on_targets_confirmed, after_unit_shot         :1395-1474
//   phase transitions: expiry, Mekwaaagh! Mastermind, Surly        :1476-1631
//   Smoky Gubbinz cover                                           :1633-1723
// "enabled()" is `GameConstants.edition >= 11`: always true in the engine.
//
// Godot writes GameState in place in a few places (on_targets_confirmed,
// use / after_unit_shot via `_apply`, the phase-transition expiry). Here they
// return their writes as diffs; where later code reads the earlier writes
// (after_unit_shot, use's re-offer test, the Surly revival) a working copy
// carries them.
//
// Helpers this module needs from OrkAbilities11e that abilities.ts does not
// export yet are private copies below (marked "Ab.<name> copy").

import { gameLog } from '../../core/game-log.ts';
import { appliedView, applyChanges, cloneValue } from '../../core/diff.ts';
import type { Change } from '../../core/diff.ts';
import { add, dist, dot, lengthSq, mulS, sub, vec } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { playerDetachmentKeys } from '../../data/army/army-detachments.ts';
import * as dataEnh from '../../data/army/listbuild/ork-enhancements.ts';
import type { ArmyDataTables } from '../../data/army/data.ts';
import { hazardRolls } from '../../damage/hazardous.ts';
import { applyMortalWounds } from '../../damage/mortal-wounds.ts';
import { baseRadiusPx } from '../../geometry/bases.ts';
import { engagementRangeInches, ENGAGEMENT_RANGE_VERTICAL_INCHES } from '../../geometry/measure.ts';
import { isUnitEngaged } from '../../rules/engagement.ts';
import { modelDistancePxState } from '../../rules/state-geometry.ts';
import type { DiceRng } from '../../rules/dice.ts';
import type { CodexHooks, HookEnv } from '../hooks.ts';
import {
  PH,
  activePlayer,
  attachedGroupIds,
  battleRound,
  currentPhase,
  flagsOf,
  gbool,
  gint,
  gstr,
  hasKeyword,
  headId,
  isAlive,
  isEmbarked,
  isOnBattlefield,
  isRiledUp,
  orkD6,
  setFlagDiffs,
  targetEntry,
  turnKey,
  unit,
  unitName,
  units,
} from '../common.ts';
import type { Dict } from '../common.ts';
import { ABILITY_NAMES, ENHANCEMENT_DETACHMENT, ENHANCEMENT_NAMES } from './names.ts';
import { godotDefect } from '../../engine/defects.ts';
import {
  F_RILED,
  abilityName,
  armyUseDiff,
  armyUsedInBattle,
  fold,
  group,
  groupHasKeyword,
  groupRiledUp,
  orkUnported,
  rileUpDiffs,
  useDiff,
  usedThisPhase,
} from './abilities.ts';

export const F_DREADHERDER = 'ork11e_enh_dreadherder';
export const F_TSHOKKA = 'ork11e_enh_tshokka';
export const F_INFESTED = 'ork11e_enh_infested';
export const F_SUPA_SEL = 'ork11e_enh_supa_glowy_weapons';
export const F_SURLY = 'ork11e_enh_surly';
export const F_LIST_BUILD = 'ork11e_enh_list_build';
export const P_MORGOG = 'ork11e_enh_morgog_roll';
export const SID_PREFIX = 'ork11e_ab_enh_';
export const USE_PREFIX = 'enh_';

const PX_PER_INCH = 40.0;
const TAU = 2 * Math.PI;

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const uidOf = (u: Dict): string => gstr(u?.id ?? '');

function log(env: HookEnv | null | undefined, msg: string): void {
  env?.ctx.logger.info(`OrkEnhancements11e: ${msg}`);
}

/** OrkAbilities11e._event_log (GameEventLog.add_player_entry): core gameLog (the logger line as before + a game_log event). */
function event(env: HookEnv | null | undefined, player: number, text: string): void {
  if (env) gameLog(env.ctx, player, text, `GameEventLog P${player}: ${text}`);
}

/** Godot String.capitalize (snake_case -> "Title Case"); only reached for an unknown slug. */
function capitalize(s: string): string {
  return s
    .split('_')
    .filter((p) => p !== '')
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase())
    .join(' ');
}

export function display(slug: string): string {
  return own(dataEnh.DISPLAY, slug) ? dataEnh.DISPLAY[slug] : capitalize(slug);
}

/** OrkDetachments11e.det_key: NBSP -> space, curly apostrophes straightened, stripped, lower case. */
export function detKey(name: string): string {
  return name.replace(/\u00a0/g, ' ').replace(/\u2019/g, "'").replace(/\u2018/g, "'").trim().toLowerCase();
}

/** OrkDetachments11e.detachments_of(player): ArmyDetachments11e.player_detachment_keys. */
export function detachmentsOf(state: Dict, player: number): string[] {
  if (player <= 0) return [];
  return playerDetachmentKeys(player, dictOr(state.factions));
}

function enhNames(u: Dict): string[] {
  const out: string[] = [];
  for (const e of dictOr(u.meta).enhancements ?? []) {
    const n = typeof e === 'string' ? e : isDict(e) ? gstr(e.name ?? '') : '';
    if (n !== '') out.push(fold(n));
  }
  return out;
}

/** Slug of a printed enhancement name ("" when it is not a codex Ork one). */
export function slugOfName(enhName: string): string {
  const f = fold(enhName);
  for (const slug of Object.keys(ENHANCEMENT_NAMES)) if (ENHANCEMENT_NAMES[slug] === f) return slug;
  return '';
}

/**
 * OrkEnhancements11e.has(u, slug, det): `u` carries the codex enhancement and
 * it is in force (an ORKS unit whose owner's detachments list it). `det`
 * overrides the owner's detachments (one name or an array).
 */
export function has(state: Dict, u: Dict, slug: string, det: unknown = ''): boolean {
  if (!isDict(u)) return false;
  // Perf (hot: conditionalLoneOperative per targeting check): no enhancement at all — the
  // common case — answers false before the name folding below (same answer: enhNames is empty).
  const list = dictOr(u.meta).enhancements;
  if (list === undefined || list === null || (Array.isArray(list) && list.length === 0)) return false;
  if (Object.keys(u).length === 0 || !own(ENHANCEMENT_NAMES, slug)) return false;
  if (!enhNames(u).includes(ENHANCEMENT_NAMES[slug])) return false;
  if (!hasKeyword(u, 'ORKS')) return false;
  let dets: string[];
  if (Array.isArray(det)) dets = det.map((d) => detKey(gstr(d)));
  else if (gstr(det) !== '') dets = [detKey(gstr(det))];
  else dets = detachmentsOf(state, gint(u.owner, 0));
  return dets.includes(ENHANCEMENT_DETACHMENT[slug]);
}

export function hasId(state: Dict, unitId: string, slug: string): boolean {
  return has(state, unit(state, unitId), slug);
}

export function holder(state: Dict, unitId: string, slug: string): string {
  for (const gid of group(state, unitId)) if (has(state, unit(state, gid), slug)) return gid;
  return '';
}

export function groupHas(state: Dict, unitId: string, slug: string): boolean {
  return unitId !== '' && holder(state, unitId, slug) !== '';
}

/** UnitAbilityManager hook: the 10e name-keyed rows skip a name this module implements for this unit. */
export function ownsName(state: Dict, u: Dict, enhName: string): boolean {
  const slug = slugOfName(enhName);
  return slug !== '' && has(state, u, slug);
}

/** Units of `player` (0 = any) carrying `slug`, in state order. */
export function bearers(state: Dict, slug: string, player = 0): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(units(state))) {
    const u = unit(state, uid);
    if (player > 0 && gint(u.owner, 0) !== player) continue;
    if (has(state, u, slug)) out.push(uid);
  }
  return out;
}

function phaseKey(state: Dict): string {
  return `${battleRound(state)}:${activePlayer(state)}:${currentPhase(state)}`;
}

function aliveModels(u: Dict): number {
  let n = 0;
  for (const m of u.models ?? []) if (gbool(dictOr(m).alive ?? true)) n += 1;
  return n;
}

function groupAliveModels(state: Dict, unitId: string): number {
  let n = 0;
  for (const gid of group(state, unitId)) n += aliveModels(unit(state, gid));
  return n;
}

function isMv(state: Dict, unitId: string): boolean {
  return groupHasKeyword(state, unitId, 'MONSTER') || groupHasKeyword(state, unitId, 'VEHICLE');
}

function isAttached(u: Dict): boolean {
  const at = u.attached_to;
  if (at !== null && at !== undefined && gstr(at) !== '') return true;
  return (dictOr(u.attachment_data).attached_characters ?? []).length > 0;
}

function embarkedUnitIds(state: Dict, transportId: string): string[] {
  const out: string[] = [];
  for (const eid of dictOr(unit(state, transportId).transport_data).embarked_units ?? []) {
    const e = gstr(eid);
    if (e === '') continue;
    out.push(e);
    for (const cid of dictOr(unit(state, e).attachment_data).attached_characters ?? []) if (!out.includes(gstr(cid))) out.push(gstr(cid));
  }
  return out;
}

// --- Ab.* copies (OrkAbilities11e.gd) ---------------------------------------------

/** Ab.head_id: head (bodyguard) id of the Attached unit containing `unitId`. */
function abHeadId(state: Dict, unitId: string): string {
  const g = attachedGroupIds(state, unitId);
  return g.length > 0 ? g[0] : unitId;
}

/** Ab._flag_set: null and bool false are unset. */
function flagSet(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === 'boolean') return v;
  return true;
}

/** Ab.group_flag. */
export function groupFlag(state: Dict, unitId: string, flag: string): unknown {
  for (const gid of group(state, unitId)) {
    const v = dictOr(unit(state, gid).flags)[flag];
    if (flagSet(v)) return v;
  }
  return null;
}

/** Ab._gf: the caller's unit dict first, then the live group. */
function gf(state: Dict, u: Dict, flag: string): unknown {
  const v = dictOr(u.flags)[flag];
  if (flagSet(v)) return v;
  return groupFlag(state, uidOf(u), flag);
}

/** Ab._models_of: alive, placed models of the Attached unit (board units when given). */
function modelsOf(state: Dict, unitId: string, board: Dict = {}): Dict[] {
  const out: Dict[] = [];
  const all = Object.keys(board).length > 0 ? dictOr(board.units) : units(state);
  for (const gid of group(state, unitId)) {
    const u = own(all, gid) ? dictOr(all[gid]) : unit(state, gid);
    for (const m of u.models ?? []) if (gbool(m.alive ?? true) && m.position !== null && m.position !== undefined) out.push(m);
  }
  return out;
}

/** Ab.dist_in / within. */
function abWithin(state: Dict, aId: string, bId: string, inches: number): boolean {
  let best = Infinity;
  for (const ma of modelsOf(state, aId)) for (const mb of modelsOf(state, bId)) best = Math.min(best, modelDistancePxState(ma, mb) / PX_PER_INCH);
  return best <= inches + 0.001;
}

/** Ab._friendly_heads / _enemy_heads. */
function heads(state: Dict, player: number, friendly: boolean): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(units(state))) {
    const u = unit(state, uid);
    if ((gint(u.owner, 0) === player) !== friendly || !isOnBattlefield(u, state)) continue;
    if (abHeadId(state, uid) !== uid) continue;
    out.push(uid);
  }
  return out;
}

/** Measurement.is_in_engagement_range_shape_aware on two state models (px). */
function modelsEngaged(ma: Dict, mb: Dict): boolean {
  if (modelDistancePxState(ma, mb) > engagementRangeInches(11) * PX_PER_INCH) return false;
  return Math.abs(Number(ma.elevation ?? 0.0) - Number(mb.elevation ?? 0.0)) <= ENGAGEMENT_RANGE_VERTICAL_INCHES;
}

/** Ab._units_engaged: any model of one Attached unit within engagement range of the other's. */
function unitsEngaged(state: Dict, aId: string, bId: string): boolean {
  for (const ma of modelsOf(state, aId)) for (const mb of modelsOf(state, bId)) if (modelsEngaged(ma, mb)) return true;
  return false;
}

/** unitsEngaged with the models' positions read on `board` (a hypothetical state: the Z1-E1 fix). */
function unitsEngagedOn(state: Dict, aId: string, bId: string, board: Dict): boolean {
  for (const ma of modelsOf(state, aId, board)) for (const mb of modelsOf(state, bId, board)) if (modelsEngaged(ma, mb)) return true;
  return false;
}

/** Ab._bearer_unit_id. */
export function bearerUnitId(actorId: string, bearer: unknown): string {
  const b = gstr(bearer);
  if (b.indexOf('@') > 0) return actorId;
  const c = b.indexOf(':');
  if (c > 0) return b.slice(0, c);
  return actorId;
}

/** Ab._batch_is_holder. */
function batchIsHolder(actorId: string, holderId: string, bearerIds: readonly unknown[]): boolean {
  if (bearerIds.length === 0) return actorId === holderId;
  for (const b of bearerIds) if (bearerUnitId(actorId, b) !== holderId) return false;
  return true;
}

/** Ab._reroll_max. */
function rerollMax(a: string, b: string): string {
  const rank: Dict = { '': 0, ones: 1, failed: 2 };
  return gint(rank[a] ?? 0) >= gint(rank[b] ?? 0) ? a : b;
}

/** Ab._unit_options. */
function unitOptions(state: Dict, ids: readonly string[], prompt: string): Dict {
  return { kind: 'unit', prompt, options: ids.map((uid) => ({ id: uid, label: unitName(state, uid) })) };
}

/** Ab.REOFFER_WINDOWS / REOFFER_IF_ABILITY_LEFT (OrkAbilities11e.gd:1935-1939). */
const REOFFER_WINDOWS = ['battle_shock_step_start', 'movement_phase_start', 'movement_phase_end', 'fight_phase_end'];
const REOFFER_IF_ABILITY_LEFT = ['unit_selected_to_shoot', 'unit_selected_to_move', 'unit_ended_normal_move', 'unit_has_shot'];

// --- data records (:313-358) ---------------------------------------------------------

/** The army data tables (ctx.data.armyTables): Godot reads data/40kdc enhancements/detachments json. */
function armyTables(env: HookEnv): ArmyDataTables {
  const t = env.ctx.data.armyTables as ArmyDataTables | undefined;
  if (t === undefined || t === null) orkUnported('OrkEnhancements11e.codex_records', 'ctx.data.armyTables (data/40kdc enhancements + detachments) not injected');
  return t;
}

/** {det_key: [codex enhancement records]} (OrkEnhancements11e.codex_records). */
export function codexRecords(t: ArmyDataTables): Map<string, Dict[]> {
  return dataEnh.codexRecords(t);
}

/** The codex record of `enhName` in detachment `det` ({} when not listed). */
export function record(t: ArmyDataTables, det: string, enhName: string): Dict {
  return dataEnh.record(t, det, enhName);
}

// --- list build / validation hooks (:360-605; ported in src/data/army/listbuild) -------

/** apply_list_build(unit_id, unit, detachment): mutates the army-file unit in place, returns the applied slugs. */
export function applyListBuild(t: ArmyDataTables, unitId: string, u: Dict, detachment: unknown): string[] {
  const dets = Array.isArray(detachment) ? detachment.map((d) => gstr(d)) : gstr(detachment) !== '' ? [gstr(detachment)] : [];
  return dataEnh.applyListBuild(t, unitId, u, dets);
}

export function ownsArmyValidation(t: ArmyDataTables, army: Dict): boolean {
  return dataEnh.ownsArmyValidation(t, army);
}

export function validateArmy(t: ArmyDataTables, army: Dict): { errors: string[]; warnings: string[]; choices: number } {
  return dataEnh.validateArmy(t, army);
}

export function bearerProblem(rec: Dict, u: Dict): string {
  return dataEnh.bearerProblem(rec, u);
}

export function weaponFromRecord(gw: Dict): Dict {
  return dataEnh.weaponFromRecord(gw);
}

// --- passive combat (:607-812) ----------------------------------------------------------

function src(m: Dict, name: string, kind: string, effect: string, note = ''): void {
  (m.sources as Dict[]).push({ name, kind, effect, note });
}

function isBearerBatch(actorId: string, holderId: string, bearerIds: readonly unknown[], isMelee: boolean): boolean {
  if (holderId === '') return false;
  if (isMelee) return actorId === holderId;
  return batchIsHolder(actorId, holderId, bearerIds);
}

function quickHasAny(state: Dict, actorId: string): boolean {
  for (const gid of group(state, actorId)) {
    const u = unit(state, gid);
    if ((dictOr(u.meta).enhancements ?? []).length > 0) return true;
    const fl = dictOr(u.flags);
    if (own(fl, F_DREADHERDER) || own(fl, F_TSHOKKA)) return true;
  }
  return false;
}

function bigMekEmbarked(state: Dict, transportId: string): boolean {
  for (const eid of embarkedUnitIds(state, transportId)) {
    const e = unit(state, eid);
    if (!isAlive(e)) continue;
    if (hasKeyword(e, 'BIG MEK') || gstr(dictOr(e.meta).name ?? '').toLowerCase().startsWith('big mek')) return true;
  }
  return false;
}

/**
 * OrkEnhancements11e.merge_attack_mods(m, actor, target, weapon, is_melee,
 * board, bearer_ids): merged into OrkAbilities11e.attack_mods' result (in
 * place on `m`, which is returned).
 */
export function mergeAttackMods(state: Dict, m: Dict, actorUnit: Dict, targetUnit: Dict, weaponProfile: Dict, isMelee: boolean, _board: Dict = {}, bearerIds: readonly unknown[] = []): Dict {
  if (!isDict(actorUnit) || Object.keys(actorUnit).length === 0) return m;
  const actorId = uidOf(actorUnit);
  if (actorId === '' || !quickHasAny(state, actorId)) return m;
  if (!groupHasKeyword(state, actorId, 'ORKS')) return m;
  if (!own(m, 'anti')) m.anti = [];
  const targetId = uidOf(targetUnit);
  const wname = gstr(weaponProfile.name ?? '').toLowerCase();
  const ranged = !isMelee;
  let charged = false;
  for (const gid of group(state, actorId)) if (gbool(dictOr(unit(state, gid).flags).charged_this_turn ?? false)) charged = true;

  let h = holder(state, actorId, 'headwoppas_killchoppa');
  if (isMelee && charged && isBearerBatch(actorId, h, bearerIds, true)) {
    m.ap = gint(m.ap ?? 0) + 1;
    src(m, "Headwoppa's Killchoppa", 'other', 'ap', '+1 AP (charged this turn)');
  }
  h = holder(state, actorId, 'ferocious_show_off');
  if (isMelee && isBearerBatch(actorId, h, bearerIds, true)) {
    const fa = groupAliveModels(state, actorId) >= 11 ? 2 : 1;
    m.attacks = gint(m.attacks ?? 0) + fa;
    src(m, 'Ferocious Show-off', 'other', 'attacks', `+${fa} A (${groupAliveModels(state, actorId)} models in the unit)`);
  }
  h = holder(state, actorId, 'brutal_but_kunnin');
  if (isMelee && isBearerBatch(actorId, h, bearerIds, true)) {
    m.damage = gint(m.damage ?? 0) + 1;
    src(m, "Brutal But Kunnin'", 'other', 'damage', '+1 D');
  }
  h = holder(state, actorId, 'proper_killy');
  if (h !== '' && isBearerBatch(actorId, h, bearerIds, isMelee)) {
    m.hit_reroll = rerollMax(gstr(m.hit_reroll ?? ''), 'ones');
    src(m, 'Proper Killy', 'hit', 'reroll_ones');
  }
  if (isMelee && targetId !== '' && groupHas(state, actorId, 'throat_slittas') && !isMv(state, targetId)) {
    m.lethal = true;
    src(m, 'Throat-slittas', 'other', 'lethal_hits', 'target is not a MONSTER/VEHICLE');
  }
  if (ranged && wname === 'da gobshot thunderbuss' && targetId !== '' && !isMv(state, targetId)) {
    m.lethal = true;
    src(m, 'Da Gobshot Thunderbuss', 'other', 'lethal_hits', '[LETHAL HITS: non-MONSTER/VEHICLE]');
  }
  if (ranged && has(state, actorUnit, 'targetin_gizmos') && bigMekEmbarked(state, actorId)) {
    m.ignores_cover = true;
    src(m, "Targetin' Gizmos", 'other', 'ignores_cover', 'a Big Mek is embarked');
    if (groupRiledUp(state, actorId)) {
      m.sustained = Math.max(gint(m.sustained ?? 0), 1);
      src(m, "Targetin' Gizmos", 'other', 'sustained_hits', 'riled up: [SUSTAINED HITS 1]');
    }
  }
  h = holder(state, actorId, 'supa_glowy_fing');
  if (ranged && h !== '' && isBearerBatch(actorId, h, bearerIds, false)) {
    m.devastating = true;
    (m.anti as Dict[]).push({ keyword: 'INFANTRY', threshold: 4 });
    src(m, 'Supa-glowy Fing', 'other', 'anti_dw', '[ANTI-INFANTRY 4+], [DEVASTATING WOUNDS]');
  }
  if (gf(state, actorUnit, F_DREADHERDER) !== null) {
    m.hit_reroll = rerollMax(gstr(m.hit_reroll ?? ''), 'ones');
    src(m, 'Dreadherder', 'hit', 'reroll_ones', 'selected by the Big Mek this turn');
  }
  if (ranged && wname.includes('shokk attack gun')) {
    let th = '';
    for (const gid of group(state, actorId)) if (own(dictOr(unit(state, gid).flags), F_TSHOKKA)) th = gid;
    if (th !== '' && isBearerBatch(actorId, th, bearerIds, false)) {
      const r = gint(dictOr(dictOr(unit(state, th).flags)[F_TSHOKKA]).result ?? 0);
      if (r === 1) {
        m.torrent = true;
        src(m, 'Temperamental Shokka', 'other', 'torrent', 'rolled a 1: [TORRENT] (the Big Mek is destroyed when the unit has shot)');
      } else if (r >= 2 && r <= 5) {
        m.attacks = gint(m.attacks ?? 0) + 1;
        src(m, 'Temperamental Shokka', 'other', 'attacks', `rolled ${r}: +1 A`);
      } else if (r === 6) {
        m.sustained = Math.max(gint(m.sustained ?? 0), 2);
        src(m, 'Temperamental Shokka', 'other', 'sustained_hits', 'rolled a 6: [SUSTAINED HITS 2]');
      }
    }
  }
  return m;
}

/** OrkEnhancements11e.anti_threshold(mods, target): lowest [ANTI-X Y+] threshold against `target` (6 = none). */
export function antiThreshold(state: Dict, mods: Dict, targetUnit: Dict): number {
  let best = 6;
  const anti = mods?.anti ?? [];
  if (!Array.isArray(anti) || anti.length === 0 || !isDict(targetUnit) || Object.keys(targetUnit).length === 0) return best;
  const kws: string[] = [];
  for (const gid of group(state, uidOf(targetUnit))) for (const k of dictOr(unit(state, gid).meta).keywords ?? []) kws.push(gstr(k).toUpperCase());
  for (const k of dictOr(targetUnit.meta).keywords ?? []) kws.push(gstr(k).toUpperCase());
  for (const a of anti) if (kws.includes(gstr(dictOr(a).keyword ?? '').toUpperCase())) best = Math.min(best, gint(dictOr(a).threshold ?? 6));
  return best;
}

/** The transport `transportId` carries a unit with Blitzboss (and is not a WALKER). */
function blitzbossTransport(state: Dict, transportId: string): boolean {
  const t = unit(state, transportId);
  if (Object.keys(t).length === 0 || !own(t, 'transport_data') || hasKeyword(t, 'WALKER')) return false;
  for (const eid of embarkedUnitIds(state, transportId)) if (has(state, unit(state, eid), 'blitzboss')) return true;
  return false;
}

/** OrkEnhancements11e.merge_defence_mods: Blitzboss 5+ InSv on its transport (in place on `d`). */
export function mergeDefenceMods(state: Dict, d: Dict, targetUnit: Dict, _isMelee: boolean): Dict {
  const tid = uidOf(targetUnit);
  if (tid === '' || !blitzbossTransport(state, tid)) return d;
  d.invuln = gint(d.invuln ?? 0) === 0 ? 5 : Math.min(gint(d.invuln), 5);
  (d.sources as unknown[]).push('Blitzboss');
  return d;
}

/** Targetin' Squigs: ranged attacks (excluding [TORRENT]) +3" R. */
export function rangeBonus(state: Dict, actorUnit: Dict, weaponProfile: Dict = {}): number {
  if (!isDict(actorUnit) || Object.keys(actorUnit).length === 0) return 0.0;
  const aid = uidOf(actorUnit);
  if (aid === '' || !groupHas(state, aid, 'targetin_squigs')) return 0.0;
  if (isDict(weaponProfile) && Object.keys(weaponProfile).length > 0) {
    const wtype = gstr(weaponProfile.type ?? 'Ranged').toLowerCase();
    if (wtype === 'melee' || gstr(weaponProfile.range ?? '').toLowerCase() === 'melee') return 0.0;
    if (gstr(weaponProfile.special_rules ?? '').toLowerCase().includes('torrent')) return 0.0;
    for (const k of weaponProfile.keywords ?? []) if (gstr(k).toUpperCase() === 'TORRENT') return 0.0;
    for (const a of weaponProfile.abilities ?? []) if (isDict(a) && gstr(a.id ?? '').toLowerCase() === 'torrent') return 0.0;
  }
  return 3.0;
}

/** Supa-snazz Dakka: Snazzgun weapons have [RAPID FIRE 1]. */
export function rapidFireGrant(state: Dict, actorUnit: Dict, weaponProfile: Dict): number {
  if (!isDict(actorUnit) || Object.keys(actorUnit).length === 0) return 0;
  if (!gstr(dictOr(weaponProfile).name ?? '').toLowerCase().includes('snazzgun')) return 0;
  return groupHas(state, uidOf(actorUnit), 'supa_snazz_dakka') ? 1 : 0;
}

// --- movement / eligibility / grants (:814-1041) --------------------------------------------

/** Follow Me Ladz / Cybork Boosta / Blitzboss: +2" M each (OrkAbilities11e.move_modifier adds it). */
export function moveModifier(state: Dict, u: Dict): number {
  const uid = uidOf(u);
  if (uid === '') return 0.0;
  let mod = 0.0;
  if (groupHas(state, uid, 'follow_me_ladz')) mod += 2.0;
  if (has(state, u, 'cybork_boosta')) mod += 2.0;
  if (blitzbossTransport(state, uid)) mod += 2.0;
  return mod;
}

/** Kunnin' But Brutal: a fall-back move does not prevent shooting. */
export function fallBackAllowsShoot(state: Dict, u: Dict): boolean {
  return uidOf(u) !== '' && groupHas(state, uidOf(u), 'kunnin_but_brutal');
}

/** Kunnin' But Brutal / Glory Hog: a fall-back move does not prevent charging. */
export function fallBackAllowsCharge(state: Dict, u: Dict): boolean {
  if (uidOf(u) === '') return false;
  return groupHas(state, uidOf(u), 'kunnin_but_brutal') || groupHas(state, uidOf(u), 'glory_hog');
}

/** Competitive Streak: "This unit can re-roll charge rolls." */
export function chargeRerollSource(state: Dict, u: Dict): string {
  if (uidOf(u) !== '' && groupHas(state, uidOf(u), 'competitive_streak')) return 'Competitive Streak';
  return '';
}

/** Tellyporta Boss: "This unit (excluding VEHICLE units) has Deep Strike." */
export function grantsDeepStrike(state: Dict, u: Dict): boolean {
  const uid = uidOf(u);
  if (uid === '' || !groupHas(state, uid, 'tellyporta_boss')) return false;
  return !hasKeyword(u, 'VEHICLE');
}

/** Kill Kommanda: while part of an attached unit, Infiltrators / Stealth. */
export function killKommandaActive(state: Dict, u: Dict): boolean {
  return has(state, u, 'kill_kommanda') && isAttached(u);
}

export function grantsInfiltrators(state: Dict, u: Dict): boolean {
  return killKommandaActive(state, u);
}

export function grantsStealth(state: Dict, u: Dict): boolean {
  return killKommandaActive(state, u);
}

/** LEADER lines the enhancement prints (Kill Kommanda, Kaptin's Hat). */
export function leaderExtras(state: Dict, character: Dict): string[] {
  const out: string[] = [];
  if (has(state, character, 'kill_kommanda')) out.push('KOMMANDOS');
  if (has(state, character, 'kaptins_hat')) out.push('FLASH GITZ');
  return out;
}

/** Minefield Detail: "While this unit is not embarked, this unit has Scouts 6"." */
export function scoutsDistance(state: Dict, u: Dict): number {
  const uid = uidOf(u);
  if (uid === '' || isEmbarked(u) || !groupHas(state, uid, 'minefield_detail')) return 0.0;
  return 6.0;
}

/** Extra Sneaky: "This unit has -3" detection range." */
export function detectionRangeBonus(state: Dict, u: Dict): number {
  const uid = uidOf(u);
  if (uid === '' || !groupHas(state, uid, 'extra_sneaky')) return 0.0;
  return -3.0;
}

/** Dreadherder: Lone Operative while within 3" of a friendly ORKS WALKER (not BIG MEK). */
export function conditionalLoneOperative(state: Dict, u: Dict): boolean {
  const uid = uidOf(u);
  if (uid === '' || !has(state, u, 'dreadherder')) return false;
  if (!isOnBattlefield(unit(state, uid), state)) return false;
  return walkersNear(state, uid, gint(u.owner, 0)).length > 0;
}

/** Friendly ORKS WALKER units (not BIG MEK) within 3" of `bearerId`. */
function walkersNear(state: Dict, bearerId: string, owner: number): string[] {
  const out: string[] = [];
  for (const fid of heads(state, owner, true)) {
    if (abHeadId(state, fid) === abHeadId(state, bearerId)) continue;
    if (!groupHasKeyword(state, fid, 'ORKS') || !groupHasKeyword(state, fid, 'WALKER') || groupHasKeyword(state, fid, 'BIG MEK')) continue;
    if (abWithin(state, bearerId, fid, 3.0)) out.push(fid);
  }
  return out;
}

function wimpKickazUnits(state: Dict, unitId: string, board: Dict = {}, faithful = true): string[] {
  const out: string[] = [];
  if (unitId === '') return out;
  const all: Dict = own(board, 'units') ? dictOr(board.units) : units(state);
  const u = own(all, unitId) ? dictOr(all[unitId]) : unit(state, unitId);
  const owner = gint(u.owner, 0);
  for (const oid of Object.keys(all)) {
    const o = dictOr(all[oid]);
    if (gint(o.owner, 0) === owner || !has(state, o, 'wimp_kickaz')) continue;
    if (!isOnBattlefield(o, state)) continue;
    // GODOT DEFECT Z1-E1: the unit list comes from `board`, but Ab._units_engaged reads the live
    // GameState positions (OrkEnhancements11e.gd:947, OrkAbilities11e.gd:906), so a hypothetical
    // board (FallBackMove.select_mode / before_moving) is not what the engagement test sees. Copied;
    // fixed (`faithful` false): the engagement is read on the board passed, when it has units.
    const engaged = faithful || !own(board, 'units') ? unitsEngaged(state, oid, unitId) : unitsEngagedOn(state, oid, unitId, board);
    if (engaged) out.push(oid);
  }
  return out;
}

/** Wimp-kickaz: an engaged enemy unit falling back must select desperate escape. */
export function forcesDesperateEscape(state: Dict, unitId: string, board: Dict = {}, faithful = true): boolean {
  return wimpKickazUnits(state, unitId, board, faithful).length > 0;
}

/** Wimp-kickaz riled up: -1 to that desperate escape's hazard rolls (-1 or 0). */
export function desperateEscapeHazardModifier(state: Dict, unitId: string, board: Dict = {}, faithful = true): number {
  for (const nid of wimpKickazUnits(state, unitId, board, faithful)) if (groupRiledUp(state, nid)) return -1;
  return 0;
}

/** Impulsive Recon: an ingress move in your first Movement phase (round 1, owner's turn). */
export function allowsFirstRoundIngress(state: Dict, u: Dict): boolean {
  if (battleRound(state) !== 1) return false;
  if (gint(u.owner, 0) !== activePlayer(state)) return false;
  return has(state, u, 'impulsive_recon');
}

export function firstRoundIngressUnits(state: Dict, reserveIds: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const rid of reserveIds) if (allowsFirstRoundIngress(state, unit(state, gstr(rid)))) out.push(gstr(rid));
  return out;
}

function vOf(p: unknown): V {
  if (p === null || p === undefined) return vec(0, 0);
  const d = dictOr(p);
  return vec(Number(d.x ?? 0.0), Number(d.y ?? 0.0));
}

/** Distance test against the arriving unit's NEW positions (model order); live positions when none. */
function withinAfterArrival(state: Dict, aId: string, bId: string, inches: number, arrival: readonly unknown[]): boolean {
  if (arrival.length === 0) return abWithin(state, aId, bId, inches);
  const models: Dict[] = unit(state, aId).models ?? [];
  for (let i = 0; i < Math.min(models.length, arrival.length); i++) {
    const p = arrival[i];
    if (p === null || p === undefined) continue;
    const pv = vOf(p);
    const am: Dict = { ...dictOr(models[i]), position: { x: pv.x, y: pv.y } };
    for (const bm of modelsOf(state, bId)) {
      const d = modelDistancePxState(am, bm) / PX_PER_INCH;
      if (d <= inches + 0.001) return true;
    }
  }
  return false;
}

/** Flyboss: ending an ingress move riles up friendly ORKS AIRCRAFT/DEFFKOPTAS within 6". Returns diffs. */
export function onIngressMoveEnded(env: HookEnv, unitId: string, arrivalPositions: readonly unknown[] = []): Change[] {
  const state = env.state;
  const diffs: Change[] = [];
  if (unitId === '') return diffs;
  const u = unit(state, unitId);
  if (!has(state, u, 'flyboss')) return diffs;
  const owner = gint(u.owner, 0);
  const picked: string[] = [];
  for (const f of heads(state, owner, true)) {
    if (abHeadId(state, f) === abHeadId(state, unitId)) continue;
    if (!(groupHasKeyword(state, f, 'AIRCRAFT') || groupHasKeyword(state, f, 'DEFFKOPTAS'))) continue;
    if (!groupHasKeyword(state, f, 'ORKS')) continue;
    if (withinAfterArrival(state, unitId, f, 6.0, arrivalPositions)) {
      diffs.push(...rileUpDiffs(state, f, owner, 'start_of_your_next_turn', 'Flyboss'));
      picked.push(unitName(state, f));
    }
  }
  const text = `Flyboss — ${unitName(state, unitId)} ended an ingress move: ${picked.length > 0 ? 'riled up until the start of your next turn: ' + picked.join(', ') : 'no friendly ORKS AIRCRAFT/DEFFKOPTAS unit within 6"'}`;
  log(env, text);
  event(env, owner, text);
  return diffs;
}

/** Boss Boomer (WAGON): an embarked WARBOSS lends its Intimidating Motivation / Keep Huntin'. */
export function bossBoomerGrants(state: Dict, u: Dict, slug: string): boolean {
  if (slug !== 'intimidating_motivation' && slug !== 'keep_huntin') return false;
  if (!has(state, u, 'boss_boomer') || !hasKeyword(u, 'WAGON')) return false;
  const want = ABILITY_NAMES[slug] ?? '';
  for (const eid of embarkedUnitIds(state, uidOf(u))) {
    const e = unit(state, eid);
    if (!hasKeyword(e, 'WARBOSS') || !isAlive(e)) continue;
    for (const ab of dictOr(e.meta).abilities ?? []) if (fold(abilityName(ab)) === want) return true;
  }
  return false;
}

// --- psychic / leadership (:1043-1070) -------------------------------------------------------

/** Warphead: psyker level 2. */
export function psykerLevel(state: Dict, u: Dict): number {
  return has(state, u, 'warphead') ? 2 : 0;
}

/** Warphead: a psychic roll of 1 is re-rolled. */
export function psychicReroll(env: HookEnv, unitId: string, roll: number, rng: DiceRng): number {
  if (roll !== 1 || !hasId(env.state, unitId, 'warphead')) return roll;
  const again = orkD6(rng);
  const text = `Warphead — ${unitName(env.state, unitId)} re-rolls its psychic roll of 1: ${again}`;
  log(env, text);
  event(env, gint(unit(env.state, unitId).owner, 0), text);
  return again;
}

/** Enhanced Runt-maw: an infested unit has -1 to leadership rolls (as +1 to its Ld). */
export function leadershipPenalty(state: Dict, unitId: string): number {
  if (unitId === '') return 0;
  return groupFlag(state, unitId, F_INFESTED) !== null ? 1 : 0;
}

// --- redeploy (:1072-1080) -----------------------------------------------------------------

export function redeployEnhancement(state: Dict, player: number): Dict {
  if (bearers(state, 'kaptins_hat', player).length === 0) return {};
  return { name: "Kaptin's Hat", keywords: ['ORKS', 'INFANTRY'] };
}

// --- activated enhancements (:1082-1393) --------------------------------------------------------

export const WINDOW_ENHANCEMENTS: { readonly [windowId: string]: readonly string[] } = Object.freeze({
  movement_phase_start: ['da_boss_is_watchin'],
  unit_selected_to_move: ['da_boss_is_watchin'],
  unit_selected_to_shoot: ['dreadherder', 'temperamental_shokka'],
  unit_has_shot: ['enhanced_runt_maw'],
  movement_phase_end: ['morgogs_finkin_cap'],
});

export const EFFECT_TEXT: { readonly [slug: string]: string } = Object.freeze({
  da_boss_is_watchin: 'Once per battle, per army: this unit is riled up until the start of your next turn.',
  dreadherder: 'Select one friendly ORKS WALKER unit within 3" of the Big Mek: its attacks can re-roll hit rolls of 1 until the end of the turn.',
  temperamental_shokka: 'Roll one D6 — 1: the Shokk Attack Gun has [TORRENT] and this model is destroyed when the unit has shot; 2-5: +1 A; 6: [SUSTAINED HITS 2].',
  enhanced_runt_maw: 'Select one enemy unit hit by those attacks: it is infested with Snotlings (-1 to leadership rolls) until the start of your next turn.',
  morgogs_finkin_cap: 'Once per battle, per army: this unengaged unit makes a normal move of up to D6" (riled up: you can re-roll that D6).',
});

export function handlesId(sid: string): boolean {
  return gstr(sid).startsWith(SID_PREFIX);
}

export function slugOf(sid: string): string {
  return gstr(sid).slice(SID_PREFIX.length);
}

export function sidOf(slug: string): string {
  return SID_PREFIX + slug;
}

export const useKey = (slug: string): string => USE_PREFIX + slug;

/** OrkEnhancements11e.window_offers(player, window_id, ctx): the 0-CP "Enhancement" cards. */
export function windowOffers(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  const state = env.state;
  const offers: Dict[] = [];
  for (const slug of WINDOW_ENHANCEMENTS[windowId] ?? []) {
    const targets = enhTargets(state, slug, player, windowId, ctx);
    if (targets.length === 0) continue;
    let text = EFFECT_TEXT[slug] ?? '';
    const pend = morgogPending(state, player);
    if (slug === 'morgogs_finkin_cap' && Object.keys(pend).length > 0) {
      text = `You rolled ${gint(pend.roll)}" for Morgog's Finkin' Cap and the unit is riled up: move up to ${gint(pend.roll)}", or re-roll the D6.`;
    }
    offers.push({ stratagem_id: sidOf(slug), name: display(slug), cp_cost: 0, cost_text: 'Enhancement', effect_text: text, type: 'Enhancement', is_ability: true, targets });
  }
  if (offers.length > 0) log(env, `window ${windowId} P${player} — enhancement offers [${offers.map((o) => o.name).join(', ')}]`);
  return offers;
}

/** OrkEnhancements11e._targets. */
export function enhTargets(state: Dict, slug: string, player: number, windowId: string, ctx: Dict): Dict[] {
  const active = activePlayer(state);
  const ownTurn = player === active;
  switch (slug) {
    case 'da_boss_is_watchin': {
      if (!ownTurn || armyUsedInBattle(state, player, useKey(slug)) >= 1) return [];
      const out: Dict[] = [];
      if (windowId === 'unit_selected_to_move') {
        const h = holder(state, gstr(ctx.unit_id ?? ''), slug);
        if (h !== '' && gint(unit(state, h).owner, 0) === player && isOnBattlefield(unit(state, h), state)) out.push(targetEntry(state, abHeadId(state, h)));
        return out;
      }
      for (const b of bearers(state, slug, player)) {
        if (isOnBattlefield(unit(state, b), state) || isEmbarked(unit(state, b))) {
          const head = abHeadId(state, b);
          if (!out.map((e) => e.unit_id).includes(head)) out.push(targetEntry(state, head));
        }
      }
      return out;
    }
    case 'dreadherder': {
      if (!ownTurn) return [];
      const sel = gstr(ctx.unit_id ?? '');
      if (sel === '' || gint(unit(state, sel).owner, 0) !== player) return [];
      const out: Dict[] = [];
      if (groupHasKeyword(state, sel, 'WALKER') && groupHasKeyword(state, sel, 'ORKS') && !groupHasKeyword(state, sel, 'BIG MEK') && groupFlag(state, sel, F_DREADHERDER) === null) {
        for (const b of bearers(state, slug, player)) {
          if (usedThisPhase(state, b, useKey(slug)) || !isOnBattlefield(unit(state, b), state)) continue;
          if (walkersNear(state, b, player).map((x) => abHeadId(state, x)).includes(abHeadId(state, sel))) {
            out.push(targetEntry(state, abHeadId(state, sel), { bearer_id: b }));
            break;
          }
        }
      }
      const hb = holder(state, sel, slug);
      if (out.length === 0 && hb !== '' && !usedThisPhase(state, hb, useKey(slug)) && isOnBattlefield(unit(state, hb), state)) {
        const walkers: string[] = [];
        for (const w of walkersNear(state, hb, player)) if (groupFlag(state, w, F_DREADHERDER) === null) walkers.push(abHeadId(state, w));
        if (walkers.length > 0) out.push(targetEntry(state, hb, { bearer_id: hb, secondary: unitOptions(state, walkers, 'Select the ORKS WALKER unit') }));
      }
      return out;
    }
    case 'temperamental_shokka': {
      if (!ownTurn || currentPhase(state) !== PH.SHOOTING) return [];
      const h = holder(state, gstr(ctx.unit_id ?? ''), slug);
      if (h === '' || gint(unit(state, h).owner, 0) !== player || usedThisPhase(state, h, useKey(slug))) return [];
      if (own(dictOr(unit(state, h).flags), F_TSHOKKA)) return [];
      return [targetEntry(state, h)];
    }
    case 'enhanced_runt_maw': {
      if (!ownTurn) return [];
      const h = holder(state, gstr(ctx.unit_id ?? ''), slug);
      if (h === '' || usedThisPhase(state, h, useKey(slug))) return [];
      const cands = runtMawCandidates(state, player, ctx.hit_unit_ids ?? []);
      if (cands.length < 2) return [];
      return [targetEntry(state, h, { secondary: unitOptions(state, cands, 'Select one enemy unit hit by those attacks') })];
    }
    case 'morgogs_finkin_cap': {
      if (ownTurn) return [];
      const pend = morgogPending(state, player);
      if (Object.keys(pend).length > 0) {
        const pu = gstr(pend.unit_id ?? '');
        return [
          targetEntry(state, pu, {
            require_variant: true,
            ai_variant: gint(pend.roll) >= 4 ? 'keep' : 'reroll',
            variants: [
              { id: 'keep', label: `Move up to ${gint(pend.roll)}"`, cp_cost: 0 },
              { id: 'reroll', label: 'Re-roll the D6 (riled up)', cp_cost: 0 },
            ],
          }),
        ];
      }
      if (armyUsedInBattle(state, player, useKey(slug)) >= 1) return [];
      const out: Dict[] = [];
      for (const b of bearers(state, slug, player)) {
        if (!isOnBattlefield(unit(state, b), state)) continue;
        const head = abHeadId(state, b);
        if (isUnitEngaged(head, state)) continue;
        out.push(targetEntry(state, head, { bearer_id: b }));
      }
      return out;
    }
  }
  return [];
}

export function runtMawCandidates(state: Dict, player: number, hitUnitIds: unknown): string[] {
  const out: string[] = [];
  if (!Array.isArray(hitUnitIds)) return out;
  for (const tid of hitUnitIds) {
    const t = gstr(tid);
    const tu = unit(state, t);
    if (Object.keys(tu).length === 0 || gint(tu.owner, 0) === player || !isAlive(tu)) continue;
    const head = abHeadId(state, t);
    if (!out.includes(head)) out.push(head);
  }
  return out;
}

function morgogPending(state: Dict, player: number): Dict {
  const p = dictOr(dictOr(state.players)[String(player)])[P_MORGOG];
  if (!isDict(p)) return {};
  if (gstr(p.phase_key ?? '') !== phaseKey(state)) return {};
  return p;
}

/**
 * OrkAbilities11e.window_offers(player, window_id, ctx) on a given state, for
 * use()'s re-offer test (OrkAbilities11e.gd:1946 routes enhancement uses here;
 * the re-offer reads the state after the use's writes).
 */
export type AbilityWindowOffers = (env: HookEnv, player: number, windowId: string, ctx: Dict) => unknown[];

/**
 * USE_WINDOW_STRATAGEM on an enhancement offer (routed by OrkAbilities11e.use).
 * Godot applies the diffs to GameState before returning them; here they are
 * returned only (the caller applies them). `abWindowOffers` is
 * OrkAbilities11e.window_offers, needed for the re-offer test of the
 * REOFFER_IF_ABILITY_LEFT windows.
 */
export function use(env: HookEnv, player: number, sid: string, targetUnitId: string, context: Dict, abWindowOffers?: AbilityWindowOffers): Dict {
  const state = env.state;
  const slug = slugOf(sid);
  const windowId = gstr(context.window_id ?? '');
  let entry: Dict = {};
  for (const t of enhTargets(state, slug, player, windowId, context)) if (gstr(t.unit_id ?? '') === targetUnitId) entry = t;
  if (Object.keys(entry).length === 0) return { success: false, error: `${display(slug)} cannot be used on ${unitName(state, targetUnitId)} now`, diffs: [] };
  const secondary = gstr(context.secondary_id ?? '');
  if (own(entry, 'secondary')) {
    let ok = false;
    for (const o of dictOr(entry.secondary).options ?? []) if (gstr(o.id ?? '') === secondary) ok = true;
    if (!ok) return { success: false, error: `${display(slug)} needs a valid target unit`, diffs: [] };
  }
  const variant = gstr(context.variant_id ?? '');
  if (gbool(entry.require_variant ?? false)) {
    let vok = false;
    for (const v of entry.variants ?? []) if (gstr(v.id ?? '') === variant) vok = true;
    if (!vok) return { success: false, error: `${display(slug)} needs one of its options`, diffs: [] };
  }
  const res = applyUse(env, slug, player, targetUnitId, entry, secondary, variant);
  const diffs: Change[] = res.diffs;
  const logText = gstr(res.log ?? '');
  if (logText !== '') {
    log(env, logText);
    event(env, player, logText);
  }
  const out: Dict = { success: true, diffs, stratagem_name: display(slug), cp_cost: 0 };
  let followup: Dict = dictOr(res.followup);
  const wctx: Dict = cloneValue(context);
  for (const k of ['secondary_id', 'variant_id', 'variant_label']) delete wctx[k];
  if (gbool(res.reoffer ?? false)) {
    followup = { type: 'ork11e_reoffer', player, window_id: windowId, ctx: wctx };
  } else if (Object.keys(followup).length === 0 && (REOFFER_WINDOWS.includes(windowId) || REOFFER_IF_ABILITY_LEFT.includes(windowId))) {
    let reoffer = REOFFER_WINDOWS.includes(windowId);
    if (!reoffer) {
      if (abWindowOffers === undefined) orkUnported('OrkEnhancements11e.use', `re-offer test needs OrkAbilities11e.window_offers (window ${windowId})`);
      reoffer = abWindowOffers({ ctx: env.ctx, state: appliedView(state, diffs) }, player, windowId, wctx).length > 0;
    }
    if (reoffer) followup = { type: 'ork11e_reoffer', player, window_id: windowId, ctx: wctx };
  }
  if (Object.keys(followup).length > 0) out.followup = followup;
  return out;
}

function applyUse(env: HookEnv, slug: string, player: number, uid: string, entry: Dict, secondary: string, variant: string): Dict {
  const state = env.state;
  // GODOT DEFECT Z1-E2 (copied for counter parity): Ab._rng() = RulesEngine.make_rng() is drawn for
  // EVERY slug (OrkEnhancements11e.gd:1301), ticking the shared test-seed counter even for the three
  // enhancements that roll no dice.
  const rng = env.ctx.seeds.make();
  const name = unitName(state, uid);
  switch (slug) {
    case 'da_boss_is_watchin': {
      const d: Change[] = [armyUseDiff(state, player, useKey(slug))];
      d.push(...rileUpDiffs(state, uid, player, 'start_of_your_next_turn', "Da Boss is Watchin'"));
      return { diffs: d, log: `Da Boss is Watchin' — ${name} is riled up until the start of your next turn` };
    }
    case 'dreadherder': {
      const bearer = gstr(entry.bearer_id ?? uid);
      const walker = secondary !== '' ? secondary : uid;
      const d: Change[] = [useDiff(state, bearer, useKey(slug))];
      d.push(...setFlagDiffs(group(state, walker), F_DREADHERDER, { player, turn_key: turnKey(state) }));
      return { diffs: d, log: `Dreadherder — ${unitName(state, walker)}'s attacks can re-roll hit rolls of 1 until the end of the turn (${unitName(state, bearer)})` };
    }
    case 'temperamental_shokka': {
      const roll = orkD6(rng);
      const d: Change[] = [useDiff(state, uid, useKey(slug))];
      d.push({ op: 'set', path: `units.${uid}.flags.${F_TSHOKKA}`, value: { result: roll, player } } as Change);
      const what = roll === 1 ? '[TORRENT] — this model is destroyed when the unit has shot' : roll <= 5 ? '+1 A' : '[SUSTAINED HITS 2]';
      return { diffs: d, log: `Temperamental Shokka — ${name} rolls ${roll}: Shokk Attack Gun ${what}` };
    }
    case 'enhanced_runt_maw':
      return runtMawApply(state, player, uid, secondary);
    case 'morgogs_finkin_cap':
      return morgogApply(state, player, uid, variant, rng);
  }
  return { diffs: [], log: '' };
}

export function runtMawApply(state: Dict, player: number, holderId: string, targetId: string): Dict {
  const d: Change[] = [useDiff(state, holderId, useKey('enhanced_runt_maw'))];
  d.push(...setFlagDiffs(group(state, targetId), F_INFESTED, { player, set_turn_key: turnKey(state) }));
  return { diffs: d, log: `Enhanced Runt-maw — ${unitName(state, targetId)} is infested with Snotlings: -1 to leadership rolls until the start of your next turn` };
}

function morgogApply(state: Dict, player: number, uid: string, variant: string, rng: DiceRng): Dict {
  const pend = morgogPending(state, player);
  const d: Change[] = [];
  let roll = 0;
  let note = '';
  if (Object.keys(pend).length === 0) {
    d.push(armyUseDiff(state, player, useKey('morgogs_finkin_cap')));
    roll = orkD6(rng);
    note = `rolls ${roll}"`;
    if (groupRiledUp(state, uid)) {
      d.push({ op: 'set', path: `players.${player}.${P_MORGOG}`, value: { unit_id: uid, roll, phase_key: phaseKey(state) } } as Change);
      return { diffs: d, log: `Morgog's Finkin' Cap — ${unitName(state, uid)} ${note} (riled up: move, or re-roll the D6)`, reoffer: true };
    }
  } else {
    d.push({ op: 'set', path: `players.${player}.${P_MORGOG}`, value: null } as Change);
    roll = gint(pend.roll);
    if (variant === 'reroll') {
      const again = orkD6(rng);
      note = `re-rolls ${roll}" -> ${again}"`;
      roll = again;
    } else note = `keeps ${roll}"`;
  }
  const text = `Morgog's Finkin' Cap — ${unitName(state, uid)} ${note}: normal move of up to ${roll}"`;
  return { diffs: d, log: text, followup: { type: 'reactive_normal_move', unit_id: uid, max_inches: roll, roll, source: "Morgog's Finkin' Cap" } };
}

/** AI score for an enhancement offer (OrkAbilities11e.ai_score routes here; threshold 1.0). */
export function aiScore(state: Dict, player: number, sid: string, targetUnitId: string, _windowId: string, _ctx: Dict): number {
  switch (slugOf(sid)) {
    case 'da_boss_is_watchin':
      if (groupRiledUp(state, targetUnitId) || isUnitEngaged(targetUnitId, state)) return 0.0;
      for (const eid of heads(state, player, false)) if (abWithin(state, targetUnitId, eid, 12.0)) return 2.0;
      return 0.0;
    case 'dreadherder':
      return 2.0;
    case 'temperamental_shokka':
      return 0.0;
    case 'enhanced_runt_maw':
      return 2.0;
    case 'morgogs_finkin_cap':
      if (Object.keys(morgogPending(state, player)).length > 0) return 2.0;
      return 0.0;
  }
  return 0.0;
}

// --- shooting hooks (:1395-1474) ---------------------------------------------------------------

/**
 * OrkDetachments11e.ug_on_targets_confirmed hook: record how many ranged
 * weapons the Supa-glowy Fing bearer selected. Godot writes the flag in
 * place; here its diff is returned.
 */
export function onTargetsConfirmed(env: HookEnv, shooterId: string, assignments: readonly unknown[]): Change[] {
  const state = env.state;
  if (shooterId === '') return [];
  const h = holder(state, shooterId, 'supa_glowy_fing');
  if (h === '') return [];
  const weapons: string[] = [];
  for (const a of assignments) {
    if (!isDict(a)) continue;
    const wid = gstr(a.weapon_id ?? '');
    const mids: unknown[] = a.model_ids ?? [];
    let byBearer = false;
    if (h === shooterId && mids.length === 0) byBearer = true;
    for (const mid of mids) if (bearerUnitId(shooterId, mid) === h) byBearer = true;
    if (byBearer && wid !== '' && !weapons.includes(wid)) weapons.push(wid);
  }
  if (weapons.length === 0) return [];
  log(env, `Supa-glowy Fing — ${h} selected ${weapons.length} [SUPA-HAZARDOUS] weapon(s): [${weapons.join(', ')}]`);
  const u = unit(state, h);
  if (!isDict(u.flags)) return [{ op: 'set', path: `units.${h}.flags`, value: { [F_SUPA_SEL]: weapons.length } } as Change];
  return [{ op: 'set', path: `units.${h}.flags.${F_SUPA_SEL}`, value: weapons.length } as Change];
}

/**
 * OrkDetachments11e.mortal_wounds_to_unit (copy): mortal wounds spill over
 * the Attached unit's components (head first); FNP rolled with `rng` on the
 * first component only (Godot passes null afterwards).
 */
export function mortalWoundsToUnit(env: HookEnv, unitId: string, mortalWounds: number, rng: DiceRng): { diffs: Change[]; casualties: number; wounds_applied: number } {
  const out = { diffs: [] as Change[], casualties: 0, wounds_applied: 0 };
  if (mortalWounds <= 0) return out;
  let remaining = mortalWounds;
  let first = true;
  const head = headId(env.state, unitId);
  for (const gid of attachedGroupIds(env.state, head)) {
    if (remaining <= 0) break;
    const u = unit(env.state, gid);
    if (Object.keys(u).length === 0 || !isAlive(u)) continue;
    let pool = 0;
    for (const m of u.models ?? []) if (gbool(m.alive ?? true)) pool += gint(m.current_wounds ?? m.wounds ?? 1);
    const snapshot = cloneValue(env.state);
    const res = applyMortalWounds({ ctx: env.ctx, state: snapshot }, gid, remaining, snapshot, first ? rng : null);
    first = false;
    out.diffs.push(...res.diffs);
    out.casualties += res.casualties;
    const applied = res.wounds_applied;
    out.wounds_applied += Math.min(applied, pool);
    remaining = Math.max(0, applied - pool);
  }
  return out;
}

/**
 * OrkAbilities11e.after_unit_shot hook: Enhanced Runt-maw (one candidate),
 * Temperamental Shokka's end (bearer destroyed on a 1), Supa-glowy Fing's
 * hazard rolls. Godot applies each step's writes before the next; the diffs
 * are returned (not applied to env.state).
 */
export function afterUnitShot(env: HookEnv, shooterId: string, hitUnitIds: readonly unknown[]): Change[] {
  const all: Change[] = [];
  if (shooterId === '') return all;
  // Perf: the working copy is made at the first write (most shots write nothing); until then
  // `work` is the live state, only read. Every write goes through apply().
  let work: Dict = env.state;
  let copied = false;
  let wenv: HookEnv = { ctx: env.ctx, state: work };
  const apply = (d: Change[]): void => {
    if (d.length > 0) {
      if (!copied) {
        work = cloneValue(env.state);
        wenv = { ctx: env.ctx, state: work };
        copied = true;
      }
      applyChanges(work, d);
    }
    all.push(...d);
  };
  const player = gint(unit(work, shooterId).owner, 0);
  const rm = holder(work, shooterId, 'enhanced_runt_maw');
  if (rm !== '' && !usedThisPhase(work, rm, useKey('enhanced_runt_maw'))) {
    const cands = runtMawCandidates(work, player, [...hitUnitIds]);
    if (cands.length === 1) {
      const res = runtMawApply(work, player, rm, cands[0]);
      apply(res.diffs);
      log(env, gstr(res.log));
      event(env, player, gstr(res.log));
    }
  }
  for (const gid of group(work, shooterId)) {
    const g = unit(work, gid);
    const ts = dictOr(g.flags)[F_TSHOKKA];
    if (!isDict(ts)) continue;
    const d: Change[] = [{ op: 'remove', path: `units.${gid}.flags.${F_TSHOKKA}` } as Change];
    if (gint(ts.result ?? 0) === 1) {
      const models: Dict[] = g.models ?? [];
      for (let i = 0; i < models.length; i++) {
        if (gbool(models[i].alive ?? true)) {
          d.push({ op: 'set', path: `units.${gid}.models.${i}.current_wounds`, value: 0 } as Change);
          d.push({ op: 'set', path: `units.${gid}.models.${i}.alive`, value: false } as Change);
        }
      }
      const text = `Temperamental Shokka — ${unitName(work, gid)} rolled a 1: the Big Mek is destroyed now that the unit has shot`;
      log(env, text);
      event(env, player, text);
    }
    apply(d);
  }
  for (const gid of group(work, shooterId)) {
    const g = unit(work, gid);
    const n = gint(dictOr(g.flags)[F_SUPA_SEL] ?? 0);
    if (n <= 0) continue;
    const d: Change[] = [{ op: 'remove', path: `units.${gid}.flags.${F_SUPA_SEL}` } as Change];
    const rng = env.ctx.seeds.make();
    const hz = hazardRolls(g, 2 * n, rng);
    const mw = hz.mortal_wounds;
    const text = `Supa-glowy Fing [SUPA-HAZARDOUS] — ${unitName(work, gid)} makes ${2 * n} hazard rolls: [${hz.rolls.join(', ')}] — ${mw > 0 ? `${hz.failures} failed, ${mw} mortal wound${mw === 1 ? '' : 's'}` : 'all passed'}`;
    log(env, text);
    event(env, player, text);
    apply(d);
    if (mw > 0) {
      const r = mortalWoundsToUnit(wenv, gid, mw, rng);
      apply(r.diffs);
    }
  }
  return all;
}

// --- phase transitions (:1476-1631) -----------------------------------------------------------

/**
 * OrkEnhancements11e.on_phase_transition, in place on `work`. `env` gives
 * the RNG for a Surly as a Squiggoth revival roll (OrkAbilities11e passes it
 * through); without it a revival throws UnportedRuleError.
 */
export function enhancementsOnPhaseTransition(work: Dict, oldPhase: number, newPhase: number, env?: HookEnv): void {
  const all = units(work);
  const active = activePlayer(work);
  const tk = turnKey(work);
  const cleared: string[] = [];
  for (const uid of Object.keys(all)) {
    const flags = dictOr(dictOr(all[uid]).flags);
    if (oldPhase === PH.SHOOTING && newPhase !== PH.SHOOTING) {
      for (const f of [F_TSHOKKA, F_SUPA_SEL]) {
        if (own(flags, f)) {
          delete flags[f];
          cleared.push(`${uid}.${f}`);
        }
      }
    }
    if (newPhase === PH.COMMAND) {
      if (own(flags, F_DREADHERDER)) {
        delete flags[F_DREADHERDER];
        cleared.push(`${uid}.${F_DREADHERDER}`);
      }
      const inf = flags[F_INFESTED];
      if (isDict(inf) && gint(inf.player, 0) === active && gstr(inf.set_turn_key ?? '') !== tk) {
        delete flags[F_INFESTED];
        cleared.push(`${uid}.${F_INFESTED}`);
      }
    }
  }
  if (cleared.length > 0) log(env, `phase ${oldPhase} -> ${newPhase} expired [${cleared.join(', ')}]`);
  if (oldPhase !== newPhase) surlyEndOfPhase(work, oldPhase, env);
  applyPermanentStates(work, env);
  surlyStamp(work, newPhase);
}

/** Mekwaaagh! Mastermind: "This unit is riled up.", re-asserted at every phase start. */
function applyPermanentStates(work: Dict, env?: HookEnv): void {
  const all = units(work);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (!has(work, u, 'mekwaaagh_mastermind')) continue;
    if (!isOnBattlefield(u, work) && !isEmbarked(u)) continue;
    let need = false;
    for (const gid of group(work, uid)) {
      const g = unit(work, gid);
      if (!isRiledUp(g) || !isDict(dictOr(g.flags)[F_RILED])) need = true;
    }
    if (!need) continue;
    for (const d of rileUpDiffs(work, uid, gint(u.owner, 0), 'permanent', 'Mekwaaagh! Mastermind')) {
      const parts = String(d.path).split('.');
      const target = all[parts[1]];
      if (!isDict(target) || Object.keys(target).length === 0) continue;
      flagsOf(target)[parts[3]] = cloneValue((d as Change & { value: unknown }).value);
    }
    log(env, `Mekwaaagh! Mastermind — ${uid} is riled up`);
  }
}

/** Surly as a Squiggoth: stamp the bearer's alive state / position at every phase start. */
function surlyStamp(work: Dict, newPhase: number): void {
  for (const uid of bearers(work, 'surly_as_a_squiggoth')) {
    const u = unit(work, uid);
    const models: Dict[] = u.models ?? [];
    if (models.length === 0) continue;
    const m = models[0];
    const pos = m.position;
    const marker: Dict = { alive: gbool(m.alive ?? true), phase: newPhase, pos: pos !== null && pos !== undefined ? { x: Number(pos.x), y: Number(pos.y) } : null };
    const flags = flagsOf(u);
    const prev = flags[F_SURLY];
    if (isDict(prev) && marker.pos === null) marker.pos = prev.pos ?? null;
    flags[F_SURLY] = marker;
  }
}

/** Surly as a Squiggoth: a bearer alive at the phase start and dead now rolls its 2+ revival (in place on `work`). */
function surlyEndOfPhase(work: Dict, oldPhase: number, env?: HookEnv): void {
  for (const uid of bearers(work, 'surly_as_a_squiggoth')) {
    const u = unit(work, uid);
    const marker = dictOr(u.flags)[F_SURLY];
    if (!isDict(marker) || !gbool(marker.alive ?? false)) continue;
    const models: Dict[] = u.models ?? [];
    if (models.length === 0 || gbool(models[0].alive ?? true)) continue;
    const i = 0;
    const player = gint(u.owner, 0);
    if (armyUsedInBattle(work, player, useKey('surly_as_a_squiggoth')) >= 1) continue;
    if (env === undefined) orkUnported('OrkEnhancements11e._surly_end_of_phase', `${uid} destroyed in phase ${oldPhase}: revival roll needs the engine context (RNG)`);
    const rng = env.ctx.seeds.make();
    const roll = orkD6(rng);
    const d: Change[] = [armyUseDiff(work, player, useKey('surly_as_a_squiggoth'))];
    let text = `Surly as a Squiggoth — ${unitName(work, uid)} was destroyed this phase: rolls ${roll}`;
    if (roll >= 2) {
      let at = models[i].position ?? null;
      if (at === null) at = marker.pos ?? null;
      const spot = surlySpot(work, uid, i, at);
      if (spot === null) text += ' — no unengaged spot found on the battlefield; it stays destroyed';
      else {
        const maxW = gint(models[i].wounds ?? 3);
        d.push({ op: 'set', path: `units.${uid}.models.${i}.alive`, value: true } as Change);
        d.push({ op: 'set', path: `units.${uid}.models.${i}.current_wounds`, value: Math.min(3, maxW) } as Change);
        d.push({ op: 'set', path: `units.${uid}.models.${i}.position`, value: { x: spot.x, y: spot.y } } as Change);
        const moved = at !== null ? dist(spot, vOf(at)) / PX_PER_INCH : 0.0;
        text += ` — set back up with ${Math.min(3, maxW)} wounds remaining, ${moved.toFixed(1)}" from where it fell`;
      }
    } else text += ' — it stays destroyed';
    applyChanges(work, d);
    log(env, `${text} (end of phase ${oldPhase})`);
    event(env, player, text);
  }
}

/**
 * Nearest legal spot (rings of 0.25" around the death position, up to 24"):
 * on the board, not overlapping any other model, unengaged. null = Vector2.INF.
 */
export function surlySpot(state: Dict, unitId: string, modelIndex: number, at: unknown): V | null {
  const u = unit(state, unitId);
  const model: Dict = cloneValue(dictOr((u.models ?? [])[modelIndex]));
  if (at === null || at === undefined) return null;
  const origin = vOf(at);
  const size = dictOr(dictOr(state.board).size ?? { width: 44, height: 60 });
  const bw = Number(size.width ?? 44) * PX_PER_INCH;
  const bh = Number(size.height ?? 60) * PX_PER_INCH;
  const rIn = Number(model.base_mm ?? 32) / 25.4 / 2.0;
  const er = engagementRangeInches(11);
  const owner = gint(u.owner, 0);
  const others: Array<{ m: Dict; enemy: boolean }> = [];
  for (const oid of Object.keys(units(state))) {
    const o = unit(state, oid);
    if (!isOnBattlefield(o, state)) continue;
    for (const om of o.models ?? []) if (gbool(om.alive ?? true) && om.position !== null && om.position !== undefined) others.push({ m: om, enemy: gint(o.owner, 0) !== owner });
  }
  let ring = 0.0;
  while (ring <= 24.0) {
    const steps = ring === 0.0 ? 1 : Math.ceil((TAU * ring) / 0.5);
    for (let s = 0; s < steps; s++) {
      const ang = (TAU * s) / steps;
      const p = add(origin, mulS(mulS(vec(Math.cos(ang), Math.sin(ang)), ring), PX_PER_INCH));
      if (p.x < rIn * PX_PER_INCH || p.y < rIn * PX_PER_INCH || p.x > bw - rIn * PX_PER_INCH || p.y > bh - rIn * PX_PER_INCH) continue;
      model.position = { x: p.x, y: p.y };
      let ok = true;
      for (const e of others) {
        const d = modelDistancePxState(model, e.m) / PX_PER_INCH;
        if (d < 0.01 || (e.enemy && d <= er + 0.001)) {
          ok = false;
          break;
        }
      }
      if (ok) return p;
    }
    ring += 0.25;
  }
  return null;
}

// --- Smoky Gubbinz (:1633-1723) -----------------------------------------------------------------

function baseRadiusPxOf(m: Dict): number {
  let mm = Number(m.base_mm ?? 32);
  const dims = m.base_dimensions;
  if (isDict(dims)) mm = (Number(dims.length ?? mm) + Number(dims.width ?? mm)) / 2.0;
  return (mm / 25.4 / 2.0) * PX_PER_INCH;
}

/** TerrainManager._sight_points on a state (px) model: centre + 8 points on the base_mm circle. */
function sightPointsPx(m: Dict): V[] {
  const c = vOf(m.position);
  const out: V[] = [c];
  const r = baseRadiusPx(gint(m.base_mm ?? 32));
  for (let i = 0; i < 8; i++) {
    const ang = (TAU * i) / 8.0;
    out.push(add(c, mulS(vec(Math.cos(ang), Math.sin(ang)), r)));
  }
  return out;
}

function segmentHitsCircle(a: V, b: V, c: V, r: number): boolean {
  const ab = sub(b, a);
  const l2 = lengthSq(ab);
  if (l2 <= 0.0001) return dist(a, c) < r;
  const t = Math.min(Math.max(dot(sub(c, a), ab) / l2, 0.0), 1.0);
  return dist(add(a, mulS(ab, t)), c) < r;
}

/**
 * Smoky Gubbinz: a target not fully visible to the attacking model because of
 * a model in a Smoky Gubbinz unit has the benefit of cover (TerrainManager hook).
 */
export function smokyGubbinzCover(env: HookEnv | null, state: Dict, targetUnit: Dict, attackerModel: Dict): boolean {
  if (!isDict(attackerModel) || Object.keys(attackerModel).length === 0 || !isDict(targetUnit) || Object.keys(targetUnit).length === 0) return false;
  const apos = attackerModel.position;
  if (apos === null || apos === undefined) return false;
  const smoky: string[] = [];
  for (const b of bearers(state, 'smoky_gubbinz')) if (isOnBattlefield(unit(state, b), state)) smoky.push(b);
  if (smoky.length === 0) return false;
  const tid = uidOf(targetUnit);
  const a = vOf(apos);
  for (const sid of smoky) {
    if (abHeadId(state, sid) === abHeadId(state, tid)) continue;
    const blockers: Array<{ c: V; r: number }> = [];
    let attackerInUnit = false;
    for (const gid of group(state, sid)) {
      for (const sm of unit(state, gid).models ?? []) {
        if (!gbool(sm.alive ?? true) || sm.position === null || sm.position === undefined) continue;
        const c = vOf(sm.position);
        const r = baseRadiusPxOf(sm);
        if (dist(c, a) <= r) attackerInUnit = true;
        blockers.push({ c, r });
      }
    }
    if (attackerInUnit || blockers.length === 0) continue;
    for (const tmodel of targetUnit.models ?? []) {
      if (!gbool(tmodel.alive ?? true) || tmodel.position === null || tmodel.position === undefined) continue;
      for (const pv of sightPointsPx(tmodel)) {
        for (const bl of blockers) {
          if (segmentHitsCircle(a, pv, bl.c, bl.r)) {
            log(env, `Smoky Gubbinz — ${unitName(state, tid)} is not fully visible to the attacking model because of ${unitName(state, sid)}: benefit of cover`);
            return true;
          }
        }
      }
    }
  }
  return false;
}

// --- registration --------------------------------------------------------------------------------

/**
 * Register every OrkEnhancements11e hook implementation (source tags
 * 'OrkEnhancements11e.<fn>'). The functions OrkAbilities11e / OrkDetachments11e
 * reach through their own hooks (merge_attack_mods, merge_defence_mods,
 * move_modifier, detection_range_bonus, conditional_lone_operative,
 * leadership_penalty, window_offers / use / ai_score, after_unit_shot,
 * on_targets_confirmed, fall_back_allows_charge, charge_reroll_source,
 * boss_boomer_grants, psyker_level, psychic_reroll) are exported above.
 */
export function registerOrkEnhancements(codex: CodexHooks): CodexHooks {
  const S = 'OrkEnhancements11e.';
  codex.register('allows_first_round_ingress', (env, u) => allowsFirstRoundIngress(env.state, u), S + 'allows_first_round_ingress');
  // Kind `sum` (neutral 0) with Godot's min semantics: the single implementation returns 6 for "none".
  codex.register('anti_threshold', (env, mods, target) => antiThreshold(env.state, mods, target), S + 'anti_threshold');
  // Godot's 3rd parameter (the army's detachment names, ArmyListManager.gd:301/794) is not in the generated params.
  codex.register('apply_list_build', (env, unitId, u, ...rest: unknown[]) => {
    // OrkEnhancements11e.gd:377-379: has() (no data tables) gates every slug; it is false
    // without the ORKS keyword, so another army's unit applies nothing and Godot never
    // reads the data records for it. Require ctx.data.armyTables only for Ork units.
    if (!isDict(u) || !hasKeyword(u, 'ORKS')) return [];
    applyListBuild(armyTables(env), unitId, u, rest[0] ?? '');
    return [];
  }, S + 'apply_list_build');
  // GODOT DEFECT Z1-E1 (Wimp-kickaz's engagement test on the live state): godotDefect false = fixed
  codex.register('desperate_escape_hazard_modifier', (env, unitId, board) => desperateEscapeHazardModifier(env.state, unitId, board ?? {}, godotDefect(env.ctx, 'Z1-E1')), S + 'desperate_escape_hazard_modifier');
  codex.register('fall_back_allows_shoot', (env, u) => fallBackAllowsShoot(env.state, u), S + 'fall_back_allows_shoot');
  codex.register('first_round_ingress_units', (env, ids) => firstRoundIngressUnits(env.state, ids), S + 'first_round_ingress_units');
  // GODOT DEFECT Z1-E1 (Wimp-kickaz's engagement test on the live state): godotDefect false = fixed
  codex.register('forces_desperate_escape', (env, unitId, board) => forcesDesperateEscape(env.state, unitId, board ?? {}, godotDefect(env.ctx, 'Z1-E1')), S + 'forces_desperate_escape');
  codex.register('grants_deep_strike', (env, u) => grantsDeepStrike(env.state, u), S + 'grants_deep_strike');
  codex.register('grants_infiltrators', (env, u) => grantsInfiltrators(env.state, u), S + 'grants_infiltrators');
  codex.register('grants_stealth', (env, u) => grantsStealth(env.state, u), S + 'grants_stealth');
  codex.register('leader_extras', (env, c) => leaderExtras(env.state, c), S + 'leader_extras');
  codex.register('on_ingress_move_ended', (env, unitId, pos) => onIngressMoveEnded(env, unitId, pos ?? []), S + 'on_ingress_move_ended');
  codex.register('owns_army_validation', (env, army) => ownsArmyValidation(armyTables(env), army), S + 'owns_army_validation');
  codex.register('owns_name', (env, u, n) => ownsName(env.state, u, n), S + 'owns_name');
  codex.register('range_bonus', (env, a, w) => rangeBonus(env.state, a, w ?? {}), S + 'range_bonus');
  codex.register('rapid_fire_grant', (env, a, w) => rapidFireGrant(env.state, a, w), S + 'rapid_fire_grant');
  codex.register('redeploy_enhancement', (env, p) => redeployEnhancement(env.state, p), S + 'redeploy_enhancement');
  codex.register('scouts_distance', (env, u) => scoutsDistance(env.state, u), S + 'scouts_distance');
  codex.register('smoky_gubbinz_cover', (env, t, am) => smokyGubbinzCover(env, env.state, t, am), S + 'smoky_gubbinz_cover');
  codex.register('validate_army', (env, army) => validateArmy(armyTables(env), army), S + 'validate_army');
  return codex;
}

