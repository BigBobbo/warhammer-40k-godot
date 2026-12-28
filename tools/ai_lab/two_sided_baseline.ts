// Two-sided AI-vs-AI baseline on the Node runner: every matchup is played from both seats.
//
// A PAIR is one seed + one board (layout + the two Force Dispositions, which belong to the SEATS),
// played twice with the armies swapped. The pair mean cancels first turn, board side and the seat's
// primary mission, so what is left is the army. Boards rotate with the seed over all 15 disposition
// pairings, so no result rests on one mission.
//
// Games play the rules a NEW game in the app plays (--bench-rules-profile=fixed). run_lanes.py /
// run_paired.py do not pass that flag: a season made with them is Godot-faithful, and every AI fix
// behind the defect switch does nothing in it.
//
// Usage (repo root, after `cd web && npm ci`):
//   node tools/ai_lab/two_sided_baseline.ts --out=<dir> [--pairs=100] [--seed-base=20001]
//        [--matchups=orks-custodes,...] [--lanes=<cores>] [--rules=fixed[,-ID][,+ID]] [--shard=i/n] [--a-profile=<file>]
// Resumable: finished games in <dir> are kept, but only if they were played by the same commit and rules.
// Writes <dir>/games/*.json (one result per game), <dir>/summary.json and <dir>/summary.md.
import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type Dict = { [k: string]: any };

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const opt = (n: string, d: string): string => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;

/** [first army is P1, first army is P2] */
const MATCHUPS: { [id: string]: [string, string] } = {
  'orks-custodes': ['asym_orks_custodes_2000_predeploy', 'asym_2000_predeploy'],
  'orks-marines': ['orks_sm_2000_predeploy', 'sm_orks_2000_predeploy'],
  'orks-wolves': ['orks_sw_2000_predeploy', 'sw_orks_2000_predeploy'],
  'custodes-marines': ['custodes_sm_2000_predeploy', 'sm_custodes_2000_predeploy'],
  'custodes-wolves': ['custodes_sw_2000_predeploy', 'sw_custodes_2000_predeploy'],
  'marines-wolves': ['sm_sw_2000_predeploy', 'sw_sm_2000_predeploy'],
};
const D = ['take_and_hold', 'purge_the_foe', 'disruption', 'priority_assets', 'reconnaissance'];

/** The 15 pairings with their first layout, as TerrainManager names the files (either order on disk). */
function boards(): { layout: string; dispositions: string }[] {
  const out: { layout: string; dispositions: string }[] = [];
  for (let i = 0; i < D.length; i++) {
    for (let j = i; j < D.length; j++) {
      const names = i === j ? [`${D[i]}_mirror_1`, `${D[i]}_vs_${D[i]}_1`] : [`${D[i]}_vs_${D[j]}_1`, `${D[j]}_vs_${D[i]}_1`];
      const layout = names.find((n) => existsSync(join(REPO, '40k', 'terrain_layouts', `${n}.json`)));
      if (layout === undefined) throw new Error(`no layout for ${D[i]} / ${D[j]}`);
      const [a, b] = layout.startsWith(`${D[j]}_vs_`) ? [D[j], D[i]] : [D[i], D[j]];
      out.push({ layout, dispositions: `${a},${b}` });
    }
  }
  return out;
}

const mean = (x: number[]): number => x.reduce((a, b) => a + b, 0) / x.length;
const se = (x: number[]): number => (x.length < 2 ? NaN : Math.sqrt(x.reduce((a, b) => a + (b - mean(x)) ** 2, 0) / (x.length - 1) / x.length));
const r1 = (x: number): number => Math.round(x * 10) / 10;

interface Job { matchup: string; seed: number; seat: 1 | 2; fixture: string; layout: string; dispositions: string; path: string }

