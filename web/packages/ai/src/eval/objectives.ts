// Objective evaluation (AIDecisionMaker.gd:8912-9420, "secured-aware") and
// the objective helpers it stands on (:13093-13572): per-model OC in range
// (14.02), terrain-area-aware range and gaps (OBJ-GAP-1, FIX-HELD-DUP,
// OBJ-AREA-REACH), the contest race tables (RACE-1 / RACE-ARMY), and the
// VP-denominated objective price (:22982-23140) read from the primary /
// secondary awareness caches (built by the scoring/command slices).
//
// MissionManager is AiContext.missions (engine/src/missions queries); the
// board objective entries are read from the LIVE state for _objective_at_pos,
// from the snapshot elsewhere, exactly as Godot does.

import { logf } from '../memory.ts';
import { dist, gdFormat, str, strFloat, snapped, vec, normalized, sub, add, mulS, type V } from '@w40k/engine/compat';
import { godotSort } from '@w40k/engine/compat';
import { groupBattleShocked } from '@w40k/engine/missions';
import { UnitStatus } from '@w40k/engine/state';
import type { AiContext } from '../context.ts';
import { gdFloat, gdInt, get, has, isEmpty, stableSort, truthy, type Dict } from '../gd.ts';
import { getParam } from '../params.ts';
import { addThinkingStep } from '../records.ts';
import { AI_CONSTS } from '../params.defaults.ts';
import { getModelPosition, getUnitCentroid } from './damage.ts';
import { calculateTempoModifier } from './strategy.ts';
import { BOARD_HEIGHT_PX, BOARD_WIDTH_PX, CHARGE_RANGE_PX, OBJECTIVE_CONTROL_RANGE_PX, PIXELS_PER_INCH, dn, posOf, statusOf } from '../util.ts';

const MAX_BATTLE_ROUNDS_AI = AI_CONSTS.MAX_BATTLE_ROUNDS_AI.value as number;
const ENEMY_WEAK_OC_FLOOR = AI_CONSTS.ENEMY_WEAK_OC_FLOOR.value as number;
/** PrimaryMissionData11e.MAX_PRIMARY_VP_PER_TURN_11E */
export const MAX_PRIMARY_VP_PER_TURN_11E = 15;

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Map);
const alive = (m: unknown): boolean => truthy(get(m, 'alive', true));
const modelsOf = (u: unknown): Dict[] => get(u, 'models', []) as Dict[];
const moveOf = (u: unknown): number => gdFloat(get(get(get(u, 'meta', {}), 'stats', {}), 'move', 6));
const objectivesOfBoard = (s: unknown): unknown[] => get(get(s, 'board', {}), 'objectives', []) as unknown[];
const offBoard = (u: unknown): boolean => {
  const s = get(u, 'status', 0);
  return s === UnitStatus.UNDEPLOYED || s === UnitStatus.IN_RESERVES;
};

// ---------------------------------------------------------------- range / OC helpers

/** _objective_at_pos: the LIVE board objective entry whose marker is within 1 px of pos, else {}. */
export function objectiveAtPos(c: AiContext, pos: V): Dict {
  for (const od of objectivesOfBoard(c.gameState.state)) {
    const p = posOf(get(od, 'position', null));
    if (p === null) continue;
    if (dist(p, pos) < 1.0) return od as Dict;
  }
  return {};
}

/** _ai_model_in_objective_range: MissionManager's predicate on a known objective, else model centre within 3.79". */
export function aiModelInObjectiveRange(c: AiContext, model: Dict, pos: V): boolean {
  const mpos = getModelPosition(model);
  if (mpos === null) return false;
  const objective = objectiveAtPos(c, pos);
  if (!isEmpty(objective)) return c.missions.modelInObjectiveRange(model, objective);
  return dist(mpos, pos) <= OBJECTIVE_CONTROL_RANGE_PX;
}

/** _ai_model_oc: MissionManager.model_oc */
export function aiModelOc(c: AiContext, unit: Dict, model: Dict): number {
  return gdInt(c.missions.modelOc(unit, model));
}

/** _unit_oc_at_position: OC this unit adds at pos now (0 battle-shocked / off the board). */
export function unitOcAtPosition(c: AiContext, pos: V, unitId: string, unit: Dict, units: Dict, objective: Dict = {}, useMm = false): number {
  if (truthy(get(get(unit, 'flags', {}), 'battle_shocked', false))) return 0;
  const att = get(unit, 'attachment_data', {});
  const inAttached = get(unit, 'attached_to', null) !== null || (isDict(att) && !isEmpty(get(att, 'attached_characters', [])));
  if (inAttached && groupBattleShocked(unitId, units)) return 0;
  if (offBoard(unit)) return 0;
  let total = 0;
  for (const m of modelsOf(unit)) {
    if (!alive(m)) continue;
    let inRange = aiModelInObjectiveRange(c, m, pos);
    if (useMm && !isEmpty(objective)) inRange = c.missions.modelInObjectiveRange(m, objective);
    if (inRange) total += aiModelOc(c, unit, m);
  }
  return total;
}

/** _get_oc_at_position(pos, units, player, is_friendly, objective, mm) */
export function getOcAtPosition(c: AiContext, pos: V, units: Dict, player: number, isFriendly: boolean, objective: Dict = {}, useMm = false): number {
  let total = 0;
  for (const uid of Object.keys(units)) {
    const u = units[uid] as Dict;
    if ((gdInt(get(u, 'owner', 0)) === player) !== isFriendly) continue;
    total += unitOcAtPosition(c, pos, uid, u, units, objective, useMm);
  }
  return total;
}

