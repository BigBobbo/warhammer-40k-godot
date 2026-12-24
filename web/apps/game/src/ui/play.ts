// The game screen: one game (hot-seat, vs AI, host, guest), the board + HUD for the seat
// on this screen, and the overlays — turn timer, disconnect dialog, hot-seat handoff,
// surrender confirmation, game over, the host's invite panel. Every mode runs a Room
// (src/core/online.ts); this file only wires clients to the board and draws overlays.
import { createEngineContext } from '@w40k/engine/engine-context';
import { SeedSource } from '@w40k/engine/rng';
import { PHASE_NAMES, Phase, computeStateHash } from '@w40k/engine/state';
import { NetBoardSession } from '@w40k/board/net-session';
import type { SetupTables } from '@w40k/board/setup';
import { KvRoomStore, wire } from '@w40k/net';
import type { NetClient, ServerMessage } from '@w40k/net';
import { GuestGame, HostedGame, LocalGame } from '../core/online.ts';
import type { ContextFor, StartOptions } from '../core/online.ts';
import { aiSeatsOf, humanSeatsOf } from '../core/seats.ts';
import { NO_DISCONNECT, SURRENDER_CONFIRM, continueAloneNote, continueAloneSeat, disconnectView, opponentDeciding, gameOverText, graceExpired, handoffAfter, handoffTaken, onPresence, reactiveSeatChange, timerView } from '../core/hud.ts';
import type { DisconnectState, HandoffState, OpponentDecidingView, TimerMsg } from '../core/hud.ts';
import { formatCode, inviteToHash, saveGame as saveLobby } from '../core/lobby.ts';
import { rollOffStepForAi } from '../core/rolloff.ts';
import type { RollOffStep } from '../core/rolloff.ts';
import { availableActionsFor } from '@w40k/board/actions';
import type { OnlineGame } from '../core/lobby.ts';
import type { Settings } from '../core/settings.ts';
import { mountGameSettings } from './settings-screen.ts';
import { mountHotkeyHelp } from '@w40k/ui-kit';
import type { HotkeyHelp } from '@w40k/ui-kit';
import type { GameSettings } from './settings-screen.ts';
import { WorkerAiSeat, lockstepContext } from './ai-seat.ts';
import type { AiSeatStatus } from './ai-seat.ts';
import { loadAiData, localEffectFor } from './data.ts';
import { mountBoard } from './mount.ts';
import type { Mounted } from './mount.ts';

type Dict = { [key: string]: unknown };
const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** What a game needs to run / resume. Stored in the room record's config. */
export interface GameConfig {
  mode: 'hotseat' | 'vs_ai' | 'host' | 'join';
  label: string;
  /** RulesEngine test seed of the game (every die). */
  seed: number;
  aiSeed?: number;
  inActionSeed?: number;
  /** vs AI: the seat the AI plays (default 2; 1 puts the human on P2, e.g. a what-if branch whose side to move is P2). */
  aiSeat?: 1 | 2;
}

export interface PlayDeps {
  root: HTMLElement;
  tables: SetupTables;
  settings: Settings;
  relayUrl: string;
  kv: Storage;
  log: (line: string) => void;
  /** Back to the main menu. */
  exit: () => void;
  /** Store settings changed in the game's ⚙ Settings (the menu's record). */
  saveSettings?: (s: Settings) => void;
  /** P2-41 "Continue in single-player": a new vs-AI game on this device from `state` (a mid-game start). */
  continueVsAi: (state: Dict, cfg: GameConfig, from?: { roomId: string; seq: number; roomState: Dict }) => Promise<void>;
  /** Hooks for a mode that steers the human's play (the tutorial, AI2): games on this device only. */
  hooks?: PlayHooks;
}

/** PlayDeps.hooks (local games: hot-seat / vs AI). */
export interface PlayHooks {
  /**
   * Before a human seat's action (or decision answer) reaches the room: a string refuses it — the room never sees it,
   * and the board shows an ordinary refusal with that text. null lets it through. The AI seat is not gated.
   */
  gate?: (seat: number, action: Dict) => string | null;
  /** After the room applied a result, once per seat client that received it (hot-seat / vs AI: both seats). */
  onResult?: (seat: number, msg: Extract<ServerMessage, { t: 'result' }>) => void;
}

/** The seats a human plays here / the AI plays (vs AI: cfg.aiSeat, default P2; core/seats.ts). */
const humanSeats = (cfg: GameConfig): number[] => humanSeatsOf(cfg.mode, cfg.aiSeat);
const aiSeats = (cfg: GameConfig): number[] => aiSeatsOf(cfg.mode, cfg.aiSeat);

