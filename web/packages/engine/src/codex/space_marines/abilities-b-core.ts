// SMAbilitiesB.gd (scripts/codex/space_marines, WP-M4b), part 1 of 3: the
// constants, the name / membership gate, the usage ledgers, the Librarius
// budget and the shared helpers. Codex: Space Marines (11e) datasheet and
// wargear abilities of the M4b generic datasheets (Intercessor Squad,
// Incursor Squad, Scout Squad, Bladeguard Ancient, Captain in Gravis Armour,
// Chaplain, Heavy Intercessor Squad, Terminator Squad, Lieutenant, ...).
//
//   abilities-b-core.ts   this file (SMAbilitiesB.gd:1-560)
//   abilities-b-cards.ts  the activated abilities (cards in the window framework, :1194-1830)
//   abilities-b.ts        the passive engine hooks + the hook registration (:560-1193)
//
// Godot read GameState / RulesEngine / UnitAbilityManager / MissionManager
// through late-bound autoloads; here every function takes the HookEnv
// (env.state is the live state). Godot's in-place writes are returned as
// diffs. GameConstants.edition is always 11 (plan §10.1): `_edition_11()`
// guards are gone. Godot's prints / DebugLogger lines are logger calls;
// Common.game_log (the player Game Log) is core gameLog (logger line + game_log event).

import { psyPhaseNamesHave } from './abilities-a-core.ts';
import type { Change } from '../../core/diff.ts';
import type { Tx } from '../../core/tx.ts';
import { isOncePerBattleUsed, markOncePerBattleUsed } from '../../abilities/unit.ts';
import { foldSm } from '../../data/army/godot.ts';
import { wargearCount as wargearCountData } from '../../data/army/listbuild/sm-abilities-a.ts';
import { DATASHEETS as DATASHEETS_DATA } from '../../data/army/listbuild/sm-abilities-b.ts';
import { baseExtentPx, makeShape } from '../../geometry/bases.ts';
import type { GeomModel } from '../../geometry/bases.ts';
import { createTargetingMemo, hasLosToTargetUnit } from '../../rules/visibility.ts';
import type { HookEnv } from '../hooks.ts';
import { activePlayer, attachedGroupIds, battleRound, codexRollDice, currentPhase, gint, gstr, hasKeyword, headId, isBattleShocked, unit, unitName } from '../common.ts';
import type { Dict } from '../common.ts';
import { groupDistanceInches, groupHasKeyword, groupInObjectiveRange, isEngaged, isSmArmy, logInfo, noKeys, objectiveController, objectives } from '../astartes/common.ts';

export type { Dict };

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

export const PX_PER_INCH = 40.0;

// GameState.Phase mirror (:57-63).
export const PH_FORMATIONS = 0;
export const PH_COMMAND = 6;
export const PH_MOVEMENT = 7;
export const PH_SHOOTING = 8;
export const PH_CHARGE = 9;
export const PH_FIGHT = 10;

export const ST_IN_RESERVES = 7;
export const ST_UNDEPLOYED = 0;

export const KW_AA = 'ADEPTUS ASTARTES';

/** The M4b datasheets, folded (:69-75; the list-build port holds the same list). */
export const DATASHEETS: readonly string[] = DATASHEETS_DATA;
const DATASHEET_SET: ReadonlySet<string> = new Set(DATASHEETS);

