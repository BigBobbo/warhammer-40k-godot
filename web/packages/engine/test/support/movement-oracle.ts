// The Godot live-MovementPhase oracle runner (session Y6's test/movement-overwatch-godot-goldens.test.ts,
// shared by test/movement-effects-godot-goldens.test.ts): per golden case the engine does what
// 40k/tools/parity/export_movement_overwatch_goldens.gd (and export_movement_effects_goldens.gd, whose
// extra prep keys — detachments, move_to, wounds_lost — run first) did, from the same save, then
// dispatches every action Godot ran and compares the refusal, the result and the digest after each.
// Copied from Y6's test; keep the two in step.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadSave } from '../../src/state/serializer.ts';
import { nodeGzipCodec } from '../../src/state/node-codec.ts';
import { applyStateChanges, bumpStateEpoch, dispatch, enterPipeline, exitPipeline, PhaseRegistry, runDeferredCompletions, startPhase, trackState, transitionToPhase, Tx } from '../../src/core/index.ts';
import type { Action, DispatchResult, EngineContext, PhaseHandler, State } from '../../src/core/index.ts';
import { engineContextFor } from '../../src/replay/engine-context.ts';
import { PORTED_PHASE_HANDLERS } from '../../src/replay/registry.ts';
import { SeedSource } from '../../src/rng/seeds.ts';
import { Phase } from '../../src/state/schema.ts';
import { loadAllFactionStratagemsDiffs } from '../../src/stratagems/index.ts';
import { base, getPendingStratagemWindow, hasPendingStratagemWindow } from '../../src/engine/windows/state.ts';
import { usageHistory } from '../../src/stratagems/registry.ts';
import { missionState } from '../../src/missions/state.ts';
import type { MovementLocal } from '../../src/phases/state.generated.ts';

type Obj = { [k: string]: any };

const PX = 40.0;
const HOLD = 'test_no_phase_advance';
const SAVES = new URL('../../../../../40k/tests/saves/', import.meta.url);
const RESULT_KEYS = ['fire_overwatch_used', 'fire_overwatch_unit_id', 'fire_overwatch_target_id', 'fire_overwatch_summary', 'fire_overwatch_log_lines', 'fire_overwatch_awaiting_saves', 'trigger_rapid_ingress'];

interface Game {
  ctx: EngineContext;
  state: State;
  done: boolean;
  diceSeen: number;
}

/** The movement handler with PhaseManager._on_phase_completed disconnected, after its own completionHold (phase_end window). */
export function heldRegistry(): PhaseRegistry {
  return new PhaseRegistry(PORTED_PHASE_HANDLERS.map((h): PhaseHandler => (h.phase !== Phase.MOVEMENT ? h : { ...h, completionHold: (c, s, tx) => h.completionHold?.(c, s, tx) ?? HOLD })));
}

export function note(g: Game, r: Pick<DispatchResult, 'events'>): void {
  for (const e of r.events as Obj[]) if (e.type === 'phase_completion_held' && e.reason === HOLD && e.phase === Phase.MOVEMENT) g.done = true;
}

export function game(fixture: string, seed: number, autoAllocateWounds: boolean): Game {
  const r = loadSave(readFileSync(fileURLToPath(new URL(`${fixture}.w40ksave`, SAVES))), { codec: nodeGzipCodec });
  assert.ok(r.ok, `fixture ${fixture} loads`);
  const state = r.state as State;
  const ctx = engineContextFor({ initialState: state }, {
    registry: heldRegistry(),
    seats: { isAi: () => false, networked: false },
    seeds: new SeedSource({ testModeSeed: seed, counter: 0 }),
    settings: { autoAllocateWounds },
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  });
  return { ctx, state, done: false, diceSeen: 0 };
}

/** PhaseManager.transition_to_phase(phase) outside an action. */
export function transition(g: Game, phase: number): void {
  enterPipeline(g.state);
  try {
    trackState(g.state);
    const tx = new Tx(g.state);
    transitionToPhase(g.ctx, g.state, tx, phase);
    runDeferredCompletions(g.ctx, g.state, tx);
    note(g, tx);
  } finally {
    exitPipeline(g.state);
  }
}

