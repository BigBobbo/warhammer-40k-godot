// CustodesAbilities.gd (1332 lines) — Codex: Adeptus Custodes (11e) datasheet
// and wargear abilities (WP-C7), checklist 3.3: passive attack modifiers,
// target-side defences, movement / charge / Leadership hooks, flag expiry
// (on_phase_transition, incl. Sweeping Advance), the activated abilities
// offered in the stratagem windows (window_offers / use), on_disembark and the
// AI scores.
//
// Godot's use() applies its diffs (and UnitAbilityManager's once-per-battle
// ledger write) straight to GameState; here they run on a scratch copy and
// come back as one diff list.

import { godotDefect } from '../../engine/defects.ts';
import type { Change } from '../../core/diff.ts';
import type { HookEnv } from '../hooks.ts';
import { isOncePerBattleUsed, markOncePerBattleUsed } from '../../abilities/unit.ts';
import { hasLoneOperative } from '../../rules/targeting.ts';
import { unitHas } from '../../rules/unit-abilities.ts';
import { PH, activePlayer, attachedGroupIds, battleRound, currentPhase, gbool, gint, gstr, headId, foldAbilityName, isAlive, isOnBattlefieldPlaced, setFlagDiffs, unit, unitDistanceInches, unitName, units } from '../common.ts';
import type { Dict } from '../common.ts';
import { godotDefectOn } from '../../engine/defects.ts';
import {
  arrOr,
  dictOr,
  enemyHeads,
  gdFormat,
  groupDistanceInches,
  groupEngagedWith,
  groupHasKeyword,
  groupInRangeOfAnyObjective,
  groupLabel,
  groupUnion,
  hasLos,
  isDict,
  isEngaged,
  gameLog,
  logInfo,
  nearestEnemyInches,
  targetEntry,
  withScratch,
} from './common.ts';
import type { Scratch } from './common.ts';
import { getAllWindowOffers } from '../../stratagems/offers.ts';
import { ABILITY_NAMES } from './names.ts';
import { mortalWoundsToUnit, strategicReservesDiffs as reservesDiffs } from './detachments.ts';

export const KW_CUSTODES = 'ADEPTUS CUSTODES';

/** slug -> printed name (cards, logs, the UnitAbilityManager once-per-battle key). */
export const DISPLAY: { readonly [slug: string]: string } = Object.freeze({
  captain_general: 'Captain-General', moment_shackle: 'Moment Shackle',
  supreme_commander: 'SUPREME COMMANDER', vengeful_surge: 'Vengeful Surge',
  praesidium_shield: 'Praesidium Shield', archeotech_teleport_shunter: 'Archeotech Teleport-shunter',
  sweeping_advance: 'Sweeping Advance', living_fortress: 'Living Fortress', vexilla: 'Vexilla',
  slayer_of_tyrants: 'Slayer of Tyrants', quicksilver_execution: 'Quicksilver Execution',
  unyielding_ancient: 'Unyielding Ancient', destructor_optics: 'Destructor Optics',
  repulsor_suspensor_technology: 'Repulsor Suspensor Technology', assault_vehicle: 'Assault Vehicle',
  guardian_eternal: 'Guardian Eternal', mobile_hunter: 'Mobile Hunter',
  assault_dropship: 'Assault Dropship', infernus_firebombs: 'Infernus Firebombs',
  swift_onslaught: 'Swift Onslaught', sword_of_the_throne: 'Sword of the Throne',
  seekers_instincts: "Seeker's Instincts", corner_the_quarry: 'Corner the Quarry',
  impenetrable_defence: 'Impenetrable Defence', purity_of_execution: 'Purity of Execution',
  take_wing: 'Take Wing', neutronium_cascade_mine: 'Neutronium Cascade Mine',
  swift_ruin: 'Swift Ruin', dread_foe: 'Dread Foe', stand_vigil: 'Stand Vigil',
  sanctified_flames: 'Sanctified Flames', death_blow: 'Death Blow', deft_parry: 'Deft Parry',
  reap_a_terrible_tally: 'Reap a Terrible Tally', advanced_firepower: 'Advanced Firepower',
  strike_from_the_skies: 'Strike from the Skies',
});

export const F_MOMENT_SHACKLE = 'cus11e_ab_moment_shackle';
export const F_MOMENT_SHACKLE_USED = 'moment_shackle_used';
export const F_MARK = 'cus11e_ab_mark';
export const F_MARK_DONE = 'cus11e_ab_mark_round1';
export const F_DETECTED = 'cus11e_ab_detected';
export const F_FIREBOMBED = 'cus11e_ab_firebombed';
export const F_MUST_INGRESS = 'cus11e_ab_must_ingress';
export const F_NO_CHARGE = 'cus11e_ab_no_charge';
export const F_DROPSHIP = 'cus11e_ab_dropship';
export const F_FIGHT_ELIGIBLE = 'cus11e_ab_fight_eligible';
export const F_PHASE_USES = 'cus11e_ab_phase_uses';
export const ARMY_USES = 'cus11e_ab_army_uses';
export const SID_PREFIX = 'cus11e_ab_';

export const NCM_RANGE_IN = 3.0;
export const PURITY_RANGE_IN = 18.0;
export const FIREBOMBS_RANGE_IN = 24.0;
export const CAPTAIN_GENERAL_RANGE_IN = 6.0;
export const DETECTED_BONUS_IN = 3.0;
export const SEEKERS_MOVE_BONUS_IN = 2.0;
export const FIREBOMBS_MW_CAP = 6;

// --- names / membership (:152-224) -------------------------------------------------------------

/** Lower case, apostrophes dropped, a trailing "(…)" dropped, non-alphanumerics -> one space, stripped. */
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

/**
 * The unit's datasheet lists the ability of `slug`. `board`: the game state (its meta.rules_profile).
 * GODOT DEFECT U3: CustodesAbilities.fold turns a backtick into a space where OrkAbilities11e.fold drops it;
 * godotDefectOn false = fixed: one shared fold (codex/common.ts foldAbilityName). No `board` = Godot's fold.
 */
export function has(u: Dict, slug: string, board?: unknown): boolean {
  const want = ABILITY_NAMES[slug] ?? '';
  if (want === '' || !isDict(u) || Object.keys(u).length === 0) return false;
  const shared = board !== undefined && !godotDefectOn(board, 'U3');
  for (const ab of arrOr(dictOr(u.meta).abilities)) {
    const n = typeof ab === 'string' ? ab : isDict(ab) ? gstr(ab.name ?? '') : '';
    if ((shared ? foldAbilityName(n) : fold(n)) === want) return true;
  }
  return false;
}

export const hasId = (state: Dict, unitId: string, slug: string): boolean => has(unit(state, unitId), slug, state);
export const display = (slug: string): string => DISPLAY[slug] ?? slug;
const group = (state: Dict, unitId: string): string[] => attachedGroupIds(state, unitId);

export function groupHolder(state: Dict, unitId: string, slug: string): string {
  for (const gid of group(state, unitId)) if (hasId(state, gid, slug)) return gid;
  return '';
}

export const groupHas = (state: Dict, unitId: string, slug: string): boolean => groupHolder(state, unitId, slug) !== '';
const uidOf = (u: Dict): string => gstr(u.id ?? '');

function gflag(state: Dict, unitId: string, flag: string): unknown {
  for (const gid of group(state, unitId)) {
    const fl = dictOr(unit(state, gid).flags);
    if (Object.prototype.hasOwnProperty.call(fl, flag)) return fl[flag];
  }
  return null;
}

