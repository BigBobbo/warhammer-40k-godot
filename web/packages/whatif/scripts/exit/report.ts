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
  /** Play-out seeds that stopped this way (the first few, to reproduce one). */
  seeds: number[];
  count: number;
}

/** Group play-outs by how and where they stopped (error text cut at the first line / 160 chars). */
export function stopGroups(results: readonly PlayoutResult[]): StopGroup[] {
  const m = new Map<string, StopGroup>();
  for (const r of results) {
    const reason = (r.error ?? '').split('\n')[0].slice(0, 160);
    const at = pointLabel(r.round, r.phase);
    const k = `${r.stop}|${at}|${reason}`;
    const g = m.get(k) ?? { stop: r.stop, at, reason, count: 0, seeds: [] };
    g.count += 1;
    if (g.seeds.length < 5 && !g.seeds.includes(r.seed)) g.seeds.push(r.seed);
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
    lines.push(`Turn start: ${run.where}. Furthest point reached: **${f.label}** (${f.actions} actions). ${n} play-outs in ${run.seconds.toFixed(2)} s with ${run.workers} worker(s): ${(n / run.seconds).toFixed(2)} play-outs/s, ${(n / run.seconds / run.workers).toFixed(2)} per worker.`, '');
    const horizon = run.report.options.some((o) => (o.summary.stops.horizon ?? 0) > 0);
    lines.push(
      horizon
        ? `Player ${run.report.meta.perspective}'s side. Figures over valid play-outs: stop "game_end", or "horizon" (stopped after the horizon round: VP, points and the VP leader at that point). Play-outs that stopped on an error or got stuck are excluded and listed below.`
        : `Player ${run.report.meta.perspective}'s side. Figures over finished games only (stop "game_end"; no horizon was set, so no "horizon" stops): play-outs that stopped on an error or got stuck are excluded and listed below.`,
      '',
    );
    lines.push('| option | valid / run (game end or horizon) | win (95% CI; at a horizon: VP leader) | VP margin mean [95% CI] (p10–p90) | pts lost / killed, mean [95% CI] | vs baseline, VP margin (paired) |', '|---|---|---|---|---|---|');
    for (const o of run.report.options) {
      const v = o.view;
      const ok = o.summary.valid > 0;
      const ci = (d: { mean: number; ci95: [number, number] }, k = 1) => `${d.mean.toFixed(k)} [${d.ci95[0].toFixed(k)}…${d.ci95[1].toFixed(k)}]`;
      const vs = o.vsBaseline?.vpMargin;
      lines.push(
        `| ${o.label ?? o.id} | ${o.summary.valid}/${o.summary.n} | ${ok ? `${pct(v.win.p)} [${pct(v.win.ci95[0])}–${pct(v.win.ci95[1])}]` : '—'} | ${ok ? `${ci(v.vpMargin)} (${v.vpMargin.p10.toFixed(0)}–${v.vpMargin.p90.toFixed(0)})` : '—'} | ${ok ? `${ci(v.pointsLostFor, 0)} / ${ci(v.pointsLostAgainst, 0)}` : '—'} | ${vs && vs.n > 1 ? `${ci(vs.diff)} over ${vs.n} seeds both finished` : 'baseline'} |`,
      );
    }
    lines.push('', '| where play-outs stopped | stop | count | reason | seeds (first 5) |', '|---|---|---|---|---|');
    for (const g of stopGroups(all)) lines.push(`| ${g.at} | ${g.stop} | ${g.count} | ${g.reason.replace(/\|/g, '\\|')} | ${g.seeds.join(', ')} |`);
    lines.push('');
  }
  return lines.join('\n');
}
