import '../demo/calc-tokens.css';
import '../src/whatif.css';
import { createBrowserPool } from '@w40k/sim/browser';
import { createMiniScenario } from '@w40k/sim/testing/mini';
import { mount } from '../src/controller.ts';
import { demoSources } from './sources.ts';

const scenario = createMiniScenario();
const params = new URLSearchParams(location.search);
const workers = Number(params.get('workers') ?? '') || undefined;
const el = document.getElementById('app') as HTMLElement;
const handle = mount(el, {
  scenario,
  scenarioRef: { id: 'mini' },
  sources: demoSources(scenario),
  createExecutor: () => createBrowserPool({ size: workers, createWorker: () => new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' }) }),
  policies: [
    { id: 'random', label: 'Random play', spec: 'random' },
    { id: 'greedy', label: 'Greedy play', spec: 'greedy' },
    { id: 'mixed', label: 'You greedy, they random', spec: { '1': 'greedy', '2': 'random' } },
  ],
  storage: params.has('fresh') ? null : localStorage,
});
(window as unknown as { __whatif: unknown }).__whatif = handle;
