// SWCodexCombat.gd (scripts/codex/space_wolves, 459 lines): the Codex: Space
// Marines (11e) SPACE WOLVES stratagems that change ATTACKS (WP-S3).
// Dispatcher: SWCodex11e (codex.ts).
//
//   HEROIC RESOLVE      (Champions of Fenris, 2CP)  -1 D to attacks against the unit until that enemy unit has attacked
//   CHAMPION'S GUIDANCE (Champions of Fenris)       melee re-roll hit rolls of 1 and wound rolls of 1
//   UNBRIDLED FEROCITY  (Saga of the Beastslayer)   melee [LANCE]
//   FANGS OF THE PACK   (Saga of the Great Wolf)    melee [PRECISION]
//   EYE OF THE PACK     (Saga of the Great Wolf)    re-roll wound rolls of 1 and 2
//   WOLF TOTEMS         (Saga of the Great Wolf)    Feel No Pain 5+ against mortal wounds (this phase)
//
// Flags (sw11e_ prefix; they expire through StratagemManager's active-effect
// expiry): see SWCodexCombat.gd:28-38. Godot's in-place writes (clear,
// on_unit_has_attacked) return diffs here; Common.game_log (the player-facing
// Game Log, GameEventLog) is UI: only the logger line is kept.

import type { Change } from '../../core/diff.ts';
import { isValidFloat, toFloat } from '../../compat/strings.ts';
import type { HookEnv } from '../hooks.ts';
import type { CodexStratagemGroup } from '../dispatcher.ts';
import { activePlayer, attachedGroupIds, currentPhase, gbool, gint, gstr, groupLabel, groupTargetEntry, headId, inPlaceDiffs, setFlagDiffs, unit, PH } from '../common.ts';
import type { Dict } from '../common.ts';
import {
  engagedEnemyIds,
  enemyHeads,
  eraseFlagsInPlace,
  friendlyHeads,
  groupDistanceInches,
  groupHasAnyKeyword,
  groupHasKeyword,
  groupHasMeleeWeapons,
  groupHasRangedWeapons,
  groupIn,
  groupPoints,
  groupUnion,
  isOnBattlefield,
  logInfo,
  nearestEnemyInches,
} from '../astartes/common.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

export const CSV_HEROIC = 'heroic-resolve-champions-of-fenris';
export const CSV_GUIDANCE = 'champions-guidance-champions-of-fenris';
export const CSV_UNBRIDLED = 'unbridled-ferocity-saga-of-the-beastslayer';
export const CSV_FANGS = 'fangs-of-the-pack-saga-of-the-great-wolf';
export const CSV_EYE = 'eye-of-the-pack-saga-of-the-great-wolf';
export const CSV_TOTEMS = 'wolf-totems-saga-of-the-great-wolf';

export const W_SHOOT_TARGETS = 'enemy_targets_unit_shooting';
export const W_FIGHT_TARGETS = 'enemy_targets_unit_fight';
export const W_SELECTED_TO_FIGHT = 'unit_selected_to_fight';
export const W_SELECTED_TO_SHOOT = 'unit_selected_to_shoot';

export const FLAG_HEROIC = 'sw11e_heroic_resolve';
export const FLAG_GUIDANCE = 'sw11e_champions_guidance';
export const FLAG_UNBRIDLED = 'sw11e_unbridled_ferocity';
export const FLAG_UNBRIDLED_HAD = 'sw11e_unbridled_had_lance';
/** RulesEngine melee [LANCE] grant. */
export const FLAG_GRANT_LANCE = 'effect_grant_lance';
export const FLAG_FANGS = 'sw11e_fangs_of_the_pack';
export const FLAG_FANGS_HAD = 'sw11e_fangs_had_precision';
/** EffectPrimitives.FLAG_PRECISION_MELEE */
export const FLAG_PRECISION_MELEE = 'effect_precision_melee';
export const FLAG_EYE = 'sw11e_eye_of_the_pack';
export const FLAG_TOTEMS = 'sw11e_wolf_totems';

