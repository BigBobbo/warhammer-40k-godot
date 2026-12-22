// Segment oracle for the AI deciders over Godot's AI decision traces
// (40k/tools/parity/export_ai_decision_trace.gd, slimmed into
// test/fixtures/godot-ai-trace/): for every recorded call into the decision
// maker the trace gives the inputs Godot passed (phase, player,
// available_actions / window offers / ctx), Godot's answer, the AI memory
// before the call and — when the state was not the replay bundle's last
// recorded point — the snapshot itself. The board state otherwise comes from
// the bundle replayed in recorded mode (Godot's own writes) up to that point,
// checked against the trace's state hash, so the TS decider sees exactly the
// snapshot Godot's AI saw.
//
// Memory modes:
//   'row'     — restore Godot's memory before EVERY call (each decision is
//               measured on its own: Godot's state at that point);
//   'segment' — restore at the first call of each phase segment only and carry
//               the TS memory within it (also checks the TS memory against
//               Godot's before every later call of the segment).

import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyStateChanges, cloneValue, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, type ReplaySource } from '@w40k/engine/replay';
import { computeStateHash } from '@w40k/engine/state';
import { LoadoutResolver, type LegacyWeaponTables, type LoadoutContext, type LoadoutIndex } from '@w40k/engine/data';
import { createAiContext, type AiContext } from '../../src/context.ts';
import { configLayers, type AiData } from '../../src/data.ts';
import { createAiMemory, type AiMemory } from '../../src/memory.ts';
import { GODOT_STATICS } from '../../src/memory-map.ts';
import { loadConfigOverrides } from '../../src/params.ts';
import { setAiSeed } from '../../src/rng.ts';
import { GodotRng } from '@w40k/engine/rng';
import { decide } from '../../src/decide.ts';
import { decideWindowStratagem, evaluateFireOverwatch } from '../../src/reactive/window-stratagem.ts';
import { ABILITY_EFFECTS, loadAiData, readOracleBundle } from './setup-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- traces are untyped JSON
type Obj = { [k: string]: any };

export const TRACE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'godot-ai-trace');

export function readTrace(name: string): Obj | null {
  const p = join(TRACE_DIR, name.replace(/(\.json\.gz)?$/, '.json.gz'));
  if (!existsSync(p)) return null;
  return JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(p))));
}

/** Godot Variant from the trace's canonical form ({__dict__, __key_types__} = a dict with non-String keys). */
function decodeValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(decodeValue);
  if (v !== null && typeof v === 'object') {
    const o = v as Obj;
    if ('__dict__' in o && '__key_types__' in o) {
      const out: Obj = {};
      for (const k of Object.keys(o.__dict__)) out[k] = decodeValue(o.__dict__[k]);
      return out;
    }
    const out: Obj = {};
    for (const k of Object.keys(o)) out[k] = decodeValue(o[k]);
    return out;
  }
  return v;
}

/** A Godot dict as a TS Map (int keys where Godot had them). `inner` converts each value. */
function toMap(v: unknown, inner: (x: unknown) => unknown = decodeValue): Map<unknown, unknown> {
  const out = new Map<unknown, unknown>();
  if (v === null || typeof v !== 'object') return out;
  const o = v as Obj;
  if ('__dict__' in o && '__key_types__' in o) {
    const keys = Object.keys(o.__dict__);
    keys.forEach((k, i) => out.set(Number(o.__key_types__[i]) === 2 ? Number(k) : k, inner(o.__dict__[k])));
    return out;
  }
  for (const k of Object.keys(o)) out.set(k, inner(o[k]));
  return out;
}

const GENERATED = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'engine', 'src', 'data', 'generated');

/** ctx.data.stratagems for the engine context (src/data/generated stratagems-*.json). */
export function stratagemData(): Obj {
  const read = (n: string): unknown => JSON.parse(readFileSync(join(GENERATED, n), 'utf8'));
  return { stratagems: { faction: read('stratagems-faction.json'), core: read('stratagems-core.json') } };
}

