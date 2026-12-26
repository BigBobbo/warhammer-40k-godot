// Codex: Space Marines (11e) Space Wolves datasheet / wargear abilities
// (checklist 3.7, session Z3b): port of
// 40k/scripts/codex/space_wolves/SWAbilities11e.gd:1-1170 — names and
// membership, usage limits, the Librarius psyker-level budget, the passive
// combat / defensive / movement hooks, Hunting Hounds OC, Fight On Death,
// the Formations unit splits and the phase-transition expiry. The activated
// ability cards (window offers, use, AI scores) are abilities-cards.ts.
// (apply_list_build — Storm Shield / Blizzard Shield — is the data layer's
// data/army/listbuild/sw-abilities.ts.)
//
// Godot read GameState through SWCommon.state(); every function here takes
// the state (or the HookEnv). The functions that wrote GameState in place
// (on_phase_transition, record_cp_discount) mutate a working copy / return
// diffs; the call sites apply them. GameConstants.edition is 11 in the JS
// engine, so the _edition_11() guards are gone. Godot's debug prints are
// logger lines (Common.log_info -> ctx.logger.info; game_log -> core gameLog).

import { librariusPowerKey } from '../astartes/common.ts';
import { godotDefectOn } from '../../engine/defects.ts';
import { gameLog } from '../../core/game-log.ts';
import type { Change } from '../../core/diff.ts';
import { WS, abilityName, foldSm } from '../../data/army/godot.ts';
import { stripEdges } from '../../data/godot-string.ts';
import { isOncePerBattleUsed } from '../../abilities/unit.ts';
import type { HookEnv } from '../hooks.ts';
import {
  activePlayer,
  attachedGroupIds,
  battleRound,
  currentPhase,
  gint,
  groupLabel,
  gstr,
  hasKeyword,
  headId,
  isAlive,
  isBattleShocked,
  unit,
  unitDistanceInches,
  unitName,
  units,
} from '../common.ts';
import type { Dict } from '../common.ts';
import {
  DOCTRINES,
  friendlyHeads,
  groupDistanceInches,
  groupEngagedWith,
  groupHasKeyword,
  groupInRangeOfAnyObjective,
  groupUnion,
  isEngaged,
  isOnBattlefield,
  isSwArmy,
  flagHolders,
} from '../astartes/common.ts';
import { arrOr, dictOr, gdStr, isDict } from '../custodes/common.ts';

// ---------------------------------------------------------------------------
// Constants (:38-191)
// ---------------------------------------------------------------------------

export const PX_PER_INCH = 40.0;
export const PH_FORMATIONS = 0;
export const PH_COMMAND = 6;
export const PH_MOVEMENT = 7;
export const PH_SHOOTING = 8;
export const PH_CHARGE = 9;
export const PH_FIGHT = 10;
export const ST_IN_RESERVES = 7;
export const ST_UNDEPLOYED = 0;
export const KW_SW = 'SPACE WOLVES';

/** slug -> FOLDED printed name (:57). */
export const NAMES: { readonly [slug: string]: string } = {
  high_king_of_fenris: 'high king of fenris', guile_of_the_wolf: 'guile of the wolf', battle_lust: 'battle lust',
  war_howl: 'war howl', wind_walker: 'wind walker', high_rune_priest: 'high rune priest',
  murderous_hurricane: 'murderous hurricane', storm_caller: 'storm caller', tempests_wrath: 'tempests wrath',
  slayers_oath: 'slayers oath', oathbound: 'oathbound', legendary_tenacity: 'legendary tenacity',
  ancient_tactician: 'ancient tactician', berserk_charge: 'berserk charge', old_greymanes: 'old greymanes',
  cunning_hunters: 'cunning hunters', gift_of_the_iron_wolf: 'gift of the iron wolf', iron_priest: 'iron priest',
  judgement_of_the_omnissiah: 'judgement of the omnissiah', savage_frenzy: 'savage frenzy', death_totem: 'death totem',
  murder_maker: 'murder maker', bestial_fury: 'bestial fury', force_of_untamed_destruction: 'force of untamed destruction',
  champion_of_the_kingsguard: 'champion of the kingsguard', anvil_of_endurance: 'anvil of endurance',
  rugged_resilience: 'rugged resilience', storm_shield: 'storm shield', thunderous_charge: 'thunderous charge',
  predatory_instinct: 'predatory instinct', hunting_hounds: 'hunting hounds', fervour_of_the_ancients: 'fervour of the ancients',
  blizzard_shield: 'blizzard shield', healing_balms: 'healing balms', litany_of_hate: 'litany of hate',
  tempered_ferocity: 'tempered ferocity', heroic_last_stand: 'heroic last stand', headhunters: 'headhunters',
  let_loose_the_wolves: 'let loose the wolves', hammer_blow: 'hammer blow', violent_fury: 'violent fury',
  bestial_rage: 'bestial rage', deadly_stalkers: 'deadly stalkers', haywire_mine: 'haywire mine',
};

/** slug -> printed name (:104). */
export const DISPLAY: { readonly [slug: string]: string } = {
  high_king_of_fenris: 'High King of Fenris', guile_of_the_wolf: 'Guile of the Wolf', battle_lust: 'Battle-lust',
  war_howl: 'War Howl', wind_walker: 'Wind Walker', high_rune_priest: 'High Rune Priest',
  murderous_hurricane: 'Murderous Hurricane', storm_caller: 'Storm Caller', tempests_wrath: "Tempest's Wrath",
  slayers_oath: "Slayer's Oath", oathbound: 'Oathbound', legendary_tenacity: 'Legendary Tenacity',
  ancient_tactician: 'Ancient Tactician', berserk_charge: 'Berserk Charge', old_greymanes: 'Old Greymanes',
  cunning_hunters: 'Cunning Hunters', gift_of_the_iron_wolf: 'Gift of the Iron Wolf', iron_priest: 'Iron Priest',
  judgement_of_the_omnissiah: 'Judgement of the Omnissiah', savage_frenzy: 'Savage Frenzy', death_totem: 'Death Totem',
  murder_maker: 'Murder-maker', bestial_fury: 'Bestial Fury', force_of_untamed_destruction: 'Force of Untamed Destruction',
  champion_of_the_kingsguard: 'Champion of the Kingsguard', anvil_of_endurance: 'Anvil of Endurance',
  rugged_resilience: 'Rugged Resilience', storm_shield: 'Storm Shield', thunderous_charge: 'Thunderous Charge',
  predatory_instinct: 'Predatory Instinct', hunting_hounds: 'Hunting Hounds', fervour_of_the_ancients: 'Fervour of the Ancients',
  blizzard_shield: 'Blizzard Shield', healing_balms: 'Healing Balms', litany_of_hate: 'Litany of Hate',
  tempered_ferocity: 'Tempered Ferocity', heroic_last_stand: 'Heroic Last Stand', headhunters: 'Headhunters',
  let_loose_the_wolves: 'Let Loose the Wolves', hammer_blow: 'Hammer Blow', violent_fury: 'Violent Fury',
  bestial_rage: 'Bestial Rage', deadly_stalkers: 'Deadly Stalkers', haywire_mine: 'Haywire Mine',
};

