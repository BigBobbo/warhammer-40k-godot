// One lesson in a running game (Godot TutorialManager's game side): the runner over the game's probe, the
// instructor card, the action gate on the human seat (PlayDeps.hooks.gate, Y1), results into the runner
// (hooks.onResult), the 0.1 s poll, Skip / Exit / Next Lesson / Back to Menu, and progress.
import { markCompleted, TutorialRunner, TUTORIAL_PLAYER, type Device, type Dict, type KvStorage, type Lesson, type Voice } from '@w40k/tutorial';
import { plainWords, TutorialCard } from './card.ts';
import { anchorRect, makeProbe, type GameView } from './probes.ts';
import { screenNow } from './web-text.ts';
import './tutorial.css';

/** TutorialManager.BLOCK_TOAST_COOLDOWN_MS. */
const BLOCK_TOAST_COOLDOWN_MS = 1500;

export interface ControllerOptions {
  lesson: Lesson;
  course: boolean;
  hasNext: boolean;
  kv: KvStorage;
  voice(): Voice;
  device(): Device;
  /** The element the card layer goes into (the game screen). */
  parent: HTMLElement;
  view: GameView;
  /** Send an action as the human seat (skip_fallback), past the gate. */
  submit(action: Dict): void;
  /** Leave the game for the main menu (exit_tutorial / Back to Menu). */
  exitToMenu(): void;
  /** Next Lesson: tear this one down and start the next. */
  next(): void;
  log(line: string): void;
}

export class TutorialController {
  readonly o: ControllerOptions;
  readonly runner: TutorialRunner;
  readonly card: TutorialCard;
  #poll = 0;
  #lastBlock = 0;
  #device: Device;
  #voice: Voice;
  /** The HUD layout the card was worded for (a phone turned on its side, a window made narrow: said again). */
  #layout = '';

  constructor(o: ControllerOptions) {
    this.o = o;
    this.#device = o.device();
    this.#voice = o.voice();
    const probe = makeProbe(o.view, o.lesson.id, () => this.#device, () => this.#voice, o.log);
    this.runner = new TutorialRunner(o.lesson, probe, {
      hasNext: o.hasNext,
      onChange: () => this.render(),
      onComplete: (id) => markCompleted(o.kv, id),
      log: o.log,
    });
    this.card = new TutorialCard(o.parent, {
      onContinue: () => this.runner.ack(),
      onSkip: () => this.runner.skip((a) => o.submit(a)),
      onExit: () => this.exit(),
      onNext: () => { this.destroy(); o.next(); },
      onMenu: () => this.exit(),
    });
  }

  start(): void {
    this.o.log(`TutorialManager: lesson '${this.o.lesson.id}' started${this.o.course ? ' (course)' : ''}`);
    this.runner.start();
    this.#poll = window.setInterval(() => this.#tick(), 100);
  }

  #tick(): void {
    const d = this.o.device();
    const v = this.o.voice();
    const l = screenNow(d).layout;
    if (d !== this.#device || v !== this.#voice || l !== this.#layout) {
      this.#device = d;
      this.#voice = v;
      this.#layout = l;
      this.runner.refresh();
    }
    this.runner.poll();
  }

  render(): void {
    const view = this.runner.view();
    const anchor = view?.kind === 'step' && view.anchor ? view.anchor : null;
    this.card.show(view, this.#voice, this.#device, anchor ? () => anchorRect(this.o.view, anchor) : null);
  }

  /** PlayDeps.hooks.gate: null lets the action through; a string refuses it (the board shows it as the rejection). */
  gate(seat: number, action: Dict): string | null {
    if (seat !== TUTORIAL_PLAYER) return null;
    const st = this.o.view.state();
    const active = Number((st.meta as Dict | undefined)?.active_player ?? 0);
    const owner = (id: string): number | null => {
      const u = ((st.units ?? {}) as Dict)[id] as Dict | undefined;
      return u ? Number(u.owner ?? 0) : null;
    };
    if (this.runner.allowed({ player: seat, ...action }, active, owner)) return null;
    const text = plainWords(this.runner.blockedText(), this.#device);
    const now = Date.now();
    this.o.log(`TutorialManager: blocked action '${String(action.type ?? '')}' at step ${this.runner.index}`);
    if (now - this.#lastBlock >= BLOCK_TOAST_COOLDOWN_MS) {
      this.#lastBlock = now;
      this.card.blocked(text);
    }
    return text;
  }

  /** PlayDeps.hooks.onResult: every applied result (any seat) latches the step's action leaves. */
  onResult(_seat: number, msg: { readonly t: string; readonly action?: Dict }): void {
    if (msg.t !== 'result') return;
    const action = msg.action ?? {};
    this.runner.observe(action, true);
  }

  exit(): void {
    this.o.log(`TutorialManager: exit lesson '${this.o.lesson.id}'`);
    this.destroy();
    this.o.exitToMenu();
  }

  destroy(): void {
    window.clearInterval(this.#poll);
    this.runner.exit();
    this.card.destroy();
  }
}
