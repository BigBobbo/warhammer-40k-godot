// Who may think next (AI4; protocol.ts "FLOOR"). Godot's AIPlayer._process
// runs once per frame: deferred calls (call_deferred: reactive answers queued
// while an action ran) are flushed first, then ONE evaluate decides who acts.
// The floor gives one AI seat one driver step at a time, after every seat has
// replayed the last action (synced), seats holding deferred work first, and
// stops when every unblocked seat has had a step on the current game without
// acting: the game is QUIESCENT (waiting on a human, or over) and the UI may
// let the human act.

import type { GameEvent, LocalGame } from './local-game.ts';
import type { StepEnd } from './protocol.ts';

export interface FloorSeat {
  readonly seat: number;
  /** Paused / errored / disposed: not granted. */
  blocked(): boolean;
  /** Post the step grant to the worker. */
  grant(seq: number): void;
}

interface SeatSlot {
  s: FloorSeat;
  /** The worker's replica is at the game's seq. */
  ready: boolean;
  /** It holds call_deferred work. */
  deferred: boolean;
  /** It had a step on the game as it is now (and did not act). */
  tried: boolean;
}

type Schedule = (fn: () => void, ms: number) => void;

const defaultSchedule: Schedule = (fn, ms) => {
  const g = globalThis as unknown as { setTimeout?: (f: () => void, ms: number) => unknown };
  if (g.setTimeout !== undefined) g.setTimeout(fn, ms);
  else void Promise.resolve().then(fn);
};

export class SeatFloor {
  readonly game: LocalGame;
  readonly slots: SeatSlot[] = [];
  holder: FloorSeat | null = null;
  /** Steps granted (diagnostics). */
  grants = 0;
  #schedule: Schedule;
  #pending = false;
  #quiet = new Set<() => void>();

  constructor(game: LocalGame, schedule: Schedule = defaultSchedule) {
    this.game = game;
    this.#schedule = schedule;
    game.on((ev) => this.#onGame(ev));
  }

  add(s: FloorSeat): void {
    this.slots.push({ s, ready: false, deferred: false, tried: false });
  }

  remove(s: FloorSeat): void {
    const i = this.slots.findIndex((x) => x.s === s);
    if (i >= 0) this.slots.splice(i, 1);
    if (this.holder === s) this.holder = null;
    this.kick();
  }

  #slot(s: FloorSeat): SeatSlot | undefined {
    return this.slots.find((x) => x.s === s);
  }

  #onGame(_ev: GameEvent): void {
    // a new game state: every seat must catch up and look at it again
    for (const x of this.slots) {
      x.ready = false;
      x.tried = false;
    }
  }

  /** The worker replayed up to `seq`. */
  synced(s: FloorSeat, seq: number, deferred: boolean): void {
    const x = this.#slot(s);
    if (x === undefined) return;
    if (seq === this.game.seq) {
      x.ready = true;
      x.deferred = deferred;
    }
    this.kick();
  }

  /** The granted step ended. */
  stepped(s: FloorSeat, seq: number, end: StepEnd, deferred: boolean, paceMs: number): void {
    const x = this.#slot(s);
    if (this.holder === s) this.holder = null;
    if (x === undefined) return this.kick();
    if (seq === this.game.seq) {
      x.ready = true;
      x.deferred = deferred;
    } else x.ready = false;
    // acted: the game moved on (every seat looks again) or the driver retries (Godot evaluates next frame)
    if (end === 'acted' || end === 'stale') x.tried = false;
    if (end === 'acted' && paceMs > 0) {
      this.#pending = true;
      this.#schedule(() => {
        this.#pending = false;
        this.kick();
      }, paceMs);
      return;
    }
    this.kick();
  }

  /** A seat was unblocked (resumed): give it a step again. */
  retry(s: FloorSeat): void {
    const x = this.#slot(s);
    if (x !== undefined) x.tried = false;
    this.kick();
  }

  #candidates(): SeatSlot[] {
    return this.slots.filter((x) => !x.tried && !x.s.blocked());
  }

  /** No seat may want to act on the game as it is now: the human may act. */
  get quiescent(): boolean {
    return this.holder === null && !this.#pending && this.#candidates().length === 0;
  }

  /**
   * The game waits on the HUMAN: quiescent with every AI seat live. A paused or
   * errored AI seat also leaves the floor quiescent, but then the offered
   * actions may be that seat's own (its turn): the UI must not offer them.
   */
  get awaitingHuman(): boolean {
    return this.game.started && this.game.state.meta?.game_ended !== true && this.quiescent && this.slots.every((x) => !x.s.blocked());
  }

  /** Called whenever the floor becomes quiescent. Returns the unsubscribe. */
  onQuiescent(fn: () => void): () => void {
    this.#quiet.add(fn);
    return () => void this.#quiet.delete(fn);
  }

  kick(): void {
    if (this.holder !== null || this.#pending || !this.game.started) return;
    const c = this.#candidates();
    if (c.length === 0) {
      for (const fn of [...this.#quiet]) fn();
      return;
    }
    if (c.some((x) => !x.ready)) return; // wait until every seat has replayed the last action
    const pick = c.find((x) => x.deferred) ?? c[0];
    pick.tried = true;
    this.holder = pick.s;
    this.grants += 1;
    pick.s.grant(this.game.seq);
  }
}
