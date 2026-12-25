// CustodesEnhancements.gd (1234 lines) — the 29 Codex: Adeptus Custodes (11e)
// enhancements (WP-C46), checklist 3.3. The engine reaches them through the
// CustodesDetachments façade (detachments.ts; hook `enh` returns
// `enhancementsApi(env)`), except the list-build pass and Superior Creation.
//
// Godot's static `_orb_hits` ledger lives in state.phase_state.codex.orb_hits
// (codex/ledgers.ts). Diffs Godot applies mid-function are applied to a
// scratch copy (custodes/common.ts withScratch) and returned.

import type { Change } from '../../core/diff.ts';
import type { HookEnv } from '../hooks.ts';
import { ENHANCEMENTS, GRANTED_WEAPONS, applyListBuild, displayName, unitEnhancements } from '../../data/army/listbuild/custodes-enhancements.ts';
import { enhKey } from '../../data/army/godot.ts';
import { forceBattleShockTest } from '../../abilities/faction.ts';
import { baseRadiusPx } from '../../geometry/bases.ts';
import { ER_INCHES } from '../../rules/engagement.ts';
import { add, dist, f, mulS, vec } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { codexLedgers, orbHitsAppendDiffs } from '../ledgers.ts';
import { PX_PER_INCH, activePlayer, attachedGroupIds, battleRound, currentPhase, gbool, gint, gstr, hasKeyword, headId, isAlive, isOnBattlefieldPlaced, setFlagDiffs, unit, unitDistanceInches, unitName, units } from '../common.ts';
import type { Dict } from '../common.ts';
import { arrOr, commandPhaseQueries, dictOr, gdFormat, hasLos, isAttachedTo, isDict, gameLog, logInfo, withScratch } from './common.ts';
import type { Scratch } from './common.ts';

// --- keys (:53-114) ---------------------------------------------------------------------

export const BANE = 'bane of abominations';
export const EMPERORS_LIGHT = "emperor's light";
export const CASTELLANS_MARK = "castellan's mark";
export const EAGLES_EYE = "eagle's eye";
export const NOT_A_SHELL = 'not a shell wasted';
export const CADUCATRIX = "pareldor's caducatrix";
export const FLAWLESS = 'flawless bladework';
export const AURIC_EXEMPLAR = 'auric exemplar';
export const HALL_OF_ARMOURIES = 'from the hall of armouries';
export const RADIANT_MANTLE = 'radiant mantle';
export const EDGE_OF_THE_BLADE = 'edge of the blade';
export const AURIFEROUS_ORB = 'auriferous orb';
export const UNSTOPPABLE = 'unstoppable destroyer';
export const GENALCHEMIC = 'genalchemic warding';
export const SALLY_FORTH = 'sally forth';
export const AURIC_EAGLE = 'auric eagle';
export const ARAE_SHRIKE = 'arae-shrike';
export const CELERITOUS = 'celeritous sentries';
export const SHROUD = 'shroud of the hidden blade';
export const SUPERIOR_CREATION = 'superior creation';
export const INSPIRATIONAL = 'inspirational exemplar';
export const LIGHTNING_DESCENT = 'lightning descent';
export const LEONINE = 'leonine ferocity';
export const MEMENTO = 'memento moritoi';
export const AUGURY = 'augury uplink';
export const ANTI_GRAV = 'anti-gravitic mobility';
export const COMBAT_DEPLOYMENT = 'combat deployment';
export const OBLIVION_KNIGHT = 'oblivion knight';
export const HUNTRESS = "huntress' eye";

// The tables and the list-build pass are the data layer's port (one copy):
// src/data/army/listbuild/custodes-enhancements.ts.
export { ENHANCEMENTS, GRANTED_WEAPONS, GRANTED_ABILITIES, STAT_BONUSES, displayName, applyListBuild } from '../../data/army/listbuild/custodes-enhancements.ts';
const ENH_KEYS = Object.keys(ENHANCEMENTS);

// --- rule offers / flags (:143-193) ----------------------------------------------------------

export const RULE_PREFIX = 'cus11e_rule_enh_';
export const RULE_EAGLES_EYE = 'cus11e_rule_enh_eagles_eye';
export const RULE_CADUCATRIX = 'cus11e_rule_enh_caducatrix';
export const RULE_INSPIRATIONAL = 'cus11e_rule_enh_inspirational_exemplar';
export const RULE_SALLY_FORTH = 'cus11e_rule_enh_sally_forth';
export const RULE_HUNTRESS = 'cus11e_rule_enh_huntress_eye';
export const RULE_BLINDING_LIGHT = 'cus11e_rule_enh_blinding_light';
export const WINDOW_PHASE_START = 'cus11e_phase_start';

export const F_EAGLES_EYE_USED = 'cus11e_eagles_eye_used';
export const F_EAGLES_EYE_ACTIVE = 'cus11e_eagles_eye_active';
export const F_CADUCATRIX_USED = 'cus11e_caducatrix_used';
export const F_INSPIRATIONAL_ROUND = 'cus11e_inspirational_round';
export const F_SALLY_FORTH = 'cus11e_sally_forth';
export const F_SALLY_FORTH_STAMP = 'cus11e_sally_forth_stamp';
export const F_HUNTRESS_STAMP = 'cus11e_huntress_stamp';
export const F_BLINDING_LIGHT = 'cus11e_blinding_light_by';
export const F_BLINDING_LIGHT_STAMP = 'cus11e_blinding_light_stamp';
export const F_COMBAT_DEPLOYMENT = 'cus11e_combat_deployment';
export const F_SUPERIOR_CREATION_DONE = 'cus11e_superior_creation_done';
export const F_LEONINE_STAMP = 'cus11e_leonine_stamp';
export const F_CELERITOUS_STAMP = 'cus11e_celeritous_stamp';

export const INSPIRATIONAL_RANGE_IN = 9.0;
export const SALLY_FORTH_RANGE_IN = 6.0;
export const HUNTRESS_RANGE_IN = 12.0;
export const ARAE_SHRIKE_RANGE_IN = 12.0;
export const UNSTOPPABLE_MOVE_IN = 4.0;
export const SUPERIOR_CREATION_WOUNDS = 3;

// --- basics (:199-341) -------------------------------------------------------------------------

export { enhKey, unitEnhancements };
export const isCodexEnhancement = (name: string): boolean => ENH_KEYS.includes(enhKey(name));

/** _board_or_state(board). */
export function bos(state: Dict, board: Dict | undefined): Dict {
  return isDict(board) && Object.prototype.hasOwnProperty.call(board, 'units') ? board : state;
}

