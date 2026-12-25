// Epoch audit (tests only): run-time proof that no cache keyed on a state's epoch
// (core/epoch.ts) can read a stale answer.
//
// The caches are read and filled only outside the pipeline (isTrackedState), so a stale answer
// needs a direct (non-applier) write to the live state, outside the pipeline, between a cache
// read and the next epoch boundary (bump or pipeline entry). The audit snapshots the whole state
// at an epoch's first cache read and compares it at that epoch's boundary: any difference is a
// write the epoch did not see. It also snapshots the terrain per terrainVersion, for the caches
// that outlive epochs (the shared LoS table, the prepared terrain).
//
// The writes that are allowed: the keys in AUDIT_UNREAD_KEYS, written outside the pipeline by
// the lazy loadout stamping that Godot's queries make on the live state (RulesEngine
// _ensure_loadout_resolved: data/loadout/stamping.ts ensureLoadoutResolved; the replay host's
// token stamping, replay/token-stamping.ts). No cache reads them: the visibility caches read model
// geometry (position, base, rotation, elevation), alive, the unit's hidden / detection inputs and
// the terrain; wall-overlap reads the terrain; catalog.boardWeaponFor reads units' meta.weapons.

import { setEpochAuditHooks, stateEpoch, terrainVersion } from './epoch.ts';
import type { EpochAuditHooks } from './epoch.ts';

/** Keys written directly outside the pipeline that no epoch-keyed cache reads (see above). */
export const AUDIT_UNREAD_KEYS: readonly string[] = ['_loadout_version', '_loadout_checked', 'ranged_loadout', 'melee_loadout'];

export interface EpochAuditFailure {
  kind: 'state' | 'terrain';
  /** The epoch (state) or terrain version (terrain) whose snapshot no longer matched. */
  at: number;
  /** First differing path, e.g. units.U_1.models[2].position.x */
  path: string;
  before: string;
  after: string;
}

export interface EpochAudit {
  readonly failures: EpochAuditFailure[];
  /** Cache reads seen, and epochs whose snapshot was compared. */
  readonly stats: { reads: number; epochsChecked: number; terrainChecks: number };
  /** Compare every open snapshot now (end of a run). */
  flush(): void;
  /** Remove the hooks (restores the previous ones). */
  uninstall(): void;
}

const unread = new Set(AUDIT_UNREAD_KEYS);
const snapshot = (v: unknown): string => JSON.stringify(v, (k, x) => (unread.has(k) ? undefined : x)) ?? 'undefined';

function terrainOf(state: object): unknown {
  const s = state as { board?: { terrain_features?: unknown; terrain?: unknown }; terrain_features?: unknown };
  return [s.board?.terrain_features ?? null, s.board?.terrain ?? null, s.terrain_features ?? null];
}

/** First path where two JSON values differ ('' when equal). */
function firstDiff(a: unknown, b: unknown, path: string): { path: string; before: string; after: string } | null {
  if (a === b) return null;
  const ao = a !== null && typeof a === 'object';
  const bo = b !== null && typeof b === 'object';
  if (ao && bo && Array.isArray(a) === Array.isArray(b)) {
    if (Array.isArray(a) && Array.isArray(b)) {
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const d = firstDiff(a[i], b[i], `${path}[${i}]`);
        if (d !== null) return d;
      }
      return null;
    }
    const ad = a as Record<string, unknown>;
    const bd = b as Record<string, unknown>;
    for (const k of new Set([...Object.keys(ad), ...Object.keys(bd)])) {
      const d = firstDiff(ad[k], bd[k], path === '' ? k : `${path}.${k}`);
      if (d !== null) return d;
    }
    return null;
  }
  return { path, before: JSON.stringify(a) ?? 'undefined', after: JSON.stringify(b) ?? 'undefined' };
}

/** Install the audit on every state (until uninstall). */
export function installEpochAudit(): EpochAudit {
  const failures: EpochAuditFailure[] = [];
  const stats = { reads: 0, epochsChecked: 0, terrainChecks: 0 };
  const open = new Map<object, { epoch: number; json: string }>();
  const terrain = new Map<object, { version: number; json: string }>();

  const fail = (kind: EpochAuditFailure['kind'], at: number, beforeJson: string, afterJson: string): void => {
    const d = firstDiff(JSON.parse(beforeJson), JSON.parse(afterJson), '') ?? { path: '?', before: '', after: '' };
    failures.push({ kind, at, ...d });
  };

  const checkTerrain = (state: object): void => {
    const version = terrainVersion(state);
    const json = snapshot(terrainOf(state));
    const rec = terrain.get(state);
    if (rec !== undefined && rec.version === version) {
      stats.terrainChecks++;
      if (rec.json !== json) fail('terrain', version, rec.json, json);
    }
    terrain.set(state, { version, json });
  };

  const close = (state: object): void => {
    const rec = open.get(state);
    if (rec === undefined) return;
    open.delete(state);
    if (rec.epoch !== stateEpoch(state)) return; // cannot happen: every bump passes here first
    stats.epochsChecked++;
    const json = snapshot(state);
    if (json !== rec.json) fail('state', rec.epoch, rec.json, json);
    checkTerrain(state);
  };

  const hooks: EpochAuditHooks = {
    read(state, epoch) {
      stats.reads++;
      const rec = open.get(state);
      if (rec !== undefined && rec.epoch === epoch) return;
      open.set(state, { epoch, json: snapshot(state) });
      if (!terrain.has(state)) checkTerrain(state);
    },
    boundary(state) {
      close(state);
    },
  };
  const prev = setEpochAuditHooks(hooks);
  return {
    failures,
    stats,
    flush() {
      for (const state of [...open.keys()]) close(state);
    },
    uninstall() {
      setEpochAuditHooks(prev);
    },
  };
}
