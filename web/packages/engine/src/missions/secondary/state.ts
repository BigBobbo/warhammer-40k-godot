// SecondaryMissionManager's runtime state as it lives in the TS game state:
// `state.secondary_missions`, the exact dump SecondaryMissionManager.get_save_data()
// writes into a Godot snapshot (autoloads/SecondaryMissionManager.gd:3165-3172):
//   player_state                    {"1"|"2": per-player deck/hand/discard/VP}
//   units_destroyed_this_turn       destroyed-unit records of the current turn
//   objective_control_at_turn_start MissionManager.objective_control_state copy
//   active_actions                  {"1"|"2": completed action records}
// The bundle-v2 extended hash covers this dump (state/hash.ts EXTENDED_HASH_KEYS).
//
// Two TS-only keys hold what Godot keeps in members it never saves
// (port-inventory missions.md §3, §4.1-4.3; README §5.1):
//   rng                          the deck RNG (`_rng`, SMM:59) as a saved PCG32
//                                stream. Godot shares ONE generator between both
//                                players and only reseeds it when meta.game_seed
//                                exists (SMM:112-115), so P2's set-up shuffle
//                                continues P1's stream and every later shuffle
//                                (shuffle-back, replace) continues the same one, in
//                                call order (missions §4.2). Kept as-is for parity.
//   while_active_vp_this_window  `_while_active_vp_this_window` (SMM:57)
// Both are left out of the extended hash (EXTENDED_HASH_TS_ONLY).
//
// Godot mutates these dicts in place. The port keeps the imperative shape: an
// SmmWork holds a deep working copy, the ported functions mutate it, and
// commit() turns the difference into `set` diffs on secondary_missions.<key>[.<player>]
// (plan §2.3 rule 2). Writes outside the dump (players.<p>.vp, cp, unit flags)
// are applied through the Tx immediately, where Godot calls apply_state_changes
// or writes GameState, so later reads see them as Godot's do.