export function has(u: Dict, key: string): boolean {
  return isDict(u) && Object.keys(u).length > 0 && unitEnhancements(u).includes(key);
}

/** The unit dicts of `u`'s Attached unit (the caller's dict stands for its own unit). */
export function groupUnits(state: Dict, u: Dict, board?: Dict): Dict[] {
  const uid = gstr(u.id ?? '');
  if (uid === '') return [u];
  const all = dictOr(bos(state, board).units);
  const out: Dict[] = [];
  for (const gid of attachedGroupIds(state, uid)) {
    const gu = gid === uid ? u : dictOr(all[gid]);
    if (Object.keys(gu).length > 0) out.push(gu);
  }
  if (out.length === 0) out.push(u);
  return out;
}

export function groupBearer(state: Dict, u: Dict, key: string, board?: Dict): Dict {
  if (!isDict(u) || Object.keys(u).length === 0) return {};
  for (const gu of groupUnits(state, u, board)) if (unitEnhancements(gu).includes(key)) return gu;
  return {};
}

export const groupHas = (state: Dict, u: Dict, key: string, board?: Dict): boolean => Object.keys(groupBearer(state, u, key, board)).length > 0;

export function groupKw(state: Dict, u: Dict, kw: string, board?: Dict): boolean {
  for (const gu of groupUnits(state, u, board)) if (hasKeyword(gu, kw)) return true;
  return false;
}

export function bearers(state: Dict, player: number, key: string): Dict[] {
  const out: Dict[] = [];
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) === player && unitEnhancements(u).includes(key)) out.push(u);
  }
  return out;
}

/** The batch's attacks are the BEARER model's own (ranged Attached unit: every listed firing model of the bearer's unit). */
export function attacksByBearer(state: Dict, attacker: Dict, key: string, board?: Dict, ctx: Dict = {}): boolean {
  if (!isDict(attacker) || Object.keys(attacker).length === 0) return false;
  const mids = arrOr(ctx.model_ids);
  if (has(attacker, key)) {
    for (const mid of mids) if (gstr(mid).indexOf(':') > 0) return false;
    return true;
  }
  if (mids.length === 0) return false;
  const all = dictOr(bos(state, board).units);
  for (const mid of mids) {
    const s = gstr(mid);
    const sep = s.indexOf(':');
    if (sep <= 0) return false;
    if (!has(dictOr(all[s.slice(0, sep)]), key)) return false;
  }
  return true;
}

export function stamp(state: Dict): string {
  const meta = dictOr(state.meta);
  return `${gint(meta.battle_round ?? 1)}:${gint(meta.active_player ?? 1)}:${gint(meta.phase ?? -1)}`;
}

export function turnStamp(state: Dict): string {
  const meta = dictOr(state.meta);
  return `${gint(meta.battle_round ?? 1)}:${gint(meta.active_player ?? 1)}`;
}

const log = (env: HookEnv, msg: string): void => logInfo(env, '[CustodesEnhancements] ' + msg);
/** _log(msg) + _event(player, msg): one debug line (the _log one) and the Game Log entry (CustodesEnhancements.gd:316-320). */
const logEvent = (env: HookEnv, player: number, msg: string): void => gameLog(env, player, msg, '[CustodesEnhancements] ' + msg);

function flagDiffsGroup(state: Dict, unitId: string, flag: string, value: unknown): Change[] {
  return setFlagDiffs(attachedGroupIds(state, unitId), flag, value);
}

function battleShockedGroup(state: Dict, u: Dict): boolean {
  for (const gu of groupUnits(state, u)) if (gbool(dictOr(gu.flags).battle_shocked ?? false)) return true;
  return false;
}

/** Godot `str(Array)` of an array of ints: [1, 2]. */
const gdIntArr = (a: readonly number[]): string => `[${a.join(', ')}]`;

export function grantedWeaponNames(): string[] {
  return Object.keys(GRANTED_WEAPONS).map((k) => gstr(GRANTED_WEAPONS[k].name));
}

// --- combat (:421-504) --------------------------------------------------------------------------------

function chargedThisTurn(state: Dict, u: Dict, board?: Dict): boolean {
  for (const gu of groupUnits(state, u, board)) if (gbool(dictOr(gu.flags).charged_this_turn ?? false)) return true;
  return false;
}

export function hitEffects(state: Dict, attacker: Dict, target: Dict, _isMelee: boolean, board?: Dict, ctx: Dict = {}): Dict[] {
  const out: Dict[] = [];
  if (gint(attacker.owner, 0) !== gint(target.owner ?? -1) && groupHas(state, target, RADIANT_MANTLE, board)) out.push({ kind: 'minus_one', source: 'Radiant Mantle', note: "defender's enhancement" });
  for (const gu of groupUnits(state, attacker, board)) {
    const by = gint(dictOr(gu.flags)[F_BLINDING_LIGHT] ?? 0);
    if (by > 0 && by === gint(target.owner ?? -1)) {
      out.push({ kind: 'minus_one', source: 'Blinding Light (Auriferous Orb)', note: "until the start of the Orb player's next turn" });
      break;
    }
  }
  if (groupHas(state, attacker, OBLIVION_KNIGHT, board)) out.push({ kind: 'plus_one', source: 'Oblivion Knight', note: "bearer's unit" });
  if (attacksByBearer(state, attacker, EDGE_OF_THE_BLADE, board, ctx) && chargedThisTurn(state, attacker, board)) out.push({ kind: 'reroll_ones', source: 'Edge of the Blade', note: 'bearer made a charge move this turn' });
  return out;
}

export function woundEffects(state: Dict, attacker: Dict, target: Dict, _isMelee: boolean, _s: number, _t: number, board?: Dict, ctx: Dict = {}): Dict[] {
  const out: Dict[] = [];
  if (gint(attacker.owner, 0) === gint(target.owner ?? -1)) return out;
  if (attacksByBearer(state, attacker, BANE, board, ctx) && (groupKw(state, target, 'CHARACTER', board) || groupKw(state, target, 'MONSTER', board) || groupKw(state, target, 'VEHICLE', board))) {
    out.push({ kind: 'plus_one', source: 'Bane of Abominations', note: 'target is a CHARACTER, MONSTER or VEHICLE unit' });
  }
  if (groupHas(state, attacker, OBLIVION_KNIGHT, board) && (groupKw(state, target, 'PSYKER', board) || battleShockedGroup(state, target))) {
    out.push({ kind: 'plus_one', source: 'Oblivion Knight', note: 'target is a PSYKER or battle-shocked unit' });
  }
  if (attacksByBearer(state, attacker, EDGE_OF_THE_BLADE, board, ctx) && chargedThisTurn(state, attacker, board)) out.push({ kind: 'reroll_ones', source: 'Edge of the Blade', note: 'bearer made a charge move this turn' });
  return out;
}

