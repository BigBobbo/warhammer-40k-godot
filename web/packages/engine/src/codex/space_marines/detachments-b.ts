// SMDetachmentsB.gd (scripts/codex/space_marines, 738 lines): Codex: Space
// Marines (11e) generic detachments group B (WP-M2b): the detachment rules and
// every enhancement of Terminator Storm Force, Assault Brethren, Gravis
// Linebreaker Force, Devastator Brethren, Gravis Siege Force, Tactical
// Brethren, Ironclad Champions and Tacticus Firestorm Force.
//
// Every rule / enhancement is active only while its owner (a Space Marine
// army: isSmArmy) took that detachment. Combat doctrines are read only
// through astartes/common.ts activeDoctrines.
//
// Port notes:
//   - doctrine_extra_selections / doctrine_extra_source are the codex-internal
//     doctrineExtraSource hook pair astartes/doctrines.ts doctrineLimit reads.
//   - Godot's Common.apply_diffs(...) inside a rule returns the diffs here;
//     GameEventLog / ToastManager lines are UI (Phase 5): the same text goes to
//     the debug log (_log).
//   - Common.roll_dice (Narthecis Gauntlet D3) uses RulesEngine.make_rng() =
//     ctx.stratagemRules.make_rng() (the shared test-seed counter).

import type { Change } from '../../core/diff.ts';
import { playerDetachmentKeys } from '../../data/army/army-detachments.ts';
import { detKey as armyDetKey } from '../../data/army/godot.ts';
import { rollDiceCodex } from '../../rules/dice.ts';
import type { DiceRng } from '../../rules/dice.ts';
import { stratagemRules } from '../../stratagems/deps.ts';
import type { CodexHooks, HookEnv } from '../hooks.ts';
import { PH, activePlayer, attachedGroupIds, battleRound, currentPhase, gbool, gint, gstr, groupLabel, groupTargetEntry, hasKeyword, isAlive, unit, unitDistanceInches, unitName, units } from '../common.ts';
import type { Dict } from '../common.ts';
import { activeDoctrines, groupInRangeOfAnyObjective, groupUnion, isOnBattlefield, isSmArmy, logInfo } from '../astartes/common.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const own = (o: Dict, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const isEmpty = (d: Dict): boolean => Object.keys(d).length === 0;

// --- detachments (det_key) (:72-95) ---
export const TERMINATOR_STORM = 'terminator storm force';
export const ASSAULT_BRETHREN = 'assault brethren';
export const GRAVIS_LINEBREAKER = 'gravis linebreaker force';
export const DEVASTATOR_BRETHREN = 'devastator brethren';
export const GRAVIS_SIEGE = 'gravis siege force';
export const TACTICAL_BRETHREN = 'tactical brethren';
export const IRONCLAD = 'ironclad champions';
export const TACTICUS_FIRESTORM = 'tacticus firestorm force';

export const DETACHMENTS: readonly string[] = [TERMINATOR_STORM, ASSAULT_BRETHREN, GRAVIS_LINEBREAKER, DEVASTATOR_BRETHREN, GRAVIS_SIEGE, TACTICAL_BRETHREN, IRONCLAD, TACTICUS_FIRESTORM];

export const RULE_NAMES: { readonly [det: string]: string } = {
  [TERMINATOR_STORM]: 'Death Blow',
  [ASSAULT_BRETHREN]: 'Assault Mastery',
  [GRAVIS_LINEBREAKER]: 'Walking Fortress',
  [DEVASTATOR_BRETHREN]: 'Devastator Mastery',
  [GRAVIS_SIEGE]: 'Indomitable Defence',
  [TACTICAL_BRETHREN]: 'Tactical Mastery',
  [IRONCLAD]: 'Enduring Vengeance',
  [TACTICUS_FIRESTORM]: 'Codex Fire-patterns',
};

/** Assault / Devastator / Tactical Mastery: detachment -> doctrine (:98). */
export const MASTERY: { readonly [det: string]: string } = { [ASSAULT_BRETHREN]: 'assault', [DEVASTATOR_BRETHREN]: 'devastator', [TACTICAL_BRETHREN]: 'tactical' };

// --- enhancements (enh_key) (:101-136) ---
export const CHAMPION_FIRST_CO = 'champion of the first company';
export const CORPOREUM = 'corporeum reliquary';
export const IMPERIUMS_SWORD = "imperium's sword";
export const FURIOUS_ASSAULT = 'furious assault';
export const INDEFATIGABLE = 'indefatigable fortitude';
export const RELENTLESS_ADVANCE = 'relentless advance';
export const MASTER_FORGED = 'master-forged firearms';
export const HONOUR_VIGILANCE = 'honour of vigilance';
export const IMMOVABLE = 'immovable conquerors';
export const NARTHECIS = 'narthecis gauntlet';
export const LAURELS_VIGILANCE = 'laurels of vigilance';
export const TACTICAL_INSIGHT = 'tactical insight';
export const ARTIFICER_SARCOPHAGUS = 'artificer sarcophagus';
export const VENERABLE_CHAMPION = 'venerable champion';
export const CYBER_FAMILIAR = 'cyber-familiar';
export const TEMPERED = 'tempered in battle';

