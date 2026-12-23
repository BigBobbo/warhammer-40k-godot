// Game log + dice log (Godot: the GameEventLog panel and the dice log panel).
// The host keeps the LogEntry list: one per dispatched action, built from the
// dispatch result (logEntryFromDispatch) or from a recording
// (logEntryFromRecorded). The text is the engine's own (ProcessResult.log_text
// -> action._log_text), else the AI's description, else the action summary.
// Dice blocks are the dispatch result's `dice` (ProcessResult.dice), shown as
// recorded: context, rolls, threshold / successes / total.

import type { Action, EngineContext } from '@w40k/engine/core';
import { getStratagem, useLogText } from '@w40k/engine/stratagems';
import { phaseName } from '@w40k/engine/state';
import { esc, isDict, mountPanel, unitLabel } from './model.ts';
import type { Dict, LogEntry, Panel, State, UiEvents, UiModel } from './model.ts';

const titleCase = (s: string): string => s.toLowerCase().replace(/_/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** A short summary of an action when the engine gave no text ("DECLARE_CHARGE Wazdakka → Custodian Guard"). */
export function describeAction(state: State, a: Action): string {
  const t = titleCase(String(a.type ?? ''));
  const actor = String(a.actor_unit_id ?? a.unit_id ?? '');
  const p = isDict(a.payload) ? a.payload : {};
  const target = String(a.target_unit_id ?? a.target_id ?? p.target_unit_id ?? '');
  const targets = (p.target_unit_ids ?? []) as unknown[];
  const who = actor ? ` ${unitLabel(state, actor)}` : '';
  const at = target ? ` → ${unitLabel(state, target)}` : targets.length ? ` → ${targets.map((x) => unitLabel(state, String(x))).join(', ')}` : '';
  return `${t}${who}${at}`;
}

/**
 * StratagemManager.use_stratagem's GameEventLog line ("Used <name> (<n> CP) on <unit> — <variant>", the engine's
 * useLogText) for the dispatch's stratagem_used event: the CP spent from `before` (else the card's cost).
 */
function stratagemUseText(ctx: EngineContext, state: State, ev: Dict, a: Action, before?: State): string {
  const sid = String(ev.stratagemId ?? '');
  if (sid === '') return '';
  const strat = getStratagem(ctx, (before ?? state) as never, sid) as Dict;
  if (!isDict(strat) || Object.keys(strat).length === 0) return '';
  const p = Number(ev.player ?? a.player ?? 0);
  const spent = before !== undefined ? Number(before.players?.[String(p)]?.cp ?? 0) - Number(state.players?.[String(p)]?.cp ?? 0) : NaN;
  const cost = Number.isFinite(spent) && spent >= 0 ? spent : Number(strat.cp_cost ?? 0);
  const tid = String(ev.targetUnitId ?? '');
  const context = (isDict(a.context) ? a.context : {}) as Dict;
  try {
    return useLogText(ctx, (before ?? state) as never, strat as never, cost, false, tid !== '' ? unitLabel(state, tid) : '', context as never);
  } catch {
    return `Used ${String(strat.name ?? sid)} (${cost} CP)${tid !== '' ? ` on ${unitLabel(state, tid)}` : ''}`;
  }
}

/**
 * A LogEntry from a dispatch result (src/core/pipeline.ts DispatchResult) and the state it ran on. With
 * `opts.ctx`, a stratagem use (its stratagem_used event) reads as Godot's Game Log line, naming the card;
 * `opts.before` (the state before the dispatch) gives the CP actually spent.
 */
export function logEntryFromDispatch(seq: number, state: State, result: { success: boolean; phase: number; action?: Action; result?: Dict; events?: readonly unknown[] }, fallback?: Action, opts: { ctx?: EngineContext; before?: State } = {}): LogEntry | null {
  if (!result.success) return null;
  const a: Action = (result.action ?? fallback ?? { type: '?' }) as Action;
  const r: Dict = isDict(result.result) ? result.result : {};
  const used = opts.ctx !== undefined ? ((result.events ?? []) as Dict[]).filter((e) => isDict(e) && e.type === 'stratagem_used') : [];
  const usedText = used.map((e) => stratagemUseText(opts.ctx!, state, e, a, opts.before)).filter((t) => t !== '').join(' · ');
  const text = usedText || String(r.log_text ?? a._log_text ?? a._ai_description ?? '') || describeAction(state, a);
  const dice = Array.isArray(r.dice) ? (r.dice as Dict[]) : undefined;
  return {
    seq,
    round: Number(state.meta?.battle_round ?? 0),
    phase: Number(result.phase),
    player: Number(a.player ?? state.meta?.active_player ?? 0),
    type: String(a.type ?? '?'),
    text,
    actorUnitId: String(a.actor_unit_id ?? a.unit_id ?? '') || undefined,
    dice: dice && dice.length > 0 ? dice : undefined,
  };
}

/** A LogEntry from a recorded bundle action ({action, battle_round, phase, ...}). */
export function logEntryFromRecorded(state: State, rec: Dict, dice?: Dict[]): LogEntry {
  const a = (isDict(rec.action) ? rec.action : {}) as Action;
  return {
    seq: Number(rec.index ?? 0),
    round: Number(rec.battle_round ?? state.meta?.battle_round ?? 0),
    phase: Number(rec.phase ?? state.meta?.phase ?? 0),
    player: Number(a.player ?? rec.active_player ?? 0),
    type: String(a.type ?? '?'),
    text: String(a._log_text ?? a._ai_description ?? '') || describeAction(state, a),
    actorUnitId: String(a.actor_unit_id ?? a.unit_id ?? '') || undefined,
    dice: dice && dice.length > 0 ? dice : undefined,
  };
}

// ── game log ─────────────────────────────────────────────────────────────

export interface GameLogView {
  groups: Array<{ key: string; label: string; entries: LogEntry[] }>;
  count: number;
  viewer: number;
}

export function gameLogView(model: UiModel, opts: { limit?: number } = {}): GameLogView {
  const all = [...(model.log ?? [])];
  const list = opts.limit ? all.slice(-opts.limit) : all;
  const groups: GameLogView['groups'] = [];
  for (const e of list) {
    const key = `${e.round}:${e.phase}:${e.player}`;
    let g = groups[groups.length - 1];
    if (g === undefined || g.key !== key) {
      g = { key, label: `Round ${e.round} · ${titleCase(phaseName(e.phase) ?? String(e.phase))} · Player ${e.player}`, entries: [] };
      groups.push(g);
    }
    g.entries.push(e);
  }
  return { groups, count: all.length, viewer: model.viewer };
}

export function gameLogHtml(v: GameLogView): string {
  if (v.count === 0) return '<h3 class="uk-h">Game log</h3><div class="uk-empty">No actions yet</div>';
  const groups = v.groups
    .map(
      (g) => `<li class="uk-log-group"><div class="uk-log-head">${esc(g.label)}</div><ol class="uk-log-list">${g.entries
        .map(
          (e) =>
            `<li class="uk-log-entry uk-p${e.player}${e.player === v.viewer ? ' uk-mine' : ''}" data-uk-seq="${e.seq}"${e.actorUnitId ? ` data-uk-unit="${esc(e.actorUnitId)}"` : ''}><span class="uk-log-type">${esc(titleCase(e.type))}</span> <span class="uk-log-text">${esc(e.text)}</span>${e.dice ? ` <span class="uk-chip uk-info" title="dice">🎲 ${e.dice.length}</span>` : ''}</li>`,
        )
        .join('')}</ol></li>`,
    )
    .join('');
  return `<h3 class="uk-h">Game log <span class="uk-muted uk-tiny">${v.count}</span></h3><ol class="uk-log">${groups}</ol>`;
}

export function mountGameLog(host: HTMLElement, model: UiModel, events: UiEvents = {}, opts: { limit?: number } = {}): Panel {
  const p = mountPanel(host, 'uk-game-log', (m) => gameLogView(m, opts), (v) => ({ html: gameLogHtml(v), actions: [] }), model, events);
  const scroll = (): void => {
    const list = p.el.querySelector('.uk-log');
    if (list) list.scrollTop = list.scrollHeight;
  };
  scroll();
  return { el: p.el, update: (m) => (p.update(m), scroll()), destroy: p.destroy };
}

// ── dice log ─────────────────────────────────────────────────────────────

export interface DiceBlockView {
  label: string;
  unit: string;
  rolls: Array<{ value: number; hit: boolean | null }>;
  summary: string;
  failed: boolean;
}

export interface DiceLogView {
  entries: Array<{ seq: number; text: string; player: number; blocks: DiceBlockView[] }>;
}

const NUMS = (v: unknown): number[] => (Array.isArray(v) ? v.map(Number).filter((x) => Number.isFinite(x)) : []);

/** One dice block as recorded: the rolls, and the threshold / successes / total it carries. */
export function diceBlockView(state: State, d: Dict): DiceBlockView {
  const rolls = NUMS(d.rolls ?? d.rolls_raw ?? d.dice_rolls ?? d.dice ?? d.results);
  const thr = Number(d.threshold ?? d.target ?? d.needed ?? NaN);
  const unitId = String(d.unit_id ?? d.actor_unit_id ?? '');
  const parts: string[] = [];
  if (Number.isFinite(thr)) parts.push(`${thr}+`);
  if (d.successes !== undefined) parts.push(`${Number(d.successes)} success${Number(d.successes) === 1 ? '' : 'es'}`);
  if (d.total !== undefined) parts.push(`total ${Number(d.total)}`);
  if (Array.isArray(d.original_rolls)) parts.push(`re-rolled from ${NUMS(d.original_rolls).join(' ')}`);
  const failed = d.charge_failed === true || d.success === false || d.passed === false || d.test_passed === false;
  if (failed) parts.push('failed');
  return {
    label: titleCase(String(d.context ?? d.type ?? 'roll')),
    unit: String(d.unit_name ?? (unitId ? unitLabel(state, unitId) : '')),
    rolls: rolls.map((value) => ({ value, hit: Number.isFinite(thr) ? value >= thr : null })),
    summary: parts.join(' · '),
    failed,
  };
}

export function diceLogView(model: UiModel, opts: { limit?: number } = {}): DiceLogView {
  const withDice = (model.log ?? []).filter((e) => e.dice && e.dice.length > 0);
  const list = opts.limit ? withDice.slice(-opts.limit) : withDice;
  return { entries: list.map((e) => ({ seq: e.seq, text: e.text, player: e.player, blocks: (e.dice ?? []).map((d) => diceBlockView(model.state, d)) })) };
}

export function diceLogHtml(v: DiceLogView): string {
  if (v.entries.length === 0) return '<h3 class="uk-h">Dice</h3><div class="uk-empty">No rolls yet</div>';
  const blocks = v.entries
    .map(
      (e) => `<li class="uk-dice-entry uk-p${e.player}" data-uk-seq="${e.seq}">${e.blocks
        .map(
          (b) => `<div class="uk-dice-block${b.failed ? ' uk-failed' : ''}"><div class="uk-dice-head"><b>${esc(b.label)}</b>${b.unit ? ` <span class="uk-muted">${esc(b.unit)}</span>` : ''}</div><div class="uk-dice">${b.rolls
            .map((r) => `<span class="uk-die${r.hit === true ? ' uk-hit' : r.hit === false ? ' uk-miss' : ''}">${r.value}</span>`)
            .join('')}</div>${b.summary ? `<div class="uk-tiny uk-muted">${esc(b.summary)}</div>` : ''}</div>`,
        )
        .join('')}</li>`,
    )
    .join('');
  return `<h3 class="uk-h">Dice</h3><ol class="uk-dice-log">${blocks}</ol>`;
}

export function mountDiceLog(host: HTMLElement, model: UiModel, events: UiEvents = {}, opts: { limit?: number } = {}): Panel {
  return mountPanel(host, 'uk-dice-log-panel', (m) => diceLogView(m, opts), (v) => ({ html: diceLogHtml(v), actions: [] }), model, events);
}