const shieldIsModelRule = (u: Dict): boolean => groupHasKeywordDict(u, 'CHARACTER');
function groupHasKeywordDict(u: Dict, kw: string): boolean {
  for (const k of arrOr(dictOr(u.meta).keywords)) if (gstr(k).toUpperCase() === kw.toUpperCase()) return true;
  return false;
}

const phaseKey = (state: Dict): string => `${battleRound(state)}:${activePlayer(state)}:${currentPhase(state)}`;

// --- usage limits (:255-294) --------------------------------------------------------------------

export function usedInBattle(state: Dict, holderId: string, slug: string): boolean {
  return isOncePerBattleUsed(state, holderId, display(slug));
}

export function usedThisPhase(state: Dict, holderId: string, slug: string): boolean {
  const uses = dictOr(unit(state, holderId).flags)[F_PHASE_USES];
  return isDict(uses) && gstr(uses[slug] ?? '') === phaseKey(state);
}

function phaseUseDiff(state: Dict, holderId: string, slug: string): Change {
  const uses = dictOr(unit(state, holderId).flags)[F_PHASE_USES];
  const nd: Dict = isDict(uses) ? { ...uses } : {};
  nd[slug] = phaseKey(state);
  return { op: 'set', path: `units.${holderId}.flags.${F_PHASE_USES}`, value: nd } as Change;
}

export function armyUsedThisPhase(state: Dict, player: number, slug: string): boolean {
  const uses = dictOr(dictOr(state.players)[String(player)])[ARMY_USES];
  return isDict(uses) && gstr(uses[slug] ?? '') === phaseKey(state);
}

function armyUseDiff(state: Dict, player: number, slug: string): Change {
  const uses = dictOr(dictOr(state.players)[String(player)])[ARMY_USES];
  const nd: Dict = isDict(uses) ? { ...uses } : {};
  nd[slug] = phaseKey(state);
  return { op: 'set', path: `players.${player}.${ARMY_USES}`, value: nd } as Change;
}

export function momentShackleSpent(state: Dict, player: number): boolean {
  for (const uid of Object.keys(units(state))) {
    const u = unit(state, uid);
    if (gint(u.owner, 0) === player && gbool(dictOr(u.flags)[F_MOMENT_SHACKLE_USED] ?? false)) return true;
  }
  return false;
}

// --- geometry / targets (:301-359) ----------------------------------------------------------------

const dist = (state: Dict, a: string, b: string): number => groupDistanceInches(state, a, b);
const visible = (env: HookEnv, state: Dict, from: string, to: string): boolean => hasLos(env, state, headId(state, from), headId(state, to));

/** CustodesAbilities._engaged(unit_id): any component engaged. */
export function engaged(state: Dict, unitId: string): boolean {
  for (const gid of group(state, unitId)) if (isEngaged(state, gid)) return true;
  return false;
}

const isMv = (state: Dict, unitId: string): boolean => groupHasKeyword(state, unitId, 'MONSTER') || groupHasKeyword(state, unitId, 'VEHICLE');

function loneOperative(env: HookEnv, state: Dict, unitId: string): boolean {
  for (const gid of group(state, unitId)) if (hasLoneOperative(unit(state, gid), { unitHas, env: { ctx: env.ctx, state } })) return true;
  return false;
}

/** 19.02: the T an attack against the (Attached) unit uses. */
export function unitToughness(state: Dict, unitId: string): number {
  const head = headId(state, unitId);
  let best = 0;
  const hu = unit(state, head);
  if (isAlive(hu)) return gint(dictOr(dictOr(hu.meta).stats).toughness ?? 4);
  for (const gid of group(state, head)) {
    const u = unit(state, gid);
    if (isAlive(u)) best = Math.max(best, gint(dictOr(dictOr(u.meta).stats).toughness ?? 4));
  }
  return best > 0 ? best : gint(dictOr(dictOr(hu.meta).stats).toughness ?? 4);
}

function aliveModels(state: Dict, unitId: string): number {
  let n = 0;
  for (const gid of group(state, unitId)) for (const m of arrOr(unit(state, gid).models)) if (gbool(dictOr(m).alive ?? true)) n++;
  return n;
}

/** StableSort.sort: ties keep the input order (= JS's stable sort). */
function stableSort<T>(arr: T[], less: (a: T, b: T) => boolean): T[] {
  return arr.sort((a, b) => (less(a, b) ? -1 : less(b, a) ? 1 : 0));
}

const sortedByDistance = (state: Dict, fromId: string, ids: string[]): string[] => stableSort(ids.slice(), (a, b) => dist(state, fromId, a) < dist(state, fromId, b));

function unitOptions(state: Dict, ids: string[], prompt: string): Dict {
  return { kind: 'unit', prompt, options: ids.map((uid) => ({ id: uid, label: groupLabel(state, uid) })) };
}

// --- passive combat modifiers (:372-524) ------------------------------------------------------------

export function emptyMods(): Dict {
  return {
    hit_plus: false, hit_minus: false, hit_reroll: '', ignore_hit_penalties: false,
    wound_plus: false, wound_reroll: '', ap: 0, damage: 0, strength: 0, attacks: 0,
    ws: 0, lethal: false, sustained: 0, ignores_cover: false, target_cover: false,
    hazardous: false, psychic: false, sources: [],
  };
}

function src(m: Dict, name: string, kind: string, effect: string, note = ''): void {
  (m.sources as Dict[]).push({ name, kind, effect, note });
}

function rerollMax(a: string, b: string): string {
  const rank: Dict = { '': 0, ones: 1, failed: 2 };
  return gint(rank[a] ?? 0) >= gint(rank[b] ?? 0) ? a : b;
}

const weaponName = (wp: Dict): string => gstr(wp.name ?? '').toLowerCase().replace(/\u2019/g, "'");

/** Merge the Custodes contribution INTO `m` (the WP-O6 aggregator result), in place. */
export function mergeAttackMods(state: Dict, m: Dict, actor: Dict, target: Dict, wp: Dict, isMelee: boolean): void {
  const c = attackMods(state, actor, target, wp, isMelee);
  if ((c.sources as unknown[]).length === 0) return;
  m.hit_plus = gbool(m.hit_plus ?? false) || c.hit_plus;
  m.hit_minus = gbool(m.hit_minus ?? false) || c.hit_minus;
  m.hit_reroll = rerollMax(gstr(m.hit_reroll ?? ''), c.hit_reroll);
  m.wound_plus = gbool(m.wound_plus ?? false) || c.wound_plus;
  m.wound_reroll = rerollMax(gstr(m.wound_reroll ?? ''), c.wound_reroll);
  m.ap = gint(m.ap ?? 0) + c.ap;
  m.damage = gint(m.damage ?? 0) + c.damage;
  m.strength = gint(m.strength ?? 0) + c.strength;
  m.attacks = gint(m.attacks ?? 0) + c.attacks;
  m.lethal = gbool(m.lethal ?? false) || c.lethal;
  m.sustained = Math.max(gint(m.sustained ?? 0), c.sustained);
  m.ignores_cover = gbool(m.ignores_cover ?? false) || c.ignores_cover;
  if (!Object.prototype.hasOwnProperty.call(m, 'sources')) m.sources = [];
  (m.sources as unknown[]).push(...(c.sources as unknown[]));
}