export const ENHANCEMENTS: { readonly [k: string]: { readonly detachment: string; readonly name: string } } = {
  [CHAMPION_FIRST_CO]: { detachment: TERMINATOR_STORM, name: 'Champion of the First Company' },
  [CORPOREUM]: { detachment: TERMINATOR_STORM, name: 'Corporeum Reliquary' },
  [IMPERIUMS_SWORD]: { detachment: ASSAULT_BRETHREN, name: "Imperium's Sword" },
  [FURIOUS_ASSAULT]: { detachment: ASSAULT_BRETHREN, name: 'Furious Assault' },
  [INDEFATIGABLE]: { detachment: GRAVIS_LINEBREAKER, name: 'Indefatigable Fortitude' },
  [RELENTLESS_ADVANCE]: { detachment: GRAVIS_LINEBREAKER, name: 'Relentless Advance' },
  [MASTER_FORGED]: { detachment: DEVASTATOR_BRETHREN, name: 'Master-forged Firearms' },
  [HONOUR_VIGILANCE]: { detachment: DEVASTATOR_BRETHREN, name: 'Honour of Vigilance' },
  [IMMOVABLE]: { detachment: GRAVIS_SIEGE, name: 'Immovable Conquerors' },
  [NARTHECIS]: { detachment: GRAVIS_SIEGE, name: 'Narthecis Gauntlet' },
  [LAURELS_VIGILANCE]: { detachment: TACTICAL_BRETHREN, name: 'Laurels of Vigilance' },
  [TACTICAL_INSIGHT]: { detachment: TACTICAL_BRETHREN, name: 'Tactical Insight' },
  [ARTIFICER_SARCOPHAGUS]: { detachment: IRONCLAD, name: 'Artificer Sarcophagus' },
  [VENERABLE_CHAMPION]: { detachment: IRONCLAD, name: 'Venerable Champion (Aura)' },
  [CYBER_FAMILIAR]: { detachment: TACTICUS_FIRESTORM, name: 'Cyber-familiar' },
  [TEMPERED]: { detachment: TACTICUS_FIRESTORM, name: 'Tempered in Battle (Aura)' },
};

export const RELENTLESS_SCOUTS_IN = 5.0;
export const LAURELS_RANGE_IN = 12.0;
export const VENERABLE_RANGE_IN = 6.0;
export const TEMPERED_RANGE_IN = 6.0;

export const RULE_PREFIX = 'sm11e_rule_';
export const RULE_NARTHECIS = 'sm11e_rule_enh_narthecis_gauntlet';

export const FK_LAURELS_ROUND = 'sm11e_laurels_of_vigilance_round';
export const F_NARTHECIS_TURN = 'sm11e_narthecis_gauntlet_turn';
export const F_TACTICAL_INSIGHT = 'sm11e_tactical_insight';
export const F_DOCTRINE_EXTRA = 'sw11e_doctrine_extra';

// ===========================================================================
// Basics (:152-269)
// ===========================================================================

function log(env: HookEnv | null | undefined, msg: string): void {
  logInfo(env, `[SMDetachmentsB] ${msg}`);
}

export function detKey(name: string): string {
  return armyDetKey(name);
}

export function detachmentsOf(state: Dict, player: number): string[] {
  if (player <= 0) return [];
  return playerDetachmentKeys(player, dictOr(state?.factions));
}

/** SMDetachmentsB.has_det (:170): a Space Marine army that took `det`. */
export function hasDet(state: Dict, player: number, det: string): boolean {
  return player > 0 && detachmentsOf(state, player).includes(det) && isSmArmy(state, player);
}

export function unitHasDet(state: Dict, u: Dict, det: string): boolean {
  return isDict(u) && !isEmpty(u) && hasDet(state, gint(u.owner, 0), det);
}

/** SMDetachmentsB.enh_key (:176): also drops " (aura)". */
export function enhKey(name: string): string {
  let k = name.replaceAll('\u00a0', ' ').replaceAll('\u2019', "'").replaceAll('\u2018', "'").trim().toLowerCase();
  for (const suffix of [' (one per army)', ' (upgrade)', ' (aura)']) if (k.endsWith(suffix)) k = k.slice(0, k.length - suffix.length).trim();
  return k;
}

export function displayName(key: string): string {
  return own(ENHANCEMENTS, key) ? ENHANCEMENTS[key].name : key;
}

export function isGroupBEnhancement(name: string): boolean {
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

/** SMDetachmentsB.has_enh (:204). */
export function hasEnh(state: Dict, u: Dict, key: string): boolean {
  if (!isDict(u) || isEmpty(u) || !unitEnhancements(u).includes(key)) return false;
  return unitHasDet(state, u, ENHANCEMENTS[key].detachment);
}

export function groupUnits(state: Dict, u: Dict): Dict[] {
  const uid = gstr(u?.id ?? '');
  if (uid === '') return [u];
  const out: Dict[] = [];
  for (const gid of attachedGroupIds(state, uid)) {
    const gu = gid === uid ? u : unit(state, gid);
    if (!isEmpty(gu)) out.push(gu);
  }
  if (out.length === 0) out.push(u);
  return out;
}

export function groupKw(state: Dict, u: Dict, kw: string): boolean {
  for (const gu of groupUnits(state, u)) if (hasKeyword(gu, kw)) return true;
  return false;
}

export function groupIsMv(state: Dict, u: Dict): boolean {
  return groupKw(state, u, 'MONSTER') || groupKw(state, u, 'VEHICLE');
}

export function groupBearer(state: Dict, u: Dict, key: string): Dict {
  if (!isDict(u) || isEmpty(u)) return {};
  for (const gu of groupUnits(state, u)) if (hasEnh(state, gu, key)) return gu;
  return {};
}

/** SMDetachmentsB.bearers (:243): player's bearers of `key` (on the battlefield when onBoard). */
export function bearers(state: Dict, player: number, key: string, onBoard = true): Dict[] {
  const out: Dict[] = [];
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) !== player || !hasEnh(state, u, key)) continue;
    if (onBoard && !isOnBattlefield(u)) continue;
    out.push(u);
  }
  return out;
}

