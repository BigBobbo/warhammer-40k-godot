// SMAbilitiesC.gd (scripts/codex/space_marines, 1933 lines): Codex: Space
// Marines (11e) DATASHEET and WARGEAR abilities of the 29 generic datasheets
// of work package WP-M4c (passive modifiers, automatic triggers, expiry, the
// activated "ability cards" in the stratagem-window framework, the Declare
// Battle Formations choices, Strategium Command, AI scores).
//
// Port conventions (session Z5):
//   * every Godot static reads GameState globally; here every function takes
//     the HookEnv (env.state = the live state) first;
//   * Godot's in-place writes (on_phase_transition, _apply_permanent_grants)
//     become diffs (../common.ts inPlaceDiffs); functions that applied their
//     own diffs (on_fight_phase_start, on_unit_has_fought, use) return them
//     and the caller applies them;
//   * Common.roll_dice / RulesEngine.make_rng draw from env.ctx.seeds.make()
//     (one RNG per Godot make_rng call);
//   * GameConstants.edition is always 11 (the `_edition_11()` guards are gone);
//   * NetworkManager is not part of the engine (never networked here);
//   * prints become env.ctx.logger calls; GameEventLog lines are core gameLog.
//
// GODOT DEFECTs copied (.llm/godot-defects-copied.md, section Z5-C):
//   Z5-C1 _aquilon_project writes the attacker's flags (and the LIVE unit's)
//         from inside a query (RulesEngine.ork11e_ab_mods), outside the diff
//         pipeline: kept in place, as Godot does it.
//   Z5-C2 seeker_active measures with MissionManager._model_in_objective_range
//         and NO host areas (open-ground distance even for a terrain-hosted
//         objective), unlike every other objective-range test.

import { heal } from '../heal.ts';
import { diceFixes } from '../../engine/defects.ts';
import { gameLog } from '../../core/game-log.ts';
import { snapshotSharingStatic } from '../../core/shared-snapshot.ts';
import { selfApplied } from './group-api.ts';
import type { Change } from '../../core/diff.ts';
import { applyMortalWounds } from '../../damage/mortal-wounds.ts';
import { modelInObjectiveRange } from '../../missions/objectiveRange.ts';
import { stateTerrainPieces } from '../../missions/util.ts';
import { godotDefect } from '../../engine/defects.ts';
import { secureObjective } from '../../missions/secured.ts';
import { unitHasDeepStrike, unitHasScout } from '../../phases/setup/queries.ts';
import { rollVariableCharacteristic } from '../../rules/dice.ts';
import type { DiceRng } from '../../rules/dice.ts';
import { canEmbark } from '../../rules/transports.ts';
import { inEngagementRange } from '../../rules/movetypes/common.ts';
import { createTargetingMemo, hasLosToTargetUnit } from '../../rules/visibility.ts';
import type { CodexHooks, HookEnv } from '../hooks.ts';
import { applyStateChanges } from '../../core/diff.ts';
import { getAllWindowOffers } from '../../stratagems/offers.ts';
import { attachedGroupIds, codexRollDice, gint, groupLabel, groupTargetEntry, gstr, hasAnyKeyword, hasKeyword, headId, inPlaceDiffsOn, isAlive, unitDistanceInches, unitName, units, ADEPTUS_ASTARTES, forFaction } from '../common.ts';
import type { Dict } from '../common.ts';
import * as C from '../astartes/common.ts';

export type { Dict };

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const truthy = (v: unknown): boolean => !(v === null || v === undefined || v === false || v === 0 || v === '');

export const PX_PER_INCH = 40.0;

// GameState.Phase mirror.
export const PH_FORMATIONS = 0;
export const PH_COMMAND = 6;
export const PH_MOVEMENT = 7;
export const PH_SHOOTING = 8;
export const PH_CHARGE = 9;
export const PH_FIGHT = 10;

export const ST_UNDEPLOYED = 0;
export const ST_IN_RESERVES = 7;

export const KW_AA = 'ADEPTUS ASTARTES';

/** SMAbilitiesC.gd:66 SHEETS: the M4c datasheets (folded names). */
export const SHEETS: readonly string[] = ['captain on bike', 'gladiator lancer', 'judiciar', 'kayvaan shrike', 'korsarro khan',
  'land speeder', 'outrider squad', 'redemptor dreadnought', 'reiver squad', 'repulsor',
  'repulsor executioner', 'rhino', 'vulkan hestan', 'company heroes', 'apothecary', 'ancient',
  'assault intercessors with jump packs', 'aethon shaan', 'caanok var', 'suboden khan',
  'cato sicarius', 'victrix honour guard', 'captain titus', 'wardens of ultramar',
  'eradicator squad with heavy bolters', 'marneus calgar', 'invader atvs', 'kaius konorius',
  'eradicator squad with melta rifles'];

/** SMAbilitiesC.gd:76 ABILITIES: slug -> [folded printed ability name, [datasheets that print it]]. */
export const ABILITIES: { readonly [slug: string]: readonly [string, readonly string[]] } = {
  strategic_acumen: ['strategic acumen', ['captain on bike']],
  into_the_fray: ['into the fray', ['captain on bike']],
  aquilon_optics: ['aquilon optics', ['gladiator lancer']],
  tempormortis: ['tempormortis', ['judiciar']],
  trifold_path_of_shadow: ['trifold path of shadow', ['kayvaan shrike']],
  echo_of_the_ravenspire: ['echo of the ravenspire', ['kayvaan shrike']],
  trophy_taker: ['trophy taker', ['korsarro khan']],
  for_the_khan: ['for the khan', ['korsarro khan']],
  purgation_run: ['purgation run', ['land speeder']],
  full_throttle_assault: ['full throttle assault', ['outrider squad']],
  duty_eternal: ['duty eternal', ['redemptor dreadnought']],
  terror_troops: ['terror troops', ['reiver squad']],
  fearsome_assault: ['fearsome assault', ['reiver squad']],
  grapnel_launchers: ['grapnel launchers', ['reiver squad']],
  grav_chutes: ['grav chutes', ['reiver squad']],
  combat_embarkation: ['combat embarkation', ['repulsor']],
  executioner: ['executioner', ['repulsor executioner']],
  veiling_smoke: ['veiling smoke', ['rhino']],
  seeker_of_the_unfound: ['seeker of the unfound', ['vulkan hestan']],
  forgefather: ['forgefather', ['vulkan hestan']],
  raise_the_banner: ['raise the banner', ['company heroes', 'ancient', 'wardens of ultramar']],
  command_squad: ['command squad', ['company heroes']],
  narthecium: ['narthecium', ['apothecary']],
  honour_of_the_company: ['honour of the company', ['ancient']],
  hammer_of_wrath: ['hammer of wrath', ['assault intercessors with jump packs']],
  master_of_shadows: ['master of shadows', ['aethon shaan']],
  blackwing_mantle: ['blackwing mantle', ['aethon shaan']],
  cold_and_calculating: ['cold and calculating', ['caanok var']],
  cerebrex_logic_engine: ['cerebrex logic engine', ['caanok var']],
  spear_of_chogoris: ['spear of chogoris', ['suboden khan']],
  skilled_riders: ['skilled riders', ['suboden khan']],
  captain_of_the_honour_guard: ['captain of the honour guard', ['cato sicarius']],
  knight_champion_of_macragge: ['knight champion of macragge', ['cato sicarius']],
  honour_or_death: ['honour or death', ['cato sicarius']],
  glory_of_ultramar: ['glory of ultramar', ['victrix honour guard']],
  honour_guard_of_macragge: ['honour guard of macragge', ['victrix honour guard']],
  banner_of_macragge: ['banner of macragge', ['victrix honour guard']],
  press_the_attack: ['press the attack', ['captain titus']],
  righteous_fury: ['righteous fury', ['captain titus']],
  honour_of_ultramar: ['honour of ultramar', ['captain titus']],
  strategium_command: ['strategium command', ['wardens of ultramar']],
  overlapping_destruction: ['overlapping destruction', ['eradicator squad with heavy bolters']],
  codex_adept: ['codex adept', ['marneus calgar']],
  master_tactician: ['master tactician', ['marneus calgar']],
  thunderhawk_insertion: ['thunderhawk insertion', ['marneus calgar']],
  aggressive_reconnaissance: ['aggressive reconnaissance', ['invader atvs']],
  veteran_bodyguard: ['veteran bodyguard', ['kaius konorius']],
  calgars_champion: ['calgars champion', ['kaius konorius']],
  total_obliteration: ['total obliteration', ['eradicator squad with melta rifles']],
};

/** Wargear abilities: also present when the roster's wargear lists the item. */
export const WARGEAR_ITEMS: { readonly [slug: string]: string } = { grapnel_launchers: 'grapnel launchers', grav_chutes: 'grav chutes', banner_of_macragge: 'banner of macragge' };

export const DISPLAY: { readonly [slug: string]: string } = {
  strategic_acumen: 'Strategic Acumen', into_the_fray: 'Into the Fray', aquilon_optics: 'Aquilon Optics',
  tempormortis: 'Tempormortis', trifold_path_of_shadow: 'Trifold Path of Shadow',
  echo_of_the_ravenspire: 'Echo of the Ravenspire', trophy_taker: 'Trophy Taker', for_the_khan: 'For the Khan!',
  purgation_run: 'Purgation Run', full_throttle_assault: 'Full-throttle Assault', duty_eternal: 'Duty Eternal',
  terror_troops: 'Terror Troops', fearsome_assault: 'Fearsome Assault', grapnel_launchers: 'Grapnel Launchers',
  grav_chutes: 'Grav-chutes', combat_embarkation: 'Combat Embarkation', executioner: 'Executioner',
  veiling_smoke: 'Veiling Smoke', seeker_of_the_unfound: 'Seeker of the Unfound', forgefather: 'Forgefather',
  raise_the_banner: 'Raise the Banner', command_squad: 'Command Squad', narthecium: 'Narthecium',
  honour_of_the_company: 'Honour of the Company', hammer_of_wrath: 'Hammer of Wrath',
  master_of_shadows: 'Master of Shadows', blackwing_mantle: 'Blackwing Mantle',
  cold_and_calculating: 'Cold and Calculating', cerebrex_logic_engine: 'Cerebrex Logic Engine',
  spear_of_chogoris: 'Spear of Chogoris', skilled_riders: 'Skilled Riders',
  captain_of_the_honour_guard: 'Captain of the Honour Guard', knight_champion_of_macragge: 'Knight Champion of Macragge',
  honour_or_death: 'Honour or Death', glory_of_ultramar: 'Glory of Ultramar',
  honour_guard_of_macragge: 'Honour Guard of Macragge', banner_of_macragge: 'Banner of Macragge',
  press_the_attack: 'Press the Attack', righteous_fury: 'Righteous Fury', honour_of_ultramar: 'Honour of Ultramar',
  strategium_command: 'Strategium Command', overlapping_destruction: 'Overlapping Destruction',
  codex_adept: 'Codex Adept', master_tactician: 'Master Tactician', thunderhawk_insertion: 'Thunderhawk Insertion',
  aggressive_reconnaissance: 'Aggressive Reconnaissance', veteran_bodyguard: 'Veteran Bodyguard',
  calgars_champion: "Calgar's Champion", total_obliteration: 'Total Obliteration',
};

// --- flags (sm11e_abc_*) ---
export const F_PHASE_USES = 'sm11e_abc_phase_uses';
export const F_DOCTRINE_SRC = 'sm11e_abc_doctrine_src';
export const F_CODEX_ADEPT = 'sm11e_abc_codex_adept';
export const F_MOBILE = 'sm11e_abc_mobile';
export const F_NO_CHARGE = 'sm11e_abc_no_charge';
export const F_SEEKER_OBJ = 'sm11e_abc_seeker_objective';
export const F_FORGEFATHER = 'sm11e_abc_forgefather';
export const F_OVERLAP = 'sm11e_abc_overlap';
export const F_COLD = 'sm11e_abc_cold';
export const F_RF = 'sm11e_abc_righteous_fury';
export const F_BANNER = 'sm11e_abc_banner_of_macragge';
export const F_SHADOWS = 'sm11e_abc_master_of_shadows';
export const F_AQUILON = 'sm11e_abc_aquilon';
export const F_DEEP_STRIKE = 'sm11e_abc_deep_strike';
export const F_SCOUTS = 'sm11e_abc_scouts';
export const F_FORMATION_PICK = 'sm11e_abc_formation_pick';
export const PT_FLAG = 'cus11e_prime_target';
export const SW_DOCTRINE = 'sw11e_doctrine';
export const SW_DOCTRINE_EXPIRES = 'sw11e_doctrine_expires_player';
export const SW_DOCTRINE_EXTRA = 'sw11e_doctrine_extra';
export const ORK_MOBILE = 'ork11e_mobile';
export const ARMY_USES = 'sm11e_abc_army_uses';

export const SID_PREFIX = 'sm11e_abc_';

export const MASTER_TACTICIAN_RANGE_IN = 9.0;
export const FORGEFATHER_RANGE_IN = 24.0;
export const KNIGHT_CHAMPION_RANGE_IN = 8.0;
export const KNIGHT_CHAMPION_MOVE_IN = 6.0;
export const TERROR_RANGE_IN = 3.0;
export const ISOLATED_RANGE_IN = 6.0;
export const EMBARK_RANGE_IN = 3.0;
export const TRIFOLD_DETECTION_IN = -3.0;
export const SEEKER_OC = 10;
export const SEEKER_LD = 5;
export const SEEKER_FNP = 4;
export const VETERAN_BODYGUARD_FNP = 4;
export const HONOUR_OF_ULTRAMAR_PASS = 2;

// ===========================================================================
// Names / membership (SMAbilitiesC.gd:200-387)
// ===========================================================================

/** fold is pure: memoised per name (perf; the datasheet / ability / wargear names are a small set). */
const FOLDED = new Map<string, string>();

/** SMAbilitiesC.fold (:203): lower case, apostrophes removed, "(…)" dropped, non-alphanumerics -> one space. */
export function fold(name: string): string {
  let hit = FOLDED.get(name);
  if (hit === undefined) {
    hit = foldUncached(name);
    if (FOLDED.size < 20000) FOLDED.set(name, hit);
  }
  return hit;
}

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

function abilityName(ab: unknown): string {
  if (typeof ab === 'string') return ab;
  if (isDict(ab)) return gstr(ab.name ?? '');
  return '';
}

/** SMAbilitiesC.sheet_of (:231). */
export function sheetOf(u: Dict): string {
  return fold(gstr(dictOr(u?.meta).name ?? ''));
}