export function attackMods(state: Dict, actor: Dict, target: Dict, wp: Dict, isMelee: boolean): Dict {
  const m = emptyMods();
  const actorId = uidOf(actor);
  if (actorId === '' || Object.keys(actor).length === 0) return m;
  const targetId = uidOf(target);
  const ranged = !isMelee;
  const owner = gint(actor.owner, 0);
  const ownTurn = owner === activePlayer(state);
  const phase = currentPhase(state);
  let charged = false;
  for (const gid of group(state, actorId)) if (gbool(dictOr(unit(state, gid).flags).charged_this_turn ?? false)) charged = true;
  if (gbool(dictOr(actor.flags).charged_this_turn ?? false)) charged = true;
  const wname = weaponName(wp);

  if (targetId !== '') {
    if (isMelee && groupHas(state, targetId, 'deft_parry')) {
      m.hit_minus = true;
      src(m, 'Deft Parry', 'hit', 'minus_one', 'melee attacks that target the Vigilators');
    }
    const fb = gflag(state, targetId, F_FIREBOMBED);
    if (ranged && isDict(fb) && gint(fb.player ?? 0) === owner) {
      m.ignores_cover = true;
      src(m, 'Infernus Firebombs', 'other', 'ignores_cover', 'ranged attacks that target that unit have [IGNORES COVER]');
    }
  }
  if (!groupHasKeyword(state, actorId, KW_CUSTODES)) return m;

  const targetMv = targetId !== '' && isMv(state, targetId);
  const targetOk = targetId !== '';

  if (isMelee && gstr(dictOr(actor.flags)[F_MOMENT_SHACKLE] ?? '') === 'attacks' && wname.includes("watcher's axe")) {
    m.attacks += 3;
    src(m, 'Moment Shackle', 'other', 'attacks', "Watcher's Axe +3 A");
  }
  if (targetOk && has(actor, 'sword_of_the_throne', state)) {
    const mark = gstr(dictOr(actor.flags)[F_MARK] ?? '');
    if (mark !== '' && headId(state, mark) === headId(state, targetId)) {
      m.wound_plus = true;
      src(m, 'Sword of the Throne', 'wound', 'plus_one', "target is the Blade Champion's mark");
    }
  }
  if (isMelee && targetOk && groupHas(state, actorId, 'slayer_of_tyrants') && unitToughness(state, targetId) > unitToughness(state, actorId)) {
    m.wound_plus = true;
    src(m, 'Slayer of Tyrants', 'wound', 'plus_one', 'target has a higher T');
  }
  if (isMelee && charged && groupHas(state, actorId, 'quicksilver_execution')) {
    m.sustained = Math.max(m.sustained, 1);
    src(m, 'Quicksilver Execution', 'other', 'sustained_hits', '[SUSTAINED HITS 1] after a charge move');
  }
  if (ranged && targetOk && !targetMv && groupHas(state, actorId, 'destructor_optics')) {
    m.ap += 1;
    src(m, 'Destructor Optics', 'other', 'ap', '+1 AP vs a non-MONSTER/VEHICLE unit');
  }
  if (targetOk && !targetMv && groupHas(state, actorId, 'impenetrable_defence') && (groupInRangeOfAnyObjective(state, actorId) || groupInRangeOfAnyObjective(state, targetId))) {
    m.sustained = Math.max(m.sustained, 1);
    src(m, 'Impenetrable Defence', 'other', 'sustained_hits', '[SUSTAINED HITS 1: non-MONSTER/VEHICLE] (objective range)');
  }
  if (isMelee && targetOk && !targetMv && groupHas(state, actorId, 'dread_foe')) {
    m.ap += 1;
    src(m, 'Dread Foe', 'other', 'ap', '+1 AP vs a non-MONSTER/VEHICLE unit');
  }
  if (targetOk && !targetMv && groupHas(state, actorId, 'stand_vigil') && (groupInRangeOfAnyObjective(state, actorId) || groupInRangeOfAnyObjective(state, targetId))) {
    m.lethal = true;
    src(m, 'Stand Vigil', 'other', 'lethal_hits', '[LETHAL HITS: non-MONSTER/VEHICLE] (objective range)');
  }
  if (isMelee && charged && groupHas(state, actorId, 'death_blow')) {
    m.ap += 1;
    src(m, 'Death Blow', 'other', 'ap', '+1 AP after a charge move');
  }
  if (targetOk && groupHasKeyword(state, targetId, 'INFANTRY') && groupHas(state, actorId, 'reap_a_terrible_tally')) {
    m.hit_reroll = rerollMax(m.hit_reroll, 'ones');
    m.wound_reroll = rerollMax(m.wound_reroll, 'ones');
    src(m, 'Reap a Terrible Tally', 'hit', 'reroll_ones', 'target is INFANTRY');
    src(m, 'Reap a Terrible Tally', 'wound', 'reroll_ones', 'target is INFANTRY');
  }
  if (ranged && ownTurn && phase === PH.SHOOTING && groupHas(state, actorId, 'strike_from_the_skies') && madeIngressThisTurn(state, actorId)) {
    m.hit_reroll = 'failed';
    src(m, 'Strike from the Skies', 'hit', 'reroll_failed', 'made an ingress move this turn');
  }
  const cg = captainGeneralSource(state, actorId);
  if (cg !== '') {
    m.hit_reroll = rerollMax(m.hit_reroll, 'ones');
    m.wound_reroll = rerollMax(m.wound_reroll, 'ones');
    src(m, 'Captain-General', 'hit', 'reroll_ones', `within 6" of ${unitName(state, cg)}`);
    src(m, 'Captain-General', 'wound', 'reroll_ones', `within 6" of ${unitName(state, cg)}`);
  }
  return m;
}

export function captainGeneralSource(state: Dict, actorId: string): string {
  if (actorId === '' || isMv(state, actorId) || !groupHasKeyword(state, actorId, KW_CUSTODES)) return '';
  const owner = gint(unit(state, actorId).owner, 0);
  for (const uid of Object.keys(units(state))) {
    const u = unit(state, uid);
    if (gint(u.owner, 0) !== owner || !has(u, 'captain_general', state) || !isOnBattlefieldPlaced(u)) continue;
    if (headId(state, uid) === headId(state, actorId)) return uid;
    if (unitDistanceInches(u, groupUnion(state, actorId)) <= CAPTAIN_GENERAL_RANGE_IN + 0.001) return uid;
  }
  return '';
}

export function madeIngressThisTurn(state: Dict, unitId: string): boolean {
  for (const gid of group(state, unitId)) {
    const u = unit(state, gid);
    if (gbool(dictOr(u.flags).arrived_from_reserves ?? false)) return true;
    if (gint(u.owner, 0) === activePlayer(state) && gint(u.arrived_from_reserves_turn ?? -1) === battleRound(state)) return true;
  }
  return false;
}

// --- defensive (:533-611) ------------------------------------------------------------------------------

export function defenceMods(state: Dict, target: Dict, isMelee: boolean): Dict {
  const d: Dict = { ap_worsen: 0, damage_minus: 0, invuln: 0, sources: [] };
  const tid = uidOf(target);
  if (tid === '' || Object.keys(target).length === 0) return d;
  if (groupHas(state, tid, 'living_fortress')) {
    d.ap_worsen = 1;
    d.sources.push('Living Fortress');
  }
  if (!isMelee && groupHas(state, tid, 'guardian_eternal')) {
    d.damage_minus = 1;
    d.sources.push('Guardian Eternal');
  }
  if (gstr(dictOr(target.flags)[F_MOMENT_SHACKLE] ?? '') === 'invuln') {
    d.invuln = 3;
    d.sources.push('Moment Shackle');
  }
  return d;
}

export const defenceModsNow = (state: Dict, target: Dict): Dict => defenceMods(state, target, currentPhase(state) === PH.FIGHT);

