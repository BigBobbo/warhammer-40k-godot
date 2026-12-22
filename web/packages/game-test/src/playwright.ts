// The Playwright side of window.__game: what the Godot MCP bridge's commands
// do against the running game (dispatch_action, get_board_state,
// get_legal_actions, select_unit, transition_to_phase, capture_screenshot,
// read_debug_log, verify_delivery, scene_snapshot / diff_snapshot), done
// through page.evaluate on a browser game that installed the test API, plus a
// runner for the 40k/tests/scenarios JSON format.
//
// Typed against the few Page methods it uses (structural), so it works with
// any Playwright version and keeps @w40k/game-test free of a playwright import.

import type { Dict, DispatchSummary, LogEntry, LogLevel, PhaseInfo } from './api.ts';
import { checkCp, checkState, compareValue, godotActionResult, godotValue, MAPPED_CLICKS, offerMatches, PORTABLE_ACTS } from './scenario.ts';
import type { Scenario, ScenarioStep, StepCheck } from './scenario.ts';

export interface PageLike {
  evaluate<R, A = unknown>(fn: (arg: A) => R | Promise<R>, arg?: A): Promise<R>;
  waitForFunction(fn: string | (() => unknown), arg?: unknown, opts?: { timeout?: number }): Promise<unknown>;
  screenshot(opts: { path?: string; fullPage?: boolean; clip?: { x: number; y: number; width: number; height: number }; animations?: 'disabled' | 'allow' }): Promise<unknown>;
  on(event: 'console', fn: (msg: { type(): string; text(): string }) => void): unknown;
  on(event: 'pageerror', fn: (err: Error) => void): unknown;
  waitForTimeout(ms: number): Promise<void>;
}

// Every page.evaluate callback is serialized into the page: it must reach __game through globalThis, never a closure.
type GameWindow = { __game: import('./api.ts').GameTestApi };

/** A diff between two state snapshots: added / removed / changed paths (diff_snapshot). */
export interface StateDiff {
  added: string[];
  removed: string[];
  changed: Array<{ path: string; before: unknown; after: unknown }>;
}

/** Leaf paths of a JSON value (path -> value), arrays by index. */
export function flatten(v: unknown, prefix = '', out: Map<string, unknown> = new Map()): Map<string, unknown> {
  if (v !== null && typeof v === 'object') {
    const keys = Array.isArray(v) ? v.map((_, i) => String(i)) : Object.keys(v as Dict);
    if (keys.length === 0) out.set(prefix, Array.isArray(v) ? [] : {});
    for (const k of keys) flatten((v as Dict)[k], prefix === '' ? k : `${prefix}.${k}`, out);
  } else {
    out.set(prefix, v);
  }
  return out;
}

export function diffStates(before: unknown, after: unknown, ignore: RegExp | null = null): StateDiff {
  const a = flatten(before);
  const b = flatten(after);
  const d: StateDiff = { added: [], removed: [], changed: [] };
  for (const [k, v] of b) {
    if (ignore && ignore.test(k)) continue;
    if (!a.has(k)) d.added.push(k);
    else if (JSON.stringify(a.get(k)) !== JSON.stringify(v)) d.changed.push({ path: k, before: a.get(k), after: v });
  }
  for (const k of a.keys()) if (!b.has(k) && !(ignore && ignore.test(k))) d.removed.push(k);
  return d;
}

export interface Assertion {
  /** A dotted state path ("units.U_A.flags.battle_shocked"). */
  path: string;
  equals?: unknown;
  not_equals?: unknown;
  exists?: boolean;
  contains?: unknown;
  gte?: number;
  lte?: number;
  label?: string;
}

export interface VerifyOptions {
  /** meta.phase the game must be in (int or name). */
  expectedPhase?: number | string;
  /** Only log lines after this marker seq count (__game.mark). */
  sinceMarker?: number;
  /** State assertions (Godot verify_delivery's `assertions`). */
  assertions?: Assertion[];
  /** Error lines matching any of these are tolerated (known, documented noise). */
  allowErrors?: RegExp[];
  /** Also require the last dispatch to have succeeded. */
  lastDispatchSucceeded?: boolean;
}

