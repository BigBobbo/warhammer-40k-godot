// The instructor card and spotlight (Godot TutorialOverlay.gd): a card at the top centre (moved to the bottom
// when it would cover the spotlight) with the INSTRUCTOR / DA BOSS chip, the bark, the body, the checklist line,
// the hint after N seconds and the buttons; the summary card; a pulsing ring around the step's anchor (strict:
// the rest of the screen is dimmed and swallows clicks); the "Not that one" toast with a shake; and the exit
// confirm ("Leave the tutorial?").
import { screenNow, webWords } from './web-text.ts';
import { bbcodeToHtml, renderTokens, type CardView, type Device, type Voice } from '@w40k/tutorial';
import { HOTKEY_BINDINGS } from '@w40k/ui-kit';

/** The game's open decisions: the ui-kit prompts and the app's roll-off dialog for the AI's step (play.ts #rolloff-ai). */
const PROMPTS = '.uk-prompt[data-uk-dialog], #rolloff-ai';
/** The phone layout (tutorial.css's breakpoint). */
const isPhone = (): boolean => window.matchMedia('(max-width: 760px), (pointer: coarse) and (max-height: 500px)').matches;

export interface CardHandlers {
  onContinue(): void;
  onSkip(): void;
  onExit(): void; // confirmed
  onNext(): void;
  onMenu(): void;
}

/** Where an anchor is on screen now (null: not on screen). */
export type AnchorRect = () => DOMRect | null;

/** A card text as this screen says it (web-text.ts: the layout and the pointer), tokens and BBCode rendered. */
const html = (s: string, device: Device): string => bbcodeToHtml(renderTokens(webWords(s, screenNow(device)), { device, keyName, touchLabel: (k) => TOUCH_LABELS[k] ?? '' }));

/** KeybindingManager.get_key_display_name over the web game's bindings (ui-kit HOTKEY_BINDINGS, Godot's ids). */
export function keyName(id: string): string {
  const b = HOTKEY_BINDINGS.find((x) => x.id === id);
  if (!b || b.key === '') return id;
  const mods = [b.mods?.ctrl ? 'Ctrl' : '', b.mods?.shift ? 'Shift' : '', b.mods?.alt ? 'Alt' : '', b.mods?.meta ? 'Meta' : ''].filter(Boolean);
  return [...mods, b.key].join('+');
}

/** A text for the blocked toast and the board's refusal line, which are plain: as this screen says it, no BBCode. */
export const plainWords = (s: string, device: Device): string => webWords(s, screenNow(device)).replace(/\[\/?[biu]\]/g, '');

/** TouchInputAdapter.touch_label_for: on touch, the toolbar button that does the binding's job ('' = none). */
const TOUCH_LABELS: { [id: string]: string } = { hotkey_help: '?', datasheet_modal: 'Datasheet' };

export class TutorialCard {
  readonly layer: HTMLElement;
  readonly h: CardHandlers;
  #card: HTMLElement;
  #ring: HTMLElement;
  #dim: HTMLElement[];
  #toast: HTMLElement;
  #confirm: HTMLElement;
  #hintTimer = 0;
  #shownKey = '';
  #anchor: AnchorRect | null = null;
  #strict = false;
  #raf = 0;
  #toastTimer = 0;
  /** Phone: the card folded to its bark line (fold button, or the first touch outside it on a step without Continue). */
  #collapsed = false;
  #foldable = false;
  /** The step key the card last folded itself on (once a step: the player can unfold it again). */
  #autoFolded = '';
  /**
   * Phone: the control a touch folded the card on, kept clear of the folded pill until the tap completes. Without it
   * the pill can dock on the very button being pressed (the bottom edge often has the fewest controls), and the
   * pointerup / click land on the pill: the tap is lost (T4 "Apply to N Remaining Weapons" at the bottom of the panel).
   */
  #pressed: { rect: DOMRect; until: number } | null = null;