export function incomingWoundPenalty(state: Dict, target: Dict, strength: number, toughness: number): boolean {
  if (strength <= toughness) return false;
  const tid = uidOf(target);
  if (tid === '') return false;
  if (groupHas(state, tid, 'unyielding_ancient')) return true;
  for (const gid of group(state, tid)) {
    const u = unit(state, gid);
    if (has(u, 'praesidium_shield', state) && !shieldIsModelRule(u)) return true;
  }
  return false;
}

export function incomingWoundPenaltySource(state: Dict, target: Dict, strength: number, toughness: number): string {
  if (!incomingWoundPenalty(state, target, strength, toughness)) return '';
  return groupHas(state, uidOf(target), 'unyielding_ancient') ? 'Unyielding Ancient' : 'Praesidium Shield';
}

/** Praesidium Shield (Shield-Captain): attacks allocated to this model -1 D (min 1). {damage, note}. */
export function allocatedDamage(env: HookEnv, damage: number, target: Dict, model: Dict, unitMinus = 0): Dict {
  const state = env.state;
  const out: Dict = { damage, note: '' };
  if (damage <= 1 || !isDict(model) || Object.keys(model).length === 0 || unitMinus > 0) return out;
  const srcId = gstr(Object.prototype.hasOwnProperty.call(model, 'cus11e_src_unit_id') ? model.cus11e_src_unit_id : uidOf(target));
  let s = unit(state, srcId);
  if (Object.keys(s).length === 0) s = target;
  if (!has(s, 'praesidium_shield', state) || !shieldIsModelRule(s)) return out;
  out.damage = Math.max(1, damage - 1);
  out.note = gdFormat('Praesidium Shield: -1 Damage (%d -> %d) — attack allocated to %s', [damage, gint(out.damage), unitName(state, srcId)]);
  env.ctx.logger.info(`CustodesAbilities: ${out.note}`);
  return out;
}

/** Attached-unit allocation copy of a CHARACTER model: tag its source unit; Moment Shackle 3+ InSv. In place. */
export function decorateAllocModel(cm: Dict, charUnit: Dict): void {
  cm.cus11e_src_unit_id = uidOf(charUnit);
  if (gstr(dictOr(charUnit.flags)[F_MOMENT_SHACKLE] ?? '') === 'invuln') {
    const cur = gint(cm.invuln ?? 0);
    if (cur === 0 || cur > 3) cm.invuln = 3;
  }
}

// --- movement / charge / Leadership (:619-750) ------------------------------------------------------------

export const ignoresLdModifiers = (state: Dict, unitId: string): boolean => groupHas(state, unitId, 'vexilla');

export function moveModifier(state: Dict, u: Dict): number {
  if (!isDict(u) || Object.keys(u).length === 0) return 0.0;
  return groupHas(state, uidOf(u), 'seekers_instincts') ? SEEKERS_MOVE_BONUS_IN : 0.0;
}

export function chargeRerollSource(state: Dict, u: Dict): string {
  if (!isDict(u) || Object.keys(u).length === 0) return '';
  const uid = uidOf(u);
  if (groupHas(state, uid, 'swift_onslaught')) return 'Swift Onslaught';
  if (groupHas(state, uid, 'seekers_instincts')) return "Seeker's Instincts";
  return '';
}

export const advanceRerollSource = chargeRerollSource;
export const advanceAllowsCharge = (u: Dict): boolean => gbool(dictOr(u.flags)[F_DROPSHIP] ?? false);
export const blocksCharge = (u: Dict): boolean => gbool(dictOr(u.flags)[F_NO_CHARGE] ?? false);

export function detectionRangeBonus(state: Dict, u: Dict): number {
  if (isDict(dictOr(u.flags)[F_DETECTED])) return DETECTED_BONUS_IN;
  const head = headId(state, uidOf(u));
  if (head !== uidOf(u) && isDict(dictOr(unit(state, head).flags)[F_DETECTED])) return DETECTED_BONUS_IN;
  return 0.0;
}

export function cornerTheQuarrySource(state: Dict, unitId: string, board?: Dict): string {
  const all = isDict(board) && Object.keys(board).length > 0 ? dictOr(board.units) : units(state);
  const u = dictOr(all[unitId]);
  if (Object.keys(u).length === 0 || isMv(state, unitId)) return '';
  const owner = gint(u.owner, 0);
  for (const oid of Object.keys(all)) {
    const o = dictOr(all[oid]);
    if (gint(o.owner, 0) === owner || !has(o, 'corner_the_quarry', state) || !isOnBattlefieldPlaced(o)) continue;
    if (groupEngagedWith(state, oid, unitId)) return oid;
  }
  return '';
}

export function cornerTheQuarryHazardModifier(state: Dict, unitId: string, board?: Dict): number {
  if (cornerTheQuarrySource(state, unitId, board) === '') return 0;
  const all = isDict(board) && Object.keys(board).length > 0 ? dictOr(board.units) : units(state);
  return gbool(dictOr(dictOr(all[unitId]).flags).battle_shocked ?? false) ? -1 : 0;
}

export function pendingForcedIngress(state: Dict, player: number): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(units(state))) {
    const u = unit(state, uid);
    const fl = dictOr(u.flags)[F_MUST_INGRESS];
    if (!isDict(fl) || gint(fl.player ?? 0) !== player) continue;
    if (gint(u.status ?? 0) === 7 && isAlive(u) && headId(state, uid) === uid) out.push(uid);
  }
  return out;
}

export function swiftRuinApplies(state: Dict, player: number, strat: Dict, targetUnitId: string): boolean {
  if (targetUnitId === '') return false;
  if (gstr(strat.name ?? '').toUpperCase() !== 'RAPID INGRESS') return false;
  const u = unit(state, targetUnitId);
  if (Object.keys(u).length === 0 || gint(u.owner, 0) !== player || !groupHas(state, targetUnitId, 'swift_ruin')) return false;
  return !armyUsedThisPhase(state, player, 'swift_ruin');
}

export function swiftRuinRecord(env: HookEnv, player: number): Change[] {
  // Common.log_info + _event_log (CustodesAbilities.gd:720-721)
  gameLog(env, player, 'Swift Ruin: this RAPID INGRESS is -1 CP and does not count against its once-per-phase limit', `CustodesAbilities: Swift Ruin — Rapid Ingress -1 CP, not counted against the once-per-phase limit (P${player})`);
  return [armyUseDiff(env.state, player, 'swift_ruin')];
}

/** Sweeping Advance: heads of units with the ability that were eligible to fight this phase. */
export function sweepingAdvanceCandidates(state: Dict, unitsThatFought: unknown[]): string[] {
  const fought = unitsThatFought.map((x) => gstr(x));
  const out: string[] = [];
  for (const uid of Object.keys(units(state))) {
    const u = unit(state, uid);
    if (!has(u, 'sweeping_advance', state) || !isOnBattlefieldPlaced(u)) continue;
    const head = headId(state, uid);
    if (out.includes(head)) continue;
    let eligible = fought.includes(head) || fought.includes(uid) || engaged(state, head);
    if (!eligible) for (const gid of group(state, head)) if (gbool(dictOr(unit(state, gid).flags)[F_FIGHT_ELIGIBLE] ?? false)) eligible = true;
    if (eligible) out.push(head);
  }
  return out;
}

export const isSupremeCommander = (u: Dict, board?: unknown): boolean => has(u, 'supreme_commander', board);

// --- expiry (:758-808) ----------------------------------------------------------------------------------------

const PHASE_SCOPED = [F_MOMENT_SHACKLE, F_DETECTED, F_MUST_INGRESS];
const END_OF_TURN = [F_NO_CHARGE, F_DROPSHIP];

