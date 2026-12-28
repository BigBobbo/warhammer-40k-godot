// Node AI-vs-AI benchmark game: the drop-in for 40k/autoloads/AIBenchmarkRunner.gd
// (Phase 7, plan §4: point the AI lab and its loops at a Node runner, no Godot boot).
//
// Same inputs (the Godot --bench-* flags, same defaults), same outputs:
//   - the result JSON (AIBenchmarkRunner._collect_result) at --bench-out, and
//   - the `wh40k_ai_game_record` v1 (40k/scripts/AIGameRecord.gd) at
//     --bench-record-out (default: <out basename>.record.json),
// both resolved against the Godot user-data dir like Godot's "user://" paths, so
// tools/ai_lab (run_lanes.py, build_index.py, ...) and run_ai_benchmark.sh's
// aggregation read them unchanged. See README.md for the field-by-field mapping
// and what differs.
//
// The game is played by @w40k/ai's AiDriver (AIPlayer) on @w40k/engine with the
// seeding AIBenchmarkRunner uses: RulesEngine.set_test_seed(seed) and
// SecondaryMissionManager.set_test_seed(seed) = the engine's test-mode seed,
// AIDecisionMaker.set_ai_seed(seed) = setAiSeed.
//
// Start states:
//   --bench-fixture=<name>         a .w40ksave (user://saves, 40k/tests/saves, 40k/saves,
//                                  40k/tools/parity/fixtures) or a path to one;
//   --bench-fixture=bundle:<path>  a replay bundle's initial snapshot: the state
//                                  AIBenchmarkRunner._kick_off produced in a recorded Godot
//                                  game (11e decks, dispositions and layout already applied),
//                                  with the bundle's seed and RNG counter. This is what the
//                                  equivalence check runs (test/ai-lab.test.ts).
// The kick-off steps that are not ported (--bench-11e deck reset, --bench-dispositions,
// --bench-layout / --bench-deployment: MissionManager / SecondaryMissionManager, item 2.10)
// end the game with status "error" naming them, instead of silently playing another game.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { applyStateChanges, bumpStateEpoch, cloneValue, dispatch, enterPipeline, exitPipeline, startPhase, trackState, Tx } from '@w40k/engine/core';
import type { Action, EngineContext, State } from '@w40k/engine/core';
import type { DispatchObserver } from '@w40k/engine/core';
import { applyTokenLoadoutStamping, engineContextFor, fromBundle, nodeLoadoutContext, stateHash } from '@w40k/engine/replay';
import type { ReplaySource } from '@w40k/engine/replay';
import { FIXED_DEFECT_IDS, OPT_IN_DEFECT_IDS, rulesProfileChange, textLogger, type GodotDefectId } from '@w40k/engine/engine';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { aiDataFrom, configLayers } from '@w40k/ai/data';
import type { AiData } from '@w40k/ai/data';
import { createAiMemory } from '@w40k/ai/memory';
import { loadConfigOverrides, loadPlayerProfile } from '@w40k/ai/params';
import { setAiSeed } from '@w40k/ai/rng';
import { AiDriver } from '@w40k/ai/driver/loop';
import { AiWindowDecider } from '@w40k/ai/reactive/window-decider';
import type { SeatDecisionMakers } from '@w40k/ai/driver/decision-maker';
import { loadSeatDecisionMaker } from './seat-dm.ts';
import { validatePlan } from '@w40k/ai/plans/validate';
import { setPlayerPlan } from '@w40k/ai/plans/consume';
import { DEPLOYMENT_TYPES } from '@w40k/engine/data';
import { loadAllFactionStratagemsDiffs } from '@w40k/engine/stratagems';
import { setupObjectivesChanges } from '@w40k/engine/missions';
import { initializeDispositions11e } from '@w40k/engine/missions/primary';
import { initializeForGame, primaryCards, withSmm } from '@w40k/engine/missions/secondary';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot JSON (results, records, bundles)
type Dict = { [key: string]: any };

export const HERE = dirname(fileURLToPath(import.meta.url));
/** The repository root (web/tools/ai-lab -> ../../..). */
export const REPO = resolve(HERE, '..', '..', '..');

/** AIBenchmarkRunner.BENCH_RECORD_BATCH_CAP: benchmark mode keeps every decision batch. */
export const BENCH_RECORD_BATCH_CAP = 100000;
/** AIGameRecord.SCHEMA / SCHEMA_VERSION. */
export const RECORD_SCHEMA = 'wh40k_ai_game_record';
export const RECORD_SCHEMA_VERSION = 1;
/** Exit codes of AIBenchmarkRunner._write_and_quit: completed 0, stalled / error 2, timeout 3. */
export const EXIT = { completed: 0, stalled: 2, error: 2, timeout: 3 } as const;

