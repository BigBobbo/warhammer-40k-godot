// PlanManager.gd: plan listing, game identity, ranking and auto-match
// (:37-535). The search path is injected data: AiData.userPlans
// (user://ai_plans/, searched first) then AiData.plans (res://data/ai_plans/),
// each in sorted path order like _list_dir_json. A machine-local user plan
// changes AI behaviour in Godot (ai.md §4.9); here it is an explicit input.

import { godotSortCustom, str } from '@w40k/engine/compat';
import { godotDefect } from '@w40k/engine/engine';
import type { AiContext } from '../context.ts';
import type { AiData } from '../data.ts';
import { gdInt, get, has, isEmpty, type Dict } from '../gd.ts';
import { validatePlan, type ValidationResult } from './validate.ts';

export const USER_PLANS_DIR = 'user://ai_plans/';
export const SHIPPED_PLANS_DIR = 'res://data/ai_plans/';
export const MATCH_EXACT = 0;
export const MATCH_LAYOUT_WILDCARD = 1;
export const MATCH_NONE = -1;

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Map);

/** PlanManager._log: print + DebugLogger. */
function pmLog(c: AiContext, msg: string): void {
  c.log(`PlanManager: ${msg}`);
  c.debug(`[PlanManager] ${msg}`);
}

/** resolve_unit_id: the `_P<player>` mirror re-key first, then the plain id; "" when the player owns neither. */
export function resolveUnitId(planUnitId: string, player: number, units: Dict): string {
  if (planUnitId === '') return '';
  const suffixed = `${planUnitId}_P${player}`;
  if (isOwnedBy(units, suffixed, player)) return suffixed;
  if (isOwnedBy(units, planUnitId, player)) return planUnitId;
  return '';
}

function isOwnedBy(units: Dict, unitId: string, player: number): boolean {
  if (!has(units, unitId)) return false;
  const unit = units[unitId];
  if (!isDict(unit) || !has(unit, 'owner')) return true;
  return gdInt(get(unit, 'owner', 0)) === player;
}

/** units_for_player: the player's units keyed by their army-file ids (mirror suffix stripped). */
export function unitsForPlayer(snapshot: Dict, player: number): Dict {
  const out: Dict = {};
  const units = get(snapshot, 'units', {});
  if (!isDict(units)) return out;
  const suffix = `_P${player}`;
  for (const id of Object.keys(units)) {
    const unit = units[id];
    if (!isDict(unit)) continue;
    if (gdInt(get(unit, 'owner', 0)) !== player) continue;
    const key = id.endsWith(suffix) ? id.slice(0, id.length - suffix.length) : id;
    out[key] = unit;
  }
  return out;
}

export interface GameIdentity {
  army_key: string;
  identity_source: 'game_config' | 'factions';
  faction_name: string;
  detachment: string;
  zone_id: string;
  layout_id: string;
}

/** resolve_game_identity */
export function resolveGameIdentity(player: number, snapshot: Dict): GameIdentity {
  let meta = get(snapshot, 'meta', {});
  if (!isDict(meta)) meta = {};
  let board = get(snapshot, 'board', {});
  if (!isDict(board)) board = {};
  let gameConfig = get(meta, 'game_config', {});
  if (!isDict(gameConfig)) gameConfig = {};
  let factions = get(snapshot, 'factions', {});
  if (!isDict(factions)) factions = {};
  let faction = get(factions, String(player), {});
  if (!isDict(faction)) faction = {};
  const armyKey = str(get(gameConfig, `player${player}_army`, ''));
  return {
    army_key: armyKey,
    identity_source: armyKey !== '' ? 'game_config' : 'factions',
    faction_name: str(get(faction, 'name', '')),
    detachment: str(get(faction, 'detachment', '')),
    zone_id: str(get(meta, 'deployment_type', '')),
    layout_id: str(get(board, 'terrain_layout', '')),
  };
}

/** _army_faction(army_file): the army list's faction dict ({} when unreadable). */
export function armyFaction(data: AiData, armyFile: string): Dict {
  if (armyFile === '') return {};
  const a = data.planEnv?.armies[armyFile];
  const fac = a === undefined ? {} : get(a, 'faction', {});
  return isDict(fac) ? fac : {};
}