/** SMDetachmentsB._group_distance (:256). */
export function groupDistance(state: Dict, a: Dict, b: Dict): number {
  const am: Dict[] = [];
  for (const gu of groupUnits(state, a)) am.push(...(gu.models ?? []));
  const bm: Dict[] = [];
  for (const gu of groupUnits(state, b)) bm.push(...(gu.models ?? []));
  return unitDistanceInches({ models: am }, { models: bm });
}

/** SMDetachmentsB.group_doctrines (:266). */
export function groupDoctrines(state: Dict, u: Dict): string[] {
  const out: string[] = [];
  for (const gu of groupUnits(state, u)) for (const d of activeDoctrines(state, gu)) if (!out.includes(d)) out.push(d);
  return out;
}

function turnStamp(state: Dict): string {
  return `${battleRound(state)}:${activePlayer(state)}`;
}

function src(m: Dict, name: string, kind: string, effect: string, note = ''): void {
  if (!own(m, 'sources')) m.sources = [];
  (m.sources as Dict[]).push({ name, kind, effect, note });
}

function rerollAtLeastOnes(m: Dict): void {
  const rank: { [k: string]: number } = { '': 0, ones: 1, failed: 2 };
  if ((rank[gstr(m.hit_reroll ?? '')] ?? 0) < 1) m.hit_reroll = 'ones';
}

/** Godot str() of an Array of Strings / Variants: ["a", "b"] (keywords / abilities blob). */
function gdArrayStr(v: unknown): string {
  if (!Array.isArray(v)) return gstr(v);
  const parts = v.map((x) => (typeof x === 'string' ? `"${x}"` : isDict(x) ? JSON.stringify(x) : gstr(x)));
  return `[${parts.join(', ')}]`;
}

/** SMDetachmentsB._is_psychic_weapon (:291): "psychic" anywhere in special rules / keywords / abilities. */
function isPsychicWeapon(wp: Dict): boolean {
  const blob = `${gstr(wp.special_rules ?? '')} ${gdArrayStr(wp.keywords ?? [])} ${gdArrayStr(wp.abilities ?? [])}`.toLowerCase();
  return blob.includes('psychic');
}

// ===========================================================================
// ASSAULT / DEVASTATOR / TACTICAL MASTERY (:295-309)
// ===========================================================================

/** SMDetachmentsB.doctrine_extra_selections (:297). */
export function doctrineExtraSelections(state: Dict, player: number, doctrine: string): number {
  let n = 0;
  for (const det of Object.keys(MASTERY)) if (MASTERY[det] === doctrine.toLowerCase() && hasDet(state, player, det)) n += 1;
  return n;
}

/** SMDetachmentsB.doctrine_extra_source (:305): "Assault Mastery" etc. ("" = none). */
export function doctrineExtraSource(state: Dict, player: number, doctrine: string): string {
  for (const det of Object.keys(MASTERY)) if (MASTERY[det] === doctrine.toLowerCase() && hasDet(state, player, det)) return RULE_NAMES[det];
  return '';
}

// ===========================================================================
// TERMINATOR STORM FORCE (:315-334)
// ===========================================================================

/** Death Blow: ADEPTUS ASTARTES TERMINATOR units +1 to charge rolls. */
export function chargeRollBonus(state: Dict, u: Dict): number {
  if (!unitHasDet(state, u, TERMINATOR_STORM)) return 0;
  return groupKw(state, u, 'ADEPTUS ASTARTES') && groupKw(state, u, 'TERMINATOR') ? 1 : 0;
}

export function chargeRollBonusSource(state: Dict, u: Dict): string {
  return chargeRollBonus(state, u) > 0 ? 'Death Blow (Terminator Storm Force)' : '';
}

/** Corporeum Reliquary: the bearer's unit can make an ingress move in its first Movement phase. */
export function canIngressFirstRound(state: Dict, u: Dict): boolean {
  if (!isDict(u) || isEmpty(u) || isEmpty(groupBearer(state, u, CORPOREUM))) return false;
  return battleRound(state) === 1 && currentPhase(state) === PH.MOVEMENT && activePlayer(state) === gint(u.owner, 0);
}

// ===========================================================================
// Attack modifiers (:340-405)
// ===========================================================================

