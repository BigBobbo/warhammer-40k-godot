// ctx.data for Node hosts (replay CLI, coverage, segments, tests): every table
// of EngineDataTables (src/engine/context.ts) built once from src/data/generated.
// The one place in the engine that reads the generated JSON at run time; a
// browser host builds the same object from imported JSON. Modules never read
// data files themselves: they read ctx.data.<table> (web/README.md, "ctx.data").

import { readFileSync } from 'node:fs';
import { GENERATED_DIR } from '../data/build.ts';
import { LeaderPairings } from '../data/leaders/pairings.ts';
import type { LeaderPairingsData } from '../data/leaders/pairings.ts';
import { TerrainLayouts } from '../data/terrain/index.ts';
import type { TerrainLayoutFiles } from '../data/terrain/index.ts';
import { DeploymentZones } from '../data/zones/index.ts';
import type { DeploymentZoneFiles } from '../data/zones/index.ts';
import { LoadoutResolver } from '../data/loadout/index.ts';
import type { LegacyWeaponTables, LoadoutIndex } from '../data/loadout/index.ts';
import type { CoreStratagemData, FactionStratagemData } from '../data/stratagems/index.ts';
import type { AbilityTablesData } from '../data/abilities/tables.ts';
import type { EngineDataTables } from '../engine/context.ts';

let cached: Required<EngineDataTables> | null = null;

/** Every ctx.data table, read once per process from src/data/generated (Node only). */
export function nodeEngineData(): Required<EngineDataTables> {
  if (cached === null) {
    const read = (n: string): unknown => JSON.parse(readFileSync(GENERATED_DIR + n, 'utf8'));
    cached = {
      leaderPairings: new LeaderPairings(read('leaders-pairings.json') as LeaderPairingsData),
      terrainLayouts: new TerrainLayouts(read('terrain-layouts.json') as TerrainLayoutFiles),
      deploymentZones: new DeploymentZones(read('zones-deployment.json') as DeploymentZoneFiles),
      stratagems: { faction: read('stratagems-faction.json') as FactionStratagemData, core: read('stratagems-core.json') as CoreStratagemData },
      abilityTables: read('abilities-tables.json') as AbilityTablesData,
      loadout: {
        resolver: new LoadoutResolver(read('loadout-index.json') as LoadoutIndex, { edition: 11 }),
        legacy: read('loadout-legacy-weapons.json') as LegacyWeaponTables,
      },
    };
  }
  return cached;
}
