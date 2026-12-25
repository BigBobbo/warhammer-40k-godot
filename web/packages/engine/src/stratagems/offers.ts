// Stratagem offers: the window offers the window queue and the AI read
// (StratagemManager.get_window_offers / get_all_window_offers, :1646-1772),
// get_available_stratagems_for_trigger (:1552) and the older reactive /
// proactive lists (get_reactive_stratagems_for_shooting / _fight,
// _get_faction_reactive_stratagems, get_proactive_stratagems_for_phase,
// :4565-4815).

import type { EngineContext } from '../engine/context.ts';
import { str as gdStr } from '../compat/format.ts';
import { unitMatchesTarget } from '../data/stratagems/index.ts';
import { fireOverwatchOfferTargets11e } from './core/overwatch.ts';
import {
  CORE_WINDOW_STRATAGEMS,
  activePlayer,
  currentPhase,
  env,
  get,
  getUnit,
  gdInt,
  has,
  isDict,
  phaseToString,
  playerCp,
  playerFactionStratagemIds,
  registry,
  resolveCoreId,
  unitDisplayName,
} from './registry.ts';
import type { Dict, State } from './registry.ts';
import { canUseStratagem, codexHandles } from './validate.ts';
import { cloneStructured } from '../core/structured-clone.ts';

/** One window offer ({stratagem_id, name, cp_cost, effect_text, type, targets}). */
export type Offer = Dict;

/** Godot's `ctx.duplicate(true)` + window_id. */
function windowCtx(ctx: Dict, windowId: string): Dict {
  const w: Dict = isDict(ctx) ? cloneStructured(ctx) : {};
  w.window_id = windowId;
  return w;
}

/**
 * StratagemManager.get_window_offers(player, window_id, ctx): the stratagems
 * `player` can use in that window now, each with its eligible targets (every
 * target re-checked with can_use_stratagem); the codex detachment-rule offers
 * are prepended (hook window_offers).
 */
export function getWindowOffers(ctx: EngineContext, state: State, player: number, windowId: string, wctxIn: Dict = {}): Offer[] {
  let offers: Offer[] = [];
  const wctx = windowCtx(wctxIn, windowId);
  const cp = playerCp(state, player);
  const reg = registry(ctx, state).stratagems;
  const ids = playerFactionStratagemIds(state, player).slice();
  for (const coreId of CORE_WINDOW_STRATAGEMS[windowId] ?? []) if (!ids.includes(coreId)) ids.push(coreId);
  const e = env(ctx, state);
  for (const sid of ids) {
    if (!has(reg, sid)) continue;
    const strat = reg[sid] as Dict;
    const windows = get<unknown[]>(get(strat, 'timing', {}), 'windows', []);
    if (!Array.isArray(windows) || windows.length === 0 || !windows.map((w) => gdStr(w)).includes(windowId)) continue;
    if (!get(strat, 'implemented', false)) continue;
    let candidates: unknown[] = [];
    if (codexHandles(ctx, state, strat)) {
      candidates = ctx.codex.concat('eligible_targets', e, strat, player, windowId, wctx) as unknown[];
    } else if (sid === 'fire_overwatch_11e') {
      const gate = canUseStratagem(ctx, state, player, sid, '', wctx);
      if (!gate.can_use && !(gate.reason.startsWith('Not enough CP') && ctx.codex.any('cp_discount_possible', e, player, sid)) && !ctx.codex.any('has_sentinel_holder', e, player)) continue;
      candidates = fireOverwatchOfferTargets11e(ctx, state, player);
    } else {
      const candIds: string[] = [];
      if (gdStr(get(wctx, 'unit_id', '')) !== '') candIds.push(gdStr(get(wctx, 'unit_id', '')));
      for (const tid of get<unknown[]>(wctx, 'target_unit_ids', [])) if (!candIds.includes(gdStr(tid))) candIds.push(gdStr(tid));
      for (const cid of candIds) {
        const cu = getUnit(state, cid);
        if (Object.keys(cu).length > 0 && gdInt(get(cu, 'owner', 0)) === player) candidates.push({ unit_id: cid, label: unitDisplayName(cu, cid) });
      }
    }
    const targets: Dict[] = [];
    for (const cand of candidates) {
      if (!isDict(cand)) continue;
      const tid = gdStr(get(cand, 'unit_id', ''));
      if (!canUseStratagem(ctx, state, player, sid, tid, wctx).can_use) continue;
      const entry: Dict = cloneStructured(cand);
      if (has(entry, 'variants')) entry.variants = get<Dict[]>(entry, 'variants', []).filter((v) => cp >= gdInt(get(v, 'cp_cost', get(strat, 'cp_cost', 1))));
      targets.push(entry);
    }
    if (targets.length === 0) continue;
    offers.push({
      stratagem_id: sid,
      name: gdStr(get(strat, 'name', sid)),
      cp_cost: gdInt(get(strat, 'cp_cost', 1)),
      effect_text: gdStr(get(strat, 'effect_text', get(strat, 'description', ''))),
      type: gdStr(get(strat, 'type', '')),
      targets,
    });
  }
  // Codex detachment-rule / enhancement offers (StratagemManager.gd:1734-1743): each
  // module's list is PREPENDED in turn (Ork, Custodes, SW, SM A, SM B), so the last
  // module's offers come first. Only the detachment modules: the window_offers hook
  // name is shared with the datasheet-ability (get_all_window_offers) and ka'tah sites.
  for (const script of DETACHMENT_OFFER_SCRIPTS) {
    const rule = ctx.codex.concatOf('window_offers', [script], e, player, windowId, wctx) as Offer[];
    if (rule.length > 0) offers = [...rule, ...offers];
  }
  return offers;
}