/**
 * The units onPhaseTransitionInPlace can write (a superset; perf: the hook's
 * copy + diff is limited to them, common.inPlaceDiffsOn): every unit with a
 * Custodes ability flag (cus11e_*: the expiries, Infernus Firebombs, the
 * fight-eligible stamp) and, for each Sweeping Advance holder, its group head
 * (the stamp's target) and attached group. Exactness: custodes-transition-touchable.test.ts.
 */
export function transitionTouchable(state: Dict): Set<string> {
  const out = new Set<string>();
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    const flags = u.flags;
    if (isDict(flags)) {
      for (const k of Object.keys(flags)) {
        if (k.startsWith('cus11e')) {
          out.add(uid);
          break;
        }
      }
    }
    if (has(u, 'sweeping_advance', state)) {
      out.add(uid);
      out.add(headId(state, uid));
      for (const gid of attachedGroupIds(state, uid)) out.add(gid);
    }
  }
  return out;
}

/**
 * The units onPhaseTransitionInPlace writes in the transition oldPhase -> newPhase (exact; perf: the copy
 * + diff of each transition is limited to them): the holders of a phase-scoped flag; leaving FIGHT, the
 * holders of the fight-eligible stamp; entering COMMAND, the holders of an end-of-turn flag or of
 * Infernus Firebombs; entering FIGHT, the group head of each Sweeping Advance holder (the stamp's
 * target). Exactness: custodes-transition-touchable.test.ts (full-copy diffs on every Godot test board,
 * every transition, flags planted).
 */
export function transitionTouchSet(state: Dict, oldPhase: number, newPhase: number): Set<string> {
  const out = new Set<string>();
  const all = units(state);
  const flagKeys = [...PHASE_SCOPED, ...(oldPhase === PH.FIGHT ? [F_FIGHT_ELIGIBLE] : []), ...(newPhase === PH.COMMAND ? [...END_OF_TURN, F_FIREBOMBED] : [])];
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    const flags = u.flags;
    if (isDict(flags)) {
      for (const k of flagKeys) {
        if (Object.prototype.hasOwnProperty.call(flags, k)) {
          out.add(uid);
          break;
        }
      }
    }
    if (newPhase === PH.FIGHT && has(u, 'sweeping_advance', state)) out.add(headId(state, uid));
  }
  return out;
}

/** In place on `work` (state with a private copy of units): flag expiry + Sweeping Advance eligibility at Fight entry. */
export function onPhaseTransitionInPlace(env: HookEnv | null, work: Dict, oldPhase: number, newPhase: number): void {
  const all = units(work);
  const active = activePlayer(work);
  const cleared: string[] = [];
  for (const uid of Object.keys(all)) {
    const flags = dictOr(dictOr(all[uid]).flags);
    if (Object.keys(flags).length === 0) continue;
    for (const fl of PHASE_SCOPED) {
      if (Object.prototype.hasOwnProperty.call(flags, fl)) {
        delete flags[fl];
        cleared.push(`${uid}.${fl}`);
      }
    }
    if (oldPhase === PH.FIGHT) delete flags[F_FIGHT_ELIGIBLE];
    if (newPhase === PH.COMMAND) {
      for (const fl of END_OF_TURN) {
        if (Object.prototype.hasOwnProperty.call(flags, fl)) {
          delete flags[fl];
          cleared.push(`${uid}.${fl}`);
        }
      }
      const fb = flags[F_FIREBOMBED];
      if (isDict(fb)) {
        if (gint(fb.player ?? 0) === active) fb.armed = true;
        else if (gbool(fb.armed ?? false)) {
          delete flags[F_FIREBOMBED];
          cleared.push(`${uid}.${F_FIREBOMBED}`);
        }
      }
    }
  }
  if (newPhase === PH.FIGHT) {
    for (const uid of Object.keys(all)) {
      const u = dictOr(all[uid]);
      if (!has(u, 'sweeping_advance', work) || !isOnBattlefieldPlaced(u)) continue;
      const head = headId(work, uid);
      let eligible = engaged(work, head);
      for (const gid of group(work, head)) if (gbool(dictOr(unit(work, gid).flags).charged_this_turn ?? false)) eligible = true;
      if (eligible) {
        const hu = all[head];
        if (isDict(hu)) {
          if (!isDict(hu.flags)) hu.flags = {};
          hu.flags[F_FIGHT_ELIGIBLE] = true;
        }
      }
    }
  }
  if (cleared.length > 0 && env !== null) logInfo(env, `CustodesAbilities: phase ${oldPhase} -> ${newPhase} expired [${cleared.map((c) => `"${c}"`).join(', ')}]`);
}

// --- activated abilities (:821-1298) ------------------------------------------------------------------------------

export const WINDOW_ABILITIES: { readonly [w: string]: readonly string[] } = Object.freeze({
  phase_start: ['sword_of_the_throne', 'moment_shackle', 'neutronium_cascade_mine'],
  enemy_has_shot: ['vengeful_surge', 'repulsor_suspensor_technology'],
  unit_has_shot: ['sanctified_flames', 'mobile_hunter'],
  unit_selected_to_shoot: ['purity_of_execution'],
  movement_phase_start: ['archeotech_teleport_shunter'],
  fight_phase_end: ['take_wing', 'infernus_firebombs'],
});

export const EFFECT_TEXT: { readonly [slug: string]: string } = Object.freeze({
  sword_of_the_throne: "Select one enemy unit to be this model's mark: this model's attacks that target its mark have +1 to wound rolls.",
  moment_shackle: "Once per battle, per army: until the end of the phase, this model's Watcher's Axe has +3 A, or this model has a 3+ invulnerable save.",
  neutronium_cascade_mine: 'Once per battle: select one enemy unit within 3" and roll one D6 — on a 2+ it suffers D3 mortal wounds (2D3 if it is a VEHICLE/MONSTER).',
  vengeful_surge: 'Once per battle: a model in this unit lost a wound to those attacks — this unit can make a surge move of up to D6+2".',
  repulsor_suspensor_technology: 'Once per phase: this unit lost a wound to those attacks — it can make a normal move of up to D6".',
  sanctified_flames: 'Select one enemy unit hit by those attacks: it makes a battle-shock roll (-1 if it is a PSYKER unit).',
  mobile_hunter: 'This unit can make a normal move of up to D6"; it is not eligible to declare a charge until the end of the turn.',
  purity_of_execution: 'Select one visible enemy unit within 18": it is detected (+3" detection range) until the end of the phase.',
  archeotech_teleport_shunter: 'Once per battle: place this unit in strategic reserves — it must make an ingress move this phase.',
  take_wing: 'This unit is unengaged: place it in strategic reserves.',
  infernus_firebombs: 'Select one visible enemy unit (excluding Lone Operative and AIRCRAFT) within 24": ranged attacks that target it have [IGNORES COVER] until the end of your next turn; roll one D6 per model — each 6 is 1 mortal wound (max 6).',
});

export const REOFFER_WINDOWS = ['phase_start', 'fight_phase_end', 'movement_phase_start'];
export const REOFFER_IF_ABILITY_LEFT = ['enemy_has_shot', 'unit_has_shot', 'unit_selected_to_shoot'];

export const handlesId = (sid: string): boolean => gstr(sid).startsWith(SID_PREFIX);
export const slugOf = (sid: string): string => gstr(sid).slice(SID_PREFIX.length);
export const sidOf = (slug: string): string => SID_PREFIX + slug;

