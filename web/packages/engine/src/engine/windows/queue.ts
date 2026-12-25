// The stratagem-window queue (BasePhase.gd:456-1057): a phase OPENS a window
// at a hook point; the window computes offers for one decider and
//   * resolves synchronously when there are no offers, the window is
//     suppressed, or the decider is an AI seat (ctx.windowDecider) -> false;
//   * otherwise PAUSES the phase (phase_state.base._window_pending): every
//     action except USE_WINDOW_STRATAGEM / DECLINE_WINDOW_STRATAGEM is refused,
//     and when the queue drains the phase's resume method continues -> true.
//
// Resume methods are looked up by their Godot name in the phase's
// WindowPhaseSpec.resume (Godot used `call(method)`). Engine events replace
// the signals: stratagem_window_opened -> a `decision_required` event (kind
// stratagem_window); stratagem_window_closed -> `stratagem_window_closed`;
// PhaseManager.ai_window_decision -> `ai_window_decision`.

import type { Change } from '../../core/diff.ts';
import type { Action, ProcessResult, Validation } from '../../core/registry.ts';
import { unported } from '../../phases/unported.ts';
import { str as gdStr } from '../../compat/format.ts';
import { getAllWindowOffers } from '../../stratagems/offers.ts';
import { phaseToString } from '../../stratagems/registry.ts';
import { useStratagem } from '../../stratagems/use.ts';
import { windowEventClosed, windowEventsDetect, windowEventsPullDeferred } from './events.ts';
import { executeGenericWindowFollowup } from './followups.ts';
import { base, hasPendingStratagemWindow, setBase } from './state.ts';
import type { Dict, PendingWindow, WindowCtx, WindowEntry } from './state.ts';
import { cloneStructured } from '../../core/structured-clone.ts';

export const WINDOW_ACTION_TYPES: readonly string[] = ['USE_WINDOW_STRATAGEM', 'DECLINE_WINDOW_STRATAGEM'];

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = <T>(v: T): T => cloneStructured(v);

/** BasePhase._window_error: push_error + log (Godot carries on). */
export function windowError(w: WindowCtx, msg: string): void {
  w.ctx.logger.error(`[StratagemWindow] ${msg}`);
}

/** BasePhase.create_result. */
function createResult(success: boolean, changes: Change[] = [], error = ''): ProcessResult {
  return success ? { success: true, changes } : { success: false, error };
}

/** BasePhase.consume_window_diffs: diffs applied by synchronous (AI) uses since the last call. */
export function consumeWindowDiffs(w: WindowCtx): Change[] {
  const d = w.run.syncDiffs;
  w.run.syncDiffs = [];
  return d;
}

/** BasePhase.consume_window_result_extra. */
export function consumeWindowResultExtra(w: WindowCtx): Dict {
  const e = w.run.resultExtra;
  w.run.resultExtra = {};
  return e;
}

/** BasePhase.open_stratagem_window(player, window_id, ctx, resume_method). */
export function openStratagemWindow(w: WindowCtx, player: number, windowId: string, ctx: Dict, resumeMethod: string): boolean {
  return openStratagemWindows(w, [{ player, window_id: windowId, ctx }], resumeMethod, ctx);
}

/** BasePhase.open_stratagem_window_both_players: the active player's window first. */
export function openStratagemWindowBothPlayers(w: WindowCtx, windowId: string, ctx: Dict, resumeMethod: string): boolean {
  const active = Math.trunc(Number(w.state.meta?.active_player));
  const other = active === 1 ? 2 : 1;
  return openStratagemWindows(w, [{ player: active, window_id: windowId, ctx }, { player: other, window_id: windowId, ctx }], resumeMethod, ctx);
}

