// Shared harness for the ports of the Godot Codex: Space Marines (11e) tests
// (tests/test_sm11e_*.gd, tests/test_sw11e_army_rules.gd): the real save
// fixtures (40k/tests/saves/*.w40ksave, loaded by the TS serializer), an
// engine context with every ported codex module registered (Orks, Custodes,
// Astartes, Space Marines) plus the stratagem / ability tables and the weapon
// loadout (ctx.data.loadout), and small state helpers.

import { readFileSync } from 'node:fs';
import { CodexHooks } from '../../src/codex/hooks.ts';
import type { HookEnv } from '../../src/codex/hooks.ts';
import { CODEX_MODULES, registerCodexModules } from '../../src/codex/register.ts';
import { applyStateChanges } from '../../src/core/index.ts';
import { PhaseRegistry } from '../../src/core/registry.ts';
import { createContext } from '../../src/engine/context.ts';
import type { ContextParts, EngineContext, Logger, LogMessage } from '../../src/engine/context.ts';
import { logText } from '../../src/engine/context.ts';
import { nodeLoadoutContext } from '../../src/replay/godot-ui-effects.ts';
import { loadSave } from '../../src/state/serializer.ts';
import { nodeGzipCodec } from '../../src/state/node-codec.ts';
import { DATA } from './stratagem-goldens.ts';
import { dispatch, startPhase } from '../../src/core/pipeline.ts';
import type { DispatchResult } from '../../src/core/pipeline.ts';
import { getPendingStratagemWindow, getPendingStratagemWindowDecider, hasPendingStratagemWindow } from '../../src/engine/windows/state.ts';
import { SECONDARY_COMMAND_MISSIONS } from '../../src/phases/command/missions-port.ts';
import type { CommandMissionsPort } from '../../src/phases/command/missions-port.ts';
import { withCommandPhaseService } from '../../src/phases/command/services.ts';
import { engineRegistry } from '../../src/replay/index.ts';
import { SeedSource } from '../../src/rng/seeds.ts';
import { liveStratagemRules } from '../../src/stratagems/live-rules.ts';

export type Obj = { [key: string]: any };

/** Every ported codex module, Space Marines included (registerCodexModules order = Godot's per hook). */
export function smCodex(): CodexHooks {
  return registerCodexModules(new CodexHooks(), [...CODEX_MODULES]);
}

/** A logger that records its lines (Godot's prints are kept as logger calls). */
export function recordingLogger(): Logger & { lines: string[] } {
  const lines: string[] = [];
  // A LogMessage may be a thunk (deferred formatting, e.g. core gameLog's default line).
  const rec = (m: LogMessage): void => {
    lines.push(logText(m));
  };
  return { lines, debug: rec, info: rec, warn: rec, error: (m: LogMessage) => lines.push(`ERROR ${logText(m)}`) };
}

/** The engine context of the SM test ports. */
export function smCtx(parts: Partial<ContextParts> = {}): EngineContext {
  return createContext({ registry: new PhaseRegistry(), data: { ...DATA, loadout: nodeLoadoutContext() }, codex: smCodex(), ...parts });
}

export function env(ctx: EngineContext, state: Obj): HookEnv {
  return { ctx, state };
}

/** Load 40k/tests/saves/<name>.w40ksave (the Godot test fixture) as a fresh state. */
export function loadFixture(name: string): Obj {
  const bytes = readFileSync(new URL(`../../../../../40k/tests/saves/${name}.w40ksave`, import.meta.url));
  const r = loadSave(bytes, { codec: nodeGzipCodec });
  if (!r.ok) throw new Error(`fixture ${name}: ${JSON.stringify(r)}`);
  return r.state as Obj;
}

/** Apply diffs to the state in place (PhaseManager.apply_state_changes). */
export function applyDiffs(state: Obj, diffs: unknown): void {
  if (Array.isArray(diffs) && diffs.length > 0) applyStateChanges(state, diffs);
}

export function unitOf(state: Obj, uid: string): Obj {
  return state.units?.[uid] ?? {};
}

/** units[uid].flags, created when missing (the Godot tests' _flags helper). */
export function flagsOf(state: Obj, uid: string): Obj {
  const u = unitOf(state, uid);
  if (u.flags === undefined || u.flags === null) u.flags = {};
  return u.flags;
}

export function cp(state: Obj, p: number): number {
  return Number(state.players[String(p)].cp);
}

export function fac(state: Obj, p: number): Obj {
  return state.factions[String(p)];
}

// ---------------------------------------------------------------------------
// Real phases (PhaseManager / the phase instances of the Godot tests): the
// engine registry with the ported Command / Movement / Charge phases. The 11e
// primary-mission half of MissionManager (2.10, Y1) is not on this branch: its
// Command-entry calls are no-ops here (TEST SETUP, as command-phase.test.ts).
// ---------------------------------------------------------------------------

const PRIMARY_NOOP: Partial<CommandMissionsPort> = {
  on_turn_start_11e: () => {},
  score_primary_objectives: () => {},
  get_pending_condemn_choice_11e: () => ({}),
  get_pending_relic_setup_11e: () => ({}),
};

/** An engine context with the real phase handlers (engineRegistry) and every codex module. */
export function phaseCtx(parts: Partial<ContextParts> = {}): EngineContext {
  const ctx = createContext({
    registry: engineRegistry(),
    data: { ...DATA, loadout: nodeLoadoutContext() },
    codex: smCodex(),
    seeds: new SeedSource({ testModeSeed: 7 }),
    services: { CommandMissions: { ...SECONDARY_COMMAND_MISSIONS, ...PRIMARY_NOOP } },
    ...parts,
  });
  // engineContextFor: the stratagem layer's rules queries from the ported modules (parts.stratagemRules overrides).
  ctx.stratagemRules = { ...liveStratagemRules(ctx), ...(parts.stratagemRules ?? {}) };
  return withCommandPhaseService(ctx);
}

/** PM.transition_to_phase(phase) for the active player: a fresh phase_state, then the phase's enter. */
export function enterPhase(ctx: EngineContext, state: Obj, phase: number): DispatchResult {
  state.meta.phase = phase;
  delete state.phase_state;
  return startPhase(ctx, state);
}

/** phase.execute_action(action) (the active player unless the action names one). */
export function act(ctx: EngineContext, state: Obj, action: Obj): DispatchResult {
  return dispatch(ctx, state, { player: Number(state.meta.active_player), ...action } as never);
}

/** The Godot tests' decline loop: DECLINE_WINDOW_STRATAGEM by the pending decider until no window is pending. */
export function declineWindows(ctx: EngineContext, state: Obj, max = 8): number {
  let n = 0;
  for (; n < max && hasPendingStratagemWindow(state); n++) {
    const w = getPendingStratagemWindow(state);
    act(ctx, state, { type: 'DECLINE_WINDOW_STRATAGEM', player: getPendingStratagemWindowDecider(state), window_id: String(w.window_id ?? '') });
  }
  return n;
}
