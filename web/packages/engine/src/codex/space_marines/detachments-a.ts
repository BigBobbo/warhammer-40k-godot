// SMDetachmentsA.gd (scripts/codex/space_marines, 1095 lines): Codex: Space
// Marines (11e) generic DETACHMENT RULES + ENHANCEMENTS, group A (WP-M2a):
// Gladius Task Force, Ironstorm Spearhead, Stormlance Task Force, Gauntlet
// Task Force, Phobos Shadow Force, Tacticus Attack Force, Phobos Shock Force.
//
// Every rule gates on isSmArmy (any Space Marine army) AND the player having
// taken the detachment (ArmyDetachments11e: an 11e army may take several).
// Enhancements are active only while their detachment is taken.
//
// Port notes:
//   - Godot's static `_reroll_one_used` ledger lives in
//     state.phase_state.codex.reroll_one_used (../ledgers.ts); reroll_one_consume
//     returns its diffs.
//   - Godot's Common.apply_diffs(...) inside a rule returns the diffs here
//     (the caller applies them). Godot's GameEventLog lines (Common.game_log)
//     go through core gameLog (gameLine), after the debug log line (_log).
//   - Common.roll_dice (Shadow Masters D6) uses RulesEngine.make_rng() =
//     ctx.stratagemRules.make_rng() (the shared test-seed counter).
//   - The list-build half (apply_list_build, :347-403) is ported in
//     src/data/army/listbuild/sm-detachments-a.ts (the army loader calls it);
//     the hook delegates to it.

import { gameLog } from '../../core/game-log.ts';
import { selfApplied } from './group-api.ts';
import type { Change } from '../../core/diff.ts';
import { playerDetachmentKeys, playerDetachments } from '../../data/army/army-detachments.ts';
import { applyListBuild as listBuildA } from '../../data/army/listbuild/sm-detachments-a.ts';
import { solveReactiveMove, currentPositions } from '../../rules/reactive-move.ts';
import { heavyApplies11e } from '../../rules/modifier-stack.ts';
import { isUnitUnengaged } from '../../rules/engagement.ts';
import { engagementDeps } from '../../rules/targeting-deps.ts';
import { createTargetingMemo, hasLosToTargetUnit, isModelHidden } from '../../rules/visibility.ts';
import type { VisibilityDeps } from '../../rules/visibility.ts';
import { rollDiceCodex } from '../../rules/dice.ts';
import type { DiceRng } from '../../rules/dice.ts';
import { stratagemRules } from '../../stratagems/deps.ts';
import { ledgerHas, ledgerSetDiffs } from '../ledgers.ts';
import type { CodexHooks, HookEnv } from '../hooks.ts';
import { PH, activePlayer, attachedGroupIds, battleRound, currentPhase, gbool, gint, gstr, groupLabel, groupTargetEntry, hasKeyword, headId, inPlaceDiffsOn, isAlive, setFlagDiffs, unit, unitName, units, ADEPTUS_ASTARTES, forFaction } from '../common.ts';
import type { Dict } from '../common.ts';
import {
  DOCTRINES,
  DOCTRINE_LABELS,
  doctrineActive,
  doctrineActiveId,
  engagedEnemyIds,
  enemyHeads,
  friendlyHeads,
  groupDistanceInches,
  groupInRangeOfAnyObjective,
  groupUnion,
  isOnBattlefield,
  isSmArmy,
  logInfo,
  nearestEnemyInches,
  flagHolders,
  unitNumberMemo,
} from '../astartes/common.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const own = (o: Dict, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

export const GLADIUS = 'gladius task force';
export const IRONSTORM = 'ironstorm spearhead';
export const STORMLANCE = 'stormlance task force';
export const GAUNTLET = 'gauntlet task force';
export const SHADOW = 'phobos shadow force';
export const TACTICUS = 'tacticus attack force';
export const SHOCK = 'phobos shock force';

export const DETACHMENTS: readonly string[] = [GLADIUS, IRONSTORM, STORMLANCE, GAUNTLET, SHADOW, TACTICUS, SHOCK];
export const RULE_NAMES: { readonly [det: string]: string } = {
  [GLADIUS]: 'Codex Discipline',
  [IRONSTORM]: 'Ironstorm Auto-targeters',
  [STORMLANCE]: 'Lightning-fast Strike',
  [GAUNTLET]: 'Combined Deployment',
  [SHADOW]: 'Shadow Masters',
  [TACTICUS]: 'Wrath of the Chapter',
  [SHOCK]: 'Vanguard Ambushers',
};

// --- enhancements (:85-117) ---
export const STANDARD = 'standard of the emperor ascendant';
export const LAURELS = 'laurels of triumph';
export const ADEPT = 'adept of the codex';
export const ARTIFICER = 'artificer armour';
export const REDOUBTABLE = 'redoubtable machine spirit';
export const GUNNERY = 'gunnery honours';
export const SUPERCHARGED = 'supercharged engines';
export const AUSPEX = 'auspex triangulation shrines';
export const LINEBREAKER = 'linebreaker onslaught';
export const DAMOCLES = 'damocles-class uplink';
export const VENATOR = 'venator omni-auspex';
export const EXECUTE = 'execute and redeploy';
export const PARAGON = 'martial paragon';
export const SPEARPOINT = 'spearpoint war leader';
export const SEAL = 'seal of shrouding';

export const ENHANCEMENTS: { readonly [k: string]: { readonly name: string; readonly dets: readonly string[] } } = {
  [STANDARD]: { name: 'Standard of the Emperor Ascendant', dets: [GLADIUS] },
  [LAURELS]: { name: 'Laurels of Triumph', dets: [GLADIUS] },
  [ADEPT]: { name: 'Adept of the Codex', dets: [GLADIUS] },
  [ARTIFICER]: { name: 'Artificer Armour', dets: [GLADIUS] },
  [REDOUBTABLE]: { name: 'Redoubtable Machine Spirit', dets: [IRONSTORM] },
  [GUNNERY]: { name: 'Gunnery Honours', dets: [IRONSTORM] },
  [SUPERCHARGED]: { name: 'Supercharged Engines', dets: [STORMLANCE] },
  [AUSPEX]: { name: 'Auspex Triangulation Shrines', dets: [STORMLANCE] },
  [LINEBREAKER]: { name: 'Linebreaker Onslaught', dets: [GAUNTLET] },
  [DAMOCLES]: { name: 'Damocles-class Uplink', dets: [GAUNTLET] },
  [VENATOR]: { name: 'Venator Omni-auspex', dets: [SHADOW, SHOCK] },
  [EXECUTE]: { name: 'Execute and Redeploy', dets: [SHADOW] },
  [PARAGON]: { name: 'Martial Paragon', dets: [TACTICUS] },
  [SPEARPOINT]: { name: 'Spearpoint War Leader', dets: [TACTICUS] },
  [SEAL]: { name: 'Seal of Shrouding', dets: [SHOCK] },
};

export const LIGHTNING_MOVE_IN = 2.0;
export const AUSPEX_RANGE_IN = 12.0;
export const AUSPEX_DETECTION_IN = 3.0;
export const DAMOCLES_RANGE_IN = 6.0;
export const EXECUTE_MOVE_IN = 6.0;
export const SPEARPOINT_SCOUTS_IN = 6.0;

// --- rule-card ids (:127-133) ---
export const RULE_PREFIX = 'sm11e_rule_';
export const RULE_EXHORTATION = 'sm11e_rule_ancient_exhortation';
export const RULE_COMBINED = 'sm11e_rule_combined_deployment';
export const RULE_SHADOW = 'sm11e_rule_shadow_masters';
export const RULE_EXECUTE = 'sm11e_rule_execute_and_redeploy';
export const RULE_AUSPEX = 'sm11e_rule_auspex_triangulation';
export const RULE_DAMOCLES = 'sm11e_rule_damocles_uplink';

