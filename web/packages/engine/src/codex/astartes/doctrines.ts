// Codex: Space Marines (11e) ARMY RULES (checklist 3.5): the rules half of
// SWArmyRules11e.gd (:1-362 and :429-579; the Command panel UI at :363-428 is
// Phase 5). COMBAT DOCTRINES and TRANSHUMAN STRATEGIST apply to every Space
// Marine army (isSmArmy); CURSE OF THE WULFEN, Bestial Forms and SONS OF RUSS
// keep gating on isSwArmy.
//
// State (documented in SWCommon, astartes/common.ts):
//   factions[p].sw11e_doctrine               the army doctrine ("" = none)
//   factions[p].sw11e_doctrines_used         {doctrine: times selected}
//   factions[p].sw11e_doctrine_decided_round battle round p decided this Command phase
//   factions[p].sw11e_doctrine_history       [{round, doctrine}]
//   units.<id>.flags.sw11e_doctrine / sw11e_doctrine_expires_player / sw11e_doctrine_extra
//   units.<warlord>.flags.sw11e_transhuman_round
//
// The doctrine limit reads SMDetachmentsB (Assault / Devastator / Tactical
// Mastery) through the codex-internal hooks doctrine_extra_selections /
// doctrine_extra_source (the doctrineExtraSource pair: port-inventory §3, C6),
// so this module never imports space_marines/.
//
// Godot applied on_command_phase_start's / on_battle_round_start's diffs itself
// (Common.apply_diffs); here they are returned (the hooks are concat) and the
// Command phase applies them.

import { gameLog } from '../../core/game-log.ts';
import type { Change } from '../../core/diff.ts';
import { playerDetachmentKeys } from '../../data/army/army-detachments.ts';
import type { HookEnv } from '../hooks.ts';
import { PH, activePlayer, attachedGroupIds, battleRound, currentPhase, gint, gstr, hasAbility, hasKeyword, isAlive, isBattleShocked, normName, playerCp, unit, unitDistanceInches, unitName, units } from '../common.ts';
import type { Dict } from '../common.ts';
import { DOCTRINES, DOCTRINE_LABELS, activeDoctrines, hasCombatDoctrines, isAttachedCharacter, isEngaged, isOnBattlefield, isSmArmy, isSwArmy, logInfo, nearestEnemyInches } from './common.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

export const ABILITY_DOCTRINES = 'Combat Doctrines';
export const ABILITY_TRANSHUMAN = 'Transhuman Strategist';
export const ABILITY_CURSE = 'Curse of the Wulfen';
export const GLADIUS = 'gladius task force';

export const FK_DOCTRINE = 'sw11e_doctrine';
export const FK_USED = 'sw11e_doctrines_used';
export const FK_DECIDED_ROUND = 'sw11e_doctrine_decided_round';
export const FK_HISTORY = 'sw11e_doctrine_history';
export const F_UNIT_DOCTRINE = 'sw11e_doctrine';
export const F_UNIT_DOCTRINE_EXPIRES = 'sw11e_doctrine_expires_player';
export const F_TRANSHUMAN_ROUND = 'sw11e_transhuman_round';

export const CURSE_CHARACTER_RANGE_IN = 6.0;
export const CURSE_WOLF_PRIEST_RANGE_IN = 12.0;

export const DOCTRINE_TEXT: { readonly [d: string]: string } = {
  assault: 'When this unit is selected to make an advance move, that advance move does not prevent this unit from being eligible to declare a charge.',
  devastator: "This unit's ranged attacks have [ASSAULT].",
  tactical: 'When this unit is selected to make a fall-back move, that fall-back move does not prevent this unit from being eligible to shoot and eligible to declare a charge.',
};
export const DOCTRINE_SHORT: { readonly [d: string]: string } = {
  assault: 'advance and still charge',
  devastator: 'ranged attacks have [ASSAULT]',
  tactical: 'fall back and still shoot and charge',
};

