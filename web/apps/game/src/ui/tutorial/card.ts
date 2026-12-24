// The instructor card and spotlight (Godot TutorialOverlay.gd): a card at the top centre (moved to the bottom
// when it would cover the spotlight) with the INSTRUCTOR / DA BOSS chip, the bark, the body, the checklist line,
// the hint after N seconds and the buttons; the summary card; a pulsing ring around the step's anchor (strict:
// the rest of the screen is dimmed and swallows clicks); the "Not that one" toast with a shake; and the exit
// confirm ("Leave the tutorial?").
import { bbcodeToHtml, renderTokens, type CardView, type Device, type Voice } from '@w40k/tutorial';
import { HOTKEY_BINDINGS } from '@w40k/ui-kit';

export interface CardHandlers {
  onContinue(): void;
  onSkip(): void;
  onExit(): void; // confirmed
  onNext(): void;
  onMenu(): void;
}

/** Where an anchor is on screen now (null: not on screen). */
export type AnchorRect = () => DOMRect | null;

const html = (s: string, device: Device): string => bbcodeToHtml(renderTokens(s, { device, keyName, touchLabel: (k) => TOUCH_LABELS[k] ?? '' }));

/** KeybindingManager.get_key_display_name over the web game's bindings (ui-kit HOTKEY_BINDINGS, Godot's ids). */
export function keyName(id: string): string {
  const b = HOTKEY_BINDINGS.find((x) => x.id === id);
  if (!b || b.key === '') return id;
  const mods = [b.mods?.ctrl ? 'Ctrl' : '', b.mods?.shift ? 'Shift' : '', b.mods?.alt ? 'Alt' : '', b.mods?.meta ? 'Meta' : ''].filter(Boolean);
  return [...mods, b.key].join('+');
}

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
    }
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
    this.#card.innerHTML = `<header><span class="tut-chip">${chip}</span><h3 class="tut-bark">${html(view.bark, device)}</h3></header>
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
   * Ring + strict dimming around the anchor; the card's dock (top or bottom of the screen): the one covering the
   * fewest of what the player must reach now, the anchor and the units that can act (TutorialOverlay moves the card
   * off the spotlight; on the web the board under the card holds the tokens the steps ask for, too).
   */
  #place(): void {
    const r = this.#anchor?.() ?? null;
    const vw = window.innerWidth, vh = window.innerHeight;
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
        d.hidden = !this.#strict;
      }
    }
    if (this.#card.hidden) return;
    const c = this.#card.getBoundingClientRect();
    const targets: DOMRect[] = [...document.querySelectorAll('.uk-board-slot svg.w40k-board g.units > g.unit.can-act')].map((e) => e.getBoundingClientRect());
    if (r !== null && r.width > 0) targets.push(r, r); // the spotlight counts double
    const at = (top: number): number => targets.filter((t) => !(t.right < c.left || t.left > c.right || t.bottom < top || t.top > top + c.height)).length;
    const isBottom = this.#card.classList.contains('tut-bottom');
    const topY = vw <= 760 ? 56 : 96;
    const bottomY = vh - (vw <= 760 ? 72 : 132) - c.height;
    const scoreTop = at(topY), scoreBottom = at(bottomY);
    const wantBottom = scoreBottom < scoreTop;
    if (wantBottom !== isBottom) this.#card.classList.toggle('tut-bottom', wantBottom);
  }

  destroy(): void {
    window.clearTimeout(this.#raf);
    window.clearTimeout(this.#hintTimer);
    window.clearTimeout(this.#toastTimer);
    this.layer.remove();
  }
}
