// Browser side of a scenario game: the save loaded through the engine's
// loadSave (the gzip of a compressed save inflated first with the browser's
// DecompressionStream, since loadSave's codec is synchronous), the ctx.data
// tables fetched as JSON (engineDataFromJson), then the scenario's set-up.

import { ENGINE_DATA_FILES, engineDataFromJson } from '@w40k/engine/engine-context';
import type { EngineDataFile } from '@w40k/engine/engine-context';
import { base64ToBytes, decodeSaveBytes, isCompressed, loadSave } from '@w40k/engine/state';
import type { LoadResult } from '@w40k/engine/state';
import type { EngineData } from '@w40k/engine/engine';

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** SaveLoadManager.load_game on .w40ksave bytes, in a browser. */
export async function loadSaveInBrowser(bytes: Uint8Array): Promise<LoadResult> {
  const text = decodeSaveBytes(bytes);
  let inflated: Uint8Array | null = null;
  if (isCompressed(text)) {
    const raw = base64ToBytes(text);
    if (raw === null) throw new Error('compressed save: bad base64');
    inflated = await gunzip(raw);
  }
  return loadSave(bytes, {
    codec: {
      gzip: () => {
        throw new Error('loadSaveInBrowser: no gzip (load only)');
      },
      gunzip: () => {
        if (inflated === null) throw new Error('loadSaveInBrowser: save was not compressed');
        return inflated;
      },
    },
  });
}

/** Every ctx.data table, fetched from `base` (a URL prefix serving src/data/generated/*.json). */
export async function fetchEngineData(base: string): Promise<EngineData> {
  const entries = await Promise.all(
    ENGINE_DATA_FILES.map(async (f: EngineDataFile) => {
      const r = await fetch(`${base}${f}`);
      if (!r.ok) throw new Error(`engine data ${f}: HTTP ${r.status}`);
      return [f, await r.json()] as const;
    }),
  );
  return engineDataFromJson(Object.fromEntries(entries) as { [F in EngineDataFile]: unknown }) as EngineData;
}
