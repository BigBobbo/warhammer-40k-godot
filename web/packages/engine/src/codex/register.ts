// Registering the ported codex modules on a CodexHooks registry (ctx.codex).
//
// Godot calls the codex implementations of one hook in a fixed order (the call
// sites' order: HOOK_SPECS[name].impls, e.g. on_phase_transition = Orks, then
// Custodes, then the Astartes modules). Each module registers its own
// implementations; `registerCodexModules` replays those registrations hook by
// hook in Godot's order, whatever order the modules came in.

import { CodexHooks, HOOK_SPECS } from './hooks.ts';
import type { HookName } from './hooks.ts';
import { registerCustodes } from './custodes/index.ts';
import { registerCustodesStratagems } from './custodes/stratagems/index.ts';
import { registerOrks } from './orks/index.ts';
import { registerOrkStratagems } from './orks/stratagems/index.ts';
import { registerAstartes } from './astartes/index.ts';
import { registerSpaceMarines } from './space_marines/index.ts';
import { registerSpaceWolves } from './space_wolves/index.ts';
import { registerSwStratagems } from './space_wolves/codex.ts';
import { ADEPTUS_ASTARTES, UNGATED, factionGated } from './common.ts';
import type { FactionId } from './common.ts';

type Registration = { name: HookName; impl: (...a: any[]) => any; source: string };

/** Records what a module's register function registers (gated by `faction` when set: factionGated). */
class Recorder {
  readonly regs: Registration[] = [];
  faction: FactionId | null = null;
  register(name: HookName, impl: (...a: any[]) => any, source = ''): this {
    const f = this.faction;
    this.regs.push({ name, impl: f === null || UNGATED.has(impl) || NEVER_GATED.has(name) ? impl : factionGated(name, f, impl), source });
    return this;
  }
}

/**
 * Hooks left ungated in a gated module:
 *  - on_fight_phase_start: SMAbilitiesC.gd:970 calls make_rng in every game
 *    (the shared seed counter Godot's later rolls depend on);
 *  - melee_hit_unit_ids (fight/flow.ts:944) answers in every game, but only as
 *    the argument of unit_has_fought_entries, gated itself: ungated, the
 *    exactness proof runs that one on the real list.
 */
const NEVER_GATED: ReadonlySet<HookName> = new Set(['on_fight_phase_start', 'melee_hit_unit_ids'] as HookName[]);

/**
 * Modules whose every hook implementation is skipped when their faction cannot
 * be in the game (common.ts factionGated; exactness: codex-faction-gate.test.ts).
 */
export const FACTION_GATED_MODULES: ReadonlyMap<(codex: CodexHooks) => CodexHooks, FactionId> = new Map([
  [registerAstartes, ADEPTUS_ASTARTES],
  [registerSpaceMarines, ADEPTUS_ASTARTES],
  [registerSpaceWolves, ADEPTUS_ASTARTES],
  [registerSwStratagems, ADEPTUS_ASTARTES],
]);

/** The Godot script name of an impl entry ("scripts/codex/orks/OrkAbilities11e.gd:1285" -> "OrkAbilities11e"). */
function scriptOf(impl: string): string {
  const file = impl.split(':')[0];
  return file.slice(file.lastIndexOf('/') + 1).replace(/\.gd$/, '');
}

/** Position of a registration's source ("OrkAbilities11e.on_phase_transition") in Godot's call order. */
function godotOrder(name: HookName, source: string): number {
  const script = source.split('.')[0];
  const i = (HOOK_SPECS[name].impls as readonly string[]).findIndex((x) => scriptOf(x) === script);
  return i < 0 ? Number.MAX_SAFE_INTEGER : i;
}

/** The module register functions, in no particular order. */
export const CODEX_MODULES: ReadonlyArray<(codex: CodexHooks) => CodexHooks> = [registerOrks, registerOrkStratagems, registerCustodes, registerCustodesStratagems, registerAstartes, registerSpaceMarines, registerSpaceWolves, registerSwStratagems];

/** Register every ported codex module on `codex` (default: a new registry), in Godot's per-hook call order. */
export function registerCodexModules(codex: CodexHooks = new CodexHooks(), modules = CODEX_MODULES): CodexHooks {
  const rec = new Recorder();
  for (const m of modules) {
    rec.faction = FACTION_GATED_MODULES.get(m) ?? null;
    m(rec as unknown as CodexHooks);
  }
  // Group by hook name (first-seen order); within a hook, Godot's order (ties: registration order).
  const byName = new Map<HookName, Array<{ r: Registration; i: number; k: number }>>();
  for (const o of rec.regs.map((r, i) => ({ r, i, k: godotOrder(r.name, r.source) }))) {
    const list = byName.get(o.r.name) ?? [];
    list.push(o);
    byName.set(o.r.name, list);
  }
  for (const [name, list] of byName) {
    list.sort((a, b) => a.k - b.k || a.i - b.i);
    for (const o of list) codex.register(name, o.r.impl as never, o.r.source);
  }
  return codex;
}
