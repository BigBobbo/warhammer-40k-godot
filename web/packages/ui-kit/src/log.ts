// Game log + dice log (Godot: the GameEventLog panel and the dice log panel).
// The host keeps the LogEntry list: one per dispatched action, built from the
// dispatch result (logEntryFromDispatch) or from a recording
// (logEntryFromRecorded). The text is the engine's own (ProcessResult.log_text
// -> action._log_text), else the AI's description, else the action summary.
// Dice blocks are the dispatch result's `dice` (ProcessResult.dice), shown as
// recorded: context, rolls, threshold / successes / total.

import { gameLogLinesOf } from '@w40k/engine/core';
import type { Action, EngineContext } from '@w40k/engine/core';
import { getStratagem, useLogText } from '@w40k/engine/stratagems';
import { phaseName } from '@w40k/engine/state';
import { diceRows } from './dice-format.ts';
import type { DiceRow } from './dice-format.ts';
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
 * `opts.before` (the state before the dispatch) gives the CP actually spent. The step's game_log events (free
 * abilities, codex rules: Godot's GameEventLog player entries) follow it.
 */
export function logEntryFromDispatch(seq: number, state: State, result: { success: boolean; phase: number; action?: Action; result?: Dict; events?: readonly unknown[] }, fallback?: Action, opts: { ctx?: EngineContext; before?: State } = {}): LogEntry | null {
  if (!result.success) return null;
  const a: Action = (result.action ?? fallback ?? { type: '?' }) as Action;
  const r: Dict = isDict(result.result) ? result.result : {};
  const used = opts.ctx !== undefined ? ((result.events ?? []) as Dict[]).filter((e) => isDict(e) && e.type === 'stratagem_used') : [];
  const usedTexts = used.map((e) => stratagemUseText(opts.ctx!, state, e, a, opts.before)).filter((t) => t !== '');
  const usedText = usedTexts.join(' · ');
  // The step's own Game Log lines (GameEventLog.add_player_entry in Godot; the engine's game_log events): a free
  // ability's use ("Vengeful Surge (once per battle): … makes a surge move …"), a codex rule's outcome, …
  // useStratagem now writes StratagemManager's own "Used X (N CP) on Y" game_log line too (Z1): not twice.
  const lines = gameLogLines(result.events).filter((l) => !usedTexts.includes(l));
  const text = [usedText, ...lines].filter((t) => t !== '').join(' · ') || String(r.log_text ?? a._log_text ?? a._ai_description ?? '') || describeAction(state, a);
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

/**
 * The Game Log lines a dispatch emitted: the engine's one builder (core gameLogLinesOf: player entries, the charge
 * phase's game_event_log signal, the add_combat_* lines), as the board's #game-log lists them. Every line Godot's
 * GameEventLog would hold, repeats included (two seats can write the same text).
 */
export function gameLogLines(events: readonly unknown[] | undefined): string[] {
  // the passive-ability lines (GameEventLog.add_ability_entry, C1's entry_type 'ability') are their own entries
  // (abilityLogEntries: GameLogPanel's 'Abilities' filter, hidden by default), not part of the step's text
  return gameLogLinesOf(events).filter((l) => l.ability !== true).map((l) => l.text);
}

/**
 * GameEventLog.add_ability_entry's lines a dispatch emitted (UnitAbilityManager.on_phase_start: "P1: Mad Dok ability
 * 'Mad Dok' active on … (…)"), one LogEntry each, category 'ability' (GameLogPanel files them under 'Abilities', OFF by
 * default: LOG_DEFAULT_HIDDEN). `seq` is the step's; the entries read the state after it (the phase they open).
 */
export function abilityLogEntries(seq: number, state: State, events: readonly unknown[] | undefined): LogEntry[] {
  return gameLogLinesOf(events)
    .filter((l) => l.ability === true)
    .map((l) => ({ seq, round: Number(state.meta?.battle_round ?? 0), phase: Number(state.meta?.phase ?? 0), player: l.player, type: 'ABILITY', text: `P${l.player}: ${l.text}`, category: 'ability' }));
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
// GameLogPanel.gd: entries tagged with a category (_categorize_entry_type +
// _refine_category_from_text), a Filter button that opens one chip per category
// (FILTER_ORDER; Abilities off by default, DEFAULT_HIDDEN_CATEGORIES), and the
// "Add a note to the log…" box (note_submitted -> GameEventLog.add_player_note).

/** GameLogPanel.FILTER_ORDER with FILTER_KEYS / FILTER_LABELS. */
export const LOG_FILTERS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'phase', label: 'Phase' },
  { key: 'move', label: 'Move' },
  { key: 'shoot', label: 'Shoot' },
  { key: 'fight', label: 'Fight' },
  { key: 'charge', label: 'Charge' },
  { key: 'overwatch', label: 'Overwatch' },
  { key: 'vp', label: 'VP' },
  { key: 'info', label: 'Info' },
  { key: 'ability', label: 'Abilities' },
  { key: 'note', label: 'Notes' },
  { key: 'ai', label: 'AI' },
];
/** GameLogPanel.DEFAULT_HIDDEN_CATEGORIES: passive abilities re-fire every phase. */
export const LOG_DEFAULT_HIDDEN: readonly string[] = ['ability'];

