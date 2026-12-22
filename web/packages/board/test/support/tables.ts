// The engine's generated tables + the army tables, loaded as the browser demo does (engineDataFromJson).
import { readFileSync } from 'node:fs';
import { engineDataFromJson, ENGINE_DATA_FILES } from '@w40k/engine/engine-context';
import type { SetupTables } from '../../src/setup.ts';

const ENGINE = new URL('../../../engine/', import.meta.url);
const ARMIES = new URL('../../../../../40k/armies/', import.meta.url);
let t: SetupTables | undefined;
export function setupTables(): SetupTables {
  if (t) return t;
  const files: { [k: string]: unknown } = {};
  for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(new URL(`src/data/generated/${f}`, ENGINE), 'utf8'));
  return (t = { ...engineDataFromJson(files as never), armyTables: JSON.parse(readFileSync(new URL('src/data/generated/army-40kdc.json', ENGINE), 'utf8')) });
}
export function armyText(name: string): string {
  return readFileSync(new URL(`${name}.json`, ARMIES), 'utf8');
}
