// The what-if session (.llm/whatif-ui-design.md §8): everything needed to
// rebuild the root, the options and the run, plus the last report. Persisted
// as JSON (localStorage in the app; any Storage-like object in tests).

import type { BranchReport, Choice } from '@w40k/sim';
import { parseReport } from '@w40k/sim';

export interface RunSettings {
  n: number;
  /** Seed base; null = derived from the root's state hash (same root -> same seeds). */
  seedBase: number | null;
  /** Stop after this battle round (null = to the end of the game). */
  untilRound: number | null;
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
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const STORAGE_KEY = 'w40k_whatif_session_v1';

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
    return s;
  } catch {
    return null;
  }
}