export const F_OATH = 'sw11e_ab_oath';
export const F_OATH_DONE = 'sw11e_ab_oath_chosen';
export const F_QUARRY = 'sw11e_ab_quarry';
export const F_QUARRY_DONE = 'sw11e_ab_quarry_round1';
export const F_SUPPRESSED = 'sw11e_ab_suppressed';
export const F_NO_SNAP = 'sw11e_ab_no_snap';
export const F_STORM_CALLER = 'sw11e_ab_storm_caller';
export const F_GIFTED = 'sw11e_ab_gifted';
export const F_GIFT_PHASE = 'sw11e_ab_gift_phase';
export const F_HIGH_KING = 'sw11e_ab_high_king';
export const F_PHASE_USES = 'sw11e_ab_phase_uses';
export const F_ROUND_USES = 'sw11e_ab_round_uses';
export const F_GUILE = 'sw11e_ab_guile';
export const F_SPLIT = 'sw11e_ab_split';
export const F_DOCTRINE_EXTRA = 'sw11e_doctrine_extra';
export const F_PSY_ROUND = 'sw11e_psy_round';
export const F_PSY_USED = 'sw11e_psy_used';
export const F_PSY_PHASE = 'sw11e_psy_phase';
export const F_PSY_PHASE_NAMES = 'sw11e_psy_phase_names';
export const ARMY_USES = 'sw11e_ab_army_uses';
export const SID_PREFIX = 'sw11e_ab_';

export const OATH_KEYWORDS: readonly string[] = ['CHARACTER', 'MONSTER', 'VEHICLE'];
export const HURRICANE_RANGE_IN = 12.0;
export const TEMPEST_RANGE_IN = 18.0;
export const HAYWIRE_RANGE_IN = 6.0;
export const GIFT_RANGE_IN = 3.0;
export const IRON_PRIEST_LO_RANGE_IN = 3.0;
export const PREDATORY_RANGE_IN = 8.0;
export const HOUNDS_RANGE_IN = 6.0;
export const FERVOUR_RANGE_IN = 6.0;
export const TEMPERED_RANGE_IN = 6.0;
export const STALKERS_RANGE_IN = 6.0;
export const MURDER_MAKER_RANGE_IN = 6.0;
export const STORM_CALLER_DETECTION_IN = -3.0;

export const PSYKER_LEVEL_ABILITIES: { readonly [k: string]: number } = { 'high rune priest': 3 };
export const PSYCHIC_LEVELS: { readonly [slug: string]: number } = { murderous_hurricane: 1, storm_caller: 1, tempests_wrath: 1 };
export const HUNTING_WOLF_STATS: { readonly [k: string]: number } = { move: 10, toughness: 4, save: 6, wounds: 1, leadership: 8, objective_control: 0 };

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** Common.log_info. */
export function logInfo(env: HookEnv | null | undefined, msg: string): void {
  env?.ctx.logger.info(msg);
}

// ---------------------------------------------------------------------------
// Names / membership (:197-258)
// ---------------------------------------------------------------------------

/** fold (:197) = the data layer's foldSm (same Godot code). */
export const fold = foldSm;

/** is_sw_unit (:229): a SPACE WOLVES unit of a Space Wolves army (SW-D1). */
export function isSwUnit(state: Dict, u: Dict): boolean {
  if (!isDict(u) || Object.keys(u).length === 0 || !hasKeyword(u, KW_SW)) return false;
  return isSwArmy(state, gint(u.owner, 0));
}

/** has (:236). */
export function has(state: Dict, u: Dict, slug: string): boolean {
  const want = own(NAMES, slug) ? NAMES[slug] : '';
  if (want === '' || !isDict(u) || Object.keys(u).length === 0) return false;
  let found = false;
  for (const ab of arrOr(dictOr(u.meta).abilities)) {
    if (fold(abilityName(ab)) === want) {
      found = true;
      break;
    }
  }
  return found && isSwUnit(state, u);
}

export const hasId = (state: Dict, unitId: string, slug: string): boolean => has(state, unit(state, unitId), slug);
/** display (:250). */
export const display = (slug: string): string => (own(DISPLAY, slug) ? DISPLAY[slug] : slug);
/** group (:254). */
export const group = (state: Dict, unitId: string): string[] => attachedGroupIds(state, unitId);

/** group_holder (:261). */
export function groupHolder(state: Dict, unitId: string, slug: string): string {
  if (unitId === '') return '';
  for (const gid of group(state, unitId)) if (hasId(state, gid, slug)) return gid;
  return '';
}

export const groupHas = (state: Dict, unitId: string, slug: string): boolean => groupHolder(state, unitId, slug) !== '';
const uidOf = (u: Dict): string => gstr(u?.id ?? '');

/** _gflag (:279): the flag on any component (undefined when none has it). */
export function gflag(state: Dict, unitId: string, flag: string): unknown {
  for (const gid of group(state, unitId)) {
    const f = dictOr(unit(state, gid).flags);
    if (own(f, flag)) return f[flag];
  }
  return undefined;
}

export function groupShocked(state: Dict, unitId: string): boolean {
  for (const gid of group(state, unitId)) if (isBattleShocked(unit(state, gid))) return true;
  return false;
}

function groupCharged(state: Dict, unitId: string): boolean {
  for (const gid of group(state, unitId)) if (dictOr(unit(state, gid).flags).charged_this_turn) return true;
  return false;
}

/** _phase_key (:302). */
export const phaseKey = (state: Dict): string => `${battleRound(state)}:${activePlayer(state)}:${currentPhase(state)}`;
/** _turn_key (:305). */
export const turnKey = (state: Dict): string => `${battleRound(state)}:${activePlayer(state)}`;
/** _dist (:311). */
export const dist = (state: Dict, aId: string, bId: string): number => groupDistanceInches(state, aId, bId);

export function engaged(state: Dict, unitId: string): boolean {
  for (const gid of group(state, unitId)) if (isEngaged(state, gid)) return true;
  return false;
}

export const isMv = (state: Dict, unitId: string): boolean => groupHasKeyword(state, unitId, 'MONSTER') || groupHasKeyword(state, unitId, 'VEHICLE');

/** _sorted_by_distance (:335): StableSort by distance (JS sort is stable). */
export function sortedByDistance(state: Dict, fromId: string, ids: readonly string[]): string[] {
  return ids.slice().sort((a, b) => {
    const da = dist(state, fromId, a);
    const db = dist(state, fromId, b);
    return da < db ? -1 : db < da ? 1 : 0;
  });
}

