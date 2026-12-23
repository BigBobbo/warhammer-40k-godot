// The Playwright driver without a browser: an in-process PageLike whose
// page.evaluate runs the callback here, against globalThis.__game (exactly
// what the callback reads in a page), with JSON round-trips at the boundary.
// Used by the unit tests and scripts/run-all.ts (every Godot scenario).

import { installGameTestApi } from './api.ts';
import type { Dict, GameTestApi } from './api.ts';
import type { PageLike } from './playwright.ts';
import { startScenarioGame } from './scenario.ts';
import type { Scenario } from './scenario.ts';
import type { EngineData } from '@w40k/engine/engine';
import type { State } from '@w40k/engine/core';

export interface InProcessPage extends PageLike {
  shots: string[];
}

export function inProcessPage(): InProcessPage {
  const shots: string[] = [];
  return {
    shots,
    evaluate: async <R, A>(fn: (a: A) => R | Promise<R>, arg?: A) => JSON.parse(JSON.stringify((await fn(arg as A)) ?? null)) as R,
    waitForFunction: async () => true,
    screenshot: async (o: { path?: string }) => void shots.push(String(o.path)),
    on: () => undefined,
    waitForTimeout: async () => {},
  };
}

/** A window stand-in for installGameTestApi: console, listeners, rAF. */
export function fakeWindow(): Dict {
  const listeners: { [t: string]: Array<(e: unknown) => void> } = {};
  return {
    console: { error: () => {}, warn: () => {}, log: () => {}, info: () => {}, debug: () => {} },
    addEventListener: (t: string, f: (e: unknown) => void) => (listeners[t] ??= []).push(f),
    fire: (t: string, e: unknown) => (listeners[t] ?? []).forEach((f) => f(e)),
    requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
  };
}

/**
 * A scenario's game in-process with window.__game on globalThis (what the
 * test host does in a page); the engine logger feeds the API's log.
 */
export function inProcessGame(state: State, sc: Scenario, data: EngineData): { api: GameTestApi; win: Dict } {
  const win = fakeWindow();
  let api: GameTestApi | null = null;
  const logger = {
    debug: () => {},
    info: () => {},
    warn: (m: string) => api?.log('warning', m, 'engine'),
    error: (m: string) => api?.log('error', m, 'engine'),
  };
  const host = startScenarioGame(state, sc, data, {}, logger);
  api = installGameTestApi(host, win as never);
  (globalThis as unknown as { __game: GameTestApi }).__game = api;
  return { api, win };
}
