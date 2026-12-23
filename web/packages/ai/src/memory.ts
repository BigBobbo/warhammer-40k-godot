// AiMemory: every piece of state the Godot AI keeps between calls, made explicit
// (port inventory ai.md §3; plan §2.3 rules 1/5). Godot keeps it in ~60
// `static var`s of AIDecisionMaker.gd and in AIPlayer.gd instance fields, none
// of which is saved. Here it is one value passed into and returned from the AI,
// stored NEXT TO the game state (never inside the rules hash).
//
// Reset semantics are copied from Godot exactly, because they change
// trajectories:
//  - resetCaches(m)        = AIDecisionMaker.reset_caches()        (:568)
//  - resetRuntimeState(m)  = AIPlayer.reset_runtime_state()       (:631) -> resetCaches
//  - resetOnLoad(m)        = what a Godot load does (ISS-032: SaveLoadManager
//                            load_completed -> AIPlayer.reset_runtime_state, and
//                            reconfigure_ai_after_load -> the same). It does NOT
//                            clear `persist` (e.g. the army archetype survives a
//                            load, ai.md §3) — that is Godot's behaviour, kept for parity.
//  - configure(m)          = the reset half of AIPlayer.configure() (:257): runtime
//                            state, caches, army archetype, profiles and plans.
//  - snapshotPlanningState / restorePlanningState = AIDecisionMaker
//    _snapshot_planning_state / _restore_planning_state (:3697), the contract
//    suggest_action uses so a K-card preview never changes the live AI.
//
// Dictionaries keyed by player (int) or by anything that could look numeric are
// Maps: GDScript iterates insertion order for every key type, a JS object
// reorders integer-like keys (ai.md §4.6).
//
// `memo` is NOT Godot state: it is a decision-neutral cache for pure queries
// (keyed on a state version the caller supplies), designed in from the start
// for the ≥1 game/s/core target (.llm/ai-speed-baseline.md §6). Anything in it
// must return exactly what recomputing would.

import { GodotRng } from '@w40k/engine/rng';

export type Dict = { [k: string]: unknown };
/** Godot Vector2 in board px; `null` stands for Vector2.INF (no value). */
export type Vec2Px = { x: number; y: number } | null;

export interface DecisionRecord {
  decision_type: string;
  unit_id: string;
  unit_name: string;
  candidates: Dict[];
  chosen_index: number;
  parameters_used: Dict;
  context: Dict;
}

export interface PlayerProfile { parameters: Dict; rules: Dict[] }

/** AIDecisionMaker statics cleared by reset_caches (:568-605), in that order. */
export interface AiCaches {
  focusFirePlan: Map<string, unknown>;
  focusFirePlanBuilt: boolean;
  grenadeEvaluated: boolean;
  phasePlan: Map<number, Dict>;
  phasePlanBuilt: Map<number, boolean>;
  phasePlanRound: number;
  movementIntents: Map<number, Map<string, Dict>>;
  movementRecordedUnits: Map<number, Map<string, boolean>>;
  lastMovementCandidates: Map<string, Dict[]>;
  turnMovementPlan: Map<number, Dict>;
  fightOrderPlan: Map<number, string[]>;
  fightOrderPlanBuilt: Map<number, boolean>;
  secondaryAwarenessP1: Dict;
  secondaryAwarenessP2: Dict;
  secondaryAwarenessRoundP1: number;
  secondaryAwarenessRoundP2: number;
  primaryAwarenessP1: Dict;
  primaryAwarenessP2: Dict;
  primaryAwarenessRoundP1: number;
  primaryAwarenessRoundP2: number;
  failedDisembarkUnitIds: string[];
  fightAttackRetryCount: Map<string, number>;
  chargeCoordination: Map<string, Dict>;
  chargeCoordinationRound: number;
  fightCoordination: Map<string, Dict>;
  fightCoordinationRound: number;
  bodyguardsWithLeaders: string[];
  thinkingSteps: string[];
  decisionRecords: DecisionRecord[];
  /** _param_reads: name -> resolved value, drained into each decision record. */
  paramReads: Map<string, number>;
  movementPlanLogged: boolean;
  focusFirePlanLogged: boolean;
  fightOrderLogged: boolean;
  activeRuleOverrides: Map<string, number>;
  /** _current_player (:3219): the seat whose profile get_param reads. */
  currentPlayer: number;
}