export function isM4cSheet(u: Dict): boolean {
  return SHEETS.includes(sheetOf(u));
}

/** SMAbilitiesC.is_sm_unit (:238): an ADEPTUS ASTARTES unit of a Space Marine army. */
export function isSmUnit(env: HookEnv, u: Dict): boolean {
  if (!isDict(u) || C.noKeys(u) || !hasKeyword(u, KW_AA)) return false;
  return C.isSmArmy(env.state, gint(u.owner, 0));
}

/** SMAbilitiesC._wargear_has (:244): "1x Grav-chutes". */
function wargearHas(u: Dict, itemFold: string): boolean {
  for (const w of dictOr(u?.meta).wargear ?? []) {
    let s = gstr(w).trim();
    const m = /^(\d+)\s*x\s*(.+)$/.exec(s);
    if (m) s = m[2];
    if (fold(s) === itemFold) return true;
  }
  return false;
}

/** SMAbilitiesC.has (:258): an M4c datasheet that lists the ability of `slug` (codex rules apply). */
export function has(env: HookEnv, u: Dict, slug: string): boolean {
  const row = ABILITIES[slug];
  if (row === undefined || !isDict(u) || C.noKeys(u)) return false;
  if (!row[1].includes(sheetOf(u))) return false;
  const want = row[0];
  let found = false;
  for (const ab of dictOr(u.meta).abilities ?? []) {
    if (fold(abilityName(ab)) === want) {
      found = true;
      break;
    }
  }
  if (!found && Object.hasOwn(WARGEAR_ITEMS, slug)) found = wargearHas(u, WARGEAR_ITEMS[slug]);
  return found && isSmUnit(env, u);
}

export function hasId(env: HookEnv, unitId: string, slug: string): boolean {
  return has(env, unit(env, unitId), slug);
}

/** SMAbilitiesC.display (:277). */
export function display(slug: string): string {
  return DISPLAY[slug] ?? slug;
}

function unit(env: HookEnv, unitId: string): Dict {
  if (unitId === '') return {};
  return dictOr(units(env.state)[unitId]);
}

export function group(env: HookEnv, unitId: string): string[] {
  return attachedGroupIds(env.state, unitId);
}

function head(env: HookEnv, unitId: string): string {
  return headId(env.state, unitId);
}

/** SMAbilitiesC.group_holder (:287): the first component of the (Attached) unit that has `slug`, or "". */
export function groupHolder(env: HookEnv, unitId: string, slug: string): string {
  if (unitId === '') return '';
  for (const gid of group(env, unitId)) if (hasId(env, gid, slug)) return gid;
  return '';
}

export function groupHas(env: HookEnv, unitId: string, slug: string): boolean {
  return groupHolder(env, unitId, slug) !== '';
}

const uidOf = (u: Dict): string => gstr(u?.id ?? '');

/** SMAbilitiesC._gflag (:302): the flag on the first component that has it, else null. */
function gflag(env: HookEnv, unitId: string, flag: string): unknown {
  for (const gid of group(env, unitId)) {
    const f = dictOr(unit(env, gid).flags);
    if (Object.hasOwn(f, flag)) return f[flag];
  }
  return null;
}

function groupShocked(env: HookEnv, unitId: string): boolean {
  for (const gid of group(env, unitId)) if (C.isBattleShocked(unit(env, gid))) return true;
  return false;
}

function groupCharged(env: HookEnv, unitId: string): boolean {
  for (const gid of group(env, unitId)) if (truthy(dictOr(unit(env, gid).flags).charged_this_turn ?? false)) return true;
  return false;
}

const phaseOf = (env: HookEnv): number => gint(dictOr(env.state?.meta).phase, -1);
const roundOf = (env: HookEnv): number => gint(dictOr(env.state?.meta).battle_round, 1);
const activeOf = (env: HookEnv): number => gint(dictOr(env.state?.meta).active_player, 1);

/** SMAbilitiesC._phase_key (:330): "round:active:phase". */
export function phaseKey(env: HookEnv): string {
  return `${roundOf(env)}:${activeOf(env)}:${phaseOf(env)}`;
}

export function turnKey(env: HookEnv): string {
  return `${roundOf(env)}:${activeOf(env)}`;
}

function dist(env: HookEnv, aId: string, bId: string): number {
  return C.groupDistanceInches(env.state, aId, bId);
}

/** SMAbilitiesC._visible (:342): RulesEngine._has_los_to_target_unit between the heads. */
function visible(env: HookEnv, fromId: string, toId: string): boolean {
  return hasLosToTargetUnit(head(env, fromId), head(env, toId), env.state, { memo: createTargetingMemo(), env });
}

function engaged(env: HookEnv, unitId: string): boolean {
  for (const gid of group(env, unitId)) if (C.isEngaged(env.state, gid)) return true;
  return false;
}

function isMv(env: HookEnv, unitId: string): boolean {
  return C.groupHasKeyword(env.state, unitId, 'MONSTER') || C.groupHasKeyword(env.state, unitId, 'VEHICLE');
}

function aliveModels(env: HookEnv, unitId: string): number {
  let n = 0;
  for (const gid of group(env, unitId)) for (const m of unit(env, gid).models ?? []) if (truthy(m.alive ?? true)) n++;
  return n;
}

/** StableSort.sort(arr, less): a stable sort by `less` (JS sort is stable). */
function stableSort<T>(arr: T[], less: (a: T, b: T) => boolean): T[] {
  return arr.sort((a, b) => (less(a, b) ? -1 : less(b, a) ? 1 : 0));
}

function sortedByDistance(env: HookEnv, fromId: string, ids: string[]): string[] {
  return stableSort([...ids], (a, b) => dist(env, fromId, a) < dist(env, fromId, b));
}

function unitOptions(env: HookEnv, ids: readonly string[], prompt: string): Dict {
  return { kind: 'unit', prompt, options: ids.map((uid) => ({ id: uid, label: groupLabelOf(env, uid) })) };
}

function groupLabelOf(env: HookEnv, unitId: string): string {
  return groupLabel(env.state, unitId);
}

/** SMAbilitiesC._log (:384). */
function log(env: HookEnv, msg: string): void {
  env.ctx.logger.info(`SMAbilitiesC: ${msg}`);
}

/** SMAbilitiesC._event_log: GameEventLog.add_player_entry (core gameLog: the logger line + a game_log event). */
function eventLog(env: HookEnv, player: number, text: string): void {
  gameLog(env.ctx, player, text);
}

/** RulesEngine.make_rng() (the shared test-seed counter). */
function makeRng(env: HookEnv): DiceRng {
  return env.ctx.seeds.make();
}

/** SWCommon.roll_dice(count, sides): one make_rng per call. */
function rollDice(env: HookEnv, count: number, sides = 6): number[] {
  return codexRollDice(makeRng(env), count, sides);
}

// ===========================================================================
// Usage limits (SMAbilitiesC.gd:391-428)
// ===========================================================================

function armyUses(env: HookEnv, player: number): unknown {
  return dictOr(dictOr(env.state?.players)[String(player)])[ARMY_USES];
}

export function armyUsedInBattle(env: HookEnv, player: number, slug: string): boolean {
  const uses = armyUses(env, player);
  return isDict(uses) && gstr(uses[slug] ?? '') === 'battle';
}

function armyBattleDiff(env: HookEnv, player: number, slug: string): Change {
  const uses = armyUses(env, player);
  const nd: Dict = isDict(uses) ? { ...uses } : {};
  nd[slug] = 'battle';
  return { op: 'set', path: `players.${player}.${ARMY_USES}`, value: nd } as Change;
}

export function armyUsedThisPhase(env: HookEnv, player: number, slug: string): boolean {
  const uses = armyUses(env, player);
  return isDict(uses) && gstr(uses[slug] ?? '') === phaseKey(env);
}

function armyPhaseDiff(env: HookEnv, player: number, slug: string): Change {
  const uses = armyUses(env, player);
  const nd: Dict = isDict(uses) ? { ...uses } : {};
  nd[slug] = phaseKey(env);
  return { op: 'set', path: `players.${player}.${ARMY_USES}`, value: nd } as Change;
}

export function usedThisPhase(env: HookEnv, holderId: string, slug: string): boolean {
  const uses = dictOr(unit(env, holderId).flags)[F_PHASE_USES];
  return isDict(uses) && gstr(uses[slug] ?? '') === phaseKey(env);
}

function phaseUseDiff(env: HookEnv, holderId: string, slug: string): Change {
  const uses = dictOr(unit(env, holderId).flags)[F_PHASE_USES];
  const nd: Dict = isDict(uses) ? { ...uses } : {};
  nd[slug] = phaseKey(env);
  return { op: 'set', path: `units.${holderId}.flags.${F_PHASE_USES}`, value: nd } as Change;
}

// ===========================================================================
// PASSIVE COMBAT MODIFIERS (SMAbilitiesC.gd:431-604)
// ===========================================================================

export function emptyMods(): Dict {
  return { hit_plus: false, hit_minus: false, hit_reroll: '', ignore_hit_penalties: false, wound_plus: false, wound_reroll: '', ap: 0, damage: 0, strength: 0, attacks: 0, sustained: 0, lethal: false, sources: [] };
}

function src(m: Dict, name: string, kind: string, effect: string, note = ''): void {
  (m.sources as Dict[]).push({ name, kind, effect, note });
}

function rerollMax(a: string, b: string): string {
  const rank: { [k: string]: number } = { '': 0, ones: 1, failed: 2 };
  return (rank[a] ?? 0) >= (rank[b] ?? 0) ? a : b;
}

/**
 * SMAbilitiesC.merge_attack_mods (:438): the M4c contribution, merged INTO `m`
 * (the aggregator's result, in place). Also projects Aquilon Optics.
 */
export function mergeAttackMods(env: HookEnv, m: Dict, actor: Dict, target: Dict, weaponProfile: Dict, isMelee: boolean, board: Dict = {}, bearerIds: unknown[] = []): void {
  if (!isDict(actor) || Object.keys(actor).length === 0) return;
  aquilonProject(env, actor, target, isMelee, board);
  const c = attackMods(env, actor, target, weaponProfile, isMelee, board, bearerIds);
  if ((c.sources as unknown[]).length === 0) return;
  m.hit_plus = truthy(m.hit_plus ?? false) || c.hit_plus;
  m.hit_minus = truthy(m.hit_minus ?? false) || c.hit_minus;
  m.hit_reroll = rerollMax(gstr(m.hit_reroll ?? ''), c.hit_reroll);
  m.ignore_hit_penalties = truthy(m.ignore_hit_penalties ?? false) || c.ignore_hit_penalties;
  m.wound_plus = truthy(m.wound_plus ?? false) || c.wound_plus;
  m.wound_reroll = rerollMax(gstr(m.wound_reroll ?? ''), c.wound_reroll);
  m.ap = gint(m.ap, 0) + gint(c.ap, 0);
  m.damage = gint(m.damage, 0) + gint(c.damage, 0);
  m.strength = gint(m.strength, 0) + gint(c.strength, 0);
  m.attacks = gint(m.attacks, 0) + gint(c.attacks, 0);
  m.sustained = Math.max(gint(m.sustained, 0), gint(c.sustained, 0));
  m.lethal = truthy(m.lethal ?? false) || c.lethal;
  if (!Object.hasOwn(m, 'sources')) m.sources = [];
  (m.sources as unknown[]).push(...(c.sources as unknown[]));
}

/** SMAbilitiesC._weapon_text (:464). */
function weaponText(wp: Dict): string {
  const parts: string[] = [gstr(wp?.name ?? ''), gstr(wp?.special_rules ?? '')];
  for (const kw of wp?.keywords ?? []) parts.push(gstr(kw));
  return parts.join(' ').toLowerCase();
}

/** SMAbilitiesC.is_below_half_strength_combined: GameState.is_below_half_strength_combined (live state). */
function isBelowHalfStrengthCombined(env: HookEnv, unitId: string): boolean {
  const all = units(env.state);
  const u = dictOr(all[unitId]);
  if (Object.keys(u).length === 0) return false;
  const chars: unknown[] = dictOr(u.attachment_data).attached_characters ?? [];
  const models: Dict[] = u.models ?? [];
  if (chars.length === 0) {
    if (models.length === 0) return false;
    const alive = models.filter((m) => truthy(m.alive ?? true)).length;
    if (alive === 0) return false;
    if (models.length === 1) {
      const maxW = models[0].wounds ?? 1;
      return (models[0].current_wounds ?? maxW) * 2 < maxW;
    }
    return alive * 2 < models.length;
  }
  let total = models.length;
  let alive = models.filter((m) => truthy(m.alive ?? true)).length;
  for (const cid of chars) {
    const cu = dictOr(all[gstr(cid)]);
    if (Object.keys(cu).length === 0) continue;
    for (const m of cu.models ?? []) {
      total += 1;
      if (truthy(m.alive ?? true)) alive += 1;
    }
  }
  if (alive === 0) return false;
  return alive * 2 < total;
}

