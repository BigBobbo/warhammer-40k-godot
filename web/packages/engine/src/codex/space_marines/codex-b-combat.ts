// SMCodexBCombat.gd (scripts/codex/space_marines, 673 lines): the Codex:
// Space Marines (11e) generic detachment stratagems that change ATTACKS
// (WP-M3b). Facade: SMCodexB (codex-b.ts) — the group the SMCodex11e
// dispatcher sees; this module's handlers are reached only through it.
//
//   TACTICAL DREADNOUGHT FORTITUDE (Terminator Storm Force, 2CP)  -1 D vs the unit until that enemy unit has attacked
//   MERCILESS VETERANS (Terminator Storm Force)                    TERMINATOR ranged [LETHAL HITS] + [SUSTAINED HITS 1]
//   ARMOUR OF CONTEMPT (Assault / Devastator / Tactical Brethren)  -1 AP vs the unit until that enemy unit has attacked
//   DUTY IN DEATH (Assault Brethren)                               Fight On Death 4+ (+1 assault doctrine)
//   GENE-WROUGHT MIGHT (Assault Brethren)                          melee [LANCE]; assault doctrine +1 AP
//   ANNIHILATING FORCE (Gravis Linebreaker / Siege Force)          GRAVIS [LETHAL HITS]
//   STORM OF FIRE (Devastator Brethren)                            ranged [IGNORES COVER]; devastator doctrine +1 AP
//   MERCY IS WEAKNESS (Ironclad Champions)                         DREADNOUGHT [LETHAL HITS] or [SUSTAINED HITS 1]
//   POINT-BLANK BRUTALITY (Tacticus Firestorm Force)               engaged TACTICUS: non-[BLAST] [CLOSE-QUARTERS] + [IGNORES COVER]
//   RELENTLESS ASSAULT (Tacticus Firestorm Force)                  [SUSTAINED HITS 1] non-MV or [LETHAL HITS] MV
//
// Flags (sm11e_ prefix; expire through StratagemManager's active-effect
// expiry): see SMCodexBCombat.gd:41-52. Godot's in-place writes (clear,
// on_unit_has_attacked) return diffs here; Common.game_log (the player-facing
// Game Log, GameEventLog) is core gameLog, keeping the module's logger line.

import type { Change } from '../../core/diff.ts';
import { isValidFloat, toFloat, toInt } from '../../compat/strings.ts';
import { fromWeapon, hasAbility as weaponHasAbility } from '../../weapons/ability-registry.ts';
import type { HookEnv } from '../hooks.ts';
import { attachedGroupIds, gbool, gint, gstr, groupLabel, groupTargetEntry, headId, inPlaceDiffs, isMonsterOrVehicle, setFlagDiffs, unit, activePlayer } from '../common.ts';
import type { Dict } from '../common.ts';
import {
  doctrineActiveId,
  engagedEnemyIds,
  enemyHeads,
  eraseFlagsInPlace,
  groupDistanceInches,
  groupHasKeyword,
  groupHasMeleeWeapons,
  groupHasRangedWeapons,
  groupIn,
  groupIsMonsterOrVehicle,
  groupPoints,
  groupUnion,
  isEngaged,
  isOnBattlefield,
  logInfo,
  nearestEnemyInches,
} from '../astartes/common.ts';
import type { SmCodexGroup } from './group-api.ts';
import { gameLog } from '../../core/game-log.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

export const CSV_TDF = 'tactical-dreadnought-fortitude-terminator-storm-force';
export const CSV_MERCILESS = 'merciless-veterans-terminator-storm-force';
export const CSV_AOC_AB = 'armour-of-contempt-assault-brethren';
export const CSV_AOC_DB = 'armour-of-contempt-devastator-brethren';
export const CSV_AOC_TB = 'armour-of-contempt-tactical-brethren';
export const CSV_DUTY = 'duty-in-death-assault-brethren';
export const CSV_GENE = 'gene-wrought-might-assault-brethren';
export const CSV_ANNIH_GLF = 'annihilating-force-gravis-linebreaker-force';
export const CSV_ANNIH_GSF = 'annihilating-force-gravis-siege-force';
export const CSV_STORM = 'storm-of-fire-devastator-brethren';
export const CSV_MERCY = 'mercy-is-weakness-ironclad-champions';
export const CSV_POINT_BLANK = 'point-blank-brutality-tacticus-firestorm-force';
export const CSV_RELENTLESS = 'relentless-assault-tacticus-firestorm-force';

export const W_SHOOT_TARGETS = 'enemy_targets_unit_shooting';
export const W_FIGHT_TARGETS = 'enemy_targets_unit_fight';
export const W_SELECTED_TO_FIGHT = 'unit_selected_to_fight';
export const W_SELECTED_TO_SHOOT = 'unit_selected_to_shoot';

