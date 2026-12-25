// Attack summary (session Z3b): the effective attack profile of one weapon of a
// unit against one target, AFTER every rule the attack pipeline applies — weapon
// keywords, unit / model characteristics, EffectPrimitives flags, codex hooks
// (ka'tah stances, Combat Doctrines, Waaagh!, detachment and stratagem
// modifiers), cover, half range, Heavy, Indirect, Anti-X, Lance, Melta, …
//
// It cannot drift from the pipeline because it IS the pipeline: the staged
// entry points the phases call (resolveShootHits -> resolveShootWounds,
// resolveMeleeHits -> resolveMeleeWounds) run on a DEEP COPY of the board with
// a scripted die that always shows 6 (so every stage is reached), and the
// summary reads back the hit context / wound context / save data and dice
// blocks they build. The live state is never written and no RNG stream is
// consumed. Fields that depend on the dice (hit / wound counts) are not part of
// the summary.
//
// Mathhammer (ui-kit mathhammer.ts) feeds this to the web Combat Calc; the
// oracle (test/attack-summary.test.ts) checks it against Godot's recorded dice
// blocks of every 11e attack golden, and against the dice blocks of every
// recorded game SHOOT the engine reproduces (codex armies, the action's own
// windows answered). The save rows are computed as the save roll computes them
// (Allocation.apply_save_rolls: clamped 2..7, save modifier, effect invuln).

