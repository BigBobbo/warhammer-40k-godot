// Codex: Orks (11e) army rules (checklist 3.2, OrkArmyRules11e.gd, 462 lines)
// plus the Ork 11e parts of FactionAbilityManager (FactionAbilityManager.gd
// :268-550 Waaagh! activation / effects, :943-1103 detachment queries).
//
//   WAAAGH!   free advance re-roll; War Cry in EITHER player's Command phase
//             (the opponent's as a rule window); "until the end of the next
//             turn" expiry (expire_war_cry_if_due at every Command phase start)
//   DA BOSS   +1CP at the start of the battle round when the WARLORD has it
//   UNSTABLE ENERGIES  psyker-level budget per battle round
//
// FactionAbilityManager's Waaagh! state lives in GameState as Godot's save
// dump (state.faction_ability_manager.{waaagh_used, waaagh_active,
// boss_watchin_used, player_abilities}); Godot mutates it and the unit flags
// in place. Here every such write is returned as diffs (or, for a write Godot
// makes inside a query, applied through env.tx: see midAction).
//
// "enabled()" (GameConstants.edition >= 11) is always true in the engine (plan §10.1).

import type { Change } from '../../core/diff.ts';
import { gameLog } from '../../core/game-log.ts';
import type { HookEnv } from '../hooks.ts';
import type { CodexHooks } from '../hooks.ts';
import { getPlayerFactionAbilities, playerHasDetachment, FACTION_ABILITY_NAMES } from '../../abilities/faction.ts';
import { abilityName as unitAbilityName } from '../../abilities/unit.ts';
import { str as gdStr } from '../../compat/format.ts';
import { unported } from '../../phases/unported.ts';
import { activePlayer, attachedGroupIds, gbool, gint, gstr, hasKeyword, inPlaceDiffs, isAlive, unit, unitName, units } from '../common.ts';
import type { Dict } from '../common.ts';

// --- ids / state keys (OrkArmyRules11e.gd:37-71) ------------------------------
export const RULE_WAR_CRY = 'ork11e_rule_war_cry';
export const WINDOW_WAR_CRY = 'ork11e_war_cry';
export const P_WAR_CRY_UNTIL = 'ork11e_war_cry_until_turn';
export const P_DA_BOSS_ROUND = 'ork11e_da_boss_round';
export const F_PSY_ROUND = 'ork11e_psy_round';
export const F_PSY_USED = 'ork11e_psy_used';
export const F_PSY_PHASE = 'ork11e_psy_phase';
export const F_PSY_PHASE_NAMES = 'ork11e_psy_phase_names';
export const F_PSYKER_LEVEL_OVERRIDE = 'ork11e_psyker_level';
export const PSYKER_LEVEL_ABILITIES: Readonly<Record<string, number>> = Object.freeze({ 'waaagh! energy': 1, wurrboy: 1 });
export const PSYCHIC_ABILITY_LEVELS: Readonly<Record<string, number>> = Object.freeze({
  'da jump': 1,
  warpath: 1,
  beastscent: 1,
  'roar of mork': 1,
  'visions of violence': 1,
});

/** FactionAbilityManager.WAAAGH_ASSAULT_MARKER. */
export const WAAAGH_ASSAULT_MARKER = 'waaagh_assault_granted';
/** FactionAbilityManager.WAAAGH_PERSISTENT_EFFECT_FLAGS. */
export const WAAAGH_PERSISTENT_EFFECT_FLAGS: readonly string[] = Object.freeze([
  'effect_advance_and_charge',
  'effect_invuln',
  'effect_invuln_source',
  'effect_fnp',
  'effect_fnp_source',
  'effect_crit_hit_on',
  'effect_crit_hit_on_source',
  'effect_oc_override',
  'effect_oc_source',
]);

