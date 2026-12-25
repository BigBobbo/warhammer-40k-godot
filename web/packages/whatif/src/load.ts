// Roots from files (.llm/whatif-ui-design.md §2): a Godot save (.w40ksave,
// plain or compressed: base64 of gzip above 50 KB) through the engine's
// loadSave (decode, migrate v1.0-1.3, normalise), or a plain engine state
// JSON (what "Play this branch" downloads).
// A save naming board.terrain_layout gets that layout's terrain when the caller passes the
// layouts (Godot's GameState.load_from_snapshot reloads it: loadSave LoadOptions.layouts).

import type { EngineContext, State } from '@w40k/engine/core';
import { applyBootMissionManager } from '@w40k/engine/missions';
import { applyBootStratagemManager } from '@w40k/engine/stratagems';
import { base64ToBytes, isCompressed, loadSave } from '@w40k/engine/state';
import type { LoadOptions } from '@w40k/engine/state';

/** Async gunzip (the engine's codec is synchronous; the browser only has DecompressionStream). */
export type Gunzip = (bytes: Uint8Array) => Promise<Uint8Array>;

export const browserGunzip: Gunzip = async (bytes) => {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

/** loadRootFile options: `layouts` (the engine data's terrainLayouts) reloads a save's named terrain layout. */
export type LoadRootOptions = { layouts?: LoadOptions['layouts'] };

export type LoadedRoot = { ok: true; state: State; kind: 'save' | 'state'; note: string } | { ok: false; error: string };

function isEngineState(x: unknown): x is State {
  return typeof x === 'object' && x !== null && 'meta' in x && 'units' in x && 'players' in x;
}

export async function loadRootFile(bytes: Uint8Array, gunzip: Gunzip = browserGunzip, opts: LoadRootOptions = {}): Promise<LoadedRoot> {
  const layouts: Pick<LoadOptions, 'layouts'> = opts.layouts ? { layouts: opts.layouts } : {};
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
    const r = loadSave(text, { codec: { gunzip: () => unz, gzip: () => { throw new Error('not used'); } }, ...layouts });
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
    const r = loadSave(text, layouts);
    return r.ok ? { ok: true, state: r.state as unknown as State, kind: 'save', note: 'Godot save' } : { ok: false, error: r.error };
  }
  if (isEngineState(parsed)) return { ok: true, state: parsed, kind: 'state', note: 'Engine state' };
  return { ok: false, error: 'Not a save or a state: no meta / units / players' };
}

/**
 * A Godot save without a mission_manager / stratagem_manager section loads in Godot with its boot managers'
 * state kept (the take_and_hold mission with Battlefield Dominance for both players; the boot armies' faction
 * stratagems, GODOT DEFECT AI3-SM-BOOT behind the defect switch). The engine copies that once an engine
 * context exists (AI3 7602ab3d8 / 819d5d0b8): call this for a 'save' root only — an engine-state root carries
 * its own sections. Mutates `state`; returns what was filled in (for the page's note), empty when nothing was.
 */
export function applySaveBoot(ctx: EngineContext, state: State): string[] {
  const out: string[] = [];
  if (applyBootMissionManager(ctx, state)) out.push('the boot mission (Take and Hold)');
  if (applyBootStratagemManager(ctx, state)) out.push('the boot faction stratagems');
  return out;
}
