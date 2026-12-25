// window.__game for the game app (plan Phase 7): @w40k/game-test's test API over
// the running game's room, so the Playwright driver (GameDriver, the MCP-bridge
// commands) and the ported 40k/tests/scenarios drive the real app.
//
//   * window.__game is the GameTestApi (it replaces the App object that was there);
//     the App stays reachable as __game.app, __game.lines / __game.play are live
//     getters (e2e/run.ts reads them) and the App is the API's prototype, so its
//     other members read through too (the API's own names win: log, dispatch, …).
//   * The host follows whatever game the App shows now: the local room (hot-seat /
//     vs AI) or the online host's room; on a menu reads are empty and dispatch fails.
//   * ?scenario=<id>: once the App has started, the scenario's fixture save is loaded
//     (./scenarios/<id>.json, ./fixtures/<save>.w40ksave: served by the game-test
//     e2e server, not by the app build) and played as a hot-seat game: the saved phase
//     entered (START_GAME), then transition_to_phase as a room system result (ScenarioRunner's
//     katah policy after each, also as a system result).
//   * #app[data-ready="true"] when the page is ready for the driver (after the
//     scenario, if any); #boot-error shows a failed scenario boot.
//
// Reaches App / PlayScreen members that are private in TypeScript (play, deps,
// getTables, lines; local / hosted room, mounted board): Y1's suggested access
// paths. A rename there fails here loudly.

import { installGameTestApi } from '@w40k/game-test/api';
import type { GameTestApi } from '@w40k/game-test/api';
import { loadSaveInBrowser } from '@w40k/game-test/browser';
import { applyRoomSystemWrites, createRoomHost } from '@w40k/game-test/room-host';
import type { RoomLike } from '@w40k/game-test/room-host';
import { katahPolicyDiffs, prepareLoadedState } from '@w40k/game-test/scenario';
import type { Scenario } from '@w40k/game-test/scenario';
import { cloneValue } from '@w40k/engine/core';
import { loadAllFactionStratagemsDiffs } from '@w40k/engine/stratagems';
import type { App } from './app.ts';
import { PlayScreen } from './play.ts';
import { randomToken } from '../core/lobby.ts';
import type { GameConfig } from './play.ts';
import { startWatch } from './watch.ts';
import type { WatchSetup } from './watch.ts';

type Dict = { [key: string]: unknown };

interface AppInside {
  play: PlayScreen | null;
  lines: string[];
  deps(): ConstructorParameters<typeof PlayScreen>[0];
  getTables(): Promise<Dict>;
  log(line: string): void;
}
interface PlayInside {
  local: { room: RoomLike } | null;
  hosted: { room: RoomLike } | null;
  mounted: { ui: { select(id: string): void; selected?: string | null }; refresh(): void } | null;
}

const appRoot = (): HTMLElement => document.getElementById('app') as HTMLElement;

/** Resolves once main.ts has finished App.start() (body[data-ready="1"]). */
function appStarted(): Promise<void> {
  if (document.body.dataset.ready === '1') return Promise.resolve();
  return new Promise((resolve) => {
    const mo = new MutationObserver(() => {
      if (document.body.dataset.ready !== '1') return;
      mo.disconnect();
      resolve();
    });
    mo.observe(document.body, { attributes: true, attributeFilter: ['data-ready'] });
  });
}

async function fetchOk(url: string): Promise<Response> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r;
}

/**
 * ?scenario=<id>: the fixture state as a new hot-seat game, then transition_to_phase.
 * ?scenario=<id>&mode=host: the same state hosted online (this page is P1; the relay code and invite link are
 * shown in the lobby panel and P2 joins from it, as for a game started from the menu).
 */