const ITEM = '3.2 Orks';
const FAM = 'faction_ability_manager';
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const hasKey = (o: Dict, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** HookEnv (its optional tx carries writes Godot makes in place inside a query). */
export type ArmyEnv = HookEnv;

/**
 * A write Godot makes in place inside a function whose result is not diffs
 * (FactionAbilityManager.detect_faction_abilities' cache inside
 * war_cry_available). Applied through env.tx as a mid-action batch; a call
 * site that can reach such a write must pass env.tx.
 */
export function midAction(env: ArmyEnv, changes: Change[]): void {
  if (changes.length === 0) return;
  if (env.tx === undefined) unported(ITEM, 'OrkArmyRules11e (in-place FactionAbilityManager write)', `call site passed no env.tx for ${changes.map((c) => c.path).join(', ')}`);
  env.tx.apply('mid_action', changes);
}

function log(env: HookEnv | undefined, msg: string): void {
  env?.ctx.logger.info(`OrkArmyRules11e: ${msg}`);
}

// ---------------------------------------------------------------------------
// Shared helpers (:76-150)
// ---------------------------------------------------------------------------

export function abilityNames(u: Dict): string[] {
  const out: string[] = [];
  for (const ab of dictOr(u.meta).abilities ?? []) {
    const n = typeof ab === 'string' ? ab : isDict(ab) ? gstr(ab.name ?? '') : '';
    if (n !== '') out.push(n);
  }
  return out;
}

/** OrkArmyRules11e.has_ability: case-insensitive, exact or "<name> (…)". */
export function hasAbility(u: Dict, name: string): boolean {
  const want = name.toLowerCase();
  for (const n of abilityNames(u)) {
    const nl = n.toLowerCase();
    if (nl === want || nl.startsWith(`${want} (`)) return true;
  }
  return false;
}

/** The unit plus its Attached unit components (dicts), from `board` when given. */
export function groupUnits(state: Dict, unitId: string, board: Dict = {}): Dict[] {
  const all = Object.keys(board).length > 0 ? dictOr(board.units) : units(state);
  const out: Dict[] = [];
  for (const gid of attachedGroupIds(state, unitId)) {
    const u = dictOr(all[gstr(gid)]);
    if (Object.keys(u).length > 0) out.push(u);
  }
  return out;
}

/**
 * OrkArmyRules11e._tutorial_active: TutorialManager.active (a UI autoload: no
 * engine game is a tutorial lesson) or meta.tutorial.
 */
export function tutorialActive(state: Dict): boolean {
  return gbool(dictOr(state.meta).tutorial ?? false);
}

export function battleRound(state: Dict): number {
  return gint(dictOr(state.meta).battle_round, 1);
}

/** GameState.get_first_turn_player: meta.first_turn_player when 1 or 2, else 1. */
export function firstTurnPlayer(state: Dict): number {
  const ftp = gint(dictOr(state.meta).first_turn_player, 0);
  return ftp === 1 || ftp === 2 ? ftp : 1;
}

/** 0-based index of the current player turn: battle round 1 first turn = 0. */
export function turnIndex(state: Dict): number {
  const meta = dictOr(state.meta);
  const rnd = gint(meta.battle_round, 1);
  const active = gint(meta.active_player, 1);
  const first = firstTurnPlayer(state);
  return (Math.max(rnd, 1) - 1) * 2 + (active === first ? 0 : 1);
}

function playerDict(state: Dict, player: number): Dict {
  return dictOr(dictOr(state.players)[String(player)]);
}

// ===========================================================================
// FactionAbilityManager: Waaagh! (FactionAbilityManager.gd:268-550)
// ===========================================================================

function famState(state: Dict): Dict {
  return dictOr(state[FAM]);
}

function famFlag(state: Dict, key: string, player: number): boolean {
  return gbool(dictOr(famState(state)[key])[String(player)] ?? false);
}

/** FactionAbilityManager._unit_has_ability (exact name). */
export function famUnitHasAbility(u: Dict, name: string): boolean {
  for (const ab of dictOr(u.meta).abilities ?? []) {
    const n = typeof ab === 'string' ? ab : isDict(ab) ? ab.name ?? '' : '';
    if (n === name) return true;
  }
  return false;
}

function famUnitHasKeyword(u: Dict, kw: string): boolean {
  return hasKeyword(u, kw);
}

/** FactionAbilityManager.player_has_ability (the cached player_abilities). */
export function playerHasWaaagh(state: Dict, player: number): boolean {
  return getPlayerFactionAbilities(state, player).includes('Waaagh!');
}

/** FactionAbilityManager.is_waaagh_available. */
export function isWaaaghAvailable(state: Dict, player: number): boolean {
  if (!playerHasWaaagh(state, player)) return false;
  if (famFlag(state, 'waaagh_used', player)) return false;
  if (famFlag(state, 'waaagh_active', player)) return false;
  return true;
}

/** FactionAbilityManager.is_waaagh_active. */
export function isWaaaghActive(state: Dict, player: number): boolean {
  return famFlag(state, 'waaagh_active', player);
}

/** FactionAbilityManager.is_waaagh_active_for_unit (static). */
export function isWaaaghActiveForUnit(u: Dict): boolean {
  return gbool(dictOr(u.flags).waaagh_active ?? false);
}

/** FactionAbilityManager.waaagh_melee_bonus_applies: the 10e +1 S/A; never at 11e. */
export function waaaghMeleeBonusApplies(_u: Dict): boolean {
  return false;
}

/** FactionAbilityManager.waaagh_effects_summary (11e). */
export function waaaghEffectsSummary(): string {
  return 'riled up: 5+ invuln, ranged [ASSAULT], advance and charge';
}

/** FactionAbilityManager.snapshot_persistent_ability_flags. */
export function snapshotPersistentAbilityFlags(flags: Dict): Dict {
  if (!gbool(flags.waaagh_active ?? false)) return {};
  const preserved: Dict = {};
  for (const f of WAAAGH_PERSISTENT_EFFECT_FLAGS) if (hasKey(flags, f)) preserved[f] = flags[f];
  return preserved;
}

/** FactionAbilityManager._apply_da_boss_iz_watchin, in place. */
function applyDaBossIzWatchinInPlace(env: HookEnv | undefined, u: Dict, unitId: string): void {
  const flags = u.flags as Dict;
  flags.effect_invuln = 4;
  flags.effect_invuln_source = "Da Boss Iz Watchin'";
  flags.effect_oc_override = 5;
  flags.effect_oc_source = "Da Boss Iz Watchin'";
  env?.ctx.logger.info(`FactionAbilityManager: Da Boss Iz Watchin' — 4+ invuln + OC 5 applied to ${gstr(dictOr(u.meta).name ?? unitId)} (${unitId})`);
}

/** FactionAbilityManager._apply_waaagh_effects(player, keyword_scope), in place on `work` (a units copy). */
export function applyWaaaghEffectsInPlace(env: HookEnv | undefined, work: Dict, player: number, keywordScope: readonly string[] = []): void {
  const all = units(work);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (u.owner != player) continue;
    if (!(u.models ?? []).some((m: Dict) => gbool(dictOr(m).alive ?? true))) continue;
    if (!famUnitHasAbility(u, 'Waaagh!')) continue;
    if (keywordScope.length > 0 && !keywordScope.some((kw) => famUnitHasKeyword(u, kw))) continue;
    if (!hasKey(u, 'flags')) u.flags = {};
    const flags = u.flags as Dict;
    flags.waaagh_active = true;
    flags.effect_invuln = 5;
    flags.effect_invuln_source = 'Waaagh!';
    flags.effect_advance_and_charge = true;
    if (!gbool(flags.effect_advance_and_shoot ?? false)) {
      flags.effect_advance_and_shoot = true;
      flags[WAAAGH_ASSAULT_MARKER] = true;
    }
    if (famUnitHasAbility(u, "Da Boss Iz Watchin'")) applyDaBossIzWatchinInPlace(env, u, uid);
    env?.ctx.logger.info(`FactionAbilityManager: Waaagh! effects applied to ${gstr(dictOr(u.meta).name ?? uid)} (${uid}) — ${waaaghEffectsSummary()}`);
  }
}