/** GameLogPanel._refine_category_from_text: a player action / info line routed by its wording. */
export function categoryFromText(text: string, base: 'move' | 'info' = 'move'): string {
  const t = text.toLowerCase();
  const has = (...w: string[]): boolean => w.some((x) => t.includes(x));
  if (has('overwatch')) return 'overwatch';
  if (has('charge', 'charged')) return 'charge';
  if (has('shot', 'shoot', 'fires at', 'firing')) return 'shoot';
  if (has('fought', 'fights', 'fight ', 'melee', 'pile in', 'piled in', 'consolidat')) return 'fight';
  if (has('scored', 'score ', 'vp', 'victory point')) return 'vp';
  if (has('stratagem', 'waaagh', 'oath', 'doctrine', 'stance', 'banner', 'warlord', 'secondar', 'mission', 'battle-shock', 'battle shock', 'command re-roll', ' cp', 'cp ', 'objective', 'ability')) return 'info';
  if (has('moved', 'moves', ' move', 'advanc', 'fall back', 'falls back', 'fell back', 'deploy', 'embark', 'disembark', 'reserve', 'deep strike', 'ingress', 'stationary', 'scout', 'surge')) return 'move';
  return base;
}

/** The entry's filter category: its own tag (notes, phase headers, abilities, AI), else Godot's text routing of a player action. */
export function logCategory(e: LogEntry): string {
  if (e.category) return e.category;
  if (e.type === 'NOTE') return 'note';
  if (e.type === 'PHASE') return 'phase';
  // The action type's words count too when the engine gave no text ("Declare Charge Wazdakka → …").
  return categoryFromText(`${e.text} ${titleCase(e.type)}`);
}

/** GameEventLog.NOTE_MAX_LENGTH. */
export const NOTE_MAX_LENGTH = 240;

/** GameEventLog.sanitize_note: one trimmed line, capped. */
export function sanitizeNote(text: string): string {
  let clean = String(text).replace(/[\r\n]/g, ' ').trim();
  if (clean.length > NOTE_MAX_LENGTH) clean = clean.slice(0, NOTE_MAX_LENGTH).trim();
  return clean;
}

/** GameEventLog.add_player_note's entry ("P1 note: …", format_player_note), or null for an empty note. */
export function noteEntry(seq: number, state: State, player: number, text: string): LogEntry | null {
  const clean = sanitizeNote(text);
  if (clean === '') return null;
  return { seq, round: Number(state.meta?.battle_round ?? 0), phase: Number(state.meta?.phase ?? 0), player, type: 'NOTE', text: `P${player} note: ${clean}`, category: 'note' };
}

export interface GameLogView {
  groups: Array<{ key: string; label: string; entries: Array<LogEntry & { cat: string; plain?: boolean }> }>;
  count: number;
  /** Entries the filters hide. */
  hiddenCount: number;
  viewer: number;
  filters: Array<{ key: string; label: string; on: boolean }>;
  filtersOpen: boolean;
}

