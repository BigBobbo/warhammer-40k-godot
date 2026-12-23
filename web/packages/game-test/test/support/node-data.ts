// The ctx.data tables in Node: the engine's generated JSON through the same
// engineDataFromJson the browser page uses (so both sides build identical tables).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ENGINE_DATA_FILES, engineDataFromJson } from '@w40k/engine/engine-context';
import type { EngineDataFile } from '@w40k/engine/engine-context';
import type { EngineData } from '@w40k/engine/engine';

const GENERATED = fileURLToPath(new URL('./generated/', import.meta.resolve('@w40k/engine/data')));
let cached: EngineData | null = null;

export function engineData(): EngineData {
  cached ??= engineDataFromJson(Object.fromEntries(ENGINE_DATA_FILES.map((f: EngineDataFile) => [f, JSON.parse(readFileSync(GENERATED + f, 'utf8'))])) as { [F in EngineDataFile]: unknown }) as EngineData;
  return cached;
}
