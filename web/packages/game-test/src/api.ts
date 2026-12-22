// window.__game: the browser game's test API (plan Phase 7, the browser
// counterpart of the Godot MCP bridge, 40k/addons/godot_mcp). A game page
// installs it once with its host (installGameTestApi); Playwright drives it
// through page.evaluate (./playwright.ts). Host-agnostic: the engine game page
// of this package, the board demo and the game app shell each wrap their own
// session in a GameHost.
//
// Everything crossing the page boundary is plain JSON (structured-clone safe):
// states are deep copies, actions and results are JSON objects.

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- engine states are untyped JSON (as the engine's own Dict)
export type Dict = { [key: string]: any };

/** One engine dispatch as the test API reports it. */
export interface DispatchSummary {
  success: boolean;
  /** Engine refusal text (validation errors joined), when not successful. */
  error?: string;
  /** DispatchResult.failure ('invalid', 'no_handler', 'unported_action', ...). */
  failure?: string;
  /** Validation errors, when refused. */
  errors?: string[];
  /** Diffs Godot would have rejected with push_error (logged as error lines). */
  issues?: string[];
  /** The phase handler's result payload (dice, log_text, ...), when it returned one. */
  result?: Dict;
  /** meta.phase before and after (a phase change happened when they differ). */
  phaseBefore: number;
  phaseAfter: number;
  /** Number of state changes applied. */
  changes: number;
  /** Event types the engine emitted (phase_changed, action_taken, ...). */
  events: string[];
}

/** What a game page gives the test API. Only getState and dispatch are required. */
export interface GameHost {
  /** Short id of the host (e.g. 'engine-page', 'board'). */
  id: string;
  /** The live engine state (read-only for the API: it is copied before leaving the page). */
  getState(): Dict;
  /** Submit one action the way the UI does (same pipeline, same rendering afterwards). */
  dispatch(action: Dict): DispatchSummary;
  /** The current phase handler's get_available_actions (empty when the host has none). */
  availableActions?(): Dict[];
  /** Select a unit the way a click on its token does (null clears). Returns false when the unit cannot be selected. */
  selectUnit?(unitId: string | null): boolean;
  selectedUnit?(): string | null;
  /** PhaseManager.transition_to_phase(n) (a scenario's transition_to_phase; never used by play). */
  transitionToPhase?(phase: number): void;
  /** Named screen regions (board, hud, unit card, ...) for clipped screenshots, in CSS px. */
  regions?(): { [name: string]: { x: number; y: number; width: number; height: number } };
  /** A phase-instance member (Godot expect_phase_property): throws when the host has no equivalent. */
  phaseProperty?(name: string): unknown;
  /** The stratagem / event window waiting for a decision (StratagemDialog shown), or null. */
  pendingWindow?(): { player: number; window_id: string } | null;
  /**
   * A whole Godot scenario step played by the host's own scenario engine (the engine scenario harness,
   * Y3b: its GDScript interpreter, end-of-frame work, AI seats on waits). The driver hands it every
   * step that is not browser-level (screenshot, verify_delivery, select_unit, offers).
   */
  scenarioStep?(step: Dict): ScenarioStepOutcome;
  /** Work still queued by the host (animations, deferred renders, AI turns): the API is idle when this is false and two frames passed. */
  busy?(): boolean;
}

/** One scenario step's outcome (the engine harness's StepOutcome, plus blocked = UnportedRuleError). */
export interface ScenarioStepOutcome {
  status: 'pass' | 'fail' | 'unsupported' | 'blocked';
  error?: string;
  /** For blocked: the UnportedRuleError item (the owner). */
  blockedBy?: string;
}

export type LogLevel = 'error' | 'warning' | 'info' | 'debug';

export interface LogEntry {
  seq: number;
  level: LogLevel;
  /** console / pageerror / unhandledrejection / engine / marker */
  source: string;
  text: string;
  /** ms since install */
  t: number;
}

export interface PhaseInfo {
  phase: number;
  name: string;
  activePlayer: number;
  battleRound: number;
  turnNumber: number;
}

/** window.__game. */
export interface GameTestApi {
  readonly version: 1;
  readonly host: string;
  /** Deep copy of the live state. */
  getState(): Dict;
  /** A value at a dotted path of the state ("units.U_A.flags.battle_shocked"); undefined when absent. Copied. */
  getPath(path: string): unknown;
  phase(): PhaseInfo;
  availableActions(): Dict[];
  dispatch(action: Dict): DispatchSummary;
  lastResult(): DispatchSummary | null;
  selectUnit(unitId: string | null): boolean;
  selectedUnit(): string | null;
  transitionToPhase(phase: number): void;
  /** A phase-instance member (expect_phase_property); { ok: false } when the host has no equivalent. */
  phaseProperty(name: string): { ok: true; value: unknown } | { ok: false; error: string };
  /** The window waiting for a decision (StratagemDialog visible), or null. */
  pendingWindow(): { player: number; window_id: string } | null;
  /** The host plays whole scenario steps itself (GameHost.scenarioStep). */
  hasScenarioSteps(): boolean;
  /** One scenario step through the host's scenario engine ({status: 'unsupported'} when it has none). */
  scenarioStep(step: Dict): ScenarioStepOutcome;
  /** Resolves when the host is not busy and two animation frames have passed since (the page has painted). */
  waitForIdle(timeoutMs?: number): Promise<{ idle: boolean; waitedMs: number }>;
  /** Log lines since the marker seq (exclusive), optionally filtered by level. */
  logs(opts?: { since?: number; levels?: LogLevel[] }): LogEntry[];
  /** Error-level lines since the marker (console.error, uncaught page errors, rejected promises, engine errors). */
  errors(since?: number): LogEntry[];
  /** Adds a marker line and returns its seq (verify since_marker). */
  mark(label: string): number;
  /** Record a line from the host (engine logger, game log). */
  log(level: LogLevel, text: string, source?: string): void;
  /** Named regions for clipped screenshots. */
  regions(): { [name: string]: { x: number; y: number; width: number; height: number } };
  /** Freeze animations / caret before a screenshot (returns a restore function id; restoreScreenshot(id) undoes it). */
  prepareScreenshot(): void;
  restoreScreenshot(): void;
}

export const PHASE_NAMES: readonly string[] = [
  'FORMATIONS', 'DEPLOYMENT', 'REDEPLOYMENT', 'ROLL_OFF', 'SCOUT', 'SCOUT_MOVES', 'COMMAND',
  'MOVEMENT', 'SHOOTING', 'CHARGE', 'FIGHT', 'SCORING', 'MORALE', 'FIRST_TURN_ROLLOFF',
];

const copy = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

/** A dotted-path read with Godot's int-key fallback ("players.1.cp" reads players["1"]). */
export function readPath(root: unknown, path: string): unknown {
  let cur: unknown = root;
  for (const seg of path.split('.')) {
    if (seg === '') continue;
    if (Array.isArray(cur)) {
      const i = Number(seg);
      if (!Number.isInteger(i)) return undefined;
      cur = cur[i < 0 ? cur.length + i : i];
    } else if (cur !== null && typeof cur === 'object') {
      cur = (cur as Dict)[seg];
    } else {
      return undefined;
    }
    if (cur === undefined) return undefined;
  }
  return cur;
}

interface WindowLike {
  console?: { error: (...a: unknown[]) => void; warn: (...a: unknown[]) => void; log: (...a: unknown[]) => void; info?: (...a: unknown[]) => void; debug?: (...a: unknown[]) => void };
  addEventListener?(type: string, fn: (e: { message?: string; error?: unknown; reason?: unknown }) => void): void;
  requestAnimationFrame?(cb: () => void): number;
  document?: { documentElement?: { classList: { add(c: string): void; remove(c: string): void } } };
  __game?: GameTestApi;
}

const text = (a: readonly unknown[]): string => a.map((x) => (typeof x === 'string' ? x : x instanceof Error ? `${x.name}: ${x.message}` : (() => { try { return JSON.stringify(x); } catch { return String(x); } })())).join(' ');

/**
 * Install window.__game for `host` (idempotent per window: a second install
 * replaces the host, keeps the log). Hooks console.error / console.warn,
 * window 'error' and 'unhandledrejection' into the log.
 */
export function installGameTestApi(host: GameHost, win: WindowLike = globalThis as unknown as WindowLike): GameTestApi {
  const t0 = Date.now();
  const lines: LogEntry[] = win.__game ? (win.__game as unknown as { _lines: LogEntry[] })._lines ?? [] : [];
  let seq = lines.length > 0 ? lines[lines.length - 1].seq : 0;
  let last: DispatchSummary | null = null;
  const push = (level: LogLevel, source: string, txt: string): number => {
    seq += 1;
    lines.push({ seq, level, source, text: txt, t: Date.now() - t0 });
    if (lines.length > 5000) lines.splice(0, lines.length - 5000);
    return seq;
  };

  if (!win.__game && win.console) {
    const c = win.console;
    const wrap = (name: 'error' | 'warn' | 'log' | 'info' | 'debug', level: LogLevel): void => {
      const orig = c[name];
      if (typeof orig !== 'function') return;
      c[name] = (...a: unknown[]) => {
        push(level, 'console', text(a));
        orig.apply(c, a);
      };
    };
    wrap('error', 'error');
    wrap('warn', 'warning');
    wrap('log', 'info');
    wrap('info', 'info');
    wrap('debug', 'debug');
  }
  if (!win.__game && win.addEventListener) {
    win.addEventListener('error', (e: { message?: string; error?: unknown }) => push('error', 'pageerror', e.error instanceof Error ? `${e.error.name}: ${e.error.message}` : String(e.message ?? e)));
    win.addEventListener('unhandledrejection', (e: { reason?: unknown }) => push('error', 'unhandledrejection', e.reason instanceof Error ? `${e.reason.name}: ${e.reason.message}` : String(e.reason)));
  }

  const frame = (): Promise<void> => new Promise((res) => (win.requestAnimationFrame ? win.requestAnimationFrame(() => res()) : setTimeout(res, 16)));

  const api: GameTestApi & { _lines: LogEntry[] } = {
    version: 1,
    host: host.id,
    _lines: lines,
    getState: () => copy(host.getState()),
    getPath: (path) => copy(readPath(host.getState(), path)),
    phase: () => {
      const m = (host.getState().meta ?? {}) as Dict;
      const phase = Number(m.phase ?? -1);
      return { phase, name: PHASE_NAMES[phase] ?? String(phase), activePlayer: Number(m.active_player ?? 0), battleRound: Number(m.battle_round ?? 0), turnNumber: Number(m.turn_number ?? 0) };
    },
    availableActions: () => copy(host.availableActions ? host.availableActions() : []),
    dispatch: (action) => {
      let r: DispatchSummary;
      try {
        r = host.dispatch(copy(action));
      } catch (e) {
        // An engine throw (UnportedRuleError, a bug) is an error line and a failed dispatch, never a silent pass.
        const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
        push('error', 'engine', `dispatch ${String(action?.type)} threw: ${msg}`);
        const p = Number((host.getState().meta ?? {}).phase ?? -1);
        r = { success: false, error: msg, failure: 'threw', phaseBefore: p, phaseAfter: p, changes: 0, events: [] };
      }
      for (const i of r.issues ?? []) push('error', 'engine', `push_error (diff): ${i}`);
      last = copy(r);
      return copy(r);
    },
    lastResult: () => copy(last),
    selectUnit: (id) => (host.selectUnit ? host.selectUnit(id) : false),
    selectedUnit: () => (host.selectedUnit ? host.selectedUnit() : null),
    transitionToPhase: (p) => {
      if (!host.transitionToPhase) throw new Error(`host ${host.id} has no transitionToPhase`);
      host.transitionToPhase(p);
    },
    phaseProperty: (name) => {
      if (!host.phaseProperty) return { ok: false, error: `host ${host.id} has no phaseProperty` };
      try {
        return { ok: true, value: copy(host.phaseProperty(name)) ?? null };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
    pendingWindow: () => (host.pendingWindow ? copy(host.pendingWindow()) : null),
    hasScenarioSteps: () => typeof host.scenarioStep === 'function',
    scenarioStep: (step) => {
      if (!host.scenarioStep) return { status: 'unsupported', error: `host ${host.id} plays no scenario steps` };
      try {
        return copy(host.scenarioStep(copy(step)));
      } catch (e) {
        const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
        push('error', 'engine', `scenario step ${String(step?.act)} threw: ${msg}`);
        return { status: 'fail', error: msg };
      }
    },
    waitForIdle: async (timeoutMs = 10_000) => {
      const start = Date.now();
      for (;;) {
        await frame();
        if (!(host.busy?.() ?? false)) {
          await frame();
          await frame();
          if (!(host.busy?.() ?? false)) return { idle: true, waitedMs: Date.now() - start };
        }
        if (Date.now() - start > timeoutMs) return { idle: false, waitedMs: Date.now() - start };
      }
    },
    logs: (opts = {}) => copy(lines.filter((l) => l.seq > (opts.since ?? 0) && (!opts.levels || opts.levels.includes(l.level)))),
    errors: (since = 0) => copy(lines.filter((l) => l.seq > since && l.level === 'error')),
    mark: (label) => push('info', 'marker', `MARKER ${label}`),
    log: (level, txt, source = 'host') => void push(level, source, txt),
    regions: () => (host.regions ? copy(host.regions()) : {}),
    prepareScreenshot: () => win.document?.documentElement?.classList.add('game-test-screenshot'),
    restoreScreenshot: () => win.document?.documentElement?.classList.remove('game-test-screenshot'),
  };
  win.__game = api;
  return api;
}