export interface VerifyCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface VerifyReport {
  verdict: 'PASS' | 'FAIL';
  checks: VerifyCheck[];
  phase: PhaseInfo | null;
  errors: LogEntry[];
}

/** Steps the driver always plays itself (browser-level), even when the host plays scenario steps. */
export const BROWSER_ACTS = new Set(['screenshot', 'verify_delivery', 'select_unit', 'expect_offered', 'dispatch_offered']);

export interface StepResult {
  index: number;
  act: string;
  status: 'pass' | 'fail' | 'unsupported' | 'blocked';
  detail: string;
  screenshot?: string;
}

export interface ScenarioReport {
  id: string;
  viewport: string;
  status: 'pass' | 'fail' | 'unsupported' | 'blocked';
  steps: StepResult[];
  verify: VerifyReport | null;
  screenshots: string[];
}

/** The driver for one page with window.__game. */
export class GameDriver {
  readonly page: PageLike;
  /** Console / page errors seen by Playwright itself (also before __game exists). */
  readonly pageErrors: string[] = [];

  constructor(page: PageLike) {
    this.page = page;
    page.on('pageerror', (e: Error) => this.pageErrors.push(`${e.name}: ${e.message}`));
    page.on('console', (m: { type(): string; text(): string }) => {
      if (m.type() === 'error') this.pageErrors.push(`console.error: ${m.text()}`);
    });
  }

  /** Wait until the page installed __game (and its game is ready). */
  async ready(timeoutMs = 60_000): Promise<void> {
    await this.page.waitForFunction('window.__game !== undefined && document.getElementById("app")?.dataset.ready === "true" || document.getElementById("boot-error")?.hidden === false', undefined, { timeout: timeoutMs });
    const bootError = await this.page.evaluate(() => {
      const el = (globalThis as unknown as { document: Document }).document.getElementById('boot-error');
      return el && !el.hidden ? el.textContent : null;
    });
    if (bootError) throw new Error(bootError);
    await this.idle();
  }

  // ── the MCP bridge commands ──
  /** get_board_state */
  state(): Promise<Dict> {
    return this.page.evaluate(() => (globalThis as unknown as GameWindow).__game.getState());
  }
  path(path: string): Promise<unknown> {
    return this.page.evaluate((p: string) => (globalThis as unknown as GameWindow).__game.getPath(p), path);
  }
  phase(): Promise<PhaseInfo> {
    return this.page.evaluate(() => (globalThis as unknown as GameWindow).__game.phase());
  }
  /** get_legal_actions */
  available(): Promise<Dict[]> {
    return this.page.evaluate(() => (globalThis as unknown as GameWindow).__game.availableActions());
  }
  /** dispatch_action (then waits until the page painted) */
  async dispatch(action: Dict): Promise<DispatchSummary> {
    const r = await this.page.evaluate((a: Dict) => (globalThis as unknown as GameWindow).__game.dispatch(a), action);
    await this.idle();
    return r;
  }
  /** select_unit */
  async select(unitId: string | null): Promise<boolean> {
    const ok = await this.page.evaluate((id: string | null) => (globalThis as unknown as GameWindow).__game.selectUnit(id), unitId);
    await this.idle();
    return ok;
  }
  /** transition_to_phase */
  async transition(phase: number): Promise<void> {
    await this.page.evaluate((p: number) => (globalThis as unknown as GameWindow).__game.transitionToPhase(p), phase);
    await this.idle();
  }
  idle(timeoutMs = 10_000): Promise<{ idle: boolean; waitedMs: number }> {
    return this.page.evaluate((t: number) => (globalThis as unknown as GameWindow).__game.waitForIdle(t), timeoutMs);
  }
  /** read_debug_log */
  logs(since = 0, levels?: LogLevel[]): Promise<LogEntry[]> {
    return this.page.evaluate((a: { since: number; levels?: LogLevel[] }) => (globalThis as unknown as GameWindow).__game.logs(a), { since, ...(levels ? { levels } : {}) });
  }
  mark(label: string): Promise<number> {
    return this.page.evaluate((l: string) => (globalThis as unknown as GameWindow).__game.mark(l), label);
  }
  /** capture_screenshot (full page, or a named region of __game.regions()) */
  async screenshot(path: string, region?: string): Promise<string> {
    await this.page.evaluate(() => (globalThis as unknown as GameWindow).__game.prepareScreenshot());
    await this.idle();
    const clip = region ? (await this.page.evaluate(() => (globalThis as unknown as GameWindow).__game.regions()))[region] : undefined;
    await this.page.screenshot({ path, fullPage: !clip, ...(clip ? { clip } : {}), animations: 'disabled' });
    await this.page.evaluate(() => (globalThis as unknown as GameWindow).__game.restoreScreenshot());
    return path;
  }
  /** scene_snapshot: the state copy to diff against later. */
  snapshot(): Promise<Dict> {
    return this.state();
  }
  /** diff_snapshot: what changed in the state since `before` (phase_state and history excluded by default). */
  async diffSince(before: Dict, ignore: RegExp | null = /^(phase_log|history)\./): Promise<StateDiff> {
    return diffStates(before, await this.state(), ignore);
  }