async function main(): Promise<void> {
  const outDir = resolve(opt('out', ''));
  if (opt('out', '') === '') throw new Error('--out=<dir> is required');
  const pairs = Number(opt('pairs', '100'));
  const seedBase = Number(opt('seed-base', '20001'));
  const ruleset = opt('rules', 'fixed');
  // --a-profile=<file>: an AI profile (parameter values) for army A only, in either seat.
  const aProfile = opt('a-profile', '') === '' ? '' : resolve(opt('a-profile', ''));
  const lanes = Number(opt('lanes', String(availableParallelism())));
  const [shard, shards] = opt('shard', '1/1').split('/').map(Number);
  const ids = opt('matchups', Object.keys(MATCHUPS).join(',')).split(',');
  for (const id of ids) if (!(id in MATCHUPS)) throw new Error(`unknown matchup ${id}`);
  // Only what changes a game counts as dirty: docs and this script do not.
  const git = (...a: string[]): string => execFileSync('git', ['-C', REPO, ...a], { encoding: 'utf8' }).trim();
  const dirty = git('status', '--porcelain', '--', 'web/packages', 'web/tools/ai-lab', '40k/terrain_layouts', '40k/tools/parity/fixtures', '40k/tests/saves', '40k/data') !== '';
  const sha = git('rev-parse', '--short=10', 'HEAD') + (dirty ? '-dirty' : '');

  const rules = aProfile === '' ? ruleset : `${ruleset} A=${createHash('sha256').update(readFileSync(aProfile)).digest('hex').slice(0, 10)}`;
  const games = join(outDir, 'games');
  mkdirSync(games, { recursive: true });
  const B = boards();
  const jobs: Job[] = [];
  // Seed first, then matchup: an interrupted run still has every matchup.
  for (let k = 0; k < pairs; k++) {
    for (const m of ids) for (const seat of [1, 2] as const) {
      const seed = seedBase + k;
      jobs.push({ matchup: m, seed, seat, fixture: MATCHUPS[m]![seat - 1]!, ...B[k % B.length]!, path: join(games, `${m}-${seed}-p${seat}.json`) });
    }
  }
  const load = (j: Job): Dict | null => {
    if (!existsSync(j.path)) return null;
    const g = JSON.parse(readFileSync(j.path, 'utf8'));
    if (g.sha !== sha || g.rules !== rules || g.layout !== j.layout) throw new Error(`${j.path} is from ${g.sha} / ${g.rules}, this run is ${sha} / ${rules}: use a new --out`);
    return g;
  };

  const todo = jobs.filter((j, i) => Math.floor(i / 2) % shards! === shard! - 1 && load(j) === null);
  const t0 = Date.now();
  let done = 0;
  const play = (j: Job): Promise<void> => new Promise((ok) => {
    const raw = `${j.path}.raw.json`;
    const child = spawn(process.execPath, [join(REPO, 'web', 'tools', 'ai-lab', 'bench-game.ts'), '--ai-benchmark',
      `--bench-fixture=${j.fixture}`, `--bench-seed=${j.seed}`, '--bench-11e', `--bench-dispositions=${j.dispositions}`,
      `--bench-layout=${j.layout}`, `--bench-rules-profile=${ruleset}`, ...(aProfile === '' ? [] : [`--bench-p${j.seat}-profile=${aProfile}`]), '--bench-max-seconds=600', `--bench-out=${raw}`], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('close', (code) => {
      const r: Dict = existsSync(raw) ? JSON.parse(readFileSync(raw, 'utf8')) : { status: 'error', note: `exit ${code}: ${err}` };
      const rec = raw.replace(/\.json$/, '.record.json');
      const me = j.seat, foe = 3 - j.seat;
      const vp = (p: number): Dict => r.vp?.[`player${p}`] ?? {};
      writeFileSync(j.path, JSON.stringify({
        sha, rules, matchup: j.matchup, seed: j.seed, seat: me, layout: j.layout, dispositions: j.dispositions,
        status: r.status, note: r.note ?? '', round: r.battle_round, seconds: r.wall_seconds,
        a: { ...vp(me), lost: r.material_end?.[me] }, b: { ...vp(foe), lost: r.material_end?.[foe] },
      }));
      for (const f of [raw, rec]) rmSync(f, { force: true });
      if (++done % 20 === 0 || done === todo.length) console.log(`${done}/${todo.length} games, ${Math.round((Date.now() - t0) / 1000)} s`);
      ok();
    });
  });
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(lanes, todo.length) }, async () => { while (next < todo.length) await play(todo[next++]!); }));

  // Summary over every finished pair of this configuration.
  const summary: Dict = { sha, rules, seed_base: seedBase, pairs_asked: pairs, matchups: {} };
  const md = [`# Two-sided AI baseline (${sha}, rules ${rules})`, '',
    `Seeds from ${seedBase}. A = the first army. Each pair is one seed and board with the armies swapped; +/- is the standard error over pairs.`,
    'Points are not even in every matchup: the Orks list is 2280 against Marines / Wolves (1975 against Custodes), Custodes 1850 against Marines / Wolves (2000 against Orks), Marines 1980, Wolves 2000. Read a row against the same row of another build, not as army balance.', '',
    '| matchup (A - B) | pairs | A wins / draws / B wins | VP margin A-B | primary A / B | secondary A / B | points lost A / B |', '|---|---|---|---|---|---|---|'];
  const failed: string[] = [];
  for (const m of ids) {
    const byPair: Dict[][] = [];
    for (let i = 0; i < jobs.length; i += 2) {
      if (jobs[i]!.matchup !== m) continue;
      const pair = [load(jobs[i]!), load(jobs[i + 1]!)];
      for (const g of pair) if (g && g.status !== 'completed') failed.push(`${m} seed ${g.seed} seat ${g.seat}: ${g.status} ${String(g.note).slice(0, 160)}`);
      if (pair.every((g) => g?.status === 'completed')) byPair.push(pair as Dict[]);
    }
    if (byPair.length === 0) continue;
    const all = byPair.flat();
    const pairMean = (f: (g: Dict) => number): number[] => byPair.map((p) => mean(p.map(f)));
    const margin = pairMean((g) => g.a.total - g.b.total);
    const row: Dict = {
      pairs: byPair.length, a_wins: all.filter((g) => g.a.total > g.b.total).length, draws: all.filter((g) => g.a.total === g.b.total).length,
      b_wins: all.filter((g) => g.a.total < g.b.total).length, margin: r1(mean(margin)), margin_se: r1(se(margin)),
    };
    for (const s of ['a', 'b']) for (const k of ['primary', 'secondary', 'lost']) row[`${s}_${k}`] = r1(mean(all.map((g) => Number(g[s][k] ?? 0))));
    for (const k of ['primary']) { const x = pairMean((g) => g.a[k]); row[`a_${k}_se`] = r1(se(x)); }
    summary.matchups[m] = row;
    md.push(`| ${m} | ${row.pairs} | ${row.a_wins} / ${row.draws} / ${row.b_wins} | ${row.margin} +/- ${row.margin_se} | ${row.a_primary} / ${row.b_primary} | ${row.a_secondary} / ${row.b_secondary} | ${row.a_lost} / ${row.b_lost} |`);
  }
  summary.failed = failed;
  md.push('', failed.length === 0 ? 'Every game played completed.' : `**${failed.length} game(s) did not complete** (their pairs are left out):\n\n${failed.map((f) => `- ${f}`).join('\n')}`);
  if (shards === 1) {
    writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
    writeFileSync(join(outDir, 'summary.md'), md.join('\n') + '\n');
  }
  console.log(md.join('\n'));
}

await main();