export function meleeWeaponGrants(attacker: Dict): Dict {
  const out: Dict = { sustained: '', lethal: '', devastating: '', cleave: 0, cleave_source: '' };
  if (has(attacker, FLAWLESS)) out.sustained = 'Flawless Bladework';
  if (has(attacker, HALL_OF_ARMOURIES)) out.devastating = 'From the Hall of Armouries';
  if (has(attacker, AURIC_EXEMPLAR)) {
    out.cleave = 1;
    out.cleave_source = 'Auric Exemplar';
  }
  return out;
}

export function meleeProfileBonus(attacker: Dict): Dict {
  if (has(attacker, MEMENTO)) return { a: 1, s: 1, d: 1, source: 'Memento Moritoi' };
  return { a: 0, s: 0, d: 0, source: '' };
}

export function rangedAttacksBonus(state: Dict, actor: Dict, board?: Dict): number {
  return groupHas(state, actor, NOT_A_SHELL, board) ? 1 : 0;
}

export function fnp(u: Dict): number {
  return has(u, GENALCHEMIC) || has(u, AUGURY) ? 5 : 0;
}

export function invulnSave(state: Dict, target: Dict): number {
  if (has(target, EAGLES_EYE) && gstr(dictOr(target.flags)[F_EAGLES_EYE_ACTIVE] ?? '') === stamp(state)) return 3;
  return 0;
}

// --- movement / charge / fight (:512-620) ------------------------------------------------------------

export const advanceRollBonus = (state: Dict, u: Dict): number => (groupHas(state, u, AURIC_EAGLE) ? 1 : 0);
export const chargeRollBonus = (state: Dict, u: Dict): number => (groupHas(state, u, AURIC_EAGLE) ? 1 : 0);

export function chargeRerollSource(state: Dict, u: Dict): string {
  for (const gu of groupUnits(state, u)) if (gstr(dictOr(gu.flags)[F_COMBAT_DEPLOYMENT] ?? '') === turnStamp(state)) return 'Combat Deployment';
  return '';
}

export const blocksSnapShooting = (state: Dict, target: Dict): boolean => chargeRerollSource(state, target) !== '';

export function onUnitDisembarked(env: HookEnv, unitId: string, transportId: string): Change[] {
  const state = env.state;
  const t = unit(state, transportId);
  const u = unit(state, unitId);
  if (!has(t, COMBAT_DEPLOYMENT) || !hasKeyword(u, 'ADEPTUS CUSTODES')) return [];
  if (gint(u.owner, 0) !== gint(t.owner ?? -1)) return [];
  const diffs = setFlagDiffs([unitId], F_COMBAT_DEPLOYMENT, turnStamp(state));
  logEvent(env, gint(u.owner, 0), `COMBAT DEPLOYMENT — ${unitName(state, unitId)} disembarked from ${unitName(state, transportId)}: it can re-roll charge rolls and cannot be targeted by snap shooting this turn`);
  return diffs;
}

export const fallBackAllowsShoot = (state: Dict, u: Dict): boolean => groupHas(state, u, ANTI_GRAV) && groupKw(state, u, 'GRAV-ASSAULT');

export function advanceAllowsCharge(state: Dict, u: Dict): boolean {
  for (const gu of groupUnits(state, u)) if (gstr(dictOr(gu.flags)[F_SALLY_FORTH] ?? '') === turnStamp(state)) return true;
  return false;
}

export function fightMoveCap(state: Dict, unitId: string, cap: number): number {
  return groupHas(state, unit(state, unitId), UNSTOPPABLE) ? Math.max(cap, UNSTOPPABLE_MOVE_IN) : cap;
}

export const anyConsolidationMode = (state: Dict, unitId: string): boolean => groupHas(state, unit(state, unitId), UNSTOPPABLE);

export function canIngressFirstRound(state: Dict, u: Dict): boolean {
  if (!groupHas(state, u, LIGHTNING_DESCENT)) return false;
  return battleRound(state) === 1 && currentPhase(state) === 7 && activePlayer(state) === gint(u.owner, 0);
}

export function ingressExclusionUnits(state: Dict, arrivingOwner: number): string[] {
  const out: string[] = [];
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) === arrivingOwner || !isOnBattlefieldPlaced(u)) continue;
    if (groupHas(state, u, ARAE_SHRIKE)) out.push(uid);
  }
  return out;
}

const posOf = (m: Dict): V => {
  const p = m.position;
  if (isDict(p)) return vec(Number(p.x ?? 0), Number(p.y ?? 0));
  return vec(0, 0);
};

export function araeShrikeViolation(state: Dict, arrivingUnitId: string, pos: V, baseRadius: number): string {
  const owner = gint(unit(state, arrivingUnitId).owner, 0);
  for (const sid of ingressExclusionUnits(state, owner)) {
    for (const gid of attachedGroupIds(state, sid)) {
      for (const m0 of arrOr(unit(state, gid).models)) {
        const m = dictOr(m0);
        if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
        const r = baseRadiusPx(gint(m.base_mm ?? 32));
        const edgeIn = (dist(pos, posOf(m)) - baseRadius - r) / PX_PER_INCH;
        if (edgeIn <= ARAE_SHRIKE_RANGE_IN) return `within 12" of ${unitName(state, sid)} (Arae-Shrike: enemy units cannot be set up within 12" when making an ingress move)`;
      }
    }
  }
  return '';
}

// --- stratagem overrides (:629-663) --------------------------------------------------------------------

export function stratagemOverride(state: Dict, player: number, stratagemId: string, targetUnitId: string): Dict {
  const none = { applies: false };
  if (targetUnitId === '') return none;
  const sid = stratagemId.replace(/_11e/g, '');
  const u = unit(state, targetUnitId);
  if (Object.keys(u).length === 0 || gint(u.owner, 0) !== player) return none;
  if (sid === 'rapid_ingress') {
    const b = groupBearer(state, u, LEONINE);
    if (Object.keys(b).length === 0) return none;
    for (const bb of bearers(state, player, LEONINE)) if (gstr(dictOr(bb.flags)[F_LEONINE_STAMP] ?? '') === stamp(state)) return none;
    return { applies: true, source: 'Leonine Ferocity', cost_delta: -1, flag: F_LEONINE_STAMP, bearer_id: gstr(b.id ?? '') };
  }
  if (sid === 'heroic_intervention') {
    const b2 = groupBearer(state, u, CELERITOUS);
    if (Object.keys(b2).length === 0 || !groupKw(state, u, 'TRUSTED SENTINEL')) return none;
    if (gstr(dictOr(b2.flags)[F_CELERITOUS_STAMP] ?? '') === stamp(state)) return none;
    return { applies: true, source: 'Celeritous Sentries', cost_delta: -1, flag: F_CELERITOUS_STAMP, bearer_id: gstr(b2.id ?? '') };
  }
  return none;
}

