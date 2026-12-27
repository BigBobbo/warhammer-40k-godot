// "Load…" in the start card: one entry for every file a what-if start can come
// from (.llm/whatif-ui-design.md §2):
//   a Godot save (.w40ksave, plain or compressed)     -> load.ts loadRootFile
//   an engine state (.json: what "Play this branch" hands over)
//   a Combat Calc live table (.json: the calc's live-table export)  -> calc-table.ts
//   a Godot replay bundle (.json / .json.gz)          -> bundle.ts (pick action N)
// Gzip is detected by its magic bytes.

import type { State } from '@w40k/engine/core';
import { bundleSource, isReplayBundle } from './bundle.ts';
import type { BundleSource } from './bundle.ts';
import { calcTableToState, withNewGameProfile } from './calc-table.ts';
import type { CalcLiveTable, CalcTableDeps } from './calc-table.ts';
import { browserGunzip, loadRootFile } from './load.ts';
import type { Gunzip } from './load.ts';

export type LoadedStart =
  | { ok: true; kind: 'save' | 'state' | 'calc'; state: State; note: string; startPhase: boolean; warnings?: string[] }
  | { ok: true; kind: 'bundle'; source: BundleSource; note: string }
  | { ok: false; error: string };

export function isCalcLiveTable(x: unknown): x is CalcLiveTable {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- engine state / recordings are untyped JSON
  const t = x as { [k: string]: any };
  return typeof t === 'object' && t !== null && typeof t.layout === 'string' && typeof t.sides === 'object' && t.sides !== null && 'A' in t.sides && 'B' in t.sides;
}

const isGzip = (b: Uint8Array): boolean => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;

export async function loadStartFile(
  bytes: Uint8Array,
  name: string,
  o: { gunzip?: Gunzip; calcDeps?: () => Promise<CalcTableDeps> } = {},
): Promise<LoadedStart> {
  const gunzip = o.gunzip ?? browserGunzip;
  let raw = bytes;
  if (isGzip(bytes)) {
    try {
      raw = await gunzip(bytes);
    } catch (e) {
      return { ok: false, error: `Could not decompress ${name}: ${e instanceof Error ? e.message : String(e)}` };
    }
  }
  const text = new TextDecoder('utf-8').decode(raw).replace(/^\uFEFF/, '');
  let parsed: unknown = undefined;
  if (text.trimStart().startsWith('{')) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
  }
  if (isReplayBundle(parsed)) {
    const src = bundleSource('file', `Recorded game: ${name}`, parsed);
    return { ok: true, kind: 'bundle', source: src, note: `Godot replay bundle, ${src.actionCount} actions` };
  }
  if (isCalcLiveTable(parsed)) {
    if (!o.calcDeps) return { ok: false, error: 'A Combat Calc live table needs the deployment / terrain data, which this page does not load.' };
    try {
      const { state, warnings } = calcTableToState(parsed, await o.calcDeps());
      withNewGameProfile(state); // a calc table starts a new game: the fixed rules profile (a save keeps its own)
      return { ok: true, kind: 'calc', state, note: `Combat Calc live table${warnings.length ? `, ${warnings.length} warning(s)` : ''}`, startPhase: true, warnings };
    } catch (e) {
      return { ok: false, error: `Could not read the calc table: ${e instanceof Error ? e.message : String(e)}` };
    }
  }
  // A Godot save naming a terrain layout gets the layout's features (Godot reloads it on load).
  const layouts = o.calcDeps ? (await o.calcDeps()).layouts : undefined;
  const r = await loadRootFile(raw, gunzip, { layouts });
  return r.ok ? { ok: true, kind: r.kind, state: r.state, note: r.note, startPhase: false } : r;
}