/** The --bench-* inputs (AIBenchmarkRunner._ready), with Godot's defaults. */
export interface BenchArgs {
  fixture: string;
  seed: number;
  out: string;
  recordOut: string;
  p1Profile: string;
  p2Profile: string;
  p1Plan: string;
  p2Plan: string;
  arm: string;
  gitSha: string;
  maxSeconds: number;
  timeScale: number;
  stopRound: number;
  bench11e: boolean;
  dispositions: string;
  layout: string;
  deployment: string;
  /** --bench-override=<json>: AIDecisionMaker rollout overrides (one-shot forced move / shoot / charge decisions). */
  override: string;
  /**
   * --bench-p1-ai / --bench-p2-ai (AB-SEAT): a seat's decision maker version, a copy of
   * web/packages/ai (its directory, or its src/) from tools/ai_lab/ai_versions.py extract.
   */
  p1Ai: string;
  p2Ai: string;
  /**
   * Node only: --bench-rules-profile=fixed plays the build's fixed Godot defects (FIXED_DEFECT_IDS, what a new
   * game in the app plays), fixed,-<id> all but those; empty / faithful = the start state's own profile (recorded games: Godot-faithful).
   */
  rulesProfile: string;
  /** Node only: a safety bound on AI evaluation steps (a stall without a clock). */
  maxSteps: number;
  /** Flags accepted and ignored, as Godot does (--bench-difficulty) or not applicable here (objective-cache modes). */
  ignored: string[];
  /**
   * Flags that ask for something the Node runner cannot honour yet: B4 exams (--exam / --exam-out). Asked for and not honoured is FATAL, as a profile
   * that cannot be loaded is in Godot: the game would otherwise report a normal result.
   */
  unsupported: string[];
}

/** AIBenchmarkRunner._ready's flag parsing (same names, same defaults). */
export function parseBenchArgs(argv: readonly string[]): BenchArgs {
  const a: BenchArgs = {
    fixture: 'mirror_custodes_2000_postdeploy', seed: -1, out: 'test_results/bench/result.json', recordOut: '',
    p1Profile: '', p2Profile: '', p1Plan: '', p2Plan: '', arm: '', gitSha: '', maxSeconds: 600, timeScale: 3,
    stopRound: 0, bench11e: false, dispositions: '', layout: '', deployment: '', override: '', p1Ai: '', p2Ai: '', rulesProfile: '', maxSteps: 200000, ignored: [], unsupported: [],
  };
  const val = (s: string): string => s.slice(s.indexOf('=') + 1);
  for (const s of argv) {
    if (s.startsWith('--bench-fixture=')) a.fixture = val(s);
    else if (s.startsWith('--bench-seed=')) a.seed = Math.trunc(Number(val(s)));
    else if (s.startsWith('--bench-out=')) a.out = val(s);
    else if (s.startsWith('--bench-record-out=')) a.recordOut = val(s);
    else if (s.startsWith('--bench-p1-profile=')) a.p1Profile = val(s);
    else if (s.startsWith('--bench-p2-profile=')) a.p2Profile = val(s);
    else if (s.startsWith('--bench-p1-plan=')) a.p1Plan = val(s);
    else if (s.startsWith('--bench-p2-plan=')) a.p2Plan = val(s);
    else if (s.startsWith('--bench-arm=')) a.arm = val(s);
    else if (s.startsWith('--bench-git-sha=')) a.gitSha = val(s);
    else if (s.startsWith('--bench-max-seconds=')) a.maxSeconds = Number(val(s));
    else if (s.startsWith('--bench-time-scale=')) a.timeScale = Number(val(s));
    else if (s.startsWith('--bench-stop-round=')) a.stopRound = Math.trunc(Number(val(s)));
    else if (s === '--bench-11e') a.bench11e = true;
    else if (s.startsWith('--bench-dispositions=')) a.dispositions = val(s);
    else if (s.startsWith('--bench-layout=')) a.layout = val(s);
    else if (s.startsWith('--bench-deployment=')) a.deployment = val(s);
    else if (s.startsWith('--bench-max-steps=')) a.maxSteps = Math.trunc(Number(val(s)));
    else if (s.startsWith('--bench-override=')) a.override = val(s);
    else if (s.startsWith('--bench-p1-ai=')) a.p1Ai = val(s);
    else if (s.startsWith('--bench-p2-ai=')) a.p2Ai = val(s);
    else if (s.startsWith('--bench-rules-profile=')) a.rulesProfile = val(s);
    else if (s.startsWith('--exam=') || s.startsWith('--exam-out=')) a.unsupported.push(s);
    else if (s.startsWith('--bench-')) a.ignored.push(s);
  }
  // Default the record alongside the result file: run_1.json -> run_1.record.json
  if (a.recordOut === '') a.recordOut = a.out.slice(0, a.out.length - extname(a.out).length) + '.record.json';
  return a;
}

/** The Godot user-data dir ("user://"); AI_LAB_USERDATA overrides it. */
export function userDataDir(): string {
  const env = process.env.AI_LAB_USERDATA;
  if (env !== undefined && env !== '') return env;
  return platform() === 'darwin'
    ? join(homedir(), 'Library', 'Application Support', 'Godot', 'app_userdata', '40k')
    : join(homedir(), '.local', 'share', 'godot', 'app_userdata', '40k');
}

