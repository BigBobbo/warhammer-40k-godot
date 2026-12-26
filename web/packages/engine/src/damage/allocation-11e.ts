// 11e save / damage resolution through allocation groups (checklist 2.4,
// rules/allocation-11e). Ports of RulesEngine.gd:
//   3625  lethal_hits_auto_wound_11e
//   3649  _apply_saves_via_allocation_11e   (the save batch, per-attack damage, FNP, 24.10 devastating wounds)
//   3990  _precision_group_11e / _character_group_visible_to_attackers (visibility injected)
//   4029  precision_eligible_groups_11e
//   4109  resolve_allocation_batch_11e      (the defender's batch: AllocationGroupOverlay / ALLOCATE_SAVES)
//   4205  normalize_allocation_11e_dice
//   4374  _build_attached_allocation_unit_11e
// The pieces of :3864-3977 (explosives / crushing impact / Krunchin' Descent)
// that are core stratagems live in mortal-wounds.ts.
//
// RNG: every die comes from the `rng` passed in, in Godot's draw order (save
// batch first; then per inflicting attack in roll order: variable damage, the
// codex damage re-rolls, FNP; then per devastating crit: damage, FNP).
// Godot falls back to an unseeded make_rng() when rng is null; here it is required.

import { diceFixes, godotDefect } from '../engine/defects.ts';
import * as V from '../effects/vocabulary.ts';
import { arrOf, dictOf, gdIntOf, get, isDict, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import { cloneValue } from '../core/diff.ts';
import type { Change } from '../core/diff.ts';
import type { HookEnv } from '../codex/hooks.ts';
import type { DiceRng, VariableRoll } from '../rules/dice.ts';
import { rollVariableCharacteristic } from '../rules/dice.ts';
import { attachedUnitTargetId } from '../rules/attached.ts';
import { getModelDisplayLabel } from '../rules/model-stats.ts';
import { getEffectInvuln, getEffectMinusDamage } from '../effects/query.ts';
import { unitHasKeyword, hasDevastatingWounds } from '../weapons/keywords.ts';
import type { WeaponTables } from '../weapons/catalog.ts';
import { gdFormat, str } from '../compat/format.ts';
import { applyDevastatingWounds11e, applySaveRolls, buildGroups, defaultOrder, validateOrder } from './allocation.ts';
import type { AllocGroup } from './allocation.ts';
import { applyHalfDamage, betterFnp, conditionalFnp, getModelFnpVs, getUnitFnpVs, getUnitHalfDamage, rollFeelNoPain } from './fnp.ts';
import { materializeAllocation11e } from './damage.ts';
import { checkLineOfSight, createTargetingMemo, hiddenModelVisibleTo } from '../rules/visibility.ts';
import type { VisibilityDeps } from '../rules/visibility.ts';
import { modelPosPx } from '../rules/targeting-geometry.ts';
import { isZero } from '../compat/f32.ts';
import { godotDefect } from '../engine/defects.ts';
import { takeAttackSpends } from '../attack/spend-queue.ts';

/** The dice-log source Godot writes for each allocated_damage implementation (RulesEngine.gd:3742, :3746). */
const ALLOCATED_DAMAGE_LABEL: { readonly [script: string]: string } = { CustodesAbilities: 'Praesidium Shield', SMAbilitiesB: 'Refuse to Yield' };

/** `result` as the attack resolvers carry it: Godot appends dice blocks and diffs in place. */
export interface AttackResult {
  diffs: Change[];
  dice: Dict[];
  [key: string]: unknown;
}

export interface Alloc11eOpts {
  /** The defender's group order (ISS-045); invalid -> default order. */
  order?: readonly string[];
  /** [PRECISION] (24.28): the attacker's CHARACTER group made current. */
  precision_group?: string;
  /** The attacking unit (Bigger Shells, codex damage re-rolls, Dat's Weird). */
  actor_unit?: Dict;
  is_melee?: boolean;
  plus_damage?: number;
  melta_value?: number;
  melta_wounds?: number;
  half_damage?: boolean;
  fnp_value?: number;
  is_psychic?: boolean;
  /** Replay an already-rolled batch (after a save Command Re-roll); used only when its size matches. */
  forced_save_rolls?: readonly number[];
  /** The defender's casualty order (model indices). */
  preferred_targets?: readonly unknown[];
}

export interface Alloc11eOut {
  casualties: number;
  damage_applied: number;
  damage_roll_log: VariableRoll[];
  models_destroyed?: number[];
}

const log = (env: HookEnv, line: string): void => env.ctx.logger.debug(line);
const clampi = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const isEmpty = (d: Dict): boolean => Object.keys(d).length === 0;

/** RulesEngine.get_bigger_shells_damage_bonus (Dread Mob, pushed): +1 D vs MONSTER/VEHICLE while the flag is set. */
export function biggerShellsDamageBonus(actorUnit: Dict, targetUnit: Dict): number {
  if (!truthy(get(dictOf(get(actorUnit, 'flags', {})), 'effect_bigger_shells_push', false))) return 0;
  if (unitHasKeyword(targetUnit, 'MONSTER') || unitHasKeyword(targetUnit, 'VEHICLE')) return 1;
  return 0;
}

/**
 * The codex damage re-rolls of one variable-damage roll (:3722-3723, :3819-3820):
 * CustodesCodex11e.auto_single_reroll_damage (PRIME TARGET), then
 * SMAbilitiesC.reroll_damage (Total Obliteration). Hooks of kind 'first' whose
 * neutral is "the roll unchanged".
 */
function codexDamageRerolls(env: HookEnv, dmg: VariableRoll, damageRaw: string, actor: Dict, rng: DiceRng, isMelee: boolean): VariableRoll {
  let r = (env.ctx.codex.first('auto_single_reroll_damage', env, dmg as unknown as Dict, damageRaw, actor, rng) as VariableRoll | undefined) ?? dmg;
  r = (env.ctx.codex.first('reroll_damage', env, r as unknown as Dict, damageRaw, actor, rng, isMelee) as VariableRoll | undefined) ?? r;
  return r;
}

/**
 * RulesEngine._apply_saves_via_allocation_11e: rolls the save batch (or uses
 * forced rolls), applies it through Allocation.apply_save_rolls with a
 * per-attack damage provider (variable D, melta, Bigger Shells, +D, half
 * damage, -D, codex per-model -D, FNP), then [DEVASTATING WOUNDS] per crit.
 * Appends dice blocks and diffs to `result` and writes the damage into
 * `targetUnit` (a working copy) as Godot does.
 */
export function applySavesViaAllocation11e(env: HookEnv, result: AttackResult, targetUnit: Dict, targetUnitId: string, woundsToSave: number, devWoundCrits: number, ap: number, damageRaw: string, rng: DiceRng, opts: Alloc11eOpts): Alloc11eOut {
  const out: Alloc11eOut = { casualties: 0, damage_applied: 0, damage_roll_log: [] };
  const groups = buildGroups(targetUnit);
  if (groups.length === 0 || (woundsToSave <= 0 && devWoundCrits <= 0)) return out;
  let order: string[] = defaultOrder(groups);
  const chosenOrder = opts.order ?? [];
  if (chosenOrder.length > 0) {
    const check = validateOrder(groups, chosenOrder);
    if (check.valid) order = [...chosenOrder];
    else log(env, gdFormat('RulesEngine: [11e ALLOCATION] rejected invalid allocation order %s (%s) — using default', [str(chosenOrder), str(check.errors)]));
  }
  const precisionGid = str(opts.precision_group ?? '');
  if (precisionGid !== '') {
    for (const g of groups) {
      if (str(g.id) === precisionGid && g.character) {
        const at = order.indexOf(precisionGid);
        if (at >= 0) order.splice(at, 1);
        order.unshift(precisionGid);
        log(env, gdFormat('RulesEngine: [24.28] PRECISION — CHARACTER group %s is the current allocation group', [precisionGid]));
        break;
      }
    }
  }
  const models = arrOf(get(targetUnit, 'models', [])) as Dict[];
  const baseSave = get<any>(dictOf(get(dictOf(get(targetUnit, 'meta', {})), 'stats', {})), 'save', 7);
  const saveModifier = clampi(gdIntOf(get(dictOf(get(targetUnit, 'flags', {})), 'save_modifier', 0)) + gdIntOf(env.ctx.codex.sum('save_roll_bonus', env, targetUnit)), -1, 1);
  let effectInvuln = getEffectInvuln(targetUnit, env);
  const meltaValue = gdIntOf(opts.melta_value ?? 0);
  let meltaBox = gdIntOf(opts.melta_wounds ?? 0);
  const hasHalfDamage = truthy(opts.half_damage ?? false);
  const unitFnpValue = gdIntOf(opts.fnp_value ?? 0);
  const isPsychic = truthy(opts.is_psychic ?? false);
  const isMelee = truthy(opts.is_melee ?? false);
  const dwFnpValue = betterFnp(unitFnpValue, conditionalFnp(targetUnit, isPsychic, true, env));
  const actorUnit = opts.actor_unit ?? {};
  // GODOT DEFECT B-8 (fixed behind the switch): the 11e path reads the attacker's effect_plus_damage and the
  // target's effect_reroll_saves (05.03 / 05.04: the stratagem effects that modify the save roll and the damage).
  const b8Fixed = !godotDefect(env.ctx, 'B-8');
  const plusDamage = gdIntOf(opts.plus_damage ?? 0) + (b8Fixed ? Math.max(0, gdIntOf(get(dictOf(get(actorUnit, 'flags', {})), V.FLAG_PLUS_DAMAGE, 0))) : 0);
  const rerollSavesScope = b8Fixed ? get<unknown>(dictOf(get(targetUnit, 'flags', {})), V.FLAG_REROLL_SAVES, '') : '';
  const rerollSaves = truthy(rerollSavesScope) ? { scope: str(rerollSavesScope), roll: (): number => rng.rollD6(1)[0] } : null;
  // Codex: Orks (11e) Unpredictable Genius — Dat's Weird (WP-O34); Custodes Flare Shields / Eagle's Eye (WP-C46).
  effectInvuln = gdIntOf(env.ctx.codex.fold('target_invuln', env, actorUnit, targetUnit, effectInvuln));
  effectInvuln = gdIntOf(env.ctx.codex.fold('better_invuln', env, effectInvuln, targetUnit, isMelee));
  const damageRollLog = out.damage_roll_log;
  const forced = opts.forced_save_rolls ?? [];
  const preferred = opts.preferred_targets ?? [];
  out.models_destroyed = [];

  log(env, gdFormat('RulesEngine: [11e ALLOCATION] %d save(s) + %d devastating crit(s) vs %d group(s), order=%s', [woundsToSave, devWoundCrits, groups.length, str(order)]));

  /** Melta, Bigger Shells, +D, half damage, -D (min 1): the shared per-attack modifiers. */
  const modified = (dmgIn: number): { dmg: number; minus: number } => {
    let dmg = dmgIn;
    if (meltaValue > 0 && meltaBox > 0) {
      dmg += meltaValue;
      meltaBox -= 1;
    }
    dmg += biggerShellsDamageBonus(actorUnit, targetUnit);
    dmg += plusDamage;
    if (hasHalfDamage) dmg = applyHalfDamage(dmg);
    const minus = getEffectMinusDamage(targetUnit, env);
    if (minus > 0) dmg = Math.max(1, dmg - minus);
    return { dmg, minus };
  };

  if (woundsToSave > 0) {
    let saveRolls: number[];
    if (forced.length === woundsToSave) {
      saveRolls = [...forced];
      log(env, gdFormat('RulesEngine: [11e ALLOCATION] using %d forced save roll(s): %s', [saveRolls.length, str(saveRolls)]));
    } else {
      if (forced.length > 0) env.ctx.logger.warn(gdFormat('RulesEngine: forced_save_rolls size %d != wounds_to_save %d — rolling fresh', [forced.length, woundsToSave]));
      saveRolls = rng.rollD6(woundsToSave);
    }
    const damageProvider = (_roll: number, modelIndex: number): number => {
      let dmgResult = rollVariableCharacteristic(damageRaw, rng, diceFixes(env.ctx));
      dmgResult = codexDamageRerolls(env, dmgResult, damageRaw, actorUnit, rng, isMelee);
      if (dmgResult.rolled) damageRollLog.push(dmgResult);
      const m = modified(dmgResult.value);
      let dmg = m.dmg;
      if (modelIndex >= 0 && modelIndex < models.length) {
        // WP-C7 Praesidium Shield (Custodes), WP-M4b Refuse to Yield (SM): per-model -1 D.
        // RulesEngine.gd:3740-3747: CustodesAbilities then SMAbilitiesB, each on the damage the previous returned (hook kind `pipe`).
        const piped = env.ctx.codex.pipe('allocated_damage', env, dmg, targetUnit, models[modelIndex], m.minus);
        for (const { source, result: res } of piped.results) {
          if (!isDict(res) || str(get(res, 'note', '')) === '') continue;
          dmg = gdIntOf(res.damage);
          result.dice.push({ context: 'damage_modifier', source: ALLOCATED_DAMAGE_LABEL[source.split('.')[0]] ?? str(get(res, 'source', 'allocated_damage')), message: str(res.note) });
        }
      }
      let fnp = unitFnpValue;
      if (modelIndex >= 0 && modelIndex < models.length) fnp = getModelFnpVs(targetUnit, models[modelIndex], isPsychic, false, env);
      if (fnp > 0 && dmg > 0) {
        const fr = rollFeelNoPain(dmg, fnp, rng, (l) => log(env, l));
        result.dice.push({ context: 'feel_no_pain', source: 'failed_save', rolls: fr.rolls, fnp_value: fnp, wounds_prevented: fr.wounds_prevented, wounds_remaining: fr.wounds_remaining, total_wounds: dmg });
        dmg = fr.wounds_remaining;
      }
      return dmg;
    };
    const alloc = applySaveRolls(targetUnit, groups, order, saveRolls, ap, 1, { save_modifier: saveModifier, effect_invuln: effectInvuln, damage_provider: damageProvider, preferred_targets: preferred, reroll_saves: rerollSaves });
    let fails = 0;
    for (const ev of alloc.events) if (get<unknown>(ev, 'result', '') !== 'saved') fails++;
    let neededDisplay = 0;
    let usingInvuln = false;
    for (const ev of alloc.events) {
      if (Object.hasOwn(ev, 'needed')) {
        neededDisplay = gdIntOf(get(ev, 'needed', 0));
        usingInvuln = truthy(get(ev, 'using_invuln', false));
        break;
      }
    }
    result.dice.push({
      context: 'save',
      sv: gdFormat('%d+', [gdIntOf(baseSave)]),
      ap,
      cover: 'n/a (11e: cover worsens BS, not saves)',
      save_modifier: saveModifier,
      rolls_raw: saveRolls,
      fails,
      failed: fails,
      successes: saveRolls.length - fails,
      threshold: neededDisplay > 0 ? gdFormat('%d+', [neededDisplay]) : '',
      using_invuln: usingInvuln,
      allocation_11e: { order, events: alloc.events },
    });
    materializeAllocation11e(result, targetUnit, targetUnitId, alloc.remaining, alloc.models_destroyed, (l) => log(env, l));
    out.casualties += alloc.models_destroyed.length;
    out.damage_applied += alloc.damage_total;
    out.models_destroyed.push(...alloc.models_destroyed);
  }

  if (devWoundCrits > 0) {
    const dwEvents: Dict[] = [];
    for (let c = 0; c < devWoundCrits; c++) {
      let dmgResult = rollVariableCharacteristic(damageRaw, rng, diceFixes(env.ctx));
      dmgResult = codexDamageRerolls(env, dmgResult, damageRaw, actorUnit, rng, isMelee);
      if (dmgResult.rolled) damageRollLog.push(dmgResult);
      let dmg = modified(dmgResult.value).dmg;
      if (dwFnpValue > 0 && dmg > 0) {
        const fr = rollFeelNoPain(dmg, dwFnpValue, rng, (l) => log(env, l));
        result.dice.push({ context: 'feel_no_pain', source: 'devastating_wounds', rolls: fr.rolls, fnp_value: dwFnpValue, wounds_prevented: fr.wounds_prevented, wounds_remaining: fr.wounds_remaining, total_wounds: dmg });
        dmg = fr.wounds_remaining;
      }
      if (dmg <= 0) continue;
      const dw = applyDevastatingWounds11e(targetUnit, 1, dmg, preferred);
      dwEvents.push(...dw.events);
      materializeAllocation11e(result, targetUnit, targetUnitId, dw.remaining, dw.models_destroyed, (l) => log(env, l));
      out.casualties += dw.models_destroyed.length;
      out.damage_applied += dw.applied;
      out.models_destroyed.push(...dw.models_destroyed);
    }
    result.dice.push({ context: 'devastating_wounds_11e', crits: devWoundCrits, events: dwEvents });
    log(env, gdFormat('RulesEngine: [11e ALLOCATION] devastating wounds — %d crit(s) applied as per-crit mortal wounds', [devWoundCrits]));
  }
  return out;
}

/**
 * 24.28: is at least one alive model of the CHARACTER group visible to at
 * least one alive attacking model (13.09 hidden gate + LoS)? Godot's
 * _character_group_visible_to_attackers reads TerrainManager and the LoS
 * engine; the caller injects it (targeting/LoS: item 2.2 / session O).
 */
export type CharacterGroupVisible = (group: AllocGroup, targetUnit: Dict, actorUnit: Dict, board: Dict) => boolean;

/**
 * RulesEngine._character_group_visible_to_attackers (RulesEngine.gd:4004) on
 * session O's visibility port: alive attacker models with a position (a model
 * at (0, 0) reads as no position), alive group models with a position, the
 * 13.09 hidden gate (TerrainManager is always present in the live game), then
 * the base-aware LoS.
 */
export function characterGroupVisibleToAttackers(deps: VisibilityDeps): CharacterGroupVisible {
  return (group, targetUnit, actorUnit, board) => {
    const tModels = arrOf(get(targetUnit, 'models', [])) as Dict[];
    for (const am of arrOf(get(actorUnit, 'models', [])) as Dict[]) {
      if (!truthy(get(am, 'alive', true))) continue;
      if (isZero(modelPosPx(am))) continue;
      for (const raw of arrOf(get(group, 'model_indices', []))) {
        const mi = gdIntOf(raw);
        if (mi < 0 || mi >= tModels.length) continue;
        const tm = tModels[mi];
        if (!truthy(get(tm, 'alive', true))) continue;
        if (isZero(modelPosPx(tm))) continue;
        if (!hiddenModelVisibleTo(tm, targetUnit, am, board, deps)) continue;
        if (checkLineOfSight(am, tm, board, deps)) return true;
      }
    }
    return false;
  };
}

/** The default visibility check (null): O's real visibility, codex hooks from env, a fresh LoS memo. */
export function defaultCharacterGroupVisible(env: HookEnv): CharacterGroupVisible {
  return characterGroupVisibleToAttackers({ memo: createTargetingMemo(), env });
}

/**
 * RulesEngine._precision_group_11e: the CHARACTER group a [PRECISION] attack
 * makes current — the attacker's pick when eligible, else the first eligible
 * one; "" for none. An empty actor skips the visibility gate (legacy callers).
 */
export function precisionGroup11e(env: HookEnv, weaponHasPrecision: boolean, targetUnit: Dict, actorUnit: Dict, board: Dict, chosenGid: string, visible: CharacterGroupVisible | null = null): string {
  if (!weaponHasPrecision) return '';
  const eligible: string[] = [];
  for (const g of buildGroups(targetUnit)) {
    if (!g.character) continue;
    if (isEmpty(actorUnit)) {
      eligible.push(str(g.id));
      continue;
    }
    visible ??= defaultCharacterGroupVisible(env);
    if (visible(g, targetUnit, actorUnit, board)) eligible.push(str(g.id));
  }
  if (eligible.length === 0) {
    if (!isEmpty(actorUnit)) log(env, 'RulesEngine: [24.28] PRECISION — no CHARACTER group is visible to the attackers; no promotion');
    return '';
  }
  if (chosenGid !== '') {
    if (eligible.includes(chosenGid)) return chosenGid;
    log(env, gdFormat('RulesEngine: [24.28] requested PRECISION group %s is not an eligible visible CHARACTER group — auto-picking %s', [chosenGid, eligible[0]]));
  }
  return eligible[0];
}

export interface AttachedAllocUnit {
  unit: Dict;
  sources: { unit_id: string; model_index: number }[];
}

/**
 * RulesEngine._build_attached_allocation_unit_11e: the bodyguard and its
 * attached characters folded into one virtual unit (characters flagged
 * is_character, with their unit's W/Sv/InSv); `sources[i]` maps virtual
 * model i back to {unit_id, model_index}. A character passed in is resolved
 * to its bodyguard first (19.02). Deep copies: never mutates the board.
 */
export function buildAttachedAllocationUnit11e(env: HookEnv, targetUnitId: string, board: Dict): AttachedAllocUnit {
  const units = dictOf(get(board, 'units', {}));
  targetUnitId = attachedUnitTargetId(targetUnitId, board);
  const baseUnit = dictOf(get(units, targetUnitId, {}));
  const combined = cloneValue(baseUnit) as Dict;
  const sources: AttachedAllocUnit['sources'] = [];
  const baseModels = arrOf(get(baseUnit, 'models', []));
  for (let i = 0; i < baseModels.length; i++) sources.push({ unit_id: targetUnitId, model_index: i });
  for (const charId of arrOf(get(dictOf(get(baseUnit, 'attachment_data', {})), 'attached_characters', []))) {
    const charUnit = dictOf(get(units, str(charId), {}));
    if (isEmpty(charUnit)) continue;
    const charStats = dictOf(get(dictOf(get(charUnit, 'meta', {})), 'stats', {}));
    const charModels = arrOf(get(charUnit, 'models', []));
    for (let ci = 0; ci < charModels.length; ci++) {
      const cm = cloneValue(charModels[ci]) as Dict;
      cm.is_character = true;
      if (!Object.hasOwn(cm, 'wounds') && Object.hasOwn(charStats, 'wounds')) cm.wounds = charStats.wounds;
      if (!Object.hasOwn(cm, 'save') && Object.hasOwn(charStats, 'save')) cm.save = charStats.save;
      if (!Object.hasOwn(cm, 'invuln') && Object.hasOwn(charStats, 'invuln')) cm.invuln = charStats.invuln;
      // WP-C7: Praesidium Shield bearer tag, Moment Shackle 3+ InSv (mutates cm in place).
      env.ctx.codex.each('decorate_alloc_model', env, cm, charUnit);
      (combined.models as Dict[]).push(cm);
      sources.push({ unit_id: str(charId), model_index: ci });
    }
  }
  return { unit: combined, sources };
}

/** The pause payload the defender answers (prepare_save_resolution / prepare_melee_save_resolution output). */
export type SaveData = Dict;

export interface BatchOpts {
  forced_save_rolls?: readonly number[];
  preferred_targets?: readonly unknown[];
}

export interface BatchResult {
  is_allocation_11e: true;
  target_unit_id: string;
  diffs: Change[];
  dice: Dict[];
  casualties: number;
  damage_applied: number;
  saves_passed: number;
  saves_failed: number;
  save_rolls: number[];
  order_used: string[];
  groups: AllocGroup[];
  sources: AttachedAllocUnit['sources'];
  models_destroyed: number[];
}

/**
 * RulesEngine.resolve_allocation_batch_11e: the defender's batch on a scratch
 * copy of the (attached-folded) target, diffs remapped to the source units.
 * Non-mutating on `board`.
 */
export function resolveAllocationBatch11e(env: HookEnv, saveData: SaveData, order: readonly string[], board: Dict, rng: DiceRng, opts: BatchOpts = {}, visible: CharacterGroupVisible | null = null): BatchResult {
  const targetUnitId = str(get(saveData, 'target_unit_id', ''));
  const units = dictOf(get(board, 'units', {}));
  const liveUnit = dictOf(get(units, targetUnitId, {}));
  const out: BatchResult = {
    is_allocation_11e: true, target_unit_id: targetUnitId,
    diffs: [], dice: [], casualties: 0, damage_applied: 0,
    saves_passed: 0, saves_failed: 0, save_rolls: [],
    order_used: [], groups: [], sources: [], models_destroyed: [],
  };
  if (isEmpty(liveUnit)) return out;
  const virtual = buildAttachedAllocationUnit11e(env, targetUnitId, board);
  const scratch = virtual.unit;
  const sources = virtual.sources;
  const groups = buildGroups(scratch);
  out.groups = groups;
  out.sources = sources;

  const woundsToSave = gdIntOf(get(saveData, 'wounds_to_save', 0));
  const devCrits = truthy(get(saveData, 'has_devastating_wounds', false)) ? gdIntOf(get(saveData, 'devastating_wounds', 0)) : 0;
  const ap = gdIntOf(get(saveData, 'ap', 0));
  const damageRaw = str(get(saveData, 'damage_raw', str(get(saveData, 'damage', 1))));
  const isPsychic = truthy(get(saveData, 'is_psychic', false));
  const fnpValue = getUnitFnpVs(liveUnit, isPsychic, false, env);

  // GODOT DEFECT D-DMG-2 (copied; fix plan .llm/defect-fix-plan.md): the melta budget is proportional over wounds_to_save only;
  // the auto-resolve path (RulesEngine.gd:5642) budgets over every wound incl. devastating crits.
  // Fixed (24.25 MELTA adds to the D characteristic of every attack in half range; 24.10 DEVASTATING WOUNDS deal mortal
  // wounds "equal to the D characteristic", so a devastating crit gets the melta bonus too): the budget covers the
  // devastating crits as well, as on the auto path.
  const meltaValue = gdIntOf(get(saveData, 'melta_bonus', 0));
  const meltaOver = godotDefect(env.ctx, 'D-DMG-2') ? woundsToSave : woundsToSave + devCrits;
  let meltaWounds = 0;
  if (meltaValue > 0) {
    const inHalf = gdIntOf(get(saveData, 'melta_models_in_half_range', 0));
    const totalModels = Math.max(1, gdIntOf(get(saveData, 'melta_total_models', 1)));
    if (inHalf >= totalModels) meltaWounds = meltaOver;
    else if (inHalf > 0) meltaWounds = Math.ceil((meltaOver * inHalf) / totalModels);
  }

  const shooter = dictOf(get(units, str(get(saveData, 'shooter_unit_id', '')), {}));
  const result: AttackResult = { diffs: [], dice: [] };
  takeAttackSpends(env); // nothing left over from a query that ran with this env
  const applied = applySavesViaAllocation11e(env, result, scratch, targetUnitId, woundsToSave, devCrits, ap, damageRaw, rng, {
    order,
    precision_group: precisionGroup11e(env, truthy(get(saveData, 'has_precision', false)), scratch, shooter, board, str(get(saveData, 'precision_group_choice', '')), visible),
    actor_unit: shooter,
    is_melee: truthy(get(saveData, 'is_melee', false)),
    plus_damage: gdIntOf(get(saveData, 'da_bigger_damage_bonus', 0)),
    melta_value: meltaValue,
    melta_wounds: meltaWounds,
    half_damage: getUnitHalfDamage(liveUnit),
    fnp_value: fnpValue,
    is_psychic: isPsychic,
    forced_save_rolls: opts.forced_save_rolls ?? [],
    preferred_targets: opts.preferred_targets ?? [],
  });
  for (const diff of result.diffs) {
    const parts = str(get(diff, 'path', '')).split('.');
    if (parts.length === 5 && parts[0] === 'units' && parts[2] === 'models') {
      const vi = gdIntOf(parts[3]);
      if (vi >= 0 && vi < sources.length) {
        const src = sources[vi];
        diff.path = gdFormat('units.%s.models.%d.%s', [src.unit_id, src.model_index, parts[4]]);
      }
    }
  }
  out.diffs = result.diffs;
  // GODOT DEFECT Z5-C1 fixed: a damage re-roll spend queued by the batch (empty when faithful)
  out.diffs.push(...takeAttackSpends(env));
  out.dice = result.dice;
  out.casualties = applied.casualties;
  out.damage_applied = applied.damage_applied;
  out.models_destroyed = applied.models_destroyed ?? [];
  for (const d of result.dice) {
    if (get<unknown>(d, 'context', '') === 'save') {
      out.save_rolls = arrOf(get(d, 'rolls_raw', [])) as number[];
      out.saves_failed = gdIntOf(get(d, 'fails', 0));
      out.saves_passed = out.save_rolls.length - out.saves_failed;
      out.order_used = arrOf(get(dictOf(get(d, 'allocation_11e', {})), 'order', [])) as string[];
    }
  }
  if (out.order_used.length === 0) out.order_used = [...order];
  return out;
}

/** RulesEngine.precision_eligible_groups_11e (UI helper): [{id, label}] of the visible CHARACTER groups. */
export function precisionEligibleGroups11e(env: HookEnv, saveData: SaveData, board: Dict, visible: CharacterGroupVisible | null): { id: string; label: string }[] {
  if (!truthy(get(saveData, 'has_precision', false))) return [];
  const units = dictOf(get(board, 'units', {}));
  const targetUnit = dictOf(get(units, str(get(saveData, 'target_unit_id', '')), {}));
  const actorUnit = dictOf(get(units, str(get(saveData, 'shooter_unit_id', '')), {}));
  if (isEmpty(targetUnit)) return [];
  const scratch = buildAttachedAllocationUnit11e(env, str(get(saveData, 'target_unit_id', '')), board).unit;
  const out: { id: string; label: string }[] = [];
  for (const g of buildGroups(scratch)) {
    if (!g.character) continue;
    if (!isEmpty(actorUnit)) {
      visible ??= defaultCharacterGroupVisible(env);
      if (!visible(g, scratch, actorUnit, board)) continue;
    }
    let label = str(g.id);
    if (g.model_indices.length > 0) label = str(getModelDisplayLabel((scratch.models as Dict[])[g.model_indices[0]], scratch));
    out.push({ id: str(g.id), label });
  }
  return out;
}

/** RulesEngine.normalize_allocation_11e_dice: the batch's "save" / "feel_no_pain" blocks in the shapes the log renderers read. */
export function normalizeAllocation11eDice(summary: Dict, ctx: { target_unit_name?: string; weapon_name?: string } = {}): Dict[] {
  const targetName = str(ctx.target_unit_name ?? '');
  const weaponName = str(ctx.weapon_name ?? '');
  const out: Dict[] = [];
  for (const blk of arrOf(get(summary, 'dice', [])) as Dict[]) {
    const context = str(get(blk, 'context', ''));
    if (context === 'save') {
      const n = cloneValue(blk) as Dict;
      const rolls = arrOf(get(blk, 'rolls_raw', []));
      const failed = gdIntOf(get(blk, 'failed', get(blk, 'fails', 0)));
      n.context = 'save_roll';
      n.failed = failed;
      n.successes = gdIntOf(get(blk, 'successes', rolls.length - failed));
      const threshold = str(get(blk, 'threshold', ''));
      n.threshold = threshold !== '' ? threshold : str(get(blk, 'sv', ''));
      n.original_save = gdIntOf(str(get(blk, 'sv', '7+')).replaceAll('+', ''));
      n.using_invuln = truthy(get(blk, 'using_invuln', false));
      n.weapon_name = weaponName;
      n.target_unit_name = targetName;
      out.push(n);
    } else if (context === 'feel_no_pain') {
      const f = cloneValue(blk) as Dict;
      if (!Object.hasOwn(f, 'rolls_raw')) f.rolls_raw = get(blk, 'rolls', []);
      f.threshold = gdFormat('%d+', [gdIntOf(get(blk, 'fnp_value', 0))]);
      f.target_unit_name = targetName;
      out.push(f);
    } else {
      out.push(blk);
    }
  }
  return out;
}

/**
 * RulesEngine.lethal_hits_auto_wound_11e (24.23): do [LETHAL HITS] crits
 * auto-wound? The attacker's assignment.lethal_hits_choice wins; with
 * [DEVASTATING WOUNDS] the default is to roll (keeps the crit-wound trigger).
 */
export function lethalHitsAutoWound11e(weaponId: string, board: Dict, assignment: Dict, tables: WeaponTables = {}): boolean {
  const choice = str(get(assignment, 'lethal_hits_choice', ''));
  if (choice === 'auto') return true;
  if (choice === 'roll') return false;
  const target = dictOf(get(dictOf(get(board, 'units', {})), str(get(assignment, 'target_unit_id', '')), {}));
  if (hasDevastatingWounds(weaponId, board, target, tables)) return false;
  return true;
}