/** BasePhase.open_stratagem_windows(entries, resume_method, resume_ctx). */
export function openStratagemWindows(w: WindowCtx, entries: WindowEntry[], resumeMethod: string, resumeCtx: Dict = {}): boolean {
  const b = base(w.state);
  if (hasPendingStratagemWindow(w.state) || b._window_followup_pending) {
    if (resumeMethod === '') {
      setBase(w, '_ev_deferred', [...b._ev_deferred, ...entries]); // setBase copies
      return false;
    }
    windowError(w, `open_stratagem_windows(${JSON.stringify(entries.map((e) => e.window_id))}) while window ${gdStr(b._window_pending?.window_id ?? 'followup')} is still pending — not opened`);
    return false;
  }
  // TutorialManager.active / meta.tutorial: scripted lessons open no windows.
  if (w.state.meta?.tutorial) return false;
  if (resumeMethod !== '' && w.run.evDepth > 0) windowEventsDetect(w);
  setBase(w, '_window_queue', [...(base(w.state)._window_queue as WindowEntry[]), ...entries]); // setBase copies
  setBase(w, '_window_resume_method', resumeMethod);
  setBase(w, '_window_resume_ctx', resumeCtx); // setBase copies
  return processWindowQueue(w);
}

/**
 * BasePhase._window_offers_for: the stratagems and datasheet abilities
 * (StratagemManager.get_all_window_offers) followed by the Custodes ka'tah
 * cards (CustodesKatah.window_offers; none for a codex-free army). The
 * `window_offers` hook name is shared with the detachment / ability sites:
 * this site consults CustodesKatah only.
 */
export function windowOffersFor(w: WindowCtx, player: number, windowId: string, ctx: Dict, katahOnly = false): Dict[] {
  const offers = katahOnly ? [] : getAllWindowOffers(w.ctx, w.state, player, windowId, ctx);
  offers.push(...katahWindowOffers(w, player, windowId, ctx));
  return offers;
}

const KATAH_SCRIPTS = ['CustodesKatah'] as const;

function katahWindowOffers(w: WindowCtx, player: number, windowId: string, ctx: Dict): Dict[] {
  return w.ctx.codex.concatOf('window_offers', KATAH_SCRIPTS, { ctx: w.ctx, state: w.state }, player, windowId, ctx) as Dict[];
}

/**
 * BasePhase._queue_katah_reopen: re-open `windowId` for `player` next (front
 * of the queue) after a ka'tah use with everything still offered; after a
 * stratagem use (katahOnly) only when a ka'tah card is still usable there.
 */
function queueKatahReopen(w: WindowCtx, player: number, windowId: string, ctx: Dict, katahOnly: boolean): void {
  if (!w.ctx.codex.sources('window_offers').some((src) => KATAH_SCRIPTS.includes(src.split('.')[0] as 'CustodesKatah'))) return;
  const rctx = clone(ctx);
  if (katahOnly && katahWindowOffers(w, player, windowId, rctx).length === 0) return;
  setBase(w, '_window_queue', [{ player, window_id: windowId, ctx: rctx, katah_only: katahOnly }, ...(base(w.state)._window_queue as WindowEntry[])]);
}

const isKatahOfferId = (w: WindowCtx, sid: string): boolean => w.ctx.codex.any('is_katah_offer_id', { ctx: w.ctx, state: w.state }, sid);

/**
 * The AI seat's decision (BasePhase._ai_decide_window): ctx.windowDecider,
 * announced as an `ai_window_decision` event. No decider: UnportedRuleError
 * (AIDecisionMaker.decide_window_stratagem is Phase 4).
 */
export function aiDecideWindow(w: WindowCtx, player: number, windowId: string, offers: Dict[], ctx: Dict): Dict {
  const decider = w.ctx.windowDecider;
  if (decider === null) unported('4 AI', 'AIDecisionMaker.decide_window_stratagem (set ctx.windowDecider)', `${windowId} for P${player}`);
  const decision = decider.decide({ player, window_id: windowId, phase_type: w.phase.phaseType, ctx: clone(ctx) }, offers, w.state) as Dict;
  w.tx.emit({ type: 'ai_window_decision', player, windowId, phaseType: w.phase.phaseType, offers: clone(offers), ctx: clone(ctx), decision: clone(decision) });
  return decision;
}

function closed(w: WindowCtx, player: number, windowId: string, used: boolean): void {
  w.tx.emit({ type: 'stratagem_window_closed', player, windowId, used });
}

