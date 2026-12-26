// Codex: Adeptus Custodes (11e), checklist 3.3: every non-stratagem hook body
// (CustodesKatah, CustodesEnhancements, CustodesDetachments, CustodesAbilities),
// registered on a CodexHooks registry (ctx.codex). The stratagem dispatcher
// (CustodesCodex11e + its four groups) is session Z4's (custodes/stratagems).
//
// Source tags are "<GodotScript>.<function>": register.ts orders each hook's
// implementations by Godot's call order from them, and CodexHooks.concatOf /
// anyOf let a call site consult the subset of modules its Godot site calls
// (window_offers is one hook name for three different Godot sites).

import { applyChanges } from '../../core/diff.ts';
import { godotDefect } from '../../engine/defects.ts';
import type { Change } from '../../core/diff.ts';
import { ledgerClearDiffs } from '../ledgers.ts';
import type { CodexHooks, HookEnv } from '../hooks.ts';
import type { V } from '../../compat/f32.ts';
import { ADEPTUS_CUSTODES, forFaction, inPlaceDiffsOn, removeFlagDiffs, units } from '../common.ts';
import type { Dict } from '../common.ts';
import * as A from './abilities.ts';
import * as D from './detachments.ts';
import * as E from './enhancements.ts';
import * as K from './katah.ts';

export * from './names.ts';
export * as CustodesAbilities from './abilities.ts';
export * as CustodesDetachments from './detachments.ts';
export * as CustodesEnhancements from './enhancements.ts';
export * as CustodesKatah from './katah.ts';
export { fold, has } from './abilities.ts';

// --- session U's setup-time API (kept; the bodies now live in the module files) ---------------

export const F_MOMENT_SHACKLE = A.F_MOMENT_SHACKLE;
export const F_DETECTED = A.F_DETECTED;
export const F_FIREBOMBED = A.F_FIREBOMBED;
export const F_MUST_INGRESS = A.F_MUST_INGRESS;
export const F_NO_CHARGE = A.F_NO_CHARGE;
export const F_DROPSHIP = A.F_DROPSHIP;
export const F_FIGHT_ELIGIBLE = A.F_FIGHT_ELIGIBLE;

/** CustodesAbilities.on_phase_transition, in place on `work` (a state with a private copy of units). */
export function abilitiesOnPhaseTransitionInPlace(work: Dict, oldPhase: number, newPhase: number): void {
  A.onPhaseTransitionInPlace(null, work, oldPhase, newPhase);
}

/** KATAH_ORDER with each ka'tah's expiry. */
export const KATAH_EXPIRES: ReadonlyArray<readonly [string, 'turn' | 'phase']> = K.KATAH_ORDER.map((k) => [k, K.KATAHS[k].expires] as const);
export const KATAH_FLAG_PREFIX = K.OFFER_PREFIX;
export const katahOnPhaseExit = (state: Dict): Change[] => K.onPhaseExit(state);

export const F_MARTIAL_MASTERY = D.F_MARTIAL_MASTERY;
export const F_SK_KAPTARIS = D.F_SK_KAPTARIS;
export const F_CREEPING_DREAD = D.F_CREEPING_DREAD;
export const F_EAGLES_EYE_ACTIVE = E.F_EAGLES_EYE_ACTIVE;

/**
 * BasePhase.exit_phase -> CustodesDetachments.on_phase_end(int phase): the
 * Magna Imperator ledger clears, phase-scoped detachment flags expire, then
 * CustodesEnhancements.on_phase_end (Orb ledger, Eagle's Eye). A String phase
 * (OrkDetachments11e's call shape) is not this function's.
 */
export function detachmentsOnPhaseEnd(state: Dict, phase: unknown): Change[] {
  if (typeof phase !== 'number') return [];
  const out: Change[] = [...ledgerClearDiffs(state, 'magna_used')];
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const flags = all[uid]?.flags ?? {};
    for (const f of [D.F_MARTIAL_MASTERY, D.F_SK_KAPTARIS, D.F_CREEPING_DREAD]) if (Object.prototype.hasOwnProperty.call(flags, f)) out.push({ op: 'remove', path: `units.${uid}.flags.${f}` } as Change);
  }
  out.push(...ledgerClearDiffs(state, 'orb_hits'));
  out.push(...removeFlagDiffs(state, Object.keys(all), E.F_EAGLES_EYE_ACTIVE));
  return out;
}

export const KW_ANATHEMA = K.KW_ANATHEMA;
export const warlordBlockReason = K.warlordBlockReason;
export const custodesPlayerDetachments = K.custodesPlayerDetachments;

