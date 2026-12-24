// Main._apply_configured_plans (Main.gd:11008-11043, PM-7a): install the menu's per-seat plan
// choice on the AI, after AIPlayer.configure (which clears every plan). The choice is
// game_config.player<N>_plan, MainMenu._selected_plan_value's three values:
//   ""      Auto: the seat stays unset, so resolvePlanFor auto-matches at decision time;
//   "none"  no plan and no auto-match (suppressPlayerPlan, NOT setPlayerPlan(p, {}): that clears
//           the attempted-match flag, so "None" would quietly mean "Auto");
//   <path>  that plan file (PlanManager.load_plan_file): "user://ai_plans/<file>" from
//           AiData.userPlans, "res://data/ai_plans/<file>" from AiData.plans.
// Only seats whose game_config.player<N>_type is "AI" are touched. An unreadable path falls back
// to Auto with a warning, as Godot's push_warning does.

import { str } from '@w40k/engine/compat';
import type { AiContext } from '../context.ts';
import type { AiData } from '../data.ts';
import { get, isEmpty, type Dict } from '../gd.ts';
import { setPlayerPlan, suppressPlayerPlan } from './consume.ts';
import { SHIPPED_PLANS_DIR, USER_PLANS_DIR } from './match.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Map);

/** PlanManager.load_plan_file(path) over the injected search path: the plan, or {} (missing / unreadable). */
export function loadPlanFile(data: AiData, path: string): Dict {
  let rec: Record<string, unknown> | undefined;
  let file = '';
  if (path.startsWith(USER_PLANS_DIR)) {
    rec = data.userPlans;
    file = path.slice(USER_PLANS_DIR.length);
  } else if (path.startsWith(SHIPPED_PLANS_DIR)) {
    rec = data.plans;
    file = path.slice(SHIPPED_PLANS_DIR.length);
  }
  const plan = rec?.[file];
  return isDict(plan) ? plan : {};
}

/**
 * _apply_configured_plans(game_config, seat_types): returns the per-seat lines Godot logs to the
 * event log (_log_plan_choice; Main.get_plan_choice_lines). Seat types are game_config's own
 * player<N>_type unless given.
 */
export function applyConfiguredPlans(c: AiContext, gameConfig: Dict, seatTypes?: { [player: number]: string }): string[] {
  const lines: string[] = [];
  for (const player of [1, 2]) {
    const type = seatTypes?.[player] ?? str(get(gameConfig, `player${player}_type`, 'HUMAN'));
    if (type !== 'AI') continue;
    const choice = str(get(gameConfig, `player${player}_plan`, ''));
    if (choice === '') {
      c.log(`Main: PM-7a — Player ${player} plan: Auto (the AI matches one at decision time)`);
      lines.push(`Player ${player} AI plan: Auto (best match)`);
      continue;
    }
    if (choice === 'none') {
      suppressPlayerPlan(c, player);
      c.log(`Main: PM-7a — Player ${player} plan: None (formula only)`);
      lines.push(`Player ${player} AI plan: None — playing off its own judgement`);
      continue;
    }
    const plan = loadPlanFile(c.data, choice);
    if (isEmpty(plan)) {
      c.log(`WARNING: Main: PM-7a — could not read plan '${choice}' for player ${player}; falling back to Auto`);
      c.log(`Main: PM-7a — Player ${player} plan '${choice}' unreadable, falling back to Auto`);
      continue;
    }
    setPlayerPlan(c, player, plan);
    c.log(`Main: PM-7a — Player ${player} plan: '${str(get(plan, 'name', '?'))}' (${choice})`);
    lines.push(`Player ${player} AI plan: ${str(get(plan, 'name', '?'))}`);
  }
  return lines;
}
