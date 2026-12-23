// The defender's automatic casualty order (checklist 2.4, rules/casualty-preference).
// Port of scripts/rules/CasualtyPreference.gd (all).
//
// What changed against Godot (plan §2.3 rule 5, port-inventory §6 N15):
//   engine_auto_preference read AIPlayer.is_ai_player, NetworkManager.is_networked
//   and SettingsService.get_auto_allocate_wounds from the scene tree. Here they
//   come from the context: ctx.seats.isAi(owner), ctx.seats.networked,
//   ctx.settings.autoAllocateWounds.
//   MissionManager.model_in_objective_range / model_oc (always present in a
//   game) are src/missions' modelInObjectiveRange / modelOc; the marker-radius
//   fallback for "no MissionManager" harnesses is not ported (live-game
//   behaviour, as D-ENV-1 in src/weapons/README.md).
// Sorts use godotSortCustom: `_coherency_aware_order`'s comparator is not a
// strict weak order (0.001 keep tolerance), so the exact introsort order matters.

import { arrOf, dictOf, gdIntOf, get, isDict, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import { stateTerrainPieces } from '../missions/util.ts';
import { modelInObjectiveRange } from '../missions/objectiveRange.ts';
import { groupBattleShocked, modelOc } from '../missions/oc.ts';
import { godotSortCustom, codePointLess } from '../compat/sort.ts';
import { gdFormat, str } from '../compat/format.ts';
import { modelDistanceInches, pxModel } from '../rules/transports.ts';
import { modelDistancePxPrepared, DISTANCE_TOLERANCE_INCHES } from '../geometry/measure.ts';
import { COHERENCY_DISTANCE_INCHES, COHERENCY_ENVELOPE_INCHES } from '../geometry/coherency.ts';
import type { TerrainPiece } from '../geometry/terrain.ts';
import type { EngineContext } from '../engine/context.ts';
import type { AllocGroup } from './allocation.ts';

export const KEEP_CHARACTER = 100000.0;
export const KEEP_SERGEANT = 600.0;
export const KEEP_SPECIAL_WEAPON_MAX = 400.0;
export const SPECIAL_WEAPON_WEIGHT = 300.0;
export const KEEP_OBJECTIVE_AT_STAKE = 250.0;
export const KEEP_OBJECTIVE_PRESENCE = 40.0;
export const KEEP_WOUNDED = -50.0;
export const PROXIMITY_MAX = 100.0;
export const PROXIMITY_NORM_INCHES = 24.0;
export const CHARGE_DENIAL_MAX = 80.0;
export const CHARGE_DENIAL_CAP = 120.0;
export const CHARGE_THREAT_RANGE_INCHES = 15.0;
export const CHARGE_GAIN_NORM_INCHES = 2.0;

export const SERGEANT_TOKENS: readonly string[] = Object.freeze([
  'sergeant', 'serjeant', 'sarge', 'nob', 'champion', 'superior',
  'exarch', 'aspiring', 'kaptin', 'prime', 'leader', 'boss', 'princeps',
]);

/** What the preference reads besides the unit: the context (codex OC hooks, logger) and the full game state. */
export interface PrefEnv {
  ctx: EngineContext;
  state: Dict;
  /** TerrainManager.terrain_features; default state.board.terrain_features. */
  features?: readonly TerrainPiece[];
}

const clampf = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const metaOf = (u: Dict): Dict => dictOf(get(u, 'meta', {}));
const arrHas = (arr: readonly unknown[], v: unknown): boolean => arr.some((x) => x === v);
const hasPos = (m: Dict): boolean => get(m, 'position', null) != null;

function features(env: PrefEnv): readonly TerrainPiece[] {
  return env.features ?? stateTerrainPieces(env.state);
}

/**
 * Perf (not in Godot): the state's terrain pieces converted at most once per computePreferredTargets
 * call (it read them per model x objective). The call only reads the state, so every conversion in
 * it gives the same pieces; a caller's own `features` is used as before.
 */
function withCallFeatures(env: PrefEnv): PrefEnv {
  if (env.features !== undefined) return env;
  let f: readonly TerrainPiece[] | undefined;
  return { ctx: env.ctx, state: env.state, get features() { return (f ??= stateTerrainPieces(env.state)); } };
}

function log(env: PrefEnv, line: string): void {
  env.ctx.logger.info(line);
}

/**
 * CasualtyPreference.compute_preferred_targets: the die-first order of every
 * alive model index of `unit` (possibly a folded Attached unit).
 */
export function computePreferredTargets(unit: Dict, envIn: PrefEnv, opts: { defender_player?: number } = {}): number[] {
  const env = withCallFeatures(envIn);
  const models = arrOf(get(unit, 'models', [])) as Dict[];
  const alive: number[] = [];
  for (let i = 0; i < models.length; i++) if (truthy(get(dictOf(models[i]), 'alive', true))) alive.push(i);
  if (alive.length <= 1) return alive;

  const defender = gdIntOf(opts.defender_player ?? get(unit, 'owner', 0));
  const enemyUnits = gatherEnemyUnits(env.state, defender);
  const distRows = distanceMatrix(models, alive, enemyUnits);
  const specialKeep = specialWeaponKeep(unit, alive);
  const objectiveKeep = objectiveKeepOf(unit, alive, env, defender);
  const chargeKeep = chargeDenialKeep(alive, enemyUnits, distRows);
  const unitStats = dictOf(get(metaOf(unit), 'stats', {}));

  const keep = new Map<number, number>();
  for (const i of alive) {
    const m = dictOf(models[i]);
    let score = 0.0;
    if (isCharacterModel(unit, m)) score += KEEP_CHARACTER;
    if (isSergeantLike(unit, m)) score += KEEP_SERGEANT;
    score += specialKeep.get(i) ?? 0.0;
    score += objectiveKeep.get(i) ?? 0.0;
    const row = distRows.get(i) ?? [];
    if (row.length > 0) {
      let nearest = row[0];
      for (const d of row) if (d < nearest) nearest = d;
      score += PROXIMITY_MAX * clampf(nearest / PROXIMITY_NORM_INCHES, 0.0, 1.0);
    }
    score += chargeKeep.get(i) ?? 0.0;
    const w = gdIntOf(get(m, 'wounds', get(unitStats, 'wounds', 1)));
    if (gdIntOf(get(m, 'current_wounds', w)) < w) score += KEEP_WOUNDED;
    keep.set(i, score);
  }

  const order = coherencyAwareOrder(unit, alive, keep, env);
  const parts = order.map((i) => gdFormat('%s=%.0f', [str(get(dictOf(models[i]), 'id', i)), keep.get(i)]));
  log(env, gdFormat('[CasualtyPreference] %s die-first order (idx=%s): %s', [str(get(unit, 'id', get(metaOf(unit), 'name', '?'))), str(order), parts.join(', ')]));
  return order;
}

/**
 * CasualtyPreference.group_order_for: the 05.03 group order that realises a
 * die-first order (groups by the earliest position of any of their models,
 * inside the default_order buckets; ties by id, §10 decision 2d).
 */
export function groupOrderFor(groups: readonly AllocGroup[], preferred: readonly unknown[]): string[] {
  const rank = new Map<string, number>();
  const pref = preferred.map((p) => p);
  for (const g of groups) {
    let best = pref.length;
    for (const idx of g.model_indices) {
      const pos = pref.findIndex((p) => p === gdIntOf(idx));
      if (pos >= 0 && pos < best) best = pos;
    }
    rank.set(g.id, best);
  }
  const byRank = (a: string, b: string): boolean => {
    const ra = rank.get(a) as number;
    const rb = rank.get(b) as number;
    if (ra !== rb) return ra < rb;
    return codePointLess(str(a), str(b));
  };
  const woundedNc: string[] = [];
  const nc: string[] = [];
  const woundedC: string[] = [];
  const c: string[] = [];
  for (const g of groups) {
    if (g.character) (g.has_wounded ? woundedC : c).push(g.id);
    else (g.has_wounded ? woundedNc : nc).push(g.id);
  }
  for (const bucket of [woundedNc, nc, woundedC, c]) godotSortCustom(bucket, byRank);
  return [...woundedNc, ...nc, ...woundedC, ...c];
}

/**
 * CasualtyPreference.engine_auto_preference: the smart order when the computer
 * allocates for this defender (an AI seat, or a local human with "Computer
 * allocates wounds"); [] (engine default) otherwise and for networked humans.
 */
export function engineAutoPreference(targetUnit: Dict, env: PrefEnv): number[] {
  const owner = gdIntOf(get(targetUnit, 'owner', 0));
  if (owner <= 0) return [];
  if (env.ctx.seats.isAi(owner)) return computePreferredTargets(targetUnit, env, { defender_player: owner });
  if (env.ctx.seats.networked) return [];
  if (env.ctx.settings.autoAllocateWounds) return computePreferredTargets(targetUnit, env, { defender_player: owner });
  return [];
}

// ── factor: model value ─────────────────────────────────────────────

export function isCharacterModel(unit: Dict, model: Dict): boolean {
  if (truthy(get(model, 'is_character', false))) return true;
  if (arrHas(arrOf(get(model, 'keywords', [])), 'CHARACTER')) return true;
  const unitKeywords = arrOf(get(metaOf(unit), 'keywords', []));
  return arrHas(unitKeywords, 'CHARACTER') && arrOf(get(unit, 'models', [])).length === 1;
}

export function isSergeantLike(unit: Dict, model: Dict): boolean {
  let hay = (str(get(model, 'model_type', '')) + '|' + str(get(model, 'name', ''))).toLowerCase();
  const profiles = get(metaOf(unit), 'model_profiles', {});
  if (isDict(profiles)) {
    const mt = str(get(model, 'model_type', ''));
    if (Object.hasOwn(profiles, mt)) hay += '|' + str(get(dictOf(profiles[mt]), 'label', '')).toLowerCase();
  }
  for (const tok of SERGEANT_TOKENS) if (hay.includes(tok)) return true;
  return false;
}

function specialWeaponKeep(unit: Dict, alive: readonly number[]): Map<number, number> {
  const out = new Map<number, number>();
  const profiles = get(metaOf(unit), 'model_profiles', {});
  if (!isDict(profiles) || Object.keys(profiles).length === 0) return out;
  const models = arrOf(get(unit, 'models', [])) as Dict[];
  const carriers = new Map<string, number>();
  const profiled: number[] = [];
  for (const i of alive) {
    const mt = str(get(dictOf(models[i]), 'model_type', ''));
    if (mt === '' || !Object.hasOwn(profiles, mt)) continue;
    profiled.push(i);
    for (const w of arrOf(get(dictOf(profiles[mt]), 'weapons', []))) carriers.set(str(w), (carriers.get(str(w)) ?? 0) + 1);
  }
  if (profiled.length <= 1) return out;
  const minority = Math.max(1, Math.trunc(profiled.length / 3.0));
  for (const i of profiled) {
    const mt = str(get(dictOf(models[i]), 'model_type', ''));
    let bonus = 0.0;
    for (const w of arrOf(get(dictOf(profiles[mt]), 'weapons', []))) {
      const c = carriers.get(str(w)) ?? 0;
      if (c <= minority && c < profiled.length) bonus += SPECIAL_WEAPON_WEIGHT * (1.0 - c / profiled.length);
    }
    if (bonus > 0.0) out.set(i, Math.min(bonus, KEEP_SPECIAL_WEAPON_MAX));
  }
  return out;
}

// ── factor: enemy proximity + charge denial ─────────────────────────

interface EnemyUnit {
  id: string;
  models: Dict[];
}

function gatherEnemyUnits(state: Dict, defender: number): EnemyUnit[] {
  const out: EnemyUnit[] = [];
  const units = dictOf(get(state, 'units', {}));
  for (const uid of Object.keys(units)) {
    const u = dictOf(units[uid]);
    const owner = gdIntOf(get(u, 'owner', 0));
    if (owner <= 0 || owner === defender) continue;
    if (truthy(get(dictOf(get(u, 'flags', {})), 'embarked', false))) continue;
    const ms: Dict[] = [];
    for (const m of arrOf(get(u, 'models', [])) as Dict[]) if (truthy(get(m, 'alive', true)) && hasPos(m)) ms.push(m);
    if (ms.length > 0) out.push({ id: str(uid), models: ms });
  }
  return out;
}

function distanceMatrix(models: readonly Dict[], alive: readonly number[], enemyUnits: readonly EnemyUnit[]): Map<number, number[]> {
  const rows = new Map<number, number[]>();
  if (enemyUnits.length === 0) return rows;
  for (const i of alive) {
    const mi = dictOf(models[i]);
    if (!hasPos(mi)) continue;
    const row: number[] = [];
    for (const eu of enemyUnits) {
      let best = Infinity;
      for (const em of eu.models) {
        const d = modelDistanceInches(mi, em);
        if (d < best) best = d;
      }
      row.push(best);
    }
    rows.set(i, row);
  }
  return rows;
}

function chargeDenialKeep(alive: readonly number[], enemyUnits: readonly EnemyUnit[], distRows: Map<number, number[]>): Map<number, number> {
  const out = new Map<number, number>();
  if (enemyUnits.length === 0) return out;
  for (let col = 0; col < enemyUnits.length; col++) {
    let closestI = -1;
    let d1 = Infinity;
    let d2 = Infinity;
    for (const i of alive) {
      const row = distRows.get(i);
      if (row === undefined) continue;
      const d = row[col];
      if (d < d1) {
        d2 = d1;
        d1 = d;
        closestI = i;
      } else if (d < d2) {
        d2 = d;
      }
    }
    if (closestI === -1 || d1 > CHARGE_THREAT_RANGE_INCHES || d2 === Infinity) continue;
    const urgency = clampf((CHARGE_THREAT_RANGE_INCHES - d1) / CHARGE_THREAT_RANGE_INCHES, 0.0, 1.0);
    const gain = clampf((d2 - d1) / CHARGE_GAIN_NORM_INCHES, 0.0, 1.0);
    const pull = CHARGE_DENIAL_MAX * urgency * gain;
    if (pull > 0.0) out.set(closestI, Math.max((out.get(closestI) ?? 0.0) - pull, -CHARGE_DENIAL_CAP));
  }
  return out;
}

// ── factor: objective control ───────────────────────────────────────

function modelInRangeOfObjective(model: Dict, obj: Dict, env: PrefEnv): boolean {
  if (!truthy(get(model, 'alive', true)) || !hasPos(model)) return false;
  return modelInObjectiveRange(model, obj, features(env));
}

function objectiveOcTotals(env: PrefEnv, defender: number, obj: Dict): { friendly: number; enemy: number } {
  let friendly = 0;
  let enemy = 0;
  const units = dictOf(get(env.state, 'units', {}));
  for (const uid of Object.keys(units)) {
    const u = dictOf(units[uid]);
    const owner = gdIntOf(get(u, 'owner', 0));
    if (owner <= 0) continue;
    if (truthy(get(dictOf(get(u, 'flags', {})), 'embarked', false))) continue;
    if (groupBattleShocked(str(uid), units)) continue;
    let oc = 0;
    for (const m of arrOf(get(u, 'models', [])) as Dict[]) {
      if (modelInRangeOfObjective(dictOf(m), obj, env)) oc += modelOc(u, dictOf(m), env.ctx, env.state);
    }
    if (oc <= 0) continue;
    if (owner === defender) friendly += oc;
    else enemy += oc;
  }
  return { friendly, enemy };
}

function objectiveKeepOf(unit: Dict, alive: readonly number[], env: PrefEnv, defender: number): Map<number, number> {
  const out = new Map<number, number>();
  const objectives = arrOf(get(dictOf(get(env.state, 'board', {})), 'objectives', [])) as Dict[];
  if (objectives.length === 0) return out;
  const units = dictOf(get(env.state, 'units', {}));
  const uid = str(get(unit, 'id', ''));
  if (uid !== '' && Object.hasOwn(units, uid)) {
    if (groupBattleShocked(uid, units)) return out;
  } else if (truthy(get(dictOf(get(unit, 'flags', {})), 'battle_shocked', false))) {
    return out;
  }
  const models = arrOf(get(unit, 'models', [])) as Dict[];
  const layout = attachedLayout(unit, env.state);
  const candOc = new Map<number, number>();
  let anyOc = false;
  for (const i of alive) {
    let ownerUnit = unit;
    const pair = layout.cand.get(i);
    if (pair !== undefined) {
      const cid = str(layout.comp_ids[pair[0]]);
      if (cid !== uid && Object.hasOwn(units, cid)) ownerUnit = dictOf(units[cid]);
    }
    candOc.set(i, modelOc(ownerUnit, dictOf(models[i]), env.ctx, env.state));
    if ((candOc.get(i) as number) > 0) anyOc = true;
  }
  if (!anyOc) return out;
  for (const obj of objectives) {
    const inRange: number[] = [];
    for (const i of alive) {
      if ((candOc.get(i) as number) > 0 && modelInRangeOfObjective(dictOf(models[i]), dictOf(obj), env)) inRange.push(i);
    }
    if (inRange.length === 0) continue;
    const totals = objectiveOcTotals(env, defender, dictOf(obj));
    for (const i of inRange) {
      const without = totals.friendly - (candOc.get(i) as number);
      let atStake = false;
      if (totals.friendly > totals.enemy && without <= totals.enemy) atStake = true;
      else if (totals.friendly === totals.enemy && totals.friendly > 0 && without < totals.enemy) atStake = true;
      const bonus = atStake ? KEEP_OBJECTIVE_AT_STAKE : KEEP_OBJECTIVE_PRESENCE;
      out.set(i, Math.max(out.get(i) ?? 0.0, bonus));
    }
  }
  return out;
}

// ── coherency-aware ordering ────────────────────────────────────────

/**
 * CasualtyPreference.CoherencyModel: incremental "offenders if this model
 * died next" over one Attached unit's positioned models (11e thresholds:
 * one neighbour within 2"+tol, nobody beyond the 9"+tol envelope).
 */
export class CoherencyModel {
  usable = false;
  entryOf = new Map<number, number>();
  compOf: number[] = [];
  compLive: number[] = [];
  live: boolean[] = [];
  near: boolean[][] = [];
  far: boolean[][] = [];
  nbAll: number[] = [];
  farAll: number[] = [];
  nbSolo: number[] = [];
  farSolo: number[] = [];
  nLive = 0;

  constructor(models: readonly Dict[], comps: readonly number[]) {
    const n = models.length;
    this.compOf = [...comps];
    const tol = DISTANCE_TOLERANCE_INCHES;
    const cohPx = (COHERENCY_DISTANCE_INCHES + tol) * 40.0;
    const envPx = (COHERENCY_ENVELOPE_INCHES + tol) * 40.0;
    let compCount = 0;
    for (const c of comps) compCount = Math.max(compCount, c + 1);
    this.compLive = new Array<number>(compCount).fill(0);
    for (let i = 0; i < n; i++) {
      this.live.push(true);
      this.near.push(new Array<boolean>(n).fill(false));
      this.far.push(new Array<boolean>(n).fill(false));
      this.compLive[comps[i]] += 1;
    }
    const prepared = models.map((m) => pxModel(m));
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const d = modelDistancePxPrepared(prepared[i], prepared[j]);
        const isNear = d <= cohPx;
        const isFar = envPx > 0.0 && d > envPx;
        this.near[i][j] = isNear;
        this.near[j][i] = isNear;
        this.far[i][j] = isFar;
        this.far[j][i] = isFar;
      }
    }
    for (let i = 0; i < n; i++) {
      let nb = 0;
      let fr = 0;
      let nbs = 0;
      let frs = 0;
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const same = comps[i] === comps[j];
        if (this.near[i][j]) {
          nb++;
          if (same) nbs++;
        }
        if (this.far[i][j]) {
          fr++;
          if (same) frs++;
        }
      }
      this.nbAll.push(nb);
      this.farAll.push(fr);
      this.nbSolo.push(nbs);
      this.farSolo.push(frs);
    }
    this.nLive = n;
    this.usable = n >= 2;
  }

  /** 11e: one neighbour suffices (the 10e 7+-models-need-2 branch is not ported). */
  required(_count: number): number {
    return 1;
  }

  offenders(skip = -1): number {
    if (skip >= 0 && !this.live[skip]) skip = -1;
    const total = this.nLive - (skip >= 0 ? 1 : 0);
    if (total <= 1) return 0;
    const reqAll = this.required(total);
    let count = 0;
    for (let i = 0; i < this.live.length; i++) {
      if (!this.live[i] || i === skip) continue;
      let nb = this.nbAll[i];
      let fr = this.farAll[i];
      if (skip >= 0) {
        if (this.near[i][skip]) nb--;
        if (this.far[i][skip]) fr--;
      }
      if (nb >= reqAll && fr === 0) continue;
      const c = this.compOf[i];
      const csize = this.compLive[c] - (skip >= 0 && this.compOf[skip] === c ? 1 : 0);
      if (csize <= 1) continue;
      let nbs = this.nbSolo[i];
      let frs = this.farSolo[i];
      if (skip >= 0 && this.compOf[skip] === c) {
        if (this.near[i][skip]) nbs--;
        if (this.far[i][skip]) frs--;
      }
      if (nbs >= this.required(csize) && frs === 0) continue;
      count++;
    }
    return count;
  }

  offendersWithout(idx: number): number {
    return this.offenders(this.entryOf.get(idx) ?? -1);
  }

  kill(idx: number): void {
    const e = this.entryOf.get(idx);
    if (e === undefined || !this.live[e]) return;
    this.live[e] = false;
    this.nLive--;
    const c = this.compOf[e];
    this.compLive[c]--;
    for (let i = 0; i < this.live.length; i++) {
      if (!this.live[i]) continue;
      const same = this.compOf[i] === c;
      if (this.near[i][e]) {
        this.nbAll[i]--;
        if (same) this.nbSolo[i]--;
      }
      if (this.far[i][e]) {
        this.farAll[i]--;
        if (same) this.farSolo[i]--;
      }
    }
  }
}