export const FLAG_TDF = 'sm11e_tdf_fortitude';
export const FLAG_AOC = 'sm11e_aoc';
export const FLAG_MERCILESS = 'sm11e_merciless';
export const FLAG_ANNIH = 'sm11e_annihilating';
export const FLAG_STORM = 'sm11e_storm_of_fire';
export const FLAG_GENE = 'sm11e_gene_wrought';
export const FLAG_GENE_HAD = 'sm11e_gene_had_lance';
/** RulesEngine melee [LANCE] grant. */
export const FLAG_GRANT_LANCE = 'effect_grant_lance';
export const FLAG_MERCY = 'sm11e_mercy';
export const FLAG_RELENTLESS = 'sm11e_relentless';
export const FLAG_POINT_BLANK = 'sm11e_point_blank';
/** FightPhase's Fight On Death (05.04.05) keys (shared with the Ork / Custodes codexes). */
export const FLAG_FOD_MODE = 'ork11e_fod_mode';
export const FLAG_FOD_SOURCE = 'ork11e_fod_source';
export const FOD_MODE_DUTY = 'sm11e_duty_in_death';
export const DUTY_PASS = 4;

export const V_LETHAL = 'lethal';
export const V_SUSTAINED = 'sustained';
const KW_AA = 'ADEPTUS ASTARTES';

const AOC_IDS = [CSV_AOC_AB, CSV_AOC_DB, CSV_AOC_TB];
const ANNIH_IDS = [CSV_ANNIH_GLF, CSV_ANNIH_GSF];

type Check = { ok: boolean; reason: string };
const no = (reason: string): Check => ({ ok: false, reason });
const OK: Check = { ok: true, reason: '' };

/** SMCodexBCombat._log (Common.log_info + Common.game_log). */
function log(env: HookEnv, player: number, msg: string): void {
  gameLog(env.ctx, player, msg, `SMCodexBCombat: ${msg}`);
}

/** SMCodexBCombat._name (:519). */
export function stratName(csv: string): string {
  switch (csv) {
    case CSV_TDF: return 'TACTICAL DREADNOUGHT FORTITUDE';
    case CSV_MERCILESS: return 'MERCILESS VETERANS';
    case CSV_AOC_AB: case CSV_AOC_DB: case CSV_AOC_TB: return 'ARMOUR OF CONTEMPT';
    case CSV_DUTY: return 'DUTY IN DEATH';
    case CSV_GENE: return 'GENE-WROUGHT MIGHT';
    case CSV_ANNIH_GLF: case CSV_ANNIH_GSF: return 'ANNIHILATING FORCE';
    case CSV_STORM: return 'STORM OF FIRE';
    case CSV_MERCY: return 'MERCY IS WEAKNESS';
    case CSV_POINT_BLANK: return 'POINT-BLANK BRUTALITY';
    case CSV_RELENTLESS: return 'RELENTLESS ASSAULT';
  }
  return csv;
}

/** SMCodexBCombat._doctrine (:563): a doctrine active for any component of the (Attached) unit. */
export function doctrine(state: Dict, unitId: string, d: string): boolean {
  if (unitId === '') return false;
  for (const gid of attachedGroupIds(state, headId(state, unitId))) if (doctrineActiveId(state, gid, d)) return true;
  return false;
}

/** SMCodexBCombat._weapon_is_blast (:577). */
export function weaponIsBlast(weaponProfile: Dict): boolean {
  if (!isDict(weaponProfile) || Object.keys(weaponProfile).length === 0) return false;
  if (weaponHasAbility(fromWeapon(weaponProfile), 'blast')) return true;
  return gstr(weaponProfile.special_rules ?? '').toLowerCase().includes('blast');
}

/**
 * SMCodexBCombat._group_selected_to_fight (:584): the FightPhase instance's
 * _ork11e_group_selected_to_fight(head) (= `_ork11e_selected_to_fight` or
 * `units_that_fought` over the Attached unit); false outside the Fight phase
 * (no FightPhase instance). Read from state.phase_state.fight.
 */
export function groupSelectedToFight(state: Dict, unitId: string): boolean {
  const ps = dictOr(state?.phase_state);
  const fight = ps.fight;
  if (!isDict(fight)) return false;
  const selected = dictOr(fight._ork11e_selected_to_fight);
  const fought: unknown[] = Array.isArray(fight.units_that_fought) ? fight.units_that_fought : [];
  for (const gid of attachedGroupIds(state, headId(state, unitId))) {
    if (Object.hasOwn(selected, gid) || fought.includes(gid)) return true;
  }
  return false;
}

function groupCharged(state: Dict, unitId: string): boolean {
  for (const gid of attachedGroupIds(state, unitId)) if (gbool(dictOr(unit(state, gid).flags).charged_this_turn ?? false)) return true;
  return false;
}