/** Offers for `player` in `windowId` (StratagemManager.get_all_window_offers). Godot's static offers_suppressed (:865) = ctx.settings.offersSuppressed. */
export function windowOffers(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  const offers: Dict[] = [];
  if (env.ctx.settings.offersSuppressed) return offers;
  for (const slug of WINDOW_ABILITIES[windowId] ?? []) {
    const targets = targetsFor(env, slug, player, windowId, ctx);
    if (targets.length === 0) continue;
    offers.push({
      stratagem_id: sidOf(slug),
      name: display(slug),
      cp_cost: 0,
      cost_text: 'Ability',
      effect_text: EFFECT_TEXT[slug] ?? '',
      type: 'Datasheet ability',
      is_ability: true,
      targets,
    });
  }
  if (offers.length > 0) logInfo(env, `CustodesAbilities: window ${windowId} P${player} — ability offers [${offers.map((o) => `"${o.name}"`).join(', ')}]`);
  return offers;
}

const PHASE_NAMES: { readonly [p: number]: string } = { 6: 'command', 7: 'movement', 8: 'shooting', 9: 'charge', 10: 'fight' };

/** "Start of any phase" window entries (BasePhase.enter_phase). Not in networked games. */
export function phaseStartEntries(env: HookEnv, phase: number): Dict[] {
  const out: Dict[] = [];
  if (!([PH.COMMAND, PH.MOVEMENT, PH.SHOOTING, PH.CHARGE, PH.FIGHT] as number[]).includes(phase)) return out;
  // GODOT DEFECT Z3-4: CustodesAbilities.phase_start_entries (:897-899) offers no "start of any phase" ability online
  // (Sword of the Throne, …) — "a window opened outside an action result cannot be mirrored"; hot seat / vs AI offer
  // them. Fixed: the entries are opened by the phase's entry inside the dispatching action (its Tx), so the room's
  // result carries the window to the other seat like any other write.
  if (env.ctx.seats.networked && godotDefect(env.ctx, 'Z3-4')) return out;
  const active = activePlayer(env.state);
  const ctx: Dict = { phase: PHASE_NAMES[phase] };
  for (const p of [active, active === 1 ? 2 : 1]) {
    const c: Dict = { ...ctx, window_id: 'phase_start' };
    if (windowOffers(env, p, 'phase_start', c).length > 0) out.push({ player: p, window_id: 'phase_start', ctx: { ...ctx } });
  }
  return out;
}

function holders(state: Dict, player: number, slug: string, onBoard = true): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(units(state))) {
    const u = unit(state, uid);
    if (gint(u.owner, 0) !== player || !has(u, slug, state) || !isAlive(u)) continue;
    if (onBoard && !isOnBattlefieldPlaced(u)) continue;
    out.push(uid);
  }
  return out;
}

export function needsMark(state: Dict, holderId: string): boolean {
  const flags = dictOr(unit(state, holderId).flags);
  const mark = gstr(flags[F_MARK] ?? '');
  if (mark !== '') return !isAlive(unit(state, mark));
  return battleRound(state) === 1 && !gbool(flags[F_MARK_DONE] ?? false);
}

function targetsFor(env: HookEnv, slug: string, player: number, windowId: string, ctx: Dict): Dict[] {
  const state = env.state;
  const out: Dict[] = [];
  const phase = currentPhase(state);
  const ownTurn = activePlayer(state) === player;
  const entry = (uid: string, extra: Dict = {}): Dict => targetEntry(state, uid, extra);
  switch (slug) {
    case 'sword_of_the_throne': {
      if (windowId !== 'phase_start') return out;
      for (const hid of holders(state, player, slug, false)) {
        if (!needsMark(state, hid)) continue;
        let enemies: string[] = [];
        for (const uid of Object.keys(units(state))) {
          const eu = unit(state, uid);
          const o = gint(eu.owner, 0);
          if (o === player || o === 0 || !isAlive(eu)) continue;
          if (headId(state, uid) !== uid) continue;
          enemies.push(uid);
        }
        if (enemies.length === 0) continue;
        if (isOnBattlefieldPlaced(unit(state, hid))) enemies = sortedByDistance(state, hid, enemies);
        out.push(entry(hid, { label: unitName(state, hid), secondary: unitOptions(state, enemies, `Sword of the Throne: select one enemy unit to be ${unitName(state, hid)}'s mark`) }));
      }
      break;
    }
    case 'moment_shackle': {
      if (windowId !== 'phase_start' || momentShackleSpent(state, player)) return out;
      if (!(phase === PH.FIGHT || (phase === PH.SHOOTING && !ownTurn) || (phase === PH.CHARGE && ownTurn))) return out;
      for (const hid of holders(state, player, slug)) {
        out.push(entry(hid, {
          label: unitName(state, hid), require_variant: true, ai_variant: ownTurn ? 'attacks' : 'invuln',
          variants: [
            { id: 'attacks', label: "Watcher's Axe +3 A", cp_cost: 0 },
            { id: 'invuln', label: '3+ invulnerable save', cp_cost: 0 },
          ],
        }));
      }
      break;
    }
    case 'neutronium_cascade_mine': {
      if (windowId !== 'phase_start') return out;
      for (const hid of holders(state, player, slug)) {
        if (usedInBattle(state, hid, slug)) continue;
        const near = enemyHeads(state, player).filter((eid) => dist(state, hid, eid) <= NCM_RANGE_IN + 0.001);
        if (near.length === 0) continue;
        out.push(entry(hid, { secondary: unitOptions(state, sortedByDistance(state, hid, near), `Neutronium Cascade Mine: select one enemy unit within 3" of ${groupLabel(state, hid)}`) }));
      }
      break;
    }
    case 'vengeful_surge':
    case 'repulsor_suspensor_technology': {
      if (windowId !== 'enemy_has_shot' || ownTurn || phase !== PH.SHOOTING) return out;
      const wounded = arrOr(ctx.wounded_unit_ids).map((x) => gstr(x));
      for (const hid of holders(state, player, slug)) {
        const whose = slug === 'vengeful_surge' ? group(state, hid) : [hid];
        const hitMe = whose.some((gid) => wounded.includes(gid));
        if (!hitMe || engaged(state, hid)) continue;
        if (slug === 'vengeful_surge') {
          if (usedInBattle(state, hid, slug) || gbool(dictOr(unit(state, headId(state, hid)).flags).battle_shocked ?? false)) continue;
        } else if (usedThisPhase(state, hid, slug)) continue;
        out.push(entry(headId(state, hid), { holder: hid }));
      }
      break;
    }
    case 'sanctified_flames': {
      if (windowId !== 'unit_has_shot' || !ownTurn || phase !== PH.SHOOTING) return out;
      const shooter = gstr(ctx.unit_id ?? '');
      const hid = shooter !== '' ? groupHolder(state, shooter, slug) : '';
      if (hid === '' || gint(unit(state, hid).owner, 0) !== player || usedThisPhase(state, hid, slug)) return out;
      const hit: string[] = [];
      for (const tid of arrOr(ctx.hit_unit_ids)) {
        const h = headId(state, gstr(tid));
        const hu = unit(state, h);
        if (gint(hu.owner, 0) === player || !isOnBattlefieldPlaced(hu) || hit.includes(h)) continue;
        hit.push(h);
      }
      if (hit.length === 0) return out;
      stableSort(hit, (a, b) => bestLd(state, a) > bestLd(state, b));
      out.push(entry(headId(state, shooter), { holder: hid, secondary: unitOptions(state, hit, `Sanctified Flames: select one enemy unit hit by ${groupLabel(state, shooter)}'s attacks — it makes a battle-shock roll`) }));
      break;
    }
    case 'mobile_hunter': {
      if (windowId !== 'unit_has_shot' || !ownTurn || phase !== PH.SHOOTING) return out;
      const shooter = gstr(ctx.unit_id ?? '');
      const hid = shooter !== '' ? groupHolder(state, shooter, slug) : '';
      if (hid === '' || gint(unit(state, hid).owner, 0) !== player || engaged(state, hid) || !isOnBattlefieldPlaced(unit(state, hid))) return out;
      out.push(entry(headId(state, shooter), { holder: hid }));
      break;
    }
    case 'purity_of_execution': {
      if (windowId !== 'unit_selected_to_shoot' || !ownTurn || phase !== PH.SHOOTING) return out;
      const shooter = gstr(ctx.unit_id ?? '');
      const hid = shooter !== '' ? groupHolder(state, shooter, slug) : '';
      if (hid === '' || gint(unit(state, hid).owner, 0) !== player || usedThisPhase(state, hid, slug)) return out;
      const cands = enemyHeads(state, player).filter((eid) => dist(state, hid, eid) <= PURITY_RANGE_IN + 0.001 && visible(env, state, hid, eid));
      if (cands.length === 0) return out;
      out.push(entry(headId(state, shooter), { holder: hid, secondary: unitOptions(state, sortedByDistance(state, hid, cands), 'Purity of Execution: select one visible enemy unit within 18" — it is detected (+3" detection range)') }));
      break;
    }
    case 'archeotech_teleport_shunter': {
      if (windowId !== 'movement_phase_start' || !ownTurn || phase !== PH.MOVEMENT || battleRound(state) < 2) return out;
      for (const hid of holders(state, player, slug)) {
        const head = headId(state, hid);
        if (usedInBattle(state, hid, slug) || engaged(state, head)) continue;
        let moved = false;
        for (const gid of group(state, head)) {
          const gf = dictOr(unit(state, gid).flags);
          if (gbool(gf.moved ?? false) || gbool(gf.movement_active ?? false)) moved = true;
        }
        if (moved) continue;
        out.push(entry(head, { holder: hid }));
      }
      break;
    }
    case 'take_wing': {
      if (windowId !== 'fight_phase_end' || ownTurn || phase !== PH.FIGHT) return out;
      for (const hid of holders(state, player, slug)) {
        if (engaged(state, hid)) continue;
        out.push(entry(headId(state, hid), { holder: hid }));
      }
      break;
    }
    case 'infernus_firebombs': {
      if (windowId !== 'fight_phase_end' || ownTurn || phase !== PH.FIGHT) return out;
      for (const hid of holders(state, player, slug)) {
        if (usedThisPhase(state, hid, slug)) continue;
        const cands: string[] = [];
        for (const eid of enemyHeads(state, player)) {
          if (loneOperative(env, state, eid) || groupHasKeyword(state, eid, 'AIRCRAFT')) continue;
          if (dist(state, hid, eid) <= FIREBOMBS_RANGE_IN + 0.001 && visible(env, state, hid, eid)) cands.push(eid);
        }
        if (cands.length === 0) continue;
        stableSort(cands, (a, b) => aliveModels(state, a) > aliveModels(state, b));
        out.push(entry(hid, { secondary: unitOptions(state, cands, 'Infernus Firebombs: select one visible enemy unit (excluding Lone Operative and AIRCRAFT) within 24"') }));
      }
      break;
    }
  }
  return out;
}

