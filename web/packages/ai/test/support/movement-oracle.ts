// Movement-phase AI oracle: replays a recorded Godot AI-vs-AI game (replay
// bundle v2) in recorded mode (Godot's own writes, so the AI sees exactly the
// snapshot Godot's AI saw) and, before every recorded MOVEMENT-phase action
// that came out of AIDecisionMaker.decide(), asks the TS AI for its decision
// on the same state. Agreement is reported at three levels:
//   type  — same action type and acting unit
//   dests — + the per-model destinations (float32-exact; dict ORDER too, it is
//           the staging order) and the description
//   full  — every key the AI put on the action (_ai_assignment with its score
//           terms, _ai_move_adjustments, ...)
//
// AI memory (AIDecisionMaker statics) is ONE value carried through the game,
// as in Godot. The phases whose deciders are other sessions' work (command,
// shooting, charge, fight, scoring) are not decided here; their effect on the
// movement caches is reproduced by running decide()'s phase-keyed cache
// invalidation (invalidatePhaseCaches) at every phase entry, and the command
// phase's awareness build (_decide_command :6615-6640) at COMMAND entry, when
// those builders are ported (harness stand-in, flagged in the report).
//
// Available actions: MovementPhase.get_available_actions (:7796-8070) is
// session Y3's phase; until it lands the harness builds the list itself from
// the engine's query APIs (move-type registry, engagement, transports) — see
// movementAvailableActions. That is a test shim, not AI logic.

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { cloneValue, dispatch, startPhase, type Action, type EngineContext, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, recordedContext } from '@w40k/engine/replay';
import { availableMoveTypes, type MoveEnv } from '@w40k/engine/rules/movetypes';
import { engagementDeps, createTargetingMemo } from '@w40k/engine/targeting';
import { canDisembark } from '@w40k/engine/rules/transports';
import { Phase } from '@w40k/engine/state';
import { setupQueries } from '@w40k/engine/phases/setup';
import { createAiContext, type AiContext } from '../../src/context.ts';
import { configLayers, type AiData } from '../../src/data.ts';
import { createAiMemory, type AiMemory } from '../../src/memory.ts';
import { loadConfigOverrides } from '../../src/params.ts';
import { setAiSeed } from '../../src/rng.ts';
import { decide, invalidatePhaseCaches } from '../../src/decide.ts';
import { movementDiagnostics } from '../../src/phases/movement.ts';
import { evaluateRapidIngress } from '../../src/phases/movement-reactive.ts';
import { handleFailedReinforcement } from '../../src/driver/reinforcement-fallback.ts';
import { buildPrimaryAwareness, buildSecondaryAwareness } from '../../src/eval/awareness.ts';
import { movementPlugin } from '../../src/phases/movement-plugin.ts';
import type { DriverHandle } from '../../src/driver/interfaces.ts';
import type { Dict } from '../../src/gd.ts';
import { vec } from '@w40k/engine/compat';
import { afterMovementBegin, onPhaseChangedResets, onUnitMoveBegun, type MoveDriverIo } from '../../src/driver/movement.ts';
import { ABILITY_EFFECTS, REPLAY_DIR, bundlePath, loadAiData } from './setup-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- bundles are untyped JSON
type Obj = { [k: string]: any };

export function readBundleAny(file: string): Obj {
  return JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(bundlePath(file)))));
}

/** Keys Godot adds after the AI hands the action over. */
const NOT_AI_KEYS = new Set(['timestamp', '_log_text', '_replay_diffs', 'player']);
/** Keys decide() attaches that AIPlayer consumes and the bundle does not keep. */
const DRIVER_CONSUMED = new Set(['_ai_thinking_steps', '_ai_decision_records', '_ai_thinking_context']);

/** Recorded movement actions that are a decide() result (not a driver step). */
export function isMovementDecision(a: Obj): boolean {
  const t = String(a.type);
  if (t === 'END_MOVEMENT' || t === 'PLACE_REINFORCEMENT') return '_ai_description' in a;
  if (t === 'BEGIN_NORMAL_MOVE' || t === 'BEGIN_ADVANCE' || t === 'BEGIN_FALL_BACK') return '_ai_description' in a;
  if (t === 'REMAIN_STATIONARY') {
    const d = String(a._ai_description ?? '');
    if (d === '') return false;
    // AIPlayer driver fallbacks (_execute_ai_movement / failed-move handler).
    return !d.endsWith('(all move attempts failed)') && !d.endsWith('remained stationary — movement failed');
  }
  if (t === 'DISEMBARK_UNIT' || t === 'CONFIRM_DISEMBARK' || t === 'CANCEL_KUNNIN_INFILTRATOR') return '_ai_description' in a;
  return false;
}