function hasRangedTarget(env: HookEnv, uid: string, ctx: Dict): boolean {
  if (!groupHasRangedWeapons(env, env.state, uid)) return false;
  const planned = ctx?.planned_target_unit_ids;
  return (Array.isArray(planned) && planned.length > 0) || nearestEnemyInches(env.state, groupUnion(env.state, uid)) <= 24.0;
}

function hasNonBlastRanged(state: Dict, uid: string): boolean {
  for (const gid of attachedGroupIds(state, uid)) {
    for (const w of dictOr(unit(state, gid).meta).weapons ?? []) if (gstr(dictOr(w).type ?? '').toLowerCase() !== 'melee' && !weaponIsBlast(w)) return true;
  }
  return false;
}

/** SMCodexBCombat._grant_with_marker (:615). */
function grantWithMarker(state: Dict, group: string[], grantFlag: string, hadFlag: string, markerFlag: string): Change[] {
  const diffs: Change[] = [];
  for (const gid of group) diffs.push({ op: 'set', path: `units.${gid}.flags.${hadFlag}`, value: gbool(dictOr(unit(state, gid).flags)[grantFlag] ?? false) } as Change);
  diffs.push(...setFlagDiffs(group, grantFlag, true));
  diffs.push(...setFlagDiffs(group, markerFlag, true));
  return diffs;
}

/** SMCodexBCombat._clear_with_marker (:624), in place on a working copy. */
function clearWithMarkerInPlace(work: Dict, group: string[], grantFlag: string, hadFlag: string, markerFlag: string): void {
  for (const gid of group) {
    const f = dictOr(work.units?.[gid]).flags;
    if (!isDict(f)) continue;
    if (Object.hasOwn(f, markerFlag) && !gbool(f[hadFlag] ?? false)) delete f[grantFlag];
    delete f[markerFlag];
    delete f[hadFlag];
  }
}

/** SMCodexBCombat._avg (:636): average of "2", "D3", "D6+1", "2D6". */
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

/** SMCodexBCombat._weapon_share (:660). */
function weaponShare(state: Dict, attackerId: string, melee: boolean, pred: (w: Dict) => boolean): number {
  if (attackerId === '') return 0.0;
  let total = 0;
  let hit = 0;
  for (const gid of attachedGroupIds(state, attackerId)) {
    for (const w of dictOr(unit(state, gid).meta).weapons ?? []) {
      const isMelee = gstr(dictOr(w).type ?? '').toLowerCase() === 'melee';
      if (isMelee !== melee) continue;
      total += 1;
      if (pred(w)) hit += 1;
    }
  }
  return total > 0 ? hit / total : 0.0;
}

const multiDamageShare = (state: Dict, a: string, melee: boolean): number => weaponShare(state, a, melee, (w) => avg(w.damage ?? '1') >= 2.0);
const apShare = (state: Dict, a: string, melee: boolean): number => weaponShare(state, a, melee, (w) => Math.abs(toInt(gstr(w.ap ?? '0').replaceAll('-', ''))) > 0);

function src(m: Dict, name: string, kind: string, effect: string, note = ''): void {
  if (!Object.hasOwn(m, 'sources')) m.sources = [];
  (m.sources as Dict[]).push({ name, kind, effect, note });
}

function lethal(m: Dict, source: string): void {
  if (!gbool(m.lethal ?? false)) {
    m.lethal = true;
    src(m, source, 'other', 'lethal_hits', '[LETHAL HITS]');
  }
}

function sustained(m: Dict, source: string): void {
  if (gint(m.sustained, 0) < 1) {
    m.sustained = 1;
    src(m, source, 'other', 'sustained_hits_1', '[SUSTAINED HITS 1]');
  }
}

function variantOr(env: HookEnv, ctx: Dict, fallback: string): string {
  const v = gstr(ctx?.variant_id ?? '');
  if (v === V_LETHAL || v === V_SUSTAINED) return v;
  logInfo(env, `SMCodexBCombat: used without a choice — ${fallback} picked`);
  return fallback;
}

function targetIsMv(state: Dict, target: Dict): boolean {
  const tid = gstr(target?.id ?? '');
  if (tid !== '' && Object.keys(unit(state, tid)).length > 0) return groupIsMonsterOrVehicle(state, headId(state, tid));
  return isMonsterOrVehicle(target);
}

// ---------------------------------------------------------------------------
// AI variants
// ---------------------------------------------------------------------------

/** SMCodexBCombat.ai_mercy_variant (:301): [LETHAL HITS] vs the nearest enemy at T >= 8, else [SUSTAINED HITS 1]. */
export function aiMercyVariant(state: Dict, unitId: string): string {
  const player = gint(unit(state, unitId).owner, 0);
  let best = Infinity;
  let tough = 0;
  for (const eid of enemyHeads(state, player)) {
    const d = groupDistanceInches(state, unitId, eid);
    if (d < best) {
      best = d;
      tough = gint(dictOr(dictOr(unit(state, eid).meta).stats).toughness ?? 4, 4);
    }
  }
  return tough >= 8 ? V_LETHAL : V_SUSTAINED;
}