/** slug -> FOLDED printed name (:78-129). */
export const NAMES: { readonly [slug: string]: string } = {
  bolter_discipline: 'bolter discipline',
  tactical_mainstay: 'tactical mainstay',
  divinator_class_auspexes: 'divinator class auspexes',
  haywire_mine: 'haywire mine',
  flexible_asset: 'flexible asset',
  raise_the_banner: 'raise the banner',
  deeds_of_legend: 'deeds of legend',
  strategic_acumen: 'strategic acumen',
  refuse_to_yield: 'refuse to yield',
  litany_of_hate: 'litany of hate',
  spiritual_leader: 'spiritual leader',
  unyielding_in_the_face_of_the_foe: 'unyielding in the face of the foe',
  teleport_homer: 'teleport homer',
  fury_of_the_first: 'fury of the first',
  demi_company_commander: 'demi company commander',
  tactical_precision: 'tactical precision',
  storm_shield: 'storm shield',
  targeted_intercession: 'targeted intercession',
  thunderstrike: 'thunderstrike',
  shattered_defences: 'shattered defences',
  chief_librarian: 'chief librarian',
  hood_of_hellfire: 'hood of hellfire',
  prescience: 'prescience',
  telepathic_assault: 'telepathic assault',
  reaping_tally: 'reaping tally',
  chameleoline_cloaks: 'chameleoline cloaks',
  special_issue_optics: 'special issue optics and ammunition',
  priority_target_acquisition: 'priority target acquisition',
  rites_of_thermal_appeasement: 'rites of thermal appeasement',
  close_quarters_firestorm: 'close quarters firestorm',
  lord_of_the_pyroclasts: 'lord of the pyroclasts',
  unto_the_anvil: 'unto the anvil',
  rampart: 'rampart',
  icon_of_obstinacy: 'icon of obstinacy',
  assault_ramp: 'assault ramp',
  wrath_of_the_machine_spirit: 'wrath of the machine spirit',
  veteran_marksmen: 'veteran marksmen',
  librarian: 'librarian',
  psychic_hood: 'psychic hood',
  veil_of_time: 'veil of time',
  force_dome: 'force dome',
  targeter_optics: 'targeter optics',
  siege_captain: 'siege captain',
  signum_array: 'signum array',
  rapid_disembarkation: 'rapid disembarkation',
  orbital_comms_array: 'orbital comms array',
  shield_dome: 'shield dome',
  never_shall_the_standard_fall: 'never shall the standard fall',
  suppression_fire: 'suppression fire',
  tactical_fluidity: 'tactical fluidity',
};

/** slug -> printed name (:132-158; cards, logs, the UnitAbilityManager once-per-battle key). */
export const DISPLAY: { readonly [slug: string]: string } = {
  bolter_discipline: 'Bolter Discipline', tactical_mainstay: 'Tactical Mainstay',
  divinator_class_auspexes: 'Divinator-class Auspexes', haywire_mine: 'Haywire Mine',
  flexible_asset: 'Flexible Asset', raise_the_banner: 'Raise the Banner',
  deeds_of_legend: 'Deeds of Legend', strategic_acumen: 'Strategic Acumen',
  refuse_to_yield: 'Refuse to Yield', litany_of_hate: 'Litany of Hate',
  spiritual_leader: 'Spiritual Leader', unyielding_in_the_face_of_the_foe: 'Unyielding in the Face of the Foe',
  teleport_homer: 'Teleport Homer', fury_of_the_first: 'Fury of the First',
  demi_company_commander: 'Demi-company Commander', tactical_precision: 'Tactical Precision',
  storm_shield: 'Storm Shield', targeted_intercession: 'Targeted Intercession',
  thunderstrike: 'Thunderstrike', shattered_defences: 'Shattered Defences',
  chief_librarian: 'Chief Librarian', hood_of_hellfire: 'Hood of Hellfire',
  prescience: 'Prescience', telepathic_assault: 'Telepathic Assault',
  reaping_tally: 'Reaping Tally', chameleoline_cloaks: 'Chameleoline Cloaks',
  special_issue_optics: 'Special-issue Optics and Ammunition',
  priority_target_acquisition: 'Priority Target Acquisition',
  rites_of_thermal_appeasement: 'Rites of Thermal Appeasement',
  close_quarters_firestorm: 'Close-quarters Firestorm', lord_of_the_pyroclasts: 'Lord of the Pyroclasts',
  unto_the_anvil: 'Unto the Anvil', rampart: 'Rampart', icon_of_obstinacy: 'Icon of Obstinacy',
  assault_ramp: 'Assault Ramp', wrath_of_the_machine_spirit: 'Wrath of the Machine Spirit',
  veteran_marksmen: 'Veteran Marksmen', librarian: 'Librarian', psychic_hood: 'Psychic Hood',
  veil_of_time: 'Veil of Time', force_dome: 'Force Dome', targeter_optics: 'Targeter Optics',
  siege_captain: 'Siege Captain', signum_array: 'Signum Array',
  rapid_disembarkation: 'Rapid Disembarkation', orbital_comms_array: 'Orbital Comms Array',
  shield_dome: 'Shield Dome', never_shall_the_standard_fall: 'Never Shall the Standard Fall',
  suppression_fire: 'Suppression Fire', tactical_fluidity: 'Tactical Fluidity',
};

