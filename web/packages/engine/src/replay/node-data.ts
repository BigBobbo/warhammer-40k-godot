// The engine data tables a replayed game reads, loaded from src/data/generated
// (Node only): stratagems (core + faction rows), the ability tables and the
// loadout resolver. Phase handlers that reach the stratagem layer (Counter-
// Offensive, windows), the ability manager (phase start / end flags) or the
// attack pipeline (weapons) need them.

import { readFileSync } from 'node:fs';
import { GENERATED_DIR } from '../data/build.ts';
import type { CoreStratagemData, FactionStratagemData } from '../data/stratagems/index.ts';
import type { AbilityTablesData } from '../data/abilities/tables.ts';
import type { LoadoutContext } from '../data/loadout/index.ts';
import { nodeLoadoutContext } from './godot-ui-effects.ts';

export interface NodeEngineData {
  stratagems: { faction: FactionStratagemData; core: CoreStratagemData };
  abilityTables: AbilityTablesData;
  loadout: LoadoutContext;
}

let cached: NodeEngineData | null = null;

export function nodeEngineData(): NodeEngineData {
  if (cached === null) {
    const read = (n: string): unknown => JSON.parse(readFileSync(GENERATED_DIR + n, 'utf8'));
    cached = {
      stratagems: { faction: read('stratagems-faction.json') as FactionStratagemData, core: read('stratagems-core.json') as CoreStratagemData },
      abilityTables: read('abilities-tables.json') as AbilityTablesData,
      loadout: nodeLoadoutContext(),
    };
  }
  return cached;
}
