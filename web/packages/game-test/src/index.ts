// @w40k/game-test: window.__game (api.ts), its engine host (engine-host.ts),
// the scenario format + set-up (scenario.ts), the browser loaders (browser.ts)
// and the Playwright driver (playwright.ts).
export { installGameTestApi, readPath, PHASE_NAMES } from './api.ts';
export type { GameTestApi, GameHost, DispatchSummary, LogEntry, LogLevel, PhaseInfo, Dict } from './api.ts';
export { createEngineHost, summarize } from './engine-host.ts';
export type { EngineHost, EngineHostOptions } from './engine-host.ts';
export { startScenarioGame, scenarioContext, prepareLoadedState, compareValue, checkState, checkCp, offerMatches, same, PORTABLE_ACTS } from './scenario.ts';
export type { Scenario, ScenarioStep, StepCheck } from './scenario.ts';