import { cloneForState, cloneStructured } from '../../core/structured-clone.ts';
import { owned } from '../../core/diff.ts';
import type { Change } from '../../core/diff.ts';
import type { EngineContext, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import type { EngineEvent } from '../../engine/events.ts';
import { loadRng, saveRng } from '../../phases/base.ts';
import type { RngState } from '../../phases/state-types.ts';
import { GodotRng } from '../../rng/pcg32.ts';
import { dictOf, get, isDict } from '../util.ts';
import type { Dict } from '../util.ts';

/** Where the dump lives in the state. */
export const SM = 'secondary_missions';

/** TS-only keys inside the dump (not in Godot's get_save_data; not hashed). */
export const SMM_TS_ONLY_KEYS: readonly string[] = ['rng', 'while_active_vp_this_window'];

// Caps (SecondaryMissionManager.gd:24-36), 11e values used by the port.
export const MAX_SECONDARY_VP = 40;
export const MAX_COMBINED_VP = 90;
export const MAX_ACTIVE_MISSIONS = 2;
export const MAX_SECONDARY_VP_11E = 45;
export const MAX_SECONDARY_VP_PER_TURN_11E = 15;
export const MAX_VP_PER_FIXED_CARD_11E = 20;
export const CARDS_DRAWN_PER_TURN_11E = 2;
export const MAX_FIXED_MISSION_VP = 20;
export const MAX_VP_PER_TACTICAL_SCORING_11E = 5;

/** An active card (SMM._create_active_mission, SMM:422-445) plus the score-or-hold keys. */
export interface ActiveMission {
  id: string;
  name: string;
  number: number;
  category: string;
  scoring: Dict;
  requires_action: boolean;
  action: Dict;
  vp_scored: number;
  vp_scored_this_turn: number;
  achieved: boolean;
  pending_interaction: boolean;
  interaction_type: string;
  interaction_details: Dict;
  mission_data: Dict;
  pending_score_vp?: number;
  score_held?: boolean;
  [key: string]: unknown;
}

/** SMM._create_default_player_state (SMM:73-83). */
export interface PlayerSecondaryState {
  mode: string;
  deck: string[];
  active: ActiveMission[];
  discard: string[];
  secondary_vp: number;
  secondary_vp_this_turn: number;
  vp_by_mission: { [missionId: string]: number };
  initialized: boolean;
  [key: string]: unknown;
}

export interface SecondaryMissionsDump {
  player_state: { [playerKey: string]: PlayerSecondaryState };
  units_destroyed_this_turn: Dict[];
  objective_control_at_turn_start: { [objectiveId: string]: number };
  active_actions: { [playerKey: string]: Dict[] };
  /** TS-only (see header). */
  rng?: RngState;
  /** TS-only (see header). */
  while_active_vp_this_window?: { [key: string]: number };
  [key: string]: unknown;
}

export function defaultPlayerState(): PlayerSecondaryState {
  return {
    mode: 'tactical',
    deck: [],
    active: [],
    discard: [],
    secondary_vp: 0,
    secondary_vp_this_turn: 0,
    vp_by_mission: {},
    initialized: false,
  };
}

/** SecondaryMissionManager's state after _ready / initialize_for_game (SMM:38-56, 89-99). */
export function secondaryStateDefaults(): SecondaryMissionsDump {
  return {
    player_state: { '1': defaultPlayerState(), '2': defaultPlayerState() },
    units_destroyed_this_turn: [],
    objective_control_at_turn_start: {},
    active_actions: { '1': [], '2': [] },
  };
}

/**
 * A read view of `state.secondary_missions` (defaults for an absent dump or
 * key, as load_save_data keeps the live values for absent keys). The returned
 * objects are the state's own: do not mutate, write through an SmmWork.
 */
export function secondaryState(state: Dict): SecondaryMissionsDump {
  const dump = get<unknown>(state, SM, {});
  const d = isDict(dump) ? dump : {};
  const out = secondaryStateDefaults() as unknown as Dict;
  for (const k of Object.keys(d)) out[k] = d[k];
  return out as SecondaryMissionsDump;
}

/** `_player_state[str(player)]` (read-only). */
export function playerSecondaryState(state: Dict, player: number): PlayerSecondaryState {
  const ps = dictOf(secondaryState(state).player_state[String(player)]);
  return { ...defaultPlayerState(), ...ps } as PlayerSecondaryState;
}

// structuredClone's result without its serialisation (cloneStructured; perf: one SmmWork per
// SMM call, several per action).
const clone = <T>(v: T): T => cloneStructured(v);
const json = (v: unknown): string | undefined => JSON.stringify(v);
/** Keys whose per-player entries diffs() writes one by one. */
const PER_PLAYER = new Set(['player_state', 'active_actions']);

/** A dump key's JSON and, for a PER_PLAYER dict, each player's. */
interface KeyStrings { s: string | undefined; sub?: Map<string, string | undefined> }

/**
 * JSON.stringify(v) and JSON.stringify(v[pk]) for every own key of v, with v's string built from
 * the per-key ones (perf, not in Godot: one stringify pass instead of two). For a plain object
 * (Object.prototype, no toJSON) JSON.stringify writes exactly '{' + the own enumerable string keys
 * in Object.keys order, as "key":value, skipping undefined values, joined by ',' + '}'.
 */
function jsonByKey(v: Dict): KeyStrings {
  const sub = new Map<string, string | undefined>();
  const plain = Object.getPrototypeOf(v) === Object.prototype && typeof (v as { toJSON?: unknown }).toJSON !== 'function';
  const parts: string[] = [];
  for (const pk of Object.keys(v)) {
    const ps = json(v[pk]);
    sub.set(pk, ps);
    if (ps !== undefined) parts.push(`${JSON.stringify(pk)}:${ps}`);
  }
  return { s: plain ? `{${parts.join(',')}}` : json(v), sub };
}

/** Each top-level key's strings, as DumpSnapshot keeps them. */
function keyStrings(d: Dict): Map<string, KeyStrings> {
  const out = new Map<string, KeyStrings>();
  for (const k of Object.keys(d)) {
    const v = d[k];
    out.set(k, PER_PLAYER.has(k) && isDict(v) ? jsonByKey(v) : { s: json(v) });
  }
  return out;
}

/**
 * What diffs() compares the working copy against: the JSON of the dump at the
 * start of the call (or the last commit), per top-level key and, for
 * player_state / active_actions, per player. Strings, so no deep copy of the
 * dump is kept (the comparison was JSON equality already).
 */
class DumpSnapshot {
  private readonly keys = new Map<string, string | undefined>();
  private readonly sub = new Map<string, Map<string, string | undefined>>();
  constructor(d: Dict) {
    this.assign(d);
  }
  /** Object.assign(before, clone(d)): d's keys replaced (in place) or appended, the others kept. */
  assign(d: Dict): void {
    this.assignStrings(keyStrings(d));
  }
  /** assign(d) with d's strings already made (keyStrings(d), nothing written to d since). */
  assignStrings(ks: Map<string, KeyStrings>): void {
    for (const [k, e] of ks) {
      this.keys.set(k, e.s);
      if (e.sub !== undefined) this.sub.set(k, e.sub);
      else this.sub.delete(k);
    }
  }
  /** JSON.stringify(before[key]) */
  key(k: string): string | undefined {
    return this.keys.get(k);
  }
  /** JSON.stringify(isDict(before[key]) ? before[key][pk] : undefined) */
  player(k: string, pk: string): string | undefined {
    return this.sub.get(k)?.get(pk);
  }
  /** JSON.stringify(before) */
  whole(): string {
    const parts: string[] = [];
    for (const [k, v] of this.keys) if (v !== undefined) parts.push(`${JSON.stringify(k)}:${v}`);
    return `{${parts.join(',')}}`;
  }
}

/**
 * The SMM working copy for one call into the manager (see header). `ctx`,
 * `state` and `tx` are what the Godot autoload reached through globals.
 */
export class SmmWork {
  readonly ctx: EngineContext;
  readonly state: State;
  readonly tx: Tx;
  /** The mutable working copy of the dump. */
  readonly d: SecondaryMissionsDump;
  private readonly before: DumpSnapshot;
  private rngLive: GodotRng | null = null;
  /** The strings of the working copy the last diffs() made (null: none, or the no-dump branch). */
  private lastStrings: Map<string, KeyStrings> | null = null;
  private rngTouched = false;

  constructor(ctx: EngineContext, state: State, tx: Tx) {
    this.ctx = ctx;
    this.state = state;
    this.tx = tx;
    const now = secondaryState(state);
    this.before = new DumpSnapshot(now as unknown as Dict);
    this.d = clone(now);
    for (const pk of Object.keys(this.d.player_state)) this.d.player_state[pk] = { ...defaultPlayerState(), ...this.d.player_state[pk] };
  }

  /** `_player_state[str(player)]` (mutable). */
  ps(player: number | string): PlayerSecondaryState {
    const pk = String(player);
    if (!isDict(this.d.player_state[pk])) this.d.player_state[pk] = defaultPlayerState();
    return this.d.player_state[pk];
  }

  /** `_while_active_vp_this_window` (mutable, TS-only key). */
  get whileActiveWindow(): { [key: string]: number } {
    if (!isDict(this.d.while_active_vp_this_window)) this.d.while_active_vp_this_window = {};
    return this.d.while_active_vp_this_window;
  }

  /**
   * The deck generator `_rng`. Saved stream when the state has one; else the
   * stream a replay primed into ctx.memo (recover.ts: Godot's position in a
   * recorded game, which Godot never saves); else where
   * Godot's would be before its first reseed: AIBenchmarkRunner's
   * set_test_seed(seed) (`_rng.seed = seed`, SMM:66-71) in test-seed games
   * (the bundle's secondary_deck_seed is the bench seed, as is
   * rules_engine_test_mode_seed), otherwise a fresh make_rng() generator
   * (Godot: randomize(), SMM:62 — never reproducible).
   */
  rng(): GodotRng {
    if (this.rngLive === null) {
      const saved = this.d.rng;
      const primed = this.ctx.memo.get('secondary_missions.rng_at_entry');
      if (saved !== undefined && isDict(saved)) this.rngLive = loadDeckRng(saved);
      else if (primed !== undefined && isDict(primed)) this.rngLive = loadDeckRng(primed);
      else if (this.ctx.seeds.testModeSeed !== null) this.rngLive = new GodotRng(this.ctx.seeds.testModeSeed);
      else this.rngLive = this.ctx.seeds.make('secondary_deck');
    }
    this.rngTouched = true;
    return this.rngLive;
  }

  /** `_rng.seed = value` (SMM:114 with meta.game_seed). */
  reseedRng(seed: number | bigint): void {
    this.rngLive = new GodotRng(seed);
    this.rngTouched = true;
  }

  emit(event: EngineEvent): void {
    this.tx.emit(event);
  }

  /** PhaseManager.apply_state_changes / a direct GameState write: applied now. */
  applyState(changes: Change[], source = 'secondary_missions'): void {
    this.tx.apply(source, changes);
  }

  log(message: string, data?: unknown): void {
    this.ctx.logger.debug(`SecondaryMissionManager: ${message}`, data);
  }

  /** push_warning */
  warn(message: string): void {
    this.ctx.logger.warn(`SecondaryMissionManager: ${message}`);
  }

  /** The dump diffs: one `set` per changed key (per player under player_state / active_actions). */
  diffs(): Change[] {
    if (this.rngTouched && this.rngLive !== null) this.d.rng = saveRng(this.rngLive);
    const out: Change[] = [];
    const stateHasDump = isDict(get(this.state, SM, null));
    if (!stateHasDump) {
      if (this.before.whole() !== json(this.d)) out.push({ op: 'set', path: SM, value: owned(cloneForState(this.d)) });
      return out;
    }
    const live = dictOf(this.state[SM]);
    // The working copy's strings, kept for commit's snapshot update (perf: not re-made there).
    const ks = keyStrings(this.d as unknown as Dict);
    this.lastStrings = ks;
    for (const key of Object.keys(this.d)) {
      const now = (this.d as Dict)[key];
      const e = ks.get(key) as KeyStrings;
      if (e.s === this.before.key(key) && Object.hasOwn(live, key)) continue;
      if (PER_PLAYER.has(key) && isDict(now) && isDict(live[key])) {
        const sub = e.sub as Map<string, string | undefined>;
        for (const pk of Object.keys(now)) {
          if (sub.get(pk) === this.before.player(key, pk) && Object.hasOwn(live[key], pk)) continue;
          out.push({ op: 'set', path: `${SM}.${key}.${pk}`, value: owned(cloneForState(now[pk])) });
        }
        continue;
      }
      out.push({ op: 'set', path: `${SM}.${key}`, value: owned(cloneForState(now)) });
    }
    return out;
  }

  /** Apply the dump diffs (the end of the Godot call). Safe to call more than once. */
  commit(source = 'secondary_missions'): void {
    this.lastStrings = null;
    const changes = this.diffs();
    const ks = this.lastStrings as Map<string, KeyStrings> | null;
    this.tx.apply(source, changes);
    // A second commit diffs against what is now in the state. The strings diffs() just made are
    // the working copy's (tx.apply writes copies of its values, never the working copy itself).
    if (ks !== null) this.before.assignStrings(ks);
    else this.before.assign(this.d as unknown as Dict);
  }
}

/**
 * A saved deck stream: the engine's RngState, or what a Godot bundle records
 * ({seed, state} as str() of Godot's signed int64; default inc).
 */
export function loadDeckRng(s: Dict): GodotRng {
  if (s.inc !== undefined) return loadRng(s as RngState);
  const rng = new GodotRng(BigInt.asUintN(64, BigInt(String(s.seed))));
  rng.state = BigInt.asUintN(64, BigInt(String(s.state)));
  return rng;
}

/**
 * SMM.initialize_for_game (SMM:89-99): both players back to the default state,
 * the turn records cleared. The deck RNG (TS-only `rng`) is left as it is:
 * Godot does not reseed `_rng` here.
 */
export function initializeForGame(w: SmmWork): void {
  w.d.player_state = { '1': defaultPlayerState(), '2': defaultPlayerState() };
  w.d.units_destroyed_this_turn = [];
  w.d.objective_control_at_turn_start = {};
  w.d.active_actions = { '1': [], '2': [] };
  w.d.while_active_vp_this_window = {};
  w.log('Reset for new game');
}

export const initializeForGameTx = (ctx: EngineContext, state: State, tx: Tx): void => withSmm(ctx, state, tx, (w) => initializeForGame(w));

/** Run `fn` on a fresh working copy and commit it (one public SMM call). */
export function withSmm<T>(ctx: EngineContext, state: State, tx: Tx, fn: (w: SmmWork) => T): T {
  const w = new SmmWork(ctx, state, tx);
  const r = fn(w);
  w.commit();
  return r;
}
