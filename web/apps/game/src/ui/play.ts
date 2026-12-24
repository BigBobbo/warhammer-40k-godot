// The game screen: one game (hot-seat, vs AI, host, guest), the board + HUD for the seat
// on this screen, and the overlays — turn timer, disconnect dialog, hot-seat handoff,
// surrender confirmation, game over, the host's invite panel. Every mode runs a Room
// (src/core/online.ts); this file only wires clients to the board and draws overlays.
import { createEngineContext } from '@w40k/engine/engine-context';
import { SeedSource } from '@w40k/engine/rng';
import { PHASE_NAMES, computeStateHash } from '@w40k/engine/state';
import { NetBoardSession } from '@w40k/board/net-session';
import type { SetupTables } from '@w40k/board/setup';
import { KvRoomStore, wire } from '@w40k/net';
import type { NetClient, ServerMessage } from '@w40k/net';
import { GuestGame, HostedGame, LocalGame } from '../core/online.ts';
import type { ContextFor } from '../core/online.ts';
import { NO_DISCONNECT, SURRENDER_CONFIRM, disconnectView, gameOverText, graceExpired, handoffAfter, handoffTaken, onPresence, timerView } from '../core/hud.ts';
import type { DisconnectState, HandoffState, TimerMsg } from '../core/hud.ts';
import { formatCode, inviteToHash, saveGame as saveLobby } from '../core/lobby.ts';
import { rollOffStepForAi } from '../core/rolloff.ts';
import type { RollOffStep } from '../core/rolloff.ts';
import { availableActionsFor } from '@w40k/board/actions';
import type { OnlineGame } from '../core/lobby.ts';
import type { Settings } from '../core/settings.ts';
import { WorkerAiSeat, lockstepContext } from './ai-seat.ts';
import type { AiSeatStatus } from './ai-seat.ts';
import { loadAiData, localEffectFor } from './data.ts';
import { mountBoard } from './mount.ts';
import type { Mounted } from './mount.ts';

type Dict = { [key: string]: unknown };
const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** What a game needs to run / resume. Stored in the room record's config. */
export interface GameConfig {
  mode: 'hotseat' | 'vs_ai' | 'watch' | 'host' | 'join';
  label: string;
  /** RulesEngine test seed of the game (every die). */
  seed: number;
  aiSeed?: number;
  inActionSeed?: number;
  /** AI seats' plans (AIPlayer.set_player_plan per seat; watch mode). Stored with the game: a resume keeps them. */
  plans?: { [seat: number]: Dict };
  /** Watch mode: the speed (ms after each action) and whether it starts paused. */
  watchDelayMs?: number;
  watchPaused?: boolean;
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
}

const HUMAN_SEATS = { hotseat: [1, 2], vs_ai: [1], watch: [], host: [1, 2], join: [1, 2] } as const;
const AI_SEATS = { hotseat: [], vs_ai: [2], watch: [1, 2], host: [], join: [] } as const;
/** Watch mode's speeds (ms each AI seat waits after an action): the topbar's Speed select. */
export const WATCH_SPEEDS: ReadonlyArray<{ label: string; ms: number }> = [
  { label: 'Fast', ms: 0 },
  { label: 'Normal', ms: 400 },
  { label: 'Slow', ms: 1200 },
];