/** SMDetachmentsB.made_normal_move_this_turn (:342). */
export function madeNormalMoveThisTurn(state: Dict, u: Dict): boolean {
  for (const gu of groupUnits(state, u)) {
    const f = dictOr(gu.flags);
    if (gbool(f.moved ?? false) && !gbool(f.advanced ?? false) && !gbool(f.fell_back ?? false) && !gbool(f.remained_stationary ?? false) && !gbool(f.arrived_from_reserves ?? false) && !gbool(f.set_up_this_turn ?? false)) return true;
  }
  return false;
}

export function walkingFortressApplies(state: Dict, u: Dict): boolean {
  return unitHasDet(state, u, GRAVIS_LINEBREAKER) && groupKw(state, u, 'GRAVIS') && madeNormalMoveThisTurn(state, u);
}

/** SMDetachmentsB.merge_attack_mods (:352): writes into `m` in place. */
export function mergeAttackMods(env: HookEnv, m: Dict, actor: Dict, target: Dict, weaponProfile: Dict, isMelee: boolean): void {
  const state = env.state;
  if (!isDict(actor) || isEmpty(actor)) return;
  const owner = gint(actor.owner, 0);
  if (owner <= 0 || !isSmArmy(state, owner)) return;
  const ranged = !isMelee;
  // Ironclad Champions — Enduring Vengeance: DREADNOUGHT re-roll hit rolls of 1.
  if (unitHasDet(state, actor, IRONCLAD) && groupKw(state, actor, 'ADEPTUS ASTARTES') && groupKw(state, actor, 'DREADNOUGHT')) {
    rerollAtLeastOnes(m);
    src(m, 'Enduring Vengeance (Ironclad Champions)', 'hit', 'reroll_ones', 'DREADNOUGHT unit — hit rolls of 1');
  }
  // Venerable Champion (Aura): AA INFANTRY / MOUNTED within 6" of the bearer.
  if (groupKw(state, actor, 'ADEPTUS ASTARTES') && (groupKw(state, actor, 'INFANTRY') || groupKw(state, actor, 'MOUNTED'))) {
    for (const b of bearers(state, owner, VENERABLE_CHAMPION)) {
      if (attachedGroupIds(state, gstr(actor.id ?? '')).includes(gstr(b.id ?? ''))) continue;
      const d = groupDistance(state, actor, b);
      if (d <= VENERABLE_RANGE_IN + 0.001) {
        rerollAtLeastOnes(m);
        src(m, 'Venerable Champion (Aura)', 'hit', 'reroll_ones', `within ${d.toFixed(1)}" of ${unitName(state, gstr(b.id ?? ''))}`);
        break;
      }
    }
  }
  // Gravis Linebreaker Force — Walking Fortress.
  if (ranged && walkingFortressApplies(state, actor)) {
    m.hit_plus = true;
    src(m, 'Walking Fortress (Gravis Linebreaker Force)', 'hit', 'plus_one', 'GRAVIS unit made a normal move this turn — ranged attacks +1 to hit, no [HEAVY]');
  }
  // Champion of the First Company: the unit's melee attacks have [LETHAL HITS].
  if (isMelee && !isEmpty(groupBearer(state, actor, CHAMPION_FIRST_CO))) {
    m.lethal = true;
    src(m, 'Champion of the First Company', 'other', 'lethal_hits', 'melee [LETHAL HITS]');
  }
  // Furious Assault: melee [SUSTAINED HITS 1] vs non-MONSTER/VEHICLE.
  if (isMelee && isDict(target) && !isEmpty(target) && !groupIsMv(state, target) && !isEmpty(groupBearer(state, actor, FURIOUS_ASSAULT))) {
    m.sustained = Math.max(gint(m.sustained, 0), 1);
    src(m, 'Furious Assault', 'other', 'sustained_hits_1', 'melee vs a non-MONSTER/VEHICLE unit');
  }
  // Honour of Vigilance: the unit's ranged attacks have [LETHAL HITS].
  if (ranged && !isEmpty(groupBearer(state, actor, HONOUR_VIGILANCE))) {
    m.lethal = true;
    src(m, 'Honour of Vigilance', 'other', 'lethal_hits', 'ranged [LETHAL HITS]');
  }
  // Master-forged Firearms: THIS MODEL's ranged attacks (not [PSYCHIC]) +1 A, S, AP.
  if (ranged && hasEnh(state, actor, MASTER_FORGED) && !isPsychicWeapon(weaponProfile)) {
    m.attacks = gint(m.attacks, 0) + 1;
    m.strength = gint(m.strength, 0) + 1;
    m.ap = gint(m.ap, 0) + 1;
    src(m, 'Master-forged Firearms', 'other', 'profile', "the bearer's ranged attacks +1 A, S, AP and D");
  }
}

/** Master-forged Firearms +1 D (:398). */
export function rangedDamageBonus(state: Dict, shooter: Dict, weaponProfile: Dict): number {
  if (!isDict(shooter) || isEmpty(shooter) || gstr(own(dictOr(weaponProfile), 'type') ? weaponProfile.type : 'Ranged').toLowerCase() === 'melee') return 0;
  return hasEnh(state, shooter, MASTER_FORGED) && !isPsychicWeapon(weaponProfile) ? 1 : 0;
}

// ===========================================================================
// Defence (:407-430)
// ===========================================================================