/** SMCodexBCombat.ai_relentless_variant (:315). */
export function aiRelentlessVariant(state: Dict, unitId: string, ctx: Dict): string {
  let target = '';
  const planned = ctx?.planned_target_unit_ids;
  if (Array.isArray(planned) && planned.length > 0) target = gstr(planned[0]);
  if (target === '') {
    const engaged = engagedEnemyIds(state, unitId);
    if (engaged.length > 0) target = engaged[0];
  }
  if (target === '') {
    let best = Infinity;
    for (const eid of enemyHeads(state, gint(unit(state, unitId).owner, 0))) {
      const d = groupDistanceInches(state, unitId, eid);
      if (d < best) {
        best = d;
        target = eid;
      }
    }
  }
  return target !== '' && groupIsMonsterOrVehicle(state, headId(state, target)) ? V_LETHAL : V_SUSTAINED;
}

// ---------------------------------------------------------------------------
// Targets / checks (:427-512)
// ---------------------------------------------------------------------------

function candidates(state: Dict, csv: string, player: number, windowId: string, ctx: Dict): string[] {
  switch (csv) {
    case CSV_TDF: case CSV_AOC_AB: case CSV_AOC_DB: case CSV_AOC_TB: case CSV_DUTY: {
      if (windowId !== W_FIGHT_TARGETS && (csv === CSV_DUTY || windowId !== W_SHOOT_TARGETS)) return [];
      const out: string[] = [];
      for (const tid of ctx?.target_unit_ids ?? []) {
        const h = headId(state, gstr(tid));
        if (h !== '' && !out.includes(h) && gint(unit(state, h).owner, 0) === player) out.push(h);
      }
      return out;
    }
    case CSV_GENE:
      return windowId === W_SELECTED_TO_FIGHT ? [headId(state, gstr(ctx?.unit_id ?? ''))] : [];
    case CSV_MERCILESS: case CSV_STORM: case CSV_POINT_BLANK:
      return windowId === W_SELECTED_TO_SHOOT ? [headId(state, gstr(ctx?.unit_id ?? ''))] : [];
    case CSV_ANNIH_GLF: case CSV_ANNIH_GSF: case CSV_MERCY: case CSV_RELENTLESS:
      if (windowId !== W_SELECTED_TO_SHOOT && windowId !== W_SELECTED_TO_FIGHT) return [];
      return [headId(state, gstr(ctx?.unit_id ?? ''))];
  }
  return [];
}

function entryExtra(state: Dict, csv: string, unitId: string, ctx: Dict, strat: Dict): Dict {
  const cost = gint(strat?.cp_cost ?? 1, 1);
  switch (csv) {
    case CSV_MERCY:
      return { require_variant: true, ai_variant: aiMercyVariant(state, unitId), variants: [{ id: V_LETHAL, label: '[LETHAL HITS]', cp_cost: cost }, { id: V_SUSTAINED, label: 'Or: [SUSTAINED HITS 1]', cp_cost: cost }] };
    case CSV_RELENTLESS:
      return {
        require_variant: true,
        ai_variant: aiRelentlessVariant(state, unitId, ctx),
        variants: [{ id: V_SUSTAINED, label: '[SUSTAINED HITS 1: non-MONSTER/VEHICLE]', cp_cost: cost }, { id: V_LETHAL, label: 'Or: [LETHAL HITS: MONSTER/VEHICLE]', cp_cost: cost }],
      };
  }
  return {};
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
    case CSV_TDF: case CSV_AOC_AB: case CSV_AOC_DB: case CSV_AOC_TB: case CSV_DUTY:
      if (csv === CSV_TDF && !groupHasKeyword(state, head, 'TERMINATOR')) return no('TACTICAL DREADNOUGHT FORTITUDE can only target an ADEPTUS ASTARTES TERMINATOR unit');
      if (windowId === W_SHOOT_TARGETS && myTurn) return no(`${sname}: only in your opponent's Shooting phase (or the Fight phase)`);
      if (windowId === W_SHOOT_TARGETS && csv === CSV_DUTY) return no('DUTY IN DEATH: only in the Fight phase');
      if (Object.hasOwn(ctx ?? {}, 'target_unit_ids') && !groupIn(state, head, ctx.target_unit_ids ?? [])) return no(`${sname} must target the unit the enemy unit targeted`);
      if (csv === CSV_DUTY && groupSelectedToFight(state, head)) return no('DUTY IN DEATH: that unit has already been selected to fight this phase (no effect)');
      break;
    default: {
      const selected = gstr(ctx?.unit_id ?? '');
      if (selected !== '' && headId(state, selected) !== head) return no(`${sname} must target the unit that was selected to ${windowId === W_SELECTED_TO_SHOOT ? 'shoot' : 'fight'}`);
      if (windowId === W_SELECTED_TO_SHOOT && !myTurn) return no(`${sname}: only in your Shooting phase`);
      switch (csv) {
        case CSV_MERCILESS:
          if (!groupHasKeyword(state, head, 'TERMINATOR')) return no('MERCILESS VETERANS can only target an ADEPTUS ASTARTES TERMINATOR unit');
          break;
        case CSV_ANNIH_GLF: case CSV_ANNIH_GSF:
          if (!groupHasKeyword(state, head, 'GRAVIS')) return no('ANNIHILATING FORCE can only target a GRAVIS unit');
          break;
        case CSV_MERCY:
          if (!groupHasKeyword(state, head, 'DREADNOUGHT')) return no('MERCY IS WEAKNESS can only target a DREADNOUGHT unit');
          break;
        case CSV_POINT_BLANK:
          if (!groupHasKeyword(state, head, 'TACTICUS')) return no('POINT-BLANK BRUTALITY can only target a TACTICUS unit');
          if (!isEngaged(state, head)) return no('POINT-BLANK BRUTALITY: the TACTICUS unit must be engaged');
          break;
        case CSV_RELENTLESS:
          if (!groupHasKeyword(state, head, 'TACTICUS')) return no('RELENTLESS ASSAULT can only target a TACTICUS unit');
          break;
      }
    }
  }
  return OK;
}

