// The Godot live-CommandPhase oracle runner (40k/tools/parity/export_command_effects_goldens.gd): per golden
// case the engine does what the exporter did, from the same save — usage reset, 6 CP each, the test seed,
// the data-only prep (detachments, models removed, secondary missions in fixed mode, CP, flags), the COMMAND
// entry through transitionToPhase with the completion held, the CP set after the entry — then dispatches
// every action Godot ran and compares the digest after each (units' models and flags, CP, the pending
// window, the CommandPhase members, faction_ability_manager, the RNG counter, phase completion).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadSave } from '../../src/state/serializer.ts';
import { nodeGzipCodec } from '../../src/state/node-codec.ts';
import { applyStateChanges, bumpStateEpoch, dispatch, enterPipeline, exitPipeline, PhaseRegistry, runDeferredCompletions, trackState, transitionToPhase, Tx } from '../../src/core/index.ts';
import type { Action, DispatchResult, EngineContext, PhaseHandler, State } from '../../src/core/index.ts';
import { engineContextFor } from '../../src/replay/engine-context.ts';
import { PORTED_PHASE_HANDLERS } from '../../src/replay/registry.ts';
import { SeedSource } from '../../src/rng/seeds.ts';
import { Phase } from '../../src/state/schema.ts';
import { loadAllFactionStratagemsDiffs } from '../../src/stratagems/index.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../../src/engine/windows/state.ts';
import type { CommandLocal } from '../../src/phases/state.generated.ts';
import { firstDiff } from './shooting-oracle.ts';

type Obj = { [k: string]: any };

const HOLD = 'test_no_phase_advance';
const SAVES = new URL('../../../../../40k/tests/saves/', import.meta.url);

interface Game {
  ctx: EngineContext;
  state: State;
  done: boolean;
}

/** The command handler with PhaseManager._on_phase_completed disconnected, after its own completionHold. */
function heldRegistry(): PhaseRegistry {
  return new PhaseRegistry(PORTED_PHASE_HANDLERS.map((h): PhaseHandler => (h.phase !== Phase.COMMAND ? h : { ...h, completionHold: (c, s, tx) => h.completionHold?.(c, s, tx) ?? HOLD })));
}

export function note(g: Game, r: Pick<DispatchResult, 'events'>): void {
  for (const e of r.events as Obj[]) if (e.type === 'phase_completion_held' && e.reason === HOLD && e.phase === Phase.COMMAND) g.done = true;
}