/** export_movement_overwatch_goldens.gd _apply_prep: the same data-only writes, in the same order. */
export function applyPrep(g: Game, prep: Obj): void {
  const s = g.state as Obj;
  // export_movement_effects_goldens.gd's keys first (detachments, move_to, status, wounds_lost), then Y6's.
  for (const [p, det] of Object.entries<string>(prep.detachments ?? {})) {
    s.factions[p].detachment = det;
    applyStateChanges(g.state, loadAllFactionStratagemsDiffs(g.ctx, g.state));
  }
  for (const [uid, at] of Object.entries<number[]>(prep.move_to ?? {})) {
    const models: Obj[] = s.units[uid].models ?? [];
    let cx = 0.0;
    let cy = 0.0;
    let n = 0;
    for (const m of models) {
      if (m.position != null && m.alive !== false) {
        cx += Number(m.position.x);
        cy += Number(m.position.y);
        n += 1;
      }
    }
    cx /= Math.max(1.0, n);
    cy /= Math.max(1.0, n);
    const dx = Number(at[0]) * PX - cx;
    const dy = Number(at[1]) * PX - cy;
    for (const m of models) if (m.position != null) m.position = { x: Number(m.position.x) + dx, y: Number(m.position.y) + dy };
  }
  for (const [uid, st] of Object.entries<number>(prep.status ?? {})) s.units[uid].status = Math.trunc(st);
  for (const [uid, k] of Object.entries<number>(prep.wounds_lost ?? {})) {
    for (const m of s.units[uid].models as Obj[]) if (m.alive !== false) m.current_wounds = Math.max(1, Math.trunc(Number(m.current_wounds ?? m.wounds ?? 1)) - Math.trunc(k));
  }
  for (const [p, cp] of Object.entries<number>(prep.cp ?? {})) s.players[p].cp = Math.trunc(cp);
  for (const [uid, spec] of Object.entries<Obj>(prep.place ?? {})) {
    (s.units[uid].models as Obj[]).forEach((m, i) => {
      m.position = { x: (Number(spec.x) + i * Number(spec.dx ?? 1.8)) * PX, y: Number(spec.y) * PX };
    });
  }
  for (const [uid, st] of Object.entries<Obj>(prep.stats ?? {})) Object.assign(s.units[uid].meta.stats, st);
  for (const [uid, f] of Object.entries<Obj>(prep.model_fields ?? {})) for (const m of s.units[uid].models as Obj[]) Object.assign(m, f);
  for (const [uid, f] of Object.entries<Obj>(prep.flags ?? {})) {
    const flags = s.units[uid].flags ?? {};
    Object.assign(flags, f);
    s.units[uid].flags = flags;
  }
  bumpStateEpoch(g.state); // direct writes, like Godot's (core/epoch.ts)
}

const orNull = (o: Obj | undefined, k: string): unknown => (o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null);

export function offersDigest(offers: Obj[]): Obj[] {
  return offers.map((o) => ({
    stratagem_id: String(o.stratagem_id ?? ''),
    cp_cost: orNull(o, 'cp_cost'),
    targets: ((o.targets ?? []) as Obj[]).map((t) => {
      const row: Obj = { unit_id: String(t.unit_id ?? '') };
      const sec = t.secondary;
      if (sec !== null && typeof sec === 'object' && !Array.isArray(sec)) {
        row.secondary = { kind: String(sec.kind ?? ''), options: ((sec.options ?? []) as Obj[]).map((op) => ({ id: String(op.id ?? ''), label: String(op.label ?? '') })) };
      }
      return row;
    }),
  }));
}

/** The action result's FIRE OVERWATCH fields (export _result_digest). */
export function resultDigest(r: DispatchResult): Obj {
  const res = (r.result ?? {}) as Obj;
  const out: Obj = {};
  for (const k of RESULT_KEYS) out[k] = orNull(res, k);
  out.save_data_list = [...((res.save_data_list ?? []) as Obj[])];
  out.dice = res.dice ?? [];
  return out;
}