// --- flags (:135-163) ---
export const F_EXHORTATION = 'sm11e_exhortation';
export const F_ASSAILED = 'sm11e_assailed';
export const F_SPOTTED = 'sm11e_spotted';
export const F_AMBUSH = 'sm11e_vanguard_ambush';
export const F_ADEPT = 'sm11e_adept_codex';
export const F_DOCTRINE_EXTRA = 'sw11e_doctrine_extra';
export const F_DOCTRINE = 'sw11e_doctrine';
export const F_DOCTRINE_EXPIRES = 'sw11e_doctrine_expires_player';
export const F_DAMOCLES = 'sm11e_damocles_doctrine';
export const F_AUSPEX_PHASE = 'sm11e_auspex_phase';
export const F_DAMOCLES_PHASE = 'sm11e_damocles_phase';
export const F_EXECUTE_PHASE = 'sm11e_execute_phase';
export const F_REDOUBTABLE_PHASE = 'sm11e_redoubtable_phase';
export const FK_EXHORTATION_USED = 'sm11e_exhortation_used';
export const F_LISTBUILD_PREFIX = 'sm11e_listbuild_';
/** :206 once per shot: {sid: phase_stamp} on the shooter's head unit. */
export const F_SHOT_RULE_USED = 'sm11e_shot_rule_used';

// ===========================================================================
// Basics (:171-322)
// ===========================================================================

function log(env: HookEnv | null | undefined, msg: string): void {
  logInfo(env, `[SMDetachmentsA] ${msg}`);
}

/** Common.game_log(player, line): GameEventLog.add_player_entry (core gameLog: the logger line + a game_log event). */
function gameLine(env: HookEnv | null | undefined, player: number, line: string): void {
  if (env) gameLog(env.ctx, player, line);
}

/** SMDetachmentsA.detachments_of (:179). */
export function detachmentsOf(state: Dict, player: number): string[] {
  if (player <= 0) return [];
  return playerDetachmentKeys(player, dictOr(state?.factions));
}

/** SMDetachmentsA.has_det (:185): a Space Marine army (11e) that took `det`. */
export function hasDet(state: Dict, player: number, det: string): boolean {
  return detachmentsOf(state, player).includes(det) && isSmArmy(state, player);
}

/** SMDetachmentsA.unit_has_det (:188). */
export function unitHasDet(state: Dict, u: Dict, det: string): boolean {
  return isDict(u) && Object.keys(u).length > 0 && hasDet(state, gint(u.owner, 0), det);
}

function faction(state: Dict, player: number): Dict {
  return dictOr(dictOr(state?.factions)[String(player)]);
}

/** SMDetachmentsA.turn_stamp (:195): "<round>:<active>". */
export function turnStamp(state: Dict): string {
  return `${battleRound(state)}:${activePlayer(state)}`;
}

/** SMDetachmentsA.phase_stamp (:198): "<round>:<active>:<phase>". */
export function phaseStamp(state: Dict): string {
  return `${battleRound(state)}:${activePlayer(state)}:${currentPhase(state)}`;
}

/** SMDetachmentsA._shot_rule_used (:208). */
function shotRuleUsed(state: Dict, shooter: string, sid: string): boolean {
  const f = dictOr(unit(state, headId(state, shooter)).flags)[F_SHOT_RULE_USED];
  return isDict(f) && gstr(f[sid] ?? '') === phaseStamp(state);
}

/** SMDetachmentsA._shot_rule_used_diffs (:212). */
function shotRuleUsedDiffs(state: Dict, shooter: string, sid: string): Change[] {
  const head = headId(state, shooter);
  const f = dictOr(unit(state, head).flags)[F_SHOT_RULE_USED];
  const d: Dict = isDict(f) ? { ...f } : {};
  d[sid] = phaseStamp(state);
  return [{ op: 'set', path: `units.${head}.flags.${F_SHOT_RULE_USED}`, value: d } as Change];
}

/** SMDetachmentsA.group_units (:221): the unit and its Attached-unit components (the caller's dict stands for its unit). */
export function groupUnits(state: Dict, u: Dict): Dict[] {
  const uid = gstr(u?.id ?? '');
  if (uid === '') return [u];
  const out: Dict[] = [];
  for (const gid of attachedGroupIds(state, uid)) {
    const gu = gid === uid ? u : unit(state, gid);
    if (Object.keys(gu).length > 0) out.push(gu);
  }
  if (out.length === 0) out.push(u);
  return out;
}

export function groupKw(state: Dict, u: Dict, kw: string): boolean {
  for (const gu of groupUnits(state, u)) if (hasKeyword(gu, kw)) return true;
  return false;
}

/** SMDetachmentsA.group_flag (:240): the first component's value of `flag` (null = none). */
export function groupFlag(state: Dict, u: Dict, flag: string): unknown {
  for (const gu of groupUnits(state, u)) {
    const f = dictOr(gu.flags)[flag];
    if (f !== null && f !== undefined) return f;
  }
  return null;
}

/** Godot str() of a flag value (null -> "<null>"). */
function flagStr(v: unknown): string {
  return v === null || v === undefined ? '<null>' : gstr(v);
}

export function groupDoctrine(state: Dict, u: Dict, doctrine: string): boolean {
  for (const gu of groupUnits(state, u)) if (doctrineActive(state, gu, doctrine)) return true;
  return false;
}

/** SMDetachmentsA.group_disembarked_this_turn (:257). */
export function groupDisembarkedThisTurn(state: Dict, u: Dict): boolean {
  for (const gu of groupUnits(state, u)) {
    if (gbool(dictOr(gu.flags).disembarked_this_turn ?? false) || gbool(gu.disembarked_this_phase ?? false)) return true;
  }
  return false;
}

function visDeps(env: HookEnv): VisibilityDeps {
  return { memo: createTargetingMemo(), env };
}

/** SMDetachmentsA.unit_is_hidden (:265): every alive, placed model is hidden (TerrainManager.is_model_hidden). */
export function unitIsHidden(env: HookEnv, u: Dict): boolean {
  if (!isDict(u) || Object.keys(u).length === 0) return false;
  const deps = visDeps(env);
  let any = false;
  for (const gu of groupUnits(env.state, u)) {
    for (const m of gu.models ?? []) {
      if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      any = true;
      if (!isModelHidden(m, gu, env.state, deps)) return false;
    }
  }
  return any;
}

/** SMDetachmentsA._visible (:279): RulesEngine._has_los_to_target_unit between the heads. */
function visible(env: HookEnv, fromId: string, toId: string): boolean {
  return hasLosToTargetUnit(headId(env.state, fromId), headId(env.state, toId), env.state, visDeps(env));
}

// ===========================================================================
// Enhancements — ownership (:285-339)
// ===========================================================================

/** SMDetachmentsA.enh_key (:289). */
export function enhKey(name: string): string {
  let k = name.replaceAll('\u00a0', ' ').replaceAll('\u2019', "'").replaceAll('\u2018', "'").trim().toLowerCase();
  for (const suffix of [' (one per army)', ' (upgrade)']) if (k.endsWith(suffix)) k = k.slice(0, k.length - suffix.length).trim();
  return k;
}

export function displayName(key: string): string {
  return own(ENHANCEMENTS, key) ? ENHANCEMENTS[key].name : key;
}

export function isSmAEnhancement(name: string): boolean {
  return own(ENHANCEMENTS, enhKey(name));
}

export function unitEnhancements(u: Dict): string[] {
  const out: string[] = [];
  for (const e of dictOr(u?.meta).enhancements ?? []) {
    const n = typeof e === 'string' ? e : isDict(e) ? gstr(e.name ?? '') : '';
    if (n !== '') out.push(enhKey(n));
  }
  return out;
}