/** "user://x" / a relative path -> the user-data dir; absolute paths unchanged. */
export function userPath(p: string): string {
  if (p.startsWith('user://')) return join(userDataDir(), p.slice('user://'.length));
  return isAbsolute(p) ? p : join(userDataDir(), p);
}

export interface FixtureRef { kind: 'save' | 'bundle'; name: string; path: string }

/** Where the fixture lives (AIBenchmarkRunner._ensure_fixture_in_user_saves / _fixture_path order, then the parity fixtures). */
export function resolveFixture(fixture: string): FixtureRef | null {
  if (fixture.startsWith('bundle:')) {
    const p = fixture.slice('bundle:'.length);
    const cands = [p, resolve(p), join(REPO, 'web', 'packages', 'engine', 'test', 'fixtures', 'replay', p), join(REPO, 'web', 'packages', 'engine', 'test', 'fixtures', 'replay-astartes', p)];
    for (const c of cands) if (existsSync(c)) return { kind: 'bundle', name: basename(c).replace(/\.json(\.gz)?$/, ''), path: resolve(c) };
    return null;
  }
  if (fixture.endsWith('.w40ksave') && existsSync(fixture)) return { kind: 'save', name: basename(fixture, '.w40ksave'), path: resolve(fixture) };
  for (const dir of [join(userDataDir(), 'saves'), join(REPO, '40k', 'tests', 'saves'), join(REPO, '40k', 'saves'), join(REPO, '40k', 'tools', 'parity', 'fixtures')]) {
    const c = join(dir, `${fixture}.w40ksave`);
    if (existsSync(c)) return { kind: 'save', name: fixture, path: c };
  }
  return null;
}