/** The Room's engine context for a mode (the AI's in-action deciders only where a seat is AI). */
async function contextFor(tables: SetupTables, cfg: GameConfig, kv: Storage, roomId: string): Promise<ContextFor> {
  const ai = AI_SEATS[cfg.mode].length > 0 ? await loadAiData() : null;
  return (config: Dict) => {
    const c = { ...cfg, ...config } as GameConfig;
    // the stored game's state (resume) or the new game's (create passes it in config.__state)
    const state = (config.__state as Dict | undefined) ?? new KvRoomStore(kv).latestSnapshot(roomId)?.state ?? {};
    const rng = { testModeSeed: String(c.seed), counter: 0 };
    if (ai !== null) return lockstepContext(tables as never, state as never, rng, { aiData: ai, seed: c.inActionSeed ?? c.seed }, [...HUMAN_SEATS[cfg.mode]]);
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
  /** The AI seats (vs AI: seat 2; watch: both), each in its Web Worker. */
  private ais = new Map<number, WorkerAiSeat>();
  /** Watch mode: the speed's delay (WATCH_SPEEDS). */
  private watchDelay = WATCH_SPEEDS[1].ms;
  private sessions: { [seat: number]: NetBoardSession } = {};
  private mounted: Mounted | null = null;
  private handoff: HandoffState = { showing: 1, pending: 0 };
  private disc: DisconnectState = NO_DISCONNECT;
  private confirmSurrender = false;
  private code = '';
  private inviteHash = '';
  private ticker = 0;
  private record: OnlineGame | null = null;
  private pendingMessages: Array<[number, ServerMessage]> = [];

  constructor(d: PlayDeps, cfg: GameConfig, roomId: string) {
    this.d = d;
    this.cfg = cfg;
    this.roomId = roomId;
    if (cfg.watchDelayMs !== undefined) this.watchDelay = Math.max(0, cfg.watchDelayMs);
  }

  /** The seat this screen shows (hot-seat: whoever holds the device). */
  get seat(): number {
    if (this.cfg.mode === 'hotseat' || this.cfg.mode === 'watch') return this.handoff.showing;
    if (this.cfg.mode === 'join') return this.record?.seat ?? 2;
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
  async startNew(state: Dict, host?: { tokens: { 1: string; 2: string } }): Promise<void> {
    const ctxFor = await contextFor(this.d.tables, this.cfg, this.d.kv, this.roomId);
    const config = { ...this.cfg };
    const withState = (c: Dict): Dict => ({ ...c, __state: state });
    const localEffect = localEffectFor(this.d.tables);
    if (this.cfg.mode === 'host') {
      this.hosted = HostedGame.create({ roomId: this.roomId, tokens: host!.tokens, relayUrl: this.d.relayUrl, kv: this.d.kv, ctxFor: (c) => ctxFor(c.__state ? c : withState(c)), localEffect, turnTimerS: this.d.settings.turnTimerS, logger: this.logger(), onMessage: (m) => this.onMessage(1, m) }, state as never, config);
      this.record = { roomId: this.roomId, role: 'host', seat: 1, token: host!.tokens[1], guestToken: host!.tokens[2], code: '', label: this.cfg.label, createdAt: Date.now(), updatedAt: Date.now(), lastSeq: 0 };
      saveLobby(this.d.kv, this.record);
      await this.openRelay();
    } else {
      this.local = LocalGame.create({ roomId: this.roomId, kv: this.d.kv, ctxFor: (c) => ctxFor(c.__state ? c : withState(c)), localEffect, humanSeats: [...HUMAN_SEATS[this.cfg.mode]], onMessage: (p, m) => this.onMessage(p, m), logger: this.logger() }, state as never, config);
      this.record = { roomId: this.roomId, role: 'host', seat: 1, token: 'local-1', code: '', label: this.cfg.label, createdAt: Date.now(), updatedAt: Date.now(), lastSeq: 0 };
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
    this.local = LocalGame.resume({ roomId: this.roomId, kv: this.d.kv, ctxFor, localEffect, humanSeats: [...HUMAN_SEATS[this.cfg.mode]], onMessage: (p, m) => this.onMessage(p, m), logger: this.logger() });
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

  /** vs AI: seat 2's AI; watch: seat 2's (the one the indicator shows). */
  private get ai(): WorkerAiSeat | null {
    return this.ais.get(2) ?? null;
  }

  private async attachAi(): Promise<void> {
    if (AI_SEATS[this.cfg.mode].length === 0 || this.local === null) return;
    // each AI seat thinks in a Web Worker (ai-worker.ts) on its own NetClient for its seat: what it
    // sends goes to the room as that seat, and every message the room sends the seat is forwarded
    // (onMessage). The page's client for the seat stays the board's mirror.
    const room = this.local.room;
    const aiSeed = this.cfg.aiSeed ?? this.cfg.seed + 1;
    for (const seat of AI_SEATS[this.cfg.mode]) {
      const ai = new WorkerAiSeat({
        roomId: this.roomId,
        seat,
        token: `local-${seat}`,
        // seat 2 keeps vs AI's seed; watch mode's seat 1 gets its own
        aiSeed: seat === 2 ? aiSeed : aiSeed + 7919,
        inActionSeed: this.cfg.inActionSeed ?? this.cfg.seed,
        humanSeats: [...HUMAN_SEATS[this.cfg.mode]],
        started: room.currentSeq > 0,
        ...(this.cfg.plans?.[seat] !== undefined ? { plan: this.cfg.plans[seat] } : {}),
        toRoom: (msg) => room.receive(seat, wire(msg) as never),
        onStatus: () => this.renderAiStatus(),
        log: (l) => this.d.log(`[ai P${seat}] ${l}`),
      });
      if (this.cfg.mode === 'watch') {
        ai.setDelay(this.watchDelay);
        if (this.cfg.watchPaused === true) ai.pause();
      }
      this.ais.set(seat, ai);
    }
  }

  /** Watch mode: Pause / Resume both AI seats. */
  private watchPauseToggle(): void {
    const paused = [...this.ais.values()].some((a) => a.paused);
    for (const a of this.ais.values()) {
      if (paused) a.resume();
      else a.pause();
    }
    this.d.log(`watch: ${paused ? 'resume' : 'pause'}`);
  }

  /** Watch mode's Step (paused): one action by the seat the room waits on (the active player when it waits on anyone). */
  private watchStep(): void {
    if (this.local === null) return;
    const w = this.local.waitingOn();
    const seat = w > 0 ? w : Math.trunc(Number((this.local.room.state.meta as Dict | undefined)?.active_player ?? 1)) || 1;
    this.d.log(`watch: step P${seat}`);
    this.ais.get(seat)?.step();
  }

  private watchSpeed(ms: number): void {
    this.watchDelay = ms;
    for (const a of this.ais.values()) a.setDelay(ms);
    this.d.log(`watch: speed ${ms} ms`);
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

  // ── messages ─────────────────────────────────────────────────────────

  private onMessage(seat: number, m: ServerMessage): void {
    this.ais.get(seat)?.onMessage(m);
    if (this.mounted === null) {
      this.pendingMessages.push([seat, m]);
      return;
    }
    this.sessions[seat]?.received(m as never);
    if (m.t === 'presence') this.disc = onPresence(this.disc, this.seat, m.player, m.connected, Date.now());
    if (m.t === 'result' && (this.cfg.mode === 'hotseat' || this.cfg.mode === 'watch') && this.local) this.rehandoff();
    if (m.t === 'result' && this.record && seat === this.seat) {
      this.record = { ...this.record, lastSeq: m.seq, updatedAt: Date.now() };
    }
    if (seat === this.seat || (this.cfg.mode !== 'hotseat' && this.cfg.mode !== 'watch')) {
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
        <span id="game-label">${esc(this.cfg.label)}</span>
        <span id="turn-info"></span>
        <span id="timer" hidden></span>
        <span id="presence"></span>
        ${this.cfg.mode === 'vs_ai' ? '<span id="ai-status" data-status="waiting"></span><button id="btn-ai-pause" title="Pause / resume the AI">Pause AI</button>' : ''}
        ${this.cfg.mode === 'watch' ? `<span id="watch-controls"><span id="ai-status" data-status="waiting"></span><button id="btn-watch-pause" title="Pause / resume both AIs">Pause</button><button id="btn-watch-step" title="Paused: the AI the game waits on takes one action" disabled>Step</button><label>Speed <select id="watch-speed">${WATCH_SPEEDS.map((s) => `<option value="${s.ms}"${s.ms === this.watchDelay ? ' selected' : ''}>${s.label}</option>`).join('')}</select></label></span>` : ''}
        ${this.cfg.mode === 'watch' ? '' : '<button id="btn-surrender">Surrender</button>'}
      </header>
      <div id="board-host"></div>
      <div id="net-strip"></div>
      <div id="overlay"></div>
    </div>`;
    for (const p of [1, 2]) {
      const c = this.client(p);
      if (c !== null && (this.local !== null || p === this.seat)) this.sessions[p] = new NetBoardSession(c as never, this.d.tables as never, p, { networked: this.local === null, spectator: this.cfg.mode === 'watch' });
    }
    this.mounted = mountBoard(root.querySelector('#board-host') as HTMLElement, this.sessions[this.seat], this.seat, () => this.caption(), { isAiSeat: (p) => (AI_SEATS[this.cfg.mode] as readonly number[]).includes(p) });
    for (const [p, m] of this.pendingMessages.splice(0)) this.sessions[p]?.received(m as never);
    if ((this.cfg.mode === 'hotseat' || this.cfg.mode === 'watch') && this.local) this.rehandoff();
    root.querySelector('#btn-menu')!.addEventListener('click', () => this.leave());
    root.querySelector('#btn-surrender')?.addEventListener('click', () => {
      this.confirmSurrender = true;
      this.render();
    });
    root.querySelector('#btn-ai-pause')?.addEventListener('click', () => {
      if (this.ai === null) return;
      if (this.ai.paused) this.ai.resume();
      else this.ai.pause();
    });
    root.querySelector('#btn-watch-pause')?.addEventListener('click', () => this.watchPauseToggle());
    root.querySelector('#btn-watch-step')?.addEventListener('click', () => this.watchStep());
    root.querySelector('#watch-speed')?.addEventListener('change', (e) => this.watchSpeed(Number((e.target as HTMLSelectElement).value)));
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
    return rollOffStepForAi(phase, offered, AI_SEATS[this.cfg.mode]);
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
      : this.cfg.mode === 'watch'
        ? `${esc(phaseName(Number(st?.meta?.phase)))} · ${waiting > 0 ? `P${waiting}'s move` : 'either player'}`
        : `${esc(phaseName(Number(st?.meta?.phase)))} · ${waiting === this.seat ? '<b class="your-turn">your move</b>' : `waiting for P${waiting}`}`;
    const who = this.cfg.mode === 'watch' ? `Watching P${this.seat}` : `You: P${this.seat}`;
    (root.querySelector('#turn-info') as HTMLElement).innerHTML = st ? `<b class="seat${this.seat}">${who}</b> · R${esc(st.meta?.battle_round ?? '?')} · ${status}` : 'connecting…';
    const surrender = root.querySelector('#btn-surrender') as HTMLButtonElement | null; // none in watch mode
    if (surrender !== null) surrender.hidden = ended !== null;
    if (ended !== null) this.confirmSurrender = false;
    const other = this.seat === 1 ? 2 : 1;
    const online = this.hosted !== null || this.guest !== null;
    (root.querySelector('#presence') as HTMLElement).textContent = online ? (this.guest?.link.hostGone ? 'host left — waiting for a new code' : c.presence.get(other) === true ? `P${other} online` : `P${other} offline`) : this.cfg.mode === 'vs_ai' ? 'vs AI' : this.cfg.mode === 'watch' ? 'AI vs AI' : 'hot-seat';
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
      const t = gameOverText(ended.winner, ended.reason, this.cfg.mode === 'hotseat' || this.cfg.mode === 'watch' ? 0 : this.seat);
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
        <button data-act="dc-ai" disabled title="Not ported yet: the room would need an AI seat for the opponent (NotPortedError: P2-41 continue in single-player)">Continue in single-player</button>
        ${this.hosted ? '<button data-act="dc-claim" class="gold">Claim victory (opponent forfeit)</button>' : ''} <button data-act="dc-wait">Keep waiting</button></div>`;
    } else if (this.aiRollOff() !== null) {
      const r = this.aiRollOff() as RollOffStep;
      html = `<div class="dialog" id="rolloff-ai" data-seat="${r.seat}" data-type="${esc(r.action.type)}"><h2>${esc(r.title)}</h2><p>${esc(r.text)}</p><button data-act="rolloff-ai" class="gold">${esc(r.button)}</button></div>`;
    } else if (this.handoff.pending !== 0) {
      html = `<div class="dialog cover" id="handoff"><h2>Pass the device</h2><p>Player ${this.handoff.pending}'s move.</p><button data-act="handoff" class="seat${this.handoff.pending}">I'm Player ${this.handoff.pending}</button></div>`;
    } else if (this.hosted && (c.presence.get(2) !== true)) {
      const link = `${location.origin}${location.pathname}${this.inviteHash}`;
      html = `<div class="panel" id="lobby-panel"><b>Waiting for your opponent</b><br>${this.code ? `Code <code id="lobby-code">${esc(formatCode(this.code))}</code> · invite link <input id="invite-link" readonly value="${esc(link)}"> <button data-act="copy-invite">Copy</button>` : '<span class="warn">The relay could not be reached.</span> <button data-act="reopen">Retry</button>'}</div>`;
    } else if (this.guest?.link.hostGone) {
      html = '<div class="panel" id="host-gone">The host left the relay. Ask them for the new code, then <button data-act="menu">Join again</button>.</div>';
    }
    ov.innerHTML = html;
    ov.dataset.open = html ? '1' : '';
  }

  /** Hot-seat: the seat the game waits on gets the screen (covered first, or at once with the cover off). */
  private rehandoff(): void {
    if (!this.local) return;
    const before = this.handoff.showing;
    // watch mode: the board follows the seat the game waits on, never covered
    this.handoff = handoffAfter(this.handoff, this.local.waitingOn(), (p) => p === 1 || p === 2, this.cfg.mode === 'watch' ? false : this.d.settings.hotseatHandoff);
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
    const wp = this.d.root.querySelector('#btn-watch-pause') as HTMLButtonElement | null;
    if (wp !== null) {
      const all = [...this.ais.values()];
      const paused = all.some((a) => a.paused);
      const over = all.some((a) => a.status.status === 'game_over');
      const thinking = all.find((a) => a.status.status === 'thinking');
      el.textContent = over ? 'Game over' : paused ? 'Paused' : thinking ? aiStatusText(thinking.status, thinking.thinkingSince === null ? 0 : Date.now() - thinking.thinkingSince).replace(/^AI/, `AI P${thinking.o.seat}`) : 'AIs waiting';
      el.dataset.status = over ? 'game_over' : paused ? 'paused' : thinking ? 'thinking' : 'waiting';
      wp.textContent = paused ? 'Resume' : 'Pause';
      wp.disabled = over;
      (this.d.root.querySelector('#btn-watch-step') as HTMLButtonElement).disabled = !paused || over;
    }
  }

  /** A guest whose host left the relay: the game waits for the host's new code (the #host-gone panel). */
  awaitingNewCode(): boolean {
    return this.guest?.link.hostGone === true;
  }

  /** Stops the game's timers, AI and links and saves its Resume record, without leaving the app's screen. */
  close(): void {
    window.clearInterval(this.ticker);
    for (const a of this.ais.values()) a.stop();
    if (this.record) saveLobby(this.d.kv, { ...this.record, updatedAt: Date.now() });
    this.local?.close();
    void this.hosted?.close();
    void this.guest?.close();
  }

  private leave(): void {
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
