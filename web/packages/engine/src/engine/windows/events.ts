// Cross-phase EVENT windows (BasePhase.gd:1058-1347): unit_destroyed (before
// Deadly Demise), unit_battle_shocked and enemy_unit_has_attacked, raised by
// comparing unit state before and after every action (and at phase start),
// queued in phase_state.base._ev_deferred and opened as soon as nothing else
// is pending.
//
// _ev_baseline is a per-action local here (WindowRun.evBaseline): the state at
// the start of the outermost action. Godot's one exception, the save-overlay
// actions APPLY_SAVES / APPLY_MELEE_SAVES, compared against the PREVIOUS
// action's end state because the overlay had already written the casualties
// between the two actions; the engine resolves saves inside its action
// (ALLOCATE_SAVES, 2.4), so the start of the action is that same state.

import type { Action, ProcessResult } from '../../core/registry.ts';
import { str as gdStr } from '../../compat/format.ts';
import type { Change } from '../../core/diff.ts';
import { resolveDeadlyDemise } from '../../damage/deadly-demise.ts';
import { attachedUnitTargetId } from '../../rules/attached.ts';
import { getAllWindowOffers } from '../../stratagems/offers.ts';
import { phaseToString } from '../../stratagems/registry.ts';
import { getDeadlyDemiseValue, hasDeadlyDemise } from '../../abilities/unit.ts';
import { noteDestroyedBy } from '../../missions/primary/published.ts';
import { base, hasPendingStratagemWindow, setBase } from './state.ts';
import type { Dict, WindowCtx, WindowEntry } from './state.ts';
import { consumeWindowDiffs, openStratagemWindows } from './queue.ts';
import { cloneStructured } from '../../core/structured-clone.ts';
import { jsonTextEqual } from '../../core/json-text-equal.ts'; // JSON.stringify(a) === JSON.stringify(b), without the strings

const isDestroyed = (u: Dict): boolean => {
  const models = (u.models ?? []) as Dict[];
  if (models.length === 0) return true;
  return !models.some((m) => (m.alive ?? true) !== false);
};

/** BasePhase._ev_snapshot: alive units and battle-shocked units. */
export function evSnapshot(state: Dict): { alive: { [id: string]: true }; shocked: { [id: string]: true } } {
  const alive: { [id: string]: true } = {};
  const shocked: { [id: string]: true } = {};
  const units = state.units ?? {};
  for (const uid of Object.keys(units)) {
    const u = units[uid];
    if (u === null || typeof u !== 'object' || Array.isArray(u) || isDestroyed(u)) continue;
    alive[uid] = true;
    if (u.flags?.battle_shocked) shocked[uid] = true;
  }
  return { alive, shocked };
}

/** BasePhase._window_attacking_unit_id (phase override; "" by default). */
const attackingUnit = (w: WindowCtx): string => (w.phase.attackingUnitId ? w.phase.attackingUnitId(w) : '');

/** BasePhase._window_action_attacker_id: USE_FIRE_OVERWATCH / SHOOT name their attacker. */
export function windowActionAttackerId(w: WindowCtx, action: Action): string {
  if (w.phase.actionAttackerId) return w.phase.actionAttackerId(action);
  const t = gdStr(action.type ?? '');
  if (t === 'USE_FIRE_OVERWATCH' || t === 'SHOOT') return gdStr(action.unit_id ?? action.actor_unit_id ?? '');
  return '';
}

/** BasePhase._window_events_begin (outermost action only): baseline + the action's attacker. */
export function windowEventsBegin(w: WindowCtx, action: Action): void {
  w.run.evDepth += 1;
  if (w.run.evDepth !== 1) return;
  // SMCodex11e.on_action_begin (MORTIS SNARES baseline) wrote Godot statics in place; its
  // writes come back as diffs (phase_state.codex) and are applied here (session Z5-E).
  const beginDiffs = w.ctx.codex.each('on_action_begin', { ctx: w.ctx, state: w.state }, gdStr(action.type ?? ''));
  if (beginDiffs.length > 0) w.tx.apply('window', beginDiffs);
  let attacker = windowActionAttackerId(w, action);
  if (attacker === '') attacker = attackingUnit(w);
  if (attacker !== base(w.state)._ev_action_attacker) setBase(w, '_ev_action_attacker', attacker);
  w.run.evBaseline = evSnapshot(w.state);
}