/** AIDecisionMaker statics a load does NOT clear (ai.md §3). */
export interface AiPersist {
  shootingAlternatives: Map<string, Dict>;
  lastUnitOrder: Dict;
  suggestFocusUnitId: string;
  moveShapeNotes: string[];
  moveWaypointOffset: Vec2Px;
  moveWaypointCapPx: number;
  moveWaypointLog: Map<string, Dict[]>;
  fightOrderScores: Map<string, Dict>;
  targetValueTerms: Map<string, Dict>;
  deployTerrainChoice: Dict;
  lastVpStakesLine: string;
  thinkingContext: Dict;
  /** Cleared only by configure() (reset_army_archetype_cache), not by a load. */
  armyArchetypeCache: Map<number, Dict>;
  armyArchetypeDetected: boolean;
  /** Instrumentation only (_prof_* :24761): never read by a decision. */
  prof: Map<string, number>;
}

/** Configuration-like statics (ai_config.json layers, profiles, plans, rollout overrides). */
export interface AiConfigState {
  configOverrides: Map<string, unknown>;
  configLoaded: boolean;
  /** Insertion order matters: _get_base_param_value returns the FIRST profile's value (kept bug). */
  playerProfiles: Map<number, PlayerProfile>;
  playerPlans: Map<number, Dict>;
  planAutoMatchAttempted: Map<number, boolean>;
  planLoggedOnce: Map<string, boolean>;
  planReleasedEarmarks: Map<string, boolean>;
  /** ROLLOUT forced decisions (:392); `used` flags are written in place. */
  rolloutOverrides: Dict[];
}

/** AIPlayer instance state that changes trajectories (ai.md §3), plus its telemetry. */
export interface AiDriverState {
  failedDeployUnitIds: string[];
  failedReinforcementUnitIds: string[];
  failedTransportIds: string[];
  pileInRetryUnits: string[];
  selectFighterRetryCount: number;
  pendingAdvanceMoves: Map<string, Dict>;
  currentPhaseActions: number;
  ai01Answer: Dict;
  ai01FollowupStep: Map<string, string>;
  // telemetry (no effect on decisions)
  phaseActionCounts: Map<number, Map<string, number>>;
  gamePerformance: Map<number, Dict>;
  actionLog: Dict[];
  turnHistory: Dict[];
  turnStartLogIndex: number;
  lastThinkingPhase: number;
  lastThinkingRound: number;
  allDecisionRecords: Dict[];
  /** _decision_batches_total: monotonic count of decision batches appended (M1 record). */
  decisionBatchesTotal: number;
  /** _decision_records_dropped: batches the ring dropped (oldest first). */
  decisionRecordsDropped: number;
  /** _max_decision_record_batches: the ring size (Godot: 500 desktop, 100 web; AIBenchmarkRunner raises it to 100000). */
  maxDecisionRecordBatches: number;
  /** _max_action_log_entries: the action-log ring size (Godot: 2000 desktop, 300 web). */
  maxActionLogEntries: number;
}

/** M2 AI-layer RNG (:2309). `gen === null` = never created (Godot creates it randomized on first use). */
export interface AiRngState { gen: GodotRng | null; seeded: boolean }

/** Decision-neutral memo for pure queries, invalidated when `version` changes. */
export interface AiMemo { version: unknown; tables: Map<string, Map<string, unknown>> }

export interface AiMemory {
  caches: AiCaches;
  persist: AiPersist;
  config: AiConfigState;
  driver: AiDriverState;
  rng: AiRngState;
  memo: AiMemo;
}

