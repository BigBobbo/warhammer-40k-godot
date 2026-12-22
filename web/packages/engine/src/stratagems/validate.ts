// StratagemManager validation: can_use_stratagem (StratagemManager.gd:951-1208),
// _attached_unit_member_ids (:1210), _check_usage_restriction (:1228), the CP
// cost (_base_cp_cost :1624, the per-target discounts :1003-1028,
// get_lord_of_deceit_cp_increase :869, preview_cp_cost :108).
//
// Codex call sites go through ctx.codex hooks (src/codex/hooks.ts) under their
// Godot names; with nothing registered each returns its neutral value (the
// codex-free army). The per-module CP discounts are one hook per Godot module
// (gen-codex-hooks SPLITS: stratagem_cp_discount = Orks, sw_ability_ /
// sw_detachment_ / sm_detachment_ / sm_ability_c_ / sm_ability_a_cp_discount);
// stratagem_override is one first-applies chain.

import type { EngineContext } from '../engine/context.ts';
import { stampSafeView } from '../data/loadout/view.ts';
import { str as gdStr } from '../compat/format.ts';
import { attachedUnitComponentIds, isAttachedCharacter } from '../rules/attached.ts';
import { unitMatchesTarget } from '../data/stratagems/index.ts';
import { UnitStatus } from '../state/schema.ts';
import { stratagemRules, isAttachedUnitEngaged } from './deps.ts';
import type { StratagemRules } from './deps.ts';
import {
  activePlayer,
  battleRound,
  currentPhase,
  env,
  get,
  getStratagemOwner,
  getUnit,
  gdInt,
  has,
  isDict,
  isFactionStratagem,
  phaseToString,
  playerCp,
  registry,
  resolveCoreId,
  usageHistory,
  windowWhenText,
} from './registry.ts';
import type { Dict, State } from './registry.ts';

export interface CanUse {
  can_use: boolean;
  reason: string;
}

const ok = (): CanUse => ({ can_use: true, reason: '' });
const no = (reason: string): CanUse => ({ can_use: false, reason });

/** A codex row of Stratagems.csv: its effects are the single marker {"type": "custom:<codex>"} (ork11e, custodes11e, sw11e, sm11e). */
export function isCodexMarkerRow(strat: Dict): boolean {
  const effects = get<unknown>(strat, 'effects', []);
  if (!Array.isArray(effects) || effects.length === 0 || !isDict(effects[0])) return false;
  return gdStr(get(effects[0], 'type', '')).startsWith('custom:');
}

/**
 * StratagemManager.codex_for(strat) != null: a codex dispatcher owns the row
 * (hooks `handles`). A marker row with no dispatcher registered (Phase 3 not
 * ported) is still a codex row: its hooks answer neutrally (no targets, not
 * valid), it never falls into the generic faction-row path.
 */
export function codexHandles(ctx: EngineContext, state: State, strat: Dict): boolean {
  return ctx.codex.any('handles', env(ctx, state), strat) || isCodexMarkerRow(strat);
}

/** StratagemManager._base_cp_cost: the codex price (cp_cost_for) for codex rows, else int(cp_cost) (default 1). */
export function baseCpCost(ctx: EngineContext, state: State, strat: Dict, context: Dict): number {
  if (codexHandles(ctx, state, strat)) return ctx.codex.sum('cp_cost_for', env(ctx, state), strat, isDict(context) ? context : {});
  return gdInt(get(strat, 'cp_cost', 1));
}

/** {applies, cost_delta?, source?, …} of StratagemManager._cus11e_stratagem_override (hook sites :82-92). */
export function codexStratagemOverride(ctx: EngineContext, state: State, player: number, stratagemId: string, targetUnitId: string): Dict {
  if (targetUnitId === '') return { applies: false };
  const e = env(ctx, state);
  // CustodesDetachments.enh().stratagem_override, then SWDetachments11e, SMAbilitiesC, SMAbilitiesA (one hook name).
  const ov = ctx.codex.first('stratagem_override', e, player, stratagemId, targetUnitId) as Dict | undefined;
  return isDict(ov) ? ov : { applies: false };
}

/** {discount, source, …} of StratagemManager._sw11e_cp_discount (SWDetachments11e Countercharge), {} when none. */
export function swCpDiscount(ctx: EngineContext, state: State, player: number, stratagemId: string, targetUnitId: string): Dict {
  if (targetUnitId === '') return {};
  const d = ctx.codex.first('sw_detachment_cp_discount', env(ctx, state), player, stratagemId, targetUnitId) as Dict | undefined;
  return isDict(d) ? d : {};
}