/** FactionAbilityManager._clear_waaagh_effects(player), in place on `work`. */
export function clearWaaaghEffectsInPlace(env: HookEnv | undefined, work: Dict, player: number): void {
  const all = units(work);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (u.owner != player) continue;
    const flags = dictOr(u.flags);
    if (!gbool(flags.waaagh_active ?? false)) continue;
    delete flags.waaagh_active;
    delete flags.effect_advance_and_charge;
    if (gbool(flags[WAAAGH_ASSAULT_MARKER] ?? false)) delete flags.effect_advance_and_shoot;
    delete flags[WAAAGH_ASSAULT_MARKER];
    if (["Waaagh!", "Da Boss Iz Watchin'"].includes(flags.effect_invuln_source ?? '')) {
      delete flags.effect_invuln;
      delete flags.effect_invuln_source;
    }
    if ((flags.effect_oc_source ?? '') === "Da Boss Iz Watchin'") {
      delete flags.effect_oc_override;
      delete flags.effect_oc_source;
      env?.ctx.logger.info(`FactionAbilityManager: Da Boss Iz Watchin' OC 5 cleared from ${gstr(dictOr(u.meta).name ?? uid)} (${uid})`);
    }
    env?.ctx.logger.info(`FactionAbilityManager: Waaagh! effects cleared from ${gstr(dictOr(u.meta).name ?? uid)} (${uid})`);
  }
}

/**
 * FactionAbilityManager.activate_waaagh(player): {success, message?, error?,
 * diffs}. `diffs` are Godot's in-place writes (manager flags, OrkArmyRules11e
 * .on_war_cry_used, the riled-up unit flags), in that order.
 */
export function activateWaaagh(env: HookEnv, player: number): { success: boolean; message?: string; error?: string; diffs: Change[] } {
  const state = env.state;
  if (!playerHasWaaagh(state, player)) return { success: false, error: `Player ${player} does not have Waaagh! ability`, diffs: [] };
  if (famFlag(state, 'waaagh_used', player)) return { success: false, error: 'Waaagh! already used this battle', diffs: [] };
  if (famFlag(state, 'waaagh_active', player)) return { success: false, error: 'Waaagh! is already active', diffs: [] };
  const diffs: Change[] = [
    { op: 'set', path: `${FAM}.waaagh_used.${player}`, value: true } as Change,
    { op: 'set', path: `${FAM}.waaagh_active.${player}`, value: true } as Change,
  ];
  // 11e War Cry: riled up "until the end of the next turn" (on_war_cry_used: in place + diff).
  diffs.push(...(env.ctx.codex.concat('on_war_cry_used', env, player) as Change[]));
  diffs.push(...inPlaceDiffs(state, (w) => applyWaaaghEffectsInPlace(env, w, player)));
  env.ctx.logger.info(`FactionAbilityManager: WAAAGH! Player ${player} calls a Waaagh! — effects active until next Command phase`);
  gameLog(env.ctx, player, `WAAAGH! Called — ${waaaghEffectsSummary()}!`);
  return { success: true, message: `WAAAGH! Called — ${waaaghEffectsSummary()} active!`, diffs };
}

