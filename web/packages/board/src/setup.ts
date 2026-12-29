// Game setup in the browser (plan Phase 5.4), pure: the option lists the
// MainMenu offers (armies, Force Dispositions, deployment, terrain layout), a
// new game built the way MainMenu._initialize_game_with_config does, a live
// session that starts it (FORMATIONS onwards, human seats), deployment
// formations for DEPLOY_UNIT, and save / load (entry state + recipe + action
// history -> JSON; loading replays the history through the engine).

import { startPhase } from '@w40k/engine/core';
import { Tx } from '@w40k/engine/core';
import type { EngineContext } from '@w40k/engine/engine';
import { createEngineContext } from '@w40k/engine/engine-context';
import type { engineDataFromJson } from '@w40k/engine/engine-context';
import { PrimaryMissions, loadArmyListDetailed } from '@w40k/engine/data';
import type { ArmyDataTables } from '@w40k/engine/data';
import { newGameMissionHooks } from '@w40k/engine/missions';
import { newGameState } from '@w40k/engine/phases/setup';
import { loadAllFactionStratagemsDiffs } from '@w40k/engine/stratagems';
import { applyStateChanges } from '@w40k/engine/core';
import { SeedSource } from '@w40k/engine/rng';
import { baseBounds } from '@w40k/engine/geometry';
import { defaultFacing } from './deploy-draft.ts';
import { LiveSession } from './session.ts';
import type { EngineTables, HistoryEntry, Prologue } from './session.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };

/** ctx.data for a new game: the engine tables + the army tables loadArmyList and the codex modules read (data/40kdc). */
export type SetupTables = ReturnType<typeof engineDataFromJson> & { armyTables: ArmyDataTables };

export interface SetupOptions {
  dispositions: Array<{ id: string; name: string }>;
  deployments: Array<{ id: string; name: string }>;
  /** Boards for a disposition pairing: the official ones (Event Companion v1.4) where the build has them, else Godot's layouts (TerrainManager.get_layouts_for_matchup); every 11e layout when none match. */
  layoutsFor(p1: string, p2: string): Array<{ id: string; name: string; deployments: string[] }>;
}

/** What MainMenu offers, from the engine's data tables. */
export function setupOptions(tables: SetupTables): SetupOptions {
  const primary = new PrimaryMissions(tables.missionCards);
  const zones = tables.deploymentZones;
  const layouts = tables.terrainLayouts;
  const meta = (id: string): Dict => layouts.getLayoutMetadata(id) as Dict;
  const row = (id: string) => ({ id, name: String(meta(id).name ?? meta(id).display_name ?? id), deployments: ((layouts.getRecommendedDeployments(id) as unknown[]) ?? []).map(String) });
  return {
    dispositions: primary.DISPOSITIONS.map((d) => ({ id: d, name: primary.getDispositionName(d) })),
    deployments: Object.keys(zones.files).sort().map((id) => ({ id, name: zones.getDisplayName(id) })),
    layoutsFor(p1, p2) {
      const m = layouts.getBoardsForMatchup(p1, p2).map((x) => String((x as Dict).id ?? ''));
      return (m.length ? m : layouts.getAllLayoutIds()).filter((id) => id !== '').map(row);
    },
  };
}

export interface NewGameConfig {
  /** Army list JSON texts (40k/armies/<name>.json) and their names. */
  armies: { 1: { name: string; text: string }; 2: { name: string; text: string } };
  dispositions: { 1: string; 2: string };
  deployment: string;
  terrain: string;
  /** The 10e base mission MainMenu passes to initialize_mission (objectives / UI; 11e scoring comes from the dispositions). */
  mission?: string;
  /** RulesEngine test seed (every die of the game; saved with it). */
  seed: number;
  gameId?: string;
  createdAt?: number;
  /** game_config.player<N>_type (MainMenu's seat types); 'HUMAN' for both when omitted. The engine reads it
   * where Godot asks whether a seat is human (e.g. ScoringPhase holds the 11e card action for a human only). */
  playerTypes?: { 1?: 'HUMAN' | 'AI'; 2?: 'HUMAN' | 'AI' };
  /** More game_config keys MainMenu's config carries, e.g. the secondaries' playerN_secondary_mode /
   * playerN_fixed_missions (P2-85; ui-kit secondaryChoicesConfig), read by the secondaries set-up after the armies. */
  extraConfig?: Dict;
}

export interface NewGame {
  state: Dict;
  /** Army load problems (Godot's army_load_failed / construction warnings). */
  problems: string[];
}

