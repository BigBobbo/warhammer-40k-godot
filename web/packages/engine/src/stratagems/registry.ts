// StratagemManager's definitions and per-player bookkeeping (StratagemManager.gd
// 1-272, 624-863, 1552-1632, 4931-5011), port-inventory stratagems §2.1 / §3.1.
//
// Godot keeps three member fields; here:
//   stratagems                  DERIVED registry (core dump + the factions' rows),
//                               rebuilt from state.factions + ctx.data, memoised
//                               in ctx.memo, never serialised (Godot rebuilds it
//                               in load_state too)
//   _usage_history              state.stratagem_manager.usage_history  (diffs)
//   active_effects              state.stratagem_manager.active_effects (diffs)
//   _player_faction_stratagems  state.stratagem_manager.player_faction_stratagems
// The manager dump is outside compute_state_hash but inside the bundle's
// extended hash. Godot mutates these in place; the port writes diffs. The
// usage record's wall-clock `timestamp` is not written (plan rule 2.3.4; the
// extended hash strips it).

import type { Change } from '../core/diff.ts';
import type { EngineContext } from '../engine/context.ts';
import { FactionStratagemLoader, coreStratagems, markCustomImplemented } from '../data/stratagems/index.ts';
import type { CoreStratagemData, FactionStratagemData } from '../data/stratagems/index.ts';
import { namesFromFaction } from '../data/army/army-detachments.ts';
import { str as gdStr } from '../compat/format.ts';
import type { HookEnv } from '../codex/hooks.ts';

export type Dict = { [key: string]: any };
export type State = { [key: string]: any };

/** The stratagem tables in ctx.data (src/data/generated/stratagems-*.json). */
export interface StratagemTables {
  faction: FactionStratagemData;
  core: CoreStratagemData;
}

/** ctx.data.stratagems, required by every function here. */
export function stratagemTables(ctx: EngineContext): StratagemTables {
  const t = ctx.data.stratagems;
  if (t === undefined || t === null) throw new Error('stratagems: ctx.data.stratagems ({faction, core}) is not loaded');
  return t;
}

export const has = (o: unknown, k: string): boolean => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
/** Godot Dictionary.get(key, default). */
export function get<T = any>(o: unknown, k: string, d: unknown): T {
  return (has(o, k) ? (o as Dict)[k] : d) as T;
}
export const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
/** GDScript int(x) for the numbers state holds. */
export const gdInt = (v: unknown): number => (typeof v === 'boolean' ? (v ? 1 : 0) : Math.trunc(Number(v ?? 0)) || 0);

export const env = (ctx: EngineContext, state: State): HookEnv => ({ ctx, state });

// ── GameState accessors the manager reads ───────────────────────────────

export const battleRound = (state: State): number => get(state.meta ?? {}, 'battle_round', 1);
export const currentPhase = (state: State): number => Number(state.meta?.phase);
export const activePlayer = (state: State): number => Number(state.meta?.active_player);
export function getUnit(state: State, unitId: string): Dict {
  const u = get<Dict>(state.units ?? {}, unitId, {});
  return isDict(u) ? u : {};
}
/** StratagemManager._get_player_cp: int(players[p].cp), 0 when missing. */
export function playerCp(state: State, player: number): number {
  return gdInt(get(get(state.players ?? {}, String(player), {}), 'cp', 0));
}

/** StratagemManager._phase_to_string. */
export function phaseToString(phase: number): string {
  switch (phase) {
    case 1: return 'deployment';
    case 3: return 'roll_off';
    case 13: return 'first_turn_rolloff';
    case 6: return 'command';
    case 7: return 'movement';
    case 8: return 'shooting';
    case 9: return 'charge';
    case 10: return 'fight';
    case 11: return 'scoring';
    case 12: return 'morale';
    default: return 'unknown';
  }
}

/** _unit_display_name / GameState.get_unit_display_name: meta.display_name, else meta.name, else the id. */
export function unitDisplayName(unit: Dict, fallbackId: string): string {
  const meta = get<Dict>(unit, 'meta', {});
  return get(meta, 'display_name', get(meta, 'name', fallbackId));
}

// ── the manager dump in state ───────────────────────────────────────────

export interface UsageRecord {
  stratagem_id: string;
  player: number;
  target_unit_id: string;
  turn: number;
  phase: number;
  active_player?: number;
  cus11e_swift_ruin?: boolean;
  cus11e_free_use?: boolean;
  [key: string]: unknown;
}

export interface ActiveEffect {
  stratagem_id: string;
  player: number;
  target_unit_id: string;
  effects: unknown[];
  expires: string;
  applied_turn: number;
  applied_phase: number;
  [key: string]: unknown;
}