/** FactionAbilityManager.deactivate_waaagh(player): diffs (empty when not active). */
export function deactivateWaaagh(env: HookEnv, state: Dict, player: number): Change[] {
  if (!famFlag(state, 'waaagh_active', player)) return [];
  const diffs: Change[] = [{ op: 'set', path: `${FAM}.waaagh_active.${player}`, value: false } as Change];
  diffs.push(...inPlaceDiffs(state, (w) => clearWaaaghEffectsInPlace(env, w, player)));
  env.ctx.logger.info(`FactionAbilityManager: Waaagh! deactivated for player ${player}`);
  return diffs;
}

/** FactionAbilityManager.is_boss_watchin_waaagh_available: the 10e Bully Boyz rule; false at 11e. */
export function isBossWatchinWaaaghAvailable(_state: Dict, _player: number): boolean {
  return false;
}

/** FactionAbilityManager.activate_boss_watchin_waaagh: never available at 11e. */
export function activateBossWatchinWaaagh(_state: Dict, _player: number): { success: false; error: string } {
  return { success: false, error: "Da Boss Is Watchin' second Waaagh! is not available" };
}

// ===========================================================================
// FactionAbilityManager detachment queries (:943-1103)
// ===========================================================================

/** unit_has_detachment_assault: 10e only (false at 11e). */
export function unitHasDetachmentAssault(_state: Dict, _u: Dict): boolean {
  return false;
}

/** unit_has_adrenaline_junkies: 10e only (false at 11e). */
export function unitHasAdrenalineJunkies(_state: Dict, _u: Dict): boolean {
  return false;
}

/** unit_has_more_dakka_waaagh_sustained (not edition-gated in Godot). */
export function unitHasMoreDakkaWaaaghSustained(state: Dict, u: Dict): boolean {
  const owner = gint(u.owner, 0);
  if (owner <= 0 || !playerHasDetachment(state, owner, 'More Dakka!')) return false;
  if (!(famUnitHasKeyword(u, 'ORKS') && (famUnitHasKeyword(u, 'INFANTRY') || famUnitHasKeyword(u, 'WALKER')))) return false;
  return isWaaaghActiveForUnit(u);
}

function isThunderingWagon(u: Dict): boolean {
  return famUnitHasKeyword(u, 'BATTLEWAGON') || famUnitHasKeyword(u, 'KILL RIG') || famUnitHasKeyword(u, 'HUNTA RIG');
}

/** unit_has_detachment_charge_reroll (11e): any codex charge_reroll_source. */
export function unitHasDetachmentChargeReroll(env: HookEnv, u: Dict): boolean {
  return gstr(env.ctx.codex.first('charge_reroll_source', env, u) ?? '') !== '';
}

/** unit_has_detachment_advance_reroll: 10e only (false at 11e). */
export function unitHasDetachmentAdvanceReroll(_state: Dict, _u: Dict): boolean {
  return false;
}

/** get_thundering_wagons_advance_override (not edition-gated): 6 for a Rollin' Deff rig. */
export function thunderingWagonsAdvanceOverride(state: Dict, u: Dict): number {
  const owner = gint(u.owner, 0);
  if (owner <= 0 || !playerHasDetachment(state, owner, "Rollin' Deff")) return 0;
  return isThunderingWagon(u) ? 6 : 0;
}

/** unit_can_turbo_boost (not edition-gated): Speedwaaagh! SPEED FREEKS / TRUKK, not AIRCRAFT. */
export function unitCanTurboBoost(state: Dict, u: Dict): boolean {
  const owner = gint(u.owner, 0);
  if (owner <= 0 || !playerHasDetachment(state, owner, 'Speedwaaagh!')) return false;
  if (famUnitHasKeyword(u, 'AIRCRAFT')) return false;
  return famUnitHasKeyword(u, 'SPEED FREEKS') || famUnitHasKeyword(u, 'TRUKK');
}

/** process_try_dat_button: the 10e Dread Mob roll; a no-op at 11e. */
export function processTryDatButton(_state: Dict, _unitId: string, _scope: string): Change[] {
  return [];
}

