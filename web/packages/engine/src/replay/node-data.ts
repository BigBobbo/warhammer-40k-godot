// ctx.data for engine-mode replay on Node: the tables the Phase 2 phases read
// (stratagems, unit-ability tables, the loadout resolver) from src/data/generated.
// Loaded once per process.

import { readFileSync } from 'node:fs';
import { GENERATED_DIR } from '../data/build.ts';
import type { EngineData } from '../engine/context.ts';
import { nodeLoadoutContext } from './godot-ui-effects.ts';

let cached: EngineData | null = null;

export function nodeEngineData(): EngineData {
  if (cached === null) {
    const read = (n: string): unknown => JSON.parse(readFileSync(GENERATED_DIR + n, 'utf8'));
    cached = Object.freeze({
      stratagems: { faction: read('stratagems-faction.json'), core: read('stratagems-core.json') },
      abilityTables: read('abilities-tables.json'),
      loadout: nodeLoadoutContext(),
    }) as EngineData;
  }
  return cached;
}
