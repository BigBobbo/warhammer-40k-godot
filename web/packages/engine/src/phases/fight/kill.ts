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
// SecondaryMissionManager.check_and_report_unit_destroyed is session Y1's
// port (src/missions/secondary/events.ts checkAndReportUnitDestroyedTx);
// ctx.services.SecondaryMissionManager overrides it when injected.

import type { Change } from '../../core/diff.ts';
import { gameLogEntry } from '../../core/game-log.ts';
import { checkKillDiffs as killScan } from '../../damage/destruction.ts';
import type { KillScanResult } from '../../damage/destruction.ts';
import { windowHoldDeadlyDemise } from '../../engine/windows/events.ts';
import { base, setBase } from '../../engine/windows/state.ts';
import { getDeadlyDemiseValue, hasDeadlyDemise, resolveDeadlyDemise } from '../../damage/deadly-demise.ts';
import { orkFightPhase as orkFight } from '../../codex/orks/phases/index.ts';
import { FIGHT } from './runtime.ts';
import { checkAndReportUnitDestroyedTx } from '../../missions/secondary/events.ts';
import type { FightRt, Dict } from './runtime.ts';
import { flagsOf, get, gdInt, isDict, isEmpty, metaName, modelsOf } from './runtime.ts';
import { groupIds } from './helpers.ts';
import { coercePos, modelOverlapsAnyWall } from '../setup/placement.ts';
import { cloneStructured } from '../../core/structured-clone.ts';
import { godotDefect } from '../../engine/defects.ts';
import { gameLog } from '../../core/game-log.ts';

/** OrkCodexFight.FLAG_FOD_* / FOD_PASS, OrkDetachments11e.ARD_AS_NAILS_* (Z1's constants). */
export { FLAG_FOD_MODE, FLAG_FOD_SOURCE, FLAG_FOD_PENDING, FOD_PASS, ARD_AS_NAILS_PASS, ARD_AS_NAILS_MODE } from '../../codex/orks/phases/fight.ts';

type SecondaryReporter = (unitId: string, state: Dict) => Change[];

/**
 * SecondaryMissionManager.check_and_report_unit_destroyed: an injected
 * ctx.services.SecondaryMissionManager (returns its diffs) wins; otherwise
 * session Y1's port (src/missions/secondary, applied through the Tx).
 */
export function secondaryReporter(rt: FightRt): SecondaryReporter {
  const smm = (rt.ctx.services as Dict).SecondaryMissionManager;
  const f = smm?.check_and_report_unit_destroyed;
  if (typeof f === 'function') return (unitId: string, state: Dict) => (f.call(smm, rt.ctx, state, unitId) ?? []) as Change[];
  return (unitId: string) => {
    checkAndReportUnitDestroyedTx(rt.ctx, rt.state, rt.tx, unitId);
    return [];
  };
}

