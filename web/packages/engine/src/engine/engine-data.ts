// ctx.data from the parsed src/data/generated JSON files: browser-safe (no file
// access). A Node host reads the files (src/replay/node-data.ts); a browser
// host imports or fetches them; both build the same tables here.

import { LeaderPairings } from '../data/leaders/pairings.ts';
import type { LeaderPairingsData } from '../data/leaders/pairings.ts';
import { OFFICIAL_BOARDS, TerrainLayouts } from '../data/terrain/index.ts';
import type { TerrainLayoutFiles } from '../data/terrain/index.ts';
import { DeploymentZones } from '../data/zones/index.ts';
import type { DeploymentZoneFiles } from '../data/zones/index.ts';
import { LoadoutResolver } from '../data/loadout/index.ts';
import type { LegacyWeaponTables, LoadoutIndex } from '../data/loadout/index.ts';
import type { CoreStratagemData, FactionStratagemData } from '../data/stratagems/index.ts';
import type { AbilityTablesData } from '../data/abilities/tables.ts';
import type { MissionCardsData } from '../data/missions/missions.ts';
import type { EngineDataTables } from './context.ts';

/** The src/data/generated files every ctx.data table is built from. */
export const ENGINE_DATA_FILES = [
  'leaders-pairings.json',
  'terrain-layouts.json',
  'zones-deployment.json',
  'stratagems-faction.json',
  'stratagems-core.json',
  'abilities-tables.json',
  'missions-cards.json',
  'loadout-index.json',
  'loadout-legacy-weapons.json',
] as const;

export type EngineDataFile = (typeof ENGINE_DATA_FILES)[number];

/** Every EngineDataTables table from the parsed generated files (keyed by file name); frozen. */
export function engineDataFromJson(files: { readonly [F in EngineDataFile]: unknown }): Readonly<Required<EngineDataTables>> {
  return Object.freeze({
    leaderPairings: new LeaderPairings(files['leaders-pairings.json'] as LeaderPairingsData),
    terrainLayouts: new TerrainLayouts(files['terrain-layouts.json'] as TerrainLayoutFiles, OFFICIAL_BOARDS),
    deploymentZones: new DeploymentZones(files['zones-deployment.json'] as DeploymentZoneFiles),
    stratagems: { faction: files['stratagems-faction.json'] as FactionStratagemData, core: files['stratagems-core.json'] as CoreStratagemData },
    abilityTables: files['abilities-tables.json'] as AbilityTablesData,
    missionCards: files['missions-cards.json'] as MissionCardsData,
    loadout: {
      resolver: new LoadoutResolver(files['loadout-index.json'] as LoadoutIndex, { edition: 11 }),
      legacy: files['loadout-legacy-weapons.json'] as LegacyWeaponTables,
    },
  });
}