// ---------------------------------------------------------------------------
// Engine consumers (reached through SMCodexB's hooks)
// ---------------------------------------------------------------------------

/** SMCodexBCombat.damage_minus (:339): TACTICAL DREADNOUGHT FORTITUDE -1 D. */
export function damageMinus(target: Dict): number {
  return isDict(dictOr(target?.flags)[FLAG_TDF]) ? 1 : 0;
}

/** SMCodexBCombat.ap_worsen (:343): ARMOUR OF CONTEMPT -1 AP. */
export function apWorsen(target: Dict): number {
  return isDict(dictOr(target?.flags)[FLAG_AOC]) ? 1 : 0;
}

/** SMCodexBCombat.on_unit_has_attacked (:348): the -1 D / -1 AP end once that enemy unit has attacked. Diffs (Godot: in place). */
export function onUnitHasAttacked(env: HookEnv, attackerUnitId: string): Change[] {
  if (attackerUnitId === '') return [];
  const out: Change[] = [];
  const all = dictOr(env.state?.units);
  for (const uid of Object.keys(all)) {
    const flags = dictOr(all[uid]).flags;
    if (!isDict(flags)) continue;
    for (const fname of [FLAG_TDF, FLAG_AOC]) {
      const f = flags[fname];
      if (isDict(f) && Array.isArray(f.attacker_ids) && f.attacker_ids.includes(attackerUnitId)) {
        out.push({ op: 'remove', path: `units.${uid}.flags.${fname}` } as Change);
        logInfo(env, `SMCodexBCombat: ${fname === FLAG_TDF ? 'TACTICAL DREADNOUGHT FORTITUDE' : 'ARMOUR OF CONTEMPT'} ended on ${uid} — ${attackerUnitId} has attacked`);
      }
    }
  }
  return out;
}

/** SMCodexBCombat.merge_attack_mods (:365): lethal / sustained / ignores cover / AP into `m` (OrkAbilities11e._empty_mods keys). */
export function mergeAttackMods(env: HookEnv, m: Dict, actor: Dict, target: Dict, weaponProfile: Dict, isMelee: boolean): void {
  const flags = actor?.flags;
  if (!isDict(flags) || Object.keys(flags).length === 0) return;
  const state = env.state;
  const ranged = !isMelee;
  const aid = gstr(actor.id ?? '');
  if (ranged && gbool(flags[FLAG_MERCILESS] ?? false)) {
    lethal(m, 'Merciless Veterans');
    sustained(m, 'Merciless Veterans');
  }
  if (gbool(flags[FLAG_ANNIH] ?? false)) lethal(m, 'Annihilating Force');
  if (ranged && gbool(flags[FLAG_STORM] ?? false)) {
    m.ignores_cover = true;
    src(m, 'Storm of Fire', 'other', 'ignores_cover', '[IGNORES COVER]');
    if (doctrine(state, aid, 'devastator')) {
      m.ap = gint(m.ap, 0) + 1;
      src(m, 'Storm of Fire', 'other', 'ap_plus_one', 'devastator doctrine — +1 AP');
    }
  }
  if (isMelee && gbool(flags[FLAG_GENE] ?? false) && doctrine(state, aid, 'assault')) {
    m.ap = gint(m.ap, 0) + 1;
    src(m, 'Gene-wrought Might', 'other', 'ap_plus_one', 'assault doctrine — +1 AP');
  }
  switch (gstr(flags[FLAG_MERCY] ?? '')) {
    case V_LETHAL:
      lethal(m, 'Mercy is Weakness');
      break;
    case V_SUSTAINED:
      sustained(m, 'Mercy is Weakness');
      break;
  }
  const rel = gstr(flags[FLAG_RELENTLESS] ?? '');
  if (rel !== '' && isDict(target) && Object.keys(target).length > 0) {
    const mv = targetIsMv(state, target);
    if (rel === V_SUSTAINED && !mv) sustained(m, 'Relentless Assault');
    else if (rel === V_LETHAL && mv) lethal(m, 'Relentless Assault');
  }
  if (ranged && gbool(flags[FLAG_POINT_BLANK] ?? false) && !weaponIsBlast(weaponProfile)) {
    m.ignores_cover = true;
    src(m, 'Point-blank Brutality', 'other', 'ignores_cover', '[IGNORES COVER] (non-[BLAST])');
  }
}