let loadoutCache: LoadoutContext | null = null;
/** RulesEngine's loadout resolver over src/data/generated (as the replayer's token stamping builds it). */
export function nodeLoadoutContext(): LoadoutContext {
  if (loadoutCache === null) {
    const read = (n: string): unknown => JSON.parse(readFileSync(join(GENERATED, n), 'utf8'));
    loadoutCache = { resolver: new LoadoutResolver(read('loadout-index.json') as LoadoutIndex, { edition: 11 }), legacy: read('loadout-legacy-weapons.json') as LegacyWeaponTables };
  }
  return loadoutCache;
}

/** Restore Godot's AIDecisionMaker statics (trace mem_before) into AiMemory, by memory-map.ts paths. */
export function restoreGodotMemory(mem: AiMemory, before: Obj): void {
  for (const key of Object.keys(before)) {
    if (key === '_ai_rng') {
      const r = before[key];
      if (r !== null) {
        const g = new GodotRng(BigInt(r.seed));
        g.state = BigInt.asUintN(64, BigInt(r.state));
        mem.rng.gen = g;
      }
      continue;
    }
    if (key === '_ai_rng_seeded') {
      mem.rng.seeded = Boolean(before[key]);
      continue;
    }
    const path = GODOT_STATICS[key];
    if (path === undefined || path.startsWith('-')) continue;
    const [group, field] = path.split('.') as [keyof AiMemory, string];
    const target = mem[group] as Obj;
    const cur = target[field];
    const raw = before[key];
    if (cur instanceof Map) {
      if (field === 'movementIntents' || field === 'movementRecordedUnits') target[field] = toMap(raw, (x) => toMap(x));
      else target[field] = toMap(raw);
    } else target[field] = decodeValue(raw);
  }
}

/** Keys Godot adds to an action after the decision maker returns it, and decide()'s hand-offs. */
const NOT_COMPARED = new Set(['timestamp', '_log_text', '_replay_diffs', '_ai_thinking_steps', '_ai_decision_records', '_ai_thinking_context']);

/** JSON with sorted keys (the bundle writer sorts keys; the trace keeps Godot order). */
export function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) && !(x instanceof Map)
    ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Obj)[k]])) : x));
}

/** '' when equal (all non-driver keys; numbers exactly), else the first difference. */
export function diffDecision(mine: Obj, godot: Obj): string {
  const a = JSON.parse(JSON.stringify(mine)) as Obj;
  const b = JSON.parse(JSON.stringify(godot)) as Obj;
  const ka = Object.keys(a).filter((k) => !NOT_COMPARED.has(k)).sort();
  const kb = Object.keys(b).filter((k) => !NOT_COMPARED.has(k)).sort();
  if (ka.join(',') !== kb.join(',')) return `keys differ: ts [${ka}] vs godot [${kb}]`;
  for (const k of ka) {
    const x = canonical(a[k]);
    const y = canonical(b[k]);
    if (x !== y) return `${k}: ts ${x.slice(0, 600)} vs godot ${y.slice(0, 600)}`;
  }
  return '';
}

export interface TraceCheck {
  seq: number;
  kind: string;
  phase: number;
  window: string;
  actionIndex: number;
  type: string;
  ok: boolean;
  detail: string;
  /** The TS memory differed from Godot's before this call (segment mode only). */
  memDrift: string;
  /** The bundle's recorded action this decision became ('' = equal; '-' = none recorded: END_* or a rejected action). */
  vsBundle: string;
}

export interface TraceOracleResult {
  file: string;
  checks: TraceCheck[];
  /** Rows not checked and why (state not reconstructible, unported kind). */
  skipped: { seq: number; why: string }[];
  stopped: string | null;
  /** The TS decisions, in check order (with their _ai_* hand-offs). */
  decisions: Obj[];
}