async function bootScenario(app: AppInside, id: string, mode: 'hotseat' | 'host' = 'hotseat'): Promise<Scenario> {
  const sc = (await (await fetchOk(`./scenarios/${encodeURIComponent(id)}.json`)).json()) as Scenario;
  const bytes = new Uint8Array(await (await fetchOk(`./fixtures/${encodeURIComponent(String(sc.fixture))}.w40ksave`)).arrayBuffer());
  const loaded = await loadSaveInBrowser(bytes);
  if (!loaded.ok) throw new Error(`fixture ${sc.fixture} did not load: ${loaded.error}`);
  const tables = await app.getTables();
  const state = loaded.state as Dict;
  prepareLoadedState(state as never, sc, tables as never);
  // a scenario that plays rules fixes (defect fix plan §1: meta.rules_profile = { fixed: [ids] }): set before the game
  // is created, since the room's engine context takes its Godot-defect set from the initial state's profile
  if (sc.rules_profile !== undefined) (state.meta as Dict).rules_profile = sc.rules_profile;
  const seed = typeof sc.rng_seed === 'number' && sc.rng_seed >= 0 ? sc.rng_seed : 1;
  const cfg: GameConfig = { mode, label: `scenario ${sc.id}`, seed, aiSeed: seed + 1, inActionSeed: seed + 2 };
  const play = new PlayScreen(app.deps(), cfg, `scenario-${sc.id}-${Date.now().toString(36)}`);
  app.play = play;
  await play.startNew(state, mode === 'host' ? { tokens: { 1: randomToken(), 2: randomToken() } } : undefined);
  const inside = play as unknown as PlayInside;
  const room = inside.local?.room ?? inside.hosted?.room;
  if (!room) throw new Error(`scenario: the ${mode} game has no room`);
  // ScenarioRunner's hermetic settings: ability-card offers off unless the scenario opts in
  // (scenarioContext; the app's context is built inside PlayScreen, so it is set here).
  const optIn = ['custodes_abilities', 'sw_abilities', 'sm_abilities_a', 'sm_abilities_b', 'sm_abilities_c'].some((k) => sc[k] === true);
  room.ctx.settings.offersSuppressed = !optIn;
  // ScenarioRunner._katah_policy_on_phase_changed after Main._ready entered the saved phase.
  applyRoomSystemWrites(room, 'katah_policy', katahPolicyDiffs(room.state, sc));
  // TEST SETUP (e2e/shooting.ts): army-list edits and set-up writes a scenario names, applied as one room system
  // result (so every seat's client gets them) before the first action. Not rules: the scenario's own set-up, as
  // Godot's scenarios do it with execute_script (detachments + StratagemManager.load_faction_stratagems_for_player,
  // CP, model positions).
  // Godot's order (ScenarioRunner: the scenario's set-up runs AFTER transition_to_phase) with
  // test_setup_after_transition: true (or ?setup=after): applied by the caller once the phase is entered.
  if (!setupAfterTransition(sc)) applyTestSetup(app, room, sc);
  app.log(`[test-host] scenario ${sc.id}: fixture ${sc.fixture} loaded, phase ${String(room.state.meta?.phase)}`);
  return sc;
}

/** A scenario's TEST SETUP: detachments added per player (their stratagems loaded), CP set, raw set writes. */
interface TestSetup {
  /** the player's detachment SET (Godot's scenario set-ups: factions[p].merge({"detachment": X}) + load_faction_stratagems_for_player) */
  detachment?: { [player: string]: string };
  detachments?: { [player: string]: string[] };
  cp?: { [player: string]: number };
  writes?: Array<{ path: string; value?: unknown; op?: 'set' | 'remove' }>;
  /** flags erased from every unit that has them (Godot: u.flags.erase(k) over GameState.state.units) */
  erase_flags?: string[];
}

/** The scenario asks for Godot's order: test_setup after transition_to_phase (scenario field or ?setup=after). */
function setupAfterTransition(sc: Scenario): boolean {
  return sc.test_setup_after_transition === true || new URLSearchParams(window.location.search).get('setup') === 'after';
}

/** The scenario's TEST SETUP as one room system result (every seat's client gets it). */
function applyTestSetup(app: AppInside, room: RoomLike, sc: Scenario): void {
  const setup = testSetupChanges(room, sc.test_setup as TestSetup | undefined);
  if (setup.length === 0) return;
  applyRoomSystemWrites(room, 'test_setup', setup);
  app.log(`[test-host] scenario ${sc.id}: TEST SETUP ${setup.length} write(s) (${Object.keys(sc.test_setup as Dict).join(', ')})${setupAfterTransition(sc) ? ' after transition_to_phase' : ''}`);
}

