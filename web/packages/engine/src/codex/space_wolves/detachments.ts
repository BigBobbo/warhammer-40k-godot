// Codex: Space Marines (11e) Space Wolves detachment rules + enhancements
// (checklist 3.7, session Z3b): ports of
//   40k/scripts/codex/space_wolves/SWDetachments11e.gd (437 lines) and the
//   runtime half of SWEnhancements11e.gd (433 lines; the list-build half is
//   data/army/listbuild/sw-enhancements.ts, the army checks
//   data/army/listbuild/sw-validation.ts).
//
//  CHAMPIONS OF FENRIS — The Great Wolf Watches (Countercharge: HEROIC
//    INTERVENTION on an ADEPTUS ASTARTES CHARACTER unit -1CP, once per round per unit).
//  SAGA OF THE BEASTSLAYER — Legendary Slayers ([LETHAL HITS] vs CHARACTER/MONSTER/VEHICLE).
//  SAGA OF THE GREAT WOLF — Master of Wolves (Encircling Jaws / Hunter's Eye /
//    Ferocious Strike) + Logan Grimnar's Howling Onslaught; no other Chapter.
//  Enhancements: Preyslayer, A Giant Amongst Giants, Hunter's Guile,
//    Wolf-Touched, Howlmaw, Grimnar's Mark, Chariots of the Storm, Skjald's Foretelling.
//
// Godot read GameState through SWCommon.state(); here every query reads
// env.state. The functions that wrote GameState in place (record_cp_discount,
// record_stratagem_override, on_command_phase_start, _use_howlmaw) return the
// diffs; the call sites apply them (stratagems/use.ts, CommandPhase entry's
// concatApplied, codexResult's mid_action apply). GameConstants.edition is 11
// in the JS engine, so the enabled() guards are gone. Godot's debug prints are
// logger calls; ToastManager lines (UI) are the same logger
// line; Common.game_log is core gameLog (the logger line as before + a game_log event).

import { gameLog } from '../../core/game-log.ts';
import type { Change } from '../../core/diff.ts';
import { enhKey, enhancementNames } from '../../data/army/godot.ts';
import { godotDefectOn } from '../../engine/defects.ts';
import { ENHANCEMENTS } from '../../data/army/listbuild/sw-enhancements.ts';
import { swDetachmentsValidate } from '../../data/army/listbuild/sw-validation.ts';
import type { HookEnv } from '../hooks.ts';
import {
  PH,
  activePlayer,
  attachedGroupIds,
  battleRound,
  currentPhase,
  gint,
  gstr,
  groupLabel,
  hasKeyword,
  headId,
  isBattleShocked,
  isMonsterOrVehicle,
  unit,
  unitDistanceInches,
  unitName,
  units,
} from '../common.ts';
import type { Dict } from '../common.ts';
import { friendlyHeads, isOnBattlefield, isSwArmy } from '../astartes/common.ts';
import { armyDoctrine, detachmentKeys, groupDoctrineActive, otherChapterKeyword } from '../astartes/doctrines.ts';
import { arrOr, commandPhaseQueries, dictOr, gdFormat, isDict, withScratch } from '../custodes/common.ts';
import { forcedBattleShock } from '../custodes/enhancements.ts';

// ---------------------------------------------------------------------------
// Constants (SWDetachments11e.gd:35-53, SWEnhancements11e.gd:39-79)
// ---------------------------------------------------------------------------

export const CHAMPIONS = 'champions of fenris';
export const BEASTSLAYER = 'saga of the beastslayer';
export const GREAT_WOLF = 'saga of the great wolf';

export const RULE_NAMES: { readonly [k: string]: string } = {
  [CHAMPIONS]: 'The Great Wolf Watches',
  [BEASTSLAYER]: 'Legendary Slayers',
  [GREAT_WOLF]: 'Master of Wolves',
};

export const SLAYER_KEYWORDS: readonly string[] = ['BLOOD CLAWS', 'THUNDERWOLF CAVALRY', 'WULFEN'];
export const SLAYER_TARGET_KEYWORDS: readonly string[] = ['CHARACTER', 'MONSTER', 'VEHICLE'];
export const FEROCIOUS_STRIKE_RANGE_IN = 9.0;