/** clear_try_dat_flags(scope): end-of-phase clear (not edition-gated; no 11e writer sets the flags). */
export function clearTryDatFlags(env: HookEnv | undefined, state: Dict, scope: string): Change[] {
  return inPlaceDiffs(state, (w) => {
    for (const uid of Object.keys(units(w))) {
      const f = dictOr(units(w)[uid].flags);
      if (!gbool(f.try_dat_rolled_this_phase ?? false)) continue;
      delete f.try_dat_rolled_this_phase;
      delete f[`effect_try_dat_sustained_${scope}`];
      delete f[`effect_try_dat_lethal_${scope}`];
      delete f.effect_try_dat_ap2;
      env?.ctx.logger.info(`FactionAbilityManager: Try Dat Button! effects on ${uid} expired (end of phase)`);
    }
  });
}

// ===========================================================================
// WAAAGH! — free advance re-roll (:155-177)
// ===========================================================================

/** OrkArmyRules11e.free_advance_reroll_source(unit): "Waaagh!" or "". */
export function freeAdvanceRerollSource(state: Dict, u: Dict): string {
  if (!isDict(u) || Object.keys(u).length === 0) return '';
  if (tutorialActive(state)) return '';
  const uid = gstr(u.id ?? '');
  let comps: Dict[] = uid !== '' ? groupUnits(state, uid) : [u];
  if (comps.length === 0) comps = [u];
  for (const c of comps) if (hasKeyword(c, 'ORKS') && hasAbility(c, 'Waaagh!')) return 'Waaagh!';
  return '';
}

/** AI policy for the free advance re-roll: re-roll a 1-3. */
export function aiTakeFreeAdvanceReroll(rollTotal: number): boolean {
  return rollTotal <= 3;
}

// ===========================================================================
// WAAAGH! — War Cry (:183-311)
// ===========================================================================

/** OrkArmyRules11e.on_war_cry_used(player): the "until" turn index diff (Godot also writes it in place). */
export function onWarCryUsed(env: HookEnv | undefined, state: Dict, player: number): Change[] {
  const until = turnIndex(state) + 1;
  log(env, `War Cry — Player ${player}'s Waaagh! units are riled up until the end of turn #${until} (now turn #${turnIndex(state)})`);
  return [{ op: 'set', path: `players.${player}.${P_WAR_CRY_UNTIL}`, value: until } as Change];
}

/**
 * OrkArmyRules11e.expire_war_cry_if_due(): at every Command phase start, end
 * each player's War Cry whose next turn is over (FactionAbilityManager
 * .deactivate_waaagh + erase of the "until" key). A Waaagh! with no recorded
 * expiry ends at its owner's next Command phase.
 */
export function expireWarCryIfDue(env: HookEnv): Change[] {
  const out: Change[] = [];
  let state = env.state;
  const now = turnIndex(state);
  const active = activePlayer(state);
  for (const p of [1, 2]) {
    if (!isWaaaghActive(state, p)) continue;
    const pd = playerDict(state, p);
    const until = gint(hasKey(pd, P_WAR_CRY_UNTIL) ? pd[P_WAR_CRY_UNTIL] : -1, -1);
    const due = until >= 0 ? now > until : p === active;
    if (!due) {
      log(env, `War Cry — Player ${p} stays riled up (lasts until the end of turn #${until}, now turn #${now})`);
      continue;
    }
    const d = deactivateWaaagh(env, state, p);
    // Godot erases the key in place (live.erase). A 'remove' diff cannot carry it: the ported
    // applier walks `players.<n>` array-first and drops a remove whose path has a numeric
    // segment (core/diff.ts, Godot's own quirk), so the player dict is set without the key.
    if (hasKey(pd, P_WAR_CRY_UNTIL)) {
      const without: Dict = JSON.parse(JSON.stringify(playerDict(applyToCopy(state, d), p)));
      delete without[P_WAR_CRY_UNTIL];
      d.push({ op: 'set', path: `players.${p}`, value: without } as Change);
    }
    out.push(...d);
    // The next player's check reads this one's writes (Godot: in place).
    state = applyToCopy(state, d);
    log(env, `War Cry — Player ${p}'s riled-up state ended (the next turn is over)`);
    if (env) gameLog(env.ctx, p, 'War Cry ends — Waaagh! units are no longer riled up');
  }
  return out;
}

/** A shallow-state view with `changes` applied to copies of the touched roots (units, players, faction_ability_manager). */
function applyToCopy(state: Dict, changes: readonly Change[]): Dict {
  const out: Dict = { ...state };
  const roots = new Set(changes.map((c) => String(c.path).split('.')[0]));
  for (const r of roots) out[r] = JSON.parse(JSON.stringify(state[r] ?? {}));
  for (const c of changes) {
    const parts = String(c.path).split('.');
    let o: any = out;
    for (let i = 0; i < parts.length - 1; i++) {
      if (o[parts[i]] === undefined || o[parts[i]] === null) o[parts[i]] = {};
      o = o[parts[i]];
    }
    const last = parts[parts.length - 1];
    if (c.op === 'remove') delete o[last];
    else o[last] = JSON.parse(JSON.stringify((c as { value?: unknown }).value ?? null));
  }
  return out;
}