  constructor(parent: HTMLElement, h: CardHandlers) {
    this.h = h;
    this.layer = document.createElement('div');
    this.layer.id = 'tutorial-layer';
    this.layer.innerHTML = `<div class="tut-dim" data-side="top"></div><div class="tut-dim" data-side="bottom"></div><div class="tut-dim" data-side="left"></div><div class="tut-dim" data-side="right"></div>
      <div class="tut-ring" data-tutorial="spotlight" hidden></div>
      <section class="tut-card" data-tutorial="card" role="dialog" aria-live="polite"></section>
      <div class="tut-toast" data-tutorial="blocked-toast" hidden></div>
      <div class="tut-confirm" data-tutorial="exit-confirm" hidden></div>`;
    parent.appendChild(this.layer);
    this.#card = this.layer.querySelector('.tut-card') as HTMLElement;
    this.#ring = this.layer.querySelector('.tut-ring') as HTMLElement;
    this.#dim = [...this.layer.querySelectorAll<HTMLElement>('.tut-dim')];
    this.#toast = this.layer.querySelector('.tut-toast') as HTMLElement;
    this.#confirm = this.layer.querySelector('.tut-confirm') as HTMLElement;
    this.#card.addEventListener('click', (e) => this.#click(e));
    this.#confirm.addEventListener('click', (e) => this.#click(e));
    // Phone: the card takes a third of the screen, so a touch outside it (the player getting on with the step) folds it
    document.addEventListener('pointerdown', (e) => {
      if (!this.#foldable || this.#collapsed || this.#card.hidden || !isPhone()) return;
      if (this.layer.contains(e.target as Node)) return;
      const t = e.target instanceof Element ? (e.target.closest('button, select, [data-ui], .uk-tab') ?? e.target) : null;
      const rect = t ? t.getBoundingClientRect() : new DOMRect(e.clientX - 24, e.clientY - 24, 48, 48);
      this.#pressed = { rect, until: performance.now() + 1500 };
      this.#fold(true);
    }, true);
    const tick = (): void => {
      this.#place();
      this.#raf = window.setTimeout(tick, 250);
    };
    tick();
  }

  #click(e: Event): void {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-tut-action]');
    if (!b) return;
    switch (b.dataset.tutAction) {
      case 'continue': return this.h.onContinue();
      case 'skip': return this.h.onSkip();
      case 'exit': return this.askExit();
      case 'leave': this.#confirm.hidden = true; return this.h.onExit();
      case 'stay': this.#confirm.hidden = true; return;
      case 'next': return this.h.onNext();
      case 'menu': return this.h.onMenu();
      case 'fold': return this.#fold(!this.#collapsed);
    }
  }