export function createCaches(): AiCaches {
  return {
    focusFirePlan: new Map(),
    focusFirePlanBuilt: false,
    grenadeEvaluated: false,
    phasePlan: new Map(),
    phasePlanBuilt: new Map(),
    phasePlanRound: -1,
    movementIntents: new Map(),
    movementRecordedUnits: new Map(),
    lastMovementCandidates: new Map(),
    turnMovementPlan: new Map(),
    fightOrderPlan: new Map(),
    fightOrderPlanBuilt: new Map(),
    secondaryAwarenessP1: {},
    secondaryAwarenessP2: {},
    secondaryAwarenessRoundP1: -1,
    secondaryAwarenessRoundP2: -1,
    primaryAwarenessP1: {},
    primaryAwarenessP2: {},
    primaryAwarenessRoundP1: -1,
    primaryAwarenessRoundP2: -1,
    failedDisembarkUnitIds: [],
    fightAttackRetryCount: new Map(),
    chargeCoordination: new Map(),
    chargeCoordinationRound: -1,
    fightCoordination: new Map(),
    fightCoordinationRound: -1,
    bodyguardsWithLeaders: [],
    thinkingSteps: [],
    decisionRecords: [],
    paramReads: new Map(),
    movementPlanLogged: false,
    focusFirePlanLogged: false,
    fightOrderLogged: false,
    activeRuleOverrides: new Map(),
    currentPlayer: 0,
  };
}

function createPersist(): AiPersist {
  return {
    shootingAlternatives: new Map(),
    lastUnitOrder: {},
    suggestFocusUnitId: '',
    moveShapeNotes: [],
    moveWaypointOffset: null,
    moveWaypointCapPx: 0,
    moveWaypointLog: new Map(),
    fightOrderScores: new Map(),
    targetValueTerms: new Map(),
    deployTerrainChoice: {},
    lastVpStakesLine: '',
    thinkingContext: {},
    armyArchetypeCache: new Map(),
    armyArchetypeDetected: false,
    prof: new Map(),
  };
}

function createConfig(): AiConfigState {
  return {
    configOverrides: new Map(),
    configLoaded: false,
    playerProfiles: new Map(),
    playerPlans: new Map(),
    planAutoMatchAttempted: new Map(),
    planLoggedOnce: new Map(),
    planReleasedEarmarks: new Map(),
    rolloutOverrides: [],
  };
}

function createDriver(): AiDriverState {
  return {
    failedDeployUnitIds: [],
    failedReinforcementUnitIds: [],
    failedTransportIds: [],
    pileInRetryUnits: [],
    selectFighterRetryCount: 0,
    pendingAdvanceMoves: new Map(),
    currentPhaseActions: 0,
    ai01Answer: {},
    ai01FollowupStep: new Map(),
    phaseActionCounts: new Map(),
    gamePerformance: new Map(),
    actionLog: [],
    turnHistory: [],
    turnStartLogIndex: 0,
    lastThinkingPhase: -1,
    lastThinkingRound: -1,
    allDecisionRecords: [],
    decisionBatchesTotal: 0,
    decisionRecordsDropped: 0,
    maxDecisionRecordBatches: 500,
    maxActionLogEntries: 2000,
  };
}

export function createAiMemory(): AiMemory {
  return {
    caches: createCaches(),
    persist: createPersist(),
    config: createConfig(),
    driver: createDriver(),
    rng: { gen: null, seeded: false },
    memo: { version: undefined, tables: new Map() },
  };
}

export type AiLogger = (msg: string) => void;
/** The silent logger (no log / debug given): logf() skips building the line for it. */
export const SILENT_AI_LOG: AiLogger = () => {};
const noLog: AiLogger = SILENT_AI_LOG;
/**
 * Log a line built on demand: `logf(c.log, () => gdFormat(...))`. The line is built and logged
 * exactly as `log(line)` would, except for the silent logger, which never formats. Every debug
 * line stays (project rule); only the formatting cost of a line nobody reads is skipped.
 */
export function logf(log: AiLogger, line: () => string): void {
  if (log !== SILENT_AI_LOG) log(line());
}

/** AIDecisionMaker.reset_caches() — the exact reset_caches list. */
export function resetCaches(m: AiMemory, log: AiLogger = noLog): void {
  log('AIDecisionMaker: Resetting all static caches');
  m.caches = createCaches();
  log('AIDecisionMaker: Static caches reset complete');
}

/** AIDecisionMaker.reset_army_archetype_cache() (:17699). */
export function resetArmyArchetypeCache(m: AiMemory, log: AiLogger = noLog): void {
  m.persist.armyArchetypeCache.clear();
  m.persist.armyArchetypeDetected = false;
  log('AIDecisionMaker: [T7-41] Army archetype cache reset');
}

