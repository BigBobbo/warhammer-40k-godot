// game-test/host: the ENGINE-ONLY TEST HOST (plan Phase 7). Not a player board
// and not to grow into one (the player board is @w40k/board / web/apps/game,
// which install the same window.__game over their own session). It exists so
// the scenario runner has a page with real engine states before those land,
// and stays for engine-level runs afterwards: a scenario's fixture
// (?scenario=<id>, from scenarios/) or a bare fixture
// (?fixture=<save name>&phase=<n>&seed=<n>) loaded through the engine's
// loadSave, played through the engine pipeline, drawn as a plain SVG + HUD.

import { installGameTestApi } from '../src/api.ts';
import type { Dict } from '../src/api.ts';
import { fetchEngineData, loadSaveInBrowser } from '../src/browser.ts';
import { startScenarioGame } from '../src/scenario.ts';
import type { Scenario } from '../src/scenario.ts';
import type { EngineHost } from '../src/engine-host.ts';
import { renderBoard, renderHud } from './render.ts';

const q = new URLSearchParams(location.search);
const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

async function scenarioFromQuery(): Promise<Scenario> {
  const id = q.get('scenario');
  if (id) {
    const r = await fetch(`./scenarios/${encodeURIComponent(id)}.json`);
    if (!r.ok) throw new Error(`scenario ${id}: HTTP ${r.status}`);
    return (await r.json()) as Scenario;
  }
  const fixture = q.get('fixture');
  if (!fixture) throw new Error('give ?scenario=<id> or ?fixture=<save name>');
  const s: Scenario = { id: `fixture:${fixture}`, fixture, steps: [] };
  if (q.has('phase')) s.transition_to_phase = Number(q.get('phase'));
  if (q.has('seed')) s.rng_seed = Number(q.get('seed'));
  if (q.get('disable_ai') !== 'false') s.disable_ai = true;
  return s;
}

let renderQueued = false;
let host: EngineHost;
let api: ReturnType<typeof installGameTestApi> | undefined;

function render(): void {
  renderQueued = false;
  const state = host.getState();
  const sel = host.selectedUnit!();
  $('board-wrap').innerHTML = renderBoard(state, sel);
  let offers: Dict[] = [];
  try {
    offers = host.availableActions!();
  } catch (e) {
    api?.log('error', `availableActions threw: ${(e as Error).message}`, 'engine');
  }
  $('hud').innerHTML = renderHud(state, sel, offers, api?.lastResult() ?? null, api?.errors().length ?? 0);
  for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('#actions button.offer'))) {
    b.onclick = () => {
      api?.dispatch(offers[Number(b.dataset.index)]);
      queueRender();
    };
  }
}

function queueRender(): void {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(render);
}

async function boot(): Promise<void> {
  const scenario = await scenarioFromQuery();
  const [data, bytes] = await Promise.all([
    fetchEngineData('./engine-data/'),
    fetch(`./fixtures/${encodeURIComponent(String(scenario.fixture))}.w40ksave`).then(async (r) => {
      if (!r.ok) throw new Error(`fixture ${scenario.fixture}: HTTP ${r.status}`);
      return new Uint8Array(await r.arrayBuffer());
    }),
  ]);
  const loaded = await loadSaveInBrowser(bytes);
  if (!loaded.ok) throw new Error(`fixture ${scenario.fixture} did not load: ${loaded.error}`);
  // The engine's logger (DebugLogger) into the test log: warnings and errors (info / debug are chatty).
  const logger = {
    debug: () => {},
    info: () => {},
    warn: (msg: string) => api?.log('warning', msg, 'engine'),
    error: (msg: string) => api?.log('error', msg, 'engine'),
  };
  host = startScenarioGame(loaded.state as never, scenario, data, {
    onChange: queueRender,
    busy: () => renderQueued,
    regions: () => {
      const out: { [k: string]: { x: number; y: number; width: number; height: number } } = {};
      for (const [name, sel] of [['board', '#board'], ['hud', '#hud'], ['phase_bar', '#phase-bar'], ['unit_card', '#unit-card'], ['actions', '#actions']] as const) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        out[name] = { x: r.x, y: r.y, width: r.width, height: r.height };
      }
      return out;
    },
  }, logger);
  api = installGameTestApi(host);
  (window as unknown as { __scenario: Scenario }).__scenario = scenario;
  $('board-wrap').addEventListener('click', (e) => {
    const t = (e.target as Element).closest('[data-unit]') as HTMLElement | SVGElement | null;
    host.selectUnit!(t ? String(t.getAttribute('data-unit')) : null);
  });
  render();
  $('app').dataset.ready = 'true';
}

boot().catch((e: unknown) => {
  const el = $('boot-error');
  el.hidden = false;
  el.textContent = `boot failed: ${e instanceof Error ? `${e.name}: ${e.message}\n${e.stack}` : String(e)}`;
  console.error('boot failed', e);
});
