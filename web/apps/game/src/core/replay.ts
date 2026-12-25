// Replays (Godot ReplayManager, autoloads/ReplayManager.gd): a game is recorded from the result
// stream one seat receives (the Room's `snapshot` / `result` / `catch_up` / `game_over` messages),
// stored as its initial state plus every result's write batches, and played back by applying them
// (@w40k/net applyBatches: no engine needed). A recording bundle (the parity exporter's
// w40k-replay-bundle, R1's corpus) plays the same way through @w40k/board's stateAtAction.
//
// Godot behaviours kept:
// - FILTERED_ACTIONS (ReplayManager.gd:67): STAGE_MODEL_MOVE / UNDO_MODEL_MOVE / RESET_UNIT_MOVE /
//   SELECT_UNIT / DESELECT_UNIT are not replay steps; their writes fold into the next step.
// - _build_event_description (:499): "P<n>: " + the AI's description, else the result's log_text,
//   else a sentence per action type, with unit names from the state (_get_unit_name, :549).
// - PHASE_NAMES (:75), cycle_speed (:897: 1x -> 2x -> 4x -> 0.5x -> 1x), playback at `speed`
//   steps per second (auto_advance_timer.wait_time = 1 / playback_speed, :123).
// - MEM-3 (:105): at most 5 replays are kept on web; the oldest is dropped.
// A seat applies each result after its peer-local effect (the Room option `localEffect`: Godot's UI
// writes into state, e.g. TokenVisual loadout stamping); the recorder runs the same effect and keeps
// its writes as the entry's `local` changes, so playback is exact and needs no engine data.
// Pure: no DOM, no storage (ReplayStore is the storage interface; ui/replay-store.ts is IndexedDB).
import { applyChanges } from '@w40k/engine/core';
import type { Change } from '@w40k/engine/core';
import { applyBatches, diffStates } from '@w40k/net';
import type { ServerMessage, WireBatch } from '@w40k/net';
import { stateAtAction } from '@w40k/board/bundle';
import type { BundleLike } from '@w40k/board/bundle';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Godot-shaped JSON state
type Dict = { [key: string]: any };

/** Actions that are not replay steps (Godot ReplayManager.FILTERED_ACTIONS). */
export const FILTERED_ACTIONS: readonly string[] = ['STAGE_MODEL_MOVE', 'UNDO_MODEL_MOVE', 'RESET_UNIT_MOVE', 'SELECT_UNIT', 'DESELECT_UNIT'];
/** GameStateData.Phase -> display name (ReplayManager.PHASE_NAMES; the phases it does not name use the enum name). */
export const PHASE_NAMES: { [phase: number]: string } = {
  0: 'Formations', 1: 'Deployment', 2: 'Redeployment', 3: 'Roll-Off', 4: 'Scout', 5: 'Scout Moves', 6: 'Command', 7: 'Movement',
  8: 'Shooting', 9: 'Charge', 10: 'Fight', 11: 'Scoring', 12: 'Morale', 13: 'First-Turn Roll-Off',
};
/** Replays kept (Godot MEM-3 on web: 5). */
export const MAX_REPLAYS = 5;
export const REPLAY_FORMAT = 'w40k-web-replay';
export const REPLAY_VERSION = 1;

/** Godot cycle_speed. */
export function nextSpeed(speed: number): number {
  if (speed < 0.75) return 1;
  if (speed < 1.5) return 2;
  if (speed < 3) return 4;
  return 0.5;
}

/** Godot _format_speed ("1x", "0.5x"). */
export function formatSpeed(speed: number): string {
  return `${Number.isInteger(speed) ? speed.toFixed(0) : String(speed)}x`;
}

/** One recorded result (the room's write batches) or a full state where the stream had a gap. */
export type ReplayEntry =
  | { kind: 'result'; seq: number; action: Dict; by: number; batches: WireBatch[]; local?: Change[]; logText?: string }
  | { kind: 'snapshot'; seq: number; state: Dict };

