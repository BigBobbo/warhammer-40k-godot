// SMCodexACombat.gd (scripts/codex/space_marines, 665 lines): Codex: Space
// Marines (11e) generic detachment stratagems that change ATTACKS (WP-M3a).
// Dispatcher: codex.ts (SMCodex11e).
//
//   STORM OF DEVASTATION (Gladius) unit_selected_to_shoot: ranged [IGNORES COVER]
//   A WORTHY DEATH       (Gladius) enemy_targets_unit_fight: the engine's Fight On Death
//   ARMOUR OF CONTEMPT   (Gladius) enemy_targets_unit_shooting / _fight: -1 AP until that enemy has attacked
//   MIGHT OF ANGELS      (Gladius) unit_selected_to_fight: melee [LANCE]
//   HEADHUNTER DOCTRINE  (Ironstorm) unit_selected_to_shoot: ranged [LETHAL HITS: MONSTER/VEHICLE]
//   LAYERED CERAMITE     (Ironstorm) S panel, any phase: FNP 5+ against mortal wounds
//   HURTLING TARGETS     (Stormlance) enemy_targets_unit_shooting: -1 to hit for ranged attacks
//   STRIKE FROM THE SHADOWS (Phobos Shadow / Shock Force): a hidden PHOBOS unit +1 S and [LETHAL HITS]
//   RELENTLESS ASSAULT   (Tacticus Attack Force): [SUSTAINED HITS 1] or [LETHAL HITS] (variant)
//   UMBRAL EVASION       (Phobos Shock Force) enemy_targets_unit_shooting: as HURTLING TARGETS (PHOBOS)
//
// Godot's in-place expiry (clear) and ARMOUR OF CONTEMPT's end
// (on_unit_has_attacked) return their writes as diffs. Godot's
// GameEventLog.add_player_entry lines (_log's Common.game_log) go through
// core gameLog (a game_log event; the logger line is the DebugLogger line).

import type { Change } from '../../core/diff.ts';
import { createAttackEnv } from '../../attack/env.ts';
import { terrainDeps } from '../../attack/ranged.ts';
import { createTargetingMemo, isModelHidden } from '../../rules/visibility.ts';
import * as ML from '../../rules/modifier-ledger.ts';
import type { HookEnv } from '../hooks.ts';
import { PH, activePlayer, attachedGroupIds, currentPhase, gbool, gint, gstr, groupTargetEntry, groupLabel, hasAnyKeyword, headId, setFlagDiffs, unit, units } from '../common.ts';
import type { Dict } from '../common.ts';
import {
  engagedEnemyIds,
  enemyHeads,
  friendlyHeads,
  groupDistanceInches,
  groupHasAnyKeyword,
  groupHasKeyword,
  groupHasMeleeWeapons,
  groupHasRangedWeapons,
  groupIn,
  groupIsMonsterOrVehicle,
  groupPoints,
  isOnBattlefield,
  loadoutOf,
  logInfo,
} from '../astartes/common.ts';
import type { SmCodexGroup } from './group-api.ts';
import { gameLog } from '../../core/game-log.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

export const CSV_STORM = 'storm-of-devastation-gladius-task-force';
export const CSV_WORTHY = 'a-worthy-death-gladius-task-force';
export const CSV_CONTEMPT = 'armour-of-contempt-gladius-task-force';
export const CSV_ANGELS = 'might-of-angels-gladius-task-force';
export const CSV_HEADHUNTER = 'headhunter-doctrine-ironstorm-spearhead';
export const CSV_CERAMITE = 'layered-ceramite-ironstorm-spearhead';
export const CSV_HURTLING = 'hurtling-targets-stormlance-task-force';
export const CSV_SHADOWS_A = 'strike-from-the-shadows-phobos-shadow-force';
export const CSV_SHADOWS_B = 'strike-from-the-shadows-phobos-shock-force';
export const CSV_RELENTLESS = 'relentless-assault-tacticus-attack-force';
export const CSV_UMBRAL = 'umbral-evasion-phobos-shock-force';

const W_SHOOT_TARGETS = 'enemy_targets_unit_shooting';
const W_FIGHT_TARGETS = 'enemy_targets_unit_fight';
const W_SELECTED_TO_FIGHT = 'unit_selected_to_fight';
const W_SELECTED_TO_SHOOT = 'unit_selected_to_shoot';

export const FLAG_STORM = 'sm11e_storm_of_devastation';
export const FLAG_STORM_HAD = 'sm11e_storm_had_ic';
export const FLAG_IGNORES_COVER = 'effect_ignores_cover';
export const FLAG_CONTEMPT = 'sm11e_armour_of_contempt';
export const FLAG_ANGELS = 'sm11e_might_of_angels';
export const FLAG_ANGELS_HAD = 'sm11e_angels_had_lance';
export const FLAG_GRANT_LANCE = 'effect_grant_lance';
export const FLAG_HEADHUNTER = 'sm11e_headhunter';
export const FLAG_CERAMITE = 'sm11e_layered_ceramite';
export const FLAG_HURTLING = 'sm11e_hurtling_targets';
export const FLAG_UMBRAL = 'sm11e_umbral_evasion';
export const FLAG_SHADOWS = 'sm11e_strike_shadows';
export const FLAG_RELENTLESS = 'sm11e_relentless_assault';
export const FLAG_FOD_MODE = 'ork11e_fod_mode';
export const FLAG_FOD_SOURCE = 'ork11e_fod_source';