/** _unit_gap_to_objective_px (OBJ-GAP-1): smallest per-model gap to the objective's range; INF without a placed model. */
export function unitGapToObjectivePx(c: AiContext, unit: Dict, pos: V): number {
  const objective = objectiveAtPos(c, pos);
  let best = Infinity;
  for (const m of modelsOf(unit)) {
    if (!alive(m)) continue;
    const mp = getModelPosition(m);
    if (mp === null) continue;
    const gap = !isEmpty(objective) ? gdFloat(c.missions.modelGapToObjectiveRangePx(m, objective)) : Math.max(0.0, dist(mp, pos) - OBJECTIVE_CONTROL_RANGE_PX);
    best = Math.min(best, gap);
  }
  return best;
}

/** _objective_approach_target (OBJ-PATH-1): the point to steer the unit at for the shortest move into range. */
export function objectiveApproachTarget(c: AiContext, unit: Dict, pos: V | null): V | null {
  const centroid = getUnitCentroid(unit);
  if (centroid === null || pos === null) return pos;
  const objective = objectiveAtPos(c, pos);
  const polys: V[][] = [];
  if (!isEmpty(objective)) for (const p of c.missions.objectiveHostAreaPolygons(objective)) if (p.length >= 3) polys.push(p);
  let bestGap = Infinity;
  let bestDir: V = { x: 0, y: 0 };
  for (const m of modelsOf(unit)) {
    if (!alive(m)) continue;
    const mp = getModelPosition(m);
    if (mp === null) continue;
    const gap = !isEmpty(objective) ? gdFloat(c.missions.modelGapToObjectiveRangePx(m, objective)) : Math.max(0.0, dist(mp, pos) - OBJECTIVE_CONTROL_RANGE_PX);
    if (gap <= 0.0) return pos;
    if (gap >= bestGap) continue;
    let nearest = pos;
    if (polys.length > 0) {
      let nd = Infinity;
      for (const poly of polys) {
        for (let i = 0; i < poly.length; i++) {
          const cp = closestPointToSegment(mp, poly[i], poly[(i + 1) % poly.length]);
          const d = dist(mp, cp);
          if (d < nd) {
            nd = d;
            nearest = cp;
          }
        }
      }
    }
    if (dist(mp, nearest) < 1.0) continue;
    bestGap = gap;
    bestDir = normalized(sub(nearest, mp));
  }
  if (bestDir.x === 0 && bestDir.y === 0) return pos;
  return add(centroid, mulS(bestDir, bestGap + 2.0 * PIXELS_PER_INCH));
}

/** Geometry2D.get_closest_point_to_segment (float32). */
function closestPointToSegment(p: V, a: V, b: V): V {
  const ab = sub(b, a);
  const l2 = Math.fround(Math.fround(ab.x * ab.x) + Math.fround(ab.y * ab.y));
  if (l2 < 1e-20) return a;
  const ap = sub(p, a);
  const d = Math.fround(Math.fround(Math.fround(ap.x * ab.x) + Math.fround(ap.y * ab.y)) / l2);
  if (d <= 0.0) return a;
  if (d >= 1.0) return b;
  return add(a, mulS(ab, d));
}

/** _unit_has_model_in_control_range (OBJ-HOLD-1) */
export function unitHasModelInControlRange(c: AiContext, unit: Dict, pos: V): boolean {
  for (const m of modelsOf(unit)) {
    if (!alive(m)) continue;
    if (aiModelInObjectiveRange(c, m, pos)) return true;
  }
  return false;
}

/** _held_dup_mm: FIX-HELD-DUP on (MissionManager's range test), else false (centre-distance reads). */
export function heldDupMm(c: AiContext): boolean {
  return getParam(c.mem, 'FIX_HELD_DUP') >= 0.5;
}

/** _held_dup_objective_at: the SNAPSHOT's objective entry at pos when it names source_pieces, else {}. */
export function heldDupObjectiveAt(snapshot: Dict, pos: V): Dict {
  for (const od of objectivesOfBoard(snapshot)) {
    if (!isDict(od) || get(od, 'position', null) === null) continue;
    const p = posOf(od.position)!;
    if (dist(p, pos) < 1.0) {
      const pieces = get(od, 'source_pieces', []);
      return Array.isArray(pieces) && pieces.length > 0 ? od : {};
    }
  }
  return {};
}

/** _unit_in_objective_range */
export function unitInObjectiveRange(c: AiContext, unit: Dict, objective: Dict): boolean {
  for (const m of modelsOf(unit)) {
    if (!alive(m) || getModelPosition(m) === null) continue;
    if (c.missions.modelInObjectiveRange(m, objective)) return true;
  }
  return false;
}

/** _obj_gap_px (OBJ-AREA-REACH): nearest model's gap to the objective's range; INF without a placed model. */
export function objGapPx(c: AiContext, unit: Dict, objPos: V, objective: Dict = {}, useMm = false): number {
  const area = useMm && !isEmpty(objective);
  let gap = Infinity;
  for (const m of modelsOf(unit)) {
    if (!alive(m)) continue;
    const mp = getModelPosition(m);
    if (mp === null) continue;
    const g = area ? gdFloat(c.missions.modelGapToObjectiveRangePx(m, objective)) : gdFloat(c.missions.modelEdgeToPointPx(m, objPos)) - OBJECTIVE_CONTROL_RANGE_PX;
    gap = Math.min(gap, Math.max(0.0, g));
  }
  return gap;
}

