// FightPhase kill detection (FightPhase.gd:384-558) and the Fight On Death
// mechanic's engine sites (FightPhase.gd:3056-3221: _ork11e_fod_intercept,
// _ork11e_fod_remove, _ork11e_fod_remove_all).
//
// The cascade itself is session Q's ONE kill scan (src/damage/destruction.ts,
// the Fight variant: no re-report of a revived unit, FOD intercept on the
// Deadly Demise diffs).
//
// HASH TIMING (Godot, FightPhase.gd:372-382): FightPhase.execute_action runs
// _check_kill_diffs on the action's changes AFTER super.execute_action
// returned — i.e. after BasePhase emitted action_taken, which is where the
// replay bundle records the action's hash. So kill credit, secondary kill
// reports, transport destruction and Deadly Demise of an action land after
// its hash point (bundle: in the NEXT step's diffs). The engine reproduces
// that through PhaseHandler.afterAction (core pipeline, after action_taken).
//
// SecondaryMissionManager.check_and_report_unit_destroyed belongs to session
// Y1 (2.10). It is injected: ctx.services.SecondaryMissionManager.
// check_and_report_unit_destroyed(ctx, state, unitId) -> Change[]. Without it
// the ids are returned in the scan result (and the extended hash, which covers
// secondary_missions, differs from Godot's after a kill).

import type { Change } from '../../core/diff.ts';
import { checkKillDiffs as killScan } from '../../damage/destruction.ts';
import type { KillScanResult } from '../../damage/destruction.ts';
import { windowHoldDeadlyDemise } from '../../engine/windows/events.ts';
import { base, setBase } from '../../engine/windows/state.ts';
import { getModelDisplayLabel } from '../../rules/model-stats.ts';
import { getDeadlyDemiseValue, hasDeadlyDemise, resolveDeadlyDemise } from '../../damage/deadly-demise.ts';
import { unported } from '../unported.ts';
import type { FightRt, Dict } from './runtime.ts';
import { flagsOf, get, gdInt, isDict, isEmpty, metaName, modelsOf } from './runtime.ts';
import { groupIds } from './helpers.ts';

/** OrkCodexFight.FLAG_FOD_* / FOD_PASS, OrkDetachments11e.ARD_AS_NAILS_* (Godot constants the engine site reads). */
export const FLAG_FOD_MODE = 'ork11e_fod_mode';
export const FLAG_FOD_SOURCE = 'ork11e_fod_source';
export const FLAG_FOD_PENDING = 'ork11e_fod_pending';
export const FOD_PASS = 4;
export const ARD_AS_NAILS_PASS = 3;
export const ARD_AS_NAILS_MODE = 'ard_as_nails';

type SecondaryReporter = (unitId: string, state: Dict) => Change[];

/** ctx.services.SecondaryMissionManager.check_and_report_unit_destroyed, when injected (Y1, item 2.10). */
export function secondaryReporter(rt: FightRt): SecondaryReporter | null {
  const smm = (rt.ctx.services as Dict).SecondaryMissionManager;
  const f = smm?.check_and_report_unit_destroyed;
  if (typeof f !== 'function') return null;
  return (unitId: string, state: Dict) => (f.call(smm, rt.ctx, state, unitId) ?? []) as Change[];
}

/** FightPhase._check_kill_diffs(changes): the shared cascade, Fight variant. Writes go to the live state. */
export function checkKillDiffs(rt: FightRt, changes: readonly unknown[]): KillScanResult {
  rt.flush();
  const reported = rt.L._kill_reported_units as { [id: string]: boolean };
  const res = killScan(rt.env, changes, {
    reported,
    forgetRevived: false,
    currentPlayer: rt.currentPlayer(),
    rngFor: () => rt.makeRng(),
    holdDeadlyDemise: (uid: string) => (rt.dead ? false : windowHoldDeadlyDemise(rt.w, uid)),
    fodIntercept: (diffs: Change[]) => fodIntercept(rt, diffs),
    reportSecondary: secondaryReporter(rt),
    phaseName: 'FightPhase',
  });
  for (const k of Object.keys(reported)) (rt.L._kill_reported_units as Dict)[k] = true;
  for (const line of res.log) rt.log(line);
  for (const uid of res.destroyed) rt.tx.emit({ type: 'unit_destroyed', unitId: uid, player: gdInt(get(rt.unit(uid), 'owner', 0)), by: null });
  if (res.secondary_reports.length > 0) rt.debug(`[FightPhase] SecondaryMissionManager.check_and_report_unit_destroyed not injected: ${res.secondary_reports.join(', ')}`);
  return res;
}

// ── Fight On Death (05.04.05) engine sites ─────────────────────────────