/** AIBenchmarkRunner._resolve_profile_path: as given, res:// = 40k/, user://, then relative to the repo (with or without 40k/). */
export function resolveInputPath(p: string): string {
  if (p === '') return '';
  const cands: string[] = [];
  if (p.startsWith('res://')) cands.push(join(REPO, '40k', p.slice('res://'.length)));
  else if (p.startsWith('user://')) cands.push(userPath(p));
  else {
    cands.push(p);
    if (!isAbsolute(p)) cands.push(join(REPO, '40k', p), join(REPO, p), join(REPO, p.replace(/^40k\//, '')));
  }
  for (const c of cands) if (existsSync(c)) return resolve(c);
  return '';
}

const sha256Of = (path: string): string => (path !== '' && existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : '');

/** The generated AI data (@w40k/ai src/data/generated/ai-data.json). */
export function loadAiData(): AiData {
  const dataTs = fileURLToPath(import.meta.resolve('@w40k/ai/data'));
  return aiDataFrom(JSON.parse(readFileSync(join(dirname(dataTs), 'data', 'generated', 'ai-data.json'), 'utf8')));
}

/** MissionManager.get_vp_summary(). */
export function vpSummary(state: State): Dict {
  const p = (k: string): Dict => state.players?.[k] ?? {};
  const one = (k: string): Dict => ({ total: p(k).vp ?? 0, primary: p(k).primary_vp ?? 0, secondary: p(k).secondary_vp ?? 0 });
  return { player1: one('1'), player2: one('2') };
}

/** AIBenchmarkRunner._material_lost(): points lost per player (a unit's points x the share of its wounds gone). */
export function materialLost(state: State): Dict {
  const out: Dict = { '1': 0.0, '2': 0.0 };
  for (const uid of Object.keys(state.units ?? {})) {
    const u = state.units[uid];
    const owner = String(Math.trunc(Number(u.owner ?? 0)));
    if (!Object.hasOwn(out, owner)) continue;
    const pts = Number(u.meta?.points ?? 0);
    const wStat = Number(u.meta?.stats?.wounds ?? 1);
    let total = 0.0;
    let left = 0.0;
    for (const m of u.models ?? []) {
      const mw = Number(m.wounds ?? wStat);
      total += mw;
      if (m.alive ?? true) left += Math.min(Math.max(Number(m.current_wounds ?? mw), 0.0), mw);
    }
    if (total > 0.0) out[owner] = Number(out[owner]) + pts * (1.0 - left / total);
  }
  return out;
}

/** AIGameRecord.validate(record): [] when valid. */
export function validateRecord(record: Dict): string[] {
  const errors: string[] = [];
  const isDict = (v: unknown): boolean => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (record.schema !== RECORD_SCHEMA) errors.push(`schema is ${record.schema ?? '<missing>'}, expected ${RECORD_SCHEMA}`);
  if (Math.trunc(Number(record.schema_version ?? -1)) !== RECORD_SCHEMA_VERSION) errors.push(`schema_version is ${record.schema_version ?? '<missing>'}, expected ${RECORD_SCHEMA_VERSION}`);
  if (String(record.game_id ?? '') === '') errors.push('game_id is empty');
  for (const k of ['provenance', 'outcome']) if (!isDict(record[k])) errors.push(`${k} is missing or not a Dictionary`);
  for (const k of ['vp_events', 'decisions', 'action_log']) if (!Array.isArray(record[k])) errors.push(`${k} is missing or not an Array`);
  if (isDict(record.provenance)) for (const k of REQUIRED_PROVENANCE_KEYS) if (!Object.hasOwn(record.provenance, k)) errors.push(`provenance is missing ${k}`);
  if (isDict(record.outcome) && !Object.hasOwn(record.outcome, 'status')) errors.push('outcome is missing status');
  return errors;
}

/** AIGameRecord.required_provenance_keys(). */
export const REQUIRED_PROVENANCE_KEYS = ['git_sha', 'engine', 'fixture', 'fixture_sha256', 'p1_profile', 'p2_profile', 'seed', 'time_scale'] as const;

export interface BenchGame {
  result: Dict;
  record: Dict;
  exitCode: number;
  /** The final state (for tests and the equivalence check). */
  state: State | null;
  /** Every action the AI submitted (accepted or not), in order. */
  submitted: Dict[];
}

export interface BenchOptions {
  /** Default: loadAiData(). */
  data?: AiData;
  /** Stream progress lines ([AIBench] ...) here; default none. */
  log?: (line: string) => void;
  /** The engine's debug log (AIPlayer / phase prints); default none. */
  engineLog?: (line: string) => void;
  /** Read-only taps on every dispatch (e.g. actionTaken: Godot's state-hash point), for equivalence checks. */
  observer?: DispatchObserver;
  /** Every action the AI submits, before it is played (diagnostics; read only). */
  onAction?: (action: Action) => void;
  /**
   * Called before every AI step with the live state and the driver (e.g. the LLM commander:
   * pause at a seat's Command phase, set its plan). Returning 'stop' ends the game there as
   * completed (e.g. the LLM critic's verify: one suggestion on the loaded position, no step).
   * Not in AIBenchmarkRunner; default none.
   */
  beforeStep?: (state: State, driver: AiDriver) => void | 'stop';
}

/**
 * Play one benchmark game (AIBenchmarkRunner._kick_off + _watch_loop + _write_and_quit)
 * and return the result, the game record and the exit code. Writes nothing.
 */
export function playBenchGame(args: BenchArgs, opts: BenchOptions = {}): BenchGame {
  const say = opts.log ?? ((): void => {});
  const t0 = performance.now();
  const elapsed = (): number => (performance.now() - t0) / 1000;
  const vpEvents: Dict[] = [];
  const secondaryEvents: Dict[] = [];
  const submitted: Dict[] = [];
  const profileInline: Dict = { 1: {}, 2: {} };
  const planInline: Dict = { 1: {}, 2: {} };
  let state: State | null = null;
  let fixturePath = '';
  let rules = args.bench11e ? '11e' : args.dispositions !== '' ? '11e_primary_only' : 'legacy_fixture';
  let dispositions = args.dispositions;
  let seed = args.seed;
  let drv: AiDriver | null = null;
  let vpStart: Dict = {};
  let materialStart: Dict = {};
  let startRound = 0;

  const provenance = (): Dict => {
    const prof = (p: 1 | 2): Dict => {
      const path = p === 1 ? args.p1Profile : args.p2Profile;
      const planPath = p === 1 ? args.p1Plan : args.p2Plan;
      const out: Dict = { path, sha256: sha256Of(resolveInputPath(path)), inline: profileInline[p] };
      if (planPath !== '') Object.assign(out, { plan_path: planPath, plan_sha256: sha256Of(resolveInputPath(planPath)), plan_name: String(planInline[p]?.name ?? '') });
      return out;
    };
    return {
      git_sha: args.gitSha, engine: `node ${nodeVersion()} (@w40k/engine + @w40k/ai)`, fixture: args.fixture,
      fixture_path: fixturePath, fixture_sha256: sha256Of(fixturePath), p1_profile: prof(1), p2_profile: prof(2),
      seed, time_scale: args.timeScale, arm: args.arm, schema_note: 'decision records cover: movement, shooting, charge, fight',
    };
  };
  const collect = (status: string, note: string): Dict => {
    const s = state ?? {};
    const vp = vpSummary(s);
    const p1 = Number(vp.player1.total);
    const p2 = Number(vp.player2.total);
    return {
      status, note, rules, dispositions, fixture: args.fixture, seed,
      p1_profile: args.p1Profile, p2_profile: args.p2Profile, p1_plan: args.p1Plan, p2_plan: args.p2Plan,
      p1_plan_name: String(planInline[1]?.name ?? ''), p2_plan_name: String(planInline[2]?.name ?? ''),
      winner: p1 > p2 ? 1 : p2 > p1 ? 2 : 0, vp, vp_diff_p2_minus_p1: p2 - p1,
      battle_round: Math.trunc(Number(s.meta?.battle_round ?? 0)),
      actions_taken: drv === null ? 0 : drv.mem.driver.actionLog.length,
      wall_seconds: elapsed(), time_scale: args.timeScale, perf_seconds: {},
      vp_start: vpStart, material_start: materialStart, material_end: state === null ? {} : materialLost(state), start_round: startRound,
      rollout_overrides: drv === null ? [] : cloneValue(drv.mem.config.rolloutOverrides), secondary_events: secondaryEvents,
    };
  };
  const finish = (result: Dict, status: keyof typeof EXIT): BenchGame => {
    const d = drv?.mem.driver;
    const gameId = basename(args.out, extname(args.out));
    const record = {
      schema: RECORD_SCHEMA, schema_version: RECORD_SCHEMA_VERSION, game_id: gameId, provenance: provenance(), outcome: result,
      vp_events: vpEvents, decisions: d?.allDecisionRecords ?? [], action_log: d?.actionLog ?? [],
      decision_batches_total: d?.decisionBatchesTotal ?? 0, decision_batches_dropped: d?.decisionRecordsDropped ?? 0,
    };
    const problems = validateRecord(record);
    if (problems.length > 0) say(`[AIBench] WARNING: game record failed validation: ${JSON.stringify(problems)}`);
    say(`[AIBench] RESULT ${JSON.stringify({ status: result.status, note: result.note, winner: result.winner, vp_diff_p2_minus_p1: result.vp_diff_p2_minus_p1, battle_round: result.battle_round, actions_taken: result.actions_taken })}`);
    return { result, record, exitCode: EXIT[status], state, submitted };
  };
  // _finish_with_error: Godot writes the minimal dict for set-up failures.
  const setupError = (note: string): BenchGame => finish({ status: 'error', note, fixture: args.fixture, seed }, 'error');

  if (args.unsupported.length > 0) return setupError(`not supported by the Node runner yet: ${args.unsupported.join(' ')} (B4 exams); run these through Godot`);
  // 1) The start state.
  const ref = resolveFixture(args.fixture);
  if (ref === null) return setupError(`fixture load failed: ${args.fixture}`);
  fixturePath = ref.path;
  let source: ReplaySource;
  try {
    if (ref.kind === 'bundle') {
      const bundle = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(ref.path))));
      source = fromBundle(bundle, basename(ref.path));
      state = cloneValue(source.initialState) as State;
      const bseed = Math.trunc(Number(bundle.seed?.bench_seed ?? bundle.seed?.rules_engine_test_mode_seed ?? -1));
      const bargs: string[] = Array.isArray(bundle.bench_args) ? bundle.bench_args.map(String) : [];
      const b = parseBenchArgs(bargs);
      if (seed < 0) seed = bseed;
      // The kick-off depends on the seed only through AIBenchmarkRunner's seed-derived
      // dispositions (--bench-11e without --bench-dispositions): then only the recorded seed fits.
      else if (seed !== bseed && b.bench11e && b.dispositions === '') {
        return setupError(`--bench-seed=${seed} differs from the bundle's recorded seed ${bseed}, whose kick-off drew its dispositions from that seed`);
      }
      rules = b.bench11e ? '11e' : b.dispositions !== '' ? '11e_primary_only' : 'legacy_fixture';
      dispositions = b.dispositions;
      // RulesEngine's test counter where the recorded kick-off left it (the bundles record 0).
      source = { ...source, rng: { testModeSeed: seed, counter: Math.trunc(Number(bundle.seed?.initial_rng_test_counter ?? 0)) } } as ReplaySource;
    } else {
      const r = loadSave(readFileSync(ref.path), { codec: nodeGzipCodec });
      if (!r.ok) return setupError(`fixture load failed: ${args.fixture} (${JSON.stringify(r).slice(0, 200)})`);
      state = r.state as State;
      state.meta = state.meta ?? {};
      state.meta.from_save = true;
      if (seed < 0) return setupError('the Node runner needs --bench-seed (Godot plays unseeded games with randomize(); not reproducible)');
      source = { label: ref.name, format: 'w40ksave', version: 1, initialState: state, initialHash: 0, steps: [], hasRecordedDiffs: false, rng: { testModeSeed: seed, counter: 0 } } as unknown as ReplaySource;
    }
  } catch (e) {
    return setupError(`fixture load failed: ${args.fixture} (${(e as Error).message})`);
  }
  // Both players AI for the whole game (game_config, which the engine's seats read).
  const gc = (state.meta.game_config ??= {});
  gc.player1_type = 'AI';
  gc.player2_type = 'AI';

  // --bench-rules-profile (before the engine context, which reads the state's profile).
  // 'fixed,-ID,-ID' leaves those fixes out (an A/B of one fix on the same seeds); 'fixed,+ID' adds an opt-in fix
  // (OPT_IN_DEFECT_IDS, e.g. AI5-ORK-AGGRESSION), which new games do not play.
  const [profileName, ...mods] = args.rulesProfile.split(',');
  const okMod = (m: string): boolean => (m.startsWith('-') && FIXED_DEFECT_IDS.includes(m.slice(1) as never)) || (m.startsWith('+') && OPT_IN_DEFECT_IDS.includes(m.slice(1) as never));
  if (profileName === 'fixed' && mods.every(okMod)) {
    const plus = mods.filter((m) => m.startsWith('+')).map((m) => m.slice(1) as GodotDefectId);
    applyStateChanges(state, rulesProfileChange([...FIXED_DEFECT_IDS.filter((id) => !mods.includes(`-${id}`)), ...plus]));
  } else if (args.rulesProfile !== '' && args.rulesProfile !== 'faithful') {
    return setupError(`--bench-rules-profile: unknown profile '${args.rulesProfile}' (faithful | fixed[,-<fixed defect id>...][,+<opt-in defect id>...])`);
  }

  // 2) Engine + AI, seeded as AIBenchmarkRunner seeds them.
  const data = opts.data ?? loadAiData();
  const engine: EngineContext = engineContextFor({ ...source, initialState: state } as ReplaySource);
  if (opts.engineLog !== undefined) {
    const l = opts.engineLog;
    // textLogger: the engine logs lazy thunks (LogMessage); the line printed is their text.
    engine.logger = textLogger({ debug: l, info: l, warn: l, error: (m: string) => l(`ERROR ${m}`) });
  }
  // A save start: the faction stratagem lists Godot rebuilds when it loads the save
  // (StratagemManager.load_all_faction_stratagems; a save's stored list can be stale), then
  // _kick_off's 11e steps, in Godot's order: _apply_bench_layout, then (--bench-11e)
  // SecondaryMissionManager.initialize_for_game, then (--bench-dispositions, or the
  // seed-derived pair under --bench-11e) MissionManager.initialize_dispositions_11e.
  if (ref.kind === 'save') {
    applyStateChanges(state, loadAllFactionStratagemsDiffs(engine, state));
    const err = kickOff11e(engine, state, args, seed);
    // kickOff11e writes board / meta directly (Godot's own direct writes): a new epoch, so no
    // epoch-keyed rules cache filled earlier can answer for the old layout (Z5 review).
    bumpStateEpoch(state);
    if (typeof err === 'string') return setupError(err);
    dispositions = err.dispositions;
  }
  const loadout = nodeLoadoutContext();
  const abilityEffects = (engine.data as Dict).abilityTables?.ABILITY_EFFECTS;
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  setAiSeed(mem, seed);
  mem.driver.maxDecisionRecordBatches = BENCH_RECORD_BATCH_CAP;
  // AB-SEAT (_kick_off: AIPlayer.set_seat_decision_maker, then the seat's reset_caches and
  // set_ai_seed): asked for and not loadable is FATAL.
  const seatDecisionMakers: SeatDecisionMakers = {};
  for (const p of [1, 2] as const) {
    const path = p === 1 ? args.p1Ai : args.p2Ai;
    if (path === '') continue;
    const resolved = resolveInputPath(path);
    const dm = resolved === '' ? 'not found' : loadSeatDecisionMaker(resolved, data, seed);
    if (typeof dm === 'string') return setupError(`AI version for P${p} could not be loaded: ${path} (${dm})`);
    seatDecisionMakers[p] = dm;
    say(`AIPlayer: AB-SEAT P${p} plays with ${dm.label}`);
  }
  const seats = Object.keys(seatDecisionMakers).length > 0 ? seatDecisionMakers : undefined;
  engine.windowDecider = new AiWindowDecider({ mem, data, abilityEffects, loadout, engine, seatDecisionMakers: seats });
  const st = state;
  const collectEvents = (events: readonly Dict[] | undefined): void => {
    for (const ev of events ?? []) {
      const where = { round: Math.trunc(Number(st.meta?.battle_round ?? 0)), phase: Math.trunc(Number(st.meta?.phase ?? 0)) };
      if (ev.type === 'victory_points_scored' && (ev.missionId === undefined || ev.missionId === '')) {
        vpEvents.push({ ...where, player: ev.player, points: ev.points, reason: ev.reason, wall_seconds: elapsed() });
      } else if (ev.type === 'victory_points_scored' || ev.type === 'secondary_mission') {
        const kind = ev.type === 'victory_points_scored' ? 'scored' : ev.change;
        if (kind !== 'scored' && kind !== 'drawn' && kind !== 'discarded') continue;
        secondaryEvents.push({ ...where, active: Math.trunc(Number(st.meta?.active_player ?? 0)), player: ev.player, kind, mission: String(ev.missionId ?? ''), vp: kind === 'scored' ? Math.trunc(Number(ev.points ?? 0)) : 0, note: kind === 'discarded' ? String(ev.reason ?? '') : '' });
      }
    }
  };
  drv = new AiDriver({
    engine, state: st, mem, data, abilityEffects, loadout, seatDecisionMakers: seats,
    // The AIPlayer / AIDecisionMaker lines go to the same debug log as the engine's.
    log: opts.engineLog,
    beforeSubmit: (s) => void applyTokenLoadoutStamping(s),
    observer: opts.observer,
    dispatch: (action: Action) => {
      submitted.push(cloneValue(action) as Dict);
      opts.onAction?.(action);
      const r = dispatch(engine, st, action, { observer: opts.observer });
      collectEvents(r.events as unknown as Dict[]);
      return r;
    },
  });

  // Profiles and plans (_load_profile / _load_plan): asked for and not loadable is FATAL.
  for (const p of [1, 2] as const) {
    const path = p === 1 ? args.p1Profile : args.p2Profile;
    if (path === '') continue;
    const resolved = resolveInputPath(path);
    if (resolved === '') return setupError(`profile for P${p} could not be resolved: ${path}`);
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(resolved, 'utf8')); } catch { parsed = null; }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return setupError(`profile for P${p} is not a JSON object: ${resolved}`);
    loadPlayerProfile(mem, p, parsed);
    profileInline[p] = parsed;
    say(`[AIBench] Loaded profile for P${p} from ${resolved} (${Object.keys((parsed as Dict).parameters ?? {}).length} parameters)`);
  }
  for (const p of [1, 2] as const) {
    const path = p === 1 ? args.p1Plan : args.p2Plan;
    if (path === '') continue;
    const resolved = resolveInputPath(path);
    if (resolved === '') return setupError(`plan for P${p} could not be resolved: ${path}`);
    let plan: Dict;
    try { plan = JSON.parse(readFileSync(resolved, 'utf8')); } catch { return setupError(`plan for P${p} could not be read as JSON: ${resolved}`); }
    const verdict = validatePlan(data.planEnv, plan);
    if (!verdict.valid) return setupError(`plan for P${p} is invalid: ${resolved} (${verdict.errors.join('; ')})`);
    setPlayerPlan(drv.c, p, plan);
    planInline[p] = plan;
    say(`[AIBench] Loaded plan '${String(plan.name ?? '?')}' for P${p} from ${resolved}`);
  }

  // --bench-override (after the plans, as AIBenchmarkRunner._kick_off): AIDecisionMaker.set_rollout_overrides.
  if (args.override !== '') {
    const resolved = resolveInputPath(args.override);
    let parsed: unknown = null;
    try { parsed = resolved === '' ? null : JSON.parse(readFileSync(resolved, 'utf8')); } catch { parsed = null; }
    if (!Array.isArray(parsed)) return setupError(`--bench-override: ${args.override} is not a JSON array`);
    mem.config.rolloutOverrides = cloneValue(parsed) as Dict[];
    drv.c.log(`AIDecisionMaker: [ROLLOUT] ${parsed.length} override(s) armed: ${JSON.stringify(parsed)}`);
  }
  vpStart = vpSummary(st);
  materialStart = materialLost(st);
  startRound = Math.trunc(Number(st.meta?.battle_round ?? 0));
  say(`[AIBench] Activating: fixture=${args.fixture} seed=${seed} start=${ref.kind}`);

  // 3) Play (_watch_loop): game end, wall clock (timeout, not a stall), stop round, no progress (stalled).
  let steps = 0;
  let idle = 0;
  try {
    // A save start enters its saved phase twice in Godot: Main._ready restores it
    // (PhaseManager.transition_to_phase, a fresh phase node: CommandPhase / ShootingPhase /
    // the roll-offs draw RulesEngine.make_rng() when built), before AIPlayer is configured;
    // then _kick_off's own transition_to_phase(start_phase) exits it and builds it again,
    // and the start-of-turn steps report "already resolved (restored save / re-entry)".
    // The first entry, the AI not yet listening; then drv.start() is the second.
    if (ref.kind === 'save') startPhase(engine, st, { observer: opts.observer });
    drv.start();
    for (;;) {
      if (drv.gameOver()) return finish(collect('completed', ''), 'completed');
      if (elapsed() > args.maxSeconds) {
        return finish(collect('timeout', `max_seconds exceeded (${elapsed().toFixed(0)}s) at round ${st.meta?.battle_round ?? 0}, ${mem.driver.actionLog.length} actions`), 'timeout');
      }
      if (args.stopRound > 0 && Number(st.meta?.battle_round ?? 0) > args.stopRound) {
        return finish(collect('completed', `horizon: stopped at the start of round ${st.meta.battle_round}`), 'completed');
      }
      if (steps >= args.maxSteps) return finish(collect('stalled', `no game end after ${steps} AI steps at ${progressSig(st, mem.driver.actionLog.length)}`), 'stalled');
      if (opts.beforeStep?.(st, drv) === 'stop') return finish(collect('completed', 'stopped by the caller'), 'completed');
      const out = drv.step();
      steps += 1;
      if (out === 'game_over') continue;
      if (out === 'idle') {
        idle += 1;
        if (idle >= 2) return finish(collect('stalled', `no AI action available at ${progressSig(st, mem.driver.actionLog.length)}`), 'stalled');
      } else idle = 0;
    }
  } catch (e) {
    const err = e as Error;
    return finish(collect('error', `${err.name}: ${err.message} (at ${progressSig(st, mem.driver.actionLog.length)})`), 'error');
  }
}