/** {discount, source, player, target} of SMDetachmentsB.stratagem_cp_discount (Laurels of Vigilance), {} when none. */
export function smLaurelsDiscount(ctx: EngineContext, state: State, player: number, stratagemId: string, targetUnitId: string): Dict {
  const d = ctx.codex.first('sm_detachment_cp_discount', env(ctx, state), player, stratagemId, targetUnitId) as Dict | undefined;
  return isDict(d) ? d : {};
}

/**
 * The per-module numeric discounts, each its own hook (gen-codex-hooks SPLITS; Godot calls
 * each module at its own site): Ork TRAMPLASQUIG (name, target), SW ANCIENT TACTICIAN
 * (player, target), SM Honour or Death / Teleport Homer (player, id, target). 0 = none.
 */
export function orkCpDiscount(ctx: EngineContext, state: State, stratName: string, targetUnitId: string): number {
  return gdInt(ctx.codex.sum('stratagem_cp_discount', env(ctx, state), stratName, targetUnitId));
}
export function swAbilityCpDiscount(ctx: EngineContext, state: State, player: number, targetUnitId: string): number {
  return gdInt(ctx.codex.sum('sw_ability_cp_discount', env(ctx, state), player, targetUnitId));
}
export function smHonourOrDeathDiscount(ctx: EngineContext, state: State, player: number, stratagemId: string, targetUnitId: string): number {
  return gdInt(ctx.codex.sum('sm_ability_c_cp_discount', env(ctx, state), player, stratagemId, targetUnitId));
}
export function smTeleportHomerDiscount(ctx: EngineContext, state: State, player: number, stratagemId: string, targetUnitId: string): number {
  return gdInt(ctx.codex.sum('sm_ability_a_cp_discount', env(ctx, state), player, stratagemId, targetUnitId));
}

/** StratagemManager.get_lord_of_deceit_cp_increase: +1 if the target is within 12" of an enemy unit with "Lord of Deceit". */
export function lordOfDeceitCpIncrease(state: State, player: number, targetUnitId: string): number {
  const units = state.units ?? {};
  const target = getUnit(state, targetUnitId);
  if (Object.keys(target).length === 0) return 0;
  if (get(target, 'owner', -1) != player) return 0;
  for (const uid of Object.keys(units)) {
    const unit = units[uid] as Dict;
    if (get(unit, 'owner', -1) == player) continue;
    let aura = false;
    for (const a of get<unknown[]>(get(unit, 'meta', {}), 'abilities', [])) {
      const n = isDict(a) ? gdStr(get(a, 'name', '')) : gdStr(a);
      if (n.includes('Lord of Deceit')) {
        aura = true;
        break;
      }
    }
    if (!aura) continue;
    if (!get<Dict[]>(unit, 'models', []).some((m) => get(m, 'alive', true))) continue;
    let min = Infinity;
    for (const tm of get<Dict[]>(target, 'models', [])) {
      if (!get(tm, 'alive', true)) continue;
      const tp = get<Dict>(tm, 'position', {}) ?? {};
      const tx = Number(get(tp, 'x', 0));
      const ty = Number(get(tp, 'y', 0));
      for (const am of get<Dict[]>(unit, 'models', [])) {
        if (!get(am, 'alive', true)) continue;
        const ap = get<Dict>(am, 'position', {}) ?? {};
        const dx = tx - Number(get(ap, 'x', 0));
        const dy = ty - Number(get(ap, 'y', 0));
        const d = Math.sqrt(dx * dx + dy * dy) / 40.0;
        if (d < min) min = d;
      }
    }
    if (min <= 12.0) return 1;
  }
  return 0;
}

/**
 * The CP a use would cost (can_use_stratagem :1001-1028, in Godot's order) and
 * whether Swift Ruin / a codex override applied (they lift the once-per-phase cap).
 */
