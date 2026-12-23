// @w40k/sim: seeded play-outs and branch comparison over the engine pipeline.
export { playOut, branch, REPORT_FORMAT } from './api.ts';
export type { RunOptions, PlayOutOptions, BranchOptions, PlayOutReport, BranchReport, OptionReport, RunMeta } from './api.ts';
export { runPlayout, runPlayoutState, VALID_STOPS } from './run.ts';
export type { Choice, PlayoutOptions, PlayoutResult, StopReason, TraceEntry } from './run.ts';
export { inProcessExecutor, planShards, planGuidedShards, defaultChunk, runShard } from './executor.ts';
export type { Executor, RunSpec, RunStats, Shard, Progress } from './executor.ts';
export { createPool } from './pool.ts';
export type { Endpoint, PoolOptions } from './pool.ts';
export type { WorkerRequest, WorkerReply } from './protocol.ts';
export { registerScenario, resolveScenario, isScenarioRef } from './scenario.ts';
export type { Scenario, ScenarioRef, ScenarioFactory, PolicyStreams, DriveEnv } from './scenario.ts';
export { randomPolicy, firstLegalPolicy, scriptedPolicy, byPhasePolicy, policyFromDriver } from './policy.ts';
export type { Policy, SeatPolicies, DecisionView, DispatchFeedback, ActionDriver } from './policy.ts';
export { seedSet, resolveSeeds, KeyedSeedSource, policyRng, aiSeed, toSeed, ENTRY_ORDINAL } from './seeds.ts';
export type { SeedSpec, StreamKey } from './seeds.ts';
export { summarize, sideView, paired, dist, rate, score } from './stats.ts';
export type { Summary, SideView, Dist, Rate, PairedDiff, PairedMetric } from './stats.ts';
export { forceCount, isUnitDestroyed, victoryPoints, vpLeader } from './metrics.ts';
export type { ForceCount } from './metrics.ts';
export { serializeReport, parseReport, stripResults } from './serialize.ts';
export type { Report } from './serialize.ts';
export type { JsonValue } from './json.ts';
// The real-game scenario: '@w40k/sim/game' (browser-safe, data injected) and '@w40k/sim/game-node' (Node: data from disk).
export { decidingPlayer, pausedOnPlayer } from './actor.ts';
