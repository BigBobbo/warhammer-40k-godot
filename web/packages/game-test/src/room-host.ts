// A GameHost over a @w40k/net Room (the host-authoritative game the app runs
// in the page: hot-seat / vs AI LocalGame.room, or the online host's room).
// Actions go through Room.submit as a seat (the same checks a click gets);
// reads (availableActions, phaseProperty, pendingWindow) come from the room's
// own engine context and state, as the engine host does. A scenario's
// transition_to_phase is recorded as a room system result, so every connected
// client applies the same writes and the hashes stay equal.
//
// The room is duck-typed (RoomLike): game-test does not depend on @w40k/net.

import { runDeferredCompletions, transitionToPhase, Tx } from '@w40k/engine/core';
import { withGameLogSink } from '@w40k/engine/core/game-log';
import type { EngineContext, State } from '@w40k/engine/core';
import type { Dict, DispatchSummary, GameHost } from './api.ts';
import { createEngineHost } from './engine-host.ts';
import type { EngineHost } from './engine-host.ts';

/** What createRoomHost uses of @w40k/net's Room. */
export interface RoomLike {
  readonly ctx: EngineContext;
  readonly state: State;
  readonly currentSeq: number;
  submit(seat: number, action: Dict): { ok: boolean; seq?: number; reason?: string };
  lastResult(): { seq: number; phase: number; batches: ReadonlyArray<{ changes: readonly unknown[] }>; events: readonly unknown[]; result?: Dict };
  waitingOn(): number;
}

export interface RoomHostOptions {
  id?: string;
  /** Called after every state change the host makes (the page re-renders). */
  onChange?: () => void;
  /** The seat an action is submitted as (default: action.player, else the seat the room waits on, else meta.active_player). */
  seatFor?: (room: RoomLike, action: Dict) => number;
  selectUnit?: GameHost['selectUnit'];
  selectedUnit?: GameHost['selectedUnit'];
  regions?: GameHost['regions'];
  busy?: GameHost['busy'];
  /** Writes to make inside the scenario transition's system result (e.g. ScenarioRunner's katah policy). */
  afterTransition?: (room: RoomLike, tx: Tx) => void;
}

const NO_ROOM = 'no game is running (the app is on a menu)';

export function defaultSeat(room: RoomLike, action: Dict): number {
  const p = Number(action.player ?? 0);
  if (Number.isInteger(p) && p > 0) return p;
  const w = Number(room.waitingOn());
  if (Number.isInteger(w) && w > 0) return w;
  return Number(room.state.meta?.active_player ?? 1);
}

/**
 * PhaseManager.transition_to_phase(n) with the current phase exiting (ScenarioRunner step 5),
 * as one system result of the room (seat 0). Room.step is the room's own result path
 * (Room.start / submitSystem use it); it is not public API, so this fails loudly when it moves.
 */
export function transitionRoomToPhase(room: RoomLike, phase: number, after?: (room: RoomLike, tx: Tx) => void): void {
  const step = (room as unknown as { step?: (a: Dict, by: number, run: () => unknown) => { ok: boolean; reason?: string } }).step;
  if (typeof step !== 'function') throw new Error('room-host: the room has no step(action, by, run): @w40k/net Room changed');
  const out = step.call(room, { type: 'SCENARIO_TRANSITION_TO_PHASE', phase }, 0, () => {
    const before = Number(room.state.meta?.phase ?? -1);
    const tx = new Tx(room.state);
    // as the pipeline runs a phase change (core/pipeline.ts): the game-log events (GameEventLog lines, e.g. the
    // passive-ability entries UnitAbilityManager.on_phase_start writes) go to this result
    withGameLogSink(tx, () => {
      transitionToPhase(room.ctx, room.state, tx, phase, { hasCurrent: true });
      runDeferredCompletions(room.ctx, room.state, tx);
      after?.(room, tx);
    });
    return { success: true, phase: before, batches: tx.batches, changes: tx.allChanges(), reverse: tx.reverse, events: tx.events, issues: tx.issues };
  });
  if (!out.ok) throw new Error(`room-host: transition to phase ${phase} rejected: ${out.reason ?? '?'}`);
}

