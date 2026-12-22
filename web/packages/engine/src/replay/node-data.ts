// The engine data tables a recorded game needs, loaded from
// src/data/generated (Node only): what Godot's autoloads read from res://data
// at boot (loadout resolver + legacy weapon tables, ability effect tables,
// core + faction stratagems, leader pairings, terrain layouts, deployment
// zones). Merged into ctx.data by engineContextFor.

import { readFileSync } from 'node:fs';
import { GENERATED_DIR } from '../data/build.ts';
import { LeaderPairings } from '../data/leaders/index.ts';
import type { LeaderPairingsData } from '../data/leaders/index.ts';
import { TerrainLayouts } from '../data/terrain/index.ts';
import type { TerrainLayoutFiles } from '../data/terrain/index.ts';
import { DeploymentZones } from '../data/zones/index.ts';
import type { DeploymentZoneFiles } from '../data/zones/index.ts';
import type { EngineData } from '../engine/context.ts';
import { nodeLoadoutContext } from './godot-ui-effects.ts';

let cached: EngineData | null = null;

export function nodeEngineData(): EngineData {
  if (cached === null) {
    const read = (n: string): unknown => JSON.parse(readFileSync(GENERATED_DIR + n, 'utf8'));
    cached = {
      loadout: nodeLoadoutContext(),
      abilityTables: read('abilities-tables.json'),
      stratagems: { faction: read('stratagems-faction.json'), core: read('stratagems-core.json') },
      leaderPairings: new LeaderPairings(read('leaders-pairings.json') as LeaderPairingsData),
      terrainLayouts: new TerrainLayouts(read('terrain-layouts.json') as TerrainLayoutFiles),
      deploymentZones: new DeploymentZones(read('zones-deployment.json') as DeploymentZoneFiles),
    };
  }
  return cached;
}
