// Terrain Setup (/terrain/): the live AR guide (WebXR immersive-ar: ARCore on Chrome for Android). Walk up to the
// table, tap three of its corners, and the layout is drawn on the real table at true size: every terrain area's
// outline, its walls as see-through "ghosts" at their real height (which way each L faces), the objectives (11e: the
// terrain area an objective's point is in IS the objective - tinted and ringed in gold), the deployment zones, the
// numbers of the 2D map. Step through the pieces (the focused one in the
// accent colour, the placed ones in green), mark each placed (the 2D checklist follows), see its tape measurements on
// the table, and read where the ring is in inches from the edges, to hold a tape measure to it. app.mjs loads this
// module when AR is tapped, so the 2D map never waits for it.
//
// The same AR as the Combat Calc's (calc/arview.mjs): a session with hit-test (dom-overlay and anchors when there),
// Three.js running the session's frames, the corners anchored so they follow ARCore's corrections, the overlay taps
// kept from the table ('beforexrselect'). The maths are pure and unit-tested: armap.mjs (the table from the taps:
// which edge they stand at, never mirrored, fitted through AR's scale error), arscene.mjs (what is drawn, the words),
// layout.mjs (the measurements).
//
// THE INTERFACE (app.mjs)
//   arSupported() -> Promise<boolean>: navigator.xr can run an 'immersive-ar' session here.
//   startARGuide({ layout, focus, placed, layers, units, onChange, onEnd }) -> Promise<state>: resolves once the
//     session runs (the state is window.__arg too, for tests), or throws (app.mjs shows the message in a sheet).
//     layout:   cardLayout(id) from layout.mjs (card inches);
//     focus:    the footprint number to start on, or null (every piece);
//     placed:   footprint numbers already marked placed;
//     layers:   { walls, measurements, objectives, zones } (booleans; any left out: walls and objectives on,
//               measurements and zones off);
//     units:    'in' | 'in8' | 'cm' (layout.mjs fmtLen);
//     onChange({ focus, placed }): the person changed the focus (a number, or null for every piece) or the placed
//               marks (the whole list) in AR; either key may be left out;
//     onEnd():  called once when the session ends (End AR, the system's back, or an error after it started).
//
// DRAWING. The layout is built in card inches ([X, height, Y]) inside one group whose matrix is armap's table
// matrix, so a piece is drawn where the card puts it and moves with the corners. Labels are sprites kept the same
// size on screen at any distance (sized from the camera's projection each frame, so the same on every phone).

import { WebGLRenderer, Scene, PerspectiveCamera, Group, Mesh, BufferGeometry, Float32BufferAttribute, MeshBasicMaterial, MeshStandardMaterial, Color, DoubleSide, HemisphereLight, DirectionalLight, Vector3, Sprite, SpriteMaterial, CanvasTexture, SRGBColorSpace, LineLoop, LineBasicMaterial } from '/js/vendor/three-calc.mjs';
import { tableFromTaps } from './armap.mjs';
import { triangulate, ribbon, ellipsePts, discTris, M_PER_IN } from '../calc/armath.mjs';
import { whereOnTable, anchorPoint, MARKER_R, UNITS } from './layout.mjs';
import { OBJECTIVE_RANGE } from '../calc/board.mjs';
import { isTerrainObjective, insetPoly } from './mapview.mjs';
import { LABEL_PX, tableLine, cornerPrompt, cornerDiagram, focusOrder, stepFocus, nextUnplaced, footprintAt, focusWords, pinnedPrompt, prismTris, dims, numberSpot, CARD_CORNERS, labelWorldHeight } from './arscene.mjs';

const log = (...a) => console.log('[terrain-ar]', ...a);
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const LAYERS = ['walls', 'measurements', 'objectives', 'zones'];

// colours (the app's: terrain.css)
const COL = {
  ink: '#f0efec', dark: '#141413', accent: '#4a95ee', accentFill: '#2f7fdc', done: '#2e9e5b',
  dense: '#f4f2ea', light: '#bdb9ac', obj: '#e3b23c', z1: '#2bb3a3', z2: '#e47b3f', ring: '#ffd23f',
};
/** Footprint outline widths (inches): FINE lines centred on the footprint's edge, so the line marks exactly where the
 *  piece's edge goes. (They were 0.24-0.36" with a 1.1" halo round the focused piece, which hid where its edge was.)
 *  The focused piece still stands out by its blue colour and its pulsing fill. */
export const OUTLINE_IN = { focus: 0.12, todo: 0.1, placed: 0.1 };

/** Whether this browser can run immersive AR (Chrome on Android with Google Play Services for AR). */
export async function arSupported() {
  try { return !!navigator.xr && await navigator.xr.isSessionSupported('immersive-ar'); } catch { return false; }
}

// ---------------------------------------------------------------------------------------------------------------
// Meshes (card inches inside the pinned group; the marks before the pin in inches too, scaled to metres)

/** Flat triangles (armath: [x, y, ...] in inches) lying at height y (inches). */
function flat(tris, color, alpha = 1, y = 0.02, order = 1) {
  const pos = new Float32Array((tris.length / 2) * 3);
  for (let i = 0, j = 0; i < tris.length; i += 2, j += 3) { pos[j] = tris[i]; pos[j + 1] = y; pos[j + 2] = tris[i + 1]; }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  const m = new Mesh(g, new MeshBasicMaterial({ color: new Color(color), transparent: alpha < 1, opacity: alpha, side: DoubleSide, depthWrite: false }));
  m.renderOrder = order;
  return m;
}
/** A strip from 0 to 1 along x, 1 wide across z: a line placed and stretched each frame (strip()). */
function unitStrip(color, alpha, order) {
  const m = flat([0, -0.5, 1, -0.5, 1, 0.5, 0, -0.5, 1, 0.5, 0, 0.5], color, alpha, 0, order);
  m.visible = false;
  return m;
}
/** Lay a unit strip from a to b ([x, z] in its parent's frame) at height y, `width` wide. */
function strip(m, a, b, width, y) {
  const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz);
  m.visible = L > 1e-6;
  if (!m.visible) return;
  m.position.set(a[0], y, a[1]);
  m.rotation.set(0, Math.atan2(-dz, dx), 0);
  m.scale.set(L, 1, width);
}
/** Empty a group, freeing its geometry and materials (the labels' textures are shared: freed at the end). */
function emptyGroup(g) {
  for (const o of [...g.children]) {
    g.remove(o);
    o.traverse((n) => { if (!n.isSprite) n.geometry?.dispose?.(); for (const m of [].concat(n.material ?? [])) m.dispose(); });
  }
}

