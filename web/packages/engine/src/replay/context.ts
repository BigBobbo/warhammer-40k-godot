// The engine context a recorded (or what-if) game runs with in engine mode,
// browser-safe: the real phase registry, the real core listeners (mission
// objective control at phase end / turn end), the recorded seats, Godot's
// test-seed RNG scheme when the recording used it (plan §2.3 rule 3; the
// counter starts where Godot's did), every ported codex module registered on
// ctx.codex (Godot calls all its codex modules for every game; each one guards
// on its own faction), the ctx.data tables the HOST passes (Godot has them all
// loaded; parts.data overrides individual tables), the live stratagem rules,
// and the AI window decisions the bundle recorded (plan §10.2c:
// ScriptedWindowDecider, from `windowDecisionCursor`).
//
// No file access here: Node hosts use engineContextFor (engine-context.ts,
// tables from node-data.ts); a browser host builds its tables with
// engineDataFromJson (src/engine/engine-data.ts) on imported JSON.

import { registerCodexModules } from '../codex/register.ts';
import { createContext, seatsFromState } from '../core/registry.ts';
import type { EngineContext } from '../core/registry.ts';
import type { EngineData } from '../engine/context.ts';
import { missionCoreHooks } from '../missions/hooks.ts';
import { CORE_TURN_ENDING_HOOKS } from '../phases/scoring/turn-end.ts';
import { SeedSource } from '../rng/seeds.ts';
import { ScriptedWindowDecider } from '../engine/windows/decider.ts';
import type { RecordedWindowDecision } from '../engine/windows/decider.ts';
import { liveStratagemRules } from '../stratagems/live-rules.ts';
import { DEFAULT_SETTINGS } from '../engine/context.ts';
import { godotDefectsForState } from '../engine/defects.ts';
import { withCommandPhaseService } from '../phases/command/services.ts';
import { engineRegistry } from './registry.ts';
import type { ReplaySource } from './source.ts';

export { ENGINE_DATA_FILES, engineDataFromJson } from '../engine/engine-data.ts';
export type { EngineDataFile } from '../engine/engine-data.ts';
export { stampTokenLoadouts } from './token-stamping.ts';
export { replay } from './replayer.ts';
export { fromBundle, toReplaySource } from './source.ts';

export interface EngineContextOptions {
  /** Index of the first recorded AI window decision the scripted decider answers with (segment replay). Default 0. */
  windowDecisionCursor?: number;
}

/** What createEngineContext reads from a source: a ReplaySource, or just `{ initialState }` for a fresh game. */
export type EngineContextSource = Pick<ReplaySource, 'initialState'> & Partial<Pick<ReplaySource, 'rng' | 'aiWindowDecisions'>>;

/** The bundle's AI window decisions as a scripted decider positioned at `cursor` (null when the source recorded none). */
export function scriptedWindowDecider(source: EngineContextSource, cursor = 0): ScriptedWindowDecider | null {
  if (source.aiWindowDecisions === undefined) return null;
  const d = new ScriptedWindowDecider(source.aiWindowDecisions as RecordedWindowDecision[]);
  d.next = cursor;
  return d;
}

/** The engine-mode context over the given ctx.data tables (browser-safe). */
export function createEngineContext(data: EngineData, source: EngineContextSource, parts: Partial<Parameters<typeof createContext>[0]> = {}, opts: EngineContextOptions = {}): EngineContext {
  const seeds = source.rng ? new SeedSource({ testModeSeed: source.rng.testModeSeed, counter: source.rng.counter }) : new SeedSource();
  const { hooks, data: dataOverrides, stratagemRules, settings, ...rest } = parts;
  // The game's own rules (meta.rules_profile; absent = Godot-faithful) unless the caller sets godotDefects.
  const godotDefects = settings?.godotDefects ?? godotDefectsForState(source.initialState);
  const ctx = createContext({
    registry: engineRegistry(),
    seats: seatsFromState(source.initialState),
    seeds,
    codex: registerCodexModules(),
    turnEndingHooks: CORE_TURN_ENDING_HOOKS,
    data: { ...data, ...(dataOverrides ?? {}) },
    windowDecider: scriptedWindowDecider(source, opts.windowDecisionCursor ?? 0),
    hooks: { ...missionCoreHooks(), ...(hooks ?? {}) },
    ...rest,
    settings: { ...DEFAULT_SETTINGS, ...(settings ?? {}), godotDefects },
  });
  // Item 2.14: the rules queries the stratagem layer can get from ported modules (parts.stratagemRules overrides).
  ctx.stratagemRules = { ...liveStratagemRules(ctx), ...(stratagemRules ?? {}) };
  // Item 2.11: CommandPhase statics other modules call (parts.services.CommandPhase overrides).
  return withCommandPhaseService(ctx);
}