export const KW_APOTHECARY = 'APOTHECARY';
export const OTHER_CHAPTERS: readonly string[] = ['BLOOD ANGELS', 'DARK ANGELS', 'BLACK TEMPLARS', 'DEATHWATCH', 'ULTRAMARINES', 'IMPERIAL FISTS', 'WHITE SCARS', 'RAVEN GUARD', 'SALAMANDERS', 'IRON HANDS', 'CRIMSON FISTS'];

function log(env: HookEnv | null | undefined, msg: string): void {
  logInfo(env, `[SWArmyRules11e] ${msg}`);
}

function faction(state: Dict, player: number): Dict {
  return dictOr(dictOr(state?.factions)[String(player)]);
}

export function detachmentKeys(state: Dict, player: number): string[] {
  if (player <= 0) return [];
  return playerDetachmentKeys(player, dictOr(state?.factions));
}

export function hasCodexDiscipline(state: Dict, player: number): boolean {
  return detachmentKeys(state, player).includes(GLADIUS);
}

// --- COMBAT DOCTRINES: state ---------------------------------------------------

export function armyDoctrine(state: Dict, player: number): string {
  return gstr(faction(state, player)[FK_DOCTRINE] ?? '');
}

export function doctrinesUsed(state: Dict, player: number): Dict {
  return dictOr(faction(state, player)[FK_USED]);
}

export function timesUsed(state: Dict, player: number, doctrine: string): number {
  return gint(doctrinesUsed(state, player)[doctrine], 0);
}

/** SMDetachmentsB.doctrine_extra_selections through the doctrineExtraSource hook pair (0 with no SM module). */
function extraSelections(env: HookEnv, player: number, doctrine: string): number {
  return env.ctx.codex.sum('doctrine_extra_selections', env, player, doctrine);
}

/**
 * SWArmyRules11e.doctrine_limit: once each; + the Mastery detachments' extra
 * selection; Codex Discipline (Gladius) one doctrine one extra time.
 */
export function doctrineLimit(env: HookEnv, player: number, doctrine: string): number {
  const state = env.state;
  const base = 1 + extraSelections(env, player, doctrine);
  if (!hasCodexDiscipline(state, player)) return base;
  const used = doctrinesUsed(state, player);
  for (const d of Object.keys(used)) {
    if (d !== doctrine && gint(used[d], 0) >= 2 + extraSelections(env, player, d)) return base; // Codex Discipline went to another doctrine
  }
  return base + 1;
}

/** SMDetachmentsB.doctrine_extra_source ("" = none): the rule that gives the extra selection. */
export function doctrineExtraSource(env: HookEnv, player: number, doctrine: string): string {
  return gstr(env.ctx.codex.first('doctrine_extra_source', env, player, doctrine) ?? '');
}

export function doctrineAvailable(env: HookEnv, player: number, doctrine: string): boolean {
  return (DOCTRINES as readonly string[]).includes(doctrine) && timesUsed(env.state, player, doctrine) < doctrineLimit(env, player, doctrine);
}

export function decidedThisCommandPhase(state: Dict, player: number): boolean {
  return gint(faction(state, player)[FK_DECIDED_ROUND], 0) === battleRound(state);
}

/** SWArmyRules11e.selection_open: an SM army, in its own Command phase, not decided yet, a doctrine left. */
export function selectionOpen(env: HookEnv, player: number): boolean {
  const state = env.state;
  if (!isSmArmy(state, player)) return false;
  if (currentPhase(state) !== PH.COMMAND || activePlayer(state) !== player) return false;
  if (decidedThisCommandPhase(state, player)) return false;
  return availableDoctrines(env, player).length > 0;
}

export interface DoctrineOption {
  key: string;
  display: string;
  description: string;
  short: string;
  times_used: number;
  extra: boolean;
}

export function availableDoctrines(env: HookEnv, player: number): DoctrineOption[] {
  const out: DoctrineOption[] = [];
  for (const d of DOCTRINES) {
    if (!doctrineAvailable(env, player, d)) continue;
    const n = timesUsed(env.state, player, d);
    out.push({ key: d, display: DOCTRINE_LABELS[d], description: DOCTRINE_TEXT[d], short: DOCTRINE_SHORT[d], times_used: n, extra: n >= 1 });
  }
  return out;
}