export function effectiveCost(ctx: EngineContext, state: State, player: number, stratagemId: string, strat: Dict, targetUnitId: string, context: Dict): { cost: number; swiftRuin: boolean; override: Dict } {
  const e = env(ctx, state);
  let cost = baseCpCost(ctx, state, strat, context);
  const swiftRuin = ctx.codex.any('swift_ruin_applies', e, player, strat, targetUnitId);
  if (swiftRuin && cost > 0) cost = Math.max(cost - 1, 0);
  if (targetUnitId !== '' && cost > 0) cost = Math.max(cost - orkCpDiscount(ctx, state, gdStr(get(strat, 'name', '')), targetUnitId), 0); // OrkAbilities (name, target) :1010
  if (targetUnitId !== '' && cost > 0) cost = Math.max(cost - swAbilityCpDiscount(ctx, state, player, targetUnitId), 0); // SWAbilities (player, target) :1013
  if (targetUnitId !== '') cost += lordOfDeceitCpIncrease(state, player, targetUnitId);
  const override = codexStratagemOverride(ctx, state, player, stratagemId, targetUnitId);
  cost = Math.max(0, cost + gdInt(get(override, 'cost_delta', 0)));
  cost = Math.max(0, cost - gdInt(get(swCpDiscount(ctx, state, player, stratagemId, targetUnitId), 'discount', 0)));
  cost = Math.max(0, cost - gdInt(get(smLaurelsDiscount(ctx, state, player, stratagemId, targetUnitId), 'discount', 0))); // SMDetachmentsB Laurels of Vigilance :1024
  cost = Math.max(0, cost - smHonourOrDeathDiscount(ctx, state, player, stratagemId, targetUnitId)); // SMAbilitiesC Honour or Death :1026
  cost = Math.max(0, cost - smTeleportHomerDiscount(ctx, state, player, stratagemId, targetUnitId)); // SMAbilitiesA Teleport Homer :1028
  return { cost, swiftRuin, override };
}

/** StratagemManager.preview_cp_cost(player, id, target): base cost and the per-target codex discounts. */
export function previewCpCost(ctx: EngineContext, state: State, player: number, stratagemId: string, targetUnitId = ''): number {
  const sid = resolveCoreId(ctx, state, stratagemId);
  const strat = get<Dict | null>(registry(ctx, state).stratagems, sid, null);
  if (strat === null) return 0;
  let cost = baseCpCost(ctx, state, strat, {});
  cost = Math.max(0, cost + gdInt(get(codexStratagemOverride(ctx, state, player, sid, targetUnitId), 'cost_delta', 0)));
  cost = Math.max(0, cost - gdInt(get(swCpDiscount(ctx, state, player, sid, targetUnitId), 'discount', 0)));
  cost = Math.max(0, cost - gdInt(get(smLaurelsDiscount(ctx, state, player, sid, targetUnitId), 'discount', 0))); // :115 Laurels of Vigilance
  cost = Math.max(0, cost - smHonourOrDeathDiscount(ctx, state, player, sid, targetUnitId)); // :116 Honour or Death
  cost = Math.max(0, cost - smTeleportHomerDiscount(ctx, state, player, sid, targetUnitId)); // :117 Teleport Homer
  return cost;
}

/** StratagemManager._attached_unit_member_ids: the unit, its bodyguard, and the bodyguard's attached characters. */
export function attachedUnitMemberIds(state: State, unitId: string): string[] {
  const ids = [unitId];
  const unit = getUnit(state, unitId);
  if (Object.keys(unit).length === 0) return ids;
  let bodyguardId = unitId;
  const attachedTo = get<unknown>(unit, 'attached_to', null);
  if (attachedTo !== null && attachedTo !== undefined && gdStr(attachedTo) !== '') {
    bodyguardId = gdStr(attachedTo);
    if (!ids.includes(bodyguardId)) ids.push(bodyguardId);
  }
  const bodyguard = getUnit(state, bodyguardId);
  if (Object.keys(bodyguard).length > 0) {
    for (const c of get<unknown[]>(get(bodyguard, 'attachment_data', {}), 'attached_characters', [])) if (!ids.includes(gdStr(c))) ids.push(gdStr(c));
  }
  return ids;
}

/**
 * StratagemManager._check_usage_restriction: not_battle_round, then the
 * explicit once_per cap, else (11e 15.01) once per phase. A phase instance is
 * (battle round, active player, phase); records without active_player count
 * as "this turn" (old saves).
 */
