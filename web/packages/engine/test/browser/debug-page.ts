// Browser entry for the window.__game check (test/browser/debug-api.browser.test.ts):
// what a web page does to expose its game to Playwright MCP. It builds the engine
// context from the bundled data tables (no node:fs), takes a state, and installs
// window.__game. Bundled with Vite's library build into one IIFE.
import { createContext } from '../../src/engine/context.ts';
import type { EngineData } from '../../src/engine/context.ts';
import { engineRegistry } from '../../src/replay/registry.ts';
import { registerCodexModules } from '../../src/codex/register.ts';
import { createGameDebug, installGameDebug } from '../../src/debug/index.ts';
import { LeaderPairings } from '../../src/data/leaders/pairings.ts';
import { TerrainLayouts } from '../../src/data/terrain/index.ts';
import { DeploymentZones } from '../../src/data/zones/index.ts';
import { LoadoutResolver } from '../../src/data/loadout/index.ts';
import leaders from '../../src/data/generated/leaders-pairings.json';
import terrain from '../../src/data/generated/terrain-layouts.json';
import zones from '../../src/data/generated/zones-deployment.json';
import faction from '../../src/data/generated/stratagems-faction.json';
import core from '../../src/data/generated/stratagems-core.json';
import abilities from '../../src/data/generated/abilities-tables.json';
import loadoutIndex from '../../src/data/generated/loadout-index.json';
import legacy from '../../src/data/generated/loadout-legacy-weapons.json';
import { SeedSource } from '../../src/rng/seeds.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- generated JSON tables
const t = (v: unknown): any => v;

/** Boot a game on `state` (seeded) and install window.__game. */
function bootGame(state: { [key: string]: unknown }, seed: number): void {
  const data = {
    leaderPairings: new LeaderPairings(t(leaders)),
    terrainLayouts: new TerrainLayouts(t(terrain)),
    deploymentZones: new DeploymentZones(t(zones)),
    stratagems: { faction: t(faction), core: t(core) },
    abilityTables: t(abilities),
    loadout: { resolver: new LoadoutResolver(t(loadoutIndex), { edition: 11 }), legacy: t(legacy) },
  } as unknown as EngineData;
  const ctx = createContext({ registry: engineRegistry(), codex: registerCodexModules(), data, seeds: new SeedSource({ testModeSeed: seed }) });
  installGameDebug(createGameDebug({ ctx, state }));
}

(globalThis as unknown as { __bootGame: typeof bootGame }).__bootGame = bootGame;