/**
 * Writes a test harness makes outside any action (ScenarioRunner's policies), as one system
 * result of the room (seat 0), so connected clients apply them too. No-op for no changes.
 */
export function applyRoomSystemWrites(room: RoomLike, label: string, changes: ReadonlyArray<{ op: string; path: string; value?: unknown }>): void {
  if (changes.length === 0) return;
  const step = (room as unknown as { step?: (a: Dict, by: number, run: () => unknown) => { ok: boolean; reason?: string } }).step;
  if (typeof step !== 'function') throw new Error('room-host: the room has no step(action, by, run): @w40k/net Room changed');
  const out = step.call(room, { type: 'SCENARIO_SYSTEM_WRITES', label }, 0, () => {
    const tx = new Tx(room.state);
    tx.apply('phase_enter', changes as never);
    return { success: true, phase: Number(room.state.meta?.phase ?? -1), batches: tx.batches, changes: tx.allChanges(), reverse: tx.reverse, events: tx.events, issues: tx.issues };
  });
  if (!out.ok) throw new Error(`room-host: system writes ${label} rejected: ${out.reason ?? '?'}`);
}

/** A GameHost over whatever room `room()` returns now (null: no game; reads are empty and dispatch fails). */
export function createRoomHost(room: () => RoomLike | null, opts: RoomHostOptions = {}): GameHost {
  let reader: { room: RoomLike; host: EngineHost } | null = null;
  const read = (): EngineHost | null => {
    const r = room();
    if (r === null) return null;
    if (reader === null || reader.room !== r) reader = { room: r, host: createEngineHost(r.ctx, r.state) };
    return reader.host;
  };
  const changed = (): void => opts.onChange?.();
  const host: GameHost = {
    id: opts.id ?? 'net-room',
    getState: () => (room()?.state ?? {}) as Dict,
    dispatch(action: Dict): DispatchSummary {
      const r = room();
      if (r === null) return { success: false, error: NO_ROOM, phaseBefore: -1, phaseAfter: -1, changes: 0, events: [] };
      const phaseBefore = Number(r.state.meta?.phase ?? -1);
      const seat = (opts.seatFor ?? defaultSeat)(r, action);
      const out = r.submit(seat, action);
      const phaseAfter = Number(r.state.meta?.phase ?? -1);
      if (!out.ok) return { success: false, error: out.reason ?? 'rejected', phaseBefore, phaseAfter, changes: 0, events: [] };
      const last = r.lastResult();
      const summary: DispatchSummary = {
        success: true,
        phaseBefore,
        phaseAfter,
        changes: last.batches.reduce((n, b) => n + b.changes.length, 0),
        events: last.events.map((e) => String((e as { type?: unknown }).type ?? '')),
      };
      if (last.result && typeof last.result === 'object') summary.result = JSON.parse(JSON.stringify(last.result)) as Dict;
      changed();
      return summary;
    },
    availableActions: () => read()?.availableActions!() ?? [],
    phaseProperty(name: string): unknown {
      const h = read();
      if (h === null) throw new Error(NO_ROOM);
      return h.phaseProperty!(name);
    },
    pendingWindow: () => read()?.pendingWindow!() ?? null,
    transitionToPhase(phase: number): void {
      const r = room();
      if (r === null) throw new Error(NO_ROOM);
      transitionRoomToPhase(r, phase, opts.afterTransition);
      changed();
    },
  };
  if (opts.selectUnit) host.selectUnit = opts.selectUnit;
  if (opts.selectedUnit) host.selectedUnit = opts.selectedUnit;
  if (opts.regions) host.regions = opts.regions;
  if (opts.busy) host.busy = opts.busy;
  return host;
}