/** _unit_options (:340). */
export function unitOptions(state: Dict, ids: readonly string[], prompt: string): Dict {
  return { kind: 'unit', prompt, options: ids.map((uid) => ({ id: uid, label: groupLabel(state, uid) })) };
}

// ---------------------------------------------------------------------------
// Usage limits (:353-405)
// ---------------------------------------------------------------------------

/** used_in_battle (:356): UnitAbilityManager's once-per-battle ledger. */
export const usedInBattle = (state: Dict, holderId: string, slug: string): boolean => isOncePerBattleUsed(state, holderId, display(slug));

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

export function usedThisRound(state: Dict, holderId: string, slug: string): boolean {
  const uses = dictOr(unit(state, holderId).flags)[F_ROUND_USES];
  return isDict(uses) && gint(uses[slug] ?? -1, -1) === battleRound(state);
}

export function roundUseDiff(state: Dict, holderId: string, slug: string): Change {
  const uses = dictOr(unit(state, holderId).flags)[F_ROUND_USES];
  const nd: Dict = isDict(uses) ? { ...uses } : {};
  nd[slug] = battleRound(state);
  return { op: 'set', path: `units.${holderId}.flags.${F_ROUND_USES}`, value: nd } as Change;
}

function armyUses(state: Dict, player: number): unknown {
  return dictOr(dictOr(state?.players)[String(player)])[ARMY_USES];
}

export function armyUsedThisTurn(state: Dict, player: number, slug: string): boolean {
  const uses = armyUses(state, player);
  return isDict(uses) && gstr(uses[slug] ?? '') === turnKey(state);
}

export function armyUseDiff(state: Dict, player: number, slug: string): Change {
  const uses = armyUses(state, player);
  const nd: Dict = isDict(uses) ? { ...uses } : {};
  nd[slug] = turnKey(state);
  return { op: 'set', path: `players.${player}.${ARMY_USES}`, value: nd } as Change;
}

// ---------------------------------------------------------------------------
// LIBRARIUS — psyker level budget (:414-500)
// ---------------------------------------------------------------------------

export function isBudgetedPsyker(state: Dict, u: Dict): boolean {
  return isSwUnit(state, u) && hasKeyword(u, 'ADEPTUS ASTARTES') && hasKeyword(u, 'PSYKER');
}

const PSYKER_LEVEL_RE = new RegExp(`psyker${WS}+level${WS}+(\\d+)`, 'i');

/** psyker_level (:420). */
export function psykerLevel(state: Dict, u: Dict): number {
  let level = 0;
  for (const ab of arrOr(dictOr(u.meta).abilities)) {
    const n = abilityName(ab);
    const m = PSYKER_LEVEL_RE.exec(n);
    if (m) {
      level = Math.max(level, gint(m[1]));
      continue;
    }
    const base = fold(n);
    if (own(PSYKER_LEVEL_ABILITIES, base)) level = Math.max(level, PSYKER_LEVEL_ABILITIES[base]);
  }
  if (level === 0 && isBudgetedPsyker(state, u)) level = 1;
  return level;
}

export const psychicLevel = (slug: string): number => (own(PSYCHIC_LEVELS, slug) ? PSYCHIC_LEVELS[slug] : 1);

export function psychicLevelsUsed(state: Dict, u: Dict): number {
  const flags = dictOr(u.flags);
  if (gint(flags[F_PSY_ROUND] ?? -1, -1) !== battleRound(state)) return 0;
  return gint(flags[F_PSY_USED] ?? 0);
}

/** can_use_psychic (:443): {ok, reason, level, used, cost}. */
export function canUsePsychic(state: Dict, unitId: string, slug: string): Dict {
  const u = unit(state, unitId);
  const cost = psychicLevel(slug);
  if (Object.keys(u).length === 0 || !isBudgetedPsyker(state, u)) return { ok: false, reason: 'not a PSYKER unit', level: 0, used: 0, cost };
  const level = psykerLevel(state, u);
  const used = psychicLevelsUsed(state, u);
  const flags = dictOr(u.flags);
  // GODOT DEFECT Z5-A2 (copied): the raw slug, so a SWCommon power key ("jaws of the world wolf") is not matched;
  // fixed (!godotDefectOn): both folded to the Librarius power key, as SWCommon.librarius_can_use compares them.
  const names = arrOr(flags[F_PSY_PHASE_NAMES]);
  const usedThisPhase = godotDefectOn(state, 'Z5-A2') ? names.includes(slug) : names.some((n) => librariusPowerKey(gstr(n)) === librariusPowerKey(slug));
  if (gstr(flags[F_PSY_PHASE] ?? '') === phaseKey(state) && usedThisPhase) {
    return { ok: false, level, used, cost, reason: `${unitName(state, unitId)} has already used ${display(slug)} this phase` };
  }
  if (used + cost > level) {
    return {
      ok: false, level, used, cost,
      reason: `Librarius: ${unitName(state, unitId)} (psyker level ${level}) has used ${used} psychic level${used === 1 ? '' : 's'} this battle round — ${display(slug)} (psychic level ${cost}) would exceed it`,
    };
  }
  return { ok: true, reason: '', level, used, cost };
}

/** record_psychic_use (:461). */
export function recordPsychicUse(env: HookEnv, state: Dict, unitId: string, slug: string): Change[] {
  const u = unit(state, unitId);
  if (Object.keys(u).length === 0) return [];
  const used = psychicLevelsUsed(state, u) + psychicLevel(slug);
  const flags = dictOr(u.flags);
  let names: unknown[] = [];
  if (gstr(flags[F_PSY_PHASE] ?? '') === phaseKey(state)) names = arrOr(flags[F_PSY_PHASE_NAMES]).slice();
  names.push(slug);
  logInfo(env, `SWAbilities11e: Librarius — ${unitId} used ${display(slug)} (psychic level ${psychicLevel(slug)}): ${used}/${psykerLevel(state, u)} psyker level spent this battle round`);
  return [
    { op: 'set', path: `units.${unitId}.flags.${F_PSY_ROUND}`, value: battleRound(state) } as Change,
    { op: 'set', path: `units.${unitId}.flags.${F_PSY_USED}`, value: used } as Change,
    { op: 'set', path: `units.${unitId}.flags.${F_PSY_PHASE}`, value: phaseKey(state) } as Change,
    { op: 'set', path: `units.${unitId}.flags.${F_PSY_PHASE_NAMES}`, value: names } as Change,
  ];
}

/** _psychic_ready (:481). */
export function psychicReady(state: Dict, holderId: string, slug: string): boolean {
  if (!canUsePsychic(state, holderId, slug).ok) return false;
  return !groupShocked(state, holderId);
}

// ---------------------------------------------------------------------------
// PASSIVE COMBAT MODIFIERS (:504-683)
// ---------------------------------------------------------------------------

