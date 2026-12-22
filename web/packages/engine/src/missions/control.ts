// Objective control (11e 14.02 / 14.03): MissionManager.check_all_objectives,
// _check_objective_control and is_objective_contested (autoloads/
// MissionManager.gd:311-474, 863-999), as pure functions returning diffs.
//
// Godot mutates its manager in place during the objective loop; here a small
// working copy (control, contested, sticky locks, cleared VIGILANCE ETERNAL
// flags) carries those writes from one objective to the next, and the result
// is the list of diffs Godot's writes amount to, in Godot's order per objective:
//   mission_manager.objective_contested_state.<id>   set  (when it changes)
//   mission_manager.sticky_objectives.<id>           remove (lock broken / expired)
//   units.<uid>.flags.effect_sticky_objective_control remove (VE flag cleared)
//   mission_manager.objective_control_state.<id>     set  (control or contested flag changed)
// plus an `objective_control_changed` event per changed objective.
//
// Godot rules defects copied as-is (plan §10 decision 3; tools/ai_lab/rules_audit_11e.json):
//   OC-12  the mid-phase refresh (phaseEnd = false, after every move / charge)
//          still rewrites objective_control_state; 14.02.01 changes control
//          only at the end of a phase or turn (only the lock break is gated).
//
// Dropped (no rules effect): the OBJ-CACHE signature cache and perf counters
// (MissionManager.gd:311-392; port-inventory §6 N20), visual refresh, logging.

import type { Change } from '../core/diff.ts';
import { withEpochCaches } from '../core/epoch.ts';
import type { EngineEvent } from '../engine/events.ts';
import type { TerrainPiece } from '../geometry/terrain.ts';
import { dictOf, gdIntOf, get, gdStr, hasAliveModel, stateTerrainPieces } from './util.ts';
import type { Dict } from './util.ts';
import { objectiveHostAreas11e } from './objectiveRange.ts';
import { unitOcInRange } from './oc.ts';
import type { MissionCtx, OcMemo } from './oc.ts';
import { missionState, mmPath } from './state.ts';
import type { StickyLock } from './state.ts';
import { deploymentType, setupObjectivesChanges, stateObjectives } from './objectives.ts';

export const FLAG_STICKY_OBJECTIVE = 'effect_sticky_objective_control';

/** The manager state _check_objective_control reads and writes, carried across one recompute. */
export interface ControlWork {
  control: { [id: string]: number };
  contested: { [id: string]: boolean };
  sticky: { [id: string]: StickyLock };
  /** unit ids whose effect_sticky_objective_control flag was erased in this recompute */
  clearedFlags: Set<string>;
  changes: Change[];
  events: EngineEvent[];
  memo: OcMemo;
}

export function newControlWork(state: Dict): ControlWork {
  const ms = missionState(state);
  return {
    control: { ...ms.objective_control_state },
    contested: { ...ms.objective_contested_state },
    sticky: { ...ms.sticky_objectives },
    clearedFlags: new Set(),
    changes: [],
    events: [],
    memo: new Map(),
  };
}

export interface CheckOptions {
  /**
   * MissionManager._secured_lock_break_enabled / check_all_objectives(phase_end):
   * true at the END of a phase or turn (the only time a greater enemy level of
   * control breaks a secured / sticky lock, 14.03); false for mid-phase display
   * refreshes (refresh_objective_control_display).
   */
  phaseEnd?: boolean;
  /** TerrainManager.terrain_features; default `state.board.terrain_features`. */
  features?: readonly TerrainPiece[];
}

function veFlag(unitId: string, unit: Dict, work: ControlWork): unknown {
  if (work.clearedFlags.has(unitId)) return '';
  return get(dictOf(get(unit, 'flags', {})), FLAG_STICKY_OBJECTIVE, '');
}

/**
 * MissionManager._check_objective_control(objective, units): the controller of
 * one objective (0 = nobody). Records the contested flag and any lock it breaks
 * in `work`. `units` is the OC source (callers may pass their own dicts, as
 * Godot's tests do); the sticky / VIGILANCE ETERNAL reads use state.units, as
 * Godot reads GameState.
 */