/** Wargear abilities (:163): the datasheet carries them only with the wargear. */
export const WARGEAR_ABILITIES: { readonly [slug: string]: string } = { storm_shield: 'Storm Shield', orbital_comms_array: 'Orbital Comms Array', shield_dome: 'Shield Dome' };

// --- flags (:166-196) ---------------------------------------------------------
export const F_PHASE_USES = 'sm11e_ab_phase_uses';
export const F_ROUND_USES = 'sm11e_ab_round_uses';
export const F_TURN_USES = 'sm11e_ab_turn_uses';
export const F_SCANNED = 'sm11e_ab_scanned';
export const F_SHATTERED = 'sm11e_ab_shattered';
export const F_SIGNUM = 'sm11e_ab_signum';
export const F_SUPPRESSED = 'sm11e_ab_suppressed';
export const F_OPTICS_COVER = 'sm11e_ab_optics_cover';
export const F_OPTICS_DET = 'sm11e_ab_optics_det';
export const F_INSV = 'sm11e_ab_insv';
export const M_INSV = 'sm11e_insv';
export const F_PRESCIENCE = 'sm11e_ab_prescience';
export const F_VEIL = 'sm11e_ab_veil';
export const F_HOMER = 'sm11e_ab_homer';
export const F_HOMER_DONE = 'sm11e_ab_homer_decided';
export const F_ACUMEN = 'sm11e_ab_acumen';
export const F_UNIT_DOCTRINE = 'sw11e_doctrine';
export const F_UNIT_DOCTRINE_EXPIRES = 'sw11e_doctrine_expires_player';
export const F_PSY_ROUND = 'sw11e_psy_round';
export const F_PSY_USED = 'sw11e_psy_used';
export const F_PSY_PHASE = 'sw11e_psy_phase';
export const F_PSY_PHASE_NAMES = 'sw11e_psy_phase_names';
/** Army-level ledger on players[p]: {slug: true} (once per battle, per army). */
export const ARMY_USES = 'sm11e_ab_army_uses';
export const M_LIST = 'sm11e_ab_list';

export const SID_PREFIX = 'sm11e_ab_b_';

export const DIVINATOR_RANGE_IN = 18.0;
export const HAYWIRE_RANGE_IN = 6.0;
export const SPIRITUAL_RANGE_IN = 6.0;
export const FURY_RANGE_IN = 9.0;
export const FIRESTORM_RANGE_IN = 9.0;
export const PRIORITY_RANGE_IN = 12.0;
export const WRATH_RANGE_IN = 12.0;
export const TELEPATHIC_RANGE_IN = 24.0;
export const OPTICS_RANGE_IN = 24.0;
export const SIGNUM_RANGE_IN = 18.0;
export const HOMER_SETUP_IN = 3.0;
export const HOMER_REMOVE_IN = 1.0;
export const CHAMELEOLINE_DETECTION_IN = -3.0;
export const OPTICS_DETECTION_IN = 6.0;
export const FLUIDITY_FALL_BACK_IN = 6.0;

/** Librarius: psyker level of the datasheet abilities that grant one (:214). */
export const PSYKER_LEVEL_ABILITIES: { readonly [k: string]: number } = { 'chief librarian': 3, librarian: 1 };
/** Psychic level of each psychic ability (:216). */
export const PSYCHIC_LEVELS: { readonly [k: string]: number } = { prescience: 2, telepathic_assault: 1, veil_of_time: 1, force_dome: 1 };

