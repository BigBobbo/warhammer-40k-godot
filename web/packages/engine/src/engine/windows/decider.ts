// Scripted WindowDecider for replay (plan §10 decision 2c): answers AI
// stratagem windows with the decisions a v2 replay bundle recorded
// (bundle.ai_window_decisions, in `seq` order). Each request must be the
// window the bundle recorded next (same player and window id) — anything else
// is a divergence in WHICH windows opened, reported as an error. The offers
// the engine computed are compared with the recorded ones: every difference is
// kept in `offerMismatches` and, in strict mode (the default), thrown as a
// WindowDecisionDivergence with both lists. Whatever the mode, a recorded
// decision that uses a stratagem the engine did not offer (or a target the
// engine's offer does not list) always throws: answering it would silently
// replay a different game (e.g. Godot used a codex stratagem the engine never
// offered).

import type { WindowDecider, WindowDecision, WindowRequest } from '../context.ts';
import type { State } from '../../core/registry.ts';
import { cloneStructured } from '../../core/structured-clone.ts';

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

type Offer = { [key: string]: unknown };

/** `id [targets]` per offer, for divergence messages. */
function offerList(offers: ReadonlyArray<Offer>): string {
  if (offers.length === 0) return '(none)';
  return offers.map((o) => {
    const t = Array.isArray(o.targets) ? (o.targets as Offer[]).map((x) => String(x?.unit_id ?? x)) : [];
    return `${String(o.stratagem_id ?? o.name ?? '?')}[${t.join(',')}]`;
  }).join('; ');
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
  /** Throw on an offer-set difference (default); false only records it in offerMismatches. */
  readonly strict: boolean;

  constructor(decisions: readonly RecordedWindowDecision[], opts: { ignoreOfferKeys?: string[]; strict?: boolean } = {}) {
    this.decisions = [...decisions].sort((a, b) => a.seq - b.seq);
    this.ignoreOfferKeys = opts.ignoreOfferKeys ?? [];
    this.strict = opts.strict ?? true;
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
    const where = `window #${rec.seq} ${rec.window_id} (P${rec.player})`;
    const recorded = (rec.offers ?? []) as Offer[];
    const dec = rec.decision;
    if (dec.use === true && dec.stratagem_id !== undefined) {
      const sid = String(dec.stratagem_id);
      const offer = offers.find((o) => String(o.stratagem_id) === sid);
      if (offer === undefined) {
        throw new WindowDecisionDivergence(`${where}: Godot used ${sid} -> ${String(dec.target_unit_id ?? '')}, which the engine did not offer. engine offers: ${offerList(offers)} | recorded offers: ${rec.offers === undefined ? '(not recorded)' : offerList(recorded)}`);
      }
      if (dec.target_unit_id !== undefined && Array.isArray(offer.targets)) {
        const ids = (offer.targets as Offer[]).map((t) => String(t?.unit_id ?? t));
        if (!ids.includes(String(dec.target_unit_id))) {
          throw new WindowDecisionDivergence(`${where}: Godot used ${sid} on ${String(dec.target_unit_id)}, not a target of the engine's offer. engine offers: ${offerList(offers)} | recorded offers: ${rec.offers === undefined ? '(not recorded)' : offerList(recorded)}`);
        }
      }
    }
    if (rec.offers !== undefined) {
      const strip = (o: ReadonlyArray<Offer>): unknown[] => o.map((x) => Object.fromEntries(Object.entries(x).filter(([k]) => !this.ignoreOfferKeys.includes(k))));
      const exp = strip(recorded);
      const got = strip(offers);
      if (canon(exp) !== canon(got)) {
        this.offerMismatches.push({ seq: rec.seq, window_id: rec.window_id, expected: exp, got });
        if (this.strict) throw new WindowDecisionDivergence(`${where}: the engine's offers differ from the recorded ones. engine offers: ${offerList(offers)} | recorded offers: ${offerList(recorded)}`);
      }
    }
    return cloneStructured(rec.decision);
  }
}