  /** verify_delivery: the one-call gate (game present, no errors, expected phase, assertions). */
  async verify(opts: VerifyOptions = {}): Promise<VerifyReport> {
    const checks: VerifyCheck[] = [];
    const present = await this.page.evaluate(() => typeof (globalThis as unknown as Partial<GameWindow>).__game === 'object');
    checks.push({ name: 'game.present', ok: present, detail: present ? 'window.__game installed' : 'window.__game missing' });
    if (!present) return { verdict: 'FAIL', checks, phase: null, errors: [] };
    const allow = opts.allowErrors ?? [];
    const errors = (await this.page.evaluate((since: number) => (globalThis as unknown as GameWindow).__game.errors(since), opts.sinceMarker ?? 0)).filter((e) => !allow.some((r) => r.test(e.text)));
    checks.push({ name: 'log.no_errors', ok: errors.length === 0, detail: errors.length === 0 ? 'no error lines' : errors.slice(0, 5).map((e) => `[${e.source}] ${e.text}`).join(' | ') });
    const pageErr = this.pageErrors.filter((t) => !allow.some((r) => r.test(t)));
    checks.push({ name: 'page.no_errors', ok: pageErr.length === 0, detail: pageErr.length === 0 ? 'no console / page errors' : pageErr.slice(0, 5).join(' | ') });
    const phase = await this.phase();
    if (opts.expectedPhase !== undefined) {
      const want = opts.expectedPhase;
      const ok = typeof want === 'number' ? phase.phase === want : phase.name === want;
      checks.push({ name: 'phase', ok, detail: `${phase.name} (${phase.phase}) vs expected ${String(want)}` });
    }
    if (opts.lastDispatchSucceeded) {
      const last = await this.page.evaluate(() => (globalThis as unknown as GameWindow).__game.lastResult());
      checks.push({ name: 'last_dispatch', ok: last?.success === true, detail: last ? (last.success ? 'success' : `refused: ${last.error ?? last.failure}`) : 'no dispatch yet' });
    }
    if (opts.assertions && opts.assertions.length > 0) {
      const st = await this.state();
      for (const a of opts.assertions) {
        const c = checkState(st, a as unknown as Dict);
        checks.push({ name: `assert ${a.label ?? a.path}`, ok: c.ok, detail: c.detail });
      }
    }
    return { verdict: checks.every((c) => c.ok) ? 'PASS' : 'FAIL', checks, phase, errors };
  }

