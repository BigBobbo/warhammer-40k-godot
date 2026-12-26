// CustodesCodex11e.gd (462 lines): the Codex: Adeptus Custodes (11e)
// stratagem dispatcher (:1-185) and its engine hooks (:186-462), registered
// on a CodexHooks registry (ctx.codex). The dispatcher itself is session U's
// generic CodexDispatcher (src/codex/dispatcher.ts, CUSTODES_DISPATCHER) over
// the four groups ported here (fight / shooting / movement / other); every
// dispatcher hook answers only for Custodes codex rows (the hooks are shared
// with the Ork / Space Marines / Space Wolves dispatchers: Godot's
// StratagemManager.codex_for picks one dispatcher per row).
//
// Godot defects copied (see .llm/godot-defects-copied.md, "Z4"):
//   Z4-1 PRIME TARGET's automatic re-roll is spent in place (no diff) on the
//        live unit (CustodesCodexShooting.take_single_reroll).

import { diceFixes } from '../../../engine/defects.ts';
import { evaluateHitRoll, evaluateWoundRoll } from '../../../attack/sequence.ts';
import * as ML from '../../../rules/modifier-ledger.ts';
import { rollVariableCharacteristic } from '../../../rules/dice.ts';
import type { DiceRng } from '../../../rules/dice.ts';
import { getFactionStratagemsForPlayer } from '../../../stratagems/registry.ts';
import { CUSTODES_DISPATCHER } from '../../stratagem-dispatchers.ts';
import type { CodexStratagemGroup } from '../../dispatcher.ts';
import type { CodexHooks, HookEnv } from '../../hooks.ts';
import { arrOr, dictOr, gds, gint, gstr, logInfo, rollDice } from './common.ts';
import type { Dict } from './common.ts';
import * as Fight from './fight.ts';
import * as Movement from './movement.ts';
import * as Other from './other.ts';
import * as Shooting from './shooting.ts';

export { custodesCodexFight } from './fight.ts';
export { custodesCodexShooting } from './shooting.ts';
export { custodesCodexMovement } from './movement.ts';
export { custodesCodexOther } from './other.ts';
export { custodesStratagemDeps, setCustodesStratagemDeps, DEFAULT_CUSTODES_STRATAGEM_DEPS } from './deps.ts';
export type { CustodesStratagemDeps } from './deps.ts';

/** CustodesCodex11e: session U's generic dispatcher over the ported groups (stratagem-groups.ts). */
export const CUSTODES_CODEX_DISPATCHER = CUSTODES_DISPATCHER;
export const CUSTODES_STRATAGEM_GROUPS: readonly CodexStratagemGroup[] = CUSTODES_DISPATCHER.groups;

// RulesEngine.HitModifier / WoundModifier values (CustodesCodex11e.gd:193-197).
export const HIT_REROLL_ONES = 1;
export const HIT_PLUS_ONE = 2;
export const HIT_MINUS_ONE = 4;
export const WOUND_PLUS_ONE = 4;
export const WOUND_MINUS_ONE = 8;

const D = CUSTODES_CODEX_DISPATCHER;

// ===========================================================================
// Engine hooks (CustodesCodex11e.gd:199-462)
// ===========================================================================

export function hitRollEffects(env: HookEnv, attacker: Dict, target: Dict, isMelee: boolean): Fight.HitFx {
  const out: Fight.HitFx = { minus: false, reroll_ones: false, ignore_minus: false, sources: [] };
  Shooting.hitRollEffects(out, attacker, isMelee);
  Fight.hitRollEffects(env, out, attacker, target, isMelee);
  Movement.hitRollEffects(env.state, out, target);
  return out;
}

/** The first source naming `a` (or `b`), else the first source, else `a`. */
function src(fx: { sources: string[] }, a: string, b = ''): string {
  for (const s of fx.sources) if (s.startsWith(a) || (b !== '' && s.startsWith(b))) return s;
  return fx.sources.length > 0 ? fx.sources[0] : a;
}