export interface ReplayMeta {
  id: string;
  /** "<P1 faction> vs <P2 faction>". */
  title: string;
  /** The game's label in the app (New game's label). */
  label: string;
  mode: string;
  createdAt: number;
  updatedAt: number;
  /** Results recorded (every result, filtered ones included). */
  results: number;
  /** Replay steps (results minus FILTERED_ACTIONS). */
  steps: number;
  battleRound: number;
  vp: { 1: number; 2: number };
  /** 'in_progress' until a game_over message; 'complete' after it. */
  status: 'in_progress' | 'complete';
  winner?: number;
  /** True when the stream had a gap the recorder bridged with a snapshot. */
  gaps: number;
}

export interface StoredReplay {
  format: typeof REPLAY_FORMAT;
  version: number;
  meta: ReplayMeta;
  /** The state before the first entry (the first snapshot the seat received). */
  initial: Dict;
  entries: ReplayEntry[];
}

/** Where replays live (ui/replay-store.ts: IndexedDB; tests: memoryReplayStore). */
export interface ReplayStore {
  list(): Promise<ReplayMeta[]>;
  load(id: string): Promise<StoredReplay | null>;
  save(r: StoredReplay): Promise<void>;
  remove(id: string): Promise<void>;
}

export function memoryReplayStore(): ReplayStore {
  const m = new Map<string, string>();
  return {
    list: async () => [...m.values()].map((v) => (JSON.parse(v) as StoredReplay).meta).sort((a, b) => b.createdAt - a.createdAt),
    load: async (id) => (m.has(id) ? (JSON.parse(m.get(id)!) as StoredReplay) : null),
    save: async (r) => void m.set(r.meta.id, JSON.stringify(r)),
    remove: async (id) => void m.delete(id),
  };
}

/** Saves `r`, then drops the oldest replays past MAX_REPLAYS (never `r` itself). */
export async function saveCapped(store: ReplayStore, r: StoredReplay, max = MAX_REPLAYS): Promise<string[]> {
  await store.save(r);
  const all = await store.list();
  const drop = all.filter((x) => x.id !== r.meta.id).sort((a, b) => b.createdAt - a.createdAt).slice(Math.max(0, max - 1));
  for (const d of drop) await store.remove(d.id);
  return drop.map((d) => d.id);
}

const factionName = (state: Dict, p: number): string => String(state?.factions?.[String(p)]?.name ?? state?.factions?.[p]?.name ?? `Player ${p}`);

export function titleOf(state: Dict): string {
  return `${factionName(state, 1)} vs ${factionName(state, 2)}`;
}

function unitName(state: Dict, id: unknown): string {
  const uid = String(id ?? '');
  if (uid === '') return 'Unknown';
  const u = state?.units?.[uid];
  const n = u?.meta?.name ?? u?.name;
  return n ? String(n) : uid;
}

/**
 * Godot _build_event_description for one action, with unit names read from `state` (the state the
 * action was dispatched from, as Godot reads GameState while recording).
 */
export function describeAction(action: Dict, state: Dict, logText?: string): string {
  const player = Number(action.player ?? state?.meta?.active_player ?? 0);
  const prefix = `P${player}: `;
  const ai = String(action._ai_description ?? '');
  if (ai !== '') return prefix + ai;
  const lt = String(logText ?? action._log_text ?? '');
  if (lt !== '') return prefix + lt;
  const type = String(action.type ?? '?');
  const unit = unitName(state, action.unit_id ?? action.actor_unit_id);
  const target = (): string => unitName(state, action.target_unit_id ?? action.target_id);
  switch (type) {
    case 'DEPLOY_UNIT': return `${prefix}Deployed ${unit}`;
    case 'CONFIRM_UNIT_MOVE': return `${prefix}${unit} moved`;
    case 'REMAIN_STATIONARY': return `${prefix}${unit} remained stationary`;
    case 'SHOOT': return `${prefix}${unit} shot at ${target()}`;
    case 'FIGHT': return `${prefix}${unit} fought ${target()}`;
    case 'CHARGE_ROLL': return `${prefix}${unit} charged ${unitName(state, action.target_unit_id)}`;
    case 'END_DEPLOYMENT': return `${prefix}Ended Deployment Phase`;
    case 'END_MOVEMENT': return `${prefix}Ended Movement Phase`;
    case 'END_SHOOTING': return `${prefix}Ended Shooting Phase`;
    case 'END_CHARGE': return `${prefix}Ended Charge Phase`;
    case 'END_FIGHT': return `${prefix}Ended Fight Phase`;
    case 'END_COMMAND': return `${prefix}Ended Command Phase`;
    case 'END_SCORING': return `${prefix}Ended Scoring Phase`;
    case 'END_MORALE': return `${prefix}Ended Morale Phase`;
    case 'SKIP_UNIT': case 'SKIP_CHARGE': return `${prefix}Skipped ${unit}`;
    default: return unit !== 'Unknown' ? `${prefix}${type}: ${unit}` : prefix + type;
  }
}

