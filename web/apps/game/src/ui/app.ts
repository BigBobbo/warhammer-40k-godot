// The app's menus (Godot MainMenu + LobbyUI + SettingsMenu): main menu with the version
// badge and What's New, New game (mode, armies, dispositions, terrain, deployment, seed —
// the state is built by @w40k/board's setup.buildNewGame, which runs the engine's
// initializeMission), Join (code / invite link), Resume (games stored in this browser),
// Settings. The game screen is PlayScreen (play.ts).
import { dismissHint, hintDismissed, homeScreenWay } from './phone-habits.ts';
import { buildNewGame, setupOptions } from '@w40k/board/setup';
import { mountSecondaryModePicker, secondaryChoicesConfig, secondaryChoicesMissing } from '@w40k/ui-kit';
import { createEngineContext } from '@w40k/engine/engine-context';
import { applyChanges } from '@w40k/engine/core';
import { newGameChanges } from '@w40k/engine/engine';
import type { SetupTables } from '@w40k/board/setup';
import { loadSettings, relayUrlFor, saveSettings } from '../core/settings.ts';
import { CloudArmies, addCloudArmies, cloudBaseUrl, sortArmyOptions } from '../core/cloud-armies.ts';
import { CloudSaves } from '../core/cloud-saves.ts';
import type { ArmyOption, ArmySortMode } from '../core/cloud-armies.ts';
import { mountGameSettings } from './settings-screen.ts';
import { dispositionChoice } from '../core/dispositions.ts';
import { isNewAi, modeForSeatTypes, seatTypesForMode } from '../core/seats.ts';
import type { AiKind, SeatType } from '../core/seats.ts';
import type { GameMode, Settings } from '../core/settings.ts';
import { unseenReleases, versionBadge } from '../core/whats-new.ts';
import { forgetGame, formatCode, normalizeCode, parseInvite, randomToken, resumable, saveGame as saveLobby } from '../core/lobby.ts';
import type { OnlineGame } from '../core/lobby.ts';
import { RELEASES, armyDate, armyList, armyText, loadAiData, loadTables } from './data.ts';
import { primaryCards } from '@w40k/engine/missions/primary';
import { listPlanEntries } from '@w40k/ai/plans/store';
import { mountPlanBrowser } from '../plans/browser.ts';
import { keepSelection, planOptions } from '../plans/model.ts';
import type { PlanBrowserModel } from '../plans/model.ts';
import type { AiData } from '@w40k/ai/data';
import { browserPlanFiles } from '../plans/storage.ts';
import { prepareEditorState } from '../plans/editor-model.ts';
import { SimulatorView } from '../plans/simulator.ts';
import { PlayScreen } from './play.ts';
import { startWatch } from './watch.ts';
import type { WatchSetup } from './watch.ts';
import { PHASE_NAMES, parseGodotJson } from '@w40k/engine/state';
import { branchMover, branchWhere, originNote, parseWhatIfHash, takeHandoff, withSeats } from '../core/handoff.ts';
import type { WhatIfHandoff } from '../core/handoff.ts';
import type { ContinueFrom, GameConfig, PlayHooks } from './play.ts';
import { bundleSource, isBundle, isStoredReplay, memoryReplayStore, PHASE_NAMES as REPLAY_PHASE_NAMES, replaySource } from '../core/replay.ts';
import type { ReplayMeta, ReplaySource, ReplayStore, StoredReplay } from '../core/replay.ts';
import { idbReplayStore } from './replay-store.ts';
import { ReplayViewer } from './replay-viewer.ts';
import { mountSaveLoad } from './save-load.ts';
import * as Tut from './tutorial/index.ts';
import { loadProgress, noteNudgeShown, noteRealGameStarted, shouldShowNudge } from '@w40k/tutorial';

type Dict = { [key: string]: unknown };
const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const MODE_LABELS: { [m in GameMode]: string } = { hotseat: 'Hot-seat (two players, this device)', vs_ai: 'Versus the AI', watch: 'Watch AI vs AI', host: 'Host an online game', join: 'Join an online game' };

export class App {
  readonly root: HTMLElement;
  settings: Settings;
  private tables: SetupTables | null = null;
  private play: PlayScreen | null = null;
  private cloud: CloudArmies | null = null;
  private saves: CloudSaves | null = null;
  readonly lines: string[] = [];
  private installPrompt: { prompt(): Promise<void> } | null = null;
  /** The Battle Simulator while it is open (tests read it). */
  simulator: SimulatorView | null = null;
  /** Recorded games (Godot ReplayManager's user://replays/): IndexedDB, in memory where the browser has none. */
  readonly replays: ReplayStore = typeof indexedDB === 'undefined' ? memoryReplayStore() : idbReplayStore();
  private viewer: ReplayViewer | null = null;
  /** The AI Plans screen's model while it is open (tests read it). */
  plans: PlanBrowserModel | null = null;
  /** The P2 AI Plan picker's last value (MainMenu keeps the previous selection across refreshes). */
  /** The plan picked for each AI seat this session (MainMenu._selected_plan_value per seat; kept across rebuilds). */
  private seatPlans: { [p: number]: string } = { 1: '', 2: '' };
  /** vs AI's AI seat as last picked on the form (P2 by default, as Godot's player2_type = AI). */
  private aiSeatPick: 1 | 2 = 2;

