// The browser 40k scenario (shared by Node and the page so both run the same
// code): a Combat Calc live table -> engine state (calcTableToState) -> the
// browser-safe engine context (@w40k/engine/engine-context, createEngineContext
// over engineDataFromJson tables) -> enter the root's phase, then end each phase
// in turn through the real pipeline until one is refused (no handler yet) or
// the turn ends. Stratagem windows are declined for both seats (a scripted
// decider: the AI window decider is AI4's), and an error a phase throws (an
// unported rule) ends the run as a step. Each step records success / error /
// phase / active player and the state hash, so a browser run can be compared
// with Node bit for bit.

import { dispatch, startPhase } from '@w40k/engine/core';
import { createEngineContext, engineDataFromJson } from '@w40k/engine/engine-context';
import type { EngineDataFile } from '@w40k/engine/engine-context';
import { computeStateHash } from '@w40k/engine/state';
import { calcTableToState } from '../calc-table.ts';
import type { CalcLiveTable } from '../calc-table.ts';

/** Declines every stratagem window (both seats). */
const DECLINE_ALL = { decide: () => ({ use: false }) };

export const PHASE_ENDS = ['END_COMMAND', 'END_MOVEMENT', 'END_SHOOTING', 'END_CHARGE', 'END_FIGHT', 'END_SCORING'] as const;

export interface CalcScenarioStep {
  action: string;
  success: boolean;
  error: string | null;
  phase: number;
  activePlayer: number;
  hash: number;
}

export interface CalcScenarioRun {
  units: number;
  rootHash: number;
  steps: CalcScenarioStep[];
}

/** Run the scenario on one live table. `files`: the parsed generated data files (ENGINE_DATA_FILES). */
export function runCalcEngineScenario(table: CalcLiveTable, files: { readonly [F in EngineDataFile]: unknown }, testModeSeed = 4242): CalcScenarioRun {
  const data = engineDataFromJson(files);
  const { state } = calcTableToState(table, { zones: data.deploymentZones, layouts: data.terrainLayouts });
  const ctx = createEngineContext(data, { initialState: state, rng: { testModeSeed, counter: 0 } }, { windowDecider: DECLINE_ALL });
  const run: CalcScenarioRun = { units: Object.keys(state.units).length, rootHash: computeStateHash(state), steps: [] };
  const step = (action: string, r: { success: boolean; error?: string }): boolean => {
    run.steps.push({ action, success: r.success, error: r.error ?? null, phase: Number(state.meta.phase), activePlayer: Number(state.meta.active_player), hash: computeStateHash(state) });
    return r.success;
  };
  const attempt = (action: string, f: () => { success: boolean; error?: string }): boolean => {
    try {
      return step(action, f());
    } catch (e) {
      return step(action, { success: false, error: `threw: ${String(e instanceof Error ? e.message : e)}` });
    }
  };
  if (!attempt('START_PHASE', () => startPhase(ctx, state))) return run;
  for (const type of PHASE_ENDS) {
    if (!attempt(type, () => dispatch(ctx, state, { type, player: Number(state.meta.active_player) }))) break;
  }
  return run;
}