/** SMCodexACombat.gd:104-105 (A WORTHY DEATH Fight On Death mode). */
export const FOD_MODE_WORTHY = 'sm11e_worthy_death';
export const WORTHY_PASS = 4;
export const CERAMITE_FNP = 5;

const KW_AA = 'ADEPTUS ASTARTES';
export const RA_SUSTAINED = 'sustained';
export const RA_LETHAL = 'lethal';
export const RA_LABELS: { readonly [k: string]: string } = {
  [RA_SUSTAINED]: '[SUSTAINED HITS 1] vs non-MONSTER/VEHICLE',
  [RA_LETHAL]: '[LETHAL HITS] vs MONSTER/VEHICLE',
};

/** RulesEngine.HitModifier.MINUS_ONE (pinned by the test through SMCodex11e). */
const HIT_MINUS_ONE = 4;

type Check = { ok: boolean; reason: string };
const no = (reason: string): Check => ({ ok: false, reason });
const OK: Check = { ok: true, reason: '' };

/** SMCodexACombat._log: DebugLogger line (+ the Game Log line, UI). */
function log(env: HookEnv, player: number, msg: string): void {
  gameLog(env.ctx, player, msg, `SMCodexACombat: ${msg}`);
}

/** Godot str(Array) of Strings: ["a", "b"]. */
const gdArr = (a: readonly unknown[]): string => `[${a.map((x) => `"${gstr(x)}"`).join(', ')}]`;

// ===========================================================================
// Handler API
// ===========================================================================

/** SMCodexACombat.eligible_targets (:124). */
function eligibleTargets(env: HookEnv, strat: Dict, player: number, windowId: string, ctx: Dict): Dict[] {
  const csv = gstr(strat?.csv_id ?? '');
  const out: Dict[] = [];
  for (const uid of candidates(env, csv, windowId, ctx)) {
    if (uid === '' || !check(env, csv, player, uid, windowId, ctx).ok) continue;
    let extra: Dict = {};
    if (csv === CSV_RELENTLESS) {
      const variants: Dict[] = [];
      for (const v of [RA_SUSTAINED, RA_LETHAL]) variants.push({ id: v, label: RA_LABELS[v], cp_cost: gint(strat?.cp_cost ?? 1, 1) });
      extra = { require_variant: true, ai_variant: aiRelentlessVariant(env, uid, windowId, ctx), variants };
    }
    out.push(groupTargetEntry(env.state, uid, extra));
  }
  return out;
}

/** SMCodexACombat.validate (:140). */
function validate(env: HookEnv, strat: Dict, player: number, targetUnitId: string, ctx: Dict): Check {
  const csv = gstr(strat?.csv_id ?? '');
  if (!smCodexACombat.implemented[csv]) return no(`${gstr(strat?.name ?? '?')} is not yet mechanically implemented`);
  const windowId = gstr(ctx?.window_id ?? '');
  if (targetUnitId === '') {
    // S panel probe (no target): LAYERED CERAMITE may be used when one friendly unit qualifies.
    if (csv === CSV_CERAMITE) {
      for (const uid of friendlyHeads(env.state, player)) if (check(env, csv, player, uid, windowId, ctx).ok) return { ok: true, reason: '' };
      return no('LAYERED CERAMITE: no friendly ADEPTUS ASTARTES VEHICLE unit on the battlefield');
    }
    return no(`${gstr(strat?.name ?? '?')} needs a target unit`);
  }
  const c = check(env, csv, player, targetUnitId, windowId, ctx);
  if (!c.ok) return c;
  if (csv === CSV_RELENTLESS) {
    const v = gstr(ctx?.variant_id ?? '');
    if (v !== '' && v !== RA_SUSTAINED && v !== RA_LETHAL) return no(`RELENTLESS ASSAULT: unknown option '${v}'`);
  }
  return c;
}