export function checkUsageRestriction(state: State, player: number, stratagemId: string, strat: Dict, ignoreOncePer = false): CanUse {
  const name = gdStr(get(strat, 'name', ''));
  const restrictions = get<Dict>(strat, 'restrictions', {});
  const blocked = gdInt(get(restrictions, 'not_battle_round', 0));
  if (blocked > 0 && battleRound(state) == blocked) return no(`${name} cannot be used during battle round ${blocked}`);
  if (ignoreOncePer) return ok();
  let restriction = get<unknown>(restrictions, 'once_per', null);
  if (restriction === null || restriction === undefined) restriction = 'phase';
  const history = usageHistory(state, player);
  const turn = battleRound(state);
  const phase = currentPhase(state);
  const active = activePlayer(state);
  const sameActive = (u: Dict): boolean => gdInt(get(u, 'active_player', active)) === active;
  switch (restriction) {
    case 'battle':
      for (const u of history) if (u.stratagem_id === stratagemId) return no(`${name} can only be used once per battle`);
      break;
    case 'turn':
      for (const u of history) if (u.stratagem_id === stratagemId && u.turn == turn && sameActive(u)) return no(`${name} can only be used once per turn`);
      break;
    case 'phase':
      for (const u of history) {
        if (get(u, 'cus11e_swift_ruin', false) || get(u, 'cus11e_free_use', false)) continue;
        if (u.stratagem_id === stratagemId && u.turn == turn && u.phase == phase && sameActive(u)) return no(`${name} can only be used once per phase`);
      }
      break;
  }
  return ok();
}

/**
 * StratagemManager.can_use_stratagem(player, id, target, context) -> {can_use, reason},
 * the 11e path (GameConstants.edition == 11; the 10e-only branches never run).
 */
