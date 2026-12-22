// Setup-phase AI oracle: replays a recorded Godot AI-vs-AI game (replay bundle
// v2, web/packages/engine/test/fixtures/replay) and, before every action Godot's
// AI took in a setup phase, asks the TS AI for its decision on the same state,
// then runs AIPlayer's submit / failed-deployment chain (driver/deploy-fallback)
// against the engine's phase validation. The action that chain ends with must
// equal the recorded action (positions compared as exact float32).
//
// State: recorded mode (Godot's own writes inside the real core), so the AI
// sees exactly the snapshot Godot's AI saw. Phase-local Godot state that is
// not in the snapshot (the first-turn roll-off's _roll_complete) comes from a
// second, engine-mode copy driven by the same recorded actions.
//
// The AI RNG is one stream for both seats (AIDecisionMaker statics), seeded
// with the bundle's seed.ai_seed (AIBenchmarkRunner: set_ai_seed(bench seed)),
// and carried across every setup decision in order, so a divergence anywhere
// shows up at the first action it changes.

import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloneValue, dispatch, startPhase, type Action, type EngineContext, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, recordedContext } from '@w40k/engine/replay';
import { deploymentAvailableActions, deploymentPhase, firstTurnAvailableActions } from '@w40k/engine/phases/setup';
import { Phase } from '@w40k/engine/state';
import { createAiContext } from '../../src/context.ts';
import type { AbilityEffectsTable } from '../../src/eval/abilities.ts';
import { aiDataFrom, configLayers, type AiData } from '../../src/data.ts';
import { createAiMemory, type AiMemory } from '../../src/memory.ts';
import { loadConfigOverrides } from '../../src/params.ts';
import { setAiSeed } from '../../src/rng.ts';
import { decide } from '../../src/decide.ts';
import { handleFailedDeployment, type Submit } from '../../src/driver/deploy-fallback.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- bundles are untyped JSON
type Obj = { [k: string]: any };

export const REPLAY_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'engine', 'test', 'fixtures', 'replay');
const AI_DATA = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'data', 'generated', 'ai-data.json');

export function loadAiData(): AiData {
  return aiDataFrom(JSON.parse(readFileSync(AI_DATA, 'utf8')));
}

const ABILITY_TABLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'engine', 'src', 'data', 'generated', 'abilities-tables.json');
export const ABILITY_EFFECTS: AbilityEffectsTable = JSON.parse(readFileSync(ABILITY_TABLES, 'utf8')).ABILITY_EFFECTS;

/**
 * Where an AI oracle reads recorded game `file`: the 2.0.0 recording in engine
 * test/fixtures/replay-legacy-2.0/ when it exists, else test/fixtures/replay/. The AI
 * oracles index Godot's recorded actions; exporter 2.1.0 re-recordings (R1) add the
 * phase-completing actions. Same rule as the engine's oracleBundleUrl.
 */
export function bundlePath(file: string): string {
  const legacy = join(REPLAY_DIR, '..', 'replay-legacy-2.0', file);
  return existsSync(legacy) ? legacy : join(REPLAY_DIR, file);
}

export function readBundle(file: string): Obj {
  return JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(bundlePath(file)))));
}

/** The 2.0.0 recordings of the games test/fixtures/replay/ now holds as 2.1.0 re-recordings (engine test/support/bundle-path.ts oracleBundleUrl). */
const LEGACY_REPLAY_DIR = join(REPLAY_DIR, '..', 'replay-legacy-2.0');

/**
 * The bundle a Godot oracle was exported AGAINST, for goldens that address a bundle's
 * snapshots by step index (godot-ai-setup.json.gz): exporter 2.1.0 re-recordings insert
 * the phase-completing actions, which shifts those indices, so the 2.0.0 recording in
 * replay-legacy-2.0/ wins when it exists (as the engine's oracleBundleUrl); else readBundle.
 */
export function readOracleBundle(file: string): Obj {
  const legacy = join(LEGACY_REPLAY_DIR, file);
  return existsSync(legacy) ? JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(legacy)))) : readBundle(file);
}

/** readOracleBundle's file path: the 2.0.0 recording in replay-legacy-2.0/ when it exists, else test/fixtures/replay/. */
export function oracleBundlePath(file: string): string {
  const legacy = join(LEGACY_REPLAY_DIR, file);
  return existsSync(legacy) ? legacy : join(REPLAY_DIR, file);
}

export const SETUP_PHASES: ReadonlySet<number> = new Set([Phase.FORMATIONS, Phase.DEPLOYMENT, Phase.REDEPLOYMENT, Phase.ROLL_OFF, Phase.SCOUT, Phase.FIRST_TURN_ROLLOFF]);

/** Keys Godot adds to an action after the AI hands it over (route_action timestamp, the phase's log line). */
const NOT_AI_KEYS = new Set(['timestamp', '_log_text', '_replay_diffs']);
/** Keys decide() attaches that AIPlayer consumes and the bundle does not keep. */
const DRIVER_CONSUMED = new Set(['_ai_thinking_steps', '_ai_decision_records', '_ai_thinking_context']);

export interface SetupCheck {
  index: number;
  type: string;
  player: number;
  ok: boolean;
  detail: string;
  /** Actions the driver submitted that the phase rejected before the accepted one. */
  rejected: number;
}

export interface SetupOracleResult {
  file: string;
  checks: SetupCheck[];
  /** First failure (index), or -1. */
  firstFailure: number;
  /** Why the run stopped early, if it did (an exception from an unported part). */
  stopped: string | null;
}

function plain(v: unknown): unknown {
  return JSON.parse(JSON.stringify(v));
}