export function checkObjectiveControl(
  objective: Dict,
  units: Dict,
  state: Dict,
  ctx: MissionCtx,
  work: ControlWork,
  phaseEnd: boolean,
  features: readonly TerrainPiece[],
): number {
  const hosts = objectiveHostAreas11e(objective, features);
  let p1 = 0;
  let p2 = 0;
  for (const unitId of Object.keys(units)) {
    const unit = dictOf(units[unitId]);
    const owner = get<unknown>(unit, 'owner', 0);
    const oc = unitOcInRange(unitId, unit, objective, hosts, units, ctx, state, work.memo);
    if (oc <= 0) continue;
    if (owner === 1) p1 += oc;
    else if (owner === 2) p2 += oc;
  }
  let ocController = 0;
  if (p1 > p2) ocController = 1;
  else if (p2 > p1) ocController = 2;

  const objIdForContested = gdStr(get(objective, 'id', ''));
  const contested = ocController === 0 && p1 > 0;
  if (work.contested[objIdForContested] !== contested) {
    work.changes.push({ op: 'set', path: mmPath('objective_contested_state', objIdForContested), value: contested });
  }
  work.contested[objIdForContested] = contested;

  const stateUnits = dictOf(get(state, 'units', {}));
  const objId = gdStr(get(objective, 'id', ''));
  if (ocController > 0) {
    // Mid-phase refresh: report who is ahead, keep every lock (14.03).
    if (!phaseEnd) return ocController;
    if (Object.hasOwn(work.sticky, objId) && work.sticky[objId].player !== ocController) {
      delete work.sticky[objId];
      work.changes.push({ op: 'remove', path: mmPath('sticky_objectives', objId) });
    }
    // Issue #392 VIGILANCE ETERNAL: clear the losing side's per-unit flag.
    for (const unitId of Object.keys(stateUnits)) {
      const unit = dictOf(stateUnits[unitId]);
      if (veFlag(unitId, unit, work) === objId && gdIntOf(get(unit, 'owner', 0)) !== ocController) {
        work.clearedFlags.add(unitId);
        work.changes.push({ op: 'remove', path: `units.${unitId}.flags.${FLAG_STICKY_OBJECTIVE}` });
      }
    }
    return ocController;
  }

  // Nobody ahead on OC: a sticky lock may hold it.
  if (Object.hasOwn(work.sticky, objId)) {
    const lock = work.sticky[objId];
    const source = gdStr(get(lock, 'source_unit_id', ''));
    // 14.03: a lock secured BY THE ARMY (empty source) persists regardless of any unit.
    const sourceAlive = source === '' || hasAliveModel(get(stateUnits, source, {}));
    if (sourceAlive) return lock.player;
    delete work.sticky[objId];
    work.changes.push({ op: 'remove', path: mmPath('sticky_objectives', objId) });
  }

  // Issue #392 VIGILANCE ETERNAL per-unit flag (survives save/load).
  for (const unitId of Object.keys(stateUnits)) {
    const unit = dictOf(stateUnits[unitId]);
    if (veFlag(unitId, unit, work) !== objId) continue;
    if (!hasAliveModel(unit)) continue;
    return gdIntOf(get(unit, 'owner', 0));
  }
  return 0;
}

/**
 * One objective of the recompute loop (the body of _check_all_objectives_impl_body):
 * control, then the control-map write and event when control or the contested
 * flag changed. Skips removed / burned objectives.
 */
function checkOne(objective: Dict, units: Dict, state: Dict, ctx: MissionCtx, work: ControlWork, phaseEnd: boolean, features: readonly TerrainPiece[], removed: readonly unknown[]): void {
  const id = get<unknown>(objective, 'id', undefined);
  if (removed.includes(id)) return;
  const key = gdStr(id);
  const oldContested = work.contested[key] ?? false;
  const controller = checkObjectiveControl(objective, units, state, ctx, work, phaseEnd, features);
  const oldController = work.control[key] ?? 0;
  const contested = work.contested[key] ?? false;
  if (controller !== oldController || contested !== oldContested) {
    work.control[key] = controller;
    work.changes.push({ op: 'set', path: mmPath('objective_control_state', key), value: controller });
    work.events.push({ type: 'objective_control_changed', objectiveId: key, controller, oldController });
  }
}

export interface CheckResult {
  changes: Change[];
  events: EngineEvent[];
  /** objective_control_state after the recompute */
  control: { [id: string]: number };
  /** objective_contested_state after the recompute */
  contested: { [id: string]: boolean };
  /** sticky_objectives after the recompute */
  sticky: { [id: string]: StickyLock };
}

/**
 * MissionManager.check_all_objectives(phase_end): determine control of every
 * objective (11e 14.02: at the end of each phase and turn — the caller runs it
 * then; Godot wired it to PhaseManager.phase_completed / turn_ending). With no
 * objectives on the board it first sets them up (MissionManager.gd:418-422).
 */
export function checkAllObjectives(state: Dict, ctx: MissionCtx, opts: CheckOptions = {}): CheckResult {
  return withEpochCaches(state, () => checkAllObjectivesRun(state, ctx, opts));
}

function checkAllObjectivesRun(state: Dict, ctx: MissionCtx, opts: CheckOptions): CheckResult {
  const phaseEnd = opts.phaseEnd ?? true;
  const features = opts.features ?? stateTerrainPieces(state);
  const work = newControlWork(state);
  let objectives = stateObjectives(state);
  if (objectives.length === 0) {
    const setup = setupObjectivesChanges(state, ctx, deploymentType(state));
    work.changes.push(...setup.changes);
    objectives = setup.objectives;
    work.control = {};
    for (const o of objectives) work.control[gdStr(o.id)] = 0;
    work.contested = {};
    work.sticky = {};
  }
  const ms = missionState(state);
  const removed = [...ms.removed_objectives, ...ms.burned_objectives_arr];
  const units = dictOf(get(state, 'units', {}));
  for (const obj of objectives) checkOne(obj, units, state, ctx, work, phaseEnd, features, removed);
  return { changes: work.changes, events: work.events, control: work.control, contested: work.contested, sticky: work.sticky };
}

/** refresh_objective_control_display: the mid-phase recompute (locks are never broken). */
export function refreshObjectiveControlDisplay(state: Dict, ctx: MissionCtx, opts: Omit<CheckOptions, 'phaseEnd'> = {}): CheckResult {
  return checkAllObjectives(state, ctx, { ...opts, phaseEnd: false });
}

/** MissionManager.is_objective_contested: uncontrolled AND both players have equal nonzero OC in range. */
export function isObjectiveContested(state: Dict, objId: string): boolean {
  const ms = missionState(state);
  return (ms.objective_control_state[objId] ?? 0) === 0 && (ms.objective_contested_state[objId] ?? false) === true;
}

/** MissionManager.objective_control_state.get(id, 0). */
export function objectiveController(state: Dict, objId: string): number {
  return missionState(state).objective_control_state[objId] ?? 0;
}
