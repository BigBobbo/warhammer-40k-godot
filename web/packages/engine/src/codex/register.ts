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
    const allowed = f !== null && (FACTION_GATE_ALLOW.get(f.keyword)?.has(name) ?? true);
    this.regs.push({ name, impl: !allowed || UNGATED.has(impl) || NEVER_GATED.has(name) || NEVER_GATED_SOURCES.has(source) ? impl : factionGated(name, f!, impl), source });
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
 * The hooks that ARE gated, per faction (every other hook of a gated module runs in every
 * game): the per-query and per-phase hooks that run often in games without the faction,
 * each one skipped at least 100 times — and each skip proven exact — in
 * codex-faction-gate-replay.test.ts (which fails if one falls below that). Some hooks are
 * shared machinery every faction goes through, or pass their input through (SMAbilitiesA
 * filter_assault_disembark returns the units it is handed: gated, a game without Space
 * Marines would lose every READIED BRAWLERS unit), and a hook the recorded corpus never
 * calls without its faction cannot be proven: the list keeps the gate to the proven ones.
 */
export const FACTION_GATE_ALLOW: ReadonlyMap<string, ReadonlySet<HookName>> = new Map([
  [
    ORKS.keyword,
    new Set([
      'cannot_be_hidden', 'detection_range_bonus', 'range_bonus_inches', 'range_bonus', 'window_offers', 'handles',
      'conditional_lone_operative', 'handles_id', 'stratagem_cp_discount', 'shokk_boosta_active', 'cp_cost_for',
      'blocks_fire_overwatch', 'defence_mods_now', 'move_modifier', 'allows_battle_shocked_target', 'eligible_targets',
      'scouts_distance', 'grants_infiltrators', 'move_keeps_action_eligibility', 'on_phase_end', 'target_invuln',
      'grants_stealth', 'smoky_gubbinz_cover', 'advance_roll_bonus', 'attacks_bonus_per_model', 'advance_roll_override',
      'free_advance_reroll_source', 'incoming_wound_penalty', 'owns_name', 'attack_ap_bonus', 'rapid_fire_grant',
      'hit_plus_one_source', 'hit_reroll_ones_source', 'target_toughness', 'anti_threshold', 'ranged_attacks_have_assault',
      'ard_as_nails_applies',
    ] as HookName[]),
  ],
  [
    ADEPTUS_ASTARTES.keyword,
    new Set([
      'model_oc', 'oc_bonus', 'oc_bonus_ungated', 'window_offers', 'detection_range_bonus', 'conditional_lone_operative',
      'group_fights_first', 'on_action_applied', 'range_bonus_inches', 'on_action_begin', 'handles_id', 'handles',
      'ignores_vertical_distance', 'merge_attack_mods', 'phase_start_entries', 'scouts_distance', 'moves_through_models',
      'stratagem_override', 'move_bonus_inches', 'sm_detachment_cp_discount', 'sm_ability_c_cp_discount',
      'sm_ability_a_cp_discount', 'snap_shooting_block_reason', 'restrict_fight_candidates', 'incoming_wound_penalty',
      'damage_minus', 'sw_ability_cp_discount', 'sw_detachment_cp_discount', 'on_unit_has_attacked',
      'move_keeps_action_eligibility', 'attack_grants', 'on_phase_enter', 'reroll_one_source', 'fight_move_gate',
      'apply_wound_bits', 'unit_fnp', 'advance_roll_six', 'snap_block_reason', 'fnp_vs_mortal', 'eligible_targets',
      'charge_reroll_source', 'machine_spirit_available', 'apply_hit_bits', 'free_advance_reroll_source', 'fervour_bonus',
      'sm_ability_c_roll_bonus', 'sm_ability_a_roll_bonus', 'grants_stealth', 'reroll_source', 'reroll_damage',
      'allocated_damage', 'fod_rule', 'incoming_minus_one_wound', 'veil_of_time_active', 'advance_roll_bonus', 'fnp_vs',
      'conditional_fnp', 'modify_ap', 'ap_worsen', 'save_roll_bonus', 'advance_allows_charge', 'is_rule_offer_id',
      'filter_hit_stack', 'weapon_gets_close_quarters', 'ignores_bs_worsening',
    ] as HookName[]),
  ],
  [
    ADEPTUS_CUSTODES.keyword,
    new Set([
      'oc_bonus', 'range_bonus_inches', 'window_offers', 'has_fights_first', 'detection_range_bonus', 'handles',
      'moves_through_all_models', 'handles_id', 'swift_ruin_applies', 'stratagem_override', 'cp_cost_for',
      'allows_battle_shocked_target', 'validate', 'move_bonus_inches', 'move_modifier', 'restrict_fight_candidates',
      'eligible_targets', 'salvus_active', 'blocks_snap_shooting_at', 'blocks_snap_shooting', 'unit_fnp',
      'magna_imperator_available', 'move_keeps_action_eligibility', 'merge_attack_mods', 'on_phase_end',
      'phase_start_entries', 'better_invuln', 'on_phase_exit', 'bonus_attacks_per_model', 'allocated_damage', 'hit_effects',
      'apply_hit_bits', 'grants', 'advance_roll_bonus', 'is_katah_offer_id', 'incoming_wound_penalty', 'wound_effects',
      'fnp_vs', 'note_ranged_hits', 'charge_reroll_source', 'modify_ap', 'fight_move_cap', 'salvus_filter_stack',
      'filter_hit_stack', 'may_select_advanced_unit_to_shoot', 'ignores_bs_worsening', 'ranged_strength_bonus',
      'on_unit_has_attacked', 'advance_allows_charge',
    ] as HookName[]),
  ],
]);

/**
 * Implementations (source tags) left ungated in the Orks / Custodes modules, found by
 * codex-faction-gate-replay.test.ts in games without the faction:
 *  - OrkAbilities11e.after_unit_shot draws from the shared seed counter in every game;
 *  - OrkArmyRules11e.war_cry_window_entries runs FactionAbilityManager detection (a
 *    state write through env.tx) for the non-active player in every game;
 *  - CustodesCodex11e.charge_roll_modifier is a `sum` hook answering the bonus it is
 *    handed (charge/phase.ts:640), not an addend: a skipped 0 would drop the bonus
 *    (found by the SM detachment tests' boards, not by the recorded corpus);
 *  - CustodesDetachments.magna_pick_index is the shared single-die re-roll picker
 *    (attack/faction.ts:610) every faction's re-roll source goes through;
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
  'CustodesCodex11e.charge_roll_modifier',
  'CustodesDetachments.enh',
  'CustodesDetachments.magna_pick_index',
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