/** The Room's engine context for a mode (the AI's in-action deciders only where a seat is AI). */
async function contextFor(tables: SetupTables, cfg: GameConfig, kv: Storage, roomId: string): Promise<ContextFor> {
  const ai = cfg.mode === 'vs_ai' ? await loadAiData() : null;
  return (config: Dict) => {
    const c = { ...cfg, ...config } as GameConfig;
    // the stored game's state (resume) or the new game's (create passes it in config.__state)
    const state = (config.__state as Dict | undefined) ?? new KvRoomStore(kv).latestSnapshot(roomId)?.state ?? {};
    const rng = { testModeSeed: String(c.seed), counter: 0 };
    if (ai !== null) return lockstepContext(tables as never, state as never, rng, { aiData: ai, seed: c.inActionSeed ?? c.seed }, humanSeats(c));
    return createEngineContext(tables as never, { initialState: state as never }, { seeds: new SeedSource({ testModeSeed: BigInt(c.seed), counter: 0 }), seats: { isAi: () => false, networked: c.mode === 'host' || c.mode === 'join' } });
  };
}

export class PlayScreen {
  readonly d: PlayDeps;
  readonly cfg: GameConfig;
  readonly roomId: string;
  private local: LocalGame | null = null;
  private hosted: HostedGame | null = null;
  private guest: GuestGame | null = null;
  private ai: WorkerAiSeat | null = null;
  private sessions: { [seat: number]: NetBoardSession } = {};
  private mounted: Mounted | null = null;
  private handoff: HandoffState = { showing: 1, pending: 0 };
  private disc: DisconnectState = NO_DISCONNECT;
  private confirmSurrender = false;
  private code = '';
  private inviteHash = '';
  private ticker = 0;
  /** Hot-seat: the active player when the handoff was last evaluated (a change of turn is a handoff seam). */
  private handoffActive = 0;
  private record: OnlineGame | null = null;
  private pendingMessages: Array<[number, ServerMessage]> = [];

  constructor(d: PlayDeps, cfg: GameConfig, roomId: string) {
    this.d = d;
    this.cfg = cfg;
    this.roomId = roomId;
  }

  /** The seat this screen shows (hot-seat: whoever holds the device). */
  get seat(): number {
    if (this.cfg.mode === 'hotseat') return this.handoff.showing;
    if (this.cfg.mode === 'join') return this.record?.seat ?? 2;
    if (this.cfg.mode === 'vs_ai') return humanSeats(this.cfg)[0];
    return 1;
  }

  client(seat = this.seat): NetClient | null {
    if (this.local) return this.local.client(seat);
    if (this.hosted) return this.hosted.client;
    if (this.guest) return this.guest.client;
    return null;
  }

  // ── starting ─────────────────────────────────────────────────────────

  /** A new local game (hot-seat / vs AI) or a hosted one, from the menu's initial state. */
  /** A new game from `state` (start.midGame: a game already under way, e.g. a what-if branch — see StartOptions). */
  async startNew(state: Dict, host?: { tokens: { 1: string; 2: string } }, start: StartOptions = {}): Promise<void> {
    const ctxFor = await contextFor(this.d.tables, this.cfg, this.d.kv, this.roomId);
    const config = { ...this.cfg };
    const withState = (c: Dict): Dict => ({ ...c, __state: state });
    const localEffect = localEffectFor(this.d.tables);
    if (this.cfg.mode === 'host') {
      this.hosted = HostedGame.create({ roomId: this.roomId, tokens: host!.tokens, relayUrl: this.d.relayUrl, kv: this.d.kv, ctxFor: (c) => ctxFor(c.__state ? c : withState(c)), localEffect, turnTimerS: this.d.settings.turnTimerS, logger: this.logger(), onMessage: (m) => this.onMessage(1, m) }, state as never, config, start);
      this.record = { roomId: this.roomId, role: 'host', seat: 1, token: host!.tokens[1], guestToken: host!.tokens[2], code: '', label: this.cfg.label, createdAt: Date.now(), updatedAt: Date.now(), lastSeq: 0 };
      saveLobby(this.d.kv, this.record);
      await this.openRelay();
    } else {
      this.local = LocalGame.create({ roomId: this.roomId, kv: this.d.kv, ctxFor: (c) => ctxFor(c.__state ? c : withState(c)), localEffect, humanSeats: humanSeats(this.cfg), onMessage: (p, m) => this.onMessage(p, m), ...this.gateOpt(), logger: this.logger() }, state as never, config, start);
      this.record = { roomId: this.roomId, role: 'host', seat: 1, token: 'local-1', code: '', label: this.cfg.label, createdAt: Date.now(), updatedAt: Date.now(), lastSeq: start.continueFrom?.seq ?? 0 };
      saveLobby(this.d.kv, this.record);
      this.local.connect();
      await this.attachAi();
      this.local.startIfNew();
    }
    this.mount();
  }

