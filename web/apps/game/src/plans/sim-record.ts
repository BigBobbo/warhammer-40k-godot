// A simulated game as a frame-exact recording for the replay viewer (R1's StoredReplay, apps/game core/replay.ts,
// format "w40k-web-replay" v1): the state after the driver's phase start, then one `result` entry per dispatch with
// the engine's write batches (toWireBatches of the DispatchResult) and, as the Room does, one `untracked` batch for
// any write the engine made outside its transaction. The viewer plays it with applyBatches: no engine, no dice, so
// "Watch game k" shows exactly the game the simulator's row reports.
import type { Action, DispatchResult, State } from '@w40k/engine/core';
import { applyBatches, diffStates, toWireBatches, wire } from '@w40k/net';
import type { WireBatch } from '@w40k/net';

type Dict = { [key: string]: unknown };

export const REPLAY_FORMAT = 'w40k-web-replay';
export const REPLAY_VERSION = 1;
/** Godot ReplayManager.FILTERED_ACTIONS (not replay steps): R1's core/replay.ts constant, imported from there once it is in this build. */
export const FILTERED_ACTIONS: readonly string[] = ['STAGE_MODEL_MOVE', 'UNDO_MODEL_MOVE', 'RESET_UNIT_MOVE', 'SELECT_UNIT', 'DESELECT_UNIT'];

export interface RecordedEntry {
  kind: 'result';
  seq: number;
  action: Dict;
  by: number;
  batches: WireBatch[];
  /** The result's log_text, when the engine gave one (the replay viewer's event panel prefers it). */
  logText?: string;
}

export interface SimReplay {
  format: typeof REPLAY_FORMAT;
  version: number;
  meta: {
    id: string;
    title: string;
    label: string;
    mode: string;
    createdAt: number;
    updatedAt: number;
    results: number;
    steps: number;
    battleRound: number;
    vp: { 1: number; 2: number };
    status: 'in_progress' | 'complete';
    winner?: number;
    gaps: number;
  };
  initial: Dict;
  entries: RecordedEntry[];
}

/** Where the plan-sim scenario reports a recorded game (sim-scenario.ts PlanSimInputs.record). */
export interface RecordSink {
  /** The state the recording starts from (after the driver entered the first phase). */
  start(state: State): void;
  /** One successful dispatch, with the live state after it. */
  dispatched(action: Action, r: DispatchResult, state: State): void;
}

const factionName = (state: Dict, p: number): string => {
  const f = (state.factions ?? {}) as Dict;
  const one = (f[String(p)] ?? {}) as Dict;
  return String(one.name ?? `Player ${p}`);
};
const vpOf = (state: Dict, p: number): number => Number(((state.players as Dict | undefined)?.[String(p)] as Dict | undefined)?.vp ?? 0);

export class SimRecorder implements RecordSink {
  initial: Dict | null = null;
  readonly entries: RecordedEntry[] = [];
  /** Writes outside the engine Tx (Room's safety net), per dispatch: [seq, paths]. */
  readonly untracked: Array<{ seq: number; type: string; paths: string[] }> = [];
  #shadow: Dict | null = null;
  #steps = 0;

  start(state: State): void {
    this.initial = { ...(wire(state) as Dict), __seq: 0 };
    this.#shadow = wire(state) as Dict;
  }

  dispatched(action: Action, r: DispatchResult, state: State): void {
    if (this.#shadow === null) return; // before start(): folded into the initial state
    const batches = toWireBatches(r.batches ?? []);
    applyBatches(this.#shadow, batches);
    const live = wire(state) as Dict;
    const untracked = diffStates(this.#shadow, live);
    const seq = this.entries.length + 1;
    if (untracked.length > 0) {
      batches.push({ source: 'untracked', changes: untracked });
      applyBatches(this.#shadow, [{ source: 'untracked', changes: untracked }]);
      this.untracked.push({ seq, type: String(action.type), paths: untracked.map((c) => c.path) });
    }
    const a = wire(r.action ?? action) as Dict;
    // by: the seat that took the action; 0 for an engine / system action with no player (as the Room records it)
    const logText = (r.result as Dict | undefined)?.log_text;
    this.entries.push({ kind: 'result', seq, action: a, by: Number(a.player ?? 0), batches, ...(logText ? { logText: String(logText) } : {}) });
    if (!FILTERED_ACTIONS.includes(String(a.type))) this.#steps++;
  }

  /** The finished recording (meta from the last state). */
  replay(id: string, label: string, now: number): SimReplay {
    if (this.initial === null || this.#shadow === null) throw new Error('SimRecorder: nothing recorded');
    const last = this.#shadow;
    const vp = { 1: vpOf(last, 1), 2: vpOf(last, 2) };
    const ended = (last.meta as Dict | undefined)?.game_ended === true;
    return {
      format: REPLAY_FORMAT,
      version: REPLAY_VERSION,
      meta: {
        id,
        title: `${factionName(this.initial, 1)} vs ${factionName(this.initial, 2)}`,
        label,
        mode: 'plan_sim',
        createdAt: now,
        updatedAt: now,
        results: this.entries.length,
        steps: this.#steps,
        battleRound: Number((last.meta as Dict | undefined)?.battle_round ?? 0),
        vp,
        status: ended ? 'complete' : 'in_progress',
        ...(ended ? { winner: vp[1] > vp[2] ? 1 : vp[2] > vp[1] ? 2 : 0 } : {}),
        gaps: 0,
      },
      initial: this.initial,
      entries: this.entries,
    };
  }
}

/** A recording's last state (what the viewer shows at its last step): the initial state with every entry applied. */
export function finalStateOf(r: SimReplay): Dict {
  const s = structuredClone(r.initial);
  delete s.__seq;
  for (const e of r.entries) applyBatches(s, e.batches);
  return s;
}
