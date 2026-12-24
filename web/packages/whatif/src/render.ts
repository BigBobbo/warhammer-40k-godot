// HTML templates in the calc's conventions (template strings for innerHTML,
// data-* hooks, table.dist.tm-stats, .d.up/.d.down differences, p10–p90
// ranges as "8 games in 10"). Pure: (view model) -> string.

import type { Action } from '@w40k/engine/core';
import type { Choice } from '@w40k/sim';
import type { Diff, OptionRow, WhatIfView } from './adapt.ts';
import { describeAction, describeActions } from './options.ts';
import { actionKind, KIND_LABEL, KIND_ORDER, mentionsUnit } from './board.ts';
import type { ActionKind } from './board.ts';
import type { RunSettings } from './session.ts';
import type { RootSource, TimelinePoint } from './sources.ts';

export function esc(s: unknown): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

const n0 = (x: number) => Math.round(x).toLocaleString('en-GB');
const n1 = (x: number) => (Math.round(x * 10) / 10).toFixed(1);
const sgn = (x: number, f: (x: number) => string = n1) => `${x >= 0 ? '+' : '−'}${f(Math.abs(x))}`;

/** The small difference figure under a cell: shown only when the paired 95% interval excludes 0. */
function dHtml(d: Diff | undefined, f: (x: number) => string, unit = ''): string {
  if (!d) return '';
  const title = `vs baseline, same dice: ${sgn(d.mean, f)}${unit} (95% CI ${sgn(d.lo, f)}…${sgn(d.hi, f)}); better in ${Math.round(d.better * 100)}% of the same games, worse in ${Math.round(d.worse * 100)}%`;
  if (!d.significant) return `<span class="d" title="${esc(title)}">≈</span>`;
  return `<span class="d ${d.tone > 0 ? 'up' : 'down'}" title="${esc(title)}">${d.mean >= 0 ? '▲' : '▼'}${f(Math.abs(d.mean))}${unit}</span>`;
}

export function sourceHtml(sources: readonly RootSource[], sourceId: string, timeline: readonly TimelinePoint[], point: number | null, where: string, canLuck = false, running = false, actionCount?: number): string {
  const opts = sources.map((s) => `<option value="${esc(s.id)}"${s.id === sourceId ? ' selected' : ''}>${esc(s.label)}</option>`).join('');
  const onPoint = timeline.some((p) => p.index === point);
  const pts = timeline.length
    ? `<select class="sel" id="whatif-turn" data-wi-input="turn">${onPoint ? '' : `<option value="${point ?? 0}" selected>Action ${point ?? 0}</option>`}${timeline.map((p) => `<option value="${p.index}"${p.index === point ? ' selected' : ''}>${esc(p.label)}</option>`).join('')}</select>`
    : '';
  const action = actionCount !== undefined ? `<label class="tiny wi-action">Action <input class="sel" type="number" min="0" max="${actionCount}" id="whatif-action" data-wi-input="action" value="${point ?? 0}"> / ${actionCount}</label>` : '';
  return `<div class="row wrap-row wi-src"><select class="sel grow" id="whatif-source" data-wi-input="source">${opts}</select>${pts}${action}</div>
<div class="row wrap-row tiny"><span class="grow muted" id="whatif-where">Start: <b>${esc(where)}</b></span>
<label class="btn ghost small" title="A Godot save (.w40ksave), an engine state or a Combat Calc live table (.json), or a Godot replay bundle (.json / .json.gz)">Load… <input type="file" id="whatif-file" data-wi-input="file" accept=".w40ksave,.json,.gz,application/json,application/gzip" hidden></label>
${canLuck ? `<button class="btn ghost small" data-wi="luck" id="whatif-luck-run"${running ? ' disabled' : ''} title="This turn as played, with its own dice and with fresh dice, against your options">⚖ Luck vs decisions</button>` : ''}</div>`;
}

function actionLines(actions: readonly Action[]): string {
  if (actions.length === 0) return '<span class="muted">no actions: the AI plays from here</span>';
  return describeActions(actions).map(esc).join(' → ');
}

