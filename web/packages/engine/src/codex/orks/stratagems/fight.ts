// OrkCodexFight.gd (1028 lines): Codex: Orks (11e) stratagems of the FIGHT
// group. Same handler API as the Godot group (see ../../dispatcher.ts); clear()
// returns the in-place erasures as diffs.
//
// Windows: unit_selected_to_fight (HIT 'EM HARDER, MOW 'EM DOWN, UNBRIDLED
// CARNAGE, ARMED TO DA TEEF), unit_selected_to_shoot (ARMED TO DA TEEF),
// enemy_targets_unit_fight (ORKS IS NEVER BEATEN, TOO ARROGANT TO DIE, CRAZED
// RAMPAGE: Fight On Death markers), fight_phase_end (KEEP IT RUNNIN' embark
// follow-up, INSTINCTIVE HUNTERS strategic_reserves follow-up).

import type { Change } from '../../../core/diff.ts';
import type { HookEnv } from '../../hooks.ts';
import type { CodexApplyResult, CodexStratagemGroup, CodexValidation } from '../../dispatcher.ts';
import { GROUPS } from '../stratagem-groups.ts';
import {
  activePlayer,
  attachedGroupIds,
  gbool,
  hasKeyword,
  headId,
  isOnBattlefield,
  isRiledUp,
  points,
  setFlagDiffs,
  targetEntry,
  unit,
  unitDistanceInchesById,
  unitName,
  units,
  withinInches,
} from '../../common.ts';
import {
  aliveM,
  arrOr,
  baseExtentPx,
  canEmbarkInto,
  dictOr,
  flagsOf,
  gf,
  gi,
  groupSelectedToFightThisPhase,
  gs,
  has,
  hasMeleeWeapons,
  isAttachedCharacter,
  isEmpty,
  isEngaged,
  isValidFloat,
  logError,
  logInfo,
  metaWeapons,
  modelInches,
  objectives,
  owner,
  placed,
  posOf,
  controllerOf,
  contested,
  inObjectiveRange,
} from './deps.ts';
import type { Dict } from './deps.ts';

const REG = GROUPS.find((g) => g.name === 'OrkCodexFight')!;

const FLAG_LETHAL_HITS_MELEE = 'effect_lethal_hits_melee';
const FLAG_HIT_EM_HARDER = 'ork11e_hit_em_harder';
const FLAG_MOW_EM_DOWN = 'ork11e_mow_em_down';
const FLAG_PLUS_ATTACKS_MELEE = 'ork11e_plus_attacks_melee';
const FLAG_UNBRIDLED_CARNAGE = 'ork11e_unbridled_carnage';
const FLAG_REROLL_HITS = 'effect_reroll_hits';
const FLAG_ARMED_TO_DA_TEEF = 'ork11e_armed_to_da_teef';
const FLAG_ARMED_TO_DA_TEEF_PREV = 'ork11e_armed_to_da_teef_prev';
const ATDT_VARIANT_NON_CRIT = 'non_crit';
const REROLL_SCOPE_NON_CRIT = 'non_crit';
const REROLL_RANK: { [k: string]: number } = { '': 0, ones: 1, failed: 2, all: 2, non_crit: 3 };
export const FLAG_FOD_MODE = 'ork11e_fod_mode';
export const FLAG_FOD_SOURCE = 'ork11e_fod_source';
export const FLAG_FOD_PENDING = 'ork11e_fod_pending';
export const FOD_PASS = 4;
const KIR_RANGE_INCHES = 6.0;
const IH_EDGE_INCHES = 6.0;

const ok = (): CodexValidation => ({ ok: true, reason: '' });
const no = (reason: string): CodexValidation => ({ ok: false, reason });
const csvOf = (strat: Dict): string => gs(strat?.csv_id ?? '');
const nameOf = (strat: Dict): string => gs(strat?.name ?? '?');
const ctxStr = (ctx: Dict, k: string): string => gs(ctx?.[k] ?? '');
/** GDScript str(Array) of strings: ["a", "b"]. */
const strArr = (a: readonly string[]): string => `[${a.map((s) => `"${s}"`).join(', ')}]`;

