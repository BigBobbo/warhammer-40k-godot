// The board on a touch screen: Godot's TouchInputAdapter (autoloads/TouchInputAdapter.gd), as pure state + HTML.
//
// Godot turns its own touch->mouse emulation off on a phone and maps gestures itself:
//   tap -> left click, 1-finger drag -> left drag (move a model, ...), 2-finger drag -> pan the board camera,
//   2-finger pinch -> zoom the camera about the fingers (_begin_gesture abandons what the first finger was doing),
//   plus an on-screen toolbar for the hotkeys a phone has no keys for (_build_toolbar :908-963):
//   ▾ hide, + / − zoom (zoom_camera_notch about the screen centre), Fit (fit_view_board), Board (rotate the view),
//   Tape (measuring_tape), ⟲ ⟳ (rotate a model), All (select_all), Multi (sticky Ctrl), Undo, Info (datasheet_modal),
//   R-tap (next touch is a right click), ? (touch cheat sheet), Esc.
// The web board (BoardUI, interact.ts) has pointer events for every finger, so the gestures are read from them;
// the toolbar is a short column at the board's right edge (▾ + − Fit Tape ⋯), in a column of its own (the SVG is
// TOOLBAR_COLUMN_PX narrower, so no unit or objective is ever under it); ⋯ opens the rest beside it. WEB DEVIATION:
// Godot's long strip over the bottom of a landscape screen would cover a portrait phone's home objectives.
//
// WEB DEVIATION (documented in .llm/board-visual-parity.md, touch row): Godot's phone toolbar has no button for
// the keyboard-only board tools Y (clear measurements), L held (sight-line overview), Shift+L (vision map),
// A (aura rings), G (grid), Tab held (threat view), X held (LoS probe) and K (AI suggestion): on a phone they
// cannot be reached at all. The web toolbar adds them as toggles (the held keys become on / off buttons; the
// probe follows a tap on the board while it is on). Not ported here: Board (the web view does not rotate),
// ⟲ ⟳ / All / Multi / Undo / R-tap (the web panel has Pick models / Select all / Undo buttons; turning a model
// by touch is Z2's touch-rotate row).

/** One toolbar button. */
export interface TouchTool {
  id: TouchToolId;
  label: string;
  title: string;
  /** an on / off tool (aria-pressed) */
  toggle: boolean;
  /** true: Godot's TouchInputAdapter toolbar has it; false: a web addition (see the WEB DEVIATION above) */
  godot: boolean;
  /** 'bar': always on the strip; 'more': in the ⋯ panel (a portrait phone has room for one short row) */
  place: 'bar' | 'more';
}

export type TouchToolId = 'collapse' | 'zoom-in' | 'zoom-out' | 'fit' | 'tape' | 'more' | 'clear' | 'sight' | 'vision' | 'rings' | 'grid' | 'threat' | 'probe' | 'info' | 'hint' | 'help' | 'esc';

/** _build_toolbar's order (the strip: ▾ + − Fit Tape, then ⋯ for the rest), the web additions after the tool they belong with. */
export const TOUCH_TOOLS: readonly TouchTool[] = [
  { id: 'collapse', label: '▾', title: 'Hide the touch toolbar (tap again to bring it back)', toggle: false, godot: true, place: 'bar' },
  { id: 'zoom-in', label: '+', title: 'Zoom in', toggle: false, godot: true, place: 'bar' },
  { id: 'zoom-out', label: '−', title: 'Zoom out', toggle: false, godot: true, place: 'bar' },
  { id: 'fit', label: 'Fit', title: 'Fit the whole board on screen', toggle: false, godot: true, place: 'bar' },
  { id: 'tape', label: 'Tape', title: 'Measuring tape: tap a start point, then an end point (tap again to close) — T', toggle: true, godot: true, place: 'bar' },
  { id: 'more', label: '⋯', title: 'More board tools', toggle: true, godot: false, place: 'bar' },
  { id: 'clear', label: 'Clear', title: 'Clear the measurements — Y', toggle: false, godot: false, place: 'more' },
  { id: 'sight', label: 'Sight', title: 'Sight-line overview (the selected unit, else the active player’s units) — L held', toggle: true, godot: false, place: 'more' },
  { id: 'vision', label: 'Vision', title: 'Vision map: what a unit can see — Shift+L', toggle: true, godot: false, place: 'more' },
  { id: 'probe', label: 'LoS', title: 'Line-of-sight probe: tap the board to see which models see that point — X held', toggle: true, godot: false, place: 'more' },
  { id: 'rings', label: 'Rings', title: 'Aura rings — A', toggle: true, godot: false, place: 'more' },
  { id: 'grid', label: 'Grid', title: '1" grid — G', toggle: true, godot: false, place: 'more' },
  { id: 'threat', label: 'Threat', title: 'Threat view: the enemy’s shooting and charge reach — Tab held', toggle: true, godot: false, place: 'more' },
  { id: 'hint', label: 'Hint', title: 'AI suggestion — K', toggle: false, godot: false, place: 'more' },
  { id: 'info', label: 'Info', title: 'Open the selected unit’s datasheet — I', toggle: true, godot: true, place: 'more' },
  { id: 'help', label: '?', title: 'Touch controls cheat sheet', toggle: true, godot: true, place: 'more' },
  { id: 'esc', label: 'Esc', title: 'Back / close / cancel', toggle: false, godot: true, place: 'more' },
];