const SM = 'stratagem_manager';

export function managerDump(state: State): Dict {
  return isDict(state[SM]) ? state[SM] : {};
}

/** _usage_history[str(player)] (read-only). */
export function usageHistory(state: State, player: number): UsageRecord[] {
  const h = get<Dict>(managerDump(state), 'usage_history', {});
  const l = get<unknown>(h, String(player), []);
  return Array.isArray(l) ? (l as UsageRecord[]) : [];
}

/** StratagemManager.usage_count(player). */
export function usageCount(state: State, player: number): number {
  return usageHistory(state, player).length;
}

export function activeEffects(state: State): ActiveEffect[] {
  const l = get<unknown>(managerDump(state), 'active_effects', []);
  return Array.isArray(l) ? (l as ActiveEffect[]) : [];
}

/** _player_faction_stratagems[str(player)]. */
export function playerFactionStratagemIds(state: State, player: number): string[] {
  const p = get<Dict>(managerDump(state), 'player_faction_stratagems', {});
  const l = get<unknown>(p, String(player), []);
  return Array.isArray(l) ? (l as string[]).map(String) : [];
}

/** Diffs that make sure state.stratagem_manager exists (Godot's member defaults). */
function ensureDump(state: State): Change[] {
  if (isDict(state[SM])) {
    const out: Change[] = [];
    const d = state[SM];
    if (!isDict(d.usage_history)) out.push({ op: 'set', path: `${SM}.usage_history`, value: { '1': [], '2': [] } });
    if (!Array.isArray(d.active_effects)) out.push({ op: 'set', path: `${SM}.active_effects`, value: [] });
    if (!isDict(d.player_faction_stratagems)) out.push({ op: 'set', path: `${SM}.player_faction_stratagems`, value: { '1': [], '2': [] } });
    return out;
  }
  return [{ op: 'set', path: SM, value: { usage_history: { '1': [], '2': [] }, active_effects: [], player_faction_stratagems: { '1': [], '2': [] } } }];
}

/** `_usage_history[str(player)].append(record)` as diffs. */
export function appendUsageDiffs(state: State, player: number, record: UsageRecord): Change[] {
  const out = ensureDump(state);
  out.push({ op: 'set', path: `${SM}.usage_history.${player}`, value: [...usageHistory(state, player), record] });
  return out;
}

/** `active_effects.append(effect)` as diffs. */
export function addActiveEffectDiffs(state: State, effect: ActiveEffect): Change[] {
  const out = ensureDump(state);
  out.push({ op: 'set', path: `${SM}.active_effects`, value: [...activeEffects(state), effect] });
  return out;
}

export function setActiveEffectsDiffs(state: State, effects: ActiveEffect[]): Change[] {
  const out = ensureDump(state);
  out.push({ op: 'set', path: `${SM}.active_effects`, value: effects });
  return out;
}

// ── the registry (StratagemManager.stratagems) ──────────────────────────

/** StratagemManager.stratagems for this state: core + the loaded faction rows, by id (insertion order as Godot). */
export interface Registry {
  stratagems: { [id: string]: Dict };
  /** the ids load_faction_stratagems_for_player registered, per player ("1"/"2") */
  factionIds: { [player: string]: string[] };
}

/**
 * StratagemManager.load_faction_stratagems_for_player(player) without the
 * writes: the faction rows the army loads, `implemented` marked
 * (_mark_custom_implemented_stratagems; codex rows by the dumped codex
 * registries). [] for no/unknown faction.
 */
export function loadFactionStratagems(ctx: EngineContext, state: State, player: number): Dict[] {
  return loadFactionStratagemsFor(ctx, get<Dict>(state.factions ?? {}, String(player), {}));
}

/** loadFactionStratagems for a given faction dict (state.factions[p], or the one its definitions were registered for). */
export function loadFactionStratagemsFor(ctx: EngineContext, faction: Dict): Dict[] {
  const t = stratagemTables(ctx);
  const name = gdStr(get(faction, 'name', ''));
  const detachment = get<unknown>(faction, 'detachment', '');
  const names: string[] = isDict(faction) ? namesFromFaction(faction) : [];
  if (name === '' || name === 'Unknown') return [];
  const loader = new FactionStratagemLoader(t.faction);
  const strats = loader.loadFactionStratagems(name, names.length > 1 ? names : detachment);
  const out: Dict[] = [];
  for (const s of strats) {
    if (gdStr(get(s, 'id', '')) === '') continue;
    out.push(s);
  }
  for (const s of out) markCustomImplemented(s, t.core);
  return out;
}