export interface TraceOracleOptions {
  /** Decide rows of these phases (default [8] = SHOOTING). */
  phases?: readonly number[];
  /** Window / reactive row kinds to check (default: decide_window_stratagem, evaluate_fire_overwatch). */
  kinds?: readonly string[];
  memory?: 'row' | 'segment';
  log?: (m: string) => void;
  /** Negative controls: change the TS memory before each call. */
  perturb?: (mem: AiMemory) => void;
}

const DEFAULT_KINDS = ['decide_window_stratagem', 'evaluate_fire_overwatch'];

/** Run the trace oracle over one bundle (its trace fixture must exist). */
export function runTraceOracle(file: string, data: AiData = loadAiData(), opts: TraceOracleOptions = {}): TraceOracleResult {
  const name = file.replace(/\.json\.gz$/, '');
  const trace = readTrace(name);
  const res: TraceOracleResult = { file, checks: [], skipped: [], stopped: null, decisions: [] };
  if (trace === null) {
    res.stopped = `no trace fixture for ${name}`;
    return res;
  }
  const phases = new Set(opts.phases ?? [8]);
  const kinds = new Set(opts.kinds ?? DEFAULT_KINDS);
  const mode = opts.memory ?? 'row';
  const log = opts.log ?? (() => {});
  // A trace without a replay bundle (an exam run) carries every row's snapshot.
  const exam = name.startsWith('exam_');
  // Traces were exported re-playing the 2.0.0 recordings (action indices): readOracleBundle.
  const b: Obj = exam ? { actions: [], seed: { ai_seed: -1 } } : readOracleBundle(file);
  const firstSnap = (trace.rows as Obj[]).find((r) => r.snapshot !== undefined)?.snapshot;
  const source: ReplaySource = exam
    ? { label: name, format: 'exam-trace', initialState: firstSnap, steps: [] } as unknown as ReplaySource
    : fromBundle(b, file);
  const engCtx = engineContextFor(source, { data: stratagemData() });
  const loadout = nodeLoadoutContext();

  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  if (!exam) setAiSeed(mem, Number(b.seed.ai_seed));

  // Diff-only replay of the bundle (Godot's own net writes, bundle v2): `gap`
  // holds every recorded point since the last applied action (that action,
  // then each phase change), as {hash, state}; a row's state is the gap point
  // whose hash is the trace's state hash.
  const state: State = cloneValue(source.initialState ?? {});
  let cursor = 0;
  let gap: { hash: number; state: State }[] = [{ hash: computeStateHash(state), state: cloneValue(state) }];
  const advanceTo = (idx: number): string | null => {
    while (cursor < source.steps.length) {
      const step = source.steps[cursor];
      if (step.kind === 'action' && step.actionIndex! >= idx) break;
      for (const batch of step.batches ?? []) applyStateChanges(state, batch.changes);
      const h = computeStateHash(state);
      if (h !== step.hashAfter) return `diff-only replay drifted at step ${step.step} (${step.kind}): hash ${h} != ${step.hashAfter}`;
      if (step.kind === 'action') gap = [];
      gap.push({ hash: h, state: cloneValue(state) });
      cursor += 1;
    }
    return null;
  };

  let segKey = '';
  for (const row of trace.rows as Obj[]) {
    const isDecide = row.kind === 'decide';
    if (isDecide && !phases.has(Number(row.args.phase))) continue;
    if (!isDecide && !kinds.has(row.kind)) continue;
    const err = advanceTo(Number(row.action_index));
    if (err !== null) {
      res.stopped = err;
      return res;
    }
    let snap: State;
    if (row.snapshot !== undefined) snap = cloneValue(row.snapshot) as State;
    else {
      const point = gap.find((p) => p.hash === Number(row.state_hash));
      if (point === undefined) {
        res.skipped.push({ seq: row.seq, why: `no recorded point with the trace's state hash ${row.state_hash} (gap: ${gap.map((p) => p.hash).join(', ')})` });
        continue;
      }
      snap = cloneValue(point.state);
    }
    // Memory.
    const key = `${row.battle_round}|${row.active_player}|${row.game_phase}|${row.kind === 'decide' ? row.args.phase : row.kind}`;
    let memDrift = '';
    if (mode === 'row' || key !== segKey) restoreGodotMemory(mem, row.mem_before);
    else memDrift = memoryDrift(mem, row.mem_before);
    segKey = key;

    opts.perturb?.(mem);
    const c: AiContext = createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine: engCtx, state: snap, loadout, log });
    let mine: Obj;
    try {
      if (isDecide) mine = decide(c, Number(row.args.phase), cloneValue(snap), row.args.available, Number(row.args.player));
      else if (row.kind === 'decide_window_stratagem') mine = decideWindowStratagem(c, Number(row.args.player), String(row.args.window_id), row.args.offers, row.args.ctx);
      else if (row.kind === 'evaluate_fire_overwatch') mine = evaluateFireOverwatch(c, Number(row.args.player), row.args.eligible_units, String(row.args.enemy_unit_id), cloneValue(snap));
      else throw new Error(`no TS entry point for ${row.kind}`);
    } catch (e) {
      res.checks.push({ seq: row.seq, kind: row.kind, phase: Number(row.args.phase ?? -1), window: String(row.args.window_id ?? ''), actionIndex: row.action_index,
        type: String(row.result?.type ?? row.result?.stratagem_id ?? ''), ok: false, detail: `threw: ${(e as Error).message}`, memDrift, vsBundle: '-' });
      continue;
    }
    res.decisions.push(mine);
    const detail = diffDecision(mine, row.result);
    // AIPlayer stamps the seat on the decision (or the override) before routing it.
    let vsBundle = '-';
    const rec = b.actions[Number(row.action_index)];
    if (isDecide && rec !== undefined && Number(rec.phase) === Number(row.args.phase) && rec.action.type === mine.type) {
      const routed = { ...mine, player: '_ai_player_override' in mine ? Number(mine._ai_player_override) : Number(row.args.player) };
      delete (routed as Obj)._ai_player_override;
      vsBundle = diffDecision(routed, rec.action);
    }
    res.checks.push({ seq: row.seq, kind: row.kind, phase: Number(row.args.phase ?? -1), window: String(row.args.window_id ?? ''), actionIndex: row.action_index,
      type: String(row.result?.type ?? (row.result?.use ? row.result?.stratagem_id : 'decline')), ok: detail === '', detail, memDrift, vsBundle });
  }
  return res;
}