// ===========================================================================
// Names / membership (:221-347)
// ===========================================================================

/** SMAbilitiesB.fold (:226): the SWAbilities11e fold (data/army/godot.ts foldSm). */
export const fold = foldSm;

/** SMAbilitiesB._ability_name (:244). */
export function abilityName(ab: unknown): string {
  if (typeof ab === 'string') return ab;
  if (isDict(ab)) return gstr(ab.name ?? '');
  return '';
}

/** SMAbilitiesB.is_m4b_unit (:255): an M4b datasheet in a Space Marine army. */
export function isM4bUnit(env: HookEnv, u: Dict): boolean {
  if (!isDict(u) || noKeys(u)) return false;
  if (!DATASHEET_SET.has(fold(gstr(dictOr(u.meta).name ?? '')))) return false;
  return isSmArmy(env.state, gint(u.owner, 0));
}

/** SMAbilitiesB.wargear_count (:263) = SMAbilitiesA.wargear_count (data layer port). */
export const wargearCount = wargearCountData;

/** SMAbilitiesB.has (:281): the datasheet lists the ability (or the wargear) and the rules apply. */
export function has(env: HookEnv, u: Dict, slug: string): boolean {
  const want = NAMES[slug] ?? '';
  if (want === '' || !isDict(u) || noKeys(u) || !isM4bUnit(env, u)) return false;
  for (const ab of dictOr(u.meta).abilities ?? []) if (fold(abilityName(ab)) === want) return true;
  if (Object.hasOwn(WARGEAR_ABILITIES, slug) && wargearCount(u, WARGEAR_ABILITIES[slug]) > 0) return true;
  return false;
}

export function hasId(env: HookEnv, unitId: string, slug: string): boolean {
  return has(env, unit(env.state, unitId), slug);
}

export function display(slug: string): string {
  return DISPLAY[slug] ?? slug;
}

export function group(env: HookEnv, unitId: string): string[] {
  return attachedGroupIds(env.state, unitId);
}

export function head(env: HookEnv, unitId: string): string {
  return headId(env.state, unitId);
}

/** SMAbilitiesB.group_holder (:305): the first component of the (Attached) unit with `slug`, or "". */
export function groupHolder(env: HookEnv, unitId: string, slug: string): string {
  if (unitId === '') return '';
  for (const gid of group(env, unitId)) if (hasId(env, gid, slug)) return gid;
  return '';
}

export function groupHas(env: HookEnv, unitId: string, slug: string): boolean {
  return groupHolder(env, unitId, slug) !== '';
}

export function uidOf(u: Dict): string {
  return gstr(u?.id ?? '');
}

/** SMAbilitiesB._gflag (:321): the flag on any component (undefined when none has it). */
export function gflag(env: HookEnv, unitId: string, flag: string): unknown {
  for (const gid of group(env, unitId)) {
    const f = dictOr(unit(env.state, gid).flags);
    if (Object.hasOwn(f, flag)) return f[flag];
  }
  return undefined;
}

export function groupShocked(env: HookEnv, unitId: string): boolean {
  for (const gid of group(env, unitId)) if (isBattleShocked(unit(env.state, gid))) return true;
  return false;
}

export function groupCharged(env: HookEnv, unitId: string): boolean {
  for (const gid of group(env, unitId)) if (Boolean(dictOr(unit(env.state, gid).flags).charged_this_turn ?? false)) return true;
  return false;
}

export const phase = (env: HookEnv): number => currentPhase(env.state);
export const round = (env: HookEnv): number => battleRound(env.state);
export const phaseKey = (env: HookEnv): string => `${round(env)}:${activePlayer(env.state)}:${phase(env)}`;
export const turnKey = (env: HookEnv): string => `${round(env)}:${activePlayer(env.state)}`;

/** SMAbilitiesB._dist (:358): Attached-unit edge-to-edge inches. */
export function dist(env: HookEnv, aId: string, bId: string): number {
  return groupDistanceInches(env.state, aId, bId);
}