/** _ork11e_group_selected_to_fight */
function groupSelectedToFight(rt: FightRt, unitId: string): boolean {
  for (const gid of groupIds(rt, unitId)) {
    if (rt.L._ork11e_selected_to_fight[gid] || rt.L.units_that_fought.includes(gid)) return true;
  }
  return false;
}

/**
 * FightPhase._ork11e_fod_intercept(changes): for every alive=false of a unit
 * under a Fight On Death rule that has not been selected to fight, roll a D6;
 * a pass rewrites that diff to alive=true and lists the model as pending.
 * Codex-free armies never carry a FOD mode: nothing happens (and no die).
 */
export function fodIntercept(rt: FightRt, changes: Change[]): void {
  if (changes.length === 0) return;
  const units = rt.units();
  const newPending: { [uid: string]: number[] } = {};
  const ardSources: { [uid: string]: string } = {};
  for (const diff of changes) {
    if (!isDict(diff) || String(get(diff, 'op', '')) !== 'set') continue;
    const path = String(get(diff, 'path', ''));
    if (!path.endsWith('.alive') || get(diff, 'value', true) !== false) continue;
    const parts = path.split('.');
    if (parts.length !== 5 || parts[0] !== 'units' || parts[2] !== 'models') continue;
    const uid = parts[1];
    const unit = (get(units, uid, {}) ?? {}) as Dict;
    const uflags = flagsOf(unit);
    let mode = String(get(uflags, FLAG_FOD_MODE, ''));
    const ard = mode === '' && rt.ctx.codex.any('ard_as_nails_applies', rt.env, unit);
    if (ard) mode = ARD_AS_NAILS_MODE;
    let swFod: Dict = {};
    if (mode === '') swFod = (rt.ctx.codex.first('fod_rule', rt.env, uid, Number(parts[3])) ?? {}) as Dict;
    if (!isEmpty(swFod)) mode = 'sw11e';
    if (mode === '') continue;
    const idx = gdInt(parts[3]);
    const key = `${uid}:${idx}`;
    if (rt.L._ork11e_fod_rolled[key] || get(diff, 'ork11e_fod_rolled', false)) continue;
    const livePending = (get(uflags, FLAG_FOD_PENDING, []) ?? []) as number[];
    if (livePending.map(Number).includes(idx)) continue;
    rt.L._ork11e_fod_rolled[key] = true;
    (diff as Dict).ork11e_fod_rolled = true;
    let source = String(get(uflags, FLAG_FOD_SOURCE, 'Fight On Death'));
    if (ard) source = "'Ard as Nails";
    else if (!isEmpty(swFod)) source = String(get(swFod, 'source', source));
    const models = modelsOf(unit);
    let label = metaName(unit, uid);
    if (idx >= 0 && idx < models.length && models.length > 1) label = `${String(getModelDisplayLabel(models[idx], unit))} of ${label}`;
    if (groupSelectedToFight(rt, uid)) {
      rt.log(`${source}: ${label} destroyed — its unit has already been selected to fight this phase, so no roll (removed)`);
      continue;
    }
    const rng = rt.makeRng();
    const roll = gdInt(rng.rollD6(1)[0]);
    let modInfo: Dict | undefined;
    let fodPass = ard ? ARD_AS_NAILS_PASS : FOD_PASS;
    if (ard) modInfo = rt.ctx.codex.first('ard_as_nails_roll_modifier', rt.env, unit) as Dict | undefined;
    else modInfo = rt.ctx.codex.first('fod_roll_modifier', rt.env, uid) as Dict | undefined;
    if (!ard && rt.ctx.codex.any('is_fod_mode', rt.env, mode)) {
      modInfo = rt.ctx.codex.first('fod_roll', rt.env, uid, idx) as Dict | undefined;
      fodPass = gdInt(get(modInfo, 'pass', fodPass));
    }
    if (!isEmpty(swFod)) {
      modInfo = { mod: 0, note: '' };
      fodPass = gdInt(get(swFod, 'pass', fodPass));
    }
    if (modInfo === undefined) unported('3 Codex: Orks', 'OrkCodexFight.fod_roll_modifier / OrkDetachments11e.ard_as_nails_roll_modifier', `${uid} mode ${mode}`);
    const mod = gdInt(get(modInfo, 'mod', 0));
    const total = roll + mod;
    const kept = total >= fodPass;
    const msg = `${source}: ${label} destroyed — D6 ${roll}${mod !== 0 ? ` ${String(get(modInfo, 'note', ''))}` : ''} = ${total} (${fodPass}+ needed): ${kept ? 'NOT REMOVED — it stays on the battlefield until its unit has fought or the end of the phase' : 'removed'}`;
    rt.log(msg);
    rt.debug(`FightPhase: [ork11e FOD] ${msg}`);
    const rawNeeded = Math.min(7, Math.max(1, fodPass - mod));
    if (kept && (ard || !isEmpty(swFod))) ardSources[uid] = source;
    rt.L.dice_log.push({ context: 'ork11e_fight_on_death', stratagem: source, unit_id: uid, model_index: idx, rolls_raw: [roll], rolls_modified: [total], modifier: mod, threshold: `${rawNeeded}+`, successes: kept ? 1 : 0, kept, message: msg });
    if (kept) {
      (diff as Dict).value = true;
      const af = rt.L.active_fighter_id;
      if (af !== '' && gdInt(get(rt.unit(af), 'owner', 0)) !== gdInt(get(unit, 'owner', 0))) (rt.L._ork11e_fod_destroyer as Dict)[uid] = af;
      const plist = newPending[uid] ?? [...livePending];
      if (!plist.includes(idx)) plist.push(idx);
      newPending[uid] = plist;
    }
  }
  for (const uid of Object.keys(newPending)) changes.push({ op: 'set', path: `units.${uid}.flags.${FLAG_FOD_PENDING}`, value: newPending[uid] });
  for (const uid of Object.keys(ardSources)) changes.push({ op: 'set', path: `units.${uid}.flags.${FLAG_FOD_SOURCE}`, value: ardSources[uid] });
}