/** Shooting-relevant memory that should carry within a segment: '' when the TS memory equals Godot's. */
function memoryDrift(mem: AiMemory, before: Obj): string {
  const probe = createAiMemory();
  restoreGodotMemory(probe, before);
  const pairs: [string, unknown, unknown][] = [
    ['_focus_fire_plan', [...mem.caches.focusFirePlan], [...probe.caches.focusFirePlan]],
    ['_focus_fire_plan_built', mem.caches.focusFirePlanBuilt, probe.caches.focusFirePlanBuilt],
    ['_grenade_evaluated', mem.caches.grenadeEvaluated, probe.caches.grenadeEvaluated],
  ];
  // The AI noise stream: the TS AI must have drawn exactly what Godot drew (shooting: nothing).
  const r = before._ai_rng;
  if (r !== null && mem.rng.gen !== null && mem.rng.gen.state !== BigInt.asUintN(64, BigInt(r.state))) {
    return `_ai_rng.state: ts ${mem.rng.gen.state} vs godot ${BigInt.asUintN(64, BigInt(r.state))}`;
  }
  for (const [k, a, b2] of pairs) if (canonical(a) !== canonical(b2)) return `${k}: ts ${canonical(a).slice(0, 300)} vs godot ${canonical(b2).slice(0, 300)}`;
  return '';
}