export const F_COUNTERCHARGE_ROUND = 'sw11e_countercharge_round';
export const FK_HOWLING_USED = 'sw11e_howling_onslaught_used';
export const FK_HOWLING_ROUND = 'sw11e_howling_onslaught_round';

export const PREYSLAYER = 'preyslayer';
export const GIANT = 'a giant amongst giants';
export const HUNTERS_GUILE = "hunter's guile";
export const WOLF_TOUCHED = 'wolf-touched';
export const HOWLMAW = 'howlmaw';
export const GRIMNARS_MARK = "grimnar's mark";
export const CHARIOTS = 'chariots of the storm';
export const SKJALD = "skjald's foretelling";

export const GIANT_MELEE_S = 1;
export const WOLF_TOUCHED_MOVE_IN = 2.0;
export const HOWLMAW_RANGE_IN = 6.0;

export const RULE_PREFIX = 'sw11e_rule_';
export const RULE_HOWLMAW = 'sw11e_rule_enh_howlmaw';
export const F_HOWLMAW_TURN = 'sw11e_howlmaw_turn';
export const F_GRIMNARS_MARK_ROUND = 'sw11e_grimnars_mark_round';

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const gdIntArr = (a: readonly unknown[]): string => `[${a.map((x) => gint(x)).join(', ')}]`;

function logDet(env: HookEnv | null | undefined, msg: string): void {
  env?.ctx.logger.info(`[SWDetachments11e] ${msg}`);
}
function logEnh(env: HookEnv | null | undefined, msg: string): void {
  env?.ctx.logger.info(`[SWEnhancements11e] ${msg}`);
}

// ---------------------------------------------------------------------------
// Basics (SWDetachments11e.gd:59-123)
// ---------------------------------------------------------------------------

/** detachments_of (:65). */
export const detachmentsOf = (state: Dict, player: number): string[] => detachmentKeys(state, player);
/** has_det (:70). */
export const hasDet = (state: Dict, player: number, det: string): boolean => detachmentsOf(state, player).includes(det);

/** unit_has_det (:73). */
export function unitHasDet(state: Dict, u: Dict, det: string): boolean {
  if (!isDict(u) || Object.keys(u).length === 0) return false;
  const owner = gint(u.owner, 0);
  return hasDet(state, owner, det) && isSwArmy(state, owner);
}

/** faction (:87). */
function faction(state: Dict, player: number): Dict {
  return dictOr(dictOr(state?.factions)[String(player)]);
}

/** group_units (:93): the unit and its Attached-unit components; the caller's own dict stands for its unit. */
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

/** group_kw (:106). */
export function groupKw(state: Dict, u: Dict, kw: string): boolean {
  return groupUnits(state, u).some((gu) => hasKeyword(gu, kw));
}

/** group_is_mv (:112). */
export const groupIsMv = (state: Dict, u: Dict): boolean => groupKw(state, u, 'MONSTER') || groupKw(state, u, 'VEHICLE');

/** _group_distance (:116): edge-to-edge between two (Attached) units, inches. */
export function groupDistance(state: Dict, a: Dict, b: Dict): number {
  const am: Dict[] = [];
  for (const gu of groupUnits(state, a)) am.push(...(arrOr(gu.models) as Dict[]));
  const bm: Dict[] = [];
  for (const gu of groupUnits(state, b)) bm.push(...(arrOr(gu.models) as Dict[]));
  return unitDistanceInches({ models: am }, { models: bm });
}

// ---------------------------------------------------------------------------
// Enhancement basics (SWEnhancements11e.gd:81-159)
// ---------------------------------------------------------------------------

/** unit_enhancements (SWEnhancements11e.gd:97). */
export const unitEnhancements = (u: Dict): string[] => enhancementNames(u).map(enhKey);

/** _owner_has_det (:109). */
function ownerHasEnhDet(state: Dict, u: Dict, key: string): boolean {
  const owner = gint(u.owner, 0);
  if (owner <= 0 || !isSwArmy(state, owner)) return false;
  return detachmentKeys(state, owner).includes(ENHANCEMENTS[key].detachment);
}

