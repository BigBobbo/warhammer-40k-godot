// Wire protocol (plan Phase 6). Godot's multiplayer is HOST-authoritative
// (autoloads/NetworkManager.gd): a client submits an action, the host
// validates it (validate_action layers 1-4, :2766), applies it
// (GameManager.apply_action), and broadcasts the result — its diffs, the
// manager state it mutated outside the diffs (_attach_manager_sync) and the
// post-action state hash (_state_hash, ISS-015) — which clients apply
// (apply_result) and hash-check (desync_detected). Joining sends the full
// snapshot (_send_initial_state / initial_state). The web relay carries the
// same payloads under `msg_type`: game_action / action_result /
// action_rejected / initial_state / loaded_state(_ack) / log_note.
//
// Here the authority is a server-side Room (src/room.ts) running the engine,
// and BOTH players are clients. Differences from Godot, on purpose:
//   * no manager-sync side channel: every engine write (managers included) is
//     a diff, so `batches` alone reproduce the room's state exactly;
//   * every result has a sequence number; a rejoining client sends the last
//     one it applied and gets the missed results (or a snapshot);
//   * results carry the extended hash (board + manager dumps) as well;
//   * optimistic client prediction is not part of the core (a UI may add it
//     on top: apply locally, then reconcile with the room's result).
// Messages are plain JSON values (the transport stringifies them).

import type { Change, StrictOp } from '@w40k/engine/core';
import { GodotPackedVector2Array, GodotVector2, GodotVector3, sanitizeForJson } from '@w40k/engine/state';
import type { Decision } from './decisions.ts';

export const PROTOCOL_VERSION = 1;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
export type Dict = { [key: string]: any };

/** One write batch, in the room's application order (engine Tx batches: diffs, or strict key/index ops). */
export type WireBatch = { source: string; changes: Change[] } | { source: string; strict: StrictOp[] };

/** The state hashes both sides compute (NetworkManager.compute_state_hash + the bundle-v2 extended hash). */
export interface StateHashes {
  /** compute_state_hash over {units, players, factions, meta} (uint32). */
  state: number;
  /** extended hash over board + manager dumps (uint32). */
  extended: number;
}

// ── client -> room ──────────────────────────────────────────────────────

export type ClientMessage =
  /** First message on a connection. `lastSeq` (rejoin): the last result the client applied; omitted = needs a snapshot. */
  | { t: 'hello'; v: number; room: string; player: number; token: string; lastSeq?: number; fixes?: string[] }
  // `fixes` (hello / watch): the copied-Godot-defect fixes the client's build implements
  // (@w40k/engine/engine FIXED_DEFECT_IDS); sent only when non-empty. The room refuses a client
  // that lacks a fix the game's meta.rules_profile plays (defect fix plan §1).
  /** A read-only spectator connection (no seat): `id` names it, `token` is the room's spectator token if it has one. */
  | { t: 'watch'; v: number; room: string; id: string; token?: string; lastSeq?: number; fixes?: string[] }
  /** Godot game_action / submit_action. `ref` echoes back in the rejection (client correlation). */
  | { t: 'action'; action: Dict; ref?: string }
  /** Answer an open decision (Room `decision`): `action` is one of its response types; the room sets action.player. */
  | { t: 'decide'; id: string; action: Dict; ref?: string }
  /** The client's hash disagreed with the room's (desync_detected): send me a snapshot. */
  | { t: 'resync'; reason: string }
  /** Godot NetworkManager.send_log_note: a player's note for the shared Game Log (the room sanitizes it). */
  | { t: 'note'; text: string }
  /** The older name of `note` (still accepted; the room answers with `note`). */
  | { t: 'log_note'; text: string }
  /** The seat surrenders (Godot's in-game Surrender): the room ends the game, the other seat wins. */
  | { t: 'concede' };

// ── room -> client ──────────────────────────────────────────────────────

