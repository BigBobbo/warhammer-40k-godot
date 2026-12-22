// A stand-in for the Godot autoloads the SecondaryMissionManager oracle tests
// drive (GameState, MissionManager, SecondaryMissionManager): one state object
// (GameState.state, with MissionManager.objective_control_state under
// state.mission_manager) and one long-lived SmmWork (the autoload's members are
// `w.d`). Tests mutate both directly, as the GDScript tests mutate the
// autoloads; nothing is committed unless a test asks for it.
import { MISSION_CARDS } from './mission-cards.ts';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '../../src/core/registry.ts';
import { Tx } from '../../src/core/tx.ts';
import { SeedSource } from '../../src/rng/seeds.ts';
import { GENERATED_DIR } from '../../src/data/build.ts';
import { DeploymentZones } from '../../src/data/zones/index.ts';
import type { DeploymentZoneFiles } from '../../src/data/zones/index.ts';
import { SmmWork } from '../../src/missions/secondary/index.ts';
import { Phase } from '../../src/state/schema.ts';

type Obj = { [k: string]: any };

const zones = new DeploymentZones(JSON.parse(readFileSync(GENERATED_DIR + 'zones-deployment.json', 'utf8')) as DeploymentZoneFiles);

/**
 * GameState.initialize_default_state("hammer_anvil") (GameState.gd:39-77) with
 * MissionManager's empty control map. Godot's default state also loads two
 * default armies (undeployed: Recon Stomps / Custodes Lions); the oracles
 * replace them or only read deployed units, so `units` starts empty here.
 */
export function godotDefaultState(): Obj {
  return {
    meta: { game_id: 'test', turn_number: 1, battle_round: 1, active_player: 1, phase: Phase.FORMATIONS, deployment_type: 'hammer_anvil', version: '1.1.0' },
    board: { size: { width: 44, height: 60 }, deployment_zones: zones.getZones('hammer_anvil'), objectives: [], terrain: [], terrain_features: [] },
    units: {},
    players: {
      '1': { cp: 0, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 },
      '2': { cp: 0, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 },
    },
    factions: {},
    mission_manager: { objective_control_state: {} },
  };
}

/** The autoload pair: `gs` (GameState.state) and `w` (SecondaryMissionManager), deck RNG on a fixed test seed. */
export function autoloads(seed = 1001): { gs: Obj; w: SmmWork; tx: Tx } {
  const gs = godotDefaultState();
  const ctx = createContext({ data: { missionCards: MISSION_CARDS }, registry: new PhaseRegistry(), seeds: new SeedSource({ testModeSeed: seed }) });
  const tx = new Tx(gs);
  return { gs, w: new SmmWork(ctx, gs, tx), tx };
}

/** The live state with the working dump in place (what Godot's getters read). */
export function liveView(gs: Obj, w: SmmWork): Obj {
  return { ...gs, secondary_missions: w.d };
}

/** The GDScript tests' `_check(label, cond, detail)`; counts and asserts. */
export class Checks {
  passed = 0;
  check(label: string, cond: boolean, detail: unknown = ''): void {
    assert.ok(cond, `${label}${detail !== '' ? `  --  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
    this.passed += 1;
  }
}

/** Measurement.inches_to_px */
export const px = (inches: number): number => inches * 40.0;