export interface TouchToolbarState {
  collapsed: boolean;
  /** the toggles that are on */
  on: ReadonlySet<TouchToolId>;
  /** the AI suggestion is available (BoardUIOptions.aiData) */
  hint: boolean;
  /** the view's zoom (1 = the whole board) */
  zoom: number;
  /** the ⋯ panel is open */
  more: boolean;
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The toolbar strip (TouchInputAdapter._build_toolbar) up the board's bottom-right edge, and the ⋯ panel beside it
 * when open; collapsed, only ▴ is left (set_toolbar_collapsed). ⋯ is pressed while the panel is open, and marked
 * data-active while one of its tools is on.
 */
export function touchToolbarHtml(s: TouchToolbarState): string {
  const shown = TOUCH_TOOLS.filter((t) => t.id !== 'hint' || s.hint);
  const btn = (t: TouchTool): string => {
    const label = t.id === 'collapse' && s.collapsed ? '▴' : t.label;
    const on = t.id === 'more' ? s.more : s.on.has(t.id);
    const pressed = t.toggle ? ` aria-pressed="${on}"` : '';
    const active = t.id === 'more' ? ` data-active="${shown.some((m) => m.place === 'more' && s.on.has(m.id))}"` : '';
    const dis = t.id === 'zoom-out' && s.zoom <= MIN_ZOOM + 1e-6 ? ' disabled' : t.id === 'zoom-in' && s.zoom >= MAX_ZOOM - 1e-6 ? ' disabled' : '';
    return `<button type="button" data-tool="${t.id}" data-godot="${t.godot}" title="${esc(t.title)}"${pressed}${active}${dis}>${esc(label)}</button>`;
  };
  const bar = s.collapsed ? shown.filter((t) => t.id === 'collapse') : shown.filter((t) => t.place === 'bar');
  const more = !s.collapsed && s.more ? `<div class="board-touch-more">${shown.filter((t) => t.place === 'more').map(btn).join('')}</div>` : '';
  return `<div class="board-touch-toolbar" data-collapsed="${s.collapsed}" data-zoom="${s.zoom.toFixed(2)}">${more}<div class="board-touch-bar">${bar.map(btn).join('')}</div></div>`;
}

/** TOUCH_HELP_TEXT (TouchInputAdapter.gd:1012-1028), for the web board. */
export const TOUCH_HELP_LINES: readonly string[] = [
  '<b>Tap</b> — select a unit, press a button, pick a spot',
  '<b>Drag a model</b> — move it (select its unit first)',
  '<b>Two fingers</b> — drag to pan, pinch to zoom',
  '<b>One finger on empty board</b> — pan while zoomed in',
  '<b>+ / −</b> zoom   <b>Fit</b> whole board',
  '<b>Tape</b> measure (tap start, tap end)   <b>Clear</b> remove the lines',
  '<b>Sight</b> sight-line overview   <b>Vision</b> vision map   <b>LoS</b> tap the board: who sees that point',
  '<b>Rings</b> aura rings   <b>Grid</b> 1" grid   <b>Threat</b> enemy shooting / charge reach',
  '<b>⋯</b> the other tools   <b>Info</b> datasheet   <b>Hint</b> AI suggestion   <b>Esc</b> back / close   <b>▾</b> hide the toolbar',
];

export function touchHelpHtml(): string {
  return `<div class="board-touch-help" role="dialog" aria-label="Touch controls"><b>TOUCH CONTROLS</b><ul>${TOUCH_HELP_LINES.map((l) => `<li>${l}</li>`).join('')}</ul><button type="button" data-tool="help">Close</button></div>`;
}

/** The styles of the strip and the cheat sheet (injected once per document by BoardUI). */
/** The column kept free for the strip (the board's SVG is this much narrower while the strip is shown). */
export const TOOLBAR_COLUMN_PX = 48;

export const TOUCH_CSS = `
.board-touch-toolbar { position: absolute; right: 0; bottom: 4px; display: flex; flex-direction: row; align-items: flex-end; gap: 4px; z-index: 7; pointer-events: none; }
.board-touch-bar, .board-touch-more { display: flex; gap: 3px; padding: 3px; background: rgba(20,20,26,.72); border-radius: 9px; pointer-events: auto; }
.board-touch-bar { flex-direction: column; }
.board-touch-more { display: grid; grid-template-columns: repeat(3, auto); }
.board-touch-more button { width: auto; min-width: 52px; padding: 0 6px; }
.board-touch-toolbar button { box-sizing: border-box; margin: 0; width: 40px; height: 36px; padding: 0; font: 600 13px/1 system-ui, sans-serif; color: #eee; background: #3a3a44; border: 1px solid #555; border-radius: 7px; }
.board-touch-toolbar button[aria-pressed="true"] { background: #b8862e; color: #111; border-color: #e0b050; }
.board-touch-toolbar button[data-active="true"] { box-shadow: inset 0 -3px 0 #e0b050; }
.board-touch-toolbar button:disabled { opacity: .4; }
.board-touch-help { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%); width: min(92%, 520px); max-height: 80%; overflow: auto; padding: 14px; background: rgba(18,18,23,.96); color: #eee; border: 2px solid #d99a40; border-radius: 10px; z-index: 6; font: 14px/1.4 system-ui, sans-serif; }
.board-touch-help ul { margin: 8px 0; padding-left: 18px; }
.board-touch-help button { display: block; margin: 6px auto 0; min-width: 120px; height: 40px; }
`;

// ------------------------------------------------------------------ the camera (pinch / pan / + − / Fit)

/** Main's camera zoom limits for the web view: 1 = the whole board (Fit), up to 6x. */
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 6;
/** TouchInputAdapter._zoom_step / Main.zoom_camera_notch: one + / − press. */
export const ZOOM_STEP = 1.25;

/** The zoomed view: zoom (x the fit scale) and the board point at the element's top-left corner. */
export interface View {
  zoom: number;
  x: number;
  y: number;
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Screen px per board px: the fit scale ("meet" the whole board) times the zoom. */
export function viewScale(v: View, W: number, H: number, r: Rect): number {
  return Math.min(r.width / W, r.height / H) * v.zoom;
}

/** Keep the view on the board: an axis wider than the board is centred, else it stays within it. */
export function clampView(v: View, W: number, H: number, r: Rect): View {
  const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, v.zoom));
  const s = viewScale({ ...v, zoom }, W, H, r);
  const w = r.width / s;
  const h = r.height / s;
  const ax = (p: number, size: number, full: number): number => (size >= full ? (full - size) / 2 : Math.max(0, Math.min(full - size, p)));
  return { zoom, x: ax(v.x, w, W), y: ax(v.y, h, H) };
}