/** SMCodexACombat.apply (:164). */
function apply(env: HookEnv, strat: Dict, targetUnitId: string, ctx: Dict): Change[] {
  const s = env.state;
  const csv = gstr(strat?.csv_id ?? '');
  const head = headId(s, targetUnitId);
  const group = attachedGroupIds(s, head);
  const player = gint(unit(s, head).owner, 0);
  const label = groupLabel(s, head);
  switch (csv) {
    case CSV_STORM:
      log(env, player, `STORM OF DEVASTATION: ${label}'s ranged attacks have [IGNORES COVER]`);
      return grantWithMarker(s, group, FLAG_IGNORES_COVER, FLAG_STORM_HAD, FLAG_STORM);
    case CSV_WORTHY: {
      const d = setFlagDiffs(group, FLAG_FOD_MODE, FOD_MODE_WORTHY);
      d.push(...setFlagDiffs(group, FLAG_FOD_SOURCE, 'A WORTHY DEATH'));
      log(env, player, `A WORTHY DEATH: when a model of ${label} is destroyed before it has been selected to fight, roll a D6 — on a 4+ it is not removed until the unit has fought (or the end of the phase)`);
      return d;
    }
    case CSV_CONTEMPT: {
      const attacker = headId(s, gstr(ctx?.attacker_unit_id ?? ''));
      const attackerIds = attacker !== '' ? attachedGroupIds(s, attacker) : [];
      log(env, player, `ARMOUR OF CONTEMPT: attacks that target ${label} have -1 AP until ${attacker !== '' ? groupLabel(s, attacker) : 'that enemy unit'} has attacked`);
      return setFlagDiffs(group, FLAG_CONTEMPT, { attacker_ids: attackerIds });
    }
    case CSV_ANGELS:
      log(env, player, `MIGHT OF ANGELS: ${label}'s melee attacks have [LANCE] (+1 to wound after a charge move)`);
      return grantWithMarker(s, group, FLAG_GRANT_LANCE, FLAG_ANGELS_HAD, FLAG_ANGELS);
    case CSV_HEADHUNTER:
      log(env, player, `HEADHUNTER DOCTRINE: ${label}'s ranged attacks have [LETHAL HITS: MONSTER/VEHICLE]`);
      return setFlagDiffs(group, FLAG_HEADHUNTER, true);
    case CSV_CERAMITE:
      log(env, player, `LAYERED CERAMITE: ${label} has Feel No Pain 5+ against mortal wounds (this phase)`);
      return setFlagDiffs(group, FLAG_CERAMITE, CERAMITE_FNP);
    case CSV_HURTLING:
      log(env, player, `HURTLING TARGETS: ranged attacks that target ${label} have -1 to hit (this phase)`);
      return setFlagDiffs(group, FLAG_HURTLING, true);
    case CSV_UMBRAL:
      log(env, player, `UMBRAL EVASION: ranged attacks that target ${label} have -1 to hit (this phase)`);
      return setFlagDiffs(group, FLAG_UMBRAL, true);
    case CSV_SHADOWS_A:
    case CSV_SHADOWS_B:
      log(env, player, `STRIKE FROM THE SHADOWS: ${label}'s attacks have +1 Strength and [LETHAL HITS] (this phase)`);
      return setFlagDiffs(group, FLAG_SHADOWS, true);
    case CSV_RELENTLESS: {
      let v = gstr(ctx?.variant_id ?? '');
      if (v !== RA_SUSTAINED && v !== RA_LETHAL) {
        v = aiRelentlessVariant(env, head, gstr(ctx?.window_id ?? ''), ctx);
        logInfo(env, `SMCodexACombat: RELENTLESS ASSAULT used without a choice — ${v} picked`);
      }
      log(env, player, `RELENTLESS ASSAULT: ${label}'s attacks have ${RA_LABELS[v]} (this phase)`);
      return setFlagDiffs(group, FLAG_RELENTLESS, v);
    }
  }
  env.ctx.logger.error(`SMCodexACombat: apply() called for unimplemented ${csv}`);
  return [];
}

/** Remove diffs for the flags present on `uid` (Godot's in-place `erase`). */
function eraseDiffs(s: Dict, uid: string, flags: readonly string[]): Change[] {
  const f = dictOr(unit(s, uid).flags);
  const out: Change[] = [];
  for (const k of flags) if (Object.hasOwn(f, k)) out.push({ op: 'remove', path: `units.${uid}.flags.${k}` } as Change);
  return out;
}

/** SMCodexACombat.clear (:214): in place in Godot; the writes as diffs here. */
function clear(env: HookEnv, strat: Dict, unitId: string): Change[] {
  const s = env.state;
  const csv = gstr(strat?.csv_id ?? '');
  const group = attachedGroupIds(s, unitId);
  const out: Change[] = [];
  const all = units(s);
  switch (csv) {
    case CSV_STORM:
      out.push(...clearWithMarker(s, group, FLAG_IGNORES_COVER, FLAG_STORM_HAD, FLAG_STORM));
      break;
    case CSV_WORTHY:
      // The kept models themselves (ork11e_fod_pending) are removed by the FightPhase.
      for (const gid of group) {
        const f = dictOr(all[gid]).flags;
        if (isDict(f) && gstr(f[FLAG_FOD_MODE] ?? '') === FOD_MODE_WORTHY) out.push(...eraseDiffs(s, gid, [FLAG_FOD_MODE, FLAG_FOD_SOURCE]));
      }
      break;
    case CSV_CONTEMPT:
      for (const gid of group) out.push(...eraseDiffs(s, gid, [FLAG_CONTEMPT]));
      break;
    case CSV_ANGELS:
      out.push(...clearWithMarker(s, group, FLAG_GRANT_LANCE, FLAG_ANGELS_HAD, FLAG_ANGELS));
      break;
    case CSV_HEADHUNTER:
      for (const gid of group) out.push(...eraseDiffs(s, gid, [FLAG_HEADHUNTER]));
      break;
    case CSV_CERAMITE:
      for (const gid of group) out.push(...eraseDiffs(s, gid, [FLAG_CERAMITE]));
      break;
    case CSV_HURTLING:
      for (const gid of group) out.push(...eraseDiffs(s, gid, [FLAG_HURTLING]));
      break;
    case CSV_UMBRAL:
      for (const gid of group) out.push(...eraseDiffs(s, gid, [FLAG_UMBRAL]));
      break;
    case CSV_SHADOWS_A:
    case CSV_SHADOWS_B:
      for (const gid of group) out.push(...eraseDiffs(s, gid, [FLAG_SHADOWS]));
      break;
    case CSV_RELENTLESS:
      for (const gid of group) out.push(...eraseDiffs(s, gid, [FLAG_RELENTLESS]));
      break;
  }
  logInfo(env, `SMCodexACombat: ${gstr(strat?.name ?? csv)} expired on ${gdArr(group)}`);
  return out;
}