/** AttackSequence.coherency_group_ids: the bodyguard (one hop) and its listed attached characters. */
export function coherencyGroupIds(unitId: string, units: Dict): string[] {
  let unit = dictOf(get(units, unitId, {}));
  if (Object.keys(unit).length === 0) return [unitId];
  const at = get<unknown>(unit, 'attached_to', null);
  if (at != null && str(at) !== '' && str(at) !== unitId && Object.hasOwn(units, str(at))) {
    unitId = str(at);
    unit = dictOf(units[unitId]);
  }
  const ids = [unitId];
  for (const cid of arrOf(get(dictOf(get(unit, 'attachment_data', {})), 'attached_characters', []))) {
    const c = str(cid);
    if (c !== unitId && Object.hasOwn(units, c) && !ids.includes(c)) ids.push(c);
  }
  return ids;
}

export interface AttachedLayout {
  comp_ids: string[];
  comp_models: Dict[][];
  /** candidate model index -> [component, local index] (insertion order as Godot's Dictionary). */
  cand: Map<number, [number, number]>;
}

/** CasualtyPreference._attached_layout: the folded or raw unit mapped onto its Attached unit's components. */
export function attachedLayout(unit: Dict, state: Dict): AttachedLayout {
  const ownModels = arrOf(get(unit, 'models', [])) as Dict[];
  const solo: AttachedLayout = { comp_ids: [str(get(unit, 'id', 'self'))], comp_models: [ownModels], cand: new Map() };
  for (let i = 0; i < ownModels.length; i++) solo.cand.set(i, [0, i]);
  const units = dictOf(get(state, 'units', {}));
  const ownId = str(get(unit, 'id', ''));
  if (ownId === '' || !Object.hasOwn(units, ownId)) return solo;
  const group = coherencyGroupIds(ownId, units);
  if (group.length <= 1) return solo;
  const compModels: Dict[][] = [];
  let total = 0;
  for (const gid of group) {
    const ms = arrOf(get(dictOf(get(units, gid, {})), 'models', [])) as Dict[];
    compModels.push(ms);
    total += ms.length;
  }
  const out: AttachedLayout = { comp_ids: group, comp_models: compModels, cand: new Map() };
  if (ownModels.length === total) {
    let i = 0;
    for (let c = 0; c < group.length; c++) {
      const n = compModels[c].length;
      compModels[c] = ownModels.slice(i, i + n);
      for (let local = 0; local < n; local++) {
        out.cand.set(i, [c, local]);
        i++;
      }
    }
    return out;
  }
  const ownC = group.indexOf(ownId);
  if (ownC < 0 || compModels[ownC].length !== ownModels.length) return solo;
  compModels[ownC] = ownModels;
  for (let i = 0; i < ownModels.length; i++) out.cand.set(i, [ownC, i]);
  return out;
}