/** FightPhase._check_kill_diffs(changes): the shared cascade, Fight variant. Writes go to the live state. */
export function checkKillDiffs(rt: FightRt, changes: readonly unknown[]): KillScanResult {
  rt.flush();
  const reported = rt.L._kill_reported_units as { [id: string]: boolean };
  const res = killScan(rt.flushedEnv, changes, {
    reported,
    // GODOT DEFECT D-DMG-4 (copied; fix plan .llm/defect-fix-plan.md): kill-scan once-per-phase guard differs between Shooting and Fight.
    // Fixed: a revived unit killed again is reported again (24.08: each time a model is destroyed), as Shooting does.
    forgetRevived: !godotDefect(rt.ctx, 'D-DMG-4'), // GODOT DEFECT D-DMG-4 fixed
    currentPlayer: rt.currentPlayer(),
    rngFor: () => rt.makeRng(),
    holdDeadlyDemise: (uid: string) => (rt.dead ? false : windowHoldDeadlyDemise(rt.w, uid)),
    fodIntercept: (diffs: Change[]) => fodIntercept(rt, diffs),
    reportSecondary: secondaryReporter(rt),
    phaseName: 'FightPhase',
    // the cascade scans the live state: its writes go through the Tx (tracked: replays / net carry them)
    apply: (diffs: readonly Change[]) => rt.apply(diffs),
    applied: (diffs: readonly Change[]) => rt.tx.recordApplied('mid_action', diffs),
    // 18.05 emergency disembark set-up: Measurement.model_overlaps_any_wall (walls + 11e solid-terrain endpoints)
    transport: { terrainBlocks: (m: Dict, kw: readonly unknown[]) => modelOverlapsAnyWall(rt.ctx, rt.state, m, coercePos(m.position), Number(m.rotation ?? 0), kw) },
  });
  for (const k of Object.keys(reported)) (rt.L._kill_reported_units as Dict)[k] = true;
  // GODOT DEFECT Y6-17 (as resolveDeadlyDemiseIfApplicable below): the cascade's Deadly Demise lines reach only the
  // debug log in Godot (_check_kill_diffs -> _resolve_deadly_demise_if_applicable -> log_phase_message); fixed: the
  // Game Log too, credited to the owner of the unit the "triggered for <unit>!" line names
  const showDd = !godotDefect(rt.ctx, 'Y6-17'); // GODOT DEFECT Y6-17 fixed: the roll in the Game Log
  // one Game Log line per roll, in a player's wording (the debug-log lines above stay Godot's): a "triggered for <unit>!"
  // line opens a roll, its "roll of N" / "N mortal wound(s)" line closes it (none: rolled 6, no wounds landed)
  let open: { name: string; v: string; owner: number } | null = null;
  const close = (roll: number, mw: number, units: number): void => {
    if (open !== null) gameLog(rt.ctx, open.owner || rt.activePlayer(), deadlyDemiseGameLogText(open.name, open.v, roll, mw, units));
    open = null;
  };
  for (const line of res.log) {
    rt.log(line);
    if (!showDd) continue;
    const trig = /^Deadly Demise (.+) triggered for (.+)!$/.exec(line);
    const miss = /^Deadly Demise .+: roll of (\d+) — did not trigger/.exec(line);
    const hit = /^Deadly Demise .+: (\d+) mortal wound\(s\) dealt to (\d+) unit\(s\)$/.exec(line);
    if (trig !== null) {
      close(6, 0, 0);
      const nameOf = (u: string): string => String(get(get(rt.unit(u), 'meta', {}), 'display_name', get(get(rt.unit(u), 'meta', {}), 'name', u)));
      const uid = res.destroyed.find((u) => nameOf(u) === trig[2]) ?? '';
      open = { name: trig[2]!, v: trig[1]!, owner: uid !== '' ? gdInt(get(rt.unit(uid), 'owner', 0)) : 0 };
    } else if (miss !== null) close(Number(miss[1]), 0, 0);
    else if (hit !== null) close(6, Number(hit[1]), Number(hit[2]));
  }
  close(6, 0, 0);
  for (const uid of res.destroyed) rt.tx.emit({ type: 'unit_destroyed', unitId: uid, player: gdInt(get(rt.unit(uid), 'owner', 0)), by: null });
  return res;
}

// ── Fight On Death (05.04.05) engine sites ─────────────────────────────
// The bodies are session Z1's port of FightPhase._ork11e_fod_* (Ork, Custodes,
// SM and SW variants: src/codex/orks/phases/fight.ts). These wrappers run them
// on the live state (the working copy is flushed first, so the phase members
// they read are current) and fold their phase_state / log / dice results back.

/** Apply Z1's phase_state.fight writes to the working copy (they are whole-member sets). */
function foldPhaseDiffs(rt: FightRt, diffs: readonly Change[]): void {
  for (const d of diffs) {
    const m = /^phase_state\.fight\.(.+)$/.exec(String(d.path));
    if (m === null || d.op !== 'set') throw new Error(`fight FOD: unexpected phase diff ${d.op} ${d.path}`);
    (rt.L as unknown as Dict)[m[1]] = cloneStructured(d.value);
  }
}

/**
 * FightPhase._ork11e_fod_intercept(changes): for every alive=false of a unit
 * under a Fight On Death rule that has not been selected to fight, roll a D6;
 * a pass rewrites that diff to alive=true and lists the model as pending.
 * Codex-free armies never carry a FOD mode: nothing happens (and no die).
 * Godot rewrites `changes` in place; so does this wrapper.
 */
export function fodIntercept(rt: FightRt, changes: Change[]): void {
  if (changes.length === 0) return;
  rt.flush();
  const res = orkFight.fodIntercept(rt.flushedEnv, changes, (uid) => groupIds(rt, uid), () => rt.makeRng());
  changes.length = 0;
  changes.push(...res.changes);
  foldPhaseDiffs(rt, res.phase_diffs);
  for (const line of res.log) rt.log(line);
  for (const line of res.gel) gameLogEntry(rt.ctx, 'combat_result', `  ${line}`);
  for (const db of res.dice) {
    rt.L.dice_log.push(db);
    rt.tx.emit({ type: 'dice_rolled', phase: FIGHT, dice: db });
  }
}

