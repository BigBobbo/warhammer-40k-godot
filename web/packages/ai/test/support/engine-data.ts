// Node loader for the engine data tables the AI tests need in ctx.data
// (stratagems, ability tables). src/ does no file IO; the driver takes ctx.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const GEN = new URL('../../../engine/src/data/generated/', import.meta.url);
const readJson = (name: string): unknown => JSON.parse(readFileSync(fileURLToPath(new URL(name, GEN)), 'utf8'));

let cached: { [k: string]: unknown } | null = null;

export function engineDataTables(): { [k: string]: unknown } {
  cached ??= {
    stratagems: { faction: readJson('stratagems-faction.json'), core: readJson('stratagems-core.json') },
    abilityTables: readJson('abilities-tables.json'),
  };
  return cached;
}
