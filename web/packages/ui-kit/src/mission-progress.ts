// Live secondary-mission progress for the Missions tab (Godot SecondaryMissionPanel._build_mission_card :261-380, from
// SecondaryMissionManager.evaluate_mission_progress; ScoringController._add_mission_card): per active mission the best
// VP available now (a green border and "+N VP" badge) and one row per condition, "+" met / "-" unmet with its VP and
// SecondaryMissionManager._humanize_condition's text (Z2 sweep rows 94 / 110).

import { evaluateMissionProgress } from '@w40k/engine/missions/secondary';
import type { State } from './model.ts';

type Dict = { [k: string]: unknown };

export interface ConditionRow {
  met: boolean;
  vp: number;
  text: string;
}

export interface MissionProgressView {
  best: number;
  pendingInteraction: boolean;
  conditions: ConditionRow[];
}

const int = (v: unknown, d: number): number => Math.trunc(Number(v ?? d));

/** Godot String.capitalize on a snake_case id: "units_near" -> "Units Near" (SecondaryMissionPanel._humanize_check). */
export function humanizeCheck(check: string): string {
  return check
    .split('_')
    .filter((w) => w !== '')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

/** SecondaryMissionManager._humanize_condition (SecondaryMissionManager.gd:2744-2838). */
export function humanizeCondition(check: string, params: Dict = {}): string {
  const count = (): number => int(params.count, 1);
  switch (check) {
    case 'units_wholly_in_opponent_deployment_zone':
      return `${count()}+ units in opponent's deployment zone`;
    case 'presence_in_table_quarters':
      return `Presence in ${count()}+ table quarters`;
    case 'units_within_center_no_enemies_within':
      return `Unit within ${int(params.friendly_range, 6)}" of center, no enemies within ${int(params.enemy_range, 6)}"`;
    case 'more_units_wholly_in_no_mans_land_than_opponent':
      return 'More units in NML than opponent';
    case 'control_objectives_opponent_controlled_at_start':
      return `Control ${count()}+ opponent's objectives`;
    case 'opponent_controlled_no_objectives_at_start_and_you_control_new':
      return 'Capture objective (opponent had none)';
    case 'control_objectives_in_own_deployment_zone':
      return `Control ${count()}+ own zone objectives`;
    case 'control_objectives_in_no_mans_land':
      return `Control ${count()}+ NML objectives`;
    case 'control_tempting_target':
      return 'Control the tempting target';
    case 'control_own_zone_and_nml_objectives':
      return 'Control own zone + NML objectives';
    case 'character_models_destroyed_this_turn':
      return `${count()}+ CHARACTER destroyed this turn`;
    case 'all_enemy_characters_destroyed':
      return 'All enemy CHARACTERs destroyed';
    case 'enemy_unit_destroyed':
      return 'Enemy unit destroyed';
    case 'infantry_starting_strength_13_plus_destroyed_this_turn':
      return `${count()}+ large INFANTRY destroyed`;
    case 'monster_or_vehicle_destroyed_this_turn':
      return `${count()}+ MONSTER/VEHICLE destroyed`;
    case 'alpha_target_destroyed_this_turn':
      return 'Alpha target destroyed';
    case 'no_alpha_destroyed_but_gamma_destroyed_this_turn':
      return 'Gamma target destroyed (no alpha)';
    case 'enemy_unit_destroyed_within_objective_range':
      return 'Enemy near objective destroyed';
    case 'locus_established_within_center':
      return 'Locus established near center';
    case 'locus_established_in_opponent_deployment_zone':
      return "Locus in opponent's zone";
    case 'objectives_cleansed':
      return `${count()}+ objectives cleansed`;
    case 'teleport_homer_deployed_in_opponent_zone':
      return "Homer in opponent's zone";
    case 'teleport_homer_deployed_not_in_opponent_zone':
      return 'Homer deployed (not opponent zone)';
    case 'units_recovered_assets':
      return 'Assets recovered';
    case 'enemy_units_destroyed_this_turn':
      return 'Per enemy unit destroyed this turn';
    case 'enemy_units_destroyed_near_objective_this_turn':
      return 'Per enemy unit destroyed near an objective';
    case 'enemy_character_models_destroyed_this_turn': {
      const w = int(params.min_wounds, 0);
      return w > 0 ? `Per enemy CHARACTER (W${w}+) destroyed` : 'Per enemy CHARACTER model destroyed';
    }
    case 'enemy_models_wounds_10_plus_destroyed_this_turn':
      return `Per enemy model (W${int(params.min_wounds, 10)}+) destroyed`;
    case 'enemy_units_13_plus_destroyed_this_turn':
      return `Per enemy unit (${int(params.min_models, 13)}+ models) destroyed`;
    case 'guarded_objectives':
      return 'Per objective you guard (control)';
    case 'no_enemy_units_wholly_in_own_deployment_zone':
      return 'No enemy units wholly in your DZ';
    case 'holds_enemy_home_objective':
      return "Control opponent's home / an expansion objective";
    case 'holds_enemy_home_or_each_expansion':
      return "Control opponent's home, or every expansion objective";
    case 'units_near_board_edges':
      return params.opposite_edges === true ? 'Units near opposite battlefield edges' : 'Unit near a battlefield edge, outside your territory';
    case 'unit_outside_own_dz':
      return 'Beacon unit outside your deployment zone';
    case 'unit_outside_own_territory':
      return 'Beacon unit outside your territory';
    case 'action_completed_this_turn':
      return `${String(params.action_name ?? 'Mission')} action completed this turn`;
    default:
      return humanizeCheck(check);
  }
}

/**
 * evaluate_mission_progress for `player`, keyed by mission id, with each condition's text. The condition params come
 * from the mission's own scoring.conditions, filtered by the player's mode exactly as the evaluator filters them.
 * A throwing evaluator (a mission the engine cannot judge here) leaves the panel as it was (no progress shown).
 */
export function missionProgressByMission(state: State, player: number): Map<string, MissionProgressView> {
  const out = new Map<string, MissionProgressView>();
  let rows: ReturnType<typeof evaluateMissionProgress>;
  try {
    rows = evaluateMissionProgress(state as Dict, player);
  } catch (e) {
    console.warn(`[ui-kit missions] evaluate_mission_progress failed for P${player}:`, e);
    return out;
  }
  const ps = ((state.secondary_missions as Dict | undefined)?.player_state as Dict | undefined)?.[String(player)] as Dict | undefined;
  const mode = String(ps?.mode ?? 'tactical');
  const active = (Array.isArray(ps?.active) ? ps!.active : []) as Dict[];
  for (const r of rows) {
    const id = String(r.mission_id ?? '');
    const mission = active.find((m) => String(m.id ?? '') === id);
    const conds = ((((mission?.scoring as Dict | undefined)?.conditions ?? []) as Dict[]).filter((c) => {
      const cm = String(c.mode ?? '');
      return cm === '' || cm === mode;
    }));
    out.set(id, {
      best: Number(r.best_vp_available ?? 0),
      pendingInteraction: r.pending_interaction === true,
      conditions: (r.conditions as unknown as Dict[]).map((c, i) => ({ met: c.met === true, vp: Number(c.vp ?? 0), text: humanizeCondition(String(c.check ?? ''), ((conds[i]?.params ?? {}) as Dict)) })),
    });
  }
  return out;
}