/** SMCodexACombat.variant_label (:256). */
function variantLabel(strat: Dict, variantId: string): string {
  if (gstr(strat?.csv_id ?? '') === CSV_RELENTLESS) return RA_LABELS[variantId] ?? variantId;
  return '';
}

/** SMCodexACombat.ai_score (:266). */
function aiScore(env: HookEnv, strat: Dict, _player: number, targetUnitId: string, windowId: string, ctx: Dict): number {
  const s = env.state;
  const csv = gstr(strat?.csv_id ?? '');
  const uid = headId(s, targetUnitId);
  if (uid === '') return 0.0;
  const engaged = engagedEnemyIds(s, uid);
  switch (csv) {
    case CSV_STORM:
      // [IGNORES COVER] only matters against a target that has the benefit of cover.
      if (!groupHasRangedWeapons(env, s, uid)) return 0.0;
      return plannedTargetHasCover(env, uid, ctx) ? 2.3 : 0.0;
    case CSV_HEADHUNTER:
      if (!groupHasRangedWeapons(env, s, uid)) return 0.0;
      for (const tid of plannedOrNearTargets(env, uid, ctx, 36.0)) if (groupIsMonsterOrVehicle(s, tid)) return 2.4;
      return 0.0;
    case CSV_SHADOWS_A:
    case CSV_SHADOWS_B:
      if (windowId === W_SELECTED_TO_SHOOT) return groupHasRangedWeapons(env, s, uid) && plannedOrNearTargets(env, uid, ctx, 30.0).length > 0 ? 2.5 : 0.0;
      return engaged.length > 0 && groupHasMeleeWeapons(env, s, uid) ? 2.5 : 0.0;
    case CSV_RELENTLESS:
      if (windowId === W_SELECTED_TO_SHOOT) return groupHasRangedWeapons(env, s, uid) && plannedOrNearTargets(env, uid, ctx, 30.0).length > 0 ? 2.2 : 0.0;
      return engaged.length > 0 && groupHasMeleeWeapons(env, s, uid) ? 2.2 : 0.0;
    case CSV_ANGELS:
      // [LANCE] only adds +1 to wound after a charge move this turn.
      if (engaged.length === 0 || !groupHasMeleeWeapons(env, s, uid) || !groupFlag(s, uid, 'charged_this_turn')) return 0.0;
      return 2.5;
    case CSV_CONTEMPT: {
      const attacker = headId(s, gstr(ctx?.attacker_unit_id ?? ''));
      const share = apShare(s, attacker, windowId === W_FIGHT_TARGETS);
      if (share <= 0.0) return 0.0;
      return (1.5 + groupPoints(s, uid) / 60.0) * (0.5 + share);
    }
    case CSV_WORTHY:
      if (!groupHasMeleeWeapons(env, s, uid) || groupFlag(s, uid, 'has_fought')) return 0.0;
      return 1.5 + groupPoints(s, uid) / 80.0;
    case CSV_HURTLING:
    case CSV_UMBRAL:
      return 1.6 + groupPoints(s, uid) / 100.0;
    case CSV_CERAMITE:
      return ceramiteScore(env, uid);
  }
  return 0.0;
}

/**
 * SMCodexACombat.ai_relentless_variant (:320): [LETHAL HITS] when the unit's
 * target is a MONSTER or VEHICLE, else [SUSTAINED HITS 1].
 */
export function aiRelentlessVariant(env: HookEnv, unitId: string, windowId: string, ctx: Dict): string {
  const s = env.state;
  let targets: string[] = [];
  if (windowId === W_SELECTED_TO_FIGHT) targets = engagedEnemyIds(s, unitId);
  if (targets.length === 0) targets = plannedOrNearTargets(env, unitId, ctx, 999.0);
  if (targets.length > 0 && groupIsMonsterOrVehicle(s, headId(s, targets[0]))) return RA_LETHAL;
  return RA_SUSTAINED;
}

// ===========================================================================
// Engine consumers (SMCodex11e hooks)
// ===========================================================================

/** SMCodexACombat.modify_ap (:336): ARMOUR OF CONTEMPT, -1 AP to attacks that target a protected unit. */
function modifyAp(env: HookEnv, ap: number, _attacker: Dict, target: Dict): number {
  if (!isDict(dictOr(target?.flags)[FLAG_CONTEMPT]) || ap === 0) return ap;
  const out = ap > 0 ? Math.max(0, ap - 1) : Math.min(0, ap + 1);
  logInfo(env, `[SMCodexACombat] ARMOUR OF CONTEMPT: attacks that target ${gstr(target?.id ?? '?')} have -1 AP (${ap} -> ${out})`);
  return out;
}

