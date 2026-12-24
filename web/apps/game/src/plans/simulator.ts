// The "Battle Simulator" screen (autoloads/PlanSimulatorUI.gd over PlanSimulator.gd): two armies, a plan (or None)
// per seat, the zone, the terrain layout and the number of games; Run plays N seeded AI-vs-AI games (seeds
// seed_base + i) and fills a row per game as it finishes (Game, Seed, Result, VP, Round, Plan hits P1/P2, Seconds),
// with the measured time per game and the time left; Cancel run keeps the games already played; the summary
// (wins, draws, mean margin P1 - P2 ± sd, stalls / timeouts) and the results file (download).
// Web: the games run headless in @w40k/sim Web Workers, one game per worker at a time, several workers at once;
// each row's "Watch game k" starts the same setup and seed in the board's AI-vs-AI watch mode (AI4's startWatch).
import type { AiData } from '@w40k/ai/data';
import { listPlanEntries, userPlansOf } from '@w40k/ai/plans/store';
import type { PlanFiles } from '@w40k/ai/plans/store';
import { buildNewGame, setupOptions } from '@w40k/board/setup';
import type { SetupTables } from '@w40k/board/setup';
import { playOut } from '@w40k/sim';
import type { ScenarioRef } from '@w40k/sim';
import { createBrowserPool, defaultBrowserWorkerCount } from '@w40k/sim/browser';
import { loadPlanFile } from '@w40k/ai/plans/apply';
import { PLAN_SIM_SCENARIO } from './sim-scenario.ts';
import { DEFAULT_GAMES, MAX_GAMES, buildSummary, estimateText, gameResult, normaliseSim, resultRow, resultsFileText, simGameConfig, simPlanOptions } from './simulator-model.ts';
import type { SimConfig, SimGameResult, SimSummary } from './simulator-model.ts';

