import '../demo/calc-tokens.css';
import '../src/whatif.css';
import { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { createBrowserPool } from '@w40k/sim/browser';
import { createMiniScenario } from '@w40k/sim/testing/mini';
import type { Scenario, ScenarioRef } from '@w40k/sim';
import { mount } from '../src/controller.ts';
import type { MountOptions } from '../src/controller.ts';
import { calcTableSource } from '../src/calc-table.ts';
import type { CalcLiveTable, CalcTableDeps } from '../src/calc-table.ts';
import type { RootSource } from '../src/sources.ts';
import { createScenario as create40k } from '../scripts/exit/scenario.ts';
import { demoSources } from './sources.ts';

// ?scenario=40k: the real 40k engine (the exit harness scenario: the engine's phases,
// random legal play, play-outs run as far as the merged engine goes) on the Combat
// Calc live tables of test/fixtures. Default: the synthetic mini game.
const params = new URLSearchParams(location.search);
const is40k = params.get('scenario') === '40k';
// &ai: the play-outs are played by AI4's AiDriver in the workers (the option builder keeps the legal-actions scenario).
const withAi = is40k && params.has('ai');
const workers = Number(params.get('workers') ?? '') || undefined;
const DATA = '/engine-data/';

const getJson = async (url: string): Promise<unknown> => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
};
let deps: Promise<CalcTableDeps> | null = null;
const calcDeps = (): Promise<CalcTableDeps> =>
  (deps ??= Promise.all([getJson(`${DATA}zones-deployment.json`), getJson(`${DATA}terrain-layouts.json`)]).then(([z, l]) => ({
    zones: new DeploymentZones(z as never),
    layouts: new TerrainLayouts(l as never),
  })));

async function setup40k(): Promise<{ scenario: Scenario; scenarioRef: ScenarioRef; sources: RootSource[] }> {
  const options = { policy: 'legal', dataUrl: DATA };
  const scenario = await create40k(options);
  const scenarioRef: ScenarioRef = withAi ? { id: 'ai', options: { dataUrl: DATA, aiDataUrl: '/ai-data/ai-data.json' } } : { id: 'exit', options };
  const d = await calcDeps();
  const sources: RootSource[] = [];
  for (const [id, label] of [
    ['calc-live-orks-vs-custodes', 'Calc live table · Orks vs Custodes'],
    ['calc-live-ironhands-vs-wolves', 'Calc live table · Iron Hands vs Space Wolves'],
  ]) {
    const t = (await getJson(`/whatif-fixtures/${id}.json`)) as CalcLiveTable;
    sources.push(calcTableSource(id, label, t, d).source);
  }
  return { scenario, scenarioRef, sources };
}

const el = document.getElementById('app') as HTMLElement;
const note = document.getElementById('whatif-demo-note');
const base: Pick<MountOptions, 'createExecutor' | 'storage' | 'calcDeps' | 'warmUp'> = {
  // ?nowarm: no pool warm-up before the first Run (to measure the cold first shards).
  warmUp: !params.has('nowarm'),
  createExecutor: () => createBrowserPool({ size: workers, createWorker: () => new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' }) }),
  storage: params.has('fresh') ? null : localStorage,
  calcDeps,
};
let handle;
if (is40k) {
  if (note) note.textContent = withAi
    ? 'What-if on the 40k engine, played by the AI (AI4\'s driver, both seats) in Web Workers: Combat Calc live tables as starts; play-outs run as far as the merged engine phases go (where each stops is listed).'
    : 'What-if on the 40k engine: Combat Calc live tables as starts; play-outs use random legal play and run as far as the merged engine phases go (where each stops is listed).';
  el.textContent = 'Loading the engine data…';
  const s = await setup40k();
  handle = mount(el, { ...base, ...s, defaultN: withAi ? 20 : 50, policies: [withAi ? { id: 'ai', label: 'AI (both seats)', spec: null } : { id: 'legal', label: 'Random legal play', spec: null }] });
} else {
  const scenario = createMiniScenario();
  handle = mount(el, {
    ...base,
    scenario,
    scenarioRef: { id: 'mini' },
    sources: demoSources(scenario),
    policies: [
      { id: 'random', label: 'Random play', spec: 'random' },
      { id: 'greedy', label: 'Greedy play', spec: 'greedy' },
      { id: 'mixed', label: 'You greedy, they random', spec: { '1': 'greedy', '2': 'random' } },
    ],
  });
}
(window as unknown as { __whatif: unknown }).__whatif = handle;
