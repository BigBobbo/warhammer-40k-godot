// Game-state types (web migration plan §4 Phase 1 item 1).
//
// Two shapes live here:
//
//  1. `GodotState` — the state EXACTLY as Godot holds it after a load
//     (40k/autoloads/GameState.gd `state`, StateSerializer.deserialize_game_state,
//     GameState.load_from_snapshot). Positions are pixels (40 px = 1 inch),
//     phases and unit statuses are Godot int enums, and a few values are not
//     plain JSON (see "Non-JSON Godot values" below). Saves, replay bundles
//     and the state hash all use this shape, so the parity work keeps it as is.
//  2. The plan §2.3 target vocabulary — enum names as strings, points in
//     inches — only where the mapping from the Godot value is trivial
//     (`phaseName`, `unitStatusName`, `pxPointToInches`, ...). The Phase 2
//     `phase_state` is deliberately NOT defined yet. Per plan decision 4
//     (2026-12-21) the canonical state keeps Godot's px and int enums through
//     Phase 3; inches and enum names are views at the API/UI edge.
//
// Field lists come from the Godot sources (GameState.initialize_default_state,
// ArmyListManager, the phases, the managers' get_state_for_save) and from a
// walk of all 827 .w40ksave fixtures in 40k/ (2026-12-21). Unknown keys are
// allowed everywhere (`[key: string]: unknown`): Godot code adds keys freely.
//
// ---------------------------------------------------------------------------
// Non-JSON Godot values, and how this engine represents them
// ---------------------------------------------------------------------------
//
// | Godot value                | On disk (.w40ksave)                               | In a loaded GodotState (TS)                      | In the state hash / replay bundles |
// |----------------------------|---------------------------------------------------|--------------------------------------------------|------------------------------------|
// | Vector2 (real_t = float32) | {"x":..,"y":..,"_type":"Vector2"}                 | GodotVector2, x/y rounded with Math.fround       | {x, y} (doubles of the float32)    |
// | Vector3 (float32)          | {"x","y","z","_type":"Vector3"}                   | GodotVector3 (Math.fround)                       | {x, y, z}                          |
// | PackedVector2Array         | {"_type":"PackedVector2Array","data":[Vector2..]} | GodotPackedVector2Array (data: GodotVector2[])   | [{x, y}, ...]                      |
// | int vs float               | ints print "3", floats "3.0" / 14 sig. digits     | JS number (see below)                            | integral floats hash as ints       |
// | int dictionary keys        | JSON keys are always strings                      | string keys                                      | n/a after a load                   |
// | {"_type": <other>}         | kept as written                                   | plain object, NOT recursed into (as Godot)       | plain object                       |
//
//  * float32: a Vector2 restored from a save holds float32 values, so every
//    restored coordinate is `Math.fround(x)`. Positions that a save stores as
//    plain {x, y} dicts (most model positions in the fixtures: 69,074 plain
//    dicts vs 279 Vector2) stay doubles, exactly as in Godot.
//  * int vs float: Godot's JSON.parse returns EVERY number as a float (double).
//    StateSerializer._normalize_int_fields then turns units.*.status/owner and
//    ten meta fields back into ints, and migrations/repairs write a few int
//    literals. JS has one number type, so a loaded TS state cannot tell 3 from
//    3.0. That is lossless for everything this engine does with a save: the
//    state hash canonicalizes integral floats to ints, and Godot parses "3"
//    and "3.0" to the same float on the next load. A byte-identical re-save
//    of a Godot-written file is NOT a goal (Godot itself does not produce one:
//    it writes timestamps).
//  * float text: Godot writes floats with 14 significant digits
//    (JSON.stringify drops full_precision below the top level), so a save is
//    lossy for doubles with more digits. The TS writer reproduces that text
//    exactly (godotJsonFloat), so a TS save loses exactly what a Godot save
//    loses.
//  * Legacy strings: a few fixtures store a position as the text of a Vector2
//    ("(120, 340)"). Godot keeps the string; so does the TS loader.

// ------------------------------------------------------------------ Godot values

/** Godot Vector2 (real_t = float32). Construct only through `new GodotVector2(x, y)`, which rounds to float32. */
export class GodotVector2 {
  readonly x: number;
  readonly y: number;
  constructor(x: number, y: number) {
    this.x = Math.fround(x);
    this.y = Math.fround(y);
  }
}