const vpOf = (state: Dict, p: number): number => Number(state?.players?.[String(p)]?.vp ?? 0);

/**
 * Records one seat's message stream into a StoredReplay (Godot ReplayManager recording). Feed every
 * message the seat receives; it is idempotent per seq, so in hot-seat both seats' streams may be fed.
 * The first `snapshot` is the initial state; a result past a gap waits for the next snapshot, which is
 * recorded as a snapshot entry (Godot re-records from the restored state after a resync).
 */
export type LocalEffect = (state: Dict) => void;

export class ReplayRecorder {
  readonly replay: StoredReplay;
  private state: Dict | null;
  private seq: number;
  private dirty = false;
  private readonly localEffect: LocalEffect | undefined;

  private constructor(replay: StoredReplay, state: Dict | null, seq: number, localEffect?: LocalEffect) {
    this.replay = replay;
    this.state = state;
    this.seq = seq;
    this.localEffect = localEffect;
  }

  /** A new recording (nothing received yet); `localEffect` = the seats' (the Room's) peer-local effect. */
  static start(id: string, label: string, mode: string, now: number, localEffect?: LocalEffect): ReplayRecorder {
    const meta: ReplayMeta = { id, title: '', label, mode, createdAt: now, updatedAt: now, results: 0, steps: 0, battleRound: 0, vp: { 1: 0, 2: 0 }, status: 'in_progress', gaps: 0 };
    return new ReplayRecorder({ format: REPLAY_FORMAT, version: REPLAY_VERSION, meta, initial: {}, entries: [] }, null, -1, localEffect);
  }

  /** Continue a stored recording (a resumed game): its last state is rebuilt from the entries. */
  static resume(r: StoredReplay, localEffect?: LocalEffect): ReplayRecorder {
    if (Object.keys(r.initial).length === 0) return new ReplayRecorder(r, null, -1, localEffect);
    const last = r.entries.length ? r.entries[r.entries.length - 1].seq : Number(r.initial.__seq ?? 0);
    return new ReplayRecorder(r, replaySource(r).stateAtEntry(r.entries.length), last, localEffect);
  }

  /** True when the replay changed since the last takeDirty(). */
  takeDirty(): boolean {
    const d = this.dirty;
    this.dirty = false;
    return d;
  }

  get lastSeq(): number {
    return this.seq;
  }

  onMessage(m: ServerMessage, now: number): void {
    if (m.t === 'snapshot') this.onSnapshot(m.seq, m.state, now);
    else if (m.t === 'result') this.onResult(m, now);
    else if (m.t === 'catch_up') for (const r of m.results) this.onResult(r, now);
    else if (m.t === 'game_over') {
      this.replay.meta.status = 'complete';
      const w = (m as unknown as { winner?: number }).winner;
      if (typeof w === 'number') this.replay.meta.winner = w;
      this.touch(now);
    }
  }

  private onSnapshot(seq: number, state: Dict, now: number): void {
    if (this.state === null) {
      this.replay.initial = structuredClone(state);
      this.replay.initial.__seq = seq;
      this.state = structuredClone(state);
      this.seq = seq;
      this.replay.meta.title = titleOf(state);
      this.updateMeta();
      this.touch(now);
      return;
    }
    if (seq === this.seq) return;
    // a gap (or a resync): continue from the room's state
    this.replay.entries.push({ kind: 'snapshot', seq, state: structuredClone(state) });
    this.replay.meta.gaps++;
    this.state = structuredClone(state);
    this.seq = seq;
    this.updateMeta();
    this.touch(now);
  }