export interface BuilderView {
  label: string;
  steps: Action[];
  legal: Action[];
  where: string;
  actor: number;
  error?: string;
  editing: string | null;
  /** The mini board of the draft state (boardHtml), when the state has placed units. */
  board?: string;
  /** The unit selected on the board ("" / undefined: none). */
  unit?: string;
  unitName?: string;
  moveMode?: string;
  /** Phase of the draft state (groups the legal actions). */
  phase?: number;
  /** One line about the last board move (distance, or why it could not be made). */
  boardNote?: string;
  /** Why the scenario lists no actions in the draft state (not an error of the option). */
  notice?: string;
}

export function optionsHtml(options: readonly Choice[], baseline: string, builder: BuilderView | null, running: boolean): string {
  const items = options
    .map((o) => {
      const base = o.id === baseline;
      return `<li class="wi-opt" data-option="${esc(o.id)}">
  <div class="row"><b class="grow ellipsis">${esc(o.label ?? o.id)}</b>${base ? '<span class="badge">baseline</span>' : `<button class="btn ghost small" data-wi="baseline" data-id="${esc(o.id)}"${running ? ' disabled' : ''}>Make baseline</button>`}
  <button class="btn ghost small" data-wi="play" data-id="${esc(o.id)}" title="Open the state after this option">▶ Play this branch</button>
  ${o.actions.length && !running ? `<button class="btn ghost small" data-wi="edit" data-id="${esc(o.id)}">Edit</button><button class="icon-btn" data-wi="delete" data-id="${esc(o.id)}" title="Delete option">✕</button>` : ''}</div>
  <div class="tiny muted wi-acts">${actionLines(o.actions)}</div></li>`;
    })
    .join('');
  return `<ul class="wi-opts" id="whatif-options">${items}</ul>${builder ? builderHtml(builder) : `<button class="btn" id="whatif-add" data-wi="add"${running ? ' disabled' : ''}>＋ Option</button>`}`;
}

function legalGroupsHtml(b: BuilderView): string {
  if (!b.legal.length) return '<span class="muted tiny">No legal actions listed here. On the board, a selected unit can still be moved in the Movement phase.</span>';
  const groups = new Map<ActionKind, string[]>();
  const mine: string[] = [];
  b.legal.forEach((a, i) => {
    const chip = `<button class="chip" data-wi="step" data-i="${i}" data-kind="${actionKind(a, b.phase ?? -1)}">${esc(describeAction(a))}</button>`;
    if (b.unit && mentionsUnit(a, b.unit)) mine.push(chip);
    else {
      const k = actionKind(a, b.phase ?? -1);
      groups.set(k, [...(groups.get(k) ?? []), chip]);
    }
  });
  const sections: string[] = [];
  if (mine.length) sections.push(`<div class="wi-group" data-group="unit"><div class="tiny title">${esc(b.unitName ?? b.unit ?? '')}</div><div class="wi-chips">${mine.join('')}</div></div>`);
  for (const k of KIND_ORDER) {
    const g = groups.get(k);
    if (g) sections.push(`<div class="wi-group" data-group="${k}"><div class="tiny title">${KIND_LABEL[k]} <span class="muted">${g.length}</span></div><div class="wi-chips">${g.join('')}</div></div>`);
  }
  return sections.join('');
}

function boardPanelHtml(b: BuilderView): string {
  if (!b.board) return '';
  const modes = [['NORMAL', 'Normal move'], ['ADVANCE', 'Advance'], ['FALL_BACK', 'Fall back']]
    .map(([v, l]) => `<option value="${v}"${b.moveMode === v ? ' selected' : ''}>${l}</option>`)
    .join('');
  const head = b.unit
    ? `Selected: <b id="whatif-board-unit">${esc(b.unitName ?? b.unit)}</b> — click the board to move it there (its models keep their formation).`
    : 'Click one of your units to select it, then a point to move it.';
  return `<div class="wi-board-wrap"><div class="row wrap-row tiny"><span class="grow" id="whatif-board-help">${head}</span><label class="tiny">Move <select class="sel" data-wi-input="move-mode" id="whatif-move-mode">${modes}</select></label>${b.unit ? '<button class="btn ghost small" data-wi="board-clear">Deselect</button>' : ''}</div>
${b.board}${b.boardNote ? `<div class="tiny" id="whatif-board-note">${esc(b.boardNote)}</div>` : ''}</div>`;
}

