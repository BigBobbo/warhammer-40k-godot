// A lockstep replica of the room's game on a client: the client's own engine
// over its own copy of the state, for code that needs SYNCHRONOUS dispatch
// results (an AI driver's move chains, a UI's instant feedback). The room
// stays the authority:
//   * act(action): dispatch locally (speculative) AND send to the room; the
//     room's result for it must hash the same (else: resync);
//   * every other result (the other seat's actions, the room's own — START_GAME,
//     timeouts) is replayed on the replica in sequence order and must hash
//     like the room's (else: resync);
//   * a refusal of a sent action, an interleaved foreign result while ours are
//     in flight, or a hash mismatch -> resync: the replica takes the client's
//     authoritative copy (NetClient.state) and the room's seed counter once
//     nothing of ours is in flight.
// A reconnect is one such case BY DESIGN: what we sent and the room never applied
// (a drop or a host restart before it arrived) is dropped and the replica resyncs;
// the AI driver evaluates the authoritative state and decides again (no resend:
// its old choice may no longer be legal). A human client uses NetClient
// `lostActions` instead (resend or report). .llm/net-design.md.
// Needs a room with `shareRng` (the engine's phase-transition rolls come from
// the room's shared test-mode counter; actions are seeded by it too unless
// they carry payload.rng_seed). The NetClient keeps doing its own hash check
// (desyncs); replica mismatches are counted separately (`mismatches`).

import { dispatch } from '@w40k/engine/core';
import type { Action, DispatchResult, EngineContext, State } from '@w40k/engine/core';
import { computeStateHash } from '@w40k/engine/state';
import { syncHashes } from './hash.ts';
import type { NetClient } from './client.ts';
import type { Dict, ResultMessage, RngShare, ServerMessage } from './protocol.ts';

export interface ReplicaOptions {
  seat: number;
  /** The engine context for a state at the room's seed source (built again on every resync). */
  ctxFor: (state: State, rng: RngShare | null) => EngineContext;
  /** The same peer-local effect the room runs before each action. */
  localEffect?: (state: State) => void;
  /** Keep a copy of the state after each own action and report the differing paths on a mismatch (diagnostics). */
  debug?: boolean;
}

export interface ReplicaHooks {
  /** Replay an action the room applied that is not ours (default: dispatch on the replica). An AI driver passes driver.submit so its event handlers run. */
  replay?: (action: Dict) => void;
  /** The room's START_GAME (default: startPhase on the replica). */
  start?: () => void;
  /** After a resync (the state object is the same, its contents replaced). */
  resynced?: () => void;
}

interface Sent {
  type: string;
  hash: number;
  /** debug: the replica's state after it */
  state?: Dict;
}

export class Replica {
  readonly o: ReplicaOptions;
  readonly client: NetClient;
  readonly state: State;
  ctx: EngineContext;
  hooks: ReplicaHooks = {};
  /** Our actions dispatched locally and sent, waiting for the room's result. */
  readonly sent: Sent[] = [];
  /** Why the replica had to resync (diagnostics; 0 = pure lockstep). */
  readonly mismatches: string[] = [];
  resyncs = 0;
  /** Results replayed / own results confirmed. */
  replayed = 0;
  confirmed = 0;
  #replaying = false;
  #needResync = false;
  #seq = -1;

  constructor(client: NetClient, o: ReplicaOptions) {
    if (client.state === null) throw new Error('Replica: the client has no state yet (connect first)');
    this.client = client;
    this.o = o;
    this.state = structuredClone(client.state) as State;
    this.ctx = o.ctxFor(this.state, client.rng);
    this.#seq = client.seq;
  }

  /** The room seq the replica's state corresponds to (excluding our in-flight actions). */
  get seq(): number {
    return this.#seq;
  }

  get inFlight(): number {
    return this.sent.length;
  }

  /** Godot-parity state hash of the replica. */
  get hash(): number {
    return computeStateHash(this.state as never);
  }

  /** The protocol's state hash (loadout memo fields left out): what is compared with the room's results. */
  get syncHash(): number {
    return syncHashes(this.state).state;
  }

  /**
   * The dispatch to give local code: our own action -> act() (local + sent),
   * or, while a room result is being replayed through a hook, a plain local
   * dispatch.
   */
  dispatch(action: Dict): DispatchResult {
    return this.#replaying ? this.#local(action) : this.act(action);
  }

  /** Dispatch our action locally and send it to the room (only if the engine accepted it here). */
  act(action: Dict): DispatchResult {
    const sentCopy = structuredClone(action);
    const r = this.#local(action);
    if (r.success) {
      this.sent.push(this.o.debug ? { type: String(action.type ?? ''), hash: this.syncHash, state: structuredClone(this.state) } : { type: String(action.type ?? ''), hash: this.syncHash });
      this.client.submit(sentCopy);
    } else if (!(r.failure === 'invalid' || r.failure === 'no_handler' || r.failure === 'unported_action')) {
      // A dispatch that failed INSIDE the phase's process can keep mid-action writes (as Godot):
      // not sent, so take the room's state back. (A validation refusal writes nothing; the local
      // effect it ran only touches the loadout memo the sync hash leaves out.)
      this.#needResync = true;
      if (this.sent.length === 0) this.resync();
    }
    return r;
  }

