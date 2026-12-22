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
import { ABILITY_EFFECTS, REPLAY_DIR, loadAiData } from './setup-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- bundles are untyped JSON
type Obj = { [k: string]: any };

export function readBundleAny(file: string): Obj {
  return JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(join(REPLAY_DIR, file)))));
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

export interface MoveCheck {
  index: number;
  round: number;
  player: number;
  type: string;
  unit: string;
  typeOk: boolean;
  destsOk: boolean;
  fullOk: boolean;
  detail: string;
  error: string | null;
}

export interface MovementOracleResult {
  file: string;
  checks: MoveCheck[];
  stopped: string | null;
}

function plain(v: unknown): Obj {
  return JSON.parse(JSON.stringify(v)) as Obj;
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
    if (Number(u.owner) !== player) continue;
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

const DEPLOYED_STATUS = 2;
const RESERVES_STATUS = 7;

export interface MovementOracleOptions {
  log?: (msg: string) => void;
  debug?: (msg: string) => void;
  /** Stop at the first error/mismatch. Default false (measure everything). */
  stopAtFirstFailure?: boolean;
  /** Only check decisions of these rounds. */
  rounds?: readonly number[];
  /** Hook to adjust the AI context (ports) per decision. */
  ports?: (c: AiContext) => void;
}

/** Walk one bundle and check every movement decision. */
export function runMovementOracle(file: string, data: AiData = loadAiData(), opts: MovementOracleOptions = {}): MovementOracleResult {
  const b = readBundleAny(file);
  const source = fromBundle(b, file);
  const { ctx: recCtx } = recordedContext(source);
  const state: State = cloneValue(source.initialState);
  const engCtx: EngineContext = engineContextFor(source);
  if (recCtx.registry.get(Number(state.meta.phase)) !== undefined) startPhase(recCtx, state);
  const mem: AiMemory = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  setAiSeed(mem, Number(b.seed.ai_seed));
  const result: MovementOracleResult = { file, checks: [], stopped: null };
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
      invalidatePhaseCaches(mem, phase, st, player);
    }
    if (phase === Phase.MOVEMENT && isMovementDecision(recorded) && (opts.rounds === undefined || opts.rounds.includes(round))) {
      const check = checkOne(mem, data, engCtx, state, round, player, step.actionIndex!, recorded, opts);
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

function checkOne(mem: AiMemory, data: AiData, engCtx: EngineContext, state: State, round: number, player: number, index: number, recorded: Obj, opts: MovementOracleOptions): MoveCheck {
  const c = createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine: engCtx, state, log: opts.log, debug: opts.debug });
  opts.ports?.(c);
  const base: MoveCheck = { index, round, player, type: String(recorded.type), unit: String(recorded.actor_unit_id ?? recorded.unit_id ?? ''), typeOk: false, destsOk: false, fullOk: false, detail: '', error: null };
  let decision: Obj;
  try {
    const available = movementAvailableActions(engCtx, state);
    decision = decide(c, Phase.MOVEMENT, cloneValue(state), available, player) as Obj;
  } catch (e) {
    base.error = `${(e as Error).name}: ${(e as Error).message}`;
    base.detail = base.error;
    return base;
  }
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
  return base;
}

export interface Agreement { decisions: number; errors: number; type: number; dests: number; full: number }

export function agreement(checks: readonly MoveCheck[]): Agreement {
  return {
    decisions: checks.length,
    errors: checks.filter((c) => c.error !== null).length,
    type: checks.filter((c) => c.typeOk).length,
    dests: checks.filter((c) => c.destsOk).length,
    full: checks.filter((c) => c.fullOk).length,
  };
}

export { loadAiData };
