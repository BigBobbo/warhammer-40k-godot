// The app's menus (Godot MainMenu + LobbyUI + SettingsMenu): main menu with the version
// badge and What's New, New game (mode, armies, dispositions, terrain, deployment, seed —
// the state is built by @w40k/board's setup.buildNewGame, which runs the engine's
// initializeMission), Join (code / invite link), Resume (games stored in this browser),
// Settings. The game screen is PlayScreen (play.ts).
import { buildNewGame, setupOptions } from '@w40k/board/setup';
import type { SetupTables } from '@w40k/board/setup';
import { loadSettings, relayUrlFor, saveSettings } from '../core/settings.ts';
import type { GameMode, Settings } from '../core/settings.ts';
import { unseenReleases, versionBadge } from '../core/whats-new.ts';
import { forgetGame, formatCode, normalizeCode, parseInvite, randomToken, resumable, saveGame as saveLobby } from '../core/lobby.ts';
import type { OnlineGame } from '../core/lobby.ts';
import { RELEASES, armyList, armyText, loadTables } from './data.ts';
import { PlayScreen } from './play.ts';
import type { GameConfig } from './play.ts';
import * as Tut from './tutorial/index.ts';

const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const MODE_LABELS: { [m in GameMode]: string } = { hotseat: 'Hot-seat (two players, this device)', vs_ai: 'Versus the AI', host: 'Host an online game', join: 'Join an online game' };