export function emptyMods(): Dict {
  return { hit_plus: false, hit_minus: false, hit_reroll: '', ignore_hit_penalties: false, wound_plus: false, wound_reroll: '', ignore_wound_penalties: false, ap: 0, damage: 0, strength: 0, attacks: 0, sustained: 0, devastating: false, precision: false, sources: [] };
}

function src(m: Dict, name: string, kind: string, effect: string, note = ''): void {
  (m.sources as Dict[]).push({ name, kind, effect, note });
}

const RANK: { readonly [k: string]: number } = { '': 0, ones: 1, failed: 2 };
const rankOf = (s: string): number => (own(RANK, s) ? RANK[s] : 0);
/** _reroll_max (:515). */
export const rerollMax = (a: string, b: string): string => (rankOf(a) >= rankOf(b) ? a : b);

/** merge_attack_mods (:521): the SW contribution merged INTO `m`. */
export function mergeAttackMods(env: HookEnv, m: Dict, actor: Dict, target: Dict, weaponProfile: Dict, isMelee: boolean): void {
  const c = attackMods(env, actor, target, weaponProfile, isMelee);
  if ((c.sources as unknown[]).length === 0) return;
  m.hit_plus = Boolean(m.hit_plus ?? false) || c.hit_plus;
  m.hit_minus = Boolean(m.hit_minus ?? false) || c.hit_minus;
  m.hit_reroll = rerollMax(gstr(m.hit_reroll ?? ''), c.hit_reroll);
  m.ignore_hit_penalties = Boolean(m.ignore_hit_penalties ?? false) || c.ignore_hit_penalties;
  m.wound_plus = Boolean(m.wound_plus ?? false) || c.wound_plus;
  m.wound_reroll = rerollMax(gstr(m.wound_reroll ?? ''), c.wound_reroll);
  m.ignore_wound_penalties = Boolean(m.ignore_wound_penalties ?? false) || c.ignore_wound_penalties;
  m.ap = gint(m.ap ?? 0) + gint(c.ap);
  m.damage = gint(m.damage ?? 0) + gint(c.damage);
  m.strength = gint(m.strength ?? 0) + gint(c.strength);
  m.attacks = gint(m.attacks ?? 0) + gint(c.attacks);
  m.sustained = Math.max(gint(m.sustained ?? 0), gint(c.sustained));
  m.devastating = Boolean(m.devastating ?? false) || c.devastating;
  m.precision = Boolean(m.precision ?? false) || c.precision;
  if (!own(m, 'sources')) m.sources = [];
  (m.sources as unknown[]).push(...(c.sources as unknown[]));
}

/** attack_mods (:545). */
export function attackMods(env: HookEnv, actor: Dict, target: Dict, _weaponProfile: Dict, isMelee: boolean): Dict {
  const state = env.state;
  const m = emptyMods();
  const actorId = uidOf(actor);
  if (actorId === '' || !isDict(actor) || Object.keys(actor).length === 0) return m;
  const tgt = isDict(target) ? target : {};
  const targetId = uidOf(tgt);
  const owner = gint(actor.owner, 0);

  const sup = gflag(state, actorId, F_SUPPRESSED);
  if (isDict(sup)) {
    m.hit_minus = true;
    src(m, gstr(sup.source ?? 'Suppressed'), 'hit', 'minus_one', 'this unit is suppressed (-1 to hit)');
  }
  const gift = dictOr(actor.flags)[F_GIFTED];
  if (isDict(gift) && gint(gift.player ?? 0) === owner) {
    m.ignore_hit_penalties = true;
    m.ignore_wound_penalties = true;
    src(m, 'Gift of the Iron Wolf', 'hit', 'ignored', "this VEHICLE model's attacks ignore modifiers to hit and wound rolls");
  }
  if (!groupHasKeyword(state, actorId, KW_SW) && !hasKeyword(actor, KW_SW)) return m;
  const targetOk = targetId !== '' && Object.keys(tgt).length > 0;
  const targetHead = targetOk ? headId(state, targetId) : '';
  const charged = groupCharged(state, actorId) || Boolean(dictOr(actor.flags).charged_this_turn ?? false);

  if (isMelee && charged && has(state, actor, 'battle_lust')) {
    m.attacks += 2;
    src(m, 'Battle-lust', 'other', 'attacks', 'made a charge move this turn: +2 A');
  }
  if (targetOk && has(state, actor, 'judgement_of_the_omnissiah') && engagedWithFriendlySwVehicle(state, targetHead, owner)) {
    m.wound_reroll = 'failed';
    src(m, 'Judgement of the Omnissiah', 'wound', 'reroll_failed', 'target is engaged with a friendly SPACE WOLVES VEHICLE');
  }
  if (targetOk && has(state, actor, 'champion_of_the_kingsguard') && groupHasKeyword(state, targetHead, 'CHARACTER')) {
    m.hit_reroll = rerollMax(m.hit_reroll, 'ones');
    m.wound_reroll = rerollMax(m.wound_reroll, 'ones');
    src(m, 'Champion of the Kingsguard', 'hit', 'reroll_ones', 'target is a CHARACTER unit');
    src(m, 'Champion of the Kingsguard', 'wound', 'reroll_ones', 'target is a CHARACTER unit');
  }
  if (isMelee && has(state, actor, 'violent_fury') && hasTwoMeleeWeapons(actor)) {
    m.wound_reroll = 'failed';
    src(m, 'Violent Fury', 'wound', 'reroll_failed', 'two melee weapons: melee attacks have [TWIN-LINKED]');
  }

  if (isMelee && warHowlMode(state, actorId) === 'blood_claws') {
    m.strength += 1;
    m.sustained = Math.max(m.sustained, 1);
    src(m, 'War Howl', 'other', 'strength', 'Ragnar leads Blood Claws: melee +1 S and [SUSTAINED HITS 1]');
  }
  const ulrik = groupHolder(state, actorId, 'slayers_oath');
  const oath = ulrik !== '' ? gstr(dictOr(unit(state, ulrik).flags)[F_OATH] ?? '') : '';
  const vsOath = targetOk && oath !== '' && headId(state, oath) === targetHead;
  if (vsOath) {
    m.ignore_hit_penalties = true;
    src(m, "Slayer's Oath", 'hit', 'ignored', "target is the slayer's oath: modifiers to BS/WS and hit rolls ignored");
  }
  if (isMelee && groupHas(state, actorId, 'oathbound')) {
    m.hit_plus = true;
    src(m, 'Oathbound', 'hit', 'plus_one', 'melee attacks +1 to hit');
    if (vsOath) {
      m.wound_plus = true;
      src(m, 'Oathbound', 'wound', 'plus_one', "melee attacks vs the slayer's oath +1 to wound");
    }
  }
  if (isMelee && currentPhase(state) === PH_FIGHT && groupHas(state, actorId, 'cunning_hunters') && groupInRangeOfAnyObjective(state, actorId)) {
    m.strength += 1;
    m.ap += 1;
    src(m, 'Cunning Hunters', 'other', 'strength', 'Fight phase, within range of an objective: melee +1 S and +1 AP');
  }
  if (isMelee && groupHas(state, actorId, 'death_totem')) {
    m.hit_reroll = rerollMax(m.hit_reroll, 'ones');
    src(m, 'Death Totem', 'hit', 'reroll_ones', 'melee attacks re-roll hit rolls of 1');
  }
  if (isMelee && charged && groupHas(state, actorId, 'thunderous_charge')) {
    m.strength += 1;
    m.damage += 1;
    src(m, 'Thunderous Charge', 'other', 'strength', 'made a charge move this turn: melee +1 S and +1 D');
  }
  if (isMelee && charged && groupHas(state, actorId, 'litany_of_hate')) {
    m.wound_plus = true;
    src(m, 'Litany of Hate', 'wound', 'plus_one', '[LANCE]: made a charge move this turn');
  }
  if (groupHas(state, actorId, 'tempered_ferocity')) {
    m.sustained = Math.max(m.sustained, 1);
    src(m, 'Tempered Ferocity', 'other', 'sustained_hits', '[SUSTAINED HITS 1]');
    if (targetOk && dist(state, actorId, targetHead) <= TEMPERED_RANGE_IN + 0.001) {
      m.hit_reroll = rerollMax(m.hit_reroll, 'ones');
      src(m, 'Tempered Ferocity', 'hit', 'reroll_ones', 'target within 6"');
    }
  }
  const ht = groupHolder(state, actorId, 'headhunters');
  if (targetOk && ht !== '') {
    const quarry = gstr(dictOr(unit(state, ht).flags)[F_QUARRY] ?? '');
    if (quarry !== '' && headId(state, quarry) === targetHead) {
      m.devastating = true;
      m.precision = true;
      src(m, 'Headhunters', 'other', 'devastating_wounds', 'target is the quarry: [DEVASTATING WOUNDS] and [PRECISION]');
    }
  }
  if (targetOk && groupHas(state, actorId, 'deadly_stalkers') && isolatedFromOtherEnemies(state, targetHead)) {
    m.wound_plus = true;
    src(m, 'Deadly Stalkers', 'wound', 'plus_one', 'target is more than 6" from any other enemy unit');
  }
  return m;
}

