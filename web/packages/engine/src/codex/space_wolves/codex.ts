// SWCodex11e.gd (scripts/codex/space_wolves, 236 lines): the dispatcher for
// the Codex: Space Marines (11e) SPACE WOLVES detachment stratagems (rows
// whose effects are {"type": "custom:sw11e"}: Champions of Fenris, Saga of
// the Beastslayer, Saga of the Great Wolf — 12 stratagems), keyed by csv_id,
// plus the engine-side consumers (hit / wound re-roll bits, -1 D, FNP vs
// mortal wounds, HEROIC RESOLVE expiry).
//
// Groups, in _groups() order: SWCodexCombat, SWCodexMovement, SWCodexCommand.
// Everything the generic CodexDispatcher does is reused; the SW difference is
// the is_sw_army gate of validate (SWCodex11e.gd:104-116). Unlike SMCodex11e,
// eligible_targets has no army gate (SWCodex11e.gd:96-100).
//
// Hook implementations answer only for their own rows (handles(strat)); other
// codex dispatchers' rows get the hook's neutral answer (undefined / [] / 0).

import type { Change } from '../../core/diff.ts';
import { note, KIND_HIT, KIND_WOUND, REROLL_ONES } from '../../rules/modifier-ledger.ts';
import { getFactionStratagemsForPlayer } from '../../stratagems/registry.ts';
import { CodexDispatcher } from '../dispatcher.ts';
import type { CodexApplyResult, CodexValidation } from '../dispatcher.ts';
import type { CodexHooks, HookEnv } from '../hooks.ts';
import { gstr } from '../common.ts';
import type { Dict } from '../common.ts';
import { isSwArmy, logInfo } from '../astartes/common.ts';
import * as Combat from './codex-combat.ts';
import { swCodexCombat } from './codex-combat.ts';
import { swCodexMovement } from './codex-movement.ts';
import { swCodexCommand } from './codex-command.ts';

export const MARKER_EFFECT = 'custom:sw11e';

/** RulesEngine.HitModifier / WoundModifier values (pinned by tests/test_sw11e_stratagems.gd). */
export const HIT_REROLL_ONES = 1;
export const WOUND_REROLL_ONES = 1;
export const WOUND_REROLL_ONES_TWOS = 16;

/** SWCodex11e._groups(). */
export const SW_GROUPS = [swCodexCombat, swCodexMovement, swCodexCommand] as const;

/** The generic dispatcher over the SW groups (handles / registry / variants / AI). */
export const SW_DISPATCHER = new CodexDispatcher({
  key: 'space_wolves',
  label: 'Space Wolves codex',
  script: 'SWCodex11e',
  marker: MARKER_EFFECT,
  groups: SW_GROUPS,
  item: '3.8 Space Wolves stratagems',
});

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

/** SWCodex11e.eligible_targets: [] unless implemented (no army gate). */
export function eligibleTargets(env: HookEnv, strat: Dict, player: number, windowId: string, ctx: Dict): Dict[] {
  if (!SW_DISPATCHER.isImplemented(strat)) return [];
  return SW_DISPATCHER.eligibleTargets(env, strat, player, windowId, ctx);
}

/** SWCodex11e.validate: {ok, reason}. */
export function validate(env: HookEnv, strat: Dict, player: number, targetUnitId: string, ctx: Dict): CodexValidation {
  const g = SW_DISPATCHER.groupFor(strat);
  if (g === null) return { ok: false, reason: `${gstr(strat?.name ?? '?')} is not registered in the Space Wolves codex dispatcher` };
  if (!SW_DISPATCHER.isImplemented(strat)) return { ok: false, reason: `${gstr(strat?.name ?? '?')} is not yet mechanically implemented` };
  if (!isSwArmy(env.state, player)) return { ok: false, reason: `${gstr(strat?.name ?? '?')}: only a Space Wolves army (Codex: Space Marines 11e) can use it` };
  return SW_DISPATCHER.validate(env, strat, player, targetUnitId, ctx);
}

/** SWCodex11e.apply: diffs, or {diffs, followup}. */
export function apply(env: HookEnv, strat: Dict, targetUnitId: string, ctx: Dict): CodexApplyResult {
  if (SW_DISPATCHER.groupFor(strat) === null) {
    env.ctx.logger.error(`SWCodex11e: no handler registered for codex stratagem ${gstr(strat?.name ?? '?')} (${gstr(strat?.csv_id ?? '?')}) — effect NOT applied`);
    return [];
  }
  return SW_DISPATCHER.apply(env, strat, targetUnitId, ctx);
}