/** BasePhase._process_window_queue: open queued windows until one waits for a human (true) or the queue is empty (false). */
export function processWindowQueue(w: WindowCtx): boolean {
  windowEventsPullDeferred(w);
  while ((base(w.state)._window_queue as WindowEntry[]).length > 0) {
    const q = base(w.state)._window_queue as WindowEntry[];
    const entry = q[0];
    setBase(w, '_window_queue', q.slice(1));
    const player = Math.trunc(Number(entry.player ?? 0));
    const windowId = gdStr(entry.window_id ?? '');
    const ctx: Dict = clone(isDict(entry.ctx) ? entry.ctx : {});
    ctx.window_id = windowId;
    if (!Object.prototype.hasOwnProperty.call(ctx, 'phase')) ctx.phase = phaseToString(Number(w.state.meta?.phase));
    if (Object.prototype.hasOwnProperty.call(base(w.state)._window_suppressed, `${player}:${windowId}`)) {
      windowEventClosed(w, windowId, ctx, false);
      continue;
    }
    const katahOnly = !!entry.katah_only;
    let offers = windowOffersFor(w, player, windowId, ctx, katahOnly);
    if (offers.length === 0) {
      windowEventClosed(w, windowId, ctx, false);
      continue;
    }
    if (w.ctx.seats.isAi(player)) {
      let decision = aiDecideWindow(w, player, windowId, offers, ctx);
      let guard = 0;
      while (decision.use && isKatahOfferId(w, gdStr(decision.stratagem_id ?? '')) && guard < 24) {
        guard += 1;
        const k = applyWindowUse(w, player, windowId, gdStr(decision.stratagem_id ?? ''), gdStr(decision.target_unit_id ?? ''), decision.context ?? {}, ctx, offers);
        if (!k.success) {
          windowError(w, `AI P${player} ka'tah decision for ${windowId} failed: ${gdStr(k.error ?? '?')} — treated as decline`);
          decision = { use: false };
          break;
        }
        w.run.syncDiffs.push(...(k.diffs as Change[]));
        offers = windowOffersFor(w, player, windowId, ctx, katahOnly);
        decision = offers.length === 0 ? { use: false } : aiDecideWindow(w, player, windowId, offers, ctx);
      }
      if (offers.length === 0) {
        closed(w, player, windowId, true);
        windowEventClosed(w, windowId, ctx, true);
        continue;
      }
      if (decision.use) {
        const mark = w.run.syncDiffs.length;
        const res = applyWindowUse(w, player, windowId, gdStr(decision.stratagem_id ?? ''), gdStr(decision.target_unit_id ?? ''), decision.context ?? {}, ctx, offers);
        if (res.success) {
          const followupDiffs = w.run.syncDiffs.slice(mark);
          w.run.syncDiffs = [...w.run.syncDiffs.slice(0, mark), ...(res.diffs as Change[]), ...followupDiffs];
          // BasePhase: the AI decided inside the phase (no AI-submitted action), so AIPlayer is told
          // (record_window_stratagem_use: its action log counts USE_WINDOW_STRATAGEM).
          const dctx = decision.context;
          w.tx.emit({
            type: 'ai_window_stratagem_used', player, windowId, stratagemId: gdStr(decision.stratagem_id ?? ''),
            stratagemName: gdStr(res.stratagem_name ?? decision.stratagem_id ?? ''), targetUnitId: gdStr(decision.target_unit_id ?? ''),
            secondaryId: isDict(dctx) ? gdStr(dctx.secondary_id ?? '') : '', cpCost: Math.trunc(Number(res.cp_cost ?? 0)), phaseType: w.phase.phaseType,
          });
          closed(w, player, windowId, true);
          windowEventClosed(w, windowId, ctx, true);
          queueKatahReopen(w, player, windowId, ctx, true);
          if (res.paused) return true;
          if (res.reopen_window) setBase(w, '_window_queue', [entry, ...(base(w.state)._window_queue as WindowEntry[])]); // setBase copies
          windowEventsDetect(w);
          windowEventsPullDeferred(w);
          continue;
        }
        windowError(w, `AI P${player} decision for ${windowId} failed: ${gdStr(res.error ?? '?')} — treated as decline`);
      }
      closed(w, player, windowId, false);
      windowEventClosed(w, windowId, ctx, false);
      windowEventsDetect(w);
      windowEventsPullDeferred(w);
      continue;
    }
    const pend: PendingWindow = { player, window_id: windowId, offers, ctx };
    setBase(w, '_window_pending', pend as never);
    w.tx.emit({ type: 'decision_required', kind: 'stratagem_window', player, data: { window_id: windowId, offers: clone(offers), ctx: clone(ctx) } });
    return true;
  }
  return false;
}