function ownerHasDet(state: Dict, u: Dict, key: string): boolean {
  const owner = gint(u.owner, 0);
  for (const d of ENHANCEMENTS[key].dets) if (hasDet(state, owner, d)) return true;
  return false;
}

/** SMDetachmentsA.has_enh (:318): THIS unit carries the enhancement and its detachment is active. */
export function hasEnh(state: Dict, u: Dict, key: string): boolean {
  return isDict(u) && Object.keys(u).length > 0 && unitEnhancements(u).includes(key) && ownerHasDet(state, u, key);
}

/** SMDetachmentsA.group_bearer (:322): the component bearing `key` ({} = none). */
export function groupBearer(state: Dict, u: Dict, key: string): Dict {
  if (!isDict(u) || Object.keys(u).length === 0) return {};
  for (const gu of groupUnits(state, u)) if (hasEnh(state, gu, key)) return gu;
  return {};
}

const isEmpty = (d: Dict): boolean => Object.keys(d).length === 0;

export function bearers(state: Dict, player: number, key: string): Dict[] {
  const out: Dict[] = [];
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) === player && hasEnh(state, u, key)) out.push(u);
  }
  return out;
}

// ===========================================================================
// List build (:347-403): src/data/army/listbuild/sm-detachments-a.ts
// ===========================================================================

/** SMDetachmentsA.apply_list_build (:347): in place on the army unit; idempotent. */
export function applyListBuild(env: HookEnv | null, unitId: string, u: Dict, detachmentNames: string[] = []): string[] {
  const lines = listBuildA(unitId, u, detachmentNames);
  for (const l of lines) log(env, l);
  return lines;
}

// ===========================================================================
// Attack modifiers (:409-465; RulesEngine.ork11e_ab_mods aggregator)
// ===========================================================================

function src(m: Dict, name: string, kind: string, effect: string, note = ''): void {
  if (!own(m, 'sources')) m.sources = [];
  (m.sources as Dict[]).push({ name, kind, effect, note });
}

function woundRerollUp(m: Dict, want: string): void {
  const rank: { [k: string]: number } = { '': 0, ones: 1, ones_twos: 2, failed: 3 };
  if ((rank[want] ?? 0) > (rank[gstr(m.wound_reroll ?? '')] ?? 0)) m.wound_reroll = want;
}

/** SMDetachmentsA._weapon_has_heavy (:417). */
function weaponHasHeavy(wp: Dict): boolean {
  for (const kw of wp.keywords ?? []) if (gstr(kw).toUpperCase() === 'HEAVY') return true;
  for (const a of wp.abilities ?? []) {
    if (isDict(a) && gstr(a.id ?? '').toLowerCase() === 'heavy') return true;
    if (typeof a === 'string' && a.toLowerCase() === 'heavy') return true;
  }
  return gstr(wp.special_rules ?? '').toLowerCase().includes('heavy');
}

/** SMDetachmentsA.merge_attack_mods (:424): writes into `m` in place. */
export function mergeAttackMods(env: HookEnv, m: Dict, actor: Dict, target: Dict, weaponProfile: Dict, isMelee: boolean, board: Dict = {}): void {
  const state = env.state;
  if (!isDict(actor) || isEmpty(actor)) return;
  const owner = gint(actor.owner, 0);
  if (owner <= 0 || !isSmArmy(state, owner)) return;
  // Laurels of Triumph: the bearer's melee attacks +1 S and AP (+2 with the assault doctrine).
  if (isMelee && hasEnh(state, actor, LAURELS)) {
    const n = groupDoctrine(state, actor, 'assault') ? 2 : 1;
    m.strength = gint(m.strength, 0) + n;
    m.ap = gint(m.ap, 0) + n;
    src(m, 'Laurels of Triumph', 'other', 'strength_ap', `+${n} S and AP${n === 2 ? ' (assault doctrine)' : ''}`);
  }
  // Ancient Exhortation: this unit's melee attacks +1 A until the end of the phase.
  if (isMelee && flagStr(groupFlag(state, actor, F_EXHORTATION)) === phaseStamp(state)) {
    m.attacks = gint(m.attacks, 0) + 1;
    src(m, 'Ancient Exhortation (Standard of the Emperor Ascendant)', 'other', 'attacks', '+1 A (melee)');
  }
  // Gunnery Honours: this unit's ranged attacks have [HEAVY] (+1 to hit while it qualifies).
  if (!isMelee && !isEmpty(groupBearer(state, actor, GUNNERY)) && !weaponHasHeavy(weaponProfile)) {
    const b = isDict(board) && !isEmpty(board) ? board : state;
    if (heavyApplies11e(actor, b, { isUnitUnengaged })) {
      m.hit_plus = true;
      src(m, 'Gunnery Honours', 'hit', 'plus_one', '[HEAVY] — unengaged, no model moved more than 3"');
    }
  }
  if (!isDict(target) || isEmpty(target)) return;
  // Combined Deployment: AA units that disembarked this turn vs an assailed unit: [SUSTAINED HITS 1].
  if (flagStr(groupFlag(state, target, F_ASSAILED)) === turnStamp(state) && groupKw(state, actor, 'ADEPTUS ASTARTES') && groupDisembarkedThisTurn(state, actor)) {
    m.sustained = Math.max(gint(m.sustained, 0), 1);
    src(m, 'Combined Deployment (Gauntlet Task Force)', 'other', 'sustained_hits_1', 'disembarked this turn vs an assailed unit');
  }
  // Vanguard Ambushers: re-roll wound rolls of 1 until the end of the turn.
  if (flagStr(groupFlag(state, actor, F_AMBUSH)) === turnStamp(state)) {
    woundRerollUp(m, 'ones');
    src(m, 'Vanguard Ambushers (Phobos Shock Force)', 'wound', 'reroll_ones', 'hidden at the end of the Movement phase');
  }
  // Venator Omni-auspex: attacks vs a hidden unit re-roll wound rolls of 1 (1-2 with the assault doctrine).
  if (!isEmpty(groupBearer(state, actor, VENATOR)) && unitIsHidden(env, target)) {
    const assault = groupDoctrine(state, actor, 'assault');
    woundRerollUp(m, assault ? 'ones_twos' : 'ones');
    src(m, 'Venator Omni-auspex', 'wound', assault ? 'reroll_ones_twos' : 'reroll_ones', `target is hidden${assault ? ' (assault doctrine: 1-2)' : ''}`);
  }
}

// ===========================================================================
// Single-die re-rolls: Ironstorm Auto-targeters, Martial Paragon (:467-503)
// ===========================================================================

function rrKey(state: Dict, head: string, kind: string, source: string): string {
  return `${head}|${phaseStamp(state)}|${kind}|${source}`;
}

/** SMDetachmentsA.reroll_one_source (:473): the rule that re-rolls one `kind` roll and is unspent this phase ("" = none). */
export function rerollOneSource(env: HookEnv, actor: Dict, kind: string, isMelee: boolean): string {
  const state = env.state;
  if (!isDict(actor) || isEmpty(actor)) return '';
  const owner = gint(actor.owner, 0);
  if (owner <= 0 || !isSmArmy(state, owner)) return '';
  const head = headId(state, gstr(actor.id ?? ''));
  if (!isMelee && hasDet(state, owner, IRONSTORM) && hasKeyword(actor, 'ADEPTUS ASTARTES') && hasKeyword(actor, 'VEHICLE') && !hasKeyword(actor, 'WALKER')) {
    if (!ledgerHas(state, 'reroll_one_used', rrKey(state, head, kind, 'ironstorm'))) return 'Ironstorm Auto-targeters';
  }
  if (!isEmpty(groupBearer(state, actor, PARAGON))) {
    if (!ledgerHas(state, 'reroll_one_used', rrKey(state, head, kind, 'paragon'))) return 'Martial Paragon';
  }
  return '';
}

