// Shared set-up for the stratagem / window tests: the engine context with the
// stratagem + ability tables loaded, rules "facts" recorded by Godot injected
// as ctx.stratagemRules, and the bundle diff replay the exporter uses.
import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { applyStateChanges } from '../../src/core/index.ts';
import { parseGodotJson } from '../../src/state/index.ts';
import { oracleBundleUrl } from './bundle-path.ts';
import { createContext } from '../../src/engine/context.ts';
import type { ContextParts, EngineContext } from '../../src/engine/context.ts';
import { PhaseRegistry } from '../../src/core/registry.ts';
import { CodexHooks } from '../../src/codex/hooks.ts';
import type { StratagemRules } from '../../src/stratagems/deps.ts';
import type { CoreStratagemData, FactionStratagemData } from '../../src/data/stratagems/index.ts';
import type { AbilityTablesData } from '../../src/data/abilities/tables.ts';

export type Obj = { [key: string]: any };

const GEN = new URL('../../src/data/generated/', import.meta.url);
const readJson = (name: string): any => JSON.parse(readFileSync(new URL(name, GEN), 'utf8'));

export const DATA = {
  stratagems: { faction: readJson('stratagems-faction.json') as FactionStratagemData, core: readJson('stratagems-core.json') as CoreStratagemData },
  abilityTables: readJson('abilities-tables.json') as AbilityTablesData,
  missionCards: readJson('missions-cards.json'),
};

/** Read a (gzipped) JSON fixture with Godot number semantics. */
export function readFixture(url: URL): Obj {
  const raw = readFileSync(url);
  const text = url.pathname.endsWith('.gz') ? gunzipSync(raw).toString('utf8') : raw.toString('utf8');
  return parseGodotJson(text) as Obj;
}

/** The first existing fixture among the candidate directories. */
export function findFixture(file: string): URL | null {
  const u = oracleBundleUrl(file); // the bundle the goldens were exported against
  if (u !== null) return u;
  const top = new URL(`../fixtures/${file}`, import.meta.url);
  return existsSync(top) ? top : null;
}

/** Facts recorded per sample by export_stratagem_offer_goldens.gd. */
export interface Facts {
  engaged: { [id: string]: boolean };
  /** absent on decision samples whose window offers no FIRE OVERWATCH */
  snap?: { [id: string]: Array<{ unit_id: string; label: string; distance_inches: number }> };
  ranged?: { [id: string]: boolean };
  blocks_fire_overwatch: string[];
  snap_shooting_block_reason: { [id: string]: string };
}

/** ctx.stratagemRules answering from Godot's recorded values (unknown units fail loudly). */
export function factRules(facts: Facts): Partial<StratagemRules> {
  return {
    is_unit_engaged(id: string) {
      if (!Object.hasOwn(facts.engaged, id)) throw new Error(`fact is_unit_engaged(${id}) not recorded`);
      return facts.engaged[id];
    },
    snap_shooting_targets_11e(id: string) {
      if (facts.snap === undefined) throw new Error(`fact snap_shooting_targets_11e(${id}) not recorded for this sample`);
      return (facts.snap[id] ?? []).map((r) => ({ ...r }));
    },
    unit_has_ranged_weapon_11e(id: string) {
      if (facts.ranged === undefined || !Object.hasOwn(facts.ranged, id)) throw new Error(`fact ranged(${id}) not recorded`);
      return facts.ranged[id];
    },
  };
}

/** Codex hooks Godot answered for FIRE OVERWATCH eligibility, as recorder implementations. */
export function factHooks(facts: Facts): CodexHooks {
  const h = new CodexHooks();
  if (facts.blocks_fire_overwatch.length > 0) h.register('blocks_fire_overwatch', (_e, id) => facts.blocks_fire_overwatch.includes(id), 'golden');
  if (Object.keys(facts.snap_shooting_block_reason).length > 0) h.register('snap_shooting_block_reason', (_e, id) => facts.snap_shooting_block_reason[id] ?? '', 'golden');
  return h;
}

export function makeCtx(parts: Partial<ContextParts> = {}): EngineContext {
  return createContext({ registry: new PhaseRegistry(), data: DATA, ...parts });
}

export function factCtx(facts: Facts, parts: Partial<ContextParts> = {}): EngineContext {
  return makeCtx({ stratagemRules: factRules(facts), codex: factHooks(facts), ...parts });
}

/** A sample position in a bundle: after `actions` actions and `events` phase events. */
export interface At {
  actions: number;
  events: number;
}

/**
 * Walk the bundle's diff replay exactly as the exporter does, calling `visit`
 * at every (actions, events) position (before the next step). The state is
 * shared: visitors must clone it.
 */
export function walkBundle(b: Obj, visit: (at: At, state: Obj) => void): void {
  const state: Obj = structuredClone(b.initial_snapshot);
  const actions: Obj[] = b.actions;
  const events: Obj[] = b.phase_events;
  let ai = 0;
  let ei = 0;
  for (;;) {
    visit({ actions: ai, events: ei }, state);
    if (ei < events.length && Number(events[ei].after_action_index) === ai - 1) {
      applyStateChanges(state, (events[ei].state_diffs ?? []) as unknown[]);
      ei += 1;
      continue;
    }
    if (ai >= actions.length) break;
    const a = actions[ai];
    applyStateChanges(state, (a.action?._replay_diffs ?? []) as unknown[]);
    applyStateChanges(state, (a.unrecorded_diffs ?? []) as unknown[]);
    ai += 1;
  }
}

/** The states at the given positions (deep copies). */
export function statesAt(b: Obj, wanted: At[]): Map<string, Obj> {
  const keys = new Set(wanted.map((a) => `${a.actions}:${a.events}`));
  const out = new Map<string, Obj>();
  walkBundle(b, (at, s) => {
    const k = `${at.actions}:${at.events}`;
    if (keys.has(k) && !out.has(k)) out.set(k, structuredClone(s));
  });
  return out;
}