/** AIPlayer's failed-move fallback (movementPlugin.failures): a decided BEGIN_* Godot's phase rejected (so unrecorded) becomes this. */
export function isFailedMoveFallback(a: Obj): boolean {
  return a.type === 'REMAIN_STATIONARY' && String(a._ai_description ?? '').endsWith('remained stationary — movement failed');
}

export interface MoveCheck {
  index: number;
  round: number;
  player: number;
  type: string;
  unit: string;
  typeOk: boolean;
  destsOk: boolean;
  fullOk: boolean;
  /** The driver (AIPlayer movement execution) reproduced the recorded follow-up actions (null = not a staged move). */
  stagingOk: boolean | null;
  stagingDetail: string;
  detail: string;
  error: string | null;
  /** The TS decision (kept when MovementOracleOptions.keepDecisions). */
  decision?: Obj;
}

export interface MovementOracleResult {
  file: string;
  checks: MoveCheck[];
  stopped: string | null;
}

/** JSON with every object's keys sorted (the bundle exporter writes sorted keys). */
function canon(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canon);
  if (v !== null && typeof v === 'object') {
    const o = v as Obj;
    const out: Obj = {};
    for (const k of Object.keys(o).sort()) out[k] = canon(o[k]);
    return out;
  }
  return v;
}

function plain(v: unknown): Obj {
  return canon(JSON.parse(JSON.stringify(v))) as Obj;
}

function aiKeys(a: Obj): string[] {
  return Object.keys(a).filter((k) => !DRIVER_CONSUMED.has(k) && !NOT_AI_KEYS.has(k)).sort();
}

/** First differing key (sorted key list, then values), '' when equal. */
export function diffKeys(mine: Obj, recorded: Obj, keys?: readonly string[]): string {
  const a = plain(mine);
  const b = plain(recorded);
  const ka = keys ?? aiKeys(a);
  const kb = keys ?? aiKeys(b);
  if (ka.join(',') !== kb.join(',')) return `keys differ: ts [${ka}] vs godot [${kb}]`;
  for (const k of ka) {
    const x = JSON.stringify(a[k]);
    const y = JSON.stringify(b[k]);
    if (x !== y) return `${k}: ts ${String(x).slice(0, 600)} vs godot ${String(y).slice(0, 600)}`;
  }
  return '';
}

/** Destination dicts: same model ids, float32-exact values. (Insertion order is checked by the staging oracle: the bundle's JSON keys are sorted.) */
function destsEqual(a: unknown, b: unknown): string {
  const x = (a ?? {}) as Obj;
  const y = (b ?? {}) as Obj;
  const kx = Object.keys(x).sort();
  const ky = Object.keys(y).sort();
  if (kx.join(',') !== ky.join(',')) return `dest models differ: ts [${kx}] vs godot [${ky}]`;
  for (const k of kx) {
    const p = x[k] as number[];
    const q = y[k] as number[];
    if (Math.fround(p[0]) !== q[0] || Math.fround(p[1]) !== q[1]) return `dest ${k}: ts [${p}] vs godot [${q}]`;
  }
  return '';
}