export function applyHitBits(env: HookEnv, bits: number, attacker: Dict, target: Dict, isMelee: boolean, ledger: unknown): number {
  const fx = hitRollEffects(env, attacker, target, isMelee);
  let out = bits;
  if (fx.reroll_ones) {
    out |= HIT_REROLL_ONES;
    ML.note(ledger, src(fx, 'Honoured Interred'), ML.KIND_HIT, ML.REROLL_ONES, 'Codex: Adeptus Custodes stratagem');
  }
  if (fx.minus) {
    out |= HIT_MINUS_ONE;
    ML.note(ledger, src(fx, 'Shield of Honour', 'Golden Light'), ML.KIND_HIT, ML.MINUS_ONE, 'Codex: Adeptus Custodes stratagem');
  }
  if (fx.ignore_minus && out & HIT_MINUS_ONE) {
    out &= ~HIT_MINUS_ONE;
    ML.note(ledger, src(fx, 'Bearers of His Light', 'Inevitable Annihilation'), ML.KIND_HIT, ML.IGNORED, 'hit-roll penalties ignored');
    ML.markIgnored(ledger, ML.KIND_HIT, [ML.MINUS_ONE]);
  }
  if (fx.sources.length > 0) logInfo(env, `[CustodesCodex11e] hit roll (${isMelee ? 'melee' : 'ranged'}): ${gds(fx.sources)} -> bits ${out}`);
  return out;
}

export function woundRollEffects(env: HookEnv, attacker: Dict, target: Dict, isMelee: boolean, strength: number, toughness: number): Fight.WoundFx {
  const out: Fight.WoundFx = { plus: false, minus: false, ignore_minus: false, sources: [] };
  Fight.woundRollEffects(env, out, attacker, target, isMelee, strength, toughness);
  return out;
}

export function applyWoundBits(env: HookEnv, bits: number, attacker: Dict, target: Dict, isMelee: boolean, strength: number, toughness: number, ledger: unknown): number {
  const fx = woundRollEffects(env, attacker, target, isMelee, strength, toughness);
  let out = bits;
  if (fx.plus) {
    out |= WOUND_PLUS_ONE;
    ML.note(ledger, src(fx, 'Slayers of Nightmares'), ML.KIND_WOUND, ML.PLUS_ONE, 'Codex: Adeptus Custodes stratagem');
  }
  if (fx.minus) {
    out |= WOUND_MINUS_ONE;
    ML.note(ledger, src(fx, 'Shield of Honour'), ML.KIND_WOUND, ML.MINUS_ONE, 'Codex: Adeptus Custodes stratagem');
  }
  if (fx.ignore_minus && out & WOUND_MINUS_ONE) {
    out &= ~WOUND_MINUS_ONE;
    ML.note(ledger, src(fx, 'Bearers of His Light'), ML.KIND_WOUND, ML.IGNORED, 'wound-roll penalties ignored');
    ML.markIgnored(ledger, ML.KIND_WOUND, [ML.MINUS_ONE]);
  }
  if (fx.sources.length > 0) logInfo(env, `[CustodesCodex11e] wound roll (${isMelee ? 'melee' : 'ranged'}): ${gds(fx.sources)} -> bits ${out}`);
  return out;
}

export function bonusAttacksPerModel(env: HookEnv, attacker: Dict, target: Dict, _profile: Dict, isTorrent: boolean, isMelee: boolean): number {
  if (isMelee) return Fight.bonusMeleeAttacksPerModel(attacker);
  return Shooting.bonusRangedAttacksPerModel(env.state, attacker, target, isTorrent);
}

