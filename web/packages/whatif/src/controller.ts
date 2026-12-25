// The what-if panel: state source + turn -> options (engine actions) -> run
// (N play-outs per option in a worker pool, common random numbers) -> compare
// -> play a branch. One mount per element; calc conventions (innerHTML
// re-render, delegated data-* events). .llm/whatif-ui-design.md.

import { startPhase } from '@w40k/engine/core';
import type { Action, EngineContext, State } from '@w40k/engine/core';
import { computeStateHash } from '@w40k/engine/state';
import { BoardUI } from '@w40k/board/interact';
import type { BoardUIOptions } from '@w40k/board/interact';
import { LiveSession } from '@w40k/board/session';
import { branch, KeyedSeedSource, resolveSeeds, runPlayout, toSeed } from '@w40k/sim';
import type { BranchReport, Choice, Executor, JsonValue, RunStats, Scenario, ScenarioRef } from '@w40k/sim';
import { adaptReport, luckSummary, margins } from './adapt.ts';
import { loadStartFile } from './files.ts';
import { applySaveBoot } from './load.ts';
import { isBundleSource } from './bundle.ts';
import type { CalcTableDeps } from './calc-table.ts';
import { BASELINE, defaultLabel, describeMoves, legalDescription, legalIn, nextOptionId, stateAfter, whereOf } from './options.ts';
import { effectiveHorizon, errorsHtml, esc, histogramHtml, luckHtml, optionsHtml, runHtml, sourceHtml, statsHtml } from './render.ts';
import type { BuilderView, PolicyPreset } from './render.ts';
import { applyDefaultHorizon, DEFAULT_HORIZON, loadLoadedFile, loadSession, saveLoadedFile, saveSession } from './session.ts';
import type { RunSettings, StorageLike, WhatIfSession } from './session.ts';
import { stateSource } from './sources.ts';
import { hasBoardUnits } from './legal.ts';
import type { RootSource, TimelinePoint } from './sources.ts';

export interface PolicyOption extends PolicyPreset {
  spec: JsonValue;
}

export interface MountOptions {
  /** Main-thread scenario: legal actions, option checks, "play this branch". */
  scenario: Scenario;
  /** The same scenario for the workers. */
  scenarioRef: ScenarioRef;
  sources: RootSource[];
  /** A worker pool (createBrowserPool); created on the first run, closed on cancel. */
  createExecutor: () => Executor;
  policies?: PolicyOption[];
  storage?: StorageLike | null;
  /** "Play this branch": the state after the option. Default: download it as JSON. */
  onPlayBranch?: (state: State, option: Choice) => void;
  defaultN?: number;
  /** Default horizon of a new session: stop after this battle round (clamped to the start's round), null = the whole game. Default DEFAULT_HORIZON (1: the end of the start's round). */
  defaultHorizon?: number | null;
  /** Loading a Combat Calc live table: the deployment-zone / terrain-layout tables (engine data). */
  calcDeps?: () => Promise<CalcTableDeps>;
  /** Display-only clock for the run time (data-ms); never reaches the sim. */
  now?: () => number;
  /**
   * Warm the worker pool before the first Run (default true): when the page is idle, each worker
   * plays one discarded play-out (round 1, the baseline) so its JIT cost stays outside the measured
   * run. Results are unchanged: a play-out depends only on (state, option, seed, policy).
   */
  warmUp?: boolean;
  /**
   * The option builder's board (@w40k/board BoardUI), as the host draws its own: layers, surface, touch toolbar, ...
   * (e.g. the Combat Calc's map look). The what-if owns board / panel / session / onChange / hud / phaseEnds.
   */
  boardOptions?: Partial<Omit<BoardUIOptions, 'board' | 'panel' | 'session' | 'onChange' | 'hud' | 'phaseEnds'>>;
}

export interface WhatIfHandle {
  readonly session: WhatIfSession;
  /** The executor's timing split of the last run (worker compute / scenario load / idle), when it keeps one. */
  readonly lastRunStats: RunStats | null;
  /** Resolves when the current run (if any) has finished or was cancelled. */
  idle(): Promise<void>;
  destroy(): void;
}

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Seed base of the warm-up play-outs (discarded; any value). */
const WARM_SEED_BASE = 0x5eed;

