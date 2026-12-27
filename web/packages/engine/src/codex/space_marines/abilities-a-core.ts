// SMAbilitiesA.gd (scripts/codex/space_marines, 2307 lines), part 1 of 2:
// names / membership, usage limits, Librarius budget, the passive combat
// modifiers, the defensive / movement / misc passive hooks, Power of the
// Machine Spirit, the stratagem overrides, Teleport Homer, transports and the
// phase-transition expiry (SMAbilitiesA.gd:1-1426). The activated ability
// cards (:1428-2307) are in abilities-a-cards.ts.
//
// Codex: Space Marines (11e), DATASHEET and WARGEAR abilities of the 29
// generic datasheets of work package M4a. Gate (SM-D1): the unit lists the
// ability, its datasheet is one of the 29, and it belongs to a Space Marine
// army (isSmArmy).
//
// Port notes:
//   - Godot read GameState globally; every function takes the state (or the
//     HookEnv when it needs the context: dice, logger, codex hooks).
//   - Godot's in-place writes (on_phase_transition, record_cp_discount,
//     assault_disembark_off_diffs, UnitAbilityManager once-per-battle marks)
//     return diffs here.
//   - The static `_machine_spirit_used` ledger is phase_state.codex.machine_spirit_used
//     (src/codex/ledgers.ts), keyed "<head>|<phase_key>|<hit|wound>" as in Godot.
//   - Dice: SWCommon.roll_dice (one RulesEngine.make_rng() per call) is
//     codexRollDice(ctx.seeds.make(), n, sides).
//   - Godot prints / DebugLogger become ctx.logger calls; GameEventLog lines
//     (player-facing) are core gameLog (logger line + game_log event).

import { librariusPowerKey } from '../astartes/common.ts';
import { godotDefectOn } from '../../engine/defects.ts';
import { gameLog } from '../../core/game-log.ts';
import type { Change } from '../../core/diff.ts';
import { getUnitWeapons } from '../../data/loadout/stamping.ts';
import { baseExtentPx, makeShape } from '../../geometry/bases.ts';
import type { GeomModel } from '../../geometry/bases.ts';
import { piecesModelWithin } from '../../geometry/terrain.ts';
import { geomModel as missionGeomModel, stateTerrainPieces } from '../../missions/util.ts';
import { createTargetingMemo, hasLosToTargetUnit } from '../../rules/visibility.ts';
import { getWeaponProfile } from '../../weapons/catalog.ts';
import type { HookEnv } from '../hooks.ts';
import { ledgerHas, ledgerSetDiffs } from '../ledgers.ts';
import {
  activePlayer,
  attachedGroupIds,
  battleRound,
  codexRollDice,
  currentPhase,
  gbool,
  gint,
  gstr,
  hasKeyword,
  headId as commonHeadId,
  isAlive,
  isBattleShocked,
  setFlagDiffs,
  unit,
  unitDistanceInches,
  unitName,
  units,
} from '../common.ts';
import type { Dict } from '../common.ts';
import {
  DOCTRINES,
  enemyHeads,
  groupDistanceInches,
  groupHasKeyword,
  isEngaged,
  isOnBattlefield,
  isSmArmy,
  loadoutOf,
  flagHolders,
} from '../astartes/common.ts';

