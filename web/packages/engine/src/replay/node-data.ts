// The data tables an engine-mode replay context reads (Node only: src/data/generated).
// Loaded once per process. Phases add the tables their rules read.
//   stratagems     StratagemManager tables ({faction, core}: src/stratagems/registry.ts)
//   abilityTables  UnitAbilityManager / EffectPrimitives tables (src/abilities, src/stratagems)

import { readFileSync } from 'node:fs';
import { GENERATED_DIR } from '../data/build.ts';

let cached: { [key: string]: unknown } | null = null;

export function nodeEngineData(): { [key: string]: unknown } {
  if (cached === null) {
    const read = (n: string): unknown => JSON.parse(readFileSync(GENERATED_DIR + n, 'utf8'));
    cached = Object.freeze({
      stratagems: { faction: read('stratagems-faction.json'), core: read('stratagems-core.json') },
      abilityTables: read('abilities-tables.json'),
    });
  }
  return cached;
}
