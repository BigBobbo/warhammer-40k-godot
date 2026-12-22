// Roots from files (.llm/whatif-ui-design.md §2): a Godot save (.w40ksave,
// plain or compressed: base64 of gzip above 50 KB) through the engine's
// loadSave (decode, migrate v1.0-1.3, normalise), or a plain engine state
// JSON (what "Play this branch" downloads).

import type { State } from '@w40k/engine/core';
import { base64ToBytes, isCompressed, loadSave } from '@w40k/engine/state';

/** Async gunzip (the engine's codec is synchronous; the browser only has DecompressionStream). */
export type Gunzip = (bytes: Uint8Array) => Promise<Uint8Array>;

export const browserGunzip: Gunzip = async (bytes) => {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

export type LoadedRoot = { ok: true; state: State; kind: 'save' | 'state'; note: string } | { ok: false; error: string };

function isEngineState(x: unknown): x is State {
  return typeof x === 'object' && x !== null && 'meta' in x && 'units' in x && 'players' in x;
}

export async function loadRootFile(bytes: Uint8Array, gunzip: Gunzip = browserGunzip): Promise<LoadedRoot> {
  const text = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
  if (isCompressed(text)) {
    const raw = base64ToBytes(text);
    if (raw === null) return { ok: false, error: 'Not a save: bad base64' };
    let unz: Uint8Array;
    try {
      unz = await gunzip(raw);
    } catch (e) {
      return { ok: false, error: `Could not decompress the save: ${e instanceof Error ? e.message : String(e)}` };
    }
    const r = loadSave(text, { codec: { gunzip: () => unz, gzip: () => { throw new Error('not used'); } } });
    return r.ok ? { ok: true, state: r.state as unknown as State, kind: 'save', note: 'Godot save (compressed)' } : { ok: false, error: r.error };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'Not a save or a state: the file is not JSON' };
  }
  const p = parsed as { _serialization?: unknown };
  if (p && typeof p === 'object' && '_serialization' in p) {
    const r = loadSave(text);
    return r.ok ? { ok: true, state: r.state as unknown as State, kind: 'save', note: 'Godot save' } : { ok: false, error: r.error };
  }
  if (isEngineState(parsed)) return { ok: true, state: parsed, kind: 'state', note: 'Engine state' };
  return { ok: false, error: 'Not a save or a state: no meta / units / players' };
}