function testSetupChanges(room: RoomLike, setup: TestSetup | undefined): Array<{ op: string; path: string; value?: unknown }> {
  if (!setup) return [];
  const out: Array<{ op: string; path: string; value?: unknown }> = [];
  const st = room.state as Dict;
  const factions = (st.factions ?? {}) as { [p: string]: { detachment?: string; detachments?: string[] } };
  if (setup.detachment) {
    const probe = cloneValue(st) as Dict;
    for (const [p, name] of Object.entries(setup.detachment)) {
      if (!factions[p]) throw new Error(`test_setup: no faction for P${p}`);
      out.push({ op: 'set', path: `factions.${p}.detachment`, value: name });
      out.push({ op: 'set', path: `factions.${p}.detachments`, value: [name] });
      ((probe.factions as Dict)[p] as Dict).detachment = name;
      ((probe.factions as Dict)[p] as Dict).detachments = [name];
    }
    out.push(...(loadAllFactionStratagemsDiffs(room.ctx as never, probe as never) as Array<{ op: string; path: string; value?: unknown }>));
  }
  if (setup.detachments) {
    // the stratagems of the new detachments: StratagemManager.load_faction_stratagems_for_player on a copy with them
    const probe = cloneValue(st) as Dict;
    for (const [p, names] of Object.entries(setup.detachments)) {
      const f = factions[p];
      if (!f) throw new Error(`test_setup: no faction for P${p}`);
      const own = Array.isArray(f.detachments) && f.detachments.length > 0 ? f.detachments : f.detachment ? [f.detachment] : [];
      const all = [...own, ...names.filter((d) => !own.includes(d))];
      out.push({ op: 'set', path: `factions.${p}.detachments`, value: all });
      ((probe.factions as Dict)[p] as Dict).detachments = all;
    }
    out.push(...(loadAllFactionStratagemsDiffs(room.ctx as never, probe as never) as Array<{ op: string; path: string; value?: unknown }>));
  }
  for (const [p, cp] of Object.entries(setup.cp ?? {})) out.push({ op: 'set', path: `players.${p}.cp`, value: cp });
  for (const k of setup.erase_flags ?? []) {
    for (const [uid, u] of Object.entries((st.units ?? {}) as { [id: string]: { flags?: Dict } })) if (u.flags && Object.hasOwn(u.flags, k)) out.push({ op: 'remove', path: `units.${uid}.flags.${k}` });
  }
  for (const w of setup.writes ?? []) out.push(w.op === 'remove' ? { op: 'remove', path: w.path } : { op: 'set', path: w.path, value: w.value });
  return out;
}