/** SMAbilitiesC.attack_mods (:470). */
export function attackMods(env: HookEnv, actor: Dict, target: Dict, weaponProfile: Dict, isMelee: boolean, _board: Dict = {}, _bearerIds: unknown[] = []): Dict {
  const m = emptyMods();
  const actorId = uidOf(actor);
  if (actorId === '' || !isDict(actor) || Object.keys(actor).length === 0) return m;
  const owner = gint(actor.owner, 0);
  const targetId = uidOf(target);
  const targetOk = targetId !== '' && isDict(target) && Object.keys(target).length > 0;
  const targetHead = targetOk ? head(env, targetId) : '';

  // Forgefather: any friendly ADEPTUS ASTARTES attacker vs the marked unit.
  if (targetOk && !isMelee && hasKeyword(actor, KW_AA) && C.isSmArmy(env.state, owner)) {
    const ff = gflag(env, targetHead, F_FORGEFATHER);
    if (isDict(ff) && gint(ff.player, 0) === owner && gstr(ff.phase_key ?? '') === phaseKey(env)) {
      const wt = weaponText(weaponProfile);
      if (wt.includes('melta') || wt.includes('torrent')) {
        m.strength += 2;
        src(m, 'Forgefather', 'other', 'strength', "[MELTA]/[TORRENT] attack vs the Forgefather's chosen unit: +2 S");
      }
    }
  }

  // Every ability below is held by an M4c component.
  let anyM4c = false;
  for (const gid of group(env, actorId)) {
    if (isM4cSheet(unit(env, gid))) {
      anyM4c = true;
      break;
    }
  }
  if (!anyM4c && !isM4cSheet(actor)) return m;
  const charged = groupCharged(env, actorId) || truthy(dictOr(actor.flags).charged_this_turn ?? false);
  const targetChar = targetOk && C.groupHasKeyword(env.state, targetHead, 'CHARACTER');
  const targetMv = targetOk && isMv(env, targetHead);

  // "this model" abilities
  if (targetChar && has(env, actor, 'calgars_champion')) {
    m.hit_reroll = rerollMax(m.hit_reroll, 'ones');
    m.wound_reroll = rerollMax(m.wound_reroll, 'ones');
    src(m, "Calgar's Champion", 'hit', 'reroll_ones', 'target is a CHARACTER unit');
    src(m, "Calgar's Champion", 'wound', 'reroll_ones', 'target is a CHARACTER unit');
  }

  // "this unit" abilities
  if (targetChar && groupHas(env, actorId, 'trophy_taker')) {
    m.hit_reroll = rerollMax(m.hit_reroll, 'ones');
    m.wound_reroll = rerollMax(m.wound_reroll, 'ones');
    src(m, 'Trophy Taker', 'hit', 'reroll_ones', 'target is a CHARACTER unit');
    src(m, 'Trophy Taker', 'wound', 'reroll_ones', 'target is a CHARACTER unit');
  }
  if (isMelee && charged && groupHas(env, actorId, 'for_the_khan')) {
    m.wound_plus = true;
    src(m, 'For the Khan!', 'wound', 'plus_one', '[LANCE]: made a charge move this turn');
  }
  if (isMelee && charged && groupHas(env, actorId, 'full_throttle_assault')) {
    const wname = gstr(weaponProfile?.name ?? '').toLowerCase();
    m.sustained = Math.max(m.sustained, 1);
    if (wname.includes('thunder hammer')) {
      m.hit_plus = true;
      src(m, 'Full-throttle Assault', 'hit', 'plus_one', 'charged: Thunder Hammer +1 to hit and [SUSTAINED HITS 1]');
    } else {
      m.damage += 1;
      src(m, 'Full-throttle Assault', 'other', 'damage', 'charged: melee +1 D and [SUSTAINED HITS 1]');
    }
  }
  if (!isMelee && targetOk && groupHas(env, actorId, 'executioner')) {
    if (!isBelowHalfStrengthCombined(env, targetHead)) {
      m.hit_plus = true;
      src(m, 'Executioner', 'hit', 'plus_one', 'target is not below half-strength');
    }
  }
  if (!isMelee && targetOk && phaseOf(env) === PH_SHOOTING && activeOf(env) === owner && groupHas(env, actorId, 'aggressive_reconnaissance') && isolatedFromOtherEnemies(env, targetHead)) {
    m.wound_plus = true;
    src(m, 'Aggressive Reconnaissance', 'wound', 'plus_one', 'your Shooting phase: target is more than 6" from any other enemy unit');
  }
  if (isMelee && groupHas(env, actorId, 'press_the_attack')) {
    const titus = groupHolder(env, actorId, 'press_the_attack');
    if (C.doctrineActiveId(env.state, titus, 'assault') || C.doctrineActiveId(env.state, actorId, 'assault')) {
      m.sustained = Math.max(m.sustained, 1);
      src(m, 'Press the Attack', 'other', 'sustained_hits', 'assault doctrine active: melee [SUSTAINED HITS 1]');
    } else if (targetOk && !targetMv) {
      m.sustained = Math.max(m.sustained, 1);
      src(m, 'Press the Attack', 'other', 'sustained_hits', 'melee [SUSTAINED HITS 1] vs a non-MONSTER/VEHICLE unit');
    }
  }
  if (isMelee) {
    const rf = gflag(env, actorId, F_RF);
    if (isDict(rf) && gstr(rf.phase_key ?? '') === phaseKey(env)) {
      m.strength += 1;
      src(m, 'Righteous Fury', 'other', 'strength', 'melee +1 S this phase');
    }
    if (gstr(gflag(env, actorId, F_BANNER)) === phaseKey(env)) {
      m.strength += 1;
      m.attacks += 1;
      src(m, 'Banner of Macragge', 'other', 'attacks', 'melee +1 A and +1 S');
    }
  }
  const cold = gflag(env, actorId, F_COLD);
  if (isDict(cold) && gstr(cold.phase_key ?? '') === phaseKey(env) && targetOk) {
    const mode = gstr(cold.mode ?? '');
    if (targetMv && (mode === 'lethal' || mode === 'both')) {
      m.lethal = true;
      src(m, 'Cold and Calculating', 'other', 'lethal_hits', '[LETHAL HITS] vs MONSTER/VEHICLE');
    }
    if (!targetMv && (mode === 'sustained' || mode === 'both')) {
      m.sustained = Math.max(m.sustained, 1);
      src(m, 'Cold and Calculating', 'other', 'sustained_hits', '[SUSTAINED HITS 1] vs non-MONSTER/VEHICLE');
    }
  }
  if (!isMelee && targetOk) {
    const ov = gflag(env, actorId, F_OVERLAP);
    if (isDict(ov) && gstr(ov.phase_key ?? '') === phaseKey(env) && head(env, gstr(ov.target ?? '')) === targetHead &&
      gstr(weaponProfile?.name ?? '').toLowerCase().includes('heavy bolter') && groupHas(env, actorId, 'overlapping_destruction')) {
      const n = aliveModels(env, targetHead);
      const bonus = Math.trunc(n / 5);
      if (bonus > 0) m.attacks += bonus;
      src(m, 'Overlapping Destruction', 'other', 'attacks', `Heavy Bolter [BLAST 1] vs the selected unit: +${bonus} attack(s) (${n} models)`);
    }
  }
  return m;
}

/** SMAbilitiesC.isolated_from_other_enemies (:568). */
export function isolatedFromOtherEnemies(env: HookEnv, enemyHead: string): boolean {
  const eowner = gint(unit(env, enemyHead).owner, 0);
  for (const oid of C.friendlyHeads(env.state, eowner)) {
    if (oid === enemyHead) continue;
    if (dist(env, enemyHead, oid) <= ISOLATED_RANGE_IN + 0.001) return false;
  }
  return true;
}

/**
 * SMAbilitiesC._aquilon_project (:587): AQUILON OPTICS rides the Custodes
 * single-re-roll grant (cus11e_prime_target), projected onto the attacker
 * unit for each target, and mirrored onto the live unit. GODOT DEFECT Z5-C1:
 * Godot writes those flags from inside a query (copied: the same flags end up
 * written). The writes go through the core applier on the board that holds
 * each unit (`board` for the attacker's board copy, env.state for the live
 * unit): the applier copies shared / owned containers before writing below
 * them (copy on write, .llm/owned-freeze-gate.md), so the writes are
 * freeze-safe and a query run on a scratch copy cannot reach the live board.
 */
function aquilonProject(env: HookEnv, actor: Dict, target: Dict, isMelee: boolean, board: Dict): void {
  if (isMelee || !has(env, actor, 'aquilon_optics')) return;
  const uid = uidOf(actor);
  const liveUnits = units(env.state);
  const boardUnits = isDict(board) ? dictOr(board.units) : {};
  // The attacker: the board's unit, the live unit, or (unrooted dict) itself.
  if (uid !== '' && boardUnits[uid] === actor && board !== env.state) aquilonProjectOne(env, board, uid, actor, target);
  else if (uid !== '' && liveUnits[uid] === actor) aquilonProjectOne(env, env.state, uid, actor, target);
  else aquilonProjectOne(env, null, uid, actor, target);
  const live = dictOr(liveUnits[uid]);
  if (Object.keys(live).length > 0 && live !== actor) aquilonProjectOne(env, env.state, uid, live, target);
}

/** SMAbilitiesC._aquilon_project_one: the ledger F_AQUILON + the projected grant, as applier writes on `root` (null: an unrooted dict, written directly). */
function aquilonProjectOne(env: HookEnv, root: Dict | null, uid: string, actor: Dict, target: Dict): void {
  const ops: Change[] = [];
  const base = `units.${uid}.flags`;
  const flags: Dict = isDict(actor.flags) ? actor.flags : {};
  if (!isDict(actor.flags)) ops.push({ op: 'set', path: base, value: {} } as Change);
  const key = phaseKey(env);
  let led: Dict = flags[F_AQUILON];
  if (!isDict(led) || gstr(led.key ?? '') !== key) led = { hit: true, wound: true, damage: true, key };
  else led = { ...led };
  const pt = flags[PT_FLAG];
  if (isDict(pt) && truthy(pt.sm11e_aquilon ?? false)) {
    for (const st of ['hit', 'wound', 'damage']) if (!truthy(pt[st] ?? true)) led[st] = false;
  }
  ops.push({ op: 'set', path: `${base}.${F_AQUILON}`, value: led } as Change);
  const tid = uidOf(target);
  if (tid !== '' && isMv(env, head(env, tid))) ops.push({ op: 'set', path: `${base}.${PT_FLAG}`, value: { hit: truthy(led.hit), wound: truthy(led.wound), damage: truthy(led.damage), sm11e_aquilon: true } } as Change);
  else if (isDict(pt) && truthy(pt.sm11e_aquilon ?? false)) ops.push({ op: 'remove', path: `${base}.${PT_FLAG}` } as Change);
  if (root !== null) {
    applyStateChanges(root, ops);
    return;
  }
  // An attacker dict no board holds: Godot's direct writes (nothing else shares it).
  if (!isDict(actor.flags)) actor.flags = {};
  for (const o of ops) {
    const k = o.path.slice(base.length + 1);
    if (k === '') continue;
    if (o.op === 'remove') delete actor.flags[k];
    else actor.flags[k] = (o as Dict).value;
  }
}

// ===========================================================================
// DEFENSIVE / MOVEMENT / MISC passive hooks (SMAbilitiesC.gd:622-922)
// ===========================================================================

/** SMAbilitiesC.incoming_wound_penalty_source (:627): Duty Eternal (S > T: -1 to wound). */
export function incomingWoundPenaltySource(env: HookEnv, target: Dict, strength: number, toughness: number): string {
  if (strength <= toughness) return '';
  const tid = uidOf(target);
  if (tid !== '' && groupHas(env, tid, 'duty_eternal')) return 'Duty Eternal';
  return '';
}

export function incomingWoundPenalty(env: HookEnv, target: Dict, strength: number, toughness: number): boolean {
  return incomingWoundPenaltySource(env, target, strength, toughness) !== '';
}

/** SMAbilitiesC.incoming_minus_one_wound (:641): Command Squad / Honour Guard of Macragge. */
export function incomingMinusOneWound(env: HookEnv, target: Dict): boolean {
  if (!isDict(target) || Object.keys(target).length === 0) return false;
  const tid = uidOf(target);
  if (tid === '') return false;
  return groupHas(env, tid, 'command_squad') || groupHas(env, tid, 'honour_guard_of_macragge');
}

/** SMAbilitiesC.advance_allows_charge (:650): Spear of Chogoris. */
export function advanceAllowsCharge(env: HookEnv, u: Dict): boolean {
  if (!isDict(u) || Object.keys(u).length === 0 || uidOf(u) === '') return false;
  return groupHas(env, uidOf(u), 'spear_of_chogoris');
}

/** SMAbilitiesC.ranged_attacks_have_assault (:656): For the Khan!, Spear of Chogoris. */
export function rangedAttacksHaveAssault(env: HookEnv, u: Dict): boolean {
  if (!isDict(u) || Object.keys(u).length === 0 || uidOf(u) === '') return false;
  return groupHas(env, uidOf(u), 'for_the_khan') || groupHas(env, uidOf(u), 'spear_of_chogoris');
}

/** SMAbilitiesC.roll_bonus (:663): Spear of Chogoris + assault doctrine: +1 advance / charge. */
export function rollBonus(env: HookEnv, unitId: string): Dict {
  const none = { bonus: 0, source: '' };
  if (unitId === '') return none;
  if (groupHolder(env, unitId, 'spear_of_chogoris') === '') return none;
  for (const gid of group(env, unitId)) if (C.doctrineActiveId(env.state, gid, 'assault')) return { bonus: 1, source: 'Spear of Chogoris (assault doctrine)' };
  return none;
}

/** SMAbilitiesC.charge_reroll_source (:677): Master of Shadows. */
export function chargeRerollSource(env: HookEnv, u: Dict): string {
  if (!isDict(u) || Object.keys(u).length === 0 || uidOf(u) === '') return '';
  return isDict(gflag(env, uidOf(u), F_SHADOWS)) ? 'Master of Shadows' : '';
}

/** SMAbilitiesC.blocks_charge (:687): Purgation Run (until the end of the turn). */
export function blocksCharge(env: HookEnv, u: Dict): boolean {
  if (!isDict(u) || Object.keys(u).length === 0) return false;
  return gstr(dictOr(u.flags)[F_NO_CHARGE] ?? '') === turnKey(env);
}

/** SMAbilitiesC.grants_stealth (:693): Trifold Path of Shadow. */
export function grantsStealth(env: HookEnv, u: Dict): boolean {
  if (!isDict(u) || Object.keys(u).length === 0 || uidOf(u) === '') return false;
  return groupHas(env, uidOf(u), 'trifold_path_of_shadow');
}

/** SMAbilitiesC.detection_range_bonus (:699). */
export function detectionRangeBonus(env: HookEnv, u: Dict): number {
  if (!isDict(u) || Object.keys(u).length === 0 || uidOf(u) === '') return 0.0;
  return groupHas(env, uidOf(u), 'trifold_path_of_shadow') ? TRIFOLD_DETECTION_IN : 0.0;
}

/** SMAbilitiesC.moves_through_models (:706): Grapnel Launchers. */
export function movesThroughModels(env: HookEnv, unitId: string): boolean {
  return unitId !== '' && groupHas(env, unitId, 'grapnel_launchers');
}

export function ignoresVerticalDistance(env: HookEnv, unitId: string): boolean {
  return movesThroughModels(env, unitId);
}

/** SMAbilitiesC.grants_deep_strike (:715): Grav-chutes / Thunderhawk Insertion. */
export function grantsDeepStrike(env: HookEnv, u: Dict): boolean {
  if (!isDict(u) || Object.keys(u).length === 0) return false;
  if (has(env, u, 'grav_chutes')) return true;
  return truthy(dictOr(u.flags)[F_DEEP_STRIKE] ?? false) && isSmUnit(env, u);
}

