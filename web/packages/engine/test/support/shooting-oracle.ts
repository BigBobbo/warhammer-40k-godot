// The Godot live-ShootingPhase oracle runner (session Y6's test/shooting-godot-goldens.test.ts, shared by
// test/shooting-effects-godot-goldens.test.ts): per golden case the engine does what
// 40k/tools/parity/export_shooting_goldens.gd (and its subclasses) did, from the same save — usage reset,
// 6 CP each, the test seed, COMMAND entry, the data-only prep, SHOOTING entry with the completion held —
// then dispatches every action Godot ran and compares the digest after each (units' models and flags, CP,
// the pending window, the reactive dialog, the ShootingPhase / BasePhase members, the dice_log entries
// added, the RNG counter, phase completion). Copied verbatim from Y6's test; keep the two in step.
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
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../../src/engine/windows/state.ts';
import type { BasePhaseLocal, ShootingLocal } from '../../src/phases/state.generated.ts';

type Obj = { [k: string]: any };

const PX = 40.0;
const HOLD = 'test_no_phase_advance';
const SAVES = new URL('../../../../../40k/tests/saves/', import.meta.url);
const DICE_KEYS = ['context', 'weapon_id', 'target_unit_id', 'threshold', 'rolls_raw', 'rolls_modified', 'rerolls', 'successes', 'critical_hits', 'failed', 'ap', 'total_attacks'];
const WINDOW_CTX_KEYS = ['unit_id', 'attacker_unit_id', 'hit_unit_ids', 'wounded_unit_ids'];

interface Game {
  ctx: EngineContext;
  state: State;
  done: boolean;
  diceSeen: number;
}

/** The shooting handler with PhaseManager._on_phase_completed disconnected, after its own completionHold (phase_end window). */
function heldRegistry(): PhaseRegistry {
  return new PhaseRegistry(PORTED_PHASE_HANDLERS.map((h): PhaseHandler => (h.phase !== Phase.SHOOTING ? h : { ...h, completionHold: (c, s, tx) => h.completionHold?.(c, s, tx) ?? HOLD })));
}

function note(g: Game, r: Pick<DispatchResult, 'events'>): void {
  for (const e of r.events as Obj[]) if (e.type === 'phase_completion_held' && e.reason === HOLD && e.phase === Phase.SHOOTING) g.done = true;
}