/** _unit_on_objective (OBJ-AREA-ON-OBJ) */
export function unitOnObjective(c: AiContext, unit: Dict, objPos: V, snapshot: Dict): boolean {
  const mm = heldDupMm(c);
  const od = mm ? heldDupObjectiveAt(snapshot, objPos) : {};
  if (mm && !isEmpty(od)) return unitInObjectiveRange(c, unit, od);
  return objGapPx(c, unit, objPos) <= 0.0;
}

/** _objective_id_at: the board id of the objective within 10 px of pos ("" when none). */
export function objectiveIdAt(snapshot: Dict, pos: V): string {
  for (const od of objectivesOfBoard(snapshot)) {
    if (!isDict(od) || get(od, 'position', null) === null) continue;
    if (dist(posOf(od.position)!, pos) < 10.0) return str(get(od, 'id', ''));
  }
  return '';
}

/** _unit_on_any_objective */
export function unitOnAnyObjective(c: AiContext, unit: Dict, snapshot: Dict, objectives: readonly V[]): boolean {
  return objectives.some((op) => unitOnObjective(c, unit, op, snapshot));
}

/** _unit_objective_presence: 2 on an objective, 1 near one, 0 neither. */
export function unitObjectivePresence(c: AiContext, unit: Dict, snapshot: Dict, objectives: readonly V[]): number {
  const mm = heldDupMm(c);
  let near = false;
  for (const op of objectives) {
    if (unitOnObjective(c, unit, op, snapshot)) return 2;
    if (!near) {
      const od = mm ? heldDupObjectiveAt(snapshot, op) : {};
      near = objGapPx(c, unit, op, od, mm) <= OBJECTIVE_CONTROL_RANGE_PX;
    }
  }
  return near ? 1 : 0;
}

/** _obj_gap_table: per objective, {unit_id: gap px} for every unit with a placed model. */
export function objGapTable(c: AiContext, objectives: readonly V[], entries: readonly Dict[], useMm: boolean, unitSets: readonly Dict[]): Map<string, number>[] {
  const table: Map<string, number>[] = [];
  for (let i = 0; i < objectives.length; i++) {
    const od = i < entries.length ? entries[i] : {};
    const row = new Map<string, number>();
    for (const units of unitSets) {
      for (const uid of Object.keys(units)) {
        const g = objGapPx(c, units[uid] as Dict, objectives[i], od, useMm);
        if (g !== Infinity) row.set(uid, g);
      }
    }
    table.push(row);
  }
  return table;
}

/** _obj_gap_min_moves: moves (M + 2" each) to the nearest objective from the gap table. */
export function objGapMinMoves(units: Dict, table: readonly Map<string, number>[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const uid of Object.keys(units)) {
    const step = (moveOf(units[uid]) + 2.0) * PIXELS_PER_INCH;
    let best = 999;
    let any = false;
    for (const row of table) {
      const g = row.has(uid) ? row.get(uid)! : Infinity;
      if (g === Infinity) continue;
      any = true;
      best = Math.min(best, g <= 0.0 ? 0 : gdInt(Math.ceil(g / Math.max(step, 1.0))));
    }
    if (any) out.set(uid, best);
  }
  return out;
}

/** _unit_alive_oc: every alive model's OC; `missingDefault` when the unit has no OC stat. */
export function unitAliveOc(c: AiContext, unit: Dict, missingDefault = 1): number {
  if (!has(get(get(unit, 'meta', {}), 'stats', {}), 'objective_control')) return missingDefault;
  let total = 0;
  for (const m of modelsOf(unit)) if (alive(m)) total += aiModelOc(c, unit, m);
  return total;
}

/** _reachable_contest_oc: OC of units whose nearest model reaches control range within `moves` moves. */
export function reachableContestOc(c: AiContext, pos: V, units: Dict, moves: number, objGaps: Map<string, number> | null = null): number {
  let total = 0;
  for (const uid of Object.keys(units)) {
    const u = units[uid] as Dict;
    if (truthy(get(get(u, 'flags', {}), 'battle_shocked', false))) continue;
    if (offBoard(u)) continue;
    const oc = unitAliveOc(c, u, 0);
    if (oc <= 0) continue;
    const gap = unitGapToObjectivePx(c, u, pos);
    if (gap === Infinity) continue;
    const mv = moveOf(u);
    if (objGaps !== null) {
      if ((objGaps.has(uid) ? objGaps.get(uid)! : Infinity) <= moves * (mv + 2.0) * PIXELS_PER_INCH) total += oc;
      continue;
    }
    if (gap <= moves * (mv + 2.0) * PIXELS_PER_INCH) total += oc;
  }
  return total;
}

/** _army_per_model_oc_scale */
export function armyPerModelOcScale(c: AiContext, units: Dict): number {
  let statline = 0, perModel = 0;
  for (const uid of Object.keys(units)) {
    const u = units[uid] as Dict;
    const s = gdInt(get(get(get(u, 'meta', {}), 'stats', {}), 'objective_control', 0));
    if (s <= 0) continue;
    const a = unitAliveOc(c, u, 0);
    if (a <= 0) continue;
    statline += s;
    perModel += a;
  }
  if (statline <= 0) return 1.0;
  return Math.max(1.0, perModel / statline);
}