  private onResult(r: { seq: number; action: Dict; by: number; batches: WireBatch[]; result?: Dict }, now: number): void {
    if (this.state === null || r.seq <= this.seq) return;
    if (r.seq !== this.seq + 1) return; // past a gap: the client resyncs, the snapshot that follows is recorded
    const logText = r.result?.log_text ? String(r.result.log_text) : undefined;
    let local: Change[] = [];
    if (this.localEffect !== undefined) {
      const before = structuredClone(this.state);
      this.localEffect(this.state);
      local = diffStates(before, this.state);
    }
    this.replay.entries.push({ kind: 'result', seq: r.seq, action: structuredClone(r.action), by: r.by, batches: structuredClone(r.batches), ...(local.length ? { local } : {}), ...(logText ? { logText } : {}) });
    applyBatches(this.state, r.batches);
    this.seq = r.seq;
    this.replay.meta.results++;
    if (!FILTERED_ACTIONS.includes(String(r.action.type))) this.replay.meta.steps++;
    this.updateMeta();
    this.touch(now);
  }

  private updateMeta(): void {
    if (this.state === null) return;
    this.replay.meta.battleRound = Number(this.state.meta?.battle_round ?? 0);
    this.replay.meta.vp = { 1: vpOf(this.state, 1), 2: vpOf(this.state, 2) };
  }

  private touch(now: number): void {
    this.replay.meta.updatedAt = now;
    this.dirty = true;
  }
}

/** One replay step as the viewer shows it. */
export interface ReplayStep {
  /** Godot's event description ("P1: Boyz moved"). */
  text: string;
  phase: number;
  battleRound: number;
  activePlayer: number;
  kind: 'initial_state' | 'action' | 'resync';
}

/** A replay the viewer can play: steps 0..count (step 0 = the initial state). */
export interface ReplaySource {
  title: string;
  /** Number of steps after the initial state. */
  count: number;
  stateAt(step: number): Dict;
  step(step: number): ReplayStep;
}

const stepOf = (state: Dict, text: string, kind: ReplayStep['kind']): ReplayStep => ({
  text, kind, phase: Number(state?.meta?.phase ?? -1), battleRound: Number(state?.meta?.battle_round ?? 0), activePlayer: Number(state?.meta?.active_player ?? 0),
});

/** A stored replay as a ReplaySource (with the entry-level state rebuild the recorder resumes from). */
export function replaySource(r: StoredReplay, every = 20): ReplaySource & { stateAtEntry(n: number): Dict } {
  const initial = (): Dict => {
    const s = structuredClone(r.initial);
    delete s.__seq;
    return s;
  };
  // visible steps: entry indices (1-based count of entries applied) that end a step
  const ends: number[] = [];
  r.entries.forEach((e, i) => {
    if (e.kind === 'snapshot' || !FILTERED_ACTIONS.includes(String(e.action.type))) ends.push(i + 1);
  });
  const cache = new Map<number, Dict>([[0, initial()]]);
  const stateAtEntry = (n: number): Dict => {
    const upto = Math.max(0, Math.min(n, r.entries.length));
    let from = 0;
    for (const k of cache.keys()) if (k <= upto && k > from) from = k;
    const s = structuredClone(cache.get(from)!);
    for (let i = from; i < upto; i++) {
      const e = r.entries[i];
      if (e.kind === 'snapshot') {
        for (const k of Object.keys(s)) delete s[k];
        Object.assign(s, structuredClone(e.state));
      } else {
        if (e.local) applyChanges(s, e.local);
        applyBatches(s, e.batches);
      }
      if ((i + 1) % every === 0 && !cache.has(i + 1)) cache.set(i + 1, structuredClone(s));
    }
    return s;
  };
  return {
    title: r.meta.title || r.meta.label,
    count: ends.length,
    stateAtEntry,
    stateAt: (step) => stateAtEntry(step <= 0 ? 0 : ends[Math.min(step, ends.length) - 1]),
    step: (step) => {
      if (step <= 0) return stepOf(initial(), 'Initial state', 'initial_state');
      const end = ends[Math.min(step, ends.length) - 1];
      const e = r.entries[end - 1];
      const after = stateAtEntry(end);
      if (e.kind === 'snapshot') return stepOf(after, 'Resynchronised with the room', 'resync');
      const before = stateAtEntry(end - 1);
      // Godot colours an event by the player who acted (the action's player, else the active player then)
      return { ...stepOf(after, describeAction(e.action, before, e.logText), 'action'), activePlayer: Number(e.action.player ?? before.meta?.active_player ?? 0) };
    },
  };
}