  #fold(on: boolean): void {
    this.#collapsed = on;
    this.#card.classList.toggle('tut-collapsed', on);
    const b = this.#card.querySelector<HTMLElement>('[data-tut-action="fold"]');
    if (b) {
      b.textContent = on ? '▾' : '▴';
      b.setAttribute('aria-label', on ? 'Show the instructions' : 'Fold the instructions');
    }
    this.#place();
  }

  /** request_exit_tutorial: the confirm (never labelled "Exit Tutorial"). */
  askExit(voice: Voice = this.#voice): void {
    const orky = voice === 'orky';
    this.#confirm.innerHTML = `<div class="tut-confirm-box"><h3>${orky ? 'Leave da tutorial?' : 'Leave the tutorial?'}</h3>
      <p>Stop this lesson and go back to the main menu?</p><p>Your progress in this lesson won't be saved — you can start it again any time from Tutorial on the main menu.</p>
      <div class="buttons"><button class="primary" data-tut-action="leave">${orky ? 'Leg it!' : 'Leave Lesson'}</button> <button data-tut-action="stay">${orky ? "Keep Playin'" : 'Keep Playing'}</button></div></div>`;
    this.#confirm.hidden = false;
  }

  #voice: Voice = 'standard';

  /** Renders a view; the hint timer restarts only when the step changes. */
  show(view: CardView | null, voice: Voice, device: Device, anchor: AnchorRect | null): void {
    this.#voice = voice;
    if (view === null) {
      this.#card.hidden = true;
      this.#anchor = null;
      return;
    }
    this.#card.hidden = false;
    const chip = voice === 'orky' ? 'DA BOSS' : 'INSTRUCTOR';
    if (view.kind === 'summary') {
      this.#foldable = false;
      if (this.#collapsed) this.#fold(false);
      this.#anchor = null;
      this.#strict = false;
      window.clearTimeout(this.#hintTimer);
      this.#shownKey = 'summary';
      this.#card.dataset.step = 'summary';
      this.#card.innerHTML = `<header><span class="tut-chip">${chip}</span><h3 class="tut-bark">${html(view.bark, device)}</h3></header>
        <div class="tut-body">${view.bullets.map((b) => `<p>•  ${html(b, device)}</p>`).join('')}</div>
        <footer><span class="tut-progress">${html(view.progress, device)}</span>
        ${view.hasNext ? `<button class="primary" data-tut-action="next">${voice === 'orky' ? 'Next Lesson' : 'Next Lesson'}</button>` : ''}
        <button data-tut-action="menu">Back to Menu</button></footer>`;
      return;
    }
    const key = `${view.stepId}:${view.index}`;
    const checklist = view.checklist
      ? `<p class="tut-checklist">${html(view.checklist.label, device)}  ${view.checklist.items.map((i) => `<span class="tut-item${i.done ? ' done' : ''}" data-item="${i.id}">${i.done ? '<b>✔</b>' : '○'} ${html(i.label, device)}</span>`).join('    ')}</p>`
      : '';
    this.#card.dataset.step = view.stepId;
    const newStep = this.#shownKey !== key;
    if (newStep) this.#collapsed = false; // every step opens unfolded
    this.#foldable = !view.showContinue;
    this.#card.classList.toggle('tut-collapsed', this.#collapsed);
    this.#card.innerHTML = `<header><span class="tut-chip">${chip}</span><h3 class="tut-bark">${html(view.bark, device)}</h3><button class="tut-fold" data-tut-action="fold" aria-label="${this.#collapsed ? 'Show the instructions' : 'Fold the instructions'}">${this.#collapsed ? '▾' : '▴'}</button></header>
      <div class="tut-body">${html(view.body, device)}</div>
      ${checklist}
      <p class="tut-hint" ${this.#shownKey === key && this.#card.dataset.hint === '1' ? '' : 'hidden'}>${html(view.hint, device)}</p>
      <footer><span class="tut-progress">${html(view.progress, device)}</span>
        ${view.showContinue ? '<button class="primary" data-tut-action="continue">Continue</button>' : ''}
        <button data-tut-action="skip">Skip Step</button>
        <button data-tut-action="exit" title="Leave the tutorial and go back to the main menu (asks first).">Exit Tutorial</button></footer>`;
    if (this.#shownKey !== key) {
      this.#shownKey = key;
      this.#card.dataset.hint = '0';
      window.clearTimeout(this.#hintTimer);
      if (view.hint !== '' && view.hintAfterS > 0) {
        this.#hintTimer = window.setTimeout(() => {
          this.#card.dataset.hint = '1';
          this.#card.querySelector<HTMLElement>('.tut-hint')?.removeAttribute('hidden');
          if (this.#collapsed) this.#fold(false); // a stuck player gets the instructions back with the hint
        }, view.hintAfterS * 1000);
      }
    }
    this.#anchor = view.spotlight === 'none' ? null : anchor;
    this.#strict = view.spotlight === 'strict';
    this.#place();
  }

  /** The blocked toast (1.5 s cooldown is the controller's) and the card's shake. */
  blocked(text: string): void {
    this.#toast.textContent = text;
    this.#toast.hidden = false;
    window.clearTimeout(this.#toastTimer);
    this.#toastTimer = window.setTimeout(() => (this.#toast.hidden = true), 3000);
    this.#card.classList.remove('tut-shake');
    void this.#card.offsetWidth;
    this.#card.classList.add('tut-shake');
  }

  /**
   * Ring + strict dimming around the anchor; the card's dock (top, bottom, else middle of the screen): the one covering the
   * fewest of what the player must reach now, the anchor, an open prompt, the deployment zone while placing and the units that can act (TutorialOverlay moves the card
   * off the spotlight; on the web the board under the card holds the tokens the steps ask for, too).
   */
  #place(): void {
    const r = this.#anchor?.() ?? null;
    const vw = window.innerWidth, vh = window.innerHeight;
    // A prompt the anchored button opened (End's phase summary, the dice dock) is modal: Godot shows it above the overlay.
    const promptOpen = [...document.querySelectorAll(PROMPTS)].some((p) => p.getBoundingClientRect().width > 0);
    if (r === null || r.width === 0) {
      this.#ring.hidden = true;
      for (const d of this.#dim) d.hidden = true;
    } else {
      const pad = 8;
      const x = r.left - pad, y = r.top - pad, w = r.width + 2 * pad, h = r.height + 2 * pad;
      Object.assign(this.#ring.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
      this.#ring.hidden = false;
      const rects: { [side: string]: [number, number, number, number] } = { top: [0, 0, vw, Math.max(0, y)], bottom: [0, y + h, vw, Math.max(0, vh - y - h)], left: [0, y, Math.max(0, x), h], right: [x + w, y, Math.max(0, vw - x - w), h] };
      for (const d of this.#dim) {
        const [l, t, ww, hh] = rects[d.dataset.side!];
        Object.assign(d.style, { left: `${l}px`, top: `${t}px`, width: `${ww}px`, height: `${hh}px` });
        d.hidden = !this.#strict || promptOpen;
      }
    }
    if (this.#card.hidden) return;
    const c = this.#card.getBoundingClientRect();
    const targets: DOMRect[] = [...document.querySelectorAll('.uk-board-slot svg.w40k-board g.units > g.unit.can-act')].map((e) => e.getBoundingClientRect());
    if (r !== null && r.width > 0) targets.push(r, r); // the spotlight counts double
    // while a unit is being set up (Place on the board), the player's deployment zone is where they click
    if (document.querySelector('[data-ui="cancel-place"]')) for (const z of document.querySelectorAll('.uk-board-slot svg.w40k-board polygon.zone[data-player="1"]')) { const zr = z.getBoundingClientRect(); targets.push(zr, zr); }
    // the 3" round a transport a disembark sets the models up in: where every tap goes (it outweighs units elsewhere)
    for (const d of document.querySelectorAll('.uk-board-slot svg.w40k-board g.disembark-range')) { const dr = d.getBoundingClientRect(); targets.push(dr, dr, dr, dr); }
    // and the models already set down (picked up again to nudge them)
    for (const m of document.querySelectorAll('.uk-board-slot svg.w40k-board g.deploy-draft g.draft-model')) targets.push(m.getBoundingClientRect());
    // folded (phone): a one-line pill, kept off every control as well
    if (this.#collapsed) for (const b of document.querySelectorAll('button, select, [data-ui], .uk-tab')) { if (this.layer.contains(b)) continue; const br = b.getBoundingClientRect(); if (br.width > 0) targets.push(br); }
    // the control the folding touch is on: never under the pill while that tap completes (outweighs any dock's count)
    if (this.#pressed !== null && performance.now() >= this.#pressed.until) this.#pressed = null;
    const pressed = this.#pressed?.rect ?? null;
    for (const p of document.querySelectorAll(PROMPTS)) { const pr = p.getBoundingClientRect(); if (pr.width > 0) targets.push(pr, pr, pr); } // an open prompt (dice, weapon order) the step waits on: triple
    const hits = (t: DOMRect, top: number): boolean => !(t.right < c.left || t.left > c.right || t.bottom < top || t.top > top + c.height);
    const at = (top: number): number => targets.filter((t) => hits(t, top)).length + (pressed !== null && hits(pressed, top) ? 1e6 : 0);
    const phone = isPhone();
    // Docks in preference order; the middle of the screen only when both edges cover something the player needs
    // (the transport a disembark rings while the placement prompt holds the bottom).
    // (phone: a question on a row of its own under the board, a disembark or pile-in: the middle dock ends above it)
    const promptTop = Math.min(vh, ...[...document.querySelectorAll(PROMPTS)].map((p) => p.getBoundingClientRect()).filter((t) => t.width > 0).map((t) => t.top));
    // (a phone on its side: the card has the board to itself, no bars above or below; tutorial.css)
    const side = document.querySelector('.uk-hud.uk-land') !== null;
    const mid = Math.max(side ? 6 : 56, Math.min((vh - c.height) / 2, phone ? promptTop - c.height - 16 : vh));
    const docks: [string, number][] = side
      ? [['top', 6], ['bottom', vh - 6 - c.height], ['mid', mid]]
      : this.#collapsed
        ? [['top', 56], ['bottom', vh - 8 - c.height], ['mid', mid]]
        : [['top', phone ? 56 : 96], ['bottom', vh - (phone ? 116 : 132) - c.height], ['mid', mid]];
    const cur = this.#card.classList.contains('tut-bottom') ? 'bottom' : this.#card.classList.contains('tut-mid') ? 'mid' : 'top';
    const score = new Map(docks.map(([k, y]) => [k, at(y)]));
    let best = docks[0][0];
    for (const [k] of docks) if (score.get(k)! < score.get(best)!) best = k;
    if (score.get(cur)! === score.get(best)!) best = cur; // no flapping between equal docks
    this.#card.classList.toggle('tut-bottom', best === 'bottom');
    this.#card.classList.toggle('tut-mid', best === 'mid');
    this.#card.style.top = best === 'mid' && phone ? `${mid + c.height / 2}px` : '';
    // phone: no dock clears an open prompt (the dice dock, a save card fill the screen) -> fold, once a step
    if (phone && this.#foldable && !this.#collapsed && this.#autoFolded !== this.#shownKey) {
      const y = docks.find(([k]) => k === best)![1];
      const onPrompt = [...document.querySelectorAll(PROMPTS)].some((p) => { const t = p.getBoundingClientRect(); return t.width > 0 && !(t.right < c.left || t.left > c.right || t.bottom < y || t.top > y + c.height); });
      if (onPrompt) {
        this.#autoFolded = this.#shownKey;
        this.#fold(true);
      }
    }
  }

  destroy(): void {
    window.clearTimeout(this.#raf);
    window.clearTimeout(this.#hintTimer);
    window.clearTimeout(this.#toastTimer);
    this.layer.remove();
  }
}