/**
 * StratagemManager.get_all_window_offers: the window stratagems, then the
 * activated datasheet abilities offered in that window (codex hook window_offers;
 * none for a codex-free army). See README: the window_offers hook name is shared
 * by the detachment, ability and ka'tah sites.
 */
export function getAllWindowOffers(ctx: EngineContext, state: State, player: number, windowId: string, wctxIn: Dict = {}): Offer[] {
  const offers = getWindowOffers(ctx, state, player, windowId, wctxIn);
  // StratagemManager.gd:1756-1768: the datasheet-ability modules' offers, appended in this order.
  const wctx: Dict = { ...JSON.parse(JSON.stringify(wctxIn)), window_id: windowId };
  const abil = ctx.codex.concatOf('window_offers', ABILITY_OFFER_SCRIPTS, env(ctx, state), player, windowId, wctx) as Offer[];
  if (abil.length > 0) ctx.logger.info(`StratagemManager: get_all_window_offers(P${player}, ${windowId}) + ${abil.length} datasheet ability offer(s)`);
  return [...offers, ...abil];
}

/** The detachment modules get_window_offers asks, in Godot's call order (StratagemManager.gd:1735-1743). */
const DETACHMENT_OFFER_SCRIPTS: readonly string[] = ['OrkDetachments11e', 'CustodesDetachments', 'SWDetachments11e', 'SMDetachmentsA', 'SMDetachmentsB'];
/** The datasheet-ability modules get_all_window_offers asks, in Godot's order (StratagemManager.gd:1758-1763). */
const ABILITY_OFFER_SCRIPTS: readonly string[] = ['OrkAbilities11e', 'CustodesAbilities', 'SWAbilities11e', 'SMAbilitiesB', 'SMAbilitiesC', 'SMAbilitiesA'];

/** StratagemManager.get_available_stratagems_for_trigger(player, trigger, context). */
export function getAvailableStratagemsForTrigger(ctx: EngineContext, state: State, player: number, trigger: string, context: Dict = {}): Dict[] {
  const out: Dict[] = [];
  const reg = registry(ctx, state).stratagems;
  for (const sid of Object.keys(reg)) {
    const strat = reg[sid] as Dict;
    const timing = get<Dict>(strat, 'timing', {});
    if (timing.trigger !== trigger) continue;
    const yours = player === activePlayer(state);
    if (timing.turn === 'your' && !yours) continue;
    if (timing.turn === 'opponent' && yours) continue;
    const name = phaseToString(currentPhase(state));
    const ph = gdStr(timing.phase);
    if (ph !== 'any' && ph !== name) {
      if (ph.includes('_or_')) {
        if (!ph.split('_or_').includes(name)) continue;
      } else continue;
    }
    if (canUseStratagem(ctx, state, player, sid, gdStr(get(context, 'target_unit_id', '')), context).can_use) out.push(strat);
  }
  return out;
}