/** Indefatigable Fortitude / Indomitable Defence source for S > T ("" = none). */
export function incomingWoundPenaltySource(state: Dict, target: Dict, strength: number, toughness: number): string {
  if (!isDict(target) || isEmpty(target) || strength <= toughness) return '';
  if (!isEmpty(groupBearer(state, target, INDEFATIGABLE))) return 'Indefatigable Fortitude';
  if (unitHasDet(state, target, GRAVIS_SIEGE) && groupKw(state, target, 'GRAVIS')) {
    const tid = gstr(target.id ?? '');
    if (tid !== '' && groupInRangeOfAnyObjective(state, tid)) return 'Indomitable Defence (Gravis Siege Force)';
  }
  return '';
}

export function incomingWoundPenalty(state: Dict, target: Dict, strength: number, toughness: number): boolean {
  return incomingWoundPenaltySource(state, target, strength, toughness) !== '';
}

/** Artificer Sarcophagus: attacks that target this unit have -1 D. */
export function damageMinus(state: Dict, target: Dict): number {
  if (!isDict(target) || isEmpty(target)) return 0;
  return !isEmpty(groupBearer(state, target, ARTIFICER_SARCOPHAGUS)) ? 1 : 0;
}

/** Codex Fire-patterns: [RAPID FIRE] up to the maximum range. */
export function fullRangeRapidFire(state: Dict, actor: Dict): boolean {
  return unitHasDet(state, actor, TACTICUS_FIRESTORM) && groupKw(state, actor, 'ADEPTUS ASTARTES') && groupKw(state, actor, 'TACTICUS');
}

/** Relentless Advance: Scouts 5" (0 = none). */
export function scoutsDistance(state: Dict, u: Dict): number {
  if (!isDict(u) || isEmpty(u)) return 0.0;
  return !isEmpty(groupBearer(state, u, RELENTLESS_ADVANCE)) ? RELENTLESS_SCOUTS_IN : 0.0;
}

/** Honour of Vigilance: re-roll advance rolls with the devastator doctrine active. */
export function freeAdvanceRerollSource(state: Dict, u: Dict): string {
  if (!isDict(u) || isEmpty(u) || isEmpty(groupBearer(state, u, HONOUR_VIGILANCE))) return '';
  return groupDoctrines(state, u).includes('devastator') ? 'Honour of Vigilance' : '';
}

/** Immovable Conquerors: +1 OC. */
export function ocBonus(state: Dict, u: Dict): number {
  if (!isDict(u) || isEmpty(u)) return 0;
  return !isEmpty(groupBearer(state, u, IMMOVABLE)) ? 1 : 0;
}

/** Tempered in Battle (Aura): the bearer whose aura covers unitId ("" = none). */
export function battleShockRerollSource(state: Dict, unitId: string): string {
  if (unitId === '') return '';
  const u = unit(state, unitId);
  if (isEmpty(u) || !groupKw(state, u, 'ADEPTUS ASTARTES')) return '';
  const owner = gint(u.owner, 0);
  for (const b of bearers(state, owner, TEMPERED)) {
    const d = attachedGroupIds(state, unitId).includes(gstr(b.id ?? '')) ? 0.0 : unitDistanceInches(b, groupUnion(state, unitId));
    if (d <= TEMPERED_RANGE_IN + 0.001) return `Tempered in Battle (${unitName(state, gstr(b.id ?? ''))})`;
  }
  return '';
}

// ===========================================================================
// Laurels of Vigilance (:487-534)
// ===========================================================================

/** SMDetachmentsB.stratagem_cp_discount (:489): {discount, source, player, target} or {}. */
export function stratagemCpDiscount(state: Dict, player: number, stratagemId: string, targetUnitId: string): Dict {
  if (targetUnitId === '') return {};
  const sid = stratagemId.replaceAll('_11e', '');
  if (sid !== 'fire_overwatch' && sid !== 'heroic_intervention') return {};
  const u = unit(state, targetUnitId);
  if (isEmpty(u) || gint(u.owner, 0) !== player) return {};
  if (!(groupKw(state, u, 'ADEPTUS ASTARTES') && groupKw(state, u, 'BATTLELINE'))) return {};
  const f = dictOr(state?.factions)[String(player)];
  if (isDict(f) && gint(f[FK_LAURELS_ROUND], 0) === battleRound(state)) return {};
  for (const b of bearers(state, player, LAURELS_VIGILANCE)) {
    const d = attachedGroupIds(state, targetUnitId).includes(gstr(b.id ?? '')) ? 0.0 : unitDistanceInches(b, groupUnion(state, targetUnitId));
    if (d <= LAURELS_RANGE_IN + 0.001) return { discount: 1, source: `Laurels of Vigilance (${unitName(state, gstr(b.id ?? ''))})`, player, target: targetUnitId };
  }
  return {};
}

/** SMDetachmentsB.cp_discount_possible (:512). */
export function cpDiscountPossible(state: Dict, player: number, stratagemId: string): boolean {
  const sid = stratagemId.replaceAll('_11e', '');
  if (sid !== 'fire_overwatch' && sid !== 'heroic_intervention') return false;
  const f = dictOr(state?.factions)[String(player)];
  if (isDict(f) && gint(f[FK_LAURELS_ROUND], 0) === battleRound(state)) return false;
  return bearers(state, player, LAURELS_VIGILANCE).length > 0;
}