/** has (:116): THIS unit dict carries the enhancement and its detachment is active. */
export function hasEnh(state: Dict, u: Dict, key: string): boolean {
  return isDict(u) && Object.keys(u).length > 0 && unitEnhancements(u).includes(key) && ownerHasEnhDet(state, u, key);
}

/** group_bearer (:132): the component of the (Attached) unit that bears `key` ({} = none). */
export function groupBearer(state: Dict, u: Dict, key: string): Dict {
  if (!isDict(u) || Object.keys(u).length === 0) return {};
  for (const gu of groupUnits(state, u)) if (hasEnh(state, gu, key)) return gu;
  return {};
}

/** bearers (:140). */
export function bearers(state: Dict, player: number, key: string): Dict[] {
  const out: Dict[] = [];
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) === player && hasEnh(state, u, key)) out.push(u);
  }
  return out;
}

/** _turn_stamp (:151). */
export const turnStamp = (state: Dict): string => `${battleRound(state)}:${activePlayer(state)}`;

// ---------------------------------------------------------------------------
// CHAMPIONS OF FENRIS — The Great Wolf Watches (Countercharge) (:133-156)
// ---------------------------------------------------------------------------

/** stratagem_cp_discount (:133): {discount: 1, source, head_id} or {}. */
export function stratagemCpDiscount(state: Dict, player: number, stratagemId: string, targetUnitId: string): Dict {
  if (targetUnitId === '') return {};
  if (stratagemId.replaceAll('_11e', '') !== 'heroic_intervention') return {};
  const u = unit(state, targetUnitId);
  if (Object.keys(u).length === 0 || gint(u.owner, 0) !== player || !unitHasDet(state, u, CHAMPIONS)) return {};
  if (!(groupKw(state, u, 'ADEPTUS ASTARTES') && groupKw(state, u, 'CHARACTER'))) return {};
  const head = headId(state, targetUnitId);
  for (const gu of groupUnits(state, unit(state, head))) {
    if (gint(dictOr(gu.flags)[F_COUNTERCHARGE_ROUND] ?? -1, -1) === battleRound(state)) return {};
  }
  return { discount: 1, source: 'Countercharge (The Great Wolf Watches)', head_id: head };
}

/** record_cp_discount (:149). Godot applied the diffs itself; the call site (use.ts) applies them. */
export function recordCpDiscount(env: HookEnv, disc: Dict): Change[] {
  if (!isDict(disc) || Object.keys(disc).length === 0) return [];
  const state = env.state;
  const hid = gstr(disc.head_id);
  const diffs: Change[] = [{ op: 'set', path: `units.${hid}.flags.${F_COUNTERCHARGE_ROUND}`, value: battleRound(state) } as Change];
  logDet(env, `Countercharge: HEROIC INTERVENTION on ${unitName(state, hid)} is -1CP (once this battle round)`);
  const glText = `Countercharge (The Great Wolf Watches): Heroic Intervention on ${groupLabel(state, hid)} costs 1CP less`;
  gameLog(env.ctx, gint(unit(state, hid).owner, 0), glText, `[SWDetachments11e] ${glText}`); // Common.game_log: the logger line as before
  return diffs;
}

// ---------------------------------------------------------------------------
// Grimnar's Mark (SWEnhancements11e.gd:286-315, via SWDetachments11e.gd:160-168)
// ---------------------------------------------------------------------------

/** stratagem_override (SWEnhancements11e.gd:286). */
export function stratagemOverride(state: Dict, player: number, stratagemId: string, targetUnitId: string): Dict {
  const none = { applies: false };
  if (targetUnitId === '') return none;
  const sid = stratagemId.replaceAll('_11e', '');
  if (sid !== 'rapid_ingress' && sid !== 'heroic_intervention') return none;
  const u = unit(state, targetUnitId);
  if (Object.keys(u).length === 0 || gint(u.owner, 0) !== player) return none;
  const b = groupBearer(state, u, GRIMNARS_MARK);
  if (Object.keys(b).length === 0) return none;
  for (const bb of bearers(state, player, GRIMNARS_MARK)) {
    if (gint(dictOr(bb.flags)[F_GRIMNARS_MARK_ROUND] ?? -1, -1) === battleRound(state)) return none;
  }
  return { applies: true, sw11e: true, source: "Grimnar's Mark", cost_delta: -1, flag: F_GRIMNARS_MARK_ROUND, bearer_id: gstr(b.id ?? ''), value: battleRound(state) };
}

