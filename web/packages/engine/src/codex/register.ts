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
import { ADEPTUS_ASTARTES, ADEPTUS_CUSTODES, ORKS, UNGATED, factionGated } from './common.ts';
import type { FactionId } from './common.ts';

type Registration = { name: HookName; impl: (...a: any[]) => any; source: string };

/** Records what a module's register function registers (gated by `faction` when set: factionGated). */
class Recorder {
  readonly regs: Registration[] = [];
  faction: FactionId | null = null;
  register(name: HookName, impl: (...a: any[]) => any, source = ''): this {
    const f = this.faction;
    this.regs.push({ name, impl: f === null || UNGATED.has(impl) || NEVER_GATED.has(name) || NEVER_GATED_SOURCES.has(source) ? impl : factionGated(name, f, impl), source });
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
 * Implementations (source tags) left ungated in the Orks / Custodes modules, found by
 * codex-faction-gate-replay.test.ts in games without the faction:
 *  - OrkAbilities11e.after_unit_shot draws from the shared seed counter in every game;
 *  - OrkArmyRules11e.war_cry_window_entries runs FactionAbilityManager detection (a
 *    state write through env.tx) for the non-active player in every game;
 *  - the others answer a value the call site reads (a result dict, a reroll record, a
 *    points total, an empty source string) where a skipped call would answer nothing.
 */
const NEVER_GATED_SOURCES: ReadonlySet<string> = new Set([
  'OrkAbilities11e.after_unit_shot',
  'OrkArmyRules11e.war_cry_window_entries',
  'OrkAbilities11e.attack_mods',
  'OrkDetachments11e.strength_bonus',
  'OrkDetachments11e.ug_on_targets_confirmed',
  'OrkDetachments11e.reserves_points_value',
  'OrkDetachments11e.melee_sustained_hits',
  'CustodesAbilities.advance_reroll_source',
  'CustodesAbilities.defence_mods_now',
  'CustodesCodex11e.auto_single_reroll_hit',
  'CustodesCodex11e.auto_single_reroll_wound',
  'CustodesCodex11e.auto_single_reroll_damage',
  'CustodesDetachments.enh',
  'CustodesDetachments.melee_weapon_grants',
  'CustodesEnhancements.resolve_superior_creation',
  'CustodesKatah.melee_hit_effects',
]);

/**
 * Modules whose every hook implementation is skipped when their faction cannot
 * be in the game (common.ts factionGated; exactness: codex-faction-gate.test.ts).
 */
export const FACTION_GATED_MODULES: ReadonlyMap<(codex: CodexHooks) => CodexHooks, FactionId> = new Map([
  [registerOrks, ORKS],
  [registerOrkStratagems, ORKS],
  [registerCustodes, ADEPTUS_CUSTODES],
  [registerCustodesStratagems, ADEPTUS_CUSTODES],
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