/** Units with the ability that the army doctrine reaches (alive; on the battlefield or not). */
export function doctrineUnits(state: Dict, player: number): string[] {
  const out: string[] = [];
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) === player && isAlive(u) && hasCombatDoctrines(state, u)) out.push(uid);
  }
  return out;
}

/** SWArmyRules11e.group_doctrines: the doctrines active for the unit or any component of its Attached unit. */
export function groupDoctrines(state: Dict, u: Dict): string[] {
  const out: string[] = [];
  if (!isDict(u) || Object.keys(u).length === 0) return out;
  const uid = gstr(u.id ?? '');
  const comps: Dict[] = [u];
  if (uid !== '') {
    for (const gid of attachedGroupIds(state, uid)) {
      if (gid === uid) continue;
      const gu = unit(state, gid);
      if (Object.keys(gu).length > 0) comps.push(gu);
    }
  }
  for (const c of comps) for (const d of activeDoctrines(state, c)) if (!out.includes(d)) out.push(d);
  return out;
}

export function groupDoctrineActive(state: Dict, u: Dict, doctrine: string): boolean {
  return groupDoctrines(state, u).includes(doctrine);
}

// --- COMBAT DOCTRINES: effects ---------------------------------------------------

export const advanceAllowsCharge = (state: Dict, u: Dict): boolean => groupDoctrineActive(state, u, 'assault');
export const rangedAttacksHaveAssault = (state: Dict, u: Dict): boolean => groupDoctrineActive(state, u, 'devastator');
export const fallBackAllowsShoot = (state: Dict, u: Dict): boolean => groupDoctrineActive(state, u, 'tactical');
export const fallBackAllowsCharge = (state: Dict, u: Dict): boolean => groupDoctrineActive(state, u, 'tactical');

// --- COMBAT DOCTRINES: selection -------------------------------------------------

/** SWArmyRules11e.command_actions: the Command-phase doctrine actions. */
export function commandActions(env: HookEnv, player: number): Dict[] {
  const out: Dict[] = [];
  if (!selectionOpen(env, player)) return out;
  for (const d of availableDoctrines(env, player)) {
    out.push({ type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: d.key, player, sw11e: true, description: `Combat Doctrines: ${d.display} — ${d.short}${d.extra ? ' (Codex Discipline: second time)' : ''}` });
  }
  out.push({ type: 'SKIP_COMBAT_DOCTRINE', player, sw11e: true, description: 'Combat Doctrines: no doctrine this turn' });
  return out;
}

/** SWArmyRules11e.validate_action: errors for SELECT_COMBAT_DOCTRINE / SKIP_COMBAT_DOCTRINE. */
export function validateAction(env: HookEnv, player: number, action: Dict): string[] {
  const state = env.state;
  const errors: string[] = [];
  if (!isSmArmy(state, player)) {
    errors.push(`Player ${player} is not a Space Marines army (Codex: Space Marines 11e)`);
    return errors;
  }
  if (currentPhase(state) !== PH.COMMAND || activePlayer(state) !== player) {
    errors.push('Combat Doctrines: select a doctrine in your own Command phase');
    return errors;
  }
  if (decidedThisCommandPhase(state, player)) {
    errors.push(`Combat Doctrines: already decided this Command phase (${DOCTRINE_LABELS[armyDoctrine(state, player)] ?? 'none'})`);
    return errors;
  }
  if (gstr(action?.type ?? '') === 'SELECT_COMBAT_DOCTRINE') {
    const d = gstr(action?.doctrine_key ?? '').toLowerCase();
    if (!(DOCTRINES as readonly string[]).includes(d)) errors.push(`Unknown combat doctrine: ${d}`);
    else if (!doctrineAvailable(env, player, d)) errors.push(`${DOCTRINE_LABELS[d]} has already been selected this battle${!hasCodexDiscipline(state, player) ? '' : " (Codex Discipline's extra selection is spent)"}`);
  }
  return errors;
}