const KW_AA = 'ADEPTUS ASTARTES';
const BEAST_KWS = ['BLOOD CLAWS', 'THUNDERWOLF CAVALRY', 'WULFEN'];
export const TOTEMS_FNP = 5;

type Check = { ok: boolean; reason: string };
const no = (reason: string): Check => ({ ok: false, reason });
const OK: Check = { ok: true, reason: '' };

/** SWCodexCombat._log (Common.log_info + Common.game_log). */
function log(env: HookEnv, _player: number, msg: string): void {
  logInfo(env, `SWCodexCombat: ${msg}`);
}

/** SWCodexCombat._name */
export function stratName(csv: string): string {
  switch (csv) {
    case CSV_HEROIC: return 'HEROIC RESOLVE';
    case CSV_GUIDANCE: return "CHAMPION'S GUIDANCE";
    case CSV_UNBRIDLED: return 'UNBRIDLED FEROCITY';
    case CSV_FANGS: return 'FANGS OF THE PACK';
    case CSV_EYE: return 'EYE OF THE PACK';
    case CSV_TOTEMS: return 'WOLF TOTEMS';
  }
  return csv;
}

// ---------------------------------------------------------------------------
// Targets / checks
// ---------------------------------------------------------------------------

function candidates(state: Dict, csv: string, windowId: string, ctx: Dict): string[] {
  switch (csv) {
    case CSV_HEROIC: {
      if (windowId !== W_SHOOT_TARGETS && windowId !== W_FIGHT_TARGETS) return [];
      const out: string[] = [];
      for (const tid of (ctx?.target_unit_ids ?? []) as unknown[]) {
        const h = headId(state, gstr(tid));
        if (h !== '' && !out.includes(h)) out.push(h);
      }
      return out;
    }
    case CSV_GUIDANCE:
    case CSV_UNBRIDLED:
    case CSV_FANGS:
      if (windowId !== W_SELECTED_TO_FIGHT) return [];
      return [headId(state, gstr(ctx?.unit_id ?? ''))];
    case CSV_EYE:
      if (windowId !== W_SELECTED_TO_FIGHT && windowId !== W_SELECTED_TO_SHOOT) return [];
      return [headId(state, gstr(ctx?.unit_id ?? ''))];
  }
  return [];
}

