// Terrain Setup (/terrain/): walk up to a table, pick both Force Dispositions and the layout, and the app shows where
// every terrain piece goes, with the tape measurements from the table edges to double-check each one. Nothing else.
//
// Three steps (the header's Matchup › Layout › Set up, which doubles as navigation back):
//   1. Matchup: your Force Disposition and your opponent's (the five, as large options).
//   2. Layout: the pairing's three official layouts (A, B, C) with a mini-map and the deployment map's name.
//   3. Set up: the map drawn upright, as the layout's page in the Event Companion (44" across, 60" down), with every
//      terrain area numbered and its walls drawn; the selected piece's measurements (or every piece's, with
//      Measurements on); a close-up of the selected piece; a checklist to tick each piece off as it is placed; Print
//      for a sheet per table; AR (arguide.mjs).
//
// Screens: a portrait screen (a phone, a tablet held upright) has the map on top, as wide as the screen and no taller
// than it, the checklist under it; a landscape one (a tablet, a desktop, a phone held sideways) the map on the left,
// as tall as the screen, the checklist beside it. A panel wide enough has the selected piece's card and the checklist
// side by side (.split).
//
// Address: #/<yourDisp>/<oppDisp>/<A|B|C> opens a set-up directly (#/<you>/<opp> the layouts, #/ the matchup); a bad
// address falls back to the matchup. Back / forward follow the steps. Saved on this device (localStorage, robust to
// private mode and to corrupt data): the last set-up (opened again on the next visit), the toolbar choices, and the
// placed marks of each layout.
//
// Geometry and measurements come from layout.mjs (pure, tested); the drawing from mapview.mjs (pure, tested).

import { DISPOSITIONS, dispositionName, layoutOptions, cardLayout, fmtLen, UNITS, anchorPoint, readingOrder } from './layout.mjs';
import { mapSvg, mapWidthPx, closeUpView, PAD_PX, isTerrainObjective } from './mapview.mjs';
import { TERRAIN_VERSION } from './version.mjs';
import { LAYOUTS_SOURCE } from '@w40k/data/rulesnote';

const log = (...a) => console.log('[terrain]', ...a);
const LS_KEY = 'w40k_terrain_v1';
const LETTERS = ['A', 'B', 'C'];
const DISP_IDS = DISPOSITIONS.map(d => d.id);
const UNIT_IDS = UNITS.map(u => u.id);
const UNIT_SHORT = { in: '0.1"', in8: '⅛"', cm: 'cm' };
const UNIT_NAME = { in: 'in (0.1")', in8: 'in (⅛")', cm: 'cm' };
// (the map is portrait: on a landscape screen it is as tall as the screen, beside the checklist; on a portrait one, as
// wide as the screen, above it. terrain.css has the same media queries)
const TWO_COL = '(orientation: landscape) and (min-width: 640px)';
const SHORT = '(orientation: landscape) and (max-height: 520px)'; // a phone held sideways
const CLOSEUP_PAD = 14;
// the printed map is drawn at the size it prints (A4 held upright, 238 mm tall: terrain.css), so its labels and numbers
// print at their own size (7.5-8.3 pt), not scaled down
const PRINT_MAP_PX = 674;
const SHORT_PAD = 18; // the map's margin (for the edge lengths) on a phone held sideways
const SHORT_CARD_MIN = 320; // ...and the narrowest the selected piece's column gets there
const PANEL_MIN = 340; // the narrowest the checklist's column gets beside the map (a tablet, a desktop)
const SPLIT_MIN = 600; // from this wide, the panel has the selected piece's card beside the checklist
const CARD_STICKY_MAX = 0.45; // above the checklist (not split), the card stays in view only up to this much of the screen
const MAP_MIN = 240; // the narrowest map (px), where the height allows it
const MAP_FLOOR = 160; // ...and where it does not (a very short window): smaller than this it is not a map

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// How to measure: the checklist's details and the sheet the map's orientation line opens (the printed key says it short)
const ORIENT = 'Drawn as in the Event Companion: the 44" edges at top and bottom.';
const HOWTO = [
  'The map is drawn upright, as in the Event Companion: its top and bottom are the table\'s short (44") edges, its left and right the long (60") edges. Stand at either short edge and it is the bottom of the map; left and right are then as you see them. Every layout is the same turned 180°, so either short edge works: piece 1 and piece 16 (2 and 15, and so on) are the same piece, and only the deployment zones swap over.',
  'Every distance is square to the nearest table edge: "from left" and "from right" from a long (60") edge, "from top" and "from bottom" from a short (44") edge.',
  'A rectangle square to the table has one marked corner. Every other piece (a turned one, and every trapezoid) has two marked points, 1 and 2, at the ends of one side: put that side on both points, with the piece on the side the close-up shows.',
  'Objectives are terrain objectives (11th edition): the terrain area an objective\'s point is in IS the objective, and a model is in range of it while it is within that area. The point is measured like a piece; a token on it is only a reminder.',
];
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const twoCol = () => window.matchMedia?.(TWO_COL).matches ?? false;
const shortScreen = () => window.matchMedia?.(SHORT).matches ?? false;
/** The panel has the selected piece's card beside the checklist (mapWidth decides, terrain.css lays it out). */
const isSplit = () => !!document.querySelector('.setup-grid.split');

// ---------------------------------------------------------------------------------------------------------------
// Icons (inline SVG, stroke = currentColor; no emoji in the chrome)
const svgIco = (body, cls = 'ico') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${body}</svg>`;
const ICON = {
  measure: svgIco('<path d="M4 6.5v11M20 6.5v11M4.5 12h15M8 9l-3.5 3L8 15M16 9l3.5 3L16 15"/>'),
  zones: svgIco('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8.5 5v14M15.5 5v14"/><path d="M4 6h4.5v12H4zM15.5 6H20v12h-4.5z" fill="currentColor" stroke="none" opacity=".3"/>'),
  objectives: svgIco('<circle cx="12" cy="12" r="8.5" stroke-dasharray="3.2 2.4"/><circle cx="12" cy="12" r="3.2"/>'),
  ar: svgIco('<path d="M12 3 4.5 7.25v9.5L12 21l7.5-4.25v-9.5z"/><path d="M4.5 7.25 12 11.5l7.5-4.25M12 11.5V21"/>'),
  print: svgIco('<path d="M7 9V3.5h10V9"/><rect x="3.5" y="9" width="17" height="8" rx="2"/><path d="M7 14h10v6.5H7z"/>'),
  prev: svgIco('<path d="M14.5 6 8.5 12l6 6"/>'),
  next: svgIco('<path d="M9.5 6l6 6-6 6"/>'),
  check: svgIco('<path d="M5 12.5 9.5 17 19 7.5"/>'),
  info: svgIco('<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6v.2"/>'),
  marker: '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="6" fill="currentColor" opacity=".35"/><circle cx="8" cy="8" r="2.6" fill="currentColor"/></svg>',
};
const BRAND = `<svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true" focusable="false"><rect width="32" height="32" rx="8" fill="var(--accent-fill)"/>`
  + `<rect x="5.5" y="8.5" width="21" height="15" rx="1.5" fill="none" stroke="#fff" stroke-width="1.6" opacity=".9"/>`
  + `<path d="M9.5 12h6v1.6h-4.4V18H9.5z" fill="#fff"/><path d="M22.5 20h-6v-1.6h4.4V14h1.6z" fill="#fff" opacity=".6"/></svg>`;

// ---------------------------------------------------------------------------------------------------------------
// Saved on this device
function blankStore() {
  return { v: 1, last: null, prefs: { measure: false, zones: true, objectives: true, units: 'in' }, placed: {} };
}
/** Whatever was read back (old, partial, edited by hand, corrupt) -> a clean store. */
function cleanStore(raw) {
  const s = blankStore();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return s;
  const l = raw.last;
  if (l && DISP_IDS.includes(l.a) && DISP_IDS.includes(l.b) && LETTERS.includes(l.letter)) s.last = { a: l.a, b: l.b, letter: l.letter };
  const p = raw.prefs && typeof raw.prefs === 'object' ? raw.prefs : {};
  for (const k of ['measure', 'zones', 'objectives']) if (typeof p[k] === 'boolean') s.prefs[k] = p[k];
  if (UNIT_IDS.includes(p.units)) s.prefs.units = p.units;
  if (raw.placed && typeof raw.placed === 'object') {
    for (const [id, v] of Object.entries(raw.placed)) {
      if (!/^[a-z_]+_\d$/.test(id) || !v || typeof v !== 'object') continue;
      const f = Array.isArray(v.f) ? v.f.filter(n => Number.isInteger(n) && n > 0 && n < 100) : [];
      const o = Array.isArray(v.o) ? v.o.filter(x => typeof x === 'string' && x.length < 60) : [];
      if (f.length || o.length) s.placed[id] = { f: [...new Set(f)].sort((a, b) => a - b), o: [...new Set(o)] };
    }
  }
  return s;
}
function loadStore() {
  try {
    const t = localStorage.getItem(LS_KEY);
    return cleanStore(t ? JSON.parse(t) : null);
  } catch (e) {
    log(`saved data unreadable (${e?.message ?? e}): starting fresh`);
    return blankStore();
  }
}
function saveStore() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(store)); } catch { /* private mode or full: carry on unsaved */ }
}
const store = loadStore();
const prefs = store.prefs;
const placedOf = (id) => (store.placed[id] ??= { f: [], o: [] });