/** SWArmyRules11e.select_doctrine_diffs: {success, diffs, display, doctrine, message} (diffs not applied). */
export function selectDoctrineDiffs(env: HookEnv, player: number, doctrine: string): Dict {
  const state = env.state;
  const d = doctrine.toLowerCase();
  const errs = validateAction(env, player, { type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: d });
  if (errs.length > 0) return { success: false, error: errs.join('; '), diffs: [] };
  const used: Dict = { ...doctrinesUsed(state, player) };
  const extra = gint(used[d], 0) >= 1;
  used[d] = gint(used[d], 0) + 1;
  const histRaw = faction(state, player)[FK_HISTORY];
  const hist: unknown[] = Array.isArray(histRaw) ? [...histRaw] : [];
  hist.push({ round: battleRound(state), doctrine: d });
  const p = String(player);
  const diffs: Change[] = [
    { op: 'set', path: `factions.${p}.${FK_DOCTRINE}`, value: d },
    { op: 'set', path: `factions.${p}.${FK_USED}`, value: used },
    { op: 'set', path: `factions.${p}.${FK_DECIDED_ROUND}`, value: battleRound(state) },
    { op: 'set', path: `factions.${p}.${FK_HISTORY}`, value: hist },
  ] as Change[];
  const display = DOCTRINE_LABELS[d];
  const n = doctrineUnits(state, player).length;
  const msg = `Combat Doctrines: ${display} active for ${n} unit(s) until the start of your next Command phase — ${DOCTRINE_SHORT[d]}${extra ? ' (Codex Discipline: selected a second time)' : ''}`;
  log(env, `P${player} selects ${display} (round ${battleRound(state)}, used ${JSON.stringify(used)})`);
  return { success: true, diffs, display, doctrine: d, message: msg };
}

export function skipDoctrineDiffs(env: HookEnv, player: number): Dict {
  const errs = validateAction(env, player, { type: 'SKIP_COMBAT_DOCTRINE' });
  if (errs.length > 0) return { success: false, error: errs.join('; '), diffs: [] };
  log(env, `P${player} selects no combat doctrine this turn (round ${battleRound(env.state)})`);
  return { success: true, message: 'Combat Doctrines: no doctrine this turn', diffs: [{ op: 'set', path: `factions.${player}.${FK_DECIDED_ROUND}`, value: battleRound(env.state) }] };
}

/**
 * SWArmyRules11e.on_command_phase_start: the previous doctrine (army and the
 * per-unit ones that expire for `player`) ends. A re-entered Command phase
 * keeps this phase's choice. Returns the diffs (Godot applied them itself).
 */
export function onCommandPhaseStart(env: HookEnv, player: number): Change[] {
  const state = env.state;
  const diffs: Change[] = [];
  if (!isSmArmy(state, player)) return diffs;
  if (decidedThisCommandPhase(state, player)) {
    log(env, `P${player}'s Command phase re-entered — doctrine choice of this phase kept (${armyDoctrine(state, player)})`);
    return diffs;
  }
  if (armyDoctrine(state, player) !== '') diffs.push({ op: 'set', path: `factions.${player}.${FK_DOCTRINE}`, value: '' } as Change);
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    const flags = dictOr(u.flags);
    if (Object.hasOwn(flags, F_UNIT_DOCTRINE) && gint(flags[F_UNIT_DOCTRINE_EXPIRES] ?? player, player) === player && gint(u.owner, 0) === player) {
      diffs.push({ op: 'remove', path: `units.${uid}.flags.${F_UNIT_DOCTRINE}` } as Change);
      if (Object.hasOwn(flags, F_UNIT_DOCTRINE_EXPIRES)) diffs.push({ op: 'remove', path: `units.${uid}.flags.${F_UNIT_DOCTRINE_EXPIRES}` } as Change);
    }
  }
  if (diffs.length > 0) log(env, `start of P${player}'s Command phase — previous combat doctrine(s) expired (${diffs.length} op(s))`);
  return diffs;
}