/** The end of execute_action's window bookkeeping (`_ev_depth -= 1`); true at the outermost level. */
export function windowEventsEnd(w: WindowCtx): boolean {
  w.run.evDepth -= 1;
  return w.run.evDepth === 0;
}

/**
 * No event to raise (perf fast path of windowEventsDetect): every unit alive at the baseline is
 * still alive (or gone from state.units), and every battle-shocked unit already was.
 */
function noEvents(baseline: { alive: { [id: string]: true }; shocked: { [id: string]: true } }, now: { alive: { [id: string]: true }; shocked: { [id: string]: true } }, units: Dict): boolean {
  for (const uid of Object.keys(baseline.alive)) if (!now.alive[uid] && Object.prototype.hasOwnProperty.call(units, uid)) return false;
  for (const uid of Object.keys(now.shocked)) if (!baseline.shocked[uid]) return false;
  return true;
}

/** BasePhase._window_events_detect: compare with the baseline and queue the event windows. */
export function windowEventsDetect(w: WindowCtx): void {
  if (w.run.evBaseline === null) {
    w.run.evBaseline = evSnapshot(w.state);
    return;
  }
  const now = evSnapshot(w.state);
  const units = w.state.units ?? {};
  const b = base(w.state);
  if (noEvents(w.run.evBaseline, now, units) && Object.keys(b._ev_attacks).length === 0) {
    // Nothing raised and no attacks pending: the copies below would equal the base members, so
    // no setBase would fire. Only the baseline moves on (and the destroyed-by map is cleared).
    w.run.evBaseline = now;
    if (Object.keys(b._ev_destroyed_by).length > 0) setBase(w, '_ev_destroyed_by', {});
    return;
  }
  const attacker = b._ev_action_attacker !== '' ? b._ev_action_attacker : attackingUnit(w);
  const attackerOwner = attacker !== '' ? Math.trunc(Number(units[attacker]?.owner ?? 0)) : 0;
  const deferred = [...(b._ev_deferred as WindowEntry[])];
  const destroyedOpen: Dict = { ...b._ev_destroyed_open };
  const ddHeld: Dict = { ...b._ev_dd_held };
  const attacks: Dict = cloneStructured(b._ev_attacks);
  const destroyedBy: Dict = b._ev_destroyed_by;
  for (const uid of Object.keys(w.run.evBaseline.alive)) {
    if (now.alive[uid] || !Object.prototype.hasOwnProperty.call(units, uid)) continue;
    const owner = Math.trunc(Number(units[uid].owner ?? 0));
    const unitAttacker = gdStr(Object.prototype.hasOwnProperty.call(destroyedBy, uid) ? destroyedBy[uid] : attacker);
    let unitAttackerOwner = attackerOwner;
    if (unitAttacker !== attacker) unitAttackerOwner = unitAttacker !== '' ? Math.trunc(Number(units[unitAttacker]?.owner ?? 0)) : 0;
    const byEnemy = unitAttackerOwner !== 0 && unitAttackerOwner !== owner;
    destroyedOpen[uid] = true;
    const udCtx: Dict = { unit_id: uid, attacker_unit_id: byEnemy ? unitAttacker : '' };
    if (!w.phase.resolvesDeadlyDemise && unitHasDeadlyDemiseOnBoard(w, uid)) {
      ddHeld[uid] = true;
      udCtx.hold_deadly_demise = true;
    }
    deferred.push({ player: owner, window_id: 'unit_destroyed', ctx: udCtx });
    if (byEnemy) {
      w.tx.apply('window', noteDestroyedBy(w.state, uid, unitAttacker)); // GODOT DEFECT MISSION-CARDS fixed: Purge and Secure
      if (!Object.prototype.hasOwnProperty.call(attacks, unitAttacker)) attacks[unitAttacker] = [];
      attacks[unitAttacker].push(uid);
    }
  }
  const shockedRaised: Dict = {};
  for (const uid of Object.keys(now.shocked)) {
    if (w.run.evBaseline.shocked[uid]) continue;
    const head = gdStr(attachedUnitTargetId(uid, w.state));
    if (shockedRaised[head] || (head !== uid && w.run.evBaseline.shocked[head])) continue;
    shockedRaised[head] = true;
    deferred.push({ player: Math.trunc(Number(units[head]?.owner ?? 0)), window_id: 'unit_battle_shocked', ctx: { unit_id: head } });
  }
  w.run.evBaseline = now;
  const still = attackingUnit(w);
  for (const atk of Object.keys(attacks)) {
    if (atk === still) continue;
    const byOwner: { [p: string]: string[] } = {};
    const order: string[] = [];
    for (const d of attacks[atk] as string[]) {
      const p = String(Math.trunc(Number(units[d]?.owner ?? 0)));
      if (!byOwner[p]) {
        byOwner[p] = [];
        order.push(p);
      }
      byOwner[p].push(d);
    }
    for (const p of order) deferred.push({ player: Number(p), window_id: 'enemy_unit_has_attacked', ctx: { attacker_unit_id: atk, destroyed_unit_ids: byOwner[p] } });
    delete attacks[atk];
  }
  if (!jsonTextEqual(deferred, b._ev_deferred)) setBase(w, '_ev_deferred', deferred);
  if (!jsonTextEqual(destroyedOpen, b._ev_destroyed_open)) setBase(w, '_ev_destroyed_open', destroyedOpen as never);
  if (!jsonTextEqual(ddHeld, b._ev_dd_held)) setBase(w, '_ev_dd_held', ddHeld as never);
  if (!jsonTextEqual(attacks, b._ev_attacks)) setBase(w, '_ev_attacks', attacks);
  if (Object.keys(b._ev_destroyed_by).length > 0) setBase(w, '_ev_destroyed_by', {});
}

