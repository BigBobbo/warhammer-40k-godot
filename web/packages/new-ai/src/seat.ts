// Plays one seat: asks the brain for a step, sends its actions one by one, and thinks again as soon as
// the game does something the step did not expect (a question, a refusal, the other player's turn).
import type { Decision } from '@w40k/net';
import type { State } from '@w40k/engine/core';
import type { Brain, Step } from './brain.ts';
import { living } from './position.ts';
import type { Dict } from './position.ts';

/** The table as a seat sees it: the room itself in tests, the network client in the web game (null: the reply comes later, tell it to heard()). */
export interface Host {
  state(): State;
  /** Whose go it is (0: nobody). */
  waitingOn(): number;
  /** Open questions for this seat. */
  questions(): readonly Decision[];
  send(action: Dict): Reply | null;
  /** Answers an open question (the action may belong to the other player's turn). */
  answer(question: Decision, action: Dict): Reply | null;
}

export interface Reply { ok: boolean; reason?: string }

export interface SeatStats { steps: number; actions: number; fallbacks: number; refused: string[]; /** The last action sent, as JSON. */ last: string }

export class NewAiSeat {
  readonly stats: SeatStats = { steps: 0, actions: 0, fallbacks: 0, refused: [], last: '' };
  private plan: Dict[] = [];
  /** Who was alive when the plan was made. */
  private alive = '';
  /** What the game has refused since the last action it took. */
  private readonly avoid = new Set<string>();
  private readonly brain: Brain;
  private readonly onStep?: (step: Step) => void;

  constructor(brain: Brain, onStep?: (step: Step) => void) { this.brain = brain; this.onStep = onStep; }

  /** Sends at most one action. False: nothing to do now. */
  act(host: Host): boolean {
    if (host.state().meta.game_ended) return false;
    const asked = host.questions().filter((q) => q.player === this.brain.seat);
    // while the other player has a stratagem to answer the game takes nothing else, not even an answer to its own question
    const window = (host.state() as Dict).phase_state?.base?._window_pending;
    if (window?.player !== undefined && Number(window.player) !== this.brain.seat) { this.plan = []; return false; }
    // a stratagem window can open in the middle of another question (a unit lost to the first of two sets of saves): the game waits on it first
    const mine = asked.find((q) => q.kind === 'stratagem_window') ?? asked[0] ?? null;
    if (!mine && host.waitingOn() !== this.brain.seat) { this.plan = []; return false; }
    if (this.plan.length > 0 && living(host.state()) !== this.alive) this.plan = []; // the dice took models away: think again
    if (mine || this.plan.length === 0) {
      const step = this.brain.next(host.state(), mine, this.avoid);
      if (!step) return false;
      this.stats.steps++;
      if (step.fallback) this.stats.fallbacks++;
      this.onStep?.(step);
      this.plan = [...step.actions];
      if (this.plan.length > 1) this.alive = living(host.state());
    }
    const action = this.plan.shift()!;
    this.stats.actions++;
    this.stats.last = JSON.stringify(action);
    const r = mine && mine.responses.length > 0 ? host.answer(mine, action) : host.send(action);
    if (r) this.heard(r);
    return true;
  }

  /** The game's reply to the last action sent. */
  heard(r: Reply): void {
    if (r.ok) { this.avoid.clear(); return; }
    this.avoid.add(this.stats.last);
    this.stats.refused.push(`${String((JSON.parse(this.stats.last) as Dict).type)}: ${r.reason ?? ''}`);
    this.plan = [];
  }
}