/** BasePhase._window_variant_label: the offered label of a variant ("" when none). */
export function windowVariantLabel(offers: Dict[], sid: string, tid: string, variantId: string): string {
  if (variantId === '') return '';
  for (const o of offers) {
    if (gdStr(o.stratagem_id ?? '') !== sid) continue;
    for (const t of (o.targets ?? []) as Dict[]) {
      if (gdStr(t.unit_id ?? '') !== tid) continue;
      for (const v of (t.variants ?? []) as Dict[]) if (gdStr(v.id ?? '') === variantId) return gdStr(v.label ?? variantId);
    }
  }
  return variantId;
}

export interface WindowUseResult {
  success: boolean;
  error?: string;
  diffs: Change[];
  paused?: boolean;
  followup?: Dict;
  stratagem_name?: string;
  cp_cost?: number;
  reopen_window?: boolean;
}

/** BasePhase._apply_window_use: use the stratagem (or ka'tah card) and run its follow-up. */
export function applyWindowUse(w: WindowCtx, player: number, windowId: string, sid: string, tid: string, actionCtx: unknown, windowCtxIn: Dict, offers: Dict[] = []): WindowUseResult {
  const useCtx: Dict = clone(windowCtxIn);
  if (isDict(actionCtx)) Object.assign(useCtx, clone(actionCtx));
  useCtx.window_id = windowId;
  const label = windowVariantLabel(offers, sid, tid, gdStr(useCtx.variant_id ?? ''));
  if (label !== '') useCtx.variant_label = label;
  if (isKatahOfferId(w, sid)) {
    const k = w.ctx.codex.first('use_katah', { ctx: w.ctx, state: w.state }, player, sid, tid, useCtx) as Dict | undefined;
    if (!isDict(k) || !k.success) return { success: false, error: gdStr(isDict(k) ? (k.error ?? "ka'tah use failed") : "ka'tah use failed"), diffs: [] };
    const name = gdStr(k.stratagem_name ?? sid);
    // CustodesKatah.use_katah applies its diffs itself (Common.apply_diffs) and returns them.
    w.tx.apply('mid_action', (k.diffs ?? []) as Change[]);
    setBase(w, '_window_last_result', { used: true, player, window_id: windowId, katah: true, stratagem_id: sid, target_unit_id: tid, stratagem_name: name, diffs: k.diffs ?? [] });
    return { success: true, diffs: (k.diffs ?? []) as Change[], paused: false, followup: {}, stratagem_name: name };
  }
  const res = useStratagem(w.ctx, w.state, w.tx, player, sid, tid, useCtx);
  if (!res.success) return { success: false, error: gdStr(res.error ?? 'stratagem use failed'), diffs: [] };
  const last: Dict = { used: true, player, window_id: windowId, stratagem_id: sid, target_unit_id: tid, stratagem_name: gdStr(res.stratagem_name ?? sid), diffs: res.diffs };
  setBase(w, '_window_last_result', last);
  let paused = false;
  const followup: Dict = isDict(res.followup) ? res.followup : {};
  let useDiffs: Change[] = res.diffs;
  if (Object.keys(followup).length > 0) {
    const generic = executeGenericWindowFollowup(w, player, windowId, followup, useCtx);
    if (generic.handled) {
      useDiffs = [...useDiffs, ...generic.diffs];
      setBase(w, '_window_last_result', { ...last, diffs: useDiffs });
    } else {
      paused = executeWindowFollowup(w, player, windowId, followup, useCtx);
      setBase(w, '_window_followup_pending', paused);
    }
  }
  return { success: true, diffs: useDiffs, paused, followup, stratagem_name: gdStr(res.stratagem_name ?? sid), cp_cost: Number(res.cp_cost ?? 0), reopen_window: !!res.reopen_window };
}