  constructor(root: HTMLElement) {
    this.root = root;
    this.settings = loadSettings(localStorage);
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.installPrompt = e as unknown as { prompt(): Promise<void> };
      const b = document.getElementById('btn-install');
      if (b) b.hidden = false;
      this.homeScreenHint();
    });
  }

  /** The menu's hint on a phone: from the Home Screen the game runs without the browser's bars (iPhone Safari has no other way). */
  private homeScreenHint(): void {
    const el = document.getElementById('home-screen-hint');
    if (el === null) return;
    const mm = (q: string): boolean => window.matchMedia(q).matches;
    const standalone = mm('(display-mode: standalone)') || (navigator as { standalone?: boolean }).standalone === true;
    const way = hintDismissed() ? null : homeScreenWay({ ua: navigator.userAgent, touchPoints: navigator.maxTouchPoints, standalone, canPrompt: this.installPrompt !== null, coarse: mm('(pointer: coarse)') });
    el.hidden = way === null;
    if (way === null) return;
    const how = way === 'ios' ? 'tap <b>Share</b>, then <b>Add to Home Screen</b>, and open it from there.' : 'install it on your Home Screen.';
    el.innerHTML = `<p><b>More room for the board:</b> ${how}</p><div class="buttons">${way === 'prompt' ? '<button class="primary" data-hint="install">Install</button>' : ''}<button data-hint="no">Not now</button></div>`;
    el.onclick = (e) => {
      const what = (e.target as HTMLElement).closest<HTMLElement>('[data-hint]')?.dataset.hint;
      if (what === undefined) return;
      if (what === 'install') void this.installPrompt?.prompt();
      dismissHint();
      el.hidden = true;
      this.log(`home screen hint: ${what}`);
    };
  }

  log(line: string): void {
    this.lines.push(`${new Date().toISOString().slice(11, 19)} ${line}`);
    if (this.lines.length > 400) this.lines.shift();
    console.info(`[game] ${line}`);
  }

  private save(): void {
    saveSettings(localStorage, this.settings);
  }

  async start(): Promise<void> {
    // an invite link opened while the app is already open is a same-document navigation
    window.addEventListener('hashchange', () => void this.fromInvite());
    window.addEventListener('hashchange', () => void this.fromWhatIf());
    if (await this.fromInvite()) return;
    if (this.fromWhatIf()) return;
    this.menu();
  }

  /**
   * The page's #whatif=<key> (the what-if's "Play this branch", core/handoff.ts): take the one-time record (it is
   * deleted), clear the hash so a reload does not take it again, and offer to play the branch.
   */
  private fromWhatIf(): boolean {
    const key = parseWhatIfHash(location.hash);
    if (key === null) return false;
    history.replaceState(null, '', location.pathname + location.search);
    if (this.play !== null) return true; // already in a game: ignore
    const r = takeHandoff(localStorage, key);
    if (!r.ok) {
      this.log(`what-if branch ${key}: ${r.error}`);
      this.screen('whatif-start', `<h2>Play this branch</h2><p id="whatif-error" class="problem">${esc(r.error)}</p><button id="btn-back">Main menu</button>`);
      document.getElementById('btn-back')?.addEventListener('click', () => this.menu());
      return true;
    }
    this.log(`what-if branch ${key}: "${r.rec.label}" at ${branchWhere(r.rec.state, PHASE_NAMES)} (hash ${r.rec.stateHash})`);
    this.whatIfScreen(r.rec);
    return true;
  }

  /** "Play this branch": where it starts, hot-seat or versus the AI (you choose your side, default the side to
   *  move; the AI takes the other: GameConfig.aiSeat, Y1), Start. */
  private whatIfScreen(rec: WhatIfHandoff): void {
    const mover = branchMover(rec.state);
    this.screen('whatif-start', `<h2>Play this branch</h2>
      <p id="whatif-label"><b>${esc(rec.label)}</b></p>
      ${rec.steps.length ? `<p id="whatif-steps" class="small">${rec.steps.map(esc).join(' → ')}</p>` : ''}
      <p id="whatif-where" data-hash="${esc(rec.stateHash)}">Starts at ${esc(branchWhere(rec.state, PHASE_NAMES))}, exactly as the what-if left it.</p>
      <form id="whatif-form" onsubmit="return false">
        <label>Mode <select id="whatif-mode"><option value="hotseat">${esc(MODE_LABELS.hotseat)}</option><option value="vs_ai">${esc(MODE_LABELS.vs_ai)}</option></select></label>
        <label id="whatif-side-row" style="display:none">You play <select id="whatif-side"><option value="1"${mover === 1 ? ' selected' : ''}>Player 1</option><option value="2"${mover === 2 ? ' selected' : ''}>Player 2</option></select></label>
        <p class="small" id="whatif-vs-ai-note" style="display:none">The AI plays the other side. Player ${mover} is to move.</p>
        <div class="row"><button id="btn-back" type="button">Main menu</button><button id="btn-whatif-start" class="primary" type="button">Start</button></div>
        <p id="whatif-problem" class="problem"></p>
      </form>`);
    const $ = (id: string) => document.getElementById(id) as HTMLInputElement;
    // (CSS overrides [hidden] on these rows, so style.display; the AI seat is GameConfig.aiSeat: play.ts aiSeats)
    $('whatif-mode').addEventListener('change', () => {
      const show = $('whatif-mode').value === 'vs_ai' ? '' : 'none';
      for (const id of ['whatif-vs-ai-note', 'whatif-side-row']) (document.getElementById(id) as HTMLElement).style.display = show;
    });
    $('btn-back').addEventListener('click', () => this.menu());
    $('btn-whatif-start').addEventListener('click', async () => {
      ($('btn-whatif-start') as unknown as HTMLButtonElement).disabled = true;
      try {
        await this.getTables();
        const mode = $('whatif-mode').value === 'vs_ai' ? 'vs_ai' : 'hotseat';
        const ai: 1 | 2 | null = mode === 'vs_ai' ? ($('whatif-side').value === '2' ? 1 : 2) : null;
        // the dice of the game go on from the room's own seed (a played branch rolls its own; Y1)
        const seed = Math.floor(Math.random() * 1e9);
        const cfg: GameConfig = { mode, label: `What-if: ${rec.label}`, seed, aiSeed: seed + 1, inActionSeed: seed + 2, origin: originNote(rec), ...(ai !== null ? { aiSeat: ai } : {}) };
        const roomId = `g-${randomToken(9)}`;
        this.play = new PlayScreen(this.deps(), cfg, roomId);
        this.log(`what-if branch: start ${mode}${ai ? ` (AI player ${ai})` : ''}, seed ${seed}`);
        await this.play.startNew(withSeats(rec.state, ai), undefined, { midGame: true });
      } catch (e) {
        this.log(`what-if branch failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
        const p = document.getElementById('whatif-problem');
        if (p) p.textContent = `Could not start: ${String(e)}`;
        ($('btn-whatif-start') as unknown as HTMLButtonElement).disabled = false;
      }
    });
  }

  /** The page's #join=… invite, if any: join it (the hash is cleared so a reload does not re-join). */
  private async fromInvite(): Promise<boolean> {
    const inv = parseInvite(location.hash);
    if (inv === null) return false;
    history.replaceState(null, '', location.pathname + location.search);
    if (this.play !== null) {
      // the host left and this guest waits for its new code: the new invite is that code (as "Join again" > Join),
      // whichever game it names; in a running game an invite is ignored
      if (!this.play.awaitingNewCode()) {
        this.log(`invite ${formatCode(inv.code)} ignored: already in a game`);
        return true;
      }
      this.log(`invite ${formatCode(inv.code)} while the host is gone: joining it`);
      this.play.close();
      this.play = null;
    }
    await this.joinWith(inv.code, inv.roomId, inv.token);
    return true;
  }

  private screen(name: string, html: string): void {
    this.root.innerHTML = `<section id="${name}" class="screen">${html}</section>`;
    document.body.dataset.screen = name;
  }

  /** The relay's save store (cloud saves; the cloud armies' player id; a new one when the relay URL changes). */
  private cloudSaves(): CloudSaves {
    const base = cloudBaseUrl(relayUrlFor(this.settings, location));
    if (this.saves === null || this.saves.base !== base) {
      this.saves = new CloudSaves(base, () => this.cloudArmies().playerId(), (url, init) => fetch(url, init), { log: (l) => this.log(l) });
      this.log(`cloud saves: ${base}/api/saves`);
    }
    return this.saves;
  }

  /** The relay's army store (Settings → relay URL; a new one when the URL changes). */
  private cloudArmies(): CloudArmies {
    const base = cloudBaseUrl(relayUrlFor(this.settings, location));
    if (this.cloud === null || this.cloud.base !== base) this.cloud = new CloudArmies(base, localStorage, (url, init) => fetch(url, init));
    return this.cloud;
  }

  private async getTables(): Promise<SetupTables> {
    this.tables ??= await loadTables();
    return this.tables;
  }

  // ── main menu ────────────────────────────────────────────────────────

  menu(): void {
    this.play = null;
    const unseen = unseenReleases(RELEASES, this.settings.lastSeenVersion);
    const latest = RELEASES[0];
    const games = resumable(localStorage);
    this.screen('menu', `
      <h1>Warhammer 40,000 <small>11th edition tabletop simulator</small></h1>
      <div id="version" title="${esc(latest?.summary ?? '')}">${esc(versionBadge(RELEASES))}</div>
      <nav class="menu-buttons">
        <button id="btn-new" class="primary">New game</button>
        <button id="btn-load">Load game</button>
        <button id="btn-tutorial" data-tutorial="menu-button">Tutorial</button>
        <button id="btn-join">Join online game</button>
        <button id="btn-replays">Replays</button>
        <button id="btn-plans">AI Plans</button>
        <button id="btn-simulator" title="Run the same battle again and again, AI vs AI, to compare plans">Battle Simulator</button>
        <button id="btn-plan-editor" title="Set an army up on the board with no opponent — a sandbox for writing an AI plan. Stays in Deployment when you are done.">Plan Editor</button>
        <button id="btn-settings">Settings</button>
        <button id="btn-install" hidden>Install app</button>
      </nav>
      <aside id="home-screen-hint" hidden></aside>
      ${games.length ? `<div id="resume"><h3>Resume</h3>${games.map((g) => `<div class="resume-row"><button data-resume="${esc(g.roomId)}" data-role="${g.role}">${esc(g.label || g.roomId)}</button> <small>${esc(g.role === 'guest' ? `joined · code ${formatCode(g.code)}` : g.token.startsWith('local-') ? 'this device' : `hosting${g.code ? ` · last code ${formatCode(g.code)}` : ''}`)} · #${g.lastSeq} · ${esc(new Date(g.updatedAt).toLocaleString())}</small> <button class="small" data-forget="${esc(g.roomId)}" data-role="${g.role}" title="Forget">✕</button></div>`).join('')}</div>` : ''}
      <div id="whats-new" class="${unseen.length ? 'unseen' : ''}">
        <h3>What's New — v${esc(latest?.version ?? '?')} <small>${esc(latest?.date ?? '')}</small></h3>
        ${(unseen.length ? unseen : RELEASES.slice(0, 1)).map((r) => `<div class="release"><b>v${esc(r.version)}</b> — ${esc(r.summary)}<ul>${r.changes.slice(0, 6).map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>`).join('')}
        ${unseen.length ? '<button id="btn-seen" class="small">Got it</button>' : ''}
        <details><summary>Earlier releases</summary>${RELEASES.slice(1).map((r) => `<div class="release"><b>v${esc(r.version)}</b> <small>${esc(r.date)}</small> — ${esc(r.summary)}</div>`).join('')}</details>
      </div>
      <a id="data-attribution" href="https://40kdc.alpacasoft.dev" target="_blank" rel="noopener" title="Dataset: @alpaca-software/40kdc-data (CC BY 4.0)">Powered by 40kdc-data — 40kdc.alpacasoft.dev</a>`);
    const on = (id: string, f: () => void): void => document.getElementById(id)?.addEventListener('click', f);
    on('btn-new', () => void this.newGame());
    on('btn-load', () => void this.loadMenu());
    on('btn-tutorial', () => this.tutorialScreen());
    on('btn-join', () => this.joinScreen());
    on('btn-replays', () => void this.replaysScreen());
    this.maybeShowTutorialNudge();
    on('btn-plans', () => void this.plansScreen());
    on('btn-plan-editor', () => void this.planEditorScreen());
    on('btn-simulator', () => void this.simulatorScreen());
    on('btn-settings', () => this.settingsScreen());
    on('btn-seen', () => {
      this.settings.lastSeenVersion = latest?.version ?? '';
      this.save();
      this.menu();
    });
    on('btn-install', () => void this.installPrompt?.prompt());
    if (this.installPrompt) (document.getElementById('btn-install') as HTMLElement).hidden = false;
    this.homeScreenHint();
    this.root.querySelectorAll<HTMLButtonElement>('[data-resume]').forEach((b) => b.addEventListener('click', () => void this.resume(b.dataset.resume!, b.dataset.role as OnlineGame['role'])));
    this.root.querySelectorAll<HTMLButtonElement>('[data-forget]').forEach((b) => b.addEventListener('click', () => {
      forgetGame(localStorage, b.dataset.forget!, b.dataset.role as OnlineGame['role']);
      this.menu();
    }));
  }

  // ── tutorial (AI2, Phase 5 row 9: Godot's Basic Training; ui/tutorial/) ──

  /** The lesson picker (TutorialPickerPanel); Start boots the lesson as a local vs-AI game. */
  /**
   * MainMenu._maybe_show_tutorial_nudge (TM4) + TutorialNudgePanel: offered once on a fresh profile (never shown, no real
   * game started, no lesson completed). Either button retires it for good (note_nudge_shown); "Show me the ropes" starts
   * the full course (TutorialManager.start_full_course: the first lesson, chained). Esc = Not now.
   */
  private maybeShowTutorialNudge(): void {
    const all = Tut.lessons();
    if (!shouldShowNudge(loadProgress(localStorage), all.length)) return;
    // a browser under automation (navigator.webdriver: the e2e scripts start on fresh profiles) is not offered it unless
    // the page asks (?nudge): the modal would sit over every menu click of every test
    if (navigator.webdriver && !new URLSearchParams(location.search).has('nudge')) {
      console.info('MainMenu: tutorial nudge due, not shown (automated browser; ?nudge shows it)');
      return;
    }
    const orky = Tut.tutorialVoice(localStorage) === 'orky';
    const title = orky ? "First time 'ere?" : 'First time here?';
    const start = orky ? 'Show me da ropes' : 'Show me the ropes';
    const body = orky
      ? `You know da rules — dis is just about da buttons. <b>Basic Trainin'</b> is seven short lessons (about half an hour all in), an' ya can play any one on its own.<br><br>Press <b>${start}</b>, or grab it later from <b>Tutorial</b> on da menu.`
      : `You know the rules — this is just about the buttons. <b>Basic Training</b> is seven short lessons (about half an hour all in), and you can play any one on its own.<br><br>Press <b>${start}</b>, or find it later under <b>Tutorial</b> on the menu.`;
    const el = document.createElement('div');
    el.id = 'tutorial-nudge';
    el.className = 'dialog cover';
    el.setAttribute('role', 'dialog');
    el.innerHTML = `<h2>${esc(title)}</h2><p>${body}</p><div class="buttons"><button id="nudge-dismiss">Not now</button> <button id="nudge-start" class="primary">${esc(start)}</button></div>`;
    this.root.appendChild(el);
    console.info('MainMenu: first-launch tutorial nudge shown');
    const close = (): void => {
      noteNudgeShown(localStorage);
      el.remove();
      document.removeEventListener('keydown', onEsc, true);
    };
    const onEsc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || !el.isConnected) return;
      e.preventDefault();
      close();
    };
    document.addEventListener('keydown', onEsc, true);
    el.querySelector('#nudge-dismiss')?.addEventListener('click', close);
    el.querySelector('#nudge-start')?.addEventListener('click', () => {
      close();
      const first = all[0];
      if (first) void this.startLesson(first.id, true);
    });
    (el.querySelector('#nudge-start') as HTMLButtonElement | null)?.focus();
  }

  tutorialScreen(): void {
    const voice = Tut.tutorialVoice(localStorage);
    const opts = {
      lessons: Tut.lessons((l: string) => this.log(l)),
      kv: localStorage,
      voice,
      extraHtml: Tut.voiceToggleHtml(voice),
      onStart: (id: string, course: boolean) => { unwire(); void this.startLesson(id, course); },
      onClose: () => { unwire(); this.menu(); },
    };
    this.screen('tutorial', Tut.pickerHtml(opts));
    const unwire = Tut.wirePicker(this.root, opts);
    Tut.wireVoiceToggle(this.root, localStorage, () => { unwire(); this.tutorialScreen(); });
  }

  /** TutorialManager.start_lesson: boot, then the instructor card over the game; Next Lesson chains (course). */
  async startLesson(id: string, course: boolean): Promise<void> {
    const found = Tut.lessons().find((l) => l.id === id);
    const lesson = found ? Tut.applyOverrides(found) : undefined;
    if (!lesson) return this.tutorialScreen();
    this.screen('tutorial', '<p class="loading">Loading the lesson…</p>');
    try {
      const tables = await this.getTables();
      const state = await Tut.bootLessonState(lesson, tables, armyText);
      Tut.markStarted(localStorage, id);
      const seed = Number(lesson.boot.rng_seed ?? 4242);
      const cfg: GameConfig = { mode: 'vs_ai', label: `Tutorial — ${lesson.title}`, seed, aiSeed: seed + 1, inActionSeed: seed + 2,
        // TutorialManager: the lesson's boot.auto_assign_single_target (T4 turns the sole-target auto-assign off)
        ...(lesson.boot.auto_assign_single_target === false ? { autoAssignSingleTarget: false } : {}) };
      const roomId = `tut-${id}-${randomToken(6)}`;
      let ctl: Tut.TutorialController | null = null;
      const hooks: PlayHooks = { gate: (seat, a) => ctl?.gate(seat, a) ?? null, onResult: (seat, m) => ctl?.onResult(seat, m) };
      const play = new PlayScreen(Object.assign(this.deps(), { hooks }), cfg, roomId);
      this.play = play;
      await play.startNew(state);
      const leave = (): void => {
        play.close();
        forgetGame(localStorage, roomId, 'host'); // a lesson is not a game to resume
        this.menu();
      };
      const next = Tut.nextLesson(id);
      ctl = new Tut.TutorialController({
        lesson, course, hasNext: next !== null, kv: localStorage,
        voice: () => Tut.tutorialVoice(localStorage), device: Tut.tutorialDevice,
        parent: this.root,
        view: { state: () => (play.client(1)?.state ?? {}) as { [k: string]: unknown }, root: () => this.root, selectedUnit: () => this.root.querySelector<HTMLElement>('#sel[data-unit]')?.dataset.unit ?? '' },
        submit: (a) => play.client(1)?.submit(a as never),
        exitToMenu: leave,
        next: () => { play.close(); forgetGame(localStorage, roomId, 'host'); if (next) void this.startLesson(next.id, course); else this.menu(); },
        log: (l) => this.log(l),
      });
      ctl.start();
    } catch (e) {
      this.log(`TutorialManager: lesson '${id}' failed to boot: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
      this.screen('tutorial', `<p class="warn">The lesson could not start: ${esc(String(e))}</p><div class="buttons"><button id="tut-back">Back</button></div>`);
      document.getElementById('tut-back')?.addEventListener('click', () => this.tutorialScreen());
    }
  }

  // ── new game ─────────────────────────────────────────────────────────

  async newGame(): Promise<void> {
    this.screen('new-game', '<p class="loading">Loading the game data…</p>');
    const tables = await this.getTables();
    const opts = setupOptions(tables);
    const armies = armyList();
    const ng = this.settings.newGame;
    const sel = (id: string, items: Array<{ id: string; name: string }>, v: string): string => `<select id="${id}">${items.map((x) => `<option value="${esc(x.id)}"${x.id === v ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`;
    // MainMenu.army_options: the bundled lists, then the cloud ones (appended when the relay answers).
    const armyOptions: ArmyOption[] = armies.map((a) => ({ id: a.name, name: a.name.replace(/_/g, ' '), source: 'local', date: armyDate(a.name) }));
    // MainMenu army_sort_mode ("Sort By:" Alphabetical / Newest First; this menu visit only, as in Godot)
    let sortMode: ArmySortMode = 'alphabetical';
    const armyItems = sortArmyOptions(armyOptions, sortMode);
    const cloud = this.cloudArmies();
    const modes = (['hotseat', 'vs_ai', 'watch', 'host'] as GameMode[]).map((m) => ({ id: m, name: MODE_LABELS[m] }));
    this.screen('new-game', `<h2>New game</h2>
      <form id="setup-form" onsubmit="return false">
        <label>Mode ${sel('mode', modes, ng.mode === 'join' ? 'hotseat' : ng.mode)}</label>
        <div id="army-lists" class="army-lists"><span>Army Lists:</span> <button type="button" id="btn-army-builder" title="Build or edit army lists in your browser.&#10;Lists saved to the cloud appear in these dropdowns.">Army Builder (browser)</button> <button type="button" id="btn-refresh-cloud" title="Re-fetch the cloud army list (after saving from the Army Builder).">Refresh Cloud Armies</button> <small id="cloud-status" role="status"></small></div>
        <label>Sort By: <select id="army-sort"><option value="alphabetical">Alphabetical</option><option value="newest_first">Newest First</option></select></label>
        <fieldset><legend>Player 1</legend><label class="seat-type-row" id="p1-type-row">Type <select id="p1-type"><option value="human">Human</option><option value="ai">AI</option></select></label><label class="seat-name-row">Name <input id="p1-name" type="text" maxlength="20" placeholder="Player 1" value="${esc(ng.names[1])}"></label><label>Army ${sel('p1-army', armyItems, ng.armies[1])}</label><label>Disposition ${sel('p1-disp', opts.dispositions, ng.dispositions[1])}</label><label id="p1-ai-row" title="Which AI plays this seat. The new AI is an early version: simple, no saved plans, still learning the ropes. Thinking ahead, it plays its turn out in its head before it moves or charges.">AI <select id="p1-ai"><option value="">Current AI</option><option value="new">New AI (early version)</option><option value="new_deep">New AI, thinks ahead (slower)</option></select></label><label id="p1-plan-row" title="A saved AI plan for this seat. 'Auto' lets the AI pick the best match for the army and zone; 'None' makes it work everything out from scratch.">AI Plan <select id="p1-plan"></select></label></fieldset>
        <fieldset><legend>Player 2</legend><label class="seat-type-row" id="p2-type-row">Type <select id="p2-type"><option value="human">Human</option><option value="ai">AI</option></select></label><label class="seat-name-row">Name <input id="p2-name" type="text" maxlength="20" placeholder="Player 2" value="${esc(ng.names[2])}"></label><label>Army ${sel('p2-army', armyItems, ng.armies[2])}</label><label>Disposition ${sel('p2-disp', opts.dispositions, ng.dispositions[2])}</label><label id="p2-ai-row" title="Which AI plays this seat. The new AI is an early version: simple, no saved plans, still learning the ropes. Thinking ahead, it plays its turn out in its head before it moves or charges.">AI <select id="p2-ai"><option value="">Current AI</option><option value="new">New AI (early version)</option><option value="new_deep">New AI, thinks ahead (slower)</option></select></label><label id="p2-plan-row" title="A saved AI plan for this seat. 'Auto' lets the AI pick the best match for the army and zone; 'None' makes it work everything out from scratch.">AI Plan <select id="p2-plan"></select></label></fieldset>
        <label>Terrain layout <select id="terrain"></select></label>
        <div class="primary-mission-row"><span>Primary Mission:</span> <span id="primary-mission" class="primary-mission"></span></div>
        <label>Deployment ${sel('deployment', opts.deployments, ng.deployment)}</label>
        <label>Seed <input id="seed" type="number" min="0" value="${ng.seed}"></label>
        <div id="secondaries-host"></div>
        <div class="buttons"><button id="btn-start" class="primary">Start</button> <button id="btn-back">Back</button></div>
        <p id="setup-problems" class="warn"></p>
      </form>`);
    const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
    const v = (id: string): string => ($(id) as HTMLInputElement | HTMLSelectElement).value;
    // a disposition / layout change snaps the deployment to the layout's recommended one; opening the form keeps
    // the last game's deployment (picked by hand or not) unless its layout is not offered any more
    const fillLayouts = (initial = false): void => {
      const ls = opts.layoutsFor(v('p1-disp'), v('p2-disp'));
      $('terrain').innerHTML = ls.map((l) => `<option value="${esc(l.id)}" data-deployments="${esc(l.deployments.join(','))}"${l.id === ng.terrain ? ' selected' : ''}>${esc(l.name)}</option>`).join('');
      if (!initial || !ls.some((l) => l.id === ng.terrain)) syncDeployment();
    };
    const syncDeployment = (): void => {
      const o = ($('terrain') as HTMLSelectElement).selectedOptions[0];
      const rec = (o?.dataset.deployments ?? '').split(',').filter(Boolean);
      if (rec.length && !rec.includes(v('deployment'))) ($('deployment') as HTMLSelectElement).value = rec[0];
    };
    $('p1-disp').addEventListener('change', () => fillLayouts());
    $('p2-disp').addEventListener('change', () => fillLayouts());
    $('terrain').addEventListener('change', syncDeployment);
    fillLayouts(true);
    // MainMenu P2-85 "Secondary Missions:" (ui-kit mountSecondaryModePicker): Tactical / Fixed per player, Fixed opens
    // FixedMissionSelectionDialog; the choice is kept with the other new-game picks.
    const formCtx = createEngineContext(tables as never, { initialState: { meta: {} } as never });
    // MainMenu._refresh_derived_mission_display: each player scores their OWN disposition-vs-opponent card
    // (PrimaryMissionData11e.get_card), so both are shown unless they are the same card.
    const refreshPrimary = (): void => {
      const card = (own: string, opp: string): string => String(primaryCards(formCtx as never).getCard(own, opp).name ?? '—');
      const c1 = card(v('p1-disp'), v('p2-disp'));
      const c2 = card(v('p2-disp'), v('p1-disp'));
      $('primary-mission').textContent = c1 === c2 ? c1 : `Player 1: ${c1}\nPlayer 2: ${c2}`;
      this.log(`new game: primary mission read-out P1 ${c1} / P2 ${c2}`);
    };
    $('p1-disp').addEventListener('change', refreshPrimary);
    $('p2-disp').addEventListener('change', refreshPrimary);
    refreshPrimary();
    // MainMenu._on_army_sort_changed: re-sort both army dropdowns, each keeping its pick
    const repopulateArmies = (): void => {
      const sorted = sortArmyOptions(armyOptions, sortMode);
      for (const p of [1, 2] as const) {
        const s = $(`p${p}-army`) as HTMLSelectElement;
        const cur = s.value;
        s.innerHTML = sorted.map((o) => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('');
        s.value = cur;
      }
    };
    $('army-sort').addEventListener('change', () => {
      sortMode = v('army-sort') === 'newest_first' ? 'newest_first' : 'alphabetical';
      repopulateArmies();
      this.log(`MainMenu: Army sort changed to ${sortMode}`);
    });
    const picker = mountSecondaryModePicker($('secondaries-host'), formCtx as never, { choices: ng.secondaries }, {
      onChange: (c) => this.log(`new game: secondaries ${JSON.stringify(c)}`),
    });
    // PM-7a: the "AI Plan" picker under the AI seat's army (vs AI: seat 2), rebuilt when the army or the
    // deployment changes (MainMenu._refresh_plan_dropdowns), shown only while that seat is the AI's. The AI
    // data loads in the background on the first vs-AI pick: the form (Start included) never waits for it,
    // and a Start before it arrives plays Auto.
    let planData: AiData | null = null;
    let planLoad: Promise<void> | null = null;
    const planFiles = browserPlanFiles(localStorage);
    // MainMenu playerN_type (Human / AI per seat, _connect_player_type_changes) and the Mode: the local modes follow the
    // two seats (both human = hot-seat, one AI = vs AI with that seat the AI's, both AI = watch); Host online is two
    // humans (no type rows). A Mode pick sets the seats; a seat pick sets the Mode.
    const typeOf = (p: 1 | 2): SeatType => (v(`p${p}-type`) === 'ai' ? 'ai' : 'human');
    const showTypes = (): void => {
      const online = v('mode') === 'host';
      for (const p of [1, 2] as const) $(`p${p}-type-row`).style.display = online ? 'none' : '';
    };
    const setTypes = (mode: GameMode): void => {
      const t = seatTypesForMode(mode, this.aiSeatPick);
      for (const p of [1, 2] as const) ($(`p${p}-type`) as HTMLSelectElement).value = t[p];
      showTypes();
    };
    setTypes(ng.mode === 'join' ? 'hotseat' : ng.mode);
    // PM-7a: an "AI Plan" picker under each AI seat's army (MainMenu._create_plan_dropdowns: one per seat, shown while
    // that seat is AI — vs AI's AI seat, both in watch), rebuilt when its army or the deployment changes
    // (_refresh_plan_dropdowns). The AI data loads in the background on the first AI pick: the form (Start included)
    // never waits for it, and a Start before it arrives plays Auto.
    const fillPlans = (): void => {
      const online = v('mode') === 'host';
      const aiSeats = ([1, 2] as const).filter((p) => !online && typeOf(p) === 'ai');
      // the new AI has no saved plans: its seat shows no plan picker
      const planned = aiSeats.filter((p) => !isNewAi(v(`p${p}-ai`)));
      for (const p of [1, 2] as const) {
        $(`p${p}-ai-row`).style.display = aiSeats.includes(p) ? '' : 'none'; // (form label's display: block beats [hidden])
        $(`p${p}-plan-row`).style.display = planned.includes(p) ? '' : 'none';
      }
      if (planned.length === 0) return;
      if (planData === null) {
        for (const p of planned) $(`p${p}-plan`).innerHTML = '<option value="">Auto (best match) — loading plans…</option>';
        planLoad ??= loadAiData().then((d) => {
          planData = d;
          if (document.getElementById('p2-plan') !== null) fillPlans();
        }, (e: unknown) => this.log(`AI plans: could not load the AI data (${String(e)})`));
        return;
      }
      for (const p of planned) {
        const options = planOptions(listPlanEntries(planData, planFiles), v(`p${p}-army`), v('deployment'));
        const keep = keepSelection(options, this.seatPlans[p]);
        $(`p${p}-plan`).innerHTML = options.map((o) => `<option value="${esc(o.value)}"${o.value === keep ? ' selected' : ''}>${esc(o.label)}</option>`).join('');
      }
    };
    $('mode').addEventListener('change', () => {
      setTypes(v('mode') as GameMode);
      this.log(`MainMenu: mode ${v('mode')} -> P1 ${typeOf(1)}, P2 ${typeOf(2)}`);
    });
    for (const p of [1, 2] as const) {
      $(`p${p}-type`).addEventListener('change', () => {
        const m = modeForSeatTypes(typeOf(1), typeOf(2));
        if (m.aiSeat !== undefined) this.aiSeatPick = m.aiSeat;
        ($('mode') as HTMLSelectElement).value = m.mode;
        showTypes();
        this.log(`MainMenu: P${p} type ${typeOf(p)} -> mode ${m.mode}${m.aiSeat !== undefined ? ` (AI P${m.aiSeat})` : ''}`);
        fillPlans();
      });
      $(`p${p}-plan`).addEventListener('change', () => {
        this.seatPlans[p] = v(`p${p}-plan`);
      });
    }
    for (const p of [1, 2] as const) ($(`p${p}-ai`) as HTMLSelectElement).value = ng.aiKinds[p];
    for (const id of ['mode', 'p1-ai', 'p2-ai', 'p1-army', 'p2-army', 'deployment', 'terrain', 'p1-disp', 'p2-disp']) $(id).addEventListener('change', fillPlans);
    fillPlans();
    // MainMenu._refresh_disposition_options (11e 25.04): each seat's Force Disposition follows its army — the ones its
    // detachments do not give are greyed out, and a new army defaults the seat to the army's own pick (core/dispositions.ts).
    // The army JSON is read as Start reads it (a cloud army is downloaded once and cached).
    // the army each seat's disposition last followed: the remembered pick's army, so opening the form with the
    // remembered army keeps the remembered disposition (only a different army is "a new army" that takes its own pick)
    const dispArmy: { [p: number]: string } = { 1: ng.armies[1], 2: ng.armies[2] };
    const dispToken: { [p: number]: number } = { 1: 0, 2: 0 };
    const refreshDisposition = async (p: 1 | 2): Promise<void> => {
      const armyId = v(`p${p}-army`);
      const token = ++dispToken[p];
      let army: { [k: string]: unknown } | null = null;
      try {
        const isCloud = armyOptions.some((o) => o.id === armyId && o.source === 'cloud');
        army = JSON.parse(await (isCloud ? cloud.armyText(armyId) : armyText(armyId))) as { [k: string]: unknown };
      } catch (e) {
        this.log(`P${p} disposition options: army '${armyId}' not readable (${e instanceof Error ? e.message : String(e)}): every disposition stays`);
      }
      const dd = document.getElementById(`p${p}-disp`) as HTMLSelectElement | null;
      if (dd === null || token !== dispToken[p]) return; // the screen was left, or the army changed again meanwhile
      const changed = dispArmy[p] !== armyId;
      dispArmy[p] = armyId;
      const c = dispositionChoice(tables.armyTables, army, opts.dispositions, dd.value, changed);
      for (const o of Array.from(dd.options)) o.disabled = c.disabled.includes(o.value);
      dd.title = c.tooltip;
      this.log(`P${p} disposition options for '${armyId}': allowed ${JSON.stringify(c.allowed)}, declared '${c.declared}' -> ${c.target}`);
      if (c.target !== dd.value) {
        dd.value = c.target;
        fillLayouts();
        fillPlans(); // a set value fires no change event: the AI-plan picker follows the disposition too
      }
    };
    $('p1-army').addEventListener('change', () => void refreshDisposition(1));
    $('p2-army').addEventListener('change', () => void refreshDisposition(2));
    void refreshDisposition(1);
    void refreshDisposition(2);
    $('btn-back').addEventListener('click', () => this.menu());
    // MainMenu._load_cloud_armies / _on_cloud_armies_loaded: on opening the screen and on Refresh Cloud Armies.
    const loadCloud = async (): Promise<void> => {
      let names: string[] = [];
      try {
        names = await cloud.list();
        this.log(`Received ${names.length} cloud armies: ${JSON.stringify(names)}`);
      } catch (e) {
        this.log(`Failed to list cloud armies: ${e instanceof Error ? e.message : String(e)}`);
      }
      const status = document.getElementById('cloud-status');
      if (status === null) return; // the screen was left meanwhile
      status.textContent = '';
      if (names.length === 0) {
        this.log('No cloud armies available');
        return;
      }
      const added = addCloudArmies(armyOptions, names);
      if (added.length === 0) return;
      repopulateArmies(); // the cloud lists join the current order (MainMenu re-sorts army_options)
      for (const p of [1, 2] as const) {
        const s = $(`p${p}-army`) as HTMLSelectElement;
        const cur = s.value;
        // The current pick stays (cloud armies are listed, never auto-selected); this app also
        // remembers the last picks, so a remembered cloud pick is restored once it is listed again.
        s.value = added.some((o) => o.id === ng.armies[p]) && cur !== ng.armies[p] ? ng.armies[p] : cur;
      }
      this.log(`Added ${added.length} cloud armies to dropdowns`);
    };
    $('btn-refresh-cloud').addEventListener('click', () => {
      this.log('Refreshing cloud armies');
      $('cloud-status').textContent = 'Refreshing cloud armies...';
      void loadCloud();
    });
    $('btn-army-builder').addEventListener('click', () => {
      const url = `${cloud.base}/`;
      this.log(`Opening army builder: ${url}`);
      window.open(url, '_blank');
      $('cloud-status').textContent = 'Army builder opened in your browser — use Refresh Cloud Armies after saving';
    });
    void loadCloud();
    $('btn-start').addEventListener('click', async () => {
      const mode = v('mode') as GameMode;
      // _on_start_button_pressed: a Fixed player without two missions picks them first (their dialog opens instead)
      const missing = secondaryChoicesMissing(picker.choices());
      if (missing !== null) {
        this.log(`new game: Player ${missing} must select 2 fixed secondary missions before starting`);
        picker.open(missing);
        return;
      }
      const seats: { aiSeat?: 1 | 2 } = mode === 'host' ? {} : modeForSeatTypes(typeOf(1), typeOf(2));
      const kindOf = (p: 1 | 2): '' | AiKind => { const k = v(`p${p}-ai`); return isNewAi(k) ? k : ''; };
      const names = { 1: v('p1-name').trim().slice(0, 20), 2: v('p2-name').trim().slice(0, 20) };
      this.settings.newGame = { armies: { 1: v('p1-army'), 2: v('p2-army') }, dispositions: { 1: v('p1-disp'), 2: v('p2-disp') }, deployment: v('deployment'), terrain: v('terrain'), seed: Math.trunc(Number(v('seed')) || 0), mode, secondaries: picker.choices(), aiSeat: this.aiSeatPick, aiKinds: { 1: kindOf(1), 2: kindOf(2) }, names };
      this.save();
      ($('btn-start') as HTMLButtonElement).disabled = true;
      try {
        // MainMenu._on_start_button_pressed: a cloud army is downloaded first ("Downloading armies...").
        const isCloud = (id: string): boolean => armyOptions.some((o) => o.id === id && o.source === 'cloud');
        const textOf = (id: string): Promise<string> => (isCloud(id) ? cloud.armyText(id) : armyText(id));
        if (isCloud(v('p1-army')) || isCloud(v('p2-army'))) $('btn-start').textContent = 'Downloading armies...';
        const [t1, t2] = await Promise.all([textOf(v('p1-army')), textOf(v('p2-army'))]);
        const seed = this.settings.newGame.seed;
        const aiSeatList = mode === 'watch' ? [1, 2] : mode === 'vs_ai' ? [seats.aiSeat ?? 2] : [];
        const newAi = ([1, 2] as const).filter((p) => aiSeatList.includes(p) && kindOf(p) !== '');
        // the new AI's seat is a player like any other to the engine (player<N>_ai says who plays it)
        const seatType = (p: 1 | 2): 'AI' | 'HUMAN' => (aiSeatList.includes(p) && !newAi.includes(p) ? 'AI' : 'HUMAN');
        const { state, problems } = buildNewGame(tables, { armies: { 1: { name: v('p1-army'), text: t1 }, 2: { name: v('p2-army'), text: t2 } }, dispositions: { 1: v('p1-disp'), 2: v('p2-disp') }, terrain: v('terrain'), deployment: v('deployment'), seed, gameId: `game-${Date.now()}`, createdAt: Date.now(), extraConfig: secondaryChoicesConfig({}, picker.choices()), ...(aiSeatList.length > 0 ? { playerTypes: { 1: seatType(1), 2: seatType(2) } } : {}) });
        if (problems.length) this.log(`army problems: ${problems.join('; ')}`);
        // a NEW game plays the rules fixes this build has (C1's defect switch: meta.rules_profile = { fixed: FIXED_DEFECT_IDS },
        // nothing when there are none); loads, resumes, joins and what-if branches keep the profile their state carries
        const profile = newGameChanges(state); // and its units lose rules their datasheets do not print
        applyChanges(state as never, profile as never);
        if (profile.length) this.log(`rules profile: fixed ${JSON.stringify((profile[0].value as { fixed: string[] }).fixed)}`);
        const label = `${v('p1-army').replace(/_/g, ' ')} vs ${v('p2-army').replace(/_/g, ' ')} · ${($('deployment') as HTMLSelectElement).selectedOptions[0]?.textContent ?? ''}`;
        // MainMenu's game_config: "player<N>_plan" = _selected_plan_value(N) ("" Auto, "none", or a plan path)
        const gc = (state.meta as { game_config: Record<string, unknown> }).game_config;
        // MainMenu config: player<N>_plan for an AI seat ("" Auto, "none", or a plan path) and player<N>_name (play-and-pass).
        // The seats are buildNewGame's playerTypes (game_config player<N>_type) and the GameConfig's mode / aiSeat.
        for (const p of [1, 2] as const) {
          gc[`player${p}_plan`] = aiSeatList.includes(p) && !newAi.includes(p) ? v(`p${p}-plan`) : '';
          if (newAi.includes(p)) gc[`player${p}_ai`] = 'new';
          gc[`player${p}_name`] = mode === 'host' && p === 2 ? '' : names[p];
          if (aiSeatList.includes(p)) this.log(`MainMenu: player${p}_plan = '${String(gc[`player${p}_plan`])}'`);
        }
        const cfg: GameConfig = { mode, label, seed, aiSeed: seed + 1, inActionSeed: seed + 2, ...(mode === 'vs_ai' && seats.aiSeat === 1 ? { aiSeat: 1 as const } : {}), ...(newAi.length > 0 ? { aiKinds: Object.fromEntries(newAi.map((p) => [p, kindOf(p)])) } : {}) };
        const roomId = `g-${randomToken(9)}`;
        // MainMenu: "Feeds the tutorial's first-launch nudge heuristic" (TutorialManager.note_real_game_started)
        noteRealGameStarted(localStorage);
        this.play = new PlayScreen(this.deps(), cfg, roomId);
        await this.play.startNew(state, mode === 'host' ? { tokens: { 1: randomToken(), 2: randomToken() } } : undefined);
      } catch (e) {
        this.log(`new game failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
        if (document.getElementById('setup-problems')) {
          $('setup-problems').textContent = `Could not start: ${String(e)}`;
          $('btn-start').textContent = 'Start';
          ($('btn-start') as HTMLButtonElement).disabled = false;
        }
      }
    });
  }

  private deps() {
    return { root: this.root, tables: this.tables!, settings: this.settings, relayUrl: relayUrlFor(this.settings, location), kv: localStorage, log: (l: string) => this.log(l), exit: () => this.menu(), replays: this.replays, saveSettings: (st: Settings) => {
      this.settings = st;
      this.save();
    }, continueVsAi: (state: Dict, cfg: GameConfig, from?: ContinueFrom) => this.continueVsAi(state, cfg, from), loadGame: (state: { [k: string]: unknown }, cfg: GameConfig) => this.startLoaded(state, cfg), cloudSaves: () => this.cloudSaves() };
  }

  /**
   * P2-41 "Continue in single-player": the online game goes on here as a vs-AI game. `from`: the online room it
   * continues (same room id, result number and room bookkeeping: StartOptions.continueFrom); else a mid-game start.
   */
  private async continueVsAi(state: Dict, cfg: GameConfig, from?: ContinueFrom): Promise<void> {
    const roomId = from?.roomId ?? `g-${randomToken(9)}`;
    try {
      this.play = new PlayScreen(this.deps(), cfg, roomId);
      this.play.adoptRecorder(from?.recorder);
      await this.play.startNew(state, undefined, from ? { midGame: true, continueFrom: { seq: from.seq, roomState: from.roomState } } : { midGame: true });
    } catch (e) {
      this.log(`continue in single-player failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
      this.menu();
    }
  }

  // ── save & load (save-load.ts) ───────────────────────────────────────

  /** MainMenu._on_load_button_pressed: the Save & Load dialog over the menu (no game: load only). */
  private async loadMenu(): Promise<void> {
    const sl = mountSaveLoad({ root: this.root, current: () => null, canLoad: () => true, startLoaded: (st, cfg) => this.startLoaded(st, cfg), cloud: () => this.cloudSaves(), log: (l) => this.log(l) }, { hotkeys: false });
    await sl.dialog.show();
  }

  /**
   * A loaded save replaces the running game (if any) with a new game from its state: local, or (the online host's
   * load, cfg.mode 'host') a new hosted room with fresh seat tokens, whose invite the host's lobby panel shows.
   */
  private async startLoaded(state: { [k: string]: unknown }, cfg: GameConfig): Promise<void> {
    await this.getTables();
    this.play?.close();
    const roomId = `g-${randomToken(9)}`;
    this.play = new PlayScreen(this.deps(), cfg, roomId);
    if (cfg.mode === 'host') this.log(`save-load: hosting the loaded save online as room ${roomId}`);
    await this.play.startNew(state, cfg.mode === 'host' ? { tokens: { 1: randomToken(), 2: randomToken() } } : undefined);
  }

  // ── resume / join ────────────────────────────────────────────────────

  private async resume(roomId: string, role: OnlineGame['role']): Promise<void> {
    const rec = resumable(localStorage).find((g) => g.roomId === roomId && g.role === role);
    if (!rec) return this.menu();
    this.screen('resume', '<p class="loading">Resuming…</p>');
    await this.getTables();
    if (role === 'guest') return this.joinWith(rec.code, rec.roomId, rec.token);
    const raw = localStorage.getItem(`w40k-net:${roomId}:record`);
    const cfg = (raw ? JSON.parse(raw).config : null) as GameConfig | null;
    if (cfg === null) {
      forgetGame(localStorage, roomId, role);
      return this.menu();
    }
    this.play = new PlayScreen(this.deps(), cfg, roomId);
    if (!(await this.play.resume(rec))) this.menu();
  }

  joinScreen(msg = ''): void {
    this.screen('join', `<h2>Join an online game</h2>
      <p>Paste the invite link your opponent sent (it carries the code and your seat's key).</p>
      <label>Invite <input id="join-invite" placeholder="https://…/game/#join=ABCDEF.g-….…" autocomplete="off"></label>
      <div class="buttons"><button id="btn-join-go" class="primary">Join</button> <button id="btn-back">Back</button></div>
      <p id="join-status" class="warn">${esc(msg)}</p>`);
    document.getElementById('btn-back')!.addEventListener('click', () => this.menu());
    document.getElementById('btn-join-go')!.addEventListener('click', () => {
      const inv = parseInvite((document.getElementById('join-invite') as HTMLInputElement).value);
      if (inv === null) {
        document.getElementById('join-status')!.textContent = 'That is not an invite (it looks like …#join=CODE.room.key).';
        return;
      }
      void this.joinWith(inv.code, inv.roomId, inv.token);
    });
  }

  private async joinWith(code: string, roomId: string, token: string): Promise<void> {
    const c = normalizeCode(code);
    if (c === null) return this.joinScreen('Bad code.');
    this.screen('joining', `<p class="loading">Joining ${esc(formatCode(c))}…</p>`);
    await this.getTables();
    const prev = resumable(localStorage).find((g) => g.roomId === roomId && g.role === 'guest');
    const rec: OnlineGame = prev ?? { roomId, role: 'guest', seat: 2, token, code: c, label: `Online game ${formatCode(c)}`, createdAt: Date.now(), updatedAt: Date.now(), lastSeq: 0 };
    this.play = new PlayScreen(this.deps(), { mode: 'join', label: rec.label, seed: 0 }, roomId);
    try {
      await this.play.join(c, { ...rec, token });
      saveLobby(localStorage, { ...rec, token, code: c, updatedAt: Date.now() });
    } catch (e) {
      this.log(`join failed: ${String(e)}`);
      this.joinScreen(`Could not join ${formatCode(c)}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ── replays (Godot MainMenu._show_replay_browser + ReplayUI) ─────────

  async replaysScreen(msg = ''): Promise<void> {
    this.viewer?.close();
    this.viewer = null;
    this.screen('replays', '<p class="loading">Loading the replays…</p>');
    let list: ReplayMeta[] = [];
    try {
      list = await this.replays.list();
    } catch (e) {
      msg = `Could not read the replays: ${String(e)}`;
    }
    const when = (t: number): string => new Date(t).toLocaleString();
    this.screen('replays', `<h2>Replays</h2>
      <p class="hint">Every game played on this device is recorded; the newest 5 are kept.</p>
      <div id="replay-list">${list.length ? list.map((m) => `<div class="replay-row" data-id="${esc(m.id)}">
        <div class="replay-info"><b>${esc(m.title || m.label)}</b>
          <small>${esc(m.label)} · ${esc(when(m.createdAt))} · Round ${m.battleRound || '?'} · Score: ${m.vp[1]}-${m.vp[2]} · ${m.steps} events${m.status === 'complete' ? ` · ${m.winner ? `P${m.winner} won` : 'ended'}` : ' · in progress'}</small></div>
        <button class="primary" data-watch="${esc(m.id)}">Watch</button>
        <button class="small" data-delete="${esc(m.id)}" title="Delete replay">✕</button>
      </div>`).join('') : '<p id="no-replays">No replays yet. Play a game and it is recorded here.</p>'}</div>
      <label class="file">Open a recording file (.json / .json.gz) <input id="replay-file" type="file" accept=".json,.gz,application/json,application/gzip"></label>
      <div class="buttons"><button id="btn-back">Back</button></div>
      <p id="replay-status" class="warn">${esc(msg)}</p>`);
    document.getElementById('btn-back')!.addEventListener('click', () => this.menu());
    this.root.querySelectorAll<HTMLButtonElement>('[data-watch]').forEach((b) => b.addEventListener('click', () => void this.watchStored(b.dataset.watch!)));
    this.root.querySelectorAll<HTMLButtonElement>('[data-delete]').forEach((b) => b.addEventListener('click', () => void this.replays.remove(b.dataset.delete!).then(() => this.replaysScreen())));
    document.getElementById('replay-file')!.addEventListener('change', (e) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (f) void this.watchFile(f);
    });
  }

  private async watchStored(id: string): Promise<void> {
    const r = await this.replays.load(id);
    if (r === null) return this.replaysScreen('That replay is gone.');
    await this.watch(replaySource(r));
  }

  /** A recording file: a parity bundle (w40k-replay-bundle, .json or .json.gz) or an exported web replay. */
  async watchFile(f: Blob & { name?: string }): Promise<void> {
    try {
      const gz = (f.name ?? '').endsWith('.gz') || new Uint8Array(await f.slice(0, 2).arrayBuffer()).join(',') === '31,139';
      const text = gz ? await new Response(f.stream().pipeThrough(new DecompressionStream('gzip'))).text() : await f.text();
      const v = parseGodotJson(text) as unknown;
      const name = (f.name ?? 'recording').replace(/\.json(\.gz)?$/, '');
      if (isStoredReplay(v)) return await this.watch(replaySource(v));
      if (isBundle(v)) return await this.watch(bundleSource(v, `${name}`));
      await this.replaysScreen(`${f.name ?? 'That file'} is not a replay or a recording bundle.`);
    } catch (e) {
      this.log(`replay file: ${String(e)}`);
      await this.replaysScreen(`Could not open ${f.name ?? 'the file'}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Watch a recording made elsewhere in the app (the Battle Simulator's "Watch game k": a StoredReplay built in
   * its worker; not stored). `onExit`: where the viewer's Exit / Esc goes (default: the Replays screen).
   */
  async watchReplay(r: StoredReplay, opts: { onExit?: () => void } = {}): Promise<void> {
    if (!isStoredReplay(r)) throw new Error('watchReplay: not a w40k-web-replay recording');
    await this.watch(replaySource(r), opts.onExit);
  }

  private async watch(source: ReplaySource, onExit?: () => void): Promise<void> {
    this.screen('replay-viewer', '<p class="loading">Loading the replay…</p>');
    const tables = await this.getTables();
    this.log(`replay: watching "${source.title}" (${source.count} events, ${REPLAY_PHASE_NAMES[Number(source.stateAt(0).meta?.phase)] ?? '?'} start)`);
    const host = this.root.querySelector('#replay-viewer') as HTMLElement;
    this.viewer = new ReplayViewer({ root: host, source, tables: tables as never, onExit: onExit ?? (() => void this.replaysScreen()), log: (l) => this.log(l) });
  }

  // ── settings ─────────────────────────────────────────────────────────

  // ── Battle Simulator (PlanSimulatorUI, PM-9) ────────────────────────

  async simulatorScreen(): Promise<void> {
    this.screen('simulator', '<p class="loading">Loading the game data…</p>');
    const [tables, data] = await Promise.all([this.getTables(), loadAiData()]);
    const host = document.getElementById('simulator');
    if (host === null) return;
    this.simulator = new SimulatorView({
      host,
      tables,
      data,
      files: browserPlanFiles(localStorage),
      armies: armyList().map((a) => ({ id: a.name, name: a.name.replace(/_/g, ' ') })),
      armyText: (n) => armyText(n),
      log: (l) => this.log(l),
      close: () => {
        void this.simulator?.dispose();
        this.simulator = null;
        this.menu();
      },
      // "Watch game k" in R1's replay viewer (App.watchReplay, claude/w40k-r1-recordings e1ca5cd7d) once it is in this
      // build; Exit returns to this simulator with its results. Without it the recording is downloaded.
      // "Play again live": the row's setup, seed and plans as a live AI-vs-AI watch game (AI4's startWatch); Exit
      // returns to this simulator with its results.
      watch: (setup) => this.playSimLive(setup),
      ...(this.replayViewer() !== null ? { openReplay: (r) => this.replayViewer()!(r as never, { onExit: () => this.backToSimulator() }) } : {}),
    });
  }

  /** R1's App.watchReplay when this build has it. */
  private replayViewer(): ((r: unknown, o: { onExit?: () => void }) => Promise<void>) | null {
    const f = (this as unknown as { watchReplay?: (r: unknown, o: { onExit?: () => void }) => Promise<void> }).watchReplay;
    return typeof f === 'function' ? f.bind(this) : null;
  }

  /** PlanSimulatorUI "Watch": the game again, live on the board (the same armies, layout, seed and plans). */
  private async playSimLive(setup: WatchSetup): Promise<void> {
    const tables = await this.getTables();
    this.play?.close();
    const w = await startWatch({ ...this.deps(), exit: () => {
      this.play = null;
      this.backToSimulator();
    } }, tables, setup);
    this.play = w.play;
    if (w.problems.length) this.log(`PlanSimulator: live game army problems: ${w.problems.join('; ')}`);
  }

  private backToSimulator(): void {
    const sim = this.simulator;
    if (sim === null) return this.menu();
    this.screen('simulator', '');
    sim.reattach(document.getElementById('simulator') as HTMLElement);
  }

  // ── Plan Editor (MainMenu PM-4: its own army and zone pickers) ───────

  async planEditorScreen(): Promise<void> {
    this.screen('plan-editor-setup', '<p class="loading">Loading the game data…</p>');
    const tables = await this.getTables();
    if (document.getElementById('plan-editor-setup') === null) return;
    const opts = setupOptions(tables);
    const ng = this.settings.newGame;
    const armies = armyList().map((a) => ({ id: a.name, name: a.name.replace(/_/g, ' ') }));
    const sel = (id: string, items: Array<{ id: string; name: string }>, v: string): string => `<select id="${id}">${items.map((x) => `<option value="${esc(x.id)}"${x.id === v ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`;
    const layouts = opts.layoutsFor(ng.dispositions[1], ng.dispositions[2]);
    this.screen('plan-editor-setup', `<h2>Plan Editor</h2>
      <p class="pe-blurb">Set the army chosen below up on the board with no opponent — a sandbox for writing an AI plan. Declare its Battle Formations, deploy it, give its units intents, then Save as Plan. It stays in Deployment when you are done.</p>
      <form id="plan-editor-form" onsubmit="return false">
        <label>Plan Editor Army ${sel('pe-army', armies, ng.armies[1])}</label>
        <label>Plan Editor Zone ${sel('pe-zone', opts.deployments, ng.deployment)}</label>
        <label>Terrain layout ${sel('pe-terrain', layouts.map((l) => ({ id: l.id, name: l.name })), ng.terrain)}</label>
        <div class="buttons"><button id="btn-pe-start" class="primary">Start Plan Editor</button> <button id="btn-back">Back</button></div>
        <p id="pe-problems" class="warn"></p>
      </form>`);
    const v = (id: string): string => (document.getElementById(id) as HTMLSelectElement).value;
    document.getElementById('btn-back')!.addEventListener('click', () => this.menu());
    document.getElementById('btn-pe-start')!.addEventListener('click', async () => {
      (document.getElementById('btn-pe-start') as HTMLButtonElement).disabled = true;
      const army = v('pe-army');
      const zone = v('pe-zone');
      try {
        const text = await armyText(army);
        const seed = ng.seed;
        // _on_plan_editor_button_pressed: the Start Game config with the plan_editor flag, both seats HUMAN, the
        // chosen army on both seats (Player 2's units are removed straight after loading) and the explicit zone
        const { state, problems } = buildNewGame(tables, { armies: { 1: { name: army, text }, 2: { name: army, text } }, dispositions: { 1: ng.dispositions[1], 2: ng.dispositions[2] }, terrain: v('pe-terrain'), deployment: zone, seed, gameId: `plan-editor-${Date.now()}`, createdAt: Date.now() });
        if (problems.length) this.log(`army problems: ${problems.join('; ')}`);
        const removed = prepareEditorState(state);
        this.log(`MainMenu: Plan Editor — cleared ${removed} Player 2 units (solo sandbox); army ${army}, zone ${zone}, terrain ${v('pe-terrain')}`);
        const label = `Plan Editor · ${army.replace(/_/g, ' ')} · ${(document.getElementById('pe-zone') as HTMLSelectElement).selectedOptions[0]?.textContent ?? zone}`;
        const cfg: GameConfig = { mode: 'hotseat', label, seed, aiSeed: seed + 1, inActionSeed: seed + 2 };
        this.play = new PlayScreen(this.deps(), cfg, `pe-${randomToken(9)}`);
        await this.play.startNew(state);
      } catch (e) {
        this.log(`plan editor failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
        const el = document.getElementById('pe-problems');
        if (el) {
          el.textContent = `Could not start: ${String(e)}`;
          (document.getElementById('btn-pe-start') as HTMLButtonElement).disabled = false;
        }
      }
    });
  }

  // ── AI plans (PlanBrowserDialog) ────────────────────────────────────

  async plansScreen(): Promise<void> {
    this.screen('plans', '<p class="loading">Loading the AI plans…</p>');
    const data = await loadAiData();
    const host = document.getElementById('plans');
    if (host === null) return; // left the screen while loading
    this.plans = mountPlanBrowser(host, { data, files: browserPlanFiles(localStorage), log: (l) => this.log(l), close: () => {
      this.plans = null;
      this.menu();
    } });
  }

  settingsScreen(): void {
    // Godot's SettingsMenu (ui-kit mountSettings) under the web's own Online fields (settings-screen.ts)
    this.screen('settings', '');
    mountGameSettings(this.root.querySelector('#settings') as HTMLElement, {
      inGame: false,
      get: () => this.settings,
      save: (s) => {
        this.settings = s;
        this.save();
        this.settings = loadSettings(localStorage);
      },
      close: () => this.menu(),
    });
  }

}