export function canUseStratagem(ctx: EngineContext, state: State, player: number, stratagemIdIn: string, targetUnitId = '', context: Dict = {}): CanUse {
  const e = env(ctx, state);
  // Datasheet-ability cards with no stratagem row (SW / SM B / SM C / SM A: one hook name).
  if (ctx.codex.any('handles_id', e, stratagemIdIn)) {
    const r = ctx.codex.first('can_use', e, player, stratagemIdIn, targetUnitId, context) as Dict | undefined;
    return isDict(r) ? { can_use: !!r.can_use, reason: gdStr(get(r, 'reason', '')) } : no('');
  }
  const stratagemId = resolveCoreId(ctx, state, stratagemIdIn);
  const reg = registry(ctx, state).stratagems;
  if (!has(reg, stratagemId)) return no(`Unknown stratagem: ${stratagemId}`);
  const strat = reg[stratagemId] as Dict;
  const sname = gdStr(get(strat, 'name', ''));

  // ISS-056 edition gates (the JS engine is edition 11).
  if (gdInt(get(strat, 'edition', 0)) > ctx.edition) return no(`${sname} requires edition ${gdInt(strat.edition)}`);
  if (has(strat, 'edition_max') && ctx.edition > gdInt(strat.edition_max)) return no(`${sname} was retired — use the 11e core set`);

  if (isFactionStratagem(stratagemId)) {
    const owner = getStratagemOwner(state, stratagemId);
    if (owner === 0) return no(`${gdStr(get(strat, 'name', stratagemId))} is not a stratagem of either army`);
    if (owner !== player) return no(`This stratagem belongs to player ${owner}`);
    if (!get(strat, 'implemented', false)) return no(`${sname} is not yet mechanically implemented`);
  }

  const windows = get<unknown[]>(get(strat, 'timing', {}), 'windows', []);
  if (Array.isArray(windows) && windows.length > 0) {
    const w = gdStr(get(context, 'window_id', ''));
    if (w === '' || !windows.map((x) => gdStr(x)).includes(w)) return no(`Offered automatically when ${windowWhenText(windows)}`);
  }

  const { cost, swiftRuin, override } = effectiveCost(ctx, state, player, stratagemId, strat, targetUnitId, context);
  const cp = playerCp(state, player);
  if (cp < cost) return no(`Not enough CP (need ${cost}, have ${cp})`);

  const restriction = checkUsageRestriction(state, player, stratagemId, strat, !!get(override, 'applies', false) || swiftRuin);
  if (!restriction.can_use) return restriction;

  if (targetUnitId !== '') {
    const turn = battleRound(state);
    const phase = currentPhase(state);
    const active = activePlayer(state);
    const same = attachedUnitMemberIds(state, targetUnitId);
    for (const u of usageHistory(state, player)) {
      if (same.includes(gdStr(get(u, 'target_unit_id', ''))) && get<unknown>(u, 'turn', -1) == turn && get<unknown>(u, 'phase', -1) == phase && gdInt(get(u, 'active_player', active)) === active) {
        return no('That unit has already been targeted by a stratagem this phase (11e core rules 15.01)');
      }
    }
  }

  // P1-59 out-of-phase restriction (state.phase_state.stratagem; Godot did not save it).
  const oop = get<Dict>(state.phase_state ?? {}, 'stratagem', {});
  if (get(oop, '_out_of_phase_action_active', false) && !get(context, 'bypass_out_of_phase_check', false)) {
    if (!stratagemId.startsWith('fire_overwatch')) {
      const sp = get(get(strat, 'timing', {}), 'phase', '');
      if (sp !== 'any') return no(`Cannot use ${gdStr(get(strat, 'name', stratagemId))} during an out-of-phase action (e.g. Fire Overwatch)`);
    }
  }

  // GODOT DEFECT (copied, .llm/godot-defects-copied.md D-STRAT-1): the INSANE BRAVERY
  // exemptions below compare the literal 10e id "insane_bravery", but the id
  // was already resolved to insane_bravery_11e, so at 11e INSANE BRAVERY can
  // neither target nor be used by a battle-shocked unit.
  const handled = codexHandles(ctx, state, strat);
  const allowsShocked = handled && ctx.codex.any('allows_battle_shocked_target', e, strat, context);
  if (targetUnitId !== '' && stratagemId !== 'insane_bravery' && !allowsShocked) {
    const unit = getUnit(state, targetUnitId);
    if (Object.keys(unit).length > 0 && get(get(unit, 'flags', {}), 'battle_shocked', false)) return no('Battle-shocked units cannot be targeted by Stratagems');
  }
  const sourceUnitId = gdStr(get(context, 'source_unit_id', ''));
  if (sourceUnitId !== '' && stratagemId !== 'insane_bravery') {
    const src = getUnit(state, sourceUnitId);
    if (Object.keys(src).length > 0 && get(get(src, 'flags', {}), 'battle_shocked', false)) return no('Battle-shocked units cannot use Stratagems');
  }

  if (stratagemId === 'fire_overwatch_11e' && targetUnitId !== '') {
    const rules = stratagemRules(ctx);
    // StratagemManager.can_use_stratagem: `fo_board = GameState.create_snapshot()` (a deep copy):
    // the queries' lazy loadout stamping (RulesEngine._ensure_loadout_resolved) stays off the live state
    // (a stamp-safe view: unstamped units copied, the rest shared — the same result).
    const foBoard = stampSafeView(state);
    const reason = fireOverwatchShooterReason11e(ctx, foBoard, rules, player, targetUnitId);
    if (reason !== '') return no(`FIRE OVERWATCH: ${reason}`);
    const secondary = isDict(context) ? gdStr(get(context, 'secondary_id', '')) : '';
    if (secondary !== '') {
      const legal = rules.snap_shooting_targets_11e(targetUnitId, foBoard).some((t) => gdStr(t.unit_id) === secondary);
      if (!legal) return no(`FIRE OVERWATCH: ${secondary} is not a legal snap-shooting target for ${targetUnitId} (15.09: one visible enemy unit within 24" that is an eligible target)`);
    }
  }

  // ROLLING LOOT-HEAP / DECK FRAGGERS / KRUMP AND RUN / GILDED CHAMPION: 10e
  // name-keyed checks for non-codex rows. At 11e every Ork / Custodes row is a
  // codex row, so they are unreachable for the shipped armies; a row of
  // another faction with one of these names would need them.
  const upper = sname.toUpperCase();
  if (targetUnitId !== '' && (upper === 'ROLLING LOOT-HEAP' || upper === 'DECK FRAGGERS' || upper === 'KRUMP AND RUN' || (upper === 'GILDED CHAMPION' && !handled))) {
    throw new Error(`stratagems: 10e name-keyed validation for ${sname} is not ported (11e only, plan §10.1)`);
  }

  if (handled) {
    const r = ctx.codex.first('validate', e, strat, player, targetUnitId, context) as Dict | undefined;
    if (!isDict(r) || !get(r, 'ok', false)) return no(gdStr(get(r ?? {}, 'reason', `${gdStr(get(strat, 'name', stratagemId))} cannot be used now`)));
  } else if (targetUnitId !== '' && isFactionStratagem(stratagemId)) {
    const target = get<Dict>(strat, 'target', {});
    const conditions = get<string[]>(target, 'conditions', []);
    const unit = getUnit(state, targetUnitId);
    if (Object.keys(unit).length > 0 && conditions.length > 0) {
      const cctx: Dict = isDict(context) ? structuredClone(context) : {};
      if (!has(cctx, 'is_target_of_attack')) cctx.is_target_of_attack = true;
      let check = unit;
      if (conditions.includes('in_engagement_range') || conditions.includes('not_in_engagement_range')) {
        const live = stratagemRules(ctx).is_unit_engaged(targetUnitId, state);
        cctx.in_engagement_range = live;
        check = { ...unit, flags: { ...get<Dict>(unit, 'flags', {}), in_engagement: live } };
      }
      if (!unitMatchesTarget(check, target, cctx)) return no(`${gdStr(get(strat, 'name', stratagemId))} cannot target that unit (target conditions not met)`);
    }
  }

  if (!get(context, 'bypass_phase_check', false)) {
    const timing = get<Dict>(strat, 'timing', {});
    const turn = get(timing, 'turn', 'either');
    const nm = gdStr(get(strat, 'name', stratagemId));
    if (turn !== 'either') {
      const yours = player === activePlayer(state);
      if (turn === 'your' && !yours) return no(`${nm} can only be used on your turn`);
      if (turn === 'opponent' && yours) return no(`${nm} can only be used on your opponent's turn`);
    }
    const sp = gdStr(get(timing, 'phase', 'any'));
    if (sp !== 'any') {
      const cur = phaseToString(currentPhase(state));
      let match = sp === cur;
      if (!match && sp.includes('_or_')) match = sp.split('_or_').includes(cur);
      if (!match) return no(`${nm} can only be used during the ${sp.replaceAll('_or_', ' or ').replaceAll('_', ' ')} phase`);
    }
  }
  return ok();
}