/** Compare the TS action with the recorded one: same non-driver keys, equal values (numbers exactly). */
export function diffActions(mine: Obj, recorded: Obj): string {
  const a = plain(mine) as Obj;
  const b = plain(recorded) as Obj;
  const ka = Object.keys(a).filter((k) => !DRIVER_CONSUMED.has(k) && !NOT_AI_KEYS.has(k)).sort();
  const kb = Object.keys(b).filter((k) => !NOT_AI_KEYS.has(k)).sort();
  if (ka.join(',') !== kb.join(',')) return `keys differ: ts [${ka}] vs godot [${kb}]`;
  for (const k of ka) {
    const x = JSON.stringify(a[k]);
    const y = JSON.stringify(b[k]);
    if (x !== y) return `${k}: ts ${x.slice(0, 400)} vs godot ${y.slice(0, 400)}`;
  }
  return '';
}

export interface OracleOptions {
  /** Stop at the first failing check (the AI RNG and memory are off after it). Default true. */
  stopAtFirstFailure?: boolean;
  log?: (msg: string) => void;
  /** Negative control: seed the AI RNG with seed.ai_seed + seedDelta. */
  seedDelta?: number;
}

/** Run the setup-phase oracle over one bundle. */
export function runSetupOracle(file: string, data: AiData = loadAiData(), opts: OracleOptions = {}): SetupOracleResult {
  const b = readBundle(file);
  const source = fromBundle(b, file);
  const { ctx: recCtx } = recordedContext(source);
  const state: State = cloneValue(source.initialState);
  const engCtx: EngineContext = engineContextFor(source);
  const estate: State = cloneValue(source.initialState);
  if (recCtx.registry.get(Number(state.meta.phase)) !== undefined) startPhase(recCtx, state);
  let engineAlive = true;
  try {
    startPhase(engCtx, estate);
  } catch {
    engineAlive = false;
  }

  const mem: AiMemory = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  setAiSeed(mem, Number(b.seed.ai_seed) + (opts.seedDelta ?? 0));
  const log = opts.log ?? (() => {});
  const result: SetupOracleResult = { file, checks: [], firstFailure: -1, stopped: null };

  for (const step of source.steps) {
    if (step.kind !== 'action') continue;
    const phase = Number(state.meta.phase);
    const recorded = b.actions[step.actionIndex!].action as Obj;
    if (!SETUP_PHASES.has(phase)) break;
    const player = Number(state.meta.active_player);
    try {
      const check = checkOne(mem, data, engCtx, state, estate, engineAlive, phase, player, step.actionIndex!, recorded, log);
      result.checks.push(check);
      if (!check.ok && result.firstFailure < 0) {
        result.firstFailure = check.index;
        if (opts.stopAtFirstFailure ?? true) return result;
      }
    } catch (e) {
      result.stopped = `action ${step.actionIndex} (${recorded.type}): ${(e as Error).message}`;
      return result;
    }
    const act = cloneValue(step.action!) as Action;
    const r = dispatch(recCtx, state, act);
    if (!r.success) {
      result.stopped = `recorded replay rejected action ${step.actionIndex}: ${r.error}`;
      return result;
    }
    if (engineAlive) {
      try {
        const er = dispatch(engCtx, estate, cloneValue(step.action!) as Action);
        if (!er.success) engineAlive = false;
      } catch {
        engineAlive = false;
      }
    }
  }
  return result;
}

function checkOne(mem: AiMemory, data: AiData, engCtx: EngineContext, state: State, estate: State, engineAlive: boolean,
  phase: number, player: number, index: number, recorded: Obj, log: (m: string) => void): SetupCheck {
  const c = createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine: engCtx, state, log });
  let available: Obj[];
  if (phase === Phase.DEPLOYMENT) available = deploymentAvailableActions(state);
  else if (phase === Phase.FIRST_TURN_ROLLOFF) {
    if (!engineAlive) throw new Error('engine-mode copy stopped before the first-turn roll-off (its phase-local state is needed)');
    available = firstTurnAvailableActions(estate).map((a) => ({ ...a, player: Number(state.meta.active_player) }));
  } else throw new Error(`no available-actions source for phase ${phase} in this harness`);
  // AIPlayer._execute_next_action: drop units that permanently failed deployment.
  const failed = mem.driver.failedDeployUnitIds;
  if (failed.length > 0) available = available.filter((a) => !(['DEPLOY_UNIT', 'PLACE_IN_RESERVES'].includes(a.type) && failed.includes(a.unit_id)));

  const decision = decide(c, phase, cloneValue(state), available, player) as Obj;
  decision.player = player;
  if ('_ai_player_override' in decision) decision.player = Number(decision._ai_player_override);
  mem.driver.currentPhaseActions += 1;

  const submit: Submit = (action) => {
    if (phase !== Phase.DEPLOYMENT) return { success: true };
    const v = deploymentPhase.validate(engCtx, state, action as Action);
    return v.valid ? { success: true } : { success: false, error: (v.errors ?? []).join('; ') };
  };
  let final: Obj | null = decision;
  let rejected = 0;
  const first = submit(decision);
  if (!first.success) {
    rejected += 1;
    log(`#${index} P${player} ${decision.type} ${decision.unit_id ?? ''} rejected: ${String(first.error)}`);
    if (decision.type === 'DEPLOY_UNIT') {
      const fb = handleFailedDeployment(c, cloneValue(state), player, decision, submit);
      rejected += fb.submitted.length - (fb.accepted ? 1 : 0);
      final = fb.accepted;
    } else final = null;
  }
  const detail = final === null ? 'the driver ended with no accepted action' : diffActions(final, recorded);
  return { index, type: String(recorded.type), player, ok: detail === '', detail, rejected };
}