/** war_howl_mode (:631). */
export function warHowlMode(state: Dict, unitId: string): string {
  if (unitId === '') return '';
  const head = headId(state, unitId);
  let ragnar = '';
  for (const gid of group(state, head)) if (gid !== head && hasId(state, gid, 'war_howl')) ragnar = gid;
  if (ragnar === '') return '';
  const hu = unit(state, head);
  if (hasKeyword(hu, 'BLOOD CLAWS')) return 'blood_claws';
  if (hasKeyword(hu, 'WOLF GUARD HEADTAKERS')) return 'headtakers';
  return '';
}

/** engaged_with_friendly_sw_vehicle (:649). */
export function engagedWithFriendlySwVehicle(state: Dict, enemyId: string, player: number): boolean {
  for (const uid of Object.keys(units(state))) {
    const u = unit(state, uid);
    if (gint(u.owner, 0) !== player || !hasKeyword(u, 'VEHICLE') || !isSwUnit(state, u) || !isOnBattlefield(u)) continue;
    if (groupEngagedWith(state, uid, enemyId)) return true;
  }
  return false;
}

/** isolated_from_other_enemies (:659). */
export function isolatedFromOtherEnemies(state: Dict, enemyHead: string): boolean {
  const eowner = gint(unit(state, enemyHead).owner, 0);
  for (const oid of friendlyHeads(state, eowner)) {
    if (oid === enemyHead) continue;
    if (dist(state, enemyHead, oid) <= STALKERS_RANGE_IN + 0.001) return false;
  }
  return true;
}

const WARGEAR_COUNT_RE = new RegExp(`^(\\d+)${WS}*x${WS}*(.+)$`);

/** has_two_melee_weapons (:674). */
export function hasTwoMeleeWeapons(u: Dict): boolean {
  const meta = dictOr(u.meta);
  const melee = new Set<string>();
  for (const w of arrOr(meta.weapons)) {
    if (isDict(w) && gstr(w.type ?? '').toLowerCase() === 'melee') melee.add(fold(gstr(w.name ?? '').split(' – ')[0].split(' - ')[0]));
  }
  const wargear = arrOr(meta.wargear);
  if (wargear.length === 0) return melee.size >= 2;
  const listed = new Set<string>();
  for (const item of wargear) {
    let s = stripEdges(gstr(item));
    const mm = WARGEAR_COUNT_RE.exec(s);
    if (mm) s = mm[2];
    const f = fold(s);
    if (melee.has(f)) listed.add(f);
  }
  return listed.size >= 2;
}

// ---------------------------------------------------------------------------
// DEFENSIVE / MOVEMENT / MISC passive hooks (:700-861)
// ---------------------------------------------------------------------------

/** incoming_wound_penalty_source (:691). */
export function incomingWoundPenaltySource(state: Dict, target: Dict, strength: number, toughness: number): string {
  if (strength <= toughness) return '';
  const tid = uidOf(target);
  if (tid === '') return '';
  if (groupHas(state, tid, 'legendary_tenacity')) return 'Legendary Tenacity';
  if (groupHas(state, tid, 'rugged_resilience')) return 'Rugged Resilience';
  return '';
}

export const incomingWoundPenalty = (state: Dict, target: Dict, strength: number, toughness: number): boolean => incomingWoundPenaltySource(state, target, strength, toughness) !== '';

/** advance_allows_charge (:708). */
export function advanceAllowsCharge(state: Dict, u: Dict): boolean {
  if (!isDict(u) || Object.keys(u).length === 0) return false;
  const uid = uidOf(u);
  if (uid === '') return false;
  return groupHas(state, uid, 'berserk_charge') || warHowlMode(state, uid) === 'headtakers';
}

/** ranged_attacks_have_assault (:717). */
export function rangedAttacksHaveAssault(state: Dict, u: Dict): boolean {
  if (!isDict(u) || Object.keys(u).length === 0) return false;
  return groupHas(state, uidOf(u), 'wind_walker');
}

/** advance_roll_six (:724). */
export const advanceRollSix = (state: Dict, unitId: string): boolean => groupHas(state, unitId, 'wind_walker');

/** reroll_source (:728): Bestial Fury. */
export function rerollSource(state: Dict, u: Dict): string {
  if (!isDict(u) || Object.keys(u).length === 0) return '';
  return groupHas(state, uidOf(u), 'bestial_fury') ? 'Bestial Fury' : '';
}