/** SMDetachmentsA.reroll_one_consume (:494): the ledger write as diffs. */
export function rerollOneConsume(env: HookEnv, actor: Dict, kind: string, source: string): Change[] {
  const head = headId(env.state, gstr(actor?.id ?? ''));
  const d = ledgerSetDiffs(env.state, 'reroll_one_used', rrKey(env.state, head, kind, source.startsWith('Ironstorm') ? 'ironstorm' : 'paragon'));
  log(env, `${source} — ${head} re-rolls one ${kind} roll (once this phase)`);
  return d;
}

// ===========================================================================
// Movement / charge / scouts / detection / snap shooting (:505-557)
// ===========================================================================

/** Lightning-fast Strike: friendly AA MOUNTED / SPEEDER units have +2" M. */
export function moveBonusInches(state: Dict, u: Dict): number {
  if (!isDict(u) || isEmpty(u) || !unitHasDet(state, u, STORMLANCE)) return 0.0;
  if (!groupKw(state, u, 'ADEPTUS ASTARTES')) return 0.0;
  if (groupKw(state, u, 'MOUNTED') || groupKw(state, u, 'SPEEDER')) return LIGHTNING_MOVE_IN;
  return 0.0;
}

/** Wrath of the Chapter (TACTICUS units), Supercharged Engines (the bearer unit): free advance re-roll. */
export function freeAdvanceRerollSource(state: Dict, u: Dict): string {
  if (!isDict(u) || isEmpty(u)) return '';
  if (unitHasDet(state, u, TACTICUS) && groupKw(state, u, 'TACTICUS')) return 'Wrath of the Chapter';
  if (!isEmpty(groupBearer(state, u, SUPERCHARGED))) return 'Supercharged Engines';
  return '';
}

/** Linebreaker Onslaught: disembarked this turn -> re-roll charge rolls. */
export function chargeRerollSource(state: Dict, u: Dict): string {
  if (!isDict(u) || isEmpty(u) || isEmpty(groupBearer(state, u, LINEBREAKER))) return '';
  return groupDisembarkedThisTurn(state, u) ? 'Linebreaker Onslaught' : '';
}

/** Seal of Shrouding / Linebreaker Onslaught (disembarked): no snap shooting at this unit ("" = allowed). */
export function snapBlockReason(state: Dict, target: Dict): string {
  if (!isDict(target) || isEmpty(target)) return '';
  if (!isEmpty(groupBearer(state, target, SEAL))) return 'Seal of Shrouding';
  if (!isEmpty(groupBearer(state, target, LINEBREAKER)) && groupDisembarkedThisTurn(state, target)) return 'Linebreaker Onslaught (disembarked this turn)';
  return '';
}

/** Spearpoint War Leader: Scouts 6" (0 = no rule; not while embarked). */
export function scoutsDistance(state: Dict, u: Dict): number {
  if (!isDict(u) || isEmpty(u) || isEmpty(groupBearer(state, u, SPEARPOINT))) return 0.0;
  if (u.embarked_in !== null && u.embarked_in !== undefined && gstr(u.embarked_in) !== '') return 0.0;
  return SPEARPOINT_SCOUTS_IN;
}

/** Auspex Triangulation Shrines: a spotted unit has +3" detection range. */
export function detectionRangeBonus(state: Dict, u: Dict): number {
  if (!isDict(u) || isEmpty(u)) return 0.0;
  return flagStr(groupFlag(state, u, F_SPOTTED)) === turnStamp(state) ? AUSPEX_DETECTION_IN : 0.0;
}

// ===========================================================================
// Phase lifecycle hooks (:563-662)
// ===========================================================================

/**
 * SMDetachmentsA.refresh_adept_of_the_codex (:571), in place on `work`: the
 * tactical doctrine in addition for every component of an Adept of the
 * Codex bearer's unit. Like Godot, it gives every unit a flags dict.
 */
export function refreshAdeptOfTheCodexInPlace(env: HookEnv | null, work: Dict): void {
  const all = units(work);
  const covered: { [id: string]: boolean } = {};
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (!hasEnh(work, u, ADEPT) || !isAlive(u)) continue;
    for (const gid of attachedGroupIds(work, uid)) covered[gid] = true;
  }
  for (const uid of Object.keys(all)) {
    const u = all[uid];
    if (!isDict(u.flags)) u.flags = {};
    const flags: Dict = u.flags;
    const extra: unknown[] = Array.isArray(flags[F_DOCTRINE_EXTRA]) ? [...flags[F_DOCTRINE_EXTRA]] : [];
    if (covered[uid]) {
      if (!extra.includes('tactical')) {
        extra.push('tactical');
        flags[F_DOCTRINE_EXTRA] = extra;
      }
      if (!gbool(flags[F_ADEPT] ?? false)) {
        flags[F_ADEPT] = true;
        log(env, `Adept of the Codex: the tactical doctrine is active for ${uid} in addition to any other`);
      }
    } else if (gbool(flags[F_ADEPT] ?? false)) {
      delete flags[F_ADEPT];
      if (!gbool(flags.sw11e_ab_guile ?? false)) {
        const i = extra.indexOf('tactical');
        if (i >= 0) extra.splice(i, 1);
        if (extra.length === 0) delete flags[F_DOCTRINE_EXTRA];
        else flags[F_DOCTRINE_EXTRA] = extra;
      }
      log(env, `Adept of the Codex no longer covers ${uid}`);
    }
  }
}

/** SMDetachmentsA.on_phase_transition (:565) -> refresh_adept_of_the_codex, as diffs. */
export function onPhaseTransition(env: HookEnv, _from: number, _to: number): Change[] {
  return refreshAdeptOfTheCodexDiffs(env);
}

export function refreshAdeptOfTheCodexDiffs(env: HookEnv): Change[] {
  return inPlaceDiffsOn(env.state, adeptOfTheCodexTouch(env.state), (work) => refreshAdeptOfTheCodexInPlace(env, work));
}

/**
 * The units refresh_adept_of_the_codex can write: every unit without a flags dictionary (it
 * gets {}), the units an alive Adept of the Codex bearer covers and the units still marked.
 */
export function adeptOfTheCodexTouch(state: Dict): Set<string> {
  const ids = flagHolders(state, [F_ADEPT], true);
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (!hasEnh(state, u, ADEPT) || !isAlive(u)) continue;
    for (const gid of attachedGroupIds(state, uid)) ids.add(gid);
  }
  return ids;
}

/** SMDetachmentsA.on_command_phase_end (:604): Redoubtable Machine Spirit heals 1 wound (diffs; Godot applied them). */
export function onCommandPhaseEnd(env: HookEnv, player: number): Change[] {
  const state = env.state;
  const diffs: Change[] = [];
  for (const b of bearers(state, player, REDOUBTABLE)) {
    if (!isOnBattlefield(b)) continue;
    const bid = gstr(b.id ?? '');
    if (gstr(dictOr(b.flags)[F_REDOUBTABLE_PHASE] ?? '') === phaseStamp(state)) continue;
    const models: Dict[] = b.models ?? [];
    for (let idx = 0; idx < models.length; idx++) {
      const mm = models[idx];
      if (!gbool(mm.alive ?? true)) continue;
      const cw = gint(own(mm, 'current_wounds') ? mm.current_wounds : (mm.wounds ?? 1), 1);
      if (cw < gint(mm.wounds ?? 1, 1)) {
        diffs.push({ op: 'set', path: `units.${bid}.models.${idx}.current_wounds`, value: cw + 1 } as Change, { op: 'set', path: `units.${bid}.flags.${F_REDOUBTABLE_PHASE}`, value: phaseStamp(state) } as Change);
        const line = `Redoubtable Machine Spirit: ${unitName(state, bid)} heals 1 wound (${cw} -> ${cw + 1} W)`;
        log(env, line);
        gameLine(env, player, line);
        break;
      }
    }
  }
  return diffs;
}