export type { Dict };

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const arrOr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const has_ = (o: Dict, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

export const PX_PER_INCH = 40.0;

// GameState.Phase mirror.
export const PH_FORMATIONS = 0;
export const PH_DEPLOYMENT = 1;
export const PH_COMMAND = 6;
export const PH_MOVEMENT = 7;
export const PH_SHOOTING = 8;
export const PH_CHARGE = 9;
export const PH_FIGHT = 10;

export const ST_UNDEPLOYED = 0;
export const ST_IN_RESERVES = 7;

export const KW_AA = 'ADEPTUS ASTARTES';

/** SMAbilitiesA.gd:63 DATASHEETS (folded names). */
export const DATASHEETS: readonly string[] = [
  'apothecary biologis', 'land raider', 'land raider crusader', 'bladeguard veteran squad',
  'captain', 'lieutenant with combi weapon', 'librarian in terminator armour',
  'captain with jump pack', 'firestrike servo turrets', 'drop pod', 'ballistus dreadnought',
  'chaplain on bike', 'chaplain with jump pack', 'storm speeder hammerstrike',
  'chaplain in terminator armour', 'terminator assault squad', 'librarian in phobos armour',
  'storm speeder hailstrike', 'inceptor squad', 'infernus squad', 'iron father feirros',
  'infiltrator squad', 'captain in terminator armour', 'brutalis dreadnought',
  'roboute guilliman', 'thunderhawk gunship', 'techmarine',
  'vanguard veteran squad with jump packs', 'invictor tactical warsuit',
];

/** SMAbilitiesA.gd:76 NAMES: slug -> FOLDED printed ability name. */
export const NAMES: { readonly [slug: string]: string } = {
  vivispectral_analysis_targeting: 'vivispectral analysis targeting',
  assault_ramp: 'assault ramp',
  power_of_the_machine_spirit: 'power of the machine spirit',
  fury_of_the_machine_spirit: 'fury of the machine spirit',
  bladeguard: 'bladeguard',
  strategic_acumen: 'strategic acumen',
  finest_hour: 'finest hour',
  relic_shield: 'relic shield',
  priority_target_identified: 'priority target identified',
  evade_and_survive: 'evade and survive',
  librarian: 'librarian',
  psychic_hood: 'psychic hood',
  might_of_heroes: 'might of heroes',
  thunderous_force: 'thunderous force',
  angels_wrath: 'angels wrath',
  sentinel_protocols: 'sentinel protocols',
  drop_pod_assault: 'drop pod assault',
  deployment_complete: 'deployment complete',
  ballistus_strike: 'ballistus strike',
  litany_of_hate: 'litany of hate',
  catechism_of_fire: 'catechism of fire',
  exhortation_of_rage: 'exhortation of rage',
  hammerstrike: 'hammerstrike',
  zealous_fortitude: 'zealous fortitude',
  teleport_homer: 'teleport homer',
  terminatus_assault: 'terminatus assault',
  storm_shield: 'storm shield',
  shrouding: 'shrouding',
  soul_sight: 'soul sight',
  hailstrike: 'hailstrike',
  meteoric_descent: 'meteoric descent',
  parabolic_jetleap: 'parabolic jetleap',
  driven_from_cover: 'driven from cover',
  master_of_the_forge: 'master of the forge',
  rites_of_tempering: 'rites of tempering',
  iron_father: 'iron father',
  omni_scramblers: 'omni scramblers',
  helix_gauntlet: 'helix gauntlet',
  unstoppable_valour: 'unstoppable valour',
  brutalis_charge: 'brutalis charge',
  codex_adept: 'codex adept',
  primarch_of_the_xiii: 'primarch of the xiii',
  author_of_the_codex: 'author of the codex',
  leader_of_astartes: 'leader of astartes',
  aerial_assault: 'aerial assault',
  thunderhawk_cluster_bombs: 'thunderhawk cluster bombs',
  techmarine: 'techmarine',
  blessings_of_the_omnissiah: 'blessings of the omnissiah',
  vanguard_assault: 'vanguard assault',
  combat_shield: 'combat shield',
  forward_assault_warsuit: 'forward assault warsuit',
};

/** SMAbilitiesA.gd:131 DISPLAY: slug -> printed name. */
export const DISPLAY: { readonly [slug: string]: string } = {
  vivispectral_analysis_targeting: 'Vivispectral Analysis Targeting', assault_ramp: 'Assault Ramp',
  power_of_the_machine_spirit: 'Power of the Machine Spirit', fury_of_the_machine_spirit: 'Fury of the Machine Spirit',
  bladeguard: 'Bladeguard', strategic_acumen: 'Strategic Acumen', finest_hour: 'Finest Hour',
  relic_shield: 'Relic Shield', priority_target_identified: 'Priority Target Identified',
  evade_and_survive: 'Evade and Survive', librarian: 'Librarian', psychic_hood: 'Psychic Hood',
  might_of_heroes: 'Might of Heroes', thunderous_force: 'Thunderous Force', angels_wrath: "Angel's Wrath",
  sentinel_protocols: 'Sentinel Protocols', drop_pod_assault: 'Drop Pod Assault',
  deployment_complete: 'Deployment Complete', ballistus_strike: 'Ballistus Strike',
  litany_of_hate: 'Litany of Hate', catechism_of_fire: 'Catechism of Fire',
  exhortation_of_rage: 'Exhortation of Rage', hammerstrike: 'Hammerstrike',
  zealous_fortitude: 'Zealous Fortitude', teleport_homer: 'Teleport Homer',
  terminatus_assault: 'Terminatus Assault', storm_shield: 'Storm Shield', shrouding: 'Shrouding',
  soul_sight: 'Soul Sight', hailstrike: 'Hailstrike', meteoric_descent: 'Meteoric Descent',
  parabolic_jetleap: 'Parabolic Jetleap', driven_from_cover: 'Driven from Cover',
  master_of_the_forge: 'Master of the Forge', rites_of_tempering: 'Rites of Tempering',
  iron_father: 'Iron Father', omni_scramblers: 'Omni-scramblers', helix_gauntlet: 'Helix Gauntlet',
  unstoppable_valour: 'Unstoppable Valour', brutalis_charge: 'Brutalis Charge',
  codex_adept: 'Codex Adept', primarch_of_the_xiii: 'Primarch of the XIII',
  author_of_the_codex: 'Author of the Codex', leader_of_astartes: 'Leader of Astartes',
  aerial_assault: 'Aerial Assault', thunderhawk_cluster_bombs: 'Thunderhawk Cluster Bombs',
  techmarine: 'Techmarine', blessings_of_the_omnissiah: 'Blessings of the Omnissiah',
  vanguard_assault: 'Vanguard Assault', combat_shield: 'Combat Shield',
  forward_assault_warsuit: 'Forward Assault Warsuit',
};

// --- flags (sm11e_aba_*), SMAbilitiesA.gd:160-199 -------------------------------
export const F_PHASE_USES = 'sm11e_aba_phase_uses';
export const F_TURN_USES = 'sm11e_aba_turn_uses';
export const F_BLADEGUARD = 'sm11e_aba_bladeguard';
export const F_FINEST_HOUR = 'sm11e_aba_finest_hour';
export const F_MIGHT = 'sm11e_aba_might_of_heroes';
export const F_THUNDEROUS = 'sm11e_aba_thunderous_force';
export const F_SHROUDED = 'sm11e_aba_shrouding';
export const F_SOUL_SIGHT = 'sm11e_aba_soul_sight';
export const F_DRIVEN = 'sm11e_aba_driven';
export const F_CATECHISM = 'sm11e_aba_catechism';
export const F_DETECTED = 'sm11e_aba_detected';
export const F_BLESSED = 'sm11e_aba_blessed';
export const F_BLESS_PHASE = 'sm11e_aba_bless_phase';
export const F_MARK = 'sm11e_aba_mark';
export const F_MARK_DONE = 'sm11e_aba_mark_round1';
export const F_ACUMEN = 'sm11e_aba_acumen';
export const F_AUTHOR = 'sm11e_aba_author';
export const F_EXTRA_MINE = 'sm11e_aba_extra';
export const F_ASSAULT_RAMP = 'sm11e_aba_assault_ramp';
export const F_AERIAL = 'sm11e_aba_aerial';
export const F_DROP_POD_LANDED = 'sm11e_aba_drop_pod_landed';
export const F_DROP_POD_DISEMBARK = 'sm11e_aba_drop_pod_disembark';
export const F_SENTINEL = 'sm11e_aba_sentinel';
export const F_HOMER = 'sm11e_aba_homer';
export const F_HOMER_DONE = 'sm11e_aba_homer_decided';
export const F_HOMER_ACTIVE = 'sm11e_aba_homer_active';
export const F_UNIT_DOCTRINE = 'sw11e_doctrine';
export const F_UNIT_DOCTRINE_EXPIRES = 'sw11e_doctrine_expires_player';
export const F_DOCTRINE_EXTRA = 'sw11e_doctrine_extra';
export const F_PSY_ROUND = 'sw11e_psy_round';
export const F_PSY_USED = 'sw11e_psy_used';
export const F_PSY_PHASE = 'sw11e_psy_phase';
export const F_PSY_PHASE_NAMES = 'sw11e_psy_phase_names';
export const M_SHIELD = 'sw11e_shield';
export const M_RELIC = 'sm11e_relic_shield';
export const M_COMBAT_SHIELD = 'sm11e_combat_shield';
export const ARMY_STATE = 'sm11e_aba_army';
export const FK_PRIORITY = 'sm11e_aba_priority_target';

export const SID_PREFIX = 'sm11e_ab_a_';

export const FURY_RANGE_IN = 12.0;
export const BALLISTUS_RANGE_IN = 24.0;
export const THUNDEROUS_RANGE_IN = 6.0;
export const EVADE_RANGE_IN = 8.0;
export const OMNI_RANGE_IN = 18.0;
export const DETECTION_BONUS_IN = 3.0;
export const BLESS_RANGE_IN = 3.0;
export const LONE_OP_RANGE_IN = 3.0;
export const PRIMARCH_RANGE_IN = 6.0;
export const AUTHOR_RANGE_IN = 12.0;
export const HOMER_SETUP_IN = 3.0;
export const HOMER_ENEMY_IN = 1.0;
export const DROP_POD_ENEMY_IN = 8.0;

export const PSYKER_LEVEL_ABILITIES: { readonly [k: string]: number } = { librarian: 1 };
export const PSYCHIC_LEVELS: { readonly [k: string]: number } = { might_of_heroes: 1, thunderous_force: 1, shrouding: 1, soul_sight: 1 };
export const PSYCHIC_SLUGS: readonly string[] = ['might_of_heroes', 'thunderous_force', 'shrouding', 'soul_sight'];

// ===========================================================================
// Names / membership (SMAbilitiesA.gd:244-380)
// ===========================================================================

/** SMAbilitiesA.fold (:247): lower case, apostrophes removed, "(…)" dropped, non-alphanumerics -> one space. */
function foldUncached(name: string): string {
  let s = name.trim();
  const p = s.indexOf('(');
  if (p > 0) s = s.slice(0, p);
  s = s.toLowerCase().replace(/\u2019/g, '').replace(/\u2018/g, '').replace(/'/g, '');
  let out = '';
  for (const c of s) {
    const code = c.codePointAt(0)!;
    out += (code >= 97 && code <= 122) || (code >= 48 && code <= 57) ? c : ' ';
  }
  while (out.includes('  ')) out = out.replace(/ {2}/g, ' ');
  return out.trim();
}

const FOLD_MEMO = new Map<string, string>();
/** fold, memoized (a pure string function on the few names a game has; perf: the ability tests fold on every query). */
export function fold(name: string): string {
  const key = name;
  let v = FOLD_MEMO.get(key);
  if (v === undefined) {
    v = foldUncached(name);
    if (FOLD_MEMO.size >= 8192) FOLD_MEMO.clear();
    FOLD_MEMO.set(key, v);
  }
  return v;
}

/** SMAbilitiesA._ability_name (:265). */
export function abilityName(ab: unknown): string {
  if (typeof ab === 'string') return ab;
  if (isDict(ab)) return gstr(ab.name ?? '');
  return '';
}

/** SMAbilitiesA.datasheet_key (:275). */
export function datasheetKey(u: Dict): string {
  return fold(gstr(dictOr(u?.meta).name ?? ''));
}

/** SMAbilitiesA.is_m4a_unit (:279): one of the M4a datasheets of a Space Marine army. */
export function isM4aUnit(state: Dict, u: Dict): boolean {
  if (!isDict(u) || Object.keys(u).length === 0 || !DATASHEETS.includes(datasheetKey(u))) return false;
  return isSmArmy(state, gint(u.owner, 0));
}

/** SMAbilitiesA.has (:286): the datasheet lists the ability and the codex rules apply. */
export function has(state: Dict, u: Dict, slug: string): boolean {
  const want = NAMES[slug] ?? '';
  if (want === '' || !isDict(u) || Object.keys(u).length === 0) return false;
  let found = false;
  for (const ab of arrOr(dictOr(u.meta).abilities)) {
    if (fold(abilityName(ab)) === want) {
      found = true;
      break;
    }
  }
  return found && isM4aUnit(state, u);
}

export function hasId(state: Dict, unitId: string, slug: string): boolean {
  return has(state, unit(state, unitId), slug);
}

export function display(slug: string): string {
  return DISPLAY[slug] ?? slug;
}

export function group(state: Dict, unitId: string): string[] {
  return attachedGroupIds(state, unitId);
}

export function headId(state: Dict, unitId: string): string {
  return commonHeadId(state, unitId);
}

/** SMAbilitiesA.group_holder (:313): the component of unitId's Attached unit holding the ability ("" = none). */
export function groupHolder(state: Dict, unitId: string, slug: string): string {
  if (unitId === '') return '';
  for (const gid of group(state, unitId)) if (hasId(state, gid, slug)) return gid;
  return '';
}

export function groupHas(state: Dict, unitId: string, slug: string): boolean {
  return groupHolder(state, unitId, slug) !== '';
}

export function uidOf(u: Dict): string {
  return gstr(u?.id ?? '');
}

/** SMAbilitiesA._gflag (:328): the first component's value of `flag` (undefined = none). */
export function gflag(state: Dict, unitId: string, flag: string): unknown {
  for (const gid of group(state, unitId)) {
    const f = dictOr(unit(state, gid).flags);
    if (has_(f, flag)) return f[flag];
  }
  return undefined;
}

export function groupShocked(state: Dict, unitId: string): boolean {
  for (const gid of group(state, unitId)) if (isBattleShocked(unit(state, gid))) return true;
  return false;
}

export function groupCharged(state: Dict, unitId: string): boolean {
  for (const gid of group(state, unitId)) if (gbool(dictOr(unit(state, gid).flags).charged_this_turn ?? false)) return true;
  return false;
}

/** SMAbilitiesA.phase_key (:353): "round:active:phase". */
export function phaseKey(state: Dict): string {
  return `${battleRound(state)}:${activePlayer(state)}:${currentPhase(state)}`;
}

/** SMAbilitiesA._turn_key (:356). */
export function turnKey(state: Dict): string {
  return `${battleRound(state)}:${activePlayer(state)}`;
}

export function dist(state: Dict, aId: string, bId: string): number {
  return groupDistanceInches(state, aId, bId);
}

/** SMAbilitiesA._visible (:365): RulesEngine._has_los_to_target_unit between the two heads. */
export function visible(env: HookEnv, fromId: string, toId: string): boolean {
  const s = env.state;
  return hasLosToTargetUnit(headId(s, fromId), headId(s, toId), s, { memo: createTargetingMemo(), env });
}

export function engaged(state: Dict, unitId: string): boolean {
  for (const gid of group(state, unitId)) if (isEngaged(state, gid)) return true;
  return false;
}

export function isMv(state: Dict, unitId: string): boolean {
  return groupHasKeyword(state, unitId, 'MONSTER') || groupHasKeyword(state, unitId, 'VEHICLE');
}

/** StableSort.sort (§10 decision 2d): stable, by a GDScript "a before b" predicate. */
export function stableSort<T>(arr: T[], less: (a: T, b: T) => boolean): T[] {
  return arr.sort((a, b) => (less(a, b) ? -1 : less(b, a) ? 1 : 0));
}

export function sortedByDistance(state: Dict, fromId: string, ids: readonly string[]): string[] {
  return stableSort([...ids], (a, b) => dist(state, fromId, a) < dist(state, fromId, b));
}

/** SMAbilitiesA._log (:400): Common.log_info("SMAbilitiesA: " + msg). */
export function log(env: HookEnv | null | undefined, msg: string): void {
  env?.ctx.logger.info(`SMAbilitiesA: ${msg}`);
}

/** SMAbilitiesA._event_log (:397): GameEventLog.add_player_entry (core gameLog: the logger line + a game_log event). */
export function eventLog(env: HookEnv | null | undefined, player: number, text: string): void {
  if (env) gameLog(env.ctx, player, text);
}

/** SMAbilitiesA._live (:404): a phase-stamped flag value is live in the current phase. */
export function live(state: Dict, v: unknown): boolean {
  if (typeof v === 'string') return v === phaseKey(state);
  if (isDict(v)) return gstr(v.phase_key ?? '') === phaseKey(state);
  return false;
}

/** SWCommon.roll_dice (one make_rng per call). */
export function rollDice(env: HookEnv, count: number, sides = 6): number[] {
  return codexRollDice(env.ctx.seeds.make(), count, sides);
}

// ===========================================================================
// Usage limits (SMAbilitiesA.gd:416-450)
// ===========================================================================

/** UnitAbilityManager.is_once_per_battle_used(holder, display(slug)) (key "<unit>:<name>"). */
export function usedInBattle(state: Dict, holderId: string, slug: string): boolean {
  const uam = dictOr(state?.unit_ability_manager);
  return gbool(dictOr(uam.once_per_battle_used)[`${holderId}:${display(slug)}`] ?? false);
}

export function usedThisPhase(state: Dict, holderId: string, slug: string): boolean {
  const uses = dictOr(unit(state, holderId).flags)[F_PHASE_USES];
  return isDict(uses) && gstr(uses[slug] ?? '') === phaseKey(state);
}

export function phaseUseDiff(state: Dict, holderId: string, slug: string): Change {
  const uses = dictOr(unit(state, holderId).flags)[F_PHASE_USES];
  const nd: Dict = isDict(uses) ? { ...uses } : {};
  nd[slug] = phaseKey(state);
  return { op: 'set', path: `units.${holderId}.flags.${F_PHASE_USES}`, value: nd } as Change;
}

export function usedThisTurn(state: Dict, holderId: string, slug: string): boolean {
  const uses = dictOr(unit(state, holderId).flags)[F_TURN_USES];
  return isDict(uses) && gstr(uses[slug] ?? '') === turnKey(state);
}

export function turnUseDiff(state: Dict, holderId: string, slug: string): Change {
  const uses = dictOr(unit(state, holderId).flags)[F_TURN_USES];
  const nd: Dict = isDict(uses) ? { ...uses } : {};
  nd[slug] = turnKey(state);
  return { op: 'set', path: `units.${holderId}.flags.${F_TURN_USES}`, value: nd } as Change;
}

export function army(state: Dict, player: number): Dict {
  return dictOr(dictOr(dictOr(state?.players)[String(player)])[ARMY_STATE]);
}

// ===========================================================================
// LIBRARIUS — psyker level budget (SMAbilitiesA.gd:455-530)
// ===========================================================================

export function isBudgetedPsyker(state: Dict, u: Dict): boolean {
  return isM4aUnit(state, u) && hasKeyword(u, KW_AA) && hasKeyword(u, 'PSYKER');
}

/** SMAbilitiesA.psyker_level (:463). */
export function psykerLevel(state: Dict, u: Dict): number {
  let level = 0;
  for (const ab of arrOr(dictOr(u?.meta).abilities)) {
    const n = abilityName(ab);
    const m = /psyker\s+level\s+(\d+)/i.exec(n);
    if (m) {
      level = Math.max(level, parseInt(m[1], 10));
      continue;
    }
    const base = fold(n);
    if (has_(PSYKER_LEVEL_ABILITIES, base)) level = Math.max(level, PSYKER_LEVEL_ABILITIES[base]);
  }
  if (level === 0 && isBudgetedPsyker(state, u)) level = 1;
  return level;
}

export function psychicLevel(slug: string): number {
  return PSYCHIC_LEVELS[slug] ?? 1;
}

export function psychicLevelsUsed(state: Dict, u: Dict): number {
  const flags = dictOr(u?.flags);
  if (gint(flags[F_PSY_ROUND] ?? -1, -1) !== battleRound(state)) return 0;
  return gint(flags[F_PSY_USED], 0);
}

/**
 * Is `slug` in the shared once-per-phase list? GODOT DEFECT Z5-A2 (copied): the raw slug only, so a power key
 * ("thunderous force") recorded by SWCommon.librarius_use_diffs is not matched. Fixed (!godotDefectOn): both sides
 * folded to the Librarius power key (SWCommon.librarius_power_key: lower case, underscores as spaces), as
 * SWCommon.librarius_can_use compares them.
 */
export function psyPhaseNamesHave(state: Dict, names: readonly unknown[], slug: string): boolean {
  if (godotDefectOn(state, 'Z5-A2')) return names.includes(slug);
  const key = librariusPowerKey(slug);
  return names.some((n) => librariusPowerKey(gstr(n)) === key);
}

/** SMAbilitiesA.psychic_budget_check (:487): {ok, reason, level, used, cost}. */
// GODOT DEFECT Z5-A2 (copied): the once-per-phase list holds SMAbilitiesA SLUGS
// ("thunderous_force") while SWCommon.librarius_use_diffs (shared budget flags) stores power
// keys ("thunderous force"), so a power recorded by one module is not recognised as "already
// used this phase" by the other (the per-round level budget is shared correctly).
export function psychicBudgetCheck(state: Dict, unitId: string, slug: string): Dict {
  const u = unit(state, unitId);
  const cost = psychicLevel(slug);
  if (Object.keys(u).length === 0 || !isBudgetedPsyker(state, u)) return { ok: false, reason: 'not a PSYKER unit', level: 0, used: 0, cost };
  const level = psykerLevel(state, u);
  const used = psychicLevelsUsed(state, u);
  const flags = dictOr(u.flags);
  if (gstr(flags[F_PSY_PHASE] ?? '') === phaseKey(state) && psyPhaseNamesHave(state, arrOr(flags[F_PSY_PHASE_NAMES]), slug)) {
    return { ok: false, level, used, cost, reason: `${unitName(state, unitId)} has already used ${display(slug)} this phase` };
  }
  if (used + cost > level) {
    return {
      ok: false,
      level,
      used,
      cost,
      reason: `Librarius: ${unitName(state, unitId)} (psyker level ${level}) has used ${used} psychic level(s) this battle round — ${display(slug)} (psychic level ${cost}) would exceed it`,
    };
  }
  return { ok: true, reason: '', level, used, cost };
}

/** SMAbilitiesA.psychic_budget_record (:504). */
export function psychicBudgetRecord(env: HookEnv | null, state: Dict, unitId: string, slug: string): Change[] {
  const u = unit(state, unitId);
  if (Object.keys(u).length === 0) return [];
  const used = psychicLevelsUsed(state, u) + psychicLevel(slug);
  const flags = dictOr(u.flags);
  let names: unknown[] = [];
  if (gstr(flags[F_PSY_PHASE] ?? '') === phaseKey(state)) names = [...arrOr(flags[F_PSY_PHASE_NAMES])];
  names.push(slug);
  log(env, `Librarius — ${unitId} used ${display(slug)} (psychic level ${psychicLevel(slug)}): ${used}/${psykerLevel(state, u)} psyker level spent this battle round`);
  return [
    { op: 'set', path: `units.${unitId}.flags.${F_PSY_ROUND}`, value: battleRound(state) },
    { op: 'set', path: `units.${unitId}.flags.${F_PSY_USED}`, value: used },
    { op: 'set', path: `units.${unitId}.flags.${F_PSY_PHASE}`, value: phaseKey(state) },
    { op: 'set', path: `units.${unitId}.flags.${F_PSY_PHASE_NAMES}`, value: names },
  ] as Change[];
}

export function psychicReady(state: Dict, holderId: string, slug: string): boolean {
  return gbool(psychicBudgetCheck(state, holderId, slug).ok) && !groupShocked(state, holderId);
}

/** SMAbilitiesA._psychic_roll (:525): the psychic D6 (a 1: battle-shocked; the effect still resolves) + budget diffs. */
export function psychicRoll(env: HookEnv, state: Dict, holderId: string, slug: string): { roll: number; diffs: Change[]; note: string } {
  const roll = rollDice(env, 1)[0];
  const diffs = psychicBudgetRecord(env, state, holderId, slug);
  let note = `psychic roll ${roll}`;
  if (roll === 1) {
    for (const gid of group(state, holderId)) diffs.push({ op: 'set', path: `units.${gid}.flags.battle_shocked`, value: true } as Change);
    note += ' — a 1: the unit is battle-shocked';
  }
  return { roll, diffs, note };
}

// ===========================================================================
// PASSIVE COMBAT MODIFIERS (SMAbilitiesA.gd:536-705)
// ===========================================================================

export function emptyMods(): Dict {
  return {
    hit_plus: false, hit_minus: false, hit_reroll: '', ignore_hit_penalties: false,
    wound_plus: false, wound_reroll: '', ignore_wound_penalties: false, ap: 0, damage: 0,
    strength: 0, attacks: 0, sustained: 0, lethal: false, ignores_cover: false,
    devastating: false, precision: false, sources: [],
  };
}

function src(m: Dict, name: string, kind: string, effect: string, note = ''): void {
  (m.sources as Dict[]).push({ name, kind, effect, note });
}

function rerollMax(a: string, b: string): string {
  const rank: Dict = { '': 0, ones: 1, failed: 2 };
  return gint(rank[a] ?? 0) >= gint(rank[b] ?? 0) ? a : b;
}

/** SMAbilitiesA.merge_attack_mods (:555): the M4a contribution merged INTO `m` (in place, like Godot). */
export function mergeAttackMods(env: HookEnv, m: Dict, actor: Dict, target: Dict, weaponProfile: Dict, isMelee: boolean, board: Dict = {}, bearerIds: unknown[] = []): void {
  const c = attackMods(env, actor, target, weaponProfile, isMelee, board, bearerIds);
  if ((c.sources as unknown[]).length === 0) return;
  m.hit_plus = gbool(m.hit_plus ?? false) || c.hit_plus;
  m.hit_minus = gbool(m.hit_minus ?? false) || c.hit_minus;
  m.hit_reroll = rerollMax(gstr(m.hit_reroll ?? ''), c.hit_reroll);
  m.ignore_hit_penalties = gbool(m.ignore_hit_penalties ?? false) || c.ignore_hit_penalties;
  m.wound_plus = gbool(m.wound_plus ?? false) || c.wound_plus;
  m.wound_reroll = rerollMax(gstr(m.wound_reroll ?? ''), c.wound_reroll);
  m.ignore_wound_penalties = gbool(m.ignore_wound_penalties ?? false) || c.ignore_wound_penalties;
  m.ap = gint(m.ap ?? 0) + gint(c.ap);
  m.damage = gint(m.damage ?? 0) + gint(c.damage);
  m.strength = gint(m.strength ?? 0) + gint(c.strength);
  m.attacks = gint(m.attacks ?? 0) + gint(c.attacks);
  m.sustained = Math.max(gint(m.sustained ?? 0), gint(c.sustained));
  m.lethal = gbool(m.lethal ?? false) || c.lethal;
  m.ignores_cover = gbool(m.ignores_cover ?? false) || c.ignores_cover;
  m.devastating = gbool(m.devastating ?? false) || c.devastating;
  m.precision = gbool(m.precision ?? false) || c.precision;
  if (!has_(m, 'sources')) m.sources = [];
  (m.sources as unknown[]).push(...(c.sources as unknown[]));
}

function weaponBaseName(weaponProfile: Dict): string {
  return fold(gstr(weaponProfile?.name ?? '').split(' – ')[0].split(' - ')[0]);
}

/** SMAbilitiesA.attack_mods (:582). */
export function attackMods(env: HookEnv, actor: Dict, target: Dict, weaponProfile: Dict, isMelee: boolean, _board: Dict = {}, _bearerIds: unknown[] = []): Dict {
  const state = env.state;
  const m = emptyMods();
  const actorId = uidOf(actor);
  if (actorId === '' || !isDict(actor) || Object.keys(actor).length === 0) return m;
  const targetId = uidOf(target);
  const targetOk = targetId !== '' && isDict(target) && Object.keys(target).length > 0;
  const targetHead = targetOk ? headId(state, targetId) : '';
  const owner = gint(actor.owner, 0);

  // --- target-side effects (any attacker)
  if (targetOk) {
    const bg = gflag(state, targetHead, F_BLADEGUARD);
    if (isDict(bg) && live(state, bg) && gstr(bg.mode ?? '') === 'defend') {
      m.hit_minus = true;
      src(m, 'Bladeguard', 'hit', 'minus_one', 'attacks that target the Bladeguard Veterans have -1 to hit');
    }
    if (live(state, gflag(state, targetHead, F_SHROUDED))) {
      m.hit_minus = true;
      src(m, 'Shrouding', 'hit', 'minus_one', 'attacks that target this unit have -1 to hit (Shrouding)');
    }
    if (!isMelee) {
      if (live(state, gflag(state, targetHead, F_SOUL_SIGHT))) {
        m.ignores_cover = true;
        src(m, 'Soul Sight', 'other', 'ignores_cover', 'ranged attacks that target this unit have [IGNORES COVER]');
      }
      const dr = gflag(state, targetHead, F_DRIVEN);
      if (isDict(dr) && live(state, dr) && gint(dr.player, 0) === owner && hasKeyword(actor, KW_AA)) {
        m.ignores_cover = true;
        src(m, gstr(dr.source ?? 'Driven from Cover'), 'other', 'ignores_cover', 'friendly ADEPTUS ASTARTES ranged attacks that target this unit have [IGNORES COVER]');
      }
    }
  }

  // --- this VEHICLE model: Master of the Forge / Blessings of the Omnissiah
  const bl = dictOr(actor.flags)[F_BLESSED];
  if (isDict(bl) && gint(bl.player, 0) === owner) {
    m.ignore_hit_penalties = true;
    m.ignore_wound_penalties = true;
    src(m, gstr(bl.source ?? 'Blessings of the Omnissiah'), 'hit', 'ignored', `this VEHICLE model's attacks ignore modifiers to ${gbool(bl.bs ?? false) ? 'BS, ' : ''}hit rolls and wound rolls`);
  }

  // --- Primarch of the XIII (Aura)
  if (hasKeyword(actor, KW_AA) || groupHasKeyword(state, actorId, KW_AA)) {
    const pg = primarchAuraSource(state, actorId);
    if (pg !== '') {
      m.hit_reroll = rerollMax(m.hit_reroll, 'ones');
      m.wound_reroll = rerollMax(m.wound_reroll, 'ones');
      src(m, 'Primarch of the XIII', 'hit', 'reroll_ones', `within 6" of ${unitName(state, pg)}: re-roll hit rolls of 1`);
      src(m, 'Primarch of the XIII', 'wound', 'reroll_ones', `within 6" of ${unitName(state, pg)}: re-roll wound rolls of 1`);
    }
  }

  // Every ability below is held by a component of an M4a datasheet.
  let anyM4a = false;
  for (const gid of group(state, actorId)) if (isM4aUnit(state, unit(state, gid))) anyM4a = true;
  if (!anyM4a && !isM4aUnit(state, actor)) return m;
  const charged = groupCharged(state, actorId) || gbool(dictOr(actor.flags).charged_this_turn ?? false);
  const distToTarget = targetOk ? dist(state, actorId, targetHead) : Infinity;

  // --- "this model" abilities
  if (isMelee && has(state, actor, 'finest_hour') && live(state, dictOr(actor.flags)[F_FINEST_HOUR])) {
    m.attacks += 3;
    m.devastating = true;
    src(m, 'Finest Hour', 'other', 'attacks', "this model's melee attacks +3 A and [DEVASTATING WOUNDS]");
  }

  // --- "this unit" abilities (the whole Attached unit)
  if (targetOk && groupHas(state, actorId, 'vivispectral_analysis_targeting') && !groupHasKeyword(state, targetHead, 'VEHICLE')) {
    m.lethal = true;
    src(m, 'Vivispectral Analysis Targeting', 'other', 'lethal_hits', '[LETHAL HITS] against a non-VEHICLE target');
  }
  if (!isMelee && targetOk && groupHas(state, actorId, 'fury_of_the_machine_spirit') && distToTarget <= FURY_RANGE_IN + 0.001) {
    m.lethal = true;
    src(m, 'Fury of the Machine Spirit', 'other', 'lethal_hits', 'ranged attacks vs a unit within 12": [LETHAL HITS]');
  }
  const bgOwn = gflag(state, actorId, F_BLADEGUARD);
  if (isMelee && isDict(bgOwn) && live(state, bgOwn) && gstr(bgOwn.mode ?? '') === 'attack' && groupHas(state, actorId, 'bladeguard')) {
    m.hit_plus = true;
    src(m, 'Bladeguard', 'hit', 'plus_one', 'melee attacks +1 to hit');
  }
  if (isMelee && live(state, gflag(state, actorId, F_MIGHT))) {
    m.strength += 2;
    src(m, 'Might of Heroes', 'other', 'strength', 'melee attacks +2 S');
  }
  if (!isMelee && targetOk && groupHas(state, actorId, 'ballistus_strike') && distToTarget <= BALLISTUS_RANGE_IN + 0.001) {
    m.sustained = Math.max(m.sustained, 1);
    src(m, 'Ballistus Strike', 'other', 'sustained_hits', 'ranged attacks vs a unit within 24": [SUSTAINED HITS 1]');
  }
  if (isMelee && charged && groupHas(state, actorId, 'litany_of_hate')) {
    m.wound_plus = true;
    src(m, 'Litany of Hate', 'wound', 'plus_one', '[LANCE]: made a charge move this turn');
  }
  const cat = gflag(state, actorId, F_CATECHISM);
  if (!isMelee && targetOk && isDict(cat) && live(state, cat) && headId(state, gstr(cat.target ?? '')) === targetHead) {
    m.devastating = true;
    src(m, 'Catechism of Fire', 'other', 'devastating_wounds', 'ranged attacks vs the selected unit: [DEVASTATING WOUNDS]');
  }
  if (isMelee && groupHas(state, actorId, 'exhortation_of_rage') && atOrBelowHalfStrength(state, actorId)) {
    m.wound_reroll = 'failed';
    src(m, 'Exhortation of Rage', 'wound', 'reroll_failed', 'at or below half-strength: melee attacks re-roll wound rolls');
  }
  if (!isMelee && targetOk && groupHas(state, actorId, 'hammerstrike') && unitWithinTerrainArea(state, targetHead)) {
    m.sustained = Math.max(m.sustained, 1);
    src(m, 'Hammerstrike', 'other', 'sustained_hits', 'target is within a terrain area: [SUSTAINED HITS 1]');
  }
  if (isMelee && charged && targetOk && groupHas(state, actorId, 'terminatus_assault')) {
    const wn = weaponBaseName(weaponProfile);
    const mv = isMv(state, targetHead);
    if (wn.includes('lightning claw') && !mv) {
      m.sustained = Math.max(m.sustained, 1);
      src(m, 'Terminatus Assault', 'other', 'sustained_hits', 'charged: Lightning Claws [SUSTAINED HITS 1] vs non-MONSTER/VEHICLE');
    } else if (wn.includes('thunder hammer') && mv) {
      m.sustained = Math.max(m.sustained, 1);
      src(m, 'Terminatus Assault', 'other', 'sustained_hits', 'charged: Thunder Hammer [SUSTAINED HITS 1] vs MONSTER/VEHICLE');
    }
  }
  if (!isMelee && groupHas(state, actorId, 'meteoric_descent') && madeIngressThisTurn(state, actorId)) {
    m.hit_plus = true;
    src(m, 'Meteoric Descent', 'hit', 'plus_one', 'made an ingress move this turn: ranged attacks +1 to hit');
  }
  if (isMelee && charged && groupHas(state, actorId, 'vanguard_assault')) {
    m.attacks += 1;
    src(m, 'Vanguard Assault', 'other', 'attacks', 'made a charge move this turn: melee +1 A');
  }
  const inv = groupHolder(state, actorId, 'forward_assault_warsuit');
  if (targetOk && inv !== '') {
    const mark = gstr(dictOr(unit(state, inv).flags)[F_MARK] ?? '');
    if (mark !== '' && headId(state, mark) === targetHead) {
      m.wound_reroll = rerollMax(m.wound_reroll, 'ones');
      src(m, 'Forward Assault Warsuit', 'wound', 'reroll_ones', 'target is this unit\'s mark: re-roll wound rolls of 1');
    }
  }
  return m;
}

function attachedChars(state: Dict, unitId: string): unknown[] {
  return arrOr(dictOr(unit(state, unitId).attachment_data).attached_characters);
}

/** GameState.is_below_half_strength (GameState.gd:1308). */
function isBelowHalfStrength(u: Dict): boolean {
  const models = arrOr(u.models) as Dict[];
  if (models.length === 0) return false;
  const alive = models.filter((x) => gbool(x.alive ?? true)).length;
  if (alive === 0) return false;
  if (models.length === 1) {
    const maxW = Number(models[0].wounds ?? 1);
    const cur = Number(has_(models[0], 'current_wounds') ? models[0].current_wounds : maxW);
    return cur * 2 < maxW;
  }
  return alive * 2 < models.length;
}

/** GameState.is_at_half_strength (GameState.gd:1382). */
function isAtHalfStrength(u: Dict): boolean {
  const models = arrOr(u.models) as Dict[];
  if (models.length === 0) return false;
  const alive = models.filter((x) => gbool(x.alive ?? true)).length;
  if (alive === 0) return false;
  if (models.length === 1) {
    const maxW = gint(models[0].wounds ?? 1);
    const cur = gint(has_(models[0], 'current_wounds') ? models[0].current_wounds : maxW);
    if (maxW % 2 !== 0) return false;
    return cur * 2 === maxW;
  }
  if (models.length % 2 !== 0) return false;
  return alive * 2 === models.length;
}

/** GameState.is_below/at_half_strength_combined's model count over the bodyguard + attached characters. */
function combinedCounts(state: Dict, unitId: string): { total: number; alive: number } {
  const u = unit(state, unitId);
  let total = arrOr(u.models).length;
  let alive = (arrOr(u.models) as Dict[]).filter((x) => gbool(x.alive ?? true)).length;
  for (const cid of attachedChars(state, unitId)) {
    const cu = unit(state, gstr(cid));
    if (Object.keys(cu).length === 0) continue;
    for (const x of arrOr(cu.models) as Dict[]) {
      total += 1;
      if (gbool(x.alive ?? true)) alive += 1;
    }
  }
  return { total, alive };
}

/** GameState.is_below_half_strength_combined (GameState.gd:1339). */
export function isBelowHalfStrengthCombined(state: Dict, unitId: string): boolean {
  const u = unit(state, unitId);
  if (Object.keys(u).length === 0) return false;
  if (attachedChars(state, unitId).length === 0) return isBelowHalfStrength(u);
  const { total, alive } = combinedCounts(state, unitId);
  if (alive === 0) return false;
  return alive * 2 < total;
}

/** GameState.is_at_half_strength_combined (GameState.gd:1404). */
export function isAtHalfStrengthCombined(state: Dict, unitId: string): boolean {
  const u = unit(state, unitId);
  if (Object.keys(u).length === 0) return false;
  if (attachedChars(state, unitId).length === 0) return isAtHalfStrength(u);
  const { total, alive } = combinedCounts(state, unitId);
  if (alive === 0) return false;
  if (total % 2 !== 0) return false;
  return alive * 2 === total;
}

/** SMAbilitiesA.at_or_below_half_strength (:686). */
export function atOrBelowHalfStrength(state: Dict, unitId: string): boolean {
  const head = headId(state, unitId);
  return isBelowHalfStrengthCombined(state, head) || isAtHalfStrengthCombined(state, head);
}

/** SMAbilitiesA.unit_within_terrain_area (:696). */
export function unitWithinTerrainArea(state: Dict, unitId: string): boolean {
  return terrainPiecesUnitWithin(state, unitId).length > 0;
}

/** SMAbilitiesA.terrain_pieces_unit_within (:699): TerrainManager.pieces_model_within per alive placed model. */
export function terrainPiecesUnitWithin(state: Dict, unitId: string): string[] {
  const out: string[] = [];
  const features = stateTerrainPieces(state);
  for (const gid of group(state, unitId)) {
    for (const mm of arrOr(unit(state, gid).models) as Dict[]) {
      if (!gbool(mm.alive ?? true) || mm.position === null || mm.position === undefined) continue;
      for (const piece of piecesModelWithin(missionGeomModel(mm), features)) {
        const pid = gstr(piece.id ?? '');
        if (pid !== '' && !out.includes(pid)) out.push(pid);
      }
    }
  }
  return out;
}

/** SMAbilitiesA.made_ingress_this_turn (:715). */
export function madeIngressThisTurn(state: Dict, unitId: string): boolean {
  for (const gid of group(state, unitId)) {
    const u = unit(state, gid);
    if (gbool(dictOr(u.flags).arrived_from_reserves ?? false)) return true;
    if (gint(u.owner, 0) === activePlayer(state) && gint(u.arrived_from_reserves_turn ?? -1, -1) === battleRound(state)) return true;
  }
  return false;
}

/** SMAbilitiesA.primarch_aura_source (:725). */
export function primarchAuraSource(state: Dict, unitId: string): string {
  const u = unit(state, unitId);
  if (Object.keys(u).length === 0) return '';
  const owner = gint(u.owner, 0);
  for (const gid of Object.keys(units(state))) {
    const g = unit(state, gid);
    if (gint(g.owner, 0) !== owner || !has(state, g, 'primarch_of_the_xiii') || !isOnBattlefield(g)) continue;
    if (headId(state, gid) === headId(state, unitId) || dist(state, gid, unitId) <= PRIMARCH_RANGE_IN + 0.001) return gid;
  }
  return '';
}

// ===========================================================================
// DEFENSIVE / MOVEMENT / MISC passive hooks (SMAbilitiesA.gd:741-858)
// ===========================================================================

/** Rites of Tempering (:756): S > T attacks that target this unit -1 to wound. */
export function incomingWoundPenaltySource(state: Dict, target: Dict, strength: number, toughness: number): string {
  if (strength <= toughness) return '';
  const tid = uidOf(target);
  if (tid !== '' && groupHas(state, tid, 'rites_of_tempering')) return 'Rites of Tempering';
  return '';
}

export function incomingWoundPenalty(state: Dict, target: Dict, strength: number, toughness: number): boolean {
  return incomingWoundPenaltySource(state, target, strength, toughness) !== '';
}

/** Psychic Hood / Zealous Fortitude (:769): FNP 4+. 0 = none. */
export function fnpVs(state: Dict, u: Dict, isPsychic: boolean, isMortal: boolean): number {
  if (!isDict(u) || Object.keys(u).length === 0) return 0;
  const uid = uidOf(u);
  if (uid === '') return 0;
  let best = 0;
  if (isPsychic && groupHas(state, uid, 'psychic_hood')) best = 4;
  if (isMortal && groupHas(state, uid, 'zealous_fortitude')) best = 4;
  return best;
}

/** Thunderous Force (:783): +6" Range (ranged, this unit, this phase). */
export function rangeBonusInches(state: Dict, actor: Dict, weaponProfile: Dict = {}): number {
  if (!isDict(actor) || Object.keys(actor).length === 0) return 0.0;
  if (gstr(weaponProfile?.type ?? 'Ranged').toLowerCase() === 'melee') return 0.0;
  if (live(state, gflag(state, uidOf(actor), F_THUNDEROUS))) return THUNDEROUS_RANGE_IN;
  return 0.0;
}

/** Angel's Wrath (:793): +1 to advance and charge rolls. */
export function rollBonus(state: Dict, unitId: string): Dict {
  if (unitId === '') return { bonus: 0, source: '' };
  if (groupHas(state, unitId, 'angels_wrath')) return { bonus: 1, source: "Angel's Wrath" };
  return { bonus: 0, source: '' };
}

/** Unstoppable Valour (:801): re-roll charge rolls. */
export function chargeRerollSource(state: Dict, u: Dict): string {
  if (!isDict(u) || Object.keys(u).length === 0) return '';
  return groupHas(state, uidOf(u), 'unstoppable_valour') ? 'Unstoppable Valour' : '';
}

/** Iron Father / Techmarine / Leader of Astartes (:808): Lone Operative within 3" of a friendly AA VEHICLE / INFANTRY. */
export function conditionalLoneOperative(state: Dict, u: Dict): boolean {
  if (!isDict(u) || Object.keys(u).length === 0 || !isOnBattlefield(u)) return false;
  let kw = '';
  if (has(state, u, 'iron_father') || has(state, u, 'techmarine')) kw = 'VEHICLE';
  else if (has(state, u, 'leader_of_astartes')) kw = 'INFANTRY';
  if (kw === '') return false;
  const owner = gint(u.owner, 0);
  for (const vid of Object.keys(units(state))) {
    const v = unit(state, vid);
    if (vid === uidOf(u) || gint(v.owner, 0) !== owner || !hasKeyword(v, kw) || !hasKeyword(v, KW_AA)) continue;
    if (!isOnBattlefield(v)) continue;
    if (unitDistanceInches(u, v) <= LONE_OP_RANGE_IN + 0.001) return true;
  }
  return false;
}

/** Omni-scramblers detected / Priority Target Identified (:831): detection range bonus. */
export function detectionRangeBonus(state: Dict, u: Dict): number {
  if (!isDict(u) || Object.keys(u).length === 0) return 0.0;
  const uid = uidOf(u);
  let bonus = 0.0;
  const det = uid !== '' ? gflag(state, uid, F_DETECTED) : dictOr(u.flags)[F_DETECTED];
  if (isDict(det) && live(state, det)) bonus += DETECTION_BONUS_IN;
  const owner = gint(u.owner, 0);
  const enemy = owner === 1 ? 2 : 1;
  const pt = owner > 0 ? dictOr(dictOr(state?.factions)[String(enemy)])[FK_PRIORITY] : undefined;
  if (isDict(pt) && gstr(pt.turn_key ?? '') === turnKey(state) && uid !== '') {
    if (terrainPiecesUnitWithin(state, uid).includes(gstr(pt.feature_id ?? ''))) bonus += DETECTION_BONUS_IN;
  }
  return bonus;
}

/** Sentinel Protocols (:849): snap-shooting attacks hit on unmodified 4+ this phase. 0 = the normal 6. */
export function snapHitThreshold(state: Dict, actor: Dict): number {
  if (!isDict(actor) || Object.keys(actor).length === 0) return 0;
  return live(state, dictOr(actor.flags)[F_SENTINEL]) ? 4 : 0;
}

/** Omni-scramblers (:856): the 10e 12" reinforcement-denial ring is retired for SM armies. */
export function omniScramblersDenialRetired(state: Dict, u: Dict): boolean {
  return has(state, u, 'omni_scramblers');
}

// ===========================================================================
// POWER OF THE MACHINE SPIRIT (SMAbilitiesA.gd:861-884)
// ===========================================================================

function machineKey(state: Dict, attacker: Dict, kind: string): string {
  return `${headId(state, uidOf(attacker))}|${phaseKey(state)}|${kind}`;
}

/** SMAbilitiesA.machine_spirit_available (:870). */
export function machineSpiritAvailable(state: Dict, attacker: Dict, kind: string): boolean {
  if (!isDict(attacker) || Object.keys(attacker).length === 0) return false;
  const uid = uidOf(attacker);
  if (uid === '' || !groupHas(state, uid, 'power_of_the_machine_spirit')) return false;
  return !ledgerHas(state, 'machine_spirit_used', machineKey(state, attacker, kind));
}

/** SMAbilitiesA.machine_spirit_consume (:878): the ledger write as diffs (Godot: a static Dictionary). */
export function machineSpiritConsume(env: HookEnv, attacker: Dict, kind: string): Change[] {
  const state = env.state;
  log(env, `Power of the Machine Spirit — ${uidOf(attacker)} re-rolls one ${kind} roll this phase`);
  return ledgerSetDiffs(state, 'machine_spirit_used', machineKey(state, attacker, kind), true);
}

// ===========================================================================
// STRATAGEM OVERRIDES (SMAbilitiesA.gd:887-972)
// ===========================================================================

/** SMAbilitiesA.stratagem_override (:894): Brutalis Charge (CRUSHING IMPACT -1CP), Sentinel Protocols (FIRE OVERWATCH). */
export function stratagemOverride(state: Dict, player: number, stratagemId: string, targetUnitId: string): Dict {
  const none = { applies: false };
  if (targetUnitId === '') return none;
  const u = unit(state, targetUnitId);
  if (gint(u.owner, 0) !== player) return none;
  const sid = stratagemId;
  if (sid === 'crushing_impact' || sid === 'tank_shock' || sid === 'crushing_impact_11e') {
    const h = groupHolder(state, targetUnitId, 'brutalis_charge');
    if (h !== '' && !usedThisPhase(state, h, 'brutalis_charge')) return { applies: true, cost_delta: -1, source: 'Brutalis Charge', sm11e_m4a: true, holder: h, slug: 'brutalis_charge' };
  }
  if (sid.startsWith('fire_overwatch')) {
    const h2 = groupHolder(state, targetUnitId, 'sentinel_protocols');
    if (h2 !== '' && !usedThisPhase(state, h2, 'sentinel_protocols')) return { applies: true, cost_delta: 0, source: 'Sentinel Protocols', sm11e_m4a: true, holder: h2, slug: 'sentinel_protocols' };
  }
  return none;
}

/** SMAbilitiesA._holders (:1576): alive units of `player` with the ability (on the battlefield when onBoard). */
export function holders(state: Dict, player: number, slug: string, onBoard = true): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(units(state))) {
    const u = unit(state, uid);
    if (gint(u.owner, 0) !== player || !has(state, u, slug) || !isAlive(u)) continue;
    if (onBoard && !isOnBattlefield(u)) continue;
    out.push(uid);
  }
  return out;
}

