// The Godot live-ChargePhase oracle runner (session Y6's test/charge-godot-goldens.test.ts, shared by
// test/charge-effects-godot-goldens.test.ts): per golden case the engine does what
// 40k/tools/parity/export_charge_goldens.gd (and its subclasses) did, from the same save, then dispatches
// every action Godot ran and compares the digest after each. Copied from Y6's test; keep the two in step.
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
import type { ChargeLocal } from '../../src/phases/state.generated.ts';

type Obj = { [k: string]: any };

const PX = 40.0;
const HOLD = 'test_no_phase_advance';
const SAVES = new URL('../../../../../40k/tests/saves/', import.meta.url);
const DICE_KEYS = ['context', 'unit_id', 'rolls', 'total', 'charge_bonus', 'charge_failed', 'targets', 'min_distance', 'source', 'mode', 'uncapped_total', 'capped'];

interface Game {
  ctx: EngineContext;
  state: State;
  done: boolean;
  diceSeen: number;
  last: DispatchResult | null;
}

/** The charge handler with PhaseManager._on_phase_completed disconnected, after its own completionHold (phase_end window). */
export function heldRegistry(): PhaseRegistry {
  return new PhaseRegistry(PORTED_PHASE_HANDLERS.map((h): PhaseHandler => (h.phase !== Phase.CHARGE ? h : { ...h, completionHold: (c, s, tx) => h.completionHold?.(c, s, tx) ?? HOLD })));
}

export function note(g: Game, r: Pick<DispatchResult, 'events'>): void {
  for (const e of r.events as Obj[]) if (e.type === 'phase_completion_held' && e.reason === HOLD && e.phase === Phase.CHARGE) g.done = true;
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
  return { ctx, state, done: false, diceSeen: 0, last: null };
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

/** export_charge_goldens.gd _apply_prep: the same data-only writes, in the same order. */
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

/** export_charge_goldens.gd _digest, on the engine's state (Godot's ChargePhase members -> phase_state.charge, same names). */
export function digest(g: Game): Obj {
  const s = g.state as Obj;
  const units: Obj = {};
  for (const [uid, u] of Object.entries<Obj>(s.units)) {
    units[uid] = { models: (u.models ?? []).map((m: Obj) => ({ alive: m.alive ?? true, current_wounds: m.current_wounds ?? null, position: m.position ?? null })), flags: u.flags ?? {} };
  }
  let window: Obj = {};
  if (hasPendingStratagemWindow(g.state)) {
    const pend = getPendingStratagemWindow(g.state) as Obj;
    window = { window_id: String(pend.window_id ?? ''), player: Number(pend.player ?? 0), offers: ((pend.offers ?? []) as Obj[]).map((o) => ({ stratagem_id: String(o.stratagem_id ?? ''), targets: ((o.targets ?? []) as Obj[]).map((t) => String(t.unit_id ?? '')) })) };
  }
  const L = (s.phase_state?.charge ?? {}) as ChargeLocal & Obj;
  const log: Obj[] = (L.dice_log ?? []) as Obj[];
  const dice = log.slice(g.diceSeen).map((d) => Object.fromEntries(DICE_KEYS.map((k) => [k, orNull(d, k)])));
  g.diceSeen = log.length;
  const pending: Obj = {};
  for (const [uid, pc] of Object.entries<Obj>(L.pending_charges ?? {})) {
    pending[uid] = { targets: orNull(pc, 'targets'), declared_targets: orNull(pc, 'declared_targets'), distance: orNull(pc, 'distance'), dice_rolls: orNull(pc, 'dice_rolls'), selectable_targets: orNull(pc, 'selectable_targets') };
  }
  const hpc = (L.heroic_intervention_pending_charge ?? {}) as Obj;
  const hiPending = Object.keys(hpc).length === 0 ? {} : { targets: orNull(hpc, 'targets'), mode: orNull(hpc, 'mode'), distance: orNull(hpc, 'distance'), dice_rolls: orNull(hpc, 'dice_rolls') };
  const failed = ((L.failed_charge_attempts ?? []) as Obj[]).map((f) => ({ unit_id: String(f.unit_id ?? ''), primary_category: String(f.primary_category ?? ''), roll: orNull(f, 'roll'), target_ids: orNull(f, 'target_ids') }));
  return {
    units,
    cp: { '1': Number(s.players['1'].cp), '2': Number(s.players['2'].cp) },
    window,
    members: {
      current_charging_unit: L.current_charging_unit == null ? '' : String(L.current_charging_unit),
      units_that_charged: [...((L.units_that_charged ?? []) as string[])],
      completed_charges: [...((L.completed_charges ?? []) as string[])],
      pending_charges: pending,
      failed_charge_attempts: failed,
      awaiting_reroll_decision: !!L.awaiting_reroll_decision,
      reroll_pending_unit_id: String(L.reroll_pending_unit_id ?? ''),
      awaiting_ability_reroll: !!L.awaiting_ability_reroll,
      awaiting_fire_overwatch: !!L.awaiting_fire_overwatch,
      awaiting_overwatch_decision: !!L.awaiting_overwatch_decision,
      awaiting_tank_shock: !!L.awaiting_tank_shock,
      awaiting_heroic_intervention: !!L.awaiting_heroic_intervention,
      heroic_intervention_player: Number(L.heroic_intervention_player ?? 0),
      heroic_intervention_unit_id: String(L.heroic_intervention_unit_id ?? ''),
      heroic_intervention_charging_unit_id: String(L.heroic_intervention_charging_unit_id ?? ''),
      heroic_intervention_pending_charge: hiPending,
      _hi_end_phase_offered: !!L._hi_end_phase_offered,
      _hi_pending_phase_complete: !!L._hi_pending_phase_complete,
      _cus11e_charge_end_done: !!L._cus11e_charge_end_done,
      _cus11e_selfless_pending: !!L._cus11e_selfless_pending,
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
  assert.equal(g.ctx.seeds.counter, Number(c.rng_counter_before_charge), `${c.name}: RNG counter before the CHARGE entry`);
  transition(g, Phase.CHARGE);
  g.diceSeen = 0;
  const entry = firstDiff(c.entry, digest(g));
  assert.equal(entry, '', `${c.name}: CHARGE entry`);
  (c.steps as Obj[]).forEach((step, i) => {
    const r = dispatch(g.ctx, g.state, structuredClone(step.action) as Action);
    g.last = r;
    note(g, r);
    const label = `${c.name} step ${i} ${String(step.action.type)}`;
    assert.equal(r.success, step.success, `${label}: success (godot error ${JSON.stringify(step.error)}, engine ${JSON.stringify(r.error ?? r.errors)})`);
    assert.equal(firstDiff(step.digest, digest(g)), '', label);
  });
  assert.equal(g.done, c.phase_done, `${c.name}: phase completed`);
}

