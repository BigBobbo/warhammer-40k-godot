// Where the web game keeps the player's own plans (Godot's user://ai_plans/): one localStorage key
// per file, "w40k.ai_plans/<slug>.json" -> the file's text (kvPlanFiles). The AI reads them as
// AiData.userPlans (PlanManager's search path: user plans first, then the shipped ones).
import type { AiData } from '@w40k/ai/data';
import { kvPlanFiles, userPlansOf } from '@w40k/ai/plans/store';
import type { PlanFiles } from '@w40k/ai/plans/store';

export function browserPlanFiles(kv: Storage): PlanFiles {
  return kvPlanFiles(kv);
}

/** The AI data with this browser's plans on its search path. */
export function withUserPlans(data: AiData, userPlans: Record<string, unknown>): AiData {
  return { ...data, userPlans };
}

/** The user plans of a store (the snapshot a game starts with: the page's room and the AI worker get the same one). */
export function userPlansFrom(files: PlanFiles): Record<string, unknown> {
  return userPlansOf(files);
}
