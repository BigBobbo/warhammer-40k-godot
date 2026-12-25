// MissionManager's runtime state as it lives in the TS game state:
// `state.mission_manager`, the exact dump MissionManager.get_state_for_save()
// writes into a Godot snapshot (autoloads/MissionManager.gd:3548-3577; keys
// as saved, e.g. `sticky_objectives` for `_sticky_objectives`). Every write the
// mission core makes is a diff on `mission_manager.<key>...` (plan §2.3 rule 2).
//
// One key is TS-only: `objective_contested_state` (MissionManager.gd:23). Godot
// does not save it (port-inventory missions.md §3: "Add it to the state"); it
// lives next to `objective_control_state` so a save/load keeps the CONTESTED
// label. It is outside the Godot state hash (as the whole dump is).

import { arrOf, dictOf, get, isDict } from './util.ts';
import type { Dict } from './util.ts';

/** `{player, source_unit_id}`: a sticky / secured lock (MissionManager.gd:28). */
export interface StickyLock {
  player: number;
  source_unit_id: string;
  [key: string]: unknown;
}

/** The 27 keys of MissionManager.get_state_for_save, plus the TS-only contested map. */
export interface MissionManagerState {
  current_mission: Dict;
  objective_control_state: { [objectiveId: string]: number };
  /** TS-only (see header). */
  objective_contested_state: { [objectiveId: string]: boolean };
  sticky_objectives: { [objectiveId: string]: StickyLock };
  kills_this_round: { [playerKey: string]: number };
  burned_objectives_meta: Dict;
  pending_burns: Dict;
  ritual_objectives: Dict;
  pending_rituals: Dict;
  terraformed_objectives: Dict;
  pending_terraforms: Dict;
  vp_timeline: Dict;
  burn_in_progress: Dict;
  burned_objectives_arr: string[];
  removed_objectives: string[];
  supply_drop_resolved_round_4: boolean;
  /** round "3" -> {"1": n, "2": n}; plus "_3_counted" -> [unit ids] (Godot mixes both in one dict) */
  kills_per_round: Dict;
  character_claimed_objectives: Dict;
  /** round "3" -> {unit_id: owner} */
  units_alive_at_round_start: Dict;
  player_dispositions: Dict;
  player_primary_missions: Dict;
  primary_vp_this_turn: { [playerKey: string]: number };
  control_at_turn_start: Dict;
  eog_primary_scored: boolean;
  primary_state_11e: Dict;
  relic_markers_11e: unknown[];
  relic_setup_prompt_pending: boolean;
  alive_at_turn_start_11e: Dict;
}

/** The dump keys in get_state_for_save order (MissionManager.gd:3550-3576). */
export const MISSION_SAVE_KEYS: readonly (keyof MissionManagerState)[] = [
  'current_mission',
  'objective_control_state',
  'sticky_objectives',
  'kills_this_round',
  'burned_objectives_meta',
  'pending_burns',
  'ritual_objectives',
  'pending_rituals',
  'terraformed_objectives',
  'pending_terraforms',
  'vp_timeline',
  'burn_in_progress',
  'burned_objectives_arr',
  'removed_objectives',
  'supply_drop_resolved_round_4',
  'kills_per_round',
  'character_claimed_objectives',
  'units_alive_at_round_start',
  'player_dispositions',
  'player_primary_missions',
  'primary_vp_this_turn',
  'control_at_turn_start',
  'eog_primary_scored',
  'primary_state_11e',
  'relic_markers_11e',
  'relic_setup_prompt_pending',
  'alive_at_turn_start_11e',
];

/** Where the dump lives in the state. */
export const MM = 'mission_manager';

/**
 * MissionManager.load_state defaults (MissionManager.gd:3579-3608): what each
 * key reads as when the dump lacks it. `current_mission` keeps the live value in
 * Godot; with no live manager the TS default is {}.
 */