/** fervour_bonus (:736): {bonus, source}. */
export function fervourBonus(state: Dict, unitId: string): Dict {
  const none = { bonus: 0, source: '' };
  if (unitId === '') return none;
  const u = unit(state, headId(state, unitId));
  if (Object.keys(u).length === 0 || !groupHasKeyword(state, unitId, KW_SW) || !isSwUnit(state, u)) return none;
  const owner = gint(u.owner, 0);
  for (const vid of Object.keys(units(state))) {
    const v = unit(state, vid);
    if (gint(v.owner, 0) !== owner || !has(state, v, 'fervour_of_the_ancients') || !isOnBattlefield(v)) continue;
    if (headId(state, vid) === headId(state, unitId) || dist(state, vid, unitId) <= FERVOUR_RANGE_IN + 0.001) {
      return { bonus: 1, source: `Fervour of the Ancients (${unitName(state, vid)})` };
    }
  }
  return none;
}

/** ingress_battle_round (:753). */
export function ingressBattleRound(env: HookEnv | null, state: Dict, u: Dict, round: number): number {
  if (!isDict(u) || Object.keys(u).length === 0) return round;
  const hk = dictOr(u.flags)[F_HIGH_KING];
  if (isDict(hk) && gint(hk.round ?? -1, -1) === battleRound(state)) {
    logInfo(env, `SWAbilities11e: High King of Fenris — ${uidOf(u)} ingresses as if it were battle round ${round + 1}`);
    return round + 1;
  }
  return round;
}

/** high_king_first_round_units (:763). */
export function highKingFirstRoundUnits(env: HookEnv, player: number): string[] {
  const state = env.state;
  const out: string[] = [];
  for (const uid of Object.keys(units(state))) {
    const u = unit(state, uid);
    if (gint(u.owner, 0) !== player || gint(u.status ?? 0) !== ST_IN_RESERVES) continue;
    if (ingressBattleRound(env, state, u, battleRound(state)) > battleRound(state)) out.push(uid);
  }
  return out;
}

/** conditional_lone_operative (:777): Iron Priest within 3" of a friendly SW VEHICLE. */
export function conditionalLoneOperative(state: Dict, u: Dict): boolean {
  if (!isDict(u) || Object.keys(u).length === 0 || !has(state, u, 'iron_priest') || !isOnBattlefield(u)) return false;
  const owner = gint(u.owner, 0);
  for (const vid of Object.keys(units(state))) {
    const v = unit(state, vid);
    if (vid === uidOf(u) || gint(v.owner, 0) !== owner || !hasKeyword(v, 'VEHICLE') || !isSwUnit(state, v)) continue;
    if (!isOnBattlefield(v)) continue;
    if (unitDistanceInches(u, v) <= IRON_PRIEST_LO_RANGE_IN + 0.001) return true;
  }
  return false;
}

function boardUnits(state: Dict, board: Dict | undefined): Dict {
  return isDict(board) && Object.keys(board).length > 0 ? dictOr(board.units) : units(state);
}

/**
 * savage_frenzy_source (:794): the Wulfen unit id engaged with `unitId`, or "".
 * The board's units are scanned, but has() / group_engaged_with read GameState (as in Godot).
 */
export function savageFrenzySource(state: Dict, unitId: string, board?: Dict): string {
  const all = boardUnits(state, board);
  const u = dictOr(all[unitId]);
  if (Object.keys(u).length === 0 || isMv(state, unitId)) return '';
  const owner = gint(u.owner, 0);
  for (const oid of Object.keys(all)) {
    const o = dictOr(all[oid]);
    if (gint(o.owner, 0) === owner || !has(state, o, 'savage_frenzy') || !isOnBattlefield(o)) continue;
    if (groupEngagedWith(state, oid, unitId)) return oid;
  }
  return '';
}

/** savage_frenzy_hazard_modifier (:811). */
export function savageFrenzyHazardModifier(state: Dict, unitId: string, board?: Dict): number {
  if (savageFrenzySource(state, unitId, board) === '') return 0;
  const all = boardUnits(state, board);
  return dictOr(dictOr(all[unitId]).flags).battle_shocked ? -1 : 0;
}

/** detection_range_bonus (:818): Storm Caller -3". */
export function detectionRangeBonus(state: Dict, u: Dict): number {
  if (!isDict(u) || Object.keys(u).length === 0) return 0.0;
  if (dictOr(u.flags)[F_STORM_CALLER]) return STORM_CALLER_DETECTION_IN;
  const head = headId(state, uidOf(u));
  if (head !== uidOf(u) && dictOr(unit(state, head).flags)[F_STORM_CALLER]) return STORM_CALLER_DETECTION_IN;
  return 0.0;
}

/** snap_shooting_block_reason (:830). */
export function snapShootingBlockReason(state: Dict, unitId: string): string {
  if (unitId === '') return '';
  return isDict(gflag(state, unitId, F_NO_SNAP)) ? 'Murderous Hurricane: this unit cannot make snap-shooting attacks this turn' : '';
}

/** warlord_block_reason (:839). */
export function warlordBlockReason(state: Dict, u: Dict): string {
  if (has(state, u, 'force_of_untamed_destruction')) return `${gstr(dictOr(u.meta).name ?? 'This model')} cannot be your WARLORD (Force of Untamed Destruction)`;
  return '';
}

/** stratagem_cp_discount (:846): Ancient Tactician (0 or 1). */
export function stratagemCpDiscount(state: Dict, player: number, targetUnitId: string): number {
  if (targetUnitId === '') return 0;
  const u = unit(state, targetUnitId);
  if (gint(u.owner, 0) !== player || !groupHas(state, targetUnitId, 'ancient_tactician')) return 0;
  return armyUsedThisTurn(state, player, 'ancient_tactician') ? 0 : 1;
}

/** record_cp_discount (:855): Godot applied the diff itself; returned for the call site (use.ts applies it mid_action). */
export function recordCpDiscount(env: HookEnv, player: number, targetUnitId: string, stratName: string): Change[] {
  const diffs = [armyUseDiff(env.state, player, 'ancient_tactician')];
  const msg = `Ancient Tactician: ${stratName} on ${unitName(env.state, targetUnitId)} is -1 CP (once per turn)`;
  logInfo(env, 'SWAbilities11e: ' + msg);
  gameLog(env.ctx, player, msg, msg); // _event_log: the logger line as before
  return diffs;
}

// ---------------------------------------------------------------------------
// OC — Hunting Hounds (:866-906)
// ---------------------------------------------------------------------------

export function isHuntingWolf(state: Dict, u: Dict, model: Dict): boolean {
  if (!has(state, u, 'hunting_hounds')) return false;
  if (hasKeyword(u, 'FENRISIAN WOLVES')) return true;
  return gint(model?.wounds ?? dictOr(dictOr(u.meta).stats).wounds ?? 1) === 1;
}