/** record_stratagem_override (SWEnhancements11e.gd:307). Godot applied the diffs itself; the call site applies them. */
export function recordStratagemOverride(env: HookEnv, ov: Dict): Change[] {
  if (!isDict(ov) || !ov.applies) return [];
  const state = env.state;
  const bid = gstr(ov.bearer_id);
  const value = own(ov, 'value') ? ov.value : battleRound(state);
  const diffs: Change[] = [{ op: 'set', path: `units.${bid}.flags.${gstr(ov.flag)}`, value } as Change];
  logEnh(env, `${gstr(ov.source)}: stratagem use at -1CP that does not prevent other uses this phase`);
  const glText = `Grimnar's Mark (${unitName(state, bid)}): stratagem -1CP, regardless of other uses this phase`;
  gameLog(env.ctx, gint(unit(state, bid).owner, 0), glText, `[SWEnhancements11e] ${glText}`); // Common.game_log: the logger line as before
  return diffs;
}

// ---------------------------------------------------------------------------
// SAGA OF THE GREAT WOLF — Master of Wolves / Howling Onslaught (:174-274)
// ---------------------------------------------------------------------------

/** howling_onslaught_active (:174). */
export const howlingOnslaughtActive = (state: Dict, player: number): boolean => gint(faction(state, player)[FK_HOWLING_ROUND] ?? 0) > 0;

/** has_master_of_wolves (:180). */
export function hasMasterOfWolves(state: Dict, u: Dict): boolean {
  if (!isDict(u) || Object.keys(u).length === 0 || !unitHasDet(state, u, GREAT_WOLF)) return false;
  if (!groupKw(state, u, 'ADEPTUS ASTARTES')) return false;
  if (groupIsMv(state, u) && !howlingOnslaughtActive(state, gint(u.owner, 0))) return false;
  return true;
}

const doctrine = (state: Dict, u: Dict, d: string): boolean => groupDoctrineActive(state, u, d);

/** advance_roll_bonus (:193): Encircling Jaws +1. */
export function advanceRollBonus(state: Dict, u: Dict): number {
  return hasMasterOfWolves(state, u) && doctrine(state, u, 'assault') ? 1 : 0;
}

/** charge_roll_bonus (:200): Encircling Jaws +1. */
export function chargeRollBonus(state: Dict, u: Dict): number {
  return hasMasterOfWolves(state, u) && doctrine(state, u, 'assault') ? 1 : 0;
}

/** encircling_jaws_source (:206). */
export const encirclingJawsSource = (state: Dict, u: Dict): string => (advanceRollBonus(state, u) > 0 ? 'Encircling Jaws (Master of Wolves)' : '');

/** logan_id (:220). */
export function loganId(state: Dict, player: number): string {
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) === player && hasKeyword(u, 'LOGAN GRIMNAR') && isOnBattlefield(u)) return uid;
  }
  return '';
}

/** howling_onslaught_available (:211). */
export function howlingOnslaughtAvailable(state: Dict, player: number): boolean {
  if (!hasDet(state, player, GREAT_WOLF) || !isSwArmy(state, player)) return false;
  if (currentPhase(state) !== PH.COMMAND || activePlayer(state) !== player) return false;
  if (faction(state, player)[FK_HOWLING_USED]) return false;
  return loganId(state, player) !== '';
}

/** command_actions (:228). */
export function commandActions(state: Dict, player: number): Dict[] {
  if (!howlingOnslaughtAvailable(state, player)) return [];
  return [{ type: 'USE_HOWLING_ONSLAUGHT', player, sw11e: true, description: 'Howling Onslaught (Logan Grimnar, once per battle): MONSTER / VEHICLE units benefit from Master of Wolves until your next Command phase' }];
}