export function buildCoherencyModel(unit: Dict, state: Dict): CoherencyModel {
  const layout = attachedLayout(unit, state);
  const bySlot = new Map<string, number>();
  for (const [idx, pair] of layout.cand) bySlot.set(`${pair[0]}|${pair[1]}`, idx);
  const models: Dict[] = [];
  const comps: number[] = [];
  const entryOf = new Map<number, number>();
  for (let c = 0; c < layout.comp_models.length; c++) {
    const ms = layout.comp_models[c];
    for (let local = 0; local < ms.length; local++) {
      const m = dictOf(ms[local]);
      if (!truthy(get(m, 'alive', true)) || !hasPos(m)) continue;
      const slot = `${c}|${local}`;
      if (bySlot.has(slot)) entryOf.set(bySlot.get(slot) as number, models.length);
      models.push(m);
      comps.push(c);
    }
  }
  const cm = new CoherencyModel(models, comps);
  cm.entryOf = entryOf;
  return cm;
}

function coherencyAwareOrder(unit: Dict, alive: readonly number[], keep: Map<number, number>, env: PrefEnv): number[] {
  const models = arrOf(get(unit, 'models', [])) as Dict[];
  const isChar = new Map<number, boolean>();
  for (const i of alive) isChar.set(i, isCharacterModel(unit, dictOf(models[i])));
  const cm = buildCoherencyModel(unit, env.state);
  const order: number[] = [];
  let breaks = 0;
  const remaining = [...alive];
  const less = (a: number, b: number): boolean => {
    const ka = keep.get(a) as number;
    const kb = keep.get(b) as number;
    if (Math.abs(ka - kb) > 0.001) return ka < kb;
    return a < b;
  };
  while (remaining.length > 0) {
    const ranked = godotSortCustom([...remaining], less);
    let pool = ranked.filter((i) => !(isChar.get(i) ?? false));
    if (pool.length === 0) pool = ranked;
    let chosen = pool[0];
    if (cm.usable) {
      let best = -1;
      for (const cand of pool) {
        const n = cm.offendersWithout(cand);
        if (best < 0 || n < best) {
          best = n;
          chosen = cand;
          if (n === 0) break;
        }
      }
      if (best > 0) breaks++;
    }
    order.push(chosen);
    remaining.splice(remaining.indexOf(chosen), 1);
    cm.kill(chosen);
  }
  if (breaks > 0) {
    log(env, gdFormat('[CasualtyPreference] %s — %d/%d casualty step(s) cannot avoid breaking coherency', [str(get(unit, 'id', '?')), breaks, order.length]));
  }
  return order;
}
