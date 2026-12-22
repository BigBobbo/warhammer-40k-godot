// The exit harness's roots: the calc live tables the Combat Calc itself built
// (test/fixtures/calc-live-*.json.gz), as engine states at the start of their
// turn, and three options per root.
import type { Action, State } from '@w40k/engine/core';
import type { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { KeyedSeedSource } from '@w40k/sim';
import type { Choice, Scenario } from '@w40k/sim';
import { calcTableToState } from '../../src/calc-table.ts';
import type { CalcLiveTable } from '../../src/calc-table.ts';
import { describeAction, stateAfter, whereOf } from '../../src/options.ts';
import { legalActions } from './scenario.ts';

export const EXIT_FIXTURES = ['orks-vs-custodes', 'ironhands-vs-wolves'] as const;

export interface ExitRoot {
  id: string;
  state: State;
  /** Where the options are taken (after entering the turn), or why they could not be. */
  where: string;
  options: Choice[];
}

/**
 * Baseline (no actions) + up to two single-action options from the legal
 * actions right after the turn starts. When the turn cannot be entered yet
 * (an unported rule) or lists nothing, the extra options are copies of the
 * baseline (still three options x n play-outs, as the exit asks).
 */
export function exitRoot(id: string, table: CalcLiveTable, deps: { zones: DeploymentZones; layouts: TerrainLayouts }, scenario: Scenario, seed = 1): ExitRoot {
  const { state } = calcTableToState(table, deps);
  const options: Choice[] = [{ id: 'policy', label: 'Policy plays', actions: [] }];
  let where = '';
  const entered = stateAfter(scenario, state, [], seed, { startPhase: true });
  let legal: Action[] = [];
  if (!entered.ok) where = `turn start fails: ${entered.error ?? ''}`;
  else {
    where = whereOf(entered.state);
    try {
      legal = legalActions(scenario.createContext(new KeyedSeedSource(seed), entered.state), entered.state).filter((a) => !String(a.type).startsWith('END_'));
    } catch (e) {
      where += ` (no legal actions: ${e instanceof Error ? e.message : String(e)})`;
    }
  }
  for (let k = 0; k < 2; k++) {
    const a = legal[k];
    options.push(a ? { id: `opt${k + 1}`, label: describeAction(a).slice(0, 60), actions: [a] } : { id: `opt${k + 1}`, label: `Policy plays (copy ${k + 1}: no option available)`, actions: [] });
  }
  return { id, state, where, options };
}
