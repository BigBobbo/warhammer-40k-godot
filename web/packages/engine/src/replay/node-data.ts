// The full ctx.data table set loaded from src/data/generated (Node only): what
// Godot has loaded in every game (its autoload data managers read these files
// at start-up). Replay / segment / simulator contexts use it so that rules
// reading ctx.data (stratagems, abilities, attachments, objectives, codex
// weapon queries) see the same tables as Godot did. Loaded once, shared
// read-only (ctx.data never holds game state).

import { readFileSync } from 'node:fs';
import { GENERATED_DIR } from '../data/build.ts';
import { LeaderPairings } from '../data/leaders/pairings.ts';
import type { LeaderPairingsData } from '../data/leaders/pairings.ts';
import { TerrainLayouts } from '../data/terrain/index.ts';
import type { TerrainLayoutFiles } from '../data/terrain/index.ts';
import { DeploymentZones } from '../data/zones/index.ts';
import type { DeploymentZoneFiles } from '../data/zones/index.ts';
import type { CoreStratagemData, FactionStratagemData } from '../data/stratagems/index.ts';
import type { AbilityTablesData } from '../data/abilities/tables.ts';
import type { MissionCardsData } from '../data/missions/missions.ts';
import type { EngineData } from '../engine/context.ts';
import { nodeLoadoutContext } from './godot-ui-effects.ts';

let cached: EngineData | null = null;

/** Every generated data table as ctx.data (cached; read-only). */
export function nodeEngineData(): EngineData {
  if (cached === null) {
    const read = (n: string): unknown => JSON.parse(readFileSync(GENERATED_DIR + n, 'utf8'));
    cached = Object.freeze({
      leaderPairings: new LeaderPairings(read('leaders-pairings.json') as LeaderPairingsData),
      terrainLayouts: new TerrainLayouts(read('terrain-layouts.json') as TerrainLayoutFiles),
      deploymentZones: new DeploymentZones(read('zones-deployment.json') as DeploymentZoneFiles),
      stratagems: { faction: read('stratagems-faction.json') as FactionStratagemData, core: read('stratagems-core.json') as CoreStratagemData },
      abilityTables: read('abilities-tables.json') as AbilityTablesData,
      missionCards: read('missions-cards.json') as MissionCardsData,
      loadout: nodeLoadoutContext(),
    });
  }
  return cached;
}