/** SWCodex11e.player_has_window_stratagem (Godot calls it from no site: kept for parity, not registered). */
export function playerHasWindowStratagem(env: HookEnv, player: number, windowId: string): boolean {
  for (const s of getFactionStratagemsForPlayer(env.ctx, env.state, player)) {
    if (!SW_DISPATCHER.handles(s) || !SW_DISPATCHER.isImplemented(s)) continue;
    const windows = (isDict(s.timing) ? s.timing.windows : undefined) ?? [];
    if (Array.isArray(windows) && windows.map((w) => gstr(w)).includes(windowId)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Engine hooks (SWCodex11e.gd:189-236). GameConstants.edition < 11 returns the
// bits unchanged in Godot; the TS engine is 11e only.
// ---------------------------------------------------------------------------

/** CHAMPION'S GUIDANCE: melee re-roll hit rolls of 1 (RulesEngine HitModifier bit + ledger). */
export function applyHitBits(env: HookEnv, bits: number, attacker: Dict, target: Dict, isMelee: boolean, ledger: unknown[]): number {
  const src = Combat.hitRerollOnesSource(attacker, isMelee);
  if (src === '') return bits;
  note(ledger, src, KIND_HIT, REROLL_ONES, 'Codex: Space Marines stratagem');
  logInfo(env, `[SWCodex11e] ${src} — ${gstr(attacker?.id ?? '?')} re-rolls ${isMelee ? 'melee' : 'ranged'} hit rolls of 1 (vs ${gstr(target?.id ?? '?')})`);
  return bits | HIT_REROLL_ONES;
}

/** CHAMPION'S GUIDANCE (melee wound 1s) and EYE OF THE PACK (wound 1s and 2s). */
export function applyWoundBits(env: HookEnv, bits: number, attacker: Dict, target: Dict, isMelee: boolean, ledger: unknown[]): number {
  const fx = Combat.woundRerollEffects(attacker, isMelee);
  let out = bits;
  if (fx.ones_twos !== '') {
    out |= WOUND_REROLL_ONES_TWOS;
    note(ledger, fx.ones_twos, KIND_WOUND, 're-roll wound rolls of 1 and 2', 'Codex: Space Marines stratagem');
  }
  if (fx.ones !== '') {
    out |= WOUND_REROLL_ONES;
    note(ledger, fx.ones, KIND_WOUND, REROLL_ONES, 'Codex: Space Marines stratagem');
  }
  if (out !== bits) {
    // Godot str(fx): {"ones": "…", "ones_twos": "…"}
    logInfo(env, `[SWCodex11e] wound re-rolls (${isMelee ? 'melee' : 'ranged'}) for ${gstr(attacker?.id ?? '?')} vs ${gstr(target?.id ?? '?')}: { "ones": "${fx.ones}", "ones_twos": "${fx.ones_twos}" } -> bits ${out}`);
  }
  return out;
}

/** HEROIC RESOLVE: -1 D to attacks that target this unit (EffectPrimitives.get_effect_minus_damage). */
export function damageMinus(target: Dict): number {
  return Combat.damageMinus(target);
}

/** WOLF TOTEMS: FNP 5+ vs mortal wounds (RulesEngine._conditional_fnp). 0 = none. */
export function fnpVsMortal(u: Dict): number {
  return Combat.fnpVsMortal(u);
}

/** HEROIC RESOLVE ends once the enemy unit it was used against has attacked. Diffs (Godot: in place). */
export function onUnitHasAttacked(env: HookEnv, attackerUnitId: string): Change[] {
  return Combat.onUnitHasAttacked(env, attackerUnitId);
}

// ---------------------------------------------------------------------------
// Registration (sources "SWCodex11e.<fn>")
// ---------------------------------------------------------------------------

/** Register the SWCodex11e hook implementations (dispatcher + engine consumers). */
export function registerSwStratagems(codex: CodexHooks): CodexHooks {
  const S = 'SWCodex11e';
  const D = SW_DISPATCHER;
  codex.register('handles', (_env, strat) => D.handles(strat), `${S}.handles`);
  codex.register('is_implemented', (_env, strat) => D.isImplemented(strat), `${S}.is_implemented`);
  codex.register('eligible_targets', (env, strat, player, windowId, ctx) => (D.handles(strat) ? eligibleTargets(env, strat, player, windowId, ctx) : []), `${S}.eligible_targets`);
  codex.register('validate', (env, strat, player, target, ctx) => (D.handles(strat) ? (validate(env, strat, player, target, ctx) as Dict) : undefined), `${S}.validate`);
  codex.register('apply', (env, strat, target, ctx) => (D.handles(strat) ? (apply(env, strat, target, ctx) as never) : undefined), `${S}.apply`);
  codex.register('clear', (env, strat, unitId) => (D.handles(strat) ? D.clear(env, strat, unitId) : []), `${S}.clear`);
  codex.register('cp_cost_for', (_env, strat, ctx) => (D.handles(strat) ? D.cpCostFor(strat, ctx) : 0), `${S}.cp_cost_for`);
  codex.register('variant_label', (_env, strat, variantId) => (D.handles(strat) ? D.variantLabel(strat, variantId) : ''), `${S}.variant_label`);
  codex.register('allows_battle_shocked_target', (env, strat, ctx) => D.handles(strat) && D.allowsBattleShockedTarget(env, strat, ctx), `${S}.allows_battle_shocked_target`);
  codex.register('apply_hit_bits', (env, bits, a, t, m, l) => applyHitBits(env, bits, a, t, m, l), `${S}.apply_hit_bits`);
  codex.register('apply_wound_bits', (env, bits, a, t, m, l) => applyWoundBits(env, bits, a, t, m, l), `${S}.apply_wound_bits`);
  codex.register('damage_minus', (_env, t) => damageMinus(t), `${S}.damage_minus`);
  codex.register('fnp_vs_mortal', (_env, u) => fnpVsMortal(u), `${S}.fnp_vs_mortal`);
  codex.register('on_unit_has_attacked', (env, id) => onUnitHasAttacked(env, id), `${S}.on_unit_has_attacked`);
  return codex;
}
