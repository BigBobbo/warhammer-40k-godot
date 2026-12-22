// Shared pieces of the 11e move-type template (checklist 2.7):
// scripts/rules/movetypes/MoveType.gd (103) — the base class — plus the
// state-model measurement helpers every move type, charge.ts, fight.ts and
// the fight sequencer use.
//
// Godot reads `board` (a GameState snapshot or a hypothetical copy) and the
// autoloads (RulesEngine, Measurement, MissionManager) globally. Here:
//   * `board` is passed explicitly, as in Godot;
//   * `env` is the codex HookEnv ({ctx, state}) plus `eng`, the engagement
//     queries (RulesEngine.is_unit_engaged / check_units_in_engagement_range)
//     behind src/rules/deps.ts EngagementDeps — item 2.2 (session O) supplies
//     the real implementation; tests use a faithful copy in test/support.
// Positions stay Godot px (plan §10.4); every distance goes through the
// float32 geometry kernels, so verdicts match Godot bit for bit.

import type { Change } from '../../core/diff.ts';
import type { HookEnv } from '../../codex/hooks.ts';
import type { EngagementDeps } from '../deps.ts';
import { modelDistancePxCached, modelDistancePxState } from '../state-geometry.ts';
import type { PxOf } from '../state-geometry.ts';
import { truthy } from '../../core/queries.ts';
import { str } from '../../compat/format.ts';
import { attachedUnitComponentIds } from '../attached.ts';

export type Dict = { [key: string]: any };

/** What every rule here reads: the injected context, the live state (codex hooks), and the engagement queries. */
export interface MoveEnv extends HookEnv {
  readonly eng: EngagementDeps;
}

export interface Eligibility {
  eligible: boolean;
  reasons: string[];
}

export interface ModeSelection {
  mode: string;
  mandatory: boolean;
  available: string[];
  /** ConsolidationMove free-choice rule (Unstoppable Destroyer, context.any_mode) */
  free_choice_source?: string;
}

export interface EndConditions {
  ok: boolean;
  violations: string[];
}

/** RNGService as the move types draw from it (roll_d6 only). */
export interface MoveRng {
  rollD6(count: number): number[];
}

/** One 11e move type (MoveType.gd): ELIGIBLE IF / MAXIMUM DISTANCE / MODES / BEFORE / AFTER MOVING. */
export interface MoveType {
  readonly id: string;
  readonly displayName: string;
  eligible(env: MoveEnv, unitId: string, board: Dict): Eligibility;
  maxDistanceInches(env: MoveEnv, unit: Dict, context: Dict): number;
  modeIds(): string[];
  selectMode(env: MoveEnv, unitId: string, board: Dict, context?: Dict): ModeSelection;
  beforeMoving(env: MoveEnv, unitId: string, board: Dict, rng: MoveRng | null, context: Dict): Dict;
  afterMovingConditions(env: MoveEnv, unitId: string, board: Dict, context: Dict): EndConditions;
  afterMovingEffects(env: MoveEnv, unitId: string, context: Dict): Change[];
}

export const PX_PER_INCH = 40.0;

export const has = (d: unknown, k: string): boolean => d !== null && typeof d === 'object' && !Array.isArray(d) && Object.hasOwn(d as Dict, k);
export const get = (d: unknown, k: string, dflt: unknown): any => (has(d, k) ? (d as Dict)[k] : dflt);
export const isEmpty = (d: unknown): boolean => d === null || d === undefined || (typeof d === 'object' && Object.keys(d as Dict).length === 0);

/** `board.get("units", {})`. */
export function unitsOf(board: Dict): Dict {
  return (get(board, 'units', {}) ?? {}) as Dict;
}

/** MoveType._unit / `board.units.get(id, {})`. */
export function unitOf(board: Dict, unitId: string): Dict {
  return (get(unitsOf(board), unitId, {}) ?? {}) as Dict;
}

export const modelsOf = (u: Dict): Dict[] => (get(u, 'models', []) ?? []) as Dict[];
export const flagsOf = (u: Dict): Dict => (get(u, 'flags', {}) ?? {}) as Dict;
export const flag = (u: Dict, name: string, dflt: unknown = false): any => get(flagsOf(u), name, dflt);
export const keywordsOf = (u: Dict): unknown[] => (get(get(u, 'meta', {}), 'keywords', []) ?? []) as unknown[];
export const hasKeyword = (u: Dict, kw: string): boolean => keywordsOf(u).some((k) => k === kw);
/** GDScript `int(unit.get("owner", 0))`. */
export const ownerOf = (u: Dict): number => Math.trunc(Number(get(u, 'owner', 0)));
/** `m.get("alive", true)` as a GDScript condition. */
export const alive = (m: Dict): boolean => truthy(get(m, 'alive', true));
/** `m.get("position") != null`. */
export const positioned = (m: Dict): boolean => get(m, 'position', null) !== null;

/** StateSchema.path_unit_flag. */
export const flagPath = (unitId: string, name: string): string => `units.${unitId}.flags.${name}`;
export const setFlag = (unitId: string, name: string, value: unknown): Change => ({ op: 'set', path: flagPath(unitId, name), value });

/** MoveType._on_battlefield: an alive model with a position. */
export function onBattlefield(unit: Dict): boolean {
  for (const m of modelsOf(unit)) if (alive(m) && positioned(m)) return true;
  return false;
}

/** `_any_alive` (PileInMove / FightSequencer). */
export function anyAlive(unit: Dict): boolean {
  for (const m of modelsOf(unit)) if (alive(m)) return true;
  return false;
}

/** Measurement.model_to_model_distance_px on state models (px). */
export const distPx = modelDistancePxState;

/** Measurement.model_to_model_distance_inches. */
export function distIn(m1: Dict, m2: Dict, px?: PxOf): number {
  return (px === undefined ? modelDistancePxState(m1, m2) : modelDistancePxCached(px, m1, m2)) / PX_PER_INCH;
}

/** Measurement.model_vertical_distance_inches (`elevation`, default 0.0). */
export function verticalIn(m1: Dict, m2: Dict): number {
  return Math.abs(Number(get(m1, 'elevation', 0.0)) - Number(get(m2, 'elevation', 0.0)));
}

/** GameConstants.engagement_range_inches() at 11e (03.04). */
export const ENGAGEMENT_RANGE_INCHES = 2.0;

/** Measurement.is_in_engagement_range_shape_aware(m1, m2, er) (er < 0: 2"). No horizontal tolerance. */
export function inEngagementRange(m1: Dict, m2: Dict, erIn = -1.0, px?: PxOf): boolean {
  const er = erIn < 0.0 ? ENGAGEMENT_RANGE_INCHES : erIn;
  if ((px === undefined ? modelDistancePxState(m1, m2) : modelDistancePxCached(px, m1, m2)) > er * PX_PER_INCH) return false;
  return verticalIn(m1, m2) <= 5.0;
}

/** RulesEngine.attached_unit_component_ids(unit_id, board) as strings. */
export function groupIds(unitId: string, board: Dict): string[] {
  return attachedUnitComponentIds(unitId, board).map((x: unknown) => str(x));
}

/** A shallow model copy with a new position (`model.duplicate(); m["position"] = p`). */
export function withPosition(model: Dict, pos: unknown): Dict {
  return { ...model, position: pos };
}

/** GDScript `x in array` for strings/ints (Variant equality: "1" != 1). */
export function inArr(arr: readonly unknown[], x: unknown): boolean {
  for (const a of arr) if (a === x) return true;
  return false;
}