/** SMAbilitiesA.has_sentinel_holder (:913). */
export function hasSentinelHolder(state: Dict, player: number): boolean {
  for (const hid of holders(state, player, 'sentinel_protocols')) if (!usedThisPhase(state, hid, 'sentinel_protocols')) return true;
  return false;
}

/** SMAbilitiesA.record_stratagem_override (:938): the once-per-phase use (+ Sentinel's 4+ snap stamp). */
export function recordStratagemOverride(env: HookEnv, ov: Dict): Change[] {
  const state = env.state;
  const holder = gstr(ov?.holder ?? '');
  const slug = gstr(ov?.slug ?? '');
  if (holder === '' || slug === '') return [];
  const diffs: Change[] = [phaseUseDiff(state, holder, slug)];
  if (slug === 'sentinel_protocols') diffs.push(...setFlagDiffs(group(state, holder), F_SENTINEL, phaseKey(state)));
  const msg = `${display(slug)}: ${unitName(state, holder)} uses the stratagem regardless of its other uses this phase${gint(ov.cost_delta ?? 0) < 0 ? ' (-1 CP)' : ' — its snap-shooting attacks hit on unmodified 4+'}`;
  log(env, msg);
  eventLog(env, gint(unit(state, holder).owner, 0), msg);
  return diffs;
}