/** SMCodexACombat.hit_bits (:345): HURTLING TARGETS / UMBRAL EVASION. */
function hitBits(_env: HookEnv, bits: number, _attacker: Dict, target: Dict, isMelee: boolean, ledger: unknown[]): number {
  if (isMelee) return bits;
  const flags = dictOr(target?.flags);
  let src = '';
  if (gbool(flags[FLAG_HURTLING] ?? false)) src = 'Hurtling Targets';
  else if (gbool(flags[FLAG_UMBRAL] ?? false)) src = 'Umbral Evasion';
  if (src === '') return bits;
  ML.note(ledger, src, ML.KIND_HIT, ML.MINUS_ONE, 'Codex: Space Marines stratagem (attacks that target the unit)');
  return bits | HIT_MINUS_ONE;
}

/** SMCodexACombat.attack_grants (:361): HEADHUNTER DOCTRINE / STRIKE FROM THE SHADOWS / RELENTLESS ASSAULT. */
function attackGrants(env: HookEnv, out: Dict, attacker: Dict, target: Dict, isMelee: boolean): void {
  const flags = dictOr(attacker?.flags);
  const tgtMv = targetIsMonsterOrVehicle(env.state, target);
  if (!isMelee && gbool(flags[FLAG_HEADHUNTER] ?? false) && tgtMv) {
    if (gstr(out.lethal) === '') out.lethal = 'Headhunter Doctrine';
    out.sources.push('Headhunter Doctrine');
  }
  if (gbool(flags[FLAG_SHADOWS] ?? false)) {
    if (gstr(out.lethal) === '') out.lethal = 'Strike from the Shadows';
    out.strength = gint(out.strength) + 1;
    out.sources.push('Strike from the Shadows');
  }
  switch (gstr(flags[FLAG_RELENTLESS] ?? '')) {
    case RA_SUSTAINED:
      if (!tgtMv) {
        out.sustained = Math.max(gint(out.sustained), 1);
        out.sources.push('Relentless Assault');
      }
      break;
    case RA_LETHAL:
      if (tgtMv) {
        if (gstr(out.lethal) === '') out.lethal = 'Relentless Assault';
        out.sources.push('Relentless Assault');
      }
      break;
  }
}

/** SMCodexACombat.fnp_vs_mortal (:386): LAYERED CERAMITE. */
function fnpVsMortal(_env: HookEnv, u: Dict): number {
  return gint(dictOr(u?.flags)[FLAG_CERAMITE], 0);
}

/** SMCodexACombat.on_unit_has_attacked (:391): ARMOUR OF CONTEMPT ends once that enemy unit has attacked. */
function onUnitHasAttacked(env: HookEnv, attackerUnitId: string): Change[] {
  const all = units(env.state);
  const ended: string[] = [];
  const out: Change[] = [];
  for (const uid of Object.keys(all)) {
    const f = dictOr(dictOr(all[uid]).flags)[FLAG_CONTEMPT];
    if (!isDict(f)) continue;
    const ids = Array.isArray(f.attacker_ids) ? f.attacker_ids : [];
    if (ids.includes(attackerUnitId)) {
      out.push({ op: 'remove', path: `units.${uid}.flags.${FLAG_CONTEMPT}` } as Change);
      ended.push(uid);
    }
  }
  if (ended.length > 0) logInfo(env, `SMCodexACombat: ARMOUR OF CONTEMPT ended on ${gdArr(ended)} — ${attackerUnitId} has attacked`);
  return out;
}

// ===========================================================================
// Targets / checks
// ===========================================================================

/** SMCodexACombat._candidates (:409). */
function candidates(env: HookEnv, csv: string, windowId: string, ctx: Dict): string[] {
  const s = env.state;
  switch (csv) {
    case CSV_CONTEMPT:
    case CSV_WORTHY:
    case CSV_HURTLING:
    case CSV_UMBRAL: {
      let okWindows = [W_FIGHT_TARGETS];
      if (csv === CSV_CONTEMPT) okWindows = [W_SHOOT_TARGETS, W_FIGHT_TARGETS];
      else if (csv === CSV_HURTLING || csv === CSV_UMBRAL) okWindows = [W_SHOOT_TARGETS];
      if (!okWindows.includes(windowId)) return [];
      const out: string[] = [];
      for (const tid of Array.isArray(ctx?.target_unit_ids) ? ctx.target_unit_ids : []) {
        const h = headId(s, gstr(tid));
        if (h !== '' && !out.includes(h)) out.push(h);
      }
      return out;
    }
    case CSV_STORM:
    case CSV_HEADHUNTER:
      return windowId === W_SELECTED_TO_SHOOT ? [headId(s, gstr(ctx?.unit_id ?? ''))] : [];
    case CSV_ANGELS:
      return windowId === W_SELECTED_TO_FIGHT ? [headId(s, gstr(ctx?.unit_id ?? ''))] : [];
    case CSV_SHADOWS_A:
    case CSV_SHADOWS_B:
    case CSV_RELENTLESS:
      if (windowId !== W_SELECTED_TO_SHOOT && windowId !== W_SELECTED_TO_FIGHT) return [];
      return [headId(s, gstr(ctx?.unit_id ?? ''))];
  }
  return [];
}