export function missionStateDefaults(): MissionManagerState {
  return {
    current_mission: {},
    objective_control_state: {},
    objective_contested_state: {},
    sticky_objectives: {},
    kills_this_round: { '1': 0, '2': 0 },
    burned_objectives_meta: {},
    pending_burns: {},
    ritual_objectives: {},
    pending_rituals: {},
    terraformed_objectives: {},
    pending_terraforms: {},
    vp_timeline: {},
    burn_in_progress: {},
    burned_objectives_arr: [],
    removed_objectives: [],
    supply_drop_resolved_round_4: false,
    kills_per_round: {},
    character_claimed_objectives: {},
    units_alive_at_round_start: {},
    player_dispositions: {},
    player_primary_missions: {},
    primary_vp_this_turn: { '1': 0, '2': 0 },
    control_at_turn_start: {},
    eog_primary_scored: false,
    primary_state_11e: {},
    relic_markers_11e: [],
    relic_setup_prompt_pending: false,
    alive_at_turn_start_11e: {},
  };
}

/**
 * A read view of `state.mission_manager` with load_state's defaults for absent
 * keys (MissionManager.load_state). The returned objects are the state's own
 * (do not mutate; write through diffs).
 */
export function missionState(state: Dict): MissionManagerState {
  const dump = get<unknown>(state, MM, {});
  const d = isDict(dump) ? dump : {};
  const out = missionStateDefaults() as unknown as Dict;
  for (const k of Object.keys(out)) if (Object.hasOwn(d, k)) out[k] = d[k];
  return out as MissionManagerState;
}

/**
 * MissionManager.get_state_for_save over a dump: the 27 Godot keys (deep
 * copies, Godot's order) plus the TS-only contested map. Absent keys take the
 * load_state defaults, so save(load(x)) is the identity on every Godot key.
 */
export function missionStateForSave(state: Dict): Dict {
  const ms = missionState(state) as unknown as Dict;
  const out: Dict = {};
  for (const k of MISSION_SAVE_KEYS) out[k] = structuredClone(ms[k]);
  out.objective_contested_state = structuredClone(ms.objective_contested_state);
  return out;
}

/** Diff path into the dump: `mission_manager.<key>[.<sub>...]`. */
export function mmPath(...segs: string[]): string {
  return [MM, ...segs].join('.');
}

/**
 * A diff setting `mission_manager.<key>.<sub>` = value. When the dump has no
 * `<key>` map yet, Godot's map is load_state's default (e.g. {"1": 0, "2": 0}),
 * so the whole default map with the new entry is written instead of a lone key.
 */
export function mmSetKey(state: Dict, key: keyof MissionManagerState, sub: string, value: unknown): { op: 'set'; path: string; value: unknown } {
  const dump = get<unknown>(state, MM, {});
  if (isDict(dump) && isDict(dump[key])) return { op: 'set', path: mmPath(key, sub), value };
  const base = missionStateDefaults()[key];
  return { op: 'set', path: mmPath(key), value: { ...(isDict(base) ? base : {}), [sub]: value } };
}

/**
 * The keys of MissionManager.objective_control_state in Godot's LIVE iteration
 * order. Godot fills the dict in board.objectives order
 * (_setup_objectives_for_deployment, MissionManager.gd:252-257) and only
 * updates values afterwards, so `for obj_id in objective_control_state` walks
 * the board order. A state read back from canonical JSON (sorted keys, as in
 * every replay bundle) iterates alphabetically instead; first-match loops
 * (_get_controlled_objectives: Triangulate / Consecrate auto-picks) must use
 * this order. Keys not on the board follow in their own order.
 */
export function objectiveControlKeysInGodotOrder(_state: Dict, map: Dict): string[] {
  // The map's own key order IS Godot's live dict order: setupObjectivesChanges inserts in
  // board.objectives order (MissionManager._setup_objectives_for_deployment), every other write
  // sets one existing key, and replay sources restore the recorded game's order
  // (replay/source.ts withGodotObjectiveOrder: board order after --bench-layout, else the save's).
  return Object.keys(map);
}