  /** A game this browser hosted or played locally before (resume after a reload). */
  async resume(rec: OnlineGame): Promise<boolean> {
    this.record = rec;
    const ctxFor = await contextFor(this.d.tables, this.cfg, this.d.kv, this.roomId);
    const localEffect = localEffectFor(this.d.tables);
    if (this.cfg.mode === 'host') {
      this.hosted = HostedGame.resume({ roomId: this.roomId, tokens: { 1: rec.token, 2: rec.guestToken ?? '' }, relayUrl: this.d.relayUrl, kv: this.d.kv, ctxFor, localEffect, turnTimerS: this.d.settings.turnTimerS, logger: this.logger(), onMessage: (m) => this.onMessage(1, m) });
      if (this.hosted === null) return false;
      this.mount();
      await this.openRelay();
      return true;
    }
    this.local = LocalGame.resume({ roomId: this.roomId, kv: this.d.kv, ctxFor, localEffect, humanSeats: humanSeats(this.cfg), onMessage: (p, m) => this.onMessage(p, m), ...this.gateOpt(), logger: this.logger() });
    if (this.local === null) return false;
    this.local.connect();
    await this.attachAi();
    this.mount();
    return true;
  }

  /** Join a hosted game with an invite (code + room + token). */
  async join(code: string, rec: OnlineGame): Promise<void> {
    this.record = rec;
    this.code = code;
    this.guest = new GuestGame({ roomId: this.roomId, seat: rec.seat, token: rec.token, relayUrl: this.d.relayUrl, localEffect: localEffectFor(this.d.tables), onMessage: (m) => this.onMessage(rec.seat, m), onHostGone: () => this.render() });
    await this.guest.join(code);
    saveLobby(this.d.kv, { ...rec, code, updatedAt: Date.now() });
    this.mount();
  }

  private async attachAi(): Promise<void> {
    if (this.cfg.mode !== 'vs_ai' || this.local === null) return;
    // the AI seat thinks in a Web Worker (ai-worker.ts) on its own NetClient for seat 2: what it
    // sends goes to the room as seat 2, and every message the room sends seat 2 is forwarded
    // (onMessage). The page's seat-2 client stays the board's mirror.
    const room = this.local.room;
    const seat = aiSeats(this.cfg)[0];
    this.ai = new WorkerAiSeat({
      roomId: this.roomId,
      seat,
      token: `local-${seat}`,
      aiSeed: this.cfg.aiSeed ?? this.cfg.seed + 1,
      inActionSeed: this.cfg.inActionSeed ?? this.cfg.seed,
      humanSeats: humanSeats(this.cfg),
      started: this.local.started,
      toRoom: (msg) => room.receive(seat, wire(msg) as never),
      onStatus: () => this.renderAiStatus(),
      log: (l) => this.d.log(`[ai] ${l}`),
    });
  }

  private async openRelay(): Promise<void> {
    if (!this.hosted) return;
    try {
      this.code = await this.hosted.open();
      this.inviteHash = inviteToHash({ code: this.code, roomId: this.roomId, token: this.record?.guestToken ?? '' });
      if (this.record) saveLobby(this.d.kv, { ...this.record, code: this.code, updatedAt: Date.now() });
      this.d.log(`relay code ${this.code}`);
    } catch (e) {
      this.d.log(`relay: ${String(e)}`);
      this.code = '';
    }
    this.render();
  }

  private logger(): { info(m: string): void; warn(m: string): void } {
    return { info: (m) => this.d.log(m), warn: (m) => this.d.log(`WARN ${m}`) };
  }

  /** LocalOptions.gate from PlayDeps.hooks (none: no gate). */
  private gateOpt(): { gate?: (seat: number, action: Dict) => string | null } {
    const gate = this.d.hooks?.gate;
    return gate ? { gate: (seat, action) => gate(seat, action) } : {};
  }

  // ── messages ─────────────────────────────────────────────────────────

  private onMessage(seat: number, m: ServerMessage): void {
    if (this.ai && aiSeats(this.cfg).includes(seat)) this.ai.onMessage(m);
    if (this.mounted === null) {
      this.pendingMessages.push([seat, m]);
      return;
    }
    this.sessions[seat]?.received(m as never);
    if (m.t === 'presence') this.disc = onPresence(this.disc, this.seat, m.player, m.connected, Date.now());
    if (m.t === 'rejected') this.d.log(`P${seat}: ${m.actionType} rejected: ${m.reason}`);
    if (m.t === 'result' && this.local) this.d.hooks?.onResult?.(seat, m);
    // the hand-over runs once this delivery is over (a microtask): the room is still inside its step here, so a seat
    // shown now would dispatch its board's automatic actions into the room's inbox, and a refusal of one would come
    // back outside the board's guard and be re-sent for ever (G3: P1's screen after P2's saves spun the page)
    if (m.t === 'result' && this.cfg.mode === 'hotseat' && this.local) queueMicrotask(() => this.rehandoffAndShow());
    if (m.t === 'result' && this.record && seat === this.seat) {
      this.record = { ...this.record, lastSeq: m.seq, updatedAt: Date.now() };
    }
    if (seat === this.seat || this.cfg.mode !== 'hotseat') {
      this.mounted.refresh();
      this.render();
    }
  }

  // ── drawing ──────────────────────────────────────────────────────────