/**
 * Diffs of load_all_faction_stratagems() (new game / after armies load):
 * player_faction_stratagems for both seats. The definitions are derived.
 */
export function loadAllFactionStratagemsDiffs(ctx: EngineContext, state: State): Change[] {
  const out = ensureDump(state);
  for (const p of [1, 2]) {
    const faction = get<Dict>(state.factions ?? {}, String(p), {});
    const name = gdStr(get(faction, 'name', ''));
    // Godot returns early (keeps the old list) when the faction is missing.
    if (name === '' || name === 'Unknown') continue;
    const ids: string[] = [];
    for (const s of loadFactionStratagems(ctx, state, p)) ids.push(gdStr(s.id));
    out.push({ op: 'set', path: `${SM}.player_faction_stratagems.${p}`, value: ids });
    // _clear_player_faction_stratagems + registering the CURRENT faction's rows: the definitions follow
    // state.factions again (AI3-SM-BOOT's registry_factions entry, if any, goes).
    if (has(get(managerDump(state), REGISTRY_FACTIONS, {}), String(p))) out.push({ op: 'remove', path: `${SM}.${REGISTRY_FACTIONS}.${p}` });
  }
  return out;
}

/**
 * TS-only key of the manager dump: per player, the faction StratagemManager's faction-stratagem
 * DEFINITIONS were registered for when that is not state.factions[p] (Godot's `stratagems` dict is
 * filled by load_faction_stratagems_for_player and only replaced by the next one; a save without a
 * stratagem_manager section keeps the boot armies' rows: AI3-SM-BOOT, stratagems/boot.ts). Absent:
 * state.factions[p]. Outside the extended hash (state/hash.ts EXTENDED_HASH_TS_ONLY).
 */
export const REGISTRY_FACTIONS = 'registry_factions';

/** The faction player `p`'s faction-stratagem definitions come from. */
export function registryFaction(state: State, player: number): Dict {
  const rf = get<Dict>(managerDump(state), REGISTRY_FACTIONS, {});
  if (isDict(rf) && has(rf, String(player)) && isDict(rf[String(player)])) return rf[String(player)];
  return get<Dict>(state.factions ?? {}, String(player), {});
}

function registryKey(state: State): string {
  return JSON.stringify([state.factions ?? null, get(managerDump(state), REGISTRY_FACTIONS, null)]);
}

/**
 * The registry for `state`: Godot's core table, then each player's faction
 * rows (player 1 first, as load_all_faction_stratagems registers them).
 * Memoised on the factions (ctx.memo); callers must not mutate it.
 */
export function registry(ctx: EngineContext, state: State): Registry {
  const key = `stratagems.registry:${registryKey(state)}`;
  const hit = ctx.memo.get(key) as Registry | undefined;
  if (hit !== undefined) return hit;
  const t = stratagemTables(ctx);
  const stratagems: { [id: string]: Dict } = coreStratagems(t.core);
  const factionIds: { [p: string]: string[] } = { '1': [], '2': [] };
  for (const p of [1, 2]) {
    for (const s of loadFactionStratagemsFor(ctx, registryFaction(state, p))) {
      const id = gdStr(s.id);
      stratagems[id] = s;
      factionIds[String(p)].push(id);
    }
  }
  const r: Registry = { stratagems, factionIds };
  ctx.memo.set(key, r);
  return r;
}

/** StratagemManager.get_stratagem(id): {} when unknown. */
export function getStratagem(ctx: EngineContext, state: State, stratagemId: string): Dict {
  return get(registry(ctx, state).stratagems, stratagemId, {});
}

/** StratagemManager.is_faction_stratagem. */
export function isFactionStratagem(stratagemId: string): boolean {
  return stratagemId.startsWith('faction_');
}

/** StratagemManager.get_stratagem_owner: 0 for core / unknown / unowned. */
export function getStratagemOwner(state: State, stratagemId: string): number {
  if (!isFactionStratagem(stratagemId)) return 0;
  const p = get<Dict>(managerDump(state), 'player_faction_stratagems', {});
  for (const key of Object.keys(p)) if (Array.isArray(p[key]) && p[key].includes(stratagemId)) return gdInt(key);
  return 0;
}

/** StratagemManager.get_faction_stratagems_for_player. */
export function getFactionStratagemsForPlayer(ctx: EngineContext, state: State, player: number): Dict[] {
  const reg = registry(ctx, state).stratagems;
  return playerFactionStratagemIds(state, player).filter((id) => has(reg, id)).map((id) => reg[id]);
}