/** MovementPhase.get_available_actions (test shim over engine query APIs; Y3 owns the real one). */
export function movementAvailableActions(engCtx: EngineContext, state: State): Obj[] {
  const st = state as Obj;
  const player = Number(st.meta.active_player);
  const round = Number(st.meta.battle_round ?? 1);
  const units = st.units as Obj;
  const actions: Obj[] = [];
  const env: MoveEnv = { ctx: engCtx, state: st, eng: engagementDeps({ memo: createTargetingMemo() }) };
  if (round >= 2) {
    // GameState.get_reserves_for_player: owner == player and status == IN_RESERVES.
    for (const uid of Object.keys(units)) {
      const u = units[uid];
      if (Number(u.owner) !== player || Number(u.status) !== RESERVES_STATUS) continue;
      const att = u.attached_to;
      if (att !== null && att !== undefined && att !== '') continue;
      const reserveType = String(u.reserve_type ?? 'strategic_reserves');
      actions.push({ type: 'PLACE_REINFORCEMENT', unit_id: uid, description: '', has_ds_choice: reserveType === 'strategic_reserves' && setupQueries.unitHasDeepStrike(engCtx, state, uid) });
    }
  }
  for (const uid of Object.keys(units)) {
    const u = units[uid];
    if (Number(u.owner) !== player) continue;
    if (unitDestroyed(u)) continue; // BasePhase.get_units_for_player skips destroyed units
    const embarked = u.embarked_in !== null && u.embarked_in !== undefined;
    if (Number(u.status) !== DEPLOYED_STATUS && !embarked) continue;
    if (u.attached_to !== null && u.attached_to !== undefined) continue;
    if (embarked) {
      const r = canDisembark(env, uid);
      actions.push({ type: r.valid ? 'DISEMBARK_UNIT' : 'DISEMBARK_BLOCKED', actor_unit_id: uid, description: '' });
      continue;
    }
    if (u.flags?.moved) continue;
    const engaged = env.eng.isUnitEngaged(uid, st);
    const types = engaged ? ['BEGIN_FALL_BACK', 'REMAIN_STATIONARY'] : ['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'REMAIN_STATIONARY'];
    for (const t of types) actions.push({ type: t, actor_unit_id: uid, description: '' });
  }
  let incomplete = false;
  for (const uid of Object.keys(units)) {
    const u = units[uid];
    if (Number(u.owner) !== player || unitDestroyed(u)) continue;
    if (u.flags?.movement_active && !u.flags?.moved) {
      incomplete = true;
      actions.push({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: uid }, { type: 'RESET_UNIT_MOVE', actor_unit_id: uid });
    }
  }
  if (!incomplete) actions.push({ type: 'END_MOVEMENT', description: 'End Movement Phase' });
  // 11e: the move-type registry is authoritative for the four basic moves.
  const basic: Record<string, string> = { BEGIN_NORMAL_MOVE: 'normal', BEGIN_ADVANCE: 'advance', BEGIN_FALL_BACK: 'fall_back', REMAIN_STATIONARY: 'remain_stationary' };
  const typeFor: Record<string, string> = { normal: 'BEGIN_NORMAL_MOVE', advance: 'BEGIN_ADVANCE', fall_back: 'BEGIN_FALL_BACK', remain_stationary: 'REMAIN_STATIONARY' };
  const cache = new Map<string, string[]>();
  const offered = new Set<string>();
  const filtered: Obj[] = [];
  for (const a of actions) {
    const t = String(a.type);
    if (t in basic) {
      const uid = String(a.actor_unit_id);
      if (!cache.has(uid)) cache.set(uid, availableMoveTypes(env, uid, st));
      if (!cache.get(uid)!.includes(basic[t])) continue;
      offered.add(`${uid}:${basic[t]}`);
    }
    filtered.push(a);
  }
  for (const [uid, mts] of cache) for (const mt of mts) if (!offered.has(`${uid}:${mt}`)) filtered.push({ type: typeFor[mt], actor_unit_id: uid, description: '' });
  return filtered;
}

/** BasePhase._is_unit_destroyed_check: no models, or every model dead. */
function unitDestroyed(u: Obj): boolean {
  const models = (u.models ?? []) as Obj[];
  if (models.length === 0) return true;
  return !models.some((m) => m.alive ?? true);
}

const DEPLOYED_STATUS = 2;
const GEN = join(REPLAY_DIR, '..', '..', '..', 'src', 'data', 'generated');
/** ctx.data.stratagems (StratagemManager's tables) for the engine context the AI queries. */
const STRATAGEM_TABLES = {
  faction: JSON.parse(readFileSync(join(GEN, 'stratagems-faction.json'), 'utf8')),
  core: JSON.parse(readFileSync(join(GEN, 'stratagems-core.json'), 'utf8')),
};
const RESERVES_STATUS = 7;

export interface MovementOracleOptions {
  log?: (msg: string) => void;
  debug?: (msg: string) => void;
  /** Stop at the first error/mismatch. Default false (measure everything). */
  stopAtFirstFailure?: boolean;
  /** Only check decisions of these rounds. */
  rounds?: readonly number[];
  /** Skip the command-phase awareness stand-in (awareness then comes from the movement fallback build). */
  noCommandAwareness?: boolean;
  /** Diagnostics: called with the state the command-phase awareness was built from. */
  onCommandAwareness?: (st: State, round: number, player: number) => void;
  /** Diagnostics: called right before each movement decide(). */
  beforeDecide?: (c: AiContext, index: number, player: number) => void;
  /** Diagnostics: called after each movement decide() with the context it used. */
  inspect?: (c: AiContext, check: MoveCheck, recorded: Obj) => void;
  /** Keep each TS decision on its check (diagnostics). */
  keepDecisions?: boolean;
  /** Diagnostic: feed the recorded `_ai_assignment`s in place of the battle-plan assignment (isolates per-unit execution). */
  recordedAssignments?: boolean;
  /** Hook to adjust the AI context (ports) per decision. */
  ports?: (c: AiContext) => void;
}

/** Walk one bundle and check every movement decision. */
export function runMovementOracle(file: string, data: AiData = loadAiData(), opts: MovementOracleOptions = {}): MovementOracleResult {
  const b = readBundleAny(file);
  const source = fromBundle(b, file);
  const { ctx: recCtx } = recordedContext(source);
  const state: State = cloneValue(source.initialState);
  const engCtx: EngineContext = engineContextFor(source, { data: { stratagems: STRATAGEM_TABLES } });
  if (recCtx.registry.get(Number(state.meta.phase)) !== undefined) startPhase(recCtx, state);
  const mem: AiMemory = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  setAiSeed(mem, Number(b.seed.ai_seed));
  const result: MovementOracleResult = { file, checks: [], stopped: null };
  if (opts.recordedAssignments) movementDiagnostics.assign = recordedAssigner(b.actions as Obj[]);
  try {
    return walk(b, source, recCtx, state, engCtx, mem, data, opts, result);
  } finally {
    movementDiagnostics.assign = undefined;
  }
}

/** round:player -> unit -> the first recorded `_ai_assignment` of that turn's movement phase. */
function recordedAssigner(actions: Obj[]): (c: AiContext, snapshot: Dict, movable: Dict, player: number) => Dict {
  const byTurn = new Map<string, Obj>();
  for (const e of actions) {
    if (e.phase !== Phase.MOVEMENT) continue;
    const a = e.action as Obj;
    if (!('_ai_assignment' in a)) continue;
    const key = `${e.battle_round}:${e.active_player}`;
    if (!byTurn.has(key)) byTurn.set(key, {});
    const t = byTurn.get(key)!;
    const uid = String(a.actor_unit_id);
    if (!(uid in t)) {
      const asg = structuredClone(a._ai_assignment) as Obj;
      for (const k of Object.keys(asg)) {
        const v = asg[k];
        if (v !== null && typeof v === 'object' && !Array.isArray(v) && 'x' in v && 'y' in v && Object.keys(v).length === 2) asg[k] = vec(Number(v.x), Number(v.y));
      }
      t[uid] = asg;
    }
  }
  return (_c, snapshot, _movable, player) => {
    const round = Number((snapshot.meta as Obj).battle_round);
    return structuredClone(byTurn.get(`${round}:${player}`) ?? {});
  };
}

/** Command actions _decide_command answers BEFORE its awareness build (:6355-6420 early returns). */
const COMMAND_EARLY = new Set(['USE_COMMAND_REROLL', 'DECLINE_COMMAND_REROLL', 'BATTLE_SHOCK_TEST', 'CALL_WAAAGH']);

/**
 * _decide_command's awareness build (:6615-6640), the harness stand-in for the
 * command decider (AI4): secondary awareness when empty, primary when empty or
 * from another round. Godot runs it at the first command decide() that passes
 * the early returns — the decision that becomes the first non-early command
 * action, or END_COMMAND (a phase step in the bundle, hence the exit hook).
 */
function commandAwareness(mem: AiMemory, data: AiData, engCtx: EngineContext, st: State, built: Set<string>, opts: MovementOracleOptions): void {
  const s = st as Obj;
  const player = Number(s.meta.active_player);
  const round = Number(s.meta.battle_round ?? 1);
  const key = `${round}:${player}`;
  if (built.has(key)) return;
  built.add(key);
  opts.onCommandAwareness?.(st, round, player);
  invalidatePhaseCaches(mem, Phase.COMMAND, s, player);
  const c = createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine: engCtx, state: st });
  const snap = cloneValue(st) as Obj;
  const caches = mem.caches;
  mem.caches.currentPlayer = player;
  if (player === 1) {
    if (Object.keys(caches.secondaryAwarenessP1).length === 0) {
      caches.secondaryAwarenessP1 = buildSecondaryAwareness(c, snap, player);
      caches.secondaryAwarenessRoundP1 = round;
    }
    if (Object.keys(caches.primaryAwarenessP1).length === 0 || caches.primaryAwarenessRoundP1 !== round) {
      caches.primaryAwarenessP1 = buildPrimaryAwareness(c, snap, player);
      caches.primaryAwarenessRoundP1 = round;
    }
  } else {
    if (Object.keys(caches.secondaryAwarenessP2).length === 0) {
      caches.secondaryAwarenessP2 = buildSecondaryAwareness(c, snap, player);
      caches.secondaryAwarenessRoundP2 = round;
    }
    if (Object.keys(caches.primaryAwarenessP2).length === 0 || caches.primaryAwarenessRoundP2 !== round) {
      caches.primaryAwarenessP2 = buildPrimaryAwareness(c, snap, player);
      caches.primaryAwarenessRoundP2 = round;
    }
  }
}