function builderHtml(b: BuilderView): string {
  return `<div class="card wi-builder" id="whatif-builder">
  <div class="row"><input class="sel grow" id="whatif-label" data-wi-input="label" value="${esc(b.label)}" placeholder="Option name"></div>
  <div class="tiny" id="whatif-steps">${b.steps.length ? b.steps.map((a, i) => `<span class="wi-step">${i + 1}. ${esc(describeAction(a))}</span>`).join(' ') : '<span class="muted">Pick the actions of this option, in order.</span>'}</div>
  <div class="tiny muted">Now: ${esc(b.where)} — player ${b.actor} acts</div>
  ${b.error ? `<div class="warnbox" id="whatif-builder-error">${esc(b.error)}</div>` : ''}
  ${b.notice ? `<div class="tiny muted" id="whatif-builder-notice">${esc(b.notice)}</div>` : ''}
  <div class="wi-build-grid">${boardPanelHtml(b)}<div class="wi-legal" id="whatif-legal">${legalGroupsHtml(b)}</div></div>
  <div class="row wrap-row"><button class="btn primary" data-wi="save-option" id="whatif-save-option"${b.steps.length ? '' : ' disabled'}>${b.editing ? 'Save option' : 'Add option'}</button>
  <button class="btn ghost" data-wi="undo-step"${b.steps.length ? '' : ' disabled'}>Undo step</button><button class="btn ghost" data-wi="cancel-option">Cancel</button></div>
</div>`;
}

export interface PolicyPreset {
  id: string;
  label: string;
}

/** A horizon before the start's round would stop at once: it means the start's round. */
export function effectiveHorizon(untilRound: number | null, startRound: number): number | null {
  return untilRound !== null && untilRound < startRound ? startRound : untilRound;
}

/**
 * The next run's time from the last run's speed, for the chosen horizon: the same horizon as the last
 * run -> "this run ≈ N s"; another one -> scaled by the battle rounds each covers from the start's
 * round (the full game counted as up to `maxRound`), marked as an estimate ("≈ N s, estimated from
 * the last run to round R"). Rounds differ in cost (a later round can hold more combat), so a scaled
 * figure is a guide, not a measurement.
 */
export function runEstimate(n: number, rate: { perSecond: number; untilRound: number | null; options: number }, until: number | null, first: number, maxRound: number): string {
  const covered = (u: number | null): number => Math.max(1, (u ?? maxRound) - first + 1);
  const same = rate.untilRound === until;
  const sec = Math.max(1, Math.round(((n * Math.max(1, rate.options)) / rate.perSecond) * (same ? 1 : covered(until) / covered(rate.untilRound))));
  const shown = sec >= 120 ? `${Math.round(sec / 60)} min` : `${sec} s`;
  return same
    ? `<span id="whatif-estimate" data-s="${sec}" data-scaled="0">this run ≈ ${shown}</span>`
    : `<span id="whatif-estimate" data-s="${sec}" data-scaled="1">this run ≈ ${shown} (estimated from the last run ${rate.untilRound === null ? 'of the full game' : `to round ${rate.untilRound}`})</span>`;
}

/**
 * The Run row. Horizon: the end of a battle round from the start's round on (faster, scored at that
 * point) or the whole game (slowest, the final VP). `rate`: the last compare run's play-outs per second
 * and its horizon, to judge the next run's time.
 */