/** Record the override use. Only the Custodes shapes (flag = one of ours): SW / SM overrides record through their own module. */
export function recordStratagemOverride(env: HookEnv, ov: Dict): Change[] {
  if (!gbool(ov.applies ?? false)) return [];
  if (gbool(ov.sw11e ?? false) || gbool(ov.sm11e_m4a ?? false)) return [];
  const flag = gstr(ov.flag ?? '');
  if (flag !== F_LEONINE_STAMP && flag !== F_CELERITOUS_STAMP) return [];
  log(env, `${gstr(ov.source)}: stratagem use at -1CP that does not prevent other uses this phase`);
  return [{ op: 'set', path: `units.${gstr(ov.bearer_id)}.flags.${flag}`, value: stamp(env.state) } as Change];
}

// --- Superior Creation (:673-762) ------------------------------------------------------------------------

/** Each destroyed bearer with the once-per-battle roll unspent: 2+ back up with 3 wounds. {diffs, log_lines}. */
export function resolveSuperiorCreation(env: HookEnv, rngIn?: unknown): Dict {
  const state = env.state;
  const out: { diffs: Change[]; log_lines: string[] } = { diffs: [], log_lines: [] };
  const linePlayer: number[] = []; // each log line's player: Godot's _event(p, line) as it is appended
  let rng = rngIn as { rollD6(n: number): number[] } | null | undefined;
  for (const p of [1, 2]) {
    let spent = false;
    for (const b of bearers(state, p, SUPERIOR_CREATION)) if (gbool(dictOr(b.flags)[F_SUPERIOR_CREATION_DONE] ?? false)) spent = true;
    if (spent) continue;
    for (const b of bearers(state, p, SUPERIOR_CREATION)) {
      if (isAlive(b)) continue;
      const uid = gstr(b.id ?? '');
      const models = arrOr(b.models) as Dict[];
      let idx = -1;
      for (let i = 0; i < models.length; i++) if (models[i].position !== null && models[i].position !== undefined) idx = i;
      if (idx < 0) continue;
      if (rng === null || rng === undefined) rng = env.ctx.seeds.make();
      const roll = rng.rollD6(1)[0];
      out.diffs.push({ op: 'set', path: `units.${uid}.flags.${F_SUPERIOR_CREATION_DONE}`, value: true } as Change);
      if (roll < 2) {
        out.log_lines.push(`SUPERIOR CREATION: ${unitName(state, uid)} rolled ${roll} — stays destroyed (needed 2+)`);
        linePlayer.push(p);
        continue;
      }
      const m = models[idx];
      const deathPos = posOf(m);
      const radius = baseRadiusPx(gint(m.base_mm ?? 32));
      const pos = superiorCreationPosition(env, deathPos, radius, p, state);
      const w = Math.min(SUPERIOR_CREATION_WOUNDS, gint(m.wounds ?? 1));
      out.diffs.push({ op: 'set', path: `units.${uid}.models.${idx}.alive`, value: true } as Change);
      out.diffs.push({ op: 'set', path: `units.${uid}.models.${idx}.current_wounds`, value: w } as Change);
      out.diffs.push({ op: 'set', path: `units.${uid}.models.${idx}.position`, value: { x: pos.x, y: pos.y } } as Change);
      out.log_lines.push(`SUPERIOR CREATION: ${unitName(state, uid)} rolled ${roll} — set back up with ${w} wounds remaining (once per battle)`);
      linePlayer.push(p);
    }
  }
  out.log_lines.forEach((line, i) => logEvent(env, linePlayer[i] ?? 0, line));
  return out;
}

export function superiorCreationPosition(env: HookEnv, deathPos: V, radiusPx: number, owner: number, board: Dict): V {
  if (spotLegal(deathPos, radiusPx, owner, board)) return deathPos;
  const stepPx = 0.5 * PX_PER_INCH;
  for (let ring = 1; ring < 37; ring++) {
    for (let angleStep = 0; angleStep < 16; angleStep++) {
      const angle = (angleStep * Math.PI) / 8.0;
      const cand = add(deathPos, mulS(mulS(vec(f(Math.cos(angle)), f(Math.sin(angle))), stepPx), ring));
      if (!onBattlefield(cand, radiusPx, board)) continue;
      if (spotLegal(cand, radiusPx, owner, board)) return cand;
    }
  }
  logInfo(env, '[CustodesEnhancements] Superior Creation: no legal spot within 18" — death position used');
  return deathPos;
}

function spotLegal(pos: V, radiusPx: number, owner: number, board: Dict): boolean {
  const er = ER_INCHES;
  const all = dictOr(board.units);
  for (const oid of Object.keys(all)) {
    const other = dictOr(all[oid]);
    const enemy = gint(other.owner, 0) !== owner;
    for (const om0 of arrOr(other.models)) {
      const om = dictOr(om0);
      if (!gbool(om.alive ?? true) || om.position === null || om.position === undefined) continue;
      const orad = baseRadiusPx(gint(om.base_mm ?? 32));
      const d = dist(pos, posOf(om));
      if (d < radiusPx + orad) return false;
      if (enemy && (d - radiusPx - orad) / PX_PER_INCH <= er) return false;
    }
  }
  return true;
}

function onBattlefield(pos: V, radiusPx: number, board: Dict): boolean {
  const size = dictOr(dictOr(board.board).size);
  if (Object.keys(size).length === 0) return true;
  const w = Number(size.width ?? 44) * PX_PER_INCH;
  const h = Number(size.height ?? 60) * PX_PER_INCH;
  return pos.x >= radiusPx && pos.y >= radiusPx && pos.x <= w - radiusPx && pos.y <= h - radiusPx;
}

// --- rule offers (:768-1143) ------------------------------------------------------------------------------

export const isRuleOfferId = (sid: string): boolean => sid.startsWith(RULE_PREFIX);