// ---- labels: number badges, measurement pills, the anchors' 1 / 2
const texCache = new Map();
function labelTexture(kind, text, state) {
  const key = `${kind}|${state}|${text}`;
  if (texCache.has(key)) return texCache.get(key);
  const c = document.createElement('canvas'), g = c.getContext('2d');
  let aspect = 1;
  if (kind === 'pill') {
    const fs = 44, h = 74;
    g.font = `700 ${fs}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    const w = Math.ceil(g.measureText(text).width) + 52;
    c.width = w; c.height = h;
    g.font = `700 ${fs}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    g.beginPath(); g.roundRect(3, 3, w - 6, h - 6, (h - 6) / 2);
    g.fillStyle = state === 'focus' ? COL.accentFill : 'rgba(20, 20, 19, 0.9)'; g.fill();
    g.lineWidth = 5; g.strokeStyle = state === 'focus' ? '#ffffff' : 'rgba(240, 239, 236, 0.7)'; g.stroke();
    g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, w / 2, h / 2 + 2);
    aspect = w / h;
  } else {
    // a round badge: neutral (light, dark number), focus (accent), placed (green); 'pin' is an anchor's 1 / 2
    const s = 128;
    c.width = s; c.height = s;
    const fill = state === 'focus' || kind === 'pin' ? COL.accentFill : state === 'placed' ? COL.done : COL.ink;
    const ink = state === 'todo' && kind !== 'pin' ? COL.dark : '#ffffff';
    g.beginPath(); g.arc(64, 64, 60, 0, Math.PI * 2); g.fillStyle = state === 'todo' && kind !== 'pin' ? 'rgba(20, 20, 19, 0.92)' : '#ffffff'; g.fill();
    g.beginPath(); g.arc(64, 64, 51, 0, Math.PI * 2); g.fillStyle = fill; g.fill();
    g.fillStyle = ink; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `700 ${text.length > 1 ? 60 : 66}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    g.fillText(text, 64, 68);
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  const e = { tex, aspect };
  texCache.set(key, e);
  return e;
}

// ---------------------------------------------------------------------------------------------------------------
// The overlay (WebXR dom-overlay): instructions and readouts on top, the piece and the layers below
const ico = (body) => `<svg class="arg-ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${body}</svg>`;
const ICON = {
  walls: ico('<path d="M5 19.5V4.5h3.5v11.5h11v3.5z"/>'),
  measure: ico('<path d="M4 6.5v11M20 6.5v11M4.5 12h15M8 9l-3.5 3L8 15M16 9l3.5 3L16 15"/>'),
  objectives: ico('<circle cx="12" cy="12" r="8.5" stroke-dasharray="3.2 2.4"/><circle cx="12" cy="12" r="3.2"/>'),
  zones: ico('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8.5 5v14M15.5 5v14"/><path d="M4 6h4.5v12H4zM15.5 6H20v12h-4.5z" fill="currentColor" stroke="none" opacity=".3"/>'),
  corners: ico('<path d="M5 13.5a7.2 7.2 0 1 0 2.1-6.3L4.6 9.6"/><path d="M4.5 4.8v4.8h4.8"/>'),
  end: ico('<path d="M7 7l10 10M17 7 7 17"/>'),
  prev: ico('<path d="M14.5 6 8.5 12l6 6"/>'),
  next: ico('<path d="M9.5 6l6 6-6 6"/>'),
  check: ico('<path d="M5 12.5 9.5 17 19 7.5"/>'),
  all: ico('<rect x="4" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.2"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.2"/>'),
  where: ico('<circle cx="12" cy="12" r="6.5"/><path d="M12 2.5v5M12 16.5v5M2.5 12h5M16.5 12h5"/>'),
  turn: ico('<path d="M17.5 8.2A7 7 0 1 0 19 14"/><path d="M18.8 3.8v4.9h-4.9"/>'),
  warn: ico('<path d="M12 4.2 2.9 19.5h18.2z"/><path d="M12 10v4.6M12 17.1v.2"/>'),
};
function overlayHtml() {
  const tool = (id, icon, label, extra = '') => `<button class="arg-tool" id="${id}"${extra}>${icon}<span>${label}</span></button>`;
  return `<div class="arg-card arg-top" id="arg-top">
    <div class="arg-main">
      <div class="arg-big" id="arg-big"><span class="arg-where-ico" id="arg-where-ico" hidden>${ICON.where}</span><span id="arg-big-t">Find the table</span></div>
      <div class="arg-msg" id="arg-msg">Move the phone slowly over the table until the ring sits on it.</div>
      <div class="arg-sr" id="arg-live" role="status" aria-live="polite"></div>
      <div class="arg-info" id="arg-info" hidden><span class="arg-table" id="arg-table"></span><span class="arg-progress" id="arg-progress"></span>
        <button class="arg-chip" id="arg-flip" aria-label="Turn the layout 180 degrees">${ICON.turn}<span>Turn 180°</span></button></div>
      <ul class="arg-warn" id="arg-warn" hidden></ul>
    </div>
    <div class="arg-diag" id="arg-diag" aria-hidden="false"></div>
  </div>
  <div class="arg-card arg-bot" id="arg-bot">
    <div class="arg-focus" id="arg-focus" hidden>
      <button class="arg-ib" id="arg-prev" aria-label="Previous piece">${ICON.prev}</button>
      <div class="arg-ftxt"><div class="arg-ftitle"><span class="arg-badge" id="arg-fbadge" aria-hidden="true"></span><span id="arg-ftitle"></span></div>
        <div class="arg-fdetail" id="arg-fdetail"></div><div class="arg-flines" id="arg-flines"></div></div>
      <button class="arg-ib" id="arg-next" aria-label="Next piece">${ICON.next}</button>
      <div class="arg-acts"><button class="arg-btn arg-placed" id="arg-placed" aria-pressed="false">${ICON.check}<span>Placed</span></button>
        <button class="arg-btn" id="arg-all" aria-pressed="false" aria-label="Show every piece">${ICON.all}<span>All</span></button></div>
    </div>
    <div class="arg-tools" id="arg-tools" role="toolbar" aria-label="AR">
      ${tool('arg-l-walls', ICON.walls, 'Walls', ' aria-pressed="true"')}
      ${tool('arg-l-measurements', ICON.measure, 'Measure<span class="arg-long">ments</span>', ' aria-pressed="false"')}
      ${tool('arg-l-objectives', ICON.objectives, 'Objectives', ' aria-pressed="true"')}
      ${tool('arg-l-zones', ICON.zones, 'Zones', ' aria-pressed="false"')}
      <span class="arg-sep" id="arg-sep" aria-hidden="true"></span>
      ${tool('arg-redo', ICON.corners, 'Corners', ' aria-label="Tap the corners again"')}
      ${tool('arg-end', ICON.end, 'End AR')}
    </div>
  </div>`;
}
const OV_CSS = `
#arg-ov { display: none; position: fixed; inset: 0; z-index: 9999; pointer-events: none; color: #f0efec;
  font: 15px/1.35 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; -webkit-tap-highlight-color: transparent; -webkit-text-size-adjust: 100%; }
body.ar-on #arg-ov { display: block; }
body.ar-on > *:not(#arg-ov) { display: none !important; }
body.ar-on { background: transparent !important; }
#arg-ov *, #arg-ov *::before { box-sizing: border-box; }
#arg-ov [hidden] { display: none !important; }
#arg-ov .arg-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
#arg-ov .arg-card { position: absolute; left: 50%; transform: translateX(-50%); width: calc(100% - 16px); max-width: 1200px; pointer-events: auto;
  background: rgba(20, 20, 19, 0.8); -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
  border: 1px solid rgba(255, 255, 255, 0.13); border-radius: 14px; box-shadow: 0 8px 28px rgba(0, 0, 0, 0.35); }
#arg-ov .arg-top { top: calc(8px + env(safe-area-inset-top)); display: flex; gap: 12px; align-items: flex-start; padding: 10px 12px 11px 14px; }
#arg-ov .arg-main { flex: 1; min-width: 0; }
#arg-ov .arg-big { display: flex; align-items: center; gap: 8px; font-size: 20px; font-weight: 700; line-height: 1.25; letter-spacing: -0.005em; font-variant-numeric: tabular-nums; }
#arg-ov .arg-where-ico { display: inline-flex; color: ${COL.ring}; }
#arg-ov .arg-where-ico .arg-ico { width: 22px; height: 22px; stroke-width: 2; }
#arg-ov .arg-msg { margin-top: 3px; color: #c3c2b7; font-size: 14.5px; }
#arg-ov .arg-info { margin-top: 7px; padding-top: 7px; border-top: 1px solid rgba(255, 255, 255, 0.1); display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px;
  font-size: 13px; color: #c3c2b7; font-variant-numeric: tabular-nums; }
#arg-ov .arg-progress { color: #f0efec; font-weight: 600; }
#arg-ov .arg-warn { list-style: none; margin: 6px 0 0; padding: 0; display: grid; gap: 4px; font-size: 13px; color: #fab219; }
#arg-ov .arg-warn li { display: flex; gap: 6px; align-items: flex-start; }
#arg-ov .arg-warn .arg-ico { width: 16px; height: 16px; margin-top: 1px; }
#arg-ov .arg-diag svg { display: block; }
#arg-ov .arg-bot { bottom: calc(8px + env(safe-area-inset-bottom)); padding: 8px; display: flex; flex-direction: column; gap: 8px; }
#arg-ov button { font: inherit; color: inherit; cursor: pointer; margin: 0; -webkit-appearance: none; appearance: none; }
#arg-ov .arg-ib, #arg-ov .arg-btn, #arg-ov .arg-tool, #arg-ov .arg-chip {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 44px; min-width: 44px; padding: 0 14px;
  border-radius: 10px; border: 1px solid rgba(255, 255, 255, 0.16); background: rgba(255, 255, 255, 0.07); color: #f0efec; font-weight: 600; white-space: nowrap; }
#arg-ov .arg-ib { width: 44px; padding: 0; }
#arg-ov .arg-chip { min-height: 44px; padding: 0 12px; font-size: 13px; margin-left: auto; }
#arg-ov button:disabled { opacity: 0.38; cursor: default; }
#arg-ov button[aria-pressed="true"] { background: #2470cc; border-color: #2470cc; color: #ffffff; }
#arg-ov .arg-placed[aria-pressed="true"] { background: ${COL.done}; border-color: ${COL.done}; }
#arg-ov .arg-ico { width: 20px; height: 20px; flex: none; display: block; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
#arg-ov .arg-focus { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
#arg-ov .arg-ftxt { flex: 1 1 170px; min-width: 0; }
#arg-ov .arg-ftitle { display: flex; align-items: center; gap: 8px; font-size: 16px; font-weight: 700; line-height: 1.25; }
#arg-ov .arg-badge { display: inline-grid; place-items: center; flex: none; min-width: 26px; height: 26px; padding: 0 7px; border-radius: 13px;
  background: ${COL.accentFill}; color: #ffffff; font-size: 14px; font-weight: 700; font-variant-numeric: tabular-nums; }
#arg-ov .arg-badge.placed { background: ${COL.done}; }
#arg-ov .arg-badge.all { background: rgba(255, 255, 255, 0.14); padding: 0; width: 26px; }
#arg-ov .arg-badge .arg-ico { width: 15px; height: 15px; stroke-width: 2; }
#arg-ov .arg-fdetail { font-size: 13px; color: #c3c2b7; margin-top: 1px; }
#arg-ov .arg-flines { display: grid; gap: 2px; margin-top: 3px; font-size: 14px; font-variant-numeric: tabular-nums; }
#arg-ov .arg-fl { display: flex; align-items: center; gap: 6px; }
#arg-ov .arg-pin { display: inline-grid; place-items: center; flex: none; width: 18px; height: 18px; border-radius: 50%; background: ${COL.accentFill};
  color: #ffffff; font-size: 11px; font-weight: 700; }
#arg-ov .arg-acts { display: flex; gap: 8px; }
#arg-ov .arg-tools { display: flex; gap: 6px; }
#arg-ov .arg-tool { flex: 1 1 0; flex-direction: column; gap: 2px; min-height: 54px; padding: 5px 4px 4px; font-size: 11.5px; font-weight: 600; }
#arg-ov .arg-sep { width: 1px; flex: none; margin: 8px 2px; background: rgba(255, 255, 255, 0.16); }
#arg-ov .arg-end { color: #ffd9d6; }
#arg-ov .arg-d-table { fill: rgba(255, 255, 255, 0.06); stroke: rgba(255, 255, 255, 0.6); stroke-width: 1.5; }
#arg-ov .arg-d-edge { stroke: transparent; stroke-width: 3.5; stroke-linecap: round; }
#arg-ov .arg-d-edge.on { stroke: ${COL.done}; }
#arg-ov .arg-d-other { fill: rgba(255, 255, 255, 0.45); }
#arg-ov .arg-d-you { fill: ${COL.ring}; }
#arg-ov .arg-d-you-t { fill: #f0efec; font-size: 11.5px; font-weight: 700; text-anchor: middle; dominant-baseline: middle; }
#arg-ov .arg-d-c circle { stroke-width: 2; }
#arg-ov .arg-d-c text { font-size: 11px; font-weight: 700; text-anchor: middle; dominant-baseline: central; }
#arg-ov .arg-d-c.done circle { fill: ${COL.done}; stroke: #ffffff; }
#arg-ov .arg-d-c.done text, #arg-ov .arg-d-c.next text { fill: #ffffff; }
#arg-ov .arg-d-c.next circle { fill: #2470cc; stroke: #ffffff; }
#arg-ov .arg-d-c.todo circle { fill: #1f1f1d; stroke: rgba(255, 255, 255, 0.5); }
#arg-ov .arg-d-c.todo text { fill: #c3c2b7; }
#arg-ov .arg-d-c.next .arg-d-ring { fill: none; stroke: ${COL.accent}; stroke-width: 2.5; transform-box: fill-box; transform-origin: center; animation: arg-pulse 1.4s ease-out infinite; }
@keyframes arg-pulse { from { opacity: 0.95; transform: scale(0.7); } to { opacity: 0; transform: scale(1.45); } }
@media (prefers-reduced-motion: reduce) { #arg-ov .arg-d-c.next .arg-d-ring { animation: none; } }
@media (max-width: 560px) {
  #arg-ov .arg-acts { flex: 1 1 100%; }
  #arg-ov .arg-acts .arg-btn { flex: 1; }
  #arg-ov .arg-long { display: none; }
  #arg-ov .arg-diag svg { width: 112px; height: auto; }
  #arg-ov .arg-big { font-size: 18px; }
}
/* a narrow phone: the six tools share the row by the length of their names */
@media (max-width: 430px) {
  #arg-ov .arg-tools { gap: 4px; }
  #arg-ov .arg-tool { flex: 1 1 auto; min-width: 44px; padding: 5px 2px 4px; font-size: 11px; }
  #arg-ov .arg-sep { margin: 8px 1px; }
}
/* a wide tablet: the piece and the tools on one row (narrower: the tools on a row of their own, under the piece) */
@media (min-width: 1180px) {
  #arg-ov .arg-bot { flex-direction: row; align-items: center; gap: 10px; }
  #arg-ov .arg-focus { flex: 1 1 auto; flex-wrap: nowrap; min-width: 0; }
  #arg-ov .arg-tools { flex: 0 0 auto; }
  #arg-ov .arg-tool { flex: 0 0 auto; min-width: 66px; }
}
/* a phone held sideways: a shorter top card */
@media (orientation: landscape) and (max-height: 520px) {
  #arg-ov .arg-top { left: calc(8px + env(safe-area-inset-left)); right: calc(96px + env(safe-area-inset-right)); width: auto; max-width: none; transform: none;
    padding: 7px 10px 8px 12px; }
  #arg-ov .arg-big { font-size: 17px; }
  #arg-ov .arg-msg { font-size: 13.5px; }
  #arg-ov .arg-info { margin-top: 5px; padding-top: 5px; }
  #arg-ov .arg-diag svg { width: 96px; height: auto; }
  /* the bottom bar splits in two: the piece along the bottom, the tools in a column on the right (more table in view) */
  #arg-ov .arg-bot { display: contents; }
  #arg-ov .arg-focus, #arg-ov .arg-tools { position: absolute; background: rgba(20, 20, 19, 0.8); -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
    border: 1px solid rgba(255, 255, 255, 0.13); border-radius: 14px; box-shadow: 0 8px 28px rgba(0, 0, 0, 0.35); }
  #arg-ov .arg-focus { left: calc(8px + env(safe-area-inset-left)); right: calc(96px + env(safe-area-inset-right)); bottom: calc(8px + env(safe-area-inset-bottom));
    padding: 6px 8px; flex-wrap: nowrap; }
  #arg-ov .arg-ftxt { flex: 1 1 auto; }
  #arg-ov .arg-acts { flex: 0 0 auto; }
  #arg-ov .arg-tools { right: calc(8px + env(safe-area-inset-right)); bottom: calc(8px + env(safe-area-inset-bottom)); width: 80px; max-height: calc(100% - 16px);
    overflow-y: auto; flex-direction: column; gap: 4px; padding: 5px; }
  #arg-ov .arg-tool { flex: 0 0 auto; width: 100%; min-width: 0; min-height: 44px; padding: 3px 2px; font-size: 10.5px; }
  #arg-ov .arg-long { display: none; }
  #arg-ov .arg-sep { width: auto; height: 1px; margin: 2px 6px; }
}`;

function ensureOverlay() {
  if (!document.getElementById('arg-css')) {
    const st = document.createElement('style');
    st.id = 'arg-css';
    st.textContent = OV_CSS;
    document.head.appendChild(st);
  }
  let ov = document.getElementById('arg-ov');
  if (!ov) {
    ov = document.createElement('div');
    ov.id = 'arg-ov';
    document.body.appendChild(ov);
  }
  ov.innerHTML = overlayHtml();
  return ov;
}

// ---------------------------------------------------------------------------------------------------------------
/** Start the AR guide (see the header). */
export async function startARGuide({ layout, focus = null, placed = [], layers = {}, units = 'in', onChange = null, onEnd = null } = {}) {
  if (!layout || !Array.isArray(layout.footprints) || !layout.footprints.length) throw new Error('There is no layout to show in AR.');
  if (!navigator.xr?.requestSession) throw new Error('This browser cannot start an AR session.');
  let session;
  try {
    session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['hit-test'],
      optionalFeatures: ['dom-overlay', 'anchors'],
      domOverlay: { root: ensureOverlay() },
    });
  } catch (e) { document.getElementById('arg-ov')?.remove(); throw e; }
  const ov = document.getElementById('arg-ov');
  const order = focusOrder(layout);
  const S = {
    session, layout, order,
    units: UNITS.some(u => u.id === units) ? units : 'in',
    corners: [], table: null, flip: false, hit: null, where: null, ring: null, over: null,
    focus: order.includes(focus) ? focus : null,
    placed: new Set((Array.isArray(placed) ? placed : []).filter(n => order.includes(n))),
    layers: { walls: true, measurements: false, objectives: true, zones: false },
    dirty: true, frames: 0, sprites: [], drawn: null, notice: null, ended: false, failed: false,
  };
  for (const k of LAYERS) if (typeof layers?.[k] === 'boolean') S.layers[k] = layers[k];
  const report = (ch) => { try { onChange?.(ch); } catch (e) { console.error('[terrain-ar] onChange failed', e); } };
  document.body.classList.add('ar-on');
  log(`session started on ${layout.id}: features ${[...(session.enabledFeatures ?? [])].join(',') || '?'}; focus ${S.focus ?? 'all'}, ${S.placed.size} placed, layers ${LAYERS.filter(k => S.layers[k]).join('+') || 'none'}, units ${S.units}`);

  // ---- Three.js: the renderer runs the XR session; the layout sits in `root`, pinned by the corners
  let renderer = null, refSpace = null, hitSource = null;
  const scene = new Scene(), camera = new PerspectiveCamera(50, 1, 0.01, 50);
  scene.add(new HemisphereLight('#ffffff', '#5a5048', 2.2));
  const sun = new DirectionalLight('#fff4e0', 1.6); sun.position.set(0.4, 1, 0.3); scene.add(sun);
  const root = new Group(); root.matrixAutoUpdate = false; root.visible = false; scene.add(root);
  const groups = Object.fromEntries(['zones', 'table', 'footprints', 'objectives', 'dims', 'pins', 'walls', 'numbers', 'where'].map(k => { const g = new Group(); g.name = k; root.add(g); return [k, g]; }));
  // where the ring is: lines to the nearest short and long edges (laid each frame)
  const whereX = unitStrip(COL.ring, 0.9, 6), whereY = unitStrip(COL.ring, 0.9, 6);
  groups.where.add(whereX, whereY);
  // marks before the pin (world metres; built in inches): the ring where the table is found, the corners tapped, the
  // edge being measured from the last corner to the ring
  const inches = (...meshes) => { const g = new Group(); g.add(...meshes); g.scale.setScalar(M_PER_IN); g.visible = false; scene.add(g); return g; };
  const reticle = inches(flat(ribbon(ellipsePts(0, 0, 1.1, 1.1, 0, 48), 0.42, true), COL.dark, 0.45, 0, 30), flat(ribbon(ellipsePts(0, 0, 1.1, 1.1, 0, 48), 0.2, true), COL.ring, 1, 0, 31), flat(discTris(0, 0, 0.16), COL.ring, 1, 0, 31));
  const dots = [0, 1, 2].map(() => inches(flat(discTris(0, 0, 0.7), '#ffffff', 1, 0, 32), flat(discTris(0, 0, 0.5), COL.accentFill, 1, 0, 33)));
  const band = unitStrip('#ffffff', 0.85, 29); scene.add(band);

  // ---- the end (also when the session ends before the set-up is done)
  const endAll = () => {
    if (S.ended) return;
    S.ended = true;
    S.session = null;
    try {
      renderer?.setAnimationLoop(null);
      for (const c of S.corners) c.anchor?.delete?.();
      for (const g of [...Object.values(groups), reticle, ...dots]) emptyGroup(g);
      band.geometry.dispose(); band.material.dispose();
      for (const e of texCache.values()) e.tex.dispose();
      texCache.clear();
      renderer?.dispose();
    } catch (e) { console.error('[terrain-ar] clean-up failed', e); }
    document.body.classList.remove('ar-on');
    ov.remove();
    document.getElementById('arg-canvas')?.remove();
    log('session ended');
    if (!S.failed) { try { onEnd?.(); } catch (e) { console.error('[terrain-ar] onEnd failed', e); } }
  };
  session.addEventListener('end', endAll);

  try {
    const canvas = document.createElement('canvas');
    canvas.id = 'arg-canvas';
    canvas.style.display = 'none';
    document.body.appendChild(canvas);
    // (an XR-compatible context from the start: Three.js then does not wait on makeXRCompatible)
    const gl = canvas.getContext('webgl2', { xrCompatible: true, alpha: true, antialias: true }) ?? canvas.getContext('webgl', { xrCompatible: true, alpha: true, antialias: true });
    renderer = new WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true });
    // Three.js calls makeXRCompatible when the context does not say it is: a failure there is logged and AR carries on
    // (what a browser without an XR device answers; a real ARCore device has an XR context)
    const mx = gl.makeXRCompatible?.bind(gl);
    gl.makeXRCompatible = async () => { try { await mx?.(); } catch (e) { log('makeXRCompatible failed (carrying on)', e?.name ?? e); } };
    renderer.setClearColor(0x000000, 0);
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType('local');
    await renderer.xr.setSession(session);
    refSpace = renderer.xr.getReferenceSpace();
    hitSource = await session.requestHitTestSource({ space: await session.requestReferenceSpace('viewer') });
    if (S.ended) throw new Error('The AR session ended while it was starting.');
  } catch (e) {
    log('AR set-up failed', e);
    S.failed = true;
    if (!S.ended) { try { await session.end(); } catch { /* already ended */ } }
    endAll();
    throw e;
  }
  S.renderer = renderer;

  // ---- the table from the corners
  const pin = (announce = true) => {
    const [a, b, c] = S.corners.map(k => k.pos);
    const t = tableFromTaps(a, b, c, { flip: S.flip });
    if (!t) return false;
    S.table = t;
    root.matrix.fromArray(t.matrix);
    root.matrixWorldNeedsUpdate = true;
    if (announce) log(`table pinned: ${t.edge} edge (the card's ${t.near} edge${S.flip ? ', turned' : ''}), read as ${t.edgeIn.toFixed(1)}" x ${t.sideIn.toFixed(1)}" (${t.offPct.toFixed(1)}% off), third tap the far ${t.far} corner, corner ${t.far === 'left' ? 1 : 2} ${t.squareDeg.toFixed(1)}° off square, taps ${t.heightCm.toFixed(1)} cm apart in height; ${t.warnings.length} warning(s)`);
    return true;
  };
  const redoCorners = () => {
    for (const c of S.corners) c.anchor?.delete?.();
    S.corners = []; S.table = null; S.notice = null;
    log('corners: start again');
  };
  // (a screen reader hears the steps and the notices, not the readouts that change with every frame)
  let lastStep = '';
  const say = (text) => { const el = ov.querySelector('#arg-live'); if (el && text) el.textContent = text; };
  const notice = (text, ms = 4500) => { S.notice = { text, until: performance.now() + ms }; say(text); };

  // ---- focus and the placed marks (the app's checklist follows through onChange)
  const setFocus = (no, why) => {
    if (no === S.focus) return;
    S.focus = no;
    S.dirty = true;
    log(`focus: ${no ?? 'every piece'} (${why})`);
    report({ focus: no });
  };
  const togglePlaced = () => {
    const f = S.focus;
    if (f == null) return;
    let next = f;
    if (S.placed.has(f)) S.placed.delete(f);
    else { S.placed.add(f); next = nextUnplaced(order, [...S.placed], f); }
    const list = [...S.placed].sort((a, b) => a - b);
    log(`piece ${f} ${S.placed.has(f) ? 'placed' : 'not placed'}: ${list.length} of ${order.length}; focus ${next ?? 'every piece'}`);
    S.focus = next;
    S.dirty = true;
    report({ placed: list, focus: next });
  };

  // ---- the overlay's buttons (taps on the overlay do not reach the table)
  for (const el of ov.querySelectorAll('.arg-card')) el.addEventListener('beforexrselect', (e) => e.preventDefault());
  const $ = (id) => ov.querySelector(`#${id}`);
  const setText = (id, text) => { const el = $(id); if (el && el.textContent !== text) el.textContent = text; };
  const setHtml = (id, html) => { const el = $(id); if (el && el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; } };
  ov.addEventListener('click', (ev) => {
    const b = ev.target.closest('button');
    if (!b || S.ended || b.disabled) return;
    const id = b.id;
    if (id === 'arg-end') { log('End AR'); session.end(); return; }
    if (id === 'arg-redo') redoCorners();
    else if (id === 'arg-flip' && S.table) {
      S.flip = !S.flip;
      pin();
      notice('Turned 180°: the terrain stands in the same places; the piece numbers and the deployment zones swap over.');
    } else if (id === 'arg-prev') setFocus(stepFocus(order, S.focus, -1), 'previous');
    else if (id === 'arg-next') setFocus(stepFocus(order, S.focus, 1), 'next');
    else if (id === 'arg-all') {
      // every piece; again: back to the piece it left
      if (S.focus != null) { S.lastFocus = S.focus; setFocus(null, 'all'); } else setFocus(order.includes(S.lastFocus) ? S.lastFocus : stepFocus(order, null, 1), 'back from all');
    }
    else if (id === 'arg-placed') togglePlaced();
    else if (id.startsWith('arg-l-')) {
      const k = id.slice(6);
      if (k in S.layers) {
        S.layers[k] = !S.layers[k];
        // (a frame shows or hides a layer's group; the tapes are built again: the objectives' own come and go with them)
        if (k === 'measurements' || (k === 'objectives' && S.layers.measurements)) S.dirty = true;
        log(`layer ${k}: ${S.layers[k] ? 'on' : 'off'}`);
      }
    }
    drawUi();
    status();
  });

  // ---- taps on the table: the corners, then a piece to focus
  session.addEventListener('select', () => {
    const h = S.hit;
    if (!h || S.ended) return;
    if (!S.table) {
      const c = { pos: h.pos.slice(), anchor: null };
      S.corners.push(c);
      S.notice = null; // (a new corner answers the last notice)
      // anchored: the corner follows ARCore's corrections (a frame re-pins when it moves)
      try {
        h.result?.createAnchor?.()?.then((a) => { if (S.corners.includes(c) && !S.ended) c.anchor = a; else a?.delete?.(); }, (e) => log('anchor failed', e?.message ?? e));
      } catch (e) { log('anchor failed', e?.message ?? e); }
      log(`corner ${S.corners.length}: ${c.pos.map(v => v.toFixed(3)).join(', ')}`);
      if (S.corners.length === 3 && !pin()) {
        for (const k of S.corners) k.anchor?.delete?.();
        S.corners = [];
        notice('Those corners are too close together or in a line: tap the three corners again.', 6000);
        log('corners: not a table, start again');
      } else if (S.table?.far === 'left') notice('Your third tap was the far corner on your left: that works too.', 6000);
      drawUi();
      status();
      return;
    }
    const no = footprintAt(layout, S.table.toCard(h.pos));
    if (no != null && no !== S.focus) { setFocus(no, 'tap'); drawUi(); status(); }
  });

  // ---- what is on the table (card inches, [X, height, Y])
  const label = (kind, text, state, px, X, h, Y, order) => {
    const { tex, aspect } = labelTexture(kind, text, state);
    const s = new Sprite(new SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true, sizeAttenuation: false }));
    s.position.set(X, h, Y);
    s.renderOrder = order;
    s.userData = { kind, text, state, px, aspect };
    S.sprites.push(s);
    return s;
  };
  const build = () => {
    for (const [k, g] of Object.entries(groups)) if (k !== 'where') emptyGroup(g);
    S.sprites = [];
    S.pulse = null;
    const drawn = { footprints: new Map(), outlines: new Map(), walls: new Map(), numbers: new Map(), objectives: [], dims: [], pins: [] };
    // the table's edges
    groups.table.add(flat(ribbon(CARD_CORNERS, 0.3, true), '#ffffff', 0.9, 0.02, 2));
    // deployment zones (tinted)
    for (const z of layout.zones) {
      const c = (z.tint ?? z.player) === 1 ? COL.z1 : COL.z2; // (the Event Companion's red zone: layout.mjs, tint)
      groups.zones.add(flat(triangulate(z.poly), c, 0.2, 0.01, 1), flat(ribbon(z.poly, 0.22, true), c, 0.85, 0.015, 1));
    }
    // footprints: the focused one in the accent colour, placed ones green, the rest neutral; their walls; numbers
    for (const f of layout.footprints) {
      const st = f.no === S.focus ? 'focus' : S.placed.has(f.no) ? 'placed' : 'todo';
      const col = st === 'focus' ? COL.accent : st === 'placed' ? COL.done : COL.ink;
      const fill = flat(triangulate(f.poly), st === 'focus' ? COL.accentFill : col, st === 'focus' ? 0.3 : st === 'placed' ? 0.16 : 0.12, 0.03, 2);
      fill.userData = { no: f.no, poly: f.poly };
      groups.footprints.add(fill);
      drawn.footprints.set(f.no, fill);
      if (st === 'focus') S.pulse = fill.material;
      // a fine line on the footprint's exact edge (see OUTLINE_IN); no wide halo around the focused piece
      const outline = flat(ribbon(f.poly, OUTLINE_IN[st], true), col, st === 'todo' ? 0.9 : 1, 0.05, 3);
      outline.userData = { no: f.no, widthIn: OUTLINE_IN[st] };
      groups.footprints.add(outline);
      drawn.outlines.set(f.no, outline);
      for (const w of f.features) {
        const geo = new BufferGeometry();
        geo.setAttribute('position', new Float32BufferAttribute(prismTris(w.poly, w.heightIn || 1), 3));
        geo.computeVertexNormals();
        const dense = w.category === 'dense';
        const op = (st === 'focus' ? 0.72 : st === 'placed' ? 0.3 : 0.5) - (dense ? 0 : 0.06);
        const m = new Mesh(geo, new MeshStandardMaterial({ color: new Color(dense ? COL.dense : COL.light), transparent: true, opacity: op, roughness: 0.9, metalness: 0, depthWrite: false }));
        m.renderOrder = 8;
        m.userData = { id: w.id, no: f.no, kind: w.kind, poly: w.poly, heightIn: w.heightIn };
        const top = new BufferGeometry();
        top.setAttribute('position', new Float32BufferAttribute(w.poly.flatMap(p => [p[0], (w.heightIn || 1) + 0.01, p[1]]), 3));
        const edge = new LineLoop(top, new LineBasicMaterial({ color: new Color(st === 'focus' ? '#ffffff' : dense ? COL.dense : COL.light), transparent: true, opacity: st === 'placed' ? 0.45 : 0.9, depthWrite: false }));
        edge.renderOrder = 9;
        groups.walls.add(m, edge);
        drawn.walls.set(w.id, m);
      }
      const [X, Y] = numberSpot(f, layout.objectives);
      const n = label('badge', String(f.no), st, st === 'focus' ? LABEL_PX.badgeFocus : LABEL_PX.badge, X, 0.6, Y, st === 'focus' ? 22 : 20);
      groups.numbers.add(n);
      drawn.numbers.set(f.no, n);
    }
    // objectives (11e 14.01): a terrain objective IS its terrain area(s) - a model is in range while within it - so
    // the area is tinted and ringed inside its edge in the objective colour, with a small disc on the location point;
    // only an objective on no terrain area (14.01.01; none in the official layouts) is the 40 mm marker and its range
    for (const o of layout.objectives) {
      if (isTerrainObjective(o)) {
        for (const no of o.hostNos) {
          const fp = layout.footprints.find(x => x.no === no);
          if (fp) groups.objectives.add(flat(triangulate(fp.poly), COL.obj, 0.1, 0.04, 2), flat(ribbon(insetPoly(fp.poly, 0.55), 0.3, true), COL.obj, 0.9, 0.06, 4));
        }
        groups.objectives.add(flat(discTris(o.x, o.y, 0.5), COL.obj, 0.95, 0.07, 4), flat(discTris(o.x, o.y, 0.2), COL.dark, 0.9, 0.075, 4));
      } else {
        groups.objectives.add(flat(ribbon(ellipsePts(o.x, o.y, OBJECTIVE_RANGE, OBJECTIVE_RANGE, 0, 64), 0.14, true), COL.obj, 0.9, 0.06, 4));
        groups.objectives.add(flat(discTris(o.x, o.y, MARKER_R, MARKER_R, 0, 40), COL.obj, 0.95, 0.07, 4), flat(discTris(o.x, o.y, MARKER_R * 0.32), COL.dark, 0.9, 0.075, 4));
      }
      drawn.objectives.push(o.id);
    }
    // the focused piece's marked points (dots, numbered 1 and 2 when there are two) and, with Measurements, the tapes
    const f = layout.footprints.find(x => x.no === S.focus);
    if (f) {
      f.anchors.forEach((a, k) => {
        const [X, Y] = anchorPoint(a);
        groups.pins.add(flat(discTris(X, Y, 0.55), '#ffffff', 1, 0.1, 6), flat(discTris(X, Y, 0.4), COL.accentFill, 1, 0.11, 6));
        if (f.anchors.length > 1) {
          const dx = X - f.centroid[0], dy = Y - f.centroid[1], l = Math.hypot(dx, dy) || 1;
          const p = label('pin', String(k + 1), 'focus', LABEL_PX.pin, X + (dx / l) * 1.6, 0.4, Y + (dy / l) * 1.6, 23);
          groups.pins.add(p);
          drawn.pins.push(p);
        }
      });
    }
    for (const d of S.layers.measurements ? dims(layout, { focus: S.focus, all: true, objectives: S.layers.objectives, units: S.units }) : []) {
      const sel = !!d.sel, w = sel ? 0.16 : 0.08;
      groups.dims.add(flat(ribbon([d.from, d.to], w), sel ? COL.accent : COL.ink, sel ? 1 : 0.75, 0.08, 5));
      const tick = d.axis === 'x' ? [[d.to[0], d.to[1] - 0.7], [d.to[0], d.to[1] + 0.7]] : [[d.to[0] - 0.7, d.to[1]], [d.to[0] + 0.7, d.to[1]]];
      groups.dims.add(flat(ribbon(tick, w), sel ? COL.accent : COL.ink, sel ? 1 : 0.75, 0.08, 5));
      const s = label('pill', d.text, sel ? 'focus' : 'todo', sel ? LABEL_PX.pillFocus : LABEL_PX.pill, d.at[0], 0.5, d.at[1], sel ? 25 : 21);
      groups.dims.add(s);
      drawn.dims.push({ text: d.text, axis: d.axis, edge: d.edge, d: d.d, sel, owners: d.owners, anchor: d.anchor, sprite: s });
    }
    S.drawn = drawn;
    S.dirty = false;
  };

  // ---- the overlay's words and buttons. (Called from the frame loop every 100 ms: only what changed is written, so an
  // idle overlay costs no DOM work.)
  let diagShown = -1;
  const hide = (id, h) => { const el = $(id); if (el && el.hidden !== h) el.hidden = h; };
  const attr = (id, name, value) => { const el = $(id); if (el && el.getAttribute(name) !== value) el.setAttribute(name, value); };
  const disable = (id, d) => { const el = $(id); if (el && el.disabled !== d) el.disabled = d; };
  const klass = (id, c) => { const el = $(id); if (el && el.className !== c) el.className = c; };
  const drawUi = () => {
    const pinned = !!S.table;
    hide('arg-focus', !pinned);
    hide('arg-info', !pinned);
    hide('arg-diag', pinned);
    for (const k of LAYERS) { hide(`arg-l-${k}`, !pinned); attr(`arg-l-${k}`, 'aria-pressed', String(S.layers[k])); }
    hide('arg-sep', !pinned);
    hide('arg-redo', !pinned && !S.corners.length);
    if (!pinned) {
      if (diagShown !== S.corners.length) { $('arg-diag').innerHTML = cornerDiagram(S.corners.length); diagShown = S.corners.length; }
      setHtml('arg-warn', '');
      hide('arg-warn', true);
      return;
    }
    diagShown = -1;
    const t = S.table, N = order.length, nDone = S.placed.size;
    setText('arg-table', tableLine(t));
    setText('arg-progress', `${nDone} of ${N} placed`);
    // (the far corner on the left works too: said once as a notice, see pin(); the warnings are only real problems)
    setHtml('arg-warn', t.warnings.map(w => `<li>${ICON.warn}<span>${esc(w)}</span></li>`).join(''));
    hide('arg-warn', !t.warnings.length);
    // the focused piece
    const words = focusWords(layout, S.focus, { near: t.near, units: S.units, placed: [...S.placed] });
    setHtml('arg-fbadge', S.focus == null ? ICON.all : esc(String(S.focus)));
    klass('arg-fbadge', `arg-badge${S.focus == null ? ' all' : S.placed.has(S.focus) ? ' placed' : ''}`);
    setText('arg-ftitle', words.title);
    setText('arg-fdetail', words.detail);
    setHtml('arg-flines', words.lines.map(l => `<div class="arg-fl">${l.pin ? `<span class="arg-pin">${l.pin}</span>` : ''}<span>${esc(l.text)}</span></div>`).join(''));
    const i = order.indexOf(S.focus);
    disable('arg-prev', i === 0);
    disable('arg-next', i === order.length - 1);
    disable('arg-placed', S.focus == null);
    attr('arg-placed', 'aria-pressed', String(S.focus != null && S.placed.has(S.focus)));
    attr('arg-placed', 'aria-label', S.focus == null ? 'Placed' : S.placed.has(S.focus) ? `Piece ${S.focus} is placed: tap to unmark it` : `Mark piece ${S.focus} as placed`);
    attr('arg-all', 'aria-pressed', String(S.focus == null));
  };
  const status = () => {
    if (S.notice && performance.now() > S.notice.until) S.notice = null;
    const n = S.corners.length;
    let big, msg;
    if (!S.table) {
      const prev = n ? S.corners[n - 1].pos : null;
      const fromPrevIn = prev && S.hit ? Math.hypot(S.hit.pos[0] - prev[0], S.hit.pos[2] - prev[2]) / M_PER_IN : null;
      ({ big, msg } = cornerPrompt(n, { hit: !!S.hit, fromPrevIn, units: S.units }));
    } else ({ big, msg } = pinnedPrompt(layout, { where: S.where, over: S.over, focus: S.focus, near: S.table.near, units: S.units }));
    $('arg-where-ico').hidden = !(S.table && S.where?.inside);
    setText('arg-big-t', big);
    const stepNow = S.table ? tableLine(S.table) : big;
    if (stepNow !== lastStep) { lastStep = stepNow; say(stepNow); }
    setText('arg-msg', S.notice?.text ?? msg);
  };

  // ---- labels: the same size on screen (CSS px) at any distance, from the camera's projection
  const sizeLabels = () => {
    const cam = renderer.xr.getCamera()?.cameras?.[0];
    const k = labelWorldHeight(1, cam?.projectionMatrix?.elements?.[5] ?? 0, window.innerHeight || 0);
    if (!k) return;
    const m = root.matrix.elements, lx = Math.hypot(m[0], m[1], m[2]) || M_PER_IN, ly = Math.hypot(m[4], m[5], m[6]) || M_PER_IN;
    for (const s of S.sprites) { const h = s.userData.px * k; s.scale.set((h * s.userData.aspect) / lx, h / ly, 1); }
  };

  // ---- frames (Three.js calls this with the XR frame)
  const reduceMotion = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  let lastUi = 0;
  renderer.setAnimationLoop((t, xf) => {
    if (S.ended || !xf) return;
    const hits = hitSource ? xf.getHitTestResults(hitSource) : [];
    const p = hits.length ? hits[0].getPose(refSpace)?.transform.position : null;
    S.hit = p ? { pos: [p.x, p.y, p.z], result: hits[0] } : null;
    // anchored corners follow ARCore's corrections: pin again when they move
    let moved = false;
    for (const c of S.corners) {
      if (!c.anchor) continue;
      const q = xf.getPose(c.anchor.anchorSpace, refSpace)?.transform.position;
      if (q && Math.hypot(q.x - c.pos[0], q.y - c.pos[1], q.z - c.pos[2]) > 0.0005) { c.pos = [q.x, q.y, q.z]; moved = true; }
    }
    if (S.table && moved) pin(false);
    // where the ring is on the table
    if (S.table && S.hit) {
      S.ring = S.table.toCard(S.hit.pos);
      S.where = whereOnTable(S.ring);
      S.over = S.where.inside ? footprintAt(layout, S.ring) : null;
    } else { S.ring = null; S.where = null; S.over = null; }
    if (S.dirty) build();
    root.visible = !!S.table;
    for (const k of LAYERS) groups[k === 'measurements' ? 'dims' : k].visible = S.layers[k];
    if (S.ring && S.where.inside) {
      const [X, Y] = S.ring, ex = S.where.x.edge === 'left' ? 0 : CARD_CORNERS[1][0], ey = S.where.y.edge === 'top' ? 0 : CARD_CORNERS[2][1];
      strip(whereX, [X, Y], [ex, Y], 0.12, 0.09);
      strip(whereY, [X, Y], [X, ey], 0.12, 0.09);
    } else { whereX.visible = false; whereY.visible = false; }
    // marks: the ring; before the pin the corners tapped and the edge being measured
    reticle.visible = !!S.hit;
    if (S.hit) reticle.position.set(S.hit.pos[0], S.hit.pos[1] + 0.002, S.hit.pos[2]);
    dots.forEach((g, i) => { const c = S.corners[i]; g.visible = !S.table && !!c; if (c) g.position.set(c.pos[0], c.pos[1] + 0.002, c.pos[2]); });
    const last = !S.table && S.corners.length ? S.corners[S.corners.length - 1].pos : null;
    if (last && S.hit) { strip(band, [last[0], last[2]], [S.hit.pos[0], S.hit.pos[2]], 0.2 * M_PER_IN, 0); band.position.y = (last[1] + S.hit.pos[1]) / 2 + 0.0015; } else band.visible = false;
    // the focused piece breathes
    if (S.pulse) S.pulse.opacity = reduceMotion ? 0.3 : 0.22 + 0.12 * (0.5 + 0.5 * Math.sin(t / 320));
    sizeLabels();
    renderer.render(scene, camera);
    S.frames++;
    if (t - lastUi > 100) { drawUi(); status(); lastUi = t; }
  });

  // ---- for tests: where a drawn piece is in the world, through the scene's own transforms
  const v = new Vector3();
  const worldOf = (obj, poly, h = 0) => { obj.updateWorldMatrix(true, false); return poly.map(([X, Y]) => v.set(X, h, Y).applyMatrix4(obj.matrixWorld).toArray()); };
  S.footprintWorld = (no) => { const m = S.drawn?.footprints.get(no); return m ? worldOf(m, m.userData.poly) : null; };
  S.featureWorld = (id) => { const m = S.drawn?.walls.get(id); return m ? worldOf(m, m.userData.poly) : null; };
  S.labels = (kind) => S.sprites.filter(s => s.userData.kind === kind && s.parent?.visible !== false && s.parent?.parent?.visible !== false).map(s => s.userData.text);

  drawUi();
  status();
  window.__arg = S; // for tests
  log('ready: tap three corners of the table');
  return S;
}