/** SMAbilitiesC.scouts_distance (:723): Cerebrex Logic Engine. */
export function scoutsDistance(env: HookEnv, u: Dict): number {
  if (!isDict(u) || Object.keys(u).length === 0) return 0.0;
  return truthy(dictOr(u.flags)[F_SCOUTS] ?? false) && isSmUnit(env, u) ? 6.0 : 0.0;
}

/** SMAbilitiesC.group_fights_first (:730): Tempormortis. */
export function groupFightsFirst(env: HookEnv, u: Dict): boolean {
  if (!isDict(u) || Object.keys(u).length === 0 || uidOf(u) === '') return false;
  return groupHas(env, uidOf(u), 'tempormortis');
}

/** SMAbilitiesC.leader_becomes_support (:737): Captain of the Honour Guard. */
export function leaderBecomesSupport(env: HookEnv, character: Dict): boolean {
  if (!has(env, character, 'captain_of_the_honour_guard')) return false;
  const owner = gint(character.owner, 0);
  const all = units(env.state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) === owner && hasKeyword(u, 'MARNEUS CALGAR') && isAlive(u)) return true;
  }
  return false;
}

/** SMAbilitiesC.unit_fnp (:749): Seeker of the Unfound 4+, Veteran Bodyguard 4+. */
export function unitFnp(env: HookEnv, u: Dict): number {
  if (!isDict(u) || Object.keys(u).length === 0) return 0;
  let best = 0;
  if (seekerActive(env, u)) best = SEEKER_FNP;
  const uid = uidOf(u);
  if (uid !== '' && hasKeyword(u, 'CHARACTER') && !has(env, u, 'veteran_bodyguard')) {
    for (const gid of group(env, uid)) {
      if (gid !== uid && hasId(env, gid, 'veteran_bodyguard') && isAlive(unit(env, gid))) best = best === 0 ? VETERAN_BODYGUARD_FNP : Math.min(best, VETERAN_BODYGUARD_FNP);
    }
  }
  return best;
}

/**
 * SMAbilitiesC.seeker_active (:765): Vulkan is within range of his objective.
 * GODOT DEFECT Z5-C2: MissionManager._model_in_objective_range(m, obj, [])
 * (no host areas: the open-ground distance even for a terrain objective).
 */
export function seekerActive(env: HookEnv, u: Dict): boolean {
  if (!has(env, u, 'seeker_of_the_unfound') || !C.isOnBattlefield(u)) return false;
  const oid = gstr(dictOr(u.flags)[F_SEEKER_OBJ] ?? '');
  if (oid === '') return false;
  const obj = C.objectiveById(env.state, oid);
  if (Object.keys(obj).length === 0) return false;
  // GODOT DEFECT Z5-C2 fixed (!godotDefect): the board's terrain, so a terrain objective's host areas count, as the mission code passes them
  // (14.02: "A model is within range of a terrain objective while it is within that terrain area").
  const features = godotDefect(env.ctx, 'Z5-C2') ? [] : stateTerrainPieces(env.state);
  for (const m of u.models ?? []) {
    if (truthy(m.alive ?? true) && m.position !== null && m.position !== undefined && modelInObjectiveRange(m, obj, features)) return true;
  }
  return false;
}

/** SMAbilitiesC.leadership (:781): Seeker of the Unfound Ld 5+. */
export function leadership(env: HookEnv, u: Dict, ld: number): number {
  if (seekerActive(env, u)) return Math.min(ld, SEEKER_LD);
  return ld;
}

/** SMAbilitiesC.model_oc (:788): Seeker (10), Honour of the Company (+1), Terror Troops (-1). */
export function modelOc(env: HookEnv, u: Dict, model: Dict, oc: number): number {
  if (!isDict(u) || C.noKeys(u)) return oc;
  const uid = uidOf(u);
  if (uid === '') return oc;
  let out = oc;
  if (seekerActive(env, u)) out = SEEKER_OC;
  if (groupHas(env, uid, 'honour_of_the_company') && C.isSmArmy(env.state, gint(u.owner, 0))) out += 1;
  if (out > 0 && model?.position !== null && model?.position !== undefined && terrorTroopsSource(env, u, model) !== '') out -= 1;
  return Math.max(out, 0);
}

/** SMAbilitiesC.terror_troops_source (:803): the Reiver unit within 3" of this ENEMY model, or "". */
export function terrorTroopsSource(env: HookEnv, u: Dict, model: Dict): string {
  const owner = gint(u.owner, 0);
  const all = units(env.state);
  // Every check here is a pure read, so their order does not matter: on a tracked state only the
  // Terror Troops units (holderIds, cached per state epoch); otherwise the owner first, has() last.
  const inRange = (rid: string, known: boolean): boolean => {
    const r = dictOr(all[rid]);
    const ro = gint(r.owner, 0);
    if (ro === owner || ro === 0 || (!known && !has(env, r, 'terror_troops')) || !C.isOnBattlefield(r)) return false;
    return unitDistanceInches({ models: [model] }, r) <= TERROR_RANGE_IN + 0.001;
  };
  const cached = C.holderIds(env.state, 'smc:terror_troops', (r) => has(env, r, 'terror_troops'));
  if (cached !== null) {
    for (const rid of cached) if (inRange(rid, true)) return rid;
  } else {
    for (const rid in all) if (Object.hasOwn(all, rid) && inRange(rid, false)) return rid;
  }
  return '';
}

/** SMAbilitiesC.stratagem_override (:819): Veiling Smoke (Rhino) / Blackwing Mantle (Aethon Shaan). */
export function stratagemOverride(env: HookEnv, player: number, stratagemId: string, targetUnitId: string): Dict {
  const none = { applies: false };
  if (targetUnitId === '') return none;
  const sid = stratagemId.replaceAll('_11e', '');
  const u = unit(env, targetUnitId);
  if (Object.keys(u).length === 0 || gint(u.owner, 0) !== player) return none;
  if (sid === 'smokescreen') {
    const rh = groupHolder(env, targetUnitId, 'veiling_smoke');
    if (rh === '') return none;
    if (gstr(dictOr(unit(env, rh).flags).sm11e_abc_veiling_smoke_stamp ?? '') === phaseKey(env)) return none;
    return { applies: true, source: 'Veiling Smoke', cost_delta: -1, flag: 'sm11e_abc_veiling_smoke_stamp', bearer_id: rh };
  }
  if (sid === 'heroic_intervention') {
    const ah = groupHolder(env, targetUnitId, 'blackwing_mantle');
    if (ah === '') return none;
    for (const hid of holders(env, player, 'blackwing_mantle', false)) {
      if (gstr(dictOr(unit(env, hid).flags).sm11e_abc_blackwing_stamp ?? '') === phaseKey(env)) return none;
    }
    return { applies: true, source: 'Blackwing Mantle', cost_delta: -1, flag: 'sm11e_abc_blackwing_stamp', bearer_id: ah };
  }
  return none;
}

/** SMAbilitiesC.stratagem_cp_discount (:848): Honour or Death (Heroic Intervention on Cato: -1 CP). 0 or 1. */
export function stratagemCpDiscount(env: HookEnv, player: number, stratagemId: string, targetUnitId: string): number {
  if (targetUnitId === '') return 0;
  if (stratagemId.replaceAll('_11e', '') !== 'heroic_intervention') return 0;
  const u = unit(env, targetUnitId);
  if (gint(u.owner, 0) !== player || !groupHas(env, targetUnitId, 'honour_or_death')) return 0;
  return 1;
}

/** SMAbilitiesC.reroll_damage (:861): Total Obliteration (re-roll a variable damage roll below average). */
export function rerollDamage(env: HookEnv, dmgResult: Dict, damageRaw: string, attacker: Dict, rng: DiceRng, isMelee: boolean): Dict {
  if (isMelee || !truthy(dmgResult?.rolled ?? false) || !isDict(attacker) || Object.keys(attacker).length === 0 || Object.hasOwn(dmgResult, 'sm11e_reroll_from')) return dmgResult;
  const aid = uidOf(attacker);
  if (aid === '' || !(has(env, attacker, 'total_obliteration') || groupHas(env, aid, 'total_obliteration'))) return dmgResult;
  if (Number(dmgResult.value ?? 0) >= avgDice(damageRaw)) return dmgResult;
  const again: Dict = { ...rollVariableCharacteristic(damageRaw, rng, diceFixes(env.ctx)) };
  log(env, `Total Obliteration: damage roll ${damageRaw} re-rolled ${gint(dmgResult.value, 0)} -> ${gint(again.value, 0)}`);
  again.sm11e_reroll_from = gint(dmgResult.value, 0);
  return again;
}

const isValidFloat = (s: string): boolean => /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s);

/** SMAbilitiesC._avg_dice (:877). */
export function avgDice(raw: string): number {
  let s = raw.toUpperCase().replaceAll(' ', '');
  let plus = 0.0;
  if (s.includes('+')) {
    const parts = s.split('+');
    s = parts[0];
    plus = isValidFloat(parts[1]) ? parseFloat(parts[1]) : 0.0;
  }
  const d = s.indexOf('D');
  if (d < 0) return isValidFloat(s) ? parseFloat(s) + plus : plus;
  const pre = s.slice(0, d);
  const n = d === 0 ? 1.0 : isValidFloat(pre) ? parseFloat(pre) : 1.0;
  const post = s.slice(d + 1);
  const faces = isValidFloat(post) ? parseFloat(post) : 6.0;
  return (n * (faces + 1.0)) / 2.0 + plus;
}

/** SMAbilitiesC.transport_capacity_keywords (:897): SPACE MARINES / ADEPTUS ASTARTES -> one keyword. */
export function transportCapacityKeywords(words: unknown[]): unknown[] {
  const out: unknown[] = [];
  let i = 0;
  while (i < words.length) {
    const w = gstr(words[i]).toUpperCase();
    const nxt = i + 1 < words.length ? gstr(words[i + 1]).toUpperCase() : '';
    if ((w === 'SPACE' && nxt === 'MARINES') || (w === 'ADEPTUS' && nxt === 'ASTARTES')) {
      if (!out.includes(KW_AA)) out.push(KW_AA);
      i += 2;
      continue;
    }
    out.push(gstr(words[i]));
    i += 1;
  }
  return out;
}

/** SMAbilitiesC.melee_cleave (:914): Into the Fray ([CLEAVE 1] after a charge). */
export function meleeCleave(env: HookEnv, attacker: Dict): number {
  if (!isDict(attacker) || Object.keys(attacker).length === 0) return 0;
  const aid = uidOf(attacker);
  if (aid === '' || !groupHas(env, aid, 'into_the_fray')) return 0;
  return groupCharged(env, aid) || truthy(dictOr(attacker.flags).charged_this_turn ?? false) ? 1 : 0;
}

/** SMAbilitiesC.fod_rule (:924): Honour of Ultramar (Fight On Death 2+ for Titus). */
export function fodRule(env: HookEnv, unitId: string, _idx: number): Dict {
  if (phaseOf(env) !== PH_FIGHT) return {};
  if (hasId(env, unitId, 'honour_of_ultramar')) return { source: 'Honour of Ultramar', pass: HONOUR_OF_ULTRAMAR_PASS };
  return {};
}

// ===========================================================================
// AUTOMATIC triggers (SMAbilitiesC.gd:936-1060)
// ===========================================================================

/** SMAbilitiesC.on_movement_phase_end (:940): Raise the Banner / Banner of Macragge secure objectives. */
export function onMovementPhaseEnd(env: HookEnv, player: number): Change[] {
  const diffs: Change[] = [];
  const all = units(env.state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) !== player || !C.isOnBattlefield(u) || C.isBattleShocked(u)) continue;
    let s = '';
    if (has(env, u, 'raise_the_banner')) s = 'Raise the Banner';
    else if (has(env, u, 'banner_of_macragge')) s = 'Banner of Macragge';
    if (s === '') continue;
    for (const obj of C.objectives(env.state)) {
      const oid = gstr(obj.id ?? '');
      if (oid === '' || C.objectiveController(env.state, oid) !== player) continue;
      if (!C.groupInObjectiveRange(env.state, uid, obj)) continue;
      diffs.push(...secureObjective(env.state, oid, player, ''));
      env.ctx.logger.info(`MissionManager: objective ${oid} SECURED by player ${player} (14.03)`);
      eventLog(env, player, `${s}: ${unitName(env.state, uid)} secures objective ${C.objectiveLabel(env.state, oid)}`);
      log(env, `${s} — ${uid} secured ${oid} for P${player}`);
    }
  }
  return diffs;
}

/** SMAbilitiesC.on_fight_phase_start (:970): Fearsome Assault. Returns the diffs (Godot applied them). */
export function onFightPhaseStart(env: HookEnv): Change[] {
  const all: Change[] = [];
  const tested: { [h: string]: boolean } = {};
  const rng = makeRng(env);
  const us = units(env.state);
  for (const rid of Object.keys(us)) {
    const r = dictOr(us[rid]);
    if (!has(env, r, 'fearsome_assault') || !C.isOnBattlefield(r)) continue;
    const player = gint(r.owner, 0);
    for (const eid of C.engagedEnemyIds(env.state, rid)) {
      const eh = head(env, eid);
      if (Object.hasOwn(tested, eh)) continue;
      tested[eh] = true;
      const bs = battleShockRoll(env, eh, -1, rng);
      all.push(...bs.diffs);
      const msg = `Fearsome Assault (${unitName(env.state, rid)}): ${groupLabelOf(env, eh)} battle-shock roll ${bs.roll[0]}+${bs.roll[1]} -1 = ${bs.total} vs Ld ${bs.ld}+ — ${bs.passed ? 'passed' : 'FAILED, battle-shocked'}`;
      eventLog(env, player, msg);
      log(env, msg);
    }
  }
  return all;
}

function bestLeadership(env: HookEnv, unitId: string): number {
  let ld = 0;
  for (const gid of group(env, unitId)) {
    const u = unit(env, gid);
    let v = gint(dictOr(dictOr(u.meta).stats).leadership ?? 7, 7);
    v = leadership(env, u, v);
    ld = Math.max(ld, v);
  }
  return ld > 0 ? ld : 7;
}