/** SMAbilitiesA.stratagem_cp_discount (:954): Teleport Homer, RAPID INGRESS -1 CP. 0 or 1. */
export function stratagemCpDiscount(state: Dict, player: number, stratagemId: string, targetUnitId: string): number {
  if (targetUnitId === '' || !stratagemId.startsWith('rapid_ingress')) return 0;
  const u = unit(state, targetUnitId);
  if (gint(u.owner, 0) !== player || gint(u.status ?? 0) !== ST_IN_RESERVES) return 0;
  return homerUsable(state, targetUnitId) ? 1 : 0;
}

/** SMAbilitiesA.record_cp_discount (:963): Rapid Ingress uses the token. Godot applied the diff itself; returned here. */
export function recordCpDiscount(env: HookEnv, player: number, targetUnitId: string): Change[] {
  const state = env.state;
  const holder = homerHolder(state, targetUnitId);
  if (holder === '') return [];
  const diffs = setFlagDiffs([holder], F_HOMER_ACTIVE, phaseKey(state));
  const msg = `Teleport Homer: ${unitName(state, holder)}'s Rapid Ingress uses the token (-1 CP) — it must be set up within 3" of it and not within 8" of an enemy unit`;
  log(env, msg);
  eventLog(env, player, msg);
  return diffs;
}

