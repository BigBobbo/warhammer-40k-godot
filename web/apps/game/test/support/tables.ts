// The engine's generated tables + the army tables from disk, as the game page loads them (engine-data.ts).
import { readFileSync } from 'node:fs';
import { engineDataFromJson, ENGINE_DATA_FILES } from '@w40k/engine/engine-context';
import type { SetupTables } from '@w40k/board/setup';
import { aiDataFrom } from '@w40k/ai/data';
import type { AiData } from '@w40k/ai/data';

const ENGINE = new URL('../../../../packages/engine/', import.meta.url);
const ARMIES = new URL('../../../../../40k/armies/', import.meta.url);
let t: SetupTables | undefined;
let a: AiData | undefined;
export function setupTables(): SetupTables {
  if (t) return t;
  const files: { [k: string]: unknown } = {};
  for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(new URL(`src/data/generated/${f}`, ENGINE), 'utf8'));
  return (t = { ...engineDataFromJson(files as never), armyTables: JSON.parse(readFileSync(new URL('src/data/generated/army-40kdc.json', ENGINE), 'utf8')) });
}
export function armyText(name: string): string {
  return readFileSync(new URL(`${name}.json`, ARMIES), 'utf8');
}
export function aiData(): AiData {
  a ??= aiDataFrom(JSON.parse(readFileSync(new URL('../../../../packages/ai/src/data/generated/ai-data.json', import.meta.url), 'utf8')));
  return a;
}
