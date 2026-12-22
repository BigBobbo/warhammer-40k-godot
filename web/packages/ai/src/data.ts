// Injected AI data (no file IO): the shipped ai_config.json, profiles and plans,
// pre-built into data/generated/ai-data.json by scripts/build-data.ts.
// Callers pass an AiData to the params/plan loaders; user overrides (Godot's
// user://ai_config.json, user://ai_profiles/, user://ai_plans/) are passed the
// same way by the app.

import type { ConfigLayer } from './params.ts';

export interface AiData {
  /** res://data/ai_config.json */
  config: unknown;
  /** res://data/ai_profiles/<file>.json, file-name order */
  profiles: Record<string, unknown>;
  /** res://data/ai_plans/<file>.json, file-name order */
  plans: Record<string, unknown>;
  /** What PlanValidator / PlanManager read besides plans (absent = nothing resolvable). */
  planEnv?: PlanEnvData;
  /** user://ai_plans/<file>.json (player-authored, searched FIRST by PlanManager.list_plans); runtime input. */
  userPlans?: Record<string, unknown>;
}

export interface PlanEnvData {
  /** deployment zone id -> parsed res://deployment_zones/<id>.json */
  zones: Record<string, unknown>;
  /** res://terrain_layouts/<id>.json ids */
  layoutIds: string[];
  /** army file -> {faction, units} of res://armies/<file>.json ({} = unreadable) */
  armies: Record<string, { faction?: unknown; units?: unknown }>;
}

/** Godot's two config layers: the shipped file, then the optional per-machine override (null = absent). */
export function configLayers(data: AiData, userConfig: unknown = null): (ConfigLayer | null)[] {
  return [
    { path: 'res://data/ai_config.json', json: data.config },
    userConfig === null ? null : { path: 'user://ai_config.json', json: userConfig },
  ];
}

/** Parse the generated JSON text (or any object of the same shape). */
export function aiDataFrom(v: unknown): AiData {
  const o = v as AiData;
  if (o === null || typeof o !== 'object' || !('config' in o) || !('profiles' in o) || !('plans' in o)) {
    throw new Error('aiDataFrom: expected {config, profiles, plans}');
  }
  return { config: o.config, profiles: o.profiles, plans: o.plans, planEnv: (o as AiData).planEnv, userPlans: (o as AiData).userPlans };
}
