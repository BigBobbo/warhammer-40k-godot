// Per-play-out cost of a what-if root, single core, in process (coordinator 2026-12-23: why does
// one round from the g20 mid-game start cost 3-4x the Iron Hands calc root?).
//
//   node [--cpu-prof --cpu-prof-dir=DIR] scripts/root-cost.ts --root g20|orks-vs-custodes|ironhands-vs-wolves
//        [--session <e2e-midgame session json, for g20>] [--n 24] [--options all|0|1|2] [--trace]
//        [--profile faithful|fixed] [--horizon N]   (a calc root: its rules profile, as the exit harness; the round to stop after)
//
// Roots: g20 = the e2e-midgame session (bundle start point, its options, seeds and horizon); a calc
// root = the exit harness's (exitRoot on the legal scenario, seeds base 1, the default horizon).
// Prints the root's size (units / models alive per side, in reserves, attached), ms per play-out
// (median / p90 / max, the share of the slowest 10%) and, with --trace (a second, traced pass; the
// same games), actions per play-out by phase. Policy: ai. Changes nothing in the engine.

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import type { State } from '@w40k/engine/core';
import { phaseName } from '@w40k/engine/state';
import { resolveSeeds, runPlayoutState } from '@w40k/sim';
import type { BranchReport, Choice } from '@w40k/sim';
import { bundleStateAt, bundleTimeline } from '../src/bundle.ts';
import { effectiveHorizon } from '../src/render.ts';
import { DEFAULT_HORIZON } from '../src/session.ts';
import type { CalcLiveTable } from '../src/calc-table.ts';
import { createScenario } from './exit/scenario.ts';
import { EXIT_FIXTURES, exitRoot } from './exit/roots.ts';
import type { RootProfile } from './exit/roots.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const rootId = arg('root', 'g20');
const n = Number(arg('n', '24'));
const scenario = await createScenario({ policy: 'ai' });

let root: State;
let options: Choice[];
let seeds: number[];
let untilRound: number | undefined;
let where: string;
if (rootId === 'g20') {
  const S = JSON.parse(readFileSync(resolve(arg('session', join(web, 'test-results', 'whatif', 'whatif-midgame-session.json'))), 'utf8')) as {
    bundle: string; point: string; options: Choice[]; run: { untilRound: number | null }; report: BranchReport;
  };
  const b = JSON.parse(gunzipSync(readFileSync(S.bundle)).toString());
  const pt = bundleTimeline(b).find((p) => p.label.startsWith(S.point));
  if (!pt) throw new Error(`no timeline point "${S.point}"`);
  root = bundleStateAt(b, pt.index);
  options = S.options;
  seeds = S.report.meta.seeds;
  untilRound = effectiveHorizon(S.run.untilRound ?? null, Number(root.meta.battle_round)) ?? undefined;
  where = pt.label;
} else {
  if (!(EXIT_FIXTURES as readonly string[]).includes(rootId)) throw new Error(`--root must be g20 or one of ${EXIT_FIXTURES.join(', ')}`);
  const generated = fileURLToPath(new URL('./generated/', import.meta.resolve('@w40k/engine/data')));
  const gen = (f: string) => JSON.parse(readFileSync(join(generated, f), 'utf8'));
  const deps = { zones: new DeploymentZones(gen('zones-deployment.json')), layouts: new TerrainLayouts(gen('terrain-layouts.json')) };
  const table = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(join(here, '..', 'test', 'fixtures', `calc-live-${rootId}.json.gz`))))) as CalcLiveTable;
  const profile = arg('profile', 'faithful') as RootProfile;
  const r = exitRoot(rootId, table, deps, await createScenario({ policy: 'legal' }), 1, profile);
  root = r.state;
  options = r.options;
  seeds = resolveSeeds({ base: 1 }, n);
  untilRound = effectiveHorizon(process.argv.includes('--horizon') ? Number(arg('horizon', '1')) : DEFAULT_HORIZON, Number(root.meta.battle_round)) ?? undefined;
  where = `${r.where}, profile ${profile}`;
}
const startPhase = rootId !== 'g20';
const which = arg('options', 'all');
const picked = which === 'all' ? options : [options[Number(which)]];

