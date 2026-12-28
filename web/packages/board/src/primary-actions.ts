// The phone's action bar (WEB DEVIATION, .llm/phone-ux-plan.md): on a phone the board's panel is a sheet that is closed
// most of the time, so the few buttons the player needs next are repeated in a bar that is always on screen. They are
// read from the panel BoardUI just drew, never worked out again: a press on the bar is a press on the panel's own
// button (same checks, same action).

export interface PrimaryAction {
  /** Stable name: the panel button's id, else its action type / data-ui. */
  key: string;
  label: string;
  tone: 'primary' | 'plain' | 'icon';
  disabled: boolean;
  /** The panel's button; null: the choice is a list in the panel itself, the host opens it. */
  button: HTMLButtonElement | null;
}

export interface PrimaryActions {
  actions: PrimaryAction[];
  /** One line about the step: why the move cannot end, what a refused action said, how many models are placed. */
  note: string;
  noteTone: 'bad' | 'info';
  /** The panel shows something the bar cannot hold (a target list, a picker): the host opens the sheet when it changes. '' = none. */
  attention: string;
  /** Where in the panel that choice (or the list to pick a unit from) is: the host scrolls to it. */
  at: HTMLElement | null;
}

/** Bar labels: the panel's carry the unit's name ("Move Custodian Guard"), which the board already shows. */
const SHORT: Readonly<Record<string, string>> = {
  BEGIN_NORMAL_MOVE: 'Move',
  BEGIN_ADVANCE: 'Advance',
  BEGIN_FALL_BACK: 'Fall Back',
  REMAIN_STATIONARY: 'Stay still',
  SELECT_SHOOTER: 'Shoot',
  SKIP_UNIT: 'Skip',
  SELECT_FIGHTER: 'Fight',
  PILE_IN: 'Pile in',
  CANCEL_FIGHTER_SELECTION: 'Other unit',
  BestKrumpButton: 'Best weapons',
  BackToSelectionButton: 'Back',
  SKIP_CHARGE: 'Skip charge',
  CHARGE_ROLL: 'Roll charge 2D6',
  'undo-model': 'Undo',
  'reset-unit': 'Reset',
  'deploy-rotate-left': '⟲',
  'deploy-rotate-right': '⟳',
  'rotate-left': '⟲',
  'rotate-right': '⟳',
  'undo-charge-model': 'Undo',
  'skip-charge': 'Skip',
  'next-unit-go': 'Next unit',
};
const ICONS = new Set(['deploy-rotate-left', 'deploy-rotate-right', 'rotate-left', 'rotate-right']);

/** What the player is in the middle of, first match first: its buttons (the first one is the main action), then its status line. */
const STEPS: ReadonlyArray<{ on: string; buttons: string[]; note?: string }> = [
  { on: '#unit-switch', buttons: ['#unit-switch-yes', '#unit-switch-no'], note: '#unit-switch .hint' },
  { on: '#reactive-move [data-ui="rm"]', buttons: ['[data-type="ORK11E_REACTIVE_MOVE_CONFIRM"]', '[data-type="ORK11E_REACTIVE_MOVE_AUTO"]', '[data-type="ORK11E_REACTIVE_MOVE_RESET"]', '[data-type="ORK11E_REACTIVE_MOVE_SKIP"]'], note: '#reactive-move .rm-status' },
  { on: '#escape-move', buttons: ['#escape-confirm', '#escape-reset', '#escape-decline'] },
  { on: '#fight-draft', buttons: ['#fight-draft-confirm', '#fight-draft-reset', '#fight-draft-cancel'], note: '#fight-draft .draft-status' },
  { on: '#AttackAssignmentDialog', buttons: ['#SkipFightButton', '#AttackAssignmentDialog #ConfirmButton', '#BestKrumpButton', '#BackToSelectionButton'], note: '#aad-warning' },
  { on: '[data-ui="cancel-place"]', buttons: ['#deploy-confirm', '#deploy-rotate-left', '#deploy-rotate-right', '#deploy-undo', '[data-ui="cancel-place"]'], note: '#coherency-banner, #deploy-models' },
  { on: '#confirm-charge', buttons: ['#confirm-charge', '#snap-to-contact', '#undo-charge-model', '#skip-charge'], note: '#charge-note' },
  { on: '#unit-move', buttons: ['#end-unit-move', '#undo-model', '#reset-unit', '#rotate-left', '#rotate-right'], note: '#end-unit-move-why, #unit-move .hint' },
];
/** Otherwise: what the selected unit, then the phase, offers next. */
const OFFERS = ['#declare-charge', '#phase-actions button', '#split-yes', '#split-no', '#place', '#reinforce [data-ui="place"]', '#rapid-ingress [data-ui="place"]', '#fight-draft-start', '#shoot-all-confirm button', '#actions button', '#fight-step > button', '#fight-step-end', '#fight-select-pass', '#next-unit button'];
/** With none of those: whom to pick (the units that may fight now). */
const PICKS = '#fight-select button:not(#fight-select-pass)';
/** Panel sections with choices the bar has no room for. */
const ATTENTION = ['#SplitFirePicker', '#AbilityChoiceDialog', '#AttackAssignmentDialog', '#weapon-order', '#grenade-dialog', '#mfd', '#manual-saves', '#shoot-stage', '#fight-stage-buttons', '#fight-targets', '#window', '.decision:not(#unit-switch)', '#ai-suggestion', '#vision-map-panel'];
/** With no step under way: what to tap on the board next. */
const HINTS: ReadonlyArray<readonly [string, string]> = [
  ['#shoot-targets[data-count]:not([data-count="0"])', 'Tap a target on the board'],
  ['#charge-targets[data-count]:not([data-count="0"])', 'Tap the units to charge'],
];