export function windowOffers(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  const out: Dict[] = [];
  switch (windowId) {
    case WINDOW_PHASE_START:
      out.push(...caducatrixOffers(env.state, player), ...inspirationalOffers(env.state, player), ...sallyForthOffers(env.state, player));
      break;
    case 'movement_phase_end':
      out.push(...huntressOffers(env, player));
      break;
    case 'unit_has_shot':
      out.push(...blindingLightOffers(env.state, player, ctx));
      break;
    case 'enemy_targets_unit_fight':
    case 'enemy_targets_unit_shooting':
      out.push(...eaglesEyeOffers(env.state, player, ctx));
      break;
  }
  return out;
}

/** Players with something to decide at the start of this phase, active player first (BasePhase._cus11e_open_phase_start_window). */
export function phaseStartWindowEntries(env: HookEnv): Dict[] {
  const out: Dict[] = [];
  const ph = currentPhase(env.state);
  if (![6, 7, 8, 9, 10].includes(ph)) return out;
  const active = activePlayer(env.state);
  for (const p of [active, active === 1 ? 2 : 1]) {
    if (windowOffers(env, p, WINDOW_PHASE_START, {}).length === 0) continue;
    out.push({ player: p, window_id: WINDOW_PHASE_START, ctx: { header: 'Start of the phase — enhancement abilities', decider_prompt: 'use an enhancement ability?' } });
  }
  return out;
}

export function useRuleOffer(env: HookEnv, player: number, sid: string, targetUnitId: string, ctx: Dict): Dict {
  switch (sid) {
    case RULE_CADUCATRIX:
      return useCaducatrix(env, player, targetUnitId);
    case RULE_INSPIRATIONAL:
      return useInspirational(env, player, targetUnitId);
    case RULE_SALLY_FORTH:
      return useSallyForth(env, player, targetUnitId);
    case RULE_HUNTRESS:
      return useHuntress(env, player, targetUnitId, ctx);
    case RULE_BLINDING_LIGHT:
      return useBlindingLight(env, player, targetUnitId, ctx);
    case RULE_EAGLES_EYE:
      return useEaglesEye(env, player, targetUnitId);
  }
  return { success: false, error: `unknown Custodes enhancement rule offer ${sid}`, diffs: [] };
}

function offer(sid: string, name: string, typeText: string, effect: string, targets: Dict[]): Dict {
  return { stratagem_id: sid, name, cp_cost: 0, cus11e_rule: true, rule: true, type: typeText, effect_text: effect, targets };
}

const minDistToGroup = (state: Dict, u: Dict, b: Dict): number => {
  let d = Infinity;
  for (const gu of groupUnits(state, u)) d = Math.min(d, unitDistanceInches(gu, b));
  return d;
};

// Pareldor's Caducatrix
function caducatrixOffers(state: Dict, player: number): Dict[] {
  const targets: Dict[] = [];
  for (const b of bearers(state, player, CADUCATRIX)) {
    if (gbool(dictOr(b.flags)[F_CADUCATRIX_USED] ?? false) || !isOnBattlefieldPlaced(b)) continue;
    let lost = 0;
    for (const m0 of arrOr(b.models)) {
      const m = dictOr(m0);
      if (gbool(m.alive ?? true)) lost += gint(m.wounds ?? 1) - gint(m.current_wounds ?? m.wounds ?? 1);
    }
    if (lost <= 0) continue;
    const id = gstr(b.id);
    targets.push({ unit_id: id, label: `${unitName(state, id)} (${lost} wound${lost === 1 ? '' : 's'} lost)` });
  }
  if (targets.length === 0) return [];
  return [offer(RULE_CADUCATRIX, "PARELDOR'S CADUCATRIX", 'Enhancement — Aquilan Shield (once per battle, free)', '(Once per battle, per army) At the start of any phase, this model heals D3+3 wounds.', targets)];
}

function useCaducatrix(env: HookEnv, player: number, uid: string): Dict {
  const state = env.state;
  let ok = false;
  for (const o of caducatrixOffers(state, player)) for (const t of o.targets as Dict[]) ok = ok || gstr(t.unit_id) === uid;
  if (!ok) return { success: false, error: `Pareldor's Caducatrix cannot be used on ${uid} now`, diffs: [] };
  const u = unit(state, uid);
  const rng = env.ctx.seeds.make();
  const heal = Math.trunc(Math.ceil(rng.rollD6(1)[0] / 2.0)) + 3;
  const diffs: Change[] = [{ op: 'set', path: `units.${uid}.flags.${F_CADUCATRIX_USED}`, value: true } as Change];
  let healed = 0;
  const models = arrOr(u.models) as Dict[];
  for (let i = 0; i < models.length; i++) {
    const m = models[i];
    if (!gbool(m.alive ?? true)) continue;
    const maxw = gint(m.wounds ?? 1);
    const cur = gint(m.current_wounds ?? maxw);
    const nw = Math.min(maxw, cur + heal - healed);
    healed += nw - cur;
    diffs.push({ op: 'set', path: `units.${uid}.models.${i}.current_wounds`, value: nw } as Change);
    break;
  }
  const msg = `PARELDOR'S CADUCATRIX — ${unitName(state, uid)} heals ${healed} wound${healed === 1 ? '' : 's'} (rolled D3+3 = ${heal})`;
  logEvent(env, player, msg);
  return { success: true, diffs, stratagem_name: "Pareldor's Caducatrix", message: msg };
}

// Inspirational Exemplar
function inspirationalOffers(state: Dict, player: number): Dict[] {
  const bs = bearers(state, player, INSPIRATIONAL);
  if (bs.length === 0) return [];
  for (const b of bs) if (gint(dictOr(b.flags)[F_INSPIRATIONAL_ROUND], -1) === battleRound(state)) return [];
  const targets: Dict[] = [];
  const all = units(state);
  for (const b of bs) {
    if (!isOnBattlefieldPlaced(b)) continue;
    for (const uid of Object.keys(all)) {
      const u = dictOr(all[uid]);
      if (gint(u.owner, 0) !== player || !isOnBattlefieldPlaced(u)) continue;
      if (isAttachedTo(u)) continue;
      if (!hasKeyword(u, 'ADEPTUS CUSTODES') || !battleShockedGroup(state, u)) continue;
      if (targets.some((t) => t.unit_id === uid)) continue;
      const d = minDistToGroup(state, u, b);
      if (d <= INSPIRATIONAL_RANGE_IN + 0.001) targets.push({ unit_id: uid, label: gdFormat('%s (%.1f")', [unitName(state, uid), d]), bearer_id: gstr(b.id) });
    }
  }
  if (targets.length === 0) return [];
  return [offer(RULE_INSPIRATIONAL, 'INSPIRATIONAL EXEMPLAR', 'Enhancement — Auric Champions (once per battle round, free)', '(Once per battle round, per army) At the start of any phase, you can select one friendly battle-shocked ADEPTUS CUSTODES unit within 9" of this model. That unit is no longer battle-shocked.', targets)];
}

