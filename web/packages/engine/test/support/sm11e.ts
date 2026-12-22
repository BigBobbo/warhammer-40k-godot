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
import { registerSpaceMarines } from '../../src/codex/space_marines/index.ts';
import { applyStateChanges } from '../../src/core/index.ts';
import { PhaseRegistry } from '../../src/core/registry.ts';
import { createContext } from '../../src/engine/context.ts';
import type { ContextParts, EngineContext, Logger } from '../../src/engine/context.ts';
import { nodeLoadoutContext } from '../../src/replay/godot-ui-effects.ts';
import { loadSave } from '../../src/state/serializer.ts';
import { nodeGzipCodec } from '../../src/state/node-codec.ts';
import { DATA } from './stratagem-goldens.ts';

export type Obj = { [key: string]: any };

/** Every ported codex module, Space Marines included (registerCodexModules order = Godot's per hook). */
export function smCodex(): CodexHooks {
  return registerCodexModules(new CodexHooks(), [...CODEX_MODULES, registerSpaceMarines]);
}

/** A logger that records its lines (Godot's prints are kept as logger calls). */
export function recordingLogger(): Logger & { lines: string[] } {
  const lines: string[] = [];
  const rec = (m: string): void => {
    lines.push(m);
  };
  return { lines, debug: rec, info: rec, warn: rec, error: (m: string) => lines.push(`ERROR ${m}`) };
}

/** The engine context of the SM test ports. */
/** The 40kdc army tables (data/40kdc enhancements + detachments): Godot has them loaded in every game; the Ork list-build hook reads them. */
const ARMY_TABLES = JSON.parse(readFileSync(new URL('../../src/data/generated/army-40kdc.json', import.meta.url), 'utf8'));

export function smCtx(parts: Partial<ContextParts> = {}): EngineContext {
  return createContext({ registry: new PhaseRegistry(), data: { ...DATA, loadout: nodeLoadoutContext(), armyTables: ARMY_TABLES }, codex: smCodex(), ...parts });
}

/** The Space Marines modules alone (a check that another module's id gets no answer from them). */
export function smOnlyCodex(): CodexHooks {
  return registerCodexModules(new CodexHooks(), [registerSpaceMarines]);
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