/** SMDetachmentsA.on_movement_phase_end (:636): Vanguard Ambushers (diffs; Godot applied them). */
export function onMovementPhaseEnd(env: HookEnv, player: number): Change[] {
  const state = env.state;
  const diffs: Change[] = [];
  if (!hasDet(state, player, SHOCK)) return diffs;
  const names: string[] = [];
  for (const head of friendlyHeads(state, player)) {
    const u = unit(state, head);
    if (!groupKw(state, u, 'PHOBOS') || !unitIsHidden(env, u)) continue;
    diffs.push(...setFlagDiffs(attachedGroupIds(state, head), F_AMBUSH, turnStamp(state)));
    names.push(groupLabel(state, head));
  }
  if (diffs.length > 0) {
    const line = `Vanguard Ambushers (Phobos Shock Force): ${names.join(', ')} hidden — re-roll wound rolls of 1 until the end of the turn`;
    log(env, line);
    gameLine(env, player, line);
  } else log(env, `Vanguard Ambushers: no hidden PHOBOS unit at the end of P${player}'s Movement phase`);
  return diffs;
}

// ===========================================================================
// Rule cards in stratagem windows (:664-1095)
// ===========================================================================

export function isRuleOfferId(sid: string): boolean {
  return sid.startsWith(RULE_PREFIX);
}

function offer(sid: string, name: string, typeText: string, effect: string, targets: Dict[]): Dict {
  return { stratagem_id: sid, name, cp_cost: 0, sm11e_rule: true, rule: true, type: typeText, effect_text: effect, targets };
}

/** SMDetachmentsA.window_offers (:667). */
export function windowOffers(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  const out: Dict[] = [];
  if (player <= 0 || !isSmArmy(env.state, player)) return out;
  switch (windowId) {
    case 'unit_selected_to_fight':
      out.push(...exhortationOffers(env, player, ctx));
      break;
    case 'unit_has_shot':
      out.push(...combinedOffers(env, player, ctx));
      out.push(...shadowOffers(env, player, ctx));
      out.push(...executeOffers(env, player, ctx));
      break;
    case 'phase_start': {
      const ph = gstr(dictOr(ctx).phase ?? '');
      if (ph === 'shooting') out.push(...auspexOffers(env, player));
      else if (ph === 'movement') out.push(...damoclesOffers(env, player));
      break;
    }
  }
  return out;
}

/**
 * SMDetachmentsA.phase_start_entries (:689): queue a phase_start window for
 * the active player when it has an offer, unless an entry for that player
 * is already in `existing` (Godot: BasePhase._ev_deferred). The hook call
 * site passes only the phase; `existing` then defaults to the entries already
 * queued in phase_state.base._ev_deferred. Networking (NetworkManager) does
 * not exist in the engine.
 */
export function phaseStartEntries(env: HookEnv, phase: number, existing?: unknown[]): Dict[] {
  const out: Dict[] = [];
  let phaseName = '';
  if (phase === PH.SHOOTING) phaseName = 'shooting';
  else if (phase === PH.MOVEMENT) phaseName = 'movement';
  else return out;
  const p = activePlayer(env.state);
  const ex = existing ?? (Array.isArray(env.state?.phase_state?.base?._ev_deferred) ? env.state.phase_state.base._ev_deferred : []);
  for (const e of ex) if (gint(dictOr(e).player, 0) === p && gstr(dictOr(e).window_id ?? '') === 'phase_start') return out;
  if (windowOffers(env, p, 'phase_start', { phase: phaseName, window_id: 'phase_start' }).length > 0) out.push({ player: p, window_id: 'phase_start', ctx: { phase: phaseName } });
  return out;
}

// --- Ancient Exhortation (:718-745) ---

function exhortationOffers(env: HookEnv, player: number, ctx: Dict): Dict[] {
  const state = env.state;
  if (currentPhase(state) !== PH.FIGHT || gbool(faction(state, player)[FK_EXHORTATION_USED] ?? false)) return [];
  const uid = gstr(dictOr(ctx).unit_id ?? '');
  const u = unit(state, uid);
  if (isEmpty(u) || gint(u.owner, 0) !== player) return [];
  if (isEmpty(groupBearer(state, u, STANDARD))) return [];
  const head = headId(state, uid);
  return [
    offer(RULE_EXHORTATION, 'ANCIENT EXHORTATION', 'Enhancement — Standard of the Emperor Ascendant (once per battle, free)', "When this unit is selected to fight, you can use this ability. If you do, this unit's melee attacks have +1 A until the end of the phase.", [groupTargetEntry(state, head)]),
  ];
}

function useExhortation(env: HookEnv, player: number, uid: string): Dict {
  const state = env.state;
  if (exhortationOffers(env, player, { unit_id: uid }).length === 0) return { success: false, error: 'Ancient Exhortation: the Standard of the Emperor Ascendant\'s unit, when selected to fight (once per battle)', diffs: [] };
  const head = headId(state, uid);
  const diffs: Change[] = setFlagDiffs(attachedGroupIds(state, head), F_EXHORTATION, phaseStamp(state));
  diffs.push({ op: 'set', path: `factions.${player}.${FK_EXHORTATION_USED}`, value: true } as Change);
  const line = `ANCIENT EXHORTATION — ${groupLabel(state, head)}: melee attacks +1 A until the end of the phase`;
  log(env, line);
  gameLine(env, player, line);
  return { success: true, diffs, stratagem_name: 'Ancient Exhortation', message: line };
}

// --- Combined Deployment (:749-785) ---

function combinedOffers(env: HookEnv, player: number, ctx: Dict): Dict[] {
  const state = env.state;
  if (!hasDet(state, player, GAUNTLET) || currentPhase(state) !== PH.SHOOTING || activePlayer(state) !== player) return [];
  const shooter = headId(state, gstr(dictOr(ctx).unit_id ?? ''));
  const su = unit(state, shooter);
  if (isEmpty(su) || gint(su.owner, 0) !== player || !groupKw(state, su, 'ADEPTUS ASTARTES') || !groupKw(state, su, 'TRANSPORT')) return [];
  if (shotRuleUsed(state, shooter, RULE_COMBINED)) return [];
  const opts: Dict[] = [];
  const seen: { [id: string]: boolean } = {};
  for (const hid of dictOr(ctx).hit_unit_ids ?? []) {
    const eh = headId(state, gstr(hid));
    const eu = unit(state, eh);
    if (seen[eh] || isEmpty(eu) || gint(eu.owner, 0) === player || !isAlive(eu)) continue;
    seen[eh] = true;
    opts.push({ id: eh, label: `${groupLabel(state, eh)}${flagStr(groupFlag(state, eu, F_ASSAILED)) === turnStamp(state) ? ' — already assailed' : ''}` });
  }
  if (opts.length === 0) return [];
  return [
    offer(
      RULE_COMBINED,
      'COMBINED DEPLOYMENT',
      'Detachment rule — Gauntlet Task Force (free)',
      'When a friendly ADEPTUS ASTARTES TRANSPORT unit has shot, you can select one enemy unit hit by those attacks. That enemy unit is assailed until the end of the turn: when an ADEPTUS ASTARTES unit that disembarked this turn targets it, those attacks have [SUSTAINED HITS 1].',
      [groupTargetEntry(state, shooter, { secondary: { kind: 'unit', prompt: 'COMBINED DEPLOYMENT: select one enemy unit hit by those attacks — it is assailed until the end of the turn', options: opts } })],
    ),
  ];
}

