// Run one converted scenario through the harness (shared by the converter's
// --run report and test/scenarios-engine.test.ts).

import { ScenarioRun } from './harness.ts';
import type { PrimaryMissionsMode, ScenarioAiFactory } from './harness.ts';
import { UnportedRuleError } from '../../../src/phases/unported.ts';
import type { ConvertedScenario } from './classify.ts';

export interface RunResult {
  id: string;
  phase: number | null;
  /** blocked = the engine threw UnportedRuleError (another item's rule); `blockedBy` names it. */
  outcome: 'pass' | 'fail' | 'unsupported' | 'blocked' | 'error';
  blockedBy?: string;
  /** Godot step index of the first non-passing step. */
  failedAt?: number;
  failedAct?: string;
  error?: string;
  stepsRun: number;
}

export function runConverted(c: ConvertedScenario, primaryMissions: PrimaryMissionsMode = 'unported', ai: ScenarioAiFactory | null = null): RunResult {
  const base = { id: c.id, phase: c.phase, stepsRun: 0 };
  let run: ScenarioRun;
  try {
    run = new ScenarioRun({ id: c.id, ...c.options, steps: [] }, primaryMissions, ai);
  } catch (e) {
    if (e instanceof UnportedRuleError) return { ...base, outcome: 'blocked', blockedBy: e.item, error: `set-up: ${e.message}` };
    return { ...base, outcome: 'error', error: `set-up: ${(e as Error).message}` };
  }
  for (const s of c.steps) {
    let o;
    try {
      o = run.step(s);
    } catch (e) {
      if (e instanceof UnportedRuleError) return { ...base, outcome: 'blocked', blockedBy: e.item, failedAt: Number(s._i), failedAct: s.act, error: e.message };
      // The AI driver's NotPortedError (@w40k/ai): the AI reached a site another item has not ported (matched by name: the engine does not depend on @w40k/ai).
      if ((e as Error).name === 'NotPortedError') return { ...base, outcome: 'blocked', blockedBy: String((e as { site?: string }).site ?? ''), failedAt: Number(s._i), failedAct: s.act, error: (e as Error).message };
      return { ...base, outcome: 'error', failedAt: Number(s._i), failedAct: s.act, error: `${(e as Error).name}: ${(e as Error).message}` };
    }
    base.stepsRun++;
    if (o.status !== 'pass') return { ...base, outcome: o.status, failedAt: Number(s._i), failedAct: s.act, error: o.error };
  }
  return { ...base, outcome: 'pass' };
}