/** Godot Vector3 (float32 components). */
export class GodotVector3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  constructor(x: number, y: number, z: number) {
    this.x = Math.fround(x);
    this.y = Math.fround(y);
    this.z = Math.fround(z);
  }
}

/** Godot PackedVector2Array. */
export class GodotPackedVector2Array {
  readonly data: GodotVector2[];
  constructor(data: GodotVector2[] = []) {
    this.data = data;
  }
}

/** Any value a loaded GodotState can hold. */
export type GodotValue =
  | null
  | boolean
  | number
  | string
  | GodotVector2
  | GodotVector3
  | GodotPackedVector2Array
  | GodotValue[]
  | { [key: string]: GodotValue };

/** A point Godot may hold as a Vector2 or as a plain dict (pixels). */
export type GodotPoint = GodotVector2 | { x: number; y: number };

/** A model/objective position as found in saves: Vector2, plain {x,y}, or a legacy "(x, y)" string. */
export type GodotPosition = GodotPoint | string;

/** Player keys are the strings "1" and "2" in every per-player dict. */
export type PlayerKey = '1' | '2';
export type PerPlayer<T> = { [K in PlayerKey]?: T } & { [key: string]: T | undefined };

// ------------------------------------------------------------------ enums

/** GameStateData.Phase, in int order (SCOUT_MOVES and MORALE are deprecated slots kept so saved ints stay valid). */
export const PHASE_NAMES = [
  'FORMATIONS',
  'DEPLOYMENT',
  'REDEPLOYMENT',
  'ROLL_OFF',
  'SCOUT',
  'SCOUT_MOVES',
  'COMMAND',
  'MOVEMENT',
  'SHOOTING',
  'CHARGE',
  'FIGHT',
  'SCORING',
  'MORALE',
  'FIRST_TURN_ROLLOFF',
] as const;
export type PhaseName = (typeof PHASE_NAMES)[number];
/** Godot's int Phase value (0..13). */
export type GodotPhase = number;

export const Phase: { readonly [K in PhaseName]: number } = Object.freeze(
  Object.fromEntries(PHASE_NAMES.map((n, i) => [n, i])) as { [K in PhaseName]: number },
);

/** GameStateData.UnitStatus, in int order. */
export const UNIT_STATUS_NAMES = [
  'UNDEPLOYED',
  'DEPLOYING',
  'DEPLOYED',
  'MOVED',
  'SHOT',
  'CHARGED',
  'FOUGHT',
  'IN_RESERVES',
] as const;
export type UnitStatusName = (typeof UNIT_STATUS_NAMES)[number];
/** Godot's int UnitStatus value (0..7). */
export type GodotUnitStatus = number;

export const UnitStatus: { readonly [K in UnitStatusName]: number } = Object.freeze(
  Object.fromEntries(UNIT_STATUS_NAMES.map((n, i) => [n, i])) as { [K in UnitStatusName]: number },
);

/** GameStateData.MAX_BATTLE_ROUNDS. */
export const MAX_BATTLE_ROUNDS = 5;

/** Measurement.PX_PER_INCH. */
export const PX_PER_INCH = 40;

export function phaseName(phase: number): PhaseName | undefined {
  return Number.isInteger(phase) ? PHASE_NAMES[phase] : undefined;
}
export function phaseFromName(name: PhaseName): number {
  return PHASE_NAMES.indexOf(name);
}
export function unitStatusName(status: number): UnitStatusName | undefined {
  return Number.isInteger(status) ? UNIT_STATUS_NAMES[status] : undefined;
}
export function unitStatusFromName(name: UnitStatusName): number {
  return UNIT_STATUS_NAMES.indexOf(name);
}

// ------------------------------------------------------------------ target vocabulary (plan §2.3)

/** A point in inches, the plan §2.3 position shape. */
export interface InchPoint {
  x: number;
  y: number;
}

/** Godot pixels -> inches (plain division; no float32 rounding). */
export function pxPointToInches(p: { x: number; y: number }): InchPoint {
  return { x: p.x / PX_PER_INCH, y: p.y / PX_PER_INCH };
}
/** Inches -> Godot pixels. Use `new GodotVector2(...)` on the result where Godot stores a Vector2. */
export function inchesPointToPx(p: InchPoint): { x: number; y: number } {
  return { x: p.x * PX_PER_INCH, y: p.y * PX_PER_INCH };
}