function walk(b: Obj, source: ReturnType<typeof fromBundle>, recCtx: EngineContext, state: State, engCtx: EngineContext, mem: AiMemory, data: AiData, opts: MovementOracleOptions, result: MovementOracleResult): MovementOracleResult {
  const built = new Set<string>();
  if (!opts.noCommandAwareness) {
    const h = recCtx.registry.get(Phase.COMMAND) as Obj | undefined;
    if (h !== undefined) {
      const origExit = h.exit;
      h.exit = (ctx: EngineContext, st: State, tx: unknown) => {
        commandAwareness(mem, data, engCtx, st, built, opts);
        return origExit(ctx, st, tx);
      };
    }
  }
  let lastPhaseKey = '';
  for (const step of source.steps) {
    if (step.kind !== 'action') continue;
    const st = state as Obj;
    const phase = Number(st.meta.phase);
    const player = Number(st.meta.active_player);
    const round = Number(st.meta.battle_round ?? 1);
    const recorded = b.actions[step.actionIndex!].action as Obj;
    const phaseKey = `${round}:${player}:${phase}`;
    if (phaseKey !== lastPhaseKey) {
      lastPhaseKey = phaseKey;
      onPhaseChangedResets(mem);
      invalidatePhaseCaches(mem, phase, st, player);
    }
    if (!opts.noCommandAwareness && phase === Phase.COMMAND && !COMMAND_EARLY.has(String(recorded.type)) && !String(recorded.stratagem_id ?? '').startsWith('insane_bravery')) {
      commandAwareness(mem, data, engCtx, state, built, opts);
    }
    if (phase === Phase.MOVEMENT && recorded.type === 'USE_RAPID_INGRESS' && (opts.rounds === undefined || opts.rounds.includes(round))) {
      result.checks.push(checkRapidIngress(mem, data, engCtx, state, round, step.actionIndex!, recorded, opts));
    }
    if (phase === Phase.MOVEMENT && isFailedMoveFallback(recorded) && (opts.rounds === undefined || opts.rounds.includes(round))) {
      const check = checkFailedMove(mem, data, engCtx, state, round, player, step.actionIndex!, recorded, opts);
      result.checks.push(check);
      if (opts.stopAtFirstFailure && !check.fullOk) return result;
    }
    if (phase === Phase.MOVEMENT && isMovementDecision(recorded) && (opts.rounds === undefined || opts.rounds.includes(round))) {
      const check = checkOne(mem, data, engCtx, state, round, player, step.actionIndex!, recorded, opts, followUps(b.actions as Obj[], step.actionIndex!));
      result.checks.push(check);
      if (opts.stopAtFirstFailure && !check.fullOk) return result;
    }
    const r = dispatch(recCtx, state, cloneValue(step.action!) as Action);
    if (!r.success) {
      result.stopped = `recorded replay rejected action ${step.actionIndex}: ${r.error}`;
      return result;
    }
  }
  return result;
}

