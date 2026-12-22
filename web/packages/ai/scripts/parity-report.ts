// Markdown report from parity-games.ts JSON (PARITY-PLAN.md §3): per game Godot vs TS
// outcome, and aggregate parity with 95% intervals.
//   node scripts/parity-report.ts IN.json [IN2.json ...] > report.md
import { readFileSync } from 'node:fs';
import type { GameParity } from './parity-games.ts';

/** Clopper-Pearson exact 95% interval for k successes in n trials (bisection on the binomial tail). */
export function clopperPearson(k: number, n: number): [number, number] {
  if (n === 0) return [0, 1];
  const logC = (m: number, i: number): number => lgamma(m + 1) - lgamma(i + 1) - lgamma(m - i + 1);
  const tailGe = (p: number): number => { let s = 0; for (let i = k; i <= n; i++) s += Math.exp(logC(n, i) + i * Math.log(p) + (n - i) * Math.log1p(-p)); return s; };
  const tailLe = (p: number): number => { let s = 0; for (let i = 0; i <= k; i++) s += Math.exp(logC(n, i) + i * Math.log(p) + (n - i) * Math.log1p(-p)); return s; };
  const solve = (f: (p: number) => number, target: number, increasing: boolean): number => {
    let lo = 0;
    let hi = 1;
    for (let it = 0; it < 100; it++) {
      const mid = (lo + hi) / 2;
      if ((f(mid) < target) === increasing) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  };
  const lower = k === 0 ? 0 : solve(tailGe, 0.025, true);
  const upper = k === n ? 1 : solve(tailLe, 0.025, false);
  return [lower, upper];
}

function lgamma(x: number): number {
  // Lanczos approximation (g = 7), adequate for the interval bisection.
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  x -= 1;
  let a = c[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

const pct = (x: number): string => `${(100 * x).toFixed(1)}%`;

if (import.meta.url === `file://${process.argv[1]}`) {
  const games: GameParity[] = process.argv.slice(2).flatMap((f) => JSON.parse(readFileSync(f, 'utf8')) as GameParity[]);
  const lines: string[] = [];
  lines.push('| game | complete | final hash | VP Godot | VP TS | winner G/TS | windows used G/TS | first divergence |');
  lines.push('|---|---|---|---|---|---|---|---|');
  for (const g of games) {
    const w = (o: { winner: number } | null): string => (o === null ? '-' : o.winner === 0 ? 'draw' : `P${o.winner}`);
    lines.push(`| ${g.label.replace(/\.json(\.gz)?$/, '')} | ${g.complete ? 'yes' : `no (${g.stop.slice(0, 60)})`} | ${g.hashMatch === null ? '-' : g.hashMatch ? 'MATCH' : 'DIFFERS'} | ${g.godot.vp.join('-')} | ${g.ts?.vp.join('-') ?? '-'} | ${w(g.godot)}/${w(g.ts)} | ${g.godot.windowsUsed}/${g.ts?.windowsUsed ?? '-'} | ${g.firstDivergence === null ? '' : `#${g.firstDivergence.index}: Godot ${g.firstDivergence.godot}; TS ${g.firstDivergence.ts}`} |`);
  }
  const done = games.filter((g) => g.complete);
  const exact = done.filter((g) => g.hashMatch === true).length;
  const [lo, hi] = clopperPearson(exact, done.length);
  const sameWinner = done.filter((g) => g.ts !== null && g.ts.winner === g.godot.winner).length;
  const [wlo, whi] = clopperPearson(sameWinner, done.length);
  const vpDiff = done.map((g) => (g.ts === null ? 0 : (g.ts.vp[0] - g.ts.vp[1]) - (g.godot.vp[0] - g.godot.vp[1])));
  const meanAbs = vpDiff.reduce((s, d) => s + Math.abs(d), 0) / Math.max(1, vpDiff.length);
  const winsG = done.filter((g) => g.godot.winner === 1).length;
  const winsT = done.filter((g) => g.ts?.winner === 1).length;
  const usedG = done.reduce((s, g) => s + g.godot.windowsUsed, 0);
  const usedT = done.reduce((s, g) => s + (g.ts?.windowsUsed ?? 0), 0);
  lines.push('');
  lines.push(`| aggregate | value | 95% interval |`);
  lines.push('|---|---|---|');
  lines.push(`| games complete (TS) | ${done.length}/${games.length} | |`);
  lines.push(`| final state hash identical | ${exact}/${done.length} (${pct(exact / Math.max(1, done.length))}) | ${pct(lo)} – ${pct(hi)} (Clopper-Pearson) |`);
  lines.push(`| same winner | ${sameWinner}/${done.length} | ${pct(wlo)} – ${pct(whi)} |`);
  lines.push(`| P1 win rate Godot / TS | ${winsG}/${done.length} / ${winsT}/${done.length} | |`);
  lines.push(`| mean abs. difference of VP margin (TS − Godot) | ${meanAbs.toFixed(2)} VP | |`);
  lines.push(`| stratagem windows used Godot / TS | ${usedG} / ${usedT} | |`);
  console.log(lines.join('\n'));
}