/** StratagemManager.get_implemented_faction_stratagems_for_player. */
export function getImplementedFactionStratagemsForPlayer(ctx: EngineContext, state: State, player: number): Dict[] {
  return getFactionStratagemsForPlayer(ctx, state, player).filter((s) => get(s, 'implemented', false));
}

/** StratagemManager.find_faction_stratagem_by_name (typographic apostrophes normalised). */
export function findFactionStratagemByName(ctx: EngineContext, state: State, player: number, name: string): string {
  const want = name.replaceAll('\u2019', "'").toUpperCase();
  const reg = registry(ctx, state).stratagems;
  for (const id of playerFactionStratagemIds(state, player)) {
    if (has(reg, id) && gdStr(get(reg[id], 'name', '')).replaceAll('\u2019', "'").toUpperCase() === want) return id;
  }
  return '';
}

/**
 * StratagemManager._resolve_core_id (A4): at 11e a retired 10e core id maps
 * to its 11e definition (irregular renames first), when that exists.
 */
export function resolveCoreId(ctx: EngineContext, state: State, stratagemId: string): string {
  if (!stratagemId.endsWith('_11e')) {
    switch (stratagemId) {
      case 'counter_offensive':
        return 'counteroffensive_11e';
      case 'grenade':
        return 'explosives';
      case 'tank_shock':
        return 'crushing_impact';
    }
    const v = `${stratagemId}_11e`;
    if (has(registry(ctx, state).stratagems, v)) return v;
  }
  return stratagemId;
}

/** StratagemManager.WINDOW_WHEN_TEXT (StratagemManager.gd:123). */
export const WINDOW_WHEN_TEXT: { readonly [w: string]: string } = Object.freeze({
  battle_shock_step_start: 'the battle-shock step of your Command phase starts',
  unit_battle_shocked: 'one of your units becomes battle-shocked',
  movement_phase_start: 'the Movement phase starts',
  movement_phase_end: 'the Movement phase ends',
  unit_selected_to_move: 'one of your units is selected to move',
  unit_ended_normal_move: 'one of your units ends a Normal move',
  enemy_ended_move: 'an enemy unit ends a move',
  enemy_selected_to_fall_back: 'an enemy unit is selected to Fall Back',
  unit_selected_to_shoot: 'one of your units is selected to shoot',
  unit_has_shot: 'one of your units has shot',
  enemy_targets_unit_shooting: 'an enemy unit targets one of your units with ranged attacks',
  enemy_has_shot: 'an enemy unit has shot',
  unit_declares_charge: 'one of your units declares a charge',
  unit_ended_charge_move: 'one of your units ends a Charge move',
  unit_selected_to_fight: 'one of your units is selected to fight',
  enemy_targets_unit_fight: 'an enemy unit targets one of your units in melee',
  fight_phase_end: 'the Fight phase ends',
  unit_destroyed: 'one of your units is destroyed',
  enemy_unit_has_attacked: 'an enemy unit has made its attacks',
  fight_phase_start: 'the Fight phase starts',
  command_phase_main: 'your Command phase is under way',
  command_phase_opponent: "your opponent's Command phase is under way",
  phase_end: 'a phase ends',
  unit_ended_advance_move: 'one of your units ends an Advance move',
  unit_selected_to_ingress: 'one of your units is selected to make an ingress move',
  unit_selected_to_pile_in: 'one of your units is selected to make a pile-in move',
  unit_selected_to_consolidate: 'one of your units is selected to make a consolidation move',
  enemy_has_fought: 'an enemy unit has fought',
  charge_phase_start: "your opponent's Charge phase starts",
  charge_phase_end: "your opponent's Charge phase ends",
  phase_start: 'a phase starts',
  unit_has_fought: 'one of your units has fought',
  enemy_declares_charge: 'an enemy unit has selected charge targets',
  sm11e_drop_pod_landed: 'your Drop Pod has been set up',
});

/** StratagemManager.CORE_WINDOW_STRATAGEMS (StratagemManager.gd:174). */
export const CORE_WINDOW_STRATAGEMS: { readonly [w: string]: readonly string[] } = Object.freeze({
  movement_phase_end: ['fire_overwatch_11e'],
});

/** StratagemManager.window_when_text(windows): one id or a list, joined with " or ". */
export function windowWhenText(windows: unknown): string {
  const ids: string[] = typeof windows === 'string' ? [windows] : Array.isArray(windows) ? windows.map((w) => gdStr(w)) : [];
  return ids.map((w) => (has(WINDOW_WHEN_TEXT, w) ? WINDOW_WHEN_TEXT[w] : w.replaceAll('_', ' '))).join(' or ');
}
