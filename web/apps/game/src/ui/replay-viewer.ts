// The replay viewer (Godot ReplayUI, scripts/ReplayUI.gd, over ReplayManager playback): the game's own
// board and HUD (mount.ts) on a read-only session that shows the replay's state at the current step,
// with Godot's replay bar: |< (jump to start), < (step back), > / || (play / pause), > (step forward),
// >| (jump to end), the speed button (1x -> 2x -> 4x -> 0.5x), the timeline and "n / total", Exit;
// and the event panel (phase, round, the step's description coloured by player: Godot's #6688cc /
// #cc6644, phase changes #ccb844, the initial state #888888). Keys (KeybindingManager CATEGORY_REPLAY):
// Space play / pause, Left / Right step, S speed, Home / End jump, Escape exits.
import { createEngineContext } from '@w40k/engine/engine-context';
import type { EngineContext } from '@w40k/engine/engine';
import { SeedSource } from '@w40k/engine/rng';
import { computeStateHash } from '@w40k/engine/state';
import type { BoardSession, DispatchOutcome, EngineTables, HistoryEntry, Verdict } from '@w40k/board/session';
import { formatSpeed, PHASE_NAMES, Playback } from '../core/replay.ts';
import type { ReplaySource, ReplayStep } from '../core/replay.ts';
import { mountBoard } from './mount.ts';
import type { Mounted } from './mount.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Godot-shaped JSON state
type Dict = { [key: string]: any };

/** What a replay answers an action (the board's controls are read-only while watching). */
export const REPLAY_REFUSAL = 'Watching a replay: the board is read-only';
const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** Godot ReplayUI colours. */
const PLAYER_COLOR: { [p: number]: string } = { 1: '#6688cc', 2: '#cc6644' };

/** A read-only BoardSession over one state (the replay step's): queries work, every action is refused. */
export class ReplayBoardSession implements BoardSession {
  readonly canUndo = false;
  readonly history: readonly HistoryEntry[] = [];
  readonly lastEvents: readonly Dict[] = [];
  readonly seat: number;
  #state: Dict;
  #ctx: EngineContext | null = null;
  readonly #tables: EngineTables;

  constructor(state: Dict, tables: EngineTables, seat: number) {
    this.#state = state;
    this.#tables = tables;
    this.seat = seat;
  }

  get state(): Dict {
    return this.#state;
  }

  get ctx(): EngineContext {
    this.#ctx ??= createEngineContext(this.#tables, { initialState: this.#state }, { seats: { isAi: () => false, networked: true }, seeds: new SeedSource() });
    return this.#ctx;
  }