/** MainMenu._initialize_game_with_config with the board's picks (both seats HUMAN). */
export function buildNewGame(tables: SetupTables, cfg: NewGameConfig): NewGame {
  const problems: string[] = [];
  const armies: Dict = {};
  for (const p of [1, 2] as const) {
    const r = loadArmyListDetailed(cfg.armies[p].text, p, { tables: tables.armyTables }, cfg.armies[p].name);
    if (r.error) problems.push(`P${p} ${cfg.armies[p].name}: ${r.error}`);
    for (const e of r.construction?.errors ?? []) problems.push(`P${p} ${cfg.armies[p].name}: ${e}`);
    armies[p] = r.army;
  }
  const gameConfig = {
    player1_type: cfg.playerTypes?.[1] ?? 'HUMAN',
    player2_type: cfg.playerTypes?.[2] ?? 'HUMAN',
    player1_army: cfg.armies[1].name,
    player2_army: cfg.armies[2].name,
    player1_disposition: cfg.dispositions[1],
    player2_disposition: cfg.dispositions[2],
    deployment: cfg.deployment,
    terrain: cfg.terrain,
    mission: cfg.mission ?? 'take_and_hold',
    ...(cfg.extraConfig ?? {}),
  };
  // MissionManager.initialize_mission (+ dispositions) in newGameState's slot, then the
  // secondaries after the armies (MainMenu P2-85): the engine's own port (missions/init.ts).
  const hooks = newGameMissionHooks(createEngineContext(tables, { initialState: { meta: { game_config: gameConfig } } }));
  const state = newGameState({
    gameId: cfg.gameId ?? `board-${cfg.seed}`,
    createdAt: cfg.createdAt ?? 0,
    deploymentType: cfg.deployment,
    terrainLayout: cfg.terrain,
    gameConfig,
    zones: tables.deploymentZones as never,
    layouts: tables.terrainLayouts as never,
    armies: { 1: armies[1], 2: armies[2] },
    initMission: hooks.initMission,
  });
  hooks.afterArmies(state);
  // ArmyListManager.apply_army_to_game_state ends with StratagemManager.load_faction_stratagems_for_player
  // (ArmyListManager.gd:404-407) for each seat: the faction / detachment stratagem id lists every window
  // offer and the Stratagems panel read (stratagem_manager.player_faction_stratagems). Without them a new
  // game offers no codex stratagem at all.
  applyStateChanges(state as never, loadAllFactionStratagemsDiffs(createEngineContext(tables, { initialState: state }), state as never));
  // MainMenu after the armies: game_config stored again, and the game marked as started from the menu.
  state.meta.game_config = structuredClone(gameConfig);
  state.meta.from_menu = true;
  return { state, problems };
}

// ------------------------------------------------------------------ sessions

/** How a LiveSession was built: enough to rebuild it from a save. */
export interface SessionRecipe {
  /** The state before the prologue (a new game: FORMATIONS, not entered yet). */
  entry: Dict;
  testModeSeed: number;
  rngCounter: number;
  windowCursor: number;
  seats: 'human' | 'recorded';
  /** 'start': enter meta.phase (a new game / loaded save); 'reenter': re-run its enter() for the phase locals; 'none'. */
  prologue: 'start' | 'reenter' | 'none';
}

const recipes = new WeakMap<LiveSession, SessionRecipe>();

/** The recipe a session was built from (sessions made by liveSessionFromRecipe / newGameSession). */
export function sessionRecipe(s: LiveSession): SessionRecipe | undefined {
  return recipes.get(s);
}

/** A live session from a recipe (new game or loaded save). */
export function liveSessionFromRecipe(tables: EngineTables, r: SessionRecipe): LiveSession {
  const make = (at?: { counter: number; cursor: number; prime: boolean }): EngineContext => {
    const seeds = new SeedSource({ testModeSeed: r.testModeSeed, counter: at?.counter ?? r.rngCounter });
    const parts = r.seats === 'human' ? { seeds, seats: { isAi: () => false, networked: false } } : { seeds };
    return createEngineContext(tables, { initialState: r.entry }, parts, { windowDecisionCursor: at?.cursor ?? r.windowCursor });
  };
  const prologue: Prologue | undefined =
    r.prologue === 'start'
      ? (ctx, state) => void startPhase(ctx, state as never)
      : r.prologue === 'reenter'
        ? (ctx, state) => {
            const h = ctx.registry.get(Number(state.meta?.phase ?? -1));
            const c = ctx.seeds.counter;
            h?.enter?.(ctx, state as never, new Tx(state as never));
            ctx.seeds.counter = c;
          }
        : undefined;
  const s = new LiveSession(r.entry, make, prologue);
  recipes.set(s, structuredClone(r));
  return s;
}

