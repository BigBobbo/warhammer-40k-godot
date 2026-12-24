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
import { bundleSource, isBundle, isStoredReplay, memoryReplayStore, PHASE_NAMES, replaySource } from '../core/replay.ts';
import type { ReplayMeta, ReplaySource, ReplayStore, StoredReplay } from '../core/replay.ts';
import { idbReplayStore } from './replay-store.ts';
import { ReplayViewer } from './replay-viewer.ts';
import { parseGodotJson } from '@w40k/engine/state';

const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const MODE_LABELS: { [m in GameMode]: string } = { hotseat: 'Hot-seat (two players, this device)', vs_ai: 'Versus the AI', host: 'Host an online game', join: 'Join an online game' };

export class App {
  readonly root: HTMLElement;
  settings: Settings;
  private tables: SetupTables | null = null;
  private play: PlayScreen | null = null;
  readonly lines: string[] = [];
  private installPrompt: { prompt(): Promise<void> } | null = null;
  /** Recorded games (Godot ReplayManager's user://replays/): IndexedDB, in memory where the browser has none. */
  readonly replays: ReplayStore = typeof indexedDB === 'undefined' ? memoryReplayStore() : idbReplayStore();
  private viewer: ReplayViewer | null = null;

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
        <button id="btn-join">Join online game</button>
        <button id="btn-replays">Replays</button>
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
    on('btn-join', () => this.joinScreen());
    on('btn-replays', () => void this.replaysScreen());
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
    return { root: this.root, tables: this.tables!, settings: this.settings, relayUrl: relayUrlFor(this.settings, location), kv: localStorage, log: (l: string) => this.log(l), exit: () => this.menu(), replays: this.replays };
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
    this.log(`replay: watching "${source.title}" (${source.count} events, ${PHASE_NAMES[Number(source.stateAt(0).meta?.phase)] ?? '?'} start)`);
    const host = this.root.querySelector('#replay-viewer') as HTMLElement;
    this.viewer = new ReplayViewer({ root: host, source, tables: tables as never, onExit: onExit ?? (() => void this.replaysScreen()), log: (l) => this.log(l) });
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
