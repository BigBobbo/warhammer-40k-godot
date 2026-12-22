// The full ctx.data table set loaded from src/data/generated (Node only): what
// Godot has loaded in every game (its autoload data managers read these files
// at start-up). Replay / segment / simulator contexts use it so that rules
// reading ctx.data (stratagems, abilities, attachments, objectives, codex
// weapon queries) see the same tables as Godot did. Loaded once, shared
// read-only (ctx.data never holds game state).
//
// The one place in the engine outside src/data that reads the generated JSON
// at run time; the tables themselves are built by engineDataFromJson
// (src/engine/engine-data.ts), which a browser host calls on imported JSON.
// Modules never read data files themselves: they read ctx.data.<table>
// (web/README.md "Static data in the engine"; test/ctx-data-convention.test.ts).

import { readFileSync } from 'node:fs';
import { GENERATED_DIR } from '../data/build.ts';
import { ENGINE_DATA_FILES, engineDataFromJson } from '../engine/engine-data.ts';
import type { EngineDataFile } from '../engine/engine-data.ts';
import type { EngineDataTables } from '../engine/context.ts';

let cached: Readonly<Required<EngineDataTables>> | null = null;

/** Every EngineDataTables table as ctx.data (cached per process; read-only). */
export function nodeEngineData(): Readonly<Required<EngineDataTables>> {
  if (cached === null) {
    const files = {} as { [F in EngineDataFile]: unknown };
    for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(GENERATED_DIR + f, 'utf8'));
    cached = engineDataFromJson(files);
  }
  return cached;
}