/** BasePhase._window_events_pull_deferred: queued event windows go to the FRONT of the window queue. */
export function windowEventsPullDeferred(w: WindowCtx): void {
  const b = base(w.state);
  if ((b._ev_deferred as WindowEntry[]).length === 0) return;
  setBase(w, '_window_queue', [...(b._ev_deferred as WindowEntry[]), ...(b._window_queue as WindowEntry[])]);
  setBase(w, '_ev_deferred', []);
}

/**
 * BasePhase._window_events_flush(result): detect events and open their windows
 * if nothing is pending; synchronous AI diffs are appended to the result's
 * changes, and a now-pending window is stamped as stratagem_window_opened.
 * (Godot's "the action ended this phase: hand the windows to the next phase"
 * branch is windowEventsAdopt, called by the phase that is entered.)
 */
export function windowEventsFlush(w: WindowCtx, result: ProcessResult | null): void {
  windowEventsDetect(w);
  const b = base(w.state);
  if ((b._ev_deferred as WindowEntry[]).length === 0) return;
  if (hasPendingStratagemWindow(w.state) || b._window_followup_pending) return;
  const entries = b._ev_deferred as WindowEntry[];
  setBase(w, '_ev_deferred', []);
  openStratagemWindows(w, entries, '', {});
  const sync = consumeWindowDiffs(w);
  if (result === null) return;
  if (sync.length > 0) {
    if (Array.isArray(result.changes)) result.changes.push(...sync);
    else if (result.success) result.changes = sync;
  }
  if (hasPendingStratagemWindow(w.state)) result.stratagem_window_opened = cloneStructured(base(w.state)._window_pending);
}

/** BasePhase._window_events_adopt: event windows handed over by the previous phase instance. */
export function windowEventsAdopt(w: WindowCtx, entries: WindowEntry[]): void {
  w.run.evBaseline = evSnapshot(w.state);
  const b = base(w.state);
  const open: Dict = { ...b._ev_destroyed_open };
  const held: Dict = { ...b._ev_dd_held };
  for (const e of entries) {
    if (gdStr(e.window_id) === 'unit_destroyed') {
      const uid = gdStr(e.ctx?.unit_id ?? '');
      open[uid] = true;
      if (e.ctx?.hold_deadly_demise) held[uid] = true;
    }
  }
  setBase(w, '_ev_destroyed_open', open as never);
  setBase(w, '_ev_dd_held', held as never);
  setBase(w, '_ev_deferred', [...(b._ev_deferred as WindowEntry[]), ...structuredClone(entries)]);
  windowEventsFlush(w, null);
}

/** BasePhase._window_event_closed: a closed unit_destroyed window releases its held Deadly Demise. */
export function windowEventClosed(w: WindowCtx, windowId: string, ctx: Dict, _used: boolean): void {
  if (windowId !== 'unit_destroyed') return;
  const uid = gdStr(ctx.unit_id ?? '');
  const b = base(w.state);
  if (Object.prototype.hasOwnProperty.call(b._ev_destroyed_open, uid)) {
    const open = { ...b._ev_destroyed_open };
    delete open[uid];
    setBase(w, '_ev_destroyed_open', open);
  }
  if (Object.prototype.hasOwnProperty.call(base(w.state)._ev_dd_held, uid)) {
    const held = { ...base(w.state)._ev_dd_held };
    delete held[uid];
    setBase(w, '_ev_dd_held', held);
    setBase(w, '_ev_dd_released', [...base(w.state)._ev_dd_released, uid]);
    resolveDeadlyDemiseIfApplicable(w, uid);
  }
}

