// Tunable parameters: config layers, per-player profiles, conditional rules and
// the get_param / get_param_int resolver (AIDecisionMaker.gd:568-1600).
//
// Priority (get_param :1554): rule override > the CURRENT player's profile >
// global config (ai_config.json layers) > default.
//
// Kept for parity (ai.md §2.1): _get_base_param_value (:1518) — the base a
// `multiply` / `add` rule action starts from — loops over ALL profiles in
// insertion order and returns the FIRST profile that has the key, not the
// current player's; with neither, it returns 0.0 (the "silent-zero trap" that
// tools/ai_lab/validate_profile.py guards against), not the const default.
//
// Config and profiles are injected data (src/data.ts), never read from disk.

import { AI_PARAMS } from './params.defaults.ts';
import type { AiLogger, AiMemory, Dict, PlayerProfile } from './memory.ts';
import { SILENT_AI_LOG } from './memory.ts';
import { gdEq, gdFloat, gdInt, gdLt, get, has, isEmpty, stableSort, truthy } from './gd.ts';
import { str } from '@w40k/engine/compat';
import { addThinkingStep } from './records.ts';

const noLog: AiLogger = SILENT_AI_LOG;

/** One ai_config.json layer: its parsed JSON (or null when the file does not exist). */
export interface ConfigLayer { path: string; json: unknown }

/**
 * load_config_overrides(): layers in order (Godot: res://data/ai_config.json then
 * user://ai_config.json), later wins per key. Only `parameters` is read.
 */
export function loadConfigOverrides(m: AiMemory, layers: readonly (ConfigLayer | null)[], log: AiLogger = noLog): void {
  m.config.configOverrides.clear();
  m.config.configLoaded = false;
  for (const layer of layers) {
    if (layer === null || layer.json === null || layer.json === undefined) {
      if (layer) log(`AIDecisionMaker: No config override file at ${layer.path}`);
      continue;
    }
    const params = get(layer.json, 'parameters', {});
    if (params === null || typeof params !== 'object' || Array.isArray(params)) {
      log(`AIDecisionMaker: ${layer.path} 'parameters' must be an object`);
      continue;
    }
    const keys = params instanceof Map ? [...params.keys()] : Object.keys(params);
    for (const key of keys) m.config.configOverrides.set(String(key), get(params, String(key), null));
    m.config.configLoaded = true;
    log(`AIDecisionMaker: Loaded ${keys.length} AI param overrides from ${layer.path}`);
  }
  for (const [k, v] of m.config.configOverrides) log(`  Override: ${k} = ${str(v)}`);
}

/** load_player_profile(player, profile_data). Re-loading a player keeps its first insertion position (GDScript dict). */
export function loadPlayerProfile(m: AiMemory, player: number, profileData: unknown, log: AiLogger = noLog): void {
  const parameters = get(profileData, 'parameters', {}) as Dict;
  const rules = get(profileData, 'rules', []) as Dict[];
  m.config.playerProfiles.set(player, { parameters, rules });
  log(`AIDecisionMaker: Loaded profile for player ${player} with ${Object.keys(parameters ?? {}).length} param overrides and ${(rules ?? []).length} rules`);
}

/** clear_player_profile(player) */
export function clearPlayerProfile(m: AiMemory, player: number, log: AiLogger = noLog): void {
  m.config.playerProfiles.delete(player);
  m.caches.activeRuleOverrides.clear();
  log(`AIDecisionMaker: Cleared profile for player ${player}`);
}

/** The rule context evaluate_rules reads (decide() :3300-3349 builds it). */
export interface RuleContext {
  phase?: string;
  round?: number;
  vp_diff?: number;
  units_remaining_pct?: number;
  nearest_enemy_inches?: number;
  on_objective?: boolean;
  is_melee_unit?: boolean;
  is_vehicle?: boolean;
  unit_points?: number;
  [k: string]: unknown;
}

/** evaluate_rules(player, context): recompute the rule overrides for this context. */
export function evaluateRules(m: AiMemory, player: number, context: RuleContext): void {
  m.caches.activeRuleOverrides.clear();
  const profile = m.config.playerProfiles.get(player);
  if (profile === undefined) return;
  const rules = get(profile, 'rules', []) as Dict[];
  const sorted = stableSort([...rules], (a, b) => gdLt(get(a, 'priority', 99), get(b, 'priority', 99)));
  for (const rule of sorted) {
    if (!truthy(get(rule, 'enabled', true))) continue;
    if (checkRuleConditions(get(rule, 'conditions', []) as Dict[], context)) {
      applyRuleActions(m, get(rule, 'actions', []) as Dict[]);
      addThinkingStep(m, `Rule fired: '${str(get(rule, 'name', 'unnamed'))}'`);
    }
  }
}