/**
 * FactionAbilityManager.detect_faction_abilities(player) as war_cry_available
 * calls it: the alive units' "Faction" tracked abilities; the cache write
 * (player_abilities) goes through env.tx when it changes.
 */
function detectFactionAbilities(env: ArmyEnv, player: number): string[] {
  const out: string[] = [];
  const all = units(env.state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (u.owner != player) continue;
    if (!(u.models ?? []).some((m: Dict) => gbool(dictOr(m).alive ?? true))) continue;
    for (const ab of dictOr(u.meta).abilities ?? []) {
      const name = unitAbilityName(ab);
      const type = isDict(ab) ? gdStr(ab.type ?? '') : '';
      if (type === 'Faction' && FACTION_ABILITY_NAMES.includes(name) && !out.includes(name)) out.push(name);
    }
  }
  const cur = dictOr(famState(env.state).player_abilities);
  if (JSON.stringify(cur[String(player)] ?? null) !== JSON.stringify(out)) midAction(env, [{ op: 'set', path: `${FAM}.player_abilities.${player}`, value: out } as Change]);
  return out;
}

/** OrkArmyRules11e.war_cry_available(player): has the Waaagh!, not used, not active (refreshes the ability cache first). */
export function warCryAvailable(env: ArmyEnv, player: number): boolean {
  detectFactionAbilities(env, player);
  return isWaaaghAvailable(env.state, player);
}

/** OrkArmyRules11e.war_cry_window_entries(active_player): the NON-active player's War Cry window. */
export function warCryWindowEntries(env: ArmyEnv, activePl: number): Dict[] {
  const other = activePl === 1 ? 2 : 1;
  if (tutorialActive(env.state)) return [];
  if (!warCryAvailable(env, other)) return [];
  return [
    {
      player: other,
      window_id: WINDOW_WAR_CRY,
      ctx: { phase: 'command', header: `Start of Player ${activePl}'s Command phase — WAR CRY?`, decider_prompt: 'use War Cry?' },
    },
  ];
}

/** OrkArmyRules11e.war_cry_offers(player, window_id, ctx). */
export function warCryOffers(env: ArmyEnv, player: number, windowId: string, _ctx: Dict): Dict[] {
  if (windowId !== WINDOW_WAR_CRY || !warCryAvailable(env, player)) return [];
  return [
    {
      stratagem_id: RULE_WAR_CRY,
      name: 'WAR CRY (Waaagh!)',
      cp_cost: 0,
      rule: true,
      type: 'Army rule — Waaagh! (once per battle, per army)',
      effect_text:
        'Friendly ORKS units with the Waaagh! ability are riled up until the end of the next turn: 5+ invulnerable save, ranged attacks have [ASSAULT], an advance move does not prevent declaring a charge.',
      targets: [{ unit_id: '', label: 'Use War Cry' }],
    },
  ];
}

/**
 * OrkArmyRules11e.use_war_cry(player): FactionAbilityManager.activate_waaagh
 * (in place in Godot) then the mirror diffs. Here `diffs` = the activation's
 * writes followed by Godot's mirror set (idempotent sets, same final state).
 */
export function useWarCry(env: ArmyEnv, player: number): Dict {
  if (!warCryAvailable(env, player)) return { success: false, error: `War Cry is not available for Player ${player}`, diffs: [] };
  const res = activateWaaagh(env, player);
  if (!res.success) return { success: false, error: gstr(res.error ?? 'War Cry failed'), diffs: [] };
  const after = applyToCopy(env.state, res.diffs);
  const diffs: Change[] = [...res.diffs];
  const all = units(after);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) !== player || !gbool(dictOr(u.flags).waaagh_active ?? false)) continue;
    for (const f of ['waaagh_active', 'effect_invuln', 'effect_invuln_source', 'effect_advance_and_charge', 'effect_advance_and_shoot', WAAAGH_ASSAULT_MARKER]) {
      if (hasKey(u.flags, f)) diffs.push({ op: 'set', path: `units.${uid}.flags.${f}`, value: u.flags[f] } as Change);
    }
  }
  const until = gint(playerDict(after, player)[P_WAR_CRY_UNTIL] ?? turnIndex(after) + 1);
  diffs.push({ op: 'set', path: `players.${player}.${P_WAR_CRY_UNTIL}`, value: until } as Change);
  const msg = `WAR CRY — Player ${player}'s Waaagh! units are riled up until the end of the next turn (called in the opponent's Command phase)`;
  log(env, msg);
  if (env) gameLog(env.ctx, player, msg);
  return { success: true, diffs, stratagem_name: 'War Cry', message: msg };
}

// ===========================================================================
// DA BOSS (:317-367)
// ===========================================================================