/** {stratagem, eligible_units[, window_id, window_ctx, offer]} rows of the reactive / proactive lists. */
export type ReactiveRow = Dict;

function keywordIn(unit: Dict, kw: string): boolean {
  for (const k of get<unknown[]>(get(unit, 'meta', {}), 'keywords', [])) if (gdStr(k).toUpperCase() === kw) return true;
  return false;
}

/**
 * StratagemManager.get_reactive_stratagems_for_shooting(defender, target_ids, window_ctx):
 * GO TO GROUND (retired at 11e: refused), SMOKESCREEN (11e), the faction
 * after_target_selected rows, then the enemy_targets_unit_shooting window offers.
 */
export function getReactiveStratagemsForShooting(ctx: EngineContext, state: State, defender: number, targetUnitIds: string[], windowCtxIn: Dict = {}): ReactiveRow[] {
  const out: ReactiveRow[] = [];
  const reg = registry(ctx, state).stratagems;
  const owned = (id: string): Dict | null => {
    const u = getUnit(state, id);
    return Object.keys(u).length > 0 && get(u, 'owner', 0) == defender ? u : null;
  };
  const gtg = targetUnitIds.filter((id) => {
    const u = owned(id);
    return u !== null && keywordIn(u, 'INFANTRY');
  });
  if (gtg.length > 0 && canUseStratagem(ctx, state, defender, 'go_to_ground').can_use) out.push({ stratagem: reg.go_to_ground, eligible_units: gtg });
  const smoke = targetUnitIds.filter((id) => {
    const u = owned(id);
    return u !== null && keywordIn(u, 'SMOKE');
  });
  if (smoke.length > 0 && canUseStratagem(ctx, state, defender, 'smokescreen').can_use) out.push({ stratagem: reg[resolveCoreId(ctx, state, 'smokescreen')], eligible_units: smoke });
  out.push(...getFactionReactiveStratagems(ctx, state, defender, targetUnitIds, 'after_target_selected', 'shooting'));
  const wctx: Dict = isDict(windowCtxIn) ? cloneStructured(windowCtxIn) : {};
  wctx.phase = 'shooting';
  wctx.target_unit_ids = targetUnitIds.slice();
  const swCtx: Dict = cloneStructured(wctx);
  swCtx.window_id = 'enemy_targets_unit_shooting';
  const offers = [
    ...getWindowOffers(ctx, state, defender, 'enemy_targets_unit_shooting', wctx),
    // StratagemManager.gd:4643-4644: SWAbilities11e + SMAbilitiesA only (the shared window_offers name).
    ...(ctx.codex.concatOf('window_offers', ['SWAbilities11e', 'SMAbilitiesA'], env(ctx, state), defender, 'enemy_targets_unit_shooting', swCtx) as Offer[]),
  ];
  for (const offer of offers) {
    const units = get<Dict[]>(offer, 'targets', []).map((t) => gdStr(get(t, 'unit_id', '')));
    const sid = gdStr(offer.stratagem_id);
    out.push({
      stratagem: has(reg, sid)
        ? reg[sid]
        : {
            id: sid,
            name: gdStr(get(offer, 'name', sid)),
            cp_cost: gdInt(get(offer, 'cp_cost', 0)),
            type: gdStr(get(offer, 'type', '')),
            description: gdStr(get(offer, 'effect_text', '')),
            effect_text: gdStr(get(offer, 'effect_text', '')),
            rule: true,
            timing: { windows: ['enemy_targets_unit_shooting'] },
          },
      eligible_units: units,
      window_id: 'enemy_targets_unit_shooting',
      window_ctx: wctx,
      offer,
    });
  }
  return out;
}