  /**
   * Play a scenario (40k/tests/scenarios format) on a page that loaded its fixture
   * (?scenario=<id>). Screenshots go to `${shotDir}/${prefix}${label}.png`.
   */
  async runScenario(scenario: Scenario, o: { shotDir: string; prefix?: string; viewport?: string } ): Promise<ScenarioReport> {
    const prefix = o.prefix ?? '';
    const rep: ScenarioReport = { id: scenario.id, viewport: o.viewport ?? '', status: 'pass', steps: [], verify: null, screenshots: [] };
    const startState = await this.state();
    const startCp: Dict = {};
    for (const p of Object.keys(startState.players ?? {})) startCp[p] = startState.players[p].cp ?? 0;
    const marker = await this.mark(`scenario ${scenario.id} start`);
    const hostSteps = await this.page.evaluate(() => (globalThis as unknown as GameWindow).__game.hasScenarioSteps());
    for (let i = 0; i < scenario.steps.length; i++) {
      const s: ScenarioStep = scenario.steps[i];
      const r: StepResult = { index: i, act: s.act, status: 'pass', detail: '' };
      const delegate = hostSteps && !BROWSER_ACTS.has(s.act);
      if (delegate) {
        // The host's own scenario engine plays the step (Y3b's harness: same semantics as its engine-side run).
        const o = await this.page.evaluate((st: Dict) => (globalThis as unknown as GameWindow).__game.scenarioStep(st), s as Dict);
        r.status = o.status === 'blocked' ? 'blocked' : o.status;
        r.detail = o.status === 'pass' ? `${s.act} (host scenario engine)` : `${o.blockedBy ? `[${o.blockedBy}] ` : ''}${o.error ?? o.status}`;
        await this.idle();
      } else if (!PORTABLE_ACTS.has(s.act)) {
        r.status = 'unsupported';
        r.detail = `${s.act} drives a Godot node / input device: not portable`;
      } else {
        const c = await this.step(s, startCp, o.shotDir, prefix, r, marker);
        r.status = c.ok ? 'pass' : c.unsupported ? 'unsupported' : 'fail';
        r.detail = c.detail;
      }
      if (r.screenshot) rep.screenshots.push(r.screenshot);
      rep.steps.push(r);
      if (r.status !== 'pass') {
        rep.status = r.status;
        break;
      }
    }
    rep.verify = await this.verify({ sinceMarker: marker });
    if (rep.status === 'pass' && rep.verify.verdict !== 'PASS') rep.status = 'fail';
    return rep;
  }