/** SMCodexBCombat.grants_close_quarters (:403). */
export function grantsCloseQuarters(u: Dict): boolean {
  return gbool(dictOr(u?.flags)[FLAG_POINT_BLANK] ?? false);
}

/** SMCodexBCombat.weapon_gets_close_quarters (:406): non-melee, non-[BLAST]. */
export function weaponGetsCloseQuarters(weaponProfile: Dict, u: Dict): boolean {
  if (!grantsCloseQuarters(u)) return false;
  if (gstr(dictOr(weaponProfile).type ?? '').toLowerCase() === 'melee') return false;
  return !weaponIsBlast(weaponProfile);
}

/** SMCodexBCombat.is_fod_mode (:414). */
export function isFodMode(mode: string): boolean {
  return mode === FOD_MODE_DUTY;
}

/** SMCodexBCombat.fod_roll (:417): 4+, +1 with the assault doctrine. */
export function fodRoll(state: Dict, unitId: string, _modelIndex: number): Dict {
  if (doctrine(state, headId(state, unitId), 'assault')) return { mod: 1, note: '+1 assault doctrine', pass: DUTY_PASS };
  return { mod: 0, note: '', pass: DUTY_PASS };
}

// ---------------------------------------------------------------------------
// Handler API (:122-296)
// ---------------------------------------------------------------------------

