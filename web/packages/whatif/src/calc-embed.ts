// The what-if mounted by the Combat Calc (web/apps/calc, Play › Table › "What if…"): the calc hands
// over its live table (CalcLiveTable, built by the calc's whatif-table.mjs); this module brings
// everything else:
//   - the engine data as JSON chunks of its own (engine-data-bundled.ts) and the AI data as an asset URL;
//   - the option builder's scenario: the 40k scenario, both seats human (w40k-scenario.ts);
//   - the play-outs: AI4's driver for both seats, in a Web Worker pool (whatif-sim.ts).
// The start is the live table at the start of the active side's turn: Command phase of the
// tracker's battle round, not entered yet (calc-table.ts).
import { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { createBrowserPool } from '@w40k/sim/browser';
import { mount } from './controller.ts';
import type { MountOptions, WhatIfHandle } from './controller.ts';
import { calcTableSource } from './calc-table.ts';
import type { CalcLiveTable, CalcTableDeps } from './calc-table.ts';
import { createScenario } from './w40k-scenario.ts';
import { BUNDLED, bundledFetch, bundledJson } from './engine-data-bundled.ts';
import { writeHandoff } from './handoff.ts';
import { describeActions } from './options.ts';

/** The engine data: the bundled JSON chunks (engine-data-bundled.ts), named by URL for the worker. */
export const ENGINE_DATA_URLS = BUNDLED;
export const AI_DATA_URL = new URL('../../ai/src/data/generated/ai-data.json', import.meta.url).href;

export interface CalcWhatIfOptions {
  /** The calc's live table (whatif-table.mjs liveTableFor). */
  table: CalcLiveTable;
  /** The start's name in the source list, e.g. "Calc live table · Orks vs Custodes (round 2)". */
  label: string;
  /** Workers in the pool (default: the browser's hardware concurrency). */
  workers?: number;
  /** Session persistence (default none: the table changes as the game goes on). */
  storage?: MountOptions['storage'];
  /** "Play this branch" (default: open the game app at that state, handoff.ts). */
  onPlayBranch?: MountOptions['onPlayBranch'];
  /** Warm the pool at page idle (default true). */
  warmUp?: boolean;
}

export interface CalcWhatIf {
  handle: WhatIfHandle;
  /** calc-table.ts warnings (units with no engine datasheet, models the board does not draw, …). */
  warnings: string[];
}

let deps: Promise<CalcTableDeps> | null = null;
const calcDeps = (): Promise<CalcTableDeps> =>
  (deps ??= Promise.all([bundledJson('zones-deployment.json'), bundledJson('terrain-layouts.json')]).then(([z, l]) => ({
    zones: new DeploymentZones(z as never),
    layouts: new TerrainLayouts(l as never),
  })));

/**
 * "Play this branch": hand the state after the option to the game app (handoff.ts) in a new tab. If the record
 * cannot be written (storage full), the state is downloaded as JSON instead, as the what-if does by default.
 */
export function playInGame(startLabel: string, open: (url: string) => unknown = (u) => window.open(u, '_blank')): NonNullable<MountOptions['onPlayBranch']> {
  return (state, option) => {
    const label = `${option.label ?? option.id} · ${startLabel}`;
    try {
      const { url, stateHash } = writeHandoff(localStorage, state, label, { steps: describeActions(option.actions) });
      console.log(`[whatif] play this branch: "${label}" -> ${url} (hash ${stateHash})`);
      open(url);
    } catch (e) {
      console.warn(`[whatif] play this branch: could not hand over (${e instanceof Error ? e.message : String(e)}); downloading the state instead`);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(state)], { type: 'application/json' }));
      a.download = `whatif-${option.id}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
  };
}

/** Mount the what-if on `el` with the calc's live table as its start. */
export async function mountCalcWhatIf(el: HTMLElement, o: CalcWhatIfOptions): Promise<CalcWhatIf> {
  const [d, scenario] = await Promise.all([calcDeps(), createScenario({ policy: 'legal', dataUrl: ENGINE_DATA_URLS }, bundledFetch)]);
  const { source, warnings } = calcTableSource('calc-live', o.label, o.table, d);
  for (const w of warnings) console.warn(`[whatif] calc table: ${w}`);
  const handle = mount(el, {
    scenario,
    scenarioRef: { id: 'ai', options: { dataUrl: ENGINE_DATA_URLS, aiDataUrl: AI_DATA_URL } },
    sources: [source],
    createExecutor: () => createBrowserPool({ size: o.workers, createWorker: () => new Worker(new URL('./whatif-sim.ts', import.meta.url), { type: 'module', name: 'whatif-sim' }) }),
    storage: o.storage ?? null,
    calcDeps,
    policies: [{ id: 'ai', label: 'AI (both seats)', spec: null }],
    onPlayBranch: o.onPlayBranch ?? playInGame(o.label),
    warmUp: o.warmUp,
  });
  console.log(`[whatif] mounted on the calc live table "${o.label}" (${warnings.length} warning(s))`);
  return { handle, warnings };
}
