// New-game state init: GameState.initialize_default_state (GameState.gd:39-79)
// plus the new-game steps of MainMenu._start_game (MainMenu.gd:1681-1730) that
// are not UI: game_config, terrain layout, armies. Pure: no clock, no global
// random (plan §2.3 rule 4): game_id and created_at are inputs.
//
// Plan §10 decision 8 (amended): board.layout_source = LAYOUT_SOURCE and
// board.card_data_version = CARD_DATA_VERSION record which Godot data the game
// was built on. Both are under `board`, which the state hash does not cover
// (state/hash.ts stateHashView: units, players, factions, meta).
//
// Not here (other checklist items): MissionManager.initialize_mission (mission
// core, 2.3 / session K: objectives, dispositions, primary cards) -> pass
// `initMission`; SecondaryMissionManager set-up (2.10); stratagem loading per
// player (2.8). Godot's default armies (_load_default_armies) are not loaded:
// the caller passes the two armies.
//
// Godot differences on purpose:
//   * board.terrain_features: Godot copies whatever TerrainManager held BEFORE
//     the new layout was loaded (initialize_default_state runs first), and fills
//     board.terrain_layout only when a snapshot is taken. Here both are the
//     loaded layout's, as a snapshot of the started game has them.

import { LAYOUT_SOURCE } from '../../data/terrain/layouts.ts';
import type { TerrainLayouts } from '../../data/terrain/layouts.ts';
import { CARD_DATA_VERSION } from '../../data/missions/missions.ts';
import type { DeploymentZones } from '../../data/zones/deployment-zones.ts';
import { applyArmyToGameState } from '../../data/army/apply.ts';
import { Phase } from '../../state/schema.ts';

type Obj = { [k: string]: any };

export { LAYOUT_SOURCE, CARD_DATA_VERSION };

export interface NewGameOptions {
  /** DeploymentZoneData type (Godot default "hammer_anvil"). */
  deploymentType?: string;
  /** meta.game_id (Godot: generate_game_id() from the global randi()); outside the hash. */
  gameId: string;
  /** meta.created_at (Godot: Time.get_unix_time_from_system()); outside the hash. */
  createdAt: number;
  /** meta.game_config (MainMenu config: player types, mission, terrain, armies, ...). */
  gameConfig?: Obj;
  /** TerrainManager.load_terrain_layout(name); omitted: no terrain. */
  terrainLayout?: string;
  /** ArmyListManager armies (already loaded) for players 1 and 2. */
  armies?: { 1?: Obj; 2?: Obj };
  zones: DeploymentZones;
  layouts?: TerrainLayouts;
  /** MissionManager.initialize_mission(state, mission) (mission core); runs after terrain, before armies, like MainMenu. */
  initMission?: (state: Obj) => void;
}

/** GameState.initialize_default_state(deployment_type) without the default armies. */
export function defaultState(zones: DeploymentZones, deploymentType = 'hammer_anvil', gameId = '', createdAt = 0): Obj {
  return {
    meta: {
      game_id: gameId,
      turn_number: 1,
      battle_round: 1,
      active_player: 1,
      phase: Phase.FORMATIONS,
      deployment_type: deploymentType,
      created_at: createdAt,
      version: '1.1.0',
    },
    board: {
      size: { width: 44, height: 60 },
      deployment_zones: zones.getZones(deploymentType),
      objectives: [],
      terrain: [],
      terrain_features: [],
      layout_source: LAYOUT_SOURCE,
      card_data_version: CARD_DATA_VERSION,
    },
    units: {},
    players: {
      '1': { cp: 0, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 },
      '2': { cp: 0, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 },
    },
    factions: {},
    unit_visuals: {},
    phase_log: [],
    history: [],
  };
}

/** A new game's state, ready for startPhase (FORMATIONS). */
export function newGameState(opts: NewGameOptions): Obj {
  const deploymentType = opts.deploymentType ?? 'hammer_anvil';
  const state = defaultState(opts.zones, deploymentType, opts.gameId, opts.createdAt);
  if (opts.gameConfig !== undefined) state.meta.game_config = JSON.parse(JSON.stringify(opts.gameConfig));
  if (opts.terrainLayout !== undefined) {
    if (opts.layouts === undefined) throw new Error('newGameState: terrainLayout needs layouts');
    const loaded = opts.layouts.load(opts.terrainLayout);
    state.board.terrain_features = loaded.terrain_features;
    state.board.terrain = structuredCopy(loaded.terrain_features);
    state.board.terrain_layout = loaded.current_layout;
    // the official boards: the card's own territories (px), read by missions/zones.ts ownTerritoryRect
    if (loaded.layout_source !== undefined) state.board.layout_source = loaded.layout_source;
    if (loaded.territories !== undefined) state.board.territories = loaded.territories.map((t) => ({ player: t.player, poly: t.poly.map(([x, y]) => ({ x: x * 40, y: y * 40 })) }));
  }
  opts.initMission?.(state);
  state.units = {};
  for (const p of [1, 2] as const) {
    const army = opts.armies?.[p];
    if (army !== undefined) applyArmyToGameState(state as { units: Obj; factions: Obj }, JSON.parse(JSON.stringify(army)), p);
  }
  return state;
}

/** Deep copy that keeps class instances (GodotVector2 / GodotPackedVector2Array) as plain copies of their fields. */
function structuredCopy<T>(v: T): T {
  if (Array.isArray(v)) return v.map(structuredCopy) as unknown as T;
  if (v !== null && typeof v === 'object') {
    const proto = Object.getPrototypeOf(v);
    const out = Object.create(proto) as Obj;
    for (const k of Object.keys(v as Obj)) out[k] = structuredCopy((v as Obj)[k]);
    return out as T;
  }
  return v;
}
