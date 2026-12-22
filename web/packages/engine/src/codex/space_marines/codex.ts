// SMCodex11e.gd: the dispatcher for the Codex: Space Marines (11e) generic
// detachment stratagems (rows whose effects are {"type": "custom:sm11e"}),
// keyed by csv_id, plus the engine-side consumers that fold over every group
// implementing them (Godot: _consumers(method) = has_method).
//
// Groups, in _groups() order: SMCodexACombat, SMCodexAMovement,
// SMCodexACommand, SMCodexB (Godot loads B only when the file exists: it
// always does). Everything the generic CodexDispatcher does is reused; the SM
// differences are the is_sm_army gates of eligible_targets / validate
// (SMCodex11e.gd:173-193).
//
// Hook implementations answer only for their own rows (handles(strat)); other
// codex dispatchers' rows get the hook's neutral answer (undefined / [] / 0).

import type { Change } from '../../core/diff.ts';
import { getFactionStratagemsForPlayer } from '../../stratagems/registry.ts';
import { CodexDispatcher } from '../dispatcher.ts';
import type { CodexApplyResult, CodexValidation } from '../dispatcher.ts';
import type { CodexHooks, HookEnv } from '../hooks.ts';
import { gstr } from '../common.ts';
import type { Dict } from '../common.ts';
import { isSmArmy, logInfo } from '../astartes/common.ts';
import { FOD_MODE_WORTHY, WORTHY_PASS, smCodexACombat } from './codex-a-combat.ts';
import { smCodexACommand, snareBaseline, snareDetect } from './codex-a-command.ts';
import { smCodexAMovement } from './codex-a-movement.ts';
import { smCodexB } from './codex-b.ts';
import type { SmCodexGroup } from './group-api.ts';

export const MARKER_EFFECT = 'custom:sm11e';

/** RulesEngine.HitModifier.MINUS_ONE / WoundModifier.MINUS_ONE (pinned by test_sm11e_stratagems_a). */
export const HIT_MINUS_ONE = 4;
export const WOUND_MINUS_ONE = 8;

/** SMCodex11e._groups(). */
export const SM_GROUPS: readonly SmCodexGroup[] = [smCodexACombat, smCodexAMovement, smCodexACommand, smCodexB];

/** The generic dispatcher over the SM groups (handles / registry / variants / AI). */
export const SM_DISPATCHER = new CodexDispatcher({
  key: 'space_marines',
  label: 'Codex: Space Marines',
  script: 'SMCodex11e',
  marker: MARKER_EFFECT,
  groups: SM_GROUPS,
  item: '3.6 Space Marines stratagems',
});

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

/** SMCodex11e.group_a_ids: WP-M3a's own csv ids. */
export function groupAIds(): string[] {
  return [smCodexACombat, smCodexAMovement, smCodexACommand].flatMap((g) => [...g.ids]);
}

/** SMCodex11e.eligible_targets: [] unless implemented and an SM army. */
export function eligibleTargets(env: HookEnv, strat: Dict, player: number, windowId: string, ctx: Dict): Dict[] {
  if (!SM_DISPATCHER.isImplemented(strat) || !isSmArmy(env.state, player)) return [];
  return SM_DISPATCHER.eligibleTargets(env, strat, player, windowId, ctx);
}

/** SMCodex11e.validate: {ok, reason}. */
export function validate(env: HookEnv, strat: Dict, player: number, targetUnitId: string, ctx: Dict): CodexValidation {
  const g = SM_DISPATCHER.groupFor(strat);
  if (g === null) return { ok: false, reason: `${gstr(strat?.name ?? '?')} is not registered in the Codex: Space Marines dispatcher` };
  if (!SM_DISPATCHER.isImplemented(strat)) return { ok: false, reason: `${gstr(strat?.name ?? '?')} is not yet mechanically implemented` };
  if (!isSmArmy(env.state, player)) return { ok: false, reason: `${gstr(strat?.name ?? '?')}: only a Space Marine army (Codex: Space Marines 11e) can use it` };
  return SM_DISPATCHER.validate(env, strat, player, targetUnitId, ctx);
}