export function autoSingleRerollHit(env: HookEnv, hitEval: Dict, rawRoll: number, attacker: Dict, bs: number, mods: number, crit: number, rng: DiceRng, failBand: number, noHitRerolls: boolean): Dict {
  if (hitEval.is_hit || hitEval.rerolled || noHitRerolls) return hitEval;
  if (!Shooting.takeSingleReroll(env, attacker, 'hit')) return hitEval;
  const newRoll = gint(rng.rollD6(1)[0]);
  const out: Dict = { ...evaluateHitRoll(newRoll, bs, mods & ~(HIT_REROLL_ONES | 8 | 16), crit, rng, failBand) };
  out.rerolled = true;
  out.reroll_from = rawRoll;
  out.reroll_to = newRoll;
  logInfo(env, `[CustodesCodex11e] PRIME TARGET: hit roll ${rawRoll} re-rolled -> ${newRoll} (${out.is_hit ? 'hit' : 'miss'})`);
  return out;
}

export function autoSingleRerollWound(env: HookEnv, woundEval: Dict, rawRoll: number, attacker: Dict, mods: number, threshold: number, crit: number, rng: DiceRng): Dict {
  if (woundEval.is_wound || woundEval.rerolled) return woundEval;
  if (!Shooting.takeSingleReroll(env, attacker, 'wound')) return woundEval;
  const newRoll = gint(rng.rollD6(1)[0]);
  // 2 = REROLL_FAILED, 1 = REROLL_ONES, 16 = REROLL_ONES_TWOS: a re-rolled die is final.
  const out: Dict = { ...evaluateWoundRoll(newRoll, mods & ~(1 | 2 | 16), threshold, crit, rng) };
  out.rerolled = true;
  out.reroll_from = rawRoll;
  out.reroll_to = newRoll;
  logInfo(env, `[CustodesCodex11e] PRIME TARGET: wound roll ${rawRoll} re-rolled -> ${newRoll} (${out.is_wound ? 'wound' : 'fail'})`);
  return out;
}

const isValidFloat = (s: string): boolean => /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s);

/** CustodesCodex11e._avg_dice: the dice average of a damage string ("D6+1" -> 4.5). */
export function avgDice(raw: string): number {
  let s = raw.toUpperCase().replaceAll(' ', '');
  let plus = 0.0;
  if (s.includes('+')) {
    const parts = s.split('+');
    s = parts[0];
    plus = isValidFloat(parts[1]) ? parseFloat(parts[1]) : 0.0;
  }
  const d = s.indexOf('D');
  if (d < 0) return isValidFloat(s) ? parseFloat(s) + plus : plus;
  const head = s.slice(0, d);
  const n = d === 0 ? 1.0 : isValidFloat(head) ? parseFloat(head) : 1.0;
  const tail = s.slice(d + 1);
  const faces = isValidFloat(tail) ? parseFloat(tail) : 6.0;
  return (n * (faces + 1.0)) / 2.0 + plus;
}

export function autoSingleRerollDamage(env: HookEnv, dmg: Dict, damageRaw: string, attacker: Dict, rng: DiceRng): Dict {
  if (!dmg.rolled) return dmg;
  if (Number(dmg.value ?? 0) >= avgDice(damageRaw)) return dmg;
  if (!Shooting.takeSingleReroll(env, attacker, 'damage')) return dmg;
  const again: Dict = { ...rollVariableCharacteristic(damageRaw, rng, diceFixes(env.ctx)) };
  logInfo(env, `[CustodesCodex11e] PRIME TARGET: damage roll ${damageRaw} re-rolled ${gint(dmg.value ?? 0)} -> ${gint(again.value ?? 0)}`);
  again.prime_target_reroll_from = gint(dmg.value ?? 0);
  return again;
}

/** INDOMITABLE GUARDIANS: "must be the next unit you select to fight". */
export function restrictFightCandidates(env: HookEnv, player: number, candidates: unknown[]): unknown[] {
  const forced = Fight.forcedNextFighter(env, player);
  if (forced !== '' && candidates.map(gstr).includes(forced)) return [forced];
  return candidates;
}