function foldRemove(rt: FightRt, res: orkFight.FodRemoveResult): Change[] {
  foldPhaseDiffs(rt, res.phase_diffs);
  if (Object.keys(res.destroyed_by).length > 0 && !rt.dead) setBase(rt.w, '_ev_destroyed_by', { ...base(rt.state)._ev_destroyed_by, ...res.destroyed_by });
  for (const line of res.log) rt.log(line);
  for (const line of res.gel) gameLogEntry(rt.ctx, 'combat_result', `  ${line}`);
  return res.diffs;
}

/** _ork11e_fod_remove(unit_ids, reason): removal diffs for the kept models (pending lists cleared). */
export function fodRemove(rt: FightRt, unitIds: string[], reason: string): Change[] {
  rt.flush();
  return foldRemove(rt, orkFight.fodRemove(rt.state, unitIds, reason));
}

/** _ork11e_fod_remove_all(reason): every model still kept is removed. */
export function fodRemoveAll(rt: FightRt, reason: string): Change[] {
  rt.flush();
  return foldRemove(rt, orkFight.fodRemoveAll(rt.state, reason));
}

/** FightPhase._resolve_deadly_demise_if_applicable(unit_id) (P1-13): held while its unit_destroyed window is open. */
export function resolveDeadlyDemiseIfApplicable(rt: FightRt, unitId: string): void {
  if (windowHoldDeadlyDemise(rt.w, unitId)) return;
  if (!hasDeadlyDemise(rt.state, unitId)) return;
  const v = getDeadlyDemiseValue(rt.state, unitId);
  if (v === '') return;
  const name = metaName(rt.unit(unitId), unitId);
  // GODOT DEFECT Y6-17: Godot writes the Deadly Demise lines (the roll included) only to the debug log
  // (BasePhase.log_phase_message -> DebugLogger), so its player never sees the roll. Fixed profile: they also go to the
  // Game Log (GameEventLog.add_player_entry, core gameLog), credited to the destroyed unit's owner.
  const shown = !godotDefect(rt.ctx, 'Y6-17'); // GODOT DEFECT Y6-17 fixed: the roll in the Game Log
  const owner = gdInt(get(rt.unit(unitId), 'owner', 0));
  rt.log(() => `Deadly Demise ${v} triggered for ${name}!`);
  const careen: Change[] = [];
  const dd = resolveDeadlyDemise(rt.env, unitId, v, rt.state, rt.makeRng(), careen);
  if (dd.triggered) {
    const diffs = [...dd.diffs];
    fodIntercept(rt, diffs);
    if (diffs.length > 0) {
      rt.apply(diffs);
      rt.log(() => `Deadly Demise ${v}: ${dd.total_mortal_wounds} mortal wound(s) dealt to ${dd.per_target.length} unit(s)`);
      if (shown) gameLog(rt.ctx, owner, deadlyDemiseGameLogText(name, v, 6, dd.total_mortal_wounds, dd.per_target.length));
      checkKillDiffs(rt, diffs);
    } else if (shown) gameLog(rt.ctx, owner, deadlyDemiseGameLogText(name, v, 6, 0, 0));
  } else {
    rt.log(() => `Deadly Demise ${v}: roll of ${dd.trigger_roll} — did not trigger (needed 6)`);
    if (shown) gameLog(rt.ctx, owner, deadlyDemiseGameLogText(name, v, dd.trigger_roll, 0, 0));
  }
}

/** Y6-17 fixed: one Deadly Demise roll as the Game Log shows it (Godot's debug-log lines are unchanged). */
export function deadlyDemiseGameLogText(name: string, v: string, roll: number, mw: number, units: number): string {
  const head = `${name} destroyed — Deadly Demise ${v}`;
  if (roll !== 6) return `${head}: rolled ${roll}, needed 6, no effect`;
  if (mw <= 0) return `${head}: rolled 6, no effect`;
  return `${head}: rolled 6 — ${mw} mortal wound${mw === 1 ? '' : 's'} to ${units} unit${units === 1 ? '' : 's'} within 6"`;
}
