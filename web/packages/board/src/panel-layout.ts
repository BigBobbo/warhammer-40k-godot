// The board panel's structure (WEB DEVIATION, .llm/web-deviations.md "Unit panel"): the tools on top, the unit's step in
// the middle, and a footer with the one main button. BoardUI fills the three parts; a host's CSS (@w40k/ui-kit .bp-*)
// lays them out: on a desktop the footer never scrolls away. Pure HTML builders and one DOM pass, no state.
type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine action

const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Inches as a player reads them: one decimal, never "-0.0" (a full move leaves -1e-9"). */
export function inches(x: number): string {
  const s = x.toFixed(1);
  return s === '-0.0' ? '0.0' : s;
}

/** The same for a value on the datasheet: a whole number has no decimal ("6"). */
const stat = (x: number): string => inches(x).replace(/\.0$/, '');

/** The parts of the panel, joined. `dev`: the developer lines (state hash, history), which hosts keep out of sight. */
export function panelHtml(p: { tools: string[]; body: string[]; foot: string[]; dev: string[] }): string {
  const part = (cls: string, rows: string[]): string => {
    const html = rows.join('');
    return html === '' ? '' : `<div class="${cls}">${html}</div>`;
  };
  return part('bp-tools', p.tools) + part('bp-body', p.body) + part('bp-foot', p.foot) + part('bp-dev', p.dev);
}

/** Buttons that end, refuse or adjust a step, or spend CP: never the footer's main one. */
const NOT_MAIN_TYPE = /^(SKIP_|USE_|DECLINE_|CLEAR_|CANCEL_|PLACE_IN_|END_|REMAIN_STATIONARY)/;
const NOT_MAIN_ID = new Set(['undo-model', 'reset-unit', 'rotate-left', 'rotate-right', 'deploy-undo', 'deploy-reset', 'deploy-rotate-left', 'deploy-rotate-right', 'undo-charge-model', 'snap-to-contact', 'skip-charge', 'fight-draft-reset', 'fight-draft-cancel']);
const NOT_MAIN_UI = new Set(['cancel-place', 'cancel-rapid-ingress', 'deploy-mode', 'deploy-type', 'pick-offenders', 'box-select', 'fight-draft-cancel']);
const isMain = (b: HTMLButtonElement): boolean => !NOT_MAIN_TYPE.test(b.dataset.actionType ?? '') && !NOT_MAIN_ID.has(b.id) && !NOT_MAIN_UI.has(b.dataset.ui ?? '');

/**
 * Mark the footer's main button (.bp-main: full width, gold): the first one that moves the step on. A switched-off one
 * stays the main button (the line above it says what is missing) unless another that moves the step on can be pressed.
 */
export function markMainButton(panel: ParentNode): HTMLButtonElement | null {
  const foot = panel.querySelector?.('.bp-foot') ?? null;
  if (foot === null) return null;
  const all = [...foot.querySelectorAll<HTMLButtonElement>('button')].filter(isMain);
  const main = all.find((b) => !b.disabled) ?? all[0] ?? null;
  main?.classList.add('bp-main');
  return main;
}

/** The ways a unit can move, in the switch's order: the action that starts each, its name, and the mode it records. */
export const MOVE_TYPES: ReadonlyArray<{ type: string; mode: string; label: string }> = [
  { type: 'BEGIN_NORMAL_MOVE', mode: 'NORMAL', label: 'Normal' },
  { type: 'BEGIN_ADVANCE', mode: 'ADVANCE', label: 'Advance' },
  { type: 'BEGIN_FALL_BACK', mode: 'FALL_BACK', label: 'Fall back' },
  { type: 'REMAIN_STATIONARY', mode: 'REMAIN_STATIONARY', label: 'Stay still' },
];
export const isMoveType = (type: unknown): boolean => MOVE_TYPES.some((t) => t.type === type);

export interface MoveSwitch {
  /** The offered actions (BEGIN_*, REMAIN_STATIONARY), each with its button index in the panel. */
  offered: ReadonlyArray<{ a: Dict; idx: number }>;
  unitId: string;
  unitName: string;
  /** The move under way ('' = none yet). */
  mode: string;
  /** The advance is rolled / the mode is locked by the engine. */
  modeLocked: boolean;
  /** Models placed so far: a new BEGIN_* would throw their places away (it replaces the move in the engine). */
  staged: number;
  /** The unit's Move, inches. */
  move: number;
  advanceRoll: number;
}

/**
 * The move types as one switch. Once models are placed the others are off: the engine accepts a second BEGIN_NORMAL_MOVE
 * mid-move and starts over, so one press on "Move" used to send every placed model back without a word. Reset unit
 * first, then change it.
 */
export function moveSwitchHtml(s: MoveSwitch): string {
  const by = new Map(s.offered.map((o) => [String(o.a.type), o]));
  const sub: { [type: string]: string } = {
    BEGIN_NORMAL_MOVE: `${stat(s.move)}"`,
    BEGIN_ADVANCE: s.advanceRoll > 0 ? `${stat(s.move)}" + ${s.advanceRoll}` : `${stat(s.move)}" + D6`,
    BEGIN_FALL_BACK: `${stat(s.move)}"`,
    REMAIN_STATIONARY: '0"',
  };
  const locked = s.staged > 0 || (s.mode !== '' && s.modeLocked);
  const why = s.staged > 0 ? 'Reset the unit first to change how it moves' : 'The move type is locked in';
  const cells = MOVE_TYPES.flatMap((t) => {
    const o = by.get(t.type);
    const on = s.mode === t.mode;
    if (o === undefined && !on) return [];
    const off = on || locked || o === undefined;
    const tip = on ? `${t.label}: this unit's move` : locked ? why : String(o?.a.description ?? t.label);
    return [`<button data-ui="act"${o === undefined ? '' : ` data-idx="${o.idx}"`} data-action-type="${t.type}" data-unit="${esc(s.unitId)}" aria-pressed="${on}" aria-label="${esc(`${t.label}: ${s.unitName}`)}"${on ? ' class="on"' : ''}${off ? ' disabled' : ''} title="${esc(tip)}"><span>${t.label}</span><small>${sub[t.type]}</small></button>`];
  });
  if (cells.length === 0) return '';
  return `<div class="bp-seg" id="move-type" role="group" aria-label="Move type" data-mode="${esc(s.mode)}" data-locked="${locked}">${cells.join('')}</div>${s.staged > 0 && cells.length > 1 ? `<div class="hint" id="move-type-locked">${why}.</div>` : ''}`;
}

/** How much of the move is spent: "3.0" left of 6.0"" over a bar. */
export function distanceHtml(left: string, cap: number, leastLeft: number): string {
  const used = cap > 0 ? Math.max(0, Math.min(100, Math.round(((cap - leastLeft) / cap) * 100))) : 0;
  return `<div class="bp-row"><b>Distance</b> <span>${esc(left)} left of ${stat(cap)}"</span></div><div class="bp-meter" role="img" aria-label="${used}% of the move used"><i style="width:${used}%"></i></div>`;
}