/**
 * The phase's follow-up executor (BasePhase._execute_window_followup). The
 * default refuses loudly and skips the effect, as Godot. A follow-up type the
 * engine names but whose phase code is not ported routes to a named
 * continuation that throws UnportedRuleError (followups.ts).
 */
export function executeWindowFollowup(w: WindowCtx, player: number, windowId: string, followup: Dict, useCtx: Dict): boolean {
  if (w.phase.executeFollowup) return w.phase.executeFollowup(w, player, windowId, followup, useCtx);
  windowError(w, `unsupported followup '${gdStr(followup.type ?? '?')}' from window ${windowId} (P${player}) in phase ${w.phase.phaseType} — no executor; effect skipped`);
  return false;
}

/** BasePhase._validate_window_action. */
export function validateWindowAction(state: Dict, action: Action): Validation {
  if (!hasPendingStratagemWindow(state)) return { valid: false, errors: ['No stratagem window is waiting for a decision'] };
  const pend = base(state)._window_pending as PendingWindow;
  const decider = Math.trunc(Number(pend.player ?? 0));
  if (Object.prototype.hasOwnProperty.call(action, 'player') && Math.trunc(Number(action.player ?? 0)) !== decider) {
    return { valid: false, errors: [`Player ${decider} decides this stratagem window, not Player ${Math.trunc(Number(action.player ?? 0))}`] };
  }
  const windowId = gdStr(action.window_id ?? pend.window_id ?? '');
  if (windowId !== gdStr(pend.window_id ?? '')) return { valid: false, errors: [`Window ${windowId} is not open (pending: ${gdStr(pend.window_id ?? '')})`] };
  if (gdStr(action.type) === 'DECLINE_WINDOW_STRATAGEM') return { valid: true, errors: [] };
  const sid = gdStr(action.stratagem_id ?? '');
  const tid = gdStr(action.target_unit_id ?? '');
  // Godot: action.get("context", {}) — a missing context is an empty dict (the secondary checks apply).
  const actx = Object.prototype.hasOwnProperty.call(action, 'context') ? action.context : {};
  const variant = isDict(actx) ? gdStr(actx.variant_id ?? '') : '';
  for (const offer of (pend.offers ?? []) as Dict[]) {
    if (gdStr(offer.stratagem_id ?? '') !== sid) continue;
    for (const t of (offer.targets ?? []) as Dict[]) {
      if (gdStr(t.unit_id ?? '') !== tid) continue;
      if (variant !== '') {
        if (!((t.variants ?? []) as Dict[]).some((v) => gdStr(v.id ?? '') === variant)) return { valid: false, errors: [`Variant ${variant} is not offered for ${sid}`] };
      } else if (t.require_variant && ((t.variants ?? []) as Dict[]).length > 0) {
        return { valid: false, errors: [`${gdStr(offer.name ?? sid)} needs one of its options to be chosen`] };
      }
      if (Object.prototype.hasOwnProperty.call(t, 'secondary') && isDict(actx) && gdStr(actx.secondary_id ?? '') === '') {
        return { valid: false, errors: [`${gdStr(offer.name ?? sid)} needs a ${gdStr(t.secondary?.kind ?? 'secondary')} choice`] };
      }
      if (Object.prototype.hasOwnProperty.call(t, 'secondary') && isDict(actx) && isDict(t.secondary) && ((t.secondary.options ?? []) as Dict[]).length > 0) {
        const chosen = gdStr(actx.secondary_id ?? '');
        if (!((t.secondary.options ?? []) as Dict[]).some((o) => gdStr(o.id ?? '') === chosen)) return { valid: false, errors: [`${gdStr(offer.name ?? sid)}: ${chosen} is not one of the offered choices`] };
      }
      return { valid: true, errors: [] };
    }
    return { valid: false, errors: [`${gdStr(offer.name ?? sid)} cannot target ${tid} in this window`] };
  }
  return { valid: false, errors: [`${sid} is not offered in window ${windowId}`] };
}