/** StratagemManager._get_faction_reactive_stratagems(defender, target_ids, trigger, phase). */
export function getFactionReactiveStratagems(ctx: EngineContext, state: State, defender: number, targetUnitIds: string[], trigger: string, phase: string): ReactiveRow[] {
  const out: ReactiveRow[] = [];
  const reg = registry(ctx, state).stratagems;
  for (const sid of playerFactionStratagemIds(state, defender)) {
    if (!has(reg, sid)) continue;
    const strat = reg[sid] as Dict;
    if (!get(strat, 'implemented', false)) continue;
    const timing = get<Dict>(strat, 'timing', {});
    if (get(timing, 'trigger', '') !== trigger) continue;
    if (get(timing, 'turn', '') !== 'opponent' && get(timing, 'turn', '') !== 'either') continue;
    const sp = gdStr(get(timing, 'phase', ''));
    if (sp !== 'any' && sp !== phase) {
      if (sp.includes('_or_')) {
        if (!sp.split('_or_').includes(phase)) continue;
      } else continue;
    }
    if (!canUseStratagem(ctx, state, defender, sid).can_use) continue;
    const eligible: string[] = [];
    for (const uid of targetUnitIds) {
      const u = getUnit(state, uid);
      if (Object.keys(u).length === 0 || get(u, 'owner', 0) != defender) continue;
      if (get(get(u, 'flags', {}), 'battle_shocked', false)) continue;
      if (unitMatchesTarget(u, get(strat, 'target', {}), { is_target_of_attack: true })) eligible.push(uid);
    }
    if (eligible.length > 0) out.push({ stratagem: strat, eligible_units: eligible });
  }
  return out;
}

/** StratagemManager.get_reactive_stratagems_for_fight. */
export function getReactiveStratagemsForFight(ctx: EngineContext, state: State, defender: number, targetUnitIds: string[]): ReactiveRow[] {
  return [
    ...getFactionReactiveStratagems(ctx, state, defender, targetUnitIds, 'after_target_selected', 'fight'),
    ...getFactionReactiveStratagems(ctx, state, defender, targetUnitIds, 'after_target_selected', 'shooting_or_fight'),
  ];
}

/** StratagemManager.get_proactive_stratagems_for_phase(player, phase, available_units). */
export function getProactiveStratagemsForPhase(ctx: EngineContext, state: State, player: number, phase: string, availableUnits: string[]): ReactiveRow[] {
  const out: ReactiveRow[] = [];
  const trigger = phase === 'shooting' ? 'shooter_selected' : phase === 'fight' ? 'fighter_selected' : '';
  if (trigger === '') return out;
  const reg = registry(ctx, state).stratagems;
  for (const sid of playerFactionStratagemIds(state, player)) {
    if (!has(reg, sid)) continue;
    const strat = reg[sid] as Dict;
    if (!get(strat, 'implemented', false)) continue;
    const timing = get<Dict>(strat, 'timing', {});
    if (get(timing, 'trigger', '') !== trigger) continue;
    if (get(timing, 'turn', '') !== 'your' && get(timing, 'turn', '') !== 'either') continue;
    const sp = gdStr(get(timing, 'phase', ''));
    if (sp !== 'any' && sp !== phase) {
      if (sp.includes('_or_')) {
        if (!sp.split('_or_').includes(phase)) continue;
      } else continue;
    }
    if (!canUseStratagem(ctx, state, player, sid).can_use) continue;
    const eligible: string[] = [];
    for (const uid of availableUnits) {
      const u = getUnit(state, uid);
      if (Object.keys(u).length === 0 || get(u, 'owner', 0) != player) continue;
      if (get(get(u, 'flags', {}), 'battle_shocked', false)) continue;
      if (unitMatchesTarget(u, get(strat, 'target', {}))) eligible.push(uid);
    }
    if (eligible.length > 0) out.push({ stratagem: strat, eligible_units: eligible });
  }
  return out;
}