/** SMDetachmentsB.record_cp_discount (:521): the once-per-round marker (diffs; Godot applied them). */
export function recordCpDiscount(env: HookEnv, disc: Dict): Change[] {
  if (!isDict(disc) || isEmpty(disc)) return [];
  const p = gint(disc.player, 0);
  const diffs: Change[] = [{ op: 'set', path: `factions.${p}.${FK_LAURELS_ROUND}`, value: battleRound(env.state) } as Change];
  log(env, `${gstr(disc.source)}: the stratagem on ${groupLabel(env.state, gstr(disc.target))} costs 1CP less (once this battle round)`);
  return diffs;
}

/**
 * The record_cp_discount hook (player, target_unit_id, strat_name): the hook's
 * parameters are SWAbilities11e's; Godot passes SMDetachmentsB the discount
 * dict itself (StratagemManager.gd:1402-1405). The dict is rebuilt from the
 * stratagem: `stratName` must name it (core id "fire_overwatch[_11e]" /
 * "heroic_intervention[_11e]", or its printed name). Anything else is not a
 * Laurels of Vigilance use.
 */
function recordCpDiscountHook(env: HookEnv, player: number, targetUnitId: string, stratName: string): Change[] {
  const sid = stratName.trim().toLowerCase().replaceAll(' ', '_');
  if (!['fire_overwatch', 'fire_overwatch_11e', 'heroic_intervention', 'heroic_intervention_11e'].includes(sid)) return [];
  return recordCpDiscount(env, stratagemCpDiscount(env.state, player, sid, targetUnitId));
}

/** Cyber-familiar: the redeploy-table entry ({} = none); the bearer's own spelling of the name. */
export function redeployEnhancement(state: Dict, player: number): Dict {
  for (const b of bearers(state, player, CYBER_FAMILIAR, false)) {
    for (const e of dictOr(b.meta).enhancements ?? []) {
      const n = isDict(e) ? gstr(e.name ?? '') : gstr(e);
      if (enhKey(n) === CYBER_FAMILIAR) return { name: n, keywords: ['ADEPTUS ASTARTES', 'INFANTRY'] };
    }
  }
  return {};
}

// ===========================================================================
// Tactical Insight (:551-583)
// ===========================================================================

/** SMDetachmentsB.on_phase_enter (:555): sync the tactical doctrine in addition (diffs; Godot applied them). */
export function onPhaseEnter(env: HookEnv, _phase: number): Change[] {
  const state = env.state;
  const all = units(state);
  const want: { [id: string]: boolean } = {};
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (!hasEnh(state, u, TACTICAL_INSIGHT) || !isAlive(u)) continue;
    for (const gid of attachedGroupIds(state, uid)) want[gid] = true;
  }
  const diffs: Change[] = [];
  for (const uid of Object.keys(all)) {
    const flags = dictOr(dictOr(all[uid]).flags);
    const extra: unknown[] = Array.isArray(flags[F_DOCTRINE_EXTRA]) ? [...flags[F_DOCTRINE_EXTRA]] : [];
    const mine = gbool(flags[F_TACTICAL_INSIGHT] ?? false);
    if (want[uid]) {
      if (!extra.includes('tactical')) {
        extra.push('tactical');
        diffs.push({ op: 'set', path: `units.${uid}.flags.${F_DOCTRINE_EXTRA}`, value: extra } as Change);
      }
      if (!mine) diffs.push({ op: 'set', path: `units.${uid}.flags.${F_TACTICAL_INSIGHT}`, value: true } as Change);
    } else if (mine) {
      const i = extra.indexOf('tactical');
      if (i >= 0) extra.splice(i, 1);
      if (extra.length === 0) diffs.push({ op: 'remove', path: `units.${uid}.flags.${F_DOCTRINE_EXTRA}` } as Change);
      else diffs.push({ op: 'set', path: `units.${uid}.flags.${F_DOCTRINE_EXTRA}`, value: extra } as Change);
      diffs.push({ op: 'remove', path: `units.${uid}.flags.${F_TACTICAL_INSIGHT}` } as Change);
    }
  }
  if (diffs.length > 0) log(env, `Tactical Insight: tactical doctrine (in addition) synced — ${diffs.length} op(s)`);
  return diffs;
}

// ===========================================================================
// Narthecis Gauntlet (:585-738)
// ===========================================================================

/** SMDetachmentsB.is_rule_offer_id (:589): exact id only (SMDetachmentsA shares the prefix). */
export function isRuleOfferId(sid: string): boolean {
  return sid === RULE_NARTHECIS;
}

function healable(state: Dict, unitId: string): boolean {
  for (const gid of attachedGroupIds(state, unitId)) {
    for (const m of unit(state, gid).models ?? []) {
      if (!gbool(m.alive ?? true) && m.position !== null && m.position !== undefined) return true;
      if (gbool(m.alive ?? true) && gint(own(m, 'current_wounds') ? m.current_wounds : (m.wounds ?? 1), 1) < gint(m.wounds ?? 1, 1)) return true;
    }
  }
  return false;
}