  /** Feed every message the client handled (NetClient onMessage), in order. */
  onMessage(msg: ServerMessage): void {
    switch (msg.t) {
      case 'result':
        this.#onResult(msg);
        break;
      case 'catch_up':
        for (const r of msg.results) if (r.seq > this.#seq) this.#onResult(r);
        // A catch-up follows a reconnect and brings everything the room applied: what we
        // sent before the drop and is still unconfirmed never reached the room.
        if (this.sent.length > 0) {
          this.#mismatch(`${this.sent.length} sent action(s) lost in the reconnect (${this.sent.map((x) => x.type).join(', ')})`);
          this.sent.length = 0;
        }
        break;
      case 'snapshot':
        this.sent.length = 0;
        this.#needResync = true;
        break;
      case 'rejected':
        if (this.sent.length > 0) {
          const s = this.sent.shift()!;
          this.#mismatch(`room refused our ${s.type}: ${msg.reason}`);
        }
        break;
      default:
        return;
    }
    if (this.#needResync && this.sent.length === 0) this.resync();
  }

  /** Take the client's authoritative state and the room's seed source. */
  resync(): void {
    const src = this.client.state;
    if (src === null) return;
    for (const k of Object.keys(this.state)) delete (this.state as Dict)[k];
    Object.assign(this.state, structuredClone(src));
    const fresh = this.o.ctxFor(this.state, this.client.rng);
    this.ctx.seeds = fresh.seeds;
    this.#seq = this.client.seq;
    this.#needResync = false;
    this.resyncs += 1;
    this.hooks.resynced?.();
  }

  #local(action: Dict): DispatchResult {
    this.o.localEffect?.(this.state);
    return dispatch(this.ctx, this.state, action as Action);
  }

  #onResult(r: ResultMessage): void {
    if (r.seq <= this.#seq) return;
    this.#seq = r.seq;
    if (this.sent.length > 0) {
      if (r.by !== this.o.seat) {
        // the room applied someone else's action before ours: our speculation is off
        this.#mismatch(`result ${r.seq} (${String(r.action?.type)} by ${r.by}) arrived while ${this.sent.length} of ours were in flight`);
        return;
      }
      const s = this.sent.shift()!;
      this.confirmed += 1;
      if (!this.#needResync && (s.type !== String(r.action?.type ?? '') || s.hash !== r.hashes.state)) {
        const where = s.state !== undefined && this.client.seq === r.seq && this.client.state !== null ? ` [${diffPaths(s.state, this.client.state).slice(0, 8).join(', ')}]` : '';
        this.#mismatch(`our ${s.type} -> room's ${String(r.action?.type)} at ${r.seq}: hash ${s.hash} vs ${r.hashes.state}${where}`);
      }
      return;
    }
    if (this.#needResync) return; // the resync will take the client's state
    // (ours but not dispatched here — sent before a reload or from another tab — is replayed too)
    this.#replaying = true;
    try {
      if (r.by === 0 && r.action?.type === 'START_GAME') {
        this.o.localEffect?.(this.state);
        if (this.hooks.start) this.hooks.start();
        else throw new Error('Replica: START_GAME needs hooks.start (startPhase on the replica)');
      } else if (this.hooks.replay) {
        this.hooks.replay(structuredClone(r.action));
      } else {
        const res = this.#local(structuredClone(r.action));
        if (!res.success) this.#mismatch(`replaying ${String(r.action?.type)} (seq ${r.seq}) failed here: ${res.error}`);
      }
    } catch (e) {
      this.#mismatch(`replaying ${String(r.action?.type)} (seq ${r.seq}) threw: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.#replaying = false;
    }
    this.replayed += 1;
    if (!this.#needResync && this.syncHash !== r.hashes.state) this.#mismatch(`after replaying ${String(r.action?.type)} (seq ${r.seq}): hash ${this.syncHash} vs room ${r.hashes.state}`);
  }

  #mismatch(why: string): void {
    this.mismatches.push(why);
    this.#needResync = true;
  }
}

/** Paths where two JSON-like values differ (diagnostics). */
export function diffPaths(a: unknown, b: unknown, path = ''): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const keys = new Set([...Object.keys(a as Dict), ...Object.keys(b as Dict)]);
    return [...keys].flatMap((k) => diffPaths((a as Dict)[k], (b as Dict)[k], path === '' ? k : `${path}.${k}`));
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) return a.flatMap((x, i) => diffPaths(x, b[i], `${path}.${i}`));
  return [`${path}: ${JSON.stringify(a)?.slice(0, 80)} vs ${JSON.stringify(b)?.slice(0, 80)}`];
}