/**
 * SWArmyRules11e.ai_command_action: SELECT / SKIP while the selection is open
 * ({} otherwise). TACTICAL when a doctrine unit is engaged, ASSAULT when one is
 * within 18" of the enemy, DEVASTATOR from round 2, else keep them unless fewer
 * turns are left than doctrines.
 */
export function aiCommandAction(env: HookEnv, player: number): Dict {
  const state = env.state;
  if (commandActions(env, player).length === 0) return {};
  const avail = availableDoctrines(env, player).map((d) => d.key);
  let engaged = false;
  let close = false;
  for (const uid of doctrineUnits(state, player)) {
    const u = unit(state, uid);
    if (!isOnBattlefield(u) || isAttachedCharacter(state, uid)) continue;
    if (isEngaged(state, uid)) engaged = true;
    else if (nearestEnemyInches(state, u) <= 18.0) close = true;
  }
  const rnd = battleRound(state);
  let pick = '';
  if (engaged && avail.includes('tactical')) pick = 'tactical';
  else if (close && avail.includes('assault')) pick = 'assault';
  else if (rnd >= 2 && avail.includes('devastator')) pick = 'devastator';
  else if (avail.length >= Math.max(1, 6 - rnd)) pick = avail[0];
  // Godot str(Array) of Strings: ["a", "b"]
  const availStr = `[${avail.map((a) => `"${a}"`).join(', ')}]`;
  if (pick === '') return { type: 'SKIP_COMBAT_DOCTRINE', _ai_description: `Combat Doctrines: saving the doctrines (round ${rnd}, ${availStr} left)` };
  return {
    type: 'SELECT_COMBAT_DOCTRINE',
    doctrine_key: pick,
    _ai_description: `Combat Doctrines: ${DOCTRINE_LABELS[pick]} (engaged=${engaged}, enemy within 18"=${close}, round ${rnd})`,
  };
}

/** SWArmyRules11e.show_command_ui (the panel itself is Phase 5). */
export function showCommandUi(state: Dict, player: number): boolean {
  return isSmArmy(state, player);
}

// --- TRANSHUMAN STRATEGIST -------------------------------------------------------

export function warlordId(state: Dict, player: number): string {
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) === player && Boolean(dictOr(u.meta).is_warlord ?? false)) return uid;
  }
  return '';
}

/**
 * SWArmyRules11e.on_battle_round_start: +1CP if the WARLORD has Transhuman
 * Strategist, once per battle round. Returns the diffs (Godot applied them).
 */
export function onBattleRoundStart(env: HookEnv, round: number): Change[] {
  const state = env.state;
  const diffs: Change[] = [];
  for (const p of [1, 2]) {
    if (!isSmArmy(state, p)) continue;
    const wid = warlordId(state, p);
    if (wid === '') continue;
    const w = unit(state, wid);
    if (!isAlive(w) || !hasAbility(w, ABILITY_TRANSHUMAN)) continue;
    if (gint(dictOr(w.flags)[F_TRANSHUMAN_ROUND] ?? -1, -1) === round) {
      log(env, `Transhuman Strategist: P${p} already resolved for battle round ${round}`);
      continue;
    }
    const cpBefore = playerCp(state, p);
    diffs.push({ op: 'set', path: `players.${p}.cp`, value: cpBefore + 1 } as Change, { op: 'set', path: `units.${wid}.flags.${F_TRANSHUMAN_ROUND}`, value: round } as Change);
    log(env, `Transhuman Strategist: P${p}'s WARLORD ${unitName(state, wid)} — +1CP at the start of battle round ${round} (${cpBefore} -> ${cpBefore + 1})`);
    if (env) gameLog(env.ctx, p, `Transhuman Strategist (${unitName(state, wid)}, Warlord): +1CP`);
  }
  return diffs;
}

// --- CURSE OF THE WULFEN / Bestial Forms -------------------------------------------