type Dict = { [key: string]: unknown };
const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** What "Watch game k" hands to the watch mode (AI4's WatchSetup shape). */
export interface WatchSetup {
  armies: { 1: string; 2: string };
  dispositions: { 1: string; 2: string };
  terrain: string;
  deployment: string;
  seed: number;
  plans: { 1?: Dict; 2?: Dict };
  label: string;
}

export interface SimulatorOptions {
  host: HTMLElement;
  tables: SetupTables;
  data: AiData;
  files: PlanFiles;
  armies: Array<{ id: string; name: string }>;
  armyText(name: string): Promise<string>;
  log(line: string): void;
  close(): void;
  /** The board's AI-vs-AI watch mode; absent until AI4's startWatch is in this build. */
  watch?: (setup: WatchSetup) => Promise<void>;
  /** Workers running games at once (default: the browser's cores - 1, at most 4 and the number of games). */
  workers?: number;
}

export class SimulatorView {
  readonly o: SimulatorOptions;
  cfg: SimConfig = normaliseSim({});
  results: SimGameResult[] = [];
  summary: SimSummary | null = null;
  running = false;
  cancelRequested = false;
  progress = 'Not running.';
  #closers: Array<() => Promise<void>> = [];

  constructor(o: SimulatorOptions) {
    this.o = o;
    const first = o.armies.find((a) => a.id === 'recon_stomps')?.id ?? o.armies[0]?.id ?? '';
    const opts = setupOptions(o.tables);
    const layout = opts.layoutsFor('take_and_hold', 'take_and_hold').find((l) => l.id === 'take_and_hold_mirror_1')?.id ?? opts.layoutsFor('take_and_hold', 'take_and_hold')[0]?.id ?? '';
    this.cfg = normaliseSim({ army1: first, army2: first, layout_id: layout, games: DEFAULT_GAMES });
    this.render();
  }

  // ── form ────────────────────────────────────────────────────────────

  #formValues(): SimConfig {
    const v = (id: string): string => (this.o.host.querySelector(`#${id}`) as HTMLInputElement | HTMLSelectElement | null)?.value ?? '';
    return normaliseSim({ ...this.cfg, army1: v('sim-army1'), army2: v('sim-army2'), plan1: v('sim-plan1'), plan2: v('sim-plan2'), zone_id: v('sim-zone'), layout_id: v('sim-layout'), games: Number(v('sim-games')) });
  }

  #planLabel(path: string): string {
    if (path === 'none') return '(no plan)';
    const p = loadPlanFile(this.#data(), path);
    return String(p.name ?? path);
  }

  #data(): AiData {
    return { ...this.o.data, userPlans: userPlansOf(this.o.files) };
  }

  render(): void {
    const c = this.cfg;
    const opts = setupOptions(this.o.tables);
    const entries = listPlanEntries(this.o.data, this.o.files);
    const sel = (id: string, items: ReadonlyArray<{ id?: string; value?: string; name?: string; label?: string }>, v: string, disabled: boolean): string =>
      `<select id="${id}"${disabled ? ' disabled' : ''}>${items.map((x) => { const val = x.id ?? x.value ?? ''; return `<option value="${esc(val)}"${val === v ? ' selected' : ''}>${esc(x.name ?? x.label ?? val)}</option>`; }).join('')}</select>`;
    const layouts = opts.layoutsFor(c.disposition1 || 'take_and_hold', c.disposition2 || 'take_and_hold');
    const busy = this.running;
    const rows = [...this.results].sort((a, b) => a.game - b.game);
    this.o.host.innerHTML = `<h2>BATTLE SIMULATOR — run the same battle again and again</h2>
      <form id="sim-form" class="sim-form" onsubmit="return false">
        <fieldset><legend>Player 1</legend><label>Army ${sel('sim-army1', this.o.armies, c.army1, busy)}</label><label>Plan ${sel('sim-plan1', simPlanOptions(entries, c.army1, c.zone_id), c.plan1, busy)}</label></fieldset>
        <fieldset><legend>Player 2</legend><label>Army ${sel('sim-army2', this.o.armies, c.army2, busy)}</label><label>Plan ${sel('sim-plan2', simPlanOptions(entries, c.army2, c.zone_id), c.plan2, busy)}</label></fieldset>
        <label>Deployment ${sel('sim-zone', opts.deployments, c.zone_id, busy)}</label>
        <label>Terrain ${sel('sim-layout', layouts.map((l) => ({ id: l.id, name: l.name })), c.layout_id, busy)}</label>
        <label>Games <input id="sim-games" type="number" min="1" max="${MAX_GAMES}" value="${c.games}"${busy ? ' disabled' : ''}></label>
        <p class="sim-seeds">Seeds ${c.seed_base}–${c.seed_base + c.games - 1}</p>
        <div class="buttons"><button id="btn-sim-run" class="primary"${busy ? ' disabled' : ''}>Run</button>
          <button id="btn-sim-cancel"${busy && !this.cancelRequested ? '' : ' disabled'}>Cancel run</button>
          <button id="btn-sim-export"${this.summary === null ? ' disabled' : ''}>Download results</button>
          <button id="btn-back"${busy ? ' disabled' : ''}>Close</button></div>
      </form>
      <p id="sim-progress">${esc(this.progress)}</p>
      <p id="sim-eta" class="pe-blurb">${esc(estimateText(rows, c.games, busy))}</p>
      <div class="plan-table-wrap"><table id="sim-results" class="plan-table">
        <thead><tr><th>Game</th><th>Seed</th><th>Result</th><th>VP</th><th>Round</th><th>Plan hits P1/P2</th><th>Seconds</th><th></th></tr></thead>
        <tbody>${rows.map((r) => { const row = resultRow(r); return `<tr data-game="${r.game}" data-seed="${r.seed}" data-status="${r.status}">${row.cells.map((x, i) => `<td${i === 2 && row.failed ? ' class="status-invalid"' : ''}>${esc(x)}</td>`).join('')}<td><button class="small" data-watch="${r.game}"${this.o.watch ? '' : ' disabled title="Watch mode arrives with AI4\'s startWatch (the board\'s AI-vs-AI watch mode)"'} data-watch-setup="${esc(JSON.stringify(this.watchSetup(r)))}">Watch game ${r.game}</button></td></tr>`; }).join('')}</tbody>
      </table></div>
      <div id="sim-summary">${this.summary ? `<p><b>${esc(this.summary.headline)}</b></p><p class="pe-blurb">P1: ${esc(this.summary.plan1)}   ·   P2: ${esc(this.summary.plan2)}   ·   ${esc(this.summary.zone_id)}, ${esc(this.summary.army1)}${this.summary.stalls || this.summary.timeouts ? `   ·   ${this.summary.stalls} stall(s), ${this.summary.timeouts} timeout(s)` : ''}</p><p class="pe-blurb">Each game can be watched again on the board: "Watch game k" plays its setup and seed AI vs AI.</p>` : ''}</div>`;
    const on = (id: string, f: () => void): void => this.o.host.querySelector(`#${id}`)?.addEventListener('click', f);
    on('btn-sim-run', () => void this.run());
    on('btn-sim-cancel', () => this.cancel());
    on('btn-back', () => this.o.close());
    on('btn-sim-export', () => this.download());
    for (const id of ['sim-army1', 'sim-army2', 'sim-zone', 'sim-plan1', 'sim-plan2', 'sim-layout', 'sim-games']) {
      this.o.host.querySelector(`#${id}`)?.addEventListener('change', () => {
        this.cfg = this.#formValues();
        this.render();
      });
    }
    this.o.host.querySelectorAll<HTMLButtonElement>('button[data-watch]').forEach((b) => b.addEventListener('click', () => {
      const setup = JSON.parse(b.dataset.watchSetup ?? '{}') as WatchSetup;
      this.o.log(`PlanSimulator: watching game ${b.dataset.watch} (seed ${setup.seed})`);
      void this.o.watch?.(setup);
    }));
  }

  /** The watch-mode setup for one result row: the run's armies, zone, layout, that game's seed and the plans. */
  watchSetup(r: SimGameResult): WatchSetup {
    const c = this.cfg;
    const plans: { 1?: Dict; 2?: Dict } = {};
    const data = this.#data();
    if (c.plan1 !== 'none') plans[1] = loadPlanFile(data, c.plan1);
    if (c.plan2 !== 'none') plans[2] = loadPlanFile(data, c.plan2);
    return { armies: { 1: c.army1, 2: c.army2 }, dispositions: { 1: c.disposition1 || 'take_and_hold', 2: c.disposition2 || 'take_and_hold' }, terrain: c.layout_id, deployment: c.zone_id, seed: r.seed, plans, label: `Simulator game ${r.game} · seed ${r.seed}` };
  }

  // ── run ─────────────────────────────────────────────────────────────

  async run(): Promise<void> {
    if (this.running) return;
    const c = (this.cfg = this.#formValues());
    this.results = [];
    this.summary = null;
    this.cancelRequested = false;
    this.running = true;
    const labels = { 1: this.#planLabel(c.plan1), 2: this.#planLabel(c.plan2) };
    this.progress = `Running ${c.games} game(s)…`;
    this.o.log(`PlanSimulator: Run starting: ${c.games} game(s), seeds ${c.seed_base}..${c.seed_base + c.games - 1}, ${labels[1]} vs ${labels[2]} on ${c.zone_id}`);
    this.render();
    try {
      const [t1, t2] = await Promise.all([this.o.armyText(c.army1), this.o.armyText(c.army2)]);
      const { state, problems } = buildNewGame(this.o.tables, { armies: { 1: { name: c.army1, text: t1 }, 2: { name: c.army2, text: t2 } }, dispositions: { 1: c.disposition1 || 'take_and_hold', 2: c.disposition2 || 'take_and_hold' }, terrain: c.layout_id, deployment: c.zone_id, mission: c.mission_id, seed: c.seed_base, gameId: `plan-sim-${c.seed_base}`, createdAt: 0, playerTypes: { 1: 'AI', 2: 'AI' } });
      if (problems.length) this.o.log(`PlanSimulator: army problems: ${problems.join('; ')}`);
      Object.assign((state.meta as { game_config: Dict }).game_config, simGameConfig(c));
      const scenario: ScenarioRef = { id: PLAN_SIM_SCENARIO, options: { userPlans: userPlansOf(this.o.files) as never } };
      const lanes = Math.max(1, Math.min(c.games, this.o.workers ?? Math.min(4, defaultBrowserWorkerCount())));
      let next = 0;
      const lane = async (k: number): Promise<void> => {
        const pool = createBrowserPool({ size: 1, createWorker: () => new Worker(new URL('./sim-worker.ts', import.meta.url), { type: 'module', name: `plan-sim-${k}` }) });
        this.#closers.push(() => pool.close());
        try {
          while (!this.cancelRequested && next < c.games) {
            const i = next++;
            const seed = c.seed_base + i;
            const t0 = performance.now();
            const report = await playOut(state as never, { scenario, seeds: [seed], n: 1, startPhase: true, trace: true, executor: pool });
            const r = gameResult(report.results![0], i, (performance.now() - t0) / 1000);
            this.results.push(r);
            this.o.log(`PlanSimulator: Game ${i + 1}/${c.games} ${r.status} — ${r.headline} (${r.wall_seconds.toFixed(1)}s, plan hits ${r.plan_adherence_p1}/${r.plan_adherence_p2})`);
            this.progress = `Game ${i + 1}/${c.games} finished — ${r.headline}`;
            this.render();
          }
        } finally {
          await pool.close();
        }
      };
      await Promise.all(Array.from({ length: lanes }, (_, k) => lane(k)));
      this.results.sort((a, b) => a.game - b.game);
      this.summary = buildSummary(c, this.results, labels, this.cancelRequested);
      this.progress = this.cancelRequested ? `Cancelled after ${this.results.length} game(s).` : `Finished ${this.summary.games_completed} game(s).`;
      this.o.log(`PlanSimulator: Run ${this.cancelRequested ? 'cancelled' : 'finished'}: ${this.summary.headline}`);
    } catch (e) {
      this.progress = `The run failed: ${String(e)}`;
      this.o.log(`PlanSimulator: run failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    } finally {
      this.running = false;
      this.#closers = [];
      this.render();
    }
  }

  /** cancel(): the games in flight finish, no new one starts; the results so far are kept. */
  cancel(): void {
    if (!this.running) return;
    this.cancelRequested = true;
    this.progress = 'Cancelling after this game…';
    this.o.log('PlanSimulator: Cancel requested');
    this.render();
  }

  /** Close the workers (leaving the screen mid-run). */
  async dispose(): Promise<void> {
    this.cancelRequested = true;
    await Promise.all(this.#closers.map((f) => f()));
  }

  /** _write_results: the {summary, games} file, downloaded. */
  download(): void {
    if (this.summary === null) return;
    const text = resultsFileText(this.summary, this.results);
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `plan_sim_${this.cfg.seed_base}_${this.results.length}games.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.o.log(`PlanSimulator: Results downloaded (${a.download})`);
  }
}