// ------------------------------------------------------------------ meta

export interface GodotFormation {
  /** character unit id -> bodyguard unit id */
  leader_attachments: { [characterId: string]: string };
  /** transport unit id -> embarked unit ids */
  transport_embarkations: { [transportId: string]: string[] };
  reserves: Array<{ unit_id: string; reserve_type: string; attached_character_ids: string[]; [key: string]: unknown }>;
  [key: string]: unknown;
}

export interface GodotGameConfig {
  player1_type?: string; // "HUMAN" | "AI"
  player2_type?: string;
  player1_army?: string;
  player2_army?: string;
  player1_difficulty?: number;
  player2_difficulty?: number;
  player1_name?: string;
  player2_name?: string;
  player1_plan?: string;
  player2_plan?: string;
  player1_disposition?: string;
  player2_disposition?: string;
  player1_fixed_missions?: string[];
  player2_fixed_missions?: string[];
  player1_secondary_mode?: string;
  player2_secondary_mode?: string;
  mission?: string;
  deployment?: string;
  terrain?: string;
  ai_speed?: number;
  plan_sim?: boolean;
  [key: string]: unknown;
}

export interface GodotMeta {
  game_id: string;
  /** int after load (_normalize_int_fields) */
  turn_number: number;
  /** int after load; older saves only had turn_number (migration 1.0.0 -> 1.1.0 copies it) */
  battle_round?: number;
  /** 1 | 2; int after load */
  active_player: number;
  /** GameStateData.Phase int; int after load */
  phase: GodotPhase;
  deployment_type?: string;
  /** unix seconds (float); excluded from the state hash */
  created_at?: number;
  /** state version string; excluded from the state hash */
  version?: string;
  attacker?: number;
  defender?: number;
  roll_off_winner?: number;
  roll_off_choice?: string;
  roll_off_player1_roll?: number;
  roll_off_player2_roll?: number;
  first_player?: number;
  first_turn_player?: number;
  first_turn_roll_player1?: number;
  first_turn_roll_player2?: number;
  formations_declared?: boolean;
  formations_p1_confirmed?: boolean;
  formations_p2_confirmed?: boolean;
  formations?: PerPlayer<GodotFormation>;
  /** player key -> 11e disposition id */
  dispositions_11e?: PerPlayer<string>;
  /** "R<round>P<player>" marker: start-of-Command steps already applied */
  command_start_resolved?: string;
  mission_type?: string;
  game_config?: GodotGameConfig;
  from_menu?: boolean;
  from_save?: boolean;
  /** legacy */
  turn?: number;
  [key: string]: unknown;
}

// ------------------------------------------------------------------ units

export interface GodotWeapon {
  name: string;
  type: string; // "Ranged" | "Melee"
  range: string;
  attacks: string;
  ballistic_skill?: string | null;
  weapon_skill?: string;
  strength: string;
  ap: string;
  damage: string;
  special_rules?: string;
  abilities?: unknown[];
  [key: string]: unknown;
}

export interface GodotAbility {
  name: string;
  type?: string;
  description?: string;
  [key: string]: unknown;
}

export interface GodotUnitStats {
  move?: number;
  toughness?: number;
  save?: number;
  wounds?: number;
  leadership?: number;
  objective_control?: number;
  invuln?: number;
  /** pre-1.2.0 spelling; migrated to `invuln` */
  invulnerable_save?: number;
  fnp?: number;
  [key: string]: unknown;
}

export interface GodotBaseDimensions {
  length?: number;
  width?: number;
  [key: string]: unknown;
}

export interface GodotUnitMeta {
  name: string;
  display_name?: string;
  keywords: string[];
  stats?: GodotUnitStats;
  weapons?: GodotWeapon[];
  abilities?: Array<GodotAbility | string>;
  wargear?: unknown[];
  enhancements?: unknown[];
  unit_composition?: unknown;
  points?: number;
  is_warlord?: boolean;
  leader_data?: { can_lead: string[]; [key: string]: unknown };
  model_profiles?: { [profileKey: string]: unknown };
  base_type?: string;
  base_dimensions?: GodotBaseDimensions;
  damaged_profile?: { [key: string]: unknown };
  starting_strength?: number;
  [key: string]: unknown;
}

