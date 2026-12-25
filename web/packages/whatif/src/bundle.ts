// A recorded Godot game (a replay bundle, .json / .json.gz) as a what-if start
// (.llm/whatif-ui-design.md §2): the root is Godot's own state before action N,
// rebuilt from the bundle's recorded writes (its initial snapshot, then each
// action's _replay_diffs / unrecorded_diffs and the phase events' state_diffs,
// as the engine's segment replay does). Exact by construction: no engine
// re-simulation is involved. The timeline has one point per phase start (round
// · player · phase); any action index 0..N can be picked too.

import { applyStateChanges } from '@w40k/engine/core';
import type { State } from '@w40k/engine/core';
import { phaseName } from '@w40k/engine/state';
import type { RootSource, TimelinePoint } from './sources.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- engine state / recordings are untyped JSON
type Dict = { [k: string]: any };

export interface ReplayBundle {
  initial_snapshot: Dict;
  actions: Dict[];
  phase_events: Dict[];
  [k: string]: unknown;
}

export function isReplayBundle(x: unknown): x is ReplayBundle {
  const b = x as Dict;
  return typeof b === 'object' && b !== null && typeof b.initial_snapshot === 'object' && Array.isArray(b.actions) && Array.isArray(b.phase_events);
}

export interface BundleSource extends RootSource {
  /** Recorded actions: stateAt(i) for every i in 0..actionCount. */
  actionCount: number;
}

/** Is the source an action-indexed recording (any index 0..actionCount is a valid point)? */
export function isBundleSource(s: RootSource): s is BundleSource {
  return typeof (s as BundleSource).actionCount === 'number';
}

/** One point per phase start: the state before the first action after the event (label: where the game is). */
export function bundleTimeline(b: ReplayBundle): TimelinePoint[] {
  const byIndex = new Map<number, TimelinePoint>();
  for (const e of b.phase_events) {
    const index = Number(e.after_action_index) + 1;
    if (!(index >= 0 && index <= b.actions.length)) continue;
    const phase = Number(e.phase);
    const round = Number(e.battle_round ?? 1);
    const player = Number(e.active_player ?? 0);
    // Several events after the same action (a phase that completed on entry): the last one is where the game is.
    byIndex.set(index, { index, round, player, phase, label: `R${round} · P${player} · ${phaseName(phase) ?? `phase ${phase}`} (action ${index})` });
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

/** Godot's state before action `index` (every action < index and every phase event after action index-1 applied). */
export function bundleStateAt(b: ReplayBundle, index: number, from?: { index: number; state: State }): State {
  const target = Math.max(0, Math.min(b.actions.length, Math.trunc(index)));
  const resume = from !== undefined && from.index <= target;
  // A resumed state holds every action < from.index and every event after action from.index-1;
  // a fresh one starts with the events after "action -1" (before the first action).
  let ai = resume ? from.index : 0;
  const state = (resume ? structuredClone(from.state) : structuredClone(b.initial_snapshot)) as State;
  const firstEvent = resume ? ai : -1;
  let ei = b.phase_events.findIndex((e) => Number(e.after_action_index) >= firstEvent);
  if (ei < 0) ei = b.phase_events.length;
  for (;;) {
    while (ei < b.phase_events.length && Number(b.phase_events[ei].after_action_index) === ai - 1) {
      applyStateChanges(state, (b.phase_events[ei].state_diffs ?? []) as unknown[]);
      ei += 1;
    }
    if (ai >= target) break;
    const a = b.actions[ai];
    applyStateChanges(state, (a.action?._replay_diffs ?? []) as unknown[]);
    applyStateChanges(state, (a.unrecorded_diffs ?? []) as unknown[]);
    ai += 1;
  }
  return state;
}

/** A recorded game as a source (the last computed state is kept, so stepping forward is incremental). */
export function bundleSource(id: string, label: string, b: ReplayBundle): BundleSource {
  let last: { index: number; state: State } | undefined;
  const timeline = bundleTimeline(b);
  return {
    id,
    label,
    actionCount: b.actions.length,
    timeline: () => timeline,
    stateAt(index: number | null): State {
      const i = index ?? timeline[0]?.index ?? 0;
      const s = bundleStateAt(b, i, last);
      last = { index: Math.max(0, Math.min(b.actions.length, Math.trunc(i))), state: s };
      return structuredClone(s) as State;
    },
  };
}
