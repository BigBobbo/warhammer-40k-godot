// Codex: Orks (11e) datasheet abilities, the part the game runs from its start
// through the first Command phase (checklist 3.2, OrkAbilities11e.gd):
//   names / has / group helpers          :204-322
//   usage counters                       :366-425
//   riled up: rile_up_diffs / _clear_riled  :1128-1182
//   healing (Crude Surgery)              :1197-1257
//   expiry: on_phase_transition, _apply_permanent_states, on_command_phase_exit
//                                        :1282-1379, 2475-2489
// Godot mutates GameState in place in the expiry; here the same code runs on
// a copy (common.inPlaceDiffs) and returns the net writes.

import { cloneValue } from '../../core/diff.ts';
import { gameLog } from '../../core/game-log.ts';
import type { Change } from '../../core/diff.ts';
import { unported } from '../../phases/unported.ts';
import {
  PH,
  attachedGroupIds,
  flagsOf,
  gbool,
  gint,
  gstr,
  hasKeyword,
  isAlive,
  isEmbarked,
  isOnBattlefield,
  unitName,
  isRiledUp,
  turnKey,
  phaseKey,
  battleRound,
  activePlayer,
  unit,
  units,
} from '../common.ts';
import type { Dict } from '../common.ts';
import type { HookEnv } from '../hooks.ts';
import { ABILITY_NAMES, ENHANCEMENT_NAMES } from './names.ts';
import { bossBoomerGrants, enhancementsOnPhaseTransition } from './enhancements.ts';

// --- flags (OrkAbilities11e.gd:172-192) ------------------------------------
export const F_AMMO_RUNTS = 'ork11e_ab_ammo_runts';
export const F_BOSS_AMMO_RUNT = 'ork11e_ab_boss_ammo_runt';
export const F_PULSA_TARGET = 'ork11e_ab_pulsa_target';
export const F_ROKKIT_CHARGE = 'ork11e_ab_rokkit_charge';
export const F_WARPATH = 'ork11e_ab_warpath';
export const F_KNOW_WOTZ = 'ork11e_ab_know_wotz';
export const F_FOUND_EM = 'ork11e_ab_found_em';
export const F_NO_OVERWATCH = 'ork11e_ab_no_overwatch';
export const F_RILED = 'ork11e_ab_riled';
export const F_SQUIG_COVERED = 'ork11e_ab_squig_covered';
export const F_BUSTED = 'ork11e_ab_busted';
export const F_MADCAP = 'ork11e_ab_madcap';
export const F_BURNA_BOMBED = 'ork11e_ab_burna_bombed';
export const F_BEASTSCENT = 'ork11e_ab_beastscent';
export const F_ENGINE = 'ork11e_ab_engine';
export const F_USES = 'ork11e_ab_uses';
export const F_DA_JUMP_DS = 'ork11e_ab_da_jump_ds';
export const F_SHOKK_BOOSTA = 'ork11e_ab_shokk_boosta';
export const F_FOD_MODE = 'ork11e_fod_mode';
export const F_FOD_SOURCE = 'ork11e_fod_source';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

// --- names (:204-237) -------------------------------------------------------

/**
 * OrkAbilities11e.fold: lower case, apostrophes and a trailing "(…)" dropped,
 * every other non-alphanumeric run turned into one space (leading runs dropped,
 * trailing runs dropped). GODOT DEFECT U3 (latent): differs from CustodesAbilities.fold
 * (backticks dropped, `…` -> space here only).
 */
