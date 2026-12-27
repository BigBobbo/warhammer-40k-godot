// The phone's action bar (WEB DEVIATION, .llm/web-deviations.md): the board's panel is a sheet there, closed most of
// the time, so the panel's next actions (@w40k/board primaryActions) are repeated in the HUD's bar. Redrawn whenever the
// board redraws its panel; a press on the bar presses the panel's own button.
import { primaryActions } from '@w40k/board/primary-actions';
import type { Hud } from '@w40k/ui-kit';

/** Panel buttons whose next step is on the battlefield: pressed in the open sheet, the sheet gets out of the way. */
const THEN_ON_BOARD = '[data-ui="place"], [data-ui="select"], [data-ui="box-select"], [data-ui="group-all"], [data-ui="fight-draft"], [data-ui="fight-step-unit"], [data-ui="shooter-row"], [data-ui="weapon"], [data-ui="touch-tape"], [data-ui="touch-probe"], [data-ui="touch-fit"], [data-ui="touch-los"], [data-ui="touch-threat"], [data-action-type^="BEGIN_"], [data-action-type="SELECT_SHOOTER"]';

export function mountActionBar(hud: Hud): void {
  const panel = hud.boardPanelSlot;
  if (panel === null || typeof MutationObserver === 'undefined') return;
  let attention = '';
  let at: HTMLElement | null = null;
  const openPanel = (): void => {
    hud.tab('controls');
    at?.scrollIntoView({ block: 'start' });
  };
  // shooting, one weapon at a time: a row picked in the sheet closes it for the target, the target brings it back
  let aiming: string | null = null;
  const assigned = (): string => [...panel.querySelectorAll<HTMLElement>('.weapon-row')].map((r) => r.dataset.assigned ?? '').join('|');
  let asked = false;
  const sync = (): void => {
    const v = primaryActions(panel);
    asked = hud.el.classList.contains('uk-has-prompt');
    at = v.at;
    // (the HUD's End button ends the same step, with its End-Phase question: not twice in one bar)
    const end = hud.el.querySelector('.uk-phase-bar .uk-end:not([disabled])') !== null;
    // (an open question carries the phase's own choices, e.g. the units that may pile in)
    const offer = (a: (typeof v.actions)[number]): boolean => asked && a.button?.dataset.actionType !== undefined;
    const actions = v.actions.filter((a) => !offer(a) && !(end && /^END_/.test(a.button?.dataset.actionType ?? '')));
    hud.setActions(actions.map((a) => ({ key: a.key, label: a.label, tone: a.tone, disabled: a.disabled, press: () => (a.button !== null ? a.button.click() : openPanel()) })), v.note, v.noteTone);
    // the step needs a choice from the panel itself (split fire, saves by hand, the melee assignment, ...)
    if (v.attention !== '' && v.attention !== attention) openPanel();
    attention = v.attention;
    if (aiming !== null && aiming !== assigned()) {
      aiming = null;
      const tree = panel.querySelector<HTMLElement>('#weapon-tree');
      if (tree !== null) {
        at = tree;
        openPanel();
      }
    }
  };
  // "More…" (the HUD opens the sheet): straight to the unit's part of it, past the board tools
  hud.el.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('[data-uk-act="uk-more"]') !== null) at?.scrollIntoView({ block: 'start' });
  });
  new MutationObserver(sync).observe(panel, { childList: true, subtree: true });
  new MutationObserver(() => {
    if (hud.el.classList.contains('uk-has-prompt') !== asked) sync();
  }).observe(hud.el, { attributes: true, attributeFilter: ['class'] });
  // (capture: the press redraws the panel, after which the button is no longer in it)
  panel.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest(THEN_ON_BOARD);
    if (b === null) return;
    aiming = b.matches('[data-ui="weapon"]') ? assigned() : null;
    hud.sheet(false);
  }, { capture: true });
  sync();
}