/** What a step without a line of its own did, in words (the engine writes none for these). */
const STEP_WORDS: { readonly [type: string]: (who: string, n: number) => string } = {
  START_GAME: () => 'The game starts',
  BEGIN_NORMAL_MOVE: (who) => `${who}: normal move`,
  BEGIN_ADVANCE: (who) => `${who}: advance`,
  BEGIN_FALL_BACK: (who) => `${who}: fall back`,
  STAGE_MODEL_MOVE: (who, n) => `${who}: ${n} model${n === 1 ? '' : 's'} placed`,
  UNDO_LAST_MODEL_MOVE: (who) => `${who}: last model put back`,
  RESET_UNIT_MOVE: (who) => `${who}: move reset`,
  CONFIRM_UNIT_MOVE: (who) => `${who}: move finished`,
  REMAIN_STATIONARY: (who) => `${who}: stays still`,
};

/**
 * WEB DEVIATION (.llm/web-deviations.md "Unit panel"): no engine codes in the log. A step the engine has no text for
 * reaches the list as its action type ("STAGE_MODEL_MOVE"); it is said in words, and the models of one drag, a step
 * each, are one line. `plain`: the line says it all, the type tag before it would repeat it.
 */
function plainEntries(list: readonly LogEntry[], state: State): Array<LogEntry & { plain?: boolean }> {
  const out: Array<LogEntry & { plain?: boolean }> = [];
  let run = 0;
  for (const e of list) {
    if (e.text !== e.type || !/^[A-Z][A-Z0-9_]+$/.test(e.type)) {
      out.push(e);
      run = 0;
      continue;
    }
    const last = out[out.length - 1];
    const same = e.type === 'STAGE_MODEL_MOVE' && run > 0 && last?.type === e.type && last.actorUnitId === e.actorUnitId && last.round === e.round && last.phase === e.phase;
    run = same ? run + 1 : 1;
    const who = e.actorUnitId ? unitLabel(state, e.actorUnitId) : '';
    const said = STEP_WORDS[e.type];
    const text = said !== undefined && (who !== '' || e.type === 'START_GAME') ? said(who, run) : `${who === '' ? '' : `${who}: `}${e.type.charAt(0)}${e.type.slice(1).toLowerCase().replace(/_/g, ' ')}`;
    const row = { ...e, text, plain: true };
    if (same) out[out.length - 1] = row;
    else out.push(row);
  }
  return out;
}

export function gameLogView(model: UiModel, opts: { limit?: number; hidden?: ReadonlySet<string>; filtersOpen?: boolean } = {}): GameLogView {
  const hidden = opts.hidden ?? new Set(LOG_DEFAULT_HIDDEN);
  const all = [...(model.log ?? [])];
  const list = opts.limit ? all.slice(-opts.limit) : all;
  const groups: GameLogView['groups'] = [];
  let hiddenCount = 0;
  for (const e of plainEntries(list, model.state)) {
    const cat = logCategory(e);
    if (hidden.has(cat)) {
      hiddenCount++;
      continue;
    }
    const key = `${e.round}:${e.phase}:${e.player}`;
    let g = groups[groups.length - 1];
    if (g === undefined || g.key !== key) {
      g = { key, label: `Round ${e.round} · ${titleCase(phaseName(e.phase) ?? String(e.phase))} · Player ${e.player}`, entries: [] };
      groups.push(g);
    }
    g.entries.push({ ...e, cat });
  }
  return { groups, count: all.length, hiddenCount, viewer: model.viewer, filters: LOG_FILTERS.map((f) => ({ ...f, on: !hidden.has(f.key) })), filtersOpen: opts.filtersOpen === true };
}

/**
 * GameLogPanel._make_ai_thinking_block_card(text, {}, "details", "[b][color=#D4964A]%s[/color][/b]", true): the header
 * in bold gold, the lines behind a toggle that starts open — "  hide details" when open, "  N details…" when closed
 * (the matching span shows by CSS, no script).
 */
function logCardHtml(e: LogEntry & { cat: string }, viewer: number): string {
  const lines = e.details ?? [];
  return `<li class="uk-log-entry uk-log-card uk-p${e.player}${e.player === viewer ? ' uk-mine' : ''} uk-log-${esc(e.cat)}" data-uk-seq="${e.seq}" data-uk-cat="${esc(e.cat)}"><b class="uk-log-card-head">${esc(e.text)}</b><details class="uk-log-details" open><summary><span class="uk-open">  hide details</span><span class="uk-closed">  ${lines.length} details…</span></summary>${lines.map((l) => `<div class="uk-log-detail">${esc(l)}</div>`).join('')}</details></li>`;
}