// ---------------------------------------------------------------------------------------------------------------
// State
const S = {
  screen: 'matchup',
  a: store.last?.a ?? null,     // your Force Disposition
  b: store.last?.b ?? null,     // your opponent's
  letter: store.last?.letter ?? null,
  opt: null,                    // layoutOptions() entry of the set-up
  layout: null,                 // cardLayout() of the set-up
  sel: null,                    // the selected piece: a footprint number or an objective id
  ar: false,                    // an AR session is running
  arBusy: false,                // AR is loading (its button stays focusable: a sheet then returns focus to it)
  stale: false,                 // a newer version took over this page (sw.js): AR reloads into it first
  badLink: null,                // an address this app does not know, to say so on the matchup
  more: null,                   // the selected piece's "How to place it" details: open (true / false), or null (auto)
};
const missionsOf = (a, b) => layoutOptions(a, b)[0]?.missions ?? { A: '', B: '' };
const orderOf = (L) => [...L.footprints.map(f => f.no), ...objectivesOf(L).map(o => o.id)];
/** The objectives in reading order, as the terrain areas are numbered (layout.mjs, readingOrder): down the map, each
 *  row left to right. */
const objectivesOf = (L) => readingOrder(L.objectives, o => [o.x, o.y]);
const itemOf = (key) => (typeof key === 'number' ? S.layout?.footprints.find(f => f.no === key) : S.layout?.objectives.find(o => o.id === key)) ?? null;