/** army_units_for_file */
export function armyUnitsForFile(data: AiData, armyFile: string): Dict {
  const a = armyFile === '' ? undefined : data.planEnv?.armies[armyFile];
  const u = a === undefined ? {} : get(a, 'units', {});
  return isDict(u) ? u : {};
}

/** _army_matches: {matched, reason}. Menu games match the army FILE; fixtures fall back to faction (+ detachment). */
export function armyMatches(data: AiData, planKeys: Dict, identity: GameIdentity): { matched: boolean; reason: string } {
  const planArmy = str(get(planKeys, 'army_file', ''));
  if (planArmy === '') return { matched: false, reason: 'plan has no keys.army_file' };
  if (identity.identity_source === 'game_config') {
    if (planArmy === identity.army_key) return { matched: true, reason: `army_file == game_config army '${identity.army_key}'` };
    return { matched: false, reason: `army_file '${planArmy}' != game_config army '${identity.army_key}'` };
  }
  const liveName = identity.faction_name;
  if (liveName === '') return { matched: false, reason: 'no game_config and no faction name in the snapshot' };
  const pf = armyFaction(data, planArmy);
  const pfName = str(get(pf, 'name', ''));
  if (pfName === '') return { matched: false, reason: `army file '${planArmy}' is unreadable, cannot fall back to faction matching` };
  if (pfName.toLowerCase() !== liveName.toLowerCase()) return { matched: false, reason: `faction '${pfName}' != live faction '${liveName}'` };
  let planDet = str(get(planKeys, 'detachment_hint', ''));
  if (planDet === '') planDet = str(get(pf, 'detachment', ''));
  const liveDet = identity.detachment;
  if (planDet !== '' && liveDet !== '' && planDet.toLowerCase() !== liveDet.toLowerCase()) {
    return { matched: false, reason: `detachment '${planDet}' != live detachment '${liveDet}'` };
  }
  return { matched: true, reason: `faction fallback: '${pfName}'/'${liveDet}'` };
}

/** rank_plan: {rank, reason}; MATCH_NONE when the plan does not apply. */
export function rankPlan(data: AiData, plan: Dict, identity: GameIdentity): { rank: number; reason: string } {
  const keys = get(plan, 'keys', {});
  if (!isDict(keys)) return { rank: MATCH_NONE, reason: 'plan has no keys block' };
  const zoneId = identity.zone_id;
  if (zoneId === '') return { rank: MATCH_NONE, reason: 'snapshot has no meta.deployment_type' };
  const army = armyMatches(data, keys, identity);
  if (!army.matched) return { rank: MATCH_NONE, reason: army.reason };
  if (str(get(keys, 'deployment_zone_id', '')) !== zoneId) return { rank: MATCH_NONE, reason: `zone '${str(get(keys, 'deployment_zone_id', ''))}' != live zone '${zoneId}'` };
  const planLayout = str(get(keys, 'terrain_layout_id', ''));
  const liveLayout = identity.layout_id;
  if (planLayout === '') return { rank: MATCH_LAYOUT_WILDCARD, reason: `${army.reason}, zone '${zoneId}', layout wildcard` };
  if (planLayout === liveLayout) return { rank: MATCH_EXACT, reason: `${army.reason}, zone '${zoneId}', layout '${liveLayout}'` };
  return { rank: MATCH_NONE, reason: `layout '${planLayout}' != live layout '${liveLayout}'` };
}

export interface PlanEntry {
  name: string;
  path: string;
  source: 'user' | 'shipped';
  plan: Dict;
  metadata: Dict;
}

function sortedEntries(rec: Record<string, unknown> | undefined): [string, unknown][] {
  if (rec === undefined) return [];
  // _list_dir_json: paths.sort() (code-point order of the file names in one directory).
  return Object.keys(rec).filter((k) => k.endsWith('.json')).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((k) => [k, rec[k]]);
}

