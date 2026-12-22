// The data tables a replayed game reads from ctx.data (Godot loaded them at
// start-up): the stratagem tables and UnitAbilityManager's ability tables,
// read once from src/data/generated.
import { readFileSync } from 'node:fs';

const GEN = new URL('../data/generated/', import.meta.url);
let cache: { [key: string]: unknown } | null = null;

export function engineDataTables(): { [key: string]: unknown } {
  if (cache === null) {
    const read = (name: string): unknown => JSON.parse(readFileSync(new URL(name, GEN), 'utf8'));
    cache = {
      stratagems: { faction: read('stratagems-faction.json'), core: read('stratagems-core.json') },
      abilityTables: read('abilities-tables.json'),
    };
  }
  return cache;
}