  private mount(): void {
    const root = this.d.root;
    root.innerHTML = `<div id="game" data-mode="${this.cfg.mode}">
      <header id="topbar">
        <button id="btn-menu" title="Main menu">☰</button>
        <button id="btn-game-settings" title="Settings">⚙</button>
        <button id="btn-hotkey-help" title="Keyboard shortcuts (Shift+/ or ?)">?</button>
        <span id="game-label">${esc(this.cfg.label)}</span>
        <span id="turn-info"></span>
        <span id="timer" hidden></span>
        <span id="presence"></span>
        ${this.cfg.mode === 'vs_ai' ? '<span id="ai-status" data-status="waiting"></span><button id="btn-ai-pause" title="Pause / resume the AI">Pause AI</button>' : ''}
        <button id="btn-surrender">Surrender</button>
      </header>
      <div id="board-host"></div>
      <div id="net-strip"></div>
      <div id="overlay"></div>
    </div>`;
    for (const p of [1, 2]) {
      const c = this.client(p);
      if (c !== null && (this.local !== null || p === this.seat)) this.sessions[p] = new NetBoardSession(c as never, this.d.tables as never, p);
    }
    this.mounted = mountBoard(root.querySelector('#board-host') as HTMLElement, this.sessions[this.seat], this.seat, () => this.caption(), { isAiSeat: (p) => aiSeats(this.cfg).includes(p) });
    // the board's AI-turn visuals (AIUnitHighlight rings, the AI's targeting line, token slides: Z3 parity #10) follow
    // the AI seats' actions (BoardUI.aiSeats; a structural write: a board without the field ignores it)
    (this.mounted.ui as unknown as { aiSeats: readonly number[] }).aiSeats = aiSeats(this.cfg);
    // Settings > Terrain cover labels (Godot SettingsService.show_terrain_cover_labels -> TerrainCoverOverlay; Z4 parity
    // #12): the board's cover shields (a board without the switch ignores it)
    (this.mounted.ui as unknown as { setCoverLabels?(on: boolean): void }).setCoverLabels?.(this.d.settings.coverLabels);
    for (const [p, m] of this.pendingMessages.splice(0)) this.sessions[p]?.received(m as never);
    if (this.cfg.mode === 'hotseat' && this.local) this.rehandoff();
    // the hot-seat cover is up: the board's keys (I, Shift+L, K, J, the tool toggles, ...) must not act behind it — the
    // next player has not taken the device yet (Z4 parity #12). A capture listener on the window runs before the
    // board's document listeners; keys inside the cover itself (its button) still work.
    window.addEventListener('keydown', this.coverKeys, true);
    window.addEventListener('keyup', this.coverKeys, true);
    // Main._run_pause_menu_cascade: Escape with nothing else open toggles the in-game Settings menu (see escSeen / escKey)
    window.addEventListener('keydown', this.escSeen, true);
    window.addEventListener('keydown', this.escKey);
    root.querySelector('#btn-menu')!.addEventListener('click', () => this.leave());
    root.querySelector('#btn-game-settings')!.addEventListener('click', () => this.openSettings());
    // HotkeyHelpOverlay (ui-kit mountHotkeyHelp): Shift+/ (the hotkey_help binding, as rebound in Settings) or "?"
    // toggles the card, Esc closes it; the ? button is the phone's way in (no keyboard).
    this.hotkeyHelp?.destroy();
    this.hotkeyHelp = mountHotkeyHelp(root.querySelector('#game') as HTMLElement, this.d.settings.bindings ?? undefined);
    root.querySelector('#btn-hotkey-help')!.addEventListener('click', () => this.hotkeyHelp?.toggle());
    root.querySelector('#btn-surrender')!.addEventListener('click', () => {
      this.confirmSurrender = true;
      this.render();
    });
    root.querySelector('#btn-ai-pause')?.addEventListener('click', () => {
      if (this.ai === null) return;
      if (this.ai.paused) this.ai.resume();
      else this.ai.pause();
    });
    root.querySelector('#overlay')!.addEventListener('click', (e) => this.onOverlayClick(e));
    this.ticker = window.setInterval(() => this.tick(), 500);
    this.mounted.refresh();
    this.render();
    document.body.dataset.screen = 'game';
  }

  /** vs AI: the roll-off step the AI seat owes (the human drives both roll-offs, AIPlayer._ai_suppressed_for_roll_off). */
  private aiRollOff(): RollOffStep | null {
    if (this.cfg.mode !== 'vs_ai' || this.local === null) return null;
    const st = this.local.room.state as Dict;
    const phase = Number((st.meta as Dict | undefined)?.phase);
    if (st.meta === undefined || (st.meta as Dict).game_ended === true) return null;
    let offered: Dict[] = [];
    try {
      offered = availableActionsFor(this.local.room.ctx as never, st as never).actions as unknown as Dict[];
    } catch (e) {
      this.d.log(`roll-off offers: ${String(e)}`);
      return null;
    }
    return rollOffStepForAi(phase, offered, aiSeats(this.cfg));
  }