/** use_howling_onslaught_diffs (:234). */
export function useHowlingOnslaughtDiffs(env: HookEnv, player: number): Dict {
  const state = env.state;
  if (!howlingOnslaughtAvailable(state, player)) {
    return { success: false, error: 'Howling Onslaught is not available (Saga of the Great Wolf, Logan Grimnar on the battlefield, once per battle, your Command phase)', diffs: [] };
  }
  const p = String(player);
  const diffs: Change[] = [
    { op: 'set', path: `factions.${p}.${FK_HOWLING_USED}`, value: true } as Change,
    { op: 'set', path: `factions.${p}.${FK_HOWLING_ROUND}`, value: battleRound(state) } as Change,
  ];
  const msg = `Howling Onslaught (${unitName(state, loganId(state, player))}): friendly ADEPTUS ASTARTES MONSTER / VEHICLE units benefit from Master of Wolves until the start of your next Command phase`;
  logDet(env, `P${player} uses ${msg}`);
  return { success: true, diffs, message: msg };
}

/** ai_command_action (:248): use Howling Onslaught once a doctrine runs and an ADEPTUS ASTARTES MONSTER / VEHICLE unit is on the battlefield. */
export function aiCommandAction(state: Dict, player: number): Dict {
  if (!howlingOnslaughtAvailable(state, player)) return {};
  if (armyDoctrine(state, player) === '') return {};
  for (const uid of friendlyHeads(state, player)) {
    const u = unit(state, uid);
    if (hasKeyword(u, 'ADEPTUS ASTARTES') && isMonsterOrVehicle(u)) {
      return { type: 'USE_HOWLING_ONSLAUGHT', _ai_description: `Howling Onslaught: ${unitName(state, uid)} benefits from Master of Wolves` };
    }
  }
  return {};
}

/**
 * on_command_phase_start (:262): Howling Onslaught ends at the start of the
 * player's next Command phase (re-entering the phase it was used in keeps it).
 * Godot applied the diffs itself; CommandPhase entry's concatApplied does.
 * SWEnhancements11e.on_command_phase_start is a no-op (:431).
 */
export function onCommandPhaseStart(env: HookEnv, player: number): Change[] {
  const state = env.state;
  const diffs: Change[] = [];
  const rnd = gint(faction(state, player)[FK_HOWLING_ROUND] ?? 0);
  if (rnd > 0 && rnd !== battleRound(state)) {
    diffs.push({ op: 'set', path: `factions.${player}.${FK_HOWLING_ROUND}`, value: 0 } as Change);
    logDet(env, `start of P${player}'s Command phase — Howling Onslaught ended`);
  }
  return diffs;
}

// ---------------------------------------------------------------------------
// Attack modifiers (:306-352, SWEnhancements11e.gd:213-235)
// ---------------------------------------------------------------------------

function src(m: Dict, name: string, kind: string, effect: string, note = ''): void {
  if (!own(m, 'sources')) m.sources = [];
  (m.sources as Dict[]).push({ name, kind, effect, note });
}