/** list_plans(): user plans first, then shipped, each validated against its own army file (the browser badge). */
export function listPlans(c: AiContext): PlanEntry[] {
  const entries: PlanEntry[] = [];
  const sources: [Record<string, unknown> | undefined, string, 'user' | 'shipped'][] = [
    [c.data.userPlans, USER_PLANS_DIR, 'user'],
    [c.data.plans, SHIPPED_PLANS_DIR, 'shipped'],
  ];
  for (const [rec, dir, tag] of sources) {
    for (const [file, plan] of sortedEntries(rec)) {
      const path = dir + file;
      if (!isDict(plan) || isEmpty(plan)) {
        c.log(`PlanManager: Skipping unreadable plan ${path}`);
        continue;
      }
      const keys = isDict(get(plan, 'keys', {})) ? (get(plan, 'keys', {}) as Dict) : {};
      // GODOT DEFECT RES-UNIT-CAP (switch): the plan is checked against this game's reserves rule.
      const result = validatePlan(c.data.planEnv, plan, { units: armyUnitsForFile(c.data, str(get(keys, 'army_file', ''))) }, godotDefect(c.engine, 'RES-UNIT-CAP'));
      entries.push({
        name: str(get(plan, 'name', file.replace(/\.json$/, ''))),
        path,
        source: tag,
        plan,
        metadata: {
          description: str(get(plan, 'description', '')),
          author: str(get(plan, 'author', '')),
          army_file: str(get(keys, 'army_file', '')),
          deployment_zone_id: str(get(keys, 'deployment_zone_id', '')),
          terrain_layout_id: str(get(keys, 'terrain_layout_id', '')),
          valid: result.valid,
          errors: result.errors,
          warnings: result.warnings,
        },
      });
    }
  }
  pmLog(c, `Found ${entries.length} plan(s) on the search path`);
  return entries;
}

export interface PlanMatch {
  plan: Dict;
  path: string;
  name: string;
  source: string;
  rank: number;
  reason: string;
  warnings: string[];
}

/** find_plan_match_for: best valid plan for the player (rank, then user over shipped, then name, then path). */
export function findPlanMatchFor(c: AiContext, player: number, snapshot: Dict): PlanMatch | null {
  const identity = resolveGameIdentity(player, snapshot);
  if (identity.zone_id === '') {
    pmLog(c, `No plan for player ${player}: snapshot carries no meta.deployment_type`);
    return null;
  }
  const armyUnits = unitsForPlayer(snapshot, player);
  const unitCap = godotDefect(c.engine, 'RES-UNIT-CAP'); // GODOT DEFECT RES-UNIT-CAP (switch): validate.ts validateReservesCaps
  const candidates: PlanMatch[] = [];
  const rejected: string[] = [];
  for (const entry of listPlans(c)) {
    const verdict = rankPlan(c.data, entry.plan, identity);
    if (verdict.rank === MATCH_NONE) {
      rejected.push(`${entry.name} (${verdict.reason})`);
      continue;
    }
    const v: ValidationResult = validatePlan(c.data.planEnv, entry.plan, { units: armyUnits }, unitCap);
    if (!v.valid) {
      rejected.push(`${entry.name} (INVALID: ${v.errors.join('; ')})`);
      continue;
    }
    candidates.push({ plan: entry.plan, path: entry.path, name: entry.name, source: entry.source, rank: verdict.rank, reason: verdict.reason, warnings: v.warnings });
  }
  if (candidates.length === 0) {
    pmLog(c, `No plan matches for player ${player} (identity: army '${identity.army_key}' via ${identity.identity_source}, zone '${identity.zone_id}', layout '${identity.layout_id}'); considered ${rejected.length}, rejected: ${rejected.length > 0 ? rejected.join('; ') : '(none on search path)'}`);
    return null;
  }
  godotSortCustom(candidates, (a, b) => {
    if (a.rank !== b.rank) return a.rank < b.rank;
    const am = a.source === 'user';
    const bm = b.source === 'user';
    if (am !== bm) return am;
    const an = a.name.toLowerCase();
    const bn = b.name.toLowerCase();
    if (an !== bn) return an < bn;
    return a.path < b.path;
  });
  const w = candidates[0];
  pmLog(c, `Player ${player} -> plan '${w.name}' (${w.path}, rank ${w.rank}: ${w.reason})${w.warnings.length === 0 ? '' : ` [${w.warnings.length} warning(s): ${w.warnings.join('; ')}]`}`);
  return w;
}

/** find_plan_for: the plan dict, or {} when none applies. */
export function findPlanFor(c: AiContext, player: number, snapshot: Dict): Dict {
  const m = findPlanMatchFor(c, player, snapshot);
  return m === null ? {} : m.plan;
}