  private caption(): string {
    const st = this.client()?.state;
    return st ? `${this.cfg.label} · round ${st.meta?.battle_round ?? '?'}` : this.cfg.label;
  }

  private tick(): void {
    this.hosted?.tick();
    if (graceExpired(this.disc, Date.now()) && this.hosted) {
      // DisconnectDialog: the grace ran out -> auto-claim victory
      this.disc = { ...this.disc, resolved: 'claim_victory' };
      this.hosted.claimVictory();
    }
    this.renderTimer();
    this.renderAiStatus(); // the thinking seconds tick
    if (disconnectView(this.disc, Date.now()).open) this.render();
  }

  /** The game's end (the room's game_over message, or the state's game_ended), null while it runs. */
  private ended(): { winner: number; reason: string } | null {
    const c = this.client();
    const st = c?.state;
    return c?.gameOver ?? (st?.meta?.game_ended === true ? { winner: Number(st.meta.winner ?? 0), reason: String(st.meta.end_reason ?? 'vp') } : null);
  }

  private renderTimer(): void {
    const c = this.client();
    const el = this.d.root.querySelector('#timer') as HTMLElement | null;
    if (!el || !c) return;
    // game over: the turn timer stops (NetworkManager.stop_turn_timer; the room's timer stops without a notice)
    const t = this.ended() !== null ? null : (c as unknown as { timer: TimerMsg | null }).timer ?? null;
    const v = timerView(t, this.seat, Date.now());
    el.hidden = !v.visible;
    el.className = `timer ${v.level}${v.mine ? ' mine' : ''}`;
    el.textContent = v.visible ? `⏱ ${v.who} ${v.text}` : '';
    el.dataset.seconds = String(v.secondsLeft);
  }

  private render(): void {
    const root = this.d.root;
    const c = this.client();
    if (!c || !root.querySelector('#game')) return;
    const st = c.state;
    const waiting = this.local ? this.local.waitingOn() : c.waitingOn;
    const ended = this.ended();
    // game over: no phase or seat to wait on any more (Godot stops at its game-over screen)
    const status = ended !== null
      ? `<b class="game-over">Game over — ${esc(ended.winner === 0 ? 'draw' : `Player ${ended.winner} wins`)}</b>`
      : `${esc(phaseName(Number(st?.meta?.phase)))} · ${waiting === this.seat ? '<b class="your-turn">your move</b>' : `waiting for P${waiting}`}`;
    (root.querySelector('#turn-info') as HTMLElement).innerHTML = st ? `<b class="seat${this.seat}">You: P${this.seat}</b> · R${esc(st.meta?.battle_round ?? '?')} · ${status}` : 'connecting…';
    (root.querySelector('#btn-surrender') as HTMLButtonElement).hidden = ended !== null;
    if (ended !== null) this.confirmSurrender = false;
    const other = this.seat === 1 ? 2 : 1;
    const online = this.hosted !== null || this.guest !== null;
    (root.querySelector('#presence') as HTMLElement).textContent = online ? (this.guest?.link.hostGone ? 'host left — waiting for a new code' : c.presence.get(other) === true ? `P${other} online` : `P${other} offline`) : this.cfg.mode === 'vs_ai' ? 'vs AI' : 'hot-seat';
    this.renderTimer();
    const strip = root.querySelector('#net-strip') as HTMLElement;
    strip.dataset.mode = this.cfg.mode;
    strip.dataset.seat = String(this.seat);
    strip.dataset.seq = String(c.seq);
    strip.dataset.waiting = String(waiting);
    strip.dataset.ended = String(ended !== null);
    strip.dataset.code = this.code;
    strip.dataset.desyncs = String(c.desyncs.length);
    strip.hidden = !this.d.settings.showNetDebug;
    if (!strip.hidden && st) strip.textContent = `#${c.seq} · hash ${computeStateHash(st as never)} · desyncs ${c.desyncs.length}${this.ai ? ` · AI resyncs ${this.ai.status.resyncs}` : ''}`;
    this.renderAiStatus();
    // overlays, most important first
    const ov = root.querySelector('#overlay') as HTMLElement;
    let html = '';
    if (ended) {
      const t = gameOverText(ended.winner, ended.reason, this.cfg.mode === 'hotseat' ? 0 : this.seat);
      html = `<div class="dialog" id="game-over"><h2>${esc(t.title)}</h2><p>${esc(t.detail)}</p><button data-act="menu">Main menu</button></div>`;
      if (this.record && !this.record.ended) {
        this.record = { ...this.record, ended, updatedAt: Date.now() };
        saveLobby(this.d.kv, this.record);
      }
    } else if (this.confirmSurrender) {
      html = `<div class="dialog" id="surrender-dialog"><h2>Surrender</h2><p>${esc(SURRENDER_CONFIRM).replace('\n', '<br>')}</p><button data-act="surrender-yes" class="danger">Surrender</button> <button data-act="surrender-no">Cancel</button></div>`;
    } else if (disconnectView(this.disc, Date.now()).open) {
      const v = disconnectView(this.disc, Date.now());
      html = `<div class="dialog" id="disconnect-dialog"><h2 class="warn">${esc(v.header)}</h2><p>${esc(v.status)}</p><p class="countdown" data-seconds="${v.secondsLeft}">${esc(v.countdown)}</p>
        <button data-act="dc-save">Save game state</button>
        <button data-act="dc-ai" title="The AI takes Player ${this.disc.player}'s side; the game goes on on this device">Continue in single-player</button>
        ${this.hosted ? '<button data-act="dc-claim" class="gold">Claim victory (opponent forfeit)</button>' : ''} <button data-act="dc-wait">Keep waiting</button></div>`;
    } else if (this.aiRollOff() !== null) {
      const r = this.aiRollOff() as RollOffStep;
      html = `<div class="dialog" id="rolloff-ai" data-seat="${r.seat}" data-type="${esc(r.action.type)}"><h2>${esc(r.title)}</h2><p>${esc(r.text)}</p><button data-act="rolloff-ai" class="gold">${esc(r.button)}</button></div>`;
    } else if (this.handoff.pending !== 0) {
      html = `<div class="dialog cover" id="handoff"><h2>Pass the device</h2><p>Player ${this.handoff.pending}'s move.</p><button data-act="handoff" class="seat${this.handoff.pending}">I'm Player ${this.handoff.pending}</button></div>`;
    } else if (this.opponentDeciding() !== null) {
      // MA-42: the other seat answers a reactive decision; this board waits (Godot's input-blocking overlay)
      const w = this.opponentDeciding() as OpponentDecidingView;
      html = `<div class="blocker" id="opponent-deciding" data-kind="${esc(w.kind)}" data-player="${w.player}"><div class="banner"><b>${esc(w.title)}</b><br><span>${esc(w.detail)}</span></div></div>`;
    } else if (this.hosted && (c.presence.get(2) !== true)) {
      const link = `${location.origin}${location.pathname}${this.inviteHash}`;
      html = `<div class="panel" id="lobby-panel"><b>Waiting for your opponent</b><br>${this.code ? `Code <code id="lobby-code">${esc(formatCode(this.code))}</code> · invite link <input id="invite-link" readonly value="${esc(link)}"> <button data-act="copy-invite">Copy</button>` : '<span class="warn">The relay could not be reached.</span> <button data-act="reopen">Retry</button>'}</div>`;
    } else if (this.guest?.link.hostGone) {
      html = '<div class="panel" id="host-gone">The host left the relay. Ask them for the new code, then <button data-act="menu">Join again</button>. Or <button data-act="dc-ai" title="The AI takes the host\'s side; the game goes on on this device">Continue in single-player</button></div>';
    }
    ov.innerHTML = html;
    ov.dataset.open = html ? '1' : '';
  }