/**
 * StratagemManager.fire_overwatch_shooter_reason_11e (15.08 TARGET): "" when
 * `unitId` may be targeted, else the reason. cheapOnly skips the engagement
 * and ranged-weapon scans (the offer builder asks again in full).
 */
export function fireOverwatchShooterReason11e(ctx: EngineContext, state: State, rules: StratagemRules, player: number, unitId: string, cheapOnly = false): string {
  const units = state.units ?? {};
  const unit = get<Dict>(units, unitId, {});
  if (Object.keys(unit).length === 0) return `unit ${unitId} not found`;
  if (gdInt(get(unit, 'owner', 0)) !== player) return `${unitId} is not your unit`;
  if (isAttachedCharacter(unitId, state)) return `${unitId} is part of an Attached unit — its bodyguard's row is the unit (19.01)`;
  for (const gid of attachedUnitComponentIds(unitId, state)) {
    const m = get<Dict>(units, String(gid), {});
    if (get(get(m, 'flags', {}), 'battle_shocked', false)) return 'battle-shocked units cannot be targeted with stratagems';
    const emb = get<unknown>(m, 'embarked_in', null);
    if (emb !== null && emb !== undefined) return 'embarked units are not on the battlefield';
    for (const kw of get<unknown[]>(get(m, 'meta', {}), 'keywords', [])) if (gdStr(kw).toUpperCase() === 'TITANIC') return 'TITANIC units cannot be targeted (15.08)';
    for (const ab of get<unknown[]>(get(m, 'meta', {}), 'abilities', [])) {
      const n = typeof ab === 'string' ? ab : isDict(ab) ? get(ab, 'name', '') : '';
      if (n === 'Sneaky Gitz') return 'Sneaky Gitz units cannot fire overwatch';
    }
  }
  const e = env(ctx, state);
  if (ctx.codex.any('blocks_fire_overwatch', e, unitId)) return "Drive-by Skorchin': cannot be targeted with FIRE OVERWATCH this turn";
  const sw = gdStr(ctx.codex.first('snap_shooting_block_reason', e, unitId) ?? '');
  if (sw !== '') return sw;
  const status = gdInt(get(unit, 'status', UnitStatus.DEPLOYED));
  if (status === UnitStatus.UNDEPLOYED || status === UnitStatus.DEPLOYING || status === UnitStatus.IN_RESERVES) return 'the unit is not on the battlefield';
  let onBoard = false;
  for (const m of get<Dict[]>(unit, 'models', [])) {
    const pos = get<unknown>(m, 'position', null);
    if (get(m, 'alive', true) && pos !== null && pos !== undefined) {
      onBoard = true;
      break;
    }
  }
  if (!onBoard) return 'the unit has no models on the battlefield';
  if (cheapOnly) return '';
  if (isAttachedUnitEngaged(rules, unitId, state)) return 'engaged units cannot be targeted (15.08: one friendly UNENGAGED unit)';
  if (!rules.unit_has_ranged_weapon_11e(unitId, state)) return 'the unit has no ranged weapons';
  return '';
}
