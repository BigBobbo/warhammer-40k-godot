// A seat played by the new AI (@w40k/new-ai) in an in-page game. It is a player like any other: its NetClient sends an
// action, the room accepts or refuses it, and only then does the brain think again. The controls and the status are the
// current AI's (ai-seat.ts AiSeat), so the top bar's Pause / Step / speed work the same for both.
import { bestParts, createBrain, NewAiSeat } from '@w40k/new-ai';
import type { Host, Step } from '@w40k/new-ai';
import type { State } from '@w40k/engine/core';
import type { EngineData, EngineSettings } from '@w40k/engine/engine';
import type { NetClient, ServerMessage } from '@w40k/net';
import type { ThinkingLogBlock } from '@w40k/ai/driver/thinking-log';
import type { AiSeatStatus } from './ai-seat.ts';

export interface NewAiSeatOptions {
  seat: 1 | 2;
  client: NetClient;
  data: EngineData;
  /** Seeds the AI's own choices, not the dice. */
  seed: number;
  /** The room's state is already a game in progress. */
  started?: boolean;
  settings?: Partial<EngineSettings>;
  /** Plays its turn out in its head before it moves or charges. */
  thinkAhead?: boolean;
  /** Seats the current AI plays. */
  currentAiSeats?: readonly number[];
  onStatus?: (s: AiSeatStatus) => void;
  onThinking?: (player: number, blocks: ThinkingLogBlock[]) => void;
  log?: (line: string) => void;
  now?: () => number;
  /** Resolves when every message the room has sent so far has reached the client (default: the next tick). */
  settled?: () => Promise<void>;
}

/** No reply for this long: ask the room for its state and think again. */
const REPLY_MS = 10_000;

export class NewAiPlayer {
  readonly o: NewAiSeatOptions;
  readonly seat: NewAiSeat;
  stopped = false;
  paused = false;
  stepByStep = false;
  delayMs = 0;
  resyncs = 0;
  private budget = 0;
  private stepWait = false;
  private wake: (() => void)[] = [];
  /** The action the room has not replied to yet. */
  private waiting: { ref: string; since: number } | null = null;
  private sent = 0;
  private streak = 0;
  private now_: AiSeatStatus = { status: 'waiting', since: null, lastThinkMs: 0, lastActions: 0, steps: 0, resyncs: 0, plan: '', stepWaiting: false };

  constructor(o: NewAiSeatOptions) {
    this.o = o;
    this.seat = new NewAiSeat(createBrain({ data: o.data, seat: o.seat, seed: o.seed, settings: o.settings, gameAi: (p) => (o.currentAiSeats ?? []).includes(p), ...bestParts(o.thinkAhead ? { data: o.data, seed: o.seed } : undefined) }), (s) => this.say(s));
  }

  get status(): AiSeatStatus { return { ...this.now_ }; }

  /** Feed from NetClient.onMessage (after the client has handled it). */
  onMessage(m: ServerMessage): void {
    const w = this.waiting;
    if (w && m.t === 'result' && m.ref === w.ref) { this.waiting = null; this.seat.heard({ ok: true }); }
    else if (w && m.t === 'rejected' && m.ref === w.ref) {
      this.waiting = null;
      this.o.log?.(`new AI: refused: ${m.actionType}: ${m.reason}`);
      this.seat.heard({ ok: false, reason: m.reason });
    } else if (w && m.t === 'snapshot') this.waiting = null; // the state after it is the room's
    this.ring();
  }

  pause(): void { this.paused = true; this.rest('paused'); this.ring(); }
  resume(): void { this.paused = false; this.budget = 0; this.stepWait = false; this.set({ status: 'waiting' }); this.ring(); }
  /** One action, then paused again. */
  step(): void { if (this.paused) { this.budget = 1; this.ring(); } }
  setStepByStep(on: boolean): void { this.stepByStep = on; if (!on) this.continueStep(); }
  continueStep(): void { if (this.stepWait) { this.stepWait = false; this.set({ status: 'waiting' }); } this.ring(); }
  setDelay(ms: number): void { this.delayMs = Math.max(0, Math.trunc(ms)); this.ring(); }
  stop(): void { this.stopped = true; this.ring(); }