/** _check_rule_conditions: ALL conditions (AND); an unknown type passes. */
export function checkRuleConditions(conditions: readonly Dict[], context: RuleContext): boolean {
  const ctx = (k: string, d: unknown) => get(context, k, d);
  for (const cond of conditions) {
    const ctype = get(cond, 'type', '');
    const cval = get(cond, 'value', null);
    switch (ctype) {
      case 'phase': if (!gdEq(ctx('phase', ''), cval)) return false; break;
      case 'round_gte': if (gdLt(ctx('round', 1), gdInt(cval))) return false; break;
      case 'round_lte': if (gdLt(gdInt(cval), ctx('round', 1))) return false; break;
      case 'vp_ahead': if (!gdLt(0, ctx('vp_diff', 0))) return false; break;
      case 'vp_behind': if (!gdLt(ctx('vp_diff', 0), 0)) return false; break;
      case 'vp_diff_gte': if (gdLt(ctx('vp_diff', 0), gdInt(cval))) return false; break;
      case 'vp_diff_lte': if (gdLt(-gdInt(cval), ctx('vp_diff', 0))) return false; break;
      case 'units_remaining_pct_lte': if (gdLt(gdFloat(cval), ctx('units_remaining_pct', 100.0))) return false; break;
      case 'enemy_within_inches': if (gdLt(gdFloat(cval), ctx('nearest_enemy_inches', 999.0))) return false; break;
      case 'on_objective': if (!truthy(ctx('on_objective', false))) return false; break;
      case 'is_melee_unit': if (!truthy(ctx('is_melee_unit', false))) return false; break;
      case 'is_vehicle': if (!truthy(ctx('is_vehicle', false))) return false; break;
      case 'unit_points_gte': if (gdLt(ctx('unit_points', 0), gdInt(cval))) return false; break;
      default: break;
    }
  }
  return true;
}

/** _apply_rule_actions: override / multiply / add into the active rule overrides. */
export function applyRuleActions(m: AiMemory, actions: readonly Dict[]): void {
  const over = m.caches.activeRuleOverrides;
  for (const action of actions) {
    const op = get(action, 'type', 'override');
    const param = get(action, 'param', '') as string;
    const value = gdFloat(get(action, 'value', 0));
    if (isEmpty(param)) continue;
    if (op === 'override') over.set(param, value);
    else if (op === 'multiply') {
      const current = over.has(param) ? (over.get(param) as number) : getBaseParamValue(m, param);
      over.set(param, current * value);
    } else if (op === 'add') {
      const current = over.has(param) ? (over.get(param) as number) : getBaseParamValue(m, param);
      over.set(param, current + value);
    }
  }
}

/** _get_base_param_value: FIRST profile (insertion order) with the key, then config, else 0.0. */
export function getBaseParamValue(m: AiMemory, name: string): number {
  for (const profile of m.config.playerProfiles.values()) {
    const params = get(profile, 'parameters', {});
    if (has(params, name)) return gdFloat(get(params, name, 0));
  }
  if (m.config.configOverrides.has(name)) return gdFloat(m.config.configOverrides.get(name));
  return 0.0;
}

function defaultFor(name: string): number {
  const p = AI_PARAMS[name];
  if (p === undefined) throw new Error(`get_param: '${name}' is not in the generated defaults (AI_PARAMS); pass a default`);
  return p.default;
}

/** get_param(name, default): rule > current player's profile > config > default. Records the read. */
export function getParam(m: AiMemory, name: string, defaultValue: number = defaultFor(name)): number {
  let v: number;
  const prof: PlayerProfile | undefined = m.caches.currentPlayer > 0 ? m.config.playerProfiles.get(m.caches.currentPlayer) : undefined;
  const profParams = prof === undefined ? undefined : get(prof, 'parameters', {});
  if (m.caches.activeRuleOverrides.has(name)) v = gdFloat(m.caches.activeRuleOverrides.get(name));
  else if (profParams !== undefined && has(profParams, name)) v = gdFloat(get(profParams, name, 0));
  else if (m.config.configOverrides.has(name)) v = gdFloat(m.config.configOverrides.get(name));
  else v = defaultValue;
  m.caches.paramReads.set(name, v);
  return v;
}

/** get_param_int(name, default): same priority, int() of the stored value. Records float(value). */
export function getParamInt(m: AiMemory, name: string, defaultValue: number = defaultFor(name)): number {
  let v: number;
  const prof = m.caches.currentPlayer > 0 ? m.config.playerProfiles.get(m.caches.currentPlayer) : undefined;
  const profParams = prof === undefined ? undefined : get(prof, 'parameters', {});
  if (m.caches.activeRuleOverrides.has(name)) v = gdInt(m.caches.activeRuleOverrides.get(name));
  else if (profParams !== undefined && has(profParams, name)) v = gdInt(get(profParams, name, 0));
  else if (m.config.configOverrides.has(name)) v = gdInt(m.config.configOverrides.get(name));
  else v = gdInt(defaultValue);
  m.caches.paramReads.set(name, v);
  return v;
}

/** take_param_reads(): drain the reads recorded since the last drain. */
export function takeParamReads(m: AiMemory): Map<string, number> {
  const out = new Map(m.caches.paramReads);
  m.caches.paramReads.clear();
  return out;
}

/** plans_enabled() (:736). */
export function plansEnabled(m: AiMemory): boolean {
  return getParam(m, 'PLANS_ENABLED', 1.0) > 0.5;
}