// ===========================================================================
// TELEPORT HOMER (SMAbilitiesA.gd:975-1095)
// ===========================================================================

function posOf(m: Dict): { x: number; y: number } {
  const p = m.position;
  return { x: Number(p?.x ?? 0), y: Number(p?.y ?? 0) };
}

function d2(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** SMAbilitiesA._homer_holder (:977). */
export function homerHolder(state: Dict, unitId: string): string {
  for (const gid of group(state, unitId)) if (isDict(dictOr(unit(state, gid).flags)[F_HOMER])) return gid;
  return '';
}

/** SMAbilitiesA.homer_position_px (:984): null = Vector2.INF (no token). */
export function homerPositionPx(state: Dict, unitId: string): { x: number; y: number } | null {
  const h = homerHolder(state, unitId);
  if (h === '') return null;
  const t = dictOr(dictOr(unit(state, h).flags)[F_HOMER]);
  return { x: Number(t.x ?? 0.0), y: Number(t.y ?? 0.0) };
}

function baseRadiusIn(m: Dict): number {
  return Number(m.base_mm ?? 32) / 25.4 / 2.0;
}

/** SMAbilitiesA.homer_usable (:993): the token is more than 8" + a base from every enemy model. */
export function homerUsable(state: Dict, unitId: string): boolean {
  const p = homerPositionPx(state, unitId);
  if (p === null) return false;
  const owner = gint(unit(state, unitId).owner, 0);
  for (const eid of enemyHeads(state, owner)) {
    for (const gid of group(state, eid)) {
      for (const mm of arrOr(unit(state, gid).models) as Dict[]) {
        if (!gbool(mm.alive ?? true) || mm.position === null || mm.position === undefined) continue;
        if (d2(posOf(mm), p) / PX_PER_INCH - baseRadiusIn(mm) < DROP_POD_ENEMY_IN + 0.5) return false;
      }
    }
  }
  return true;
}

/** SMAbilitiesA.homer_active (:1009). */
export function homerActive(state: Dict, unitId: string): boolean {
  const h = homerHolder(state, unitId);
  return h !== '' && live(state, dictOr(unit(state, h).flags)[F_HOMER_ACTIVE]);
}

function vecOf(pos: unknown): { x: number; y: number } | null {
  if (pos === null || pos === undefined) return null;
  if (isDict(pos)) return { x: Number(pos.x ?? 0), y: Number(pos.y ?? 0) };
  return null;
}

/** SMAbilitiesA.homer_setup_errors (:1016): at least one model within 3" of the token. */
export function homerSetupErrors(state: Dict, unitId: string, positions: unknown[]): string[] {
  if (!homerActive(state, unitId)) return [];
  const p = homerPositionPx(state, unitId)!;
  const models = arrOr(unit(state, unitId).models) as Dict[];
  for (let i = 0; i < positions.length; i++) {
    const v = vecOf(positions[i]);
    if (v === null) continue;
    const r = i < models.length ? baseRadiusIn(models[i]) : 0.6;
    if (d2(v, p) / PX_PER_INCH - r <= HOMER_SETUP_IN + 0.001) return [];
  }
  return ['Teleport Homer: the unit must be set up within 3" of its Teleport Homer token'];
}

/** SMAbilitiesA.on_reinforcement_set_up (:1034): the token is removed after a set-up that used it. */
export function onReinforcementSetUp(env: HookEnv, unitId: string): Change[] {
  const state = env.state;
  const diffs: Change[] = [];
  const h = homerHolder(state, unitId);
  if (h !== '' && homerActive(state, unitId)) {
    diffs.push({ op: 'remove', path: `units.${h}.flags.${F_HOMER}` } as Change, { op: 'remove', path: `units.${h}.flags.${F_HOMER_ACTIVE}` } as Change);
    log(env, `Teleport Homer: ${h} set up next to its token — the token is removed`);
  }
  return diffs;
}

/** SMAbilitiesA.check_homers_after_move (:1048): an enemy within 1" of a token removes it. */
export function checkHomersAfterMove(env: HookEnv | null, state: Dict, _movedUnitId = ''): Change[] {
  const diffs: Change[] = [];
  for (const uid of Object.keys(units(state))) {
    const u = unit(state, uid);
    const t = dictOr(u.flags)[F_HOMER];
    if (!isDict(t)) continue;
    const p = { x: Number(t.x ?? 0.0), y: Number(t.y ?? 0.0) };
    const owner = gint(u.owner, 0);
    for (const eid of enemyHeads(state, owner)) {
      let hit = false;
      for (const gid of group(state, eid)) {
        for (const mm of arrOr(unit(state, gid).models) as Dict[]) {
          if (!gbool(mm.alive ?? true) || mm.position === null || mm.position === undefined) continue;
          if (d2(posOf(mm), p) / PX_PER_INCH - baseRadiusIn(mm) <= HOMER_ENEMY_IN + 0.001) hit = true;
        }
      }
      if (hit) {
        diffs.push({ op: 'remove', path: `units.${uid}.flags.${F_HOMER}` } as Change);
        const label = groupLabelOf(state, eid);
        const msg = `Teleport Homer: ${label} ended a move within 1" of ${unitName(state, uid)}'s token — the token is removed`;
        log(env, msg);
        eventLog(env, owner, msg);
        break;
      }
    }
  }
  return diffs;
}

function groupLabelOf(state: Dict, unitId: string): string {
  const head = headId(state, unitId);
  const chars = arrOr(dictOr(unit(state, head).attachment_data).attached_characters);
  if (chars.length === 0) return unitName(state, head);
  return [unitName(state, head), ...chars.map((c) => unitName(state, gstr(c)))].join(' + ');
}

// ===========================================================================
// TRANSPORTS (SMAbilitiesA.gd:1105-1230)
// ===========================================================================

/** DisembarkMove.select_mode hook (:1110). */
export function transportGrantsAssaultDisembark(state: Dict, transport: Dict): boolean {
  if (!isDict(transport) || Object.keys(transport).length === 0) return false;
  const f = dictOr(transport.flags);
  return live(state, f[F_ASSAULT_RAMP]) || live(state, f[F_AERIAL]);
}

/** Aerial Assault (:1117): only embarked units whose every model has Deep Strike. */
export function filterAssaultDisembark(env: HookEnv, transportId: string, unitsIn: unknown[], unitHasDeepStrike: (id: string) => boolean): unknown[] {
  const state = env.state;
  const t = unit(state, transportId);
  if (!live(state, dictOr(t.flags)[F_AERIAL])) return unitsIn;
  const out: unknown[] = [];
  for (const uid of unitsIn) {
    let ok = true;
    for (const gid of group(state, gstr(uid))) if (!unitHasDeepStrike(gid)) ok = false;
    if (ok) out.push(uid);
  }
  return out;
}

/** SMAbilitiesA.assault_disembark_off_diffs (:1133). Godot also erased the flags in place. */
export function assaultDisembarkOffDiffs(state: Dict, transportId: string): Change[] {
  const diffs: Change[] = [];
  const f = dictOr(unit(state, transportId).flags);
  for (const flag of [F_ASSAULT_RAMP, F_AERIAL]) if (has_(f, flag)) diffs.push({ op: 'remove', path: `units.${transportId}.flags.${flag}` } as Change);
  return diffs;
}

/** SMAbilitiesA._embarked_units (:1143). */
export function embarkedUnits(state: Dict, transportId: string): string[] {
  const out: string[] = [];
  const t = unit(state, transportId);
  for (const uidRaw of arrOr(dictOr(t.transport_data).embarked_units)) {
    const uid = gstr(uidRaw);
    const u = unit(state, uid);
    if (Object.keys(u).length === 0 || !isAlive(u) || gstr(u.embarked_in ?? '') !== transportId) continue;
    const att = u.attached_to;
    if (att !== null && att !== undefined && gstr(att) !== '') continue;
    if (gbool(dictOr(u.flags).embarked_this_phase ?? false)) continue;
    out.push(uid);
  }
  return out;
}

/** Drop Pod Assault (:1159): Drop Pods start in strategic reserves. */
export function forcedReserves(env: HookEnv, player: number, declared: unknown[]): Dict[] {
  const state = env.state;
  const out: Dict[] = [];
  const have = new Set<string>();
  for (const e of declared) have.add(gstr(dictOr(e).unit_id ?? ''));
  for (const uid of Object.keys(units(state))) {
    const u = unit(state, uid);
    if (gint(u.owner, 0) !== player || !has(state, u, 'drop_pod_assault') || have.has(uid)) continue;
    out.push({ unit_id: uid, reserve_type: 'strategic_reserves', attached_character_ids: [], sm11e_drop_pod: true });
    log(env, `Drop Pod Assault: ${uid} must start the battle in strategic reserves — declared automatically`);
  }
  return out;
}

/** Drop Pod Assault (:1175): first-round ingress. */
export function canIngressFirstRound(state: Dict, u: Dict): boolean {
  return has(state, u, 'drop_pod_assault');
}

/** SMAbilitiesA.drop_pod_landed (:1181): the follow-up for MovementPhase, or {}. */
export function dropPodLanded(env: HookEnv, unitId: string): Dict {
  const state = env.state;
  const u = unit(state, unitId);
  if (!has(state, u, 'drop_pod_assault')) return {};
  const emb = embarkedUnits(state, unitId);
  const diffs = setFlagDiffs([unitId], F_DROP_POD_LANDED, true);
  if (emb.length === 0) return { diffs, units: [] };
  diffs.push(...setFlagDiffs([unitId], F_ASSAULT_RAMP, phaseKey(state)));
  for (const e of emb) diffs.push(...setFlagDiffs(group(state, e), F_DROP_POD_DISEMBARK, phaseKey(state)));
  log(env, `Drop Pod Assault: ${unitId} set up — [${emb.map((x) => `"${x}"`).join(', ')}] must disembark (assault disembark, more than 8" from enemy units)`);
  return { diffs, units: emb, followup: { type: 'assault_disembark', transport_id: unitId, source: 'Drop Pod Assault' } };
}

/** SMAbilitiesA.disembark_setup_errors (:1197): more than 8" from every enemy model. */
export function disembarkSetupErrors(state: Dict, unitId: string, positions: unknown): string[] {
  if (!live(state, dictOr(unit(state, unitId).flags)[F_DROP_POD_DISEMBARK])) return [];
  const owner = gint(unit(state, unitId).owner, 0);
  const models = arrOr(unit(state, unitId).models) as Dict[];
  const idxs: Array<string | number> = isDict(positions) ? Object.keys(positions) : Array.from({ length: arrOr(positions).length }, (_, i) => i);
  for (const i of idxs) {
    let pos: unknown = isDict(positions) ? positions[i as string] : arrOr(positions)[i as number];
    if (Array.isArray(pos) && pos.length >= 2) pos = { x: Number(pos[0]), y: Number(pos[1]) };
    const v = vecOf(pos);
    if (v === null) continue;
    // GDScript models[i] with a String key from a Dictionary of positions: the index is the key.
    const ii = typeof i === 'number' ? i : Number(i);
    const r = Number.isInteger(ii) && ii < models.length ? baseRadiusIn(models[ii]) : 0.6;
    for (const eid of enemyHeads(state, owner)) {
      for (const gid of group(state, eid)) {
        for (const mm of arrOr(unit(state, gid).models) as Dict[]) {
          if (!gbool(mm.alive ?? true) || mm.position === null || mm.position === undefined) continue;
          const er = baseRadiusIn(mm);
          if (d2(v, posOf(mm)) / PX_PER_INCH - r - er <= DROP_POD_ENEMY_IN + 0.001) {
            return ['Drop Pod Assault: models disembarking from a Drop Pod must be set up more than 8" away from all enemy units'];
          }
        }
      }
    }
  }
  return [];
}

/** Deployment Complete (:1225): no embarking in a landed, emptied Drop Pod. */
export function embarkBlockReason(state: Dict, transportId: string): string {
  const t = unit(state, transportId);
  if (!has(state, t, 'deployment_complete')) return '';
  if (gbool(dictOr(t.flags)[F_DROP_POD_LANDED] ?? false) && embarkedUnits(state, transportId).length === 0) return 'Deployment Complete: units cannot embark within this Drop Pod';
  return '';
}

// ===========================================================================
// EXPIRY (SMAbilitiesA.gd:1340-1426), in place on a working copy
// ===========================================================================

export const PHASE_SCOPED: readonly string[] = [F_BLADEGUARD, F_FINEST_HOUR, F_MIGHT, F_THUNDEROUS, F_SHROUDED, F_SOUL_SIGHT,
  F_DRIVEN, F_CATECHISM, F_DETECTED, F_SENTINEL, F_ASSAULT_RAMP, F_AERIAL, F_DROP_POD_DISEMBARK, F_HOMER_ACTIVE];

function phaseKeyFor(state: Dict, phase: number): string {
  return `${battleRound(state)}:${activePlayer(state)}:${phase}`;
}

/** SMAbilitiesA.on_phase_transition (:1344), in place on `work` (a state whose units are a private copy). */
/**
 * The units onPhaseTransitionInPlace can write (perf, not in Godot; ../common.ts inPlaceDiffsOn):
 * the holders of its expiring flags (PHASE_SCOPED, Blessed, Strategic Acumen + the unit
 * doctrine, Author of the Codex) and of a Teleport Homer token; and for applyExtraDoctrinesInPlace
 * every unit without a flags dictionary (it gets {}), every holder of a doctrine-extra list or
 * of this module's marker (rewritten), and the Codex Adept / Author of the Codex groups.
 */
export function phaseTransitionTouch(state: Dict): Set<string> {
  const ids = flagHolders(state, [...PHASE_SCOPED, F_BLESSED, F_ACUMEN, F_UNIT_DOCTRINE, F_UNIT_DOCTRINE_EXPIRES, F_AUTHOR, F_HOMER, F_DOCTRINE_EXTRA, F_EXTRA_MINE], true);
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if ((has(state, u, 'codex_adept') && isAlive(u)) || isDict(dictOr(u.flags)[F_AUTHOR])) for (const gid of group(state, uid)) ids.add(gid);
  }
  return ids;
}