/** OrkArmyRules11e.da_boss_warlord(player): {unit_id, name} or {}. */
export function daBossWarlord(state: Dict, player: number): Dict {
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) !== player) continue;
    if (!gbool(dictOr(u.meta).is_warlord ?? false)) continue;
    if (!hasAbility(u, 'Da Boss') || !isAlive(u)) continue;
    return { unit_id: uid, name: unitName(state, uid) };
  }
  return {};
}

/**
 * OrkArmyRules11e.on_battle_round_start(round_no): +1CP per qualifying
 * player, once per round. Godot applies each player's diffs at once
 * (PhaseManager.apply_state_changes) and returns them; the call site
 * (CommandPhase.gd:104) ignores the return, so the hook's diffs are the
 * writes the call site applies.
 */
export function onBattleRoundStart(env: HookEnv | undefined, state: Dict, roundNo: number): Change[] {
  const diffs: Change[] = [];
  for (const p of [1, 2]) {
    const info = daBossWarlord(state, p);
    if (Object.keys(info).length === 0) continue;
    const pd = playerDict(state, p);
    if (gint(pd[P_DA_BOSS_ROUND], 0) === roundNo) {
      log(env, `Da Boss — Player ${p} already gained its CP in battle round ${roundNo}`);
      continue;
    }
    const cp = gint(pd.cp, 0);
    diffs.push({ op: 'set', path: `players.${p}.cp`, value: cp + 1 } as Change, { op: 'set', path: `players.${p}.${P_DA_BOSS_ROUND}`, value: roundNo } as Change);
    log(env, `Player ${p} Da Boss: ${gstr(info.name)} is your Warlord — +1 CP (start of battle round ${roundNo}, ${cp} -> ${cp + 1} CP)`);
    if (env) gameLog(env.ctx, p, `Da Boss: ${gstr(info.name)} is your Warlord — +1 CP (start of battle round ${roundNo}, ${cp} -> ${cp + 1} CP)`);
  }
  return diffs;
}

// ===========================================================================
// UNSTABLE ENERGIES (:373-462)
// ===========================================================================

function levelFromText(text: string, word: string): number {
  const m = new RegExp(`${word}\\s+level\\s+(\\d+)`, 'i').exec(text);
  return m ? parseInt(m[1], 10) : 0;
}

export function isBudgetedPsyker(u: Dict): boolean {
  return hasKeyword(u, 'ORKS') && hasKeyword(u, 'PSYKER') && hasAbility(u, 'Unstable Energies');
}

/**
 * OrkArmyRules11e.psyker_level(u). `enhancementLevel` is
 * OrkEnhancements11e.psyker_level(u) (Warphead: 2), injected by the caller
 * so this module does not depend on the enhancements port.
 */
export function psykerLevel(u: Dict, enhancementLevel: (u: Dict) => number): number {
  let level = 0;
  for (const ab of dictOr(u.meta).abilities ?? []) {
    const n = typeof ab === 'string' ? ab : isDict(ab) ? gstr(ab.name ?? '') : '';
    const fromName = levelFromText(n, 'psyker');
    if (fromName > 0) {
      level = Math.max(level, fromName);
      continue;
    }
    const base = n.toLowerCase().split(' (')[0].trim();
    if (hasKey(PSYKER_LEVEL_ABILITIES, base)) level = Math.max(level, PSYKER_LEVEL_ABILITIES[base]);
  }
  level = Math.max(level, gint(dictOr(u.flags)[F_PSYKER_LEVEL_OVERRIDE], 0));
  level = Math.max(level, gint(enhancementLevel(u), 0));
  if (level === 0 && isBudgetedPsyker(u)) level = 1;
  return level;
}

/** OrkArmyRules11e.psychic_level(ability_name). */
export function psychicLevel(name: string): number {
  const fromName = levelFromText(name, 'psychic');
  if (fromName > 0) return fromName;
  const base = name.toLowerCase().split(' (')[0].trim();
  return hasKey(PSYCHIC_ABILITY_LEVELS, base) ? PSYCHIC_ABILITY_LEVELS[base] : 1;
}

export function phaseStamp(state: Dict): string {
  const meta = dictOr(state.meta);
  return `${gint(meta.battle_round, 1)}:${gint(meta.active_player, 1)}:${gint(meta.phase, -1)}`;
}

export function psychicLevelsUsed(state: Dict, u: Dict): number {
  const flags = dictOr(u.flags);
  if (gint(hasKey(flags, F_PSY_ROUND) ? flags[F_PSY_ROUND] : -1, -1) !== battleRound(state)) return 0;
  return gint(flags[F_PSY_USED], 0);
}