// ---------------------------------------------------------------------------------------------------------------
// Address (#/you/opp/letter) and history
function parseHash(hash) {
  const h = String(hash ?? '').replace(/^#\/?/, '').replace(/\/+$/, '');
  if (!h) return { screen: 'matchup' };
  let parts;
  try { parts = h.split('/').map(p => decodeURIComponent(p)); } catch { return { screen: 'matchup', bad: true }; }
  const [a, b, l] = parts;
  if (parts.length >= 2 && parts.length <= 3 && DISP_IDS.includes(a) && DISP_IDS.includes(b)) {
    if (parts.length === 2) return { screen: 'layout', a, b };
    if (LETTERS.includes(String(l).toUpperCase())) return { screen: 'setup', a, b, letter: String(l).toUpperCase() };
  }
  return { screen: 'matchup', bad: true };
}
const hashFor = (screen) => (screen === 'setup' ? `#/${S.a}/${S.b}/${S.letter}` : screen === 'layout' ? `#/${S.a}/${S.b}` : '#/');
function go(screen) {
  const h = hashFor(screen);
  if (location.hash === h) route();
  else location.hash = h; // (hashchange -> route)
}
function route() {
  const r = parseHash(location.hash);
  if (r.bad) {
    log(`not an address this app knows (${location.hash}): the matchup`);
    S.badLink = location.hash;
    history.replaceState(null, '', '#/');
  }
  if (r.a) {
    if (r.a !== S.a || r.b !== S.b) S.letter = null;
    S.a = r.a; S.b = r.b;
  }
  if (r.screen === 'setup') {
    S.letter = r.letter;
    const canon = hashFor('setup');
    if (location.hash !== canon) history.replaceState(null, '', canon);
  }
  show(r.screen);
}

// ---------------------------------------------------------------------------------------------------------------
// The frame: header (the steps), the screen, the footer, one sheet (dialog)
const appEl = document.getElementById('app');
appEl.innerHTML = `
  <header class="top"><div class="top-in">
    <a class="brand" href="#/" aria-label="Terrain Setup: back to the matchup">${BRAND}<span class="brand-name">Terrain Setup</span></a>
    <nav class="steps" aria-label="Steps">
      <button class="step" data-step="matchup">Matchup</button><span class="step-sep" aria-hidden="true">›</span>
      <button class="step" data-step="layout">Layout</button><span class="step-sep" aria-hidden="true">›</span>
      <button class="step" data-step="setup">Set up</button>
    </nav>
  </div></header>
  <main id="main" class="screen"></main>
  <footer class="foot"><div class="foot-in">
    <span>Terrain Setup <span class="tnum" id="version">${esc(TERRAIN_VERSION)}</span></span>
    <span>Warhammer 40,000 11th edition · layouts from the ${esc(LAYOUTS_SOURCE.version)} (${esc(LAYOUTS_SOURCE.date)})</span>
    <a href="/calc/">Combat Calc</a>
  </div></footer>
  <dialog id="sheet" class="sheet"></dialog>`;
const main = $('#main');
$('.steps').addEventListener('click', (e) => {
  const b = e.target.closest('.step');
  if (b && !b.disabled) go(b.dataset.step);
});

function renderSteps() {
  const can = { matchup: true, layout: !!(S.a && S.b), setup: !!(S.a && S.b && S.letter) };
  for (const b of $$('.step')) {
    b.disabled = !can[b.dataset.step];
    if (S.screen === b.dataset.step) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
  }
}

let mapObserver = null, cardObserver = null;
// (the last tap or key press: a screen change soon after it was the person's, and moves the focus to the new heading)
let lastInput = -1e9;
for (const t of ['pointerdown', 'keydown']) window.addEventListener(t, () => { lastInput = performance.now(); }, { capture: true });
function show(screen) {
  if (screen === 'layout' && !(S.a && S.b)) screen = 'matchup';
  if (screen === 'setup' && !openLayout()) screen = S.a && S.b ? 'layout' : 'matchup';
  const changed = S.screen !== screen;
  S.screen = screen;
  mapObserver?.disconnect(); mapObserver = null;
  cardObserver?.disconnect(); cardObserver = null;
  document.body.classList.toggle('on-setup', screen === 'setup');
  renderSteps();
  if (screen === 'matchup') renderMatchup();
  else if (screen === 'layout') renderLayouts();
  else renderSetup();
  if (changed) window.scrollTo(0, 0);
  document.title = screen === 'setup' ? `Layout ${S.letter} · ${dispositionName(S.a)} vs ${dispositionName(S.b)} – Terrain Setup` : 'Terrain Setup – Warhammer 40,000';
  // a new screen replaces the old one: the focus goes to its heading, not back to the top of the page
  if (changed && performance.now() - lastInput < 2000) main.querySelector('h1')?.focus({ preventScroll: true });
}

// ---------------------------------------------------------------------------------------------------------------
// 1. Matchup
function renderMatchup() {
  main.className = 'screen screen-matchup';
  const m = S.a && S.b ? missionsOf(S.a, S.b) : null;
  const group = (side, title, cur, mission) => `
    <section aria-labelledby="h-${side}">
      <h2 class="label" id="h-${side}">${title}</h2>
      <div class="opts" role="group" aria-labelledby="h-${side}">
        ${DISPOSITIONS.map(d => `<button class="opt" data-side="${side}" data-disp="${esc(d.id)}" aria-pressed="${d.id === cur}">
          <span class="radio" aria-hidden="true"></span>
          <span class="opt-text"><span class="opt-name">${esc(d.name)}</span>${d.id === cur && mission ? `<span class="opt-sub mission"><span class="k">Primary mission:</span> ${esc(mission)}</span>` : ''}</span>
        </button>`).join('')}
      </div>
    </section>`;
  const bad = S.badLink ? `<p class="note bad-link" id="bad-link" role="status"><b>That link is not a set-up this app knows</b> (${esc(S.badLink.slice(0, 80))}): pick the matchup here.</p>` : '';
  main.innerHTML = `<div class="wrap">
    <div class="screen-head">
      ${bad}
      <h1 tabindex="-1">Set up the terrain</h1>
      <p class="lede">Pick both Force Dispositions, then the layout. The map shows where every terrain area goes, with tape measurements from the table edges to check each one.</p>
    </div>
    <div class="pick-grid">
      ${group('a', 'Your Force Disposition', S.a, m?.A)}
      ${group('b', 'Opponent’s Force Disposition', S.b, m?.B)}
    </div>
    ${m ? `<div class="card pair-go" id="pair-go"><p><b>${esc(dispositionName(S.a))}</b> vs <b>${esc(dispositionName(S.b))}</b>: three layouts.</p><button class="btn primary" data-go="layout">Choose the layout ${ICON.next}</button></div>` : ''}
  </div>`;
}
main.addEventListener('click', (e) => {
  const opt = e.target.closest('.opt');
  if (opt && S.screen === 'matchup') {
    const complete = !!(S.a && S.b);
    S.badLink = null; // (the note has been read: a choice is being made)
    const side = opt.dataset.side, disp = opt.dataset.disp;
    if (S[side] !== disp) S.letter = null;
    S[side] = disp;
    log(`${side === 'a' ? 'your' : 'opponent’s'} Force Disposition: ${disp}`);
    renderMatchup();
    renderSteps();
    $(`.opt[data-side="${side}"][data-disp="${disp}"]`)?.focus();
    // the pair just became complete: on to the layouts (a change to a complete pair waits for the button)
    if (!complete && S.a && S.b) setTimeout(() => { if (S.screen === 'matchup' && S.a && S.b) go('layout'); }, 160);
    return;
  }
  const g = e.target.closest('[data-go]');
  if (g) { go(g.dataset.go); return; }
  const card = e.target.closest('.lcard');
  if (card && S.screen === 'layout') { S.letter = card.dataset.letter; go('setup'); }
});

// ---------------------------------------------------------------------------------------------------------------
// 2. Layout
function pairingHtml() {
  const m = missionsOf(S.a, S.b);
  return `<div class="card pairing" id="pairing">
    <div class="side"><div class="who">You</div><div class="disp">${esc(dispositionName(S.a))}</div><div class="mission">${esc(m.A)}</div></div>
    <div class="vs">vs</div>
    <div class="side right"><div class="who">Opponent</div><div class="disp">${esc(dispositionName(S.b))}</div><div class="mission">${esc(m.B)}</div></div>
    <button class="link-btn pairing-change" data-go="matchup">Change</button>
  </div>`;
}
function renderLayouts() {
  main.className = 'screen screen-layout';
  S.badLink = null;
  const opts = layoutOptions(S.a, S.b);
  main.innerHTML = `<div class="wrap">
    ${pairingHtml()}
    <div class="screen-head"><h1 tabindex="-1">Choose the layout</h1><p class="lede">The three official layouts for this pairing. Use the one your event or opponent has picked.</p></div>
    <div class="lcards" id="lcards">${opts.map(o => `<button class="lcard${o.letter === S.letter ? ' current' : ''}" data-letter="${o.letter}" data-id="${esc(o.id)}">
      <span class="lcard-head"><span class="lcard-title">Layout ${o.letter}</span><span class="lcard-dep">${esc(o.deployment.name)}</span></span>
      <span class="mini-map" data-id="${esc(o.id)}"></span>
      <span class="lcard-foot"><span class="count"></span><span class="go">Set up ›</span></span>
    </button>`).join('')}</div>
  </div>`;
  drawMiniMaps();
}
function drawMiniMaps() {
  // (the mini-map is upright like the set-up's map: as wide as its card has room for, and no taller than half the
  // screen, so the three layouts of a wide screen sit side by side, whole)
  const maxH = Math.max(140, Math.min(440, window.innerHeight * 0.5));
  for (const el of $$('.mini-map')) {
    const L = cardLayout(el.dataset.id);
    const w = Math.max(80, Math.min(Math.round(el.clientWidth || 320), Math.floor(mapWidthPx(maxH, { mini: true }))));
    el.innerHTML = mapSvg(L, { mini: true, widthPx: w, label: `Layout ${L.letter}, ${L.deployment.name}: deployment zones and ${L.footprints.length} terrain areas` });
    el.closest('.lcard').querySelector('.count').textContent = `${L.footprints.length} terrain areas · ${L.objectives.length} objectives`;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// 3. Set up
function openLayout() {
  const opt = S.a && S.b && S.letter ? layoutOptions(S.a, S.b).find(o => o.letter === S.letter) : null;
  if (!opt) return false;
  // (saved whenever a set-up opens: the same layout seen from the other side is another set-up to reopen)
  const last = store.last;
  if (!last || last.a !== S.a || last.b !== S.b || last.letter !== S.letter) { store.last = { a: S.a, b: S.b, letter: S.letter }; saveStore(); }
  if (S.layout?.id === opt.id && S.opt) { S.opt = opt; return true; }
  S.opt = opt;
  S.layout = cardLayout(opt.id);
  const pl = placedOf(opt.id);
  S.sel = S.layout.footprints.find(f => !pl.f.includes(f.no))?.no ?? S.layout.footprints[0]?.no ?? null;
  log(`set-up: ${opt.id} (${S.a} vs ${S.b}, layout ${S.letter}, ${opt.deployment.name}): ${S.layout.footprints.length} terrain areas, ${pl.f.length} placed; warnings: ${S.layout.warnings.length}`);
  return true;
}

function toolbarHtml() {
  const t = (id, icon, label, on) => `<button class="tb" id="tb-${id}" aria-pressed="${on}">${icon}<span>${label}</span></button>`;
  return `<div class="toolbar"><div class="toolbar-in" role="group" aria-label="Map">
    <button class="tb tb-back" id="tb-back" aria-label="Back to the layouts">${ICON.prev}<span>Layouts</span></button>
    ${t('measure', ICON.measure, 'Measure<span class="long">ments</span>', prefs.measure)}
    ${t('zones', ICON.zones, 'Zones', prefs.zones)}
    ${t('objectives', ICON.objectives, 'Objectives', prefs.objectives)}
    <label class="tb tb-units" title="Units"><span class="unit-ico" id="unit-ico" aria-hidden="true">${esc(UNIT_SHORT[prefs.units])}</span><span>Units</span>
      <select id="tb-units" aria-label="Units">${UNITS.map(u => `<option value="${u.id}"${u.id === prefs.units ? ' selected' : ''}>${esc(u.label)}</option>`).join('')}</select></label>
    <span class="tb-sep tb-push" aria-hidden="true"></span>
    <button class="tb" id="tb-ar">${ICON.ar}<span>AR</span></button>
    <button class="tb" id="tb-print">${ICON.print}<span>Print</span></button>
  </div></div>`;
}

function renderSetup() {
  main.className = 'screen screen-setup';
  const L = S.layout, o = S.opt, m = o.missions;
  main.innerHTML = `<div class="setup">
    ${toolbarHtml()}
    <div class="setup-grid">
      <section class="map-col" aria-label="Map">
        <h1 class="ctx" id="ctx" tabindex="-1">Layout ${o.letter}<span class="dot"> · </span>${esc(o.deployment.name)}
          <span class="sub">${esc(dispositionName(S.a))} vs ${esc(dispositionName(S.b))}<span class="missions"> · ${esc(m.A)} vs ${esc(m.B)}</span></span></h1>
        <div class="map-frame" id="map"></div>
      </section>
      <aside class="panel" aria-label="Terrain checklist">
        <div class="sel-col">
          <section class="card sel-card" id="sel-card" aria-live="polite"></section>
          <div class="map-notes" id="map-notes"></div>
        </div>
        <div class="list-col">
          <div class="panel-head"><h2>Terrain</h2><div class="progress" id="progress" aria-live="polite"></div></div>
          <div class="done-banner" id="done-banner" role="status" hidden></div>
          <ol class="pieces" id="pieces"></ol>
          <h2 class="group-h" id="objs-h">Objectives <span class="count">${L.objectives.length}</span></h2>
          <ol class="pieces" id="objs"></ol>
          <details class="howto" id="howto">
            <summary>How to measure</summary>
            ${HOWTO.map(p => `<p>${esc(p)}</p>`).join('')}
          </details>
          <div class="panel-foot"><button class="btn ghost small" id="clear-placed">Clear the placed marks</button></div>
        </div>
      </aside>
    </div>
    <section id="print-sheet" aria-hidden="true"></section>
  </div>`;
  drawAll();
  // the selected piece's card stays at the top of the checklist on two-column screens (not split): the rows keep clear
  // of it (--card-h: how far a row scrolled into view must stay below the toolbar). A card taller than CARD_STICKY_MAX
  // of the screen would leave no room for the rows under it: it scrolls with them instead (.card-free)
  if (window.ResizeObserver) {
    const card = $('#sel-card'), grid = $('.setup-grid');
    cardObserver = new ResizeObserver(() => {
      const h = Math.round(card.offsetHeight), free = h > CARD_STICKY_MAX * window.innerHeight;
      grid.style.setProperty('--card-h', `${free ? 0 : h}px`);
      if (free !== grid.classList.contains('card-free')) {
        grid.classList.toggle('card-free', free);
        if (twoCol() && !isSplit()) log(`the card is ${h} px tall: it ${free ? 'scrolls with the checklist' : 'stays above the checklist'}`);
      }
    });
    cardObserver.observe(card);
  }
  // redraw at the new size when the space changes (rotation, a resized window, the page's scrollbar). (The grid's
  // width, not the map column's: on a phone held sideways the map column is as wide as the map, see mapWidth.)
  if (window.ResizeObserver) {
    let w0 = 0, raf = 0;
    mapObserver = new ResizeObserver(() => {
      const w = $('.setup-grid')?.clientWidth ?? 0;
      if (Math.abs(w - w0) < 2) return;
      w0 = w;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => { if (S.screen === 'setup') { drawMap(); drawCloseUp(); } });
    });
    mapObserver.observe($('.setup-grid'));
  }
}
function drawAll() {
  // (the map's key first: on a phone held sideways it heads the checklist, beside the map)
  drawLegend(); drawMap(); drawSelCard(); drawList(); drawProgress(); drawPrint();
}

// ---- the map
/**
 * How wide the map is drawn (px), and the layout around it. The map is portrait, so the screen's height sets its
 * size: under the header, the toolbar and its title it fits the screen as the page opens; on two columns (but a phone
 * held sideways) the whole map column - its title, the map, the line under it - also fits under the toolbar, where it
 * stays as the checklist scrolls. Two columns: the map column is made as wide as the map (terrain.css, --map-w) and
 * the panel takes the rest, rather than a gap beside the map. One column: the map as wide as the screen, no taller
 * than it. A panel SPLIT_MIN wide or more has the card beside the checklist (.split).
 */
function mapWidth() {
  const frame = $('#map');
  const pad = mapPad(), grid = $('.setup-grid'), mapCol = $('.map-col'), gs = getComputedStyle(grid);
  const two = twoCol(), short = shortScreen();
  const inner = grid.clientWidth - (parseFloat(gs.paddingLeft) || 0) - (parseFloat(gs.paddingRight) || 0);
  const gridTop = grid.getBoundingClientRect().top + window.scrollY + (parseFloat(gs.paddingTop) || 0);
  const title = frame.getBoundingClientRect().top - mapCol.getBoundingClientRect().top;
  let room = window.innerHeight - (gridTop + title) - 8;
  if (two && !short) {
    const tb = $('.toolbar')?.offsetHeight ?? 60;
    room = Math.min(room, window.innerHeight - tb - 24 - Math.max(0, mapCol.offsetHeight - frame.offsetHeight));
  }
  const fitW = mapWidthPx(room, { padPx: pad });
  let w, panelW;
  if (two) {
    // (beside the checklist the map stays in view as it scrolls, so it is never taller than the room: the narrowest
    // map, MAP_MIN, gives way to the height - on a phone held sideways a 240 px map would be 314 px tall)
    const gap = parseFloat(gs.columnGap) || 0;
    w = Math.floor(Math.min(fitW, Math.max(MAP_MIN, inner - gap - (short ? SHORT_CARD_MIN : PANEL_MIN))));
    w = Math.max(MAP_FLOOR, w);
    grid.style.setProperty('--map-w', `${w}px`);
    panelW = inner - gap - w;
  } else {
    w = Math.max(MAP_MIN, Math.floor(Math.min(inner, fitW)));
    grid.style.removeProperty('--map-w');
    panelW = inner;
  }
  const split = !short && panelW >= SPLIT_MIN;
  if (split !== grid.classList.contains('split')) {
    grid.classList.toggle('split', split);
    log(`set-up layout: ${two ? 'map beside the checklist' : 'map above the checklist'}${split ? ', the card beside the list' : ''} (map ${w} px wide, panel ${Math.round(panelW)} px)`);
  }
  return w;
}
const mapPad = () => (shortScreen() ? SHORT_PAD : PAD_PX);
function drawMap() {
  const frame = $('#map');
  if (!frame) return;
  const L = S.layout;
  // (cull: with every piece's measurements on a small map, a label that cannot be placed clear of the others, the
  // numbers and the other lines is left out, with its line, rather than drawn over them; the selected piece's never)
  const svg = (w) => mapSvg(L, {
    id: 'map-svg', widthPx: w, padPx: mapPad(), measure: prefs.measure ? 'all' : 'selected', zones: prefs.zones, objectives: prefs.objectives,
    selected: S.sel, placed: placedOf(L.id).f, units: prefs.units, cull: true,
    label: `Layout ${L.letter}, ${L.deployment.name}: ${L.footprints.length} numbered terrain areas${prefs.measure ? ' with every measurement' : ''}`,
  });
  // what the map leaves off, said under it
  const caption = () => {
    const el = frame.querySelector('svg'), n = Number(el?.dataset.tapes ?? 0), hidden = Number(el?.dataset.hidden ?? 0);
    const text = !prefs.measure || !hidden ? ''
      : el?.dataset.sparse ? 'On a map this small only the selected piece\'s measurements are drawn: select a piece to see its own, or use the checklist for every one.'
        : `${n - hidden} of ${n} measurements are on the map; the rest would run into other labels. Select a piece to see all of its own, or use the checklist.`;
    if (text !== S.capText) {
      S.capText = text;
      if (hidden) log(`map ${el?.getAttribute('width')} px: ${hidden} of ${n} measurements left off (no clear spot for their labels)`);
      for (const c of $$('.map-cap')) { c.textContent = text; c.hidden = !text; }
    }
  };
  const split0 = isSplit();
  const w = mapWidth();
  frame.innerHTML = svg(w);
  caption();
  // (two columns: once the map is in, the column's height is known exactly; size again if that changes the fit)
  if (twoCol()) { const w2 = mapWidth(); if (Math.abs(w2 - w) > 2) { frame.innerHTML = svg(w2); caption(); } }
  // the card beside the list or above it now: its "How to place it" opens or closes by where it is (moreHtml), and
  // its close-up is sized for it
  if (isSplit() !== split0 && $('#sel-card')?.childElementCount) drawSelCard();
}
/** The legend entries for this layout and the layers that are on. */
function legendItems() {
  const L = S.layout;
  const sw = (body) => `<svg viewBox="0 0 18 14" aria-hidden="true">${body}</svg>`;
  const items = [
    [sw('<rect class="sw-area" x="1" y="2" width="16" height="10" rx="1"/>'), 'Terrain area'],
    [sw('<path class="sw-dense" d="M2 2h14v3H5v7H2z"/>'), 'Dense feature (green)'],
    [sw('<path class="sw-light" d="M2 2h14v3H5v7H2z"/>'), 'Light feature (yellow)'],
  ];
  if (L.footprints.some(f => f.cls === 'area' && !f.features.length)) items.push([sw('<rect class="sw-area sw-open" x="1" y="2" width="16" height="10" rx="1"/>'), 'Area with no features']);
  items.push([sw('<circle class="sw-badge sel" cx="9" cy="7" r="5.5"/>'), 'Selected'], [sw('<circle class="sw-badge done" cx="9" cy="7" r="5.5"/>'), 'Placed']);
  if (prefs.objectives) {
    if (L.objectives.some(isTerrainObjective)) items.push([sw('<rect class="sw-area" x="1" y="2" width="16" height="10" rx="1"/><rect class="sw-objarea" x="3.2" y="4.2" width="11.6" height="5.6" rx=".6"/><circle class="sw-obj-pt" cx="9" cy="7" r="1.7"/>'), 'Objective: the whole area']);
    if (L.objectives.some(o => !isTerrainObjective(o))) items.push([sw('<circle class="sw-obj-r" cx="9" cy="7" r="6"/><circle class="sw-obj-m" cx="9" cy="7" r="2.4"/>'), 'Objective marker, 3" range']);
  }
  if (prefs.zones) items.push([sw('<rect class="sw-z1" x="1" y="2" width="7" height="10"/><rect class="sw-z2" x="10" y="2" width="7" height="10"/>'), 'Deployment zones']);
  return items.map(([s, t]) => `<li>${s}${esc(t)}</li>`).join('');
}
/**
 * The map's key, under the selected piece's card (beside the map on a landscape screen; on a portrait one under the
 * map, after the card, so the card's measurements show right under the map): which way round the table is (and How to
 * measure), what the map leaves off, the legend, the layout's note. A phone held sideways has no room under its card:
 * the key heads the checklist there (terrain.css).
 */
function drawLegend() {
  const L = S.layout, el = $('#map-notes');
  if (!el) return;
  el.innerHTML = `<p class="orient"><span>${esc(ORIENT)}</span> <button class="link-btn howto-btn" data-howto>How to measure</button></p>`
    + `<p class="map-cap"${S.capText ? '' : ' hidden'}>${esc(S.capText ?? '')}</p>`
    + `<ul class="legend" id="legend">${legendItems()}</ul>`
    + (L.warnings.length ? `<div class="note" id="layout-note"><b>Note on this layout</b><ul>${L.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div>` : '');
}

// ---- the selected piece
const catWord = { dense: 'dense', light: 'light', exposed: 'no features' };
/** Off square, in whole degrees (0 when square to the table). */
const turnDeg = (f) => { const a = ((f.angleDeg % 90) + 90) % 90; return Math.round(Math.min(a, 90 - a)); };
const roleName = { home: 'Home objective', expansion: 'Expansion objective', central: 'Central objective' };
const nearEdge = (v) => (Math.abs(v[0]) >= Math.abs(v[1]) ? (v[0] > 0 ? 'right' : 'left') : (v[1] > 0 ? 'bottom' : 'top'));
const len = (v, u = prefs.units) => (u === 'in' ? `${Math.round(v * 10) / 10}"` : fmtLen(v, u));
/** 'N from edge', kept on one line (a line breaks between two of them, never inside one). */
const fromHtml = (d, edge, units = prefs.units, bold = false) => `<span class="nw">${bold ? `<b>${esc(fmtLen(d, units))}</b>` : esc(fmtLen(d, units))} <span class="from">from ${edge}</span></span>`;

// Objectives, 11th edition (14.01): an objective's location point is in a terrain area, and that terrain area IS the
// objective (a terrain objective; a model is in range while within it). Only an objective on no terrain area is a
// 40 mm marker with a 3" range (14.01.01; none in the official layouts).
/** The objective a terrain area is, or null. */
const objectiveOfArea = (no) => S.layout?.objectives.find(o => o.hostNos.includes(no)) ?? null;
/** 'area 8', 'areas 8 and 9' */
const areasWord = (ob) => `area${ob.hostNos.length > 1 ? 's' : ''} ${ob.hostNos.join(' and ')}`;
/** A terrain area's objective, short (the list): 'Central objective', 'Central objective (with area 9)'. */
function areaObjShort(ob, no) {
  const others = ob.hostNos.filter(n => n !== no);
  return `${roleName[ob.role] ?? 'Objective'}${others.length ? ` (with area ${others.join(' and ')})` : ''}`;
}
/** ...and as a sentence (the card): 'This area is the central objective.' ('a' when the layout has two of them). */
function areaObjSentence(ob, no) {
  const role = { home: 'home', expansion: 'expansion', central: 'central' }[ob.role] ?? '';
  const art = S.layout.objectives.filter(o => o.role === ob.role).length === 1 ? 'the' : /^[aeiou]/.test(role) ? 'an' : 'a';
  const others = ob.hostNos.filter(n => n !== no);
  return `Terrain objective: this area${others.length ? `, with area ${others.join(' and ')},` : ''} is ${art} ${role} objective.`;
}

function measHtml(anchor, pinNo, units = prefs.units) {
  return `<div class="meas-line" data-anchor="${pinNo ? pinNo - 1 : 0}">${pinNo ? `<span class="pin">${pinNo}</span>` : ''}<span class="meas-txt">${fromHtml(anchor.x.d, anchor.x.edge, units, true)} <span class="sep">·</span> ${fromHtml(anchor.y.d, anchor.y.edge, units, true)}</span></div>`;
}
/** One sentence on how the piece sits on its marked point(s). */
function howTo(f) {
  const a = f.anchors[0];
  if (f.anchors.length === 1 && f.place?.frame === 'corner') {
    const U = Math.max(...f.place.local.map(p => p[0])), V = Math.max(...f.place.local.map(p => p[1]));
    const toX = a.x.edge === 'left' ? 'right' : 'left', toY = a.y.edge === 'top' ? 'bottom' : 'top';
    return `Put the marked corner on the point. From it the area runs ${len(U)} toward the ${toX} edge and ${len(V)} toward the ${toY} edge.`;
  }
  const P = anchorPoint(f.anchors[0]), Q = anchorPoint(f.anchors[1]), L = Math.hypot(Q[0] - P[0], Q[1] - P[1]) || 1;
  const v = [-(Q[1] - P[1]) / L, (Q[0] - P[0]) / L]; // right of 1 -> 2 on the card: the side the piece lies on
  return `Mark points 1 and 2: they are the two ends of its ${len(L)} side${endsWord(f)}. Lay that side on them, with the area on the side toward the ${nearEdge(v)} edge.`;
}
/**
 * A piece with ends of two widths along its marked side (a trapezoid): which end is at which point, from the piece's
 * own shape (place.local: point 1 at [0, 0], point 2 at [side, 0]) - ', the 8" end at point 2'; '' otherwise.
 */
function endsWord(f) {
  const loc = f.place?.local;
  if (!loc || loc.length < 4 || f.place.frame !== 'edge') return '';
  const P = anchorPoint(f.anchors[0]), Q = anchorPoint(f.anchors[1]), side = Math.hypot(Q[0] - P[0], Q[1] - P[1]);
  const near = (x, y) => loc.findIndex(p => Math.hypot(p[0] - x, p[1] - y) < 0.05);
  const i1 = near(0, 0), i2 = near(side, 0), n = loc.length;
  if (i1 < 0 || i2 < 0) return '';
  // the corner next to each point that is not the other point: the end of the piece there
  const other = (i, j) => [(i + 1) % n, (i + n - 1) % n].find(k => k !== j);
  const e1 = Math.hypot(...[0, 1].map(k => loc[other(i1, i2)][k] - loc[i1][k])), e2 = Math.hypot(...[0, 1].map(k => loc[other(i2, i1)][k] - loc[i2][k]));
  if (Math.abs(e1 - e2) < 0.25) return '';
  return `, the ${len(Math.max(e1, e2))} end at point ${e1 > e2 ? 1 : 2}`;
}
/** What stands on the piece (G2 / G3): each feature with its own category and height. */
function featuresHtml(f) {
  if (f.cls !== 'area') return `<p class="sel-note">${esc(`${f.label} standing on its own: a ${catWord[f.category] ?? f.category} terrain feature${f.heightIn ? `, ${f.heightIn}" tall` : ''}. Its footprint is the terrain area.`)}</p>`;
  if (!f.features.length) return '<p class="sel-note">No terrain features on it.</p>';
  const groups = new Map();
  for (const w of f.features) {
    const k = `${w.label}|${w.category}|${w.heightIn ?? ''}`;
    groups.set(k, { ...(groups.get(k) ?? w), n: (groups.get(k)?.n ?? 0) + 1 });
  }
  return `<div class="sel-feats"><span class="k">On it</span><ul>${[...groups.values()].map(g => `<li><span class="feat-name">${g.n > 1 ? `${g.n} × ` : ''}${esc(g.label)}</span><span class="feat-cat cat-${esc(g.category)}">${esc(catWord[g.category] ?? g.category)}${g.heightIn ? `, ${g.heightIn}" tall` : ''}</span></li>`).join('')}</ul></div>`;
}
/** How to place it, and what is on it: in a details box, closed by default where the card has to stay short. */
function moreHtml(body) {
  // (beside the checklist the card is short only on a short screen; at the top of it, on any but a tall one)
  const tight = isSplit() ? window.innerHeight < 700 : twoCol() && window.innerHeight < 1000;
  const open = S.more ?? !tight;
  return `<details class="sel-more" id="sel-more"${open ? ' open' : ''}><summary>How to place it</summary>${body}</details>`;
}
function drawSelCard() {
  const card = $('#sel-card');
  if (!card) return;
  // (the card is drawn again: the focus stays on the button that had it - Previous, Next, Mark as placed)
  const had = card.contains(document.activeElement) ? document.activeElement.id : '';
  const it = itemOf(S.sel);
  const order = orderOf(S.layout), i = order.indexOf(S.sel);
  const nav = `<div class="sel-nav"><button class="icon-btn" id="prev" aria-label="Previous piece"${i <= 0 ? ' disabled' : ''}>${ICON.prev}</button><button class="icon-btn" id="next" aria-label="Next piece"${i < 0 || i >= order.length - 1 ? ' disabled' : ''}>${ICON.next}</button></div>`;
  if (!it) { card.innerHTML = `<div class="sel-head"><div class="sel-title"><h2>Nothing selected</h2><div class="sub">Tap a piece on the map or in the list.</div></div>${nav}</div>`; return; }
  const pl = placedOf(S.layout.id);
  const foot = (done) => `<div class="sel-foot"><button class="btn placed-btn" id="sel-placed" aria-pressed="${done}">${ICON.check}<span>${done ? 'Placed' : 'Mark as placed'}</span></button></div>`;
  if (typeof S.sel === 'number') {
    const f = it, done = pl.f.includes(f.no), turn = turnDeg(f), ob = objectiveOfArea(f.no);
    card.dataset.key = String(f.no);
    card.innerHTML = `<div class="sel-head">
        <span class="badge big sel" aria-hidden="true">${f.no}</span>
        <div class="sel-title"><h2 id="sel-title"><span class="visually-hidden">Piece ${f.no}: </span>${esc(f.label)}</h2><div class="sub tnum">${esc(f.size)}${f.axisAligned ? ' · square to the table' : ` · rotated ${turn}°`}</div></div>
        ${nav}
      </div>
      <div class="sel-meas" id="sel-meas">${f.anchors.map((a, k) => measHtml(a, f.anchors.length > 1 ? k + 1 : null)).join('')}</div>
      <div class="closeup" id="closeup"></div>
      ${moreHtml(`<p class="sel-hint">${esc(howTo(f))}</p>${ob ? `<p class="sel-obj">${ICON.marker}<span>${esc(areaObjSentence(ob, f.no))}</span></p>` : ''}${featuresHtml(f)}`)}
      ${foot(done)}`;
  } else {
    const o = it, done = pl.o.includes(o.id), terrain = isTerrainObjective(o);
    card.dataset.key = o.id;
    const sub = terrain ? `Terrain objective: ${areasWord(o)}` : '40 mm marker · 3" control range';
    const hint = terrain
      ? `The objective is the whole of terrain ${areasWord(o)}: a model is in range of it while it is within that area. The measurements above find its point; a token there is only a reminder.`
      : 'Put the centre of the 40 mm marker on the point. A model is in range within 3" of it (horizontally; 5" vertically).';
    card.innerHTML = `<div class="sel-head">
        <span class="badge big obj" aria-hidden="true">${ICON.marker}</span>
        <div class="sel-title"><h2 id="sel-title">${esc(roleName[o.role] ?? 'Objective')}</h2><div class="sub">${esc(sub)}</div></div>
        ${nav}
      </div>
      <div class="sel-meas" id="sel-meas">${measHtml(o.anchor, null)}</div>
      <div class="closeup" id="closeup"></div>
      ${moreHtml(`<p class="sel-hint">${esc(hint)}</p>`)}
      ${foot(done)}`;
  }
  drawCloseUp();
  if (had) {
    let el = $(`#${had}`, card);
    if (el?.disabled) el = $(had === 'next' ? '#prev' : '#next', card);
    (el && !el.disabled ? el : $('#sel-placed', card))?.focus({ preventScroll: true });
  }
}
function drawCloseUp() {
  const box = $('#closeup');
  if (!box || S.sel == null) return;
  const w = Math.max(200, Math.floor(box.clientWidth || $('#sel-card').clientWidth - 24 || 320));
  // (two columns: the card stays at the top of the checklist, so it is kept short - a fifth of a short screen; beside
  // the checklist it covers no rows, so it can be taller)
  const vh = window.innerHeight;
  const maxH = isSplit() ? Math.max(160, Math.min(300, vh * 0.3)) : twoCol() ? Math.max(120, Math.min(240, vh * (vh < 1000 ? 0.2 : 0.24))) : 250;
  const aspect = Math.min(2.4, Math.max(1.2, w / maxH));
  const view = closeUpView(S.layout, S.sel, { aspect });
  if (!view) { box.innerHTML = ''; return; }
  box.innerHTML = mapSvg(S.layout, {
    id: 'closeup-svg', view, widthPx: w, padPx: CLOSEUP_PAD, measure: 'selected', selected: S.sel, focus: true,
    zones: prefs.zones, objectives: prefs.objectives, placed: placedOf(S.layout.id).f, units: prefs.units,
    label: 'Close-up of the selected piece with its measurements',
  });
}

// ---- the checklist
function pieceRow(f, pl) {
  const turn = turnDeg(f), done = pl.f.includes(f.no), sel = S.sel === f.no, ob = objectiveOfArea(f.no);
  const meas = f.anchors.map((a, k) => `<span class="ln">${f.anchors.length > 1 ? `<span class="pin plain">${k + 1}</span>` : ''}<span class="meas-txt">${fromHtml(a.x.d, a.x.edge)} · ${fromHtml(a.y.d, a.y.edge)}</span></span>`).join('');
  const meta = [f.axisAligned ? '' : `rotated ${turn}°`, f.cls !== 'area' ? 'stands on its own' : '', ob ? areaObjShort(ob, f.no) : ''].filter(Boolean).join(' · ');
  return `<li class="piece${sel ? ' sel' : ''}${done ? ' done' : ''}" data-key="${f.no}" id="row-f${f.no}">
    <button class="piece-main" data-key="${f.no}"${sel ? ' aria-current="true"' : ''}>
      <span class="badge${done ? ' done' : ''}${sel ? ' sel' : ''}">${f.no}</span>
      <span class="piece-body"><span class="piece-title">${esc(f.label)} <span class="size">${esc(f.size)}</span></span>
        <span class="piece-meas">${meas}</span>${meta ? `<span class="piece-meta">${esc(meta)}</span>` : ''}</span>
    </button>
    <label class="chk"><input type="checkbox" data-key="${f.no}"${done ? ' checked' : ''} aria-label="Piece ${f.no} placed"><span class="chk-box" aria-hidden="true">${ICON.check}</span><span class="chk-lbl" aria-hidden="true">Placed</span></label>
  </li>`;
}
function objRow(o, pl) {
  const done = pl.o.includes(o.id), sel = S.sel === o.id;
  return `<li class="piece${sel ? ' sel' : ''}${done ? ' done' : ''}" data-key="${esc(o.id)}" id="row-o-${esc(o.id)}">
    <button class="piece-main" data-key="${esc(o.id)}"${sel ? ' aria-current="true"' : ''}>
      <span class="badge obj">${ICON.marker}</span>
      <span class="piece-body"><span class="piece-title">${esc(roleName[o.role] ?? 'Objective')}</span>
        <span class="piece-meas"><span class="ln"><span class="meas-txt">${fromHtml(o.anchor.x.d, o.anchor.x.edge)} · ${fromHtml(o.anchor.y.d, o.anchor.y.edge)}</span></span></span>
        <span class="piece-meta">${isTerrainObjective(o) ? `Terrain objective: ${esc(areasWord(o))}` : '40 mm marker, 3" range'}</span></span>
    </button>
    <label class="chk"><input type="checkbox" data-key="${esc(o.id)}"${done ? ' checked' : ''} aria-label="${esc(roleName[o.role] ?? 'Objective')} placed"><span class="chk-box" aria-hidden="true">${ICON.check}</span><span class="chk-lbl" aria-hidden="true">Placed</span></label>
  </li>`;
}
function drawList() {
  const pl = placedOf(S.layout.id);
  $('#pieces').innerHTML = S.layout.footprints.map(f => pieceRow(f, pl)).join('');
  $('#objs').innerHTML = objectivesOf(S.layout).map(o => objRow(o, pl)).join('');
}
function drawProgress() {
  const L = S.layout, pl = placedOf(L.id);
  const n = pl.f.filter(no => L.footprints.some(f => f.no === no)).length, N = L.footprints.length;
  const k = pl.o.filter(id => L.objectives.some(o => o.id === id)).length, K = L.objectives.length;
  $('#progress').innerHTML = `<span class="progress-txt"><b id="progress-text">${n} of ${N} placed</b>${K ? `<span class="progress-obj" id="progress-obj">${k} of ${K} objectives</span>` : ''}</span>`
    + `<span class="bar" aria-hidden="true"><i style="width:${Math.round((100 * n) / N)}%"></i></span>`;
  // every terrain area placed: say so (the objectives are a reminder token each, counted but not needed for it)
  const banner = $('#done-banner');
  if (banner) {
    const all = n === N;
    const html = all ? `${ICON.check}<span><b>Terrain set up.</b> All ${N} areas are placed${K ? (k === K ? ` and all ${K} objectives marked` : `; ${k} of ${K} objectives marked`) : ''}.</span>` : '';
    if (banner.innerHTML !== html) banner.innerHTML = html;
    banner.hidden = !all;
  }
}
const rowOf = (key) => (typeof key === 'number' ? $(`#row-f${key}`) : $(`#row-o-${CSS.escape(String(key))}`));

// ---- selecting, placing
function select(key, from = '') {
  if (key == null || !itemOf(key) || !S.layout) return;
  const old = S.sel;
  S.sel = key;
  if (old !== key) log(`selected ${typeof key === 'number' ? `piece ${key}` : key} (from the ${from || 'app'})`);
  // (AR: the page is hidden under the AR view; only the selection follows, and onEnd draws the page again)
  if (S.ar) return;
  drawMap();
  drawSelCard();
  for (const k of [old, key]) {
    const row = rowOf(k);
    if (!row) continue;
    const on = k === key;
    row.classList.toggle('sel', on);
    row.querySelector('.badge:not(.obj)')?.classList.toggle('sel', on);
    const b = row.querySelector('.piece-main');
    if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
  }
  reveal(key, from);
}
/** Bring what the person needs to see next into view after a selection (from: 'list', 'map', 'nav', 'placed'). */
function reveal(key, from) {
  if (!from || from === 'app') return;
  if (twoCol() && shortScreen()) {
    // a phone held sideways: the map stays beside the checklist; the card (close-up, measurements) is what to see
    if (from !== 'nav') scrollToCard();
  } else if (!twoCol() && !isSplit()) {
    // a phone: a row tapped further down brings back the map and the card under it; the next piece after Mark as
    // placed shows its card from the top; a piece tapped on the map shows its measurements under it
    if (from === 'list') $('.map-col')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    else if (from === 'placed') scrollToCard();
    else if (from === 'map') revealMeas();
  } else if (!twoCol()) {
    // a tablet held upright: the card stays beside the checklist, under the map; Next and Mark as placed bring the
    // next row into view beside it, a piece tapped on the map its measurements
    if (from === 'nav' || from === 'placed') rowOf(key)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    else if (from === 'map') revealMeas();
  } else if (from !== 'list') {
    // two columns: the row, clear of the card that stays above the checklist (.piece's scroll-margin, --card-h)
    rowOf(key)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}
/** One column: the selected piece's measurement lines (the card's head and its numbers) scrolled up into view if they
 *  are below the bottom of the screen - only as far as that, so the map stays in view above them. */
function revealMeas() {
  const m = $('#sel-meas');
  if (!m) return;
  const r = m.getBoundingClientRect(), below = r.bottom + 12 - window.innerHeight;
  if (below > 0) window.scrollBy({ top: below, behavior: 'smooth' });
}
function scrollToCard() {
  const card = $('#sel-card');
  if (!card) return;
  const top = ($('.toolbar')?.getBoundingClientRect().bottom ?? 0) + 8, r = card.getBoundingClientRect();
  if (r.top < top - 1 || r.top > window.innerHeight * 0.5) window.scrollBy({ top: r.top - top, behavior: 'smooth' });
}
function step(dir) {
  const order = orderOf(S.layout), i = order.indexOf(S.sel);
  const j = Math.max(0, Math.min(order.length - 1, (i < 0 ? 0 : i + dir)));
  if (j !== i) select(order[j], 'nav');
}
/** The next piece (then objective) not placed after `key`, round the list; null when every one is. */
function nextToPlace(key) {
  const order = orderOf(S.layout), pl = placedOf(S.layout.id), i = order.indexOf(key);
  for (let k = 1; k < order.length; k++) {
    const c = order[(i + k) % order.length];
    if (!(typeof c === 'number' ? pl.f : pl.o).includes(c)) return c;
  }
  return null;
}
function setPlaced(key, on) {
  const pl = placedOf(S.layout.id);
  const list = typeof key === 'number' ? pl.f : pl.o;
  const has = list.includes(key);
  if (on === has) return;
  if (on) list.push(key); else list.splice(list.indexOf(key), 1);
  if (typeof key === 'number') list.sort((a, b) => a - b);
  saveStore();
  log(`${typeof key === 'number' ? `piece ${key}` : key} ${on ? 'placed' : 'not placed'}: ${pl.f.length} of ${S.layout.footprints.length} terrain areas`);
  // (AR: the page is hidden; onEnd draws it again)
  if (S.ar) return;
  const row = rowOf(key);
  if (row) {
    row.classList.toggle('done', on);
    if (typeof key === 'number') row.querySelector('.badge')?.classList.toggle('done', on);
    const cb = row.querySelector('input[type=checkbox]');
    if (cb) cb.checked = on;
  }
  if (S.sel === key) {
    const b = $('#sel-placed');
    if (b) { b.setAttribute('aria-pressed', String(on)); b.querySelector('span').textContent = on ? 'Placed' : 'Mark as placed'; }
  }
  drawProgress();
  drawMap();
  drawCloseUp();
}
const keyFrom = (s) => (/^\d+$/.test(s) ? Number(s) : s);

main.addEventListener('click', (e) => {
  if (S.screen !== 'setup') return;
  const t = e.target;
  // the map: a piece, its number, an objective, a measurement label
  const onMap = t.closest('#map, #closeup');
  if (onMap) {
    const g = t.closest('[data-no], [data-obj], [data-owner]');
    if (!g) return;
    let key = g.dataset.no ? Number(g.dataset.no) : g.dataset.obj ?? null;
    if (key == null && g.dataset.owner) { const o = g.dataset.owner.split(' ')[0]; key = o.startsWith('f') ? Number(o.slice(1)) : o.slice(2); }
    if (key != null) select(key, 'map');
    return;
  }
  if (t.closest('.chk')) return; // (the checkbox: its change event)
  const row = t.closest('.piece-main');
  if (row) { select(keyFrom(row.dataset.key), 'list'); return; }
  if (t.closest('#prev')) { step(-1); return; }
  if (t.closest('#next')) { step(1); return; }
  if (t.closest('#sel-placed')) {
    // marking it placed moves on to the next piece not placed yet (the mark can be undone from its row)
    const k = keyFrom($('#sel-card').dataset.key), on = !placedOf(S.layout.id)[typeof k === 'number' ? 'f' : 'o'].includes(k);
    setPlaced(k, on);
    const next = on ? nextToPlace(k) : null;
    if (next != null) select(next, 'placed');
    return;
  }
  if (t.closest('[data-howto]')) { sheet({ kind: 'howto', title: 'How to measure', paras: HOWTO, icon: ICON.measure }); return; }
  // (the card's "How to place it": the person's choice is kept while the card is drawn again; the click opens or
  // closes it after this)
  if (t.closest('#sel-more > summary')) { S.more = !$('#sel-more').open; return; }
  if (t.closest('#tb-back')) { go('layout'); return; }
  if (t.closest('#tb-measure')) { toggle('measure'); return; }
  if (t.closest('#tb-zones')) { toggle('zones'); return; }
  if (t.closest('#tb-objectives')) { toggle('objectives'); return; }
  if (t.closest('#tb-ar')) { openAR(); return; }
  if (t.closest('#tb-print')) { printSheet(); return; }
  if (t.closest('#clear-placed')) { clearPlaced(); }
});
main.addEventListener('change', (e) => {
  if (S.screen !== 'setup') return;
  const t = e.target;
  if (t.matches('.chk input')) { setPlaced(keyFrom(t.dataset.key), t.checked); return; }
  if (t.id === 'tb-units' && UNIT_IDS.includes(t.value)) {
    prefs.units = t.value;
    saveStore();
    log(`units: ${t.value}`);
    $('#unit-ico').textContent = UNIT_SHORT[t.value];
    drawMap(); drawSelCard(); drawList(); drawPrint();
  }
});
document.addEventListener('keydown', (e) => {
  if (S.screen !== 'setup' || e.altKey || e.ctrlKey || e.metaKey || $('#sheet')?.open || S.ar) return;
  if (e.target.closest?.('input, select, textarea, .toolbar, summary')) return;
  if (e.key === 'ArrowRight' || e.key === ']') { e.preventDefault(); step(1); }
  else if (e.key === 'ArrowLeft' || e.key === '[') { e.preventDefault(); step(-1); }
});
function toggle(k) {
  prefs[k] = !prefs[k];
  saveStore();
  log(`${k}: ${prefs[k] ? 'on' : 'off'}`);
  $(`#tb-${k}`)?.setAttribute('aria-pressed', String(prefs[k]));
  drawMap();
  drawCloseUp();
  drawLegend();
}
function clearPlaced() {
  const pl = placedOf(S.layout.id);
  if (!pl.f.length && !pl.o.length) return;
  if (!window.confirm('Clear every placed mark of this layout?')) return;
  pl.f.length = 0; pl.o.length = 0;
  saveStore();
  log('placed marks cleared');
  drawList(); drawProgress(); drawMap(); drawSelCard();
}

// ---------------------------------------------------------------------------------------------------------------
// Print: the map with every measurement, and the table of them (a sheet for each table at an event)
function drawPrint() {
  const el = $('#print-sheet');
  if (!el) return;
  const L = S.layout, o = S.opt, u = prefs.units;
  // (each 'N from edge' kept on one line: a cell breaks only between the two)
  const pt = (a) => `<span class="nw">${esc(fmtLen(a.x.d, u))} from ${a.x.edge},</span> <span class="nw">${esc(fmtLen(a.y.d, u))} from ${a.y.edge}</span>`;
  el.dataset.units = u;
  el.innerHTML = `<div class="ps-head"><h1>${esc(dispositionName(S.a))} vs ${esc(dispositionName(S.b))} · Layout ${o.letter}</h1>
      <span class="ps-sub">${esc(o.deployment.name)} · ${esc(o.missions.A)} vs ${esc(o.missions.B)}</span></div>
    <div class="ps-map">${mapSvg(L, { widthPx: PRINT_MAP_PX, measure: 'all', zones: true, objectives: true, units: u, label: `Layout ${o.letter} with every measurement` })}</div>
    <p class="ps-key">Drawn as in the Event Companion: the short (44") edges at the top and bottom; stand at either one and it is the bottom. Distances are square to the nearest table edge (44" × 60"): to the marked corner of a rectangle square to the table, or to points 1 and 2 at the ends of one side of every other piece (turned, or a trapezoid). Objectives are terrain objectives: the terrain area an objective's point is in is the objective.</p>
    <div class="ps-tables">
      <h2>Terrain areas</h2>
      <table class="ps-t" id="ps-pieces"><thead><tr><th>No.</th><th>Terrain area</th><th>Size</th><th>Rotation</th><th>Corner / point 1</th><th>Point 2</th><th>Notes</th></tr></thead><tbody>
      ${L.footprints.map(f => { const ob = objectiveOfArea(f.no), end = f.anchors.length > 1 ? endsWord(f).replace(/^, /, '') : ''; return `<tr><td>${f.no}</td><td>${esc(f.label)}</td><td>${esc(f.size)}</td><td>${f.axisAligned ? 'square' : `${turnDeg(f)}°`}</td><td>${pt(f.anchors[0])}</td><td>${f.anchors[1] ? pt(f.anchors[1]) : ''}</td><td>${esc([end, f.cls !== 'area' ? 'stands on its own' : '', ob ? areaObjShort(ob, f.no) : ''].filter(Boolean).join('; '))}</td></tr>`; }).join('')}
      </tbody></table>
      <h2>Objectives</h2>
      <table class="ps-t" id="ps-objs"><thead><tr><th>Objective</th><th>Its point</th><th>The objective</th></tr></thead><tbody>
      ${objectivesOf(L).map(ob => `<tr><td>${esc(roleName[ob.role] ?? 'Objective')}</td><td>${pt(ob.anchor)}</td><td>${isTerrainObjective(ob) ? `Terrain ${esc(areasWord(ob))}` : '40 mm marker, 3" range'}</td></tr>`).join('')}
      </tbody></table>
      ${L.warnings.length ? `<p class="ps-foot"><b>Note:</b> ${L.warnings.map(esc).join(' ')}</p>` : ''}
      <p class="ps-foot">Terrain Setup ${esc(TERRAIN_VERSION)} · Warhammer 40,000 11th edition · layouts from the ${esc(LAYOUTS_SOURCE.version)} · ${esc(L.id)}</p>
    </div>`;
}
function printSheet() {
  drawPrint();
  log(`print: ${S.layout.id} (${prefs.units})`);
  window.print();
}

// ---------------------------------------------------------------------------------------------------------------
// Sheets (the dialog): a message with an OK button
let sheetReturn = null, sheetActions = {};
/** actions: [{ id, label, primary, run }] after OK (OK closes; an action runs, then closes). */
function sheet({ kind, title, paras, icon = ICON.info, ok = 'OK', actions = [] }) {
  const dlg = $('#sheet');
  // (where the focus goes back to: the button that opened it)
  const a = document.activeElement;
  if (!dlg.open) sheetReturn = a && a !== document.body && !dlg.contains(a) ? a : null;
  dlg.dataset.kind = kind;
  dlg.setAttribute('aria-labelledby', 'sheet-title');
  sheetActions = Object.fromEntries(actions.map(x => [x.id, x.run]));
  dlg.innerHTML = `<div class="sheet-in"><h2 id="sheet-title">${icon}${esc(title)}</h2>${paras.map(p => `<p>${esc(p)}</p>`).join('')}
    <div class="actions">${actions.map(x => `<button class="btn${x.primary ? ' primary' : ''}" id="${esc(x.id)}">${esc(x.label)}</button>`).join('')}<button class="btn${actions.some(x => x.primary) ? '' : ' primary'}" id="sheet-ok">${esc(ok)}</button></div></div>`;
  if (dlg.showModal) { if (!dlg.open) dlg.showModal(); } else dlg.setAttribute('open', '');
  ($(`#${actions.find(x => x.primary)?.id}`) ?? $('#sheet-ok')).focus();
}
function closeSheet() {
  const dlg = $('#sheet');
  if (dlg.close) dlg.close(); else { dlg.removeAttribute('open'); dlg.dispatchEvent(new Event('close')); }
}
$('#sheet').addEventListener('click', (e) => {
  const dlg = $('#sheet');
  const b = e.target.closest('button');
  if (b && sheetActions[b.id]) { const run = sheetActions[b.id]; closeSheet(); run(); return; }
  // OK, or a tap on the backdrop (outside the sheet's box)
  if (e.target.closest('#sheet-ok') || e.target === dlg) closeSheet();
});
$('#sheet').addEventListener('close', () => {
  const back = sheetReturn?.isConnected ? sheetReturn : (S.screen === 'setup' ? $('#tb-ar') : null);
  sheetReturn = null;
  back?.focus({ preventScroll: true });
});

// ---------------------------------------------------------------------------------------------------------------
// AR (arguide.mjs, loaded when AR is tapped)
const AR_NEEDS = 'Live AR needs Chrome on an Android phone or tablet with Google Play Services for AR. The map and measurements work everywhere – use them with a tape measure.';
function arUpdateSheet() {
  sheet({ kind: 'ar-update', title: 'Terrain Setup has been updated', paras: ['Reload to start AR on the new version. Your set-up and the placed marks stay as they are.'], ok: 'Not now', actions: [{ id: 'sheet-reload', label: 'Reload', primary: true, run: () => location.reload() }] });
}
async function openAR() {
  if (S.ar || S.arBusy) return;
  // a newer version has taken over this page (sw.js): its AR module would not match the modules already running, so
  // reload into it first (the set-up is in the address, the placed marks are saved)
  if (S.stale) {
    log('AR: a new version is installed: reload first');
    arUpdateSheet();
    return;
  }
  S.arBusy = true;
  const btn = $('#tb-ar');
  btn?.setAttribute('aria-disabled', 'true');
  let ended = false; // (a session can end before startARGuide resolves)
  try {
    const mod = await import('./arguide.mjs');
    // (no module: this version's AR file is gone from the server, a newer release replaced it - vite:preloadError
    // below has already marked the page stale; reload into the new version first, as above)
    if (!mod) {
      log('AR: its module could not load (a newer version replaced it): reload first');
      arUpdateSheet();
      return;
    }
    if (!(await mod.arSupported())) {
      log('AR: not available on this browser');
      sheet({ kind: 'ar-unsupported', title: 'Live AR is not available here', paras: [AR_NEEDS] });
      return;
    }
    const id = S.layout.id, pl = placedOf(id);
    await mod.startARGuide({
      layout: cardLayout(id),
      focus: typeof S.sel === 'number' ? S.sel : null,
      placed: [...pl.f],
      // (the zones start off in AR: a tint over the camera image hides the mat; the AR bar switches them on)
      layers: { zones: false, objectives: prefs.objectives, walls: true, measurements: prefs.measure },
      units: prefs.units,
      // (the 2D page is hidden while AR runs: setPlaced and select only keep the state - saved - and onEnd draws it)
      onChange: (ch = {}) => {
        if (S.layout?.id !== id) return;
        if (Array.isArray(ch.placed)) {
          const want = new Set(ch.placed.filter(n => S.layout.footprints.some(f => f.no === n)));
          for (const f of S.layout.footprints) setPlaced(f.no, want.has(f.no));
        }
        if (ch.focus != null && itemOf(ch.focus)) select(ch.focus, 'ar');
      },
      onEnd: () => {
        ended = true;
        S.ar = false;
        log('AR: ended');
        if (S.screen === 'setup' && S.layout?.id === id) { drawAll(); $('#tb-ar')?.focus(); }
      },
    });
    if (!ended) S.ar = true;
    log(`AR: started on ${id}`);
  } catch (e) {
    // (the session ended while it was starting - the person backed out, or the system ended it: nothing failed, and
    // the page is already back)
    if (ended) { log(`AR: ended while starting (${e?.message ?? e})`); return; }
    log(`AR: could not start (${e?.message ?? e})`);
    sheet({ kind: 'ar-failed', title: 'Could not start AR', paras: [String(e?.message ?? e), 'The map and measurements work without it – use them with a tape measure.'] });
  } finally {
    S.arBusy = false;
    btn?.removeAttribute('aria-disabled');
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Start: the address, else the last set-up, else the matchup
if (!location.hash || location.hash === '#') {
  if (store.last) {
    history.replaceState(null, '', `#/${store.last.a}/${store.last.b}/${store.last.letter}`);
    log(`the last set-up: ${store.last.a} vs ${store.last.b}, layout ${store.last.letter}`);
  }
}
window.addEventListener('hashchange', route);
// (a window only taller or shorter: the set-up's map is sized to the height too, and its column keeps its width)
let resizeRaf = 0, lastH = window.innerHeight;
window.addEventListener('resize', () => {
  if (S.screen === 'layout') { drawMiniMaps(); return; }
  if (S.screen !== 'setup' || Math.abs(window.innerHeight - lastH) < 2) return;
  lastH = window.innerHeight;
  cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => { if (S.screen === 'setup') { drawMap(); drawCloseUp(); } });
});
route();
log(`Terrain Setup ${TERRAIN_VERSION} ready`);

// Offline (sw.js): each version's files are one cache, installed whole. A new version takes over: an untouched page
// reloads into it at once, else a bar offers to (the placed marks are saved either way).
let touched = false;
for (const t of ['pointerdown', 'keydown', 'input']) window.addEventListener(t, () => { touched = true; }, { once: true, capture: true });
function newVersion(why) {
  if (document.getElementById('update-banner')) return;
  if (!touched) { log(`new version (${why}): reloading into it`); location.reload(); return; }
  // (this page keeps running the version it loaded; the new worker serves only the new files from now on, so a
  // module loaded later - AR - would not match: openAR reloads first)
  S.stale = true;
  const bar = document.createElement('div');
  bar.id = 'update-banner';
  bar.className = 'update-banner';
  bar.setAttribute('role', 'status');
  bar.innerHTML = '<span class="grow">A new version of Terrain Setup is ready.</span><button class="btn primary" id="update-reload">Reload</button>';
  document.body.appendChild(bar);
  bar.querySelector('#update-reload').addEventListener('click', () => location.reload());
  log(`new version available (${why})`);
}
// A file this page loads later (AR's module) is gone from the server: a new release replaced this page's build (its
// files are content-hashed). Vite reports it here; the page then does what a new version taking over does (above).
window.addEventListener('vite:preloadError', (ev) => {
  ev.preventDefault();
  console.warn('[terrain] a module of this version could not load (a newer release replaced it)', ev.payload);
  newVersion('a module of this version is gone');
});
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(err => console.warn('[terrain] service worker not registered', err));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    newVersion('a new service worker took over');
  });
}

// test / debugging hook
window.__terrain = { S, store, prefs, select, setPlaced, step, parseHash, version: TERRAIN_VERSION };
