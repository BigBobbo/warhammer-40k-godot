// A GameHost over the engine itself: an EngineContext and its live state,
// actions through the engine pipeline (dispatch), availableActions from the
// phase handler (the PhaseHandler.availableActions duck-type the AI driver and
// the board use), PhaseManager.transition_to_phase as the Godot ScenarioRunner
// does it. The engine game page renders from it; a board / app host wraps its
// own session instead.

import { dispatch, runDeferredCompletions, startPhase, transitionToPhase, Tx } from '@w40k/engine/core';
import { base as windowBase, getPendingStratagemWindow, hasPendingStratagemWindow } from '@w40k/engine/engine/windows';
import type { Action, EngineContext, State } from '@w40k/engine/core';
import type { Dict, DispatchSummary, GameHost } from './api.ts';

export interface EngineHostOptions {
  /** Called after every state change (dispatch, transition, selection): the page re-renders. */
  onChange?: () => void;
  /** Named screen regions for screenshots. */
  regions?: GameHost['regions'];
  busy?: GameHost['busy'];
  id?: string;
}

export interface EngineHost extends GameHost {
  readonly ctx: EngineContext;
  readonly state: State;
  /** Main._ready from a save: enter the saved phase (no outgoing phase). */
  start(): void;
}

export function summarize(phaseBefore: number, state: State, r: { success: boolean; error?: string; errors?: string[]; failure?: string; result?: unknown; changes?: readonly unknown[]; events?: ReadonlyArray<{ type: string }>; issues?: ReadonlyArray<unknown> }): DispatchSummary {
  const out: DispatchSummary = {
    success: r.success,
    phaseBefore,
    phaseAfter: Number(state.meta?.phase ?? -1),
    changes: r.changes?.length ?? 0,
    events: (r.events ?? []).map((e) => e.type),
  };
  if (!r.success) {
    if (r.error !== undefined) out.error = r.error;
    if (r.failure !== undefined) out.failure = r.failure;
    if (r.errors !== undefined) out.errors = [...r.errors];
  }
  if (r.issues && r.issues.length > 0) out.issues = r.issues.map((i) => JSON.stringify(i));
  if (r.result !== undefined && r.result !== null && typeof r.result === 'object') out.result = JSON.parse(JSON.stringify(r.result)) as Dict;
  return out;
}

/** meta.phase -> its phase_state section (the phase node's members). */
const PHASE_SECTION: { [p: number]: string } = { 0: 'formations', 2: 'redeploy', 3: 'roll_off', 13: 'first_turn_roll_off', 4: 'scout', 6: 'command', 7: 'movement', 8: 'shooting', 9: 'charge', 10: 'fight', 11: 'scoring' };

export function createEngineHost(ctx: EngineContext, state: State, opts: EngineHostOptions = {}): EngineHost {
  let selected: string | null = null;
  const changed = (): void => opts.onChange?.();
  const host: EngineHost = {
    id: opts.id ?? 'engine-page',
    ctx,
    state,
    start() {
      startPhase(ctx, state);
      changed();
    },
    getState: () => state as Dict,
    dispatch(action: Dict): DispatchSummary {
      const before = Number(state.meta?.phase ?? -1);
      const r = dispatch(ctx, state, action as Action);
      const s = summarize(before, state, r as never);
      changed();
      return s;
    },
    availableActions(): Dict[] {
      const h = ctx.registry.get(Number(state.meta?.phase)) as { availableActions?: (c: EngineContext, s: State) => Dict[] } | undefined;
      return h?.availableActions ? h.availableActions(ctx, state) : [];
    },
    selectUnit(unitId: string | null): boolean {
      if (unitId !== null && !Object.prototype.hasOwnProperty.call(state.units ?? {}, unitId)) return false;
      selected = unitId;
      changed();
      return true;
    },
    selectedUnit: () => selected,
    phaseProperty(name: string): unknown {
      // The phase node's member: its phase_state section (the engine keeps Godot's phase members there), else
      // BasePhase's window members. Same lookup as the engine scenario harness (Y3b phaseProperty), minus its
      // fight-sequencer host object.
      const phase = Number(state.meta?.phase);
      const section = PHASE_SECTION[phase];
      const ps = (state.phase_state ?? {}) as Dict;
      if (section && ps[section] && Object.prototype.hasOwnProperty.call(ps[section], name)) return ps[section][name];
      const b = windowBase(state) as Dict;
      if (Object.prototype.hasOwnProperty.call(b, name)) return b[name];
      throw new Error(`phase member '${name}' has no engine equivalent (phase ${phase})`);
    },
    pendingWindow() {
      if (!hasPendingStratagemWindow(state)) return null;
      const w = getPendingStratagemWindow(state) as Dict;
      return { player: Number(w.player), window_id: String(w.window_id) };
    },
    transitionToPhase(phase: number): void {
      // PhaseManager.transition_to_phase(n) with the current phase instance exiting (ScenarioRunner step 5).
      const tx = new Tx(state);
      transitionToPhase(ctx, state, tx, phase, { hasCurrent: true });
      runDeferredCompletions(ctx, state, tx);
      changed();
    },
  };
  if (opts.regions) host.regions = opts.regions;
  if (opts.busy) host.busy = opts.busy;
  return host;
}