function useCombined(env: HookEnv, player: number, shooter: string, ctx: Dict): Dict {
  const state = env.state;
  const eid = gstr(dictOr(ctx).secondary_id ?? '');
  let ok = false;
  const hit = own(dictOr(ctx), 'hit_unit_ids') ? ctx.hit_unit_ids : [eid];
  for (const o of combinedOffers(env, player, { unit_id: shooter, hit_unit_ids: hit })) {
    for (const t of o.targets) for (const opt of dictOr(dictOr(t).secondary).options ?? []) ok = ok || gstr(opt.id) === eid;
  }
  if (!ok) return { success: false, error: "Combined Deployment: select an enemy unit hit by the TRANSPORT's attacks (your Shooting phase, Gauntlet Task Force)", diffs: [] };
  const diffs = setFlagDiffs(attachedGroupIds(state, eid), F_ASSAILED, turnStamp(state));
  const line = `COMBINED DEPLOYMENT — ${groupLabel(state, eid)} is assailed until the end of the turn (units that disembarked this turn get [SUSTAINED HITS 1] against it)`;
  log(env, line);
  gameLine(env, player, line);
  return { success: true, diffs, stratagem_name: 'Combined Deployment', message: line };
}

// --- Shadow Masters (:789-847) ---

function shadowOffers(env: HookEnv, player: number, ctx: Dict): Dict[] {
  const state = env.state;
  if (!hasDet(state, player, SHADOW) || currentPhase(state) !== PH.SHOOTING) return [];
  const shooter = headId(state, gstr(dictOr(ctx).unit_id ?? ''));
  const su = unit(state, shooter);
  if (isEmpty(su) || gint(su.owner, 0) !== player || !isOnBattlefield(su)) return [];
  if (!(groupKw(state, su, 'PHOBOS') || groupKw(state, su, 'SCOUT SQUAD'))) return [];
  if (shotRuleUsed(state, shooter, RULE_SHADOW)) return [];
  const variants: Dict[] = [{ id: 'hidden', label: 'Stay hidden: those attacks do not prevent it from being hidden' }];
  if (engagedEnemyIds(state, shooter).length === 0) variants.push({ id: 'move', label: 'Normal move of up to D6" (no charge this turn)' });
  return [
    offer(
      RULE_SHADOW,
      'SHADOW MASTERS',
      'Detachment rule — Phobos Shadow Force (free)',
      'When a friendly PHOBOS or SCOUT SQUAD unit has shot: those attacks do not prevent that unit from being hidden. Or: that unit can make a normal move of up to D6"; it is not eligible to declare a charge until the end of the turn.',
      [groupTargetEntry(state, shooter, { variants, require_variant: true, ai_variant: 'hidden' })],
    ),
  ];
}

/** Common.roll_dice(n, sides) with RulesEngine.make_rng() (ctx.stratagemRules.make_rng). */
function rollDice(env: HookEnv, count: number, sides = 6): number[] {
  const r = stratagemRules(env.ctx).make_rng();
  const rng = { rollD6: (n: number) => r.roll_d6(n) } as unknown as DiceRng;
  return rollDiceCodex(rng, count, sides);
}

function useShadow(env: HookEnv, player: number, shooter: string, ctx: Dict): Dict {
  const state = env.state;
  const offers = shadowOffers(env, player, { unit_id: shooter });
  if (offers.length === 0) return { success: false, error: 'Shadow Masters: a PHOBOS / SCOUT SQUAD unit that has just shot (Phobos Shadow Force)', diffs: [] };
  const v = gstr(dictOr(ctx).variant_id ?? 'hidden');
  const allowed = (offers[0].targets[0].variants as Dict[]).map((vv) => gstr(vv.id));
  if (!allowed.includes(v)) return { success: false, error: `Shadow Masters: '${v}' is not available (an engaged unit cannot make a normal move)`, diffs: [] };
  const head = headId(state, shooter);
  const group = attachedGroupIds(state, head);
  const label = groupLabel(state, head);
  if (v === 'hidden') {
    // The shot's 13.09 stamp is rolled back to "not shot this or the previous turn".
    const idx = battleRound(state) * 2 + (activePlayer(state) === 1 ? 0 : 1);
    const diffs: Change[] = [];
    for (const gid of group) {
      const f = dictOr(unit(state, gid).flags);
      if (own(f, 'last_shot_idx') && gint(f.last_shot_idx ?? -100, -100) >= idx - 1) diffs.push({ op: 'set', path: `units.${gid}.flags.last_shot_idx`, value: idx - 2 } as Change);
      if (own(f, 'shot_recently')) diffs.push({ op: 'remove', path: `units.${gid}.flags.shot_recently` } as Change);
    }
    const line = `SHADOW MASTERS — ${label}: those attacks do not prevent it from being hidden`;
    log(env, line);
    gameLine(env, player, line);
    return { success: true, diffs, stratagem_name: 'Shadow Masters', message: line };
  }
  const d6 = rollDice(env, 1)[0];
  const cdiffs = setFlagDiffs(group, 'cannot_charge', true);
  const mline = `SHADOW MASTERS — ${label} rolls D6 = ${d6}: a normal move of up to ${d6}" (not eligible to declare a charge this turn)`;
  log(env, mline);
  gameLine(env, player, mline);
  return {
    success: true,
    diffs: cdiffs,
    stratagem_name: 'Shadow Masters',
    message: mline,
    roll: d6,
    followup: { type: 'reactive_normal_move', unit_id: head, max_inches: d6, roll: d6, source: 'SHADOW MASTERS' },
  };
}

// --- Execute and Redeploy (:851-881) ---

function executeOffers(env: HookEnv, player: number, ctx: Dict): Dict[] {
  const state = env.state;
  if (currentPhase(state) !== PH.SHOOTING || activePlayer(state) !== player) return [];
  const shooter = headId(state, gstr(dictOr(ctx).unit_id ?? ''));
  const su = unit(state, shooter);
  if (isEmpty(su) || gint(su.owner, 0) !== player || !isOnBattlefield(su)) return [];
  const b = groupBearer(state, su, EXECUTE);
  if (isEmpty(b) || gstr(dictOr(b.flags)[F_EXECUTE_PHASE] ?? '') === phaseStamp(state)) return [];
  if (engagedEnemyIds(state, shooter).length > 0) return [];
  return [
    offer(
      RULE_EXECUTE,
      'EXECUTE AND REDEPLOY',
      'Enhancement — Phobos Shadow Force (free)',
      'In your Shooting phase, after this unit has shot, if this unit is unengaged, this unit can make a normal move of up to 6". If it does, this unit is not eligible to declare a charge until the end of the turn.',
      [groupTargetEntry(state, shooter)],
    ),
  ];
}

function useExecute(env: HookEnv, player: number, shooter: string): Dict {
  const state = env.state;
  if (executeOffers(env, player, { unit_id: shooter }).length === 0) return { success: false, error: "Execute and Redeploy: the bearer's unit, unengaged, after it has shot (once per phase)", diffs: [] };
  const head = headId(state, shooter);
  const b = groupBearer(state, unit(state, head), EXECUTE);
  const group = attachedGroupIds(state, head);
  const diffs = setFlagDiffs(group, 'cannot_charge', true);
  diffs.push({ op: 'set', path: `units.${gstr(own(b, 'id') ? b.id : head)}.flags.${F_EXECUTE_PHASE}`, value: phaseStamp(state) } as Change);
  const line = `EXECUTE AND REDEPLOY — ${groupLabel(state, head)} can make a normal move of up to 6" (not eligible to declare a charge this turn)`;
  log(env, line);
  gameLine(env, player, line);
  return { success: true, diffs, stratagem_name: 'Execute and Redeploy', message: line, followup: { type: 'reactive_normal_move', unit_id: head, max_inches: EXECUTE_MOVE_IN, source: 'EXECUTE AND REDEPLOY' } };
}

// --- Auspex Triangulation Shrines (:885-929) ---

/** GDScript "%.1f". */
const f1 = (v: number): string => v.toFixed(1);