  get hash(): number {
    return computeStateHash(this.#state as never);
  }

  get phase(): number {
    return Number(this.#state.meta?.phase ?? -1);
  }

  validate(): Verdict {
    return { valid: false, reason: REPLAY_REFUSAL, failedAt: 0 };
  }

  trial(): Verdict {
    return { valid: false, reason: REPLAY_REFUSAL, failedAt: 0 };
  }

  dispatch(): DispatchOutcome {
    return { success: false, error: REPLAY_REFUSAL } as DispatchOutcome;
  }

  dispatchAll(): Verdict {
    return { valid: false, reason: REPLAY_REFUSAL, failedAt: 0 };
  }

  undo(): void {}

  openDecisions(): [] {
    return [];
  }
}

export interface ViewerOptions {
  root: HTMLElement;
  source: ReplaySource;
  tables: EngineTables;
  onExit(): void;
  /** Step to open at (default 0). */
  start?: number;
  log?(line: string): void;
}

export class ReplayViewer {
  readonly playback: Playback;
  private readonly o: ViewerOptions;
  private mounted: Mounted | null = null;
  private session: ReplayBoardSession | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private last = 0;
  private scrubbing = false;
  private info: ReplayStep | null = null;
  private readonly onKey = (e: KeyboardEvent): void => this.key(e);

  constructor(o: ViewerOptions) {
    this.o = o;
    this.playback = new Playback(o.source.count, o.start ?? 0);
    this.build();
    document.addEventListener('keydown', this.onKey);
    this.show();
  }

  private build(): void {
    const total = this.o.source.count;
    this.o.root.innerHTML = `<div id="replay" class="replay">
      <header id="replay-top">
        <button id="rp-exit" title="Exit (Esc)">✕ Exit</button>
        <span id="rp-title">${esc(this.o.source.title)}</span>
        <span id="rp-round"></span>
        <span id="rp-phase"></span>
      </header>
      <div id="rp-event" role="status"></div>
      <div id="replay-board"></div>
      <footer id="replay-bar">
        <button id="rp-start" title="Jump to start (Home)">|◀</button>
        <button id="rp-back" title="Step back (Left)">◀</button>
        <button id="rp-play" class="primary" title="Play / Pause (Space)">▶</button>
        <button id="rp-fwd" title="Step forward (Right)">▶|</button>
        <button id="rp-end" title="Jump to end (End)">▶▶|</button>
        <button id="rp-speed" title="Cycle speed (S)">1x</button>
        <input id="rp-timeline" type="range" min="0" max="${total}" value="0" step="1" aria-label="Timeline">
        <span id="rp-pos">1 / ${total + 1}</span>
      </footer>
    </div>`;
    const $ = <T extends HTMLElement>(id: string): T => this.o.root.querySelector(`#${id}`) as T;
    $('rp-exit').addEventListener('click', () => this.exit());
    $('rp-start').addEventListener('click', () => this.go(0));
    $('rp-back').addEventListener('click', () => this.go(this.playback.step - 1));
    $('rp-play').addEventListener('click', () => this.toggle());
    $('rp-fwd').addEventListener('click', () => this.go(this.playback.step + 1));
    $('rp-end').addEventListener('click', () => this.go(this.o.source.count));
    $('rp-speed').addEventListener('click', () => this.speed());
    const tl = $<HTMLInputElement>('rp-timeline');
    // Godot ReplayUI: the position label follows the drag; the jump happens when the drag ends
    tl.addEventListener('input', () => {
      this.scrubbing = true;
      $('rp-pos').textContent = `${Number(tl.value) + 1} / ${this.o.source.count + 1}`;
    });
    tl.addEventListener('change', () => {
      this.scrubbing = false;
      this.go(Number(tl.value));
    });
  }

  /** Godot jump_to_position. */
  go(step: number): void {
    const before = this.playback.step;
    this.playback.jump(step);
    if (this.playback.step !== before || this.mounted === null) this.show();
    else this.controls();
  }

  toggle(): void {
    const playing = this.playback.toggle();
    this.o.log?.(`replay: ${playing ? `play at ${formatSpeed(this.playback.speed)}` : 'pause'} at step ${this.playback.step}`);
    if (playing) {
      this.last = performance.now();
      this.timer ??= setInterval(() => this.tick(), 50);
    } else this.stopTimer();
    this.controls();
  }

  speed(): void {
    this.playback.cycleSpeed();
    this.controls();
  }

  private tick(): void {
    const now = performance.now();
    const before = this.playback.step;
    const step = this.playback.tick(now - this.last);
    this.last = now;
    if (step !== before) this.show();
    if (!this.playback.playing) {
      this.stopTimer();
      this.controls();
    }
  }

  private stopTimer(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** Draw the board at the current step. */
  private show(): void {
    const src = this.o.source;
    const st = src.stateAt(this.playback.step);
    const info = src.step(this.playback.step);
    // no seat (0): a replay has no "you" (the HUD says "Player N's turn"), every unit is shown as is
    const seat = 0;
    this.session = new ReplayBoardSession(st, this.o.tables, seat);
    const host = this.o.root.querySelector('#replay-board') as HTMLElement;
    this.info = info;
    if (this.mounted === null) this.mounted = mountBoard(host, this.session, seat, () => this.caption(), { readOnly: true });
    else this.mounted.setSession(this.session, seat);
    this.mounted.ui.render();
    host.dataset.step = String(this.playback.step);
    host.dataset.hash = String(this.session.hash);
    this.event(info);
    this.controls();
  }

  private caption(): string {
    return `Replay · step ${this.playback.step} / ${this.o.source.count}${this.info ? ` · ${this.info.text}` : ''}`;
  }

  private event(info: ReplayStep): void {
    const $ = (id: string): HTMLElement => this.o.root.querySelector(`#${id}`) as HTMLElement;
    const color = info.kind === 'initial_state' ? '#888888' : info.kind === 'resync' ? '#ccb844' : PLAYER_COLOR[info.activePlayer] ?? '';
    const ev = $('rp-event');
    ev.textContent = info.text;
    ev.style.color = color;
    ev.dataset.player = String(info.activePlayer);
    if (info.phase >= 0) $('rp-phase').textContent = `${PHASE_NAMES[info.phase] ?? 'Unknown'} Phase`;
    if (info.battleRound > 0) $('rp-round').textContent = `Round ${info.battleRound}`;
  }

  private controls(): void {
    const $ = <T extends HTMLElement>(id: string): T => this.o.root.querySelector(`#${id}`) as T;
    const { step, count, playing, speed } = { step: this.playback.step, count: this.o.source.count, playing: this.playback.playing, speed: this.playback.speed };
    $('rp-play').textContent = playing ? '❚❚' : '▶';
    $('rp-play').setAttribute('aria-pressed', String(playing));
    $('rp-speed').textContent = formatSpeed(speed);
    $<HTMLButtonElement>('rp-start').disabled = step <= 0;
    $<HTMLButtonElement>('rp-back').disabled = step <= 0;
    $<HTMLButtonElement>('rp-fwd').disabled = step >= count;
    $<HTMLButtonElement>('rp-end').disabled = step >= count;
    $<HTMLButtonElement>('rp-play').disabled = step >= count && !playing;
    if (!this.scrubbing) {
      $<HTMLInputElement>('rp-timeline').value = String(step);
      $('rp-pos').textContent = `${step + 1} / ${count + 1}`;
    }
  }

  private key(e: KeyboardEvent): void {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
    const handled = (): void => e.preventDefault();
    switch (e.key) {
      case ' ': handled(); this.toggle(); break;
      case 'ArrowLeft': handled(); this.go(this.playback.step - 1); break;
      case 'ArrowRight': handled(); this.go(this.playback.step + 1); break;
      case 's': case 'S': handled(); this.speed(); break;
      case 'Home': handled(); this.go(0); break;
      case 'End': handled(); this.go(this.o.source.count); break;
      case 'Escape': handled(); this.exit(); break;
    }
  }

  exit(): void {
    this.close();
    this.o.onExit();
  }

  close(): void {
    this.stopTimer();
    document.removeEventListener('keydown', this.onKey);
  }
}