/** The board point under a client point. */
export function boardPointAt(v: View, W: number, H: number, r: Rect, c: { x: number; y: number }): { x: number; y: number } {
  const s = viewScale(v, W, H, r);
  return { x: v.x + (c.x - r.left) / s, y: v.y + (c.y - r.top) / s };
}

/** The view at `zoom` that puts board point b under client point c (a pinch keeps its anchor under the fingers). */
export function placeAt(b: { x: number; y: number }, c: { x: number; y: number }, zoom: number, W: number, H: number, r: Rect): View {
  const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
  const s = viewScale({ zoom: z, x: 0, y: 0 }, W, H, r);
  return clampView({ zoom: z, x: b.x - (c.x - r.left) / s, y: b.y - (c.y - r.top) / s }, W, H, r);
}

/** zoom_camera_notch: zoom by `factor` about client point c (the board point there stays put). */
export function zoomAbout(v: View, factor: number, c: { x: number; y: number }, W: number, H: number, r: Rect): View {
  return placeAt(boardPointAt(v, W, H, r, c), c, v.zoom * factor, W, H, r);
}

/** The SVG viewBox of a zoomed view (the element's own aspect, so the zoomed board fills it). */
export function viewBoxOf(v: View, W: number, H: number, r: Rect): [number, number, number, number] {
  const s = viewScale(v, W, H, r);
  return [v.x, v.y, r.width / s, r.height / s];
}

/** _begin_gesture's baseline: the two fingers' centroid and spread. */
export function twoFingers(a: { x: number; y: number }, b: { x: number; y: number }): { c: { x: number; y: number }; d: number } {
  return { c: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, d: Math.hypot(a.x - b.x, a.y - b.y) };
}