/** BasePhase._unit_has_deadly_demise: the ability, and a model that was on the battlefield. */
function unitHasDeadlyDemiseOnBoard(w: WindowCtx, unitId: string): boolean {
  if (!hasDeadlyDemise(w.state, unitId)) return false;
  for (const m of (w.state.units?.[unitId]?.models ?? []) as Dict[]) if (m.position !== null && m.position !== undefined) return true;
  return false;
}

/**
 * BasePhase._resolve_deadly_demise_if_applicable (BasePhase.gd:1298; Shooting /
 * Fight override it): RulesEngine.resolve_deadly_demise (damage/deadly-demise.ts)
 * on the live board with RulesEngine.make_rng(), its diffs applied at once, then
 * the units its mortal wounds destroyed raise their own windows (and Deadly Demise).
 */
export function resolveDeadlyDemiseIfApplicable(w: WindowCtx, unitId: string): void {
  if (w.phase.resolveDeadlyDemise) {
    w.phase.resolveDeadlyDemise(w, unitId);
    return;
  }
  if (windowHoldDeadlyDemise(w, unitId)) return;
  if (!hasDeadlyDemise(w.state, unitId)) return;
  const ddValue = getDeadlyDemiseValue(w.state, unitId);
  if (ddValue === '') return;
  const meta = (w.state.units?.[unitId]?.meta ?? {}) as Dict;
  const unitName = gdStr(meta.display_name ?? meta.name ?? unitId);
  w.ctx.logger.info(`${phaseToString(w.phase.phaseType)}: Deadly Demise detected on destroyed unit ${unitName} (${unitId}) — value: ${ddValue}`);
  w.ctx.logger.info(`Deadly Demise ${ddValue} triggered for ${unitName}!`);
  // RulesEngine.resolve_deadly_demise(id, value, GameState.state): its CAREEN! re-positioning writes the
  // live board in place; here on a copy, those writes then go through the Tx ahead of the diffs.
  const board = cloneStructured(w.state) as Dict;
  const careen: Change[] = [];
  const res = resolveDeadlyDemise({ ctx: w.ctx, state: board }, unitId, ddValue, board, w.ctx.seeds.make(), careen);
  if (careen.length > 0) w.tx.apply('deadly_demise', careen);
  if (res.triggered) {
    const diffs = (res.diffs ?? []) as Change[];
    if (diffs.length > 0) {
      w.tx.apply('deadly_demise', diffs);
      w.ctx.logger.info(`Deadly Demise ${ddValue}: ${Math.trunc(Number(res.total_mortal_wounds ?? 0))} mortal wound(s) dealt to ${(res.per_target ?? []).length} unit(s)`);
      windowEventsDetect(w);
      windowEventsPullDeferred(w);
    }
  } else {
    w.ctx.logger.info(`Deadly Demise ${ddValue}: roll of ${Math.trunc(Number(res.trigger_roll ?? 0))} — did not trigger (needed 6)`);
  }
}

/**
 * BasePhase._window_hold_deadly_demise: hold the roll until the unit's
 * unit_destroyed window closes, when its owner has something to offer there.
 */
export function windowHoldDeadlyDemise(w: WindowCtx, unitId: string): boolean {
  const b = base(w.state);
  const units = w.state.units ?? {};
  if (!Object.prototype.hasOwnProperty.call(b._ev_destroyed_open, unitId) && w.run.evBaseline?.alive[unitId] && isDestroyed(units[unitId] ?? {})) windowEventsDetect(w);
  if (!Object.prototype.hasOwnProperty.call(base(w.state)._ev_destroyed_open, unitId)) return false;
  const owner = Math.trunc(Number(units[unitId]?.owner ?? 0));
  const ddCtx = { unit_id: unitId, phase: phaseToString(Number(w.state.meta?.phase)) };
  if (getAllWindowOffers(w.ctx, w.state, owner, 'unit_destroyed', ddCtx).length === 0) return false;
  setBase(w, '_ev_dd_held', { ...base(w.state)._ev_dd_held, [unitId]: true });
  return true;
}
