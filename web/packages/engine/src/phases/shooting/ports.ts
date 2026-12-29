// What the Shooting phase reaches outside its own checklist item, injected:
//
//   * SecondaryMissionManager (checklist 2.10, session Y1: src/missions/secondary):
//     check_and_report_unit_destroyed (kill scan), on_action_completed
//     (PERFORM_SECONDARY_ACTION) and the geometry helpers the action-location
//     code calls; `ctx.services.SecondaryMissionManager` entries override.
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
import { Tx } from '../../core/tx.ts';
import { SmmWork } from '../../missions/secondary/state.ts';
import { checkAndReportUnitDestroyed, onActionCompletedTx } from '../../missions/secondary/events.ts';
import { unitInObjectiveRange } from '../../missions/secondary/interactions.ts';
import { boardTerritoryPx, deploymentZonePolygonPx, hasModelWithinRange, isUnitWhollyInZone } from '../../missions/zones.ts';
import { stateTerrainPieces } from '../../missions/util.ts';
import { vec } from '../../compat/f32.ts';

type Dict = { [key: string]: any };

/**
 * SecondaryMissionManager.gd: what ShootingPhase.gd calls. Every method takes
 * the live state first; writes go through `tx` (Godot: the manager's own
 * state and GameState writes, applied at once).
 */
export interface SecondaryMissionManagerPort {
  /** check_and_report_unit_destroyed(unit_id) on `state` (a working board); returns its writes in order (applied to `state` already). */
  check_and_report_unit_destroyed(ctx: EngineContext, state: State, unitId: string): { changes: Change[]; events: unknown[] };
  /** on_action_completed(player, action_data). */
  on_action_completed(ctx: EngineContext, state: State, tx: Tx, player: number, actionData: Dict): void;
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

/** The ported SecondaryMissionManager (src/missions/secondary, session Y1). */
export const SECONDARY_MISSIONS: SecondaryMissionManagerPort = Object.freeze({
  check_and_report_unit_destroyed(ctx: EngineContext, state: State, unitId: string) {
    const t = new Tx(state);
    const w = new SmmWork(ctx, state, t);
    checkAndReportUnitDestroyed(w, unitId);
    t.apply('secondary_missions', w.diffs());
    return { changes: t.allChanges(), events: t.events };
  },
  on_action_completed(ctx: EngineContext, state: State, tx: Tx, player: number, actionData: Dict): void {
    onActionCompletedTx(ctx, state, tx, player, actionData);
  },
  _unit_in_objective_range: (_c: EngineContext, state: State, unit: Dict, obj: Dict) => unitInObjectiveRange(unit, obj, stateTerrainPieces(state)),
  _get_deployment_zone_polygon: (_c: EngineContext, state: State, player: number) => deploymentZonePolygonPx(state, player),
  _is_unit_wholly_in_zone: (_c: EngineContext, _s: State, unit: Dict, zone: Array<{ x: number; y: number }>) => isUnitWhollyInZone(unit, zone as never),
  _has_model_within_range: (_c: EngineContext, _s: State, unit: Dict, point: { x: number; y: number }, maxRangePx: number) => hasModelWithinRange(unit, vec(point.x, point.y), maxRangePx),
  _get_own_territory_rect: (_c: EngineContext, state: State, player: number) => ownTerritoryRect(state, player),
});

/**
 * SMM._get_own_territory_rect (SecondaryMissionManager.gd:1845): the board half
 * on the deployment zone's side (centroid of the zone polygon vs the board
 * centre, the larger axis offset decides). Vector2 maths in float32.
 */
export function ownTerritoryRect(state: State, player: number): Dict {
  const own = boardTerritoryPx(state, player);
  if (own !== null) return { poly: own };
  const zone = deploymentZonePolygonPx(state, player);
  if (zone.length === 0) return {};
  const size = (state.board?.size ?? {}) as Dict;
  const f = Math.fround;
  const boardW = f(Number(size.width ?? 44) * 40.0);
  const boardH = f(Number(size.height ?? 60) * 40.0);
  let cx = 0;
  let cy = 0;
  for (const p of zone) {
    cx = f(cx + p.x);
    cy = f(cy + p.y);
  }
  cx = f(cx / zone.length);
  cy = f(cy / zone.length);
  const center = { x: f(boardW / 2.0), y: f(boardH / 2.0) };
  const dx = f(cx - center.x);
  const dy = f(cy - center.y);
  if (Math.abs(dx) >= Math.abs(dy)) {
    if (dx <= 0) return { min: { x: 0, y: 0 }, max: { x: center.x, y: boardH } };
    return { min: { x: center.x, y: 0 }, max: { x: boardW, y: boardH } };
  }
  if (dy <= 0) return { min: { x: 0, y: 0 }, max: { x: boardW, y: center.y } };
  return { min: { x: 0, y: center.y }, max: { x: boardW, y: boardH } };
}

/** ctx.services.SecondaryMissionManager over the ported manager. */
export function secondaryMissions(ctx: EngineContext): SecondaryMissionManagerPort {
  const s = (ctx.services as Dict).SecondaryMissionManager as Partial<SecondaryMissionManagerPort> | undefined;
  return { ...SECONDARY_MISSIONS, ...(s ?? {}) };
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
