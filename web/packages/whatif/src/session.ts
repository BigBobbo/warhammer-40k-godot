// The what-if session (.llm/whatif-ui-design.md §8): everything needed to
// rebuild the root, the options and the run, plus the last report. Persisted
// as JSON (localStorage in the app; any Storage-like object in tests).

import type { BranchReport, Choice } from '@w40k/sim';
import { parseReport } from '@w40k/sim';

/**
 * The default horizon (user decision): each play-out stops at the end of battle round 1, which
 * effectiveHorizon clamps to the start's round for a later start (so: the end of the current round).
 * Longer runs (round N, the whole game) are a setting of the Run row / MountOptions.defaultHorizon.
 */
export const DEFAULT_HORIZON = 1;

export interface RunSettings {
  n: number;
  /** Seed base; null = derived from the root's state hash (same root -> same seeds). */
  seedBase: number | null;
  /** Stop after this battle round (null = to the end of the game). Default DEFAULT_HORIZON. */
  untilRound: number | null;
  /** The user picked the horizon in the Run row (kept on reload); else the mount's default applies. */
  horizonChosen?: boolean;
  /** Id of a policy preset of the mount. */
  policy: string;
}

export interface WhatIfSession {
  format: 'w40k-whatif/1';
  sourceId: string;
  /** Timeline index of the root (null: the source's state as is). */
  point: number | null;
  options: Choice[];
  baseline: string;
  run: RunSettings;
  /** The last finished run (results kept for the charts). */
  report?: BranchReport;
  /** computeStateHash of the root the report was run from (stale check). */
  reportRoot?: number;
  /** The last luck-vs-decisions run (option ids of the as-played rows). */
  luck?: { report: BranchReport; reportRoot: number; fresh: string; actual: string };
}

/** A state loaded from a file (kept so the session survives a reload). */
export interface LoadedFile {
  name: string;
  note: string;
  state: unknown;
  /** The state has not entered its phase yet (a calc live table): runs start it. */
  startPhase?: boolean;
}

export const ROOT_KEY = 'w40k_whatif_root_v1';

export function saveLoadedFile(storage: StorageLike, f: LoadedFile): void {
  try {
    storage.setItem(ROOT_KEY, JSON.stringify(f));
  } catch {
    // Quota: the file stays loaded for this page only.
  }
}

export function loadLoadedFile(storage: StorageLike): LoadedFile | null {
  try {
    const f = JSON.parse(storage.getItem(ROOT_KEY) ?? 'null') as LoadedFile | null;
    return f && typeof f.name === 'string' && typeof f.state === 'object' ? f : null;
  } catch {
    return null;
  }
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const STORAGE_KEY = 'w40k_whatif_session_v1';

/**
 * A saved session keeps the horizon the user picked; any other (one saved before the default
 * horizon existed, when null = the full game was the default, or never changed) takes the mount's
 * default, so a reload does not bring back the slow full-game runs nobody chose.
 */
export function applyDefaultHorizon(s: WhatIfSession, defaultHorizon: number | null): WhatIfSession {
  if (s.run.horizonChosen !== true) s.run.untilRound = defaultHorizon;
  return s;
}

export function saveSession(storage: StorageLike, s: WhatIfSession): void {
  storage.setItem(STORAGE_KEY, JSON.stringify(s));
}

/** The saved session, or null (none, unreadable or another format). */
export function loadSession(storage: StorageLike): WhatIfSession | null {
  const text = storage.getItem(STORAGE_KEY);
  if (!text) return null;
  try {
    const s = JSON.parse(text) as WhatIfSession;
    if (s.format !== 'w40k-whatif/1' || !Array.isArray(s.options) || typeof s.sourceId !== 'string') return null;
    if (s.report) s.report = parseReport(JSON.stringify(s.report)) as BranchReport;
    if (s.luck) s.luck.report = parseReport(JSON.stringify(s.luck.report)) as BranchReport;
    return s;
  } catch {
    return null;
  }
}