/** OrkArmyRules11e.can_use_psychic(unit_id, ability_name): {ok, reason, level, used, cost[, code]}. */
export function canUsePsychic(state: Dict, unitId: string, name: string, enhancementLevel: (u: Dict) => number): Dict {
  const u = unit(state, unitId);
  const cost = psychicLevel(name);
  if (Object.keys(u).length === 0 || !isBudgetedPsyker(u)) return { ok: true, reason: '', level: 0, used: 0, cost };
  const level = psykerLevel(u, enhancementLevel);
  const used = psychicLevelsUsed(state, u);
  const flags = dictOr(u.flags);
  const base = name.split(' (')[0].trim();
  if (gstr(flags[F_PSY_PHASE] ?? '') === phaseStamp(state) && (flags[F_PSY_PHASE_NAMES] ?? []).includes(base)) {
    return { ok: false, level, used, cost, code: 'same_phase', reason: `${unitName(state, unitId)} has already used ${base} this phase (22.03.01)` };
  }
  if (used + cost > level) {
    return {
      ok: false,
      level,
      used,
      cost,
      code: 'budget',
      reason: `Unstable Energies: ${unitName(state, unitId)} (psyker level ${level}) has used ${used} psychic level${used === 1 ? '' : 's'} this battle round — ${base} (psychic level ${cost}) would exceed it`,
    };
  }
  return { ok: true, reason: '', level, used, cost };
}

/** OrkArmyRules11e.record_psychic_use(unit_id, ability_name): the budget + 22.03.01 diffs. */
export function recordPsychicUse(env: HookEnv | undefined, state: Dict, unitId: string, name: string, enhancementLevel: (u: Dict) => number): Change[] {
  const u = unit(state, unitId);
  if (Object.keys(u).length === 0 || !isBudgetedPsyker(u)) return [];
  const cost = psychicLevel(name);
  const used = psychicLevelsUsed(state, u) + cost;
  const flags = dictOr(u.flags);
  const stamp = phaseStamp(state);
  let names: unknown[] = [];
  if (gstr(flags[F_PSY_PHASE] ?? '') === stamp) names = [...(flags[F_PSY_PHASE_NAMES] ?? [])];
  names.push(name.split(' (')[0].trim());
  log(env, `Unstable Energies — ${unitId} used ${name} (psychic level ${cost}): ${used}/${psykerLevel(u, enhancementLevel)} psyker level spent this battle round`);
  return [
    { op: 'set', path: `units.${unitId}.flags.${F_PSY_ROUND}`, value: battleRound(state) } as Change,
    { op: 'set', path: `units.${unitId}.flags.${F_PSY_USED}`, value: used } as Change,
    { op: 'set', path: `units.${unitId}.flags.${F_PSY_PHASE}`, value: stamp } as Change,
    { op: 'set', path: `units.${unitId}.flags.${F_PSY_PHASE_NAMES}`, value: names } as Change,
  ];
}

/**
 * OrkArmyRules11e.report_psychic_block: player feedback only (Game Log line +
 * toast, deduplicated per unit/ability/phase by a static dict). No state; the
 * engine logs every call.
 */
export function reportPsychicBlock(env: HookEnv | undefined, unitId: string, name: string, reason: string): void {
  // Godot reports each unit / ability once per phase (static _reported_blocks, keyed with _phase_stamp()); the key
  // set is per game state object here, so an AI lookahead on a copy does not use up the live game's line.
  if (env === undefined) return;
  const m = env.state.meta as Dict | undefined;
  const key = `${unitId}|${name}|${gint(m?.battle_round, 0)}:${gint(m?.active_player, 0)}:${gint(m?.phase, 0)}`;
  let seen = REPORTED_BLOCKS.get(env.state);
  if (seen === undefined) REPORTED_BLOCKS.set(env.state, (seen = new Set()));
  if (seen.has(key)) return;
  seen.add(key);
  log(env, `${unitId} — ${name} not available: ${reason}`);
  gameLog(env.ctx, gint(unit(env.state, unitId).owner, 0), `${reason} — ${name} unavailable`);
}
const REPORTED_BLOCKS = new WeakMap<object, Set<string>>();

// ---------------------------------------------------------------------------
// Registration (source tags = the Godot function)
// ---------------------------------------------------------------------------

/**
 * The OrkArmyRules11e hooks. `enhancementPsykerLevel` is
 * OrkEnhancements11e.psyker_level (wired by orks/index.ts).
 */
export function registerOrkArmyRules(codex: CodexHooks): CodexHooks {
  codex.register('free_advance_reroll_source', (env, u) => freeAdvanceRerollSource(env.state, u), 'OrkArmyRules11e.free_advance_reroll_source');
  codex.register('on_war_cry_used', (env, player) => onWarCryUsed(env, env.state, player), 'OrkArmyRules11e.on_war_cry_used');
  codex.register('expire_war_cry_if_due', (env) => expireWarCryIfDue(env), 'OrkArmyRules11e.expire_war_cry_if_due');
  codex.register('war_cry_window_entries', (env, active) => warCryWindowEntries(env as ArmyEnv, active), 'OrkArmyRules11e.war_cry_window_entries');
  codex.register('on_battle_round_start', (env, roundNo) => onBattleRoundStart(env, env.state, roundNo), 'OrkArmyRules11e.on_battle_round_start');
  return codex;
}