/** _count_units_near_position: on-board units whose centroid is within range_px. */
export function countUnitsNearPosition(pos: V, units: Dict, rangePx: number): number {
  let n = 0;
  for (const uid of Object.keys(units)) {
    const u = units[uid];
    if (offBoard(u)) continue;
    const cen = getUnitCentroid(u as Dict);
    if (cen === null) continue;
    if (dist(cen, pos) <= rangePx) n += 1;
  }
  return n;
}

/** _secured_aware_lock (FIX_SECURED_AWARE): the player whose secured lock holds the objective at pos, or 0. */
export function securedAwareLock(c: AiContext, snapshot: Dict, pos: V): number {
  for (const od of objectivesOfBoard(snapshot)) {
    if (!isDict(od) || get(od, 'position', null) === null) continue;
    if (dist(posOf(od.position)!, pos) >= 1.0) continue;
    const oid = str(get(od, 'id', ''));
    const sec = c.missions.isObjectiveSecured(oid);
    if (!sec.secured) return 0;
    const src = str(get(get(c.missions.getStickyObjectives(), oid, {}), 'source_unit_id', ''));
    if (src !== '') {
      const srcAlive = modelsOf(get(get(snapshot, 'units', {}), src, {})).some(alive);
      if (!srcAlive) return 0;
    }
    return gdInt(sec.player);
  }
  return 0;
}

// ---------------------------------------------------------------- awareness / VP price

/** _get_primary_awareness */
export function getPrimaryAwareness(c: AiContext, player: number): Dict {
  return player === 1 ? c.mem.caches.primaryAwarenessP1 : c.mem.caches.primaryAwarenessP2;
}

/** _get_secondary_awareness */
export function getSecondaryAwareness(c: AiContext, player: number): Dict {
  if (player === 1) return c.mem.caches.secondaryAwarenessP1;
  if (player === 2) return c.mem.caches.secondaryAwarenessP2;
  return {};
}

/** _primary_command_window_vp: uncapped Command-phase primary VP for my_holds objectives (home assumed held first). */
export function primaryCommandWindowVp(vpRules: readonly Dict[], myHolds: number): number {
  const homeHeld = myHolds >= 1;
  const nonHome = Math.max(myHolds - (homeHeld ? 1 : 0), 0);
  let total = 0.0;
  for (const rule of vpRules) {
    if (str(get(rule, 'when', 'command')) !== 'command') continue;
    const count = truthy(get(rule, 'exclude_home', false)) ? nonHome : myHolds;
    const t = str(get(rule, 'type', ''));
    if (t === 'per_objective') {
      if (truthy(get(rule, 'require_hold_home', false)) && !homeHeld) continue;
      total += gdFloat(get(rule, 'vp_per', get(rule, 'vp', 0))) * count;
    } else if (t === 'hold_min') {
      if (count >= gdInt(get(rule, 'min', 1))) total += gdFloat(get(rule, 'vp', 0));
    }
  }
  return total;
}