function useInspirational(env: HookEnv, player: number, uid: string): Dict {
  const state = env.state;
  let bearer = '';
  for (const o of inspirationalOffers(state, player)) for (const t of o.targets as Dict[]) if (gstr(t.unit_id) === uid) bearer = gstr(t.bearer_id);
  if (bearer === '') return { success: false, error: `Inspirational Exemplar cannot target ${uid} now`, diffs: [] };
  const diffs: Change[] = [{ op: 'set', path: `units.${bearer}.flags.${F_INSPIRATIONAL_ROUND}`, value: battleRound(state) } as Change];
  diffs.push(...setFlagDiffs(attachedGroupIds(state, uid), 'battle_shocked', false));
  const msg = `INSPIRATIONAL EXEMPLAR — ${unitName(state, uid)} is no longer battle-shocked`;
  logEvent(env, player, msg);
  return { success: true, diffs, stratagem_name: 'Inspirational Exemplar', message: msg };
}

// Sally Forth
function sallyForthOffers(state: Dict, player: number): Dict[] {
  if (currentPhase(state) !== 9 || activePlayer(state) !== player) return [];
  const targets: Dict[] = [];
  const all = units(state);
  for (const b of bearers(state, player, SALLY_FORTH)) {
    if (!isOnBattlefieldPlaced(b) || gstr(dictOr(b.flags)[F_SALLY_FORTH_STAMP] ?? '') === stamp(state)) continue;
    for (const uid of Object.keys(all)) {
      const u = dictOr(all[uid]);
      if (gint(u.owner, 0) !== player || !isOnBattlefieldPlaced(u)) continue;
      if (isAttachedTo(u)) continue;
      if (!(hasKeyword(u, 'ADEPTUS CUSTODES') && groupKw(state, u, 'INFANTRY'))) continue;
      const d = minDistToGroup(state, u, b);
      if (d > SALLY_FORTH_RANGE_IN + 0.001) continue;
      let advanced = false;
      for (const gu of groupUnits(state, u)) if (gbool(dictOr(gu.flags).advanced ?? false)) advanced = true;
      targets.push({ unit_id: uid, label: `${unitName(state, uid)}${advanced ? ' (advanced)' : ''}`, bearer_id: gstr(b.id), advanced });
    }
  }
  if (targets.length === 0) return [];
  return [offer(RULE_SALLY_FORTH, 'SALLY FORTH', 'Enhancement — Solar Watch (free)', 'At the start of your Charge phase, select one friendly ADEPTUS CUSTODES INFANTRY unit within 6" of this model. If that unit made an advance move this turn, that advance move does not prevent that unit from being eligible to declare a charge.', targets)];
}

function useSallyForth(env: HookEnv, player: number, uid: string): Dict {
  const state = env.state;
  let bearer = '';
  for (const o of sallyForthOffers(state, player)) for (const t of o.targets as Dict[]) if (gstr(t.unit_id) === uid) bearer = gstr(t.bearer_id);
  if (bearer === '') return { success: false, error: `Sally Forth cannot select ${uid} now`, diffs: [] };
  const diffs: Change[] = [{ op: 'set', path: `units.${bearer}.flags.${F_SALLY_FORTH_STAMP}`, value: stamp(state) } as Change];
  diffs.push(...flagDiffsGroup(state, uid, F_SALLY_FORTH, turnStamp(state)));
  const msg = `SALLY FORTH — ${unitName(state, uid)}'s advance move does not prevent it from declaring a charge this turn`;
  logEvent(env, player, msg);
  return { success: true, diffs, stratagem_name: 'Sally Forth', message: msg, reopen_window: false };
}

// Huntress' Eye
function huntressOffers(env: HookEnv, player: number): Dict[] {
  const state = env.state;
  if (activePlayer(state) !== player || currentPhase(state) !== 7) return [];
  const targets: Dict[] = [];
  const all = units(state);
  for (const b of bearers(state, player, HUNTRESS)) {
    if (!isOnBattlefieldPlaced(b) || gstr(dictOr(b.flags)[F_HUNTRESS_STAMP] ?? '') === stamp(state)) continue;
    const head = headId(state, gstr(b.id));
    const opts: Dict[] = [];
    for (const eid of Object.keys(all)) {
      const e = dictOr(all[eid]);
      if (gint(e.owner, 0) === player || !isOnBattlefieldPlaced(e)) continue;
      if (isAttachedTo(e)) continue;
      let d = Infinity;
      let visible = false;
      for (const gid of attachedGroupIds(state, head)) {
        d = Math.min(d, unitDistanceInches(unit(state, gid), e));
        if (hasLos(env, state, gid, eid)) visible = true;
      }
      if (d > HUNTRESS_RANGE_IN + 0.001 || !visible) continue;
      opts.push({ id: eid, label: gdFormat('%s (%.1f")', [unitName(state, eid), d]) });
    }
    if (opts.length === 0) continue;
    const bid = gstr(b.id);
    targets.push({ unit_id: bid, label: unitName(state, bid), secondary: { kind: 'unit', prompt: "HUNTRESS' EYE: select one visible enemy unit within 12\" — it makes a battle-shock roll at -1", options: opts } });
  }
  if (targets.length === 0) return [];
  return [offer(RULE_HUNTRESS, "HUNTRESS' EYE", 'Enhancement — Null Maiden Vigil (free)', 'In your Movement phase, you can select one visible enemy unit within 12" of this unit. That unit makes a battle-shock roll, with -1 to that battle-shock roll.', targets)];
}

/**
 * FactionAbilityManager.force_battle_shock_test(unit_id, mod, source) on the
 * scratch state: Leadership from CommandPhase._get_effective_leadership
 * (injected, 2.11), the dice from RulesEngine.make_rng() drawn only when the
 * roll is made (Godot makes the RNG after its MOB MENTALITY early return).
 */
export function forcedBattleShock(env: HookEnv, s: Scratch, unitId: string, mod: number, source: string): Dict {
  const ld = commandPhaseQueries(env)._get_effective_leadership(s.state, unitId);
  let g: ReturnType<HookEnv['ctx']['seeds']['make']> | null = null;
  const rng = { randi_range: (a: number, b: number): number => (g ??= env.ctx.seeds.make()).randiRange(a, b) };
  return forceBattleShockTest(env.ctx, s.state, s.tx, unitId, ld, rng, mod, source);
}

