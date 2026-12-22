// What the Shooting phase reaches outside its own checklist item, injected:
//
//   * SecondaryMissionManager (checklist 2.10, session Y1: src/missions/secondary*):
//     check_and_report_unit_destroyed (kill scan), on_action_completed
//     (PERFORM_SECONDARY_ACTION) and the geometry helpers the action-location
//     code calls. `ctx.services.SecondaryMissionManager` when given; the
//     defaults throw UnportedRuleError naming 2.10, so a replay stops with a
//     clear reason instead of guessing at secondary-mission state.
//   * StratagemManager's rules queries (src/stratagems/deps.ts StratagemRules):
//     the ones the shooting stratagems need, built from the ported modules
//     (make_rng = the shared test-seed counter, apply_mortal_wounds = 2.4,
//     engagement = 2.2). ctx.stratagemRules entries win.
//   * The loadout resolver: ctx.data.loadout (LoadoutContext). Godot's
//     RulesEngine reads it from a global; the engine context carries it.

import type { Change } from '../../core/diff.ts';
import type { EngineContext, State } from '../../core/registry.ts';
import type { LoadoutContext } from '../../data/loadout/index.ts';
import type { GodotRng } from '../../rng/pcg32.ts';
import type { DiceRng } from '../../rules/dice.ts';
import type { StratagemRng, StratagemRules } from '../../stratagems/deps.ts';
import { applyMortalWounds, resolveExplosives11e } from '../../damage/mortal-wounds.ts';
import { checkUnitsInEngagementRange, isTargetWithinRangeInches, isUnitEngaged } from '../../rules/engagement.ts';
import { unported } from '../unported.ts';

type Dict = { [key: string]: any };

const SMM = '2.10 secondary missions (SecondaryMissionManager)';

/** SecondaryMissionManager.gd: what ShootingPhase.gd calls. Every method takes the live state first. */
export interface SecondaryMissionManagerPort {
  /** check_and_report_unit_destroyed(unit_id): returns the writes (secondary_missions.*, players.*.vp). */
  check_and_report_unit_destroyed(ctx: EngineContext, state: State, unitId: string): Change[];
  /** on_action_completed(player, action_data): returns the writes. */
  on_action_completed(ctx: EngineContext, state: State, player: number, actionData: Dict): Change[];
  /** _unit_in_objective_range(unit, obj). */
  _unit_in_objective_range(ctx: EngineContext, state: State, unit: Dict, obj: Dict): boolean;
  /** _get_deployment_zone_polygon(player): px points ([] when none). */
  _get_deployment_zone_polygon(ctx: EngineContext, state: State, player: number): Array<{ x: number; y: number }>;
  /** _is_unit_wholly_in_zone(unit, zone_polygon). */
  _is_unit_wholly_in_zone(ctx: EngineContext, state: State, unit: Dict, zone: Array<{ x: number; y: number }>): boolean;
  /** _has_model_within_range(unit, point_px, max_range_px). */
  _has_model_within_range(ctx: EngineContext, state: State, unit: Dict, point: { x: number; y: number }, maxRangePx: number): boolean;
  /** _get_own_territory_rect(player): {} or {min:{x,y}, max:{x,y}}. */
  _get_own_territory_rect(ctx: EngineContext, state: State, player: number): Dict;
}

export const UNPORTED_SECONDARY_MISSIONS: SecondaryMissionManagerPort = Object.freeze({
  check_and_report_unit_destroyed: (_c: EngineContext, _s: State, unitId: string) => unported(SMM, 'SecondaryMissionManager.check_and_report_unit_destroyed', unitId),
  on_action_completed: (_c: EngineContext, _s: State, player: number, d: Dict) => unported(SMM, 'SecondaryMissionManager.on_action_completed', `P${player} ${String(d.action_name ?? '')}`),
  _unit_in_objective_range: () => unported(SMM, 'SecondaryMissionManager._unit_in_objective_range'),
  _get_deployment_zone_polygon: () => unported(SMM, 'SecondaryMissionManager._get_deployment_zone_polygon'),
  _is_unit_wholly_in_zone: () => unported(SMM, 'SecondaryMissionManager._is_unit_wholly_in_zone'),
  _has_model_within_range: () => unported(SMM, 'SecondaryMissionManager._has_model_within_range'),
  _get_own_territory_rect: () => unported(SMM, 'SecondaryMissionManager._get_own_territory_rect'),
});

/** ctx.services.SecondaryMissionManager over the defaults. */
export function secondaryMissions(ctx: EngineContext): SecondaryMissionManagerPort {
  const s = (ctx.services as Dict).SecondaryMissionManager as Partial<SecondaryMissionManagerPort> | undefined;
  return { ...UNPORTED_SECONDARY_MISSIONS, ...(s ?? {}) };
}

/** True when a real secondary-mission manager is injected (the kill scan reports to it). */
export function hasSecondaryMissions(ctx: EngineContext): boolean {
  const s = (ctx.services as Dict).SecondaryMissionManager as Partial<SecondaryMissionManagerPort> | undefined;
  return s !== undefined && typeof s.check_and_report_unit_destroyed === 'function';
}

/** The loadout resolver (RulesEngine's global loadout tables). */
export function loadoutOf(ctx: EngineContext): LoadoutContext {
  const l = (ctx.data as Dict).loadout as LoadoutContext | undefined;
  if (l === undefined) throw new Error('ShootingPhase: ctx.data.loadout (LoadoutContext) is required — RulesEngine.get_unit_weapons needs the loadout resolver');
  return l;
}

/** A make_rng() generator as the stratagem layer's RNGService shape, keeping the DiceRng for 2.4. */
interface WrappedRng extends StratagemRng {
  dice: DiceRng;
}

function wrapRng(rng: GodotRng): WrappedRng {
  return { roll_d6: (n: number) => rng.rollD6(n), dice: rng };
}

const diceOf = (rng: StratagemRng): DiceRng => ((rng as WrappedRng).dice ?? (rng as unknown as DiceRng));

/** The StratagemRules the shooting stratagems need, from ported modules; ctx.stratagemRules wins. */
export function shootingStratagemRules(ctx: EngineContext, _state: State): Partial<StratagemRules> {
  const real: Partial<StratagemRules> = {
    make_rng: () => wrapRng(ctx.seeds.make()),
    apply_mortal_wounds: (targetUnitId: string, mw: number, board: Dict, rng: StratagemRng) => ({ ...applyMortalWounds({ ctx, state: board }, targetUnitId, mw, board, diceOf(rng)) }),
    resolve_explosives_11e: (enemyUnitId: string, board: Dict, rng: StratagemRng) => resolveExplosives11e({ ctx, state: board }, enemyUnitId, board, diceOf(rng)) as { diffs: Dict[] },
    is_unit_engaged: (unitId: string, board: Dict) => isUnitEngaged(unitId, board),
    check_units_in_engagement_range: (u1: Dict, u2: Dict, board: Dict) => checkUnitsInEngagementRange(u1, u2, board),
    is_target_within_range_inches: (a: Dict, t: Dict, inches: number) => isTargetWithinRangeInches(a, t, inches),
  };
  return { ...real, ...(ctx.stratagemRules ?? {}) };
}

/** ctx with the shooting stratagem rules filled in (a shallow copy; same seeds / codex / memo objects). */
export function withShootingStratagemRules(ctx: EngineContext, state: State): EngineContext {
  return { ...ctx, stratagemRules: shootingStratagemRules(ctx, state) };
}