export interface GodotModel {
  id: string;
  wounds: number;
  current_wounds: number;
  /** base diameter in mm (float in a few fixtures) */
  base_mm: number;
  /** "circular" | "oval" | "rectangular"; absent = circular */
  base_type?: string | null;
  base_dimensions?: GodotBaseDimensions;
  /** pixels; null = not on the battlefield */
  position: GodotPosition | null;
  /** degrees */
  rotation?: number;
  alive: boolean;
  status_effects: unknown[];
  model_type?: string;
  invuln?: number;
  ranged_loadout?: string[];
  melee_loadout?: string[];
  [key: string]: unknown;
}

/** Per-unit flags (the phases add and clear them; values are bool, int or string). */
export interface GodotUnitFlags {
  moved?: boolean;
  advanced?: boolean;
  fell_back?: boolean;
  remained_stationary?: boolean;
  has_shot?: boolean;
  cannot_shoot?: boolean;
  cannot_charge?: boolean;
  cannot_move?: boolean;
  charged_this_turn?: boolean;
  fights_first?: boolean;
  in_engagement?: boolean;
  battle_shocked?: boolean;
  moved_max_inches?: number;
  fight_done_turn?: string;
  [key: string]: unknown;
}

export interface GodotTransportData {
  capacity: number;
  capacity_keywords: string[];
  capacity_multipliers?: { [keyword: string]: number };
  embarked_units: string[];
  [key: string]: unknown;
}

export interface GodotUnit {
  id: string;
  squad_id?: string;
  /** 1 | 2; int after load */
  owner: number;
  /** GameStateData.UnitStatus int; int after load */
  status: GodotUnitStatus;
  meta: GodotUnitMeta;
  models: GodotModel[];
  flags?: GodotUnitFlags;
  /** bodyguard unit id (for an attached CHARACTER); null when not attached */
  attached_to?: string | null;
  attachment_data?: { attached_characters: string[]; [key: string]: unknown };
  /** transport unit id; null when not embarked */
  embarked_in?: string | null;
  disembarked_this_phase?: boolean;
  disembarked_from?: string;
  transport_data?: GodotTransportData;
  reserve_type?: string;
  arrived_from_reserves_turn?: number;
  _loadout_checked?: boolean;
  _loadout_version?: number;
  [key: string]: unknown;
}

// ------------------------------------------------------------------ board

export interface GodotWall {
  id: string;
  type: string;
  start: GodotPoint;
  end: GodotPoint;
  blocks_los: boolean;
  blocks_movement: { [key: string]: boolean };
  [key: string]: unknown;
}

export interface GodotTerrainFeature {
  id: string;
  type: string;
  /** pixels; a PackedVector2Array once restored, [{x,y}] before */
  polygon: GodotPackedVector2Array | Array<{ x: number; y: number }>;
  position: GodotPosition;
  size: GodotPosition;
  /** degrees */
  rotation: number;
  height_category: string;
  traits: string[];
  can_move_through: { [key: string]: boolean };
  walls?: GodotWall[];
  category?: string;
  floor?: number;
  height_inches?: number;
  piece_class?: string;
  parent_area_id?: string;
  link_group?: string;
  is_objective?: boolean;
  objective_role?: string;
  [key: string]: unknown;
}

export interface GodotObjective {
  id: string;
  position: GodotPosition;
  radius_mm: number;
  zone?: string;
  designation?: string;
  source_pieces?: string[];
  [key: string]: unknown;
}

export interface GodotDeploymentZone {
  player: number;
  /** pixels; a few layouts carry arc descriptors or strings */
  poly: Array<{ x: number; y: number; arc?: { cx: number; cy: number; radius: number; ccw: boolean } } | string>;
  [key: string]: unknown;
}

export interface GodotBoard {
  /** inches */
  size: { width: number; height: number };
  deployment_zones: GodotDeploymentZone[];
  objectives: GodotObjective[];
  terrain: GodotTerrainFeature[];
  terrain_features?: GodotTerrainFeature[];
  /** layout id; on load Godot reloads terrain_features from this layout file */
  terrain_layout?: string;
  /** the players' territories in pixels, on a board that brings its own (the official boards; not Godot's) */
  territories?: Array<{ player: number; poly: Array<{ x: number; y: number }> }>;
  /** written by FactionAbilityManager.load_state (Ork loot objective) */
  loot_objective?: PerPlayer<string>;
  [key: string]: unknown;
}

