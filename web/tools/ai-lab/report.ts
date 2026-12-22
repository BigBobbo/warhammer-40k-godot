// The aggregation run_ai_benchmark.sh does after its games (its embedded Python,
// 40k/tests/run_ai_benchmark.sh:153-199), ported 1:1: <base>.json + <base>.md with
// the same keys, rounding and table.
//   node web/tools/ai-lab/report.ts <report_base> <result.json> [...]
import { readFileSync, writeFileSync } from 'node:fs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot JSON (results, records, bundles)
type Dict = { [key: string]: any };

/**
 * Python round(x, n) for a float: the EXACT binary value rounded to n decimals, ties
 * (only when the exact value is a half) to even. JS toFixed also works on the exact
 * value but breaks ties upward, so ties are detected from the exact expansion.
 */
export function pyRound(x: number, n: number): number {
  if (!Number.isFinite(x)) return x;
  const exact = Math.abs(x).toFixed(Math.min(100, n + 60));
  const dot = exact.indexOf('.');
  const tail = exact.slice(dot + 1 + n);
  const up = Number(Math.abs(x).toFixed(n));
  if (/^50*$/.test(tail)) {
    const kept = exact.slice(0, dot + 1 + n).replace('.', '');
    const lastEven = Number(kept.at(-1)) % 2 === 0;
    const down = Number(exact.slice(0, n === 0 ? dot : dot + 1 + n));
    return Math.sign(x) * (lastEven ? down : up);
  }
  return Math.sign(x) * up;
}

/** Python's str() of a value in the md table (None, True, numbers as Python prints them). */
function py(v: unknown): string {
  if (v === undefined || v === null) return 'None';
  if (v === true) return 'True';
  if (v === false) return 'False';
  return String(v);
}

/** Per-game objects whose wall_seconds was written as an int (Python then rounds and prints an int). */
const INT_WALL = new WeakSet<object>();

/** json.load: also notes whether wall_seconds was an int in the text (JSON.parse source access). */
export function loadGames(paths: readonly string[]): Dict[] {
  return paths.map((p) => {
    try {
      let intWall = false;
      const g = JSON.parse(readFileSync(p, 'utf8'), function (this: Dict, k: string, v: unknown, c?: { source?: string }) {
        if (k === 'wall_seconds' && typeof v === 'number' && c?.source !== undefined && !/[.eE]/.test(c.source)) intWall = true;
        return v;
      } as never);
      if (intWall && g !== null && typeof g === 'object') INT_WALL.add(g);
      return g;
    } catch (e) {
      return { status: 'missing', note: String((e as Error).message), path: p };
    }
  });
}

export function buildSummary(games: readonly Dict[]): Dict {
  const completed = games.filter((g) => g.status === 'completed');
  const stalled = games.filter((g) => ['stalled', 'error', 'missing'].includes(g.status));
  const p1Wins = completed.filter((g) => g.winner === 1).length;
  const p2Wins = completed.filter((g) => g.winner === 2).length;
  const draws = completed.filter((g) => g.winner === 0).length;
  const diffs = completed.map((g) => Number(g.vp_diff_p2_minus_p1 ?? 0));
  const avgDiff = diffs.length > 0 ? diffs.reduce((a, b) => a + b, 0) / diffs.length : 0.0;
  return {
    games: games.length, completed: completed.length, stalled_or_error: stalled.length,
    p1_wins: p1Wins, p2_wins: p2Wins, draws,
    avg_vp_diff_p2_minus_p1: pyRound(avgDiff, 2),
    per_game: games.map((g) => {
      const e = {
        seed: g.seed ?? null, status: g.status ?? null, winner: g.winner ?? null,
        vp_p1: g.vp?.player1?.total ?? null, vp_p2: g.vp?.player2?.total ?? null,
        rounds: g.battle_round ?? null, actions: g.actions_taken ?? null,
        wall_seconds: pyRound(Number(g.wall_seconds ?? 0), 1), note: g.note ?? '',
      };
      // round(int, 1) is an int; a missing value is the int 0.
      if (INT_WALL.has(g) || g.wall_seconds === undefined) INT_WALL.add(e);
      return e;
    }),
  };
}

export function summaryMarkdown(s: Dict): string[] {
  const lines = ['# AI benchmark report', '',
    `Games: ${s.games} (completed ${s.completed}, stalled/error ${s.stalled_or_error})`,
    `P1 wins: ${s.p1_wins}  P2 wins: ${s.p2_wins}  Draws: ${s.draws}`,
    `Avg VP diff (P2-P1): ${pyNum(s.avg_vp_diff_p2_minus_p1)}`, '',
    '| seed | status | winner | VP P1 | VP P2 | rounds | actions | wall s | note |',
    '|---|---|---|---|---|---|---|---|---|'];
  for (const g of s.per_game as Dict[]) {
    lines.push(`| ${py(g.seed)} | ${py(g.status)} | ${py(g.winner)} | ${py(g.vp_p1)} | ${py(g.vp_p2)} | ${py(g.rounds)} | ${py(g.actions)} | ${INT_WALL.has(g) ? String(g.wall_seconds) : pyNum(g.wall_seconds)} | ${py(g.note)} |`);
  }
  return lines;
}

/** Python prints a float with a '.' (0.0, 2.5); round() of a float stays a float. */
function pyNum(v: number): string {
  return Number.isInteger(v) ? `${v}.0` : String(v);
}

export function writeReport(base: string, paths: readonly string[]): Dict {
  const summary = buildSummary(loadGames(paths));
  // json.dump(indent=2): Python separators match JSON.stringify(.., 2) except floats: avg / wall_seconds keep a '.0'.
  writeFileSync(`${base}.json`, pyJson(summary, 0));
  const lines = summaryMarkdown(summary);
  writeFileSync(`${base}.md`, `${lines.join('\n')}\n`);
  console.log();
  console.log(lines.join('\n'));
  console.log(`\nreport: ${base}.md`);
  return summary;
}

const FLOAT_KEYS = new Set(['avg_vp_diff_p2_minus_p1', 'wall_seconds']);

/** json.dump(obj, indent=2) for this summary (float fields printed as Python floats). */
function pyJson(v: unknown, depth: number, key = '', parent: object | null = null): string {
  const pad = '  '.repeat(depth + 1);
  const end = '  '.repeat(depth);
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number') return FLOAT_KEYS.has(key) && !(parent !== null && INT_WALL.has(parent)) ? pyNum(v) : JSON.stringify(v);
  if (typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return v.length === 0 ? '[]' : `[\n${v.map((x) => pad + pyJson(x, depth + 1)).join(',\n')}\n${end}]`;
  const ks = Object.keys(v as Dict);
  return ks.length === 0 ? '{}' : `{\n${ks.map((k) => `${pad}${JSON.stringify(k)}: ${pyJson((v as Dict)[k], depth + 1, k, v as object)}`).join(',\n')}\n${end}}`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [base, ...paths] = process.argv.slice(2);
  if (base === undefined) {
    console.error('usage: node report.ts <report_base> <result.json> [...]');
    process.exit(1);
  }
  writeReport(base, paths);
}