/** 01.06: the best (lowest) Ld in the Attached unit. */
function bestLd(state: Dict, unitId: string): number {
  let best = 99;
  for (const gid of group(state, unitId)) {
    const u = unit(state, gid);
    if (isAlive(u)) best = Math.min(best, gint(dictOr(dictOr(u.meta).stats).leadership ?? 7));
  }
  return best < 99 ? best : 7;
}

/**
 * USE_WINDOW_STRATAGEM on an ability (StratagemManager.use_stratagem routes
 * "cus11e_ab_*" here). {success, diffs, stratagem_name, cp_cost, followup?, error?}.
 * Another codex's id: undefined (the `use` hook name is shared).
 */
export function use(env: HookEnv, player: number, sid: string, targetUnitId: string, context: Dict): Dict | undefined {
  if (!handlesId(sid)) return undefined;
  const state = env.state;
  const slug = slugOf(sid);
  const windowId = gstr(context.window_id ?? '');
  let entry: Dict = {};
  for (const t of targetsFor(env, slug, player, windowId, context)) if (gstr(t.unit_id ?? '') === targetUnitId) entry = t;
  if (Object.keys(entry).length === 0) return { success: false, error: `${display(slug)} cannot be used on ${unitName(state, targetUnitId)} now`, diffs: [] };
  const secondary = gstr(context.secondary_id ?? '');
  if (Object.prototype.hasOwnProperty.call(entry, 'secondary')) {
    if (!arrOr(dictOr(entry.secondary).options).some((o) => gstr(dictOr(o).id ?? '') === secondary)) return { success: false, error: `${display(slug)} needs a valid target unit`, diffs: [] };
  }
  const variant = gstr(context.variant_id ?? '');
  if (gbool(entry.require_variant ?? false)) {
    if (!arrOr(entry.variants).some((v) => gstr(dictOr(v).id ?? '') === variant)) return { success: false, error: `${display(slug)} needs one of its options`, diffs: [] };
  }
  const holder = gstr(entry.holder ?? targetUnitId);
  let res: Dict = {};
  const { diffs } = withScratch(state, (s) => {
    res = applyAbility(env, s, slug, player, targetUnitId, holder, secondary, variant);
    s.apply(arrOr(res.diffs) as Change[]);
  });
  const logText = gstr(res.log ?? '');
  if (logText !== '') gameLog(env, player, logText, `CustodesAbilities: ${logText}`); // log_info + _event_log (CustodesAbilities.gd:1141-1143)
  const out: Dict = { success: true, diffs, stratagem_name: display(slug), cp_cost: 0 };
  let followup = dictOr(res.followup);
  if (Object.keys(followup).length === 0 && (REOFFER_WINDOWS.includes(windowId) || REOFFER_IF_ABILITY_LEFT.includes(windowId))) {
    const wctx: Dict = structuredClone(context);
    for (const k of ['secondary_id', 'variant_id', 'variant_label']) delete wctx[k];
    // Godot re-reads GameState after applying: the offers left are computed on the post-use state.
    const after = withScratch(state, (s) => {
      s.apply(diffs);
      const e2: HookEnv = { ctx: env.ctx, state: s.state };
      let left: Dict[] = windowOffers(e2, player, windowId, wctx);
      if (REOFFER_WINDOWS.includes(windowId) && left.length === 0) left = allWindowOffers(e2, player, windowId, wctx);
      return left;
    }).result;
    if (after.length > 0) followup = { type: 'ork11e_reoffer', player, window_id: windowId, ctx: wctx };
  }
  if (Object.keys(followup).length > 0) out.followup = followup;
  return out;
}

/** StratagemManager.get_all_window_offers. */
function allWindowOffers(env: HookEnv, player: number, windowId: string, wctx: Dict): Dict[] {
  return getAllWindowOffers(env.ctx, env.state, player, windowId, wctx) as Dict[];
}

/** 01.07 battle-shock roll: 2D6 + mod vs the best Ld; failure = battle-shocked. */
export function battleShockRoll(env: HookEnv, state: Dict, unitId: string, mod: number, source: string): Dict {
  const head = headId(state, unitId);
  const ld = bestLd(state, head);
  const dice = env.ctx.seeds.make().rollD6(2);
  const total = dice[0] + dice[1] + mod;
  const passed = total >= ld;
  const diffs: Change[] = [];
  if (!passed) for (const gid of group(state, head)) diffs.push({ op: 'set', path: `units.${gid}.flags.battle_shocked`, value: true } as Change);
  const modTxt = mod !== 0 ? gdFormat(' %+d', [mod]) : '';
  const text = gdFormat('%s: %s makes a battle-shock roll — 2D6 %d + %d%s = %d vs Ld %d+ — %s', [source, groupLabel(state, head), dice[0], dice[1], modTxt, total, ld, passed ? 'passed' : 'FAILED: battle-shocked']);
  return { diffs, passed, dice, total, ld, text };
}