/** SMCodex11e.apply: diffs, or {diffs, followup}. */
export function apply(env: HookEnv, strat: Dict, targetUnitId: string, ctx: Dict): CodexApplyResult {
  return SM_DISPATCHER.apply(env, strat, targetUnitId, ctx);
}

/**
 * SMCodex11e.player_has_window_stratagem: `player` has an implemented SM row
 * offered in `windowId` (StratagemManager.get_faction_stratagems_for_player).
 */
export function playerHasWindowStratagem(env: HookEnv, player: number, windowId: string): boolean {
  for (const s of getFactionStratagemsForPlayer(env.ctx, env.state, player)) {
    if (!SM_DISPATCHER.handles(s) || !SM_DISPATCHER.isImplemented(s)) continue;
    const windows = (isDict(s.timing) ? s.timing.windows : undefined) ?? [];
    if (Array.isArray(windows) && windows.map((w) => gstr(w)).includes(windowId)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Engine consumers (SMCodex11e.gd:276-440)
// ---------------------------------------------------------------------------

function consumers<K extends keyof SmCodexGroup>(method: K): SmCodexGroup[] {
  return SM_GROUPS.filter((g) => typeof g[method] === 'function');
}

export function modifyAp(env: HookEnv, ap: number, attacker: Dict, target: Dict): number {
  let out = ap;
  for (const g of consumers('modifyAp')) out = Math.trunc(Number(g.modifyAp!(env, out, attacker, target)));
  return out;
}

export function applyHitBits(env: HookEnv, bits: number, attacker: Dict, target: Dict, isMelee: boolean, ledger: unknown[]): number {
  let out = bits;
  for (const g of consumers('hitBits')) out = Math.trunc(Number(g.hitBits!(env, out, attacker, target, isMelee, ledger)));
  if (out !== bits) logInfo(env, `[SMCodex11e] hit roll (${isMelee ? 'melee' : 'ranged'}) ${gstr(attacker?.id ?? '?')} vs ${gstr(target?.id ?? '?')}: bits ${bits} -> ${out}`);
  return out;
}

export function applyWoundBits(env: HookEnv, bits: number, attacker: Dict, target: Dict, isMelee: boolean, ledger: unknown[]): number {
  let out = bits;
  for (const g of consumers('woundBits')) out = Math.trunc(Number(g.woundBits!(env, out, attacker, target, isMelee, ledger)));
  if (out !== bits) logInfo(env, `[SMCodex11e] wound roll (${isMelee ? 'melee' : 'ranged'}) ${gstr(attacker?.id ?? '?')} vs ${gstr(target?.id ?? '?')}: bits ${bits} -> ${out}`);
  return out;
}

export function ignoresBsWorsening(env: HookEnv, attacker: Dict, isMelee: boolean): boolean {
  for (const g of consumers('ignoresBsWorsening')) if (g.ignoresBsWorsening!(env, attacker, isMelee)) return true;
  return false;
}

/**
 * SMCodex11e.filter_hit_stack: remove the harmful BS / hit-roll entries of an
 * 11e hit ModifierStack (in place, like Godot) when the attacker ignores them.
 * Returns the removed sources.
 */
export function filterHitStack(env: HookEnv, attacker: Dict, stack: Dict | null, isMelee: boolean): string[] {
  const removed: string[] = [];
  if (stack === null || stack === undefined || !ignoresBsWorsening(env, attacker, isMelee)) return removed;
  const kept: unknown[] = [];
  for (const e of (stack.entries ?? []) as Dict[]) {
    const t = gstr(e.type ?? '');
    const v = Math.trunc(Number(e.value ?? 0));
    if ((t === 'bs' && v > 0) || (t === 'hit_roll' && v < 0)) removed.push(gstr(e.source ?? t));
    else kept.push(e);
  }
  stack.entries = kept;
  if (removed.length > 0) logInfo(env, `[SMCodex11e] MIGHT OF THE MACHINE SPIRIT: ignoring [${removed.map((r) => `"${r}"`).join(', ')}] for ${gstr(attacker?.id ?? '?')}`);
  return removed;
}

/** {lethal: source | "", sustained: int, strength: int, sources: []}. */
export function attackGrants(env: HookEnv, attacker: Dict, target: Dict, isMelee: boolean): Dict {
  const out: Dict = { lethal: '', sustained: 0, strength: 0, sources: [] };
  for (const g of consumers('attackGrants')) g.attackGrants!(env, out, attacker, target, isMelee);
  if (out.sources.length > 0) logInfo(env, `[SMCodex11e] ${isMelee ? 'melee' : 'ranged'} attack grants for ${gstr(attacker?.id ?? '?')} vs ${gstr(target?.id ?? '?')}: ${JSON.stringify(out)}`);
  return out;
}

export function fnpVsMortal(env: HookEnv, unit: Dict): number {
  let best = 0;
  for (const g of consumers('fnpVsMortal')) {
    const v = Math.trunc(Number(g.fnpVsMortal!(env, unit)));
    if (v > 0 && (best === 0 || v < best)) best = v;
  }
  return best;
}

export function onUnitHasAttacked(env: HookEnv, attackerUnitId: string): Change[] {
  if (attackerUnitId === '') return [];
  const out: Change[] = [];
  for (const g of consumers('onUnitHasAttacked')) out.push(...g.onUnitHasAttacked!(env, attackerUnitId));
  return out;
}

export function ignoresMovePenalties(env: HookEnv, unit: Dict): boolean {
  for (const g of consumers('ignoresMovePenalties')) if (g.ignoresMovePenalties!(env, unit)) return true;
  return false;
}

export function advanceRollSix(env: HookEnv, unitId: string): boolean {
  for (const g of consumers('advanceRollSix')) if (g.advanceRollSix!(env, unitId)) return true;
  return false;
}

export function disembarkWithin(env: HookEnv, unitId: string): boolean {
  for (const g of consumers('disembarkWithin')) if (g.disembarkWithin!(env, unitId)) return true;
  return false;
}

/** TransportManager.is_position_within_disembark_range widened to "within" for AGGRESSIVE DISEMBARKATION. */
export function disembarkRangeOk(env: HookEnv, unitId: string, rangeResult: Dict, setupRangeInches: number): boolean {
  if (Boolean(rangeResult?.within_range ?? false)) return true;
  if (!disembarkWithin(env, unitId)) return false;
  const d = rangeResult?.distance_inches;
  return (d === undefined || d === null ? Infinity : Number(d)) <= setupRangeInches + 0.01;
}

export function restrictFightCandidates(env: HookEnv, player: number, candidates: unknown[]): unknown[] {
  let out = candidates;
  for (const g of consumers('restrictFightCandidates')) out = g.restrictFightCandidates!(env, player, out);
  return out;
}


/** SMCodexACombat.FLAG_FOD_MODE (:101): the engine's Fight On Death mode key (FightPhase). */
const FOD_MODE_FLAG = 'ork11e_fod_mode';

export function isFodMode(mode: string): boolean {
  return mode === FOD_MODE_WORTHY;
}

export function fodRoll(_unitId: string, _modelIndex: number): Dict {
  return { mod: 0, note: '', pass: WORTHY_PASS };
}

// ---------------------------------------------------------------------------
// Registration (sources "SMCodex11e.<fn>")
// ---------------------------------------------------------------------------

export function registerSmCodex(codex: CodexHooks): CodexHooks {
  const S = 'SMCodex11e';
  const D = SM_DISPATCHER;
  codex.register('handles', (_env, strat) => D.handles(strat), `${S}.handles`);
  codex.register('is_implemented', (_env, strat) => D.isImplemented(strat), `${S}.is_implemented`);
  codex.register('eligible_targets', (env, strat, player, windowId, ctx) => (D.handles(strat) ? eligibleTargets(env, strat, player, windowId, ctx) : []), `${S}.eligible_targets`);
  codex.register('validate', (env, strat, player, target, ctx) => (D.handles(strat) ? (validate(env, strat, player, target, ctx) as Dict) : undefined), `${S}.validate`);
  codex.register('apply', (env, strat, target, ctx) => (D.handles(strat) ? (apply(env, strat, target, ctx) as never) : undefined), `${S}.apply`);
  codex.register('clear', (env, strat, unitId) => (D.handles(strat) ? D.clear(env, strat, unitId) : []), `${S}.clear`);
  codex.register('cp_cost_for', (_env, strat, ctx) => (D.handles(strat) ? D.cpCostFor(strat, ctx) : 0), `${S}.cp_cost_for`);
  codex.register('variant_label', (_env, strat, variantId) => (D.handles(strat) ? D.variantLabel(strat, variantId) : ''), `${S}.variant_label`);
  codex.register('allows_battle_shocked_target', (env, strat, ctx) => D.handles(strat) && D.allowsBattleShockedTarget(env, strat, ctx), `${S}.allows_battle_shocked_target`);
  codex.register('player_has_window_stratagem', (env, player, windowId) => playerHasWindowStratagem(env, player, windowId), `${S}.player_has_window_stratagem`);
  codex.register('modify_ap', (env, ap, a, t) => modifyAp(env, ap, a, t), `${S}.modify_ap`);
  codex.register('apply_hit_bits', (env, bits, a, t, m, l) => applyHitBits(env, bits, a, t, m, l), `${S}.apply_hit_bits`);
  codex.register('apply_wound_bits', (env, bits, a, t, m, l) => applyWoundBits(env, bits, a, t, m, l), `${S}.apply_wound_bits`);
  codex.register('ignores_bs_worsening', (env, a, m) => ignoresBsWorsening(env, a, m), `${S}.ignores_bs_worsening`);
  codex.register('filter_hit_stack', (env, a, stack, m) => filterHitStack(env, a, stack as Dict, m), `${S}.filter_hit_stack`);
  codex.register('attack_grants', (env, a, t, m) => attackGrants(env, a, t, m), `${S}.attack_grants`);
  codex.register('fnp_vs_mortal', (env, u) => fnpVsMortal(env, u), `${S}.fnp_vs_mortal`);
  codex.register('on_unit_has_attacked', (env, id) => onUnitHasAttacked(env, id), `${S}.on_unit_has_attacked`);
  codex.register('ignores_move_penalties', (env, u) => ignoresMovePenalties(env, u), `${S}.ignores_move_penalties`);
  codex.register('advance_roll_six', (env, id) => advanceRollSix(env, id), `${S}.advance_roll_six`);
  codex.register('disembark_range_ok', (env, id, rr, r) => disembarkRangeOk(env, id, rr, r), `${S}.disembark_range_ok`);
  codex.register('restrict_fight_candidates', (env, player, cands) => restrictFightCandidates(env, player, cands) as never, `${S}.restrict_fight_candidates`);
  codex.register('is_fod_mode', (_env, mode) => isFodMode(mode), `${S}.is_fod_mode`);
  // FightPhase.gd:3128-3137 calls each module's fod_roll only when that module's is_fod_mode(mode)
  // holds; on the one `first` hook, answer only for a unit in A WORTHY DEATH's mode (Z5).
  codex.register('fod_roll', (env, id, idx) => (isFodMode(gstr(env.state?.units?.[id]?.flags?.[FOD_MODE_FLAG] ?? '')) ? fodRoll(id, idx) : undefined), `${S}.fod_roll`);
  codex.register('on_action_begin', (env, actionType) => snareBaseline(env, actionType), `${S}.on_action_begin`);
  codex.register('on_action_applied', (env, phaseName) => snareDetect(env, phaseName), `${S}.on_action_applied`);
  return codex;
}