export function mount(el: HTMLElement, o: MountOptions): WhatIfHandle {
  const policies = o.policies ?? [{ id: 'default', label: 'AI', spec: null }];
  const now = o.now ?? (() => performance.now());
  const fresh = (): WhatIfSession => ({
    format: 'w40k-whatif/1',
    sourceId: o.sources[0].id,
    point: null,
    options: [structuredClone(BASELINE) as Choice],
    baseline: BASELINE.id,
    run: { n: o.defaultN ?? 200, seedBase: null, untilRound: o.defaultHorizon === undefined ? DEFAULT_HORIZON : o.defaultHorizon, policy: policies[0].id },
  });
  const FILE_ID = 'file';
  let fileSource: RootSource | null = null;
  const saved = o.storage ? loadLoadedFile(o.storage) : null;
  if (saved) fileSource = stateSource(FILE_ID, `File: ${saved.name}`, saved.state as State, saved.startPhase === true);
  const sources = (): RootSource[] => (fileSource ? [...o.sources, fileSource] : o.sources);
  const loaded = o.storage ? loadSession(o.storage) : null;
  let s: WhatIfSession = loaded ? applyDefaultHorizon(loaded, o.defaultHorizon === undefined ? DEFAULT_HORIZON : o.defaultHorizon) : fresh();
  if (!sources().some((x) => x.id === s.sourceId)) s = fresh();

  let rootCache: { key: string; state: State; hash: number; timeline: TimelinePoint[] } | null = null;
  // legalAt: the legal list after the first i steps (refreshBuilder), so a board step is named from the list it was
  // taken from (legalDescription); entries past the steps are dropped when the board undoes.
  let builder: (BuilderView & { after: State; legalAt?: Map<number, Action[]> }) | null = null;
  // The option builder's board: @w40k/board's BoardUI on a LiveSession from the root (one board
  // for the calc, the game and the what-if). Its elements live across re-renders (re-attached).
  let board: { session: LiveSession; ui: BoardUI; boardEl: HTMLElement; panelEl: HTMLElement } | null = null;
  let running: { kind: 'compare' | 'luck'; done: number; total: number; started: number; partial: BranchReport | null } | null = null;
  let runPromise: Promise<void> = Promise.resolve();
  let executor: Executor | null = null;
  // The pool warm-up (one discarded round-1 play-out per worker) and how long it took (data-warm-ms).
  let warming: Promise<void> | null = null;
  let warmMs: number | null = null;
  let selected: string | null = null;
  let lastMs: number | null = null;
  // The last compare run's speed and horizon (the Run row's time estimate).
  let lastRate: { perSecond: number; untilRound: number | null } | null = null;
  // The start's battle round: horizons before it would stop at once (effectiveHorizon).
  const startRound = (): number => Math.max(1, Number(root().state.meta?.battle_round) || 1);
  const horizon = (): number | null => effectiveHorizon(s.run.untilRound, startRound());
  let message = '';

  const persist = (): void => {
    if (o.storage) saveSession(o.storage, s);
  };
  const source = (): RootSource => sources().find((x) => x.id === s.sourceId) as RootSource;
  const root = (): { state: State; hash: number; timeline: TimelinePoint[] } => {
    const key = `${s.sourceId}@${s.point}`;
    if (rootCache?.key !== key) {
      const src = source();
      const timeline = src.timeline();
      // A recorded game accepts any action index 0..N; other sources only their timeline points.
      const okPoint = (p: number | null): boolean => p !== null && (isBundleSource(src) ? p >= 0 && p <= src.actionCount : timeline.some((x) => x.index === p));
      if (timeline.length && !okPoint(s.point)) s.point = timeline[0].index;
      const state = src.stateAt(timeline.length ? s.point : null);
      rootCache = { key: `${s.sourceId}@${s.point}`, state, hash: computeStateHash(state), timeline };
    }
    return rootCache;
  };
  const seedBase = (): number => s.run.seedBase ?? toSeed(root().hash);
  const draftSeed = (): number => resolveSeeds({ base: seedBase() }, 1)[0];

  const refreshBuilder = (): void => {
    if (!builder) return;
    // With the board, the option is the board session's history (every drag, button and prompt answer).
    if (board) {
      const legalAt = (builder.legalAt ??= new Map());
      builder.steps = board.session.history.map((h, i) => {
        const a = structuredClone(h.action) as Action;
        const d = legalAt.has(i) ? legalDescription(a, legalAt.get(i)!) : undefined;
        return d && a.description !== d ? { ...a, description: d } : a;
      });
      for (const k of [...legalAt.keys()]) if (k > builder.steps.length) legalAt.delete(k);
    }
    // The same check the play-outs make: the option's actions from the root, through the sim.
    const r = stateAfter(o.scenario, root().state, builder.steps, draftSeed(), { startPhase: source().startPhase });
    builder.after = r.state;
    builder.error = r.ok ? undefined : r.error;
    let legal: { actions: Action[]; actor: number; where: string };
    builder.notice = undefined;
    try {
      legal = legalIn(o.scenario, r.state, draftSeed());
    } catch (e) {
      // A phase the scenario cannot list actions for yet (no available-actions source).
      legal = { actions: [], actor: Number(r.state.meta?.active_player), where: whereOf(r.state) };
      builder.notice = `The scenario lists no actions here (${e instanceof Error ? e.message : String(e)}).${board ? ' The board still offers what the engine accepts.' : ''}`;
    }
    builder.legal = legal.actions;
    // the list the board's next step is taken from (named on the next refresh)
    if (board && r.ok) builder.legalAt?.set(builder.steps.length, legal.actions);
    builder.actor = legal.actor;
    builder.where = legal.where;
    builder.phase = Number(r.state.meta?.phase);
    builder.board = board !== null;
  };

  /** Open the builder (new option or editing one); a state with placed units gets the board. */
  const openBuilder = (steps: Action[], label: string, editing: string | null): void => {
    const r = root();
    builder = { label, steps: steps.slice(), legal: [], where: '', actor: 0, editing, after: r.state };
    board = null;
    if (hasBoardUnits(r.state) && typeof document !== 'undefined') {
      const seed = draftSeed();
      const entry = r.state;
      // The scenario's own context (as the option checks and play-outs), the sim's keyed dice.
      // The player builds the option on this board, so every seat is human here: a stratagem window waits for the
      // player's answer (recorded in the option's steps) even on a scenario whose contexts play every seat as AI
      // (createAiGameScenarioBrowser); the play-outs replay those answers (sim run.ts).
      const make = (): EngineContext => {
        const ctx = o.scenario.createContext(new KeyedSeedSource(seed), structuredClone(entry) as State);
        const seats = (ctx as { seats?: { isAi?: (p: number) => boolean } }).seats;
        if (seats && typeof seats.isAi === 'function') seats.isAi = () => false;
        return ctx;
      };
      // A start that enters its phase first (calc tables, "start of the phase" points): as runPlayout's startPhase.
      const enter = source().startPhase
        ? (ctx: EngineContext, st: State): void => {
            if (o.scenario.start) o.scenario.start(ctx, st);
            else startPhase(ctx, st);
          }
        : undefined;
      const session = new LiveSession(entry, make, enter as never);
      if (steps.length) {
        const v = session.dispatchAll(steps as never);
        if (!v.valid) builder.error = `The saved actions no longer replay on the board at step ${v.failedAt + 1}: ${v.reason}`;
      }
      const boardEl = document.createElement('div');
      boardEl.id = 'whatif-board';
      boardEl.className = 'wi-board';
      const panelEl = document.createElement('div');
      panelEl.id = 'whatif-board-panel';
      panelEl.className = 'wi-board-panel';
      const ui = new BoardUI({
        ...(o.boardOptions ?? {}),
        board: boardEl,
        panel: panelEl,
        session,
        hud: false,
        // no phase bar of its own: the board panel's Next row ends the phases (End Command, ...)
        phaseEnds: 'panel',
        caption: o.boardOptions?.caption ?? (() => 'what-if option'),
        onChange: () => {
          refreshBuilder();
          render();
        },
      });
      board = { session, ui, boardEl, panelEl };
    }
    refreshBuilder();
  };

  /** Put the board's persistent elements back into the freshly rendered builder. */
  const attachBoard = (): void => {
    if (!board || !builder) return;
    el.querySelector('#whatif-board-host')?.replaceChildren(board.boardEl);
    el.querySelector('#whatif-board-panel-host')?.replaceChildren(board.panelEl);
  };

  const render = (): void => {
    const r = root();
    const report = running?.kind === 'compare' ? running.partial : s.report;
    const fresh = report && (running?.kind === 'compare' || s.reportRoot === r.hash);
    let results = '';
    if (report && fresh) {
      const view = adaptReport(report, r.state);
      results = statsHtml(view, running?.kind === 'compare' ? { done: running.done, total: running.total } : null, selected);
      results += histogramHtml(report.options.map((op) => ({ id: op.id, label: op.label ?? op.id, margins: margins(op.results, report.meta.perspective) })));
      results += errorsHtml(report.options.flatMap((op) => op.summary.errors.map((e) => ({ option: op.label ?? op.id, message: e.message, count: e.count }))));
      if (!running && lastMs !== null && lastKind === 'compare') results += `<div class="tiny muted" id="whatif-time" data-ms="${Math.round(lastMs)}">${report.options.length} options × ${report.meta.seeds.length} play-outs in ${(lastMs / 1000).toFixed(1)} s (${((report.options.length * report.meta.seeds.length) / (lastMs / 1000)).toFixed(2)} play-outs/s)</div>`;
    } else if (report) {
      results = '<div class="tiny muted">The last results were for another start; run again.</div>';
    }
    let luck = '';
    const luckRun = running?.kind === 'luck' ? running : null;
    const lr = luckRun ? luckRun.partial : s.luck && s.luck.reportRoot === r.hash ? s.luck.report : null;
    if (lr) {
      const ids = luckRun || !s.luck ? luckIds : { fresh: s.luck.fresh, actual: s.luck.actual };
      const prov = luckRun ? { done: luckRun.done, total: luckRun.total } : null;
      const sum = luckSummary(lr, ids);
      luck = luckHtml(sum.text, sum.kind, prov, statsHtml(adaptReport(lr, r.state), prov, null, 'whatif-luck', false));
    }
    el.innerHTML = `<div class="wi">
<div class="section"><h2>What if… — start</h2><div class="card">${sourceHtml(sources(), s.sourceId, r.timeline, s.point, whereOf(r.state), source().turn !== undefined && s.point !== null, running !== null, (() => { const src = source(); return isBundleSource(src) ? src.actionCount : undefined; })())}</div></div>
<div class="section"><h2>Options</h2><div class="card">${optionsHtml(s.options, s.baseline, builder, running !== null)}</div></div>
<div class="section"><h2>Run</h2><div class="card">${runHtml(s.run, seedBase(), policies, running ? { done: running.done, total: running.total } : null, 5, startRound(), lastRate ? { ...lastRate, options: s.options.length } : null)}
${message ? `<div class="warnbox" id="whatif-message">${esc(message)}</div>` : ''}
<div id="whatif-results">${results}</div></div></div>
${luck}
<div id="whatif-trace-host"></div>
</div>`;
    attachBoard();
  };

  let lastKind: 'compare' | 'luck' = 'compare';
  let luckIds = { fresh: 'played', actual: 'played-dice' };

  const run = (kind: 'compare' | 'luck' = 'compare'): void => {
    if (running) return;
    const r = root();
    const st: RunSettings = s.run;
    let choices: Choice[] = s.options;
    let baseline = s.baseline;
    if (kind === 'luck') {
      const src = source();
      if (!src.turn || s.point === null) return;
      const t = src.turn(s.point);
      const taken = new Set(s.options.map((x) => x.id));
      const id = (want: string): string => {
        let k = want;
        for (let i = 2; taken.has(k); i++) k = `${want}${i}`;
        taken.add(k);
        return k;
      };
      luckIds = { fresh: id('played'), actual: id('played-dice') };
      choices = [
        { id: luckIds.fresh, label: `${t.label}, fresh dice`, actions: t.actions },
        { id: luckIds.actual, label: `${t.label}, its dice`, actions: t.actions, diceSeed: t.diceSeed },
        ...s.options,
      ];
      baseline = luckIds.fresh;
    }
    executor ??= o.createExecutor();
    let started = now();
    running = { kind, done: 0, total: 0, started, partial: null };
    message = '';
    render();
    const ex = executor;
    const run0 = running;
    // A warm-up still going finishes first: the measured run starts on warm workers.
    runPromise = (warming ?? Promise.resolve()).then(() => {
      if (running !== run0) return Promise.reject(new Error('cancelled'));
      started = now();
      run0.started = started;
      return branch(r.state, choices, {
        startPhase: source().startPhase,
        scenario: o.scenarioRef,
        policy: (policies.find((p) => p.id === st.policy) ?? policies[0]).spec,
        n: st.n,
        seeds: { base: seedBase() },
        untilRound: horizon() ?? undefined,
        baseline,
        executor: ex,
        onPartial: (rep, done, total) => {
          if (!running) return;
          running.done = done;
          running.total = total;
          running.partial = rep;
          render();
        },
      });
    }).then(
      (rep) => {
        if (running === null) return; // cancelled
        lastMs = now() - started;
        lastKind = kind;
        if (kind === 'compare' && lastMs > 0) lastRate = { perSecond: (choices.length * rep.meta.seeds.length) / (lastMs / 1000), untilRound: horizon() };
        if (kind === 'luck') s.luck = { report: rep, reportRoot: r.hash, fresh: luckIds.fresh, actual: luckIds.actual };
        else {
          s.report = rep;
          s.reportRoot = r.hash;
        }
        running = null;
        persist();
        render();
      },
      (e: unknown) => {
        if (running) message = `The run failed: ${e instanceof Error ? e.message : String(e)}`;
        running = null;
        render();
      },
    );
  };

  /** Warm the pool (once per executor): one discarded round-1 baseline play-out per worker. */
  const warm = (): void => {
    if (o.warmUp === false || warming !== null || running !== null) return;
    let r: ReturnType<typeof root>;
    try {
      r = root();
    } catch {
      return; // no start state yet
    }
    executor ??= o.createExecutor();
    const ex = executor;
    const t0 = now();
    warming = branch(r.state, [structuredClone(BASELINE) as Choice], {
      startPhase: source().startPhase,
      scenario: o.scenarioRef,
      policy: (policies.find((p) => p.id === s.run.policy) ?? policies[0]).spec,
      n: ex.size,
      seeds: { base: WARM_SEED_BASE },
      untilRound: Math.max(1, Number(r.state.meta?.battle_round) || 1),
      baseline: BASELINE.id,
      executor: ex,
    }).then(
      () => {
        warmMs = now() - t0;
        console.log(`[whatif] warm-up: ${ex.size} worker(s), one play-out each, ${Math.round(warmMs)} ms`);
        el.dataset.warmMs = String(Math.round(warmMs));
      },
      (e: unknown) => {
        // A cancelled / closed pool, or a start that cannot play: the Run reports its own errors.
        console.warn(`[whatif] warm-up skipped: ${e instanceof Error ? e.message : String(e)}`);
      },
    );
  };

  const cancel = (): void => {
    if (!running) return;
    running = null;
    message = 'Run cancelled.';
    const ex = executor;
    executor = null;
    warming = null; // a new pool is warmed again
    void ex?.close();
    render();
  };

  const playBranch = (id: string): void => {
    const opt = s.options.find((x) => x.id === id);
    if (!opt) return;
    const after = stateAfter(o.scenario, root().state, opt.actions, draftSeed(), { startPhase: source().startPhase });
    if (!after.ok) {
      message = `Option "${opt.label ?? opt.id}" no longer applies here: ${after.error ?? ''}`;
      render();
      return;
    }
    if (o.onPlayBranch) o.onPlayBranch(after.state, opt);
    else download(`whatif-${opt.id}.json`, JSON.stringify(after.state));
    // Also show how the median play-out of this option went (same seed set).
    const res = s.report?.options.find((x) => x.id === id)?.results;
    const host = el.querySelector('#whatif-trace-host');
    if (res && host && s.report) {
      const ms = margins(res, s.report.meta.perspective);
      const valid = res.filter((x) => x.stop === 'game_end' || x.stop === 'horizon');
      const order = valid.map((x, i) => [ms[i], x.index] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const median = order[Math.floor(order.length / 2)];
      if (median) {
        const k = median[1];
        const pol = (policies.find((p) => p.id === s.run.policy) ?? policies[0]).spec;
        const one = runPlayout(o.scenario, root().state, opt, s.report.meta.seeds[k], k, pol, { trace: true, untilRound: horizon() ?? undefined, startPhase: source().startPhase });
        host.innerHTML = `<details class="card" id="whatif-trace" open><summary>Median play-out of “${esc(opt.label ?? opt.id)}” (seed ${one.seed}): VP ${one.vp[0]}–${one.vp[1]}, ${one.actions} actions</summary><ol class="tiny">${(one.trace ?? []).map((t) => `<li>R${t.round} P${t.player}: ${esc(String(t.action.type))}${t.choice ? ' (option)' : ''}</li>`).join('')}</ol></details>`;
      }
    }
  };

  const onClick = (ev: Event): void => {
    const t = (ev.target as HTMLElement).closest('[data-wi]') as HTMLElement | null;
    if (!t || !el.contains(t)) return;
    const what = t.dataset.wi;
    const id = t.dataset.id ?? '';
    switch (what) {
      case 'add':
        openBuilder([], '', null);
        break;
      case 'edit': {
        const opt = s.options.find((x) => x.id === id);
        if (!opt) return;
        openBuilder(opt.actions, opt.label ?? '', opt.id);
        break;
      }
      case 'step': {
        if (!builder) return;
        const a = builder.legal[Number(t.dataset.i)];
        if (!a) return;
        builder.steps.push(structuredClone(a) as Action);
        refreshBuilder();
        if (builder.error) {
          builder.steps.pop();
          refreshBuilder();
          builder.error = `${String(a.type)} was rejected here; it was not added.`;
        }
        break;
      }
      case 'undo-step':
        if (!builder || board) return; // the board has its own Undo (one board step)
        // A board move is one undo: its BEGIN / STAGE / CONFIRM actions go together.
        if (builder.steps.length && String(builder.steps[builder.steps.length - 1].type) === 'CONFIRM_UNIT_MOVE') {
          const uid = builder.steps[builder.steps.length - 1].actor_unit_id;
          while (builder.steps.length && ['CONFIRM_UNIT_MOVE', 'STAGE_MODEL_MOVE'].includes(String(builder.steps[builder.steps.length - 1].type)) && builder.steps[builder.steps.length - 1].actor_unit_id === uid) builder.steps.pop();
          const last = builder.steps[builder.steps.length - 1];
          if (last && /^BEGIN_(NORMAL_MOVE|ADVANCE|FALL_BACK)$/.test(String(last.type)) && last.actor_unit_id === uid) builder.steps.pop();
        } else builder.steps.pop();
        refreshBuilder();
        break;
      case 'cancel-option':
        builder = null;
        board = null;
        break;
      case 'save-option': {
        if (!builder || builder.steps.length === 0) return;
        const label = builder.label.trim() || defaultLabel(builder.steps);
        // Each finished board move named as the game log would say it ("Battlewagon: normal move 4.0""): the option's
        // lines (describeActions) and the handed-over branch's steps read like the game, not the engine's fields.
        const actions = describeMoves(root().state, builder.steps);
        if (builder.editing) {
          const opt = s.options.find((x) => x.id === builder!.editing);
          if (opt) Object.assign(opt, { label, actions });
        } else s.options.push({ id: nextOptionId(s.options.map((x) => x.id)), label, actions });
        builder = null;
        board = null;
        persist();
        break;
      }
      case 'delete':
        s.options = s.options.filter((x) => x.id !== id || x.id === s.baseline);
        persist();
        break;
      case 'baseline':
        s.baseline = id;
        persist();
        break;
      case 'run':
        run('compare');
        return;
      case 'luck':
        run('luck');
        return;
      case 'cancel':
        cancel();
        return;
      case 'play':
        playBranch(id);
        return;
      case 'select':
        selected = id;
        break;
      default:
        return;
    }
    render();
  };

  const loadFile = async (file: File): Promise<void> => {
    const res = await loadStartFile(new Uint8Array(await file.arrayBuffer()), file.name, { calcDeps: o.calcDeps });
    if (!res.ok) {
      message = `Could not load ${file.name}: ${res.error}`;
      render();
      return;
    }
    let state: State;
    if (res.kind === 'bundle') {
      fileSource = res.source;
      state = res.source.stateAt(res.source.timeline()[0]?.index ?? 0);
      message = `Loaded ${file.name} (${res.note}). Pick a point of the game, or any action number. A recorded game is not kept after a reload.`;
    } else {
      state = res.state;
      // a Godot save without mission / stratagem sections keeps Godot's boot managers (AI3; 'save' roots only)
      let boot: string[] = [];
      const missing = (b: string[]): string => (b.length === 2 ? 'mission or stratagem sections' : b[0].includes('mission') ? 'mission section' : 'stratagem section');
      if (res.kind === 'save') {
        try {
          boot = applySaveBoot(o.scenario.createContext(new KeyedSeedSource(draftSeed()), state), state);
          if (boot.length) console.log(`[whatif] ${file.name}: no ${missing(boot)} in the save, kept ${boot.join(' and ')} as Godot does`);
        } catch (e) {
          console.warn(`[whatif] ${file.name}: the boot managers could not be applied: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      fileSource = stateSource(FILE_ID, `File: ${file.name}`, res.state, res.startPhase);
      if (o.storage) saveLoadedFile(o.storage, { name: file.name, note: res.note, state: res.state, startPhase: res.startPhase });
      message = `Loaded ${file.name} (${res.note}).`;
      if (boot.length) message += ` The save has no ${missing(boot)}: ${boot.join(' and ')} apply, as in Godot.`;
      if (res.kind === 'calc' && res.warnings?.length) message += ` ${res.warnings.slice(0, 3).join(' ')}`;
    }
    s.sourceId = FILE_ID;
    s.point = null;
    rootCache = null;
    builder = null;
    board = null;
    try {
      const l = legalIn(o.scenario, state, draftSeed());
      if (l.actions.length === 0) message += ' This scenario lists no actions in this state.';
    } catch (e) {
      message += ` This scenario cannot play it: ${e instanceof Error ? e.message : String(e)}`;
    }
    persist();
    render();
  };

  const onInput = (ev: Event): void => {
    const t = ev.target as HTMLInputElement | HTMLSelectElement;
    const what = t.dataset?.wiInput;
    if (!what) return;
    switch (what) {
      case 'file': {
        const file = (t as HTMLInputElement).files?.[0];
        if (file) void loadFile(file);
        return;
      }
      case 'source':
        s.sourceId = t.value;
        s.point = null;
        builder = null;
        board = null;
        break;
      case 'turn':
      case 'action':
        s.point = Math.max(0, Math.trunc(Number(t.value)) || 0);
        builder = null;
        board = null;
        break;
      case 'label':
        if (builder) builder.label = t.value;
        return; // no re-render while typing
      case 'n':
        s.run.n = Math.max(1, Math.min(5000, Math.trunc(Number(t.value)) || 1));
        break;
      case 'seed':
        s.run.seedBase = t.value === '' ? null : Math.max(0, Math.trunc(Number(t.value)));
        break;
      case 'horizon':
        s.run.untilRound = t.value === '' ? null : Number(t.value);
        s.run.horizonChosen = true;
        break;
      case 'policy':
        s.run.policy = t.value;
        break;
      default:
        return;
    }
    persist();
    render();
  };

  el.addEventListener('click', onClick);
  el.addEventListener('change', onInput);
  render();
  // Warm the workers while the page is idle, before the user presses Run.
  const idle = (globalThis as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  if (o.warmUp !== false) {
    if (idle) idle(() => warm(), { timeout: 2000 });
    else setTimeout(() => warm(), 0);
  }

  return {
    get session() {
      return s;
    },
    get lastRunStats() {
      return executor?.lastRunStats?.() ?? null;
    },
    idle: () => runPromise,
    destroy() {
      el.removeEventListener('click', onClick);
      el.removeEventListener('change', onInput);
      void executor?.close();
    },
  };
}