/** CustodesCommon.roll_dice(n, sides): ONE make_rng() per call (its dice all from that generator). */
function roll(env: HookEnv, n: number, sides = 6): number[] {
  const rng = env.ctx.seeds.make();
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const d6 = rng.rollD6(1)[0];
    out.push(sides === 6 ? d6 : Math.trunc(Math.ceil((d6 * sides) / 6.0)));
  }
  return out;
}

/** Godot str(Array) of ints. */
const gdArr = (a: readonly number[]): string => `[${a.join(', ')}]`;

function applyAbility(env: HookEnv, s: Scratch, slug: string, player: number, uid: string, holder: string, secondary: string, variant: string): Dict {
  const state = s.state;
  const name = groupLabel(state, uid);
  switch (slug) {
    case 'sword_of_the_throne': {
      const diffs = [...setFlagDiffs([holder], F_MARK, secondary), ...setFlagDiffs([holder], F_MARK_DONE, true)];
      return { diffs, log: `Sword of the Throne: ${groupLabel(state, secondary)} is ${unitName(state, holder)}'s mark (+1 to wound for its attacks against it)` };
    }
    case 'moment_shackle': {
      const diffs = [...setFlagDiffs([holder], F_MOMENT_SHACKLE, variant), ...setFlagDiffs([holder], F_MOMENT_SHACKLE_USED, true)];
      const what = variant === 'attacks' ? "the Watcher's Axe has +3 A" : `${unitName(state, holder)} has a 3+ invulnerable save`;
      return { diffs, log: `Moment Shackle (once per battle): until the end of the phase, ${what}` };
    }
    case 'neutronium_cascade_mine': {
      markOncePerBattleUsed(state, s.tx, holder, display(slug));
      const r = roll(env, 1)[0];
      if (r < 2) return { diffs: [], log: `Neutronium Cascade Mine: ${name} rolls ${r} — no effect on ${groupLabel(state, secondary)}` };
      const mv = isMv(state, secondary);
      const dice = roll(env, mv ? 2 : 1, 3);
      const mw = dice.reduce((a, b) => a + b, 0);
      const res = mortalWoundsToUnit(env, state, secondary, mw, () => env.ctx.seeds.make());
      return { diffs: res.diffs, log: `Neutronium Cascade Mine: ${name} rolls ${r} — ${groupLabel(state, secondary)} suffers ${mv ? `2D3 ${gdArr(dice)}` : `D3 ${gdArr(dice)}`} = ${mw} mortal wound(s) (${res.casualties} model(s) destroyed)` };
    }
    case 'vengeful_surge':
      markOncePerBattleUsed(state, s.tx, holder, display(slug));
      return { diffs: [], followup: { type: 'surge_move', unit_id: headId(state, uid), source: 'Vengeful Surge', roll_bonus: 2 }, log: `Vengeful Surge (once per battle): ${name} makes a surge move of up to D6+2"` };
    case 'repulsor_suspensor_technology': {
      const r = roll(env, 1)[0];
      return { diffs: [phaseUseDiff(state, holder, slug)], followup: { type: 'reactive_normal_move', unit_id: headId(state, uid), max_inches: r, source: 'Repulsor Suspensor Technology' }, log: `Repulsor Suspensor Technology: ${name} rolls D6 = ${r} — normal move of up to ${r}"` };
    }
    case 'sanctified_flames': {
      const mod = groupHasKeyword(state, secondary, 'PSYKER') ? -1 : 0;
      const bs = battleShockRoll(env, state, secondary, mod, 'Sanctified Flames');
      return { diffs: [...(bs.diffs as Change[]), phaseUseDiff(state, holder, slug)], log: gstr(bs.text) };
    }
    case 'mobile_hunter': {
      const r = roll(env, 1)[0];
      return { diffs: setFlagDiffs(group(state, uid), F_NO_CHARGE, true), followup: { type: 'reactive_normal_move', unit_id: headId(state, uid), max_inches: r, source: 'Mobile Hunter' }, log: `Mobile Hunter: ${name} rolls D6 = ${r} — normal move of up to ${r}"; not eligible to declare a charge this turn` };
    }
    case 'purity_of_execution': {
      const diffs = [...setFlagDiffs(group(state, secondary), F_DETECTED, { player }), phaseUseDiff(state, holder, slug)];
      return { diffs, log: `Purity of Execution: ${groupLabel(state, secondary)} is detected (+3" detection range) until the end of the phase` };
    }
    case 'archeotech_teleport_shunter': {
      markOncePerBattleUsed(state, s.tx, holder, display(slug));
      const diffs = [...reservesDiffs(state, uid), ...setFlagDiffs(group(state, uid), F_MUST_INGRESS, { player, round: battleRound(state) })];
      return { diffs, log: `Archeotech Teleport-shunter (once per battle): ${name} is placed in strategic reserves and must make an ingress move this phase` };
    }
    case 'take_wing':
      return { diffs: reservesDiffs(state, uid), log: `Take Wing: ${name} is placed in strategic reserves` };
    case 'infernus_firebombs': {
      const diffs: Change[] = [...setFlagDiffs(group(state, secondary), F_FIREBOMBED, { player, armed: false }), phaseUseDiff(state, holder, slug)];
      const n = aliveModels(state, secondary);
      const rolls = roll(env, n);
      let mw = rolls.filter((r) => r === 6).length;
      mw = Math.min(mw, FIREBOMBS_MW_CAP);
      const res = mortalWoundsToUnit(env, state, secondary, mw, () => env.ctx.seeds.make());
      diffs.push(...res.diffs);
      return { diffs, log: `Infernus Firebombs: ${groupLabel(state, secondary)} — ranged attacks that target it have [IGNORES COVER] until the end of your next turn; ${n} D6 ${gdArr(rolls)}: ${mw} mortal wound(s) (${res.casualties} model(s) destroyed)` };
    }
  }
  return { diffs: [] };
}

/** Disembark hook (Assault Dropship): a tactical disembark from an Orion. */
export function onDisembark(env: HookEnv, unitId: string, transportId: string, mode: string): Change[] {
  const state = env.state;
  if (mode !== 'tactical' || transportId === '') return [];
  if (!hasId(state, transportId, 'assault_dropship') || !groupHasKeyword(state, unitId, KW_CUSTODES)) return [];
  logInfo(env, `CustodesAbilities: Assault Dropship — ${unitId} tactical-disembarked from ${transportId}: its advance move does not prevent a charge`);
  return setFlagDiffs(group(state, unitId), F_DROPSHIP, true);
}

// --- AI (:1316-1332) --------------------------------------------------------------------------------------

export function aiScore(state: Dict, _player: number, sid: string, targetUnitId: string): number {
  switch (slugOf(sid)) {
    case 'sword_of_the_throne':
    case 'neutronium_cascade_mine':
    case 'infernus_firebombs':
    case 'sanctified_flames':
      return 3.0;
    case 'moment_shackle':
      if (currentPhase(state) === PH.FIGHT) return nearestEnemyInches(state, groupUnion(state, targetUnitId)) <= 6.0 ? 2.5 : 0.0;
      return 0.0;
    case 'vengeful_surge':
      return 2.0;
  }
  return 0.0;
}