/**
 * A recorded failed-move fallback: the decision Godot made there was rejected by
 * its MovementPhase (unrecorded). decide() must pick a BEGIN_* for that unit,
 * the engine's movement phase must reject it, and AIPlayer's failure branch
 * (movementPlugin.failures: intent cleared, REMAIN_STATIONARY) must produce the
 * recorded action.
 */
function checkFailedMove(mem: AiMemory, data: AiData, engCtx: EngineContext, state: State, round: number, player: number, index: number, recorded: Obj, opts: MovementOracleOptions): MoveCheck {
  const c = createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine: engCtx, state, log: opts.log, debug: opts.debug });
  opts.ports?.(c);
  const unit = String(recorded.actor_unit_id ?? '');
  const base: MoveCheck = { index, round, player, type: 'REMAIN_STATIONARY (movement failed)', unit, typeOk: false, destsOk: false, fullOk: false, stagingOk: null, stagingDetail: '', detail: '', error: null };
  let decision: Obj;
  opts.beforeDecide?.(c, index, player);
  try {
    decision = decideWithReinforcementFailures(c, engCtx, state, player, recorded);
  } catch (e) {
    base.error = `${(e as Error).name}: ${(e as Error).message}`;
    base.detail = base.error;
    return base;
  }
  if (opts.keepDecisions) base.decision = decision;
  const mineUnit = String(decision.actor_unit_id ?? '');
  base.typeOk = ['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'BEGIN_FALL_BACK'].includes(String(decision.type)) && mineUnit === unit;
  if (!base.typeOk) {
    base.detail = `ts ${decision.type} ${mineUnit} vs godot a rejected BEGIN_* of ${unit} — ts: ${String(decision._ai_description ?? '').slice(0, 200)}`;
    return base;
  }
  // The engine's MovementPhase must refuse it (seed counter restored: a refusal draws nothing Godot kept).
  const counter = engCtx.seeds.counter;
  const sent = cloneValue(decision) as Obj;
  sent.player = player;
  const r = dispatch(engCtx, cloneValue(state), sent as Action);
  engCtx.seeds.counter = counter;
  if (r.success) {
    base.detail = `engine accepted ${decision.type} ${unit}, Godot rejected it`;
    return base;
  }
  base.destsOk = true;
  // AIPlayer's failure branch, as the driver runs it (movementPlugin.failures).
  const submitted: Obj[] = [];
  const drv: DriverHandle = {
    c, engine: engCtx, state,
    submit: (a) => {
      submitted.push(a as Obj);
      return { success: true };
    },
    snapshot: () => cloneValue(state) as Obj,
    available: () => movementAvailableActions(engCtx, state),
    requestEvaluation: () => undefined,
  };
  const failure = movementPlugin.failures?.[String(decision.type)];
  if (failure === undefined) {
    base.detail = `movementPlugin has no failure handler for ${decision.type}`;
    return base;
  }
  failure(drv, player, sent, { success: false, error: r.error });
  const fb = submitted.length === 1 ? submitted[0] : null;
  const diff = fb === null ? `failure handler submitted ${submitted.length} actions` : diffKeys(fb, recorded);
  base.fullOk = diff === '';
  base.detail = base.fullOk ? `rejected: ${r.error ?? ''}` : diff;
  return base;
}