export function gameLogHtml(v: GameLogView): string {
  const chips = v.filtersOpen
    ? `<div class="uk-log-filters">${v.filters.map((f) => `<button type="button" class="uk-chip uk-log-chip${f.on ? ' uk-on' : ''}" data-uk-logfilter="${esc(f.key)}" aria-pressed="${f.on}">${esc(f.label)}</button>`).join('')}</div>`
    : '';
  const filterBtn = `<button type="button" class="uk-btn uk-tiny uk-log-filter-btn" data-uk-logfilters aria-expanded="${v.filtersOpen}">Filter${v.hiddenCount ? ` (${v.hiddenCount} hidden)` : ''}</button>`;
  const head = `<h3 class="uk-h">Game log <span class="uk-muted uk-tiny">${v.count}</span> ${filterBtn}</h3>${chips}`;
  if (v.count === 0) return `${head}<div class="uk-empty">No actions yet</div>`;
  const groups = v.groups
    .map(
      (g) => `<li class="uk-log-group"><div class="uk-log-head">${esc(g.label)}</div><ol class="uk-log-list">${g.entries
        .map(
          (e) =>
            e.details !== undefined && e.details.length > 0
              ? logCardHtml(e, v.viewer)
              : `<li class="uk-log-entry uk-p${e.player}${e.player === v.viewer ? ' uk-mine' : ''} uk-log-${esc(e.cat)}" data-uk-seq="${e.seq}" data-uk-cat="${esc(e.cat)}"${e.actorUnitId ? ` data-uk-unit="${esc(e.actorUnitId)}"` : ''}>${e.plain ? '' : `<span class="uk-log-type">${esc(e.type === 'NOTE' ? 'Note' : titleCase(e.type))}</span> `}<span class="uk-log-text">${esc(e.text)}</span>${e.dice ? ` <details class="uk-log-dice"><summary class="uk-chip uk-info" title="dice">🎲 ${e.dice.length}</summary>${diceRowsHtml(diceRows(e.dice))}</details>` : ''}</li>`,
        )
        .join('')}</ol></li>`,
    )
    .join('');
  return `${head}<ol class="uk-log">${groups}</ol>`;
}

export interface GameLogPanel extends Panel {
  /** The categories hidden by the filter chips. */
  hidden(): ReadonlySet<string>;
}

/**
 * The Game Log panel: the list (re-rendered on update) with the filter chips, and the note box under it
 * (outside the re-rendered part, so a log update does not wipe a half-typed note). Enter or "Add" sends
 * the trimmed note to events.onNote and clears the box; Escape leaves it.
 */
export function mountGameLog(host: HTMLElement, model: UiModel, events: UiEvents = {}, opts: { limit?: number } = {}): GameLogPanel {
  const doc = host.ownerDocument;
  const wrap = doc.createElement('div');
  wrap.className = 'uk-game-log-wrap';
  host.appendChild(wrap);
  const hidden = new Set<string>(LOG_DEFAULT_HIDDEN);
  let filtersOpen = false;
  let last = model;
  const p = mountPanel(wrap, 'uk-game-log', (m) => gameLogView(m, { ...opts, hidden, filtersOpen }), (v) => ({ html: gameLogHtml(v), actions: [] }), model, events);
  const scroll = (): void => {
    const list = p.el.querySelector('.uk-log');
    if (list) list.scrollTop = list.scrollHeight;
  };
  const onFilterClick = (e: Event): void => {
    const t = e.target as HTMLElement | null;
    if (!t || typeof t.closest !== 'function') return;
    const chip = t.closest('[data-uk-logfilter]');
    if (chip !== null) {
      const key = chip.getAttribute('data-uk-logfilter') ?? '';
      if (hidden.has(key)) hidden.delete(key);
      else hidden.add(key);
      p.update(last);
      return;
    }
    if (t.closest('[data-uk-logfilters]') !== null) {
      filtersOpen = !filtersOpen;
      p.update(last);
    }
  };
  p.el.addEventListener('click', onFilterClick);
  const form = doc.createElement('form');
  form.className = 'uk-log-notebox';
  form.innerHTML = `<input type="text" class="uk-log-note-input" maxlength="${NOTE_MAX_LENGTH}" placeholder="Add a note to the log…" title="Type a note and press Enter to add it to the game log. Both players see it in a networked game, and it is kept in the replay. Escape leaves the box." aria-label="Add a note to the log"><button type="submit" class="uk-btn uk-tiny" title="Add the typed note to the game log">Add</button>`;
  wrap.appendChild(form);
  const input = form.querySelector('input') as HTMLInputElement;
  const onSubmit = (e: Event): void => {
    e.preventDefault();
    // GameLogPanel._on_note_text_submitted: clear first, then emit only a non-empty note.
    const clean = String(input.value).trim();
    input.value = '';
    if (clean !== '') events.onNote?.(clean);
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') input.blur();
  };
  form.addEventListener('submit', onSubmit);
  input.addEventListener('keydown', onKey as EventListener);
  scroll();
  return {
    el: wrap,
    update: (m) => {
      last = m;
      p.update(m);
      scroll();
    },
    hidden: () => hidden,
    destroy: () => {
      p.el.removeEventListener('click', onFilterClick);
      form.removeEventListener('submit', onSubmit);
      p.destroy();
      wrap.remove();
    },
  };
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
  /** blocks: the flat per-block view (kept for hosts that read it); rows: Godot's DiceLogFormatter sequence. */
  entries: Array<{ seq: number; text: string; player: number; blocks: DiceBlockView[]; rows: DiceRow[] }>;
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
  return { entries: list.map((e) => ({ seq: e.seq, text: e.text, player: e.player, blocks: (e.dice ?? []).map((d) => diceBlockView(model.state, d)), rows: diceRows(e.dice ?? []) })) };
}