/** AIDecisionMaker.clear_all_plans() (:728). */
export function clearAllPlans(m: AiMemory): void {
  m.config.playerPlans.clear();
  m.config.planAutoMatchAttempted.clear();
  m.config.planLoggedOnce.clear();
  m.config.planReleasedEarmarks.clear();
}

/** AIDecisionMaker.clear_all_profiles(): profiles, rule overrides AND plans (PM-2a). */
export function clearAllProfiles(m: AiMemory): void {
  m.config.playerProfiles.clear();
  m.caches.activeRuleOverrides.clear();
  clearAllPlans(m);
}

/**
 * AIPlayer.reset_runtime_state() (:631): driver runtime state + reset_caches.
 * gamePerformance is re-initialised for the AI seats, like Godot.
 */
export function resetRuntimeState(m: AiMemory, aiSeats: readonly number[] = [], log: AiLogger = noLog): void {
  log('AIPlayer: Resetting runtime state after load');
  const d = m.driver;
  d.actionLog = [];
  d.turnHistory = [];
  d.currentPhaseActions = 0;
  d.failedDeployUnitIds = [];
  d.failedReinforcementUnitIds = [];
  d.failedTransportIds = [];
  d.pileInRetryUnits = [];
  d.selectFighterRetryCount = 0;
  d.pendingAdvanceMoves = new Map();
  d.lastThinkingPhase = -1;
  d.lastThinkingRound = -1;
  d.phaseActionCounts = new Map();
  d.gamePerformance = new Map();
  for (const pid of aiSeats) d.gamePerformance.set(pid, newPerformance());
  resetCaches(m, log);
  log('AIPlayer: Runtime state reset complete');
}

/** What loading a save does to the AI in Godot (ISS-032 reset-by-design). */
export function resetOnLoad(m: AiMemory, aiSeats: readonly number[] = [], log: AiLogger = noLog): void {
  resetRuntimeState(m, aiSeats, log);
}

/**
 * The state-reset half of AIPlayer.configure() (:257): driver state (including the
 * decision-record ring), caches, the army archetype, then profiles and plans.
 */
export function configure(m: AiMemory, aiSeats: readonly number[] = [], log: AiLogger = noLog): void {
  const d = m.driver;
  d.actionLog = [];
  d.turnHistory = [];
  d.allDecisionRecords = [];
  d.decisionRecordsDropped = 0;
  d.decisionBatchesTotal = 0;
  d.turnStartLogIndex = 0;
  d.currentPhaseActions = 0;
  d.failedDeployUnitIds = [];
  d.failedReinforcementUnitIds = [];
  d.failedTransportIds = [];
  d.pileInRetryUnits = [];
  d.selectFighterRetryCount = 0;
  d.pendingAdvanceMoves = new Map();
  d.lastThinkingPhase = -1;
  d.lastThinkingRound = -1;
  resetCaches(m, log);
  d.phaseActionCounts = new Map();
  resetArmyArchetypeCache(m, log);
  d.gamePerformance = new Map();
  for (const pid of aiSeats) d.gamePerformance.set(pid, newPerformance());
  clearAllProfiles(m);
}

function newPerformance(): Dict {
  return { cp_spent: 0, units_lost: 0, units_killed: 0, objectives_per_round: {}, key_moments: [] };
}

// ---------------------------------------------------------------- suggest contract

/** The fields _snapshot_planning_state deep-copies (:3701), in Godot's order. */
const PLANNING_CACHE_KEYS = [
  'focusFirePlan', 'focusFirePlanBuilt', 'focusFirePlanLogged', 'grenadeEvaluated', 'phasePlan',
  'phasePlanBuilt', 'phasePlanRound', 'movementIntents', 'movementRecordedUnits', 'lastMovementCandidates',
  'turnMovementPlan', 'fightOrderPlan', 'fightOrderPlanBuilt',
] as const;
const PLANNING_PERSIST_KEYS = ['fightOrderScores', 'targetValueTerms'] as const;
const PLANNING_CACHE_KEYS_2 = [
  'fightOrderLogged', 'fightAttackRetryCount', 'chargeCoordination', 'chargeCoordinationRound',
  'fightCoordination', 'fightCoordinationRound', 'bodyguardsWithLeaders', 'movementPlanLogged',
  'secondaryAwarenessP1', 'secondaryAwarenessP2', 'secondaryAwarenessRoundP1', 'secondaryAwarenessRoundP2',
  'primaryAwarenessP1', 'primaryAwarenessP2', 'primaryAwarenessRoundP1', 'primaryAwarenessRoundP2',
  'activeRuleOverrides', 'currentPlayer',
] as const;
const PLANNING_CONFIG_KEYS = ['playerPlans', 'planAutoMatchAttempted', 'planLoggedOnce', 'planReleasedEarmarks'] as const;