function useHuntress(env: HookEnv, player: number, bearerId: string, ctx: Dict): Dict {
  const state = env.state;
  const eid = gstr(ctx.secondary_id ?? '');
  let ok = false;
  for (const o of huntressOffers(env, player)) {
    for (const t of o.targets as Dict[]) {
      if (gstr(t.unit_id) !== bearerId) continue;
      for (const opt of arrOr(dictOr(t.secondary).options)) ok = ok || gstr(dictOr(opt).id) === eid;
    }
  }
  if (!ok) return { success: false, error: "Huntress' Eye: pick a visible enemy unit within 12\"", diffs: [] };
  let line = `HUNTRESS' EYE — ${unitName(state, bearerId)} glares at ${unitName(state, eid)}`;
  const { diffs } = withScratch(state, (s) => {
    s.apply([{ op: 'set', path: `units.${bearerId}.flags.${F_HUNTRESS_STAMP}`, value: stamp(state) } as Change]);
    const e = unit(s.state, eid);
    const immune = commandPhaseQueries(env)._has_battle_shock_immunity(arrOr(dictOr(e.meta).keywords), arrOr(dictOr(e.meta).abilities));
    if (immune) line += ': it is immune to battle-shock';
    else {
      const r = forcedBattleShock(env, s, eid, -1, "Huntress' Eye");
      line += gdFormat(': battle-shock roll %s -1 = %d vs Ld %d — %s', [gdIntArr(arrOr(r.dice) as number[]), gint(r.total ?? 0), gint(r.leadership ?? 0), gbool(r.passed ?? true) ? 'passed' : 'FAILED, battle-shocked']);
    }
  });
  logEvent(env, player, line);
  return { success: true, diffs, stratagem_name: "Huntress' Eye", message: line };
}

// Auriferous Orb: BLINDING LIGHT
function blindingLightOffers(state: Dict, player: number, ctx: Dict): Dict[] {
  if (activePlayer(state) !== player || currentPhase(state) !== 8) return [];
  const shooter = gstr(ctx.unit_id ?? '');
  if (shooter === '') return [];
  let bearer: Dict = {};
  for (const gid of attachedGroupIds(state, shooter)) {
    const gu = unit(state, gid);
    if (has(gu, AURIFEROUS_ORB)) bearer = gu;
  }
  if (Object.keys(bearer).length === 0 || gstr(dictOr(bearer.flags)[F_BLINDING_LIGHT_STAMP] ?? '') === stamp(state)) return [];
  const opts: Dict[] = [];
  for (const tid of orbHitUnitIds(state, shooter)) {
    const t = unit(state, tid);
    if (Object.keys(t).length === 0 || !isAlive(t) || gint(t.owner, 0) === player) continue;
    opts.push({ id: tid, label: unitName(state, tid) });
  }
  if (opts.length === 0) return [];
  const bid = gstr(bearer.id);
  return [offer(RULE_BLINDING_LIGHT, 'BLINDING LIGHT (Auriferous Orb)', 'Enhancement weapon ability — Emissaries Imperatus (free)',
    "In your Shooting phase, when this unit has shot, select one enemy unit hit by this unit's Auriferous Orb weapon. That enemy unit's attacks have -1 to hit rolls until the start of your next turn.",
    [{ unit_id: bid, label: unitName(state, bid), secondary: { kind: 'unit', prompt: 'BLINDING LIGHT: select one enemy unit hit by the Auriferous Orb', options: opts } }])];
}

function useBlindingLight(env: HookEnv, player: number, bearerId: string, ctx: Dict): Dict {
  const state = env.state;
  const eid = gstr(ctx.secondary_id ?? '');
  let ok = false;
  for (const o of blindingLightOffers(state, player, ctx)) for (const t of o.targets as Dict[]) for (const opt of arrOr(dictOr(t.secondary).options)) ok = ok || gstr(dictOr(opt).id) === eid;
  if (!ok) return { success: false, error: 'Blinding Light: pick an enemy unit hit by the Auriferous Orb', diffs: [] };
  const diffs: Change[] = [{ op: 'set', path: `units.${bearerId}.flags.${F_BLINDING_LIGHT_STAMP}`, value: stamp(state) } as Change];
  diffs.push(...flagDiffsGroup(state, headId(state, eid), F_BLINDING_LIGHT, player));
  const msg = `BLINDING LIGHT — ${unitName(state, eid)}'s attacks have -1 to hit until the start of your next turn`;
  logEvent(env, player, msg);
  return { success: true, diffs, stratagem_name: 'Blinding Light', message: msg, reopen_window: true };
}

/** note_orb_hits: the ledger write (state.phase_state.codex.orb_hits). */
export function noteOrbHits(env: HookEnv, shooterId: string, targetUnitId: string, hits: number): Change[] {
  if (shooterId === '' || targetUnitId === '' || hits <= 0) return [];
  const state = env.state;
  const key = `${headId(state, shooterId)}|${stamp(state)}`;
  const head = headId(state, targetUnitId);
  log(env, `Auriferous Orb (${shooterId}) hit ${head} — BLINDING LIGHT target`);
  return orbHitsAppendDiffs(state, key, head);
}

export function orbHitUnitIds(state: Dict, shooterId: string): string[] {
  return [...(codexLedgers(state).orb_hits[`${headId(state, shooterId)}|${stamp(state)}`] ?? [])];
}

// Eagle's Eye
function eaglesEyeOffers(state: Dict, player: number, ctx: Dict): Dict[] {
  const targets: Dict[] = [];
  const tids = arrOr(ctx.target_unit_ids);
  for (const b of bearers(state, player, EAGLES_EYE)) {
    if (gbool(dictOr(b.flags)[F_EAGLES_EYE_USED] ?? false) || !isAlive(b)) continue;
    const head = headId(state, gstr(b.id));
    let targeted = false;
    for (const tid of tids) if (headId(state, gstr(tid)) === head) targeted = true;
    if (!targeted) continue;
    targets.push({ unit_id: gstr(b.id), label: unitName(state, gstr(b.id)) });
  }
  if (targets.length === 0) return [];
  return [offer(RULE_EAGLES_EYE, "EAGLE'S EYE", 'Enhancement — Guardians of the Throne (once per battle, free)', '(Once per battle, per army) When attacks are allocated to this model, you can use this ability. If you do, this model has 3+ InSv (until the end of the phase).', targets)];
}