/** DiceLogFormatter.append_dice: one die per distinct value, coloured like Godot's (crit / pass / fail), an "xN" count. */
export function diceGroupsHtml(groups: ReadonlyArray<{ value: number; count: number; tone: string }>): string {
  if (groups.length === 0) return '<span class="uk-muted">—</span>';
  return groups.map((g) => `<span class="uk-die-group"><span class="uk-die uk-die-${esc(g.tone)}">${g.value}</span>${g.count > 1 ? `<span class="uk-die-count">x${g.count}</span>` : ''}</span>`).join('');
}

/** DiceLogFormatter's rows: ⚔ attack header, ▸ weapon header, numbered step chip + bold result + grouped dice, notes, outcome bands. */
export function diceRowsHtml(rows: readonly DiceRow[]): string {
  return rows
    .map((r) => {
      switch (r.kind) {
        case 'header':
          return `<div class="uk-dice-attack">⚔ ${esc(r.text)}</div>`;
        case 'weapon':
          return `<div class="uk-dice-weapon">▸ ${esc(r.text)}</div>`;
        case 'note':
          return `<div class="uk-dice-note">· ${esc(r.text)}</div>`;
        case 'outcome':
          return `<div class="uk-dice-outcome uk-${r.tone}">${r.tone === 'good' ? '✔' : r.tone === 'bad' ? '✘' : '◆'} ${esc(r.text)}</div>`;
        default:
          return `<div class="uk-dice-step" data-uk-step="${esc(r.step)}"><span class="uk-dice-head uk-chip-${esc(r.step)}">${esc(r.chip)}</span><span class="uk-dice-result">${r.summary ? `<b>${esc(r.summary)}</b>` : ''}<span class="uk-dice">${diceGroupsHtml(r.dice)}</span></span></div>`;
      }
    })
    .join('');
}

export function diceLogHtml(v: DiceLogView): string {
  if (v.entries.length === 0) return '<h3 class="uk-h">Dice</h3><div class="uk-empty">No rolls yet</div>';
  const blocks = v.entries.map((e) => `<li class="uk-dice-entry uk-p${e.player}" data-uk-seq="${e.seq}"><div class="uk-dice-block">${diceRowsHtml(e.rows)}</div></li>`).join('');
  return `<h3 class="uk-h">Dice</h3><ol class="uk-dice-log">${blocks}</ol>`;
}

export function mountDiceLog(host: HTMLElement, model: UiModel, events: UiEvents = {}, opts: { limit?: number } = {}): Panel {
  return mountPanel(host, 'uk-dice-log-panel', (m) => diceLogView(m, opts), (v) => ({ html: diceLogHtml(v), actions: [] }), model, events);
}