function narthecisTargets(state: Dict, player: number): Dict[] {
  const out: Dict[] = [];
  if (currentPhase(state) !== PH.COMMAND || activePlayer(state) !== player) return out;
  for (const b of bearers(state, player, NARTHECIS)) {
    const bid = gstr(b.id ?? '');
    if (gstr(dictOr(b.flags)[F_NARTHECIS_TURN] ?? '') === turnStamp(state)) continue;
    if (!healable(state, bid)) continue;
    out.push(groupTargetEntry(state, bid, { label: `${groupLabel(state, bid)} — heal D3+1` }));
  }
  return out;
}

/** SMDetachmentsB.window_offers (:618). */
export function windowOffers(state: Dict, player: number, windowId: string, _ctx: Dict = {}): Dict[] {
  if (!isSmArmy(state, player) || windowId !== 'phase_start') return [];
  const targets = narthecisTargets(state, player);
  if (targets.length === 0) return [];
  return [
    {
      stratagem_id: RULE_NARTHECIS,
      name: 'NARTHECIS GAUNTLET',
      cp_cost: 0,
      sm11e_rule: true,
      rule: true,
      type: 'Enhancement — Gravis Siege Force (your Command phase, free)',
      effect_text: 'In your Command phase, this unit heals D3+1 wounds.',
      targets,
    },
  ];
}

/**
 * SMDetachmentsB.phase_start_entries (:631): queue the Command-phase
 * phase_start window unless an entry for that player is already queued
 * (`existing`: Godot's BasePhase._ev_deferred; the hook call site passes only
 * the phase, so it defaults to phase_state.base._ev_deferred).
 */
export function phaseStartEntries(env: HookEnv, phase: number, existing?: unknown[]): Dict[] {
  const out: Dict[] = [];
  if (phase !== PH.COMMAND) return out;
  const p = activePlayer(env.state);
  const ex = existing ?? (Array.isArray(env.state?.phase_state?.base?._ev_deferred) ? env.state.phase_state.base._ev_deferred : []);
  for (const e of ex) if (gint(dictOr(e).player, 0) === p && gstr(dictOr(e).window_id ?? '') === 'phase_start') return out;
  if (windowOffers(env.state, p, 'phase_start', {}).length > 0) out.push({ player: p, window_id: 'phase_start', ctx: { phase: 'command' } });
  return out;
}

/** SMDetachmentsB.use_rule_offer (:646). */
export function useRuleOffer(env: HookEnv, player: number, sid: string, targetUnitId: string, _ctx: Dict = {}): Dict {
  let res: Dict;
  if (sid === RULE_NARTHECIS) res = useNarthecis(env, player, targetUnitId);
  else res = { success: false, error: `unknown Codex: Space Marines rule offer ${sid}`, diffs: [] };
  if (gbool(res.success ?? false)) {
    res.rule_use = true;
    if (!own(res, 'reopen_window')) res.reopen_window = true;
  }
  return res;
}

function useNarthecis(env: HookEnv, player: number, bearerId: string): Dict {
  const state = env.state;
  let ok = false;
  for (const t of narthecisTargets(state, player)) ok = ok || gstr(t.unit_id) === bearerId;
  if (!ok) return { success: false, error: "Narthecis Gauntlet: the bearer's unit must have lost wounds (your Command phase, once)", diffs: [] };
  const r = stratagemRules(env.ctx).make_rng();
  const d3 = rollDiceCodex({ rollD6: (n: number) => r.roll_d6(n) } as unknown as DiceRng, 1, 3)[0];
  const amount = d3 + 1;
  const h = healDiffs(state, bearerId, amount);
  const diffs: Change[] = [...h.diffs, { op: 'set', path: `units.${bearerId}.flags.${F_NARTHECIS_TURN}`, value: turnStamp(state) } as Change];
  const line = `NARTHECIS GAUNTLET — ${groupLabel(state, bearerId)} heals D3+1 = ${d3}+1 = ${amount} wound(s) (${h.healed} wound(s) restored, ${h.revived} model(s) returned)`;
  log(env, line);
  return { success: true, diffs, stratagem_name: 'Narthecis Gauntlet', message: line, healed: h.healed, revived: h.revived };
}

/**
 * SMDetachmentsB.heal_diffs (:689): heal over the (Attached) unit — a wounded
 * model first; with none wounded, a destroyed (placed) model returns with 1 W.
 */
export function healDiffs(state: Dict, unitId: string, amount: number): { diffs: Change[]; healed: number; revived: number } {
  const diffs: Change[] = [];
  let healed = 0;
  let revived = 0;
  const sim = new Map<string, { alive: boolean; cw: number }>();
  const comps = attachedGroupIds(state, unitId);
  const stOf = (key: string, m: Dict): { alive: boolean; cw: number } => sim.get(key) ?? { alive: gbool(m.alive ?? true), cw: gint(own(m, 'current_wounds') ? m.current_wounds : (m.wounds ?? 1), 1) };
  for (let i = 0; i < amount; i++) {
    let done = false;
    for (const gid of comps) {
      const models: Dict[] = unit(state, gid).models ?? [];
      for (let idx = 0; idx < models.length; idx++) {
        const key = `${gid}:${idx}`;
        const st = stOf(key, models[idx]);
        if (st.alive && st.cw < gint(models[idx].wounds ?? 1, 1)) {
          st.cw += 1;
          sim.set(key, st);
          healed += 1;
          done = true;
          break;
        }
      }
      if (done) break;
    }
    if (done) continue;
    for (const gid of comps) {
      const models: Dict[] = unit(state, gid).models ?? [];
      for (let idx = 0; idx < models.length; idx++) {
        const key = `${gid}:${idx}`;
        const m = models[idx];
        const st = stOf(key, m);
        if (!st.alive && m.position !== null && m.position !== undefined) {
          st.alive = true;
          st.cw = 1;
          sim.set(key, st);
          revived += 1;
          done = true;
          break;
        }
      }
      if (done) break;
    }
    if (!done) break;
  }
  for (const [key, st] of sim) {
    const cut = key.lastIndexOf(':');
    const uid = key.slice(0, cut);
    const idx = key.slice(cut + 1);
    diffs.push({ op: 'set', path: `units.${uid}.models.${idx}.current_wounds`, value: st.cw } as Change, { op: 'set', path: `units.${uid}.models.${idx}.alive`, value: st.alive } as Change);
  }
  return { diffs, healed, revived };
}