export type ServerMessage =
  /** Godot initial_state / loaded_state: the full state at `seq` (join, rejoin past the kept log, resync). */
  /** `player` 0 = a spectator; `gameOver` once the room ended the game outside the engine (timeouts). */
  | { t: 'snapshot'; v: number; room: string; player: number; seq: number; state: Dict; hashes: StateHashes; reason: 'join' | 'rejoin' | 'resync' | 'restore'; gameOver?: GameOver; rng?: RngShare; waitingOn?: number; /** the refs of this seat's results in the room's kept log (NetClient lostActions: applied, not lost) */ applied?: string[] }
  /** Rejoin within the kept log: the results the client missed, in order. */
  | { t: 'catch_up'; fromSeq: number; results: ResultMessage[] }
  /** Godot action_result. */
  | ResultMessage
  /** Godot action_rejected (sent to the submitter only). */
  | { t: 'rejected'; actionType: string; reason: string; ref?: string }
  /** A seat (dis)connected (Godot peer_connected / peer_disconnected, grace period is the app's). */
  | { t: 'presence'; player: number; connected: boolean }
  /**
   * Godot log_note_received (GameEventLog.add_player_note): a player's note, to every seat and spectator, sender
   * included; `seq` = the room's result seq when it was posted, `n` = the note's number in the room (1, 2, ...: a
   * rejoin re-sends the room's notes, the client keeps each `n` once). No state change, no hash.
   */
  | { t: 'note'; player: number; text: string; seq: number; n: number }
  /** The older broadcast (a client still handles it; the room sends `note`). */
  | { t: 'log_note'; player: number; text: string }
  /** A decision this seat must answer (engine decision_required: window, re-roll, when-drawn choice, ...). */
  | { t: 'decision'; decision: Decision }
  /** Another seat is deciding (sent to the other seat and spectators). */
  | { t: 'waiting'; id: string; kind: string; player: number }
  /** A decision is resolved (answered, auto-resolved, or the phase moved on). */
  | { t: 'decision_closed'; id: string }
  /** Turn timer (Godot T5-MP8 turn_timer_warning / phase_auto_ended): who is being waited on, until when (room clock, ms). */
  | { t: 'timer'; player: number; deadline: number; warning?: number; autoEnded?: string }
  /** Godot _broadcast_game_over: the room ended the game (e.g. reason 'turn_timeout'). */
  | ({ t: 'game_over' } & GameOver)
  /** Protocol error (bad hello, unknown room, wrong token): the connection is closed after it. */
  | { t: 'error'; reason: string };

/**
 * The room's seed source after a result (Room option `shareRng`): what a
 * client needs to run the engine in lockstep (src/replica.ts) — test-mode
 * seed + shared counter (the engine's phase-transition rolls). Sharing it
 * lets clients predict dice: for trusted / test rooms only.
 */
export interface RngShare {
  testModeSeed: string | null;
  counter: number;
}

export interface GameOver {
  /** Winning player (0 = none). */
  winner: number;
  reason: string;
}

export interface ResultMessage {
  t: 'result';
  /**
   * The submitter's `ref` (its action / decide message's), when it sent one: lets that client tell its action was applied
   * (NetClient `lostActions`: an action sent around a reconnect that never reached the room is resent or reported).
   */
  ref?: string;
  /** 1-based result number in the room (the room's state after it = state at `seq`). */
  seq: number;
  /** The action as the room applied it (player filled in, rng_seed stamped when the room stamps). */
  action: Dict;
  /** The submitting seat (0 = the room itself, e.g. a timeout auto-end). */
  by: number;
  /** Every write of the dispatch, in order (local UI effects first, see Room `localEffect`). */
  batches: WireBatch[];
  /** The room's hashes after the dispatch (the client must match them). */
  hashes: StateHashes;
  /** Phase after the dispatch (meta.phase), for clients that only render. */
  phase: number;
  /** Engine events (decision prompts, VP, phase changes) for the UI. */
  events: unknown[];
  /**
   * The phase handler's own result minus its changes (Godot's action result data the
   * host sends with the diffs: dice, log_text, attack_targets, save_data_list, prompts).
   * UI only: clients never apply it (state comes from `batches`).
   */
  result?: Dict;
  /** The room's seed source after the action (only with Room option `shareRng`). */
  rng?: RngShare;
  /** The seat the game waits on after it (Room.waitingOn): clients act only when it is them. */
  waitingOn?: number;
}

/**
 * Godot's typed values (a new game's terrain polygons are PackedVector2Arrays, objective positions Vector2s) in the
 * form the sync hashes read them (sanitizeForJson: {x, y} / an array of {x, y}). A plain JSON.stringify writes a
 * PackedVector2Array as {"data": [...]}, so a client that received it hashed (and read) a different board than the
 * room: every result after the first was a desync (game app online, formations). Every copy that leaves the room
 * goes through this.
 */
export const wireReplacer = (_key: string, v: unknown): unknown => (v instanceof GodotPackedVector2Array || v instanceof GodotVector2 || v instanceof GodotVector3 ? sanitizeForJson(v) : v);

/** JSON round trip (what a real transport does), Godot typed values as the hashes read them; used for every message, batch and snapshot. */
export function wire<T>(msg: T): T {
  return JSON.parse(JSON.stringify(msg, wireReplacer)) as T;
}

/** GameEventLog.NOTE_MAX_LENGTH (ui-kit's NOTE_MAX_LENGTH). */
export const NOTE_MAX_LENGTH = 240;

/** GameEventLog.sanitize_note (ui-kit sanitizeNote): one trimmed line, capped at NOTE_MAX_LENGTH. */
export function sanitizeNote(text: string): string {
  let clean = String(text).replace(/[\r\n]/g, ' ').trim();
  if (clean.length > NOTE_MAX_LENGTH) clean = clean.slice(0, NOTE_MAX_LENGTH).trim();
  return clean;
}

/** A note as the room keeps it (roomState.notes) and the client lists it. */
export interface NoteRecord {
  n: number;
  player: number;
  text: string;
  seq: number;
}