/** Installs window.__game over `app` (call once, instead of assigning the App). */
export function installAppTestHost(app: App, win: Window = window): GameTestApi {
  const a = app as unknown as AppInside;
  const play = (): PlayInside | null => a.play as unknown as PlayInside | null;
  const room = (): RoomLike | null => play()?.local?.room ?? play()?.hosted?.room ?? null;
  let scenario: Scenario | null = null;
  let selected: string | null = null;
  const host = createRoomHost(room, {
    id: 'web/apps/game',
    onChange: () => play()?.mounted?.refresh(),
    afterTransition: (r, tx) => {
      if (scenario) tx.apply('phase_enter', katahPolicyDiffs(r.state, scenario));
    },
    selectUnit(unitId: string | null): boolean {
      const m = play()?.mounted;
      const r = room();
      if (!m || !r) return false;
      if (unitId !== null && !Object.prototype.hasOwnProperty.call(r.state.units ?? {}, unitId)) return false;
      m.ui.select(unitId ?? '');
      selected = unitId;
      return true;
    },
    selectedUnit: () => play()?.mounted?.ui.selected || selected,
    regions: () => {
      const out: { [k: string]: { x: number; y: number; width: number; height: number } } = {};
      for (const [name, sel] of [['app', '#app'], ['board', '#board-host']] as const) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        out[name] = { x: r.x, y: r.y, width: r.width, height: r.height };
      }
      return out;
    },
  });
  const api = installGameTestApi(host, win as never);
  // The App's own members stay readable through __game (e2e/run.ts reads __game.lines and
  // __game.play.local.room): live getters for those, and the App as the prototype for the rest.
  Object.defineProperty(api, 'app', { value: app, enumerable: false });
  Object.defineProperty(api, 'lines', { get: () => a.lines, enumerable: false });
  Object.defineProperty(api, 'play', { get: () => a.play, enumerable: false });
  Object.setPrototypeOf(api, app);
  // AI1's watch API: __game.startWatch(setup) starts an AI-vs-AI game (armies, dispositions, layout,
  // deployment, mission, seed, a plan per seat, speed, paused) in the app; resolves with the room id once
  // the board is mounted. The topbar's Pause / Step / Speed drive it (as __game.watch.*).
  Object.defineProperty(api, 'startWatch', {
    enumerable: false,
    value: async (setup: WatchSetup): Promise<{ roomId: string; problems: string[] }> => {
      a.play?.close();
      const w = await startWatch(a.deps(), (await a.getTables()) as never, setup);
      a.play = w.play;
      return { roomId: w.roomId, problems: w.problems };
    },
  });
  // the AI controls as calls (the topbar's handlers): __game.watch (AI1's watch API, AI-vs-AI games only) and
  // __game.ai (any game with an AI seat: vs AI and watch)
  type AiCtl = { aiPauseToggle(): void; aiStep(): void; setAiDelayMs(ms: number): void; setAiSpeed(p: number): void; readonly aiSpeedPreset: number };
  const aiCtl = (mode?: string): AiCtl | null => {
    const m = (a.play as unknown as { cfg?: GameConfig } | null)?.cfg?.mode;
    return (mode === undefined ? m === 'vs_ai' || m === 'watch' : m === mode) ? (a.play as never) : null;
  };
  Object.defineProperty(api, 'watch', {
    enumerable: false,
    value: {
      pauseToggle: (): boolean => (aiCtl('watch')?.aiPauseToggle(), aiCtl('watch') !== null),
      step: (): boolean => (aiCtl('watch')?.aiStep(), aiCtl('watch') !== null),
      speed: (ms: number): boolean => (aiCtl('watch')?.setAiDelayMs(ms), aiCtl('watch') !== null),
    },
  });
  Object.defineProperty(api, 'ai', {
    enumerable: false,
    value: {
      pauseToggle: (): boolean => (aiCtl()?.aiPauseToggle(), aiCtl() !== null),
      /** Step (paused) / Continue (step-by-step). */
      step: (): boolean => (aiCtl()?.aiStep(), aiCtl() !== null),
      /** The AI speed preset (0 Fast, 1 Normal, 2 Slow, 3 Step-by-step). */
      setSpeed: (p: number): boolean => (aiCtl()?.setAiSpeed(p), aiCtl() !== null),
      get speed(): number | null {
        return aiCtl()?.aiSpeedPreset ?? null;
      },
    },
  });

  const id = new URLSearchParams(win.location.search).get('scenario');
  void appStarted()
    .then(async () => {
      if (id === null) return;
      scenario = await bootScenario(a, id, new URLSearchParams(win.location.search).get('mode') === 'host' ? 'host' : 'hotseat');
      if (typeof scenario.transition_to_phase === 'number') host.transitionToPhase!(scenario.transition_to_phase);
      const r = room();
      if (setupAfterTransition(scenario) && r !== null) applyTestSetup(a, r, scenario);
      (win as unknown as { __scenario: Scenario }).__scenario = scenario;
    })
    .then(
      () => {
        appRoot().dataset.ready = 'true';
      },
      (e: unknown) => {
        const msg = `boot failed: ${e instanceof Error ? `${e.name}: ${e.message}\n${e.stack ?? ''}` : String(e)}`;
        a.log(`[test-host] ${msg}`);
        let el = document.getElementById('boot-error');
        if (!el) {
          el = document.createElement('pre');
          el.id = 'boot-error';
          document.body.appendChild(el);
        }
        el.hidden = false;
        el.textContent = msg;
      },
    );
  return api;
}