/** SMCodexACombat._check (:436). */
function check(env: HookEnv, csv: string, player: number, targetUnitId: string, windowId: string, ctx: Dict): Check {
  const s = env.state;
  const sname = stratName(csv);
  const head = headId(s, targetUnitId);
  const u = unit(s, head);
  if (Object.keys(u).length === 0) return no(`${sname} needs a target unit`);
  if (gint(u.owner, 0) !== player) return no(`${sname} must target a unit from your army`);
  if (!isOnBattlefield(u)) return no(`${sname}: that unit is not on the battlefield`);
  if (!groupHasKeyword(s, head, KW_AA)) return no(`${sname} can only target an ADEPTUS ASTARTES unit`);
  const myTurn = activePlayer(s) === player;
  switch (csv) {
    case CSV_CONTEMPT:
    case CSV_WORTHY:
    case CSV_HURTLING:
    case CSV_UMBRAL:
      if (windowId === W_SHOOT_TARGETS && myTurn) return no(`${sname}: only in your opponent's Shooting phase`);
      if (isDict(ctx) && Object.hasOwn(ctx, 'target_unit_ids') && !groupIn(s, head, ctx.target_unit_ids ?? [])) return no(`${sname} must target the unit the enemy unit targeted`);
      if (csv === CSV_WORTHY) {
        if (groupFlag(s, head, 'has_fought') || groupSelectedToFight(s, head)) return no('A WORTHY DEATH: that unit has already been selected to fight this phase (no effect)');
      } else if (csv === CSV_HURTLING) {
        if (!groupHasAnyKeyword(s, head, ['MOUNTED', 'SPEEDER'])) return no('HURTLING TARGETS can only target an ADEPTUS ASTARTES MOUNTED/SPEEDER unit');
      } else if (csv === CSV_UMBRAL) {
        if (!groupHasKeyword(s, head, 'PHOBOS')) return no('UMBRAL EVASION can only target a PHOBOS unit');
      }
      break;
    case CSV_STORM:
    case CSV_HEADHUNTER:
    case CSV_ANGELS:
    case CSV_SHADOWS_A:
    case CSV_SHADOWS_B:
    case CSV_RELENTLESS: {
      const selected = gstr(ctx?.unit_id ?? '');
      if (selected !== '' && headId(s, selected) !== head) return no(`${sname} must target the unit that was selected to ${windowId === W_SELECTED_TO_SHOOT ? 'shoot' : 'fight'}`);
      if (windowId === W_SELECTED_TO_SHOOT && !myTurn) return no(`${sname}: only in your Shooting phase`);
      if (csv === CSV_HEADHUNTER) {
        if (!vehicleExcludingDtFlyWalker(s, head)) return no('HEADHUNTER DOCTRINE can only target an ADEPTUS ASTARTES VEHICLE unit (excluding DEDICATED TRANSPORT/FLY/WALKER units)');
      } else if (csv === CSV_SHADOWS_A || csv === CSV_SHADOWS_B) {
        if (!groupHasKeyword(s, head, 'PHOBOS')) return no('STRIKE FROM THE SHADOWS can only target a PHOBOS unit');
        if (!unitIsHidden(env, head)) return no('STRIKE FROM THE SHADOWS: that PHOBOS unit is not hidden');
      } else if (csv === CSV_RELENTLESS) {
        if (!groupHasKeyword(s, head, 'TACTICUS')) return no('RELENTLESS ASSAULT can only target a TACTICUS unit');
      }
      break;
    }
    case CSV_CERAMITE:
      if (!groupHasKeyword(s, head, 'VEHICLE')) return no('LAYERED CERAMITE can only target an ADEPTUS ASTARTES VEHICLE unit');
      break;
  }
  return OK;
}

/**
 * SMCodexACombat.unit_is_hidden (:491): 13.09, a unit is hidden while every
 * alive model of every component is hidden (TerrainManager.is_model_hidden).
 */
export function unitIsHidden(env: HookEnv, unitId: string): boolean {
  const s = env.state;
  const deps = { memo: createTargetingMemo(), env };
  let any = false;
  for (const gid of attachedGroupIds(s, unitId)) {
    const u = unit(s, gid);
    for (const m of (u.models ?? []) as Dict[]) {
      if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      any = true;
      if (!isModelHidden(m, u, s, deps)) return false;
    }
  }
  return any;
}

// ===========================================================================
// Helpers
// ===========================================================================

/** SMCodexACombat._name (:511). */
function stratName(csv: string): string {
  switch (csv) {
    case CSV_STORM: return 'STORM OF DEVASTATION';
    case CSV_WORTHY: return 'A WORTHY DEATH';
    case CSV_CONTEMPT: return 'ARMOUR OF CONTEMPT';
    case CSV_ANGELS: return 'MIGHT OF ANGELS';
    case CSV_HEADHUNTER: return 'HEADHUNTER DOCTRINE';
    case CSV_CERAMITE: return 'LAYERED CERAMITE';
    case CSV_HURTLING: return 'HURTLING TARGETS';
    case CSV_SHADOWS_A:
    case CSV_SHADOWS_B: return 'STRIKE FROM THE SHADOWS';
    case CSV_RELENTLESS: return 'RELENTLESS ASSAULT';
    case CSV_UMBRAL: return 'UMBRAL EVASION';
  }
  return csv;
}