function auspexOffers(env: HookEnv, player: number): Dict[] {
  const state = env.state;
  if (currentPhase(state) !== PH.SHOOTING || activePlayer(state) !== player) return [];
  const targets: Dict[] = [];
  for (const b of bearers(state, player, AUSPEX)) {
    const bid = gstr(b.id ?? '');
    if (!isOnBattlefield(b) || gstr(dictOr(b.flags)[F_AUSPEX_PHASE] ?? '') === phaseStamp(state)) continue;
    const opts: Dict[] = [];
    for (const eh of enemyHeads(state, player)) {
      const d = groupDistanceInches(state, bid, eh);
      if (d > AUSPEX_RANGE_IN + 0.001 || !visible(env, bid, eh)) continue;
      opts.push({ id: eh, label: `${groupLabel(state, eh)} (${f1(d)}")${unitIsHidden(env, unit(state, eh)) ? ' — hidden' : ''}` });
    }
    if (opts.length === 0) continue;
    targets.push(groupTargetEntry(state, headId(state, bid), { bearer_id: bid, secondary: { kind: 'unit', prompt: 'AUSPEX TRIANGULATION SHRINES: select one visible enemy unit within 12" — it is spotted (+3" detection range)', options: opts } }));
  }
  if (targets.length === 0) return [];
  return [
    offer(
      RULE_AUSPEX,
      'AUSPEX TRIANGULATION SHRINES',
      'Enhancement — Stormlance Task Force (free)',
      'At the start of your Shooting phase, select one visible enemy unit within 12" of this unit. That enemy unit is spotted: while a unit is spotted, that unit has +3" detection range.',
      targets,
    ),
  ];
}

function useAuspex(env: HookEnv, player: number, targetUnitId: string, ctx: Dict): Dict {
  const state = env.state;
  const eid = gstr(dictOr(ctx).secondary_id ?? '');
  let bid = '';
  for (const o of auspexOffers(env, player)) {
    for (const t of o.targets) {
      if (gstr(t.unit_id) !== headId(state, targetUnitId)) continue;
      for (const opt of dictOr(t.secondary).options ?? []) if (gstr(opt.id) === eid) bid = gstr(own(t, 'bearer_id') ? t.bearer_id : t.unit_id);
    }
  }
  if (bid === '') return { success: false, error: 'Auspex Triangulation Shrines: select a visible enemy unit within 12" (start of your Shooting phase)', diffs: [] };
  const diffs = setFlagDiffs(attachedGroupIds(state, eid), F_SPOTTED, turnStamp(state));
  diffs.push({ op: 'set', path: `units.${bid}.flags.${F_AUSPEX_PHASE}`, value: phaseStamp(state) } as Change);
  const line = `AUSPEX TRIANGULATION SHRINES — ${unitName(state, bid)} spots ${groupLabel(state, eid)}: +3" detection range until the end of the turn`;
  log(env, line);
  gameLine(env, player, line);
  return { success: true, diffs, stratagem_name: 'Auspex Triangulation Shrines', message: line };
}

// --- Damocles-class Uplink (:933-987) ---

function damoclesOffers(env: HookEnv, player: number): Dict[] {
  const state = env.state;
  if (currentPhase(state) !== PH.MOVEMENT || activePlayer(state) !== player) return [];
  const targets: Dict[] = [];
  for (const b of bearers(state, player, DAMOCLES)) {
    const bid = gstr(b.id ?? '');
    const tid = b.embarked_in !== null && b.embarked_in !== undefined ? gstr(b.embarked_in) : '';
    if (tid === '' || !isAlive(b) || gstr(dictOr(b.flags)[F_DAMOCLES_PHASE] ?? '') === phaseStamp(state)) continue;
    const tu = unit(state, tid);
    if (!isOnBattlefield(tu)) continue;
    for (const head of friendlyHeads(state, player)) {
      const hu = unit(state, head);
      if (!groupKw(state, hu, 'ADEPTUS ASTARTES') || !groupKw(state, hu, 'INFANTRY')) continue;
      const d = groupDistanceInches(state, head, tid);
      if (d > DAMOCLES_RANGE_IN + 0.001) continue;
      const variants = DOCTRINES.map((doc) => ({ id: doc, label: `${groupLabel(state, head)}: ${DOCTRINE_LABELS[doc]}` }));
      targets.push(groupTargetEntry(state, head, { bearer_id: bid, variants, require_variant: true, ai_variant: aiDoctrineFor(state, head), label: `${groupLabel(state, head)} (${f1(d)}" from ${unitName(state, tid)})` }));
    }
  }
  if (targets.length === 0) return [];
  return [
    offer(
      RULE_DAMOCLES,
      'DAMOCLES-CLASS UPLINK',
      'Enhancement — Gauntlet Task Force (free)',
      'In your Movement phase, if this unit is embarked within a TRANSPORT unit, you can select one friendly ADEPTUS ASTARTES INFANTRY unit within 6" of that TRANSPORT unit and select one combat doctrine. That combat doctrine is active for that INFANTRY unit.',
      targets,
    ),
  ];
}

function useDamocles(env: HookEnv, player: number, targetUnitId: string, ctx: Dict): Dict {
  const state = env.state;
  const head = headId(state, targetUnitId);
  let doc = gstr(dictOr(ctx).variant_id ?? '').toLowerCase();
  let bid = '';
  for (const o of damoclesOffers(env, player)) for (const t of o.targets) if (gstr(t.unit_id) === head) bid = gstr(t.bearer_id ?? '');
  if (bid === '') return { success: false, error: 'Damocles-class Uplink: an ADEPTUS ASTARTES INFANTRY unit within 6" of the Captain\'s TRANSPORT (your Movement phase, once)', diffs: [] };
  if (!(DOCTRINES as readonly string[]).includes(doc)) doc = aiDoctrineFor(state, head);
  const group = attachedGroupIds(state, head);
  const diffs = setFlagDiffs(group, F_DOCTRINE, doc);
  diffs.push(...setFlagDiffs(group, F_DOCTRINE_EXPIRES, player));
  diffs.push(...setFlagDiffs(group, F_DAMOCLES, doc));
  diffs.push({ op: 'set', path: `units.${bid}.flags.${F_DAMOCLES_PHASE}`, value: phaseStamp(state) } as Change);
  const line = `DAMOCLES-CLASS UPLINK (${unitName(state, bid)}): ${DOCTRINE_LABELS[doc]} active for ${groupLabel(state, head)} until the start of your next Command phase`;
  log(env, line);
  gameLine(env, player, line);
  return { success: true, diffs, stratagem_name: 'Damocles-class Uplink', message: line, doctrine: doc };
}

/** SMDetachmentsA.ai_doctrine_for (:991): tactical when engaged, assault within 12" of the enemy, else devastator. */
export function aiDoctrineFor(state: Dict, unitId: string): string {
  if (engagedEnemyIds(state, unitId).length > 0) return 'tactical';
  if (nearestEnemyInches(state, groupUnion(state, unitId)) <= 12.0) return 'assault';
  return 'devastator';
}

// --- dispatch (:1000-1025) ---

/** SMDetachmentsA.use_rule_offer (:1000). */
export function useRuleOffer(env: HookEnv, player: number, sid: string, targetUnitId: string, ctx: Dict): Dict {
  let res: Dict;
  switch (sid) {
    case RULE_EXHORTATION:
      res = useExhortation(env, player, targetUnitId);
      break;
    case RULE_COMBINED:
      res = useCombined(env, player, targetUnitId, ctx);
      break;
    case RULE_SHADOW:
      res = useShadow(env, player, targetUnitId, ctx);
      break;
    case RULE_EXECUTE:
      res = useExecute(env, player, targetUnitId);
      break;
    case RULE_AUSPEX:
      res = useAuspex(env, player, targetUnitId, ctx);
      break;
    case RULE_DAMOCLES:
      res = useDamocles(env, player, targetUnitId, ctx);
      break;
    default:
      res = { success: false, error: `unknown Codex: Space Marines rule offer ${sid}`, diffs: [] };
  }
  if (gbool(res.success ?? false) && (sid === RULE_COMBINED || sid === RULE_SHADOW)) {
    const used = shotRuleUsedDiffs(env.state, targetUnitId, sid);
    res.diffs = [...(res.diffs as Change[]), ...used];
  }
  if (gbool(res.success ?? false)) {
    res.rule_use = true;
    if (!own(res, 'reopen_window')) res.reopen_window = true;
  }
  return res;
}

