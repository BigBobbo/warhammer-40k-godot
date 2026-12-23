// The 11e primary-mission working copy (MissionManager.gd 1613-3540, 11e parts).
//
// MissionManager mutates its members in place (`_primary_state_11e`,
// `_relic_markers_11e`, ...) and writes GameState directly
// (meta.dispositions_11e, players.<p>.primary_vp / .vp). The port keeps that
// imperative shape, as the secondary port does (secondary/state.ts SmmWork):
// an MmWork holds a deep working copy of the `state.mission_manager` dump
// (the exact keys of MissionManager.get_state_for_save), the ported functions
// mutate it, and commit() turns every changed key into a `set` diff on
// `mission_manager.<key>` (plan §2.3 rule 2). Writes outside the dump go
// through the Tx immediately (where Godot wrote GameState), so later reads see
// them as Godot's do.
//
// One TS-only key lives in the dump: `action_use_counts` (ActionsManager
// `_use_counts`, a static Dictionary in Godot; see actions.ts). It is left out
// of the extended hash (state/hash.ts EXTENDED_HASH_TS_ONLY), as
// objective_contested_state is.

import { cloneForState, cloneStructured } from '../../core/structured-clone.ts';
import { owned } from '../../core/diff.ts';
import type { Change } from '../../core/diff.ts';
import type { EngineContext, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import type { EngineEvent } from '../../engine/events.ts';
import { primaryCards } from '../secondary/cards.ts';
import { str } from '../../compat/format.ts';
import { dictOf, get, isDict } from '../util.ts';
import type { Dict } from '../util.ts';
import { MM, missionState } from '../state.ts';
import type { MissionManagerState } from '../state.ts';

/** PrimaryMissionData11e over ctx.data.missionCards (src/missions/secondary/cards.ts). */
export { primaryCards };

/** MissionManager.gd:524 etc.: `Measurement.inches_to_px(3.78740157)` (the radius the callers pass; kept for signatures). */
export const CONTROL_RADIUS_INCHES_11E = 3.78740157;

/** TS-only dump key: ActionsManager._use_counts (see actions.ts). */
export const ACTION_USE_COUNTS_KEY = 'action_use_counts';

/** The working copy's shape: the dump plus the TS-only use counts. */
export type MmDump = MissionManagerState & { [ACTION_USE_COUNTS_KEY]?: { [key: string]: number } };

// structuredClone's result without its serialisation (cloneStructured; perf: one MmWork per
// MissionManager call).
const clone = <T>(v: T): T => cloneStructured(v);
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** JSON.stringify of each key of `d`: what diffs() compares against (no deep copy of the dump kept). */
const jsonByKey = (d: Dict): Map<string, string | undefined> => new Map(Object.keys(d).map((k) => [k, JSON.stringify(d[k])]));

/** MissionManager._blank_primary_state_11e (MissionManager.gd:1643-1683). */
export function blankPrimaryState11e(): Dict {
  return {
    triangulated: [],
    consecrated: [],
    decoyed: [],
    decoyed_ever: [],
    trapped: [],
    operation_markers: 0,
    intel_tokens: [],
    trapped_this_turn: [],
    intel_placed_this_turn: 0,
    condemned: [],
    condemned_left_this_turn: false,
    sensor_swept_this_turn: false,
    decoyed_this_turn: [],
    card_action_resolved_this_turn: false,
    condemn_prompt_pending: false,
    condemn_resolved_turn: '',
    sabotage_started_this_turn: false,
    sabotaged_this_turn: [],
    vanguard_started_this_turn: false,
    vanguard_completed_this_turn: false,
    intel_started_this_turn: false,
    intel_units_this_turn: 0,
  };
}

/**
 * The MissionManager working copy for one public call (see header). `ctx`,
 * `state` and `tx` are what the Godot autoload reached through globals.
 */
export class MmWork {
  readonly ctx: EngineContext;
  readonly state: State;
  readonly tx: Tx;
  /** The mutable working copy of the dump (load_state defaults for absent keys). */
  d: MmDump;
  /** The dump's JSON per key at the start of the call (or the last commit). */
  private before: Map<string, string | undefined>;
  /** Keys assigned outright (`x = ...` in Godot): written even when equal to the load default but absent from the state. */
  private readonly touched = new Set<string>();

  constructor(ctx: EngineContext, state: State, tx: Tx) {
    this.ctx = ctx;
    this.state = state;
    this.tx = tx;
    this.d = MmWork.read(state);
    this.before = jsonByKey(this.d as unknown as Dict);
  }

  private static read(state: State): MmDump {
    const out = clone(missionState(state)) as MmDump;
    const live = dictOf(get(state, MM, {}));
    if (isDict(live[ACTION_USE_COUNTS_KEY])) out[ACTION_USE_COUNTS_KEY] = clone(live[ACTION_USE_COUNTS_KEY]);
    return out;
  }

  /** Mark keys as assigned (see `touched`). */
  touch(...keys: (keyof MmDump)[]): void {
    for (const k of keys) this.touched.add(k);
  }

  /** `_primary_state_11e.get(str(player), {})` — the live (mutable) dict, or a detached {} when absent. */
  pst(player: number | string): Dict {
    const v = this.d.primary_state_11e[String(player)];
    return isDict(v) ? v : {};
  }

  /** `player_primary_missions.get(pk, {})`. */
  card(player: number | string): Dict {
    return dictOf(get(this.d.player_primary_missions, String(player), {}));
  }

  /** `player_primary_missions.get(pk, {}).get("id", "")`. */
  cardId(player: number | string): string {
    return str(get(this.card(player), 'id', ''));
  }

  emit(event: EngineEvent): void {
    this.tx.emit(event);
  }

  /** A direct GameState write / apply_state_changes: applied now. */
  applyState(changes: Change[], source = 'mission_manager'): void {
    this.tx.apply(source, changes);
  }

  /** Godot `print("MissionManager: ...")`. */
  log(message: string, data?: unknown): void {
    this.ctx.logger.debug(`MissionManager: ${message}`, data);
  }

  /** The dump diffs: one `set mission_manager.<key>` per changed (or assigned-and-absent) key. */
  diffs(): Change[] {
    return this.diffsJson().out;
  }

  /** diffs() plus the JSON of every working-copy key it compared (what the rebase after a commit needs). */
  private diffsJson(): { out: Change[]; json: Map<string, string | undefined> } {
    const out: Change[] = [];
    const json = new Map<string, string | undefined>();
    const live = dictOf(get(this.state, MM, {}));
    const d = this.d as unknown as Dict;
    for (const key of Object.keys(d)) {
      const text = JSON.stringify(d[key]);
      json.set(key, text);
      const changed = text !== this.before.get(key);
      const assignedAbsent = this.touched.has(key) && !Object.hasOwn(live, key);
      if (!changed && !assignedAbsent) continue;
      out.push({ op: 'set', path: `${MM}.${key}`, value: owned(cloneForState(d[key])) });
    }
    return { out, json };
  }

  /** Apply the dump diffs (the end of the Godot call). Safe to call more than once. */
  commit(source = 'mission_manager'): void {
    const { out, json } = this.diffsJson();
    this.tx.apply(source, out);
    // = jsonByKey(this.d): the strings diffs built (the working copy is not written in between;
    // the applier stores copies of it).
    this.before = json;
    this.touched.clear();
  }

  /**
   * commit(), run `write` (diffs that go straight to the state's dump, e.g.
   * the VP award's primary_vp_this_turn), then re-read the keys it changed.
   * Keys it did not change keep their working objects (references held by the
   * caller stay live).
   */
  flushAround(write: () => void, source = 'mission_manager'): void {
    this.commit(source);
    write();
    const now = MmWork.read(this.state) as unknown as Dict;
    const d = this.d as unknown as Dict;
    for (const key of Object.keys(now)) {
      if (!sameJson(now[key], d[key])) d[key] = now[key];
    }
    this.before = jsonByKey(d);
  }
}

/** Run `fn` on a fresh working copy and commit it (one public MissionManager call). */
export function withMm<T>(ctx: EngineContext, state: State, tx: Tx, fn: (w: MmWork) => T): T {
  const w = new MmWork(ctx, state, tx);
  const r = fn(w);
  w.commit();
  return r;
}