/** BasePhase._process_window_action: answer the pending window (use or decline) and continue. */
export function processWindowAction(w: WindowCtx, action: Action): ProcessResult {
  const pend = base(w.state)._window_pending as PendingWindow;
  const player = Math.trunc(Number(pend.player ?? 0));
  const windowId = gdStr(pend.window_id ?? '');
  const diffs: Change[] = [];
  let used = false;
  let usedName = '';
  let katahUsed = false;
  if (gdStr(action.type) === 'USE_WINDOW_STRATAGEM') {
    const res = applyWindowUse(w, player, windowId, gdStr(action.stratagem_id ?? ''), gdStr(action.target_unit_id ?? ''), action.context ?? {}, pend.ctx ?? {}, pend.offers ?? []);
    if (!res.success) return createResult(false, [], `Stratagem use failed: ${gdStr(res.error ?? '?')}`);
    diffs.push(...res.diffs);
    used = true;
    usedName = gdStr(res.stratagem_name ?? '');
    katahUsed = isKatahOfferId(w, gdStr(action.stratagem_id ?? ''));
    if (res.reopen_window && !base(w.state)._window_followup_pending) {
      setBase(w, '_window_queue', [{ player, window_id: windowId, ctx: clone(pend.ctx ?? {}) }, ...(base(w.state)._window_queue as WindowEntry[])]);
    }
  } else {
    setBase(w, '_window_last_result', { used: false, player, window_id: windowId });
    if (action.dont_offer_again) setBase(w, '_window_suppressed', { ...base(w.state)._window_suppressed, [`${player}:${windowId}`]: true });
  }
  setBase(w, '_window_pending', {});
  closed(w, player, windowId, used);
  windowEventClosed(w, windowId, pend.ctx ?? {}, used);
  if (used) queueKatahReopen(w, player, windowId, pend.ctx ?? {}, !katahUsed);
  let result: ProcessResult;
  if (base(w.state)._window_followup_pending) result = createResult(true, diffs);
  else result = continueWindowQueueOrResume(w, diffs);
  result.stratagem_window_closed = { player, window_id: windowId, used };
  for (const [k, v] of Object.entries(consumeWindowResultExtra(w))) if (!Object.prototype.hasOwnProperty.call(result, k)) result[k] = v;
  if (used) result.stratagem_used = { stratagem_id: gdStr(action.stratagem_id ?? ''), stratagem_name: usedName, target_unit_id: gdStr(action.target_unit_id ?? ''), player };
  return result;
}

/** BasePhase._continue_window_queue_or_resume: next queued window, else the phase's resume method. */
export function continueWindowQueueOrResume(w: WindowCtx, diffs: Change[]): ProcessResult {
  windowEventsDetect(w);
  if (processWindowQueue(w)) return createResult(true, [...diffs, ...consumeWindowDiffs(w)]);
  const all = [...diffs, ...consumeWindowDiffs(w)];
  const b = base(w.state);
  const method = b._window_resume_method;
  const rctx = clone(b._window_resume_ctx);
  setBase(w, '_window_resume_method', '');
  setBase(w, '_window_resume_ctx', {});
  if (method === '') return createResult(true, all);
  const fn = w.phase.resume?.[method];
  if (fn === undefined) {
    windowError(w, `resume method ${method}() missing on phase ${w.phase.phaseType}`);
    return createResult(true, all);
  }
  const cont = fn(w, rctx, clone(base(w.state)._window_last_result));
  if (!isDict(cont)) return createResult(true, all);
  if (!cont.success) {
    windowError(w, `resume ${method}() failed: ${gdStr(cont.error ?? '?')}`);
    const failed = createResult(true, all);
    failed.resume_error = cont.error ?? '';
    return failed;
  }
  const combined = createResult(true, [...all, ...((cont.changes ?? []) as Change[])]);
  for (const k of Object.keys(cont)) if (k !== 'success' && k !== 'changes' && k !== 'phase' && k !== 'timestamp') combined[k] = cont[k];
  return combined;
}

/** BasePhase._finish_window_followup: the follow-up is done; continue the queue / resume. */
export function finishWindowFollowup(w: WindowCtx, diffs: Change[] = []): ProcessResult {
  setBase(w, '_window_followup_pending', false);
  return continueWindowQueueOrResume(w, diffs);
}
