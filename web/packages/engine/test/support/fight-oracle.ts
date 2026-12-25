// The Godot live-FightPhase oracle runner (session Y6's test/fight-godot-goldens.test.ts, shared by
// test/fight-effects-godot-goldens.test.ts): per golden case the engine does what
// 40k/tools/parity/export_fight_goldens.gd (and its subclasses) did, from the same save — usage reset,
// 6 CP each, the test seed, COMMAND entry, the data-only prep, FIGHT entry with the completion held —
// then dispatches every action Godot ran and compares the digest after each. Copied from Y6's test
// (plus plainVectors for recorded Vector2 moves); keep the two in step.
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
import type { FightLocal } from '../../src/phases/state.generated.ts';
import { FIGHT_DEFAULT } from '../../src/phases/state.generated.ts';

type Obj = { [k: string]: any };

/** Godot Vector2 values in a recorded action (data_goldens_lib's {"_type": "Vector2", x, y}) as the engine's {x, y}. */
export function plainVectors(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(plainVectors);
  if (v !== null && typeof v === 'object') {
    const o = v as Obj;
    if (o._type === 'Vector2') return { x: Number(o.x), y: Number(o.y) };
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, plainVectors(x)]));
  }
  return v;
}

const PX = 40.0;
const HOLD = 'test_no_phase_advance';
const SAVES = new URL('../../../../../40k/tests/saves/', import.meta.url);

interface Game {
  ctx: EngineContext;
  state: State;
  done: boolean;
  diceSeen: number;
  last: DispatchResult | null;
}

/** The fight handler with PhaseManager._on_phase_completed disconnected, after its own completionHold (phase_end window). */
export function heldRegistry(): PhaseRegistry {
  return new PhaseRegistry(PORTED_PHASE_HANDLERS.map((h): PhaseHandler => (h.phase !== Phase.FIGHT ? h : { ...h, completionHold: (c, s, tx) => h.completionHold?.(c, s, tx) ?? HOLD })));
}

export function note(g: Game, r: Pick<DispatchResult, 'events'>): void {
  for (const e of r.events as Obj[]) if (e.type === 'phase_completion_held' && e.reason === HOLD && e.phase === Phase.FIGHT) g.done = true;
}

export function game(fixtureOrState: string | State, seed: number): Game {
  let state: State;
  if (typeof fixtureOrState === 'string') {
    const r = loadSave(readFileSync(fileURLToPath(new URL(`${fixtureOrState}.w40ksave`, SAVES))), { codec: nodeGzipCodec });
    assert.ok(r.ok, `fixture ${fixtureOrState} loads`);
    state = r.state as State;
  } else {
    state = fixtureOrState;
  }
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

/** export_fight_goldens.gd _apply_prep: the same data-only writes. */
export function applyPrep(g: Game, prep: Obj): void {
  const s = g.state as Obj;
  for (const [p, det] of Object.entries<string>(prep.detachments ?? {})) {
    s.factions[p].detachment = det;
    applyStateChanges(g.state, loadAllFactionStratagemsDiffs(g.ctx, g.state));
  }
  for (const [uid, spec] of Object.entries<Obj>(prep.place ?? {})) {
    const models: Obj[] = s.units[uid].models ?? [];
    const n = spec.n ?? models.length;
    for (let i = 0; i < models.length; i++) {
      if (i < n) models[i].position = { x: (Number(spec.x) + i * Number(spec.dx ?? 1.0)) * PX, y: (Number(spec.y) + i * Number(spec.dy ?? 0.0)) * PX };
    }
  }
  for (const [uid, f] of Object.entries<Obj>(prep.flags ?? {})) {
    const flags = s.units[uid].flags ?? {};
    Object.assign(flags, f);
    s.units[uid].flags = flags;
  }
  for (const [uid, n] of Object.entries<number>(prep.alive ?? {})) {
    (s.units[uid].models as Obj[]).forEach((m, i) => {
      if (i >= n) {
        m.alive = false;
        m.current_wounds = 0;
      }
    });
  }
  for (const [uid, w] of Object.entries<number>(prep.wounds ?? {})) for (const m of s.units[uid].models as Obj[]) if (m.alive !== false) m.current_wounds = w;
  for (const [uid, kws] of Object.entries<string[]>(prep.keywords ?? {})) {
    const kl: string[] = s.units[uid].meta.keywords ?? [];
    for (const k of kws) if (!kl.includes(k)) kl.push(k);
    s.units[uid].meta.keywords = kl;
  }
  const ctl = prep.objective_control ?? {};
  if (Object.keys(ctl).length > 0) {
    s.mission_manager ??= {};
    s.mission_manager.objective_control_state ??= {};
    for (const [oid, p] of Object.entries<number>(ctl)) s.mission_manager.objective_control_state[oid] = p;
  }
  for (const [uid, names] of Object.entries<string[]>(prep.abilities ?? {})) {
    const abs: unknown[] = s.units[uid].meta.abilities ?? [];
    for (const name of names) abs.push({ name, type: 'Datasheet', description: '' });
    s.units[uid].meta.abilities = abs;
  }
  bumpStateEpoch(g.state); // direct writes, like Godot's (core/epoch.ts)
}

/** export_fight_goldens.gd _digest, on the engine's state. */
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
  const L = (s.phase_state?.fight ?? {}) as FightLocal & Obj;
  const log: Obj[] = (L.dice_log ?? []) as Obj[];
  const dice = log.slice(g.diceSeen).map((d) => (d !== null && typeof d === 'object' ? String(d.context ?? '') : ''));
  g.diceSeen = log.length;
  return {
    units,
    cp: { '1': Number(s.players['1'].cp), '2': Number(s.players['2'].cp) },
    window,
    members: {
      active_fighter_id: String(L.active_fighter_id ?? ''),
      units_that_fought: [...((L.units_that_fought ?? []) as string[])],
      current_selecting_player: Number(L.current_selecting_player ?? 0),
      awaiting_melee_saves: !!L.awaiting_melee_saves,
      awaiting_sweeping_advance: !!L.awaiting_sweeping_advance,
      awaiting_acrobatic_escape: !!L.awaiting_acrobatic_escape,
      pile_in_step_11e: Number(L.pile_in_step_11e ?? 0),
      consolidation_step_11e: Number(L.consolidation_step_11e ?? 0),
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
  if (typeof godot === 'number' && typeof engine === 'number' && godot === engine) return '';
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
  assert.equal(g.ctx.seeds.counter, Number(c.rng_counter_before_fight), `${c.name}: RNG counter before the FIGHT entry`);
  transition(g, Phase.FIGHT);
  g.diceSeen = 0;
  const entry = firstDiff(c.entry, digest(g));
  assert.equal(entry, '', `${c.name}: FIGHT entry`);
  (c.steps as Obj[]).forEach((step, i) => {
    const r = dispatch(g.ctx, g.state, plainVectors(structuredClone(step.action)) as Action);
    g.last = r;
    note(g, r);
    const label = `${c.name} step ${i} ${String(step.action.type)}`;
    assert.equal(r.success, step.success, `${label}: success (godot error ${JSON.stringify(step.error)}, engine ${JSON.stringify(r.error ?? r.errors)})`);
    assert.equal(firstDiff(step.digest, digest(g)), '', label);
  });
  assert.equal(g.done, c.phase_done, `${c.name}: phase completed`);
}