import { cloneValue } from '../core/diff.ts';
import { get, gdIntOf, isDict, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import { str } from '../compat/format.ts';
import type { DiceRng } from '../rules/dice.ts';
import { HitModifier, WoundModifier } from '../rules/modifiers.ts';
import { getUnitFnpForAttack, getUnitHalfDamage } from '../damage/fnp.ts';
import { buildGroups } from '../damage/allocation.ts';
import { getEffectInvuln } from '../effects/query.ts';
import { createAttackEnv } from './env.ts';
import type { AttackEnv } from './env.ts';
import type { EngineContext } from '../engine/context.ts';
import type { LoadoutContext } from '../data/loadout/stamping.ts';
import { unported } from '../phases/unported.ts';
import { resolveShootHits, resolveShootWounds } from './ranged.ts';
import { resolveMeleeHits, resolveMeleeWounds } from './melee.ts';

export type RerollKind = 'none' | 'ones' | 'ones_twos' | 'fail' | 'noncrit';

export interface AttackSummary {
  ok: boolean;
  /** Why there is no summary (target / weapon not found, not eligible, no attacking model…). */
  reason?: string;
  melee: boolean;
  attacker_id: string;
  target_id: string;
  weapon_id: string;
  weapon_name: string;
  /** Attacking models (the assignment's model ids). */
  models: number;
  attacks: {
    /** The weapon's A as written (dice notation or a number). */
    notation: string;
    /** Total attacks when A is a fixed number (Rapid Fire / Blast / codex bonuses included); null for dice. */
    total: number | null;
    rapid_fire_value: number;
    models_in_half_range: number;
    blast_bonus_attacks: number;
  };
  hit: {
    torrent: boolean;
    /** Effective BS / WS (characteristic changes applied: cover worsens BS in 11e). */
    skill: number;
    /** The roll needed as the pipeline shows it ("3+", "Auto", per-attack variants). */
    threshold: string;
    modifier: number;
    plus_one: boolean;
    minus_one: boolean;
    reroll: RerollKind;
    critical_threshold: number;
    /** An unmodified roll up to this fails (1; Indirect Fire 10.07 raises it). */
    fail_band: number;
    lethal: boolean;
    sustained: { value: number; dice: boolean };
    heavy_bonus: boolean;
    indirect: boolean;
    bits: number;
    ledger: unknown[];
  };
  wound: {
    reached: boolean;
    strength: number | null;
    toughness: number | null;
    /** The S-vs-T roll needed before modifiers. */
    threshold: number;
    modifier: number;
    reroll: RerollKind;
    critical_threshold: number;
    devastating: boolean;
    twin_linked: boolean;
    anti_active: boolean;
    bits: number;
    ledger: unknown[];
  };
  save: {
    reached: boolean;
    ap: number;
    /** The target's unmodified armour save (Godot's save block "sv"). */
    base_save: number;
    damage: string;
    /** The save-roll modifier (unit flag + codex save_roll_bonus, clamped to ±1), as the allocation applies it. */
    save_modifier: number;
    /**
     * One row per allocation group of the target (Allocation.build_groups order), computed as the save roll is
     * (Allocation.apply_save_rolls): armour = Sv - AP - modifier and invuln = the better of the model's and an
     * effect's invulnerable save minus the modifier, both clamped to 2..7 (7 = no save); needed = the better.
     */
    profiles: { group: string; models: number; armour: number; invuln: number; using_invuln: boolean; needed: number }[];
    devastating: boolean;
    melta_bonus: number;
    precision: boolean;
    ignores_cover: boolean;
    /** Feel No Pain of the target (0 = none) and its half-damage rule (damage stage, src/damage/fnp.ts). */
    fnp: number;
    half_damage: boolean;
  };
  /** The dice blocks the scripted run built (hit / wound): the pipeline's own shape (for display / debugging). */
  dice: Dict[];
}

/** A die that always shows its highest face: every stage of the attack is reached. Never draws from an RNG stream. */
export function scriptedSixes(): DiceRng {
  return {
    rollD6: (count: number) => Array.from({ length: count }, () => 6),
    randiRange: (_from: number, to: number) => to,
    randi: () => 0,
    randf: () => 0.999999,
    randfRange: (_from: number, to: number) => to,
  };
}

function hitReroll(bits: number): RerollKind {
  if (bits & HitModifier.REROLL_NON_CRIT) return 'noncrit';
  if (bits & HitModifier.REROLL_FAILED) return 'fail';
  if (bits & HitModifier.REROLL_ONES) return 'ones';
  return 'none';
}

function woundReroll(bits: number): RerollKind {
  if (bits & WoundModifier.REROLL_FAILED) return 'fail';
  if (bits & WoundModifier.REROLL_ONES_TWOS) return 'ones_twos';
  if (bits & WoundModifier.REROLL_ONES) return 'ones';
  return 'none';
}

const NUM = /^[+-]?[0-9]+$/;
const clampi = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

export interface AttackSummaryOptions {
  melee?: boolean;
  /** Attacking model ids (default: every alive model of the attacker that carries the weapon is the pipeline's choice). */
  modelIds?: string[];
  /** Extra assignment fields (e.g. `shooting_type: 'indirect'`), merged into the one assignment. */
  assignment?: Dict;
  /** Extra action fields (e.g. overwatch) passed to the staged entry point. */
  action?: Dict;
}

/**
 * The effective profile of `weaponId` of `attackerId` against `targetId` on `board` (a state / board dict). Pure:
 * `board` is deep-copied; nothing is written to it.
 */
export function attackSummary(env: AttackEnv, attackerId: string, targetId: string, weaponId: string, board: Dict, opts: AttackSummaryOptions = {}): AttackSummary {
  const melee = opts.melee === true;
  const work = cloneValue(board) as Dict;
  const units = (get(work, 'units', {}) ?? {}) as Dict;
  const attacker = get(units, attackerId, {}) as Dict;
  const modelIds = opts.modelIds ?? ((get(attacker, 'models', []) ?? []) as Dict[]).map((m, i) => (melee ? String(i) : str(get(m, 'id', `m${i + 1}`)))).filter((_, i) => truthy(get(((get(attacker, 'models', []) ?? []) as Dict[])[i], 'alive', true)));
  const assignment: Dict = { ...(opts.assignment ?? {}), ...(melee
    ? { attacker: attackerId, models: modelIds, target: targetId, weapon: weaponId }
    : { model_ids: modelIds, target_unit_id: targetId, weapon_id: weaponId }) };
  const action: Dict = { ...(opts.action ?? {}), type: melee ? 'FIGHT' : 'SHOOT', actor_unit_id: attackerId, payload: { assignments: [assignment] } };
  const base: AttackSummary = {
    ok: false,
    melee,
    attacker_id: attackerId,
    target_id: targetId,
    weapon_id: weaponId,
    weapon_name: weaponId,
    models: modelIds.length,
    attacks: { notation: '', total: null, rapid_fire_value: 0, models_in_half_range: 0, blast_bonus_attacks: 0 },
    hit: { torrent: false, skill: 0, threshold: '', modifier: 0, plus_one: false, minus_one: false, reroll: 'none', critical_threshold: 6, fail_band: 1, lethal: false, sustained: { value: 0, dice: false }, heavy_bonus: false, indirect: false, bits: 0, ledger: [] },
    wound: { reached: false, strength: null, toughness: null, threshold: 0, modifier: 0, reroll: 'none', critical_threshold: 6, devastating: false, twin_linked: false, anti_active: false, bits: 0, ledger: [] },
    save: { reached: false, ap: 0, base_save: 7, damage: '', save_modifier: 0, profiles: [], devastating: false, melta_bonus: 0, precision: false, ignores_cover: false, fnp: 0, half_damage: false },
    dice: [],
  };
  const rng = scriptedSixes();
  const h = melee ? resolveMeleeHits(env, action, work, rng) : resolveShootHits(env, action, work, rng);
  const hc = (get(h, 'hit_context', {}) ?? {}) as Dict;
  const hitBlock = ((get(h, 'dice', []) ?? []) as Dict[]).find((d) => /^(to_hit|hit_roll_melee)$/.test(str(get(d, 'context', ''))));
  if (!truthy(get(h, 'success', true)) || !isDict(hc) || Object.keys(hc).length === 0) {
    return { ...base, reason: str(get(h, 'log_text', 'no attack')) || 'no attack', dice: (get(h, 'dice', []) ?? []) as Dict[] };
  }
  const profile = (get(hc, 'weapon_profile', {}) ?? {}) as Dict;
  const notation = str(get(profile, 'attacks_raw', str(get(profile, 'attacks', ''))));
  const hb = gdIntOf(get(hc, 'hit_modifiers', 0));
  const sd = (get(hc, 'sustained_data', {}) ?? {}) as Dict;
  const out: AttackSummary = {
    ...base,
    ok: true,
    weapon_name: str(get(profile, 'name', weaponId)),
    attacks: {
      notation,
      total: NUM.test(notation.trim()) ? gdIntOf(get(hc, 'total_attacks', 0)) : null,
      rapid_fire_value: gdIntOf(get(hc, 'rapid_fire_value', 0)),
      models_in_half_range: gdIntOf(get(hc, 'models_in_half_range', 0)),
      blast_bonus_attacks: gdIntOf(get(hitBlock ?? {}, 'blast_bonus_attacks', 0)),
    },
    hit: {
      torrent: truthy(get(hc, 'is_torrent', false)),
      skill: gdIntOf(get(hc, 'bs', 0)),
      threshold: str(get(hitBlock ?? {}, 'threshold', get(hc, 'hit_threshold_display', ''))),
      modifier: (hb & HitModifier.PLUS_ONE ? 1 : 0) - (hb & HitModifier.MINUS_ONE ? 1 : 0),
      plus_one: (hb & HitModifier.PLUS_ONE) !== 0,
      minus_one: (hb & HitModifier.MINUS_ONE) !== 0,
      reroll: hitReroll(hb),
      critical_threshold: gdIntOf(get(hc, 'critical_hit_threshold', 6)),
      fail_band: gdIntOf(get(hc, 'hit_fail_band', 1)),
      lethal: truthy(get(hc, 'weapon_has_lethal_hits', false)),
      sustained: { value: gdIntOf(get(sd, 'value', get(hitBlock ?? {}, 'sustained_hits_value', 0))), dice: truthy(get(sd, 'is_dice', get(hitBlock ?? {}, 'sustained_hits_is_dice', false))) },
      heavy_bonus: truthy(get(hc, 'heavy_bonus_applied', false)),
      indirect: truthy(get(hc, 'indirect_fire_applied', false)),
      bits: hb,
      ledger: (get(hc, 'modifier_ledger', []) ?? []) as unknown[],
    },
    dice: [...((get(h, 'dice', []) ?? []) as Dict[])],
  };
  if (truthy(get(h, 'no_hits', false)) || truthy(get(h, 'early_exit', false))) return out;
  const w = melee ? resolveMeleeWounds(env, hc, work, rng) : resolveShootWounds(env, hc, work, rng);
  const wc = (get(w, 'wound_context', {}) ?? {}) as Dict;
  const wBlock = ((get(w, 'dice', []) ?? []) as Dict[]).find((d) => /^(to_wound|wound_roll_melee)$/.test(str(get(d, 'context', ''))));
  out.dice.push(...((get(w, 'dice', []) ?? []) as Dict[]));
  const wb = gdIntOf(get(wc, 'wound_modifiers', get(wBlock ?? {}, 'wound_modifiers_applied', 0)));
  out.wound = {
    reached: wBlock !== undefined,
    strength: melee ? gdIntOf(get(hc, 'strength', 0)) : gdIntOf(get(profile, 'strength', 0)),
    toughness: melee ? gdIntOf(get(hc, 'toughness', 0)) : null,
    threshold: gdIntOf(get(wc, 'wound_threshold', get(w, 'wound_threshold', 0))),
    modifier: gdIntOf(get(wBlock ?? {}, 'wound_modifier_net', (wb & WoundModifier.PLUS_ONE ? 1 : 0) - (wb & WoundModifier.MINUS_ONE ? 1 : 0))),
    reroll: woundReroll(wb),
    critical_threshold: gdIntOf(get(wc, 'critical_wound_threshold', get(wBlock ?? {}, 'critical_wound_threshold', 6))),
    devastating: truthy(get(wc, 'weapon_has_devastating_wounds', get(wBlock ?? {}, 'devastating_wounds_weapon', false))),
    twin_linked: truthy(get(wBlock ?? {}, 'twin_linked_weapon', false)),
    anti_active: truthy(get(wBlock ?? {}, 'anti_keyword_active', false)),
    bits: wb,
    ledger: (get(wc, 'modifier_ledger', get(wBlock ?? {}, 'modifier_ledger', [])) ?? []) as unknown[],
  };
  const save = (((get(w, 'save_data_list', []) ?? []) as Dict[])[0] ?? {}) as Dict;
  const target = get(units, targetId, {}) as Dict;
  if (Object.keys(save).length > 0) {
    const ap = gdIntOf(get(save, 'ap', 0));
    // allocation-11e.ts resolveAllocation11e / allocation.ts applySaveRolls
    const saveModifier = clampi(gdIntOf(get((get(target, 'flags', {}) ?? {}) as Dict, 'save_modifier', 0)) + gdIntOf(env.ctx.codex.sum('save_roll_bonus', env, target)), -1, 1);
    const effectInvuln = gdIntOf(getEffectInvuln(target, env));
    const profiles = buildGroups(target).map((g) => {
      let insv = g.insv;
      if (effectInvuln > 0 && (insv === 0 || effectInvuln < insv)) insv = effectInvuln;
      const armour = clampi(g.sv - ap - saveModifier, 2, 7);
      const invuln = insv > 0 ? clampi(insv - saveModifier, 2, 7) : 0;
      const usingInvuln = invuln > 0 && invuln < armour;
      return { group: g.id, models: g.model_indices.length, armour, invuln, using_invuln: usingInvuln, needed: usingInvuln ? invuln : armour };
    });
    out.save = {
      reached: true,
      ap,
      base_save: gdIntOf(get(save, 'base_save', 7)),
      damage: str(get(save, 'damage_raw', get(save, 'damage', ''))),
      save_modifier: saveModifier,
      profiles,
      devastating: truthy(get(save, 'has_devastating_wounds', false)),
      melta_bonus: gdIntOf(get(save, 'melta_bonus', 0)),
      precision: truthy(get(save, 'has_precision', false)),
      ignores_cover: truthy(get(save, 'ignores_cover', false)),
      fnp: gdIntOf(getUnitFnpForAttack(target, truthy(get(save, 'is_psychic', false)), env)),
      half_damage: truthy(getUnitHalfDamage(target)),
    };
  }
  return out;
}

/**
 * attackSummary on a game state with the engine context the game runs in (its codex hooks, effects and the loadout
 * resolver at ctx.data.loadout): what a UI calls for "this weapon against that unit, now".
 */
export function attackSummaryFor(ctx: EngineContext, state: Dict, attackerId: string, targetId: string, weaponId: string, opts: AttackSummaryOptions = {}): AttackSummary {
  const loadout = (ctx.data as Dict).loadout as LoadoutContext | undefined;
  if (loadout === undefined || loadout === null) unported('attack summary (context)', 'RulesEngine loadout resolver', 'set ctx.data.loadout to a LoadoutContext (replay: nodeLoadoutContext())');
  // A read-only query: the codex hooks the env runs (e.g. sm11e_abc_aquilon, cus11e_prime_target flag writes) write
  // into the env's state in place, so the env works on a copy and the caller's board is never touched.
  const scratch = cloneValue(state) as Dict;
  return attackSummary(createAttackEnv(ctx, scratch, loadout), attackerId, targetId, weaponId, scratch, opts);
}