export function game(fixture: string, seed: number): Game {
  const r = loadSave(readFileSync(fileURLToPath(new URL(`${fixture}.w40ksave`, SAVES))), { codec: nodeGzipCodec });
  assert.ok(r.ok, `fixture ${fixture} loads`);
  const state = r.state as State;
  const ctx = engineContextFor({ initialState: state }, {
    registry: heldRegistry(),
    seats: { isAi: () => false, networked: false },
    seeds: new SeedSource({ testModeSeed: seed, counter: 0 }),
    settings: { autoAllocateWounds: false }, // SettingsService.auto_allocate_wounds default (no settings file in the exporter's user://)
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  });
  return { ctx, state, done: false };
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

/** export_command_effects_goldens.gd _apply_prep: the same data-only writes, in the same order. */
export function applyPrep(g: Game, prep: Obj): void {
  const s = g.state as Obj;
  for (const [p, det] of Object.entries<string>(prep.detachments ?? {})) {
    s.factions[p].detachment = det;
    applyStateChanges(g.state, loadAllFactionStratagemsDiffs(g.ctx, g.state));
  }
  if (prep.tactical !== true) for (const p of ['1', '2']) if (s.secondary_missions?.player_state?.[p] !== undefined) s.secondary_missions.player_state[p].mode = 'fixed';
  for (const [uid, k] of Object.entries<number>(prep.kill ?? {})) {
    const models: Obj[] = s.units[uid].models ?? [];
    let n = Math.trunc(k);
    for (let i = models.length - 1; n > 0 && i >= 0; i--) {
      if (models[i].alive ?? true) {
        models[i].alive = false;
        models[i].current_wounds = 0;
        n -= 1;
      }
    }
  }
  for (const [p, cp] of Object.entries<number>(prep.cp ?? {})) s.players[p].cp = Math.trunc(cp);
  for (const [uid, f] of Object.entries<Obj>(prep.flags ?? {})) {
    const flags = s.units[uid].flags ?? {};
    Object.assign(flags, f);
    s.units[uid].flags = flags;
  }
  // RNG draws burnt before the entry (RulesEngine.make_rng() each).
  for (let i = 0; i < Math.trunc(Number(prep.rng_burn ?? 0)); i++) g.ctx.seeds.make();
  bumpStateEpoch(g.state); // direct writes, like Godot's (core/epoch.ts)
}

/** export_command_effects_goldens.gd _digest, on the engine's state (CommandPhase members -> phase_state.command). */
export function digest(g: Game): Obj {
  const s = g.state as Obj;
  const units: Obj = {};
  for (const [uid, u] of Object.entries<Obj>(s.units)) {
    units[uid] = { models: (u.models ?? []).map((m: Obj) => ({ alive: m.alive ?? true, current_wounds: m.current_wounds ?? null })), flags: u.flags ?? {} };
  }
  let window: Obj = {};
  if (hasPendingStratagemWindow(g.state)) {
    const pend = getPendingStratagemWindow(g.state) as Obj;
    window = {
      window_id: String(pend.window_id ?? ''),
      player: Number(pend.player ?? 0),
      offers: ((pend.offers ?? []) as Obj[]).map((o) => ({ stratagem_id: String(o.stratagem_id ?? ''), targets: ((o.targets ?? []) as Obj[]).map((t) => String(t.unit_id ?? '')) })),
    };
  }
  const L = (s.phase_state?.command ?? {}) as CommandLocal & Obj;
  const secondary: Obj = {};
  const ps = (s.secondary_missions?.player_state ?? {}) as Obj;
  for (const p of ['1', '2']) {
    const st = (ps[p] ?? {}) as Obj;
    secondary[p] = {
      mode: String(st.mode ?? ''),
      deck: ((st.deck ?? []) as unknown[]).map(String),
      active: ((st.active ?? []) as unknown[]).map((m) => (m !== null && typeof m === 'object' ? String((m as Obj).id ?? '') : String(m))),
      discard: ((st.discard ?? []) as unknown[]).map(String),
    };
  }
  return {
    units,
    players: { '1': { cp: Number(s.players['1'].cp) }, '2': { cp: Number(s.players['2'].cp) } },
    window,
    members: {
      _units_needing_test: [...((L._units_needing_test ?? []) as unknown[])],
      _units_tested: [...((L._units_tested ?? []) as unknown[])],
      _units_auto_passed: [...((L._units_auto_passed ?? []) as unknown[])],
      _awaiting_reroll_decision: !!L._awaiting_reroll_decision,
      _reroll_pending_unit_id: String(L._reroll_pending_unit_id ?? ''),
      _reroll_pending_roll: L._reroll_pending_roll ?? {},
      _bss_window_opened: !!L._bss_window_opened,
    },
    secondary,
    faction_ability_manager: s.faction_ability_manager ?? {},
    rng_counter: g.ctx.seeds.counter,
    phase_done: g.done,
    phase: Number(s.meta.phase),
  };
}

export function runCommandCase(c: Obj): void {
  const g = game(String(c.fixture), Number(c.test_seed));
  const s = g.state as Obj;
  s.stratagem_manager = { ...(s.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
  s.players['1'].cp = 6;
  s.players['2'].cp = 6;
  applyPrep(g, c.prep ?? {});
  assert.equal(g.ctx.seeds.counter, Number(c.rng_counter_before_command), `${c.name}: RNG counter before the COMMAND entry`);
  transition(g, Phase.COMMAND);
  for (const [p, cp] of Object.entries<number>(c.cp_after_entry ?? {})) s.players[p].cp = Math.trunc(cp);
  bumpStateEpoch(g.state);
  assert.equal(firstDiff(c.entry, digest(g)), '', `${c.name}: COMMAND entry`);
  (c.steps as Obj[]).forEach((step, i) => {
    const r = dispatch(g.ctx, g.state, structuredClone(step.action) as Action);
    note(g, r);
    const label = `${c.name} step ${i} ${String(step.action.type)}`;
    assert.equal(r.success, step.success, `${label}: success (godot error ${JSON.stringify(step.error)}, engine ${JSON.stringify(r.error ?? r.errors)})`);
    assert.equal(firstDiff(step.digest, digest(g)), '', label);
  });
  assert.equal(g.done, c.phase_done, `${c.name}: phase completed`);
}