function groupFlag(s: Dict, unitId: string, flag: string): boolean {
  for (const gid of attachedGroupIds(s, unitId)) if (gbool(dictOr(unit(s, gid).flags)[flag] ?? false)) return true;
  return false;
}

/**
 * SMCodexACombat._group_selected_to_fight (:539): the FightPhase's
 * units_that_fought / active_fighter_id (phase_state.fight; absent outside
 * the Fight phase, as Godot's `in phase` checks).
 */
function groupSelectedToFight(s: Dict, unitId: string): boolean {
  const fight = dictOr(dictOr(s?.phase_state).fight);
  if (Object.keys(fight).length === 0) return false;
  const group = attachedGroupIds(s, unitId);
  if (Array.isArray(fight.units_that_fought)) for (const gid of group) if (fight.units_that_fought.includes(gid)) return true;
  if (Object.hasOwn(fight, 'active_fighter_id') && group.includes(gstr(fight.active_fighter_id))) return true;
  return false;
}

function vehicleExcludingDtFlyWalker(s: Dict, unitId: string): boolean {
  return groupHasKeyword(s, unitId, 'VEHICLE') && !groupHasAnyKeyword(s, unitId, ['DEDICATED TRANSPORT', 'FLY', 'WALKER']);
}

function targetIsMonsterOrVehicle(s: Dict, target: Dict): boolean {
  if (hasAnyKeyword(target, ['MONSTER', 'VEHICLE'])) return true;
  const tid = gstr(target?.id ?? '');
  return tid !== '' && groupIsMonsterOrVehicle(s, tid);
}

/** SMCodexACombat._grant_with_marker (:564): set a generic engine grant, remembering whether it was there. */
function grantWithMarker(s: Dict, group: readonly string[], grantFlag: string, hadFlag: string, markerFlag: string): Change[] {
  const diffs: Change[] = [];
  for (const gid of group) {
    const had = gbool(dictOr(unit(s, gid).flags)[grantFlag] ?? false);
    diffs.push({ op: 'set', path: `units.${gid}.flags.${hadFlag}`, value: had } as Change);
  }
  diffs.push(...setFlagDiffs(group, grantFlag, true));
  diffs.push(...setFlagDiffs(group, markerFlag, true));
  return diffs;
}

/** SMCodexACombat._clear_with_marker (:573). */
function clearWithMarker(s: Dict, group: readonly string[], grantFlag: string, hadFlag: string, markerFlag: string): Change[] {
  const out: Change[] = [];
  for (const gid of group) {
    const f = unit(s, gid).flags;
    if (!isDict(f)) continue;
    const drop: string[] = [];
    if (Object.hasOwn(f, markerFlag) && !gbool(f[hadFlag] ?? false)) drop.push(grantFlag);
    drop.push(markerFlag, hadFlag);
    out.push(...eraseDiffs(s, gid, drop));
  }
  return out;
}

/** SMCodexACombat._planned_or_near_targets (:586): planned targets, else enemy units within range (closest first). */
function plannedOrNearTargets(env: HookEnv, unitId: string, ctx: Dict, rangeIn: number): string[] {
  const s = env.state;
  const planned: string[] = [];
  for (const t of Array.isArray(ctx?.planned_target_unit_ids) ? ctx.planned_target_unit_ids : []) planned.push(headId(s, gstr(t)));
  if (planned.length > 0) return planned;
  const player = gint(unit(s, unitId).owner, 0);
  const near: Array<{ id: string; d: number }> = [];
  for (const eid of enemyHeads(s, player)) {
    const d = groupDistanceInches(s, unitId, eid);
    if (d <= rangeIn) near.push({ id: eid, d });
  }
  near.sort((a, b) => (a.d < b.d ? -1 : b.d < a.d ? 1 : 0)); // StableSort.sort
  return near.map((e) => e.id);
}

/** TerrainManager.unit_has_cover_11e(target, shooter_model) as the attack paths read it. */
function unitHasCover(env: HookEnv, target: Dict, shooterModel: Dict): boolean {
  return terrainDeps(createAttackEnv(env.ctx, env.state, loadoutOf(env)), env.state).unitHasCover11e(target, shooterModel);
}

/** SMCodexACombat._planned_target_has_cover (:603). */
function plannedTargetHasCover(env: HookEnv, unitId: string, ctx: Dict): boolean {
  const s = env.state;
  let shooterModel: Dict = {};
  for (const m of (unit(s, unitId).models ?? []) as Dict[]) {
    if (gbool(m.alive ?? true) && m.position !== null && m.position !== undefined) {
      shooterModel = m;
      break;
    }
  }
  if (Object.keys(shooterModel).length === 0) return false;
  for (const tid of plannedOrNearTargets(env, unitId, ctx, 30.0)) if (unitHasCover(env, unit(s, tid), shooterModel)) return true;
  return false;
}

/** GDScript String.is_valid_int. */
const isValidInt = (t: string): boolean => /^[+-]?\d+$/.test(t);