/** merge_attack_mods (:313): folds the detachment rules + enhancements into `m` in place. */
export function mergeAttackMods(state: Dict, m: Dict, actor: Dict, target: Dict, isMelee: boolean): void {
  if (!isDict(actor) || Object.keys(actor).length === 0) return;
  const owner = gint(actor.owner, 0);
  if (owner <= 0 || !isSwArmy(state, owner)) return;
  const tgt = isDict(target) ? target : {};
  // Legendary Slayers: [LETHAL HITS: CHARACTER/MONSTER/VEHICLE].
  if (unitHasDet(state, actor, BEASTSLAYER) && Object.keys(tgt).length > 0 && !m.lethal) {
    let slayer = false;
    for (const kw of SLAYER_KEYWORDS) if (groupKw(state, actor, kw)) slayer = true;
    let tgtOk = false;
    for (const kw of SLAYER_TARGET_KEYWORDS) if (groupKw(state, tgt, kw)) tgtOk = true;
    if (slayer && tgtOk) {
      m.lethal = true;
      src(m, 'Legendary Slayers (Saga of the Beastslayer)', 'other', 'lethal_hits', `[LETHAL HITS: CHARACTER/MONSTER/VEHICLE] vs ${gstr(tgt.id ?? '?')}`);
    }
  }
  if (hasMasterOfWolves(state, actor)) {
    // Hunter's Eye: devastator doctrine — ranged attacks re-roll hit rolls of 1.
    if (!isMelee && doctrine(state, actor, 'devastator')) {
      const rank: { [k: string]: number } = { '': 0, ones: 1, failed: 2 };
      const cur = gstr(m.hit_reroll ?? '');
      if ((own(rank, cur) ? rank[cur] : 0) < 1) m.hit_reroll = 'ones';
      src(m, "Hunter's Eye (Master of Wolves)", 'hit', 'reroll_ones', 'devastator doctrine — ranged hit rolls of 1');
    }
    // Ferocious Strike: tactical doctrine — attacks vs a target within 9" have [SUSTAINED HITS 1].
    if (doctrine(state, actor, 'tactical') && Object.keys(tgt).length > 0) {
      const dist = groupDistance(state, actor, tgt);
      if (dist <= FEROCIOUS_STRIKE_RANGE_IN + 0.001) {
        m.sustained = Math.max(gint(m.sustained ?? 0), 1);
        src(m, 'Ferocious Strike (Master of Wolves)', 'other', 'sustained_hits_1', gdFormat('tactical doctrine — target %.1f" away', [dist]));
      }
    }
  }
  // SWEnhancements11e.merge_attack_mods (:216): A Giant Amongst Giants — the bearer's own melee attacks +1 S.
  if (isMelee && hasEnh(state, actor, GIANT)) {
    m.strength = gint(m.strength ?? 0) + GIANT_MELEE_S;
    src(m, 'A Giant Amongst Giants', 'other', 'strength', `the bearer's melee attacks +${GIANT_MELEE_S} S`);
  }
}

/** melee_lance_source (:350 -> SWEnhancements11e.gd:228): Skjald's Foretelling. */
export const meleeLanceSource = (state: Dict, attacker: Dict): string => (Object.keys(groupBearer(state, attacker, SKJALD)).length > 0 ? "Skjald's Foretelling" : '');

// ---------------------------------------------------------------------------
// Movement / charge (:359-366 -> SWEnhancements11e.gd:238-275)
// ---------------------------------------------------------------------------

/** charge_reroll_source: Preyslayer. */
export const chargeRerollSource = (state: Dict, u: Dict): string => (Object.keys(groupBearer(state, u, PREYSLAYER)).length > 0 ? 'Preyslayer' : '');

/** move_bonus_inches: Wolf-Touched +2". */
export const moveBonusInches = (state: Dict, u: Dict): number => (
  // GODOT DEFECT MIXED-MOVE (copied): the whole unit gets it. Fixed: "This model has: +2" M." is the bearer alone.
  godotDefectOn(state, 'MIXED-MOVE') ? (Object.keys(groupBearer(state, u, WOLF_TOUCHED)).length > 0 ? WOLF_TOUCHED_MOVE_IN : 0.0) : hasEnh(state, u, WOLF_TOUCHED) ? WOLF_TOUCHED_MOVE_IN : 0.0);

/** leader_extras (SWEnhancements11e.gd:249): Wolf-Touched lets the bearer lead WULFEN units. */
export const leaderExtras = (state: Dict, character: Dict): string[] => (hasEnh(state, character, WOLF_TOUCHED) ? ['WULFEN'] : []);

/** attach_block_reason (SWEnhancements11e.gd:256): only Wulfen INFANTRY units through Wolf-Touched. */
export function attachBlockReason(state: Dict, character: Dict, bodyguard: Dict): string {
  if (!hasEnh(state, character, WOLF_TOUCHED) || !hasKeyword(bodyguard, 'WULFEN')) return '';
  const native = arrOr(dictOr(dictOr(dictOr(character.meta).leader_data)).can_lead);
  for (const kw of native) {
    if (gstr(kw).toUpperCase() !== 'WULFEN' && hasKeyword(bodyguard, gstr(kw))) return '';
  }
  if (hasKeyword(bodyguard, 'VEHICLE') || !hasKeyword(bodyguard, 'INFANTRY')) return 'Wolf-Touched only lets the bearer lead Wulfen INFANTRY units (Wulfen, Wulfen with Storm Shields)';
  return '';
}

