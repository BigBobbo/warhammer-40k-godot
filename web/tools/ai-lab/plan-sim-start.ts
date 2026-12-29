// PlanSimulator._bootstrap (40k/autoloads/PlanSimulator.gd) on Node: a new game built from two army lists, a
// deployment zone, a terrain layout, a mission and the 11e Force Dispositions, the way MainMenu's
// _initialize_game_with_config builds it (@w40k/board/setup buildNewGame: initialize_default_state, the terrain
// layout, MissionManager.initialize_mission + dispositions, the armies, the secondaries, the faction stratagems).
// The game starts in Formations, both seats AI, with PlanSimulator's game_config and, as every new game of the web app
// (Y1's app.ts), this build's rules fixes (meta.rules_profile = rulesProfileChange(): C1's defect switch; `faithful`
// leaves it out, a Godot-faithful game as the Godot PlanSimulator plays). The caller saves it and plays it
// on the benchmark runner (bench.ts), whose seeding is PlanSimulator._seed_everything's (RulesEngine /
// SecondaryMissionManager test seed, AIDecisionMaker.set_ai_seed).

import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { applyChanges } from '@w40k/engine/core';
import { rulesProfileChange } from '@w40k/engine/engine';
import { engineDataFromJson, ENGINE_DATA_FILES } from '@w40k/engine/engine-context';
import { buildNewGame } from '@w40k/board/setup';
import type { SetupTables } from '@w40k/board/setup';
import { REPO, userDataDir } from './bench.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped Godot state / config
type Dict = { [key: string]: any };

/** PlanSimulator.start's options (_normalise), the ones that shape the start state. */
export interface PlanSimOptions {
  army1: string;
  army2?: string;
  zone?: string;
  /** '' with both dispositions set: TerrainManager.get_layouts_for_matchup(d1, d2)[layoutVariant - 1]. */
  layout?: string;
  mission?: string;
  /** 11e Force Disposition per seat ('' = take_and_hold). */
  disposition1?: string;
  disposition2?: string;
  layoutVariant?: number;
  /** Leave meta.rules_profile out: Godot-faithful rules (the Godot PlanSimulator's game). Default: this build's fixes. */
  faithful?: boolean;
}

let tables: SetupTables | undefined;
function setupTables(): SetupTables {
  if (tables) return tables;
  const gen = join(REPO, 'web', 'packages', 'engine', 'src', 'data', 'generated');
  const files: Dict = {};
  for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(join(gen, f), 'utf8'));
  return (tables = { ...engineDataFromJson(files as never), armyTables: JSON.parse(readFileSync(join(gen, 'army-40kdc.json'), 'utf8')) } as SetupTables);
}

/** ArmyListManager.load_army_for_game: a path, else <user-data>/armies/<name>.json, else 40k/armies/<name>.json. */
export function resolveArmy(name: string): string | null {
  const cands = name.endsWith('.json') ? [isAbsolute(name) ? name : resolve(name)] : [join(userDataDir(), 'armies', `${name}.json`), join(REPO, '40k', 'armies', `${name}.json`)];
  return cands.find((p) => existsSync(p)) ?? null;
}

/** PlanSimulator._game_config */
function planSimGameConfig(o: Required<PlanSimOptions>, layout: string): Dict {
  return {
    terrain: layout, mission: o.mission, deployment: o.zone,
    player1_army: o.army1, player2_army: o.army2,
    player1_type: 'AI', player2_type: 'AI', ai_speed: 0,
    player1_secondary_mode: 'tactical', player2_secondary_mode: 'tactical',
    player1_fixed_missions: [], player2_fixed_missions: [],
    player1_disposition: o.disposition1, player2_disposition: o.disposition2,
    player1_name: '', player2_name: '',
    player1_plan: 'none', player2_plan: 'none',
    plan_sim: true,
  };
}

/** PlanSimulator._bootstrap's start state. `problems` lists army load / construction errors (Godot's warnings). */
export function buildPlanSimStart(opts: PlanSimOptions): { state: Dict; problems: string[]; config: Dict } | { error: string } {
  const o: Required<PlanSimOptions> = {
    army1: opts.army1, army2: opts.army2 || opts.army1, zone: opts.zone || 'hammer_anvil', layout: opts.layout ?? '',
    mission: opts.mission || 'take_and_hold', disposition1: opts.disposition1 ?? '', disposition2: opts.disposition2 ?? '',
    layoutVariant: opts.layoutVariant ?? 1, faithful: opts.faithful ?? false,
  };
  const T = setupTables();
  let layout = o.layout;
  if (layout === '' && o.disposition1 !== '' && o.disposition2 !== '') {
    // Godot's list, as the Godot PlanSimulator; an official board is played by naming it in `layout`
    const m = T.terrainLayouts.getLayoutsForMatchup(o.disposition1, o.disposition2);
    if (m.length > 0) layout = String(m[Math.min(Math.max(o.layoutVariant - 1, 0), m.length - 1)].id);
  }
  const armies: Dict = {};
  for (const [p, name] of [[1, o.army1], [2, o.army2]] as const) {
    const path = resolveArmy(name);
    if (path === null) return { error: `army '${name}' for player ${p} not found (a path, <user-data>/armies or 40k/armies)` };
    armies[p] = { name, text: readFileSync(path, 'utf8') };
  }
  const g = buildNewGame(T, {
    armies: { 1: armies[1], 2: armies[2] },
    // '' = take_and_hold, as PlanSimulator / MissionManager default it.
    dispositions: { 1: o.disposition1 || 'take_and_hold', 2: o.disposition2 || 'take_and_hold' },
    deployment: o.zone, terrain: layout, mission: o.mission, seed: 0, gameId: 'plan_sim', playerTypes: { 1: 'AI', 2: 'AI' },
  });
  const config = planSimGameConfig(o, layout);
  g.state.meta.game_config = config;
  g.state.meta.from_menu = true;
  // A new game plays this build's rules fixes, stamped as the web app stamps its new games.
  if (!o.faithful) applyChanges(g.state as never, rulesProfileChange() as never);
  return { state: g.state, problems: g.problems, config };
}