export function grants(u: Dict, what: string): boolean {
  if (Movement.grants(u, what)) return true;
  return what === 'advance_and_shoot' && Shooting.grantsRangedAssault(u);
}

/** True when `player` has an implemented Custodes codex stratagem offered in `windowId`. */
export function playerHasWindowStratagem(env: HookEnv, player: number, windowId: string): boolean {
  for (const st of getFactionStratagemsForPlayer(env.ctx, env.state, player)) {
    if (!D.handles(st) || !D.isImplemented(st)) continue;
    if (arrOr(dictOr(st.timing).windows).map(gstr).includes(windowId)) return true;
  }
  return false;
}

// ===========================================================================
// Registration
// ===========================================================================

const S = (fn: string): string => `CustodesCodex11e.${fn}`;

/** Register the Custodes stratagem dispatcher + engine hooks on `codex` (source tags: CustodesCodex11e.<fn>). */
export function registerCustodesStratagems(codex: CodexHooks): CodexHooks {
  // --- dispatcher (StratagemManager call sites): each answers only for Custodes codex rows ---
  codex.register('handles', (_e, strat) => D.handles(strat), S('handles'));
  codex.register('is_implemented', (_e, strat) => D.handles(strat) && D.isImplemented(strat), S('is_implemented'));
  codex.register('eligible_targets', (e, strat, player, windowId, ctx) => (D.handles(strat) ? D.eligibleTargets(e, strat, player, windowId, dictOr(ctx)) : []), S('eligible_targets'));
  codex.register('validate', (e, strat, player, target, ctx) => (D.handles(strat) ? (D.validate(e, strat, player, target, dictOr(ctx)) as Dict) : undefined), S('validate'));
  // `first` (one owning dispatcher): Array | {diffs, followup} for Custodes rows, undefined for the others.
  codex.register('apply', (e, strat, target, ctx) => (D.handles(strat) ? (D.apply(e, strat, target, dictOr(ctx)) as never) : undefined), S('apply'));
  codex.register('clear', (e, strat, unitId) => (D.handles(strat) ? D.clear(e, strat, unitId) : []), S('clear'));
  codex.register('cp_cost_for', (_e, strat, ctx) => (D.handles(strat) ? D.cpCostFor(strat, dictOr(ctx)) : 0), S('cp_cost_for'));
  codex.register('variant_label', (_e, strat, variantId) => (D.handles(strat) ? D.variantLabel(strat, variantId) : undefined), S('variant_label'));
  codex.register('allows_battle_shocked_target', (e, strat, ctx) => D.handles(strat) && D.allowsBattleShockedTarget(e, strat, dictOr(ctx)), S('allows_battle_shocked_target'));
  codex.register('player_has_window_stratagem', (e, player, windowId) => playerHasWindowStratagem(e, player, windowId), S('player_has_window_stratagem'));

  // --- engine hooks ---
  codex.register('modify_ap', (e, ap, _attacker, target) => Shooting.modifyAp(e, gint(ap), dictOr(target)), S('modify_ap'));
  codex.register('apply_hit_bits', (e, bits, attacker, target, isMelee, ledger) => applyHitBits(e, gint(bits), attacker, target, isMelee, ledger), S('apply_hit_bits'));
  codex.register('apply_wound_bits', (e, bits, attacker, target, isMelee, ledger, strength, toughness) => applyWoundBits(e, gint(bits), attacker, target, isMelee, gint(strength ?? 0), gint(toughness ?? 0), ledger), S('apply_wound_bits'));
  codex.register('filter_hit_stack', (e, attacker, stack, isMelee) => Shooting.filterHitStack(e, attacker, stack, isMelee), S('filter_hit_stack'));
  codex.register('ignores_bs_worsening', (_e, attacker, isMelee) => Shooting.ignoresBsWorsening(attacker, isMelee), S('ignores_bs_worsening'));
  codex.register('bonus_attacks_per_model', (e, attacker, target, profile, isTorrent, isMelee) => bonusAttacksPerModel(e, attacker, target, profile, isTorrent, isMelee), S('bonus_attacks_per_model'));
  codex.register('ranged_strength_bonus', (e, attacker, target) => Shooting.rangedStrengthBonus(e.state, attacker, target), S('ranged_strength_bonus'));
  codex.register('melee_lethal_hits', (e, attacker, target) => Fight.meleeLethalHits(e.state, attacker, target), S('melee_lethal_hits'));
  codex.register('single_reroll_available', (_e, attacker, stage, isMelee) => Shooting.singleRerollAvailable(attacker, stage, isMelee ?? false), S('single_reroll_available'));
  codex.register('single_reroll_spend_diffs', (e, attackerId, stage) => Shooting.singleRerollSpendDiffs(e.state, attackerId, stage), S('single_reroll_spend_diffs'));
  codex.register('auto_single_reroll_hit', (e, ev, raw, attacker, bs, mods, crit, rng, band, noRr) => autoSingleRerollHit(e, ev, raw, attacker, bs, mods, crit, rng as DiceRng, band, noRr), S('auto_single_reroll_hit'));
  codex.register('auto_single_reroll_wound', (e, ev, raw, attacker, mods, thr, crit, rng) => autoSingleRerollWound(e, ev, raw, attacker, mods, thr, crit, rng as DiceRng), S('auto_single_reroll_wound'));
  codex.register('auto_single_reroll_damage', (e, dmg, raw, attacker, rng) => autoSingleRerollDamage(e, dmg, raw, attacker, rng as DiceRng), S('auto_single_reroll_damage'));
  codex.register('blocks_snap_shooting_at', (e, target) => Movement.goldenLightOn(e.state, target), S('blocks_snap_shooting_at'));
  codex.register('roll_charge_dice', (e) => rollDice(e, 2, 6), S('roll_charge_dice'));
  codex.register('resolve_reactive_charge', (e, player, followup) => Movement.resolveReactiveCharge(e, player, followup), S('resolve_reactive_charge'));
  codex.register('charge_roll_modifier', (e, u, base) => Other.chargeRollModifier(e, u, gint(base)), S('charge_roll_modifier'));
  codex.register('grants', (_e, u, what) => grants(u, what), S('grants'));
  codex.register('restrict_fight_candidates', (e, player, candidates) => restrictFightCandidates(e, player, candidates), S('restrict_fight_candidates'));
  codex.register('pile_in_inches', (e, unitId) => Fight.pileInInches(e.state, unitId), S('pile_in_inches'));
  codex.register('consolidation_objective_override', (e, unitId) => Fight.consolidationObjectiveOverride(e.state, unitId), S('consolidation_objective_override'));
  // FightPhase.gd:3128 asks CustodesCodex11e only when the unit's Fight On Death mode is DUTY UNTO DEATH.
  codex.register('fod_roll', (e, unitId, modelIndex) => (gstr(dictOr(dictOr(dictOr(e.state.units)[unitId]).flags)[Fight.FLAG_FOD_MODE] ?? '') === Fight.FOD_MODE_DUTY ? Fight.fodRoll(e.state, unitId, modelIndex) : undefined), S('fod_roll'));
  codex.register('is_fod_mode', (_e, mode) => mode === Fight.FOD_MODE_DUTY, S('is_fod_mode'));
  codex.register('may_select_advanced_unit_to_shoot', (e, u) => Shooting.maySelectAdvancedUnitToShoot(e, u), S('may_select_advanced_unit_to_shoot'));
  codex.register('on_unit_has_attacked', (e, attackerId) => Shooting.onUnitHasAttacked(e, attackerId), S('on_unit_has_attacked'));
  codex.register('forced_shoot_assignments', (e, unitId, targetId) => Movement.forcedShootAssignments(e, unitId, targetId), S('forced_shoot_assignments'));
  return codex;
}