/**
 * AIBenchmarkRunner._kick_off's 11e set-up on a save fixture (AIBenchmarkRunner.gd:345-382, 507-545):
 * the layout / deployment (_apply_bench_layout), the seed-derived dispositions under --bench-11e
 * without --bench-dispositions, the 11e secondary reset (initialize_for_game) and the primary
 * dispositions (initialize_dispositions_11e). Returns an error note, or the dispositions used.
 */
export function kickOff11e(engine: EngineContext, state: State, args: BenchArgs, seed: number): string | { dispositions: string } {
  const data = engine.data as Dict;
  const s = state as Dict;
  enterPipeline(state);
  try {
    trackState(state);
    const tx = new Tx(state);
    if (args.layout !== '' || args.deployment !== '') {
      for (const [uid, u] of Object.entries<Dict>(s.units ?? {})) {
        for (const m of (u.models ?? []) as Dict[]) if (m.position != null) return `--bench-layout needs a predeploy fixture; ${uid} has placed models`;
      }
      const layouts = data.terrainLayouts;
      const zonesData = data.deploymentZones;
      const layout = args.layout !== '' ? args.layout : String(s.board?.terrain_layout ?? '');
      const lmeta = layouts.getLayoutMetadata(layout) as Dict;
      if (lmeta === undefined || lmeta === null || Object.keys(lmeta).length === 0) return `--bench-layout: unknown 11e layout '${layout}'`;
      let dep = args.deployment;
      if (dep === '') {
        const recs = (lmeta.recommended_deployments ?? []) as unknown[];
        dep = recs.length > 0 ? String(recs[0]) : String(s.meta?.deployment_type ?? '');
      }
      if (!DEPLOYMENT_TYPES.includes(dep)) return `--bench-deployment: unknown deployment type '${dep}'`;
      const loaded = layouts.load(layout);
      // TerrainManager.load_terrain_layout mirrors the pieces into state.board.terrain (issue #385).
      // Stored as a saved / snapshotted state holds them (Vector2 -> {x, y}, PackedVector2Array ->
      // [{x, y}], keys sorted), the form a recorded kick-off (bundle:) and a loaded save start from.
      s.board.terrain_features = sanitizeLikeSnapshot(loaded.terrain_features);
      s.board.terrain = sanitizeLikeSnapshot(loaded.terrain_features);
      s.meta.deployment_type = dep;
      s.board.deployment_zones = zonesData.getZones(dep);
      s.board.terrain_layout = layout;
      const { changes } = setupObjectivesChanges(s, engine as never, dep);
      applyStateChanges(state, changes);
    }
    let dispositions = args.dispositions;
    if (args.bench11e && dispositions === '') {
      const d = primaryCards(engine as never).DISPOSITIONS;
      const k = Math.max(seed, 0);
      dispositions = `${d[k % d.length]},${d[Math.trunc(k / d.length) % d.length]}`;
    }
    if (args.bench11e) withSmm(engine, state, tx, (w) => initializeForGame(w));
    if (dispositions !== '') {
      const parts = dispositions.split(',');
      if (parts.length !== 2) return `bad --bench-dispositions: ${dispositions}`;
      initializeDispositions11e(engine, state, tx, parts[0], parts[1]);
    }
    return { dispositions };
  } finally {
    exitPipeline(state);
  }
}