/** SMAbilitiesC._battle_shock_roll (:1010). */
export function battleShockRoll(env: HookEnv, unitId: string, mod: number, rng: DiceRng | null): { diffs: Change[]; roll: number[]; total: number; ld: number; passed: boolean } {
  const d1 = rng ? rng.rollD6(1)[0] : rollDice(env, 1)[0];
  const d2 = rng ? rng.rollD6(1)[0] : rollDice(env, 1)[0];
  const total = d1 + d2 + mod;
  const ld = bestLeadership(env, unitId);
  const passed = total >= ld;
  const diffs: Change[] = [];
  if (!passed) for (const gid of group(env, unitId)) diffs.push({ op: 'set', path: `units.${gid}.flags.battle_shocked`, value: true } as Change);
  return { diffs, roll: [d1, d2], total, ld, passed };
}

/** SMAbilitiesC.on_unit_has_fought (:1025): Righteous Fury heal. Returns the diffs (Godot applied them). */
export function onUnitHasFought(env: HookEnv, unitId: string): Change[] {
  const diffs: Change[] = [];
  if (unitId === '') return diffs;
  for (const gid of group(env, unitId)) {
    const u = unit(env, gid);
    const rf = dictOr(u.flags)[F_RF];
    if (!isDict(rf) || gstr(rf.phase_key ?? '') !== phaseKey(env) || truthy(rf.healed ?? false)) continue;
    if (!has(env, u, 'righteous_fury') || !isAlive(u)) continue;
    let killed = false;
    const before = dictOr(rf.targets);
    for (const eid of Object.keys(before)) if (aliveModels(env, eid) < gint(before[eid], 0)) killed = true;
    const dice = rollDice(env, killed ? 2 : 1, 3);
    let amount = 0;
    for (const d of dice) amount += d;
    const h = healDiffs(env, gid, amount, true);
    diffs.push(...h.diffs);
    const nrf: Dict = structuredClone(rf);
    nrf.healed = true;
    diffs.push({ op: 'set', path: `units.${gid}.flags.${F_RF}`, value: nrf } as Change);
    const msg = `Righteous Fury: ${unitName(env.state, gid)} has fought — heals ${killed ? '2D3' : 'D3'} [${dice.join(', ')}] = ${h.healed} wound(s)${killed ? ' (an enemy model was destroyed this phase)' : ''}`;
    eventLog(env, gint(u.owner, 0), msg);
    log(env, msg);
  }
  return diffs;
}

// ===========================================================================
// EXPIRY / permanent states (SMAbilitiesC.gd:1063-1123)
// ===========================================================================

/**
 * The units SMAbilitiesC.on_phase_transition can write: the holders of its expiring flags,
 * and (applyPermanentGrants) every unit without a flags dictionary (it gets {}), the Codex
 * Adept / Skilled Riders groups and the units still marked with those grants.
 */
const TRANSITION_TOUCH = [F_FORGEFATHER, F_OVERLAP, F_COLD, F_BANNER, F_RF, PT_FLAG, F_SHADOWS, F_DOCTRINE_SRC, 'ork11e_fod_source', F_CODEX_ADEPT, F_MOBILE];
export function phaseTransitionTouch(env: HookEnv): Set<string> {
  const ids = C.flagHolders(env.state, TRANSITION_TOUCH, true);
  const us = units(env.state);
  for (const uid of Object.keys(us)) {
    const u = dictOr(us[uid]);
    if (!isAlive(u)) continue;
    if (has(env, u, 'codex_adept') || has(env, u, 'skilled_riders')) for (const gid of group(env, uid)) ids.add(gid);
  }
  return ids;
}

/** SMAbilitiesC.on_phase_transition (:1063): in place in Godot; here the net diffs (only the touchable units copied). */
export function onPhaseTransition(env: HookEnv, oldPhase: number, newPhase: number): Change[] {
  return inPlaceDiffsOn(env.state, phaseTransitionTouch(env), phaseTransitionMutator(env, oldPhase, newPhase));
}

/** The in-place body of SMAbilitiesC.on_phase_transition. */
export function phaseTransitionMutator(env: HookEnv, oldPhase: number, newPhase: number): (work: Dict) => void {
  return (work) => {
    const wenv: HookEnv = { ctx: env.ctx, state: work };
    const us = units(work);
    const active = gint(dictOr(work.meta).active_player, 1);
    const cleared: string[] = [];
    for (const uid of Object.keys(us)) {
      const u = us[uid];
      const flags = u?.flags;
      if (!isDict(flags) || Object.keys(flags).length === 0) continue;
      for (const f of [F_FORGEFATHER, F_OVERLAP, F_COLD, F_BANNER, F_RF]) {
        if (Object.hasOwn(flags, f)) {
          delete flags[f];
          cleared.push(`${uid}.${f}`);
        }
      }
      if (isDict(flags[PT_FLAG]) && truthy(flags[PT_FLAG].sm11e_aquilon ?? false)) delete flags[PT_FLAG];
      if (newPhase === PH_COMMAND && gint(u.owner, 0) === active) {
        if (Object.hasOwn(flags, F_SHADOWS)) {
          delete flags[F_SHADOWS];
          cleared.push(`${uid}.${F_SHADOWS}`);
        }
        if (Object.hasOwn(flags, F_DOCTRINE_SRC)) {
          if (gstr(flags[SW_DOCTRINE] ?? '') !== '' && gint(flags[SW_DOCTRINE_EXPIRES], 0) === active) {
            delete flags[SW_DOCTRINE];
            delete flags[SW_DOCTRINE_EXPIRES];
          }
          delete flags[F_DOCTRINE_SRC];
          cleared.push(`${uid}.${F_DOCTRINE_SRC}`);
        }
      }
      if (oldPhase === PH_FIGHT && Object.hasOwn(flags, 'ork11e_fod_source') && gstr(flags.ork11e_fod_source ?? '') === 'Honour of Ultramar' && !Object.hasOwn(flags, 'ork11e_fod_mode')) delete flags.ork11e_fod_source;
    }
    applyPermanentGrants(wenv);
    // Godot str(Array) of Strings
    if (cleared.length > 0) log(env, `phase ${oldPhase} -> ${newPhase} expired [${cleared.map((c) => `"${c}"`).join(', ')}]`);
  };
}

/** SMAbilitiesC._apply_permanent_grants (:1094): Codex Adept (three doctrines), Skilled Riders (Mobile); in place on `env.state`. */
function applyPermanentGrants(env: HookEnv): void {
  const us = units(env.state);
  const wantCa: { [k: string]: boolean } = {};
  const wantMob: { [k: string]: boolean } = {};
  for (const uid of Object.keys(us)) {
    const u = dictOr(us[uid]);
    if (!isAlive(u)) continue;
    if (has(env, u, 'codex_adept')) for (const gid of group(env, uid)) wantCa[gid] = true;
    if (has(env, u, 'skilled_riders')) for (const gid of group(env, uid)) wantMob[gid] = true;
  }
  for (const uid of Object.keys(us)) {
    const u = us[uid];
    if (!isDict(u.flags)) u.flags = {};
    const flags: Dict = u.flags;
    if (wantCa[uid]) {
      flags[SW_DOCTRINE_EXTRA] = [...C.DOCTRINES];
      flags[F_CODEX_ADEPT] = true;
    } else if (truthy(flags[F_CODEX_ADEPT] ?? false)) {
      delete flags[SW_DOCTRINE_EXTRA];
      delete flags[F_CODEX_ADEPT];
    }
    if (wantMob[uid]) {
      if (!truthy(flags[ORK_MOBILE] ?? false)) {
        flags[ORK_MOBILE] = true;
        flags[F_MOBILE] = true;
      }
    } else if (truthy(flags[F_MOBILE] ?? false)) {
      delete flags[ORK_MOBILE];
      delete flags[F_MOBILE];
    }
  }
}

// ===========================================================================
// ACTIVATED ABILITIES — ability cards (SMAbilitiesC.gd:1126-1797)
// ===========================================================================

export const WINDOW_ABILITIES: { readonly [w: string]: readonly string[] } = {
  phase_start: ['strategic_acumen', 'narthecium', 'master_of_shadows', 'seeker_of_the_unfound', 'forgefather', 'overlapping_destruction', 'master_tactician'],
  unit_selected_to_shoot: ['overlapping_destruction', 'cold_and_calculating'],
  unit_has_shot: ['purgation_run'],
  unit_selected_to_fight: ['cold_and_calculating', 'righteous_fury', 'banner_of_macragge'],
  unit_ended_charge_move: ['hammer_of_wrath'],
  enemy_ended_move: ['knight_champion_of_macragge'],
  enemy_has_shot: ['glory_of_ultramar'],
  fight_phase_end: ['echo_of_the_ravenspire'],
  enemy_declares_charge: ['combat_embarkation'],
};

export const EFFECT_TEXT: { readonly [slug: string]: string } = {
  strategic_acumen: 'Select one combat doctrine to be active for this unit until the start of your next Command phase.',
  narthecium: 'This unit heals D3+1 wounds.',
  master_of_shadows: 'Select one friendly ADEPTUS ASTARTES INFANTRY unit: it can re-roll charge rolls until the start of your next Command phase.',
  seeker_of_the_unfound: 'Select one objective: while this model is within range of it, it has OC 10, Ld 5+ and Feel No Pain 4+.',
  forgefather: 'Select one visible enemy unit within 24": friendly ADEPTUS ASTARTES units\' [MELTA]/[TORRENT] attacks that target it have +2 S this phase.',
  overlapping_destruction: "Select one enemy unit: this unit's Heavy Bolter weapons that target it have [BLAST 1] this phase.",
  master_tactician: 'Select one visible friendly ADEPTUS ASTARTES unit within 9" and one combat doctrine: that doctrine is active for that unit until the start of your next Command phase.',
  cold_and_calculating: "This unit's attacks have [LETHAL HITS] vs MONSTER/VEHICLE, or [SUSTAINED HITS 1] vs other units — or both while the tactical doctrine is active.",
  purgation_run: 'This unit can make a normal move of up to D6"; it is then not eligible to declare a charge until the end of the turn.',
  righteous_fury: "Once per battle: this unit's melee attacks have +1 S; when it has fought, this model heals D3 (2D3 if it destroyed an enemy model this phase).",
  banner_of_macragge: "Once per battle: this unit's melee attacks have +1 A and +1 S.",
  hammer_of_wrath: 'Select one enemy unit engaged with this unit: roll one D6 per model of this unit engaged with it — each 4+ inflicts 1 mortal wound.',
  knight_champion_of_macragge: 'Once per phase: that enemy unit ended a move within 8" — this unengaged unit can make a normal move of up to 6".',
  glory_of_ultramar: 'A model of this unit was destroyed by those attacks — this unit can make a surge move of up to D6".',
  echo_of_the_ravenspire: 'This unengaged unit is placed in strategic reserves.',
  combat_embarkation: 'A friendly unengaged ADEPTUS ASTARTES unit that was a charge target, wholly within 3" of this TRANSPORT, embarks within it.',
};

export const REOFFER_WINDOWS: readonly string[] = ['phase_start'];
export const REOFFER_IF_ABILITY_LEFT: readonly string[] = ['unit_selected_to_shoot', 'unit_selected_to_fight', 'enemy_has_shot', 'enemy_declares_charge'];

/** SMAbilitiesC.handles_id (:1176). */
export function handlesId(sid: string): boolean {
  return gstr(sid).startsWith(SID_PREFIX);
}

export function slugOf(sid: string): string {
  return gstr(sid).slice(SID_PREFIX.length);
}

export function sidOf(slug: string): string {
  return SID_PREFIX + slug;
}

/** SMAbilitiesC.window_offers (:1190). Godot's static offers_suppressed = ctx.settings.offersSuppressed. */
export function windowOffers(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  const offers: Dict[] = [];
  if (env.ctx.settings.offersSuppressed || !C.isSmArmy(env.state, player)) return offers;
  for (const slug of WINDOW_ABILITIES[windowId] ?? []) {
    const targets = targetsFor(env, slug, player, windowId, ctx);
    if (targets.length === 0) continue;
    offers.push({ stratagem_id: sidOf(slug), name: display(slug), cp_cost: 0, cost_text: 'Ability', effect_text: EFFECT_TEXT[slug] ?? '', type: 'Datasheet ability', is_ability: true, targets });
  }
  if (offers.length > 0) log(env, `window ${windowId} P${player} — ability offers [${offers.map((o) => `"${o.name}"`).join(', ')}]`);
  return offers;
}

const PHASE_NAMES: { readonly [p: number]: string } = { [PH_COMMAND]: 'command', [PH_MOVEMENT]: 'movement', [PH_SHOOTING]: 'shooting', [PH_CHARGE]: 'charge', [PH_FIGHT]: 'fight' };

/** SMAbilitiesC.phase_start_entries (:1213): the "start of the phase" window entries for BasePhase.enter_phase. */
export function phaseStartEntries(env: HookEnv, phase: number, existing: Dict[] = []): Dict[] {
  const out: Dict[] = [];
  if (![PH_COMMAND, PH_MOVEMENT, PH_SHOOTING, PH_CHARGE, PH_FIGHT].includes(phase)) return out;
  const active = activeOf(env);
  const phaseName = PHASE_NAMES[phase];
  for (const p of [active, active === 1 ? 2 : 1]) {
    let dup = false;
    for (const e of existing) if (gint(e.player, 0) === p && gstr(e.window_id ?? '') === 'phase_start') dup = true;
    if (dup) continue;
    if (windowOffers(env, p, 'phase_start', { phase: phaseName, window_id: 'phase_start' }).length > 0) out.push({ player: p, window_id: 'phase_start', ctx: { phase: phaseName } });
  }
  return out;
}

function entry(env: HookEnv, unitId: string, extra: Dict = {}): Dict {
  return groupTargetEntry(env.state, unitId, extra);
}

/** SMAbilitiesC._holders (:1238). */
function holders(env: HookEnv, player: number, slug: string, onBoard = true): string[] {
  const out: string[] = [];
  const all = units(env.state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) !== player || !has(env, u, slug) || !isAlive(u)) continue;
    if (onBoard && !C.isOnBattlefield(u)) continue;
    out.push(uid);
  }
  return out;
}

function healable(env: HookEnv, unitId: string): boolean {
  for (const gid of group(env, unitId)) {
    for (const m of unit(env, gid).models ?? []) {
      if (!truthy(m.alive ?? true) || gint(m.current_wounds ?? m.wounds ?? 1, 1) < gint(m.wounds ?? 1, 1)) return true;
    }
  }
  return false;
}

function enemiesInRangeVisible(env: HookEnv, fromId: string, player: number, rangeIn: number, needVisible = true): string[] {
  const out: string[] = [];
  for (const eid of C.enemyHeads(env.state, player)) {
    if (dist(env, fromId, eid) > rangeIn + 0.001) continue;
    if (needVisible && !visible(env, fromId, eid)) continue;
    out.push(eid);
  }
  return sortedByDistance(env, fromId, out);
}