/** A parity recording bundle (w40k-replay-bundle, exporter 2.x) as a ReplaySource. */
export function bundleSource(b: BundleLike, title?: string): ReplaySource {
  const ends: number[] = [];
  b.actions.forEach((a, i) => {
    if (!FILTERED_ACTIONS.includes(String(a.action?.type))) ends.push(i + 1);
  });
  let memo: { n: number; s: Dict } | null = null;
  const at = (k: number): Dict => {
    if (memo?.n !== k) memo = { n: k, s: stateAtAction(b, k) };
    return structuredClone(memo.s);
  };
  return {
    title: title ?? titleOf(b.initial_snapshot),
    count: ends.length,
    stateAt: (step) => at(step <= 0 ? 0 : ends[Math.min(step, ends.length) - 1]),
    step: (step) => {
      if (step <= 0) return stepOf(b.initial_snapshot, 'Initial state', 'initial_state');
      const end = ends[Math.min(step, ends.length) - 1];
      const a = b.actions[end - 1];
      const after = at(end);
      return { ...stepOf(after, describeAction(a.action ?? {}, stateAtAction(b, end - 1)), 'action'), phase: Number(a.phase ?? after.meta?.phase ?? -1), battleRound: Number(a.battle_round ?? after.meta?.battle_round ?? 0), activePlayer: Number(a.action?.player ?? a.active_player ?? after.meta?.active_player ?? 0) };
    },
  };
}

/** True for a parity recording bundle (what bundleSource plays). */
export function isBundle(v: unknown): v is BundleLike {
  const d = v as Dict;
  return d !== null && typeof d === 'object' && typeof d.initial_snapshot === 'object' && Array.isArray(d.actions);
}

/** True for a stored web replay (an exported .json of one). */
export function isStoredReplay(v: unknown): v is StoredReplay {
  const d = v as Dict;
  return d !== null && typeof d === 'object' && d.format === REPLAY_FORMAT && Array.isArray(d.entries);
}

/**
 * Playback clock (Godot auto_advance_timer): at `speed` steps per second from `step` to `count`.
 * Pure: the caller ticks it with elapsed milliseconds and applies the returned step.
 */
export class Playback {
  step: number;
  readonly count: number;
  speed = 1;
  playing = false;
  private acc = 0;

  constructor(count: number, step = 0) {
    this.count = count;
    this.step = Math.max(0, Math.min(step, count));
  }

  /** Godot jump_to_position (clamped). */
  jump(step: number): number {
    this.step = Math.max(0, Math.min(step, this.count));
    this.acc = 0;
    if (this.step >= this.count) this.playing = false;
    return this.step;
  }

  toggle(): boolean {
    this.playing = !this.playing && this.step < this.count;
    if (this.playing === false) this.acc = 0;
    return this.playing;
  }

  cycleSpeed(): number {
    this.speed = nextSpeed(this.speed);
    return this.speed;
  }

  /** Advance by `ms`; returns the new step (stops at the end, as Godot's playback_stopped). */
  tick(ms: number): number {
    if (!this.playing) return this.step;
    this.acc += ms;
    const period = 1000 / this.speed;
    while (this.acc >= period && this.step < this.count) {
      this.acc -= period;
      this.step++;
    }
    if (this.step >= this.count) {
      this.playing = false;
      this.acc = 0;
    }
    return this.step;
  }
}