export function onPhaseTransitionInPlace(env: HookEnv | null, work: Dict, oldPhase: number, newPhase: number): void {
  const all = units(work);
  const active = activePlayer(work);
  const cleared: string[] = [];
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    const flags = u.flags;
    if (!isDict(flags) || Object.keys(flags).length === 0) continue;
    for (const f of PHASE_SCOPED) {
      if (has_(flags, f)) {
        delete flags[f];
        cleared.push(`${uid}.${f}`);
      }
    }
    if (newPhase === PH_MOVEMENT) {
      const bl = flags[F_BLESSED];
      if (isDict(bl) && gint(bl.player, 0) === active && gstr(bl.phase_key ?? '') !== phaseKeyFor(work, PH_MOVEMENT)) {
        delete flags[F_BLESSED];
        cleared.push(`${uid}.${F_BLESSED}`);
      }
    }
    if (newPhase === PH_COMMAND) {
      const ac = flags[F_ACUMEN];
      if (isDict(ac) && gint(ac.player, 0) === active) {
        delete flags[F_ACUMEN];
        if (gint(flags[F_UNIT_DOCTRINE_EXPIRES] ?? 0) === active) {
          delete flags[F_UNIT_DOCTRINE];
          delete flags[F_UNIT_DOCTRINE_EXPIRES];
        }
        cleared.push(`${uid}.${F_ACUMEN}`);
      }
      const au = flags[F_AUTHOR];
      if (isDict(au) && gint(au.player, 0) === active) {
        delete flags[F_AUTHOR];
        cleared.push(`${uid}.${F_AUTHOR}`);
      }
    }
  }
  applyExtraDoctrinesInPlace(work);
  const hd = checkHomersAfterMove(env, work);
  for (const c of hd) {
    // GameState.apply_state_changes(hd): every op is `remove units.<id>.flags.<F_HOMER>`.
    const parts = gstr((c as Dict).path).split('.');
    const f = dictOr(dictOr(all[parts[1]]).flags);
    delete f[parts[3]];
  }
  if (cleared.length > 0) log(env, `phase ${oldPhase} -> ${newPhase} expired [${cleared.map((x) => `"${x}"`).join(', ')}]`);
}

