// Plays one seat: asks the brain for a step, sends its actions one by one, and thinks again as soon as
// the game does something the step did not expect (a question, a refusal, the other player's turn).
import type { Decision } from '@w40k/net';
import type { State } from '@w40k/engine/core';
import type { Brain, Step } from './brain.ts';
import type { Dict } from './position.ts';

/** The table as a seat sees it: the room itself in tests, the network client in the web game. */
export interface Host {
  state(): State;
  /** Whose go it is (0: nobody). */
  waitingOn(): number;
  /** Open questions for this seat. */
  questions(): readonly Decision[];
  send(action: Dict): { ok: boolean; reason?: string };
}

export interface SeatStats { steps: number; actions: number; fallbacks: number; refused: string[] }

export class NewAiSeat {
  readonly stats: SeatStats = { steps: 0, actions: 0, fallbacks: 0, refused: [] };
  private plan: Dict[] = [];
  private readonly brain: Brain;
  private readonly onStep?: (step: Step) => void;

  constructor(brain: Brain, onStep?: (step: Step) => void) { this.brain = brain; this.onStep = onStep; }

  /** Sends at most one action. False: nothing to do now. */
  act(host: Host): boolean {
    const mine = host.questions().find((q) => q.player === this.brain.seat) ?? null;
    if (!mine && host.waitingOn() !== this.brain.seat) { this.plan = []; return false; }
    if (mine || this.plan.length === 0) {
      const step = this.brain.next(host.state(), mine);
      if (!step) return false;
      this.stats.steps++;
      if (step.fallback) this.stats.fallbacks++;
      this.onStep?.(step);
      this.plan = [...step.actions];
    }
    const action = this.plan.shift()!;
    this.stats.actions++;
    const r = host.send(action);
    if (!r.ok) { this.stats.refused.push(`${String(action.type)}: ${r.reason ?? ''}`); this.plan = []; }
    return true;
  }
}
