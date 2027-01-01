// The game screen: one game (hot-seat, vs AI, host, guest), the board + HUD for the seat
// on this screen, and the overlays — turn timer, disconnect dialog, hot-seat handoff,
// surrender confirmation, game over, the host's invite panel. Every mode runs a Room
// (src/core/online.ts); this file only wires clients to the board and draws overlays.
import { createEngineContext } from '@w40k/engine/engine-context';
import { SeedSource } from '@w40k/engine/rng';
import { PHASE_NAMES, Phase, computeStateHash } from '@w40k/engine/state';
import { NetBoardSession } from '@w40k/board/net-session';
import type { SetupTables } from '@w40k/board/setup';
import { KvRoomStore, LOST_ACTION_REASONS, wire } from '@w40k/net';
import type { NetClient, ServerMessage } from '@w40k/net';
import { GuestGame, HostedGame, LocalGame } from '../core/online.ts';
import type { ContextFor, StartOptions } from '../core/online.ts';
import { aiSeatsOf, humanSeatsOf, isAiPlayer, newAiSeatsOf, seatDisplayName } from '../core/seats.ts';
import type { AiKinds } from '../core/seats.ts';
import { NO_DISCONNECT, SURRENDER_CONFIRM, continueAloneNote, continueAloneSeat, disconnectView, opponentDeciding, gameOverText, graceExpired, handoffAfter, handoffTaken, onPresence, reactiveSeatChange, timerView } from '../core/hud.ts';
import type { DisconnectState, HandoffState, OpponentDecidingView, TimerMsg } from '../core/hud.ts';
import { formatCode, inviteToHash, saveGame as saveLobby } from '../core/lobby.ts';
import { rollOffNotice, rollOffStepForAi } from '../core/rolloff.ts';
import { keepAwake, onReturn } from './phone-habits.ts';
import type { RollOffStep } from '../core/rolloff.ts';
import { availableActionsFor } from '@w40k/board/actions';
import type { OnlineGame } from '../core/lobby.ts';
import type { Settings } from '../core/settings.ts';
import { applySettingsToBoard, autosaveHere, autosaveOn, engineSettingsOf, uiScaleOf } from '../core/applied-settings.ts';
import type { SettingsBoard } from '../core/applied-settings.ts';
import { mountGameSettings } from './settings-screen.ts';
import { HOTKEY_BINDINGS, gameBindings, hotkeyActions, mountHotkeyHelp } from '@w40k/ui-kit';
import type { HotkeyHelp } from '@w40k/ui-kit';
import type { GameSettings } from './settings-screen.ts';
import type { CloudSaveStore } from '@w40k/ui-kit/save-load';
import { WorkerAiSeat, lockstepContext } from './ai-seat.ts';
import type { AiSeatStatus } from './ai-seat.ts';
import { loadAiData, localEffectFor } from './data.ts';
import { browserPlanFiles, userPlansFrom, withUserPlans } from '../plans/storage.ts';
import { PlanEditorView } from '../plans/editor.ts';
import { isPlanEditor } from '../plans/editor-model.ts';
import { AiTurnsView } from './ai-turns-view.ts';
import { AiThoughtsView } from './ai-thoughts-view.ts';
import type { ThinkingLogBlock } from '@w40k/ai/driver/thinking-log';
import type { BoardLayer } from '@w40k/board/svg';
import { AI_SPEED_NAMES, AI_SPEED_TOOLTIP, DEFAULT_AI_SPEED, STEP_BY_STEP, aiSpeedDelayMs, aiSpeedLabel, clampPreset, nextAiSpeed } from '../core/ai-speed.ts';
import type { AiSpeedPreset } from '../core/ai-speed.ts';
import { mountBoard } from './mount.ts';
import type { Mounted } from './mount.ts';
import { ReplayRecorder, saveCapped } from '../core/replay.ts';
import type { ReplayStore } from '../core/replay.ts';
import { mountSaveLoad, pageNotice } from './save-load.ts';
import type { MountedSaveLoad } from './save-load.ts';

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
  /** Where the game came from (a what-if branch: core/handoff.ts originNote): the game log's first line. */
  origin?: string;
  /** vs AI: the seat the AI plays (default 2; 1 puts the human on P2, e.g. a what-if branch whose side to move is P2). */
  aiSeat?: 1 | 2;
  /** Which AI plays an AI seat: 'new' = @w40k/new-ai, 'new_deep' = the same thinking ahead, absent = the game's own. */
  aiKinds?: AiKinds;
  /** AI seats' plans (AIPlayer.set_player_plan per seat; watch mode). Stored with the game: a resume keeps them. */
  plans?: { [seat: number]: Dict };
  /** game_config.ai_speed (AIPlayer.AISpeedPreset: 0 Fast, 1 Normal, 2 Slow, 3 Step-by-step; default Normal). */
  aiSpeed?: number;
  /** Watch mode: a custom delay (ms after each action) instead of the preset's, and whether it starts paused. */
  watchDelayMs?: number;
  watchPaused?: boolean;
  /** A tutorial lesson's boot.auto_assign_single_target (ShootingController.auto_assign_single_target): false keeps
   *  the sole-target auto-assign off, so the lesson teaches aiming each gun. Absent = the board's default (on). */
  autoAssignSingleTarget?: boolean;
}