/**
 * SMAbilitiesA._apply_extra_doctrines (:1393), in place: Codex Adept (all
 * three doctrines on Guilliman's unit) and Author of the Codex through
 * flags.sw11e_doctrine_extra; F_EXTRA_MINE remembers what this module added.
 */
export function applyExtraDoctrinesInPlace(work: Dict): void {
  const all = units(work);
  const want: { [uid: string]: string[] } = {};
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (has(work, u, 'codex_adept') && isAlive(u)) for (const gid of group(work, uid)) want[gid] = [...DOCTRINES];
  }
  for (const uid of Object.keys(all)) {
    const au = dictOr(dictOr(all[uid]).flags)[F_AUTHOR];
    if (isDict(au)) {
      const d = gstr(au.doctrine ?? '');
      for (const gid of group(work, uid)) {
        const cur = want[gid] ?? [];
        if (d !== '' && !cur.includes(d)) cur.push(d);
        want[gid] = cur;
      }
    }
  }
  for (const uid of Object.keys(all)) {
    const u = all[uid];
    if (!isDict(u)) continue;
    if (!isDict(u.flags)) u.flags = {};
    const flags = u.flags as Dict;
    const mine = arrOr(flags[F_EXTRA_MINE]);
    const extra = [...arrOr(flags[F_DOCTRINE_EXTRA])];
    for (const d of mine) {
      const i = extra.indexOf(d);
      if (i >= 0) extra.splice(i, 1);
    }
    const add = want[uid] ?? [];
    const added: unknown[] = [];
    for (const d of add) {
      if (!extra.includes(d)) {
        extra.push(d);
        added.push(d);
      }
    }
    if (extra.length === 0) delete flags[F_DOCTRINE_EXTRA];
    else flags[F_DOCTRINE_EXTRA] = extra;
    if (added.length === 0) delete flags[F_EXTRA_MINE];
    else flags[F_EXTRA_MINE] = added;
  }
}

// ===========================================================================
// AI helper (_thunderous_helps, :2289)
// ===========================================================================

/** SMAbilitiesA._thunderous_helps: an enemy out of range now but within +6". */
export function thunderousHelps(env: HookEnv, unitId: string, player: number): boolean {
  const state = env.state;
  const l = loadoutOf(env);
  let maxR = 0.0;
  for (const gid of group(state, unitId)) {
    const w = getUnitWeapons(gid, state, l);
    for (const mid of Object.keys(w)) {
      for (const wid of w[mid]) {
        if (gstr(wid).endsWith('_melee')) continue;
        const prof = getWeaponProfile(gstr(wid), state, l) as Dict;
        maxR = Math.max(maxR, parseFloat(gstr(prof.range ?? 0)) || 0);
      }
    }
  }
  if (maxR <= 0.0) return false;
  let best = Infinity;
  for (const eid of enemyHeads(state, player)) best = Math.min(best, dist(state, unitId, eid));
  return best > maxR && best <= maxR + THUNDEROUS_RANGE_IN;
}

/** Measurement.base_extent_px (px). */
export function baseExtentOf(m: Dict): number {
  return baseExtentPx(makeShape(m as GeomModel));
}