// Root size.
type U = { owner?: number; status?: number; attached_to?: unknown; models?: Array<{ alive?: boolean }> };
const units = Object.values(root.units as Record<string, U>);
const side = (p: number) => {
  const mine = units.filter((u) => Number(u.owner) === p);
  const alive = mine.filter((u) => (u.models ?? []).some((m) => m.alive !== false));
  return {
    units: alive.length,
    models: alive.reduce((a, u) => a + (u.models ?? []).filter((m) => m.alive !== false).length, 0),
    reserves: alive.filter((u) => u.status === 7).length,
    attached: alive.filter((u) => typeof u.attached_to === 'string' && u.attached_to !== '').length,
  };
};
console.log(`root ${rootId} @ ${where} (horizon: end of round ${untilRound ?? 'game'}): P1 ${JSON.stringify(side(1))}, P2 ${JSON.stringify(side(2))}`);

const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const all: number[] = [];
for (const opt of picked) {
  const ms: number[] = [];
  const acts: number[] = [];
  for (let k = 0; k < n; k++) {
    const t0 = performance.now();
    const { result } = runPlayoutState(scenario, root, opt, seeds[k], k, undefined, { untilRound, startPhase });
    ms.push(performance.now() - t0);
    acts.push(result.actions);
  }
  all.push(...ms);
  const top = [...ms].sort((a, b) => b - a).slice(0, Math.max(1, Math.round(ms.length / 10)));
  const sum = ms.reduce((a, b) => a + b, 0);
  console.log(`  ${(opt.label ?? opt.id).slice(0, 40).padEnd(40)} ms/play-out mean ${(sum / n).toFixed(0)} median ${q(ms, 0.5).toFixed(0)} p90 ${q(ms, 0.9).toFixed(0)} max ${Math.max(...ms).toFixed(0)} min ${Math.min(...ms).toFixed(0)}; slowest 10% = ${((100 * top.reduce((a, b) => a + b, 0)) / sum).toFixed(0)}% of the time; actions mean ${(acts.reduce((a, b) => a + b, 0) / n).toFixed(0)} max ${Math.max(...acts)}`);
  console.log(`    ms: ${JSON.stringify(ms.map((x) => Math.round(x)))}`);
}
const sumAll = all.reduce((a, b) => a + b, 0);
console.log(`  ALL ${all.length} play-outs: mean ${(sumAll / all.length).toFixed(0)} median ${q(all, 0.5).toFixed(0)} p90 ${q(all, 0.9).toFixed(0)} max ${Math.max(...all).toFixed(0)} ms`);

if (process.argv.includes('--trace')) {
  // Actions per play-out by phase (and the most frequent action types): the same games, traced.
  const byPhase = new Map<string, number>();
  const byType = new Map<string, number>();
  let plays = 0;
  for (const opt of picked) {
    for (let k = 0; k < n; k++) {
      const { result } = runPlayoutState(scenario, root, opt, seeds[k], k, undefined, { untilRound, startPhase, trace: true });
      plays++;
      for (const t of result.trace ?? []) {
        const ph = `R${t.round} P${t.player} ${phaseName(t.phase) ?? t.phase}`;
        byPhase.set(ph, (byPhase.get(ph) ?? 0) + 1);
        byType.set(String(t.action.type), (byType.get(String(t.action.type)) ?? 0) + 1);
      }
    }
  }
  const fmt = (m: Map<string, number>, top: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, v]) => `${k} ${(v / plays).toFixed(1)}`).join(' · ');
  console.log(`  dispatched actions per play-out by phase: ${fmt(byPhase, 20)}`);
  console.log(`  by type: ${fmt(byType, 15)}`);
}
