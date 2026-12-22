// Codex: Orks (11e) enhancements, the part the game runs from its start
// through the first Command phase (checklist 3.2, OrkEnhancements11e.gd):
//   basics: has / holder / bearers                      :160-311
//   setup-phase grants: Tellyporta Boss Deep Strike, Kill Kommanda
//     Infiltrators / Stealth, LEADER extras, Minefield Detail Scouts 6"   :855-888
//   Boss Boomer (WAGON with an embarked WARBOSS)         :1027-1041
//   phase transitions: expiry, Mekwaaagh! Mastermind, Surly as a Squiggoth :1475-1601
// "enabled()" is `GameConstants.edition >= 11`: always true in the engine.

import { cloneValue } from '../../core/diff.ts';
import type { Change } from '../../core/diff.ts';
import { playerDetachmentKeys } from '../../data/army/army-detachments.ts';
import {
  PH,
  activePlayer,
  flagsOf,
  gbool,
  gint,
  gstr,
  hasKeyword,
  isAlive,
  isEmbarked,
  isOnBattlefield,
  isRiledUp,
  turnKey,
  unit,
  units,
} from '../common.ts';
import type { Dict } from '../common.ts';
import { ABILITY_NAMES, ENHANCEMENT_DETACHMENT, ENHANCEMENT_NAMES } from './names.ts';
import { F_RILED, abilityName, armyUsedInBattle, fold, group, orkUnported, rileUpDiffs } from './abilities.ts';

export const F_DREADHERDER = 'ork11e_enh_dreadherder';
export const F_TSHOKKA = 'ork11e_enh_tshokka';
export const F_INFESTED = 'ork11e_enh_infested';
export const F_SUPA_SEL = 'ork11e_enh_supa_glowy_weapons';
export const F_SURLY = 'ork11e_enh_surly';
export const USE_PREFIX = 'enh_';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const uidOf = (u: Dict): string => gstr(u?.id ?? '');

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

/**
 * OrkEnhancements11e.has(u, slug, det): `u` carries the codex enhancement and
 * it is in force (an ORKS unit whose owner's detachments list it). `det`
 * overrides the owner's detachments (one name or an array).
 */
export function has(state: Dict, u: Dict, slug: string, det: unknown = ''): boolean {
  if (!isDict(u) || Object.keys(u).length === 0 || !Object.prototype.hasOwnProperty.call(ENHANCEMENT_NAMES, slug)) return false;
  if (!enhNames(u).includes(ENHANCEMENT_NAMES[slug])) return false;
  if (!hasKeyword(u, 'ORKS')) return false;
  let dets: string[];
  if (Array.isArray(det)) dets = det.map((d) => detKey(gstr(d)));
  else if (gstr(det) !== '') dets = [detKey(gstr(det))];
  else dets = detachmentsOf(state, gint(u.owner, 0));
  return dets.includes(ENHANCEMENT_DETACHMENT[slug]);
}

export function holder(state: Dict, unitId: string, slug: string): string {
  for (const gid of group(state, unitId)) if (has(state, unit(state, gid), slug)) return gid;
  return '';
}

export function groupHas(state: Dict, unitId: string, slug: string): boolean {
  return unitId !== '' && holder(state, unitId, slug) !== '';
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

// --- setup-phase grants (:855-888) ---------------------------------------------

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

// --- Boss Boomer (:1027-1041) ------------------------------------------------------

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

// --- phase transitions (:1480-1601) ----------------------------------------------------

/** OrkEnhancements11e.on_phase_transition, in place on `work`. */
export function enhancementsOnPhaseTransition(work: Dict, oldPhase: number, newPhase: number): void {
  const all = units(work);
  const active = activePlayer(work);
  const tk = turnKey(work);
  for (const uid of Object.keys(all)) {
    const flags = dictOr(dictOr(all[uid]).flags);
    if (oldPhase === PH.SHOOTING && newPhase !== PH.SHOOTING) {
      delete flags[F_TSHOKKA];
      delete flags[F_SUPA_SEL];
    }
    if (newPhase === PH.COMMAND) {
      delete flags[F_DREADHERDER];
      const inf = flags[F_INFESTED];
      if (isDict(inf) && gint(inf.player, 0) === active && gstr(inf.set_turn_key ?? '') !== tk) delete flags[F_INFESTED];
    }
  }
  if (oldPhase !== newPhase) surlyEndOfPhase(work, oldPhase);
  applyPermanentStates(work);
  surlyStamp(work, newPhase);
}

/** Mekwaaagh! Mastermind: "This unit is riled up.", re-asserted at every phase start. */
function applyPermanentStates(work: Dict): void {
  const all = units(work);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (!has(work, u, 'mekwaaagh_mastermind')) continue;
    if (!isOnBattlefield(u) && !isEmbarked(u)) continue;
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

/** Surly as a Squiggoth: a bearer alive at the phase start and dead now rolls its 2+ revival. */
function surlyEndOfPhase(work: Dict, oldPhase: number): void {
  for (const uid of bearers(work, 'surly_as_a_squiggoth')) {
    const u = unit(work, uid);
    const marker = dictOr(u.flags)[F_SURLY];
    if (!isDict(marker) || !gbool(marker.alive ?? false)) continue;
    const models: Dict[] = u.models ?? [];
    if (models.length === 0 || gbool(models[0].alive ?? true)) continue;
    if (armyUsedInBattle(work, gint(u.owner, 0), `${USE_PREFIX}surly_as_a_squiggoth`) >= 1) continue;
    // Godot rolls Ab._d6(Ab._rng()) here (make_rng: the shared test-seed counter) and
    // searches rings of 0.25" for a spot (_surly_spot). Not ported yet.
    orkUnported('OrkEnhancements11e._surly_end_of_phase', `${uid} destroyed in phase ${oldPhase}: revival roll + _surly_spot`);
  }
}