/** SMAbilitiesB._visible (:361): RulesEngine._has_los_to_target_unit between the heads. */
export function visible(env: HookEnv, fromId: string, toId: string): boolean {
  return hasLosToTargetUnit(head(env, fromId), head(env, toId), env.state, { memo: createTargetingMemo(), env });
}

export function engaged(env: HookEnv, unitId: string): boolean {
  for (const gid of group(env, unitId)) if (isEngaged(env.state, gid)) return true;
  return false;
}

export function isMv(env: HookEnv, unitId: string): boolean {
  return groupHasKeyword(env.state, unitId, 'MONSTER') || groupHasKeyword(env.state, unitId, 'VEHICLE');
}

/** StableSort.sort(arr, less) == a stable sort (scripts/util/StableSort.gd). */
export function stableSort<T>(arr: T[], less: (a: T, b: T) => boolean): T[] {
  return arr.sort((a, b) => (less(a, b) ? -1 : less(b, a) ? 1 : 0));
}

export function sortedByDistance(env: HookEnv, fromId: string, ids: string[]): string[] {
  return stableSort([...ids], (a, b) => dist(env, fromId, a) < dist(env, fromId, b));
}

/** SMAbilitiesB._unit_options (:387). */
export function unitOptions(env: HookEnv, ids: string[], prompt: string): Dict {
  return { kind: 'unit', prompt, options: ids.map((uid) => ({ id: uid, label: groupLabelOf(env, uid) })) };
}

/** SWCommon.group_label. */
export function groupLabelOf(env: HookEnv, unitId: string): string {
  const h = head(env, unitId);
  const chars: unknown[] = dictOr(unit(env.state, h).attachment_data).attached_characters ?? [];
  if (chars.length === 0) return unitName(env.state, h);
  return [unitName(env.state, h), ...chars.map((c) => unitName(env.state, gstr(c)))].join(' + ');
}

/** SMAbilitiesB._log (:396). */
export function log(env: HookEnv | null | undefined, msg: string): void {
  logInfo(env, `SMAbilitiesB: ${msg}`);
}

/** GDScript str(Array) of strings: ["a", "b"]. */
export function gdStrArray(a: readonly unknown[]): string {
  return `[${a.map((x) => (typeof x === 'string' ? `"${x}"` : String(x))).join(', ')}]`;
}

/** Objectives the (Attached) unit is within range of (:400). */
export function objectivesInRange(env: HookEnv, unitId: string): string[] {
  const out: string[] = [];
  for (const obj of objectives(env.state)) if (groupInObjectiveRange(env.state, unitId, obj)) out.push(gstr(dictOr(obj).id ?? ''));
  return out;
}

/** "This unit is controlling an objective" (:409): within range of an objective its army controls. */
export function controlledObjectivesInRange(env: HookEnv, unitId: string): string[] {
  const owner = gint(unit(env.state, unitId).owner, 0);
  return objectivesInRange(env, unitId).filter((oid) => objectiveController(env.state, oid) === owner);
}

// ===========================================================================
// Usage limits (:419-473)
// ===========================================================================

/** UnitAbilityManager.is_once_per_battle_used(holder, display(slug)). */
export function usedInBattle(env: HookEnv, holderId: string, slug: string): boolean {
  return isOncePerBattleUsed(env.state, holderId, display(slug));
}

/** A Tx that records nothing: markOncePerBattleUsed's diffs are returned instead. */
const NO_TX = { apply(): void {} } as unknown as Tx;

/**
 * SMAbilitiesB._mark_battle_use (:428): UnitAbilityManager.mark_once_per_battle_used.
 * Godot wrote the manager in place; here the diffs (state.unit_ability_manager +
 * its ledgers) are returned for the caller to include in its result.
 */
export function markBattleUseDiffs(env: HookEnv, holderId: string, slug: string): Change[] {
  return markOncePerBattleUsed(env.state, NO_TX, holderId, display(slug));
}