function checkOne(mem: AiMemory, data: AiData, engCtx: EngineContext, state: State, round: number, player: number, index: number, recorded: Obj, opts: MovementOracleOptions, follow: Obj[]): MoveCheck {
  const c = createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine: engCtx, state, log: opts.log, debug: opts.debug });
  opts.ports?.(c);
  const base: MoveCheck = { index, round, player, type: String(recorded.type), unit: String(recorded.actor_unit_id ?? recorded.unit_id ?? ''), typeOk: false, destsOk: false, fullOk: false, stagingOk: null, stagingDetail: '', detail: '', error: null };
  let decision: Obj;
  opts.beforeDecide?.(c, index, player);
  try {
    decision = decideWithReinforcementFailures(c, engCtx, state, player, recorded);
  } catch (e) {
    base.error = `${(e as Error).name}: ${(e as Error).message}`;
    base.detail = base.error;
    return base;
  }
  if (opts.keepDecisions) base.decision = decision;
  opts.inspect?.(c, base, recorded);
  const mineUnit = String(decision.actor_unit_id ?? decision.unit_id ?? '');
  base.typeOk = String(decision.type) === base.type && mineUnit === base.unit;
  if (!base.typeOk) {
    base.detail = `ts ${decision.type} ${mineUnit} vs godot ${base.type} ${base.unit} — ts: ${String(decision._ai_description ?? '').slice(0, 200)} | godot: ${String(recorded._ai_description ?? '').slice(0, 200)}`;
    return base;
  }
  const dd = destsEqual(decision._ai_model_destinations, recorded._ai_model_destinations);
  const desc = decision._ai_description === recorded._ai_description ? '' : `_ai_description: ts ${JSON.stringify(decision._ai_description)} vs godot ${JSON.stringify(recorded._ai_description)}`;
  base.destsOk = dd === '' && desc === '';
  const full = diffKeys(decision, recorded);
  base.fullOk = base.destsOk && full === '';
  base.detail = dd || desc || full;
  if (['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'BEGIN_FALL_BACK'].includes(base.type) && '_ai_model_destinations' in recorded) {
    try {
      const r = checkStaging(c, player, decision, state, follow);
      base.stagingOk = r === '';
      base.stagingDetail = r;
    } catch (e) {
      base.stagingOk = false;
      base.stagingDetail = `${(e as Error).name}: ${(e as Error).message}`;
    }
  }
  return base;
}

/** MovementPhase._get_rapid_ingress_eligible_units (11e) — test shim. */
function rapidIngressEligible(state: State, player: number): Obj[] {
  const out: Obj[] = [];
  const units = (state as Obj).units as Obj;
  for (const uid of Object.keys(units)) {
    const u = units[uid];
    if (Number(u.owner) !== player || Number(u.status) !== RESERVES_STATUS) continue;
    const att = u.attached_to;
    if (att !== null && att !== undefined && att !== '') continue;
    if (((u.meta?.keywords ?? []) as unknown[]).map((k) => String(k).toUpperCase()).includes('AIRCRAFT')) continue;
    if (u.embarked_in !== null && u.embarked_in !== undefined) continue;
    if (u.flags?.battle_shocked) continue;
    out.push({ unit_id: uid, unit_name: String(u.meta?.name ?? uid), reserve_type: String(u.reserve_type ?? 'strategic_reserves') });
  }
  return out;
}

