// The AI seat protocol (AI4): an AI player that runs in a Web Worker (or any
// message port) next to a local, authoritative game on the main thread.
//
// The worker keeps a LOCKSTEP REPLICA of the game: its own engine context over
// its own copy of the state, at the same seed counter, with the same seats and
// in-action AI deciders. The AiDriver needs synchronous dispatch results (move
// chains, re-tries), so it dispatches its actions on the replica and sends each
// one to the host; the host applies it on the real game and every applied
// action (the human's, the AI's, the game start) is echoed to every worker,
// which replays the foreign ones and checks the hash of its own. Any
// difference -> the host sends a snapshot and the worker continues from it.
// The driver reads 'clone' snapshots (Godot's GameState.create_snapshot()):
// no AI decision writes into the replica.
//
// FLOOR (floor.ts): a worker thinks only when the host grants it ONE driver
// step (AIPlayer._process: flush call_deferred work, else one evaluate),
// after every seat has caught up with the last action — the seats holding
// deferred reactive work first, as Godot's deferred calls run before the next
// evaluate. So two AI seats never race, a game is reproducible from its seeds,
// and the UI knows when the AI has nothing more to say (quiescent) before it
// lets the human act.
//
// Every message is structured-clone safe (postMessage) and JSON safe.

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- actions / states cross the wire untyped
export type Dict = { [key: string]: any };

/** The engine's test-mode seed source (SeedSource.snapshot()): shared so both sides roll the same dice. */
export interface RngShare {
  testModeSeed: string | null;
  counter: number;
}

/** The action type the host uses for the game start (startPhase), echoed like an action. */
export const START_MARKER = '__START_PHASE__';

export interface SeatOptions {
  /** Pause between two AI steps that acted, so a human can follow them (ms, default 0). */
  paceMs?: number;
  /** Compare the replica's hash with the host's after every action (default true). */
  verify?: boolean;
  /** Forward the driver's log lines (`log` messages). Default false. */
  log?: boolean;
}

export type HostMessage =
  /**
   * Start (or restart) the seat on the game as it is now. `aiSeats`: every AI
   * seat of the GAME (the replica's ctx.seats must be the host's: engine flow
   * depends on it), not only this one. Not `started`: before the START_MARKER.
   */
  | { t: 'init'; seat: number; seq: number; state: Dict; rng: RngShare | null; aiSeed: number; inActionSeed: number; started: boolean; aiSeats: number[]; options?: SeatOptions }
  /** The host applied an action (any seat's, or the start). `own`: it was this worker's (in send order). */
  | { t: 'applied'; seq: number; action: Dict; own: boolean; hash: string; rng: RngShare | null }
  /** Continue from this state (resync); the host's in-action AI restarted from inActionSeed at the same point. */
  | { t: 'snapshot'; seq: number; state: Dict; rng: RngShare | null; started: boolean; reason: string }
  /** The floor: take ONE driver step on the game at `seq`. */
  | { t: 'step'; seq: number };

export type SeatStatus = 'starting' | 'thinking' | 'waiting' | 'paused' | 'game_over' | 'error';

/** How a granted step ended. */
export type StepEnd = 'acted' | 'waiting' | 'game_over' | 'error' | 'stale';

export type WorkerMessage =
  | { t: 'ready'; seat: number; seq: number }
  /** The replica is at `seq` (after init, a foreign action, a snapshot); `deferred`: it holds call_deferred work. */
  | { t: 'synced'; seq: number; deferred: boolean }
  /** An action the AI took on its replica at host seq `baseSeq` (the host applies it only at that seq). */
  | { t: 'action'; baseSeq: number; action: Dict; hash: string }
  /** The granted step is over; the replica is at `seq` (own actions included). */
  | { t: 'stepped'; seq: number; end: StepEnd; deferred: boolean; ms: number; error?: string }
  /** The replica differs from the host (or failed mid-action): send a snapshot. */
  | { t: 'need_snapshot'; seq: number; reason: string }
  | { t: 'log'; line: string };

/** Anything with postMessage: a Worker, a DedicatedWorkerGlobalScope, a MessagePort, a worker_threads port. */
export interface PortLike<Out> {
  postMessage(msg: Out): void;
}