// --- Godot statics written mid-resolver --------------------------------------------------------

/**
 * CustodesDetachments._magna_used / CustodesEnhancements._orb_hits are Godot
 * statics written by the attack resolvers the moment the re-roll is spent /
 * the hits are tallied, outside any action result (and outside both hashes).
 * The attack pipeline's sites call these hooks with `each` and do not apply
 * the result, so the ledger write is applied to the live state here as well
 * as returned (idempotent if a site also applies it).
 */
// GODOT DEFECT Z3-2 (fix plan .llm/defect-fix-plan.md): Magna Imperator / Auriferous Orb ledgers written mid-resolution,
// not returned as diffs. Fixed: the diffs are only returned; the attack sites (attack/faction.ts consume, attack/ranged.ts
// note_ranged_hits) apply them through the action's Tx (applyLedgerDiffs).
function ledgerWriteNow(env: HookEnv, diffs: Change[]): Change[] {
  if (diffs.length > 0 && godotDefect(env.ctx, 'Z3-2')) applyChanges(env.state, diffs);
  return diffs;
}

/**
 * CustodesDetachments.creeping_dread_units (:819-869): GODOT DEFECT Z3-1 copied — the
 * Creeping Dread flags are written straight into GameState (gs.apply_state_changes,
 * :864-867), outside any action result, before the ids are returned; the hook keeps
 * Godot's shape (ids) and makes the same direct write to the live state.
 */
function creepingDreadUnitsNow(env: HookEnv, active: number): string[] {
  const { ids, diffs } = D.creepingDread(env, active);
  if (diffs.length === 0) return ids;
  // GODOT DEFECT Z3-1 (fixed): the flags go through the battle-shock site's Tx (a batch of the Command action's result:
  // undo and the net peer see them), applied at once so battle_shock_roll_modifier reads them as before
  if (!godotDefect(env.ctx, 'Z3-1') && env.tx !== undefined && env.tx.state === env.state) env.tx.apply('mid_action', diffs);
  else applyChanges(env.state, diffs);
  return ids;
}

// --- registration ------------------------------------------------------------------------------