export function huntingHoundsActive(state: Dict, u: Dict): boolean {
  const uid = uidOf(u);
  if (uid === '' || !has(state, u, 'hunting_hounds') || groupShocked(state, uid) || !isOnBattlefield(u)) return false;
  const owner = gint(u.owner, 0);
  for (const cid of Object.keys(units(state))) {
    const c = unit(state, cid);
    if (gint(c.owner, 0) !== owner || !hasKeyword(c, 'CHARACTER') || hasKeyword(c, 'WULFEN')) continue;
    if (!isSwUnit(state, c) || !isOnBattlefield(c)) continue;
    if (unitDistanceInches(c, groupUnion(state, uid)) <= HOUNDS_RANGE_IN + 0.001) return true;
  }
  return false;
}

/** model_oc (:895). */
export function modelOc(state: Dict, u: Dict, model: Dict, oc: number): number {
  if (!isDict(u) || Object.keys(u).length === 0 || !isHuntingWolf(state, u, model)) return oc;
  const base = hasKeyword(u, 'FENRISIAN WOLVES') ? oc : 0;
  return base + (huntingHoundsActive(state, u) ? 1 : 0);
}

// ---------------------------------------------------------------------------
// FIGHT ON DEATH (:910)
// ---------------------------------------------------------------------------

export function fodRule(state: Dict, unitId: string, idx: number): Dict {
  if (currentPhase(state) !== PH_FIGHT) return {};
  const u = unit(state, unitId);
  if (Object.keys(u).length === 0) return {};
  if (has(state, u, 'heroic_last_stand')) return { source: 'Heroic Last Stand', pass: 2 };
  if (groupHas(state, unitId, 'anvil_of_endurance')) return { source: 'Anvil of Endurance', pass: 4 };
  const models = arrOr(u.models);
  if (hasKeyword(u, 'WULFEN') && isSwUnit(state, u) && idx >= 0 && idx < models.length) {
    const probe: Dict = { ...dictOr(models[idx]), alive: true };
    const owner = gint(u.owner, 0);
    for (const mid of Object.keys(units(state))) {
      const mf = unit(state, mid);
      if (mid === unitId || gint(mf.owner, 0) !== owner || !has(state, mf, 'murder_maker') || !isOnBattlefield(mf)) continue;
      if (probe.position !== null && probe.position !== undefined && unitDistanceInches({ models: [probe] }, mf) <= MURDER_MAKER_RANGE_IN + 0.001) {
        return { source: 'Murder-maker', pass: 4 };
      }
    }
  }
  return {};
}

// ---------------------------------------------------------------------------
// UNIT SPLITS — Old Greymanes / Let Loose the Wolves (:1015-1163)
// ---------------------------------------------------------------------------

/** split_kind (:1015). */
export function splitKind(state: Dict, unitId: string): string {
  const u = unit(state, unitId);
  if (Object.keys(u).length === 0 || own(u, 'split_from_combat_squads')) return '';
  if (own(dictOr(u.flags), F_SPLIT)) return '';
  if (gint(u.status ?? 0) !== ST_UNDEPLOYED) return '';
  let alive = 0;
  for (const m of arrOr(u.models)) if (dictOr(m).alive ?? true) alive += 1;
  if (has(state, u, 'old_greymanes') && alive >= 2) return 'old_greymanes';
  if (has(state, u, 'let_loose_the_wolves')) {
    let wolves = 0;
    for (const m of arrOr(u.models)) if (gint(dictOr(m).wounds ?? 1) <= 1) wolves += 1;
    if (wolves > 0 && wolves < arrOr(u.models).length) return 'let_loose_the_wolves';
  }
  return '';
}

/** splittable_units (:1039). */
export function splittableUnits(state: Dict, player: number): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(units(state))) {
    if (gint(unit(state, uid).owner, 0) === player && splitKind(state, uid) !== '') out.push(uid);
  }
  return out;
}

/** split_block_reason (:1048). */
export function splitBlockReason(state: Dict, unitId: string, player: number, leaderAttachments: Dict = {}): string {
  const u = unit(state, unitId);
  if (Object.keys(u).length === 0) return `unit ${unitId} not found`;
  if (gint(u.owner, 0) !== player) return `${unitId} is not your unit`;
  if (splitKind(state, unitId) === '') return `${unitName(state, unitId)} cannot be split (no Old Greymanes / Let Loose the Wolves, already split, or not undeployed)`;
  for (const cid of Object.keys(dictOr(leaderAttachments))) {
    if (gstr(leaderAttachments[cid]) === unitId) return `Undo the leader attachment to ${unitName(state, unitId)} before splitting it`;
  }
  return '';
}

function newSplitId(state: Dict, unitId: string): string {
  const all = units(state);
  let sid = `${unitId}_SPLIT`;
  let i = 1;
  while (own(all, sid)) {
    sid = `${unitId}_SPLIT${i}`;
    i += 1;
  }
  return sid;
}

const deep = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
/** GDScript round(): half away from zero. */
const gdRound = (v: number): number => (v < 0 ? -Math.round(-v) : Math.round(v));