// ------------------------------------------------------------------ players / factions

export interface GodotPlayer {
  cp: number;
  vp: number;
  primary_vp?: number;
  secondary_vp?: number;
  bonus_cp_gained_this_round?: number;
  [key: string]: unknown;
}

export interface GodotFaction {
  name: string;
  points: number;
  detachment?: string;
  detachments?: string[];
  player_name?: string;
  team_name?: string;
  /** 11 for 11e armies */
  edition?: number;
  /** army file schema (2 = 11e) */
  schema?: number;
  data_source?: string;
  created_date?: string;
  force_disposition?: string;
  [key: string]: unknown;
}

// ------------------------------------------------------------------ manager dumps
// The autoload managers' get_state_for_save() dumps, spliced into the snapshot
// by GameState.create_snapshot. Outside the state hash. Typed by their keys
// only; their inner shapes are the managers' business (Phase 2/3 ports).

export interface GodotSecondaryMissionsDump {
  player_state: { [key: string]: unknown };
  active_actions: { [key: string]: unknown };
  objective_control_at_turn_start: { [key: string]: unknown };
  units_destroyed_this_turn: unknown[];
  [key: string]: unknown;
}

export interface GodotFactionAbilityDump {
  active_effects?: { [key: string]: unknown };
  player_abilities?: { [key: string]: unknown };
  waaagh_used?: PerPlayer<boolean>;
  waaagh_active?: PerPlayer<boolean>;
  loot_objective?: PerPlayer<string>;
  bionik_workshop_results?: { [bearerId: string]: { combined_unit_id?: string; bonus_type?: string; [key: string]: unknown } };
  [key: string]: unknown;
}

export interface GodotStratagemDump {
  usage_history: { [key: string]: unknown };
  active_effects: unknown[];
  player_faction_stratagems: PerPlayer<string[]>;
  [key: string]: unknown;
}

export interface GodotMissionDump {
  current_mission?: { [key: string]: unknown };
  /** keyed by battle round; Godot holds int keys in memory, strings after a load */
  vp_timeline?: { [round: string]: unknown };
  [key: string]: unknown;
}

export interface GodotUnitAbilityDump {
  once_per_battle_used?: { [key: string]: unknown };
  once_per_round_used?: { [key: string]: unknown };
  active_ability_effects?: unknown[];
  [key: string]: unknown;
}

export interface GodotAiTurnHistoryEntry {
  player: number;
  battle_round: number;
  phase: number;
  timestamp: number;
  actions: Array<{ action_type: string; description: string; phase: number; player: number; [key: string]: unknown }>;
  [key: string]: unknown;
}

// ------------------------------------------------------------------ whole state

/** GameState.state after a load (GameState.create_snapshot() shape incl. manager dumps). */
export interface GodotState {
  meta: GodotMeta;
  board: GodotBoard;
  units: { [unitId: string]: GodotUnit };
  players: PerPlayer<GodotPlayer>;
  factions: PerPlayer<GodotFaction>;
  /** unit id -> token colour/label (UI) */
  unit_visuals?: { [unitId: string]: { color: string; label: string } };
  /** this phase's actions */
  phase_log: unknown[];
  /** completed phases ({actions: [...]}, capped) */
  history: unknown[];
  game_config?: { [key: string]: unknown };
  secondary_missions?: GodotSecondaryMissionsDump;
  faction_ability_manager?: GodotFactionAbilityDump;
  stratagem_manager?: GodotStratagemDump;
  mission_manager?: GodotMissionDump;
  unit_ability_manager?: GodotUnitAbilityDump;
  ai_turn_history?: GodotAiTurnHistoryEntry[];
  measuring_tape?: unknown[];
  [key: string]: unknown;
}

/** StateSerializer's `_serialization` block. */
export interface GodotSerializationInfo {
  /** save format version, "1.0.0" .. "1.3.0" */
  version: string;
  /** unix seconds (float) */
  timestamp: number;
  game_version: string;
  serializer: string;
  [key: string]: unknown;
}