/** A new game, started (FORMATIONS entered), both seats human. */
export function newGameSession(tables: SetupTables, cfg: NewGameConfig): { session: LiveSession; problems: string[] } {
  const g = buildNewGame(tables, cfg);
  const session = liveSessionFromRecipe(tables, { entry: g.state, testModeSeed: cfg.seed, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
  return { session, problems: g.problems };
}

// ------------------------------------------------------------------ deployment

/** Base footprint radius in px (circle: base_mm / 2; oval / rectangle: half the long side). */
export function footprintPx(m: Dict): number {
  const mm = m.base_type === 'circular' || !m.base_dimensions ? Number(m.base_mm ?? 32) : Math.max(Number(m.base_dimensions.length ?? 0), Number(m.base_dimensions.width ?? 0));
  return (mm * 40) / 25.4 / 2;
}

/**
 * Model positions for DEPLOY_UNIT around (cx, cy): rows of up to `perRow`
 * models, bases 0.4" apart (coherent: 2"), unit centred on the point. Ordered
 * like units[id].models (alive or not: Godot sends one entry per model).
 */
export function formationPositions(state: Dict, unitId: string, cx: number, cy: number, perRow = 5): Array<{ x: number; y: number }> {
  const models: Dict[] = state.units?.[unitId]?.models ?? [];
  const step = Math.max(...models.map((m) => footprintPx(m) * 2), 32) + 16;
  const n = models.length;
  const cols = Math.min(perRow, n);
  const rows = Math.ceil(n / cols);
  return models.map((_m, i) => {
    const r = Math.floor(i / cols);
    const c = i % cols;
    const inRow = r === rows - 1 ? n - r * cols : cols;
    return { x: cx + (c - (inRow - 1) / 2) * step, y: cy + (r - (rows - 1) / 2) * step };
  });
}

/**
 * Deployment-controller buttons Godot's get_available_actions does not list
 * (DeploymentController's reserves buttons): PLACE_IN_RESERVES as strategic
 * reserves / deep strike for an undeployed unit, kept when the engine accepts them.
 */
export function deploymentExtras(session: { validate(a: Dict): { valid: boolean } }, state: Dict, unitId: string): Dict[] {
  if (Number(state.meta?.phase) !== 1 || !state.units?.[unitId]) return [];
  return [
    { type: 'PLACE_IN_RESERVES', unit_id: unitId, reserve_type: 'strategic_reserves', description: 'Place in Strategic Reserves' },
    { type: 'PLACE_IN_RESERVES', unit_id: unitId, reserve_type: 'deep_strike', description: 'Place in Deep Strike reserves' },
  ].filter((a) => session.validate(a).valid);
}

/** The DEPLOY_UNIT action for a formation at (cx, cy). */
/**
 * A reserves arrival's formation centred at (cx, cy), every model at `rotation` (default: the enemy-facing default the
 * per-model ghost starts at, deploy-draft.defaultFacing): a block of rows spaced by the bases' own extents at that
 * rotation, 0.4" apart, so it is in coherency (2" to a neighbour AND 9" across the unit) once every model is down.
 * Strategic Reserves must be set up wholly within 6" of a battlefield edge, so by the nearest edge the block is only as
 * deep as fits in 6" (by a side edge: columns across, rows along it; by the top / bottom edge: the other way round).
 * Deep Strike (the unit's reserve type, or `placementType`) and the rest: about square (Y1 cf_g01 seq 188: 6 Deffkopta ovals in one column spanned 16", out of the 9").
 */
export function arrivalPositions(state: Dict, unitId: string, cx: number, cy: number, rotation?: number, placementType?: string): Array<{ x: number; y: number }> {
  const unit = state.units?.[unitId] ?? {};
  const models: Dict[] = unit.models ?? [];
  const n = models.length;
  if (n === 0) return [];
  const r = rotation ?? defaultFacing(state, Number(unit.owner ?? 1));
  const c = Math.abs(Math.cos(r));
  const s = Math.abs(Math.sin(r));
  // the bases' bounding box at `rotation` (px): the unrotated box turned, an upper bound for an oval
  let ex = 0;
  let ey = 0;
  for (const m of models) {
    const b = baseBounds(m as never);
    const w = b.w * 40;
    const h = b.h * 40;
    ex = Math.max(ex, w * c + h * s);
    ey = Math.max(ey, w * s + h * c);
  }
  const gap = 16;
  const band = 6 * 40;
  let cols: number;
  // a Deep Strike unit in Strategic Reserves that chose its Deep Strike rules (DeepStrikePlacementDialog) is not held to an edge
  const sr = (placementType ?? String(unit.reserve_type ?? '')) === 'strategic_reserves';
  const w = Number(state.board?.size?.width ?? 44) * 40;
  const h = Number(state.board?.size?.height ?? 60) * 40;
  const side = Math.min(cx, w - cx) <= Math.min(cy, h - cy);
  if (sr) {
    if (side) cols = Math.max(1, Math.min(n, Math.floor((band + gap) / (ex + gap))));
    else cols = Math.ceil(n / Math.max(1, Math.min(n, Math.floor((band + gap) / (ey + gap)))));
  } else cols = Math.min(n, Math.ceil(Math.sqrt(n)));
  const rows = Math.ceil(n / cols);
  if (sr) {
    // a click inside the 6" band of the nearest edge sets the block up wholly inside it (against the edge); a click
    // farther out is left where it is (and refused by the Strategic Reserves rules)
    const hold = (v: number, half: number, size: number): number => {
      if (Math.min(v, size - v) > band) return v;
      return v < size / 2 ? Math.min(Math.max(v, half + 1), band - half - 1) : Math.max(Math.min(v, size - half - 1), size - band + half + 1);
    };
    if (side) cx = hold(cx, (cols * ex + (cols - 1) * gap) / 2, w);
    else cy = hold(cy, (rows * ey + (rows - 1) * gap) / 2, h);
  }
  return models.map((_m, i) => {
    const row = Math.floor(i / cols);
    const col = i % cols;
    const inRow = row === rows - 1 ? n - row * cols : cols;
    return { x: cx + (col - (inRow - 1) / 2) * (ex + gap), y: cy + (row - (rows - 1) / 2) * (ey + gap) };
  });
}

export function deployAction(state: Dict, unitId: string, cx: number, cy: number): Dict {
  const pos = formationPositions(state, unitId, cx, cy);
  return { type: 'DEPLOY_UNIT', unit_id: unitId, model_positions: pos, model_rotations: pos.map(() => 0) };
}

// ------------------------------------------------------------------ save / load

export const SAVE_FORMAT = 'w40k-board-save';

export interface SaveFile {
  format: typeof SAVE_FORMAT;
  version: 1;
  savedAt: string;
  label: string;
  recipe: SessionRecipe;
  /** The actions as dispatched, in order. */
  history: Dict[];
  /** computeStateHash after the history (checked on load). */
  hash: number;
  /** The engine state itself (for other tools; loading rebuilds it from recipe + history). */
  state: Dict;
}

/** A save of `s` (needs its recipe: sessions made by liveSessionFromRecipe / newGameSession). */
export function saveGame(s: LiveSession, label = ''): SaveFile {
  const r = recipes.get(s);
  if (!r) throw new Error('saveGame: this session has no recipe (make it with newGameSession / liveSessionFromRecipe)');
  return {
    format: SAVE_FORMAT,
    version: 1,
    savedAt: new Date().toISOString(),
    label,
    recipe: structuredClone(r),
    history: s.history.map((h: HistoryEntry) => structuredClone(h.action)),
    hash: s.hash,
    state: structuredClone(s.state),
  };
}

/** Rebuild a saved game: the recipe's session, then its history through the engine; the final hash must match. */
export function loadGame(tables: EngineTables, save: SaveFile): LiveSession {
  if (save?.format !== SAVE_FORMAT || save.version !== 1) throw new Error(`loadGame: not a ${SAVE_FORMAT} v1 file`);
  const s = liveSessionFromRecipe(tables, save.recipe);
  for (const [i, a] of save.history.entries()) {
    const r = s.dispatch(a);
    if (!r.success) throw new Error(`loadGame: action ${i + 1} (${String(a.type)}) refused: ${r.error}`);
  }
  if (s.hash !== save.hash) throw new Error(`loadGame: state hash ${s.hash} after the history, the save says ${save.hash}`);
  // row 68: the squads' token colours / letters are view state, not in the history: Godot keeps them in the save
  // (StateSerializer), so they come back from the saved state (outside the hash)
  const vis = save.state?.unit_visuals;
  if (vis && typeof vis === 'object') (s.state as Dict).unit_visuals = structuredClone(vis);
  return s;
}