function useEaglesEye(env: HookEnv, player: number, bearerId: string): Dict {
  const state = env.state;
  const b = unit(state, bearerId);
  if (!has(b, EAGLES_EYE) || gint(b.owner, 0) !== player || gbool(dictOr(b.flags)[F_EAGLES_EYE_USED] ?? false)) return { success: false, error: `Eagle's Eye cannot be used on ${bearerId}`, diffs: [] };
  const diffs: Change[] = [
    { op: 'set', path: `units.${bearerId}.flags.${F_EAGLES_EYE_USED}`, value: true } as Change,
    { op: 'set', path: `units.${bearerId}.flags.${F_EAGLES_EYE_ACTIVE}`, value: stamp(state) } as Change,
  ];
  const msg = `EAGLE'S EYE — ${unitName(state, bearerId)} has a 3+ invulnerable save this phase (once per battle)`;
  logEvent(env, player, msg);
  return { success: true, diffs, stratagem_name: "Eagle's Eye", message: msg };
}

// --- AI (:1149-1199) ----------------------------------------------------------------------------------------

export function aiDecide(state: Dict, _player: number, _windowId: string, offers: unknown[], _ctx: Dict): Dict {
  const ai = (sid: string, uid: string, c: Dict, o: Dict): Dict => ({ use: true, stratagem_id: sid, target_unit_id: uid, context: c, name: gstr(o.name ?? sid) });
  for (const o0 of offers) {
    const o = dictOr(o0);
    const sid = gstr(o.stratagem_id ?? '');
    if (!isRuleOfferId(sid)) continue;
    const targets = arrOr(o.targets) as Dict[];
    if (targets.length === 0) continue;
    switch (sid) {
      case RULE_CADUCATRIX:
        for (const t of targets) {
          const u = unit(state, gstr(t.unit_id));
          for (const m0 of arrOr(u.models)) {
            const m = dictOr(m0);
            if (gbool(m.alive ?? true) && gint(m.wounds ?? 1) - gint(m.current_wounds ?? 0) >= 4) return ai(sid, gstr(t.unit_id), {}, o);
          }
        }
        break;
      case RULE_INSPIRATIONAL:
      case RULE_SALLY_FORTH: {
        let pick = '';
        for (const t of targets) {
          if (sid === RULE_SALLY_FORTH && !gbool(t.advanced ?? false)) continue;
          pick = gstr(t.unit_id);
          break;
        }
        if (pick !== '') return ai(sid, pick, {}, o);
        break;
      }
      case RULE_HUNTRESS:
      case RULE_BLINDING_LIGHT: {
        const t0 = targets[0];
        let best = '';
        let bestPts = -1.0;
        for (const opt of arrOr(dictOr(t0.secondary).options)) {
          const e = unit(state, gstr(dictOr(opt).id));
          if (sid === RULE_HUNTRESS && battleShockedGroup(state, e)) continue;
          const pts = Number(dictOr(e.meta).points ?? 0);
          if (pts > bestPts) {
            bestPts = pts;
            best = gstr(dictOr(opt).id);
          }
        }
        if (best !== '') return ai(sid, gstr(t0.unit_id), { secondary_id: best }, o);
        break;
      }
      case RULE_EAGLES_EYE:
        for (const t of targets) if (!isAttachedTo(unit(state, gstr(t.unit_id)))) return ai(sid, gstr(t.unit_id), {}, o);
        break;
    }
  }
  return {};
}

// --- lifecycle (:1207-1234) -----------------------------------------------------------------------------------

/** Start of `player`'s Command phase: their Blinding Light ends; stale Sally Forth / Combat Deployment flags go. */
export function onCommandPhaseStart(env: HookEnv, state: Dict, player: number): Change[] {
  const all = units(state);
  const diffs: Change[] = [];
  for (const uid of Object.keys(all)) {
    const flags = dictOr(dictOr(all[uid]).flags);
    if (Object.prototype.hasOwnProperty.call(flags, F_BLINDING_LIGHT) && gint(flags[F_BLINDING_LIGHT] ?? 0) === player) diffs.push({ op: 'remove', path: `units.${uid}.flags.${F_BLINDING_LIGHT}` } as Change);
    for (const fl of [F_SALLY_FORTH, F_COMBAT_DEPLOYMENT]) {
      if (Object.prototype.hasOwnProperty.call(flags, fl) && gstr(flags[fl] ?? '') !== turnStamp(state)) diffs.push({ op: 'remove', path: `units.${uid}.flags.${fl}` } as Change);
    }
  }
  if (diffs.length > 0) log(env, `start of P${player}'s Command phase — ${diffs.length} enhancement flag op(s) cleared`);
  return diffs;
}

// --- the façade object (hook `enh`: CustodesDetachments.enh()) --------------------------------------------------

/** What Godot's `CustodesDetachments.enh()` returns, bound to the live state. */
export interface CustodesEnhancementsApi {
  melee_profile_bonus(attacker: Dict): Dict;
  ranged_attacks_bonus(actor: Dict, board?: Dict): number;
  stratagem_override(player: number, stratagemId: string, targetUnitId: string): Dict;
  record_stratagem_override(ov: Dict): Change[];
  phase_start_window_entries(): Dict[];
  blocks_snap_shooting(target: Dict): boolean;
  window_offers(player: number, windowId: string, ctx: Dict): Dict[];
  use_rule_offer(player: number, sid: string, targetUnitId: string, ctx: Dict): Dict;
  is_rule_offer_id(sid: string): boolean;
  ai_decide(player: number, windowId: string, offers: unknown[], ctx: Dict): Dict;
  apply_list_build(unitId: string, unit: Dict): string[];
}

export function enhancementsApi(env: HookEnv): CustodesEnhancementsApi {
  const state = env.state;
  return {
    melee_profile_bonus: (attacker) => meleeProfileBonus(attacker),
    ranged_attacks_bonus: (actor, board) => rangedAttacksBonus(state, actor, board),
    stratagem_override: (p, sid, tid) => stratagemOverride(state, p, sid, tid),
    record_stratagem_override: (ov) => recordStratagemOverride(env, ov),
    phase_start_window_entries: () => phaseStartWindowEntries(env),
    blocks_snap_shooting: (t) => blocksSnapShooting(state, t),
    window_offers: (p, w, c) => windowOffers(env, p, w, c),
    use_rule_offer: (p, sid, tid, c) => useRuleOffer(env, p, sid, tid, c),
    is_rule_offer_id: (sid) => isRuleOfferId(sid),
    ai_decide: (p, w, o, c) => aiDecide(state, p, w, o, c),
    apply_list_build: (uid, u) => applyListBuild(uid, u),
  };
}