function uses(env: HookEnv, holderId: string, flag: string): Dict {
  return dictOr(dictOr(unit(env.state, holderId).flags)[flag]);
}

export function usedThisPhase(env: HookEnv, holderId: string, slug: string): boolean {
  return gstr(uses(env, holderId, F_PHASE_USES)[slug] ?? '') === phaseKey(env);
}

export function phaseUseDiff(env: HookEnv, holderId: string, slug: string): Change {
  return { op: 'set', path: `units.${holderId}.flags.${F_PHASE_USES}`, value: { ...uses(env, holderId, F_PHASE_USES), [slug]: phaseKey(env) } } as Change;
}

export function usedThisRound(env: HookEnv, holderId: string, slug: string): boolean {
  return gint(uses(env, holderId, F_ROUND_USES)[slug] ?? -1, -1) === round(env);
}

export function roundUseDiff(env: HookEnv, holderId: string, slug: string): Change {
  return { op: 'set', path: `units.${holderId}.flags.${F_ROUND_USES}`, value: { ...uses(env, holderId, F_ROUND_USES), [slug]: round(env) } } as Change;
}

export function usedThisTurn(env: HookEnv, holderId: string, slug: string): boolean {
  return gstr(uses(env, holderId, F_TURN_USES)[slug] ?? '') === turnKey(env);
}

export function turnUseDiff(env: HookEnv, holderId: string, slug: string): Change {
  return { op: 'set', path: `units.${holderId}.flags.${F_TURN_USES}`, value: { ...uses(env, holderId, F_TURN_USES), [slug]: turnKey(env) } } as Change;
}

function armyUses(env: HookEnv, player: number): Dict {
  return dictOr(dictOr(dictOr(env.state.players)[String(player)])[ARMY_USES]);
}

/** (Once per battle, per army.) */
export function armyUsedInBattle(env: HookEnv, player: number, slug: string): boolean {
  return Boolean(armyUses(env, player)[slug] ?? false);
}

export function armyUseDiff(env: HookEnv, player: number, slug: string): Change {
  return { op: 'set', path: `players.${player}.${ARMY_USES}`, value: { ...armyUses(env, player), [slug]: true } } as Change;
}

// ===========================================================================
// LIBRARIUS (:476-560)
// ===========================================================================

/** SMAbilitiesB.is_budgeted_psyker (:485). */
export function isBudgetedPsyker(env: HookEnv, u: Dict): boolean {
  return isM4bUnit(env, u) && hasKeyword(u, KW_AA) && hasKeyword(u, 'PSYKER');
}

/** SMAbilitiesB.psyker_level (:488). */
export function psykerLevel(env: HookEnv, u: Dict): number {
  let level = 0;
  for (const ab of dictOr(u?.meta).abilities ?? []) {
    const n = abilityName(ab);
    const m = /psyker\s+level\s+(\d+)/i.exec(n);
    if (m) {
      level = Math.max(level, parseInt(m[1], 10));
      continue;
    }
    const base = fold(n);
    if (Object.hasOwn(PSYKER_LEVEL_ABILITIES, base)) level = Math.max(level, PSYKER_LEVEL_ABILITIES[base]);
  }
  if (level === 0 && isBudgetedPsyker(env, u)) level = 1; // "a psyker level of 1 or higher"
  return level;
}

export function psychicLevel(slug: string): number {
  return PSYCHIC_LEVELS[slug] ?? 1;
}

export function psychicLevelsUsed(env: HookEnv, u: Dict): number {
  const flags = dictOr(u?.flags);
  if (gint(flags[F_PSY_ROUND] ?? -1, -1) !== round(env)) return 0;
  return gint(flags[F_PSY_USED], 0);
}

export interface LibrariusCheckB {
  ok: boolean;
  reason: string;
  level: number;
  used: number;
  cost: number;
}