/** SMDetachmentsB.ai_decide (:731): always use the free Narthecis Gauntlet card. */
export function aiDecide(_player: number, _windowId: string, offers: Dict[], _ctx: Dict = {}): Dict {
  for (const o of offers) {
    if (gstr(o.stratagem_id ?? '') !== RULE_NARTHECIS) continue;
    for (const t of o.targets ?? []) return { use: true, stratagem_id: RULE_NARTHECIS, target_unit_id: gstr(t.unit_id), context: {}, name: 'NARTHECIS GAUNTLET' };
  }
  return {};
}

// ===========================================================================
// Registration
// ===========================================================================

/** Register the SMDetachmentsB hook implementations. */
export function registerSmDetachmentsB(codex: CodexHooks): CodexHooks {
  const S = 'SMDetachmentsB';
  codex.register('doctrine_extra_selections', (env, player, doctrine) => doctrineExtraSelections(env.state, player, doctrine), `${S}.doctrine_extra_selections`);
  codex.register('doctrine_extra_source', (env, player, doctrine) => doctrineExtraSource(env.state, player, doctrine), `${S}.doctrine_extra_source`);
  codex.register('charge_roll_bonus', (env, u) => chargeRollBonus(env.state, u), `${S}.charge_roll_bonus`);
  codex.register('can_ingress_first_round', (env, u) => canIngressFirstRound(env.state, u), `${S}.can_ingress_first_round`);
  codex.register('merge_attack_mods', (env, m, a, t, wp, melee) => void mergeAttackMods(env, m, a, t, wp, melee), `${S}.merge_attack_mods`);
  codex.register('ranged_damage_bonus', (env, shooter, wp) => rangedDamageBonus(env.state, shooter, wp), `${S}.ranged_damage_bonus`);
  codex.register('incoming_wound_penalty_source', (env, t, s, tough) => incomingWoundPenaltySource(env.state, t, s, tough), `${S}.incoming_wound_penalty_source`);
  codex.register('incoming_wound_penalty', (env, t, s, tough) => incomingWoundPenalty(env.state, t, s, tough), `${S}.incoming_wound_penalty`);
  codex.register('damage_minus', (env, t) => damageMinus(env.state, t), `${S}.damage_minus`);
  codex.register('full_range_rapid_fire', (env, a) => fullRangeRapidFire(env.state, a), `${S}.full_range_rapid_fire`);
  codex.register('scouts_distance', (env, u) => scoutsDistance(env.state, u), `${S}.scouts_distance`);
  codex.register('free_advance_reroll_source', (env, u) => freeAdvanceRerollSource(env.state, u), `${S}.free_advance_reroll_source`);
  codex.register('oc_bonus', (env, u) => ocBonus(env.state, u), `${S}.oc_bonus`);
  codex.register('battle_shock_reroll_source', (env, uid) => battleShockRerollSource(env.state, uid), `${S}.battle_shock_reroll_source`);
  codex.register('stratagem_cp_discount', (env, player, sid, target) => stratagemCpDiscount(env.state, player, sid, target), `${S}.stratagem_cp_discount`);
  codex.register('cp_discount_possible', (env, player, sid) => cpDiscountPossible(env.state, player, sid), `${S}.cp_discount_possible`);
  codex.register('record_cp_discount', (env, player, target, stratName) => recordCpDiscountHook(env, player, target, stratName), `${S}.record_cp_discount`);
  codex.register('redeploy_enhancement', (env, player) => redeployEnhancement(env.state, player), `${S}.redeploy_enhancement`);
  codex.register('on_phase_enter', (env, phase) => onPhaseEnter(env, phase), `${S}.on_phase_enter`);
  codex.register('is_rule_offer_id', (_env, sid) => isRuleOfferId(sid), `${S}.is_rule_offer_id`);
  codex.register('window_offers', (env, player, windowId, ctx) => windowOffers(env.state, player, windowId, ctx), `${S}.window_offers`);
  codex.register('phase_start_entries', (env, phase) => phaseStartEntries(env, phase), `${S}.phase_start_entries`);
  codex.register('use_rule_offer', (env, player, sid, target, ctx) => (isRuleOfferId(sid) ? useRuleOffer(env, player, sid, target, ctx) : undefined), `${S}.use_rule_offer`);
  return codex;
}