/** redeploy_enhancement (SWEnhancements11e.gd:275). */
export function redeployEnhancement(state: Dict, player: number): Dict {
  if (bearers(state, player, CHARIOTS).length > 0) return { name: 'Chariots of the Storm', keywords: ['ADEPTUS ASTARTES'] };
  if (bearers(state, player, HUNTERS_GUILE).length > 0) return { name: "Hunter's Guile", keywords: ['ADEPTUS ASTARTES'], any_keywords: [...SLAYER_KEYWORDS] };
  return {};
}

// ---------------------------------------------------------------------------
// Howlmaw — fight_phase_start rule card (:372-396, SWEnhancements11e.gd:321-428)
// ---------------------------------------------------------------------------

/** is_rule_offer_id (:374). */
export const isRuleOfferId = (sid: string): boolean => sid.startsWith(RULE_PREFIX);

function offer(sid: string, name: string, typeText: string, effect: string, targets: Dict[]): Dict {
  return { stratagem_id: sid, name, cp_cost: 0, sw11e_rule: true, rule: true, type: typeText, effect_text: effect, targets };
}

/** _howlmaw_offers (SWEnhancements11e.gd:337). */
export function howlmawOffers(state: Dict, player: number): Dict[] {
  if (currentPhase(state) !== PH.FIGHT) return [];
  const targets: Dict[] = [];
  const all = units(state);
  for (const b of bearers(state, player, HOWLMAW)) {
    if (!isOnBattlefield(b) || gstr(dictOr(b.flags)[F_HOWLMAW_TURN] ?? '') === turnStamp(state)) continue;
    const opts: Dict[] = [];
    for (const eid of Object.keys(all)) {
      const e = dictOr(all[eid]);
      const eo = gint(e.owner, 0);
      if (eo === player || eo === 0 || !isOnBattlefield(e)) continue;
      // One row per enemy unit: an attached CHARACTER is part of its bodyguard's unit.
      if (e.attached_to !== null && e.attached_to !== undefined && gstr(e.attached_to) !== '') continue;
      let d = Infinity;
      for (const gid of attachedGroupIds(state, eid)) d = Math.min(d, unitDistanceInches(b, unit(state, gid)));
      if (d > HOWLMAW_RANGE_IN + 0.001) continue;
      opts.push({ id: eid, label: gdFormat('%s (%.1f")%s', [groupLabel(state, eid), d, isBattleShocked(e) ? ' — battle-shocked' : '']) });
    }
    if (opts.length === 0) continue;
    const bid = gstr(b.id);
    targets.push({ unit_id: bid, label: unitName(state, bid), secondary: { kind: 'unit', prompt: 'HOWLMAW: select one enemy unit within 6" — it makes a battle-shock roll at -1', options: opts } });
  }
  if (targets.length === 0) return [];
  return [offer(RULE_HOWLMAW, 'HOWLMAW', 'Enhancement — Saga of the Great Wolf (once per turn, free)',
    '(Once per turn, per unit) At the start of the fight phase, you can select one enemy unit within 6" of this model. That unit makes a battle-shock roll with -1 to that battle-shock roll.', targets)];
}

/** window_offers (:377 -> SWEnhancements11e.gd:328). */
export function windowOffers(state: Dict, player: number, windowId: string): Dict[] {
  if (!isSwArmy(state, player)) return [];
  if (windowId === 'fight_phase_start') return howlmawOffers(state, player);
  return [];
}

