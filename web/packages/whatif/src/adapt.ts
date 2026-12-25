// BranchReport -> the view model of the what-if table (the calc's branch
// table columns: Path · Win · VP ± · You lose · They lose, the calc's
// boardview.mjs treeStatsHtml; .llm/whatif-ui-design.md §5). Pure.

import type { State } from '@w40k/engine/core';
import type { BranchReport, Dist, OptionReport, PairedDiff, PlayoutResult } from '@w40k/sim';

export interface Range {
  mean: number;
  p10: number;
  p50: number;
  p90: number;
  min: number;
  max: number;
  /** Normal-approximation 95% interval of the mean (the sim's Dist.ci95). */
  lo: number;
  hi: number;
}

/** A paired difference vs the baseline (same seeds). `significant`: the 95% interval excludes 0. */
export interface Diff {
  mean: number;
  lo: number;
  hi: number;
  significant: boolean;
  /** Share of the same games where the option did better / worse. */
  better: number;
  worse: number;
  /** Direction for display: +1 good, -1 bad, 0 not significant. */
  tone: -1 | 0 | 1;
}

export interface OptionRow {
  id: string;
  label: string;
  baseline: boolean;
  n: number;
  valid: number;
  errors: number;
  win: { p: number; lo: number; hi: number };
  draw: number;
  loss: number;
  vpFor: number;
  vpAgainst: number;
  margin: Range;
  /** Own points lost (p10..p90 = "8 games in 10"). */
  lostMe: Range;
  /** Enemy points destroyed. */
  lostThem: Range;
  unitsLostMe: number;
  unitsLostThem: number;
  /**
   * Absent on the baseline. win = the paired win-rate difference in percentage points: the same
   * metric as the Win column (a draw is not a win). Reports saved before the paired 'win' metric
   * existed fall back to the score (win 1, draw ½).
   */
  diff?: { win: Diff; margin: Diff; lostMe: Diff; lostThem: Diff };
  /** This option against the baseline in the same games (VP margin, then wins). */
  paired: PairedVerdict;
}

/**
 * One option's paired verdict vs the baseline: better / worse when the VP margin or the
 * win score is beyond the dice (95%) and the other does not point the other way;
 * mixed when they disagree; close when neither is beyond the dice.
 */
export interface PairedVerdict {
  kind: 'baseline' | 'better' | 'worse' | 'mixed' | 'close' | 'none';
  /** The whole verdict in one line, e.g. "better: +1.6 VP (+0.4…+2.8)". */
  text: string;
  /** The table cell's parts: the word ("better"), the VP margin difference and its 95% interval. */
  label: string;
  vp?: string;
  ci?: string;
}

export interface UnitRisk {
  id: string;
  name: string;
  p: number;
}

export interface WhatIfView {
  perspective: 1 | 2;
  baseline: string;
  rows: OptionRow[];
  /** Per option: the units most likely destroyed (>= 5%, top 3), per side. */
  risk: Record<string, { mine: UnitRisk[]; theirs: UnitRisk[] }>;
  verdict: { text: string; best: string | null; kind: 'better' | 'mixed' | 'baseline' | 'close' | 'invalid' };
  /** Seeds per option and the seed base, for the note. */
  n: number;
}

function range(d: Dist): Range {
  return { mean: d.mean, p10: d.p10, p50: d.p50, p90: d.p90, min: d.min, max: d.max, lo: d.ci95[0], hi: d.ci95[1] };
}

/** The row's verdict against the baseline (see PairedVerdict). */
export function pairedVerdict(row: Pick<OptionRow, 'baseline' | 'valid' | 'diff'>): PairedVerdict {
  if (row.baseline) return { kind: 'baseline', text: 'baseline', label: 'baseline' };
  if (row.valid === 0 || !row.diff) return { kind: 'none', text: '—', label: '—' };
  const m = row.diff.margin;
  const w = row.diff.win;
  const parts = { vp: `${signed(m.mean)} VP`, ci: `${signed(m.lo)}…${signed(m.hi)}` };
  const vp = `${parts.vp} (${parts.ci})`;
  const up = m.tone === 1 || w.tone === 1;
  const down = m.tone === -1 || w.tone === -1;
  if (up && down) return { kind: 'mixed', text: `mixed: ${vp}, ${signed(w.mean, 0)}% wins`, label: 'mixed', ...parts };
  if (up) return { kind: 'better', text: `better: ${vp}`, label: 'better', ...parts };
  if (down) return { kind: 'worse', text: `worse: ${vp}`, label: 'worse', ...parts };
  return { kind: 'close', text: `within the dice: ${vp}`, label: 'within the dice', ...parts };
}