export function game(fixture: string, seed: number): Game {
  const r = loadSave(readFileSync(fileURLToPath(new URL(`${fixture}.w40ksave`, SAVES))), { codec: nodeGzipCodec });
  assert.ok(r.ok, `fixture ${fixture} loads`);
  const state = r.state as State;
  const ctx = engineContextFor({ initialState: state }, {
    registry: heldRegistry(),
    seats: { isAi: () => false, networked: false },
    seeds: new SeedSource({ testModeSeed: seed, counter: 0 }),
    settings: { autoAllocateWounds: true },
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

/** export_shooting_goldens.gd _apply_prep: the same data-only writes, in the same order. */
export function applyPrep(g: Game, prep: Obj): void {
  const s = g.state as Obj;
  for (const [p, det] of Object.entries<string>(prep.detachments ?? {})) {
    s.factions[p].detachment = det;
    applyStateChanges(g.state, loadAllFactionStratagemsDiffs(g.ctx, g.state));
  }
  if (prep.unready === true) {
    const rnd = Math.trunc(Number(s.meta.battle_round ?? 1));
    for (const u of Object.values<Obj>(s.units)) {
      if (u.flags === null || typeof u.flags !== 'object' || Array.isArray(u.flags)) u.flags = {};
      delete u.flags.cus11e_readied;
      u.flags.cus11e_master_of_katahs_round = rnd;
    }
    if (s.units.U_TRAJANN_A !== undefined) s.units.U_TRAJANN_A.flags.moment_shackle_used = true;
  }
  for (const [p, cp] of Object.entries<number>(prep.cp ?? {})) s.players[p].cp = Math.trunc(cp);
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
  for (const [uid, f] of Object.entries<Obj>(prep.flags ?? {})) {
    const flags = s.units[uid].flags ?? {};
    Object.assign(flags, f);
    s.units[uid].flags = flags;
  }
  bumpStateEpoch(g.state); // direct writes, like Godot's (core/epoch.ts)
}

const orNull = (o: Obj, k: string): unknown => (o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null);

/** export_shooting_goldens.gd _reactive_of: the defender's reactive dialog the action's result opened. */
export function reactiveOf(r: DispatchResult): Obj {
  const res = (r.result ?? {}) as Obj;
  if (res.reactive_stratagem_opportunity !== true) return {};
  return {
    defending_player: Number(res.defending_player ?? 0),
    target_unit_ids: ((res.target_unit_ids ?? []) as unknown[]).map(String),
    offers: ((res.available_stratagems ?? []) as Obj[]).map((e) => ({ stratagem_id: String(e.stratagem?.id ?? ''), eligible_units: ((e.eligible_units ?? []) as unknown[]).map(String) })),
  };
}

/** export_shooting_goldens.gd _digest, on the engine's state (Godot's ShootingPhase members -> phase_state.shooting, BasePhase's -> phase_state.base, same names). */
export function digest(g: Game): Obj {
  const s = g.state as Obj;
  const units: Obj = {};
  for (const [uid, u] of Object.entries<Obj>(s.units)) {
    units[uid] = { models: (u.models ?? []).map((m: Obj) => ({ alive: m.alive ?? true, current_wounds: m.current_wounds ?? null, position: m.position ?? null })), flags: u.flags ?? {} };
  }
  let window: Obj = {};
  if (hasPendingStratagemWindow(g.state)) {
    const pend = getPendingStratagemWindow(g.state) as Obj;
    const pctx = (pend.ctx ?? {}) as Obj;
    window = {
      window_id: String(pend.window_id ?? ''),
      player: Number(pend.player ?? 0),
      ctx: Object.fromEntries(WINDOW_CTX_KEYS.map((k) => [k, orNull(pctx, k)])),
      offers: ((pend.offers ?? []) as Obj[]).map((o) => ({ stratagem_id: String(o.stratagem_id ?? ''), targets: ((o.targets ?? []) as Obj[]).map((t) => String(t.unit_id ?? '')) })),
    };
  }
  const L = (s.phase_state?.shooting ?? {}) as ShootingLocal & Obj;
  const B = (s.phase_state?.base ?? {}) as BasePhaseLocal & Obj;
  const log: Obj[] = (L.dice_log ?? []) as Obj[];
  const dice = log.slice(g.diceSeen).map((d) => Object.fromEntries(DICE_KEYS.map((k) => [k, orNull(d, k)])));
  g.diceSeen = log.length;
  const rs = (L.resolution_state ?? {}) as Obj;
  const fu = (L._ork11e_followup ?? {}) as Obj;
  const followup = Object.keys(fu).length === 0 ? {} : { player: orNull(fu, 'player'), kind: orNull(fu, 'kind'), unit_id: orNull(fu, 'unit_id'), max_inches: orNull(fu, 'max_inches') };
  return {
    units,
    cp: { '1': Number(s.players['1'].cp), '2': Number(s.players['2'].cp) },
    window,
    members: {
      active_shooter_id: String(L.active_shooter_id ?? ''),
      active_shooting_type: String(L.active_shooting_type ?? ''),
      units_that_shot: [...((L.units_that_shot ?? []) as string[])],
      pending_assignments: L.pending_assignments ?? [],
      confirmed_assignments: L.confirmed_assignments ?? [],
      resolution_state: { keys: Object.keys(rs).sort(), phase: orNull(rs, 'phase'), mode: orNull(rs, 'mode'), ai_atomic: orNull(rs, 'ai_atomic') },
      pending_save_data: ((L.pending_save_data ?? []) as unknown[]).length,
      awaiting_reactive_stratagem: !!L.awaiting_reactive_stratagem,
      throat_slittas_pending_unit: String(L.throat_slittas_pending_unit ?? ''),
      awaiting_swift_as_eagle: !!L.awaiting_swift_as_eagle,
      _targets_hit_by_shooter: L._targets_hit_by_shooter ?? {},
      _sts_window_handled_unit: String(L._sts_window_handled_unit ?? ''),
      _sts_window_deferred_unit: String(L._sts_window_deferred_unit ?? ''),
      _sts_window_used_unit: String(L._sts_window_used_unit ?? ''),
      _ork11e_pre_shot_wounds: L._ork11e_pre_shot_wounds ?? {},
      _ork11e_shot_hits: L._ork11e_shot_hits ?? {},
      _ork11e_post_shot_queue: [...((L._ork11e_post_shot_queue ?? []) as string[])],
      _ork11e_followup: followup,
      _window_suppressed: B._window_suppressed ?? {},
      _window_followup_pending: !!B._window_followup_pending,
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
  const g = game(String(c.fixture), Number(c.test_seed));
  const s = g.state as Obj;
  s.stratagem_manager = { ...(s.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
  s.players['1'].cp = 6;
  s.players['2'].cp = 6;
  s.meta.phase = Phase.COMMAND;
  note(g, startPhase(g.ctx, g.state));
  applyPrep(g, c.prep ?? {});
  assert.equal(g.ctx.seeds.counter, Number(c.rng_counter_before_shooting), `${c.name}: RNG counter before the SHOOTING entry`);
  transition(g, Phase.SHOOTING);
  g.diceSeen = 0;
  assert.equal(firstDiff(c.entry, digest(g)), '', `${c.name}: SHOOTING entry`);
  (c.steps as Obj[]).forEach((step, i) => {
    const r = dispatch(g.ctx, g.state, structuredClone(step.action) as Action);
    note(g, r);
    const label = `${c.name} step ${i} ${String(step.action.type)}`;
    assert.equal(r.success, step.success, `${label}: success (godot error ${JSON.stringify(step.error)}, engine ${JSON.stringify(r.error ?? r.errors)})`);
    assert.equal(firstDiff(step.reactive, reactiveOf(r), 'reactive'), '', label);
    assert.equal(firstDiff(step.digest, digest(g)), '', label);
  });
  assert.equal(g.done, c.phase_done, `${c.name}: phase completed`);
}