export function runHtml(s: RunSettings, derivedSeed: number, policies: readonly PolicyPreset[], running: { done: number; total: number } | null, maxRound = 5, fromRound = 1, rate: { perSecond: number; untilRound: number | null; options: number } | null = null): string {
  const first = Math.max(1, Math.min(maxRound, Math.floor(fromRound)));
  const until = effectiveHorizon(s.untilRound, first);
  const rounds = [
    ...Array.from({ length: maxRound - first + 1 }, (_, i) => first + i).map((r) => `<option value="${r}"${until === r ? ' selected' : ''}>Round ${r}${r === first ? ' (fastest)' : ''}</option>`),
    `<option value=""${until === null ? ' selected' : ''}>Full game (slowest)</option>`,
  ].join('');
  const horizonName = (u: number | null) => (u === null ? 'full game' : `to round ${u}`);
  const est = rate && rate.perSecond > 0
    ? `<span class="tiny muted" id="whatif-rate" data-rate="${rate.perSecond.toFixed(3)}">last run ${rate.perSecond.toFixed(1)} play-outs/s (${horizonName(rate.untilRound)}) · ${runEstimate(s.n, rate, until, first, maxRound)}</span>`
    : '';
  const pol = policies.length > 1 ? `<label class="tiny">Play <select class="sel" data-wi-input="policy" id="whatif-policy">${policies.map((p) => `<option value="${esc(p.id)}"${p.id === s.policy ? ' selected' : ''}>${esc(p.label)}</option>`).join('')}</select></label>` : '';
  const prog = running
    ? `<div class="wi-prog" id="whatif-progress" data-done="${running.done}" data-total="${running.total}"><div style="width:${running.total ? (100 * running.done) / running.total : 0}%"></div></div><button class="btn" data-wi="cancel" id="whatif-cancel">Cancel</button>`
    : `<button class="btn primary" data-wi="run" id="whatif-run">Run</button>`;
  return `<div class="row wrap-row wi-run">
  <label class="tiny">Play-outs per option <input class="sel" type="number" min="10" max="5000" step="10" id="whatif-n" data-wi-input="n" value="${s.n}"></label>
  <label class="tiny">Seeds <input class="sel" type="number" min="0" id="whatif-seed" data-wi-input="seed" value="${s.seedBase ?? derivedSeed}"></label>
  <label class="tiny" title="Play each option to the end of a battle round (faster; VP margin at that point) or to the end of the game (slowest)">Horizon <select class="sel" id="whatif-horizon" data-wi-input="horizon">${rounds}</select></label>
  ${pol}
  ${prog}
  ${est}
</div>`;
}

function rangeSvg(r: OptionRow, lo: number, hi: number): string {
  const W = 120, H = 16;
  const x = (v: number) => (hi === lo ? W / 2 : ((v - lo) / (hi - lo)) * W);
  const zero = lo <= 0 && hi >= 0 ? `<line class="axis" x1="${x(0)}" x2="${x(0)}" y1="0" y2="${H}"/>` : '';
  return `<svg class="wi-range" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="VP margin 8 games in 10: ${n1(r.margin.p10)} to ${n1(r.margin.p90)}, median ${n1(r.margin.p50)}">${zero}<rect class="bar" x="${x(r.margin.p10)}" y="5" width="${Math.max(1, x(r.margin.p90) - x(r.margin.p10))}" height="6" rx="3"/><circle class="dot" cx="${x(r.margin.p50)}" cy="8" r="3.5"/></svg>`;
}