/** Common.erase_flags as remove diffs. */
export function eraseFlags(state: Dict, unitIds: readonly string[], flags: readonly string[]): Change[] {
  const out: Change[] = [];
  const all = units(state);
  for (const uid of unitIds) {
    const u = dictOr(all[uid]);
    if (isEmpty(u)) continue;
    const f = dictOr(u.flags);
    for (const k of flags) if (has(f, k)) out.push({ op: 'remove', path: `units.${uid}.flags.${k}` } as Change);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Shared checks
// ---------------------------------------------------------------------------

function selectedUnitTargets(env: HookEnv, strat: Dict, player: number, ctx: Dict): Dict[] {
  const uid = ctxStr(ctx, 'unit_id');
  if (uid === '') return [];
  if (!validate(env, strat, player, uid, ctx).ok) return [];
  return [targetEntry(env.state, uid)];
}

function targetedUnitTargets(env: HookEnv, strat: Dict, player: number, ctx: Dict): Dict[] {
  const out: Dict[] = [];
  const seen = new Set<string>();
  for (const raw of arrOr(ctx?.target_unit_ids)) {
    const tid = headId(env.state, gs(raw));
    if (seen.has(tid)) continue;
    seen.add(tid);
    if (!validate(env, strat, player, tid, ctx).ok) continue;
    if (groupSelectedToFightThisPhase(env.state, tid)) {
      logInfo(env, `OrkCodexFight: ${nameOf(strat)} not offered on ${tid} — it has already been selected to fight this phase`);
      continue;
    }
    out.push(targetEntry(env.state, tid));
  }
  return out;
}

function friendlyUnitCheck(env: HookEnv, name: string, player: number, id: string): CodexValidation {
  const u = unit(env.state, id);
  if (isEmpty(u)) return no(`${name} needs a target unit`);
  if (owner(u) !== player) return no(`${name} must target a unit from your army`);
  if (!isOnBattlefield(u, env.state)) return no(`${name}: that unit is not on the battlefield`);
  return ok();
}

function matchesSelectedUnit(env: HookEnv, id: string, ctx: Dict): boolean {
  const selected = ctxStr(ctx, 'unit_id');
  if (selected === '' || selected === id) return true;
  return attachedGroupIds(env.state, selected).includes(id);
}

export function groupHasKeyword(state: Dict, id: string, kw: string): boolean {
  for (const gid of attachedGroupIds(state, id)) if (hasKeyword(unit(state, gid), kw)) return true;
  return false;
}

function groupHasFlag(state: Dict, id: string, flag: string): boolean {
  for (const gid of attachedGroupIds(state, id)) if (gbool(flagsOf(unit(state, gid))[flag] ?? false)) return true;
  return false;
}

function groupIsEngaged(env: HookEnv, id: string): boolean {
  for (const gid of attachedGroupIds(env.state, id)) if (isOnBattlefield(unit(env.state, gid), env.state) && isEngaged(env, gid)) return true;
  return false;
}

export function groupRiledUp(state: Dict, id: string): boolean {
  for (const gid of attachedGroupIds(state, id)) if (isRiledUp(unit(state, gid))) return true;
  return false;
}

// ---------------------------------------------------------------------------
// HIT 'EM HARDER
// ---------------------------------------------------------------------------

function hitEmHarderTargets(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  if (windowId !== 'unit_selected_to_fight') return [];
  const uid = ctxStr(ctx, 'unit_id');
  if (!hitEmHarderValidate(env, player, uid, ctx).ok) return [];
  return [targetEntry(env.state, uid)];
}

function hitEmHarderValidate(env: HookEnv, player: number, id: string, ctx: Dict): CodexValidation {
  const u = unit(env.state, id);
  if (isEmpty(u)) return no("HIT 'EM HARDER needs a target unit");
  if (owner(u) !== player) return no("HIT 'EM HARDER must target a unit from your army");
  if (!hasKeyword(u, 'ORKS')) return no("HIT 'EM HARDER can only target an ORKS unit");
  if (!isOnBattlefield(u, env.state)) return no("HIT 'EM HARDER: that unit is not on the battlefield");
  const selected = ctxStr(ctx, 'unit_id');
  if (selected !== '' && selected !== id) return no("HIT 'EM HARDER must target the unit that was selected to fight");
  return ok();
}

function hitEmHarderApply(env: HookEnv, id: string): Change[] {
  const group = attachedGroupIds(env.state, id);
  const diffs = [...setFlagDiffs(group, FLAG_LETHAL_HITS_MELEE, true), ...setFlagDiffs(group, FLAG_HIT_EM_HARDER, true)];
  logInfo(env, `OrkCodexFight: HIT 'EM HARDER — melee attacks of ${strArr(group)} gain [LETHAL HITS] until the end of the phase`);
  return diffs;
}

// ---------------------------------------------------------------------------
// MOW 'EM DOWN / UNBRIDLED CARNAGE
// ---------------------------------------------------------------------------

function mowEmDownValidate(env: HookEnv, player: number, id: string, ctx: Dict): CodexValidation {
  const base = friendlyUnitCheck(env, "MOW 'EM DOWN", player, id);
  if (!base.ok) return base;
  if (!groupHasKeyword(env.state, id, 'ORKS') || !groupHasKeyword(env.state, id, 'VEHICLE')) return no("MOW 'EM DOWN can only target an ORKS VEHICLE unit");
  if (groupHasKeyword(env.state, id, 'WALKER')) return no("MOW 'EM DOWN cannot target a WALKER unit");
  if (!groupHasFlag(env.state, id, 'charged_this_turn')) return no("MOW 'EM DOWN: that unit has not made a charge move this turn");
  if (!matchesSelectedUnit(env, id, ctx)) return no("MOW 'EM DOWN must target the unit that was selected to fight");
  return ok();
}

function unbridledCarnageValidate(env: HookEnv, player: number, id: string, ctx: Dict): CodexValidation {
  const base = friendlyUnitCheck(env, 'UNBRIDLED CARNAGE', player, id);
  if (!base.ok) return base;
  if (!groupHasKeyword(env.state, id, 'BOYZ')) return no('UNBRIDLED CARNAGE can only target a BOYZ unit');
  if (!groupHasFlag(env.state, id, 'charged_this_turn')) return no('UNBRIDLED CARNAGE: that unit has not made a charge move this turn');
  if (!matchesSelectedUnit(env, id, ctx)) return no('UNBRIDLED CARNAGE must target the unit that was selected to fight');
  return ok();
}

// ---------------------------------------------------------------------------
// ARMED TO DA TEEF
// ---------------------------------------------------------------------------

function armedToDaTeefValidate(env: HookEnv, player: number, id: string, ctx: Dict): CodexValidation {
  const base = friendlyUnitCheck(env, 'ARMED TO DA TEEF', player, id);
  if (!base.ok) return base;
  if (!groupHasKeyword(env.state, id, 'MEGANOBZ') && !groupHasKeyword(env.state, id, 'NOBZ')) return no('ARMED TO DA TEEF can only target a MEGANOBZ or NOBZ unit');
  if (ctxStr(ctx, 'window_id') === 'unit_selected_to_shoot' && player !== activePlayer(env.state)) return no('ARMED TO DA TEEF can only be used in your own Shooting phase');
  if (!matchesSelectedUnit(env, id, ctx)) return no('ARMED TO DA TEEF must target the unit that was selected to attack');
  return ok();
}

function armedToDaTeefTargets(env: HookEnv, strat: Dict, player: number, windowId: string, ctx: Dict): Dict[] {
  const uid = ctxStr(ctx, 'unit_id');
  if (uid === '' || !validate(env, strat, player, uid, ctx).ok) return [];
  const extra: Dict = {};
  if (groupRiledUp(env.state, uid) && groupHasCritHitPayoff(env.state, uid, windowId === 'unit_selected_to_fight')) {
    extra.variants = [{ id: ATDT_VARIANT_NON_CRIT, label: 'Re-roll non-critical hits too (fish for 6s)', cp_cost: gi(strat?.cp_cost ?? 1) }];
  }
  return [targetEntry(env.state, uid, extra)];
}

function groupHasCritHitPayoff(state: Dict, id: string, melee: boolean): boolean {
  for (const gid of attachedGroupIds(state, id)) {
    const u = unit(state, gid);
    const flags = flagsOf(u);
    if (melee && (gbool(flags.effect_lethal_hits_melee ?? false) || gbool(flags.effect_sustained_hits_melee ?? false))) return true;
    if (!melee && (gbool(flags.effect_lethal_hits ?? false) || gbool(flags.effect_sustained_hits ?? false))) return true;
    for (const w of metaWeapons(u)) {
      const isMeleeW = gs(w.type ?? '').toLowerCase() === 'melee';
      if (isMeleeW !== melee) continue;
      const txt = `${gs(w.special_rules ?? '')} ${gs(w.abilities ?? '')}`.toLowerCase();
      if (txt.includes('lethal hits') || txt.includes('sustained hits')) return true;
    }
  }
  return false;
}

function armedToDaTeefApply(env: HookEnv, id: string, ctx: Dict): Change[] {
  const group = attachedGroupIds(env.state, id);
  const riled = groupRiledUp(env.state, id);
  let scope = 'ones';
  if (riled) scope = ctxStr(ctx, 'variant_id') === ATDT_VARIANT_NON_CRIT ? REROLL_SCOPE_NON_CRIT : 'all';
  const diffs: Change[] = [];
  for (const gid of group) {
    const existing = gs(flagsOf(unit(env.state, gid))[FLAG_REROLL_HITS] ?? '');
    let written = '';
    if (existing !== scope && (REROLL_RANK[scope] ?? 0) > (REROLL_RANK[existing] ?? 0)) {
      written = scope;
      diffs.push({ op: 'set', path: `units.${gid}.flags.${FLAG_REROLL_HITS}`, value: scope } as Change);
      if (existing !== '') diffs.push({ op: 'set', path: `units.${gid}.flags.${FLAG_ARMED_TO_DA_TEEF_PREV}`, value: existing } as Change);
    }
    diffs.push({ op: 'set', path: `units.${gid}.flags.${FLAG_ARMED_TO_DA_TEEF}`, value: written } as Change);
  }
  let what = 'hit rolls of 1';
  if (scope === 'all') what = 'every failed hit roll (riled up)';
  else if (scope === REROLL_SCOPE_NON_CRIT) what = 'every non-critical hit roll of its critical-hit weapons and every failed hit roll (riled up, fishing for 6s)';
  logInfo(env, `OrkCodexFight: ARMED TO DA TEEF — ${strArr(group)} re-roll ${what} until the end of the phase`);
  return diffs;
}

// ---------------------------------------------------------------------------
// Fight On Death (ORKS IS NEVER BEATEN / TOO ARROGANT TO DIE / CRAZED RAMPAGE)
// ---------------------------------------------------------------------------

function fodValidate(env: HookEnv, strat: Dict, player: number, id: string, ctx: Dict): CodexValidation {
  const sname = gs(strat?.name ?? '?');
  const base = friendlyUnitCheck(env, sname, player, id);
  if (!base.ok) return base;
  const st = env.state;
  switch (csvOf(strat)) {
    case 'orks-is-never-beaten-war-horde':
      if (!groupHasKeyword(st, id, 'ORKS')) return no(`${sname} can only target an ORKS unit`);
      if (groupHasKeyword(st, id, 'TITANIC')) return no(`${sname} cannot target a TITANIC unit`);
      break;
    case 'too-arrogant-to-die-bully-boyz':
      if (!groupHasKeyword(st, id, 'MEGANOBZ') && !groupHasKeyword(st, id, 'NOBZ')) return no(`${sname} can only target a MEGANOBZ or NOBZ unit`);
      break;
    case 'crazed-rampage-dread-mob':
      if (!groupHasKeyword(st, id, 'ORKS') || !groupHasKeyword(st, id, 'WALKER')) return no(`${sname} can only target an ORKS WALKER unit`);
      if (groupHasKeyword(st, id, 'TITANIC')) return no(`${sname} cannot target a TITANIC unit`);
      break;
  }
  const targeted = ctx?.target_unit_ids;
  if (Array.isArray(targeted) && targeted.length > 0) {
    let hit = false;
    for (const tid of targeted) {
      if (headId(st, gs(tid)) === headId(st, id)) {
        hit = true;
        break;
      }
    }
    if (!hit) return no(`${sname} must target a unit that the enemy unit is attacking`);
  }
  return ok();
}

function fodApply(env: HookEnv, strat: Dict, id: string): Change[] {
  const group = attachedGroupIds(env.state, id);
  const mode = csvOf(strat) === 'crazed-rampage-dread-mob' ? 'deff_dread' : 'riled_up';
  const sname = gs(strat?.name ?? '?');
  const diffs = [...setFlagDiffs(group, FLAG_FOD_MODE, mode), ...setFlagDiffs(group, FLAG_FOD_SOURCE, sname)];
  logInfo(env, `OrkCodexFight: ${sname} — models of ${strArr(group)} destroyed before the unit is selected to fight roll a D6 (${mode === 'deff_dread' ? '+3 if DEFF DREAD' : '+1 if riled up'}): 4+ = not removed until it has fought / the end of the phase`);
  return diffs;
}

/** OrkCodexFight.fod_roll_modifier(unit_id) -> {mod, note} (FightPhase._ork11e_fod_intercept). */
export function fodRollModifier(state: Dict, unitId: string): { mod: number; note: string } {
  const mode = gs(flagsOf(unit(state, unitId))[FLAG_FOD_MODE] ?? '');
  if (mode === 'one_last_kill') return { mod: FOD_PASS - 2, note: 'One Last Kill (2+)' };
  if (mode === 'deff_dread') {
    if (groupHasKeyword(state, unitId, 'DEFF DREAD')) return { mod: 3, note: '+3 DEFF DREAD' };
    return { mod: 0, note: 'no DEFF DREAD' };
  }
  if (groupRiledUp(state, unitId)) return { mod: 1, note: '+1 riled up' };
  return { mod: 0, note: 'not riled up' };
}

/** OrkCodexFight.fod_roll_modifier_for_mode (AI scoring before the flag is set). */
export function fodRollModifierForMode(state: Dict, csvId: string, unitId: string): number {
  if (csvId === 'crazed-rampage-dread-mob') return groupHasKeyword(state, unitId, 'DEFF DREAD') ? 3 : 0;
  return groupRiledUp(state, unitId) ? 1 : 0;
}

// ---------------------------------------------------------------------------
// KEEP IT RUNNIN'
// ---------------------------------------------------------------------------

function keepItRunninTargets(env: HookEnv, player: number): Dict[] {
  const out: Dict[] = [];
  for (const uid of Object.keys(units(env.state))) {
    if (owner(unit(env.state, uid)) !== player) continue;
    if (isAttachedCharacter(unit(env.state, uid))) continue;
    const check = keepItRunninUnitCheck(env, player, uid);
    if (!check.ok) continue;
    const transports = check.transports;
    const extra: Dict = {};
    if (transports.length === 1) {
      extra.label = `${unitName(env.state, uid)} → ${unitName(env.state, transports[0])}`;
    } else {
      extra.secondary = {
        kind: 'unit',
        prompt: `Embark ${unitName(env.state, uid)} within which TRANSPORT?`,
        options: transports.map((tid) => ({ id: tid, label: unitName(env.state, tid) })),
      };
    }
    out.push(targetEntry(env.state, uid, extra));
  }
  return out;
}

function keepItRunninUnitCheck(env: HookEnv, player: number, id: string): { ok: boolean; reason: string; transports: string[] } {
  const base = friendlyUnitCheck(env, "KEEP IT RUNNIN'", player, id);
  if (!base.ok) return { ok: false, reason: gs(base.reason), transports: [] };
  if (isAttachedCharacter(unit(env.state, id))) return { ok: false, reason: "KEEP IT RUNNIN': select the Attached unit's bodyguard", transports: [] };
  if (!groupHasKeyword(env.state, id, 'ORKS') || !groupHasKeyword(env.state, id, 'INFANTRY')) return { ok: false, reason: "KEEP IT RUNNIN' can only target an ORKS INFANTRY unit", transports: [] };
  if (groupIsEngaged(env, id)) return { ok: false, reason: "KEEP IT RUNNIN' can only target an unengaged unit", transports: [] };
  if (!groupHasFlag(env.state, id, 'was_eligible_to_fight')) return { ok: false, reason: "KEEP IT RUNNIN': that unit was not eligible to fight this phase", transports: [] };
  const transports = keepItRunninTransports(env, player, id);
  if (transports.length === 0) return { ok: false, reason: 'KEEP IT RUNNIN\': no friendly TRANSPORT it can embark within is wholly within 6"', transports: [] };
  return { ok: true, reason: '', transports };
}

function keepItRunninTransports(env: HookEnv, player: number, id: string): string[] {
  const found: Array<{ id: string; d: number }> = [];
  for (const tid of Object.keys(units(env.state))) {
    if (tid === id) continue;
    const t = unit(env.state, tid);
    if (owner(t) !== player || !has(t, 'transport_data')) continue;
    if (!isOnBattlefield(t, env.state)) continue;
    if (!canEmbarkInto(env, id, tid)) continue;
    const far = groupFarthestInches(env.state, id, tid);
    if (far <= KIR_RANGE_INCHES + 0.001) found.push({ id: tid, d: unitDistanceInchesById(env.state, id, tid) });
  }
  // StableSort.sort: ties keep their input order (JS sort is stable).
  found.sort((a, b) => (a.d < b.d ? -1 : b.d < a.d ? 1 : 0));
  return found.map((e) => e.id);
}

function groupFarthestInches(state: Dict, id: string, otherId: string): number {
  const other = unit(state, otherId);
  let worst = 0.0;
  let any = false;
  for (const gid of attachedGroupIds(state, id)) {
    for (const m of arrOr(unit(state, gid).models)) {
      if (!aliveM(m) || !placed(m)) continue;
      any = true;
      let best = Infinity;
      for (const om of arrOr(other.models)) {
        if (!aliveM(om) || !placed(om)) continue;
        best = Math.min(best, modelInches(dictOr(m), dictOr(om)));
      }
      const extentIn = 2.0 * (baseExtentPx(dictOr(m)) / 40.0);
      worst = Math.max(worst, best + extentIn);
    }
  }
  return any ? worst : Infinity;
}

function keepItRunninValidate(env: HookEnv, player: number, id: string, ctx: Dict): CodexValidation {
  const check = keepItRunninUnitCheck(env, player, id);
  if (!check.ok) return no(check.reason);
  const chosen = gs(ctx?.secondary_id ?? ctx?.transport_id ?? '');
  if (chosen !== '' && !check.transports.includes(chosen)) return no(`KEEP IT RUNNIN': ${unitName(env.state, id)} cannot embark within ${unitName(env.state, chosen)}`);
  return ok();
}

function keepItRunninApply(env: HookEnv, id: string, ctx: Dict): CodexApplyResult {
  const player = owner(unit(env.state, id));
  let transport = gs(ctx?.secondary_id ?? ctx?.transport_id ?? '');
  if (transport === '') {
    const transports = keepItRunninTransports(env, player, id);
    transport = transports.length > 0 ? transports[0] : '';
  }
  if (transport === '') {
    logError(env, `OrkCodexFight: KEEP IT RUNNIN' — no TRANSPORT for ${id} at apply time`);
    return [];
  }
  logInfo(env, `OrkCodexFight: KEEP IT RUNNIN' — ${id} embarks within ${transport} (embark follow-up)`);
  return { diffs: [], followup: { type: 'embark', unit_id: id, transport_id: transport } };
}

// ---------------------------------------------------------------------------
// INSTINCTIVE HUNTERS
// ---------------------------------------------------------------------------

function instinctiveHuntersTargets(env: HookEnv, player: number, ctx: Dict): Dict[] {
  const out: Dict[] = [];
  for (const uid of Object.keys(units(env.state))) {
    const u = unit(env.state, uid);
    if (owner(u) !== player || isAttachedCharacter(u)) continue;
    if (instinctiveHuntersValidate(env, player, uid, ctx).ok) out.push(targetEntry(env.state, uid));
  }
  return out;
}

function instinctiveHuntersValidate(env: HookEnv, player: number, id: string, _ctx: Dict): CodexValidation {
  const base = friendlyUnitCheck(env, 'INSTINCTIVE HUNTERS', player, id);
  if (!base.ok) return base;
  if (!groupHasKeyword(env.state, id, 'BEAST SNAGGA')) return no('INSTINCTIVE HUNTERS can only target a BEAST SNAGGA unit');
  if (groupIsEngaged(env, id)) return no('INSTINCTIVE HUNTERS can only target an unengaged unit');
  if (groupEdgeDistanceInches(env.state, id) > IH_EDGE_INCHES + 0.001) return no('INSTINCTIVE HUNTERS: that unit is not within 6" of a battlefield edge');
  return ok();
}

function groupEdgeDistanceInches(state: Dict, id: string): number {
  const size = dictOr(dictOr(state.board).size);
  const wIn = gf(size.width ?? 44.0);
  const hIn = gf(size.height ?? 60.0);
  let best = Infinity;
  for (const gid of attachedGroupIds(state, id)) {
    for (const m of arrOr(unit(state, gid).models)) {
      if (!aliveM(m) || !placed(m)) continue;
      const p = posOf(dictOr(m));
      // Vector2 / float: float32 per component.
      const px = Math.fround(p.x / 40.0);
      const py = Math.fround(p.y / 40.0);
      const r = baseExtentPx(dictOr(m)) / 40.0;
      const d = Math.min(Math.min(px - r, wIn - px - r), Math.min(py - r, hIn - py - r));
      best = Math.min(best, Math.max(d, 0.0));
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// AI scoring
// ---------------------------------------------------------------------------

function meleeOffenseScore(env: HookEnv, id: string): number {
  const u = unit(env.state, id);
  if (isEmpty(u) || !hasMeleeWeapons(env, id)) return 0.0;
  if (!isEngaged(env, id)) return 0.0;
  let alive = 0;
  for (const m of arrOr(u.models)) if (aliveM(m)) alive += 1;
  let score = 1.0 + Math.min(alive * 0.25, 2.5);
  if (points(u) >= 100) score += 0.5;
  if (hasKeyword(u, 'CHARACTER')) score += 0.5;
  return score;
}

function rangedOffenseScore(env: HookEnv, id: string): number {
  const u = unit(env.state, id);
  if (isEmpty(u)) return 0.0;
  let hasRanged = false;
  for (const w of metaWeapons(u)) {
    if (gs(w.type ?? '').toLowerCase() === 'ranged') {
      hasRanged = true;
      break;
    }
  }
  if (!hasRanged) return 0.0;
  let alive = 0;
  for (const m of arrOr(u.models)) if (aliveM(m)) alive += 1;
  let score = 1.0 + Math.min(alive * 0.25, 2.5);
  if (groupRiledUp(env.state, id)) score += 0.5;
  return score;
}

function engagedWithUnitOfSize(env: HookEnv, id: string, minModels: number): boolean {
  const own = owner(unit(env.state, id));
  const all = units(env.state);
  for (const oid of Object.keys(all)) {
    const o = dictOr(all[oid]);
    if (owner(o) === own || !isOnBattlefield(o, env.state)) continue;
    let alive = 0;
    for (const m of arrOr(o.models)) if (aliveM(m)) alive += 1;
    if (alive >= minModels && withinInches(env.state, id, oid, 2.0)) return true;
  }
  return false;
}

/** OrkCodexFight._num. */
export function num(v: unknown, fallback: number): number {
  if (typeof v === 'number') return v;
  const s = gs(v).trim();
  if (isValidFloat(s)) return gf(s);
  if (s.toUpperCase().startsWith('D6')) return 3.5;
  if (s.toUpperCase().startsWith('D3')) return 2.0;
  return fallback;
}

function fodDefenseScore(env: HookEnv, csvId: string, id: string, attackerId: string): number {
  const st = env.state;
  const u = unit(st, id);
  if (isEmpty(u) || !hasMeleeWeapons(env, id)) return 0.0;
  if (groupHasFlag(st, id, 'has_fought')) return 0.0;
  let alive = 0;
  let woundsTotal = 0.0;
  let swingTotal = 0.0;
  for (const gid of attachedGroupIds(st, id)) {
    const du = unit(st, gid);
    let duBestA = 1.0;
    for (const w of metaWeapons(du)) if (gs(w.type ?? '').toLowerCase() === 'melee') duBestA = Math.max(duBestA, num(w.attacks ?? 1, 1.0));
    for (const m of arrOr(du.models).map(dictOr)) {
      if (aliveM(m) && gi(m.current_wounds ?? m.wounds ?? 1) > 0) {
        alive += 1;
        woundsTotal += gf(m.wounds ?? 1);
        swingTotal += duBestA;
      }
    }
  }
  if (alive <= 0) return 0.0;
  let expected = 0.0;
  for (const gid of attachedGroupIds(st, attackerId)) {
    const a = unit(st, gid);
    let bestA = 0.0;
    let bestD = 1.0;
    for (const w of metaWeapons(a)) {
      if (gs(w.type ?? '').toLowerCase() !== 'melee') continue;
      bestA = Math.max(bestA, num(w.attacks ?? 2, 2.0));
      bestD = Math.max(bestD, num(w.damage ?? 1, 1.0));
    }
    for (const m of arrOr(a.models)) if (aliveM(m)) expected += bestA * 0.6 * 0.55 * 0.6 * bestD;
  }
  const avgW = woundsTotal / alive;
  const destroyed = Math.min(alive, expected / Math.max(1.0, avgW));
  const mod = fodRollModifierForMode(st, csvId, id);
  const passChance = Math.min(Math.max((7 - (FOD_PASS - mod)) / 6.0, 0.0), 1.0);
  const swing = Math.max(0.5, (swingTotal / alive) * 0.5);
  return destroyed * passChance * swing;
}

function repositionUtilityScore(env: HookEnv, id: string, player: number): number {
  if (unitHoldsObjective(env.state, id, player)) return 0.0;
  const all = units(env.state);
  for (const oid of Object.keys(all)) {
    const o = dictOr(all[oid]);
    if (owner(o) === player || !isOnBattlefield(o, env.state)) continue;
    if (withinInches(env.state, id, oid, 12.0)) return 2.5;
  }
  return 0.5;
}

function unitHoldsObjective(state: Dict, id: string, player: number): boolean {
  for (const obj of objectives(state)) {
    const oid = gs(obj.id ?? '');
    if (oid === '') continue;
    const controller = controllerOf(state, oid);
    const isContested = contested(state, oid);
    if (controller !== player && !isContested) continue;
    for (const gid of attachedGroupIds(state, id)) {
      for (const m of arrOr(unit(state, gid).models)) {
        if (!aliveM(m) || !placed(m)) continue;
        if (inObjectiveRange(state, dictOr(m), obj)) return true;
      }
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Handler API
// ---------------------------------------------------------------------------

function eligibleTargets(env: HookEnv, strat: Dict, player: number, windowId: string, ctx: Dict): Dict[] {
  switch (csvOf(strat)) {
    case 'hit-em-harder-war-horde':
      return hitEmHarderTargets(env, player, windowId, ctx);
    case 'mow-em-down-war-horde':
    case 'unbridled-carnage-green-tide':
      if (windowId !== 'unit_selected_to_fight') return [];
      return selectedUnitTargets(env, strat, player, ctx);
    case 'armed-to-da-teef-bully-boyz':
      if (windowId !== 'unit_selected_to_fight' && windowId !== 'unit_selected_to_shoot') return [];
      return armedToDaTeefTargets(env, strat, player, windowId, ctx);
    case 'orks-is-never-beaten-war-horde':
    case 'too-arrogant-to-die-bully-boyz':
    case 'crazed-rampage-dread-mob':
      if (windowId !== 'enemy_targets_unit_fight') return [];
      return targetedUnitTargets(env, strat, player, ctx);
    case 'keep-it-runnin-blitz-brigade':
      if (windowId !== 'fight_phase_end') return [];
      return keepItRunninTargets(env, player);
    case 'instinctive-hunters-da-big-hunt':
      if (windowId !== 'fight_phase_end') return [];
      return instinctiveHuntersTargets(env, player, ctx);
  }
  return [];
}

function validate(env: HookEnv, strat: Dict, player: number, id: string, ctx: Dict): CodexValidation {
  switch (csvOf(strat)) {
    case 'hit-em-harder-war-horde':
      return hitEmHarderValidate(env, player, id, ctx);
    case 'mow-em-down-war-horde':
      return mowEmDownValidate(env, player, id, ctx);
    case 'unbridled-carnage-green-tide':
      return unbridledCarnageValidate(env, player, id, ctx);
    case 'armed-to-da-teef-bully-boyz':
      return armedToDaTeefValidate(env, player, id, ctx);
    case 'orks-is-never-beaten-war-horde':
    case 'too-arrogant-to-die-bully-boyz':
    case 'crazed-rampage-dread-mob':
      return fodValidate(env, strat, player, id, ctx);
    case 'keep-it-runnin-blitz-brigade':
      return keepItRunninValidate(env, player, id, ctx);
    case 'instinctive-hunters-da-big-hunt':
      return instinctiveHuntersValidate(env, player, id, ctx);
  }
  return no(`${nameOf(strat)} is not yet mechanically implemented`);
}

function apply(env: HookEnv, strat: Dict, id: string, ctx: Dict): CodexApplyResult {
  switch (csvOf(strat)) {
    case 'hit-em-harder-war-horde':
      return hitEmHarderApply(env, id);
    case 'mow-em-down-war-horde': {
      const group = attachedGroupIds(env.state, id);
      logInfo(env, `OrkCodexFight: MOW 'EM DOWN — melee attacks of ${strArr(group)} gain [CLEAVE 1] (or +1 to an existing [CLEAVE]) until the end of the phase`);
      return setFlagDiffs(group, FLAG_MOW_EM_DOWN, true);
    }
    case 'unbridled-carnage-green-tide': {
      const group = attachedGroupIds(env.state, id);
      logInfo(env, `OrkCodexFight: UNBRIDLED CARNAGE — melee attacks of ${strArr(group)} have +1 A until the end of the phase`);
      return [...setFlagDiffs(group, FLAG_PLUS_ATTACKS_MELEE, 1), ...setFlagDiffs(group, FLAG_UNBRIDLED_CARNAGE, true)];
    }
    case 'armed-to-da-teef-bully-boyz':
      return armedToDaTeefApply(env, id, ctx);
    case 'orks-is-never-beaten-war-horde':
    case 'too-arrogant-to-die-bully-boyz':
    case 'crazed-rampage-dread-mob':
      return fodApply(env, strat, id);
    case 'keep-it-runnin-blitz-brigade':
      return keepItRunninApply(env, id, ctx);
    case 'instinctive-hunters-da-big-hunt':
      logInfo(env, `OrkCodexFight: INSTINCTIVE HUNTERS — ${id} is placed in strategic reserves (strategic_reserves follow-up)`);
      return { diffs: [], followup: { type: 'strategic_reserves', unit_id: id } };
  }
  logError(env, `OrkCodexFight: apply() called for unimplemented ${gs(strat?.csv_id ?? '?')}`);
  return [];
}

function clear(env: HookEnv, strat: Dict, unitId: string): Change[] {
  const st = env.state;
  switch (csvOf(strat)) {
    case 'hit-em-harder-war-horde': {
      const group = attachedGroupIds(st, unitId);
      logInfo(env, `OrkCodexFight: HIT 'EM HARDER expired — cleared melee [LETHAL HITS] on ${strArr(group)}`);
      return eraseFlags(st, group, [FLAG_LETHAL_HITS_MELEE, FLAG_HIT_EM_HARDER]);
    }
    case 'mow-em-down-war-horde': {
      const group = attachedGroupIds(st, unitId);
      logInfo(env, `OrkCodexFight: MOW 'EM DOWN expired — cleared melee [CLEAVE] bonus on ${strArr(group)}`);
      return eraseFlags(st, group, [FLAG_MOW_EM_DOWN]);
    }
    case 'unbridled-carnage-green-tide': {
      const group = attachedGroupIds(st, unitId);
      logInfo(env, `OrkCodexFight: UNBRIDLED CARNAGE expired — cleared melee +1 A on ${strArr(group)}`);
      return eraseFlags(st, group, [FLAG_PLUS_ATTACKS_MELEE, FLAG_UNBRIDLED_CARNAGE]);
    }
    case 'armed-to-da-teef-bully-boyz': {
      const group = attachedGroupIds(st, unitId);
      const out: Change[] = [];
      for (const gid of group) {
        const u = unit(st, gid);
        if (!has(u, 'flags') || !has(dictOr(u.flags), FLAG_ARMED_TO_DA_TEEF)) continue;
        const flags = dictOr(u.flags);
        const p = (k: string): string => `units.${gid}.flags.${k}`;
        const written = gs(flags[FLAG_ARMED_TO_DA_TEEF] ?? '');
        if (written !== '' && gs(flags[FLAG_REROLL_HITS] ?? '') === written) {
          const prev = gs(flags[FLAG_ARMED_TO_DA_TEEF_PREV] ?? '');
          if (prev !== '') out.push({ op: 'set', path: p(FLAG_REROLL_HITS), value: prev } as Change);
          else if (has(flags, FLAG_REROLL_HITS)) out.push({ op: 'remove', path: p(FLAG_REROLL_HITS) } as Change);
        }
        out.push({ op: 'remove', path: p(FLAG_ARMED_TO_DA_TEEF) } as Change);
        if (has(flags, FLAG_ARMED_TO_DA_TEEF_PREV)) out.push({ op: 'remove', path: p(FLAG_ARMED_TO_DA_TEEF_PREV) } as Change);
      }
      logInfo(env, `OrkCodexFight: ARMED TO DA TEEF expired — cleared hit re-rolls on ${strArr(group)}`);
      return out;
    }
    case 'orks-is-never-beaten-war-horde':
    case 'too-arrogant-to-die-bully-boyz':
    case 'crazed-rampage-dread-mob': {
      const group = attachedGroupIds(st, unitId);
      logInfo(env, `OrkCodexFight: ${nameOf(strat)} expired on ${strArr(group)}`);
      return eraseFlags(st, group, [FLAG_FOD_MODE, FLAG_FOD_SOURCE]);
    }
  }
  return [];
}

function aiScore(env: HookEnv, strat: Dict, player: number, id: string, windowId: string, ctx: Dict): number {
  switch (csvOf(strat)) {
    case 'hit-em-harder-war-horde':
    case 'unbridled-carnage-green-tide':
      return meleeOffenseScore(env, id);
    case 'mow-em-down-war-horde': {
      let s = meleeOffenseScore(env, id);
      if (s > 0.0 && engagedWithUnitOfSize(env, id, 5)) s += 0.5;
      return s;
    }
    case 'armed-to-da-teef-bully-boyz':
      return windowId === 'unit_selected_to_shoot' ? rangedOffenseScore(env, id) : meleeOffenseScore(env, id);
    case 'orks-is-never-beaten-war-horde':
    case 'too-arrogant-to-die-bully-boyz':
    case 'crazed-rampage-dread-mob':
      return fodDefenseScore(env, csvOf(strat), id, ctxStr(ctx, 'attacker_unit_id'));
    case 'keep-it-runnin-blitz-brigade':
    case 'instinctive-hunters-da-big-hunt':
      return repositionUtilityScore(env, id, player);
  }
  return 0.0;
}

export const FIGHT_GROUP: CodexStratagemGroup = {
  ...REG,
  // Every row Godot implements is ported (dispatcher guard: a Godot-implemented row missing here raises UnportedRuleError).
  ported: ["hit-em-harder-war-horde", "mow-em-down-war-horde", "unbridled-carnage-green-tide", "armed-to-da-teef-bully-boyz", "orks-is-never-beaten-war-horde", "too-arrogant-to-die-bully-boyz", "crazed-rampage-dread-mob", "keep-it-runnin-blitz-brigade", "instinctive-hunters-da-big-hunt"],
  eligibleTargets,
  validate,
  apply,
  clear,
  variantCpCost: () => -1,
  allowsBattleShockedTarget: () => false,
  aiScore,
};

/** Shared with the other groups. */
export { unitDistanceInchesById };