/** P2-41 "Continue in single-player": the online room the vs-AI game goes on from (StartOptions.continueFrom) and its recording. */
export interface ContinueFrom {
  roomId: string;
  seq: number;
  roomState: Dict;
  recorder?: ReplayRecorder | null;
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
  /** Where the game's replay is recorded (Godot ReplayManager; absent: not recorded). */
  replays?: ReplayStore;
  /** Store settings changed in the game's ⚙ Settings (the menu's record). */
  saveSettings?: (s: Settings) => void;
  /** The relay's cloud saves (Save & Load uploads a copy and lists them; absent: this browser's saves only). */
  cloudSaves?: () => CloudSaveStore;
  /** P2-41 "Continue in single-player": a new vs-AI game on this device from `state` (a mid-game start). */
  continueVsAi: (state: Dict, cfg: GameConfig, from?: ContinueFrom) => Promise<void>;
  /** Hooks for a mode that steers the human's play (the tutorial, AI2): games on this device only. */
  hooks?: PlayHooks;
  /** Replace this game with a new local one from a loaded save (Save & Load; absent: loading is off). */
  loadGame?: (state: Dict, cfg: GameConfig) => Promise<void>;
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

/** The seats a human plays here / the AI plays (vs AI: cfg.aiSeat, default P2; watch: both AI; core/seats.ts). */
const humanSeats = (cfg: GameConfig): number[] => humanSeatsOf(cfg.mode, cfg.aiSeat);
const aiSeats = (cfg: GameConfig): number[] => aiSeatsOf(cfg.mode, cfg.aiSeat);
const newAiSeats = (cfg: GameConfig): number[] => newAiSeatsOf(cfg.mode, cfg.aiSeat, cfg.aiKinds);
/** The seats the engine and the game's own AI treat as players: humans and the new AI. */
const playerSeats = (cfg: GameConfig): number[] => [...humanSeats(cfg), ...newAiSeats(cfg)];

/** The Room's engine context for a mode (the AI's in-action deciders only where a seat is AI). */
async function contextFor(tables: SetupTables, cfg: GameConfig, kv: Storage, roomId: string, settings: Settings): Promise<ContextFor> {
  // the player's own plans join the AI's search path (the worker gets the same ones: attachAi)
  const ai = playerSeats(cfg).length < 2 && aiSeats(cfg).length > 0 ? withUserPlans(await loadAiData(), userPlansFrom(browserPlanFiles(kv))) : null;
  return (config: Dict) => {
    const c = { ...cfg, ...config } as GameConfig;
    // the stored game's state (resume) or the new game's (create passes it in config.__state)
    const state = (config.__state as Dict | undefined) ?? new KvRoomStore(kv).latestSnapshot(roomId)?.state ?? {};
    const rng = { testModeSeed: String(c.seed), counter: 0 };
    // the rules-changing settings (auto_allocate_wounds, disable_vehicle_collision): the room's, and every AI replica's
    const engineSettings = engineSettingsOf(settings, c.mode);
    // the new AI answers only for its own units: each seat is asked about its own
    const apart = newAiSeats(c).length > 0;
    if (ai !== null) {
      const ctx = lockstepContext(tables as never, state as never, rng, { aiData: ai, seed: c.inActionSeed ?? c.seed, ...(c.plans !== undefined ? { plans: c.plans } : {}), engineSettings }, playerSeats(c));
      if (apart) ctx.seats = { ...ctx.seats, apart };
      return ctx;
    }
    return createEngineContext(tables as never, { initialState: state as never }, { seeds: new SeedSource({ testModeSeed: BigInt(c.seed), counter: 0 }), seats: { isAi: () => false, networked: c.mode === 'host' || c.mode === 'join', ...(apart ? { apart } : {}) }, settings: engineSettings });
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
  /** The AI speed preset (Main's AISpeedDropdown, AIPlayer._ai_speed_preset), the same for every AI seat. */
  private aiSpeed: AiSpeedPreset = DEFAULT_AI_SPEED;
  /** ms each AI seat waits after an action (the preset's; startWatch's speedMs overrides it until the speed changes). */
  private aiDelay = aiSpeedDelayMs(DEFAULT_AI_SPEED);
  private readonly onKey = (e: KeyboardEvent): void => this.aiHotkey(e);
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
  /** The phase the last render saw ("round:active player:phase"); null before the first (the game's starting phase: no autosave). */
  private autosaveAt: string | null = null;
  private record: OnlineGame | null = null;
  private pendingMessages: Array<[number, ServerMessage]> = [];
  private recorder: ReplayRecorder | null = null;
  private replaySaving: Promise<void> | null = null;
  private replayFresh = false;
  private replaySavedAt = 0;
  private saveLoad: MountedSaveLoad | null = null;

  constructor(d: PlayDeps, cfg: GameConfig, roomId: string) {
    this.d = d;
    this.cfg = cfg;
    this.roomId = roomId;
    this.aiSpeed = clampPreset(cfg.aiSpeed ?? DEFAULT_AI_SPEED);
    this.aiDelay = cfg.watchDelayMs !== undefined ? Math.max(0, cfg.watchDelayMs) : aiSpeedDelayMs(this.aiSpeed);
  }

  /** The seat this screen shows (hot-seat: whoever holds the device). */
  get seat(): number {
    if (this.cfg.mode === 'hotseat' || this.cfg.mode === 'watch') return this.handoff.showing;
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
    const ctxFor = await contextFor(this.d.tables, this.cfg, this.d.kv, this.roomId, this.d.settings);
    const config = { ...this.cfg };
    const withState = (c: Dict): Dict => ({ ...c, __state: state });
    const localEffect = localEffectFor(this.d.tables);
    // a game continued from an online one (P2-41) keeps its recording: handed over by the old screen (adoptRecorder),
    // else the stored one of the same room id is continued; a new game starts its own
    if (this.recorder === null) await this.startRecording(start.continueFrom !== undefined);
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
    const ctxFor = await contextFor(this.d.tables, this.cfg, this.d.kv, this.roomId, this.d.settings);
    const localEffect = localEffectFor(this.d.tables);
    await this.startRecording(true);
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
    await this.startRecording(true);
    this.guest = new GuestGame({ roomId: this.roomId, seat: rec.seat, token: rec.token, relayUrl: this.d.relayUrl, localEffect: localEffectFor(this.d.tables), onMessage: (m) => this.onMessage(rec.seat, m), onHostGone: () => this.render(), onConnection: (off) => { this.d.log(`guest connection ${off ? 'lost — reconnecting' : 'back'}`); this.render(); } });
    await this.guest.join(code);
    saveLobby(this.d.kv, { ...rec, code, updatedAt: Date.now() });
    this.mount();
  }

  /** vs AI: the AI seat's (P2, or P1 on a what-if branch: cfg.aiSeat); watch: seat 2's (the one the indicator shows). */
  private get ai(): WorkerAiSeat | null {
    const seats = aiSeats(this.cfg);
    return this.ais.get(seats[seats.length - 1] ?? 2) ?? null;
  }

  private async attachAi(): Promise<void> {
    if (aiSeats(this.cfg).length === 0 || this.local === null) return;
    // each AI seat thinks in a Web Worker (ai-worker.ts) on its own NetClient for its seat: what it
    // sends goes to the room as that seat, and every message the room sends the seat is forwarded
    // (onMessage). The page's client for the seat stays the board's mirror.
    const room = this.local.room;
    const aiSeed = this.cfg.aiSeed ?? this.cfg.seed + 1;
    for (const seat of aiSeats(this.cfg)) {
      const ai = new WorkerAiSeat({
        ...(newAiSeats(this.cfg).includes(seat) ? { makeWorker: () => new Worker(new URL('./new-ai-worker.ts', import.meta.url), { type: 'module', name: `new-ai-seat-${seat}` }), thinkAhead: this.cfg.aiKinds?.[seat as 1 | 2] === 'new_deep' } : {}),
        roomId: this.roomId,
        seat,
        token: `local-${seat}`,
        // vs AI's seat (P2, or P1 on a what-if branch) keeps vs AI's seed; watch mode's seat 1 gets its own
        aiSeed: this.cfg.mode !== 'watch' || seat === 2 ? aiSeed : aiSeed + 7919,
        inActionSeed: this.cfg.inActionSeed ?? this.cfg.seed,
        humanSeats: playerSeats(this.cfg),
        newAiSeats: newAiSeats(this.cfg),
        started: this.local.started,
        ...(this.cfg.plans?.[seat] !== undefined ? { plan: this.cfg.plans[seat] } : {}),
        // the room's lockstepContext has every seat's plan: the seat's replica must build the same context
        ...(this.cfg.plans !== undefined ? { plans: this.cfg.plans } : {}),
        // the room's rules settings (contextFor): the replica's lockstep context must match
        engineSettings: engineSettingsOf(this.d.settings, this.cfg.mode),
        toRoom: (msg) => room.receive(seat, wire(msg) as never),
        onStatus: () => this.renderAiStatus(),
        // AIPlayer._log_ai_thinking(_block): the decision's reasoning into the game log (ai-thoughts-view.ts)
        onThinking: (player, blocks) => (this.aiThoughts !== null ? this.aiThoughts.add(player, blocks) : this.pendingThoughts.push([player, blocks])),
        log: (l) => this.d.log(`[ai P${seat}] ${l}`),
        // the player's own plans (AiData.userPlans): the worker cannot read localStorage
        userPlans: userPlansFrom(browserPlanFiles(this.d.kv)),
      });
      ai.setDelay(this.aiDelay);
      if (this.aiSpeed === STEP_BY_STEP) ai.setStepByStep(true);
      if (this.cfg.mode === 'watch' && this.cfg.watchPaused === true) ai.pause();
      this.ais.set(seat, ai);
    }
  }

  /** Pause AI / Resume AI: every AI seat (vs AI: seat 2; watch: both). */
  aiPauseToggle(): void {
    const paused = [...this.ais.values()].some((a) => a.paused);
    for (const a of this.ais.values()) {
      if (paused) a.resume();
      else a.pause();
    }
    this.d.log(`ai: ${paused ? 'resume' : 'pause'}`);
  }

  /**
   * The Step / Continue ▶ button: step-by-step waiting -> AIPlayer.step_by_step_continue on the waiting seat(s);
   * paused -> one action by the AI seat the room waits on (the active player when it waits on nobody).
   */
  aiStep(): void {
    const waiting = [...this.ais.values()].filter((a) => a.stepWaiting);
    if (waiting.length > 0) {
      for (const a of waiting) a.continueStep();
      this.d.log(`ai: continue (step-by-step) P${waiting.map((a) => a.o.seat).join(',')}`);
      return;
    }
    if (this.local === null) return;
    const w = this.local.waitingOn();
    const seat = w > 0 ? w : Math.trunc(Number((this.local.room.state.meta as Dict | undefined)?.active_player ?? 1)) || 1;
    const ai = this.ais.get(seat) ?? [...this.ais.values()].find((a) => a.paused);
    this.d.log(`ai: step P${ai?.o.seat ?? seat}`);
    ai?.step();
  }

  /** AIPlayer.set_ai_speed_preset: every AI seat's delay and step-by-step; the dropdown follows (hotkeys, menu). */
  setAiSpeed(preset: number): void {
    this.aiSpeed = clampPreset(preset);
    this.aiDelay = aiSpeedDelayMs(this.aiSpeed);
    this.cfg.aiSpeed = this.aiSpeed;
    for (const a of this.ais.values()) {
      a.setDelay(this.aiDelay);
      a.setStepByStep(this.aiSpeed === STEP_BY_STEP);
    }
    const sel = this.d.root.querySelector('#ai-speed') as HTMLSelectElement | null;
    if (sel !== null) sel.value = String(this.aiSpeed);
    this.d.log(`AIPlayer: T7-36 AI speed set to ${AI_SPEED_NAMES[this.aiSpeed]} (delay: ${this.aiDelay}ms)`);
    this.renderAiStatus();
  }

  /** A custom delay for every AI seat (startWatch / __game.watch.speed(ms)); the preset stays as it is. */
  setAiDelayMs(ms: number): void {
    this.aiDelay = Math.max(0, Math.trunc(ms));
    for (const a of this.ais.values()) a.setDelay(this.aiDelay);
    this.d.log(`ai: delay ${this.aiDelay} ms`);
  }

  get aiSpeedPreset(): AiSpeedPreset {
    return this.aiSpeed;
  }

  /** Main._input T7-36: Space continues step-by-step; , . / adjust / cycle the AI speed (not while typing in a field). */
  private aiHotkey(e: KeyboardEvent): void {
    if (this.ais.size === 0 || e.repeat) return;
    const t = e.target as HTMLElement | null;
    if (t !== null && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName ?? '')) return;
    const acts = hotkeyActions(e);
    if (acts.includes('ai_step_continue') && [...this.ais.values()].some((a) => a.stepWaiting)) {
      this.aiStep();
      e.preventDefault();
      return;
    }
    for (const a of ['ai_speed_decrease', 'ai_speed_increase', 'ai_speed_cycle']) {
      if (!acts.includes(a)) continue;
      const next = nextAiSpeed(this.aiSpeed, a);
      if (next !== null) this.setAiSpeed(next);
      e.preventDefault();
      return;
    }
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
    // every seat's stream: the recorder keeps each result once (hot-seat feeds both seats)
    this.recorder?.onMessage(m, Date.now());
    this.ais.get(seat)?.onMessage(m);
    if (this.mounted === null) {
      this.pendingMessages.push([seat, m]);
      return;
    }
    this.sessions[seat]?.received(m as never);
    if (m.t === 'presence') this.disc = onPresence(this.disc, this.seat, m.player, m.connected, Date.now());
    if (m.t === 'rejected') this.d.log(`P${seat}: ${m.actionType} rejected: ${m.reason}`);
    // an action the host never got or never confirmed (NetClient lostActions 'report': the relay or the host was away):
    // tell the player, who redoes it / checks the board after rejoining
    if (m.t === 'rejected' && LOST_ACTION_REASONS.includes(m.reason) && seat === this.seat) pageNotice(m.reason, 'error');
    if (m.t === 'result' && this.local) this.d.hooks?.onResult?.(seat, m);
    // the hand-over runs once this delivery is over (a microtask): the room is still inside its step here, so a seat
    // shown now would dispatch its board's automatic actions into the room's inbox, and a refusal of one would come
    // back outside the board's guard and be re-sent for ever (G3: P1's screen after P2's saves spun the page)
    if (m.t === 'result' && (this.cfg.mode === 'hotseat' || this.cfg.mode === 'watch') && this.local) queueMicrotask(() => this.rehandoffAndShow());
    if (m.t === 'result' && this.record && seat === this.seat) {
      this.record = { ...this.record, lastSeq: m.seq, updatedAt: Date.now() };
    }
    if (seat === this.seat || (this.cfg.mode !== 'hotseat' && this.cfg.mode !== 'watch')) {
      this.mounted.refresh();
      this.render();
    }
    // the Plan Editor: the absent opponent's step and the painter, once this delivery is over
    if (this.editor !== null) queueMicrotask(() => this.editor?.update());
    // the AI's turns (summary cards in the log, the R-key replay panel), from every seat's copy of the results
    // (the shown seat's copy: its log already holds the result the card follows)
    if (seat === this.seat) this.aiTurns?.onMessage(m, this.client(seat)?.state as Dict | undefined);
  }

  // ── drawing ──────────────────────────────────────────────────────────

  private mount(): void {
    const root = this.d.root;
    root.innerHTML = `<div id="game" data-mode="${this.cfg.mode}">
      <header id="topbar">
        <button id="btn-topbar-more" title="Game menu" aria-label="Game menu" aria-expanded="false">☰</button>
        <button id="btn-menu" title="Main menu">☰<span class="tb-label"> Main menu</span></button>
        <button id="btn-game-settings" title="Settings">⚙<span class="tb-label"> Settings</span></button>
        <button id="btn-hotkey-help" title="Keyboard shortcuts (Shift+/ or ?)">?<span class="tb-label"> Shortcuts</span></button>
        <span id="game-label">${esc(this.cfg.label)}</span>
        <span id="turn-info"></span>
        <span id="timer" hidden></span>
        <span id="presence"></span>
        ${aiSeats(this.cfg).length > 0 ? `<span id="ai-controls"><span id="ai-status" data-status="waiting"></span><select id="ai-speed" title="${esc(AI_SPEED_TOOLTIP)}">${AI_SPEED_NAMES.map((_, i) => `<option value="${i}"${i === this.aiSpeed ? ' selected' : ''}>${esc(aiSpeedLabel(i))}</option>`).join('')}</select><button id="btn-ai-pause" title="Pause / resume the AI${aiSeats(this.cfg).length > 1 ? 's' : ''}">Pause AI</button><button id="btn-ai-step" title="Paused: the AI takes one action. Step-by-step: let the AI take its next action (Space)" disabled>Step</button></span>` : ''}
        <button id="btn-save-load" title="Save / Load game ([ quick save, ] quick load)">Save/Load</button>
        ${this.cfg.mode === 'watch' ? '' : '<button id="btn-surrender">Surrender</button>'}
      </header>
      <div id="board-host"></div>
      <div id="net-strip"></div>
      <div id="overlay"></div>
    </div>`;
    for (const p of [1, 2]) {
      const c = this.client(p);
      if (c !== null && (this.local !== null || p === this.seat)) this.sessions[p] = new NetBoardSession(c as never, this.d.tables as never, p, { networked: this.local === null, spectator: this.cfg.mode === 'watch', isAi: (q) => aiSeats(this.cfg).includes(q) });
    }
    this.mounted = mountBoard(root.querySelector('#board-host') as HTMLElement, this.sessions[this.seat], this.seat, () => this.caption(), { origin: this.cfg.origin, isAiSeat: (p) => aiSeats(this.cfg).includes(p), ...(this.cfg.autoAssignSingleTarget === false ? { autoAssignSingleTarget: false } : {}), bindings: this.d.settings.bindings });
    // the board's AI-turn visuals (AIUnitHighlight rings, the AI's targeting line, token slides: Z3 parity #10) follow
    // the AI seats' actions (BoardUI.aiSeats; a structural write: a board without the field ignores it)
    this.mounted.ui.aiSeats = aiSeats(this.cfg); // board parity #10: the AI turn's highlight (Main T7-52); the what-if handoff's AI seat (cfg.aiSeat)
    // Settings (Godot SettingsService, read by each system): board texture, scatter, cover labels (Z4 parity #12), the
    // drag / placement clamps, the LoS overview's out-of-range check and Settings > Controls' key table (applied-settings.ts)
    applySettingsToBoard(this.mounted.ui as unknown as SettingsBoard, this.d.settings, gameBindings(this.mounted.ui.session.ctx, this.d.settings.bindings));
    this.applyUiScale();
    for (const [p, m] of this.pendingMessages.splice(0)) this.sessions[p]?.received(m as never);
    if ((this.cfg.mode === 'hotseat' || this.cfg.mode === 'watch') && this.local) this.rehandoff();
    // the hot-seat cover is up: the board's keys (I, Shift+L, K, J, the tool toggles, ...) must not act behind it — the
    // next player has not taken the device yet (Z4 parity #12). A capture listener on the window runs before the
    // board's document listeners; keys inside the cover itself (its button) still work.
    window.addEventListener('keydown', this.coverKeys, true);
    window.addEventListener('keyup', this.coverKeys, true);
    // Main._run_pause_menu_cascade: Escape with nothing else open toggles the in-game Settings menu (see escSeen / escKey)
    window.addEventListener('keydown', this.escSeen, true);
    window.addEventListener('keydown', this.escKey);
    // a phone's one-row top bar: ☰ opens the rest of it (style.css); any button in it, or a tap elsewhere, closes it
    const topbar = root.querySelector('#topbar') as HTMLElement;
    const openMenu = (open: boolean): void => {
      topbar.classList.toggle('open', open);
      topbar.querySelector('#btn-topbar-more')!.setAttribute('aria-expanded', String(open));
    };
    root.querySelector('#game')!.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('#topbar button, #topbar select');
      if (b?.id === 'btn-topbar-more') openMenu(!topbar.classList.contains('open'));
      else if (b?.id !== 'ai-speed') openMenu(false);
    });
    root.querySelector('#btn-menu')!.addEventListener('click', () => this.leave());
    root.querySelector('#btn-game-settings')!.addEventListener('click', () => this.openSettings());
    // HotkeyHelpOverlay (ui-kit mountHotkeyHelp): Shift+/ (the hotkey_help binding, as rebound in Settings) or "?"
    // toggles the card, Esc closes it; the ? button is the phone's way in (no keyboard).
    this.hotkeyHelp?.destroy();
    this.hotkeyHelp = mountHotkeyHelp(root.querySelector('#game') as HTMLElement, this.mounted.bindings);
    root.querySelector('#btn-hotkey-help')!.addEventListener('click', () => this.hotkeyHelp?.toggle());
    root.querySelector('#btn-surrender')?.addEventListener('click', () => {
      this.confirmSurrender = true;
      this.render();
    });
    root.querySelector('#btn-ai-pause')?.addEventListener('click', () => this.aiPauseToggle());
    root.querySelector('#btn-ai-step')?.addEventListener('click', () => this.aiStep());
    // _on_ai_speed_dropdown_selected
    root.querySelector('#ai-speed')?.addEventListener('change', (e) => {
      this.setAiSpeed(Number((e.target as HTMLSelectElement).value));
      (e.target as HTMLSelectElement).blur(); // the , . / Space hotkeys are not a form field's keys
    });
    window.removeEventListener('keydown', this.onKey);
    window.addEventListener('keydown', this.onKey);
    root.querySelector('#overlay')!.addEventListener('click', (e) => this.onOverlayClick(e));
    // the guest's own connection lost: the top bar's Reconnect tries the relay again at once (GuestGame.reconnect)
    root.querySelector('#presence')!.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('#btn-guest-reconnect')) void this.guest?.reconnect();
    });
    // Save & Load (Godot's SaveLoadDialog + Main's quick save / load hotkeys): a load is a new game. Online, only the
    // host loads (WebLobby SAVE-15 "Resume Saved Game" is host-only; the guest gets the loaded state): the save starts a
    // new hosted room with a fresh invite for the guest (web: the relay room of the old game cannot swap its state)
    this.saveLoad = mountSaveLoad({
      root: root.querySelector('#game') as HTMLElement,
      current: () => this.gameState(),
      config: this.cfg,
      canLoad: () => this.cfg.mode !== 'join' && this.d.loadGame !== undefined,
      startLoaded: (st, cfg) => {
        if (this.cfg.mode !== 'host') return this.d.loadGame!(st, cfg);
        this.d.log(`save-load: the host loads a save into the online game (room ${this.roomId} is replaced by a new hosted room; the guest needs the new invite)`);
        return this.d.loadGame!(st, { ...cfg, mode: 'host' });
      },
      mainMenu: () => this.leave(),
      bindings: () => (this.mounted ? gameBindings(this.mounted.ui.session.ctx, this.d.settings.bindings) : (this.d.settings.bindings ?? HOTKEY_BINDINGS)),
      cloud: this.d.cloudSaves,
      log: (l) => this.d.log(l),
    });
    root.querySelector('#btn-save-load')!.addEventListener('click', () => void this.saveLoad?.dialog.show());
    this.ticker = window.setInterval(() => this.tick(), 500);
    this.stopHabits?.();
    const awake = keepAwake(() => this.ended() === null, (l) => this.d.log(l));
    const stopReturn = onReturn((ms) => void this.backAgain(ms));
    // (Safari zooms the page by a pinch whatever touch-action says; the board zooms by its own pointer events)
    const noPinch = (e: Event): void => e.preventDefault();
    document.addEventListener('gesturestart', noPinch);
    this.awake = awake;
    this.stopHabits = () => {
      awake.stop();
      stopReturn();
      document.removeEventListener('gesturestart', noPinch);
      this.stopHabits = null;
    };
    this.mounted.refresh();
    this.render();
    document.body.dataset.screen = 'game';
    this.mountEditor();
    this.mountAiTurns();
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
    return rollOffStepForAi(phase, offered, aiSeats(this.cfg).filter((p) => !newAiSeats(this.cfg).includes(p))); // the new AI rolls for itself
  }

  private awake: { sync(): Promise<void> } | null = null;
  private stopHabits: (() => void) | null = null;
  private returning = false;

  /**
   * The page is shown again (a phone unlocked, back from another app) or the network returned: an online game picks its
   * connection up at once. The guest asks over its link and rejoins when that is dead. The host's relay code died with
   * its socket: it opens a new one, and the invite panel shows it.
   */
  private async backAgain(awayMs: number): Promise<void> {
    void this.awake?.sync();
    if (this.returning || this.ended() !== null || (this.guest === null && this.hosted === null)) return;
    const down = this.guest !== null ? !this.guest.link.connected : !this.hosted!.relay.connected;
    // (a glance at another app: nothing to do while the link is up)
    if (!down && awayMs > 0 && awayMs < 5000) return;
    this.d.log(`back after ${Number.isFinite(awayMs) ? `${Math.round(awayMs / 1000)} s` : 'the page cache'}: the relay link is ${down ? 'down' : 'open, checking it'}`);
    this.returning = true; // (shown again and the network back, at once: one check)
    try {
      if (this.guest !== null) this.d.log(`relay link: ${await this.guest.wake()}`);
      else if (down) await this.openRelay();
    } finally {
      this.returning = false;
    }
    this.render();
  }

  private caption(): string {
    const st = this.client()?.state;
    return st ? `${this.cfg.label} · round ${st.meta?.battle_round ?? '?'}` : this.cfg.label;
  }

  private tick(): void {
    // a whole replay is written each time: at most every 5 s while playing (close() writes the rest)
    if (Date.now() - this.replaySavedAt >= 5000) {
      this.replaySavedAt = Date.now();
      void this.saveReplay();
    }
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

  /**
   * SettingsService._apply_ui_scale (content_scale_factor = ui_scale): the HUD around the board — the top bar, the
   * panels, the prompt and the dialogs — zoomed by ui_scale; the board keeps its own zoom (web-deviations #12).
   */
  private applyUiScale(): void {
    const game = this.d.root.querySelector('#game') as HTMLElement | null;
    if (game === null) return;
    const k = uiScaleOf(this.d.settings);
    if (k === 1) {
      delete game.dataset.uiScale;
      game.style.removeProperty('--w40k-ui-scale');
    } else {
      game.dataset.uiScale = String(k);
      game.style.setProperty('--w40k-ui-scale', String(k));
    }
    this.d.log(`SettingsService: UI scale ${k.toFixed(2)}`);
  }

  /**
   * SaveLoadManager._on_phase_changed_named_autosave: on entering a phase-bar phase, the phase-start autosave
   * ("R<round> - <army 1> vs <army 2> - <Phase>") when autosave_on_phase_start is on; online, only on the client whose
   * turn it is. The phase the game starts or resumes in is not saved (Godot saves on phase_changed).
   */
  private maybeAutosave(st: Dict | null | undefined): void {
    const meta = (st?.meta ?? null) as Dict | null;
    if (st === null || st === undefined || meta === null) return;
    const at = `${String(meta.battle_round)}:${String(meta.active_player)}:${String(meta.phase)}`;
    if (this.autosaveAt === null || at === this.autosaveAt) {
      this.autosaveAt = at;
      return;
    }
    this.autosaveAt = at;
    if (!autosaveOn(this.d.settings) || this.ended() !== null || this.saveLoad === null) return;
    if (!autosaveHere(this.cfg.mode, this.seat, Math.trunc(Number(meta.active_player)))) {
      this.d.log(`SaveLoadManager: phase-start autosave skipped — not the local player's turn`);
      return;
    }
    void this.saveLoad.dialog.phaseAutosave(st as never).then(
      (name) => (name !== null ? this.d.log(`SaveLoadManager: phase-start autosave → '${name}'`) : undefined),
      (err) => this.d.log(`SaveLoadManager: phase-start autosave failed: ${String(err)}`),
    );
  }

  private render(): void {
    const root = this.d.root;
    const c = this.client();
    if (!c || !root.querySelector('#game')) return;
    const st = c.state;
    this.maybeAutosave(this.gameState());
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
    if (ended !== null) {
      this.confirmSurrender = false;
      void this.awake?.sync(); // (the screen may go dark now)
    }
    const other = this.seat === 1 ? 2 : 1;
    const online = this.hosted !== null || this.guest !== null;
    const pres = root.querySelector('#presence') as HTMLElement;
    // the guest's own connection (Godot WebSocketRelay.disconnected -> "Disconnected from server"): it reconnects itself;
    // the Reconnect button tries at once
    const self = online && this.guest?.offline === true && this.guest.link.hostGone !== true;
    pres.dataset.offline = self ? 'true' : 'false';
    if (self) pres.innerHTML = 'Disconnected from server — reconnecting… <button data-act="guest-reconnect" id="btn-guest-reconnect">Reconnect</button>';
    else pres.textContent = online ? (this.guest?.link.hostGone ? 'host left — waiting for a new code' : c.presence.get(other) === true ? `P${other} online` : `P${other} offline`) : this.cfg.mode === 'vs_ai' ? 'vs AI' : this.cfg.mode === 'watch' ? 'AI vs AI' : 'hot-seat';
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
        ${this.hosted ? `<p id="disconnect-invite">If they cannot get back in, send them this invite:<br>${this.inviteLine()}</p>` : ''}
        <button data-act="dc-save">Save game state</button>
        <button data-act="dc-ai" title="The AI takes Player ${this.disc.player}'s side; the game goes on on this device">Continue in single-player</button>
        ${this.hosted ? '<button data-act="dc-claim" class="gold">Claim victory (opponent forfeit)</button>' : ''} <button data-act="dc-wait">Keep waiting</button></div>`;
    } else if (this.aiRollOff() !== null) {
      const r = this.aiRollOff() as RollOffStep;
      // (tied: the same question again, so say why)
      const last = (this.mounted?.ui.session.lastResults?.[0]?.result ?? {}) as Dict;
      const tied = last.tied === true ? `<p class="warn" id="rolloff-tied">${esc(rollOffNotice(last))}</p>` : '';
      html = `<div class="dialog" id="rolloff-ai" data-seat="${r.seat}" data-type="${esc(r.action.type)}"><h2>${esc(r.title)}</h2>${tied}<p>${esc(r.text)}</p><button data-act="rolloff-ai" class="gold">${esc(r.button)}</button></div>`;
    } else if (this.handoff.pending !== 0) {
      // HandoffManager._show_screen: the seat line — "Player N — <faction>", or "<name> (Player N) — <faction>" with a
      // play-and-pass seat name (GameState.get_player_display_name: game_config player<N>_name)
      const p = this.handoff.pending;
      const st = this.client(this.seat)?.state as Dict | undefined;
      const who = seatDisplayName(st as never, p);
      const faction = String(((st?.factions as Dict | undefined)?.[String(p)] as Dict | undefined)?.name ?? '');
      const seatLine = `${who === `Player ${p}` ? `Player ${p}` : `${who} (Player ${p})`}${faction !== '' ? ` — ${faction}` : ''}`;
      html = `<div class="dialog cover" id="handoff"><h2>Pass the device</h2><p class="handoff-seat seat${p}">${esc(seatLine)}</p><p>${esc(who)}'s move.</p><button data-act="handoff" class="seat${p}">I'm Player ${p}</button></div>`;
    } else if (this.opponentDeciding() !== null) {
      // MA-42: the other seat answers a reactive decision; this board waits (Godot's input-blocking overlay)
      const w = this.opponentDeciding() as OpponentDecidingView;
      html = `<div class="blocker" id="opponent-deciding" data-kind="${esc(w.kind)}" data-player="${w.player}"><div class="banner"><b>${esc(w.title)}</b><br><span>${esc(w.detail)}</span></div></div>`;
    } else if (this.hosted && (c.presence.get(2) !== true)) {
      html = `<div class="panel" id="lobby-panel"><b>Waiting for your opponent</b><br>${this.inviteLine()}</div>`;
    } else if (this.guest?.link.hostGone) {
      html = '<div class="panel" id="host-gone">The host left the relay. Ask them for the new code, then <button data-act="menu">Join again</button>. Or <button data-act="dc-ai" title="The AI takes the host\'s side; the game goes on on this device">Continue in single-player</button></div>';
    }
    ov.innerHTML = html;
    ov.dataset.open = html ? '1' : '';
  }

  /**
   * The host's code and invite link (or Retry). The "Connection lost" window shows it too: after the host's own link
   * dropped the game has a new code, which the other player cannot know, and the window covers the lobby panel.
   */
  private inviteLine(): string {
    if (this.code === '') return '<span class="warn">The relay could not be reached.</span> <button data-act="reopen">Retry</button>';
    const link = `${location.origin}${location.pathname}${this.inviteHash}`;
    return `Code <code id="lobby-code">${esc(formatCode(this.code))}</code> · invite link <input id="invite-link" readonly value="${esc(link)}"> <button data-act="copy-invite">Copy</button>`;
  }

  /** Online: the other seat's reactive decision this board waits on (core/hud.ts opponentDeciding), else null. */
  private opponentDeciding(): OpponentDecidingView | null {
    if (this.cfg.mode !== 'host' && this.cfg.mode !== 'join') return null;
    const c = this.client();
    if (c === null || this.ended() !== null) return null;
    // (the other seat's presence: an offline opponent decides nothing — the lobby / host-gone panel shows instead). A
    // guest whose host left the relay keeps presence(1) === true (the room lived on the host, so no presence-false ever
    // arrives): the relay's hostGone counts as the host being offline, or the blocker would hide the host-gone panel
    const opponentOnline = c.presence.get(this.seat === 1 ? 2 : 1) === true && this.guest?.link.hostGone !== true;
    return opponentDeciding(this.seat, c.waitingOn, c.waiting.values(), opponentOnline);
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
    if (!this.local || this.editor !== null) return; // the Plan Editor: Player 1 only, Player 2 is absent
    const before = this.handoff.showing;
    // watch mode: the board follows the seat the game waits on, never covered
    // a reactive decision (the other player's window, saves, ...) and the way back from it: no cover (Godot HandoffManager)
    const meta = (this.local.room.state.meta ?? {}) as Dict;
    const active = Math.trunc(Number(meta.active_player ?? 0));
    const reactive = reactiveSeatChange(Number(meta.phase), active, this.handoffActive);
    this.handoffActive = active;
    this.handoff = handoffAfter(this.handoff, this.local.waitingOn(), (p) => p === 1 || p === 2, this.cfg.mode === 'watch' ? false : this.d.settings.hotseatHandoff, reactive);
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

  /** The topbar's AI indicator: thinking (with the seconds so far), waiting, paused, step-by-step's wait; the controls follow. */
  private renderAiStatus(): void {
    const el = this.d.root.querySelector('#ai-status') as HTMLElement | null;
    if (el === null || this.ais.size === 0) return;
    const all = [...this.ais.values()];
    const over = all.some((a) => a.status.status === 'game_over');
    const paused = all.some((a) => a.paused);
    const stepWait = all.find((a) => a.stepWaiting);
    const thinking = all.find((a) => a.status.status === 'thinking');
    const multi = all.length > 1;
    const tag = (a: WorkerAiSeat, text: string): string => (multi ? text.replace(/^AI/, `AI P${a.o.seat}`) : text);
    if (over) {
      el.dataset.status = 'game_over';
      el.textContent = multi ? 'Game over' : aiStatusText(all[0].status, 0);
    } else if (paused) {
      el.dataset.status = 'paused';
      el.textContent = 'AI paused';
    } else if (stepWait) {
      // Main._on_step_by_step_waiting: "AI paused — step-by-step"
      el.dataset.status = 'step_waiting';
      el.textContent = tag(stepWait, 'AI paused — step-by-step');
    } else if (thinking) {
      el.dataset.status = 'thinking';
      el.textContent = tag(thinking, aiStatusText(thinking.status, thinking.thinkingSince === null ? 0 : Date.now() - thinking.thinkingSince));
    } else {
      el.dataset.status = 'waiting';
      el.textContent = multi ? 'AIs waiting' : aiStatusText(all[0].status, 0);
    }
    const btn = this.d.root.querySelector('#btn-ai-pause') as HTMLButtonElement | null;
    if (btn !== null) {
      btn.textContent = paused ? 'Resume AI' : 'Pause AI';
      btn.disabled = over;
    }
    const step = this.d.root.querySelector('#btn-ai-step') as HTMLButtonElement | null;
    if (step !== null) {
      // AIStepContinueButton: "Continue ▶ (Space)" while step-by-step waits; Step while paused
      step.textContent = stepWait && !paused ? 'Continue ▶ (Space)' : 'Step';
      step.disabled = over || (!paused && !stepWait);
      step.dataset.mode = stepWait && !paused ? 'continue' : 'step';
    }
  }

  /** The game's state now: the room's (local / host), else this seat's mirror (guest); null before it starts. */
  gameState(): Dict | null {
    return ((this.local?.room.state ?? this.hosted?.room.state ?? this.client()?.state ?? null) as Dict | null) ?? null;
  }

  /** A guest whose host left the relay: the game waits for the host's new code (the #host-gone panel). */
  awaitingNewCode(): boolean {
    return this.guest?.link.hostGone === true;
  }

  /** The AI's turns (Godot T7-19 summary cards + T7-56 replay panel; ai-turns-view.ts), in games with an AI seat. */
  aiTurns: AiTurnsView | null = null;
  /** The AI's thinking lines / linked cards in the game log (AIThoughtLinkVisual on hover / click). */
  aiThoughts: AiThoughtsView | null = null;
  /** Thinking that arrived before the log was mounted. */
  private pendingThoughts: Array<[number, ThinkingLogBlock[]]> = [];
  /** The board's host layers by owner (the plan editor's badges, the AI thought links), merged into BoardUI.setLayers. */
  private layerGroups = new Map<string, readonly BoardLayer[]>();
  private setLayerGroup(id: string, layers: readonly BoardLayer[]): void {
    if (layers.length === 0) this.layerGroups.delete(id);
    else this.layerGroups.set(id, layers);
    this.mounted?.ui.setLayers([...this.layerGroups.values()].flat());
  }

  private mountAiTurns(): void {
    const game = this.d.root.querySelector('#game') as HTMLElement | null;
    const st = (this.local?.room.state ?? this.client()?.state) as Dict | undefined;
    const gc = ((st?.meta as Dict | undefined)?.game_config ?? {}) as Dict;
    if (game === null || this.mounted === null || this.aiTurns !== null || ![1, 2].some((p) => isAiPlayer(gc, p))) return;
    const mounted = this.mounted;
    const view = new AiTurnsView({
      root: game,
      state: () => ((this.local?.room.state ?? this.client()?.state) ?? {}) as Dict,
      planOf: (p) => (gc[`player${p}_type`] === 'AI' ? this.ais.get(p)?.status.plan ?? '' : ''),
      log: (l) => this.d.log(l),
      refreshLog: () => mounted.refresh(),
      historyLength: () => this.sessions[this.seat]?.history.length ?? 0,
    });
    this.aiTurns = view;
    const thoughts = new AiThoughtsView({
      root: game,
      state: () => ((this.local?.room.state ?? this.client()?.state) ?? {}) as Dict,
      historyLength: () => this.sessions[this.seat]?.history.length ?? 0,
      setLayer: (layer) => this.setLayerGroup('ai-thoughts', layer === null ? [] : [layer]),
      refreshLog: () => mounted.refresh(),
      log: (l) => this.d.log(l),
    });
    this.aiThoughts = thoughts;
    for (const [p, b] of this.pendingThoughts.splice(0)) thoughts.add(p, b);
    mounted.setExtraLog(() => [...view.cards, ...thoughts.entries]);
    // Web: a button for the panel, next to the AI's status (R is the RulerTool's in Godot's input order, and a phone has no keys)
    const btn = document.createElement('button');
    btn.id = 'btn-ai-turns';
    btn.title = 'AI Turn Replay';
    btn.textContent = 'AI turns';
    btn.addEventListener('click', () => view.toggle());
    game.querySelector('#topbar')?.insertBefore(btn, game.querySelector('#btn-surrender'));
  }

  /** The Plan Editor session (Main.gd PM-4..6; game_config.plan_editor): banner, Save as Plan, INTENTS (plans/editor.ts). */
  editor: PlanEditorView | null = null;

  private mountEditor(): void {
    const local = this.local;
    const game = this.d.root.querySelector('#game') as HTMLElement | null;
    if (this.editor !== null) return; // mounted once per screen (a re-mount would stack a second banner)
    if (local === null || game === null || this.mounted === null || !isPlanEditor(local.room.state as Dict)) return;
    this.editor = new PlanEditorView({
      root: game,
      roomId: this.roomId,
      state: () => local.room.state as Dict,
      offered: () => availableActionsFor(local.room.ctx as never, local.room.state as never).actions as unknown as Dict[],
      seq: () => local.room.currentSeq,
      submit: (seat, action) => local.client(seat).submit(action),
      setLayers: (layers) => this.setLayerGroup('plan-editor', layers),
      aiData: () => loadAiData(),
      files: browserPlanFiles(this.d.kv),
      kv: this.d.kv,
      log: (l) => this.d.log(l),
      exit: () => this.leave(),
    });
  }

  /** Stops the game's timers, AI and links and saves its Resume record, without leaving the app's screen. */
  // ── replay (Godot ReplayManager recording) ──────────────────────────

  /** P2-41: take over the recording of the online game this screen continues (before startNew). */
  adoptRecorder(r: ReplayRecorder | null | undefined): void {
    if (r === null || r === undefined) return;
    this.recorder = r;
    this.replayFresh = false;
    this.d.log(`replay ${this.roomId}: continuing the online game's recording at seq ${r.lastSeq}`);
  }

  /** Record this game: a stored recording of the same room is continued (resume / rejoin), else a new one. */
  private async startRecording(continueStored: boolean): Promise<void> {
    const store = this.d.replays;
    if (store === undefined) return;
    const localEffect = localEffectFor(this.d.tables);
    try {
      const stored = continueStored ? await store.load(this.roomId) : null;
      this.recorder = stored ? ReplayRecorder.resume(stored, localEffect) : ReplayRecorder.start(this.roomId, this.cfg.label, this.cfg.mode, Date.now(), localEffect);
      this.replayFresh = stored === null;
      this.d.log(`replay ${this.roomId}: ${stored ? `continuing at seq ${this.recorder.lastSeq}` : 'recording'}`);
    } catch (e) {
      this.d.log(`WARN replay ${this.roomId}: not recorded (${String(e)})`);
      this.recorder = null;
    }
  }

  /** Store the recording when it changed (the first save drops the oldest past MAX_REPLAYS). */
  saveReplay(): Promise<void> {
    const store = this.d.replays;
    if (this.recorder === null || store === undefined) return Promise.resolve();
    if (this.replaySaving !== null) return this.replaySaving;
    if (!this.recorder.takeDirty()) return Promise.resolve();
    const r = this.recorder.replay;
    const fresh = this.replayFresh;
    this.replayFresh = false;
    this.replaySaving = (fresh ? saveCapped(store, r).then((dropped) => {
      if (dropped.length) this.d.log(`replay: dropped the oldest ${dropped.join(', ')} (keeps the newest 5)`);
    }) : store.save(r))
      .catch((e) => this.d.log(`WARN replay ${this.roomId}: not saved (${String(e)})`))
      .finally(() => {
        this.replaySaving = null;
      });
    return this.replaySaving;
  }

  close(): void {
    window.clearInterval(this.ticker);
    this.stopHabits?.();
    window.removeEventListener('keydown', this.onKey);
    this.aiThoughts?.dispose();
    void this.saveReplay();
    this.hotkeyHelp?.destroy();
    this.hotkeyHelp = null;
    this.saveLoad?.destroy();
    this.saveLoad = null;
    for (const a of this.ais.values()) a.stop();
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
    if (!st || this.cfg.mode === 'hotseat' || this.cfg.mode === 'vs_ai' || this.cfg.mode === 'watch') return;
    const gone = this.disc.player; // (0 on a guest's host-left panel: continueAloneSeat takes the seat that is not mine)
    const aiSeat = continueAloneSeat(this.seat, gone);
    // a host hands over its Room as it is (result number, open decisions, dice stream: Godot's game goes on, only
    // OFFLINE); a guest has its replica of the state and its own open decisions (its dice go on from a new seed)
    const room = this.hosted?.room ?? null;
    const state = JSON.parse(JSON.stringify(room !== null ? room.state : st)) as Dict;
    const mine = [...(this.client()?.decisions.values() ?? [])].filter((x) => x.player === this.seat);
    // the recording goes on in the new screen (same room id, the next result follows): handed over, not saved here again
    const from: ContinueFrom = { roomId: this.roomId, seq: room !== null ? room.currentSeq : (this.client()?.seq ?? 0), roomState: room !== null ? room.roomState() : mine.length > 0 ? { decisions: mine } : {}, recorder: this.recorder };
    this.recorder = null;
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
        // the board's settings apply at once (Godot's systems listen to SettingsService's *_changed signals); the rules
        // settings (auto-allocate, vehicle collision) are the room's from the game's start / resume (contextFor)
        if (this.mounted) {
          applySettingsToBoard(this.mounted.ui as unknown as SettingsBoard, s, gameBindings(this.mounted.ui.session.ctx, s.bindings));
          // the HUD's keys: the rebound table through ui-kit gameBindings (the game's profile: Y5-UI-V's V / Shift+V)
          this.mounted.hud.setBindings(gameBindings(this.mounted.ui.session.ctx, s.bindings));
        }
        this.applyUiScale();
        this.hotkeyHelp?.destroy();
        this.hotkeyHelp = mountHotkeyHelp(this.d.root.querySelector('#game') as HTMLElement, s.bindings ?? undefined);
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