/** NetworkManager._sanitize_for_json + the snapshot writer's sorted keys: Godot value classes to plain data. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- plain JSON in, plain JSON out (terrain_features)
function sanitizeLikeSnapshot(v: unknown): any {
  if (Array.isArray(v)) return v.map(sanitizeLikeSnapshot);
  if (v !== null && typeof v === 'object') {
    const o = v as Dict;
    const name = Object.getPrototypeOf(o)?.constructor?.name ?? '';
    if (name === 'GodotPackedVector2Array' && Array.isArray(o.data)) return (o.data as Dict[]).map((p) => ({ x: Number(p.x), y: Number(p.y) }));
    if (name === 'GodotVector2') return { x: Number(o.x), y: Number(o.y) };
    const out: Dict = {};
    for (const k of Object.keys(o).sort()) out[k] = sanitizeLikeSnapshot(o[k]);
    return out;
  }
  return v;
}

/** process.version (outside the minimal Node shim's process type). */
const nodeVersion = (): string => String((globalThis as unknown as { process?: { version?: string } }).process?.version ?? '');

/** The watch loop's progress signature: round|phase|actions. */
function progressSig(state: State, actions: number): string {
  return `${Math.trunc(Number(state.meta?.battle_round ?? 0))}|${Math.trunc(Number(state.meta?.phase ?? 0))}|${actions}`;
}

/** _write_and_quit: the result (pretty, 2-space) and the record (compact), at their user-data paths. */
export function writeBenchGame(args: BenchArgs, game: BenchGame): { resultPath: string; recordPath: string } {
  const resultPath = userPath(args.out);
  const recordPath = userPath(args.recordOut);
  mkdirSync(dirname(resultPath), { recursive: true });
  writeFileSync(resultPath, JSON.stringify(game.result, null, 2));
  mkdirSync(dirname(recordPath), { recursive: true });
  writeFileSync(recordPath, JSON.stringify(game.record));
  return { resultPath, recordPath };
}

/** The final state hash (NetworkManager.compute_state_hash), for equivalence checks. */
export const finalStateHash = (state: State): number => stateHash(state);