function doctrineVariants(unitLabel: string): Dict[] {
  return C.DOCTRINES.map((d) => {
    const lbl = C.DOCTRINE_LABELS[d] ?? d;
    return { id: d, label: unitLabel !== '' ? `${unitLabel}: ${lbl}` : lbl };
  });
}

/** SMAbilitiesC.ai_doctrine (:1274). */
export function aiDoctrine(env: HookEnv, unitId: string): string {
  if (engaged(env, unitId)) return 'tactical';
  const d = C.nearestEnemyInches(env.state, C.groupUnion(env.state, unitId));
  if (C.groupHasMeleeWeapons(env, env.state, unitId) && d >= 6.0 && d <= 16.0) return 'assault';
  return 'devastator';
}

/** SMAbilitiesC._targets (:1292). */
export function targetsFor(env: HookEnv, slug: string, player: number, windowId: string, ctx: Dict): Dict[] {
  const out: Dict[] = [];
  const phase = phaseOf(env);
  const ownTurn = activeOf(env) === player;
  const st = env.state;
  switch (slug) {
    case 'strategic_acumen': {
      if (windowId !== 'phase_start' || phase !== PH_COMMAND || !ownTurn) return out;
      for (const hid of holders(env, player, slug)) {
        if (usedThisPhase(env, hid, slug) || !C.hasCombatDoctrines(st, unit(env, hid))) continue;
        out.push(entry(env, head(env, hid), { holder: hid, label: groupLabelOf(env, hid), variants: doctrineVariants(groupLabelOf(env, head(env, hid))), require_variant: true, ai_variant: aiDoctrine(env, hid) }));
      }
      break;
    }
    case 'narthecium': {
      if (windowId !== 'phase_start' || phase !== PH_COMMAND || !ownTurn) return out;
      for (const hid of holders(env, player, slug)) {
        if (usedThisPhase(env, hid, slug) || !healable(env, hid)) continue;
        out.push(entry(env, head(env, hid), { holder: hid }));
      }
      break;
    }
    case 'master_of_shadows': {
      if (windowId !== 'phase_start' || phase !== PH_COMMAND || !ownTurn) return out;
      for (const hid of holders(env, player, slug)) {
        if (usedThisPhase(env, hid, slug)) continue;
        const cands: string[] = [];
        for (const fid of C.friendlyHeads(st, player)) {
          const fu = unit(env, fid);
          if (!C.groupHasKeyword(st, fid, KW_AA) || !C.groupHasKeyword(st, fid, 'INFANTRY') || !C.isOnBattlefield(fu)) continue;
          cands.push(fid);
        }
        if (cands.length === 0) continue;
        stableSort(cands, (a, b) => C.nearestEnemyInches(st, C.groupUnion(st, a)) < C.nearestEnemyInches(st, C.groupUnion(st, b)));
        out.push(entry(env, hid, { holder: hid, label: unitName(st, hid), secondary: unitOptions(env, cands, 'Master of Shadows: select one friendly ADEPTUS ASTARTES INFANTRY unit — it can re-roll charge rolls until your next Command phase') }));
      }
      break;
    }
    case 'seeker_of_the_unfound': {
      if (windowId !== 'phase_start') return out;
      for (const hid of holders(env, player, slug)) {
        const f = dictOr(unit(env, hid).flags);
        if (gstr(f[F_SEEKER_OBJ] ?? '') !== '') continue;
        const opts: Dict[] = [];
        const objs = [...C.objectives(st)];
        stableSort(objs, (a, b) => objDist(env, hid, a) < objDist(env, hid, b));
        for (const obj of objs) {
          const oid = gstr(obj.id ?? '');
          if (oid !== '') opts.push({ id: oid, label: C.objectiveLabel(st, oid) });
        }
        if (opts.length === 0) continue;
        out.push(entry(env, hid, { holder: hid, label: unitName(st, hid), secondary: { kind: 'objective', prompt: 'Seeker of the Unfound: select one objective on the battlefield', options: opts } }));
      }
      break;
    }
    case 'forgefather': {
      if (windowId !== 'phase_start' || phase !== PH_SHOOTING || !ownTurn) return out;
      for (const hid of holders(env, player, slug)) {
        if (usedThisPhase(env, hid, slug)) continue;
        const cands = enemiesInRangeVisible(env, hid, player, FORGEFATHER_RANGE_IN);
        if (cands.length === 0) continue;
        stableSort(cands, (a, b) => Number(isMv(env, a)) > Number(isMv(env, b)));
        out.push(entry(env, hid, { holder: hid, label: unitName(st, hid), secondary: unitOptions(env, cands, 'Forgefather: select one visible enemy unit within 24" — [MELTA]/[TORRENT] attacks against it have +2 S') }));
      }
      break;
    }
    case 'overlapping_destruction': {
      if (!ownTurn || phase !== PH_SHOOTING || !(windowId === 'phase_start' || windowId === 'unit_selected_to_shoot')) return out;
      for (const hid of holders(env, player, slug)) {
        if (windowId === 'unit_selected_to_shoot' && head(env, hid) !== head(env, gstr(ctx?.unit_id ?? ''))) continue;
        if (usedThisPhase(env, hid, slug)) continue;
        const cands = [...C.enemyHeads(st, player)];
        if (cands.length === 0) continue;
        stableSort(cands, (a, b) => aliveModels(env, a) > aliveModels(env, b));
        out.push(entry(env, head(env, hid), { holder: hid, secondary: unitOptions(env, cands, 'Overlapping Destruction: select one enemy unit — Heavy Bolters that target it have [BLAST 1]') }));
      }
      break;
    }
    case 'master_tactician': {
      if (windowId !== 'phase_start' || phase !== PH_MOVEMENT || !ownTurn) return out;
      for (const hid of holders(env, player, slug)) {
        if (usedThisPhase(env, hid, slug)) continue;
        for (const fid of C.friendlyHeads(st, player)) {
          const fu = unit(env, fid);
          if (!C.isOnBattlefield(fu) || !C.groupHasKeyword(st, fid, KW_AA)) continue;
          let anyCd = false;
          for (const gid of group(env, fid)) if (C.hasCombatDoctrines(st, unit(env, gid))) anyCd = true;
          if (!anyCd) continue;
          if (head(env, fid) !== head(env, hid) && (dist(env, hid, fid) > MASTER_TACTICIAN_RANGE_IN + 0.001 || !visible(env, hid, fid))) continue;
          out.push(entry(env, fid, { holder: hid, label: groupLabelOf(env, fid), variants: doctrineVariants(groupLabelOf(env, fid)), require_variant: true, ai_variant: aiDoctrine(env, fid) }));
        }
      }
      break;
    }
    case 'cold_and_calculating': {
      if (windowId === 'unit_selected_to_shoot') {
        if (!ownTurn || phase !== PH_SHOOTING) return out;
      } else if (windowId === 'unit_selected_to_fight') {
        if (phase !== PH_FIGHT) return out;
      } else return out;
      const unitId = gstr(ctx?.unit_id ?? '');
      const hid = unitId !== '' ? groupHolder(env, unitId, slug) : '';
      if (hid === '' || gint(unit(env, hid).owner, 0) !== player) return out;
      const cold = gflag(env, hid, F_COLD);
      if (isDict(cold) && gstr(cold.phase_key ?? '') === phaseKey(env)) return out;
      const vars: Dict[] = [{ id: 'lethal', label: '[LETHAL HITS] vs MONSTER/VEHICLE' }, { id: 'sustained', label: '[SUSTAINED HITS 1] vs non-MONSTER/VEHICLE' }];
      const tactical = C.doctrineActiveId(st, hid, 'tactical');
      if (tactical) vars.push({ id: 'both', label: 'Tactical doctrine: both' });
      out.push(entry(env, head(env, unitId), { holder: hid, variants: vars, require_variant: true, ai_variant: tactical ? 'both' : aiColdMode(env, head(env, unitId), player) }));
      break;
    }
    case 'purgation_run': {
      if (windowId !== 'unit_has_shot' || !ownTurn || phase !== PH_SHOOTING) return out;
      const shooter = gstr(ctx?.unit_id ?? '');
      const hid = shooter !== '' ? groupHolder(env, shooter, slug) : '';
      if (hid === '' || gint(unit(env, hid).owner, 0) !== player || usedThisPhase(env, hid, slug) || engaged(env, hid)) return out;
      out.push(entry(env, head(env, shooter), { holder: hid }));
      break;
    }
    case 'righteous_fury':
    case 'banner_of_macragge': {
      if (windowId !== 'unit_selected_to_fight' || phase !== PH_FIGHT) return out;
      const fighter = gstr(ctx?.unit_id ?? '');
      const hid = fighter !== '' ? groupHolder(env, fighter, slug) : '';
      if (hid === '' || gint(unit(env, hid).owner, 0) !== player || armyUsedInBattle(env, player, slug)) return out;
      out.push(entry(env, head(env, fighter), { holder: hid }));
      break;
    }
    case 'hammer_of_wrath': {
      if (windowId !== 'unit_ended_charge_move') return out;
      const charger = gstr(ctx?.unit_id ?? '');
      const hid = charger !== '' ? groupHolder(env, charger, slug) : '';
      if (hid === '' || gint(unit(env, hid).owner, 0) !== player || usedThisPhase(env, hid, slug)) return out;
      const cands: string[] = [];
      for (const eid of C.engagedEnemyIds(st, hid)) {
        const eh = head(env, eid);
        if (!cands.includes(eh)) cands.push(eh);
      }
      if (cands.length === 0) return out;
      stableSort(cands, (a, b) => engagedModelCount(env, hid, a) > engagedModelCount(env, hid, b));
      out.push(entry(env, head(env, charger), { holder: hid, secondary: unitOptions(env, cands, 'Hammer of Wrath: select one enemy unit engaged with this unit') }));
      break;
    }
    case 'knight_champion_of_macragge': {
      if (windowId !== 'enemy_ended_move' || ownTurn || phase !== PH_MOVEMENT) return out;
      const mover = gstr(ctx?.enemy_unit_id ?? '');
      if (mover === '' || armyUsedThisPhase(env, player, slug)) return out;
      for (const hid of holders(env, player, slug)) {
        if (engaged(env, hid) || dist(env, hid, mover) > KNIGHT_CHAMPION_RANGE_IN + 0.001) continue;
        out.push(entry(env, head(env, hid), { holder: hid }));
      }
      break;
    }
    case 'glory_of_ultramar': {
      if (windowId !== 'enemy_has_shot' || ownTurn || phase !== PH_SHOOTING) return out;
      const destroyed: unknown[] = Array.isArray(ctx?.models_destroyed_unit_ids) ? ctx.models_destroyed_unit_ids : [];
      for (const hid of holders(env, player, slug)) {
        let lost = false;
        for (const gid of group(env, hid)) if (destroyed.map((x) => gstr(x)).includes(gid)) lost = true;
        if (!lost || engaged(env, hid) || groupShocked(env, hid) || usedThisPhase(env, hid, slug)) continue;
        out.push(entry(env, head(env, hid), { holder: hid }));
      }
      break;
    }
    case 'echo_of_the_ravenspire': {
      if (windowId !== 'fight_phase_end' || ownTurn || phase !== PH_FIGHT) return out;
      for (const hid of holders(env, player, slug)) {
        if (engaged(env, hid) || usedThisPhase(env, hid, slug)) continue;
        out.push(entry(env, head(env, hid), { holder: hid, label: groupLabelOf(env, hid) }));
      }
      break;
    }
    case 'combat_embarkation': {
      if (windowId !== 'enemy_declares_charge' || ownTurn || phase !== PH_CHARGE) return out;
      const targets: unknown[] = Array.isArray(ctx?.target_unit_ids) ? ctx.target_unit_ids : [];
      for (const tid of holders(env, player, slug)) {
        if (usedThisPhase(env, tid, slug)) continue;
        const cands: string[] = [];
        for (const t of targets) {
          const th = head(env, gstr(t));
          if (cands.includes(th) || gint(unit(env, th).owner, 0) !== player) continue;
          if (!C.groupHasKeyword(st, th, KW_AA) || engaged(env, th) || !C.isOnBattlefield(unit(env, th))) continue;
          if (!whollyWithin(env, th, tid, EMBARK_RANGE_IN)) continue;
          if (!canEmbark(env, th, tid).valid) continue;
          cands.push(th);
        }
        if (cands.length === 0) continue;
        out.push(entry(env, tid, { holder: tid, label: unitName(st, tid), secondary: unitOptions(env, cands, `Combat Embarkation: select the charged unit that embarks within ${unitName(st, tid)}`) }));
      }
      break;
    }
  }
  return out;
}

/** SMAbilitiesC._obj_dist (:1500): centre-to-centre distance (inches) from the unit's closest model to the objective. */
function objDist(env: HookEnv, unitId: string, obj: Dict): number {
  const p = obj?.position;
  if (p === null || p === undefined) return Infinity;
  const px = Number(p.x ?? 0);
  const py = Number(p.y ?? 0);
  let best = Infinity;
  for (const m of unit(env, unitId).models ?? []) {
    if (m.position === null || m.position === undefined || !truthy(m.alive ?? true)) continue;
    const mx = Number(m.position.x ?? 0);
    const my = Number(m.position.y ?? 0);
    best = Math.min(best, Math.hypot(mx - px, my - py) / PX_PER_INCH);
  }
  return best;
}

