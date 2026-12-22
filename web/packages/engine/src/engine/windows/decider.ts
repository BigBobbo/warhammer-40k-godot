// Scripted WindowDecider for replay (plan §10 decision 2c): answers AI
// stratagem windows with the decisions a v2 replay bundle recorded
// (bundle.ai_window_decisions, in `seq` order). Each request must be the
// window the bundle recorded next (same player and window id) — anything else
// is a divergence in WHICH windows opened, reported as an error. The offers
// the engine computed are compared with the recorded ones and every
// difference is kept in `offerMismatches`, so a replay reports it instead of
// silently answering a different question.

import type { WindowDecider, WindowDecision, WindowRequest } from '../context.ts';
import type { State } from '../../core/registry.ts';

export interface RecordedWindowDecision {
  seq: number;
  player: number;
  window_id: string;
  phase_type?: number;
  offers?: unknown[];
  ctx?: { [key: string]: unknown };
  decision: WindowDecision;
  [key: string]: unknown;
}

export class WindowDecisionDivergence extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'WindowDecisionDivergence';
  }
}

/** Canonical JSON (sorted keys) for comparing offers. */
function canon(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
}

export class ScriptedWindowDecider implements WindowDecider {
  readonly decisions: readonly RecordedWindowDecision[];
  next = 0;
  readonly offerMismatches: Array<{ seq: number; window_id: string; expected: unknown[]; got: unknown[] }> = [];
  /** Keys removed from each offer before comparing (e.g. "src" tags, codex-only fields). */
  readonly ignoreOfferKeys: readonly string[];

  constructor(decisions: readonly RecordedWindowDecision[], opts: { ignoreOfferKeys?: string[] } = {}) {
    this.decisions = [...decisions].sort((a, b) => a.seq - b.seq);
    this.ignoreOfferKeys = opts.ignoreOfferKeys ?? [];
  }

  /** Every recorded decision was consumed. */
  get done(): boolean {
    return this.next >= this.decisions.length;
  }

  decide(window: WindowRequest, offers: ReadonlyArray<{ [key: string]: unknown }>, _state: State): WindowDecision {
    const rec = this.decisions[this.next];
    if (rec === undefined) throw new WindowDecisionDivergence(`no recorded window decision left for ${window.window_id} (P${window.player})`);
    if (rec.window_id !== window.window_id || Number(rec.player) !== window.player) {
      throw new WindowDecisionDivergence(`window #${rec.seq}: recorded ${rec.window_id} for P${rec.player}, engine opened ${window.window_id} for P${window.player}`);
    }
    this.next += 1;
    if (rec.offers !== undefined) {
      const strip = (o: ReadonlyArray<{ [key: string]: unknown }>): unknown[] => o.map((x) => Object.fromEntries(Object.entries(x).filter(([k]) => !this.ignoreOfferKeys.includes(k))));
      const exp = strip(rec.offers as Array<{ [key: string]: unknown }>);
      const got = strip(offers);
      if (canon(exp) !== canon(got)) this.offerMismatches.push({ seq: rec.seq, window_id: rec.window_id, expected: exp, got });
    }
    return structuredClone(rec.decision);
  }
}