function diff(p: PairedDiff, higherIsBetter: boolean, scale = 1): Diff {
  const lo = p.diff.ci95[0] * scale;
  const hi = p.diff.ci95[1] * scale;
  const significant = p.n > 1 && (lo > 0 || hi < 0);
  const good = higherIsBetter ? lo > 0 : hi < 0;
  return { mean: p.diff.mean * scale, lo, hi, significant, better: p.better, worse: p.worse, tone: !significant ? 0 : good ? 1 : -1 };
}

function unitName(root: State, id: string): string {
  const m = root.units?.[id]?.meta ?? {};
  return String(m.display_name ?? m.name ?? id);
}

function risk(root: State, o: OptionReport, me: 1 | 2): { mine: UnitRisk[]; theirs: UnitRisk[] } {
  const mine: UnitRisk[] = [];
  const theirs: UnitRisk[] = [];
  for (const [id, p] of Object.entries(o.summary.unitLoss ?? {})) {
    if (p < 0.05) continue;
    const owner = Number(root.units?.[id]?.owner);
    (owner === me ? mine : theirs).push({ id, name: unitName(root, id), p });
  }
  const top = (xs: UnitRisk[]) => xs.sort((a, b) => b.p - a.p || (a.id < b.id ? -1 : 1)).slice(0, 3);
  return { mine: top(mine), theirs: top(theirs) };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const signed = (x: number, digits = 1) => `${x >= 0 ? '+' : ''}${x.toFixed(digits)}`;

function verdict(rows: OptionRow[], baseline: OptionRow): WhatIfView['verdict'] {
  if (rows.some((r) => r.valid === 0)) return { text: 'No verdict: an option has no finished play-out (see the errors).', best: null, kind: 'invalid' };
  if (rows.some((r) => r.n > 0 && r.errors / r.n > 0.1)) return { text: 'No verdict: more than 10% of the play-outs of an option failed (see the errors).', best: null, kind: 'invalid' };
  const others = rows.filter((r) => !r.baseline && r.diff);
  const winText = (w: Diff): string => (Math.abs(w.mean) >= 0.5 ? `${w.mean >= 0 ? 'wins' : 'loses'} ${Math.abs(w.mean).toFixed(0)}% ${w.mean >= 0 ? 'more' : 'less'} of the same games` : 'the same wins');
  // The headline follows each row's paired verdict (better / mixed / worse / within the dice).
  const better = others.filter((r) => r.paired.kind === 'better');
  if (better.length > 0) {
    const best = better.reduce((a, b) => (b.diff!.margin.mean > a.diff!.margin.mean ? b : a));
    const d = best.diff!;
    return {
      text: `${best.label} is better than ${baseline.label}: ${signed(d.margin.mean)} VP (95% CI ${signed(d.margin.lo)}…${signed(d.margin.hi)}), ${winText(d.win)}.`,
      best: best.id,
      kind: 'better',
    };
  }
  // A trade-off (more wins but fewer VP, or the reverse): neither is better; say what each gives.
  const mixed = others.filter((r) => r.paired.kind === 'mixed');
  if (mixed.length > 0) {
    const parts = mixed.map((r) => `${r.label} ${winText(r.diff!.win)} but ${r.diff!.margin.mean >= 0 ? 'gains' : 'loses'} ${Math.abs(r.diff!.margin.mean).toFixed(1)} VP (95% CI ${signed(r.diff!.margin.lo)}…${signed(r.diff!.margin.hi)})`);
    return { text: `A trade-off against ${baseline.label}, no clear best: ${parts.join('; ')}.`, best: null, kind: 'mixed' };
  }
  const worse = others.filter((r) => r.paired.kind === 'worse');
  if (others.length > 0 && worse.length === others.length) {
    return { text: `${baseline.label} is best: every other option does worse in the same games.`, best: baseline.id, kind: 'baseline' };
  }
  // Nothing beats the baseline but some options do worse: say which, not "within the dice" for all.
  if (worse.length > 0) {
    const names = worse.map((r) => r.label).join(', ');
    return { text: `No option beats ${baseline.label}: ${names} ${worse.length === 1 ? 'does' : 'do'} worse in the same games; the rest are within the dice.`, best: baseline.id, kind: 'baseline' };
  }
  return { text: 'No clear difference: the options are within the dice.', best: null, kind: 'close' };
}

export function adaptReport(report: BranchReport, root: State): WhatIfView {
  const me = report.meta.perspective;
  const rows: OptionRow[] = report.options.map((o) => {
    const v = o.view;
    const row: OptionRow = {
      id: o.id,
      label: o.label ?? o.id,
      baseline: o.id === report.meta.baseline,
      n: o.summary.n,
      valid: o.summary.valid,
      errors: o.summary.n - o.summary.valid,
      win: { p: v.win.p, lo: v.win.ci95[0], hi: v.win.ci95[1] },
      draw: v.draw.p,
      loss: v.loss.p,
      vpFor: v.vpFor.mean,
      vpAgainst: v.vpAgainst.mean,
      margin: range(v.vpMargin),
      lostMe: range(v.pointsLostFor),
      lostThem: range(v.pointsLostAgainst),
      unitsLostMe: v.losses.mean,
      unitsLostThem: v.kills.mean,
      paired: { kind: 'none', text: '—', label: '—' },
    };
    const vb = o.vsBaseline;
    if (vb) {
      row.diff = {
        win: diff(vb.win ?? vb.score, true, 100),
        margin: diff(vb.vpMargin, true),
        lostMe: diff(vb.pointsLost, false),
        lostThem: diff(vb.pointsKilled, true),
      };
    }
    row.paired = pairedVerdict(row);
    return row;
  });
  const base = rows.find((r) => r.baseline) ?? rows[0];
  return {
    perspective: me,
    baseline: report.meta.baseline,
    rows,
    risk: Object.fromEntries(report.options.map((o) => [o.id, risk(root, o, me)])),
    verdict: verdict(rows, base),
    n: report.meta.seeds.length,
  };
}

/** VP margin (perspective's side) of every valid play-out of an option, in seed order. */
export function margins(results: readonly PlayoutResult[] | undefined, me: 1 | 2): number[] {
  if (!results) return [];
  return results.filter((r) => r.stop === 'game_end' || r.stop === 'horizon').map((r) => (me === 1 ? r.vp[0] - r.vp[1] : r.vp[1] - r.vp[0]));
}

export { pct, signed };

/**
 * Exact luck vs decisions for one turn of a recorded game (.llm/whatif-ui-design.md
 * §6), from one branch run whose options are:
 *   `fresh`  the turn as played, fresh dice (the baseline),
 *   `actual` the turn as played with the game's own dice (Choice.diceSeed),
 *   others   alternatives (the AI's play, the user's options).
 * All paired over the same continuation seeds.
 */
export interface LuckSummary {
  /** What the actual dice were worth against average dice (VP margin, win score in %). */
  dice: { margin: Diff; win: Diff };
  /** The best tested alternative against the move as played (fresh dice), or null when none was tested. */
  decision: { id: string; label: string; margin: Diff; win: Diff } | null;
  kind: 'dice' | 'decisions' | 'both' | 'close' | 'invalid';
  text: string;
}

export function luckSummary(report: BranchReport, ids: { fresh: string; actual: string }): LuckSummary {
  const by = new Map(report.options.map((o) => [o.id, o]));
  const fresh = by.get(ids.fresh);
  const actual = by.get(ids.actual);
  if (!fresh || !actual || report.meta.baseline !== ids.fresh || !actual.vsBaseline) throw new Error('luckSummary: the run needs the fresh option as baseline and the actual-dice option');
  const dice = { margin: diff(actual.vsBaseline.vpMargin, true), win: diff(actual.vsBaseline.score, true, 100) };
  const alts = report.options.filter((o) => o.id !== ids.fresh && o.id !== ids.actual && o.vsBaseline);
  const best = alts.length ? alts.reduce((a, b) => (b.vsBaseline!.vpMargin.diff.mean > a.vsBaseline!.vpMargin.diff.mean ? b : a)) : null;
  const decision = best ? { id: best.id, label: best.label ?? best.id, margin: diff(best.vsBaseline!.vpMargin, true), win: diff(best.vsBaseline!.score, true, 100) } : null;
  if (fresh.summary.valid === 0 || actual.summary.valid === 0) return { dice, decision, kind: 'invalid', text: 'No verdict: the play-outs did not finish (see the errors).' };
  const luckOn = dice.margin.significant;
  const decOn = decision !== null && decision.margin.tone === 1;
  const diceText = luckOn ? `Your dice this turn were ${dice.margin.mean >= 0 ? 'better' : 'worse'} than average: ${signed(dice.margin.mean)} VP (95% CI ${signed(dice.margin.lo)}…${signed(dice.margin.hi)}).` : 'Your dice this turn were about average.';
  const decText = decision === null ? 'No alternative was tested.' : decOn ? `${decision.label} would have done better: ${signed(decision.margin.mean)} VP (95% CI ${signed(decision.margin.lo)}…${signed(decision.margin.hi)}) with the same dice.` : 'None of the tested alternatives beats the move played.';
  const kind: LuckSummary['kind'] = luckOn && decOn ? 'both' : luckOn ? 'dice' : decOn ? 'decisions' : 'close';
  return { dice, decision, kind, text: `${diceText} ${decText}` };
}
