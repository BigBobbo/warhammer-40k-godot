// Exit harness analysis: outcomes, where every play-out stopped, the furthest point reached.
import { phaseName } from '@w40k/engine/state';
import type { BranchReport, PlayoutResult } from '@w40k/sim';

/** Ordering key of (round, phase): battle phases are ints 6..11 in game order. */
export const pointKey = (round: number, phase: number): number => round * 100 + phase;
export const pointLabel = (round: number, phase: number): string => `R${round} ${phaseName(phase) ?? phase}`;

export interface StopGroup {
  stop: string;
  at: string;
  reason: string;
  count: number;
}

/** Group play-outs by how and where they stopped (error text cut at the first line / 160 chars). */
export function stopGroups(results: readonly PlayoutResult[]): StopGroup[] {
  const m = new Map<string, StopGroup>();
  for (const r of results) {
    const reason = (r.error ?? '').split('\n')[0].slice(0, 160);
    const at = pointLabel(r.round, r.phase);
    const k = `${r.stop}|${at}|${reason}`;
    const g = m.get(k) ?? { stop: r.stop, at, reason, count: 0 };
    g.count += 1;
    m.set(k, g);
  }
  return [...m.values()].sort((a, b) => b.count - a.count || (a.at < b.at ? -1 : 1));
}

export function furthest(results: readonly PlayoutResult[]): { round: number; phase: number; label: string; actions: number } {
  let best = results[0];
  for (const r of results) if (pointKey(r.round, r.phase) > pointKey(best.round, best.phase) || (pointKey(r.round, r.phase) === pointKey(best.round, best.phase) && r.actions > best.actions)) best = r;
  return { round: best.round, phase: best.phase, label: pointLabel(best.round, best.phase), actions: best.actions };
}

export interface RootRun {
  root: string;
  where: string;
  report: BranchReport;
  seconds: number;
  workers: number;
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

export function markdown(runs: readonly RootRun[], title: string): string {
  const lines: string[] = [`## ${title}`, ''];
  for (const run of runs) {
    const all = run.report.options.flatMap((o) => o.results ?? []);
    const f = furthest(all);
    const n = all.length;
    lines.push(`### ${run.root} — ${run.report.options.length} options × ${run.report.meta.seeds.length} play-outs`, '');
    lines.push(`Turn start: ${run.where}. Furthest point reached: **${f.label}** (${f.actions} actions). ${n} play-outs in ${run.seconds.toFixed(2)} s with ${run.workers} worker(s): ${(n / run.seconds).toFixed(0)} play-outs/s, ${(n / run.seconds / run.workers).toFixed(0)} per worker.`, '');
    lines.push('| option | valid | win | VP margin (p10–p90) | you lose / they lose (pts) |', '|---|---|---|---|---|');
    for (const o of run.report.options) {
      const v = o.view;
      lines.push(`| ${o.label ?? o.id} | ${o.summary.valid}/${o.summary.n} | ${o.summary.valid ? `${pct(v.win.p)} [${pct(v.win.ci95[0])}–${pct(v.win.ci95[1])}]` : '—'} | ${o.summary.valid ? `${v.vpMargin.mean.toFixed(1)} (${v.vpMargin.p10.toFixed(0)}–${v.vpMargin.p90.toFixed(0)})` : '—'} | ${o.summary.valid ? `${v.pointsLostFor.mean.toFixed(0)} / ${v.pointsLostAgainst.mean.toFixed(0)}` : '—'} |`);
    }
    lines.push('', '| where play-outs stopped | stop | count | reason |', '|---|---|---|---|');
    for (const g of stopGroups(all)) lines.push(`| ${g.at} | ${g.stop} | ${g.count} | ${g.reason.replace(/\|/g, '\\|')} |`);
    lines.push('');
  }
  return lines.join('\n');
}
