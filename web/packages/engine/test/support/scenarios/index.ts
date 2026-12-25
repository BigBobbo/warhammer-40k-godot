// The Godot scenario harness (Y3b), shared with packages that drive scenarios
// with more than the engine (packages/sim: live AI seats played by @w40k/ai).
// Exported as @w40k/engine/testing/scenarios. Node only (reads the fixtures).
import { fileURLToPath } from 'node:url';

export { ScenarioRun, aiActionDelay, compare, fixturePath, hasExpectation, readFixtureInfo, walk } from './harness.ts';
export type { AttackDialogModel, Scenario, ScenarioAi, ScenarioAiFactory, ScenarioAiHooks, ScenarioStep, ScenarioUiHooks, StepOutcome, SuggestionCard } from './harness.ts';
export { convertScenario } from './classify.ts';
export type { ConvertedScenario, FixtureInfo, ScenarioStatus } from './classify.ts';
export { runConverted, UI_EMULATION_ACTS } from './run.ts';
// The GDScript subset's interpreter, for hosts that run a scenario's scripts against their own objects (run-all's MainMenu model).
export { Interpreter, parseScript, ScriptRuntimeError, UnsupportedScript } from './gdscript.ts';
export type { HostObject } from './gdscript.ts';
export type { RunResult } from './run.ts';

/** test/fixtures/scenarios/: converted.json (every Godot scenario, classified), expected.json, REPORT.md. */
export const SCENARIO_FIXTURES_DIR = fileURLToPath(new URL('../../fixtures/scenarios/', import.meta.url));