function checkRapidIngress(mem: AiMemory, data: AiData, engCtx: EngineContext, state: State, round: number, index: number, recorded: Obj, opts: MovementOracleOptions): MoveCheck {
  const player = Number(recorded.player);
  const base: MoveCheck = { index, round, player, type: 'USE_RAPID_INGRESS', unit: String(recorded.unit_id ?? ''), typeOk: false, destsOk: false, fullOk: false, stagingOk: null, stagingDetail: '', detail: '', error: null };
  try {
    const c = createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine: engCtx, state, log: opts.log, debug: opts.debug });
    const d = evaluateRapidIngress(c, player, rapidIngressEligible(state, player), cloneValue(state) as Obj) as Obj;
    base.typeOk = d.type === recorded.type && String(d.unit_id ?? '') === base.unit;
    base.destsOk = base.typeOk && d._ai_description === recorded._ai_description;
    base.fullOk = base.destsOk;
    base.detail = base.fullOk ? '' : `ts ${d.type} ${d.unit_id ?? ''} ${d._ai_description} vs godot ${recorded._ai_description}`;
  } catch (e) {
    base.error = `${(e as Error).name}: ${(e as Error).message}`;
    base.detail = base.error;
  }
  return base;
}

/** model_positions equal as Godot would serialise them (null or float32 {x, y}). */
function samePlacement(a: Obj, r: Obj): boolean {
  if (a.unit_id !== r.unit_id) return false;
  const p = (a.model_positions ?? []) as unknown[];
  const q = (r.model_positions ?? []) as unknown[];
  if (p.length !== q.length) return false;
  for (let i = 0; i < p.length; i++) {
    const x = p[i] as Obj | null;
    const y = q[i] as Obj | null;
    if (x === null || y === null) {
      if (x !== y) return false;
      continue;
    }
    if (Math.fround(Number(x.x)) !== y.x || Math.fround(Number(x.y)) !== y.y) return false;
  }
  return true;
}

/**
 * decide() plus AIPlayer's PLACE_REINFORCEMENT failure handling: a placement
 * Godot did not record was rejected by its MovementPhase, so the driver ran
 * _handle_failed_reinforcement (AI RNG retries) and, when every retry failed,
 * stopped offering the unit and asked decide() again.
 */
function decideWithReinforcementFailures(c: AiContext, engCtx: EngineContext, state: State, player: number, recorded: Obj): Obj {
  for (let guard = 0; guard < 20; guard++) {
    let available = movementAvailableActions(engCtx, state);
    const failed = c.mem.driver.failedReinforcementUnitIds;
    if (failed.length > 0) available = available.filter((a) => !(a.type === 'PLACE_REINFORCEMENT' && failed.includes(String(a.unit_id))));
    const decision = decide(c, Phase.MOVEMENT, cloneValue(state), available, player) as Obj;
    if (decision.type !== 'PLACE_REINFORCEMENT') return decision;
    decision.player = player;
    if (recorded.type === 'PLACE_REINFORCEMENT' && samePlacement(decision, recorded)) return decision;
    c.mem.driver.currentPhaseActions += 1;
    const fb = handleFailedReinforcement(c, cloneValue(state) as Obj, player, decision, (a) =>
      recorded.type === 'PLACE_REINFORCEMENT' && samePlacement(a, recorded) ? { success: true } : { success: false, error: 'not in the recording' });
    if (fb.accepted !== null) return fb.accepted;
  }
  throw new Error('reinforcement failure loop did not settle');
}

const REACTIVE_REROLL = (a: Obj): boolean =>
  (a.type === 'USE_COMMAND_REROLL' || a.type === 'DECLINE_COMMAND_REROLL') && !String(a._ai_description ?? '').endsWith('(movement retry)');

