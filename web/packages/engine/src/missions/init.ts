// New-game mission set-up (Godot MainMenu._start_game order, MainMenu.gd:1681-1766):
//   initialize_default_state -> meta.game_config -> terrain layout
//   -> MissionManager.initialize_mission(config.mission)      [initializeMission]
//   -> armies
//   -> SecondaryMissionManager.initialize_for_game + setup_fixed_missions per
//      player in "fixed" secondary mode                          [initializeSecondariesForGame]
// No random draws happen here in Godot: the tactical decks are built and
// shuffled at the first Command phase entry (SMM.setup_tactical_deck).
// Oracle: 40k/tools/parity/export_new_game_mission_goldens.gd ->
// test/fixtures/godot-new-game-mission-goldens.json.gz (test/new-game-mission.test.ts).

import type { EngineContext, State } from '../core/registry.ts';
import { Tx } from '../core/tx.ts';
import type { Change } from '../core/diff.ts';
import { BaseMissions } from '../data/missions/missions.ts';
import { missionCardsData } from './secondary/cards.ts';
import { initializeForGame, initializeForGameTx, withSmm } from './secondary/state.ts';
import { setupFixedMissions, setupTacticalDeckTx } from './secondary/deck.ts';
import { checkAllObjectives } from './control.ts';
import { initializeDispositions11e } from './primary/lifecycle.ts';
import { setupObjectivesChanges } from './objectives.ts';
import { MISSION_SAVE_KEYS, missionState, mmPath } from './state.ts';
import { defaultState } from '../phases/setup/new-game.ts';
import type { DeploymentZones } from '../data/zones/deployment-zones.ts';
import { dictOf, get } from './util.ts';
import type { Dict } from './util.ts';