/** split_diffs (:1072): {diffs, new_id, kind, log} or {error}. */
export function splitDiffs(state: Dict, unitId: string): Dict {
  const kind = splitKind(state, unitId);
  if (kind === '') return { error: `${unitId} cannot be split` };
  const srcU = unit(state, unitId);
  const models = arrOr(srcU.models) as Dict[];
  const keepIdx: number[] = [];
  const moveIdx: number[] = [];
  if (kind === 'old_greymanes') {
    const n = models.length;
    const keep = Math.ceil(n / 2.0);
    for (let i = 0; i < n; i++) (i < keep ? keepIdx : moveIdx).push(i);
  } else {
    for (let i = 0; i < models.length; i++) (gint(models[i].wounds ?? 1) <= 1 ? moveIdx : keepIdx).push(i);
  }
  const newId = newSplitId(state, unitId);
  const sibling: Dict = deep(srcU);
  sibling.id = newId;
  sibling.squad_id = newId;
  const keepModels: Dict[] = keepIdx.map((i) => deep(models[i]));
  const newModels: Dict[] = [];
  let k = 0;
  for (const i of moveIdx) {
    k += 1;
    const nm: Dict = deep(models[i]);
    nm.id = `m${k}`;
    newModels.push(nm);
  }
  sibling.models = newModels;
  if (!isDict(sibling.flags)) sibling.flags = {};
  sibling.flags[F_SPLIT] = kind;
  sibling.split_sibling_of = unitId;
  const baseName = gstr(dictOr(srcU.meta).name ?? unitId);
  const srcMeta: Dict = deep(dictOr(srcU.meta));
  let srcDisplay = '';
  let newDisplay = '';
  if (kind === 'old_greymanes') {
    srcDisplay = `${baseName} (Pack A)`;
    newDisplay = `${baseName} (Pack B)`;
  } else {
    srcDisplay = `${baseName} (Headtakers)`;
    newDisplay = `${baseName} (Hunting Wolves)`;
    srcMeta.keywords = arrOr(srcMeta.keywords).filter((x) => gstr(x).toUpperCase() !== 'BEASTS');
    srcMeta.weapons = arrOr(srcMeta.weapons).filter((w) => !isDict(w) || gstr(w.name ?? '').toLowerCase() !== 'teeth and claws');
    const wolfMeta: Dict = dictOr(sibling.meta);
    wolfMeta.keywords = arrOr(wolfMeta.keywords).filter((x) => !['INFANTRY', 'TACTICUS'].includes(gstr(x).toUpperCase()));
    wolfMeta.weapons = arrOr(wolfMeta.weapons).filter((w) => isDict(w) && gstr(w.name ?? '').toLowerCase() === 'teeth and claws');
    const st: Dict = { ...dictOr(wolfMeta.stats) };
    for (const key of Object.keys(HUNTING_WOLF_STATS)) st[key] = HUNTING_WOLF_STATS[key];
    delete st.invuln;
    wolfMeta.stats = st;
    wolfMeta.wargear = [];
    wolfMeta.abilities = arrOr(wolfMeta.abilities).filter((a) => !['storm shield', 'headhunters', 'let loose the wolves'].includes(fold(abilityName(a))));
    sibling.meta = wolfMeta;
    for (const nm of newModels) {
      delete nm.ranged_loadout;
      delete nm.melee_loadout;
    }
    for (const km of keepModels) delete km.melee_loadout;
  }
  srcMeta.display_name = srcDisplay;
  dictOr(sibling.meta).display_name = newDisplay;
  const totalPts = gint(dictOr(srcU.meta).points ?? 0);
  const keepPts = gdRound((totalPts * keepModels.length) / Math.max(1, models.length));
  srcMeta.points = keepPts;
  sibling.meta.points = totalPts - keepPts;
  const diffs: Change[] = [
    { op: 'set', path: `units.${newId}`, value: sibling } as Change,
    { op: 'set', path: `units.${unitId}.models`, value: keepModels } as Change,
    { op: 'set', path: `units.${unitId}.meta`, value: srcMeta } as Change,
    { op: 'set', path: `units.${unitId}.flags.${F_SPLIT}`, value: kind } as Change,
    { op: 'set', path: `units.${unitId}.split_sibling_id`, value: newId } as Change,
  ];
  const log = `${display(kind)}: ${baseName} split into ${srcDisplay} (${keepModels.length} models) and ${newDisplay} (${newModels.length} models)`;
  return { diffs, new_id: newId, kind, log };
}

// ---------------------------------------------------------------------------
// EXPIRY — on_phase_transition (:1169-1240), in place on a working copy
// ---------------------------------------------------------------------------

const PHASE_SCOPED: readonly string[] = [F_STORM_CALLER, F_HIGH_KING];

/**
 * on_phase_transition (:1169) on `work` (a copy of the state: ../common.ts
 * inPlaceDiffs turns the in-place writes into diffs). Godot erased flags in
 * GameState directly, then ran _apply_guile_of_the_wolf.
 */
export function onPhaseTransitionInPlace(env: HookEnv | null, work: Dict, oldPhase: number, newPhase: number): void {
  const all = units(work);
  const active = activePlayer(work);
  const cleared: string[] = [];
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    const flags = u.flags;
    if (!isDict(flags) || Object.keys(flags).length === 0) continue;
    for (const f of PHASE_SCOPED) {
      if (own(flags, f)) {
        delete flags[f];
        cleared.push(`${uid}.${f}`);
      }
    }
    if (newPhase === PH_COMMAND) {
      if (own(flags, F_NO_SNAP)) {
        delete flags[F_NO_SNAP];
        cleared.push(`${uid}.${F_NO_SNAP}`);
      }
      const sup = flags[F_SUPPRESSED];
      if (isDict(sup) && gint(sup.player ?? 0) === active) {
        delete flags[F_SUPPRESSED];
        cleared.push(`${uid}.${F_SUPPRESSED}`);
      }
    }
    if (newPhase === PH_MOVEMENT) {
      const gift = flags[F_GIFTED];
      if (isDict(gift) && gint(gift.player ?? 0) === active && gstr(gift.phase_key ?? '') !== phaseKeyFor(work, PH_MOVEMENT)) {
        delete flags[F_GIFTED];
        cleared.push(`${uid}.${F_GIFTED}`);
      }
    }
    if (oldPhase === PH_FIGHT && own(flags, 'ork11e_fod_source') && isSwUnit(work, u) && !own(flags, 'ork11e_fod_mode')) delete flags.ork11e_fod_source;
  }
  applyGuileOfTheWolf(work);
  if (cleared.length > 0) logInfo(env, `SWAbilities11e: phase ${oldPhase} -> ${newPhase} expired ${gdStr(cleared)}`);
}

/**
 * The units onPhaseTransitionInPlace can write (perf, not in Godot; ../common.ts inPlaceDiffsOn):
 * the holders of its expiring flags and of Guile of the Wolf's marker, every unit without a
 * flags dictionary (applyGuileOfTheWolf gives it {}) and the Guile of the Wolf groups.
 */
export function phaseTransitionTouch(state: Dict): Set<string> {
  const ids = flagHolders(state, [...PHASE_SCOPED, F_NO_SNAP, F_SUPPRESSED, F_GIFTED, 'ork11e_fod_source', F_GUILE], true);
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (!has(state, u, 'guile_of_the_wolf') || !isAlive(u)) continue;
    for (const gid of group(state, uid)) ids.add(gid);
  }
  return ids;
}

const phaseKeyFor = (state: Dict, phase: number): string => `${battleRound(state)}:${activePlayer(state)}:${phase}`;

/** _apply_guile_of_the_wolf (:1214), in place on `work`. */
export function applyGuileOfTheWolf(work: Dict): void {
  const all = units(work);
  const want = new Set<string>();
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (!has(work, u, 'guile_of_the_wolf') || !isAlive(u)) continue;
    for (const gid of group(work, uid)) want.add(gid);
  }
  for (const uid of Object.keys(all)) {
    const u = all[uid];
    if (!isDict(u)) continue;
    if (!isDict(u.flags)) u.flags = {};
    const flags = u.flags as Dict;
    if (want.has(uid)) {
      flags[F_DOCTRINE_EXTRA] = [...DOCTRINES];
      flags[F_GUILE] = true;
    } else if (flags[F_GUILE]) {
      delete flags[F_DOCTRINE_EXTRA];
      delete flags[F_GUILE];
    }
  }
}