/** _ork11e_fod_remove(unit_ids, reason): removal diffs for the kept models (pending lists cleared). */
export function fodRemove(rt: FightRt, unitIds: string[], reason: string): Change[] {
  const diffs: Change[] = [];
  const units = rt.units();
  for (const uid of unitIds) {
    const unit = (get(units, uid, {}) ?? {}) as Dict;
    const pending = (get(flagsOf(unit), FLAG_FOD_PENDING, []) ?? []) as unknown[];
    if (pending.length === 0) continue;
    const models = modelsOf(unit);
    const labels: string[] = [];
    for (const raw of pending) {
      const idx = gdInt(raw);
      if (idx < 0 || idx >= models.length) continue;
      rt.L._ork11e_fod_rolled[`${uid}:${idx}`] = true;
      diffs.push({ op: 'set', path: `units.${uid}.models.${idx}.alive`, value: false });
      labels.push(String(getModelDisplayLabel(models[idx], unit)));
    }
    diffs.push({ op: 'set', path: `units.${uid}.flags.${FLAG_FOD_PENDING}`, value: [] });
    const destroyer = (rt.L._ork11e_fod_destroyer as Dict)[uid];
    if (destroyer !== undefined && !rt.dead) {
      rt.flush();
      const w = rt.w;
      setBase(w, '_ev_destroyed_by', { ...base(rt.state)._ev_destroyed_by, [uid]: String(destroyer) });
    }
    const source = String(get(flagsOf(unit), FLAG_FOD_SOURCE, 'Fight On Death'));
    rt.log(`${source}: ${labels.length} model(s) of ${metaName(unit, uid)} removed from the battlefield (${reason}): ${labels.join(', ')}`);
  }
  return diffs;
}

/** _ork11e_fod_remove_all(reason): every model still kept is removed. */
export function fodRemoveAll(rt: FightRt, reason: string): Change[] {
  const ids: string[] = [];
  const units = rt.units();
  for (const uid of Object.keys(units)) {
    if (((get(flagsOf(units[uid]), FLAG_FOD_PENDING, []) ?? []) as unknown[]).length > 0) ids.push(uid);
  }
  return fodRemove(rt, ids, reason);
}

/** FightPhase._resolve_deadly_demise_if_applicable(unit_id) (P1-13): held while its unit_destroyed window is open. */
export function resolveDeadlyDemiseIfApplicable(rt: FightRt, unitId: string): void {
  if (windowHoldDeadlyDemise(rt.w, unitId)) return;
  if (!hasDeadlyDemise(rt.state, unitId)) return;
  const v = getDeadlyDemiseValue(rt.state, unitId);
  if (v === '') return;
  const name = metaName(rt.unit(unitId), unitId);
  rt.log(`Deadly Demise ${v} triggered for ${name}!`);
  const careen: Change[] = [];
  const dd = resolveDeadlyDemise(rt.env, unitId, v, rt.state, rt.makeRng(), careen);
  if (dd.triggered) {
    const diffs = [...dd.diffs];
    fodIntercept(rt, diffs);
    if (diffs.length > 0) {
      rt.apply(diffs);
      rt.log(`Deadly Demise ${v}: ${dd.total_mortal_wounds} mortal wound(s) dealt to ${dd.per_target.length} unit(s)`);
      checkKillDiffs(rt, diffs);
    }
  } else {
    rt.log(`Deadly Demise ${v}: roll of ${dd.trigger_roll} — did not trigger (needed 6)`);
  }
}