export function statsHtml(v: WhatIfView, provisional: { done: number; total: number } | null, selected: string | null, prefix = 'whatif', withVerdict = true): string {
  const done = v.rows.filter((r) => r.valid > 0);
  const lo = Math.min(...done.map((r) => r.margin.p10), 0);
  const hi = Math.max(...done.map((r) => r.margin.p90), 0);
  const body = v.rows
    .map((r) => {
      const d = r.diff;
      if (r.valid === 0) {
        // No finished play-out: no figures (a 0% / +0.0 row would read as a result).
        return `<tr class="${r.baseline ? 'ref' : ''}${r.id === selected ? ' on' : ''} wi-none" data-option="${esc(r.id)}" data-win="" data-margin="" data-valid="0" data-wi="select" data-id="${esc(r.id)}">
<td title="${esc(r.label)}">${esc(r.label)}${r.errors ? ` <span class="d down" title="play-outs that failed">${r.errors} failed</span>` : ''}</td><td>—</td><td>—</td><td>—</td><td>—</td><td class="wi-pv" data-paired="none" data-text="—">—</td><td class="wi-rcell tiny muted">no finished play-out</td></tr>`;
      }
      return `<tr class="${r.baseline ? 'ref' : ''}${r.id === selected ? ' on' : ''}" data-option="${esc(r.id)}" data-win="${r.win.p.toFixed(4)}" data-margin="${r.margin.mean.toFixed(4)}" data-valid="${r.valid}" data-wi="select" data-id="${esc(r.id)}">
<td title="${esc(r.label)}">${esc(r.label)}${r.errors ? ` <span class="d down" title="play-outs that failed">${r.errors} failed</span>` : ''}</td>
<td title="95% CI ${Math.round(r.win.lo * 100)}–${Math.round(r.win.hi * 100)}%; draw ${Math.round(r.draw * 100)}%">${Math.round(r.win.p * 100)}%<span class="d">${Math.round(r.win.lo * 100)}–${Math.round(r.win.hi * 100)}</span>${dHtml(d?.win, (x) => x.toFixed(0), '%')}</td>
<td title="VP ${n1(r.vpFor)} – ${n1(r.vpAgainst)}; mean 95% CI ${sgn(r.margin.lo)}…${sgn(r.margin.hi)}; 8 games in 10: ${n1(r.margin.p10)} to ${n1(r.margin.p90)}">${sgn(r.margin.mean)}<span class="d">${sgn(r.margin.lo)}…${sgn(r.margin.hi)}</span>${dHtml(d?.margin, n1)}</td>
<td title="8 games in 10: ${n0(r.lostMe.p10)}–${n0(r.lostMe.p90)} pts; ${n1(r.unitsLostMe)} units">${n0(r.lostMe.mean)}${dHtml(d?.lostMe, n0)}</td>
<td title="8 games in 10: ${n0(r.lostThem.p10)}–${n0(r.lostThem.p90)} pts; ${n1(r.unitsLostThem)} units">${n0(r.lostThem.mean)}${dHtml(d?.lostThem, n0)}</td>
<td class="wi-pv" data-paired="${r.paired.kind}" data-text="${esc(r.paired.text)}" title="${esc(r.paired.text === 'baseline' ? 'the reference the other options are compared with, in the same games' : `${r.paired.text}: the VP margin difference vs the baseline in the same games and its 95% interval`)}"><span class="wi-pv-k wi-pv-${r.paired.kind}">${esc(r.paired.label)}</span>${r.paired.vp ? `<span class="d">${esc(r.paired.vp)}</span><span class="d">${esc(r.paired.ci ?? '')}</span>` : ''}</td>
<td class="wi-rcell">${rangeSvg(r, lo, hi)}</td></tr>`;
    })
    .join('');
  const sel = v.rows.find((r) => r.id === selected) ?? v.rows.find((r) => r.id === v.verdict.best) ?? v.rows[0];
  const rk = v.risk[sel.id];
  const list = (xs: { name: string; p: number }[]) => (xs.length ? xs.map((u) => `${esc(u.name)} ${Math.round(u.p * 100)}%`).join(', ') : 'none likely');
  const riskLine = sel.valid === 0
    ? `<div class="tiny" id="${prefix}-risk"><b>${esc(sel.label)}</b>: no play-out finished, so no losses to show (where they stopped is listed below).</div>`
    : `<div class="tiny" id="${prefix}-risk"><b>${esc(sel.label)}</b>: you lose ~${n0(sel.lostMe.mean)} pts (8 games in 10: ${n0(sel.lostMe.p10)}–${n0(sel.lostMe.p90)}), they lose ~${n0(sel.lostThem.mean)} pts. Most likely destroyed: <span id="${prefix}-risk-me">yours ${list(rk.mine)}</span> · <span id="${prefix}-risk-them">theirs ${list(rk.theirs)}</span></div>`;
  return `<table class="dist tm-stats" id="${prefix}-stats"${provisional ? ' data-provisional="1"' : ''}><thead><tr><th>Option</th><th>Win</th><th>VP ±</th><th>You lose</th><th>They lose</th><th title="The same games (same dice) as the baseline: the VP margin difference and its 95% interval">vs baseline</th><th>VP margin, 8 in 10</th></tr></thead><tbody>${body}</tbody></table>
${riskLine}
${withVerdict ? `<div class="${provisional ? 'muted' : ''} wi-verdict" id="${prefix}-verdict" data-kind="${provisional ? 'provisional' : v.verdict.kind}">${provisional ? `Provisional · ${provisional.done}/${provisional.total} shards` : esc(v.verdict.text)}</div>
<div class="tiny muted" id="${prefix}-note">Exact play-outs from this state, player ${v.perspective}'s side, ${v.n} per option, the same dice for every option. Small figures: the difference from the baseline in the same games, shown when it is beyond the dice (95%).</div>` : ''}`;
}