/** _estimate_objective_vp_value: one objective's expected VP at the next scoring point from the player's cards. */
export function estimateObjectiveVpValue(c: AiContext, info: { is_home: boolean; is_enemy_home: boolean; is_central: boolean; is_held_by_me: boolean },
  player: number, myHolds: number, theirHolds: number, eogExtraRules: readonly Dict[] = []): { vp: number; sources: string[] } {
  let vp = 0.0;
  const sources: string[] = [];
  const isHome = info.is_home, isEnemyHome = info.is_enemy_home, isCentral = info.is_central, isHeld = info.is_held_by_me;
  const primary = getPrimaryAwareness(c, player);
  let perObjVp = 0.0;
  let rules = get(primary, 'vp_rules', []) as Dict[];
  if (eogExtraRules.length > 0) rules = rules.concat(eogExtraRules);
  for (const rule of rules) {
    const ruleVp = gdFloat(get(rule, 'vp', get(rule, 'vp_per', 0)));
    if (ruleVp <= 0.0) continue;
    const rv = strFloat(ruleVp);
    switch (str(get(rule, 'type', ''))) {
      case 'per_objective':
        if (truthy(get(rule, 'exclude_home', false)) && isHome) {
          if (truthy(get(rule, 'require_hold_home', false))) {
            perObjVp += ruleVp;
            sources.push(`home enables +${rv}/obj (primary)`);
          }
        } else {
          perObjVp += ruleVp;
          sources.push(`+${rv}/obj (primary)`);
        }
        break;
      case 'hold_min': {
        if (truthy(get(rule, 'exclude_home', false)) && isHome) break;
        const needed = gdInt(get(rule, 'min', 1));
        let counted = myHolds;
        if (truthy(get(rule, 'exclude_home', false))) counted = Math.max(myHolds - 1, 0);
        if (counted < needed) {
          if (isHeld || counted + 1 >= needed) {
            vp += ruleVp;
            sources.push(`reaches hold-${needed} (${rv} VP primary)`);
          } else {
            vp += ruleVp * 0.5;
            sources.push(`builds toward hold-${needed} (primary)`);
          }
        } else if (isHeld && counted === needed) {
          vp += ruleVp;
          sources.push(`keeps hold-${needed} alive (${rv} VP primary)`);
        } else {
          vp += ruleVp * 0.2;
          sources.push(`insurance for hold-${needed} (primary)`);
        }
        break;
      }
      case 'hold_more': {
        const decisive = myHolds === theirHolds || (isHeld && myHolds === theirHolds + 1);
        vp += decisive ? ruleVp : ruleVp * 0.3;
        if (decisive) sources.push(`swings majority (${rv} VP primary)`);
        break;
      }
      case 'hold_enemy_home':
        if (isEnemyHome) {
          vp += ruleVp;
          sources.push(`ENEMY HOME pays ${rv} VP (primary)`);
        }
        break;
      case 'hold_central':
      case 'hold_central_plus_nml':
        if (isCentral) {
          vp += ruleVp;
          sources.push(`CENTRE pays ${rv} VP (primary)`);
        } else if (str(get(rule, 'type', '')) === 'hold_central_plus_nml' && !isHome && !isEnemyHome) {
          vp += ruleVp * 0.4;
          sources.push('NML rider on centre rule (primary)');
        }
        break;
      case 'hold_new':
      case 'per_new_objective':
        if (!isHeld) {
          vp += ruleVp;
          sources.push(`newly taken pays ${rv} VP (primary)`);
        }
        break;
      default:
        break;
    }
  }
  if (perObjVp > 0.0) {
    const windowVp = primaryCommandWindowVp(get(primary, 'vp_rules', []) as Dict[], myHolds);
    const cap = MAX_PRIMARY_VP_PER_TURN_11E;
    let marginal = isHeld
      ? Math.min(cap, windowVp) - Math.min(cap, Math.max(windowVp - perObjVp, 0.0))
      : Math.min(cap, windowVp + perObjVp) - Math.min(cap, windowVp);
    marginal = Math.max(marginal, 0.0);
    if (marginal < perObjVp - 0.01) {
      sources.push(`only +${strFloat(snapped(marginal, 0.1))} of ${strFloat(perObjVp)}/obj under the ${cap} VP/turn primary cap (already ~${strFloat(snapped(windowVp, 0.1))} VP held)`);
    }
    vp += marginal;
  }
  for (const hint of get(getSecondaryAwareness(c, player), 'vp_objective_hints', []) as Dict[]) {
    const kind = str(get(hint, 'kind', ''));
    let matched = false;
    switch (kind) {
      case 'enemy_home': matched = isEnemyHome; break;
      case 'home': matched = isHome; break;
      case 'central': matched = isCentral; break;
      case 'nml': matched = !isHome && !isEnemyHome; break;
      case 'any': matched = true; break;
      default: break;
    }
    if (matched) {
      vp += gdFloat(get(hint, 'vp', 0.0));
      // Godot: str(hint.vp). Every producer (_build_secondary_awareness :24168-24265)
      // stores a float literal, so it prints as a float ("2.0").
      sources.push(`${str(get(hint, 'card', 'secondary'))} pays ${strFloat(gdFloat(get(hint, 'vp', 0)))} VP`);
    }
  }
  return { vp, sources };
}

// ---------------------------------------------------------------- evaluation

export interface ObjectiveEvaluation extends Dict {
  index: number;
  id: string;
  position: V;
  zone: string;
  state: string;
  friendly_oc: number;
  enemy_oc: number;
  priority: number;
}