const has = (o: Dict, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/**
 * MissionManager.initialize_mission(mission_id) (MissionManager.gd:163-220), 11e:
 *   current_mission = MissionData.get_mission(id) (+ scoring_rules = scoring);
 *   the mission-specific trackers reset; objectives from the terrain layout's
 *   own markers (D3-a) or the deployment data, control map all 0, contested /
 *   sticky cleared, Chapter Approved designations; meta.mission_type = id;
 *   initialize_dispositions_11e(game_config.player1/2_disposition) (primary
 *   cards, 11e state, relic markers, meta.dispositions_11e).
 * Every write goes through `tx` (Godot wrote them in place).
 */
export function initializeMission(ctx: EngineContext, state: State, tx: Tx, missionId: string): void {
  const base = new BaseMissions(missionCardsData(ctx));
  // MissionData.get_mission falls back to take_and_hold for an unknown id itself, so Godot's
  // own "unknown mission" branch (empty dict) is unreachable and meta.mission_type keeps the
  // id as given (copied).
  let id = missionId;
  let data = base.getMission(id);
  if (Object.keys(data).length === 0) {
    ctx.logger.info(`MissionManager: Unknown mission '${id}', falling back to take_and_hold`);
    data = base.getMission('take_and_hold');
    id = 'take_and_hold';
  }
  const current: Dict = structuredClone(data);
  if (!has(current, 'scoring_rules')) current.scoring_rules = structuredClone(has(current, 'scoring') ? current.scoring : {});

  const changes: Change[] = [
    { op: 'set', path: mmPath('current_mission'), value: current },
    { op: 'set', path: mmPath('burn_in_progress'), value: {} },
    { op: 'set', path: mmPath('burned_objectives_arr'), value: [] },
    { op: 'set', path: mmPath('removed_objectives'), value: [] },
    { op: 'set', path: mmPath('supply_drop_resolved_round_4'), value: false },
    { op: 'set', path: mmPath('kills_per_round'), value: {} },
    { op: 'set', path: mmPath('character_claimed_objectives'), value: {} },
  ];
  // Not reset by initialize_mission (Godot keeps the live map; a fresh process has {}): written
  // only when the state has none, so the dump (extended hash) matches a new Godot game.
  if (get(dictOf(get(state, 'mission_manager', {})), 'units_alive_at_round_start', undefined) === undefined) {
    changes.push({ op: 'set', path: mmPath('units_alive_at_round_start'), value: {} });
  }
  tx.apply('mid_action', changes);

  const objectives = setupObjectivesChanges(state, ctx);
  tx.apply('mid_action', objectives.changes);
  ctx.logger.info(`MissionManager: Set up ${objectives.objectives.length} objectives for ${String(get(dictOf(get(state, 'meta', {})), 'deployment_type', 'hammer_anvil'))} deployment`);

  tx.apply('mid_action', [
    { op: 'set', path: mmPath('kills_this_round'), value: { '1': 0, '2': 0 } },
    { op: 'set', path: mmPath('burned_objectives_meta'), value: {} },
    { op: 'set', path: mmPath('pending_burns'), value: {} },
    { op: 'set', path: mmPath('vp_timeline'), value: {} },
    { op: 'set', path: mmPath('ritual_objectives'), value: {} },
    { op: 'set', path: mmPath('pending_rituals'), value: {} },
    { op: 'set', path: mmPath('terraformed_objectives'), value: {} },
    { op: 'set', path: mmPath('pending_terraforms'), value: {} },
    { op: 'set', path: 'meta.mission_type', value: id },
  ]);

  // GameConstants.edition >= 11: dispositions from meta.game_config (the 11e primary missions)
  const config = dictOf(get(dictOf(get(state, 'meta', {})), 'game_config', {}));
  initializeDispositions11e(ctx, state, tx, String(get(config, 'player1_disposition', 'take_and_hold')), String(get(config, 'player2_disposition', 'take_and_hold')));
  ctx.logger.info(`MissionManager: Initialized '${String(current.name ?? id)}' mission (scoring_type: ${String(current.scoring_type ?? '')})`);
}

/** TerrainManager.DEFAULT_LAYOUT (TerrainManager.gd:16), the layout its _ready loads. */
export const GODOT_BOOT_LAYOUT = 'take_and_hold_mirror_1';

/**
 * MissionManager's state in a fresh Godot process before any game: the autoload's _ready runs
 * initialize_default_mission() (MissionManager.gd:115-117) over GameState's boot state
 * (GameState._ready: initialize_default_state("hammer_anvil"); TerrainManager._ready loaded DEFAULT_LAYOUT), with no game_config, so
 * initialize_mission("take_and_hold") and, at 11e, initialize_dispositions_11e(take_and_hold,
 * take_and_hold) (Battlefield Dominance for both players). Returns get_state_for_save()'s 27 keys.
 * Oracle: 40k/tools/parity/export_boot_manager_goldens.gd -> test/fixtures/godot-boot-manager-goldens.json.
 */
export function godotBootMissionDump(ctx: EngineContext): Dict {
  const zones = (ctx.data as { deploymentZones?: DeploymentZones }).deploymentZones;
  if (zones === undefined) throw new Error('missions: godotBootMissionDump needs ctx.data.deploymentZones');
  const boot = defaultState(zones, 'hammer_anvil') as State;
  // TerrainManager's _ready (an earlier autoload) has loaded DEFAULT_LAYOUT, so the boot objectives are that
  // layout's own markers (_setup_objectives_for_deployment D3-a): the control map's keys follow their order.
  ((boot as Dict).board as Dict).terrain_layout = GODOT_BOOT_LAYOUT;
  initializeMission(ctx, boot, new Tx(boot), 'take_and_hold');
  const ms = missionState(boot as Dict) as unknown as Dict;
  const out: Dict = {};
  for (const k of MISSION_SAVE_KEYS) out[k] = structuredClone(ms[k]);
  return out;
}

/**
 * GameState.load_from_snapshot (GameState.gd:1790): MissionManager.load_state runs only when the save
 * has a "mission_manager" section, so a save without one keeps the process's MissionManager state —
 * in a fresh process, the boot mission (godotBootMissionDump). And load_state itself
 * (MissionManager.gd:3587) reads every key with a fixed default except current_mission
 * (`data.get("current_mission", current_mission)`): a section without it keeps the process's (boot)
 * current mission (Y1's review). Applied to a state just loaded from a save; returns whether anything
 * was filled in.
 */
export function applyBootMissionManager(ctx: EngineContext, state: State): boolean {
  const st = state as Dict;
  if (!Object.prototype.hasOwnProperty.call(st, 'mission_manager')) {
    st.mission_manager = godotBootMissionDump(ctx);
    ctx.logger.info('MissionManager: the save has no mission_manager section — the boot mission (take_and_hold, Battlefield Dominance for both players) stays');
    return true;
  }
  const mm = st.mission_manager;
  if (mm !== null && typeof mm === 'object' && !Array.isArray(mm) && !Object.prototype.hasOwnProperty.call(mm, 'current_mission')) {
    (mm as Dict).current_mission = godotBootMissionDump(ctx).current_mission;
    ctx.logger.info('MissionManager: the mission_manager section has no current_mission — load_state keeps the boot mission (take_and_hold)');
    return true;
  }
  return false;
}

/**
 * MainMenu P2-85 (MainMenu.gd:1747-1764), after the armies: SMM.initialize_for_game,
 * then setup_fixed_missions(p, config.playerN_fixed_missions) for a player whose
 * config.playerN_secondary_mode is "fixed" and who listed exactly two missions.
 * Returns each player's fixed set-up result (null: tactical / not attempted).
 */
export function initializeSecondariesForGame(ctx: EngineContext, state: State, tx: Tx): { [player: string]: { success: boolean; error?: string } | null } {
  const config = dictOf(get(dictOf(get(state, 'meta', {})), 'game_config', {}));
  return withSmm(ctx, state, tx, (w) => {
    initializeForGame(w);
    const out: { [player: string]: { success: boolean; error?: string } | null } = { '1': null, '2': null };
    for (const p of [1, 2]) {
      if (get<string>(config, `player${p}_secondary_mode`, 'tactical') !== 'fixed') continue;
      const fixed = get<unknown>(config, `player${p}_fixed_missions`, []);
      if (!Array.isArray(fixed) || fixed.length !== 2) continue;
      const r = setupFixedMissions(w, p, fixed.map(String));
      out[String(p)] = r;
      ctx.logger.info(r.success ? `MainMenu: Player ${p} fixed missions initialized: ${JSON.stringify(fixed)}` : `MainMenu: Failed to set up Player ${p} fixed missions: ${r.error ?? ''}`);
    }
    return out;
  });
}

/**
 * SecondaryMissionManager.initialize_for_game() ALONE (SMM:89-99), as a scenario set-up step calls it on an
 * already-deployed game: both players' secondary state back to the default, units_destroyed_this_turn,
 * objective_control_at_turn_start, active_actions {1: [], 2: []} and while_active_vp_this_window cleared.
 * No fixed-mission set-up (that is initializeSecondariesForGame, MainMenu's new-game order). Writes go
 * through `tx` (default: a fresh Tx on `state`, applied directly).
 */
export function smmInitializeForGame(ctx: EngineContext, state: State, tx: Tx = new Tx(state)): void {
  initializeForGameTx(ctx, state, tx);
}

/**
 * SecondaryMissionManager.setup_tactical_deck(player) (SMM:101-147) as a scenario step calls it, outside any
 * action: the player's tactical deck built and shuffled with the manager's RNG (reseeded from meta.game_seed
 * when the game has one), mode tactical, active / discard emptied. The same code the Command phase entry
 * runs (secondary/deck.ts setupTacticalDeckTx; Godot deck-order goldens). Writes go through `tx` (default:
 * a fresh Tx on `state`, applied directly).
 */
export function smmSetupTacticalDeck(ctx: EngineContext, state: State, player: number, tx: Tx = new Tx(state)): void {
  setupTacticalDeckTx(ctx, state, tx, Math.trunc(Number(player)));
}

/**
 * MissionManager.check_all_objectives(phase_end = true) (MissionManager.gd:360) as a scenario step calls it,
 * outside any action: control of every objective recomputed (objectives set up first when the board has
 * none), the control / contested / sticky writes applied and one objective_control_changed event per
 * changed objective emitted on `tx`. phase_end false is the mid-phase refresh (the sticky locks are kept).
 * Godot's signature cache only skips a recompute that would give the same answer, so it has no equivalent.
 * Writes go through `tx` (default: a fresh Tx on `state`, applied directly).
 */
export function mmCheckAllObjectives(ctx: EngineContext, state: State, phaseEnd = true, tx: Tx = new Tx(state)): void {
  const r = checkAllObjectives(state, ctx, { phaseEnd });
  tx.apply('check_all_objectives', r.changes);
  for (const e of r.events) tx.emit(e);
}

/**
 * The two new-game hooks for setup/new-game.ts newGameState / a lobby:
 *   initMission(state)  -> initializeMission(config.mission)   (before the armies)
 *   afterArmies(state)  -> initializeSecondariesForGame        (after the armies)
 * Each applies its writes to `state` directly (a fresh Tx per call; no history).
 */
export function newGameMissionHooks(ctx: EngineContext): { initMission: (state: State) => void; afterArmies: (state: State) => void } {
  return {
    initMission: (state) => {
      const mission = String(get(dictOf(get(dictOf(get(state, 'meta', {})), 'game_config', {})), 'mission', 'take_and_hold'));
      initializeMission(ctx, state, new Tx(state), mission);
    },
    afterArmies: (state) => void initializeSecondariesForGame(ctx, state, new Tx(state)),
  };
}