/** Register the Custodes implementations (source tags = the Godot function). */
export function registerCustodes(codex: CodexHooks): CodexHooks {
  // CustodesKatah (army rules)
  codex.register('on_command_phase_start', (env: HookEnv, player: number) => K.onCommandPhaseStart(env, player), 'CustodesKatah.on_command_phase_start');
  codex.register('on_battle_round_start', (env: HookEnv, round: number) => K.onBattleRoundStart(env, round), 'CustodesKatah.on_battle_round_start');
  codex.register('on_phase_exit', (env: HookEnv) => K.onPhaseExit(env.state), 'CustodesKatah.on_phase_exit');
  codex.register('window_offers', (env: HookEnv, p: number, w: string, c: Dict) => K.windowOffers(env, p, w, c), 'CustodesKatah.window_offers');
  codex.register('use_katah', (env: HookEnv, p: number, sid: string, uid: string, c: Dict) => K.useKatah(env, p, sid, uid, c), 'CustodesKatah.use_katah');
  codex.register('is_katah_offer_id', (_e: HookEnv, sid: string) => K.isKatahOfferId(sid), 'CustodesKatah.is_katah_offer_id');
  codex.register('moves_through_all_models', (_e: HookEnv, u: Dict, mode: string) => K.movesThroughAllModels(u, mode), 'CustodesKatah.moves_through_all_models');
  codex.register('salvus_active', (_e: HookEnv, u: Dict) => K.salvusActive(u), 'CustodesKatah.salvus_active');
  codex.register('salvus_filter_stack', (env: HookEnv, u: Dict, stack: unknown) => K.salvusFilterStack(env, u, stack), 'CustodesKatah.salvus_filter_stack');
  codex.register('melee_hit_effects', (_e: HookEnv, a: Dict, t: Dict) => K.meleeHitEffects(a, t), 'CustodesKatah.melee_hit_effects');
  codex.register('rendax_lethal_hits', (_e: HookEnv, a: Dict, t: Dict) => K.rendaxLethalHits(a, t), 'CustodesKatah.rendax_lethal_hits');
  codex.register('conservai_active', (_e: HookEnv, u: Dict) => K.conservaiActive(u), 'CustodesKatah.conservai_active');
  codex.register('fnp_vs', (env: HookEnv, u: Dict, psy: boolean, mortal: boolean) => K.fnpVs(env.state, u, psy, mortal), 'CustodesKatah.fnp_vs');
  codex.register('warlord_block_reason', (_e: HookEnv, u: Dict, dets: unknown) => K.warlordBlockReason(u, dets), 'CustodesKatah.warlord_block_reason');
  codex.register('player_detachments', (env: HookEnv, player: number) => K.custodesPlayerDetachments(env.state, player), 'CustodesKatah.player_detachments');

  // CustodesDetachments (detachment rules + the enhancement façade)
  codex.register('on_command_phase_start', (env: HookEnv, player: number) => D.onCommandPhaseStart(env, player), 'CustodesDetachments.on_command_phase_start');
  codex.register('on_phase_end', (env: HookEnv, phase: unknown) => detachmentsOnPhaseEnd(env.state, phase), 'CustodesDetachments.on_phase_end');
  codex.register('enh', (env: HookEnv) => E.enhancementsApi(env), 'CustodesDetachments.enh');
  codex.register('window_offers', (env: HookEnv, p: number, w: string, c: Dict) => D.windowOffers(env, p, w, c), 'CustodesDetachments.window_offers');
  codex.register('is_rule_offer_id', (_e: HookEnv, sid: string) => D.isRuleOfferId(sid), 'CustodesDetachments.is_rule_offer_id');
  codex.register('use_rule_offer', (env: HookEnv, p: number, sid: string, tid: string, c: Dict) => D.useRuleOffer(env, p, sid, tid, c), 'CustodesDetachments.use_rule_offer');
  codex.register('hit_effects', (env: HookEnv, a: Dict, t: Dict, m: boolean, b?: Dict, c?: Dict) => D.hitEffects(env.state, a, t, m, b, c ?? {}), 'CustodesDetachments.hit_effects');
  codex.register('wound_effects', (env: HookEnv, a: Dict, t: Dict, m: boolean, s: number, tt: number, b?: Dict, c?: Dict) => D.woundEffects(env.state, a, t, m, s, tt, b, c ?? {}), 'CustodesDetachments.wound_effects');
  codex.register('melee_weapon_grants', (env: HookEnv, a: Dict, t: Dict, b?: Dict) => D.meleeWeaponGrants(env.state, a, t, b), 'CustodesDetachments.melee_weapon_grants');
  codex.register('magna_imperator_available', (env: HookEnv, a: Dict, kind: string, b?: Dict) => D.magnaImperatorAvailable(env.state, a, kind, b), 'CustodesDetachments.magna_imperator_available');
  codex.register('magna_imperator_consume', (env: HookEnv, a: Dict, kind: string) => ledgerWriteNow(env, D.magnaImperatorConsume(env.state, a, kind)), 'CustodesDetachments.magna_imperator_consume');
  codex.register('magna_pick_index', (_e: HookEnv, evals: unknown[], key: string) => D.magnaPickIndex(evals, key), 'CustodesDetachments.magna_pick_index');
  codex.register('note_ranged_hits', (env: HookEnv, a: Dict, wid: string, tid: string, hits: number) => ledgerWriteNow(env, D.noteRangedHits(env, a, wid, tid, hits)), 'CustodesDetachments.note_ranged_hits');
  codex.register('range_bonus_inches', (env: HookEnv, a: Dict, wp?: Dict) => D.rangeBonusInches(env.state, a, wp ?? {}), 'CustodesDetachments.range_bonus_inches');
  codex.register('better_invuln', (env: HookEnv, cur: number, t: Dict, m: boolean, b?: Dict) => D.betterInvuln(env, cur, t, m, b), 'CustodesDetachments.better_invuln');
  codex.register('unit_fnp', (_e: HookEnv, u: Dict) => D.unitFnp(u), 'CustodesDetachments.unit_fnp');
  codex.register('oc_bonus', (env: HookEnv, u: Dict) => D.ocBonus(env.state, u), 'CustodesDetachments.oc_bonus');
  codex.register('has_fights_first', (env: HookEnv, u: Dict) => D.hasFightsFirst(env.state, u), 'CustodesDetachments.has_fights_first');
  codex.register('charge_reroll_source', (env: HookEnv, u: Dict) => D.chargeRerollSource(env.state, u), 'CustodesDetachments.charge_reroll_source');
  codex.register('fall_back_allows_charge', (env: HookEnv, u: Dict) => D.fallBackAllowsCharge(env.state, u), 'CustodesDetachments.fall_back_allows_charge');
  codex.register('fall_back_allows_shoot', (env: HookEnv, u: Dict) => D.fallBackAllowsShoot(env.state, u), 'CustodesDetachments.fall_back_allows_shoot');
  codex.register('advance_allows_charge', (env: HookEnv, u: Dict) => D.advanceAllowsCharge(env.state, u), 'CustodesDetachments.advance_allows_charge');
  codex.register('move_bonus_inches', (env: HookEnv, u: Dict) => D.moveBonusInches(env.state, u), 'CustodesDetachments.move_bonus_inches');
  codex.register('advance_roll_bonus', (env: HookEnv, u: Dict) => D.advanceRollBonus(env.state, u), 'CustodesDetachments.advance_roll_bonus');
  codex.register('charge_roll_bonus', (env: HookEnv, u: Dict) => D.chargeRollBonus(env.state, u), 'CustodesDetachments.charge_roll_bonus');
  codex.register('fight_move_cap', (env: HookEnv, uid: string, cap: number) => D.fightMoveCap(env, uid, cap), 'CustodesDetachments.fight_move_cap');
  codex.register('move_keeps_action_eligibility', (env: HookEnv, u: Dict) => D.moveKeepsActionEligibility(env.state, u), 'CustodesDetachments.move_keeps_action_eligibility');
  codex.register('can_ingress_first_round', (env: HookEnv, u: Dict) => D.canIngressFirstRound(env.state, u), 'CustodesDetachments.can_ingress_first_round');
  codex.register('arae_shrike_violation', (env: HookEnv, uid: string, pos: V, rad: number) => E.araeShrikeViolation(env.state, uid, pos, rad), 'CustodesDetachments.arae_shrike_violation');
  codex.register('on_unit_disembarked', (env: HookEnv, uid: string, tid: string) => E.onUnitDisembarked(env, uid, tid), 'CustodesDetachments.on_unit_disembarked');
  codex.register('blocks_snap_shooting', (env: HookEnv, t: Dict) => E.blocksSnapShooting(env.state, t), 'CustodesDetachments.blocks_snap_shooting');
  codex.register('any_consolidation_mode', (env: HookEnv, uid: string) => uid !== '' && E.anyConsolidationMode(env.state, uid), 'CustodesDetachments.any_consolidation_mode');
  codex.register('apply_keyword_grants', (env: HookEnv, player: number) => D.applyKeywordGrants(env, player), 'CustodesDetachments.apply_keyword_grants');
  codex.register('creeping_dread_units', (env: HookEnv, active: number) => creepingDreadUnitsNow(env, active), 'CustodesDetachments.creeping_dread_units');
  codex.register('battle_shock_roll_modifier', (env: HookEnv, uid: string) => D.battleShockRollModifier(env.state, uid), 'CustodesDetachments.battle_shock_roll_modifier');

  // CustodesEnhancements (reached directly by the engine)
  codex.register('apply_list_build', (_e: HookEnv, uid: string, u: Dict) => void E.applyListBuild(uid, u), 'CustodesEnhancements.apply_list_build');
  codex.register('resolve_superior_creation', (env: HookEnv, rng?: unknown) => E.resolveSuperiorCreation(env, rng), 'CustodesEnhancements.resolve_superior_creation');
  codex.register('stratagem_override', (env: HookEnv, p: number, sid: string, tid: string) => E.stratagemOverride(env.state, p, sid, tid), 'CustodesEnhancements.stratagem_override');
  codex.register('record_stratagem_override', (env: HookEnv, ov: Dict) => E.recordStratagemOverride(env, ov), 'CustodesEnhancements.record_stratagem_override');

  // CustodesAbilities (datasheet + wargear abilities)
  codex.register('on_phase_transition', forFaction(ADEPTUS_CUSTODES, (env: HookEnv, oldPhase: number, newPhase: number) => inPlaceDiffsOn(env.state, A.transitionTouchSet(env.state, oldPhase, newPhase), (w) => A.onPhaseTransitionInPlace(env, w, oldPhase, newPhase))), 'CustodesAbilities.on_phase_transition');
  codex.register('merge_attack_mods', (env: HookEnv, m: Dict, a: Dict, t: Dict, wp: Dict, mel: boolean) => void A.mergeAttackMods(env.state, m, a, t, wp, mel), 'CustodesAbilities.merge_attack_mods');
  codex.register('defence_mods_now', (env: HookEnv, t: Dict) => A.defenceModsNow(env.state, t), 'CustodesAbilities.defence_mods_now');
  codex.register('incoming_wound_penalty', (env: HookEnv, t: Dict, s: number, tt: number) => A.incomingWoundPenalty(env.state, t, s, tt), 'CustodesAbilities.incoming_wound_penalty');
  codex.register('incoming_wound_penalty_source', (env: HookEnv, t: Dict, s: number, tt: number) => A.incomingWoundPenaltySource(env.state, t, s, tt), 'CustodesAbilities.incoming_wound_penalty_source');
  codex.register('allocated_damage', (env: HookEnv, dmg: number, t: Dict, m: Dict, um?: number) => A.allocatedDamage(env, dmg, t, m, um ?? 0), 'CustodesAbilities.allocated_damage');
  codex.register('decorate_alloc_model', (_e: HookEnv, cm: Dict, cu: Dict) => void A.decorateAllocModel(cm, cu), 'CustodesAbilities.decorate_alloc_model');
  codex.register('ignores_ld_modifiers', (env: HookEnv, uid: string) => A.ignoresLdModifiers(env.state, uid), 'CustodesAbilities.ignores_ld_modifiers');
  codex.register('move_modifier', (env: HookEnv, u: Dict) => A.moveModifier(env.state, u), 'CustodesAbilities.move_modifier');
  codex.register('charge_reroll_source', (env: HookEnv, u: Dict) => A.chargeRerollSource(env.state, u), 'CustodesAbilities.charge_reroll_source');
  codex.register('advance_reroll_source', (env: HookEnv, u: Dict) => A.advanceRerollSource(env.state, u), 'CustodesAbilities.advance_reroll_source');
  codex.register('advance_allows_charge', (_e: HookEnv, u: Dict) => A.advanceAllowsCharge(u), 'CustodesAbilities.advance_allows_charge');
  codex.register('blocks_charge', (_e: HookEnv, u: Dict) => A.blocksCharge(u), 'CustodesAbilities.blocks_charge');
  codex.register('detection_range_bonus', (env: HookEnv, u: Dict) => A.detectionRangeBonus(env.state, u), 'CustodesAbilities.detection_range_bonus');
  codex.register('corner_the_quarry_source', (env: HookEnv, uid: string, b?: Dict) => A.cornerTheQuarrySource(env.state, uid, b), 'CustodesAbilities.corner_the_quarry_source');
  codex.register('corner_the_quarry_hazard_modifier', (env: HookEnv, uid: string, b?: Dict) => A.cornerTheQuarryHazardModifier(env.state, uid, b), 'CustodesAbilities.corner_the_quarry_hazard_modifier');
  codex.register('pending_forced_ingress', (env: HookEnv, player: number) => A.pendingForcedIngress(env.state, player), 'CustodesAbilities.pending_forced_ingress');
  codex.register('swift_ruin_applies', (env: HookEnv, p: number, strat: Dict, tid: string) => A.swiftRuinApplies(env.state, p, strat, tid), 'CustodesAbilities.swift_ruin_applies');
  codex.register('swift_ruin_record', (env: HookEnv, p: number) => A.swiftRuinRecord(env, p), 'CustodesAbilities.swift_ruin_record');
  codex.register('sweeping_advance_candidates', (env: HookEnv, fought: unknown[]) => A.sweepingAdvanceCandidates(env.state, fought), 'CustodesAbilities.sweeping_advance_candidates');
  codex.register('handles_id', (_e: HookEnv, sid: string) => A.handlesId(sid), 'CustodesAbilities.handles_id');
  codex.register('window_offers', (env: HookEnv, p: number, w: string, c: Dict) => A.windowOffers(env, p, w, c), 'CustodesAbilities.window_offers');
  codex.register('phase_start_entries', (env: HookEnv, phase: number) => A.phaseStartEntries(env, phase), 'CustodesAbilities.phase_start_entries');
  codex.register('use', (env: HookEnv, p: number, sid: string, tid: string, c: Dict) => A.use(env, p, sid, tid, c), 'CustodesAbilities.use');
  codex.register('on_disembark', (env: HookEnv, uid: string, tid: string, mode: string) => A.onDisembark(env, uid, tid, mode), 'CustodesAbilities.on_disembark');
  return codex;
}

/** The Godot scripts behind each `window_offers` site (one hook name, three Godot call sites). */
export const WINDOW_OFFER_SCRIPTS = Object.freeze({
  /** StratagemManager.get_window_offers: detachment-rule / enhancement cards. */
  detachments: ['OrkDetachments11e', 'CustodesDetachments', 'SWDetachments11e', 'SMDetachmentsA', 'SMDetachmentsB'] as const,
  /** StratagemManager.get_all_window_offers: datasheet-ability cards. */
  abilities: ['OrkAbilities11e', 'CustodesAbilities', 'SWAbilities11e', 'SMAbilitiesB', 'SMAbilitiesC', 'SMAbilitiesA'] as const,
  /** BasePhase._window_offers_for / _queue_katah_reopen: ka'tah cards. */
  katah: ['CustodesKatah'] as const,
});