/** export_movement_overwatch_goldens.gd _digest, on the engine's state (Godot's members -> phase_state.movement / .base, same names). */
export function digest(g: Game): Obj {
  const s = g.state as Obj;
  const units: Obj = {};
  for (const [uid, u] of Object.entries<Obj>(s.units)) {
    units[uid] = { models: (u.models ?? []).map((m: Obj) => ({ alive: m.alive ?? true, current_wounds: m.current_wounds ?? null, position: m.position ?? null })), flags: u.flags ?? {} };
  }
  let window: Obj = {};
  if (hasPendingStratagemWindow(g.state)) {
    const pend = getPendingStratagemWindow(g.state) as Obj;
    window = { window_id: String(pend.window_id ?? ''), player: Number(pend.player ?? 0), offers: offersDigest((pend.offers ?? []) as Obj[]) };
  }
  const L = (s.phase_state?.movement ?? {}) as MovementLocal & Obj;
  const B = base(g.state) as Obj;
  const log: Obj[] = (L.dice_log ?? []) as Obj[];
  const dice = log.slice(g.diceSeen);
  g.diceSeen = log.length;
  const usage: Obj = {};
  for (const p of [1, 2]) {
    usage[String(p)] = usageHistory(g.state, p).map((u: Obj) => ({ stratagem_id: String(u.stratagem_id ?? ''), player: orNull(u, 'player'), target_unit_id: String(u.target_unit_id ?? ''), turn: orNull(u, 'turn'), phase: orNull(u, 'phase'), active_player: orNull(u, 'active_player') }));
  }
  const ss = (L._snap_saves ?? {}) as Obj;
  const snap =
    Object.keys(ss).length === 0
      ? {}
      : { player: orNull(ss, 'player'), defender: orNull(ss, 'defender'), shooter_id: orNull(ss, 'shooter_id'), head_id: orNull(ss, 'head_id'), target_id: orNull(ss, 'target_id'), source: orNull(ss, 'source'), components: orNull(ss, 'components'), index: orNull(ss, 'index'), batches: ((ss.batches ?? []) as unknown[]).length };
  const lr = (B._window_last_result ?? {}) as Obj;
  return {
    units,
    cp: { '1': Number(s.players['1'].cp), '2': Number(s.players['2'].cp) },
    usage,
    objective_control: missionState(s).objective_control_state,
    window,
    members: {
      _snap_saves: snap,
      pending_save_data: L.pending_save_data ?? [],
      _snap_after_shooting_units: [...((L._snap_after_shooting_units ?? []) as string[])],
      _ork11e_phase_end_windows_done: !!L._ork11e_phase_end_windows_done,
      _awaiting_rapid_ingress: !!L._awaiting_rapid_ingress,
      _rapid_ingress_player: Number(L._rapid_ingress_player ?? 0),
      _awaiting_fire_overwatch: !!L._awaiting_fire_overwatch,
      _awaiting_overwatch_decision: !!L._awaiting_overwatch_decision,
      active_moves: Object.keys(L.active_moves ?? {}),
      _engagement_at_phase_start: L._engagement_at_phase_start ?? {},
      _window_followup_pending: !!B._window_followup_pending,
      _window_resume_method: String(B._window_resume_method ?? ''),
      _window_queue: ((B._window_queue ?? []) as Obj[]).map((e) => ({ player: Number(e.player ?? 0), window_id: String(e.window_id ?? '') })),
      _window_last_result: Object.keys(lr).length === 0 ? {} : { used: orNull(lr, 'used'), player: orNull(lr, 'player'), window_id: orNull(lr, 'window_id'), stratagem_id: orNull(lr, 'stratagem_id'), target_unit_id: orNull(lr, 'target_unit_id') },
      _cus11e_phase_end_done: !!B._cus11e_phase_end_done,
    },
    dice,
    rng_counter: g.ctx.seeds.counter,
    phase_done: g.done,
    phase: Number(s.meta.phase),
  };
}

/** The first difference between Godot's digest and the engine's (path: godot vs engine), or ''. */
export function firstDiff(godot: unknown, engine: unknown, path = ''): string {
  if (godot === engine) return '';
  if (godot === null || engine === null || typeof godot !== 'object' || typeof engine !== 'object') {
    return JSON.stringify(godot) === JSON.stringify(engine) ? '' : `${path}: godot ${JSON.stringify(godot)} vs engine ${JSON.stringify(engine)}`;
  }
  if (Array.isArray(godot) !== Array.isArray(engine)) return `${path}: godot ${JSON.stringify(godot)} vs engine ${JSON.stringify(engine)}`;
  const keys = new Set([...Object.keys(godot as Obj), ...Object.keys(engine as Obj)]);
  for (const k of [...keys].sort()) {
    const d = firstDiff((godot as Obj)[k], (engine as Obj)[k], path === '' ? k : `${path}.${k}`);
    if (d !== '') return d;
  }
  return '';
}

export function runCase(c: Obj): void {
  const g = game(String(c.fixture), Number(c.test_seed), c.auto_allocate_wounds !== false);
  const s = g.state as Obj;
  s.stratagem_manager = { ...(s.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
  s.players['1'].cp = 6;
  s.players['2'].cp = 6;
  s.meta.phase = Phase.COMMAND;
  note(g, startPhase(g.ctx, g.state));
  applyPrep(g, c.prep ?? {});
  assert.equal(g.ctx.seeds.counter, Number(c.rng_counter_before_movement), `${c.name}: RNG counter before the MOVEMENT entry`);
  transition(g, Phase.MOVEMENT);
  g.diceSeen = 0;
  assert.equal(firstDiff(c.entry, digest(g)), '', `${c.name}: MOVEMENT entry`);
  (c.steps as Obj[]).forEach((step, i) => {
    const r = dispatch(g.ctx, g.state, structuredClone(step.action) as Action);
    note(g, r);
    const label = `${c.name} step ${i} ${String(step.action.type)}`;
    assert.equal(r.success, step.success, `${label}: success (godot error ${JSON.stringify(step.error)}, engine ${JSON.stringify(r.error ?? r.errors)})`);
    if (!step.success) assert.equal(String(r.error ?? (r.errors ?? []).join(', ')), String(step.error !== '' ? step.error : (step.errors ?? []).join(', ')), `${label}: the refusal`);
    assert.equal(firstDiff(step.result, resultDigest(r)), '', `${label}: result`);
    assert.equal(firstDiff(step.digest, digest(g)), '', label);
  });
  assert.equal(g.done, c.phase_done, `${c.name}: phase completed`);
}