/** SMDetachmentsA.ai_decide (:1039): synchronous; {} = decline. */
export function aiDecide(env: HookEnv, _player: number, _windowId: string, offers: Dict[], _ctx: Dict): Dict {
  const state = env.state;
  for (const o of offers) {
    const sid = gstr(o.stratagem_id ?? '');
    if (!isRuleOfferId(sid)) continue;
    const targets: Dict[] = o.targets ?? [];
    if (targets.length === 0) continue;
    const t = targets[0];
    switch (sid) {
      case RULE_EXHORTATION:
        if (engagedEnemyIds(state, gstr(t.unit_id)).length > 0) return { use: true, stratagem_id: sid, target_unit_id: gstr(t.unit_id), context: {}, name: 'ANCIENT EXHORTATION' };
        break;
      case RULE_COMBINED:
      case RULE_AUSPEX: {
        let best = '';
        let bestScore = -1.0;
        for (const opt of dictOr(t.secondary).options ?? []) {
          const eu = unit(state, gstr(opt.id));
          let score = Number(dictOr(eu.meta).points ?? 0);
          if (sid === RULE_AUSPEX && unitIsHidden(env, eu)) score += 10000.0;
          if (score > bestScore) {
            bestScore = score;
            best = gstr(opt.id);
          }
        }
        if (best !== '') return { use: true, stratagem_id: sid, target_unit_id: gstr(t.unit_id), context: { secondary_id: best }, name: gstr(o.name ?? sid) };
        break;
      }
      case RULE_SHADOW:
        if (couldBeHidden(env, gstr(t.unit_id))) return { use: true, stratagem_id: sid, target_unit_id: gstr(t.unit_id), context: { variant_id: 'hidden' }, name: 'SHADOW MASTERS' };
        break;
      case RULE_EXECUTE:
        if (moveReachesObjective(env, gstr(t.unit_id), EXECUTE_MOVE_IN)) return { use: true, stratagem_id: sid, target_unit_id: gstr(t.unit_id), context: {}, name: 'EXECUTE AND REDEPLOY' };
        break;
      case RULE_DAMOCLES:
        for (const tt of targets) {
          const d = gstr(tt.ai_variant ?? 'devastator');
          if (!doctrineActiveId(state, gstr(tt.unit_id), d)) return { use: true, stratagem_id: sid, target_unit_id: gstr(tt.unit_id), context: { variant_id: d }, name: 'DAMOCLES-CLASS UPLINK' };
        }
        break;
    }
  }
  return {};
}

/** SMDetachmentsA._could_be_hidden (:1072): hidden if its shot did not count. */
function couldBeHidden(env: HookEnv, unitId: string): boolean {
  const deps = visDeps(env);
  let any = false;
  for (const gid of attachedGroupIds(env.state, unitId)) {
    const gu: Dict = structuredClone(unit(env.state, gid));
    const f = dictOr(gu.flags);
    delete f.last_shot_idx;
    delete f.shot_recently;
    gu.flags = f;
    for (const m of gu.models ?? []) {
      if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      any = true;
      if (!isModelHidden(m, gu, env.state, deps)) return false;
    }
  }
  return any;
}

function samePositions(a: Dict, b: Dict): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) {
    if (!own(b, k)) return false;
    if (Number(a[k].x) !== Number(b[k].x) || Number(a[k].y) !== Number(b[k].y)) return false;
  }
  return true;
}

/** SMDetachmentsA._move_reaches_objective (:1088): the ReactiveMove11e solver. */
function moveReachesObjective(env: HookEnv, unitId: string, inches: number): boolean {
  if (groupInRangeOfAnyObjective(env.state, unitId)) return false;
  const origin = currentPositions(unitId, env.state);
  const menv = { ...env, eng: engagementDeps(visDeps(env)) };
  const sol = solveReactiveMove(menv, 'normal', unitId, origin, inches, {}, env.state);
  return Object.keys(sol).length > 0 && !samePositions(sol, origin);
}

// ===========================================================================
// Registration
// ===========================================================================

/** Register the SMDetachmentsA hook implementations. */
export function registerSmDetachmentsA(codex: CodexHooks): CodexHooks {
  const S = 'SMDetachmentsA';
  codex.register(
    'apply_list_build',
    (env, unitId, u) => {
      // ArmyListManager._apply_sw11e_enhancements passes names_from_army(army_data): the owner's detachments.
      applyListBuild(env, unitId, u, playerDetachments(gint(u?.owner, 0), dictOr(env.state?.factions)));
      return [];
    },
    `${S}.apply_list_build`,
  );
  codex.register('merge_attack_mods', (env, m, a, t, wp, melee, board) => void mergeAttackMods(env, m, a, t, wp, melee, board ?? {}), `${S}.merge_attack_mods`);
  codex.register('reroll_one_source', (env, a, kind, melee) => rerollOneSource(env, a, kind, melee), `${S}.reroll_one_source`);
  codex.register('reroll_one_consume', (env, a, kind, source) => rerollOneConsume(env, a, kind, source), `${S}.reroll_one_consume`);
  codex.register('move_bonus_inches', (env, u) => moveBonusInches(env.state, u), `${S}.move_bonus_inches`);
  codex.register('free_advance_reroll_source', (env, u) => freeAdvanceRerollSource(env.state, u), `${S}.free_advance_reroll_source`);
  codex.register('charge_reroll_source', (env, u) => chargeRerollSource(env.state, u), `${S}.charge_reroll_source`);
  codex.register('snap_block_reason', (env, t) => snapBlockReason(env.state, t), `${S}.snap_block_reason`);
  codex.register('scouts_distance', (env, u) => scoutsDistance(env.state, u), `${S}.scouts_distance`);
  // Cached per (tracked state, epoch, unit): asked for every (model, observer) pair of the hidden test (perf).
  codex.register('detection_range_bonus', (env, u) => unitNumberMemo(env.state, 'smda:detection', u, () => detectionRangeBonus(env.state, u)), `${S}.detection_range_bonus`);
  codex.register('on_phase_transition', forFaction(ADEPTUS_ASTARTES, (env, from: number, to: number) => onPhaseTransition(env, from, to)), `${S}.on_phase_transition`);
  codex.register('on_command_phase_end', (env, player) => onCommandPhaseEnd(env, player), `${S}.on_command_phase_end`);
  codex.register('on_movement_phase_end', (env, player) => onMovementPhaseEnd(env, player), `${S}.on_movement_phase_end`);
  codex.register('window_offers', (env, player, windowId, ctx) => windowOffers(env, player, windowId, ctx), `${S}.window_offers`);
  codex.register('phase_start_entries', (env, phase, existing) => phaseStartEntries(env, phase, (existing ?? []) as never), `${S}.phase_start_entries`);
  // StratagemManager.gd:1347: every remaining sm11e_rule_ id comes here (Narthecis is SMDetachmentsB's, called first).
  codex.register('use_rule_offer', (env, player, sid, target, ctx) => (sid.startsWith(RULE_PREFIX) ? selfApplied(useRuleOffer(env, player, sid, target, ctx)) : undefined), `${S}.use_rule_offer`);
  return codex;
}