/** SMCodexACombat._ap_share (:620): share of the attacker's melee / ranged profiles with AP. */
function apShare(s: Dict, attackerId: string, melee: boolean): number {
  if (attackerId === '') return 0.0;
  let total = 0;
  let withAp = 0;
  for (const gid of attachedGroupIds(s, attackerId)) {
    for (const w of (dictOr(unit(s, gid).meta).weapons ?? []) as Dict[]) {
      const isMelee = gstr(w.type ?? '').toLowerCase() === 'melee';
      if (isMelee !== melee) continue;
      total += 1;
      const apS = gstr(w.ap ?? '0').replaceAll('-', '').trim();
      if (isValidInt(apS) && parseInt(apS, 10) !== 0) withAp += 1;
    }
  }
  return total > 0 ? withAp / total : 0.0;
}

/** SMCodexACombat._ceramite_score (:640). */
function ceramiteScore(env: HookEnv, uid: string): number {
  const s = env.state;
  if (groupPoints(s, uid) < 80) return 0.0;
  const phase = currentPhase(s);
  const shooting = phase === PH.SHOOTING;
  const fight = phase === PH.FIGHT;
  if (!shooting && !fight) return 0.0;
  for (const gid of attachedGroupIds(s, uid)) {
    for (const w of (dictOr(unit(s, gid).meta).weapons ?? []) as Dict[]) {
      if (!gstr(w.special_rules ?? '').toLowerCase().includes('hazardous')) continue;
      const melee = gstr(w.type ?? '').toLowerCase() === 'melee';
      if ((shooting && !melee) || (fight && melee)) return 2.2;
    }
  }
  if (!fight) return 0.0;
  const player = gint(unit(s, uid).owner, 0);
  for (const eid of enemyHeads(s, player)) {
    if (groupDistanceInches(s, uid, eid) > 12.0) continue;
    for (const gid of attachedGroupIds(s, eid)) {
      for (const w of (dictOr(unit(s, gid).meta).weapons ?? []) as Dict[]) if (gstr(w.special_rules ?? '').toLowerCase().includes('devastating')) return 2.2;
    }
  }
  return 0.0;
}

/** scripts/codex/space_marines/SMCodexACombat.gd:68 IDS / IMPLEMENTED / AI_KIND. */
export const smCodexACombat: SmCodexGroup = {
  name: "SMCodexACombat",
  ids: ["storm-of-devastation-gladius-task-force", "a-worthy-death-gladius-task-force", "armour-of-contempt-gladius-task-force", "might-of-angels-gladius-task-force", "headhunter-doctrine-ironstorm-spearhead", "layered-ceramite-ironstorm-spearhead", "hurtling-targets-stormlance-task-force", "strike-from-the-shadows-phobos-shadow-force", "strike-from-the-shadows-phobos-shock-force", "relentless-assault-tacticus-attack-force", "umbral-evasion-phobos-shock-force"],
  implemented: {"storm-of-devastation-gladius-task-force": true, "a-worthy-death-gladius-task-force": true, "armour-of-contempt-gladius-task-force": true, "might-of-angels-gladius-task-force": true, "headhunter-doctrine-ironstorm-spearhead": true, "layered-ceramite-ironstorm-spearhead": true, "hurtling-targets-stormlance-task-force": true, "strike-from-the-shadows-phobos-shadow-force": true, "strike-from-the-shadows-phobos-shock-force": true, "relentless-assault-tacticus-attack-force": true, "umbral-evasion-phobos-shock-force": true},
  // Every row of the group is ported (dispatcher guard: a Godot-implemented row missing here raises).
  ported: ["storm-of-devastation-gladius-task-force", "a-worthy-death-gladius-task-force", "armour-of-contempt-gladius-task-force", "might-of-angels-gladius-task-force", "headhunter-doctrine-ironstorm-spearhead", "layered-ceramite-ironstorm-spearhead", "hurtling-targets-stormlance-task-force", "strike-from-the-shadows-phobos-shadow-force", "strike-from-the-shadows-phobos-shock-force", "relentless-assault-tacticus-attack-force", "umbral-evasion-phobos-shock-force"],
  aiKind: {"storm-of-devastation-gladius-task-force": "offensive", "a-worthy-death-gladius-task-force": "defensive", "armour-of-contempt-gladius-task-force": "defensive", "might-of-angels-gladius-task-force": "offensive", "headhunter-doctrine-ironstorm-spearhead": "offensive", "layered-ceramite-ironstorm-spearhead": "defensive", "hurtling-targets-stormlance-task-force": "defensive", "strike-from-the-shadows-phobos-shadow-force": "offensive", "strike-from-the-shadows-phobos-shock-force": "offensive", "relentless-assault-tacticus-attack-force": "offensive", "umbral-evasion-phobos-shock-force": "defensive"},

  eligibleTargets,
  validate,
  apply,
  clear,
  /** SMCodexACombat.variant_cp_cost (:252). */
  variantCpCost: () => -1,
  variantLabel,
  /** SMCodexACombat.allows_battle_shocked_target (:262). */
  allowsBattleShockedTarget: () => false,
  aiScore,
  modifyAp,
  hitBits,
  attackGrants,
  fnpVsMortal,
  onUnitHasAttacked,
};