/** SMAbilitiesC._wholly_within (:1516): every alive model of the (Attached) unit within range (edge to edge) of the transport. */
function whollyWithin(env: HookEnv, unitId: string, transportId: string, rangeIn: number): boolean {
  const t = unit(env, transportId);
  for (const gid of group(env, unitId)) {
    for (const m of unit(env, gid).models ?? []) {
      if (!truthy(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      if (unitDistanceInches({ models: [m] }, t) > rangeIn + 0.001) return false;
    }
  }
  return true;
}

/** SMAbilitiesC._engaged_model_count (:1527). */
export function engagedModelCount(env: HookEnv, unitId: string, enemyId: string): number {
  let n = 0;
  const e = C.groupUnion(env.state, enemyId);
  for (const gid of group(env, unitId)) {
    for (const m of unit(env, gid).models ?? []) {
      if (!truthy(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      // GODOT DEFECT ER-ONE-INCH (copied): an engaged model measured as within 1". Fixed (03.04): 2" horizontally and 5" vertically.
      const engaged = godotDefect(env.ctx, 'ER-ONE-INCH') ? unitDistanceInches({ models: [m] }, e) <= 1.0 + 0.001
        : (e.models ?? []).some((x: Dict) => truthy(x.alive ?? true) && x.position && inEngagementRange(m, x));
      if (engaged) n += 1;
    }
  }
  return n;
}

function aiColdMode(env: HookEnv, unitId: string, player: number): string {
  let best = '';
  let bestD = Infinity;
  for (const eid of C.enemyHeads(env.state, player)) {
    const d = dist(env, unitId, eid);
    if (d < bestD) {
      bestD = d;
      best = eid;
    }
  }
  return best !== '' && isMv(env, best) ? 'lethal' : 'sustained';
}

/** SMAbilitiesC.can_use (:1550): StratagemManager.can_use_stratagem for an ability card. */
export function canUse(env: HookEnv, player: number, sid: string, targetUnitId: string, context: Dict): Dict {
  const slug = slugOf(sid);
  for (const t of targetsFor(env, slug, player, gstr(context?.window_id ?? ''), context)) {
    if (gstr(t.unit_id ?? '') === targetUnitId) return { can_use: true, reason: '' };
  }
  return { can_use: false, reason: `${display(slug)} cannot be used on ${unitName(env.state, targetUnitId)} now` };
}

/**
 * SMAbilitiesC.use (:1558): USE_WINDOW_STRATAGEM on an ability. Godot applied
 * the diffs (GameState.apply_state_changes) before computing the re-offer;
 * here they are returned in {success, diffs, …} (the caller applies them) and
 * the re-offer is computed on a copy of the state with the diffs applied.
 */
export function use(env: HookEnv, player: number, sid: string, targetUnitId: string, context: Dict): Dict {
  const slug = slugOf(sid);
  const windowId = gstr(context?.window_id ?? '');
  let ent: Dict = {};
  for (const t of targetsFor(env, slug, player, windowId, context)) if (gstr(t.unit_id ?? '') === targetUnitId) ent = t;
  if (Object.keys(ent).length === 0) return { success: false, error: `${display(slug)} cannot be used on ${unitName(env.state, targetUnitId)} now`, diffs: [] };
  const secondary = gstr(context?.secondary_id ?? '');
  if (Object.hasOwn(ent, 'secondary')) {
    let ok = false;
    for (const o of dictOr(ent.secondary).options ?? []) if (gstr(o.id ?? '') === secondary) ok = true;
    if (!ok) return { success: false, error: `${display(slug)} needs a valid target`, diffs: [] };
  }
  const variant = gstr(context?.variant_id ?? '');
  if (truthy(ent.require_variant ?? false)) {
    let vok = false;
    for (const v of ent.variants ?? []) if (gstr(v.id ?? '') === variant) vok = true;
    if (!vok) return { success: false, error: `${display(slug)} needs one of its options`, diffs: [] };
  }
  const holder = gstr(ent.holder ?? targetUnitId);
  const res = applyAbility(env, slug, player, targetUnitId, holder, secondary, variant, context);
  const diffs: Change[] = res.diffs ?? [];
  // GameState.apply_state_changes(diffs): the rest of use() reads the state after them.
  let after: HookEnv = env;
  if (diffs.length > 0) {
    const copy = snapshotSharingStatic(env.state); // history / board shared: never written here
    applyStateChanges(copy, diffs);
    after = { ctx: env.ctx, state: copy };
  }
  const logText = gstr(res.log ?? '');
  if (logText !== '') {
    log(env, logText);
    eventLog(env, player, logText);
  }
  const out: Dict = { success: true, diffs, stratagem_name: display(slug), cp_cost: 0 };
  let followup: Dict = dictOr(res.followup);
  if (Object.keys(followup).length === 0 && (REOFFER_WINDOWS.includes(windowId) || REOFFER_IF_ABILITY_LEFT.includes(windowId))) {
    const wctx: Dict = structuredClone(context ?? {});
    for (const k of ['secondary_id', 'variant_id', 'variant_label']) delete wctx[k];
    let left: Dict[] = windowOffers(after, player, windowId, wctx);
    if (REOFFER_WINDOWS.includes(windowId) && left.length === 0) left = getAllWindowOffers(after.ctx, after.state, player, windowId, wctx) as unknown as Dict[];
    if (left.length > 0) followup = { type: 'ork11e_reoffer', player, window_id: windowId, ctx: wctx };
  }
  if (Object.keys(followup).length > 0) out.followup = followup;
  return out;
}

/** SMAbilitiesC._mortal_wounds (:1606): mortal wounds over the Attached unit (bodyguard first). */
function mortalWounds(env: HookEnv, unitId: string, mw: number): { diffs: Change[]; casualties: number } {
  const out = { diffs: [] as Change[], casualties: 0 };
  if (mw <= 0) return out;
  let remaining = mw;
  let first = true;
  for (const gid of group(env, head(env, unitId))) {
    if (remaining <= 0) break;
    const u = unit(env, gid);
    if (Object.keys(u).length === 0 || !isAlive(u)) continue;
    let pool = 0;
    for (const m of u.models ?? []) if (truthy(m.alive ?? true)) pool += gint(m.current_wounds ?? m.wounds ?? 1, 1);
    // GameState.create_snapshot(): a deep copy of the live state.
    const board = snapshotSharingStatic(env.state);
    const res = applyMortalWounds({ ctx: env.ctx, state: board }, gid, remaining, board, first ? makeRng(env) : null);
    first = false;
    out.diffs.push(...res.diffs);
    out.casualties += res.casualties;
    remaining = Math.max(0, res.wounds_applied - pool);
  }
  return out;
}

/**
 * SMAbilitiesC.heal_diffs (:1631): healing over the (Attached) unit — a
 * wounded model first, else a destroyed model returns with 1 W.
 */
export function healDiffs(env: HookEnv, unitId: string, amount: number, ownModelOnly = false): { diffs: Change[]; healed: number; revived: number } {
  const diffs: Change[] = [];
  let healed = 0;
  let revived = 0;
  const sim = new Map<string, { alive: boolean; cw: number }>();
  const comps = ownModelOnly ? [unitId] : group(env, unitId);
  const stOf = (key: string, m: Dict): { alive: boolean; cw: number } => sim.get(key) ?? { alive: truthy(m.alive ?? true), cw: gint(m.current_wounds ?? m.wounds ?? 1, 1) };
  for (let i = 0; i < amount; i++) {
    let done = false;
    for (const gid of comps) {
      const models: Dict[] = unit(env, gid).models ?? [];
      for (let idx = 0; idx < models.length; idx++) {
        const key = `${gid}:${idx}`;
        const m = models[idx];
        const st = stOf(key, m);
        if (st.alive && st.cw < gint(m.wounds ?? 1, 1)) {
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
    if (ownModelOnly) break;
    for (const gid of comps) {
      const models2: Dict[] = unit(env, gid).models ?? [];
      for (let idx = 0; idx < models2.length; idx++) {
        const key2 = `${gid}:${idx}`;
        const m2 = models2[idx];
        const st2 = stOf(key2, m2);
        if (!st2.alive && m2.position !== null && m2.position !== undefined) {
          st2.alive = true;
          st2.cw = 1;
          sim.set(key2, st2);
          revived += 1;
          done = true;
          break;
        }
      }
      if (done) break;
    }
    if (!done) break;
  }
  for (const [key, st3] of sim) {
    const cut = key.lastIndexOf(':');
    const uidPart = key.slice(0, cut);
    const idxPart = key.slice(cut + 1);
    diffs.push({ op: 'set', path: `units.${uidPart}.models.${idxPart}.current_wounds`, value: st3.cw } as Change);
    diffs.push({ op: 'set', path: `units.${uidPart}.models.${idxPart}.alive`, value: st3.alive } as Change);
  }
  return { diffs, healed, revived };
}

function doctrineDiffs(env: HookEnv, unitId: string, doctrine: string, player: number, source: string): Change[] {
  const diffs: Change[] = [];
  for (const gid of group(env, unitId)) {
    if (!C.hasCombatDoctrines(env.state, unit(env, gid))) continue;
    diffs.push({ op: 'set', path: `units.${gid}.flags.${SW_DOCTRINE}`, value: doctrine } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.flags.${SW_DOCTRINE_EXPIRES}`, value: player } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.flags.${F_DOCTRINE_SRC}`, value: source } as Change);
  }
  return diffs;
}

/** SMAbilitiesC._embark_diffs (:1697): the unit and every attached CHARACTER board together. */
function embarkDiffs(env: HookEnv, unitId: string, transportId: string): Change[] {
  const diffs: Change[] = [];
  const transport = unit(env, transportId);
  const embarked: unknown[] = [...(dictOr(transport.transport_data).embarked_units ?? [])];
  for (const gid of group(env, unitId)) {
    diffs.push({ op: 'set', path: `units.${gid}.embarked_in`, value: transportId } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.flags.embarked_this_phase`, value: true } as Change);
    if (!embarked.includes(gid)) embarked.push(gid);
    const gModels: unknown[] = unit(env, gid).models ?? [];
    for (let i = 0; i < gModels.length; i++) diffs.push({ op: 'set', path: `units.${gid}.models.${i}.position`, value: null } as Change);
  }
  diffs.push({ op: 'set', path: `units.${transportId}.transport_data.embarked_units`, value: embarked } as Change);
  return diffs;
}

const setFlag = (ids: readonly string[], flag: string, value: unknown): Change[] => ids.map((uid) => ({ op: 'set', path: `units.${uid}.flags.${flag}`, value }) as Change);

/** SMAbilitiesC._apply (:1713). */
function applyAbility(env: HookEnv, slug: string, player: number, uid: string, holder: string, secondary: string, variant: string, _ctx: Dict): Dict {
  const st = env.state;
  const name = groupLabelOf(env, uid);
  switch (slug) {
    case 'strategic_acumen': {
      const diffs = doctrineDiffs(env, uid, variant, player, 'Strategic Acumen');
      diffs.push(phaseUseDiff(env, holder, slug));
      return { diffs, log: `Strategic Acumen: the ${C.DOCTRINE_LABELS[variant] ?? variant} is active for ${name} until the start of your next Command phase` };
    }
    case 'master_tactician': {
      const diffs = doctrineDiffs(env, uid, variant, player, 'Master Tactician');
      diffs.push(phaseUseDiff(env, holder, slug));
      return { diffs, log: `Master Tactician (${unitName(st, holder)}): the ${C.DOCTRINE_LABELS[variant] ?? variant} is active for ${name} until the start of your next Command phase` };
    }
    case 'narthecium': {
      const d3 = rollDice(env, 1, 3)[0];
      const amount = d3 + 1;
      const h = heal(env, env.state, uid, amount, () => healDiffs(env, uid, amount));
      const diffs = h.diffs;
      diffs.push(phaseUseDiff(env, holder, slug));
      return { diffs, log: `Narthecium: ${name} heals D3+1 = ${d3}+1 = ${amount} wound(s) (${h.healed} wound(s) restored, ${h.revived} model(s) returned)` };
    }
    case 'master_of_shadows': {
      const diffs = setFlag(group(env, secondary), F_SHADOWS, { player });
      diffs.push(phaseUseDiff(env, holder, slug));
      return { diffs, log: `Master of Shadows: ${groupLabelOf(env, secondary)} can re-roll charge rolls until the start of your next Command phase` };
    }
    case 'seeker_of_the_unfound':
      return { diffs: setFlag([holder], F_SEEKER_OBJ, secondary), log: `Seeker of the Unfound: ${unitName(st, holder)} seeks objective ${C.objectiveLabel(st, secondary)} — within range of it he has OC 10, Ld 5+ and Feel No Pain 4+` };
    case 'forgefather': {
      const diffs = setFlag(group(env, secondary), F_FORGEFATHER, { player, phase_key: phaseKey(env), source: holder });
      diffs.push(phaseUseDiff(env, holder, slug));
      return { diffs, log: `Forgefather: friendly ADEPTUS ASTARTES [MELTA]/[TORRENT] attacks that target ${groupLabelOf(env, secondary)} have +2 S this phase` };
    }
    case 'overlapping_destruction': {
      const diffs = setFlag(group(env, holder), F_OVERLAP, { target: secondary, phase_key: phaseKey(env) });
      diffs.push(phaseUseDiff(env, holder, slug));
      return { diffs, log: `Overlapping Destruction: the Heavy Bolters of ${groupLabelOf(env, holder)} that target ${groupLabelOf(env, secondary)} have [BLAST 1] this phase` };
    }
    case 'cold_and_calculating': {
      const labels: { [k: string]: string } = { lethal: '[LETHAL HITS: MONSTER/VEHICLE]', sustained: '[SUSTAINED HITS 1: non-MONSTER/VEHICLE]', both: '[LETHAL HITS: MONSTER/VEHICLE] and [SUSTAINED HITS 1: non-MONSTER/VEHICLE] (tactical doctrine)' };
      return { diffs: setFlag(group(env, uid), F_COLD, { mode: variant, phase_key: phaseKey(env) }), log: `Cold and Calculating: ${name}'s attacks have ${labels[variant] ?? variant}` };
    }
    case 'purgation_run': {
      const r = rollDice(env, 1)[0];
      const diffs: Change[] = [phaseUseDiff(env, holder, slug)];
      diffs.push(...setFlag(group(env, uid), F_NO_CHARGE, turnKey(env)));
      return { diffs, followup: { type: 'reactive_normal_move', unit_id: head(env, uid), max_inches: r, source: 'Purgation Run' }, log: `Purgation Run: ${name} rolls D6 = ${r} — normal move of up to ${r}" (not eligible to declare a charge this turn)` };
    }
    case 'righteous_fury': {
      const before: Dict = {};
      for (const eid of C.engagedEnemyIds(st, holder)) {
        const eh = head(env, eid);
        before[eh] = aliveModels(env, eh);
      }
      const diffs = setFlag(group(env, uid), F_RF, { phase_key: phaseKey(env), targets: before });
      diffs.push(armyBattleDiff(env, player, slug));
      return { diffs, log: `Righteous Fury: ${name}'s melee attacks have +1 S; when it has fought, Titus heals D3 (2D3 if he destroyed an enemy model)` };
    }
    case 'banner_of_macragge': {
      const diffs = setFlag(group(env, uid), F_BANNER, phaseKey(env));
      diffs.push(armyBattleDiff(env, player, slug));
      return { diffs, log: `Banner of Macragge: ${name}'s melee attacks have +1 A and +1 S` };
    }
    case 'hammer_of_wrath': {
      const n = engagedModelCount(env, holder, secondary);
      const dice = n > 0 ? rollDice(env, n) : [];
      let mw = 0;
      for (const d of dice) if (d >= 4) mw += 1;
      const res = mortalWounds(env, secondary, mw);
      const diffs = res.diffs;
      diffs.push(phaseUseDiff(env, holder, slug));
      return { diffs, log: `Hammer of Wrath: ${n} engaged model(s) roll [${dice.join(', ')}] — ${groupLabelOf(env, secondary)} suffers ${mw} mortal wound(s) (${res.casualties} model(s) destroyed)` };
    }
    case 'knight_champion_of_macragge':
      return { diffs: [armyPhaseDiff(env, player, slug)], followup: { type: 'reactive_normal_move', unit_id: head(env, uid), max_inches: KNIGHT_CHAMPION_MOVE_IN, source: 'Knight Champion of Macragge' }, log: `Knight Champion of Macragge: ${name} makes a normal move of up to 6"` };
    case 'glory_of_ultramar':
      return { diffs: [phaseUseDiff(env, holder, slug)], followup: { type: 'surge_move', unit_id: head(env, uid), source: 'Glory of Ultramar' }, log: `Glory of Ultramar: ${name} makes a surge move of up to D6"` };
    case 'echo_of_the_ravenspire':
      return { diffs: [phaseUseDiff(env, holder, slug)], followup: { type: 'strategic_reserves', unit_id: head(env, uid), source: 'Echo of the Ravenspire' }, log: `Echo of the Ravenspire: ${name} is placed in strategic reserves` };
    case 'combat_embarkation': {
      const diffs = embarkDiffs(env, secondary, holder);
      diffs.push(phaseUseDiff(env, holder, slug));
      return { diffs, log: `Combat Embarkation: ${groupLabelOf(env, secondary)} embarks within ${unitName(st, holder)} — the charging unit can select new charge targets` };
    }
  }
  return { diffs: [] };
}

// ===========================================================================
// DECLARE BATTLE FORMATIONS (SMAbilitiesC.gd:1800-1880)
// ===========================================================================

export const FORMATION_SLUGS: readonly string[] = ['thunderhawk_insertion', 'cerebrex_logic_engine'];

/** SMAbilitiesC.formation_candidates (:1807). */
export function formationCandidates(env: HookEnv, holderId: string, slug: string): string[] {
  const out: string[] = [];
  const h = unit(env, holderId);
  if (!has(env, h, slug)) return out;
  const player = gint(h.owner, 0);
  const all = units(env.state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) !== player || !isAlive(u) || !hasKeyword(u, KW_AA)) continue;
    if (slug === 'thunderhawk_insertion' && !hasAnyKeyword(u, ['GRAVIS', 'PHOBOS', 'TACTICUS'])) continue;
    if (slug === 'cerebrex_logic_engine' && !hasKeyword(u, 'INFANTRY')) continue;
    out.push(uid);
  }
  return out;
}

/** SMAbilitiesC.formation_choices (:1825): {holder_id: [slug, …]}. */
export function formationChoices(env: HookEnv, player: number): Dict {
  const out: Dict = {};
  for (const slug of FORMATION_SLUGS) {
    for (const hid of holders(env, player, slug, false)) {
      const picked = dictOr(dictOr(unit(env, hid).flags)[F_FORMATION_PICK]);
      if (Object.hasOwn(picked, slug)) continue;
      if (formationCandidates(env, hid, slug).length === 0) continue;
      const arr: string[] = out[hid] ?? [];
      arr.push(slug);
      out[hid] = arr;
    }
  }
  return out;
}

export function formationBlockReason(env: HookEnv, player: number, holderId: string, slug: string, unitId: string): string {
  const h = unit(env, holderId);
  if (Object.keys(h).length === 0 || gint(h.owner, 0) !== player) return `${holderId} is not your unit`;
  if (!FORMATION_SLUGS.includes(slug) || !has(env, h, slug)) return `${unitName(env.state, holderId)} does not have ${display(slug)}`;
  if (Object.hasOwn(dictOr(dictOr(h.flags)[F_FORMATION_PICK]), slug)) return `${display(slug)} was already used`;
  if (!formationCandidates(env, holderId, slug).includes(unitId)) return `${unitName(env.state, unitId)} cannot be selected for ${display(slug)}`;
  return '';
}

/** SMAbilitiesC.formation_diffs (:1854): the choice as state diffs (FormationsPhase applies them). */
export function formationDiffs(env: HookEnv, holderId: string, slug: string, unitId: string): Dict {
  const picked: Dict = { ...dictOr(dictOr(unit(env, holderId).flags)[F_FORMATION_PICK]) };
  picked[slug] = unitId;
  const diffs: Change[] = [{ op: 'set', path: `units.${holderId}.flags.${F_FORMATION_PICK}`, value: picked } as Change];
  const flag = slug === 'thunderhawk_insertion' ? F_DEEP_STRIKE : F_SCOUTS;
  diffs.push({ op: 'set', path: `units.${unitId}.flags.${flag}`, value: true } as Change);
  const logText = `${display(slug)} (${unitName(env.state, holderId)}): ${unitName(env.state, unitId)} has ${slug === 'thunderhawk_insertion' ? 'Deep Strike' : 'Scouts 6"'}`;
  return { diffs, log: logText };
}

/** SMAbilitiesC.ai_formation_pick (:1866): the costliest eligible unit without Deep Strike / Scouts. */
export function aiFormationPick(env: HookEnv, holderId: string, slug: string): string {
  let best = '';
  let bestPts = -1;
  for (const uid of formationCandidates(env, holderId, slug)) {
    if (slug === 'thunderhawk_insertion' && unitHasDeepStrike(env.ctx, env.state, uid)) continue;
    if (slug === 'cerebrex_logic_engine' && unitHasScout(env.ctx, env.state, uid)) continue;
    const pts = gint(dictOr(unit(env, uid).meta).points, 0);
    if (pts > bestPts) {
      bestPts = pts;
      best = uid;
    }
  }
  return best;
}

/** SMAbilitiesC.redeploy_entry (:1890): Strategium Command. */
export function redeployEntry(env: HookEnv, player: number): Dict {
  const hs = holders(env, player, 'strategium_command');
  if (hs.length === 0) return {};
  return { name: 'Strategium Command', keywords: [KW_AA], bearer_id: hs[0], ignore_reserve_cap: true };
}

// ===========================================================================
// AI (SMAbilitiesC.gd:1903-1933)
// ===========================================================================

/** SMAbilitiesC.ai_score (:1903). */
export function aiScore(env: HookEnv, player: number, sid: string, targetUnitId: string, _windowId: string, _ctx: Dict): number {
  const slug = slugOf(sid);
  switch (slug) {
    case 'strategic_acumen':
    case 'master_tactician':
    case 'narthecium':
    case 'seeker_of_the_unfound':
    case 'forgefather':
    case 'cold_and_calculating':
    case 'hammer_of_wrath':
      return 3.0;
    case 'overlapping_destruction':
      for (const eid of C.enemyHeads(env.state, player)) if (aliveModels(env, eid) >= 5 && dist(env, targetUnitId, eid) <= 36.0) return 2.0;
      return 0.0;
    case 'master_of_shadows':
      return 2.0;
    case 'righteous_fury':
    case 'banner_of_macragge':
      for (const eid of C.engagedEnemyIds(env.state, targetUnitId)) {
        const eh = head(env, eid);
        if (C.groupPoints(env.state, eh) >= 100 || C.groupHasKeyword(env.state, eh, 'CHARACTER')) return 2.5;
      }
      return 0.0;
    case 'echo_of_the_ravenspire':
      if (roundOf(env) >= 5 || C.groupInRangeOfAnyObjective(env.state, targetUnitId)) return 0.0;
      return C.nearestEnemyInches(env.state, C.groupUnion(env.state, targetUnitId)) > 12.0 ? 1.5 : 0.0;
    case 'combat_embarkation':
      return 2.5;
    case 'purgation_run':
    case 'knight_champion_of_macragge':
    case 'glory_of_ultramar':
      return 0.0;
  }
  return 0.0;
}

// ===========================================================================
// Registration (sources "SMAbilitiesC.<godot func>")
// ===========================================================================

/** Register the SMAbilitiesC hook implementations. */
export function registerSmAbilitiesC(codex: CodexHooks): CodexHooks {
  const S = 'SMAbilitiesC';
  codex.register('merge_attack_mods', (env, m, a, t, wp, melee, board, bearers) => mergeAttackMods(env, m, a, t, wp, melee, board ?? {}, bearers ?? []), `${S}.merge_attack_mods`);
  codex.register('incoming_wound_penalty_source', (env, t, s, tough) => incomingWoundPenaltySource(env, t, s, tough), `${S}.incoming_wound_penalty_source`);
  codex.register('incoming_wound_penalty', (env, t, s, tough) => incomingWoundPenalty(env, t, s, tough), `${S}.incoming_wound_penalty`);
  codex.register('incoming_minus_one_wound', (env, t) => incomingMinusOneWound(env, t), `${S}.incoming_minus_one_wound`);
  codex.register('advance_allows_charge', (env, u) => advanceAllowsCharge(env, u), `${S}.advance_allows_charge`);
  codex.register('ranged_attacks_have_assault', (env, u) => rangedAttacksHaveAssault(env, u), `${S}.ranged_attacks_have_assault`);
  codex.register('sm_ability_c_roll_bonus', (env, id) => rollBonus(env, id), `${S}.roll_bonus`);
  codex.register('charge_reroll_source', (env, u) => chargeRerollSource(env, u), `${S}.charge_reroll_source`);
  codex.register('blocks_charge', (env, u) => blocksCharge(env, u), `${S}.blocks_charge`);
  codex.register('grants_stealth', (env, u) => grantsStealth(env, u), `${S}.grants_stealth`);
  // Cached per (tracked state, epoch, unit): asked for every (model, observer) pair of the hidden test (perf).
  codex.register('detection_range_bonus', (env, u) => C.unitNumberMemo(env.state, 'smc:detection', u, () => detectionRangeBonus(env, u)), `${S}.detection_range_bonus`);
  codex.register('moves_through_models', (env, id) => movesThroughModels(env, id), `${S}.moves_through_models`);
  codex.register('ignores_vertical_distance', (env, id) => ignoresVerticalDistance(env, id), `${S}.ignores_vertical_distance`);
  codex.register('grants_deep_strike', (env, u) => grantsDeepStrike(env, u), `${S}.grants_deep_strike`);
  codex.register('scouts_distance', (env, u) => scoutsDistance(env, u), `${S}.scouts_distance`);
  codex.register('group_fights_first', (env, u) => groupFightsFirst(env, u), `${S}.group_fights_first`);
  codex.register('leader_becomes_support', (env, c) => leaderBecomesSupport(env, c), `${S}.leader_becomes_support`);
  codex.register('unit_fnp', (env, u) => unitFnp(env, u), `${S}.unit_fnp`);
  codex.register('leadership', (env, u, ld) => leadership(env, u, ld), `${S}.leadership`);
  codex.register('model_oc', (env, u, m, oc) => modelOc(env, u, m, oc), `${S}.model_oc`);
  codex.register('stratagem_override', (env, p, sid, tid) => stratagemOverride(env, p, sid, tid), `${S}.stratagem_override`);
  // A 0 discount is "no answer" (the hook is first-wins over several modules: :116 / :1026 / :1408).
  // StratagemManager.gd:116 / :1026 / :1408: its own hook (gen-codex-hooks SPLITS).
  codex.register('sm_ability_c_cp_discount', (env, p, sid, tid) => stratagemCpDiscount(env, p, sid, tid), `${S}.stratagem_cp_discount`);
  codex.register('reroll_damage', (env, r, raw, a, rng, melee) => rerollDamage(env, r, raw, a, rng as DiceRng, melee), `${S}.reroll_damage`);
  codex.register('transport_capacity_keywords', (_env, words) => transportCapacityKeywords(words), `${S}.transport_capacity_keywords`);
  codex.register('melee_cleave', (env, a) => meleeCleave(env, a), `${S}.melee_cleave`);
  codex.register('fod_rule', (env, id, idx) => fodRule(env, id, idx), `${S}.fod_rule`);
  codex.register('on_movement_phase_end', (env, p) => onMovementPhaseEnd(env, p), `${S}.on_movement_phase_end`);
  codex.register('on_fight_phase_start', (env) => onFightPhaseStart(env), `${S}.on_fight_phase_start`);
  codex.register('on_unit_has_fought', (env, id) => onUnitHasFought(env, id), `${S}.on_unit_has_fought`);
  codex.register('on_phase_transition', forFaction(ADEPTUS_ASTARTES, (env, o: number, n: number) => onPhaseTransition(env, o, n)), `${S}.on_phase_transition`);
  codex.register('handles_id', (_env, sid) => handlesId(sid), `${S}.handles_id`);
  codex.register('window_offers', (env, p, w, ctx) => windowOffers(env, p, w, ctx), `${S}.window_offers`);
  codex.register('phase_start_entries', (env, phase, existing) => phaseStartEntries(env, phase, (existing ?? []) as never), `${S}.phase_start_entries`);
  codex.register('can_use', (env, p, sid, tid, ctx) => (handlesId(sid) ? canUse(env, p, sid, tid, ctx) : undefined), `${S}.can_use`);
  codex.register('use', (env, p, sid, tid, ctx) => (handlesId(sid) ? selfApplied(use(env, p, sid, tid, ctx)) : undefined), `${S}.use`);
  codex.register('display', (_env, slug) => (Object.hasOwn(DISPLAY, slug) ? display(slug) : undefined), `${S}.display`);
  codex.register('formation_candidates', (env, h, slug) => formationCandidates(env, h, slug), `${S}.formation_candidates`);
  codex.register('formation_choices', (env, p) => formationChoices(env, p), `${S}.formation_choices`);
  codex.register('formation_block_reason', (env, p, h, slug, id) => formationBlockReason(env, p, h, slug, id), `${S}.formation_block_reason`);
  codex.register('formation_diffs', (env, h, slug, id) => formationDiffs(env, h, slug, id), `${S}.formation_diffs`);
  codex.register('ai_formation_pick', (env, h, slug) => aiFormationPick(env, h, slug), `${S}.ai_formation_pick`);
  codex.register('redeploy_entry', (env, p) => redeployEntry(env, p), `${S}.redeploy_entry`);
  return codex;
}