/** _use_howlmaw (SWEnhancements11e.gd:369): flag, then the forced battle-shock roll (on a scratch copy). */
function useHowlmaw(env: HookEnv, player: number, bearerId: string, ctx: Dict): Dict {
  const state = env.state;
  const eid = gstr(ctx?.secondary_id ?? '');
  let ok = false;
  for (const o of howlmawOffers(state, player)) {
    for (const t of arrOr(o.targets) as Dict[]) {
      if (gstr(t.unit_id) !== bearerId) continue;
      for (const opt of arrOr(dictOr(t.secondary).options)) ok = ok || gstr(dictOr(opt).id) === eid;
    }
  }
  if (!ok) return { success: false, error: 'Howlmaw: pick an enemy unit within 6" of the Wolf Priest (once per turn)', diffs: [] };
  let line = `HOWLMAW — ${unitName(state, bearerId)} howls at ${groupLabel(state, eid)}`;
  let passed = true;
  const { diffs } = withScratch(state, (s) => {
    s.apply([{ op: 'set', path: `units.${bearerId}.flags.${F_HOWLMAW_TURN}`, value: turnStamp(state) } as Change]);
    const e = unit(s.state, eid);
    const immune = commandPhaseQueries(env)._has_battle_shock_immunity(arrOr(dictOr(e.meta).keywords), arrOr(dictOr(e.meta).abilities));
    if (immune) line += ': it is immune to battle-shock';
    else {
      const r = forcedBattleShock(env, s, eid, -1, 'Howlmaw');
      passed = Boolean(r.passed ?? true);
      line += gdFormat(': battle-shock roll %s -1 = %d vs Ld %d — %s', [gdIntArr(arrOr(r.dice)), gint(r.total ?? 0), gint(r.leadership ?? 0), passed ? 'passed' : 'FAILED, battle-shocked']);
    }
  });
  logEnh(env, line);
  gameLog(env.ctx, player, line);
  return { success: true, diffs, stratagem_name: 'Howlmaw', message: line, passed };
}

/** use_rule_offer (:383): the enhancement's answer + rule_use / reopen_window. */
export function useRuleOffer(env: HookEnv, player: number, sid: string, targetUnitId: string, ctx: Dict): Dict {
  const res: Dict = sid === RULE_HOWLMAW ? useHowlmaw(env, player, targetUnitId, ctx) : { success: false, error: `unknown Space Wolves rule offer ${sid}`, diffs: [] };
  if (res.success) {
    res.rule_use = true;
    if (!own(res, 'reopen_window')) res.reopen_window = true;
  }
  return res;
}

/** ai_decide (:392 -> SWEnhancements11e.gd:405): Howlmaw on the most expensive enemy in range not already battle-shocked. */
export function aiDecide(state: Dict, offers: readonly Dict[]): Dict {
  for (const o of offers) {
    if (gstr(o.stratagem_id ?? '') !== RULE_HOWLMAW) continue;
    for (const t of arrOr(o.targets) as Dict[]) {
      let best = '';
      let bestPts = -1.0;
      for (const opt of arrOr(dictOr(t.secondary).options) as Dict[]) {
        const e = unit(state, gstr(opt.id));
        if (isBattleShocked(e)) continue;
        const pts = Number(dictOr(e.meta).points ?? 0);
        if (pts > bestPts) {
          bestPts = pts;
          best = gstr(opt.id);
        }
      }
      if (best !== '') return { use: true, stratagem_id: RULE_HOWLMAW, target_unit_id: gstr(t.unit_id), context: { secondary_id: best }, name: 'HOWLMAW' };
    }
  }
  return {};
}

// ---------------------------------------------------------------------------
// Army construction — Master of Wolves restriction (:405-437)
// ---------------------------------------------------------------------------

/** validate_army (:405): the data layer's port (ArmyListManager._sw11e_army_problems runs it at load). */
export const validateArmy = (armyData: Dict): { errors: string[]; warnings: string[] } => swDetachmentsValidate(armyData);

/** live_army_problems (:424). */
export function liveArmyProblems(state: Dict, player: number): string[] {
  const out: string[] = [];
  if (!hasDet(state, player, GREAT_WOLF)) return out;
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) !== player) continue;
    const ch = otherChapterKeyword(u);
    if (ch !== '') out.push(`Master of Wolves (Saga of the Great Wolf): ${unitName(state, uid)} is a ${ch} unit — not allowed in this army`);
  }
  return out;
}