function foldUncached(name: string): string {
  let s = String(name).trim();
  const p = s.indexOf('(');
  if (p > 0) s = s.slice(0, p);
  s = s.toLowerCase().replace(/\u2019/g, '').replace(/\u2018/g, '').replace(/'/g, '').replace(/`/g, '').replace(/\u2026/g, ' ');
  let out = '';
  let pendingSpace = false;
  for (const c of s) {
    const alnum = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');
    if (alnum) {
      if (pendingSpace && out !== '') out += ' ';
      out += c;
      pendingSpace = false;
    } else pendingSpace = true;
  }
  return out;
}

const FOLD_MEMO = new Map<string, string>();
/** fold, memoized (a pure string function on the few names a game has; perf: the ability tests fold on every query). */
export function fold(name: string): string {
  const key = String(name);
  let v = FOLD_MEMO.get(key);
  if (v === undefined) {
    v = foldUncached(name);
    if (FOLD_MEMO.size >= 8192) FOLD_MEMO.clear();
    FOLD_MEMO.set(key, v);
  }
  return v;
}

export function abilityName(ab: unknown): string {
  if (isDict(ab)) return gstr(ab.name ?? '');
  if (typeof ab === 'string') return ab;
  return '';
}

/** OrkAbilities11e.has: unit `u` itself carries the codex ability `slug`. */
export function has(state: Dict, u: Dict, slug: string): boolean {
  const want = ABILITY_NAMES[slug] ?? '';
  if (want === '' || !isDict(u) || Object.keys(u).length === 0) return false;
  // Taktikal Know-wotz (Kommandos): after the 5 + 5 split one half has Bomb Squig, the other Found 'Em!.
  const tk = dictOr(u.flags).ork11e_ab_tk_split;
  if (tk !== null && tk !== undefined && (slug === 'bomb_squig' || slug === 'found_em') && gstr(tk) !== slug) return false;
  for (const ab of dictOr(u.meta).abilities ?? []) if (fold(abilityName(ab)) === want) return true;
  // WP-O5 Boss Boomer: a WAGON carrying an embarked WARBOSS has its Intimidating Motivation / Keep Huntin'.
  if (slug === 'intimidating_motivation' || slug === 'keep_huntin') return bossBoomerGrants(state, u, slug);
  return false;
}

export function hasId(state: Dict, unitId: string, slug: string): boolean {
  return has(state, unit(state, unitId), slug);
}

/** Alive components of the (Attached) unit (head first); the unit itself when none is alive. */
export function group(state: Dict, unitId: string): string[] {
  const out: string[] = [];
  for (const gid of attachedGroupIds(state, unitId)) if (isAlive(unit(state, gid))) out.push(gid);
  if (out.length === 0 && unitId !== '') out.push(unitId);
  return out;
}

export function groupHeadId(state: Dict, unitId: string): string {
  const g = attachedGroupIds(state, unitId);
  return g.length > 0 ? g[0] : unitId;
}

export function groupHolder(state: Dict, unitId: string, slug: string): string {
  for (const gid of group(state, unitId)) if (has(state, unit(state, gid), slug)) return gid;
  return '';
}

export function groupHas(state: Dict, unitId: string, slug: string): boolean {
  return groupHolder(state, unitId, slug) !== '';
}

export function groupRiledUp(state: Dict, unitId: string): boolean {
  return group(state, unitId).some((gid) => isRiledUp(unit(state, gid)));
}

export function groupHasKeyword(state: Dict, unitId: string, kw: string): boolean {
  return group(state, unitId).some((gid) => hasKeyword(unit(state, gid), kw));
}

// --- usage counters (:366-425) ------------------------------------------------

export function uses(state: Dict, unitId: string, slug: string): Dict {
  const all = dictOr(unit(state, unitId).flags)[F_USES];
  if (!isDict(all)) return {};
  return dictOr(all[slug]);
}

export function usedInBattle(state: Dict, unitId: string, slug: string): number {
  return gint(uses(state, unitId, slug).battle, 0);
}

export function usedThisTurn(state: Dict, unitId: string, slug: string): boolean {
  return gstr(uses(state, unitId, slug).turn_key ?? '') === turnKey(state);
}

export function usedThisRound(state: Dict, unitId: string, slug: string): boolean {
  return gint(uses(state, unitId, slug).round, -1) === battleRound(state);
}

export function usedThisPhase(state: Dict, unitId: string, slug: string): boolean {
  return gstr(uses(state, unitId, slug).phase_key ?? '') === phaseKey(state);
}

/** Diff recording one use of `slug` by `unitId`. */
export function useDiff(state: Dict, unitId: string, slug: string): Change {
  const all = dictOr(unit(state, unitId).flags)[F_USES];
  const copy: Dict = isDict(all) ? cloneValue(all) : {};
  const u: Dict = isDict(copy[slug]) ? copy[slug] : {};
  u.battle = gint(u.battle, 0) + 1;
  u.turn_key = turnKey(state);
  u.round = battleRound(state);
  u.phase_key = phaseKey(state);
  copy[slug] = u;
  return { op: 'set', path: `units.${unitId}.flags.${F_USES}`, value: copy } as Change;
}

export function armyUses(state: Dict, player: number, slug: string): Dict {
  const all = dictOr(dictOr(state.players)[String(player)])[F_USES];
  if (!isDict(all)) return {};
  return dictOr(all[slug]);
}

export function armyUsedThisRound(state: Dict, player: number, slug: string): boolean {
  return gint(armyUses(state, player, slug).round, -1) === battleRound(state);
}

export function armyUsedThisPhase(state: Dict, player: number, slug: string): boolean {
  return gstr(armyUses(state, player, slug).phase_key ?? '') === phaseKey(state);
}

export function armyUsedInBattle(state: Dict, player: number, slug: string): number {
  return gint(armyUses(state, player, slug).battle, 0);
}

export function armyUseDiff(state: Dict, player: number, slug: string): Change {
  const all = dictOr(dictOr(state.players)[String(player)])[F_USES];
  const copy: Dict = isDict(all) ? cloneValue(all) : {};
  const u: Dict = isDict(copy[slug]) ? copy[slug] : {};
  u.battle = gint(u.battle, 0) + 1;
  u.round = battleRound(state);
  u.phase_key = phaseKey(state);
  copy[slug] = u;
  return { op: 'set', path: `players.${player}.${F_USES}`, value: copy } as Change;
}

// --- riled up (:1128-1182) -------------------------------------------------------

/** OrkAbilities11e.rile_up_diffs(unit_id, player, until, source). */
export function rileUpDiffs(state: Dict, unitId: string, player: number, until: string, source: string): Change[] {
  const diffs: Change[] = [];
  for (const gid of group(state, unitId)) {
    const flags = dictOr(unit(state, gid).flags);
    let setList: unknown[] = [];
    const prev = flags[F_RILED];
    if (isDict(prev)) setList = [...(prev.set ?? [])];
    for (const f of ['waaagh_active', 'ork11e_riled_up', 'effect_advance_and_charge', 'effect_advance_and_shoot']) {
      if (!gbool(flags[f] ?? false)) {
        diffs.push({ op: 'set', path: `units.${gid}.flags.${f}`, value: true } as Change);
        if (!setList.includes(f)) setList.push(f);
      }
    }
    const inv = gint(flags.effect_invuln, 0);
    if (inv === 0 || inv > 5) {
      diffs.push({ op: 'set', path: `units.${gid}.flags.effect_invuln`, value: 5 } as Change);
      diffs.push({ op: 'set', path: `units.${gid}.flags.effect_invuln_source`, value: `Riled up (${source})` } as Change);
      if (!setList.includes('effect_invuln')) setList.push('effect_invuln');
    }
    const marker: Dict = { player, until, source, set: setList, set_turn_key: turnKey(state) };
    if (isDict(prev) && gstr(prev.until ?? '') === 'permanent') marker.until = 'permanent';
    diffs.push({ op: 'set', path: `units.${gid}.flags.${F_RILED}`, value: marker } as Change);
  }
  return diffs;
}

/** FactionAbilityManager._unit_has_ability(unit, "Waaagh!") (exact name). */
function unitHasWaaaghAbility(u: Dict): boolean {
  for (const ab of dictOr(u.meta).abilities ?? []) {
    const n = typeof ab === 'string' ? ab : isDict(ab) ? ab.name ?? '' : '';
    if (n === 'Waaagh!') return true;
  }
  return false;
}

/** FactionAbilityManager.is_waaagh_active(player): its _waaagh_active, saved as faction_ability_manager.waaagh_active. */
function famWaaaghActive(state: Dict, player: number): boolean {
  return gbool(dictOr(dictOr(state.faction_ability_manager).waaagh_active)[String(player)] ?? false);
}

/** OrkAbilities11e._clear_riled(gid), in place on `work`. */
export function clearRiledInPlace(work: Dict, gid: string): void {
  const u = unit(work, gid);
  if (Object.keys(u).length === 0) return;
  const flags = dictOr(u.flags);
  const marker = flags[F_RILED];
  if (!isDict(marker)) return;
  const owner = gint(u.owner, 0);
  const armyWaaagh = famWaaaghActive(work, owner) && unitHasWaaaghAbility(u);
  for (const f of marker.set ?? []) {
    const fs = gstr(f);
    if (armyWaaagh && (fs === 'waaagh_active' || fs === 'effect_advance_and_charge' || fs === 'effect_invuln')) continue;
    if (fs === 'effect_invuln') {
      if (gstr(flags.effect_invuln_source ?? '').startsWith('Riled up')) {
        delete flags.effect_invuln;
        delete flags.effect_invuln_source;
      }
      continue;
    }
    if (fs === 'ork11e_riled_up' && gbool(flags.ork11e_dread_power ?? false)) continue;
    delete flags[fs];
  }
  delete flags[F_RILED];
}

// --- healing (:1197-1257) --------------------------------------------------------

/** OrkAbilities11e.heal_diffs(unit_id, amount): {diffs, healed, revived}. */
export function healDiffs(state: Dict, unitId: string, amount: number): { diffs: Change[]; healed: number; revived: number } {
  const diffs: Change[] = [];
  let healed = 0;
  let revived = 0;
  const sim = new Map<string, { alive: boolean; cw: number }>();
  const comps = attachedGroupIds(state, unitId);
  const st0 = (m: Dict): { alive: boolean; cw: number } => ({ alive: gbool(m.alive ?? true), cw: gint(m.current_wounds ?? m.wounds ?? 1) });
  for (let i = 0; i < amount; i++) {
    let done = false;
    outer: for (const gid of comps) {
      const models: Dict[] = unit(state, gid).models ?? [];
      for (let idx = 0; idx < models.length; idx++) {
        const key = `${gid}:${idx}`;
        const m = models[idx];
        const st = sim.get(key) ?? st0(m);
        if (st.alive && st.cw < gint(m.wounds ?? 1)) {
          st.cw += 1;
          sim.set(key, st);
          healed += 1;
          done = true;
          break outer;
        }
      }
    }
    if (done) continue;
    outer2: for (const gid of comps) {
      const models: Dict[] = unit(state, gid).models ?? [];
      for (let idx = 0; idx < models.length; idx++) {
        const key = `${gid}:${idx}`;
        const m = models[idx];
        const st = sim.get(key) ?? st0(m);
        if (!st.alive && !gbool(m.ork11e_never_revive ?? false)) {
          st.alive = true;
          st.cw = 1;
          sim.set(key, st);
          revived += 1;
          done = true;
          break outer2;
        }
      }
    }
    if (!done) break;
  }
  for (const [key, st] of sim) {
    const cut = key.lastIndexOf(':');
    const gid = key.slice(0, cut);
    const idx = key.slice(cut + 1);
    diffs.push({ op: 'set', path: `units.${gid}.models.${idx}.current_wounds`, value: st.cw } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.models.${idx}.alive`, value: st.alive } as Change);
  }
  return { diffs, healed, revived };
}

export function unitWoundsLost(state: Dict, unitId: string): number {
  let lost = 0;
  for (const gid of attachedGroupIds(state, unitId)) {
    for (const m of unit(state, gid).models ?? []) {
      if (gbool(m.alive ?? true)) lost += Math.max(0, gint(m.wounds ?? 1) - gint(m.current_wounds ?? m.wounds ?? 1));
      else lost += 1;
    }
  }
  return lost;
}

// --- expiry (:1282-1379) -------------------------------------------------------------

const PHASE_SCOPED = [F_AMMO_RUNTS, F_BOSS_AMMO_RUNT, F_PULSA_TARGET, F_ROKKIT_CHARGE, F_WARPATH, F_SHOKK_BOOSTA];
const END_OF_TURN = [F_FOUND_EM, F_NO_OVERWATCH, F_BUSTED, F_BEASTSCENT];

/**
 * OrkAbilities11e.on_command_phase_exit (Crude Surgery heals at the end of the
 * Command phase), in place on `work`. The heal applies through GameState
 * mid-transition in Godot; here it is part of the transition's diffs.
 */
function onCommandPhaseExitInPlace(work: Dict, player: number, env?: HookEnv): void {
  for (const uid of Object.keys(units(work))) {
    const u = unit(work, uid);
    if (gint(u.owner, 0) !== player || !has(work, u, 'crude_surgery') || !isOnBattlefield(u)) continue;
    if (usedThisPhase(work, uid, 'crude_surgery') || unitWoundsLost(work, uid) <= 0) continue;
    const hd = healDiffs(work, uid, 3);
    if (hd.diffs.length > 0) {
      applyInPlace(work, hd.diffs);
      applyInPlace(work, [useDiff(work, uid, 'crude_surgery')]);
    }
    if (env) gameLog(env.ctx, player, `Crude Surgery: ${unitName(work, uid)} heals ${hd.healed + hd.revived} wound(s)`); // _event_log (GameEventLog)
  }
}

/** Write set-diffs of units.<id>.… paths straight into `work` (GameState.apply_state_changes on the copy). */
export function applyInPlace(work: Dict, diffs: readonly Change[]): void {
  for (const d of diffs) {
    const parts = String(d.path).split('.');
    let o: any = work;
    for (let i = 0; i < parts.length - 1; i++) {
      const k = Array.isArray(o) ? Number(parts[i]) : parts[i];
      if (o[k] === undefined || o[k] === null) o[k] = {};
      o = o[k];
    }
    const last = Array.isArray(o) ? Number(parts[parts.length - 1]) : parts[parts.length - 1];
    if (d.op === 'remove') {
      if (Array.isArray(o)) o.splice(last as number, 1);
      else delete o[last];
    } else o[last] = cloneValue(d.value);
  }
}

function clearEngineGrants(flags: Dict): void {
  const e = flags[F_ENGINE];
  if (!isDict(e)) return;
  for (const f of e.set ?? []) delete flags[gstr(f)];
}

/**
 * The units onPhaseTransitionInPlace can write (a superset; perf: the hook's
 * copy + diff is limited to them, common.inPlaceDiffsOn): every unit with an
 * Ork flag (ork11e_*: the expiries, riled up, engine grants, Fight On Death,
 * the enhancements' markers), and every component of the attached group of a
 * unit carrying Crude Surgery (heal + use), Waaagh! Effigy / Super Runts
 * (riled up), One Last Kill (Fight On Death) or the Mekwaaagh! Mastermind /
 * Surly as a Squiggoth enhancement (by printed name, whatever the
 * detachment). Exactness: ork-transition-touchable.test.ts.
 */
export function transitionTouchable(state: Dict): Set<string> {
  const out = new Set<string>();
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    const flags = u.flags;
    if (isDict(flags)) {
      for (const k of Object.keys(flags)) {
        if (k.startsWith('ork11e')) {
          out.add(uid);
          break;
        }
      }
    }
    let holder = false;
    for (const ab of dictOr(u.meta).abilities ?? []) {
      if (TOUCH_ABILITIES.has(fold(abilityName(ab)))) {
        holder = true;
        break;
      }
    }
    if (!holder) {
      for (const e of dictOr(u.meta).enhancements ?? []) {
        const n = typeof e === 'string' ? e : isDict(e) ? gstr(e.name ?? '') : '';
        if (n !== '' && TOUCH_ENHANCEMENTS.has(fold(n))) {
          holder = true;
          break;
        }
      }
    }
    if (holder) {
      out.add(uid);
      for (const gid of attachedGroupIds(state, uid)) out.add(gid);
    }
  }
  return out;
}
const TOUCH_ABILITIES = new Set(['crude_surgery', 'waaagh_effigy', 'super_runts', 'one_last_kill'].map((s) => ABILITY_NAMES[s]).filter((n) => n !== undefined && n !== ''));
const TOUCH_ENHANCEMENTS = new Set(['mekwaaagh_mastermind', 'surly_as_a_squiggoth'].map((s) => ENHANCEMENT_NAMES[s]).filter((n) => n !== undefined && n !== ''));

/**
 * OrkAbilities11e.on_phase_transition(old_phase, new_phase), in place on
 * `work` (state with a private copy of units). Then _apply_permanent_states
 * and OrkEnhancements11e.on_phase_transition, as in Godot.
 */
export function onPhaseTransitionInPlace(work: Dict, oldPhase: number, newPhase: number, env?: HookEnv): void {
  const all = units(work);
  const active = activePlayer(work);
  const tk = turnKey(work);
  if (oldPhase === PH.COMMAND && newPhase !== PH.COMMAND) onCommandPhaseExitInPlace(work, active, env);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    const flags = dictOr(u.flags);
    if (Object.keys(flags).length === 0) continue;
    for (const f of PHASE_SCOPED) {
      if (Object.prototype.hasOwnProperty.call(flags, f)) {
        const v = flags[f];
        if (f === F_ROKKIT_CHARGE && isDict(v) && gbool(v.set_hazardous ?? false)) delete flags.effect_grant_hazardous_melee;
        delete flags[f];
      }
    }
    // One Last Kill's Fight On Death marker lasts the Fight phase.
    if (oldPhase === PH.FIGHT && newPhase !== PH.FIGHT && gstr(flags[F_FOD_SOURCE] ?? '') === 'One Last Kill') {
      delete flags[F_FOD_MODE];
      delete flags[F_FOD_SOURCE];
    }
    if (newPhase === PH.COMMAND) {
      for (const f of END_OF_TURN) delete flags[f];
      for (const f of [F_SQUIG_COVERED, F_MADCAP, F_ENGINE]) {
        const v = flags[f];
        if (isDict(v) && gint(v.player, 0) === active) {
          if (f === F_ENGINE) clearEngineGrants(flags);
          delete flags[f];
        }
      }
      const bb = flags[F_BURNA_BOMBED];
      if (isDict(bb)) {
        if (gint(bb.player, 0) === active) bb.armed = true;
        else if (gbool(bb.armed ?? false)) delete flags[F_BURNA_BOMBED];
      }
      const riled = flags[F_RILED];
      if (isDict(riled) && gstr(riled.until ?? '') === 'start_of_your_next_turn' && gint(riled.player, 0) === active && gstr(riled.set_turn_key ?? '') !== tk) {
        clearRiledInPlace(work, uid);
      }
    }
    if (newPhase === PH.MOVEMENT) {
      const kw = flags[F_KNOW_WOTZ];
      if (isDict(kw) && gint(kw.player, 0) === active && gstr(kw.set_turn_key ?? '') !== tk) delete flags[F_KNOW_WOTZ];
    }
    if (gbool(flags[F_DA_JUMP_DS] ?? false) && gint(u.status, 0) !== 7) delete flags[F_DA_JUMP_DS];
  }
  applyPermanentStatesInPlace(work, newPhase);
  enhancementsOnPhaseTransition(work, oldPhase, newPhase, env);
}

/**
 * OrkAbilities11e._apply_permanent_states: Waaagh! Effigy / Super Runts
 * ("This unit is riled up") and One Last Kill (Fight On Death for Mozrog),
 * re-asserted at every phase start. In place on `work`; each unit's writes are
 * visible to the next unit's check, as in Godot.
 */
export function applyPermanentStatesInPlace(work: Dict, newPhase: number): void {
  const all = units(work);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (!isOnBattlefield(u) && !isEmbarked(u)) continue;
    if (has(work, u, 'waaagh_effigy') || has(work, u, 'super_runts')) {
      const src = has(work, u, 'waaagh_effigy') ? 'Waaagh! Effigy' : 'Super Runts';
      let need = false;
      for (const gid of group(work, uid)) {
        const g = unit(work, gid);
        if (!isRiledUp(g) || !isDict(dictOr(g.flags)[F_RILED])) need = true;
      }
      if (need) {
        for (const d of rileUpDiffs(work, uid, gint(u.owner, 0), 'permanent', src)) {
          const parts = String(d.path).split('.');
          const target = all[parts[1]];
          if (!isDict(target) || Object.keys(target).length === 0) continue;
          flagsOf(target)[parts[3]] = cloneValue(d.value);
        }
      }
    }
    if (newPhase === PH.FIGHT && has(work, u, 'one_last_kill')) {
      const flags = flagsOf(u);
      if (gstr(flags[F_FOD_MODE] ?? '') === '') {
        flags[F_FOD_MODE] = 'one_last_kill';
        flags[F_FOD_SOURCE] = 'One Last Kill';
      }
    }
  }
}

/** OrkAbilities11e.display(slug) (the ability's printed name; AIDecisionMaker reads it for its log lines). */
export { display } from './abilities-helpers.ts';

/** Reached a Godot path this port does not cover yet. */
export function orkUnported(site: string, detail = ''): never {
  return unported('3.2 Orks', site, detail);
}