export class App {
  readonly root: HTMLElement;
  settings: Settings;
  private tables: SetupTables | null = null;
  private play: PlayScreen | null = null;
  readonly lines: string[] = [];
  private installPrompt: { prompt(): Promise<void> } | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    this.settings = loadSettings(localStorage);
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.installPrompt = e as unknown as { prompt(): Promise<void> };
      const b = document.getElementById('btn-install');
      if (b) b.hidden = false;
    });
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
    if (await this.fromInvite()) return;
    this.menu();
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
        <button id="btn-tutorial" data-tutorial="menu-button">Tutorial</button>
        <button id="btn-join">Join online game</button>
        <button id="btn-settings">Settings</button>
        <button id="btn-install" hidden>Install app</button>
      </nav>
      ${games.length ? `<div id="resume"><h3>Resume</h3>${games.map((g) => `<div class="resume-row"><button data-resume="${esc(g.roomId)}" data-role="${g.role}">${esc(g.label || g.roomId)}</button> <small>${esc(g.role === 'guest' ? `joined · code ${formatCode(g.code)}` : g.token.startsWith('local-') ? 'this device' : `hosting${g.code ? ` · last code ${formatCode(g.code)}` : ''}`)} · #${g.lastSeq} · ${esc(new Date(g.updatedAt).toLocaleString())}</small> <button class="small" data-forget="${esc(g.roomId)}" data-role="${g.role}" title="Forget">✕</button></div>`).join('')}</div>` : ''}
      <div id="whats-new" class="${unseen.length ? 'unseen' : ''}">
        <h3>What's New — v${esc(latest?.version ?? '?')} <small>${esc(latest?.date ?? '')}</small></h3>
        ${(unseen.length ? unseen : RELEASES.slice(0, 1)).map((r) => `<div class="release"><b>v${esc(r.version)}</b> — ${esc(r.summary)}<ul>${r.changes.slice(0, 6).map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>`).join('')}
        ${unseen.length ? '<button id="btn-seen" class="small">Got it</button>' : ''}
        <details><summary>Earlier releases</summary>${RELEASES.slice(1).map((r) => `<div class="release"><b>v${esc(r.version)}</b> <small>${esc(r.date)}</small> — ${esc(r.summary)}</div>`).join('')}</details>
      </div>`);
    const on = (id: string, f: () => void): void => document.getElementById(id)?.addEventListener('click', f);
    on('btn-new', () => void this.newGame());
    on('btn-tutorial', () => this.tutorialScreen());
    on('btn-join', () => this.joinScreen());
    on('btn-settings', () => this.settingsScreen());
    on('btn-seen', () => {
      this.settings.lastSeenVersion = latest?.version ?? '';
      this.save();
      this.menu();
    });
    on('btn-install', () => void this.installPrompt?.prompt());
    if (this.installPrompt) (document.getElementById('btn-install') as HTMLElement).hidden = false;
    this.root.querySelectorAll<HTMLButtonElement>('[data-resume]').forEach((b) => b.addEventListener('click', () => void this.resume(b.dataset.resume!, b.dataset.role as OnlineGame['role'])));
    this.root.querySelectorAll<HTMLButtonElement>('[data-forget]').forEach((b) => b.addEventListener('click', () => {
      forgetGame(localStorage, b.dataset.forget!, b.dataset.role as OnlineGame['role']);
      this.menu();
    }));
  }

  // ── tutorial (AI2, Phase 5 row 9: Godot's Basic Training; ui/tutorial/) ──

  /** The lesson picker (TutorialPickerPanel); Start boots the lesson as a local vs-AI game. */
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
      const cfg: GameConfig = { mode: 'vs_ai', label: `Tutorial — ${lesson.title}`, seed, aiSeed: seed + 1, inActionSeed: seed + 2 };
      const roomId = `tut-${id}-${randomToken(6)}`;
      let ctl: Tut.TutorialController | null = null;
      const hooks = { gate: (seat: number, a: { [k: string]: unknown }) => ctl?.gate(seat, a) ?? null, onResult: (seat: number, m: { [k: string]: unknown }) => ctl?.onResult(seat, m) };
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
    const armyItems = armies.map((a) => ({ id: a.name, name: a.name.replace(/_/g, ' ') }));
    const modes = (['hotseat', 'vs_ai', 'host'] as GameMode[]).map((m) => ({ id: m, name: MODE_LABELS[m] }));
    this.screen('new-game', `<h2>New game</h2>
      <form id="setup-form" onsubmit="return false">
        <label>Mode ${sel('mode', modes, ng.mode === 'join' ? 'hotseat' : ng.mode)}</label>
        <fieldset><legend>Player 1</legend><label>Army ${sel('p1-army', armyItems, ng.armies[1])}</label><label>Disposition ${sel('p1-disp', opts.dispositions, ng.dispositions[1])}</label></fieldset>
        <fieldset><legend>Player 2</legend><label>Army ${sel('p2-army', armyItems, ng.armies[2])}</label><label>Disposition ${sel('p2-disp', opts.dispositions, ng.dispositions[2])}</label></fieldset>
        <label>Terrain layout <select id="terrain"></select></label>
        <label>Deployment ${sel('deployment', opts.deployments, ng.deployment)}</label>
        <label>Seed <input id="seed" type="number" min="0" value="${ng.seed}"></label>
        <div class="buttons"><button id="btn-start" class="primary">Start</button> <button id="btn-back">Back</button></div>
        <p id="setup-problems" class="warn"></p>
      </form>`);
    const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
    const v = (id: string): string => ($(id) as HTMLInputElement | HTMLSelectElement).value;
    const fillLayouts = (): void => {
      const ls = opts.layoutsFor(v('p1-disp'), v('p2-disp'));
      $('terrain').innerHTML = ls.map((l) => `<option value="${esc(l.id)}" data-deployments="${esc(l.deployments.join(','))}"${l.id === ng.terrain ? ' selected' : ''}>${esc(l.name)}</option>`).join('');
      syncDeployment();
    };
    const syncDeployment = (): void => {
      const o = ($('terrain') as HTMLSelectElement).selectedOptions[0];
      const rec = (o?.dataset.deployments ?? '').split(',').filter(Boolean);
      if (rec.length && !rec.includes(v('deployment'))) ($('deployment') as HTMLSelectElement).value = rec[0];
    };
    $('p1-disp').addEventListener('change', fillLayouts);
    $('p2-disp').addEventListener('change', fillLayouts);
    $('terrain').addEventListener('change', syncDeployment);
    fillLayouts();
    $('btn-back').addEventListener('click', () => this.menu());
    $('btn-start').addEventListener('click', async () => {
      const mode = v('mode') as GameMode;
      this.settings.newGame = { armies: { 1: v('p1-army'), 2: v('p2-army') }, dispositions: { 1: v('p1-disp'), 2: v('p2-disp') }, deployment: v('deployment'), terrain: v('terrain'), seed: Math.trunc(Number(v('seed')) || 0), mode };
      this.save();
      ($('btn-start') as HTMLButtonElement).disabled = true;
      try {
        const [t1, t2] = await Promise.all([armyText(v('p1-army')), armyText(v('p2-army'))]);
        const seed = this.settings.newGame.seed;
        const { state, problems } = buildNewGame(tables, { armies: { 1: { name: v('p1-army'), text: t1 }, 2: { name: v('p2-army'), text: t2 } }, dispositions: { 1: v('p1-disp'), 2: v('p2-disp') }, terrain: v('terrain'), deployment: v('deployment'), seed, gameId: `game-${Date.now()}`, createdAt: Date.now(), ...(mode === 'vs_ai' ? { playerTypes: { 1: 'HUMAN' as const, 2: 'AI' as const } } : {}) });
        if (problems.length) this.log(`army problems: ${problems.join('; ')}`);
        const label = `${v('p1-army').replace(/_/g, ' ')} vs ${v('p2-army').replace(/_/g, ' ')} · ${($('deployment') as HTMLSelectElement).selectedOptions[0]?.textContent ?? ''}`;
        const cfg: GameConfig = { mode, label, seed, aiSeed: seed + 1, inActionSeed: seed + 2 };
        const roomId = `g-${randomToken(9)}`;
        this.play = new PlayScreen(this.deps(), cfg, roomId);
        await this.play.startNew(state, mode === 'host' ? { tokens: { 1: randomToken(), 2: randomToken() } } : undefined);
      } catch (e) {
        this.log(`new game failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
        if (document.getElementById('setup-problems')) {
          $('setup-problems').textContent = `Could not start: ${String(e)}`;
          ($('btn-start') as HTMLButtonElement).disabled = false;
        }
      }
    });
  }

  private deps() {
    return { root: this.root, tables: this.tables!, settings: this.settings, relayUrl: relayUrlFor(this.settings, location), kv: localStorage, log: (l: string) => this.log(l), exit: () => this.menu() };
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

  // ── settings ─────────────────────────────────────────────────────────

  settingsScreen(): void {
    const s = this.settings;
    this.screen('settings', `<h2>Settings</h2>
      <form id="settings-form" onsubmit="return false">
        <label>Your name <input id="set-name" maxlength="40" value="${esc(s.playerName)}"></label>
        <label>Turn timer (seconds, 0 = off; online games you host) <input id="set-timer" type="number" min="0" max="3600" value="${s.turnTimerS}"></label>
        <label><input id="set-handoff" type="checkbox"${s.hotseatHandoff ? ' checked' : ''}> Hot-seat: cover the board between players</label>
        <label>Relay server (blank = this site) <input id="set-relay" placeholder="wss://…" value="${esc(s.relayUrl)}"></label>
        <label><input id="set-debug" type="checkbox"${s.showNetDebug ? ' checked' : ''}> Show sync details (seq, state hash)</label>
        <div class="buttons"><button id="btn-save-settings" class="primary">Save</button> <button id="btn-back">Back</button></div>
        <p id="settings-status"></p>
      </form>`);
    const $ = (id: string): HTMLInputElement => document.getElementById(id) as HTMLInputElement;
    $('btn-back').addEventListener('click', () => this.menu());
    $('btn-save-settings').addEventListener('click', () => {
      this.settings = { ...this.settings, playerName: $('set-name').value, turnTimerS: Number($('set-timer').value), hotseatHandoff: $('set-handoff').checked, relayUrl: $('set-relay').value.trim(), showNetDebug: $('set-debug').checked };
      this.save();
      this.settings = loadSettings(localStorage);
      $('settings-status').textContent = 'Saved.';
    });
  }
}