/** SWArmyRules11e.curse_source: a SPACE WOLVES CHARACTER (not WULFEN) within 6", else a WOLF PRIEST within 12". */
export function curseSource(state: Dict, u: Dict): string {
  const owner = gint(u?.owner, 0);
  const uid = gstr(u?.id ?? '');
  const all = units(state);
  let priest = '';
  for (const sid of Object.keys(all)) {
    const s = dictOr(all[sid]);
    if (sid === uid || gint(s.owner, 0) !== owner || !isOnBattlefield(s)) continue;
    const isChar = hasKeyword(s, 'CHARACTER') && hasKeyword(s, 'SPACE WOLVES') && !hasKeyword(s, 'WULFEN');
    const isPriest = hasKeyword(s, 'WOLF PRIEST');
    if (!isChar && !isPriest) continue;
    const d = unitDistanceInches(u, s);
    if (isChar && d <= CURSE_CHARACTER_RANGE_IN + 0.001) return sid;
    if (isPriest && d <= CURSE_WOLF_PRIEST_RANGE_IN + 0.001 && priest === '') priest = sid;
  }
  return priest;
}

/** SWArmyRules11e.oc_bonus (Curse of the Wulfen): +1 OC INFANTRY / +3 VEHICLE near a source, not battle-shocked. */
export function ocBonus(state: Dict, u: Dict): number {
  if (!isDict(u) || Object.keys(u).length === 0 || !hasAbility(u, ABILITY_CURSE)) return 0;
  const owner = gint(u.owner, 0);
  if (!isSwArmy(state, owner) || !isOnBattlefield(u)) return 0;
  const uid = gstr(u.id ?? '');
  for (const gid of uid !== '' ? attachedGroupIds(state, uid) : []) if (isBattleShocked(unit(state, gid))) return 0;
  if (isBattleShocked(u)) return 0;
  if (curseSource(state, u) === '') return 0;
  if (hasKeyword(u, 'VEHICLE')) return 3;
  if (hasKeyword(u, 'INFANTRY')) return 1;
  return 0;
}

/** Bestial Forms: each WULFEN model takes the space of 2 (0 = no rule). */
export function transportSpacePerModel(state: Dict, u: Dict): number {
  if (!isDict(u) || Object.keys(u).length === 0 || !hasKeyword(u, 'WULFEN')) return 0;
  return isSwArmy(state, gint(u.owner, 0)) ? 2 : 0;
}

// --- SONS OF RUSS ------------------------------------------------------------------

export function armyIsSw(armyData: Dict): boolean {
  const fac = armyData?.faction;
  if (isDict(fac) && normName(gstr(fac.name ?? '')) === 'space wolves') return true;
  const us = dictOr(armyData?.units);
  for (const uid of Object.keys(us)) if (isDict(us[uid]) && hasKeyword(us[uid], 'SPACE WOLVES')) return true;
  return false;
}

export function otherChapterKeyword(u: Dict): string {
  if (!hasKeyword(u, 'ADEPTUS ASTARTES')) return '';
  for (const kw of OTHER_CHAPTERS) if (hasKeyword(u, kw)) return kw;
  return '';
}

/** SWArmyRules11e.validate_army: {errors, warnings} (Sons of Russ: no APOTHECARY units). */
export function validateArmy(armyData: Dict): { errors: string[]; warnings: string[] } {
  const out = { errors: [] as string[], warnings: [] as string[] };
  if (!armyIsSw(armyData)) return out;
  const us = dictOr(armyData?.units);
  for (const uid of Object.keys(us)) {
    const u = us[uid];
    if (isDict(u) && hasKeyword(u, KW_APOTHECARY)) out.errors.push(`Sons of Russ: a Space Wolves army cannot include APOTHECARY units — ${gstr(dictOr(u.meta).name ?? uid)} (${uid})`);
  }
  return out;
}

export function liveArmyProblems(state: Dict, player: number): string[] {
  const out: string[] = [];
  if (!isSwArmy(state, player)) return out;
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) === player && hasKeyword(u, KW_APOTHECARY)) out.push(`Sons of Russ: a Space Wolves army cannot include APOTHECARY units — ${unitName(state, uid)} is not legal in this army`);
  }
  return out;
}