export interface PlanningSnapshot {
  caches: Partial<AiCaches>;
  persist: Partial<AiPersist>;
  config: Partial<AiConfigState>;
}

export function snapshotPlanningState(m: AiMemory): PlanningSnapshot {
  const caches: Dict = {}, persist: Dict = {}, config: Dict = {};
  for (const k of [...PLANNING_CACHE_KEYS, ...PLANNING_CACHE_KEYS_2]) caches[k] = structuredClone(m.caches[k]);
  for (const k of PLANNING_PERSIST_KEYS) persist[k] = structuredClone(m.persist[k]);
  for (const k of PLANNING_CONFIG_KEYS) config[k] = structuredClone(m.config[k]);
  return { caches, persist, config } as PlanningSnapshot;
}

export function restorePlanningState(m: AiMemory, s: PlanningSnapshot): void {
  Object.assign(m.caches, s.caches);
  Object.assign(m.persist, s.persist);
  Object.assign(m.config, s.config);
}

// ---------------------------------------------------------------- memo (perf only)

/** Read-through cache for a pure query. Clears every table when `version` changes. */
export function memo<T>(m: AiMemory, version: unknown, table: string, key: string, compute: () => T): T {
  if (m.memo.version !== version) {
    m.memo.version = version;
    m.memo.tables.clear();
  }
  let t = m.memo.tables.get(table);
  if (t === undefined) {
    t = new Map();
    m.memo.tables.set(table, t);
  }
  if (t.has(key)) return t.get(key) as T;
  const v = compute();
  t.set(key, v);
  return v;
}

// ---------------------------------------------------------------- JSON

/**
 * AiMemory -> JSON-safe value (stored next to the game state). Maps become
 * {"$map": [[k, v], ...]} (key order kept), non-finite numbers {"$num": "Infinity"},
 * the RNG {"$rng": {seed, state}} as decimal strings. `memo` is not saved.
 */
export function memoryToJSON(m: AiMemory): unknown {
  return encode({ caches: m.caches, persist: m.persist, config: m.config, driver: m.driver, rng: m.rng });
}

export function memoryFromJSON(v: unknown): AiMemory {
  const d = decode(v) as Omit<AiMemory, 'memo'>;
  const base = createAiMemory();
  return {
    caches: { ...base.caches, ...d.caches },
    persist: { ...base.persist, ...d.persist },
    config: { ...base.config, ...d.config },
    driver: { ...base.driver, ...d.driver },
    rng: d.rng ?? base.rng,
    memo: base.memo,
  };
}

function encode(v: unknown): unknown {
  if (v instanceof Map) return { $map: [...v].map(([k, x]) => [encode(k), encode(x)]) };
  if (v instanceof GodotRng) return { $rng: { seed: v.seed.toString(), state: v.state.toString() } };
  if (typeof v === 'number' && !Number.isFinite(v)) return { $num: String(v) };
  if (Array.isArray(v)) return v.map(encode);
  if (v !== null && typeof v === 'object') {
    const o: Dict = {};
    for (const [k, x] of Object.entries(v)) o[k] = encode(x);
    return o;
  }
  return v;
}

function decode(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(decode);
  if (v !== null && typeof v === 'object') {
    const o = v as Dict;
    if (Array.isArray(o.$map) && Object.keys(o).length === 1) return new Map((o.$map as [unknown, unknown][]).map(([k, x]) => [decode(k), decode(x)]));
    if (typeof o.$num === 'string' && Object.keys(o).length === 1) return Number(o.$num);
    if (o.$rng !== undefined && Object.keys(o).length === 1) {
      const r = o.$rng as { seed: string; state: string };
      const g = new GodotRng(BigInt(r.seed));
      g.state = BigInt(r.state);
      return g;
    }
    const out: Dict = {};
    for (const [k, x] of Object.entries(o)) out[k] = decode(x);
    return out;
  }
  return v;
}