/** The panel's keyboard-and-mouse wording, for a finger. */
const touchWords = (s: string): string => s.replace(/\s*\((?:Q \/ E|Shift)[^)]*\)/g, '').replace(/;? ?Shift\+click \(tap\)/g, '; tap').replace(/\bclick\b/g, 'tap');
const text = (e: Element | null): string => (e?.textContent ?? '').replace(/\s+/g, ' ').trim();

export function primaryActions(panel: HTMLElement): PrimaryActions {
  const live = (b: HTMLButtonElement): boolean => b.closest('[inert]') === null && b.closest('#touch-tools') === null;
  const find = (sel: string): HTMLButtonElement[] => [...panel.querySelectorAll<HTMLButtonElement>(sel)].filter((b) => b.tagName === 'BUTTON' && live(b));
  const step = STEPS.find((s) => panel.querySelector(s.on) !== null);
  // a step keeps its switched-off buttons (the main one says what is missing); an offer that is off is no offer
  const on = (b: HTMLButtonElement): boolean => step !== undefined || !b.disabled || b.id === 'declare-charge';
  let buttons = [...new Set((step?.buttons ?? OFFERS).flatMap(find))].filter(on);
  if (step === undefined && buttons.length === 0) buttons = find(PICKS).filter(on);
  const actions = buttons.map((button, i): PrimaryAction => {
    const type = button.dataset.actionType ?? '';
    const key = button.id !== '' ? button.id : type !== '' ? `${type}:${button.dataset.idx ?? i}` : `${button.dataset.ui ?? 'button'}:${i}`;
    return { key, label: SHORT[button.id] ?? SHORT[type] ?? text(button), tone: ICONS.has(button.id) ? 'icon' : i === 0 ? 'primary' : 'plain', disabled: button.disabled, button };
  });
  // units that are not on the board (deployment, arrivals) cannot be tapped there: the way to their list
  // (in the Movement phase a unit inside a transport is a row of the Units list; the bar's Next goes to a unit on the board)
  const unseen = panel.querySelector('#offboard-units button:not([disabled]), #move-units button[data-status="embarked"]') !== null;
  const picksNext = actions.every((a) => a.key === 'next-unit-go');
  if (step === undefined && picksNext && unseen) actions.push({ key: 'open-panel', label: 'Choose a unit', tone: actions.length === 0 ? 'primary' : 'plain', disabled: false, button: null });
  const error = text(panel.querySelector('#error'));
  const noteEl = step?.note === undefined ? null : (step.note.split(',').map((s) => panel.querySelector(s.trim())).find((e) => text(e) !== '') ?? null);
  // a weapon row is picked: its target is on the board
  const armed = text(panel.querySelector('.weapon-row.on [data-ui="weapon"]')).replace(/ ×\d+$/, '');
  const hint = step === undefined && armed !== '' ? `Tap a target for ${armed}` : step === undefined ? (HINTS.find(([sel]) => panel.querySelector(sel) !== null && panel.querySelector('#phase-actions [data-action-type="CONFIRM_TARGETS"], #actions [data-action-type="SELECT_SHOOTER"], #declare-charge:not([disabled])') === null)?.[1] ?? '') : '';
  const open = ATTENTION.map((s) => panel.querySelector<HTMLElement>(s)).filter((e): e is HTMLElement => e !== null);
  return {
    actions,
    note: touchWords(error !== '' ? error : text(noteEl) !== '' ? text(noteEl) : hint),
    noteTone: error !== '' || noteEl?.matches('#end-unit-move-why, .bad, .warn') === true ? 'bad' : 'info',
    attention: open.map((e) => `${e.id || e.className}:${e.dataset.unit ?? e.dataset.decisionId ?? e.dataset.window ?? ''}`).join('|'),
    at: open[0] ?? ['#move-units:has([data-status="embarked"])', '#offboard-units', '#fight-select', '#sel'].map((x) => panel.querySelector<HTMLElement>(x)).find((e) => e !== null) ?? null,
  };
}