  /** Online: the other seat's reactive decision this board waits on (core/hud.ts opponentDeciding), else null. */
  private opponentDeciding(): OpponentDecidingView | null {
    if (this.cfg.mode !== 'host' && this.cfg.mode !== 'join') return null;
    const c = this.client();
    if (c === null || this.ended() !== null) return null;
    return opponentDeciding(this.seat, c.waitingOn, c.waiting.values());
  }

  /** The window key listeners this screen adds in mount(). */
  private detachKeys(): void {
    window.removeEventListener('keydown', this.coverKeys, true);
    window.removeEventListener('keyup', this.coverKeys, true);
    window.removeEventListener('keydown', this.escSeen, true);
    window.removeEventListener('keydown', this.escKey);
  }

  /**
   * Main._run_pause_menu_cascade, Escape's state BEFORE the page's own handlers run (capture phase): whether something
   * that closes on Escape was open — the hotkey card (HotkeyHelpOverlay), the Settings menu (it closes itself), the
   * board's datasheet / measuring tape / model multi-selection — or a shooter is active in the Shooting phase
   * (Godot leaves Escape to ShootingController then). escKey (bubble phase, after them) opens Settings only if not.
   */
  private escBusy = false;
  private readonly escSeen = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    const ui = this.mounted?.ui as unknown as { datasheetUnit?: string; tape?: { measureModeActive?: boolean }; group?: { size: number }; selected?: string; suggestion?: unknown } | undefined;
    const phase = Number(this.client()?.state?.meta?.phase ?? 0);
    this.escBusy = this.hotkeyHelp?.isOpen() === true || this.settingsUi !== null || (ui?.suggestion ?? null) !== null || (ui?.datasheetUnit ?? '') !== '' || ui?.tape?.measureModeActive === true || (ui?.group?.size ?? 0) > 0
      || (phase === Phase.SHOOTING && (ui?.selected ?? '') !== '');
  };
  private readonly escKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || e.repeat) return;
    // a text field (the game log's note box, a filter, ...): Escape leaves the field first
    const t = e.target;
    if (t instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) {
      t.blur();
      return;
    }
    // something else took it (a dialog, the board's drag, the hotkey card), it was open before, or a modal is up
    if (e.defaultPrevented || this.escBusy || this.handoff.pending !== 0 || (this.d.root.querySelector('#overlay') as HTMLElement | null)?.dataset.open === '1') return;
    this.d.log('Escape: in-game Settings (Main._run_pause_menu_cascade)');
    this.openSettings();
  };

  /** Keys while the hot-seat cover is up go no further than the cover (see mount). */
  private readonly coverKeys = (e: KeyboardEvent): void => {
    if (this.handoff.pending === 0) return;
    const cover = this.d.root.querySelector('#handoff');
    if (cover !== null && e.target instanceof Node && cover.contains(e.target)) return;
    e.stopImmediatePropagation();
    e.stopPropagation();
  };

  /** rehandoff after a result: the seat shown, and the cover, drawn at once. */
  private rehandoffAndShow(): void {
    if (this.mounted === null) return;
    const before = { ...this.handoff };
    this.rehandoff();
    if (before.showing !== this.handoff.showing || before.pending !== this.handoff.pending) {
      this.mounted.refresh();
      this.render();
    }
  }

  /** Hot-seat: the seat the game waits on gets the screen (covered first, or at once with the cover off). */
  private rehandoff(): void {
    if (!this.local) return;
    const before = this.handoff.showing;
    // a reactive decision (the other player's window, saves, ...) and the way back from it: no cover (Godot HandoffManager)
    const meta = (this.local.room.state.meta ?? {}) as Dict;
    const active = Math.trunc(Number(meta.active_player ?? 0));
    const reactive = reactiveSeatChange(Number(meta.phase), active, this.handoffActive);
    this.handoffActive = active;
    this.handoff = handoffAfter(this.handoff, this.local.waitingOn(), (p) => p === 1 || p === 2, this.d.settings.hotseatHandoff, reactive);
    if (this.handoff.showing !== before || this.handoff.pending !== 0) this.d.log(`hot-seat: waiting on P${this.local.waitingOn()} (${reactive ? 'reactive, no cover' : 'cover'}): showing P${before} -> P${this.handoff.showing}${this.handoff.pending ? `, covered for P${this.handoff.pending}` : ''}`);
    if (this.handoff.showing !== before) this.mounted?.setSession(this.sessions[this.seat], this.seat);
  }

  private onOverlayClick(e: Event): void {
    const b = (e.target as HTMLElement).closest('button') as HTMLButtonElement | null;
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'menu') this.leave();
    else if (act === 'surrender-yes') {
      this.confirmSurrender = false;
      this.d.log(`P${this.seat} surrenders`);
      if (this.local) this.local.concede(this.seat);
      else (this.hosted ?? this.guest)?.concede();
    } else if (act === 'surrender-no') this.confirmSurrender = false;
    else if (act === 'handoff') {
      this.handoff = handoffTaken(this.handoff);
      this.mounted?.setSession(this.sessions[this.seat], this.seat);
    } else if (act === 'dc-save') {
      // the room is in localStorage already (host / local); a guest keeps its invite to rejoin
      this.disc = { ...this.disc, resolved: 'save' };
      this.leave();
      return;
    } else if (act === 'dc-ai') {
      void this.continueAlone();
      return;
    } else if (act === 'dc-claim') {
      this.disc = { ...this.disc, resolved: 'claim_victory' };
      this.hosted?.claimVictory();
    } else if (act === 'dc-wait') this.disc = { ...this.disc, since: Date.now() };
    else if (act === 'copy-invite') void navigator.clipboard?.writeText((this.d.root.querySelector('#invite-link') as HTMLInputElement).value).catch(() => undefined);
    else if (act === 'reopen') void this.openRelay();
    else if (act === 'rolloff-ai') {
      // Main.gd's roll-off dialog: the human's click sends the AI seat's step, as that seat
      const r = this.aiRollOff();
      if (r !== null && this.local) {
        this.d.log(`roll-off for AI P${r.seat}: ${JSON.stringify(r.action)}`);
        this.local.client(r.seat).submit(r.action);
      }
    }
    this.render();
  }

  /** The topbar's AI indicator: thinking (with the seconds so far), waiting, paused. */
  private renderAiStatus(): void {
    const el = this.d.root.querySelector('#ai-status') as HTMLElement | null;
    const btn = this.d.root.querySelector('#btn-ai-pause') as HTMLButtonElement | null;
    if (el === null || this.ai === null) return;
    const s: AiSeatStatus = this.ai.status;
    el.dataset.status = s.status;
    el.textContent = aiStatusText(s, this.ai.thinkingSince === null ? 0 : Date.now() - this.ai.thinkingSince);
    if (btn !== null) {
      btn.textContent = s.status === 'paused' ? 'Resume AI' : 'Pause AI';
      btn.disabled = s.status === 'game_over';
    }
  }

  /** A guest whose host left the relay: the game waits for the host's new code (the #host-gone panel). */
  awaitingNewCode(): boolean {
    return this.guest?.link.hostGone === true;
  }

  /** Stops the game's timers, AI and links and saves its Resume record, without leaving the app's screen. */
  close(): void {
    window.clearInterval(this.ticker);
    this.hotkeyHelp?.destroy();
    this.hotkeyHelp = null;
    this.ai?.stop();
    if (this.record) saveLobby(this.d.kv, { ...this.record, updatedAt: Date.now() });
    this.local?.close();
    void this.hosted?.close();
    void this.guest?.close();
  }

  /**
   * P2-41 "Continue in single-player" (Main.gd _on_disconnect_continue_single_player + NetworkManager
   * finalize_disconnect_as_single_player): the online game stops here (relay closed, the record ended) and the
   * game goes on on this device as a vs-AI game from the current state, the AI on the departed player's seat.
   * The host's dialog names the departed seat (presence); a guest whose host left continues against the host's seat.
   */
  private async continueAlone(): Promise<void> {
    const st = this.client()?.state;
    if (!st || this.cfg.mode === 'hotseat' || this.cfg.mode === 'vs_ai') return;
    const gone = this.disc.player; // (0 on a guest's host-left panel: continueAloneSeat takes the seat that is not mine)
    const aiSeat = continueAloneSeat(this.seat, gone);
    // a host hands over its Room as it is (result number, open decisions, dice stream: Godot's game goes on, only
    // OFFLINE); a guest has its replica of the state and its own open decisions (its dice go on from a new seed)
    const room = this.hosted?.room ?? null;
    const state = JSON.parse(JSON.stringify(room !== null ? room.state : st)) as Dict;
    const mine = [...(this.client()?.decisions.values() ?? [])].filter((x) => x.player === this.seat);
    const from = { roomId: this.roomId, seq: room !== null ? room.currentSeq : (this.client()?.seq ?? 0), roomState: room !== null ? room.roomState() : mine.length > 0 ? { decisions: mine } : {} };
    const seed = room !== null ? this.cfg.seed : Math.floor(Math.random() * 1e9);
    const cfg: GameConfig = { mode: 'vs_ai', label: `${this.cfg.label} (vs AI)`, seed, aiSeed: this.cfg.aiSeed ?? seed + 1, inActionSeed: this.cfg.inActionSeed ?? seed + 2, aiSeat };
    this.disc = { ...this.disc, resolved: 'continue_ai' };
    if (this.record) {
      this.record = { ...this.record, ended: { winner: 0, reason: 'continued_single_player' }, updatedAt: Date.now() };
      saveLobby(this.d.kv, this.record);
    }
    const meta = (state.meta ?? {}) as Dict;
    this.d.log(`${continueAloneNote(aiSeat)} (from ${this.cfg.mode} room ${this.roomId} at seq ${from.seq}, R${String(meta.battle_round ?? '?')} phase ${String(meta.phase ?? '?')}, seed ${seed})`);
    this.detachKeys();
    this.close();
    await this.d.continueVsAi(state, cfg, from);
  }

  // Godot's in-game SettingsMenu (ui-kit mountSettings, inGame): the changes apply at once (cover labels on the board,
  // the hot-seat cover from the next hand-over) and are stored as the menu's settings; Return to Main Menu leaves.
  private settingsUi: GameSettings | null = null;
  private hotkeyHelp: HotkeyHelp | null = null;
  private openSettings(): void {
    if (this.settingsUi !== null) return;
    this.settingsUi = mountGameSettings(this.d.root.querySelector('#game') as HTMLElement, {
      inGame: true,
      get: () => this.d.settings,
      save: (s) => {
        this.d.settings = s;
        this.d.saveSettings?.(s);
        (this.mounted?.ui as unknown as { setCoverLabels?(on: boolean): void } | undefined)?.setCoverLabels?.(s.coverLabels);
      },
      close: () => {
        this.settingsUi?.destroy();
        this.settingsUi = null;
      },
      returnToMenu: () => {
        this.settingsUi?.destroy();
        this.settingsUi = null;
        this.leave();
      },
    });
  }

  private leave(): void {
    this.detachKeys();
    this.close();
    this.d.exit();
  }
}

/** The AI indicator's text (topbar #ai-status). */
export function aiStatusText(s: AiSeatStatus, thinkingMs: number): string {
  if (s.status === 'thinking') return `AI thinking… ${(thinkingMs / 1000).toFixed(1)}s`;
  if (s.status === 'paused') return 'AI paused';
  if (s.status === 'game_over') return 'AI: game over';
  return s.lastActions > 0 ? `AI waiting (last: ${s.lastActions} action${s.lastActions === 1 ? '' : 's'} in ${(s.lastThinkMs / 1000).toFixed(1)}s)` : 'AI waiting';
}

/** "SCOUT_MOVES" -> "Scout moves" (engine PHASE_NAMES, Godot's Phase enum). */
function phaseName(p: number): string {
  const n = PHASE_NAMES[p] as string | undefined;
  return n === undefined ? `phase ${p}` : n.charAt(0) + n.slice(1).toLowerCase().replace(/_/g, ' ');
}