  /** Plays the seat until the game ends. */
  async run(): Promise<void> {
    const c = this.o.client;
    const host = this.host();
    while (!this.stopped && (c.state === null || (!this.o.started && c.seq < 1))) await this.sleep(500);
    while (!this.stopped && !this.over()) {
      // everything the room sent with the last result (the questions it opened) is in before thinking
      await (this.o.settled?.() ?? new Promise((r) => setTimeout(r, 0)));
      if (this.stopped) break;
      if ((this.paused && this.budget <= 0) || this.stepWait) { await this.sleep(500); continue; }
      if (this.waiting) {
        if (this.clock() - this.waiting.since > REPLY_MS) { this.waiting = null; this.resyncs++; c.resync('new AI: no reply'); }
        await this.sleep(500);
        continue;
      }
      if (this.now_.status !== 'thinking') this.set({ status: 'thinking', since: this.clock() });
      let acted = false;
      try { acted = this.seat.act(host); } catch (e) {
        this.o.log?.(`new AI P${this.o.seat} threw ${e instanceof Error ? (e.stack ?? e.message).split('\n').slice(0, 4).join(' | ') : String(e)}`);
        this.resyncs++;
        c.resync('new AI threw');
        await this.sleep(1000);
      }
      if (!acted) { this.rest('waiting'); await this.sleep(500); continue; }
      this.streak++;
      if (this.paused) { if (--this.budget <= 0) this.rest('paused'); }
      else if (this.stepByStep) { this.stepWait = true; this.set({ status: 'paused' }); }
      else if (this.delayMs > 0) await this.pace(this.delayMs);
    }
    if (this.over()) this.rest('game_over');
  }

  private host(): Host {
    const c = this.o.client;
    const go = (send: (ref: string) => void): null => {
      const ref = `new-ai-${this.o.seat}-${++this.sent}`;
      this.waiting = { ref, since: this.clock() };
      send(ref);
      return null;
    };
    return {
      state: () => c.state as State,
      waitingOn: () => c.waitingOn,
      questions: () => [...c.decisions.values()].filter((d) => d.player === this.o.seat),
      send: (a) => go((ref) => c.submit(a, ref)),
      answer: (q, a) => go((ref) => c.decide(q.id, a, ref)),
    };
  }

  /** The step and what the judge thinks of it, for the game log. */
  private say(s: Step): void {
    const label = /^[A-Z_]+$/.test(s.label) ? s.label.toLowerCase().replaceAll('_', ' ') : s.label;
    const line = `${label} (${s.by}, win chance ${Math.round(s.chance * 100)}%)`;
    this.o.log?.(`new AI: ${line}${s.fallback ? ' [no expert had an answer]' : ''}`);
    this.o.onThinking?.(this.o.seat, [{ header: `New AI: ${line}`, lines: [], context: null }]);
  }

  private clock(): number { return this.o.now?.() ?? Date.now(); }
  private over(): boolean { return this.o.client.gameOver !== null || (this.o.client.state as State | null)?.meta?.game_ended === true; }
  private ring(): void { for (const f of this.wake.splice(0)) f(); }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      this.wake.push(() => { clearTimeout(t); resolve(); });
    });
  }

  /** The speed preset's wait after an action: the room's reply does not cut it short, a pause or stop does. */
  private async pace(ms: number): Promise<void> {
    const end = this.clock() + ms;
    while (!this.stopped && !this.paused && this.clock() < end && this.delayMs > 0) await this.sleep(end - this.clock());
  }

  private rest(status: AiSeatStatus['status']): void {
    const { since } = this.now_;
    this.set({ status, since: null, ...(since === null ? {} : { lastThinkMs: this.clock() - since, lastActions: this.streak }) });
    this.streak = 0;
  }

  private set(p: Partial<AiSeatStatus>): void {
    const was = this.now_;
    this.now_ = { ...was, ...p, steps: this.seat.stats.steps, resyncs: this.resyncs, stepWaiting: this.stepWait };
    const n = this.now_;
    if (n.status !== was.status || n.lastActions !== was.lastActions || n.stepWaiting !== was.stepWaiting) this.o.onStatus?.({ ...n });
  }
}