export const smCodexBCombat: SmCodexGroup = {
  name: 'SMCodexBCombat',
  ids: [CSV_TDF, CSV_MERCILESS, CSV_AOC_AB, CSV_AOC_DB, CSV_AOC_TB, CSV_DUTY, CSV_GENE, CSV_ANNIH_GLF, CSV_ANNIH_GSF, CSV_STORM, CSV_MERCY, CSV_POINT_BLANK, CSV_RELENTLESS],
  implemented: { [CSV_TDF]: true, [CSV_MERCILESS]: true, [CSV_AOC_AB]: true, [CSV_AOC_DB]: true, [CSV_AOC_TB]: true, [CSV_DUTY]: true, [CSV_GENE]: true, [CSV_ANNIH_GLF]: true, [CSV_ANNIH_GSF]: true, [CSV_STORM]: true, [CSV_MERCY]: true, [CSV_POINT_BLANK]: true, [CSV_RELENTLESS]: true },
  aiKind: {
    [CSV_TDF]: 'defensive', [CSV_MERCILESS]: 'offensive', [CSV_AOC_AB]: 'defensive', [CSV_AOC_DB]: 'defensive', [CSV_AOC_TB]: 'defensive', [CSV_DUTY]: 'defensive', [CSV_GENE]: 'offensive',
    [CSV_ANNIH_GLF]: 'offensive', [CSV_ANNIH_GSF]: 'offensive', [CSV_STORM]: 'offensive', [CSV_MERCY]: 'offensive', [CSV_POINT_BLANK]: 'offensive', [CSV_RELENTLESS]: 'offensive',
  },

  /** :122 */
  eligibleTargets(env, strat, player, windowId, ctx) {
    const csv = gstr(strat?.csv_id ?? '');
    const out: Dict[] = [];
    for (const uid of candidates(env.state, csv, player, windowId, ctx)) {
      if (check(env.state, csv, player, uid, windowId, ctx).ok) out.push(groupTargetEntry(env.state, uid, entryExtra(env.state, csv, uid, ctx, strat)));
    }
    return out;
  },

  /** :131 */
  validate(env, strat, player, targetUnitId, ctx) {
    const csv = gstr(strat?.csv_id ?? '');
    if (!(this.implemented[csv] ?? false)) return no(`${gstr(strat?.name ?? '?')} is not yet mechanically implemented`);
    if (targetUnitId === '') return no(`${gstr(strat?.name ?? '?')} needs a target unit`);
    const c = check(env.state, csv, player, targetUnitId, gstr(ctx?.window_id ?? ''), ctx);
    if (!c.ok) return c;
    const v = gstr(ctx?.variant_id ?? '');
    if (v !== '' && (csv === CSV_MERCY || csv === CSV_RELENTLESS) && v !== V_LETHAL && v !== V_SUSTAINED) return no(`${stratName(csv)}: unknown choice '${v}'`);
    return c;
  },

  /** :146 */
  apply(env, strat, targetUnitId, ctx) {
    const state = env.state;
    const csv = gstr(strat?.csv_id ?? '');
    const head = headId(state, targetUnitId);
    const group = attachedGroupIds(state, head);
    const player = gint(unit(state, head).owner, 0);
    const label = groupLabel(state, head);
    switch (csv) {
      case CSV_TDF: case CSV_AOC_AB: case CSV_AOC_DB: case CSV_AOC_TB: {
        const attacker = headId(state, gstr(ctx?.attacker_unit_id ?? ''));
        const attackerIds = attacker !== '' ? attachedGroupIds(state, attacker) : [];
        const who = attacker !== '' ? groupLabel(state, attacker) : 'that enemy unit';
        if (csv === CSV_TDF) {
          log(env, player, `TACTICAL DREADNOUGHT FORTITUDE: attacks that target ${label} have -1 Damage until ${who} has attacked`);
          return setFlagDiffs(group, FLAG_TDF, { attacker_ids: attackerIds });
        }
        log(env, player, `ARMOUR OF CONTEMPT: attacks that target ${label} have -1 AP until ${who} has attacked`);
        return setFlagDiffs(group, FLAG_AOC, { attacker_ids: attackerIds });
      }
      case CSV_MERCILESS:
        log(env, player, `MERCILESS VETERANS: ${label}'s ranged attacks have [LETHAL HITS] and [SUSTAINED HITS 1]`);
        return setFlagDiffs(group, FLAG_MERCILESS, true);
      case CSV_DUTY: {
        const d = setFlagDiffs(group, FLAG_FOD_MODE, FOD_MODE_DUTY);
        d.push(...setFlagDiffs(group, FLAG_FOD_SOURCE, 'DUTY IN DEATH'));
        log(env, player, `DUTY IN DEATH: a model of ${label} destroyed before the unit has fought rolls a D6${doctrine(state, head, 'assault') ? ' (+1, assault doctrine)' : ''} — on a 4+ it is not removed until the unit has fought / the end of the phase`);
        return d;
      }
      case CSV_GENE: {
        const assault = doctrine(state, head, 'assault');
        log(env, player, `GENE-WROUGHT MIGHT: ${label}'s melee attacks have [LANCE]${assault ? ' and +1 AP (assault doctrine)' : ''}`);
        return grantWithMarker(state, group, FLAG_GRANT_LANCE, FLAG_GENE_HAD, FLAG_GENE);
      }
      case CSV_ANNIH_GLF: case CSV_ANNIH_GSF:
        log(env, player, `ANNIHILATING FORCE: ${label}'s attacks have [LETHAL HITS]`);
        return setFlagDiffs(group, FLAG_ANNIH, true);
      case CSV_STORM: {
        const dev = doctrine(state, head, 'devastator');
        log(env, player, `STORM OF FIRE: ${label}'s ranged attacks have [IGNORES COVER]${dev ? ' and +1 AP (devastator doctrine)' : ''}`);
        return setFlagDiffs(group, FLAG_STORM, true);
      }
      case CSV_MERCY: {
        const mv = variantOr(env, ctx, aiMercyVariant(state, head));
        log(env, player, `MERCY IS WEAKNESS: ${label}'s attacks have ${mv === V_LETHAL ? '[LETHAL HITS]' : '[SUSTAINED HITS 1]'}`);
        return setFlagDiffs(group, FLAG_MERCY, mv);
      }
      case CSV_POINT_BLANK:
        log(env, player, `POINT-BLANK BRUTALITY: ${label}'s ranged attacks (excluding [BLAST]) have [CLOSE-QUARTERS] and [IGNORES COVER]`);
        return setFlagDiffs(group, FLAG_POINT_BLANK, true);
      case CSV_RELENTLESS: {
        const rv = variantOr(env, ctx, aiRelentlessVariant(state, head, ctx));
        log(env, player, `RELENTLESS ASSAULT: ${label}'s attacks have ${rv === V_SUSTAINED ? '[SUSTAINED HITS 1] against non-MONSTER/VEHICLE units' : '[LETHAL HITS] against MONSTER/VEHICLE units'}`);
        return setFlagDiffs(group, FLAG_RELENTLESS, rv);
      }
    }
    env.ctx.logger.error(`SMCodexBCombat: apply() called for unimplemented ${csv}`);
    return [];
  },

  /** :198 (Godot: in place). */
  clear(env, strat, unitId) {
    const csv = gstr(strat?.csv_id ?? '');
    const group = attachedGroupIds(env.state, unitId);
    const diffs = inPlaceDiffs(env.state, (work) => {
      if (csv === CSV_TDF) eraseFlagsInPlace(work, group, [FLAG_TDF]);
      else if (AOC_IDS.includes(csv)) eraseFlagsInPlace(work, group, [FLAG_AOC]);
      else if (csv === CSV_MERCILESS) eraseFlagsInPlace(work, group, [FLAG_MERCILESS]);
      else if (csv === CSV_DUTY) {
        // Only the mode this stratagem wrote (another Fight On Death rule may own it).
        for (const gid of group) {
          const f = dictOr(work.units?.[gid]).flags;
          if (isDict(f) && gstr(f[FLAG_FOD_MODE] ?? '') === FOD_MODE_DUTY) {
            delete f[FLAG_FOD_MODE];
            delete f[FLAG_FOD_SOURCE];
          }
        }
      } else if (csv === CSV_GENE) clearWithMarkerInPlace(work, group, FLAG_GRANT_LANCE, FLAG_GENE_HAD, FLAG_GENE);
      else if (ANNIH_IDS.includes(csv)) eraseFlagsInPlace(work, group, [FLAG_ANNIH]);
      else if (csv === CSV_STORM) eraseFlagsInPlace(work, group, [FLAG_STORM]);
      else if (csv === CSV_MERCY) eraseFlagsInPlace(work, group, [FLAG_MERCY]);
      else if (csv === CSV_POINT_BLANK) eraseFlagsInPlace(work, group, [FLAG_POINT_BLANK]);
      else if (csv === CSV_RELENTLESS) eraseFlagsInPlace(work, group, [FLAG_RELENTLESS]);
    });
    logInfo(env, `SMCodexBCombat: ${gstr(strat?.name ?? csv)} expired on [${group.map((g) => `"${g}"`).join(', ')}]`);
    return diffs;
  },

  /** :235 */
  variantCpCost() {
    return -1;
  },

  /** :239 */
  variantLabel(strat, variantId) {
    switch (gstr(strat?.csv_id ?? '')) {
      case CSV_MERCY:
        return variantId === V_LETHAL ? '[LETHAL HITS]' : '[SUSTAINED HITS 1]';
      case CSV_RELENTLESS:
        return variantId === V_SUSTAINED ? '[SUSTAINED HITS 1: non-MONSTER/VEHICLE]' : '[LETHAL HITS: MONSTER/VEHICLE]';
    }
    return '';
  },

  /** :248 */
  allowsBattleShockedTarget() {
    return false;
  },

  /** :252 */
  aiScore(env, strat, _player, targetUnitId, windowId, ctx) {
    const state = env.state;
    const csv = gstr(strat?.csv_id ?? '');
    const uid = headId(state, targetUnitId);
    if (uid === '') return 0.0;
    const engaged = engagedEnemyIds(state, uid);
    const shooting = windowId === W_SELECTED_TO_SHOOT;
    switch (csv) {
      case CSV_TDF: {
        const share = multiDamageShare(state, headId(state, gstr(ctx?.attacker_unit_id ?? '')), windowId === W_FIGHT_TARGETS);
        if (share <= 0.0) return 0.0;
        return (1.5 + groupPoints(state, uid) / 60.0) * (0.5 + share);
      }
      case CSV_AOC_AB: case CSV_AOC_DB: case CSV_AOC_TB: {
        // -1 AP only matters against attacks that have AP; worth more on a valuable unit with a good save.
        const s = apShare(state, headId(state, gstr(ctx?.attacker_unit_id ?? '')), windowId === W_FIGHT_TARGETS);
        if (s <= 0.0) return 0.0;
        return (1.0 + groupPoints(state, uid) / 80.0) * (0.5 + s);
      }
      case CSV_DUTY:
        // The unit has not fought yet and can strike back.
        if (groupSelectedToFight(state, uid) || !groupHasMeleeWeapons(env, state, uid)) return 0.0;
        return 1.6 + groupPoints(state, uid) / 150.0;
      case CSV_MERCILESS:
        return shooting && hasRangedTarget(env, uid, ctx) ? 2.4 : 0.0;
      case CSV_ANNIH_GLF: case CSV_ANNIH_GSF: case CSV_MERCY: case CSV_RELENTLESS:
        if (shooting) return hasRangedTarget(env, uid, ctx) ? 2.3 : 0.0;
        return engaged.length > 0 && groupHasMeleeWeapons(env, state, uid) ? 2.3 : 0.0;
      case CSV_GENE:
        if (engaged.length === 0 || !groupHasMeleeWeapons(env, state, uid)) return 0.0;
        // [LANCE] only adds +1 to wound after a charge move; the +1 AP always helps.
        return groupCharged(state, uid) || doctrine(state, uid, 'assault') ? 2.4 : 0.0;
      case CSV_STORM:
        if (!hasRangedTarget(env, uid, ctx)) return 0.0;
        return doctrine(state, uid, 'devastator') ? 2.4 : 2.1;
      case CSV_POINT_BLANK:
        return engaged.length > 0 && hasNonBlastRanged(state, uid) ? 2.5 : 0.0;
    }
    return 0.0;
  },
};