  private async step(s: ScenarioStep, startCp: Dict, shotDir: string, prefix: string, r: StepResult, marker: number): Promise<StepCheck & { unsupported?: boolean }> {
    switch (s.act) {
      case 'wait_seconds':
        await this.page.waitForTimeout(Math.min(Number(s.seconds ?? 0) * 1000, 2000));
        await this.idle();
        return { ok: true, detail: `waited (capped at 2 s; the engine has no timers)` };
      case 'wait_frames':
      case 'wait_for_tweens': {
        const w = await this.idle(Number(s.timeout_s ?? 10) * 1000);
        return { ok: w.idle, detail: `idle after ${w.waitedMs} ms` };
      }
      case 'expect_state':
        return checkState(await this.state(), s);
      case 'expect_phase': {
        const p = await this.phase();
        const c = compareValue(p.phase, s);
        return { ok: c.ok, detail: `meta.phase: ${c.detail}` };
      }
      case 'expect_cp':
        return checkCp(await this.state(), startCp, s);
      case 'dispatch_action': {
        const res = await this.dispatch(s.action as Dict);
        return { ok: true, detail: `${String((s.action as Dict).type)} -> ${res.success ? 'success' : `refused: ${res.error ?? res.failure}`}` };
      }
      case 'dispatch_offered': {
        // game-test: pick the offered action matching `match` (as a player clicks it in the action list), optionally merged with `with`.
        const offers = await this.available();
        const o = offers.find((x) => offerMatches(x, s.match as Dict));
        if (!o) return { ok: false, detail: `no offered action matches ${JSON.stringify(s.match)}; offered: ${offers.map((x) => x.type).join(', ')}` };
        const res = await this.dispatch({ ...o, ...((s.with as Dict) ?? {}) });
        return { ok: true, detail: `${String(o.type)} (offered) -> ${res.success ? 'success' : `refused: ${res.error ?? res.failure}`}` };
      }
      case 'expect_action_result': {
        const last = await this.page.evaluate(() => (globalThis as unknown as GameWindow).__game.lastResult());
        if (last === null) return { ok: false, detail: 'no prior dispatch_action result' };
        // ScenarioRunner reads paths in the dict execute_action returned (handler fields at the top level).
        const res = godotActionResult(last as unknown as Dict);
        const path = String(s.path ?? '');
        const actual = godotValue(path === '' ? res : path.split('.').reduce<unknown>((cur, k) => (cur !== null && typeof cur === 'object' ? (cur as Dict)[k] : undefined), res));
        const c = compareValue(actual, s);
        return { ok: c.ok, detail: `last_result[${path}]: ${c.detail}${last.success ? '' : ` (${last.error ?? last.failure})`}` };
      }
      case 'expect_offered': {
        // game-test: an offer matching `match` is (or, with "absent": true, is not) in get_available_actions.
        const offers = await this.available();
        const found = offers.some((x) => offerMatches(x, s.match as Dict));
        const want = !s.absent;
        return { ok: found === want, detail: `${JSON.stringify(s.match)} ${found ? 'offered' : 'not offered'}` };
      }
      case 'expect_phase_property': {
        const v = await this.page.evaluate((n: string) => (globalThis as unknown as GameWindow).__game.phaseProperty(n), String(s.property));
        if (!v.ok) return { ok: false, unsupported: true, detail: `phase.${String(s.property)}: ${v.error}` };
        const c = compareValue(godotValue(v.value), s);
        return { ok: c.ok, detail: `phase.${String(s.property)}: ${c.detail}` };
      }
      case 'click_if_visible': {
        const m = MAPPED_CLICKS[String(s.node ?? '')];
        if (!m) return { ok: false, unsupported: true, detail: `click_if_visible ${String(s.node)}: no engine meaning mapped` };
        if (m === 'noop') return { ok: true, detail: `${String(s.node)}: no game-state effect (mapped no-op)` };
        const w = await this.page.evaluate(() => (globalThis as unknown as GameWindow).__game.pendingWindow());
        if (w === null) return { ok: true, detail: 'StratagemDialog not shown (no window waiting): click_if_visible does nothing' };
        const r = await this.dispatch({ type: 'DECLINE_WINDOW_STRATAGEM', player: w.player, window_id: w.window_id, dont_offer_again: false });
        return { ok: r.success, detail: `StratagemDialog Decline -> DECLINE_WINDOW_STRATAGEM ${w.window_id}: ${r.success ? 'success' : r.error}` };
      }
      case 'select_unit': {
        const ok = await this.select(s.unit_id === null ? null : String(s.unit_id));
        return { ok, detail: `selected ${String(s.unit_id)}` };
      }
      case 'screenshot': {
        const file = `${shotDir}/${prefix}${String(s.label ?? 'shot')}.png`;
        await this.screenshot(file, s.region ? String(s.region) : undefined);
        r.screenshot = file;
        return { ok: true, detail: file };
      }
      case 'verify_delivery': {
        const v = await this.verify({ sinceMarker: marker, ...(s.expected_phase !== undefined ? { expectedPhase: s.expected_phase as number } : {}), ...(s.assertions ? { assertions: s.assertions as Assertion[] } : {}) });
        return { ok: v.verdict === 'PASS', detail: v.checks.map((c) => `${c.ok ? 'ok' : 'FAIL'} ${c.name}: ${c.detail}`).join('; ') };
      }
    }
    return { ok: false, detail: `unhandled ${s.act}` };
  }
}