function check(state: Dict, csv: string, player: number, targetUnitId: string, windowId: string, ctx: Dict): Check {
  const sname = stratName(csv);
  const head = headId(state, targetUnitId);
  const u = unit(state, head);
  if (Object.keys(u).length === 0) return no(`${sname} needs a target unit`);
  if (gint(u.owner, 0) !== player) return no(`${sname} must target a unit from your army`);
  if (!isOnBattlefield(u)) return no(`${sname}: that unit is not on the battlefield`);
  if (!groupHasKeyword(state, head, KW_AA)) return no(`${sname} can only target an ADEPTUS ASTARTES unit`);
  const myTurn = activePlayer(state) === player;
  switch (csv) {
    case CSV_HEROIC:
      if (!groupHasKeyword(state, head, 'CHARACTER')) return no('HEROIC RESOLVE can only target an ADEPTUS ASTARTES CHARACTER unit');
      if (windowId === W_SHOOT_TARGETS && myTurn) return no("HEROIC RESOLVE: only in your opponent's Shooting phase");
      if (Object.hasOwn(ctx ?? {}, 'target_unit_ids') && !groupIn(state, head, ctx.target_unit_ids ?? [])) return no('HEROIC RESOLVE must target the unit the enemy unit targeted');
      break;
    case CSV_GUIDANCE:
    case CSV_UNBRIDLED:
    case CSV_FANGS:
    case CSV_EYE: {
      const selected = gstr(ctx?.unit_id ?? '');
      if (selected !== '' && headId(state, selected) !== head) return no(`${sname} must target the unit that was selected to ${windowId === W_SELECTED_TO_SHOOT ? 'shoot' : 'fight'}`);
      switch (csv) {
        case CSV_GUIDANCE:
          if (!groupHasKeyword(state, head, 'CHARACTER')) return no("CHAMPION'S GUIDANCE can only target an ADEPTUS ASTARTES CHARACTER unit");
          break;
        case CSV_UNBRIDLED:
          if (!groupHasAnyKeyword(state, head, BEAST_KWS)) return no('UNBRIDLED FEROCITY can only target a BLOOD CLAWS/THUNDERWOLF CAVALRY/WULFEN unit');
          break;
        case CSV_FANGS:
          if (!groupHasAnyKeyword(state, head, ['INFANTRY', 'MOUNTED'])) return no('FANGS OF THE PACK can only target an ADEPTUS ASTARTES INFANTRY/MOUNTED unit');
          break;
        case CSV_EYE:
          if (!groupHasKeyword(state, head, 'INFANTRY')) return no('EYE OF THE PACK can only target an ADEPTUS ASTARTES INFANTRY unit');
          if (windowId === W_SELECTED_TO_SHOOT && !myTurn) return no('EYE OF THE PACK: only in your Shooting phase (or the Fight phase)');
          break;
      }
      break;
    }
    case CSV_TOTEMS:
      if (!groupHasAnyKeyword(state, head, ['INFANTRY', 'MOUNTED'])) return no('WOLF TOTEMS can only target an ADEPTUS ASTARTES INFANTRY/MOUNTED unit');
      break;
  }
  return OK;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** SWCodexCombat._grant_with_marker */
function grantWithMarker(state: Dict, group: string[], grantFlag: string, hadFlag: string, markerFlag: string): Change[] {
  const diffs: Change[] = [];
  for (const gid of group) diffs.push({ op: 'set', path: `units.${gid}.flags.${hadFlag}`, value: gbool(dictOr(unit(state, gid).flags)[grantFlag] ?? false) } as Change);
  diffs.push(...setFlagDiffs(group, grantFlag, true));
  diffs.push(...setFlagDiffs(group, markerFlag, true));
  return diffs;
}

/** SWCodexCombat._clear_with_marker, in place on a working copy. */
function clearWithMarkerInPlace(work: Dict, group: string[], grantFlag: string, hadFlag: string, markerFlag: string): void {
  for (const gid of group) {
    const f = dictOr(work.units?.[gid]).flags;
    if (!isDict(f)) continue;
    if (Object.hasOwn(f, markerFlag) && !gbool(f[hadFlag] ?? false)) delete f[grantFlag];
    delete f[markerFlag];
    delete f[hadFlag];
  }
}

function groupCharged(state: Dict, unitId: string): boolean {
  for (const gid of attachedGroupIds(state, unitId)) if (gbool(dictOr(unit(state, gid).flags).charged_this_turn ?? false)) return true;
  return false;
}

/** SWCodexCombat._avg: average of "2", "D3", "D6+1", "2D6". */
export function avg(v: unknown): number {
  let s = gstr(v).toUpperCase().replaceAll(' ', '');
  if (isValidFloat(s)) return toFloat(s);
  let plus = 0.0;
  if (s.includes('+')) {
    const p = s.split('+');
    s = p[0];
    plus = isValidFloat(p[1]) ? toFloat(p[1]) : 0.0;
  }
  const d = s.indexOf('D');
  if (d < 0) return plus;
  const n = d === 0 ? 1.0 : isValidFloat(s.slice(0, d)) ? toFloat(s.slice(0, d)) : 1.0;
  const faces = isValidFloat(s.slice(d + 1)) ? toFloat(s.slice(d + 1)) : 6.0;
  return (n * (faces + 1.0)) / 2.0 + plus;
}

/** SWCodexCombat._multi_damage_share: share of the attacker's melee (or ranged) profiles with average D >= 2. */
export function multiDamageShare(state: Dict, attackerId: string, melee: boolean): number {
  if (attackerId === '') return 0.0;
  let total = 0;
  let multi = 0;
  for (const gid of attachedGroupIds(state, attackerId)) {
    for (const w of (dictOr(unit(state, gid).meta).weapons ?? []) as Dict[]) {
      const isMelee = gstr(dictOr(w).type ?? '').toLowerCase() === 'melee';
      if (isMelee !== melee) continue;
      total += 1;
      if (avg(w.damage ?? '1') >= 2.0) multi += 1;
    }
  }
  return total > 0 ? multi / total : 0.0;
}

/** SWCodexCombat._totems_score: a valuable unit about to suffer mortal wounds this phase. */
function totemsScore(state: Dict, uid: string): number {
  if (groupPoints(state, uid) < 80) return 0.0;
  const phase = currentPhase(state);
  const shooting = phase === PH.SHOOTING;
  const fight = phase === PH.FIGHT;
  if (!shooting && !fight) return 0.0;
  for (const gid of attachedGroupIds(state, uid)) {
    for (const w of (dictOr(unit(state, gid).meta).weapons ?? []) as Dict[]) {
      if (!gstr(w.special_rules ?? '').toLowerCase().includes('hazardous')) continue;
      const melee = gstr(w.type ?? '').toLowerCase() === 'melee';
      if ((shooting && !melee) || (fight && melee)) return 2.2;
    }
  }
  if (!fight) return 0.0;
  const player = gint(unit(state, uid).owner, 0);
  for (const eid of enemyHeads(state, player)) {
    if (groupDistanceInches(state, uid, eid) > 12.0) continue;
    for (const gid of attachedGroupIds(state, eid)) {
      for (const w of (dictOr(unit(state, gid).meta).weapons ?? []) as Dict[]) if (gstr(w.special_rules ?? '').toLowerCase().includes('devastating')) return 2.2;
    }
  }
  return 0.0;
}

// ---------------------------------------------------------------------------
// Engine consumers (reached through SWCodex11e's hooks)
// ---------------------------------------------------------------------------

/** SWCodexCombat.hit_reroll_ones_source: CHAMPION'S GUIDANCE on melee attacks ("" = none). */
export function hitRerollOnesSource(attacker: Dict, isMelee: boolean): string {
  if (isMelee && gbool(dictOr(attacker?.flags)[FLAG_GUIDANCE] ?? false)) return "Champion's Guidance";
  return '';
}

/** SWCodexCombat.wound_reroll_effects: {ones, ones_twos} source names. */
export function woundRerollEffects(attacker: Dict, isMelee: boolean): { ones: string; ones_twos: string } {
  const flags = dictOr(attacker?.flags);
  const out = { ones: '', ones_twos: '' };
  if (isMelee && gbool(flags[FLAG_GUIDANCE] ?? false)) out.ones = "Champion's Guidance";
  if (gbool(flags[FLAG_EYE] ?? false)) out.ones_twos = 'Eye of the Pack';
  return out;
}

/** SWCodexCombat.damage_minus: HEROIC RESOLVE -1 D. */
export function damageMinus(target: Dict): number {
  return isDict(dictOr(target?.flags)[FLAG_HEROIC]) ? 1 : 0;
}

/** SWCodexCombat.fnp_vs_mortal: WOLF TOTEMS (0 = none). */
export function fnpVsMortal(u: Dict): number {
  return gint(dictOr(u?.flags)[FLAG_TOTEMS] ?? 0, 0);
}

/** SWCodexCombat.on_unit_has_attacked: HEROIC RESOLVE ends once that enemy unit has attacked. Diffs (Godot: in place). */
export function onUnitHasAttacked(env: HookEnv, attackerUnitId: string): Change[] {
  if (attackerUnitId === '') return [];
  const out: Change[] = [];
  const ended: string[] = [];
  const all = dictOr(env.state?.units);
  for (const uid of Object.keys(all)) {
    const f = dictOr(dictOr(all[uid]).flags)[FLAG_HEROIC];
    if (!isDict(f)) continue;
    if (Array.isArray(f.attacker_ids) && f.attacker_ids.includes(attackerUnitId)) {
      out.push({ op: 'remove', path: `units.${uid}.flags.${FLAG_HEROIC}` } as Change);
      ended.push(uid);
    }
  }
  if (ended.length > 0) logInfo(env, `SWCodexCombat: HEROIC RESOLVE ended on [${ended.map((e) => `"${e}"`).join(', ')}] — ${attackerUnitId} has attacked`);
  return out;
}

// ---------------------------------------------------------------------------
// The group (handler API)
// ---------------------------------------------------------------------------

export const swCodexCombat: CodexStratagemGroup = {
  name: 'SWCodexCombat',
  ids: [CSV_HEROIC, CSV_GUIDANCE, CSV_UNBRIDLED, CSV_FANGS, CSV_EYE, CSV_TOTEMS],
  // Every row Godot implements has its TS rule here (the unported-offer guard: CodexStratagemGroup.ported).
  ported: [CSV_HEROIC, CSV_GUIDANCE, CSV_UNBRIDLED, CSV_FANGS, CSV_EYE, CSV_TOTEMS],
  implemented: { [CSV_HEROIC]: true, [CSV_GUIDANCE]: true, [CSV_UNBRIDLED]: true, [CSV_FANGS]: true, [CSV_EYE]: true, [CSV_TOTEMS]: true },
  aiKind: { [CSV_HEROIC]: 'defensive', [CSV_GUIDANCE]: 'offensive', [CSV_UNBRIDLED]: 'offensive', [CSV_FANGS]: 'offensive', [CSV_EYE]: 'offensive', [CSV_TOTEMS]: 'defensive' },

  eligibleTargets(env, strat, player, windowId, ctx) {
    const csv = gstr(strat?.csv_id ?? '');
    const out: Dict[] = [];
    for (const uid of candidates(env.state, csv, windowId, ctx)) if (check(env.state, csv, player, uid, windowId, ctx).ok) out.push(groupTargetEntry(env.state, uid));
    return out;
  },

  validate(env, strat, player, targetUnitId, ctx) {
    const csv = gstr(strat?.csv_id ?? '');
    if (!(this.implemented[csv] ?? false)) return no(`${gstr(strat?.name ?? '?')} is not yet mechanically implemented`);
    const windowId = gstr(ctx?.window_id ?? '');
    if (targetUnitId === '') {
      // S panel probe (no target): WOLF TOTEMS may be used when one friendly unit qualifies.
      if (csv === CSV_TOTEMS) {
        for (const uid of friendlyHeads(env.state, player)) if (check(env.state, csv, player, uid, windowId, ctx).ok) return OK;
        return no('WOLF TOTEMS: no friendly ADEPTUS ASTARTES INFANTRY/MOUNTED unit on the battlefield');
      }
      return no(`${gstr(strat?.name ?? '?')} needs a target unit`);
    }
    return check(env.state, csv, player, targetUnitId, windowId, ctx);
  },

  apply(env, strat, targetUnitId, ctx) {
    const state = env.state;
    const csv = gstr(strat?.csv_id ?? '');
    const head = headId(state, targetUnitId);
    const group = attachedGroupIds(state, head);
    const player = gint(unit(state, head).owner, 0);
    const label = groupLabel(state, head);
    switch (csv) {
      case CSV_HEROIC: {
        const attacker = headId(state, gstr(ctx?.attacker_unit_id ?? ''));
        const attackerIds = attacker !== '' ? attachedGroupIds(state, attacker) : [];
        log(env, player, `HEROIC RESOLVE: attacks that target ${label} have -1 Damage until ${attacker !== '' ? groupLabel(state, attacker) : 'that enemy unit'} has attacked`);
        return setFlagDiffs(group, FLAG_HEROIC, { attacker_ids: attackerIds });
      }
      case CSV_GUIDANCE:
        log(env, player, `CHAMPION'S GUIDANCE: ${label}'s melee attacks can re-roll hit rolls of 1 and wound rolls of 1`);
        return setFlagDiffs(group, FLAG_GUIDANCE, true);
      case CSV_UNBRIDLED:
        log(env, player, `UNBRIDLED FEROCITY: ${label}'s melee attacks have [LANCE] (+1 to wound after a charge move)`);
        return grantWithMarker(state, group, FLAG_GRANT_LANCE, FLAG_UNBRIDLED_HAD, FLAG_UNBRIDLED);
      case CSV_FANGS:
        log(env, player, `FANGS OF THE PACK: ${label}'s melee attacks have [PRECISION]`);
        return grantWithMarker(state, group, FLAG_PRECISION_MELEE, FLAG_FANGS_HAD, FLAG_FANGS);
      case CSV_EYE:
        log(env, player, `EYE OF THE PACK: ${label}'s attacks can re-roll wound rolls of 1 and 2`);
        return setFlagDiffs(group, FLAG_EYE, true);
      case CSV_TOTEMS:
        log(env, player, `WOLF TOTEMS: ${label} has Feel No Pain 5+ against mortal wounds (this phase)`);
        return setFlagDiffs(group, FLAG_TOTEMS, TOTEMS_FNP);
    }
    env.ctx.logger.error(`SWCodexCombat: apply() called for unimplemented ${csv}`);
    return [];
  },

  clear(env, strat, unitId) {
    const csv = gstr(strat?.csv_id ?? '');
    const group = attachedGroupIds(env.state, unitId);
    const diffs = inPlaceDiffs(env.state, (work) => {
      switch (csv) {
        case CSV_HEROIC: eraseFlagsInPlace(work, group, [FLAG_HEROIC]); break;
        case CSV_GUIDANCE: eraseFlagsInPlace(work, group, [FLAG_GUIDANCE]); break;
        case CSV_UNBRIDLED: clearWithMarkerInPlace(work, group, FLAG_GRANT_LANCE, FLAG_UNBRIDLED_HAD, FLAG_UNBRIDLED); break;
        case CSV_FANGS: clearWithMarkerInPlace(work, group, FLAG_PRECISION_MELEE, FLAG_FANGS_HAD, FLAG_FANGS); break;
        case CSV_EYE: eraseFlagsInPlace(work, group, [FLAG_EYE]); break;
        case CSV_TOTEMS: eraseFlagsInPlace(work, group, [FLAG_TOTEMS]); break;
      }
    });
    logInfo(env, `SWCodexCombat: ${gstr(strat?.name ?? csv)} expired on [${group.map((g) => `"${g}"`).join(', ')}]`);
    return diffs;
  },

  variantCpCost() {
    return -1;
  },
  variantLabel() {
    return '';
  },
  allowsBattleShockedTarget() {
    return false;
  },

  aiScore(env, strat, _player, targetUnitId, windowId, ctx) {
    const state = env.state;
    const csv = gstr(strat?.csv_id ?? '');
    const uid = headId(state, targetUnitId);
    if (uid === '') return 0.0;
    const engaged = engagedEnemyIds(state, uid);
    switch (csv) {
      case CSV_HEROIC: {
        const attacker = headId(state, gstr(ctx?.attacker_unit_id ?? ''));
        const share = multiDamageShare(state, attacker, windowId === W_FIGHT_TARGETS);
        if (share <= 0.0) return 0.0;
        return (1.5 + groupPoints(state, uid) / 60.0) * (0.5 + share);
      }
      case CSV_GUIDANCE:
        return engaged.length > 0 && groupHasMeleeWeapons(env, state, uid) ? 2.5 : 0.0;
      case CSV_UNBRIDLED:
        if (engaged.length === 0 || !groupHasMeleeWeapons(env, state, uid) || !groupCharged(state, uid)) return 0.0;
        return 2.5;
      case CSV_FANGS:
        if (!groupHasMeleeWeapons(env, state, uid)) return 0.0;
        for (const eid of engaged) {
          const eHead = headId(state, eid);
          if (((dictOr(unit(state, eHead).attachment_data).attached_characters ?? []) as unknown[]).length > 0) return 2.4;
        }
        return 0.0;
      case CSV_EYE:
        if (windowId === W_SELECTED_TO_SHOOT) {
          if (!groupHasRangedWeapons(env, state, uid)) return 0.0;
          const planned = ctx?.planned_target_unit_ids;
          if ((Array.isArray(planned) && planned.length > 0) || nearestEnemyInches(state, groupUnion(state, uid)) <= 24.0) return 2.3;
          return 0.0;
        }
        return engaged.length > 0 && groupHasMeleeWeapons(env, state, uid) ? 2.3 : 0.0;
      case CSV_TOTEMS:
        return totemsScore(state, uid);
    }
    return 0.0;
  },
};