/** The recorded actions after a decision that AIPlayer produced for it (driver steps + the reactive Advance re-roll answer). */
function followUps(actions: Obj[], index: number): Obj[] {
  const out: Obj[] = [];
  for (let i = index + 1; i < actions.length; i++) {
    const e = actions[i];
    if (e.phase !== Phase.MOVEMENT) break;
    const a = e.action as Obj;
    if (isMovementDecision(a)) break;
    if (isFailedMoveFallback(a) && String(a.actor_unit_id ?? '') !== String((actions[index].action as Obj).actor_unit_id ?? '')) break;
    const t = String(a.type);
    if (!['STAGE_MODEL_MOVE', 'CONFIRM_UNIT_MOVE', 'RESET_UNIT_MOVE', 'BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'BEGIN_FALL_BACK', 'REMAIN_STATIONARY', 'USE_COMMAND_REROLL', 'DECLINE_COMMAND_REROLL'].includes(t)) break;
    out.push(a);
  }
  return out;
}

function capFromDiffs(a: Obj, unitId: string): number | null {
  for (const d of (a._replay_diffs ?? []) as Obj[]) if (d.op === 'set' && d.path === `units.${unitId}.flags.move_cap_inches`) return Number(d.value);
  return null;
}

function sameAction(mine: Obj, rec: Obj): boolean {
  if (mine.type !== rec.type || String(mine.actor_unit_id ?? '') !== String(rec.actor_unit_id ?? '')) return false;
  if (mine.type === 'STAGE_MODEL_MOVE') {
    const p = mine.payload as Obj;
    const q = rec.payload as Obj;
    return p.model_id === q.model_id && Math.fround(Number(p.dest[0])) === q.dest[0] && Math.fround(Number(p.dest[1])) === q.dest[1];
  }
  if ('_ai_description' in rec && mine._ai_description !== rec._ai_description) return false;
  if (mine.type === 'BEGIN_FALL_BACK' && JSON.stringify(mine.payload ?? null) !== JSON.stringify(rec.payload ?? null)) return false;
  return true;
}

/**
 * Run the driver (driver/movement.ts) on the TS decision against the recorded
 * follow-ups: a submitted action succeeds iff it is the next recorded one
 * (Godot records only accepted actions, so a rejected STAGE is absent). The
 * snapshot the driver re-reads is the decision-time state with the recorded
 * move-cap flag (positions do not change until CONFIRM). '' = reproduced.
 */
function checkStaging(c: AiContext, player: number, decision: Obj, state: State, follow: Obj[]): string {
  const block = follow.slice();
  const unitId = String(decision.actor_unit_id);
  let awaiting = false;
  let cap: number | null = null;
  if (block.length > 0 && REACTIVE_REROLL(block[0])) {
    awaiting = true;
    cap = capFromDiffs(block[0], unitId);
    block.shift();
  }
  let cursor = 0;
  const mismatch = '';
  const rejected: string[] = [];
  const snap = cloneValue(state) as Obj;
  const io: MoveDriverIo = {
    submit: (a) => {
      const r = block[cursor];
      if (r !== undefined && sameAction(a, r)) {
        cursor++;
        if (['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'BEGIN_FALL_BACK'].includes(String(r.type))) {
          const nc = capFromDiffs(r, unitId);
          if (nc !== null) snap.units[unitId].flags = { ...(snap.units[unitId].flags ?? {}), move_cap_inches: nc };
          if (block[cursor] !== undefined && block[cursor].type === 'DECLINE_COMMAND_REROLL') return { success: true, awaiting_reroll: true };
        }
        return { success: true };
      }
      // Not the next recorded action: Godot's phase rejected it (a rejected
      // STAGE or CONFIRM is not recorded). A wrong driver path shows up as
      // recorded follow-ups left unconsumed at the end.
      rejected.push(`${a.type}${a.type === 'STAGE_MODEL_MOVE' ? ' ' + String((a.payload as Obj).model_id) : ''}`);
      return { success: false, error: 'not in the recording' };
    },
    snapshot: () => snap,
  };
  const dec = structuredClone(decision) as Obj;
  dec.player = player;
  afterMovementBegin(c, player, dec, { success: true, awaiting_reroll: awaiting }, io, () => cap ?? 0);
  if (awaiting) onUnitMoveBegun(c, unitId, io, () => cap ?? 0);
  if (mismatch !== '') return mismatch;
  if (cursor !== block.length) {
    const next = { ...block[cursor] };
    delete next._replay_diffs;
    return `driver stopped after ${cursor}/${block.length} recorded follow-ups (rejected: ${rejected.join(', ')}); next godot: ${JSON.stringify(next).slice(0, 300)}`;
  }
  return '';
}

export interface Agreement { decisions: number; errors: number; type: number; dests: number; full: number; staged: number; staging: number }

export function agreement(checks: readonly MoveCheck[]): Agreement {
  return {
    decisions: checks.length,
    errors: checks.filter((c) => c.error !== null).length,
    type: checks.filter((c) => c.typeOk).length,
    dests: checks.filter((c) => c.destsOk).length,
    full: checks.filter((c) => c.fullOk).length,
    staged: checks.filter((c) => c.stagingOk !== null).length,
    staging: checks.filter((c) => c.stagingOk === true).length,
  };
}

export { loadAiData };
