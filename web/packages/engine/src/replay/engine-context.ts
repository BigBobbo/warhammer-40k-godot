// The engine context a recorded game replays with in engine mode: the real
// phase registry, the real core listeners (mission objective control at phase
// end / turn end), the recorded seats, Godot's test-seed RNG scheme when the
// recording used it (plan §2.3 rule 3; the counter starts where Godot's did),
// and every ported codex module registered on ctx.codex (Godot calls all its
// codex modules for every game; each one guards on its own faction), and the
// full ctx.data table set Godot has loaded (node-data.ts; parts.data overrides
// individual tables), the live stratagem rules, and the AI window decisions the
// bundle recorded (plan §10.2c: ScriptedWindowDecider, from `windowDecisionCursor`).

import { registerCodexModules } from '../codex/register.ts';
import { createContext, seatsFromState } from '../core/registry.ts';
import type { EngineContext } from '../core/registry.ts';
import { missionCoreHooks } from '../missions/hooks.ts';
import { CORE_TURN_ENDING_HOOKS } from '../phases/scoring/turn-end.ts';
import { SeedSource } from '../rng/seeds.ts';
import { ScriptedWindowDecider } from '../engine/windows/decider.ts';
import type { RecordedWindowDecision } from '../engine/windows/decider.ts';
import { liveStratagemRules } from '../stratagems/live-rules.ts';
import { engineRegistry } from './registry.ts';
import { withCommandPhaseService } from '../phases/command/services.ts';
import { nodeEngineData } from './node-data.ts';
import type { ReplaySource } from './source.ts';

export interface EngineContextOptions {
  /** Index of the first recorded AI window decision the scripted decider answers with (segment replay). Default 0. */
  windowDecisionCursor?: number;
}

/** The bundle's AI window decisions as a scripted decider positioned at `cursor` (null when the source recorded none). */
export function scriptedWindowDecider(source: ReplaySource, cursor = 0): ScriptedWindowDecider | null {
  if (source.aiWindowDecisions === undefined) return null;
  const d = new ScriptedWindowDecider(source.aiWindowDecisions as RecordedWindowDecision[]);
  d.next = cursor;
  return d;
}

export function engineContextFor(source: ReplaySource, parts: Partial<Parameters<typeof createContext>[0]> = {}, opts: EngineContextOptions = {}): EngineContext {
  const seeds = source.rng ? new SeedSource({ testModeSeed: source.rng.testModeSeed, counter: source.rng.counter }) : new SeedSource();
  const { hooks, data, stratagemRules, ...rest } = parts;
  const ctx = createContext({
    registry: engineRegistry(),
    seats: seatsFromState(source.initialState),
    seeds,
    codex: registerCodexModules(),
    turnEndingHooks: CORE_TURN_ENDING_HOOKS,
    data: { ...nodeEngineData(), ...(data ?? {}) },
    windowDecider: scriptedWindowDecider(source, opts.windowDecisionCursor ?? 0),
    hooks: { ...missionCoreHooks(), ...(hooks ?? {}) },
    ...rest,
  });
  // Item 2.14: the rules queries the stratagem layer can get from ported modules (parts.stratagemRules overrides).
  ctx.stratagemRules = { ...liveStratagemRules(ctx), ...(stratagemRules ?? {}) };
  // Item 2.11: CommandPhase statics other modules call (parts.services.CommandPhase overrides).
  return withCommandPhaseService(ctx);
}