/** SMAbilitiesB.librarius_can_use (:513): {ok, reason, level, used, cost}. */
export function librariusCanUse(env: HookEnv, unitId: string, slug: string): LibrariusCheckB {
  const u = unit(env.state, unitId);
  const cost = psychicLevel(slug);
  if (Object.keys(u).length === 0 || !isBudgetedPsyker(env, u)) return { ok: false, reason: 'not a PSYKER unit', level: 0, used: 0, cost };
  const level = psykerLevel(env, u);
  const used = psychicLevelsUsed(env, u);
  const flags = dictOr(u.flags);
  const phaseNames = flags[F_PSY_PHASE_NAMES];
  // GODOT DEFECT Z5-A2 (copied; fixed with !godotDefectOn in psyPhaseNamesHave): slug vs SWCommon power key
  if (gstr(flags[F_PSY_PHASE] ?? '') === phaseKey(env) && Array.isArray(phaseNames) && psyPhaseNamesHave(env.state, phaseNames, slug)) {
    return { ok: false, level, used, cost, reason: `${unitName(env.state, unitId)} has already used ${display(slug)} this phase` };
  }
  if (used + cost > level) {
    return {
      ok: false,
      level,
      used,
      cost,
      reason: `Librarius: ${unitName(env.state, unitId)} (psyker level ${level}) has used ${used} psychic level${used === 1 ? '' : 's'} this battle round — ${display(slug)} (psychic level ${cost}) would exceed it`,
    };
  }
  return { ok: true, reason: '', level, used, cost };
}

/** SMAbilitiesB.librarius_record (:532): the budget + once-per-phase diffs. */
export function librariusRecord(env: HookEnv, unitId: string, slug: string): Change[] {
  const u = unit(env.state, unitId);
  if (Object.keys(u).length === 0) return [];
  const used = psychicLevelsUsed(env, u) + psychicLevel(slug);
  const flags = dictOr(u.flags);
  let names: unknown[] = [];
  if (gstr(flags[F_PSY_PHASE] ?? '') === phaseKey(env)) names = [...(Array.isArray(flags[F_PSY_PHASE_NAMES]) ? flags[F_PSY_PHASE_NAMES] : [])];
  names.push(slug);
  log(env, `Librarius — ${unitId} used ${display(slug)} (psychic level ${psychicLevel(slug)}): ${used}/${psykerLevel(env, u)} psyker level spent this battle round`);
  return [
    { op: 'set', path: `units.${unitId}.flags.${F_PSY_ROUND}`, value: round(env) },
    { op: 'set', path: `units.${unitId}.flags.${F_PSY_USED}`, value: used },
    { op: 'set', path: `units.${unitId}.flags.${F_PSY_PHASE}`, value: phaseKey(env) },
    { op: 'set', path: `units.${unitId}.flags.${F_PSY_PHASE_NAMES}`, value: names },
  ] as Change[];
}

/** SMAbilitiesB._psychic_ready (:551). */
export function psychicReady(env: HookEnv, holderId: string, slug: string): boolean {
  if (!librariusCanUse(env, holderId, slug).ok) return false;
  return !groupShocked(env, holderId);
}

/** SWCommon.roll_dice(count, sides): one RulesEngine.make_rng() per call. */
export function rollDice(env: HookEnv, count: number, sides = 6): number[] {
  return codexRollDice(env.ctx.seeds.make(), count, sides);
}

/** SMAbilitiesB._psychic_roll (:556): the D6 (a 1: battle-shocked) + the budget diffs. */
export function psychicRoll(env: HookEnv, holderId: string, slug: string): { roll: number; diffs: Change[]; note: string } {
  const roll = rollDice(env, 1)[0];
  const diffs = librariusRecord(env, holderId, slug);
  let note = `psychic roll ${roll}`;
  if (roll === 1) {
    for (const gid of group(env, holderId)) diffs.push({ op: 'set', path: `units.${gid}.flags.battle_shocked`, value: true } as Change);
    note += ' — a 1: the unit is battle-shocked';
  }
  return { roll, diffs, note };
}

/** SMAbilitiesB._model_radius_px (:1430): Measurement.base_extent_px. */
export function modelRadiusPx(m: Dict): number {
  return baseExtentPx(makeShape(m as GeomModel));
}
