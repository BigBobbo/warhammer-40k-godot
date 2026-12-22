// Where the what-if root comes from (.llm/whatif-ui-design.md §2): a state as
// is, or a recorded game with a timeline of decision points (the root is
// rebuilt by replaying the game's actions up to the chosen point, with the
// same seed: deterministic).

import type { Action, State } from '@w40k/engine/core';
import { runPlayoutState } from '@w40k/sim';
import type { JsonValue, Scenario } from '@w40k/sim';
import { whereOf } from './options.ts';

export interface TimelinePoint {
  /** Actions replayed before this point. */
  index: number;
  round: number;
  player: number;
  phase: number;
  label: string;
}

export interface RootSource {
  id: string;
  label: string;
  /** Decision points; [] = only the state as is. */
  timeline(): TimelinePoint[];
  /** The root at a timeline index (null: the source's own state). */
  stateAt(index: number | null): State;
  /**
   * Recorded games only: the turn played from timeline index `index` (the
   * actions until the battle round or the active player changes) and the seed
   * the game was played with (its dice, via Choice.diceSeed).
   */
  turn?(index: number): { actions: Action[]; diceSeed: number; label: string };
  /** The root has not entered its phase yet (a calc live table at the start of a turn): runs start it (startPhase). */
  startPhase?: boolean;
}

/** A state as is (a loaded save, a fixture). `startPhase`: the state has not entered meta.phase yet. */
export function stateSource(id: string, label: string, state: State, startPhase = false): RootSource {
  const src: RootSource = { id, label, timeline: () => [], stateAt: () => structuredClone(state) as State };
  if (startPhase) src.startPhase = true;
  return src;
}

export interface RecordedGame {
  /** The game's start (entered with startPhase when `startPhase`). */
  start: State;
  seed: number;
  actions: Action[];
  startPhase?: boolean;
}

/** Record a game by playing it out with the scenario's policies (demo and tests). */
export function recordGame(scenario: Scenario, start: State, seed: number, policy: JsonValue | undefined, opts: { startPhase?: boolean; untilRound?: number } = {}): RecordedGame {
  const { result } = runPlayoutState(scenario, start, null, seed, 0, policy, { startPhase: opts.startPhase, untilRound: opts.untilRound, trace: true });
  return { start, seed, actions: (result.trace ?? []).map((t) => t.action), startPhase: opts.startPhase };
}

/** A recorded game: the timeline has one point at the start of every (round, player, phase) the game went through. */
export function recordedSource(id: string, label: string, scenario: Scenario, game: RecordedGame, keepPhases?: ReadonlySet<number>): RootSource {
  const at = (index: number): State => {
    const { result, state } = runPlayoutState(scenario, game.start, { id: 'replay', actions: game.actions.slice(0, index) }, game.seed, 0, undefined, { startPhase: game.startPhase, maxActions: index });
    if (result.stop === 'choice_failed' || result.stop === 'error') throw new Error(`replay of ${id} failed at action ${index}: ${result.error ?? result.stop}`);
    return state;
  };
  let points: TimelinePoint[] | null = null;
  // round|player before each action (filled by the timeline walk).
  const turnKeys: string[] = [];
  const tk = (st: State): string => `${Number(st.meta.battle_round)}|${Number(st.meta.active_player)}`;
  const src: RootSource = {
    id,
    label,
    timeline() {
      if (points) return points;
      const pts: TimelinePoint[] = [];
      let last = '';
      // Walk the game once (onAction), noting where each (round, player, phase) starts.
      const note = (state: State, i: number): void => {
        turnKeys[i] = tk(state);
        const key = whereOf(state);
        const phase = Number(state.meta.phase);
        if (key !== last && (!keepPhases || keepPhases.has(phase))) pts.push({ index: i, round: Number(state.meta.battle_round), player: Number(state.meta.active_player), phase, label: key });
        last = key;
      };
      const { state: s0 } = runPlayoutState(scenario, game.start, null, game.seed, 0, undefined, { startPhase: game.startPhase, maxActions: 0 });
      note(s0, 0);
      runPlayoutState(scenario, game.start, { id: 'walk', actions: game.actions }, game.seed, 0, undefined, { startPhase: game.startPhase, maxActions: game.actions.length, onAction: note });
      points = pts;
      return points;
    },
    stateAt: (index) => at(index ?? 0),
    turn(index) {
      src.timeline();
      let j = index;
      while (j < game.actions.length && turnKeys[j] === turnKeys[index]) j++;
      const [round, player] = (turnKeys[index] ?? '?|?').split('|');
      return { actions: game.actions.slice(index, j), diceSeed: game.seed, label: `R${round} P${player} as played` };
    },
  };
  return src;
}
