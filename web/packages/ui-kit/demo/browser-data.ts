// Browser stand-in for @w40k/engine's replay/node-data.ts (which reads
// src/data/generated with node:fs): the same EngineData built from the same
// generated JSON through Vite JSON imports. The demo's Vite config aliases
// node-data.ts to this file; nothing else in the engine is replaced.

import { DeploymentZones, LeaderPairings, LoadoutResolver, TerrainLayouts } from '@w40k/engine/data';
import type { EngineData } from '@w40k/engine/engine';
import abilities from '@w40k/engine/data/generated/abilities-tables.json';
import leaders from '@w40k/engine/data/generated/leaders-pairings.json';
import loadoutIndex from '@w40k/engine/data/generated/loadout-index.json';
import legacy from '@w40k/engine/data/generated/loadout-legacy-weapons.json';
import missionCards from '@w40k/engine/data/generated/missions-cards.json';
import stratCore from '@w40k/engine/data/generated/stratagems-core.json';
import stratFaction from '@w40k/engine/data/generated/stratagems-faction.json';
import terrain from '@w40k/engine/data/generated/terrain-layouts.json';
import zones from '@w40k/engine/data/generated/zones-deployment.json';

let cached: EngineData | null = null;

export function nodeEngineData(): EngineData {
  if (cached === null) {
    cached = Object.freeze({
      leaderPairings: new LeaderPairings(leaders as never),
      terrainLayouts: new TerrainLayouts(terrain as never),
      deploymentZones: new DeploymentZones(zones as never),
      stratagems: { faction: stratFaction as never, core: stratCore as never },
      abilityTables: abilities as never,
      missionCards: missionCards as never,
      loadout: { resolver: new LoadoutResolver(loadoutIndex as never, { edition: 11 }), legacy: legacy as never },
    }) as EngineData;
  }
  return cached;
}