const SERIES = ['#3987e5', '#e5873a', '#2e9e5b', '#a35ee5', '#d03b3b', '#8a8a80'];

/** Distribution of the VP margin per option (grouped bars per integer margin). */
export function histogramHtml(rows: readonly { id: string; label: string; margins: number[] }[]): string {
  const all = rows.flatMap((r) => r.margins);
  if (all.length === 0) return '';
  const lo = Math.min(...all), hi = Math.max(...all);
  const bins = hi - lo + 1;
  const counts = rows.map((r) => {
    const c = new Array<number>(bins).fill(0);
    for (const m of r.margins) c[m - lo] += 1;
    return c.map((x) => (r.margins.length ? x / r.margins.length : 0));
  });
  const max = Math.max(...counts.flat(), 0.01);
  const W = 600, H = 120, pad = 18;
  const bw = (W - 2 * pad) / bins;
  const gw = bw / rows.length;
  const bars = counts
    .map((c, k) => c.map((p, i) => (p > 0 ? `<rect class="hbar" fill="${SERIES[k % SERIES.length]}" x="${(pad + i * bw + k * gw).toFixed(1)}" y="${(H - pad - (p / max) * (H - 2 * pad)).toFixed(1)}" width="${Math.max(0.5, gw - 0.5).toFixed(1)}" height="${((p / max) * (H - 2 * pad)).toFixed(1)}"><title>${esc(rows[k].label)}: margin ${lo + i}: ${Math.round(p * 100)}%</title></rect>` : '')).join(''))
    .join('');
  const ticks = [lo, 0, hi].filter((t, i, a) => t >= lo && t <= hi && a.indexOf(t) === i).map((t) => `<text class="tick" x="${(pad + (t - lo + 0.5) * bw).toFixed(1)}" y="${H - 4}" text-anchor="middle">${t > 0 ? '+' : ''}${t}</text>`).join('');
  const legend = rows.map((r, k) => `<span class="wi-key"><i style="background:${SERIES[k % SERIES.length]}"></i>${esc(r.label)}</span>`).join('');
  return `<div class="chart" id="whatif-hist"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Distribution of the VP margin per option"><line class="axis" x1="${pad}" x2="${W - pad}" y1="${H - pad}" y2="${H - pad}"/>${bars}${ticks}</svg><div class="tiny muted">${legend} · VP margin at the end, share of play-outs</div></div>`;
}

export function errorsHtml(errors: readonly { option: string; message: string; count: number }[]): string {
  if (errors.length === 0) return '';
  return `<div class="warnbox" id="whatif-errors"><b>Play-outs that did not finish</b> (left out of the figures):<ul>${errors.map((e) => `<li>${esc(e.option)}: ${esc(e.message)} ×${e.count}</li>`).join('')}</ul></div>`;
}

/** The luck-vs-decisions card: the verdict, then the run's own table (`inner`, statsHtml with prefix 'whatif-luck'). */
export function luckHtml(text: string, kind: string, provisional: { done: number; total: number } | null, inner: string): string {
  return `<div class="card wi-luck" id="whatif-luck"><div class="title">⚖ Luck vs decisions — this turn</div>
<div class="wi-verdict" id="whatif-luck-summary" data-kind="${provisional ? 'provisional' : esc(kind)}">${provisional ? `Provisional · ${provisional.done}/${provisional.total} shards` : esc(text)}</div>
<div class="tiny muted">“its dice” replays the turn with the dice actually rolled; “fresh dice” replays the same moves with new dice; the other rows are the alternatives, all against the fresh-dice row in the same games.</div>
${inner}</div>`;
}