/** _evaluate_all_objectives(snapshot, objectives, player, enemies, friendly_units, battle_round) */
export function evaluateAllObjectives(c: AiContext, snapshot: Dict, objectives: readonly V[], player: number, enemies: Dict, friendly: Dict, battleRound: number): ObjectiveEvaluation[] {
  const m = c.mem;
  const evaluations: ObjectiveEvaluation[] = [];
  const objData = objectivesOfBoard(snapshot);
  const ocCache: { f: number; e: number }[] = [];
  let myHolds = 0, theirHolds = 0;
  const hdMm = heldDupMm(c);
  const hdObjs: Dict[] = [];
  const saOn = getParam(m, 'FIX_SECURED_AWARE') >= 0.5;
  const saLocks: number[] = [];
  let saOldX = 0, saOldY = 0;
  for (let i = 0; i < objectives.length; i++) {
    const hd = hdMm ? heldDupObjectiveAt(snapshot, objectives[i]) : {};
    hdObjs.push(hd);
    const fOc = getOcAtPosition(c, objectives[i], friendly, player, true, hd, hdMm);
    const eOc = getOcAtPosition(c, objectives[i], enemies, player, false, hd, hdMm);
    ocCache.push({ f: fOc, e: eOc });
    const lock = saOn ? securedAwareLock(c, snapshot, objectives[i]) : 0;
    saLocks.push(lock);
    if (fOc > 0 && fOc > eOc) myHolds += 1;
    else if (eOc > 0 && eOc > fOc) theirHolds += 1;
    else if (lock === player) {
      myHolds += 1;
      saOldX -= 1;
    } else if (lock > 0) {
      theirHolds += 1;
      saOldY -= 1;
    }
  }
  if (saOldX !== 0 || saOldY !== 0) {
    logf(c.log, () => gdFormat('AIDecisionMaker: [FIX_SECURED_AWARE] P%d objective holds (mine/theirs) old=%d/%d new=%d/%d', [player, myHolds + saOldX, theirHolds + saOldY, myHolds, theirHolds]));
  }
  const vpStakeNotes: Dict[] = [];
  const minMoves = (units: Dict): Map<string, number> => {
    const out = new Map<string, number>();
    for (const uid of Object.keys(units)) {
      const u = units[uid] as Dict;
      if (getUnitCentroid(u) === null) continue;
      const step = (moveOf(u) + 2.0) * PIXELS_PER_INCH;
      let best = 999;
      for (const op of objectives) {
        const g = unitGapToObjectivePx(c, u, op);
        const mv = g <= 0.0 ? 0 : gdInt(Math.ceil(g / Math.max(step, 1.0)));
        best = Math.min(best, mv);
      }
      out.set(uid, best);
    }
    return out;
  };
  const enemyMinMoves = minMoves(enemies);
  const friendlyMinMoves = minMoves(friendly);
  const oarOn = getParam(m, 'FIX_OBJ_AREA_REACH') >= 0.5;
  let oarGaps: Map<string, number>[] = [];
  let oarEnemyMin = new Map<string, number>();
  let oarFriendlyMin = new Map<string, number>();
  if (oarOn) {
    oarGaps = objGapTable(c, objectives, hdObjs, hdMm, [enemies, friendly]);
    oarEnemyMin = objGapMinMoves(enemies, oarGaps);
    oarFriendlyMin = objGapMinMoves(friendly, oarGaps);
  }

  for (let i = 0; i < objectives.length; i++) {
    const objPos = objectives[i];
    let objId = `obj_${i}`;
    let objZone = 'no_mans_land';
    for (const od of objData) {
      const p = posOf(get(od, 'position', null));
      if (p === null) continue;
      if (dist(p, objPos) < 1.0) {
        objId = str(get(od, 'id', objId));
        objZone = str(get(od, 'zone', 'no_mans_land'));
        break;
      }
    }
    const friendlyOc = ocCache[i].f;
    const enemyOc = ocCache[i].e;
    const friendlyNearby = countUnitsNearPosition(objPos, friendly, CHARGE_RANGE_PX);
    const enemyNearby = countUnitsNearPosition(objPos, enemies, CHARGE_RANGE_PX);

    let projectedEnemyOc = 0;
    const projectedNames: string[] = [];
    const enemyArrivals: Dict[] = [];
    let oarProjectedOld = 0;
    const oarOld: string[] = [];
    const oarNew: string[] = [];
    for (const eid of Object.keys(enemies)) {
      const eu = enemies[eid] as Dict;
      if (truthy(get(get(eu, 'flags', {}), 'battle_shocked', false))) continue;
      if (offBoard(eu)) continue;
      const eOc = unitAliveOc(c, eu, 0);
      if (eOc <= 0) continue;
      if (getUnitCentroid(eu) === null) continue;
      const eGap = unitGapToObjectivePx(c, eu, objPos);
      if (eGap <= 0.0) continue;
      if (!isEmpty(hdObjs[i]) && unitInObjectiveRange(c, eu, hdObjs[i])) continue;
      const eMove = moveOf(eu);
      let reach = eGap <= (eMove + 2.0) * PIXELS_PER_INCH;
      let eGapPx = eGap;
      if (oarOn) {
        eGapPx = oarGaps[i].has(eid) ? oarGaps[i].get(eid)! : Infinity;
        if (reach) oarProjectedOld += eOc;
        reach = eGapPx <= (eMove + 2.0) * PIXELS_PER_INCH;
      }
      if (reach) {
        projectedEnemyOc += eOc;
        projectedNames.push(dn(eu, eid));
      }
      const stepPx = (eMove + 2.0) * PIXELS_PER_INCH;
      if (stepPx > 0.0) {
        let eMoves = Math.max(1, gdInt(Math.ceil(eGap / stepPx)));
        let eNearest = eMoves <= (enemyMinMoves.has(eid) ? enemyMinMoves.get(eid)! : eMoves);
        if (oarOn && eGapPx !== Infinity) {
          const om = gdInt(Math.ceil(eGapPx / stepPx));
          const on = om <= (oarEnemyMin.has(eid) ? oarEnemyMin.get(eid)! : om);
          if (om !== eMoves || on !== eNearest) {
            oarOld.push(`${dn(eu, eid)} ${eMoves}${eNearest ? '' : '(half)'}`);
            oarNew.push(`${dn(eu, eid)} ${om}${on ? '' : '(half)'}`);
          }
          eMoves = om;
          eNearest = on;
        }
        enemyArrivals.push({ moves: eMoves, oc: eOc, name: dn(eu, eid), nearest: eNearest });
      }
    }

    const friendlyArrivals: Dict[] = [];
    for (const fid of Object.keys(friendly)) {
      const fu = friendly[fid] as Dict;
      if (truthy(get(get(fu, 'flags', {}), 'battle_shocked', false))) continue;
      if (offBoard(fu)) continue;
      const fOc = unitAliveOc(c, fu, 0);
      if (fOc <= 0) continue;
      if (getUnitCentroid(fu) === null) continue;
      const fGap = unitGapToObjectivePx(c, fu, objPos);
      if (fGap <= 0.0) continue;
      if (!isEmpty(hdObjs[i]) && unitInObjectiveRange(c, fu, hdObjs[i])) continue;
      const stepPx = (moveOf(fu) + 2.0) * PIXELS_PER_INCH;
      let fMoves = Math.max(1, gdInt(Math.ceil(fGap / Math.max(stepPx, 1.0))));
      let fNearest = fMoves <= (friendlyMinMoves.has(fid) ? friendlyMinMoves.get(fid)! : fMoves);
      if (oarOn && (oarGaps[i].has(fid) ? oarGaps[i].get(fid)! : Infinity) !== Infinity) {
        const om = gdInt(Math.ceil(oarGaps[i].get(fid)! / Math.max(stepPx, 1.0)));
        const on = om <= (oarFriendlyMin.has(fid) ? oarFriendlyMin.get(fid)! : om);
        if (om !== fMoves || on !== fNearest) {
          oarOld.push(`${dn(fu, fid)} ${fMoves}${fNearest ? '' : '(half)'}`);
          oarNew.push(`${dn(fu, fid)} ${om}${on ? '' : '(half)'}`);
        }
        fMoves = om;
        fNearest = on;
      }
      friendlyArrivals.push({ moves: fMoves, oc: fOc, unit_id: fid, nearest: fNearest });
    }

    const reachMoves = battleRound >= MAX_BATTLE_ROUNDS_AI ? 1 : 2;
    let contestOc = Math.max(reachableContestOc(c, objPos, friendly, reachMoves), friendlyOc);
    if (oarOn) {
      const oc2 = Math.max(reachableContestOc(c, objPos, friendly, reachMoves, oarGaps[i]), friendlyOc);
      if (oc2 !== contestOc) c.log(`AIDecisionMaker: [FIX_OBJ_AREA_REACH] P${player} ${objId} contest_oc old=${contestOc} new=${oc2}`);
      contestOc = oc2;
      if (oarProjectedOld !== projectedEnemyOc) c.log(`AIDecisionMaker: [FIX_OBJ_AREA_REACH] P${player} ${objId} projected_enemy_oc old=${oarProjectedOld} new=${projectedEnemyOc}`);
      if (oarNew.length > 0) c.log(`AIDecisionMaker: [FIX_OBJ_AREA_REACH] P${player} ${objId} race_arrival_moves old=${oarOld.join(', ')} new=${oarNew.join(', ')}`);
    }

    let state = 'uncontrolled';
    if (friendlyOc > 0 && friendlyOc > enemyOc) state = enemyNearby > 0 ? 'held_threatened' : 'held_safe';
    else if (enemyOc > 0 && enemyOc > friendlyOc) state = enemyOc <= ENEMY_WEAK_OC_FLOOR || enemyOc < contestOc ? 'enemy_weak' : 'enemy_strong';
    else if (friendlyOc > 0 && enemyOc > 0) state = 'contested';
    const lock = saLocks[i];
    if (lock > 0 && friendlyOc === enemyOc) {
      const old = state;
      state = lock === player ? (enemyOc + projectedEnemyOc > 0 ? 'held_threatened' : 'held_safe') : 'enemy_weak';
      if (state !== old) c.log(`AIDecisionMaker: [FIX_SECURED_AWARE] P${player} ${objId} state old=${old} new=${state}`);
    }
    const isHome = (player === 1 && objZone === 'player1') || (player === 2 && objZone === 'player2');
    const isEnemyHome = (player === 1 && objZone === 'player2') || (player === 2 && objZone === 'player1');

    let priority = 0.0;
    switch (state) {
      case 'uncontrolled': priority += getParam(m, 'WEIGHT_UNCONTROLLED_OBJ'); break;
      case 'contested': priority += getParam(m, 'WEIGHT_CONTESTED_OBJ'); break;
      case 'enemy_weak': priority += getParam(m, 'WEIGHT_ENEMY_WEAK_OBJ'); break;
      case 'enemy_strong': priority += getParam(m, 'WEIGHT_ENEMY_STRONG_OBJ'); break;
      case 'held_safe': priority += getParam(m, 'WEIGHT_ALREADY_HELD_OBJ'); break;
      case 'held_threatened': priority += getParam(m, 'WEIGHT_CONTESTED_OBJ') * 0.8; break;
      default: break;
    }
    if (isHome && friendlyOc === 0) {
      if (lock === player && enemyOc === 0) {
        c.log(gdFormat('AIDecisionMaker: [FIX_SECURED_AWARE] P%d %s home-undefended bonus old=%.1f new=0.0', [player, objId, getParam(m, 'WEIGHT_HOME_UNDEFENDED')]));
      } else priority += getParam(m, 'WEIGHT_HOME_UNDEFENDED');
    }
    if (battleRound === 1) {
      priority += getParam(m, 'WEIGHT_SCORING_URGENCY');
      if (state === 'uncontrolled' && !isHome && !isEnemyHome) priority += 1.0;
    } else if (battleRound === 2) {
      if (state === 'uncontrolled' || state === 'enemy_weak') priority += getParam(m, 'URGENCY_ROUND_2_CONTEST');
      else if (state === 'contested') priority += getParam(m, 'URGENCY_ROUND_2_CONTEST') * 0.8;
      else if (state === 'held_safe' || state === 'held_threatened') priority += getParam(m, 'URGENCY_ROUND_2_CONTEST') * 0.6;
      if (!isHome && !isEnemyHome) priority += 1.5;
    } else if (battleRound === 3) {
      if (state === 'held_threatened') priority += getParam(m, 'URGENCY_ROUND_3_HOLD');
      else if (state === 'contested') priority += getParam(m, 'URGENCY_ROUND_3_HOLD') * 1.2;
      else if (state === 'enemy_weak') priority += getParam(m, 'URGENCY_ROUND_3_HOLD');
    } else if (battleRound >= 4) {
      if (state === 'contested' || state === 'enemy_weak') priority += getParam(m, 'URGENCY_LATE_GAME_PUSH');
      else if (state === 'uncontrolled') priority += getParam(m, 'URGENCY_LATE_GAME_PUSH') * 0.8;
      if (battleRound >= 5 && state === 'enemy_strong') priority += getParam(m, 'URGENCY_LATE_GAME_PUSH') * 0.4;
    }
    const tempo = calculateTempoModifier(c, snapshot, player);
    if (tempo !== 1.0) {
      if (state === 'uncontrolled' || state === 'contested' || state === 'enemy_weak') priority *= tempo;
      else if (state === 'enemy_strong' && tempo > 1.0) priority += (tempo - 1.0) * 3.0;
      else if ((state === 'held_safe' || state === 'held_threatened') && tempo < 1.0) priority += (1.0 - tempo) * 2.0;
    }
    if (isEnemyHome && state === 'enemy_strong') priority -= 3.0;
    if ((state === 'enemy_weak' || state === 'enemy_strong') && battleRound >= 3) {
      let denial = 0.0;
      if (state === 'enemy_weak') denial = 1.5 + (battleRound - 2) * 0.5;
      else if (state === 'enemy_strong' && !isEnemyHome) denial = 0.5 + (battleRound - 2) * 0.5;
      if (denial > 0.0) {
        priority += denial;
        c.log(gdFormat('AIDecisionMaker: [OBJ-DENY] Objective %s: +%.1f denial bonus (state=%s, round=%d)', [objId, denial, state, battleRound]));
      }
    }
    if (state === 'held_safe') {
      const retention = battleRound === 1 ? 1.5 : 2.0 + (battleRound - 1) * 1.0;
      priority += retention;
      c.log(gdFormat('AIDecisionMaker: [OBJ-RETAIN] Objective %s: +%.1f retention bonus (round=%d)', [objId, retention, battleRound]));
    }
    if (state === 'held_threatened' && battleRound >= 2) {
      const tr = 1.5 + (battleRound - 1) * 0.75;
      priority += tr;
      c.log(gdFormat('AIDecisionMaker: [OBJ-DEFEND] Objective %s: +%.1f threatened retention bonus (round=%d)', [objId, tr, battleRound]));
    }
    const isCentral = dist(objPos, vec(BOARD_WIDTH_PX / 2.0, BOARD_HEIGHT_PX / 2.0)) <= 4.0 * PIXELS_PER_INCH;
    const heldByMe = (friendlyOc > 0 && friendlyOc > enemyOc) || (lock === player && friendlyOc === enemyOc);
    const info = { is_home: isHome, is_enemy_home: isEnemyHome, is_central: isCentral, is_held_by_me: heldByMe };
    const vpr = estimateObjectiveVpValue(c, info, player, myHolds, theirHolds);
    const vpValue = vpr.vp;
    if (vpValue > 0.0) {
      priority += vpValue * getParam(m, 'WEIGHT_VP_PER_POINT');
      vpStakeNotes.push({ id: objId, vp: vpValue, sources: vpr.sources });
    }
    const eogWithheld = get(getPrimaryAwareness(c, player), 'eog_withheld', []) as Dict[];
    if (eogWithheld.length > 0 && getParam(m, 'FIX_EOG_TIMING') >= 0.5) {
      const old = estimateObjectiveVpValue(c, info, player, myHolds, theirHolds, eogWithheld).vp;
      if (Math.abs(old - vpValue) > 0.001) c.log(gdFormat('AIDecisionMaker: [FIX_EOG_TIMING] P%d %s vp old=%.1f new=%.1f', [player, objId, old, vpValue]));
    }
    c.log(gdFormat('AIDecisionMaker: Objective %s: state=%s, friendly_oc=%d, enemy_oc=%d, priority=%.1f (tempo=%.2f, vp=%.1f)', [objId, state, friendlyOc, enemyOc, priority, tempo, vpValue]));
    if (state === 'enemy_weak' || state === 'enemy_strong') {
      c.log(`AIDecisionMaker:   ${objId} contest capacity: we can bring OC ${contestOc} within reach vs their ${enemyOc} (14.02 per-model)`);
    }
    const ev: ObjectiveEvaluation = {
      index: i,
      id: objId,
      position: objPos,
      zone: objZone,
      state,
      friendly_oc: friendlyOc,
      enemy_oc: enemyOc,
      friendly_nearby: friendlyNearby,
      enemy_nearby: enemyNearby,
      is_home: isHome,
      is_enemy_home: isEnemyHome,
      priority,
      vp_value: vpValue,
      vp_sources: vpr.sources,
      oc_needed: Math.max(0, enemyOc - friendlyOc + 1),
      contest_oc: contestOc,
      projected_enemy_oc: projectedEnemyOc,
      projected_names: projectedNames,
      enemy_arrivals: enemyArrivals,
      friendly_arrivals: friendlyArrivals,
    };
    if (oarOn) ev.obj_gap_px = Object.fromEntries(oarGaps[i]);
    if (lock > 0) ev.secured_by = lock;
    evaluations.push(ev);
  }
  if (vpStakeNotes.length > 0) {
    stableSort(vpStakeNotes, (a, b) => (a.vp as number) > (b.vp as number));
    const parts: string[] = [];
    for (let n = 0; n < Math.min(3, vpStakeNotes.length); n++) {
      const note = vpStakeNotes[n];
      parts.push(gdFormat('%s ~%.0f VP (%s)', [note.id, note.vp, (note.sources as string[]).slice(0, 2).join('; ')]));
    }
    const line = `VP stakes this round (holding ${myHolds}, enemy ${theirHolds}): ${parts.join(', ')}`;
    m.persist.lastVpStakesLine = line;
    addThinkingStep(m, line);
  } else {
    m.persist.lastVpStakesLine = '';
  }
  return evaluations;
}

export { statusOf, godotSort };
