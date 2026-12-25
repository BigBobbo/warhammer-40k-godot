// Board planner view for the combat calculator: the official 11e GW layout
// for the two armies' Force Dispositions, deployment zones, objectives, and
// draggable unit tokens at real base size, with a ruler, range rings, a link
// into the calculator and saved plan steps (Deploy, Turn 1, ...).
//
// The view is plain SVG in board inches (44 x 60); pan / pinch-zoom change
// the viewBox. app.js owns the shared state and calls in through initBoard().

import {
  LAYOUTS, BOARD, DEPLOYMENTS, OBJECTIVE_RANGE, ENGAGEMENT_RANGE,
  footprint, formation, coherentFormation, coherency, COHERENCY, rotateFormation, unitGap, edgeRadius, layoutsFor, missionsFor, dispositionName, DISPOSITIONS, inPoly, layoutLetter,
} from '@w40k/geometry/board';
import { boardUnit, sergeantsOf, earlyArrival, transportOf, passengerCheck, abilitiesOf, armyIntel, unitIntel, unitBadges } from './adapter.mjs';
import { UNOTE_MAX, notesScope, standingNote, setStandingNote, standingFromNote } from './unitnotes.mjs';
import { advisePayload, payloadSize, promptText, tidyAnswer, parsePlan, resolveActions } from './advise.mjs';
import { SECONDARIES, PRIMARIES, coachActionNote, COACH_NO_ACTIONS } from './missions-11e.mjs';
import { BATTLE_SHOCK_FLAG, HEROIC_NOTE, stratUses, shockedAtTurnStart } from './playtools.mjs';
import { FLY_NOTE } from './paths.mjs';
import { sightVerdict, threatTo, chargeReach, canHide, visibleCells, visibleCellsFine, shotReachCells, modelSees, advanceOdds, advanceMax, HIDDEN_RANGE, GONE_TO_GROUND } from './sight.mjs';
import { inRange, ocInRange, planWarnings, arrivalZones, scoutCheck } from './planeval.mjs';
import { photoFor, photoInfo, startPhoto, adjustPhoto, turnPhoto, removePhoto, photoScaleAt, _photoDebug } from './photoview.mjs';
import { BASE_SIZES, baseToBase, measureError, fmtIn as fmtBase } from './measure.mjs';
import { ensureIds, resolveSteps, rootOf, treeOf, choiceLabel, subtree, branch as branchPlan, optionsAt, chain, evaluate, treeRows, chanceFates, scoreOf } from './plantree.mjs';
import { chargeOdds, chargeRollNeeded, CHARGE_MAX } from './engine.mjs';
import { LAYOUTS_SOURCE, longDate } from '@w40k/data/rulesnote';
import { dropState } from './droporder.mjs';
import { nextTurn, myTurn, moveCandidates, bestMoves, keepMoves, worthOf, riskAfterMove, objectiveGap, MOVE_MIN_VP, shockFail } from './nextturn.mjs';
import { playOut, turnMoves } from './playout.mjs';
import { newRecord, addTurn, finish, review, calibration, uploadBody, KEEP_GAMES } from './gamelog.mjs';
import { CALC_VERSION } from './version.mjs';
import { calcMapSvg, calcTheme } from './calcmap.mjs';
import { liveTable } from './livetable.mjs';
// one board, S4 (.llm/one-board-plan.md): the overlays drawn by @w40k/board's layer producers (the calc's own markup)
import { rangeRingsLayer, detectRingLayer, startOutlineLayer, screenLayer, trailsLayer, shapeSvg, seeLayer, measureLayer, arriveLayer, heatLayer, dangerLayer, sightLinesLayer, sightShadeLayer, shadeBody as layerShadeBody, photoLayer } from '@w40k/board/layers';
import { objectiveSides } from '@w40k/geometry/board';
import { autoDeploy } from './arena.mjs';
import { captureEntry, entrySteps, entriesFor, entryInfo, putEntry, afterInfo, dropAfter, libLayouts, layoutDisps, cleanScore, DEFAULT_SET, setsFor, newSet, renameSet, copySet, deleteSet, exportSet, importSet, setCoverage } from './deploylib.mjs';
import { plannedPrimary } from './forecast.mjs';
import { carryTokens } from './layoutcopy.mjs';
import { primaryCardHtml } from './primarycard.mjs';
import { RULES as MISSION_RULES } from './missions-11e.mjs';
import { buildReview, playedIndex, deathRounds, matchLog, reviewPath, refKey, startState, outcome, reviewBranch, totalsOf, REVIEW_NAME, luckSpecs, luckPath, luckSummary, turnLosses, LUCK_NOISE } from './review.mjs';

// fixed map colours (not theme tokens): the board reads the same in light and
// dark mode and exports to an image unchanged
const C = {
  mat: '#e6e1d3', edge: '#b8b09a', area: 'rgba(120,112,92,0.38)', areaEdge: '#6f6754', feature: '#5f584a',
  obj: '#1f1f1f', objRing: 'rgba(214,160,0,0.22)', objEdge: '#b88a00', text: '#2b2a26',
  A: '#2a78d6', B: '#d95926', sel: '#f2c200', ruler: '#111111',
  // terrain features by category, as the Event Companion's layout key draws them: dense green, light yellow
  dense: '#2e8b57', light: '#d4ad1c',
};
const featureFill = (p) => C[p.cat] ?? C.feature;
/** The Board's palette and a terrain feature's colour (calcmap.mjs's theme; its tests). */
export { C as BOARD_COLORS, featureFill };
// the map's key to those colours (the cards show no labels for it: the colour is the category)
export const terrainKeyHtml = () => `<div class="terrain-key" id="terrain-key" title="Terrain categories, coloured as in the Event Companion's layout key">`
  + `<span><i style="background:${C.dense}"></i>Dense</span><span><i style="background:${C.light}"></i>Light</span></div>`;

let ctx = null;          // { state, esc, seg, chip, render, persist, openAttack, signature, other }
const LS_KEY = 'w40k_calc_board_v1';

// Tablets (and anything wide) get three columns: my army | the map | the opponent's army.
// A portrait tablet stacks them: the map on top, the two armies side by side below (CSS).
// Phones keep the one-column board with the dock.
const TABLET_Q = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(min-width: 600px) and (min-height: 600px)') : null;
const triMode = () => !!(ctx?.wide?.() || TABLET_Q?.matches);

export function initBoard(c) {
  ctx = c;
  TABLET_Q?.addEventListener?.('change', () => { console.log(`[board] layout: ${triMode() ? 'three columns' : 'phone'}`); ctx.rerender?.(); });
  // Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl+Y redo, on the Board (a tablet with a keyboard)
  if (typeof window !== 'undefined') window.addEventListener('keydown', (ev) => {
    if ((ctx.state.view !== 'board' && ctx.state.view !== 'table') || !(ev.ctrlKey || ev.metaKey) || ev.target?.closest?.('input, textarea, select, [contenteditable]')) return;
    const k = ev.key.toLowerCase();
    const redo = (k === 'z' && ev.shiftKey) || k === 'y';
    if (k !== 'z' && k !== 'y') return;
    ev.preventDefault();
    if (redo ? redoBoard() : undoBoard()) ctx.rerender?.();
  });
  // the branches panel is drawn again when the unit-vs-unit odds of a chance branch are worked out
  ctx.registerHost?.('board-treemap-host', treeMapHtml);
  ctx.registerHost?.('board-next-host', nextTurnHtml);
  ctx.registerHost?.('board-update-host', updateHostHtml);
  // "Ask for a plan": is it switched on for this server? (off without an API key on the server). Not asked while
  // offline - a request that cannot leave the device is logged by the browser as an error - but once back online.
  const askAdvise = () => {
    if (adviseInfo?.enabled || typeof fetch !== 'function' || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    fetch('/api/calc-advise').then(r => (r.ok ? r.json() : null)).then((j) => { adviseInfo = j && j.enabled ? j : { enabled: false }; console.log(`[board] plans from Claude: ${adviseInfo.enabled ? `on (${adviseInfo.model}, ${adviseInfo.effort} effort, ${adviseInfo.perDay} a day)` : 'off on this server'}`); if (adviseInfo.enabled) ctx.rerender?.(); }).catch(() => { adviseInfo = { enabled: false }; });
  };
  askAdvise();
  // the answer being pasted is kept while the Board redraws (a forecast finishing, a unit tapped)
  if (typeof window !== 'undefined') window.addEventListener('input', (ev) => { if (ev.target?.id === 'board-advise-paste') boardState().pasteDraft = ev.target.value; });
  if (typeof window !== 'undefined') window.addEventListener('online', askAdvise);
  ctx.registerHost?.('board-tree-host', () => (document.activeElement?.closest?.('#board-tree') ? document.getElementById('board-tree-host')?.innerHTML ?? '' : treeHtml()));
  try {
    const saved = JSON.parse(localStorage.getItem(LS_KEY) ?? 'null');
    if (saved) Object.assign(boardState(), { settings: saved.settings ?? {}, plans: saved.plans ?? {}, lib: Array.isArray(saved.lib) ? saved.lib : [], libSets: Array.isArray(saved.libSets) ? saved.libSets : [], uNotes: saved.uNotes && typeof saved.uNotes === 'object' ? saved.uNotes : {}, libActive: saved.libActive && typeof saved.libActive === 'object' ? saved.libActive : {} });
  } catch { /* fresh */ }
}

function boardState() {
  const s = ctx.state;
  s.board ??= { settings: {}, plans: {}, lib: [], uNotes: {}, sel: null, sel2: null, mode: 'move', rings: {}, view: null, ruler: null };
  return s.board;
}

/** A section of the selected unit's panel that folds away (▾ / ▴), like "Models left". All start shut;
 *  what the player opens or shuts is remembered per section (b.folds, kept in localStorage) through
 *  re-draws and reloads; app.js passes the native toggle to setBoardFold. */
const FOLDS_KEY = 'w40k_calc_board_folds_v1';
function boardFolds() {
  const b = boardState();
  if (!b.folds) { try { b.folds = JSON.parse(localStorage.getItem(FOLDS_KEY) ?? '{}') ?? {}; } catch { b.folds = {}; } }
  return b.folds;
}
export function setBoardFold(key, open) {
  const f = boardFolds();
  if (!key || f[key] === open) return;
  f[key] = open;
  console.log(`[board] section "${key}" ${open ? 'opened' : 'folded'}`);
  try { localStorage.setItem(FOLDS_KEY, JSON.stringify(f)); } catch { /* best effort */ }
}
function foldHtml(key, label, body, { id = '' } = {}) {
  const isOpen = !!boardFolds()[key];
  return `<details class="more board-fold" data-details="board-fold" data-key="${key}"${id ? ` id="${id}"` : ''} ${isOpen ? 'open' : ''}><summary>${label}</summary>${body}</details>`;
}

function persistBoard() {
  const b = boardState();
  recordHistory();
  try { localStorage.setItem(LS_KEY, boardJson(b)); } catch { /* best effort */ }
}
/** What the Board keeps on the device: settings, plans, the saved-plans library and its plan sets, the 📌 unit notes. */
function boardJson(b) { return JSON.stringify({ settings: b.settings, plans: b.plans, lib: b.lib ?? [], libSets: b.libSets ?? [], libActive: b.libActive ?? {}, uNotes: b.uNotes ?? {} }); }

// ---------------------------------------------------------------------------
// Undo / redo. Every change to a plan is saved through persistBoard(); there the plan is compared with the
// copy kept at the last save, and if it changed, that copy goes on the undo list. So every kind of change
// (a drag, a nudge, a rotation, a formation, placing or removing a unit, a transport, a Scout move, a new
// turn, a branch) can be undone without each action knowing about it. What is on screen (the turn and plan
// shown, selections, rings, overlays) is not a change. Per plan (layout + lists), in memory, up to 30 steps.

const UNDO_MAX = 30;
const VIEW_KEYS = new Set(['cur', 'v', 'meta']);
const planJson = (root) => JSON.stringify(root ?? null, (k, val) => (VIEW_KEYS.has(k) ? undefined : val));
function history() {
  const b = boardState(), key = planKey();
  if (!b.hist || b.hist.key !== key) {
    const root = key ? b.plans[key] ?? null : null;
    b.hist = { key, undo: [], redo: [], last: planJson(root), full: JSON.stringify(root ?? null), note: null };
  }
  return b.hist;
}
function recordHistory() {
  const b = boardState();
  if (!planKey()) return;
  const h = history(), root = b.plans[h.key] ?? null;
  const now = planJson(root);
  if (now === h.last) return;
  // the plan's first save (an empty Deploy step being set up) is a start, not a change
  if (h.last === 'null') { h.last = now; h.full = JSON.stringify(root); return; }
  const before = JSON.parse(h.full);
  const what = planChange(before, root);
  h.undo.push({ full: h.full, ...what });
  if (h.undo.length > UNDO_MAX) h.undo.shift();
  h.redo = [];
  h.note = null;
  h.last = now;
  h.full = JSON.stringify(root);
  console.log(`[board] undo +1: ${what.label} (${h.undo.length} to undo)`);
  refreshUndo();
}
/** What changed between two copies of a plan: a label for the button, and the turn (and unit) to show on undo. */
function planChange(a, z) {
  const name = (tk) => { const [sd, k] = tk.split(':'); return unitInfo(sd, k)?.cu.name ?? tk; };
  const va = a?.variants ?? [], vz = z?.variants ?? [];
  if (va.length !== vz.length) return { label: vz.length > va.length ? 'new branch / plan' : 'removed a plan', vi: Math.min(z?.v ?? 0, Math.max(0, vz.length - 1)), si: null, tk: null };
  // the turn on screen first (that is where you were working), then the others in order
  const order = [];
  const cv = z?.v ?? 0, cs = vz[cv]?.cur ?? 0;
  order.push([cv, cs]);
  vz.forEach((vv, vi) => (vv.steps ?? []).forEach((_, si) => { if (!(vi === cv && si === cs)) order.push([vi, si]); }));
  for (const [vi, si] of order) {
    const sa = va[vi]?.steps ?? [], sz = vz[vi]?.steps ?? [];
    if (sa.length !== sz.length) return { label: sz.length > sa.length ? `added ${sz[sz.length - 1]?.name ?? 'a turn'}` : 'removed a turn', vi, si: Math.min(si, sz.length - 1), tk: null };
    const ta = sa[si]?.tokens ?? {}, tz = sz[si]?.tokens ?? {};
    const tks = [...new Set([...Object.keys(ta), ...Object.keys(tz)])].filter(tk => JSON.stringify(ta[tk] ?? null) !== JSON.stringify(tz[tk] ?? null));
    if (!tks.length) continue;
    const tk = tks.find(k => k === boardState().sel) ?? tks[0];
    const p = ta[tk], q = tz[tk];
    let label;
    if (!p) label = `placed ${name(tk)}`;
    else if (!q) label = `removed ${name(tk)}`;
    else if ((p.in ?? null) !== (q.in ?? null)) label = `${name(tk)} ${q.in ? 'embarked' : 'disembarked'}`;
    else if (JSON.stringify(p.scout ?? null) !== JSON.stringify(q.scout ?? null)) label = `${name(tk)}'s Scout move`;
    else if (p.x !== q.x || p.y !== q.y) label = `moved ${name(tk)} ${Math.hypot(q.x - p.x, q.y - p.y).toFixed(1)}"`;
    else if ((p.rot ?? 0) !== (q.rot ?? 0)) label = `turned ${name(tk)}`;
    else if (JSON.stringify(p.note ?? null) !== JSON.stringify(q.note ?? null)) label = `note on ${name(tk)}`;
    else if ((p.how ?? null) !== (q.how ?? null)) label = `${name(tk)} ${q.how === 'adv' ? 'Advanced' : q.how === 'fb' ? 'Fell Back' : 'normal move'}`;
    else if ((p.roll ?? null) !== (q.roll ?? null)) label = `${name(tk)}'s Advance roll`;
    else if (!!p.ch !== !!q.ch) label = q.ch ? `${name(tk)} charged` : `${name(tk)}'s charge removed`;
    else label = `${name(tk)}'s formation`;
    if (tks.length > 1 && !(p && q && q.in)) label += ` (+${tks.length - 1} more)`;
    return { label, vi, si, tk };
  }
  const nv = vz.findIndex((vv, i) => (vv.note ?? '') !== (va[i]?.note ?? ''));
  if (nv >= 0) return { label: 'the plan\'s note', vi: z?.v ?? 0, si: null, tk: null };
  if (vz.some((vv, i) => JSON.stringify(vv.score ?? null) !== JSON.stringify(va[i]?.score ?? null))) return { label: 'the score sheet', vi: z?.v ?? 0, si: null, tk: null };
  return { label: 'plan change', vi: z?.v ?? 0, si: null, tk: null };
}
/** Put a copy of the plan back (undo / redo) and show the turn where it changed, with that unit selected. */
function restorePlan(full, at) {
  const b = boardState(), h = history();
  const root = JSON.parse(full);
  if (root) {
    if (at?.vi != null && root.variants?.[at.vi]) {
      root.v = at.vi;
      if (at.si != null) root.variants[at.vi].cur = Math.max(0, Math.min(at.si, (root.variants[at.vi].steps?.length ?? 1) - 1));
    }
    b.plans[h.key] = root;
  } else delete b.plans[h.key];
  h.last = planJson(root);
  h.full = JSON.stringify(root);
  const toks = root?.variants?.[root.v ?? 0]?.steps?.[root.variants?.[root.v ?? 0]?.cur ?? 0]?.tokens ?? {};
  b.sel = at?.tk && toks[at.tk] ? at.tk : null; b.sel2 = null;
  persistBoard();
}
function undoBoard() {
  const h = history(), e = h.undo.pop();
  if (!e) return false;
  h.redo.push({ full: h.full, label: e.label, vi: e.vi, si: e.si, tk: e.tk });
  restorePlan(e.full, e);
  h.note = `↶ Undid: ${e.label}`;
  console.log(`[board] undo: ${e.label} (${h.undo.length} left, ${h.redo.length} to redo)`);
  return true;
}
function redoBoard() {
  const h = history(), e = h.redo.pop();
  if (!e) return false;
  h.undo.push({ full: h.full, label: e.label, vi: e.vi, si: e.si, tk: e.tk });
  restorePlan(e.full, e);
  h.note = `↷ Redid: ${e.label}`;
  console.log(`[board] redo: ${e.label} (${h.redo.length} left)`);
  return true;
}
function undoButtons() {
  const h = history(), u = h.undo[h.undo.length - 1], r = h.redo[h.redo.length - 1], esc = ctx.esc;
  return `<button class="icon-btn" data-action="board-undo" id="board-undo" ${u ? '' : 'disabled'} aria-label="${u ? `Undo: ${esc(u.label)}` : 'Nothing to undo'}" title="${u ? `Undo: ${esc(u.label)}` : 'Nothing to undo'}">↶</button>`
    + `<button class="icon-btn" data-action="board-redo" id="board-redo" ${r ? '' : 'disabled'} aria-label="${r ? `Redo: ${esc(r.label)}` : 'Nothing to redo'}" title="${r ? `Redo: ${esc(r.label)}` : 'Nothing to redo'}">↷</button>`
;
}
const undoNote = () => { const h = history(); return h.note ? `<span class="tiny muted" id="board-undo-note">${ctx.esc(h.note)}</span>` : ''; };
function refreshUndo() {
  const host = document.getElementById('board-undo-host');
  if (host) host.innerHTML = undoButtons();
  const nh = document.getElementById('board-undo-note-host');
  if (nh) nh.innerHTML = undoNote();
}

// ---------------------------------------------------------------------------
// Mission / layout selection

function dispOf(side) {
  const b = boardState();
  return b.settings[`disp${side}`] ?? ctx.state.armies[side]?.roster?.force_disposition ?? 'take-and-hold';
}

/** The Force Disposition the list itself names (null: the list does not say). */
function listDisp(side) {
  return ctx.state.armies[side]?.roster?.force_disposition ?? null;
}
/** A disposition picked on the Board that differs from the one the list names. */
function dispOverridden(side) {
  const v = boardState().settings[`disp${side}`], l = listDisp(side);
  return v != null && l != null && v !== l;
}
/**
 * The mission set-up (dispositions, layout, zones) is locked while a game is on the
 * tracker: changing it mid-game swaps both primaries, the deployment map and the
 * board plans under the game. "Change anyway" unlocks it until that game ends.
 */
function setupLocked() {
  const b = boardState();
  const live = !!ctx.gameInProgress?.();
  if (!live) b.unlock = false;
  return live && !b.unlock;
}

function currentLayout() {
  const b = boardState();
  const list = layoutsFor(dispOf('A'), dispOf('B'));
  const v = b.settings.variant ?? 1;
  return list.find(l => l.variant === v) ?? list[0] ?? null;
}

function zoneOf(side) {
  const swap = !!boardState().settings.swapZones;
  return side === 'A' ? (swap ? 2 : 1) : (swap ? 1 : 2);
}

function planKey() {
  const l = currentLayout();
  return l ? `${l.id}|${ctx.signature()}` : null;
}

// Plans for this layout + lists: several variants (e.g. "Main", "Aggressive"),
// each a list of steps (Deploy, Turn 1, ...).
/** The board plan for this layout and these lists, created if it is not there yet (a saved game keeps it). */
export function boardEnsurePlan() { const k = planKey(); if (k && !boardState().plans[k]) planRoot(); }
function planRoot() {
  const b = boardState();
  const k = planKey();
  if (!k) return null;
  let root = b.plans[k] ?? { steps: [{ name: 'Deploy', tokens: {} }], cur: 0 };
  if (root.steps) root = { variants: [{ name: 'Main', steps: root.steps, cur: root.cur ?? 0 }], v: 0 }; // older single-plan saves
  ensureIds(root.variants);
  root.v = Math.min(root.v ?? 0, root.variants.length - 1);
  // which layout and lists this plan belongs to (to offer my deployment against another opponent)
  const l = currentLayout();
  if (l && ctx.sideSig) root.meta = { layout: l.id, a: ctx.sideSig('A'), b: ctx.sideSig('B'), aName: ctx.listName?.('A') ?? '', bName: ctx.listName?.('B') ?? '' };
  b.plans[k] = root;
  return root;
}

const sideTokens = (root, X) => root.variants.reduce((n, vv) => n + vv.steps.reduce((m, st) => m + Object.keys(st?.tokens ?? {}).filter(tk => tk.startsWith(`${X}:`)).length, 0), 0);
/** A plan I made on this layout with the same list of mine against another opponent (the newest with units placed). */
function reusablePlan() {
  const b = boardState(), root = planRoot(), l = currentLayout();
  const me = ctx.me?.() ?? 'A';
  if (!root || !l || !ctx.sideSig || sideTokens(root, me) > 0) return null;
  const mySig = ctx.sideSig(me), key = me === 'A' ? 'a' : 'b';
  let best = null;
  for (const [k, r] of Object.entries(b.plans)) {
    if (r === root || !r?.variants || r.meta?.layout !== l.id || r.meta[key] !== mySig) continue;
    const n = sideTokens({ variants: r.variants.filter(vv => !vv.live) }, me);
    if (n > 0 && (!best || n > best.n)) best = { k, root: r, n, vs: r.meta[me === 'A' ? 'bName' : 'aName'] || 'another opponent' };
  }
  return best;
}
/** Copy my side of that plan here (every variant and step); the enemy's tokens here stay. */
function reusePlan() {
  const src = reusablePlan();
  const root = planRoot();
  if (!src || !root) return false;
  const me = ctx.me?.() ?? 'A';
  const mineOnly = (tokens) => Object.fromEntries(Object.entries(tokens ?? {}).filter(([tk]) => tk.startsWith(`${me}:`)).map(([tk, pos]) => [tk, { ...pos }]));
  const theirs = (tokens) => Object.fromEntries(Object.entries(tokens ?? {}).filter(([tk]) => !tk.startsWith(`${me}:`)));
  const clone = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));
  root.variants = src.root.variants.filter(sv => !sv.live).map((sv, vi) => ({
    name: sv.name, cur: 0, id: sv.id, parent: sv.parent ?? null, from: sv.from ?? null, when: sv.when, splits: clone(sv.splits), branch: clone(sv.branch),
    // a shared turn of a branch stays shared (null)
    steps: sv.steps.map((st, si) => (st ? { name: st.name, tokens: { ...theirs(root.variants[vi]?.steps[si]?.tokens ?? root.variants[0]?.steps[Math.min(si, (root.variants[0]?.steps.length ?? 1) - 1)]?.tokens), ...mineOnly(st.tokens) } } : null)),
  }));
  root.v = 0;
  console.log(`[board] reused my deployment from the plan vs ${src.vs}: ${src.n} unit positions`);
  return true;
}
// ---- saved plans library (deploylib.mjs): my deployment, and if I want the turns after it, kept by name for a
// layout ("A – Aggressive", "A – Defensive"), whoever the opponent is. Kept with the board plans (w40k_calc_board_v1,
// so in the backup too). Loaded into a plan of its own; from the other deployment zone it is turned round.
const mySide = () => (ctx.state.armies[ctx.me?.()] ? ctx.me() : 'A');
const myUnits = () => (ctx.state.armies[mySide()]?.units ?? []).map(u => ({ key: u.key, name: u.name }));
/** Practice deployment (app.js): the side that is the empty stand-in opponent, or null in a real game. */
const practiceOpp = () => (['A', 'B'].find(X => ctx.state.armies[X]?.practice) ?? null);
/** A layout's label: "Layout B · Search and Destroy · you play Take and Hold" (my mission from my disposition). */
function layoutLabel(l, myDisp = null) {
  const [d1, d2] = layoutDisps(l);
  const mine = myDisp === d2 ? d2 : myDisp === d1 ? d1 : d1, theirs = mine === d1 ? d2 : d1;
  const ms = missionsFor(mine, theirs);
  return { letter: layoutLetter(l.variant), dep: DEPLOYMENTS[l.deployment]?.name ?? '', vs: `${dispositionName(mine)} v ${dispositionName(theirs)}`, mission: ms.A ?? '' };
}
/**
 * 🗺 Coverage (1.211.0): every layout I can get with my Force Disposition - one group per opponent's disposition, with
 * the mission I play there - and the active set's plans on each: ✅ planned, ⬜ not yet. In a practice (no opponent) a
 * tap opens that layout and mission to plan it. Plans saved with another disposition of mine are listed after.
 * (Was "Saved on other layouts": the same id and rows, so the practice flow keeps working.)
 */
function libAllHtml(l, army) {
  const b = boardState(), esc = ctx.esc, me = mySide(), disp = dispOf(me), set = activeSet(army.faction);
  const cov = setCoverage(b.lib, LAYOUTS, { faction: army.faction, set, disp, opps: [disp, ...DISPOSITIONS.map(d => d.id).filter(d => d !== disp)] });
  if (!cov.total && !cov.other.length) return '';
  const practice = !!practiceOpp(), locked = setupLocked();
  // what a tap can open: in a practice every layout; in a game the layouts of this pairing (A, B, C)
  const canOpen = (id) => !locked && (practice || LAYOUTS.find(x => x.id === id)?.matchup === l.matchup);
  const newest = (id) => entriesFor(b.lib, id, army.faction, set);
  const row = (x, d, label, sub = '') => {
    const here = x.id === l.id, done = x.plans.length > 0, open = canOpen(x.id), es = newest(x.id);
    const head = `<span aria-hidden="true">${done ? '✅' : '⬜'}</span> <b>Layout ${esc(layoutLetter(x.variant))}</b> · ${esc(label)}${sub}${here ? ' <span class="tag">on screen</span>' : ''}`;
    // the whole row opens the layout with its newest plan; with several plans, each name opens that one
    const main = open ? `<button class="cov-open" data-action="board-lib-open" data-layout="${esc(x.id)}" data-disp="${esc(d ?? '')}" data-id="${esc(es[0]?.id ?? '')}" title="${done ? `Go to Layout ${esc(layoutLetter(x.variant))} with “${esc(es[0]?.name ?? '')}” on the board` : `Go to Layout ${esc(layoutLetter(x.variant))} to plan it`}">${head}<span class="cov-go" aria-hidden="true">›</span></button>`
      : `<div class="small">${head}</div>`;
    const plans = done ? (open && es.length > 1 ? `<div class="cov-plans">${es.map(e => `<button class="chip" data-action="board-lib-open" data-layout="${esc(x.id)}" data-disp="${esc(e.disp ?? d ?? '')}" data-id="${esc(e.id)}" title="Go there with this plan on the board">${esc(e.name)}</button>`).join('')}</div>`
      : `<div class="tiny cov-names">${x.plans.map(esc).join(' · ')}</div>`) : `<div class="tiny muted cov-names">no plan yet</div>`;
    return `<div class="lib-other cov-row ${done ? 'done' : 'gap'}${here ? ' here' : ''}${open ? ' open' : ''}" data-layout="${esc(x.id)}" data-planned="${done ? 1 : 0}"><div class="grow">${main}${plans}</div></div>`;
  };
  const groups = cov.groups.map(g => `<div class="cov-group" data-opp="${esc(g.opp)}"><div class="cov-h tiny"><b>v ${esc(dispositionName(g.opp))}</b>${missionsFor(disp, g.opp).A ? ` · you play ${esc(missionsFor(disp, g.opp).A)}` : ''} <span class="muted">· ${g.layouts.filter(x => x.plans.length).length}/${g.layouts.length}</span></div>${g.layouts.map(x => row(x, disp, DEPLOYMENTS[x.deployment]?.name ?? '')).join('')}</div>`).join('');
  const other = cov.other.length ? `<div class="cov-group" id="board-cov-other"><div class="cov-h tiny"><b>Planned with another of your dispositions</b></div>${cov.other.map((o) => {
    const lay = LAYOUTS.find(x => x.id === o.layout);
    if (!lay) return '';
    const lb = layoutLabel(lay, o.disp ?? disp);
    return row({ id: o.layout, variant: lay.variant, plans: o.plans }, o.disp, lb.dep, ` <span class="tiny muted">· ${esc(lb.vs)}${lb.mission ? ` · you play ${esc(lb.mission)}` : ''}</span>`);
  }).join('')}</div>` : '';
  const pct = cov.total ? Math.round(cov.planned / cov.total * 100) : 0;
  const how = locked ? 'The set-up is locked while a game is on the tracker.'
    : practice ? 'Tap a layout to go to it with its plan on the board (or to plan it).'
    : 'Tap Layout A, B or C of this pairing to go to it with its plan. The others need another opponent: with no opponent (Armies › 🎯 Practise) every layout opens.';
  // (stays open through a re-draw and the next visit, like the other folds: going through the gaps one by one)
  return `<details class="more" id="board-lib-all" data-details="board-fold" data-key="cover" ${boardFolds().cover ? 'open' : ''} data-planned="${cov.planned}" data-total="${cov.total}" style="margin-top:8px"><summary class="small">🗺 Coverage: <b>${cov.planned} of ${cov.total}</b> layouts planned for ${esc(dispositionName(disp))}${cov.other.length ? ` · +${cov.other.length} with another disposition` : ''}</summary>
    <div class="cov-bar" aria-hidden="true"><span style="width:${pct}%"></span></div>
    <div class="tiny muted" style="margin-top:4px">${how}</div>
    ${groups}${other}</details>`;
}
// ---- plan sets (1.207.0): one game plan for an army across every layout (deploylib.mjs). One set per army is active:
// saving puts the plan in it, a game on any layout lists its plans; a set goes to a file and comes back whole.
function activeSet(faction) {
  const b = boardState(), id = b.libActive?.[faction];
  return id && setsFor(b.libSets, b.lib, faction).some(x => x.id === id) ? id : DEFAULT_SET;
}
function setName(faction, id) { return setsFor(boardState().libSets, [], faction).find(x => x.id === id)?.name ?? 'My plans'; }
function setActive(faction, id) { const b = boardState(); b.libActive = { ...(b.libActive ?? {}), [faction]: id }; }
/** The set bar on top of the library card: which set, and new / copy / rename / delete / export / import. */
function setBarHtml(faction) {
  const b = boardState(), esc = ctx.esc, sets = setsFor(b.libSets, b.lib, faction), cur = activeSet(faction);
  const x = sets.find(s => s.id === cur), own = cur !== DEFAULT_SET;
  const opt = (s) => `<option value="${esc(s.id)}" ${s.id === cur ? 'selected' : ''}>${esc(s.name)} · ${s.n} plan${s.n === 1 ? '' : 's'}${s.n ? ` on ${s.layouts} layout${s.layouts === 1 ? '' : 's'}` : ''}</option>`;
  return `<div class="lib-sets" id="board-lib-sets" data-set="${esc(cur)}" data-sets="${sets.length}">
    <div class="row" style="gap:6px;align-items:center"><span class="lab tiny muted" style="white-space:nowrap">🗃 Plan set</span>
      <select class="sel grow" data-input="board-lib-set" id="board-lib-set" aria-label="Plan set: the plans that load in a game, on every layout">${sets.map(opt).join('')}</select></div>
    <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap;margin-top:6px">
      <button class="chip" data-action="board-lib-set-new" id="board-lib-set-new" title="A new, empty plan set for this army: save a plan for each layout into it">＋ New set</button>
      <button class="chip" data-action="board-lib-set-copy" id="board-lib-set-copy" ${x?.n ? '' : 'disabled'} title="A copy of this set and all its plans, to make a variant">⧉ Copy</button>
      ${own ? `<button class="chip" data-action="board-lib-set-rename" id="board-lib-set-rename" title="Rename this plan set">✎ Rename</button>` : ''}
      ${own || x?.n ? `<button class="chip" data-action="board-lib-set-delete" id="board-lib-set-delete" title="${own ? 'Delete this plan set and its plans' : 'Delete every plan in My plans'}">✕ ${own ? 'Delete' : 'Empty'}</button>` : ''}
      <button class="chip" data-action="board-lib-set-export" id="board-lib-set-export" ${x?.n ? '' : 'disabled'} title="Save this set, every layout, to a file: open it on another device or give it to a friend">⤓ Export set</button>
      <label class="chip" style="cursor:pointer" id="board-lib-set-import" title="Add a plan set from a file exported here">⤒ Import set<input type="file" accept="application/json,.json" data-input="board-lib-set-file" hidden></label></div>
    ${b.setNote ? `<div class="tiny" id="board-lib-set-note" style="margin-top:6px">${esc(b.setNote)}</div>` : ''}</div>`;
}
/** Read a plan set file and add it as a new set (made active). */
async function importSetFile(file, faction) {
  const b = boardState();
  let data = null;
  try { data = JSON.parse(await file.text()); } catch { /* not JSON */ }
  const r = importSet(b.lib, b.libSets, data);
  if (r.error) { b.setNote = r.error; console.log(`[board] plan sets: import of "${file.name}" refused: ${r.error}`); ctx.rerender?.(); return; }
  b.lib = r.lib; b.libSets = r.sets;
  setActive(r.set.faction || faction, r.set.id);
  const other = r.set.faction && r.set.faction !== faction;
  b.setNote = `Imported “${r.set.name}”: ${r.n} plan${r.n === 1 ? '' : 's'}${r.skipped ? ` (${r.skipped} could not be read)` : ''}.${other ? ` It is a ${r.set.faction} set: it shows with that army.` : ''}`;
  console.log(`[board] plan sets: imported "${r.set.name}" (${r.set.faction || 'any army'}) from "${file.name}": ${r.n} plans, ${r.skipped} skipped; ${b.lib.length} saved in all`);
  persistBoard();
  ctx.rerender?.();
}
/** The library card on the Deploy step: save the path on screen, load a saved one. On the live table: save it. */
function libHtml() {
  const b = boardState(), p = plan(), l = currentLayout(), esc = ctx.esc;
  const me = mySide(), army = ctx.state.armies[me];
  if (!l || !p || p.drill || !army || army.practice) return '';
  if (p.live) return libLiveHtml(l, me);
  if (curIndex() !== 0) return '';
  const set = activeSet(army.faction), list = entriesFor(b.lib, l.id, army.faction, set);
  const steps = curSteps(), turns = steps.length - 1;
  const mine = Object.keys(steps[0]?.tokens ?? {}).filter(tk => tk.startsWith(`${me}:`)).length;
  const zone = zoneOf(me), letter = layoutLetter(l.variant), depName = DEPLOYMENTS[l.deployment]?.name ?? '';
  const practice = practiceOpp();
  const rows = list.map((e) => {
    const inf = entryInfo(e), mirror = (e.zone ?? 1) !== zone;
    return `<div class="lib-row" data-lib="${esc(e.id)}" data-turns="${inf.turns}" data-mirror="${mirror ? 1 : 0}" style="margin-top:6px;padding-top:6px;border-top:1px solid var(--line, #ddd)">
      <div class="small"><b>${esc(e.name)}</b> <span class="tiny muted">· ${inf.units} unit${inf.units === 1 ? '' : 's'} · deployment${inf.turns ? ` + ${inf.turns} turn${inf.turns === 1 ? '' : 's'}` : ''}${inf.notes ? ` · 📝 ${inf.notes}` : ''}${mirror ? ' · ⇅ other zone: loads turned round' : ''}</span></div>
      ${e.note ? `<div class="tiny lib-note" style="margin-top:2px">🧭 ${esc(e.note)}</div>` : ''}
      <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap;margin-top:4px">
      <button class="chip" data-action="board-lib-load" data-id="${esc(e.id)}" title="Your units where this deployment has them; the turns after it you plan as the game goes">⤓ Load deployment</button>
      ${inf.turns ? `<button class="chip" data-action="board-lib-load" data-id="${esc(e.id)}" data-turns="1" title="The deployment and the ${inf.turns} planned turn${inf.turns === 1 ? '' : 's'} after it. Off plan? ✂ Drop later turns on the turn it changes">⤓ + ${inf.turns} turn${inf.turns === 1 ? '' : 's'}</button>` : ''}
      <span class="grow"></span>
      <button class="icon-btn" data-action="board-lib-rename" data-id="${esc(e.id)}" aria-label="Rename the saved plan ${esc(e.name)}">✎</button>
      <button class="icon-btn" data-action="board-lib-delete" data-id="${esc(e.id)}" aria-label="Delete the saved plan ${esc(e.name)}">✕</button></div></div>`;
  }).join('');
  const note = b.libNote && b.libNote.layout === l.id ? `<div class="tiny" id="board-lib-note" style="margin-top:6px">${esc(b.libNote.text)}</div>` : '';
  const pBox = practice ? `<div class="warnbox" id="board-practice" style="margin:0 0 8px">🎯 <b>Practice: no opponent.</b> Pick the opponent's Force Disposition and the layout below, place your units, then save the deployment: it loads in any real game on this layout (and one saved in a game loads here).</div>` : '';
  return `<div class="card" id="board-lib" data-n="${list.length}" data-practice="${practice ? 1 : 0}" style="margin-top:8px">${pBox}
    ${setBarHtml(army.faction)}
    <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap;margin-top:6px"><span class="small grow">📚 <b>${esc(setName(army.faction, set))}</b> · Layout ${esc(letter)} · ${esc(depName)}</span>
      <button class="chip" data-action="board-lib-save" id="board-lib-save" ${mine ? '' : 'disabled'} title="Keep where your units are now, by name, for any game on this layout">💾 Save deployment</button>
      ${turns ? `<button class="chip" data-action="board-lib-save" data-turns="1" id="board-lib-save-turns" ${mine ? '' : 'disabled'} title="Keep the deployment and the ${turns} turn${turns === 1 ? '' : 's'} planned after it">💾 Save with ${turns} turn${turns === 1 ? '' : 's'}</button>` : ''}</div>
    ${list.length ? rows : `<div class="tiny muted" style="margin-top:4px">${mine ? `Nothing in this set for this layout yet: save this deployment to load it in any game on it.` : 'Place your units, then save the deployment by name (e.g. Aggressive) to load it in any game on this layout.'} Saved from one zone, it loads turned round in the other.</div>`}
    ${note}${libAllHtml(l, army)}</div>`;
}
/** On the live table (a game under way): keep where my units are on the step on screen as a saved deployment. */
function libLiveHtml(l, me) {
  const b = boardState(), esc = ctx.esc, army = ctx.state.armies[me];
  const st = curSteps()[curIndex()], mine = Object.keys(st?.tokens ?? {}).filter(tk => tk.startsWith(`${me}:`)).length;
  const n = entriesFor(b.lib, l.id, army.faction, activeSet(army.faction)).length, onDeploy = curIndex() === 0;
  const note = b.libNote && b.libNote.layout === l.id ? `<div class="tiny" id="board-lib-note" style="margin-top:6px">${esc(b.libNote.text)}</div>` : '';
  return `<div class="card" id="board-lib" data-live="1" data-n="${n}" style="margin-top:8px">
    <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap"><span class="small grow">📚 <b>${esc(setName(army.faction, activeSet(army.faction)))}</b> · Layout ${esc(layoutLetter(l.variant))}${n ? ` · ${n} saved` : ''}</span>
      <button class="chip" data-action="board-lib-save" data-live="1" id="board-lib-save-live" ${mine ? '' : 'disabled'} title="Keep where your units are on ${esc(st?.name ?? 'this step')} as a deployment for this layout: load it in any game on it, or practise it with no opponent">💾 Save ${onDeploy ? 'this deployment' : `${esc(st?.name ?? 'this step')} as a deployment`}</button></div>
    <div class="tiny muted" style="margin-top:4px">${onDeploy ? 'The deployment as it went on the table.' : 'Your units where they are on this step. For the deployment itself, go to the Deploy step first.'}</div>${note}</div>`;
}
// ---- Notes (1.185): why a unit is where it is, and what it does next. On each unit's position in a step
// (pos.note = { why, next, tags }): a note on Deploy is why it deploys there, one on Turn 1 the plan for that turn. A
// new turn starts without them (the units are somewhere else by then). The whole plan has one note of its own (on the
// path's first plan: variant.note). Saved deployments keep both, so notes go with them between practice and games;
// on the live table the plan it came from is shown as a reminder (read only).
const NOTE_MAX = 200, PLAN_NOTE_MAX = 300;
const NOTE_TAGS = [['obj', '🎯', 'Objective'], ['screen', '🛡', 'Screen'], ['hide', '🙈', 'Hide'], ['strike', '⚔', 'Strike'], ['action', '📜', 'Action'], ['reserve', '⏳', 'Reserve']];
const tagIcons = (n) => (n?.tags ?? []).map(t => NOTE_TAGS.find(x => x[0] === t)?.[1] ?? '').join('');
const tagNames = (n) => (n?.tags ?? []).map(t => NOTE_TAGS.find(x => x[0] === t)?.[2]).filter(Boolean);
/** A position's note, or null when it has nothing in it. */
function noteOf(pos) { const n = pos?.note; return n && (n.why || n.next || n.tags?.length) ? n : null; }
/** A unit's standing note (📌, 1.209.0): kept for its list, so every plan, layout and game with that list shows it. */
function stNote(tk) { const [X, key] = String(tk ?? '').split(':'); return standingNote(boardState().uNotes, ctx.state.armies[X], key); }
/** Change a position's note (strings trimmed and cut; an empty note is taken off). */
function setNote(pos, patch) {
  const n = { ...(pos.note ?? {}), ...patch };
  for (const k of ['why', 'next']) { const v = String(n[k] ?? '').trim().slice(0, NOTE_MAX); if (v) n[k] = v; else delete n[k]; }
  if (!n.tags?.length) delete n.tags;
  if (Object.keys(n).length) pos.note = n; else delete pos.note;
}
/** The first plan of the path on screen (it holds the plan's own note). */
function notePlan() { const root = planRoot(); return root ? root.variants[rootOf(root.variants, Math.min(root.v, root.variants.length - 1))] : null; }
/** On the live table: the plan it was made from (its notes are the reminder), else null. */
function liveSource() {
  const root = planRoot(), lv = livePlan();
  if (!root || !lv) return null;
  const i = root.variants.findIndex(v => !v.live && v.name === lv.liveFrom);
  const k = i >= 0 ? i : root.variants.findIndex(v => !v.live);
  return k >= 0 ? { v: root.variants[k], steps: resolveSteps(root.variants, k) } : null;
}
// ---- ⇢ Move to plan (1.202.0): on the live table, my units go where the plan behind it has them at the end of the
// battle round on screen (its last turn after that); the ones that went differently are then moved by hand. Units
// destroyed or not in this game stay off; the opponent's units are not touched. One change: ↶ Undo puts them back.
const TO_PLAN_KEYS = ['x', 'y', 'rot', 'per', 'gap', 'mo', 'in', 'ch'];
/** The moves "Move to plan" would make on the step on screen: { name, at, beyond, step, moves: [{ tk, p }] } or null. */
function planMovesNow() {
  const lv = livePlan(), src = lv ? liveSource() : null, si = curIndex();
  if (!src || si < 1) return null;
  const me = ctx.me?.() ?? 'A', last = src.steps.length - 1, at = Math.min(si, last);
  const plan = src.steps[at]?.tokens ?? {}, here = curSteps()[si]?.tokens ?? {};
  const moves = [];
  for (const [tk, p] of Object.entries(plan)) {
    if (!p || !tk.startsWith(`${me}:`)) continue;
    const u = unitInfo(...tk.split(':'));
    if (!u || u.dead || lv.out?.[tk]) continue;
    const h = here[tk];
    const same = h && (h.in ?? null) === (p.in ?? null) && (p.in != null || Math.hypot(h.x - p.x, h.y - p.y) <= GHOST_MIN);
    if (!same) moves.push({ tk, p });
  }
  return { name: src.v.name, at, beyond: si > last, step: at === 0 ? 'deployment' : `the end of ${src.steps[at]?.name ?? ''}`, moves };
}
function moveToPlan() {
  const pm = planMovesNow(), lv = livePlan(), si = curIndex(), st = curSteps()[si];
  if (!pm || !pm.moves.length || !st) return 0;
  st.tokens ??= {};
  for (const { tk, p } of pm.moves) {
    const pos = st.tokens[tk] ?? (st.tokens[tk] = {});
    for (const k of TO_PLAN_KEYS) { if (p[k] === undefined) delete pos[k]; else pos[k] = cloneJson(p[k]); }
    // how it moved: as the plan says when the player set it there, else worked out from the distance (autoHow)
    if (p.how && !p.howAuto) { pos.how = p.how; if (p.roll != null) pos.roll = p.roll; else delete pos.roll; delete pos.howAuto; }
    else { delete pos.how; delete pos.howAuto; delete pos.roll; autoHow(tk); }
  }
  const n = pm.moves.length;
  boardState().toPlanNote = { id: lv.id, si, text: `Moved ${n} unit${n === 1 ? '' : 's'} to where “${pm.name}” has ${n === 1 ? 'it' : 'them'} at ${pm.step}${pm.beyond ? ' (the plan’s last turn)' : ''}. Move any that went differently on the table; ↶ Undo puts them back.` };
  console.log(`[board] live table: moved ${n} unit(s) to the plan "${pm.name}" at ${pm.step} (${pm.moves.map(m => m.tk).join(', ')})`);
  persistBoard();
  return n;
}
/** A unit's notes in the plan behind the live table: [{ step, note }] for Deploy and the battle round on screen. */
function liveNotes(tk) {
  const src = liveSource();
  if (!src) return [];
  const at = Math.min(curIndex(), src.steps.length - 1), out = [];
  for (const i of [...new Set([0, at])]) { const n = noteOf(src.steps[i]?.tokens?.[tk]); if (n) out.push({ step: src.steps[i].name ?? (i ? `Turn ${i}` : 'Deploy'), note: n }); }
  return out;
}
/** The note shown for a unit on the map and in the lists: this step's (on the live table: its plan's). */
function noteFor(tk) {
  if (livePlan()) { const l = liveNotes(tk); return l.length ? l[l.length - 1].note : null; }
  return noteOf(stepTokens()[tk]);
}
/** The note of the turn before for this unit (what it was meant to do next). */
function prevNote(tk) {
  const i = curIndex();
  if (i < 1 || livePlan()) return null;
  const st = curSteps()[i - 1], n = noteOf(st?.tokens?.[tk]);
  return n?.next ? { step: st.name ?? (i - 1 ? `Turn ${i - 1}` : 'Deploy'), next: n.next } : null;
}
const noteLine = (n, esc) => `${tagIcons(n) ? `<span title="${esc(tagNames(n).join(', '))}">${tagIcons(n)}</span> ` : ''}${n.why ? esc(n.why) : ''}${n.next ? `${n.why ? ' ' : ''}<span class="muted">→ ${esc(n.next)}</span>` : ''}`;
/** In the selected unit's panel: why here, what next and the tags (on the live table: the plan's, read only). */
function notesPanel(s1) {
  const esc = ctx.esc, p = plan();
  if (!p) return '';
  if (p.live) {
    const l = liveNotes(s1.tk), sn = stNote(s1.tk);
    if (!l.length && !sn) return '';
    return `<div class="note-box" id="board-unit-notes" data-live="1">${sn ? `<div class="small" id="board-unote-read">📌 <b>${esc(sn)}</b></div>` : ''}${l.length ? `<div class="tiny muted"${sn ? ' style="margin-top:4px"' : ''}>📝 Your plan for it (“${esc(liveSource()?.v.name ?? '')}”)</div>` : ''}
      ${l.map(x => `<div class="small" style="margin-top:2px"><b>${esc(x.step)}:</b> ${noteLine(x.note, esc)}</div>`).join('')}</div>`;
  }
  if (p.drill) return '';
  const pos = stepTokens()[s1.tk], n = noteOf(pos) ?? {}, prev = prevNote(s1.tk), stepName = curSteps()[curIndex()]?.name ?? '';
  const on = new Set(n.tags ?? []);
  // folded by default, like "Show around it" (1.197.0): the summary says if the unit has a note on this step
  const has = !!(n.why || n.next || on.size);
  // the standing note (📌): for this unit in every plan with this list, not only this one
  const army = ctx.state.armies[s1.side], scope = notesScope(army), sn = stNote(s1.tk);
  const listName = army?.name ? `list “${esc(army.name)}”` : `this ${esc(army?.faction ?? '')} list`;
  const label = `📝 Notes&nbsp;<span class="tiny muted">·&nbsp;${esc(stepName)}</span>${sn ? `&nbsp;<span class="tiny" id="board-unote-has" title="${esc(sn)}">📌</span>` : ''}${has ? `&nbsp;<span class="tiny" id="board-notes-has" title="${esc([...tagNames(n), n.why, n.next].filter(Boolean).join(' · '))}">${tagIcons(n) || '✎'}</span>` : ''}`;
  const standing = scope ? `<div class="tiny muted" style="margin-top:2px">📌 Every plan with ${listName}</div>
    <textarea class="sel unote" rows="${Math.min(5, Math.max(2, Math.ceil(sn.length / 36)))}" style="margin-top:4px;width:100%;resize:vertical;font:inherit" data-input="board-unote" data-tk="${esc(s1.tk)}" id="board-unote" maxlength="${UNOTE_MAX}" placeholder="Always, e.g. Deep strike Turn 2; never a screen" aria-label="A note for this unit in every plan with this list">${esc(sn)}</textarea>
    <div class="tiny muted" style="margin-top:8px">📝 This plan · ${esc(stepName)}</div>` : '';
  return foldHtml('notes', label, `<div class="note-box" id="board-unit-notes" data-tk="${esc(s1.tk)}">${standing}
    ${prev ? `<div class="tiny" id="board-note-prev" style="margin-top:2px">Planned on ${esc(prev.step)}: <b>${esc(prev.next)}</b></div>` : ''}
    <div class="chips" style="margin-top:4px">${NOTE_TAGS.map(([id, ic, nm]) => `<button class="chip ${on.has(id) ? 'on' : ''}" data-action="board-note-tag" data-tag="${id}" aria-pressed="${on.has(id)}">${ic} ${nm}</button>`).join('')}</div>
    <input class="sel" style="margin-top:6px;width:100%" data-input="board-note" data-tk="${esc(s1.tk)}" data-si="${curIndex()}" data-field="why" id="board-note-why" maxlength="${NOTE_MAX}" value="${esc(n.why ?? '')}" placeholder="${curIndex() ? 'Why it goes here this turn' : 'Why here? e.g. out of sight of their Lascannons'}" aria-label="Why this unit is here">
    <input class="sel" style="margin-top:6px;width:100%" data-input="board-note" data-tk="${esc(s1.tk)}" data-si="${curIndex()}" data-field="next" id="board-note-next" maxlength="${NOTE_MAX}" value="${esc(n.next ?? '')}" placeholder="Next? e.g. Turn 1: onto the centre objective" aria-label="What this unit does next">
    ${scope ? `<div class="row" style="gap:6px;margin-top:6px;align-items:center;flex-wrap:wrap"><button class="chip" data-action="board-unote-keep" data-tk="${esc(s1.tk)}" id="board-unote-keep" title="Copy this plan's note on the unit (tags, why, next) into its 📌 note, for every plan with ${listName}">📌 Keep for every plan</button>${boardState().unoteMsg?.tk === s1.tk ? `<span class="tiny muted" id="board-unote-msg">${esc(boardState().unoteMsg.text)}</span>` : ''}</div>` : ''}
  </div>`, { id: 'board-notes-fold' });
}
/** The notes card: the plan's note and every unit's note on this step (on the live table: the plan's, as a reminder). */
function notesCardHtml() {
  const b = boardState(), p = plan(), esc = ctx.esc, st = ctx.state;
  if (!p || p.drill || !st.armies.A || !st.armies.B) return '';
  const live = !!p.live, src = live ? liveSource() : null;
  const np = live ? src?.v : notePlan();
  const stepName = curSteps()[curIndex()]?.name ?? '';
  const units = [];
  for (const X of ['A', 'B']) for (const u of st.armies[X].units) {
    const tk = `${X}:${u.key}`, n = noteFor(tk), sn = stNote(tk);
    if (n || sn) units.push({ tk, X, name: u.name, n, sn });
  }
  const me = mySide();
  units.sort((a, c) => (a.X === me ? 0 : 1) - (c.X === me ? 0 : 1));
  const rows = units.map(r => `<div class="note-row" data-note="${esc(r.tk)}" style="margin-top:6px"><button class="linkish small" data-action="board-pick" data-tk="${esc(r.tk)}" style="color:var(--side-${r.X.toLowerCase()}-ink)"><b>${esc(r.name)}</b></button>
      ${r.sn ? `<div class="small" data-unote="${esc(r.tk)}">📌 ${esc(r.sn)}</div>` : ''}${r.n ? `<div class="small">${noteLine(r.n, esc)}</div>` : ''}</div>`).join('');
  const open = b.notesOpen ?? true;
  const head = `<div class="row" style="gap:6px;align-items:center;flex-wrap:wrap"><span class="small grow">📝 <b>${live ? 'Your plan' : 'Notes'}</b> <span class="tiny muted">· ${live ? `from “${esc(src?.v.name ?? '')}”` : esc(stepName)} · ${units.length} unit${units.length === 1 ? '' : 's'}</span></span>
      ${ctx.chip('board-note-map', !!b.noteMap, '🏷 On map', 'id="board-note-map" title="Show each unit\'s tags and why on the map"')}
      <button class="icon-btn" data-action="board-notes-toggle" aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} the notes">${open ? '▴' : '▾'}</button></div>`;
  if (!open) return `<div class="card" id="board-notes" data-n="${units.length}" data-open="0">${head}</div>`;
  const planNote = live ? (np?.note ? `<div class="small" id="board-plan-note-read" style="margin-top:6px">🧭 <b>${esc(np.note)}</b></div>` : '')
    : `<textarea class="sel" rows="2" style="margin-top:6px;width:100%;resize:vertical;font:inherit" data-input="board-plan-note" data-vid="${esc(np?.id ?? '')}" id="board-plan-note" maxlength="${PLAN_NOTE_MAX}" placeholder="🧭 The plan in a line, e.g. castle left, Allarus deep strike T2" aria-label="The plan in a line">${esc(np?.note ?? '')}</textarea>`;
  const empty = units.length ? '' : `<div class="tiny muted" style="margin-top:6px">${live ? 'The plan behind the live table has no unit notes for this round.' : 'Tap a unit, then say why it is here and what it does next (or tap a tag). Notes are kept with the plan and with a saved deployment; a 📌 note is kept for the unit in every plan with its list.'}</div>`;
  const msg = b.notesMsg ? `<div class="tiny" id="board-notes-msg" style="margin-top:6px">${esc(b.notesMsg)}</div>` : '';
  return `<div class="card" id="board-notes" data-n="${units.length}" data-open="1">${head}${planNote}${rows}${empty}
    ${units.length || np?.note ? `<div class="row" style="margin-top:8px"><button class="chip" data-action="board-notes-copy" id="board-notes-copy" title="Copy the plan and the notes as text (a briefing to keep or send)">📋 Copy as text</button></div>` : ''}${msg}</div>`;
}
/** The plan and its notes as plain text (📋 Copy as text). */
function notesText() {
  const st = ctx.state, l = currentLayout(), live = !!livePlan(), src = live ? liveSource() : null, np = live ? src?.v : notePlan();
  const lines = [`${np?.name ?? 'Plan'} · ${l ? `Layout ${layoutLetter(l.variant)} · ${DEPLOYMENTS[l.deployment]?.name ?? ''}` : ''} · ${curSteps()[curIndex()]?.name ?? ''}`];
  if (np?.note) lines.push(`Plan: ${np.note}`);
  for (const X of ['A', 'B']) for (const u of st.armies[X]?.units ?? []) {
    const n = noteFor(`${X}:${u.key}`), sn = stNote(`${X}:${u.key}`);
    if (!n && !sn) continue;
    const tags = n ? tagNames(n) : [];
    lines.push(`• ${u.name}${sn ? ` 📌 ${sn}` : ''}${tags.length ? ` [${tags.join(', ')}]` : ''}${n?.why ? `: ${n.why}` : ''}${n?.next ? ` → next: ${n.next}` : ''}`);
  }
  return lines.join('\n');
}
/** On the map: a ✎ by each unit with a note; with 🏷 On map, its tags and why under it. */
function noteSvg(t, fontK, rot) {
  const n = noteFor(t.tk);
  if (!n) return '';
  const rad = (m) => m.fp.r ?? Math.max(m.fp.rx ?? 0, m.fp.hw ?? 0, m.fp.ry ?? 0, m.fp.hh ?? 0);
  const u = screenUp(rot), side = { x: -u.y, y: u.x };   // right on screen, as a direction on the table
  const reach = (d) => Math.max(...t.models.map(m => m.dx * d.x + m.dy * d.y + rad(m)));
  const r0 = 0.5 * fontK, kx = reach(side) + 0.2 * fontK, ky = reach(u) - 0.1 * fontK;
  const bx = t.x + side.x * kx + u.x * ky, by = t.y + side.y * kx + u.y * ky;
  let out = `<g class="note-mark" data-note-tk="${t.tk}" pointer-events="none"><circle cx="${f2(bx)}" cy="${f2(by)}" r="${f2(r0)}" fill="#fff8d6" stroke="#8a6d00" stroke-width="${f2(0.08 * fontK)}"/>`
    + `<text x="${f2(bx)}" y="${f2(by)}" font-size="${f2(0.7 * fontK)}" text-anchor="middle" dominant-baseline="central" fill="#8a6d00">✎</text></g>`;
  if (boardState().noteMap) {
    const txt = `${tagIcons(n)}${n.why ? ` ${n.why.length > 22 ? `${n.why.slice(0, 21)}…` : n.why}` : ''}`.trim();
    if (txt) {
      const d = reach({ x: -u.x, y: -u.y }) + 0.45 * fontK + 0.45 * fontK;
      out += `<text class="note-lab" data-note-lab="${t.tk}" x="${f2(t.x - u.x * d)}" y="${f2(t.y - u.y * d)}" font-size="${f2(0.8 * fontK)}" text-anchor="middle" dominant-baseline="central" fill="#5c4a00" paint-order="stroke" stroke="#fffbe8" stroke-width="${f2(0.3 * fontK)}" font-family="system-ui,sans-serif" font-weight="600" pointer-events="none">${ctx.esc(txt)}</text>`;
    }
  }
  return out;
}
const notesLayerSvg = (toks, fontK, rot) => toks.map(t => noteSvg(t, fontK, rot)).join('');
/**
 * A note field typed in: put it on the unit (or plan) the field was drawn for - by its data, not by what is selected
 * now (a tap on another unit can land before the field's change). -> true when something changed.
 */
function applyNote(el) {
  if (el.dataset.input === 'board-unote') {
    const [X, key] = String(el.dataset.tk ?? '').split(':'), b = boardState(), army = ctx.state.armies[X];
    b.uNotes ??= {};
    if (!setStandingNote(b.uNotes, army, key, el.value)) return false;
    console.log(`[board] notes: standing note (every plan with "${notesScope(army)}") for ${el.dataset.tk}: "${standingNote(b.uNotes, army, key)}"`);
    return true;
  }
  if (livePlan()) return false;
  if (el.dataset.input === 'board-plan-note') {
    const root = planRoot(), np = root?.variants.find(v => v.id === el.dataset.vid) ?? null;
    if (!np) return false;
    const v = String(el.value ?? '').trim().slice(0, PLAN_NOTE_MAX);
    if ((np.note ?? '') === v) return false;
    if (v) np.note = v; else delete np.note;
    console.log(`[board] notes: the plan "${np.name}": "${v}"`);
    return true;
  }
  const f = el.dataset.field, si = Number(el.dataset.si), st = curSteps()[si], pos = st?.tokens?.[el.dataset.tk];
  if (!pos || !['why', 'next'].includes(f)) return false;
  const was = JSON.stringify(pos.note ?? null);
  setNote(pos, { [f]: el.value });
  if (JSON.stringify(pos.note ?? null) === was) return false;
  console.log(`[board] notes: ${el.dataset.tk} ${f} on ${st.name}: "${pos.note?.[f] ?? ''}"`);
  return true;
}
/** Each key typed in a note field: kept at once (saved quietly: the undo step is made when the field is left). */
export function boardNoteInput(el) {
  if (el.dataset.input !== 'board-note' && el.dataset.input !== 'board-plan-note' && el.dataset.input !== 'board-unote') return false;
  if (applyNote(el)) { const b = boardState(); try { localStorage.setItem(LS_KEY, boardJson(b)); } catch { /* best effort */ } }
  return true;
}
/** After a note is typed: the map's notes and the notes card (not the panel being typed in, nor the rest of the map:
 *  a drag may have just started on it). */
function refreshNotes() {
  const layer = document.querySelector('#board-svg #note-layer'), b = boardState(), rot = boardRot();
  if (layer) layer.innerHTML = notesLayerSvg(placed(), Math.max(0.55, Math.min(1.2, (b.view ?? fullView(rot)).w / fullView(rot).w)), rot);
  const nh = document.getElementById('board-notes-host');
  if (nh) nh.innerHTML = notesCardHtml();
  refreshUndo();
}
/**
 * Open a layout. In a practice: that layout and mission - my disposition as asked (as the plan was saved), the
 * opponent's the other one of that pairing. In a game: only a layout of this pairing (A, B or C: the opponent's
 * disposition is their list's). -> true when that layout is on screen.
 */
function openLayout(layoutId, wantDisp = null) {
  const b = boardState(), lay = LAYOUTS.find(x => x.id === layoutId), now = currentLayout();
  if (!lay || setupLocked()) return false;
  if (now?.id === lay.id) return true;
  const opp = practiceOpp();
  if (opp) {
    const me = otherSide(opp), [d1, d2] = layoutDisps(lay);
    const want = [d1, d2].includes(wantDisp) ? wantDisp : [d1, d2].includes(dispOf(me)) ? dispOf(me) : d1;
    const theirs = want === d1 ? d2 : d1;
    if (dispOf(me) !== want) b.settings[`disp${me}`] = want;
    b.settings[`disp${opp}`] = theirs;
    b.settings.variant = lay.variant;
    console.log(`[board] practice: opened layout ${lay.id} (${me} ${want} v ${theirs}, Layout ${layoutLetter(lay.variant)})`);
  } else {
    if (lay.matchup !== now?.matchup) return false;
    b.settings.variant = lay.variant;
    console.log(`[board] opened layout ${lay.id} (Layout ${layoutLetter(lay.variant)} of this pairing)`);
  }
  return currentLayout()?.id === lay.id;
}
/** 🗺 Coverage: go to a layout and show a saved plan of it - the one already loaded there, else loaded now (with its turns). */
function libOpen(layoutId, disp, id) {
  const b = boardState(), e = id ? (b.lib ?? []).find(x => x.id === id) : null;
  if (!openLayout(layoutId, e?.disp ?? disp)) return false;
  b.sel = b.sel2 = null;
  b.libNote = null;
  if (e) {
    const root = planRoot(), i = root?.variants.findIndex(v => v.lib === e.id) ?? -1;
    if (i >= 0) {
      root.v = i;
      root.variants[i].cur = 0;
      b.libNote = { layout: layoutId, text: `“${e.name}” is on the board (loaded here before: your changes to it are kept).` };
      console.log(`[board] coverage: opened ${layoutId}, plan "${e.name}" already loaded there (plan ${i})`);
    } else {
      libLoad(e.id, true);
      console.log(`[board] coverage: opened ${layoutId} and loaded "${e.name}"`);
    }
  } else console.log(`[board] coverage: opened ${layoutId} (no plan in this set yet)`);
  b.scrollBoard = true;   // (afterRender: the board comes into view)
  persistBoard();
  return true;
}
/** Save the path on screen in the library (the Deploy step, or with the turns after it). */
function libSave(withTurns, live = false) {
  const b = boardState(), l = currentLayout(), p = plan(), me = mySide(), army = ctx.state.armies[me];
  if (!l || !p || !army) return false;
  const letter = layoutLetter(l.variant);
  const base = live ? 'As played' : p.name && !['Main', 'Live table'].includes(p.name) ? p.name : withTurns ? 'Game plan' : 'Deployment';
  // the live table: the step on screen is the deployment (the game's own turns are not a plan)
  const steps = live ? [{ ...curSteps()[curIndex()], name: 'Deploy' }] : curSteps();
  const name = String(globalThis.prompt?.('Name this saved plan', `${letter} – ${base}`) ?? '').trim();
  if (!name) return false;
  const set = activeSet(army.faction);
  const same = entriesFor(b.lib, l.id, army.faction, set).find(e => e.name === name.slice(0, 40));
  if (same && !(globalThis.confirm?.(`Replace the saved plan "${same.name}"?`) ?? true)) return false;
  const pn = live ? liveSource()?.v.note : notePlan()?.note;
  const e = captureEntry({ id: same?.id, name, note: pn, score: live ? null : notePlan()?.score, layout: l.id, faction: army.faction, disp: dispOf(me), zone: zoneOf(me), me, units: myUnits(), steps, withTurns: withTurns && !live, saved: new Date().toISOString() });
  if (set !== DEFAULT_SET) e.set = set;   // (a plan in "My plans" has no set: as before plan sets)
  const inf = entryInfo(e);
  if (!inf.units) return false;
  b.lib = putEntry(b.lib, e);
  if (!live) p.lib = e.id;   // this plan IS that saved plan: 🗺 Coverage shows it, not a second copy
  b.libNote = { layout: l.id, text: `Saved “${e.name}”: ${inf.units} unit${inf.units === 1 ? '' : 's'}${inf.turns ? ` and ${inf.turns} planned turn${inf.turns === 1 ? '' : 's'}` : ''}${same ? ' (replaced the old one)' : ''}.` };
  console.log(`[board] library: saved "${e.name}" in set ${setName(army.faction, set)} for ${l.id} (zone ${e.zone}, ${inf.units} units, ${inf.turns} turns${same ? ', replaced' : ''}${live ? `, from the live table at ${curSteps()[curIndex()]?.name}` : ''}${practiceOpp() ? ', practice' : ''}); ${b.lib.length} saved in all`);
  persistBoard();
  return true;
}
/** Load a saved plan: my units where it has them (turned round from the other zone); the enemy stays as it is. */
function libLoad(id, withTurns) {
  const b = boardState(), root = planRoot(), e = (b.lib ?? []).find(x => x.id === id), l = currentLayout();
  if (!root || !e || !l) return false;
  const me = mySide(), mirror = (e.zone ?? 1) !== zoneOf(me);
  const got = entrySteps(e, { me, units: myUnits(), mirror, withTurns });
  const cur = curSteps();
  // the opponent's units: as in the plan on screen at that turn (its last turn after that)
  const theirs = (si) => {
    const k = Math.min(si, cur.length - 1);
    const t = Object.fromEntries(Object.entries(cloneJson(cur[k]?.tokens)).filter(([tk]) => !tk.startsWith(`${me}:`)));
    return si > 0 && k === 0 ? afterScout(t) : t;
  };
  const steps = got.steps.map((st, si) => ({ name: si ? `Turn ${si}` : 'Deploy', tokens: { ...theirs(si), ...st.tokens } }));
  const p = plan();
  const untouched = p && p.parent == null && !p.live && !p.drill && !root.variants.some(v => v.parent === p.id)
    && !p.steps.some(st => Object.keys(st?.tokens ?? {}).some(tk => tk.startsWith(`${me}:`)));
  const used = new Set(root.variants.filter(v => v !== (untouched ? p : null)).map(v => v.name));
  let name = e.name.slice(0, 24);
  for (let n = 2; used.has(name); n++) name = `${e.name.slice(0, 21)} ${n}`;
  if (untouched) {
    // an empty plan (a new game): the saved plan goes into it
    Object.assign(p, { name, steps, cur: 0, lib: e.id });
    if (e.note) p.note = e.note; else delete p.note;
    if (withTurns && e.score) p.score = cloneJson(e.score); else delete p.score;
    delete p.when;
  } else {
    root.variants.push({ name, steps, cur: 0, lib: e.id, ...(e.note ? { note: e.note } : {}), ...(withTurns && e.score ? { score: cloneJson(e.score) } : {}) });
    ensureIds(root.variants);
    root.v = root.variants.length - 1;
  }
  const turns = steps.length - 1;
  b.libNote = { layout: l.id, text: `Loaded “${e.name}”${mirror ? ' turned round (it was saved from the other zone)' : ''}: ${got.placed} of your units placed${turns ? `, ${turns} planned turn${turns === 1 ? '' : 's'}: off plan on a turn? ✂ Drop later turns there` : ''}${untouched ? '' : ` as the plan “${name}” (your other plans are kept)`}.${got.missing.length ? ` Not in this list: ${got.missing.join(', ')}.` : ''}` };
  b.sel = b.sel2 = null;
  console.log(`[board] library: loaded "${e.name}" on ${l.id}${mirror ? ' (turned round: saved in zone ' + e.zone + ')' : ''}${withTurns ? ` with ${turns} turns` : ''}: ${got.placed} units placed, ${got.missing.length} not in the list${got.missing.length ? ` (${got.missing.join(', ')})` : ''}; ${untouched ? 'into the empty plan' : `as a new plan "${name}"`}`);
  persistBoard();
  return true;
}
/** The "✂ Drop later turns" chip: the turns (and branches) after the one on screen, on a plan (not the live table). */
function cutInfo() {
  const root = planRoot(), p = plan();
  if (!root || !p || p.live || p.drill) return null;
  const inf = afterInfo(root.variants, root.v, curIndex());
  return inf.steps || inf.branches.length ? inf : null;
}

function plan() {
  const root = planRoot();
  return root ? root.variants[Math.min(root.v, root.variants.length - 1)] : null;
}
/** The steps of the path on screen (a branch: the shared turns resolved to its ancestors' steps). */
function curSteps() {
  const root = planRoot();
  return root ? resolveSteps(root.variants, Math.min(root.v, root.variants.length - 1)) : [];
}
const curIndex = () => { const p = plan(); return p ? Math.min(p.cur ?? 0, Math.max(0, curSteps().length - 1)) : 0; };
const VARIANT_NAMES = ['Aggressive', 'Defensive', 'Plan C', 'Plan D', 'Plan E'];

// ---------------------------------------------------------------------------
// Live table: where the models are on the real table now. A plan of its own (variant.live) that follows the game
// on the tracker: one step per battle round as every plan ("Turn N" = battle round N, so models left, reserves and
// the forecast read it like any plan), the last step being the table now. Each "Turn done" on the tracker keeps
// the position as it was (snaps: one per player turn) and, in a new battle round, starts its step.
//   stamp: { round, turn, phase } - when the player last said "the positions are current"
//   shock: { tk: true }          - battle-shocked units (OC "-"). By 08.03 a unit stays battle-shocked until its
//                                  battle-shock roll in its own Command phase succeeds; the flag is taken off when
//                                  that player's next turn starts (the roll is taken as passed: BATTLE_SHOCK_FLAG
//                                  tells the player to tick it again if it fails)
//   snaps: [{ round, turn, tokens, shock }] - the table at the end of each player turn (the newest 12)
const cloneJson = (o) => JSON.parse(JSON.stringify(o ?? {}));
const liveIndex = (root = planRoot()) => (root ? root.variants.findIndex(vv => vv.live) : -1);
const livePlan = () => { const p = plan(); return p?.live ? p : null; };
const gameNow = () => ctx.gameNow?.() ?? { round: 1, turn: 'A', phase: 'command', started: false, over: false, hand: { A: [], B: [] } };
const afterScout = (tokens) => { for (const pos of Object.values(tokens)) if (pos?.scout) { pos.x = pos.scout.x; pos.y = pos.scout.y; delete pos.scout; } return tokens; };
/** Is the live position confirmed for the turn the tracker is on? */
function liveFresh(lv, g = gameNow()) { return !!lv?.stamp && lv.stamp.round === g.round && lv.stamp.turn === g.turn; }

/**
 * Play › Table shows the live table, Deploy shows the plans: make the board show the one asked for (on: the live
 * table, made from the plan on screen the first time; off: back to the plan that was on screen before it).
 */
/** For Play's game bar: is the live table on screen, and are its positions confirmed for the turn on the tracker? */
/**
 * The live table as it stands, for the what-if (whatif-table.mjs liveTableFor): the layout, which zone side A has,
 * the "now" step's tokens with the models as the board draws them (embarked units: { in: transport }), and the
 * units marked not in this game / battle-shocked. null when no live table is on.
 */
export function boardWhatIfInput() {
  const lv = livePlan(), l = currentLayout();
  if (!lv || !l) return null;
  const steps = curSteps(), now = steps[steps.length - 1]?.tokens ?? {};
  const tokens = {};
  for (const t of placedIn(now)) tokens[t.tk] = { x: t.x, y: t.y, rot: t.rot ?? 0, models: t.models.map(m => ({ dx: m.dx, dy: m.dy, label: m.label, leader: !!m.leader, rot: m.rot ?? 0 })) };
  for (const [tk, tr] of embarkedIn(now)) tokens[tk] = { x: 0, y: 0, in: tr };
  const on = (o) => Object.keys(o ?? {}).filter(k => o[k]);
  return { layout: l.id, deployment: l.deployment, zoneA: zoneOf('A'), tokens, out: on(lv.out), shock: on(lv.shock) };
}
/** Open the what-if on the live table (whatif.mjs, loaded on first use: the engine, the AI and the worker pool). */
async function openWhatIf() {
  const input = boardWhatIfInput();
  if (!input) { console.log('[board] what-if: no live table'); return; }
  console.log(`[board] what-if: opening on the live table (${Object.keys(input.tokens).length} tokens)`);
  const { openWhatIf: open } = await import('./whatif.mjs');
  await open(input, { armies: ctx.state.armies, game: gameNow() });
}
export function boardLiveStatus() { const lv = livePlan(); return lv ? { live: true, fresh: liveFresh(lv) } : { live: false, fresh: true }; }
/** Is the live table on screen (rather than a plan)? */
export const boardIsLive = () => !!livePlan();
/** Can the Board show a table at all (a layout, so a plan)? Play shows the live table only then, else the tracker alone. */
export const boardHasPlan = () => !!planRoot();
/** Is there a live table (a game started from a plan with ▶ Start the game)? Play shows it; without one, the tracker alone. */
export const boardHasLive = () => liveIndex() >= 0;
/**
 * Has the game on the live table begun: positions confirmed, a turn kept, or anything on the tracker (a turn done,
 * a score, a card drawn)? Until then ▶ Start the game on Plan makes the table again from the plan on screen.
 */
function liveBegun(lv, g = gameNow()) { return !!lv && (!!lv.stamp || !!lv.snaps?.length || !!g.started); }
/**
 * ▶ Start the game on Plan: the live table from the plan on screen. One that has not begun yet (opened and not
 * played) is thrown away first, so a different plan can still be picked; one that has begun is kept (New game ends it).
 */
export function boardStartFromPlan() {
  const root = planRoot();
  if (!root) return false;
  const i = liveIndex(root);
  if (i >= 0) {
    const lv = root.variants[i];
    if (liveBegun(lv)) return false;
    if (root.v === i) root.v = Math.min(lv.back ?? 0, root.variants.length - 1);
    const from = plan()?.name ?? 'Main';
    removePaths(root, [i]);
    console.log(`[board] the live table (from "${lv.liveFrom ?? 'Main'}", not begun) is made again from the plan "${from}"`);
  }
  if (!openLive()) return false;
  // (as boardShowLive does when it puts the live table on screen: nothing picked on the plan stays picked)
  const b = boardState();
  b.sel = b.sel2 = null; b.modelsOf = null;
  persistBoard();
  return true;
}
export function boardShowLive(on) {
  const root = planRoot();
  if (!root) return false;
  const b = boardState(), lv = livePlan();
  // (Play never starts a game by itself: the live table is made only by ▶ Start the game on Plan, or a shared plan)
  if (on && !lv) { if (liveIndex(root) < 0 || !openLive()) return false; }
  else if (!on && lv) root.v = Math.min(lv.back ?? 0, root.variants.length - 1);
  else return true;
  b.sel = b.sel2 = null; b.modelsOf = null;
  console.log(`[board] ${on ? 'Play › Table: the live table' : 'Plan: the plans'} on screen`);
  persistBoard();
  return true;
}
/** Show the live table; the first time it is made from the plan on screen (the table as that plan had it at the start of this battle round). */
function openLive() {
  const root = planRoot();
  if (!root) return false;
  let i = liveIndex(root);
  if (i < 0) {
    const g = gameNow(), R = Math.max(1, g.round), src = curSteps(), from = plan()?.name ?? 'Main';
    const at = (k) => cloneJson(src[Math.min(k, src.length - 1)]?.tokens);
    const steps = [{ name: 'Deploy', tokens: at(0) }];
    // the rounds played: as planned; the round in progress starts where the round before it ended
    for (let r = 1; r <= R; r++) steps.push({ name: `Turn ${r}`, tokens: afterScout(at(r < R ? r : R - 1)) });
    root.variants.push({ name: 'Live table', live: true, steps, cur: R, liveFrom: from, back: root.v, stamp: null, shock: {}, snaps: [] });
    ensureIds(root.variants);
    i = root.variants.length - 1;
    console.log(`[board] live table started from the plan "${from}": battle round ${R}, ${Object.keys(steps[R].tokens).length} units`);
  } else if (root.v !== i) root.variants[i].back = rootOf(root.variants, root.v);
  root.v = i;
  const lv = root.variants[i];
  lv.cur = Math.min(Math.max(1, gameNow().round), lv.steps.length - 1);
  return true;
}
/**
 * "Turn done" on the tracker (missionview): the table at the end of that player turn is kept, a new battle
 * round gets its step, and the battle-shock flags of the player whose turn starts are taken off. (08.03: those
 * units roll in the Battle-shock step of that Command phase and are "no longer battle-shocked" only if the roll
 * succeeds - the Board takes the roll as passed and says so beside the chip, playtools BATTLE_SHOCK_FLAG.)
 * prev / now: { round, turn } before and after.
 */
// ---- the prediction record (gamelog.mjs): one entry per player turn of the game on the live table, closed with
// the final score; on this device only, unless the player turns sending on. { optIn, current, done: [...] }
const LOG_KEY = 'w40k_calc_gamelog_v1';
function logStore() {
  try { return { optIn: false, current: null, done: [], ...(JSON.parse(localStorage.getItem(LOG_KEY) ?? '{}') ?? {}) }; } catch { return { optIn: false, current: null, done: [] }; }
}
function logSave(st) { try { localStorage.setItem(LOG_KEY, JSON.stringify(st)); } catch { /* best effort */ } }
/** The turn that has just ended on the tracker, kept with what the Board said about it and expects of the next. */
function logTurn(lv, prev, now) {
  const g = gameNow(), stt = ctx.state;
  const d = curIndex() === lv.steps.length - 1 ? nextTurnData(true) : null, v = nextMemo.v, base = nextMemo.base;
  const me = v?.me ?? (stt.armies[ctx.me?.()] ? ctx.me() : 'A'), opp = otherSide(me);
  const store = logStore();
  store.current ??= newRecord({ me, factions: { A: stt.armies.A?.faction, B: stt.armies.B?.faction }, layout: currentLayout()?.id ?? null, first: g.first ?? null, version: CALC_VERSION });
  const units = placed().map(t => ({ tk: t.tk, name: t.u.cu.name, x: t.x, y: t.y, left: t.u.left, total: t.u.total }));
  // what was said at the start of the turn that ended (kept then: lv.said), else what the cards say of the table now
  const said = lv.said && lv.said.round === prev.round && lv.said.turn === prev.turn ? lv.said : null;
  const memoOk = d && moveMemo.key === nextMemo.key && moveMemo.state === 'done';
  const forecast = said?.forecast ?? (memoOk ? { win: moveMemo.base.win, margin: moveMemo.base.vp } : null);
  const pieces = base?.geo?.pieces ?? [];
  const moves = (said?.moves ?? []).map(m => {
    const t = units.find(u => u.tk === m.unit), o = (base?.objs ?? []).find(x => x.id === m.obj), u0 = [...(base?.mine ?? []), ...(base?.theirs ?? [])].find(u => u.key === m.unit);
    return { ...m, made: t && o && u0 ? objectiveGap({ ...u0, x: t.x, y: t.y }, o, pieces) <= 0 : null };
  });
  const playout = d && playMemo.key === nextMemo.key && playMemo.state === 'done' ? { win: playMemo.out.win, vpMe: playMemo.vp.me, vpOpp: playMemo.vp.opp } : null;
  // the turn that follows: what the cards expect to be destroyed in it
  let ahead = null;
  if (d && v?.res && !g.over) {
    const calls = now.turn === me ? (v.my?.kills ?? []).map(k => ({ tk: k.key, name: k.name, p: k.p })) : v.res.threats.map(t => ({ tk: t.key, name: t.name, p: t.likely }));
    // ... and left at or below half-strength (a call that can be checked from the models left)
    const halves = (now.turn === me ? (v.my?.kills ?? []) : v.res.threats).filter(x => !x.isHalf && (x.half ?? 0) >= 0.2).map(x => ({ tk: x.key, name: x.name, p: x.half }));
    ahead = { side: now.turn, destroyed: calls.filter(c => c.p >= 0.2), halved: halves };
  }
  const e = addTurn(store.current, { round: prev.round, turn: prev.turn, vp: g.vp ?? { A: 0, B: 0 }, units, forecast, moves, playout, ahead });
  console.log(`[board] prediction record: round ${prev.round}, ${prev.turn}'s turn kept (${units.length} units, forecast ${e.forecast ? `${Math.round(e.forecast.win * 100)}%` : '-'}, ${e.moves.length} backed move(s) of which ${e.moves.filter(m => m.made).length} made, ${e.ahead?.destroyed.length ?? 0} call(s) on the next turn)`);
  if (g.over) {
    finish(store.current, g.vp ?? { A: 0, B: 0 });
    const rec = store.current;
    store.done = [...store.done, rec].slice(-KEEP_GAMES); store.current = null;
    const rv = review(rec);
    console.log(`[board] prediction record closed: ${rec.turns.length} turns, final ${rec.final.A} - ${rec.final.B} (${rv.result}); ${rv.kills.filter(k => k.happened).length} of ${rv.kills.length} "destroyed" calls happened${store.optIn ? '; sending it' : ''}`);
    if (store.optIn && typeof fetch === 'function' && navigator.onLine !== false) {
      fetch('/api/calc-log', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(uploadBody(rec)) })
        .then(r => console.log(`[board] prediction record sent: ${r.status}`)).catch(err => console.log(`[board] prediction record not sent: ${err?.message ?? err}`));
    }
  }
  delete lv.said;
  logSave(store);
}
function gameLogHtml() {
  const lv = livePlan();
  if (!lv) return '';
  const b = boardState(), esc = ctx.esc, store = logStore(), open = !!b.logOpen;
  const cur = store.current?.turns.length ?? 0, n = store.done.length;
  const head = `<div class="row" style="gap:6px;align-items:center"><div class="title grow">📒 Prediction record <span class="small muted" id="board-log-count" data-turns="${cur}" data-games="${n}">· this game ${cur} turn${cur === 1 ? '' : 's'} kept · ${n} finished game${n === 1 ? '' : 's'}</span></div>
    <button class="icon-btn" data-action="board-log-toggle" aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} the prediction record">${open ? '▴' : '▾'}</button></div>`;
  if (!open) return `<div class="card" id="board-log" data-open="0">${head}</div>`;
  const pct = (p) => `${Math.round(p * 100)}%`;
  const cal = calibration(store.done), last = store.done[store.done.length - 1], rv = last ? review(last) : null;
  const band = (t, what) => (t.n ? `<div class="tiny" data-cal="${what}" data-n="${t.n}" style="margin-top:4px"><b>${what}</b> · ${t.n} call${t.n === 1 ? '' : 's'}${t.brier != null ? ` · error score ${t.brier.toFixed(2)} (0 is perfect, 0.25 is a coin toss)` : ''}
      ${t.bands.filter(x => x.n).map(x => `<div class="muted">said ${pct(x.lo)}–${pct(x.hi)}: happened ${x.hit} of ${x.n}${x.n >= 3 ? ` (${pct(x.rate)})` : ''}</div>`).join('')}</div>` : '');
  const lastHtml = rv ? `<div class="tiny" id="board-log-last" data-result="${rv.result}" style="margin-top:8px"><b>Your last game</b>: ${rv.result === 'win' ? 'won' : rv.result === 'loss' ? 'lost' : 'drawn'} ${last.final[last.me]} – ${last.final[otherSide(last.me)]}
      ${rv.wins.map(w => `<div class="muted">Round ${w.round}, ${w.turn}’s turn: ${w.said != null ? `the forecast said you win ${pct(w.said)} (${w.margin >= 0 ? '+' : '−'}${Math.abs(w.margin).toFixed(0)} VP)` : ''}${w.playout != null ? `${w.said != null ? '; ' : ''}the play-out said ${pct(w.playout)}` : ''}</div>`).join('') || '<div class="muted">No forecast was on screen at a turn end in that game.</div>'}
      ${rv.kills.length ? `<div class="muted">“Destroyed next turn” calls: ${rv.kills.filter(k => k.happened).length} of ${rv.kills.length} happened.</div>` : ''}
      ${rv.halves?.length ? `<div class="muted" id="board-log-halves">“Left at half-strength or less” calls: ${rv.halves.filter(k => k.happened).length} of ${rv.halves.length} happened.</div>` : ''}
      ${rv.moves.backed ? `<div class="muted">Moves the forecast backed: ${rv.moves.made} of ${rv.moves.backed} were made.</div>` : ''}
      ${(() => { const gid = ctx.gameForLog?.(last); return gid ? `<button class="chip" style="margin-top:6px" data-action="game-review" data-id="${esc(gid)}" id="board-log-review">📼 Review this game: what if…</button>` : ''; })()}</div>` : '';
  return `<div class="card" id="board-log" data-open="1">${head}
    <div class="small" style="margin-top:6px">At each <b>Turn done</b> with the live table on, the app keeps the score, where the units stood, and what it had predicted. When the battle ends it checks its calls against what happened.</div>
    ${n ? `<div id="board-log-cal">${band(cal.win, 'Forecast: you win')}${band(cal.playout, 'Play-out: you win')}${band(cal.kills, 'Destroyed in the next turn')}${band(cal.halves, 'At half-strength or less after the next turn')}${!cal.win.n && !cal.kills.n ? '<div class="tiny muted" style="margin-top:4px">No calls to check in the finished games yet.</div>' : ''}</div>` : '<div class="tiny muted" style="margin-top:6px" id="board-log-none">No finished game yet: play one through to “End the battle” on the tracker.</div>'}
    ${lastHtml}
    <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:8px">
      <button class="chip ${store.optIn ? 'on' : ''}" data-action="board-log-optin" id="board-log-optin" aria-pressed="${store.optIn}">Send finished games to improve the predictions</button>
      ${n || cur ? '<button class="chip" data-action="board-log-export" id="board-log-export">⇩ Save the record as a file</button><button class="chip" data-action="board-log-clear" id="board-log-clear">Delete the record</button>' : ''}</div>
    <div class="tiny muted" style="margin-top:6px" id="board-log-privacy">${store.optIn ? 'On: when a battle ends, that game is sent to the Combat Calc server' : 'Off: the record stays on this device'}. A sent game holds the two factions, the unit names, where the units stood at each turn end, the scores and the app’s predictions. It does not hold your list’s text, your name or anything typed.</div></div>`;
}

export function boardTurnDone(prev, now) {
  const root = planRoot(), i = liveIndex(root);
  if (i < 0) return;
  const lv = root.variants[i];
  try { logTurn(lv, prev, now); } catch (err) { console.log(`[board] prediction record: this turn was not kept (${err?.message ?? err})`); }
  const last = lv.steps[lv.steps.length - 1];
  (lv.snaps ??= []).push({ round: prev.round, turn: prev.turn, tokens: cloneJson(last.tokens), shock: { ...(lv.shock ?? {}) } });
  if (lv.snaps.length > 12) lv.snaps.splice(0, lv.snaps.length - 12);
  while (lv.steps.length <= now.round) lv.steps.push({ name: `Turn ${lv.steps.length}`, tokens: cloneJson(lv.steps[lv.steps.length - 1].tokens) });
  lv.cur = Math.min(now.round, lv.steps.length - 1);
  for (const tk of Object.keys(lv.shock ?? {})) if (tk.startsWith(`${now.turn}:`)) delete lv.shock[tk];
  lv.seen = {}; boardState().placing = null; boardState().toPlanNote = null;
  // (a unit's row drawn on the map belongs to the turn that ended; "Plan on map" is a switch and stays as it was set)
  { const bs = boardState(); if (bs.hint && bs.hint.kind !== 'coach-all') bs.hint = null; }
  console.log(`[board] live table: kept the table at the end of round ${prev.round}, ${prev.turn}'s turn (${Object.keys(last.tokens).length} units); now round ${now.round}, ${now.turn}'s turn`);
  persistBoard();
}
/**
 * A new game on the tracker: the live table belongs to the game before it. One that was used (confirmed, or a
 * turn was played on it) stays as an ordinary plan, "Last game"; an untouched one goes. The next 🔴 starts afresh.
 */
export function boardNewGame() {
  { const st2 = logStore(); if (st2.current) { st2.current = null; logSave(st2); console.log('[board] prediction record: the unfinished game was dropped (new game)'); } }
  const root = planRoot(), i = liveIndex(root);
  if (i < 0) return;
  const lv = root.variants[i];
  if (lv.stamp || lv.snaps?.length) {
    const used = new Set(root.variants.map(x => x.name));
    let name = 'Last game';
    for (let n = 2; used.has(name); n++) name = `Last game ${n}`;
    delete lv.live;
    lv.name = name;
    // (Play opens on a live table: the next one starts from the plan this one came from, not from the game just played)
    if (root.v === i && lv.back != null) root.v = Math.min(lv.back, root.variants.length - 1);
    console.log(`[board] a new game on the tracker: the live table is kept as the plan "${name}"`);
  } else {
    if (root.v === i && lv.back != null) root.v = Math.min(lv.back, root.variants.length - 1);
    removePaths(root, [i]);
    console.log('[board] a new game on the tracker: the unused live table is removed');
  }
  persistBoard();
}

/** The bar above the map while the live table is on screen: the round and turn of the tracker, and how current the positions are. */
function liveBarHtml() {
  const lv = livePlan();
  if (!lv) return '';
  const esc = ctx.esc, g = gameNow(), st = ctx.state, b = boardState();
  const phase = { command: 'Command', movement: 'Movement', shooting: 'Shooting', charge: 'Charge', fight: 'Fight' }[g.phase] ?? '';
  const who = (X) => `${X} · ${esc(st.armies[X]?.faction ?? '')}`;
  const nowIdx = Math.min(g.round, lv.steps.length - 1), onNow = curIndex() === nowIdx;
  const fresh = liveFresh(lv, g);
  const toPlan = onNow && !g.over ? planMovesNow() : null, tpn = b.toPlanNote && b.toPlanNote.id === lv.id && b.toPlanNote.si === curIndex() ? b.toPlanNote.text : '';
  const stampTxt = lv.stamp ? `round ${lv.stamp.round}, ${lv.stamp.turn}'s turn` : null;
  const head = g.over ? 'the battle is over' : `Round <b>${g.round}</b> · <b style="color:var(--side-${g.turn.toLowerCase()}-ink)">${who(g.turn)}</b>'s turn${phase ? ` · ${phase}` : ''}`;
  return `<div class="card live-bar ${fresh ? 'fresh' : 'stale'}" id="board-live-bar" data-fresh="${fresh ? 1 : 0}" data-round="${g.round}" data-turn="${g.turn}">
    <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
      <span class="grow small"><b>🔴 Live table</b> · ${head}${g.started ? '' : ' <span class="muted">(no game on the tracker yet: Play)</span>'}</span>
      ${liveSource() ? `<button class="chip nocheck${b.vsPlan ? ' on' : ''}" data-action="board-vs-plan" id="board-vs-plan" aria-pressed="${!!b.vsPlan}" title="Dashed bases: where your plan has your units at the end of this round">📐 vs plan</button>` : ''}
      ${toPlan ? `<button class="chip nocheck" data-action="board-to-plan" id="board-to-plan" data-n="${toPlan.moves.length}" ${toPlan.moves.length ? '' : 'disabled'} title="${toPlan.moves.length ? `Move your ${toPlan.moves.length} unit${toPlan.moves.length === 1 ? '' : 's'} that are not where “${esc(toPlan.name)}” has them at ${esc(toPlan.step)}; then move any that went differently` : `Your units are where “${esc(toPlan.name)}” has them at ${esc(toPlan.step)}`}">⇢ Move to plan${toPlan.moves.length ? ` (${toPlan.moves.length})` : ''}</button>` : ''}
      ${!g.over ? `<button class="chip nocheck" data-action="board-whatif-table" id="board-whatif-open" title="Compare your options on the game engine: the AI plays on from the start of this turn, 200 times for each option, the same dice for each">🔀 What if…</button>` : ''}
      ${onNow ? `<button class="btn ${fresh ? 'ghost' : 'primary'}" data-action="board-live-confirm" id="board-live-confirm">${fresh ? '✓ Positions current' : '✓ Positions are current'}</button>`
    : `<button class="btn primary" data-action="board-step" data-i="${nowIdx}" id="board-live-now">Go to now</button>`}
    </div>
    <div class="tiny ${fresh || !onNow ? 'muted' : ''}" id="board-live-note" style="margin-top:4px${fresh || !onNow ? '' : ';color:var(--warn-ink)'}">${!onNow ? `You are looking at <b>${esc(curSteps()[curIndex()]?.name ?? '')}</b>: how the table stood then. The table now is <b>${esc(lv.steps[nowIdx]?.name ?? '')}</b>.`
    : fresh ? `Confirmed for this turn${lv.stamp.phase && lv.stamp.phase !== g.phase ? ` (in the ${esc(lv.stamp.phase)} phase)` : ''}. Move a unit here whenever it moves on the table.`
      : stampTxt ? `⚠ Last confirmed in ${stampTxt}. Move the units to where they are on the table now, then confirm.`
        : `⚠ These positions come from your plan “${esc(lv.liveFrom ?? 'Main')}”. Move the units to where they are on the table now, then confirm.`}</div>
    ${tpn ? `<div class="tiny" id="board-to-plan-note" style="margin-top:4px">⇢ ${esc(tpn)}</div>` : ''}
    ${b.vsPlan ? `<div class="tiny" id="board-vs-plan-info" style="margin-top:4px">${compareInfo() || 'The plan has no positions for this round.'}${planVpHtml()}</div>` : ''}
  </div>`;
}

// ---- "Update the table" (1.150.0): after a turn on the real table, only what changed has to be entered. The card
// lists the units of the player whose turn it is - moved / stays / not looked at yet, against where the table
// stood when their turn began - and the models lost on either side. "Place by tapping" puts the unit named in the
// card wherever the map is tapped next and goes on to the next one: with a photo of the table under the map, one
// tap per unit. lv.seen = { [tk]: 'same' } (said to have stayed) is cleared when a turn is done on the tracker.
function liveBefore(lv) {
  // where the table stood when this player turn began: the last turn kept, else the round before
  const snap = lv.snaps?.length ? lv.snaps[lv.snaps.length - 1].tokens : null;
  return snap ?? lv.steps[Math.max(0, lv.steps.length - 2)]?.tokens ?? {};
}
function updateRows() {
  const lv = livePlan();
  if (!lv) return null;
  const g = gameNow(), before = liveBefore(lv), X = g.turn, seen = lv.seen ?? {};
  const rows = placed().filter(t => t.side === X).map(t => {
    const was = before[t.tk], d = was && !was.in ? Math.hypot(t.x - was.x, t.y - was.y) : null;
    const state = d == null ? 'new' : d > 0.05 || (t.rot ?? 0) !== (was.rot ?? 0) ? 'moved' : seen[t.tk] ? 'same' : 'todo';
    return { tk: t.tk, name: t.u.cu.name, state, dist: d ?? 0, left: t.u.left, total: t.u.total };
  });
  return { X, rows, todo: rows.filter(r => r.state === 'todo'), lv, g };
}
/** Above the map: one short card - how far the update is, place by tapping, the photo - so the map stays on screen. */
function updateCardHtml() {
  const u = updateRows();
  if (!u) return '';
  const b = boardState(), esc = ctx.esc, st = ctx.state, { X, rows, todo, lv, g } = u;
  const onNow = curIndex() === Math.min(g.round, lv.steps.length - 1);
  if (!onNow || !rows.length) return '';
  const fresh = liveFresh(lv, g), open = b.updOpen ?? !fresh;
  const nm = (Y) => esc(st.armies[Y]?.faction ?? Y), ink = (Y) => `var(--side-${Y.toLowerCase()}-ink)`;
  const head = `<div class="row" style="gap:6px;align-items:center"><span class="small grow"><b>✎ Update the table</b> · <b style="color:${ink(X)}">${nm(X)}</b>’s turn · <span id="board-upd-count" data-todo="${todo.length}" data-n="${rows.length}">${rows.length - todo.length} of ${rows.length} units looked at</span></span>
    <button class="icon-btn" data-action="board-upd-toggle" aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} the update list">${open ? '▴' : '▾'}</button></div>`;
  if (!open) return `<div class="card" id="board-upd" data-open="0" style="margin-top:6px">${head}</div>`;
  const placing = b.placing && rows.some(r => r.tk === b.placing) ? b.placing : null;
  const pr = placing ? rows.find(r => r.tk === placing) : null;
  const banner = pr ? `<div class="warnbox" id="board-upd-placing" data-tk="${esc(pr.tk)}" style="display:flex;gap:8px;align-items:center;margin-top:6px"><span class="grow">📍 Tap the map where <b>${esc(pr.name)}</b> is now.</span>
      <button class="chip" data-action="board-upd-same" data-tk="${esc(pr.tk)}">✓ It has not moved</button><button class="chip" data-action="board-upd-place" data-tk="">Stop</button></div>` : '';
  const pick = `<label class="chip" style="cursor:pointer" id="board-upd-photo">📷 Photo of the table now<input type="file" accept="image/*" capture="environment" data-input="board-photo" hidden></label>`;
  return `<div class="card" id="board-upd" data-open="1" style="margin-top:6px">${head}
    <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:6px">${todo.length ? `<button class="chip ${placing ? 'on' : ''}" data-action="board-upd-place" data-tk="${placing ? '' : esc(todo[0].tk)}" id="board-upd-guide" aria-pressed="${!!placing}">📍 Place by tapping, one unit after the other</button>` : ''}${pick}
      ${todo.length > 1 ? `<button class="chip" data-action="board-upd-rest" id="board-upd-rest">✓ The other ${todo.length} have not moved</button>` : ''}</div>${banner}
    ${todo.length ? '' : '<div class="tiny muted" style="margin-top:4px">Everything is looked at: <b>confirm the positions</b> above. The list is under the map.</div>'}</div>`;
}
/** Under the map: each unit of the player whose turn it is, and the models lost on either side. */
function updateListHtml() {
  const u = updateRows();
  if (!u) return '';
  const b = boardState(), esc = ctx.esc, { X, rows, todo, lv, g } = u;
  const onNow = curIndex() === Math.min(g.round, lv.steps.length - 1);
  if (!onNow || !rows.length || !(b.updOpen ?? !liveFresh(lv, g))) return '';
  const ink = (Y) => `var(--side-${Y.toLowerCase()}-ink)`;
  const placing = b.placing && rows.some(r => r.tk === b.placing) ? b.placing : null;
  const STATE = { moved: (r) => `<span class="verd ok">✓ moved ${fmtIn(r.dist)}</span>`, same: () => '<span class="verd ok">✓ stays</span>', new: () => '<span class="verd ok">✓ on the table</span>', todo: () => '<span class="verd warn">not looked at</span>' };
  const rowsHtml = rows.map(r => `<div class="next-unit${r.tk === placing ? ' on' : ''}" data-upd="${esc(r.tk)}" data-state="${r.state}"><div class="row" style="gap:6px;align-items:center">
      <button class="chip grow" style="text-align:left" data-action="board-pick" data-tk="${esc(r.tk)}"><b style="color:${ink(X)}">${esc(shortName(r.name))}</b></button>${STATE[r.state](r)}
      <button class="chip" data-action="board-upd-place" data-tk="${esc(r.tk)}" aria-label="Place ${esc(r.name)} by tapping the map" title="Tap the map where it is now">📍</button>
      ${r.state === 'todo' ? `<button class="chip" data-action="board-upd-same" data-tk="${esc(r.tk)}" title="It has not moved this turn">✓ stays</button>` : ''}</div></div>`).join('');
  // models lost, either side (the same counts as on the Attack tab and the tracker)
  const lossRow = (t) => { const [side, key] = t.tk.split(':'); return `<div class="row tiny" data-loss="${esc(t.tk)}" style="gap:6px;align-items:center;padding:2px 0"><span class="grow"><b style="color:${ink(side)}">${esc(shortName(t.u.cu.name))}</b></span>
      <button class="chip" data-action="loss-unit" data-side="${side}" data-unit="${esc(key)}" data-delta="-1" aria-label="${esc(t.u.cu.name)}: one model fewer" ${t.u.left > 0 ? '' : 'disabled'}>−</button><span data-left="${t.u.left}" style="min-width:44px;text-align:center">${t.u.left} / ${t.u.total}</span>
      <button class="chip" data-action="loss-unit" data-side="${side}" data-unit="${esc(key)}" data-delta="1" aria-label="${esc(t.u.cu.name)}: one model back" ${t.u.left < t.u.total ? '' : 'disabled'}>＋</button></div>`; };
  const all = placed(), lossOpen = !!b.updLoss;
  const lossHtml = `<div style="margin-top:8px"><button class="chip" data-action="board-upd-loss" id="board-upd-loss" aria-expanded="${lossOpen}">${lossOpen ? 'Hide the models lost' : '☠ Models lost this turn'}</button>
      ${lossOpen ? `<div id="board-upd-losses" style="margin-top:4px">${[otherSide(X), X].map(Y => all.filter(t => t.side === Y).map(lossRow).join('')).join('')}</div>` : ''}</div>`;
  return `<div class="card" id="board-upd-list" data-todo="${todo.length}"><div class="lab tiny muted">What changed this turn</div>
    <div id="board-upd-rows" style="margin-top:4px">${rowsHtml}</div>${lossHtml}
    <div class="tiny muted" style="margin-top:6px">Only what changed: drag a unit, or 📍 and tap the map where it stands now (with a photo of the table under the map, one tap per unit).</div></div>`;
}

// ---- "Their next turn" (nextturn.mjs): from the live table, what the other player can do in their next turn
const kindsOf = (cu) => {
  let chars = 0, w10 = 0;
  for (const m of cu.members ?? []) {
    const n = m.ru?.model_count ?? 1, Wm = parseInt(m.dcUnit?.profiles?.[0]?.W, 10) || 1;
    if ((m.dcUnit?.keywords ?? []).some(k => /^CHARACTER$/i.test(k))) chars += n;
    if (Wm >= 10) w10 += n;
  }
  return { chars, w10, ss13: (cu.models ?? 0) >= 13 };
};
let nextMemo = { key: null, v: null };
// ---- my moves weighed with the mission forecast: each candidate move alone, then the best of each unit together.
// moveMemo: { key (of the table it was worked out for), state: 'pending' | 'done', n (candidates), base: { win, vp },
//             best: [move] (each unit's best move alone), kept: { moves, win, vp } (the ones worth making together) }
let moveMemo = { key: null, state: 'idle' };
// the last run's inputs, kept so that its noise can be measured (moveNoise below)
let moveRun = null;
/**
 * How much the forecast's verdict on each move changes with the dice alone: the moves of the last run weighed again
 * with other seeds. -> { n (games each), seeds, moves: [{ key, dVp: [per seed], mean, sd }], sd (the typical SD of a
 * move's VP gain between runs) }. A measuring tool (window.__calc.board().moveNoise), not part of the cards.
 */
async function moveNoise(seeds = [1, 2, 3, 4, 5, 6]) {
  if (!moveRun || moveRun.key !== nextMemo.key || moveMemo.state !== 'done') return null;
  const rows = new Map(moveRun.vars.map(v => [v.key, []]));
  for (const seed of seeds) {
    const r = await ctx.moveForecasts(moveRun.basePlan, moveRun.vars, { seed: 7700000 + seed });
    if (!r) return null;
    const b = worthOf(r.base, moveRun.me);
    for (const v of moveRun.vars) rows.get(v.key).push(worthOf(r.variants[v.key], moveRun.me).vp - b.vp);
  }
  const moves = [...rows].map(([key, d]) => { const mean = d.reduce((a, x) => a + x, 0) / d.length; return { key, dVp: d, mean, sd: Math.sqrt(d.reduce((a, x) => a + (x - mean) ** 2, 0) / Math.max(1, d.length - 1)) }; });
  const sd = Math.sqrt(moves.reduce((a, m) => a + m.sd ** 2, 0) / Math.max(1, moves.length));
  console.log(`[board] move noise: ${moves.length} moves x ${seeds.length} seeds: the VP gain of a move varies by SD ${sd.toFixed(2)} between runs (largest ${Math.max(0, ...moves.map(m => m.sd)).toFixed(2)}); a move counts from ${MOVE_MIN_VP} VP`);
  return { seeds: seeds.length, moves, sd };
}
function weighMoves(key, v, mine, pieces, home, theirs = [], pair = null, table = null) {
  if (moveMemo.key === key || !ctx.moveForecasts) return;
  const li = liveIndex(), plan = li >= 0 ? boardPlans()[li] : null;
  const last = plan ? plan.steps.length - 1 : -1;
  // only for the table now (the last step), not for an earlier turn looked at
  if (!plan || curIndex() !== last) { moveMemo = { key, state: 'idle' }; return; }
  const me = v.me, opp = v.opp ?? otherSide(me), g = gameNow();
  // (a unit at risk that holds an objective: the least exposed place still in range of it; a card job: where it is scored)
  const keep = {};
  for (const u of v.my.units) if (u.job.kind === 'hold') { const o = v.my.swing.find(x => x.id === u.job.obj); if (o) keep[u.key] = o; }
  const cardMoves = v.my.units.filter(u => u.job.kind === 'card' && u.job.x != null).map(u => ({ unit: u.key, name: u.name, label: u.job.label, x: u.job.x, y: u.job.y, dist: u.job.dist ?? 0 }));
  const cands = moveCandidates(mine, v.my.swing, pieces, { risk: Object.fromEntries(v.res.threats.map(t => [t.key, t.likely])), home, theirs, pair, keep, cards: cardMoves });
  moveMemo = { key, state: cands.length ? 'pending' : 'done', n: cands.length, best: [], kept: { moves: [] } };
  if (!cands.length) return;
  // The other player's reply (1.149.0). In my own turn a move is weighed with what they then do: their next turn
  // by the rule of the turn cards (playout.turnMoves), from the table as my move leaves it - in this battle round
  // if they still have their turn in it, else as the first turn of the next. Standing still gets its reply too.
  // (In their turn my moves are for later: weighed on the table as it stands, as before.)
  const reply = !!table && !!pair && g.turn === me;
  const meFirst = (g.first ?? g.turn) === me;
  const withMoves = (ms) => {
    const st = plan.steps[last];
    const mineSt = st[me].map(u => { const m = ms.find(x => x.unit === u.key); return m ? { ...u, x: m.x, y: m.y } : u; });
    if (!reply) return { ...plan, steps: plan.steps.map((x, si) => (si !== last ? x : { ...st, [me]: mineSt })) };
    const mineNow = mine.map(u => { const m = ms.find(x => x.unit === u.key); return m ? { ...u, x: m.x, y: m.y } : u; });
    const back = new Map(turnMoves({ me: opp, mine: theirs, theirs: mineNow, pair, objs: table.objs, geo: table.geo, round: last, hand: g.hand?.[opp] ?? [] }).map(m => [m.unit, m]));
    const oppSt = st[opp].map(u => { const m = back.get(u.key); return m && (m.x !== u.x || m.y !== u.y) ? { ...u, x: m.x, y: m.y } : u; });
    const head = plan.steps.slice(0, last);
    return { ...plan, steps: meFirst ? [...head, { ...st, [me]: mineSt, [opp]: oppSt }] : [...head, { ...st, [me]: mineSt }, { ...st, name: `Turn ${last + 1}`, [me]: mineSt, [opp]: oppSt }] };
  };
  // (a reply is worked out per move: a few at a time, so the page stays responsive)
  const build = async (lists) => { const out = []; for (const [i, ms] of lists.entries()) { out.push(withMoves(ms)); if (reply && i % 3 === 2) await new Promise(r => setTimeout(r, 0)); } return out; };
  const redraw = () => { if (nextMemo.key === key) nextHostsRedraw(); };
  const done = (r1, stacked, best) => {
    if (moveMemo.key !== key) return;
    // how exposed each unit is where the move ends, against where it stands
    const here = Object.fromEntries(v.res.threats.map(t => [t.key, t.likely]));
    for (const m of best) { const r = riskAfterMove(mine, theirs, pair, m, pieces); m.riskThere = r.likely; m.focusThere = r.focus; m.riskHere = here[m.unit] ?? 0; }
    const kept = keepMoves(best, r1.base, stacked, me);
    moveMemo = { key, state: 'done', n: cands.length, base: worthOf(r1.base, me), best, kept, reply };
    // (for the prediction record: the first forecast of a turn is what was "said" for it, before any unit moved)
    { const lv = livePlan(); if (lv && !(lv.said && lv.said.round === g.round && lv.said.turn === g.turn)) lv.said = { round: g.round, turn: g.turn, forecast: { win: moveMemo.base.win, margin: moveMemo.base.vp }, moves: kept.moves.map(m => ({ unit: m.unit, name: m.name, label: m.label, obj: m.obj ?? null, vp: m.addVp })) }; }
    console.log(`[board] my moves weighed with the forecast${reply ? ' (with the other player\'s reply played in)' : ''}: ${cands.length} tried, ${best.length} beat standing still by ${MOVE_MIN_VP}+ VP, ${kept.moves.length} kept together (${kept.moves.map(m => `${m.name} -> ${m.label} +${m.addVp.toFixed(1)}`).join('; ') || 'none'}); win ${Math.round(moveMemo.base.win * 100)}% -> ${Math.round((kept.moves.length ? kept.win : moveMemo.base.win) * 100)}%`);
    redraw();
  };
  // (started once the table has been still for a moment: every drop of a unit would start a run of its own)
  const start = (fn) => (typeof setTimeout === 'function' ? setTimeout(fn, 500) : fn());
  start(async () => {
    if (moveMemo.key !== key) return;
    const t0 = performance.now?.() ?? 0;
    const [basePlan, ...plans] = await build([[], ...cands.map(c => [c])]);
    if (moveMemo.key !== key) return;
    if (reply) console.log(`[board] the other player's reply worked out for ${cands.length + 1} tables in ${((performance.now?.() ?? 0) - t0).toFixed(0)} ms (${meFirst ? 'in this battle round' : 'as the first turn of the next round'})`);
    moveRun = { key, me, basePlan, vars: cands.map((c, i) => ({ key: c.key, plan: plans[i] })) };
    const r1 = await ctx.moveForecasts(basePlan, moveRun.vars);
    if (moveMemo.key !== key) return;
    if (!r1) { moveMemo = { key, state: 'idle' }; redraw(); return; }
    const best = bestMoves(cands, r1.base, r1.variants, me);
    if (best.length < 2) { done(r1, best.map(b => r1.variants[b.key]), best); return; }
    const stackedPlans = await build(best.map((b, i) => best.slice(0, i + 1)));
    if (moveMemo.key !== key) return;
    const r2 = await ctx.moveForecasts(basePlan, best.map((b, i) => ({ key: `s${i}`, plan: stackedPlans[i] })));
    if (r2) done(r1, best.map((b, i) => r2.variants[`s${i}`]), best);
  });
}
// ---- "Play it out" (playout.mjs): the rest of the game with both players following the turn cards, turn after
// turn, scored by the mission forecast. Asked for with a button on "Your turn"; shown next to the usual forecast,
// never in its place. playMemo.key = the table it was worked out for (nextMemo.key).
let playMemo = { key: null, state: 'idle' };
function runPlayOut() {
  const key = nextMemo.key, v = nextMemo.v, base = nextMemo.base;
  const li = liveIndex(), plan = li >= 0 ? boardPlans()[li] : null, last = plan ? plan.steps.length - 1 : -1;
  if (!key || !v?.my || !base || !plan || curIndex() !== last || !ctx.moveForecasts || moveMemo.state === 'pending') return;
  const g = gameNow(), me = v.me, opp = v.opp;
  const t0 = performance.now?.() ?? 0;
  const off = base.off ?? { A: [], B: [] };
  const po = playOut({ [me]: base.mine, [opp]: base.theirs, objs: base.objs, geo: base.geo, pair: base.pair, round: last, turn: g.turn, first: g.first ?? null,
    moved: !!g.started && !['command', 'movement'].includes(g.phase), hand: g.hand ?? {},
    reserves: { A: off.A.filter(u => !u.in), B: off.B.filter(u => !u.in) }, embarked: { A: off.A.filter(u => u.in), B: off.B.filter(u => u.in) } });
  // the plan the forecast scores: the game so far as on the live table, then a step per battle round played out
  const tpl = plan.steps[last];
  // (a unit that came on from reserves or got out of a transport is in the step from then on)
  const side = (ps, X) => [...tpl[X].map(u => { const q = ps[X].find(x => x.key === u.key); return q ? { ...u, x: q.x, y: q.y } : u; }), ...ps[X].filter(q => !tpl[X].some(u => u.key === q.key))];
  const place = (ps) => ({ ...tpl, A: side(ps, 'A'), B: side(ps, 'B') });
  const full = { ...plan, steps: [...plan.steps.slice(0, last), ...po.steps.map(st => place(st))] };
  const turns = po.log.filter(l => !l.done).length;
  const nOf = (kind) => po.log.reduce((a, l) => a + l.moves.filter(m => m.kind === kind).length, 0);
  console.log(`[board] play-out: battle rounds ${last}-${last + po.steps.length - 1}, ${turns} player turns, ${po.log.reduce((a, l) => a + l.moves.filter(m => m.dist > 0).length, 0)} moves (${po.log.reduce((a, l) => a + l.moves.filter(m => m.adv).length, 0)} Advances), ${nOf('arrive')} from reserves, ${nOf('disembark')} out of transports, ${Object.keys(po.gone).length} units likely destroyed on the way; worked out in ${((performance.now?.() ?? 0) - t0).toFixed(0)} ms`);
  const atk = po.log.flatMap(l => (l.attacks ?? []).map(a => `r${l.round}${l.side} ${a.by.map(b => `${b.name}(${b.how})`).join('+')}>${a.name} ${Math.round(a.p * 100)}%/${Math.round(a.now * 100)}%`));
  console.log(`[board] play-out attacks: ${atk.length} (${atk.slice(0, 12).join('; ')}${atk.length > 12 ? '; ...' : ''})`);
  playMemo = { key, state: 'pending', log: po.log, steps: po.steps, gone: po.gone, from: last, me, first: g.first ?? g.turn ?? 'A' };
  const redraw = () => { if (nextMemo.key === key) nextHostsRedraw(); };
  redraw();
  ctx.moveForecasts(plan, [{ key: 'playout', plan: full, until: Infinity }]).then((r) => {
    if (playMemo.key !== key || playMemo.state !== 'pending') return;
    const out = r?.variants?.playout;
    if (!out) { playMemo = { key, state: 'failed' }; console.log('[board] play-out: no forecast came back (another one was started, or the mission is not set up)'); redraw(); return; }
    // the score after each player turn still to play (forecast.mjs turns: 2 per battle round)
    const F1 = playMemo.first, lc = (X) => (X === 'A' ? 'A' : 'B');
    const perRound = (res) => {
      // (1.155.0) the VP gained in each player turn: the score after it less the score after the turn before (the
      // first turn still to play: less the score the forecast started from); the last row adds the end-of-battle VP
      let pMe = res.startVp?.[me] ?? null, pOpp = res.startVp?.[opp] ?? null;
      return (res.turns ?? []).filter(Boolean).map(t => {
        const x = { round: t.round, half: t.half, mover: t.half === 0 ? F1 : otherSide(F1), me: t[lc(me)], opp: t[lc(opp)], ahead: t[`lead${me}`], behind: t[`lead${opp}`],
          left: { me: t[`units${me}`], opp: t[`units${opp}`] } };
        x.gain = { me: pMe == null ? null : x.me - pMe, opp: pOpp == null ? null : x.opp - pOpp };
        pMe = x.me; pOpp = x.opp;
        return x;
      });
    };
    playMemo = { ...playMemo, rounds: perRound(out), baseRounds: perRound(r.base) };
    console.log(`[board] play-out VP per player turn (${me} - ${opp}, from ${(out.startVp?.[me] ?? 0).toFixed(0)} - ${(out.startVp?.[opp] ?? 0).toFixed(0)}): ${playMemo.rounds.map(x => `r${x.round}${x.mover} +${(x.gain.me ?? 0).toFixed(1)}/+${(x.gain.opp ?? 0).toFixed(1)}`).join(' ')}`);
    playMemo = { ...playMemo, state: 'done', base: worthOf(r.base, me), out: worthOf(out, me), vp: { me: out[me]?.mean ?? 0, opp: out[opp]?.mean ?? 0 }, baseVp: { me: r.base[me]?.mean ?? 0, opp: r.base[opp]?.mean ?? 0 } };
    console.log(`[board] play-out scored by the forecast: ${me} wins ${Math.round(playMemo.out.win * 100)}% (${playMemo.vp.me.toFixed(1)} - ${playMemo.vp.opp.toFixed(1)} VP); the usual forecast of the table as it stands: ${Math.round(playMemo.base.win * 100)}% (${playMemo.baseVp.me.toFixed(1)} - ${playMemo.baseVp.opp.toFixed(1)} VP)`);
    redraw();
  });
}
/** The played-out game as a plan of its own on the Board (a step per battle round), to look at turn by turn. */
function playOutToPlan() {
  const root = planRoot(), li = liveIndex(root);
  if (playMemo.state !== 'done' || playMemo.key !== nextMemo.key || !root || li < 0) return false;
  const lv = root.variants[li], R = playMemo.from;
  const steps = cloneJson(lv.steps.slice(0, R + 1)), now = cloneJson(lv.steps[R].tokens ?? {});
  for (const [i, st] of playMemo.steps.entries()) {
    const tokens = cloneJson(now);
    for (const X of ['A', 'B']) for (const u of st[X]) {
      // (on the table in this round: moved; came on from reserves: a token of its own; out of its transport: no longer in it)
      if (!tokens[u.key]) tokens[u.key] = { x: u.x, y: u.y, rot: 0 };
      else { if (tokens[u.key].in) delete tokens[u.key].in; tokens[u.key].x = u.x; tokens[u.key].y = u.y; }
    }
    steps[R + i] = { name: `Turn ${R + i}`, tokens };
  }
  const old = root.variants.findIndex(x => x.playout);
  // (1.156.0) what happened in each player turn, kept with the plan so the map can show it (moves, attacks, charges, losses)
  const r2 = (v) => (v == null ? v : Math.round(v * 1000) / 1000);
  const log = playMemo.log.map(l => ({ round: l.round, side: l.side, ...(l.done ? { done: true } : {}),
    moves: l.moves.map(m => ({ unit: m.unit, name: m.name, kind: m.kind, label: m.label ?? '', x: r2(m.x), y: r2(m.y), fx: r2(m.fx), fy: r2(m.fy), dist: r2(m.dist ?? 0),
      ...(m.adv ? { adv: true } : {}), ...(m.target ? { target: m.target } : {}), ...(m.chargeP != null ? { chargeP: r2(m.chargeP) } : {}) })),
    attacks: (l.attacks ?? []).map(a => ({ unit: a.unit, name: a.name, p: r2(a.p), now: r2(a.now), mu: r2(a.mu), wounds: r2(a.wounds), left: a.left ?? null,
      by: a.by.map(b => ({ key: b.key, name: b.name, how: b.how, ...(b.cp != null ? { cp: r2(b.cp) } : {}) })) })),
    lost: (l.lost ?? []).map(x => ({ unit: x.unit, name: x.name, p: r2(x.p) })) }));
  const vv = { name: 'Played out', playout: true, first: playMemo.first, steps, cur: R, log };
  boardState().half = false; boardState().byTurn = true;
  if (old >= 0) root.variants[old] = { ...vv, id: root.variants[old].id }; else root.variants.push(vv);
  ensureIds(root.variants);
  root.v = old >= 0 ? old : root.variants.length - 1;
  persistBoard();
  console.log(`[board] play-out put on the board as the plan "Played out": turns ${R}-${steps.length - 1}; kept for the map: ${log.length} player turns, ${log.reduce((a, l) => a + l.moves.filter(m => m.fx != null && m.dist > 0).length, 0)} moves, ${log.reduce((a, l) => a + l.moves.filter(m => m.kind === 'charge').length, 0)} charges, ${log.reduce((a, l) => a + l.attacks.length, 0)} targets attacked, ${log.reduce((a, l) => a + l.lost.length, 0)} units likely destroyed`);
  return true;
}
function playOutHtml(d) {
  const esc = ctx.esc, pct = (p) => `${Math.round(p * 100)}%`;
  const pm = playMemo.key === nextMemo.key ? playMemo : { state: 'idle' };
  const what = 'both players do what these cards suggest, every turn to the end of round 5';
  if (pm.state === 'pending') return `<div class="small muted" id="board-playout" data-state="pending" style="margin-top:6px">⏳ Playing the game out (${what})…</div>`;
  if (pm.state !== 'done') {
    const busy = moveMemo.key === nextMemo.key && moveMemo.state === 'pending';
    return `<div id="board-playout" data-state="${pm.state}" style="margin-top:6px"><button class="chip" data-action="board-playout" id="board-playout-run"${busy ? ' disabled' : ''}>▶ Play the game out</button>
      <span class="tiny muted">${pm.state === 'failed' ? 'It could not be scored just now. Try again. ' : ''}A second opinion next to the forecast: ${what}.</span></div>`;
  }
  const b = boardState(), open = !!b.playLog;
  const VERB = { take: 'takes', hold: 'holds', charge: 'charges', shoot: 'shoots', fight: 'fights', advance: 'walks towards', wait: 'holds back from', arrive: 'comes on from reserves near', disembark: 'gets out of' };
  const HOW = { shoot: 'shoots', fight: 'fights', charge: 'charges' };
  // (1.155.0) a turn in two parts: Moves (where each unit goes), then Attacks - each target with the units that attack
  // it and how, the chance it is destroyed this turn and by now - and the units that attack nothing. A unit that
  // shoots or fights where it stands is only in Attacks; one that steps up first is in both.
  const moveLine = (m) => {
    if ((m.kind === 'shoot' || m.kind === 'fight') && !(m.dist > 0)) return '';
    const verb = m.kind === 'shoot' || m.kind === 'fight' ? `moves ${fmtIn(m.dist)} towards` : m.adv ? 'Advances towards' : VERB[m.kind] ?? m.kind;
    const dist = m.kind === 'shoot' || m.kind === 'fight' ? '' : m.dist > 0 && m.kind !== 'advance' && m.kind !== 'take' && m.kind !== 'charge' ? ` after ${fmtIn(m.dist)}` : m.dist > 0 ? ` (${fmtIn(m.dist)})` : '';
    return `<div class="muted" data-kind="${m.kind}"${m.adv ? ' data-adv="1"' : ''}>${esc(shortName(m.name))} ${verb} ${esc(shortName(m.label))}${dist}</div>`;
  };
  const attackLine = (a) => `<div data-attack="${esc(a.unit)}" data-p="${a.p.toFixed(3)}" data-now="${a.now.toFixed(3)}" data-by="${esc(a.by.map(b => `${b.key}:${b.how}`).join(','))}">⚔ ${a.by.map(b => `${esc(shortName(b.name))} <span class="muted">${HOW[b.how] ?? b.how}</span>`).join(' + ')} → <b>${esc(shortName(a.name))}</b>: ${a.p < 0.005 ? 'under 1%' : `${Math.round(a.p * 100)}%`} destroyed this turn${a.wounds > 0 ? ` <span class="muted">(about ${Math.round(a.mu)} of ${Math.round(a.wounds)} wounds)</span>` : ''}${a.now - a.p > 0.005 ? ` · ${Math.round(a.now * 100)}% by now` : ''}</div>`;
  const logHtml = !open ? '' : `<div id="board-playout-log" class="tiny" style="margin-top:6px">${pm.log.map(l => { const mv = l.moves.map(moveLine).join(''); return `<div style="margin-top:6px" data-turn="${l.round}${l.side}"><b>Round ${l.round} · <span style="color:var(--side-${l.side.toLowerCase()}-ink)">${esc(ctx.state.armies[l.side].faction)}</span></b>${l.done ? ' <span class="muted">has moved already</span>' : !l.moves.length && !(l.attacks ?? []).length ? ' <span class="muted">nothing to do</span>' : ''}
      ${mv ? `<div class="muted" style="margin-top:2px"><i>Moves</i></div>${mv}` : ''}
      ${(l.attacks ?? []).length ? `<div class="muted" style="margin-top:2px"><i>Attacks</i></div>${l.attacks.map(attackLine).join('')}` : ''}
      ${(l.idle ?? []).length && !l.done ? `<div class="muted" data-idle="${l.idle.length}">No attack: ${l.idle.map(x => esc(shortName(x.name))).join(', ')} <span class="tiny">(nothing in range and sight, nor in engagement range)</span></div>` : ''}
      ${(l.lost ?? []).map(x => `<div data-lost="${esc(x.unit)}" style="color:var(--warn-ink)">☠ ${esc(shortName(x.name))} is likely destroyed by now (${Math.round(x.p * 100)}%): it takes no further part</div>`).join('')}</div>`; }).join('')}</div>`;
  const dv = pm.out.win - pm.base.win;
  return `<div class="small" id="board-playout" data-state="done" data-win="${pm.out.win.toFixed(3)}" data-base="${pm.base.win.toFixed(3)}" data-rounds="${pm.steps.length}" style="margin-top:6px">▶ Played out to the end of the game: you win <b>${pct(pm.out.win)}</b> of games, <b>${pm.vp.me.toFixed(0)} – ${pm.vp.opp.toFixed(0)} VP</b> on average.
    <span class="muted">The forecast of the table as it stands says ${pct(pm.base.win)} (${pm.baseVp.me.toFixed(0)} – ${pm.baseVp.opp.toFixed(0)} VP)${Math.abs(dv) >= 0.1 ? `: the two disagree by ${Math.round(Math.abs(dv) * 100)} points, so treat both as rough` : ''}.</span>
    <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:6px"><button class="chip" data-action="board-playout-plan" id="board-playout-plan">🗺 See it on the board, turn by turn</button>
      <button class="chip" data-action="board-playout-log" id="board-playout-log-btn" aria-expanded="${open}">${open ? 'Hide' : 'Show'} who did what</button>
      <button class="chip" data-action="board-playout" id="board-playout-again">↻ Again</button></div>
    <table class="tiny" id="board-playout-rounds" style="margin-top:8px;border-collapse:collapse;width:100%"><thead><tr class="muted" style="text-align:left"><th style="font-weight:400;padding:2px 8px 2px 0">After the turn of</th><th style="font-weight:400;padding:2px 8px">Score, you – them</th><th style="font-weight:400;padding:2px 8px;white-space:nowrap">VP this turn</th><th style="font-weight:400;padding:2px 8px">You are ahead</th><th style="font-weight:400;padding:2px 8px">Units left</th><th style="font-weight:400;padding:2px 0 2px 8px">Usual forecast</th></tr></thead><tbody>
      ${pm.rounds.map((x) => { const bs = pm.baseRounds.find(y => y.round === x.round && y.half === x.half); return `<tr data-round="${x.round}" data-half="${x.half}" data-mover="${x.mover}" data-me="${x.me.toFixed(1)}" data-opp="${x.opp.toFixed(1)}" data-ahead="${(x.ahead ?? 0).toFixed(3)}"${x.gain?.me == null ? '' : ` data-gain-me="${x.gain.me.toFixed(2)}" data-gain-opp="${x.gain.opp.toFixed(2)}"`} style="border-top:1px solid var(--line, #ddd)${x.half === 0 ? '' : ';border-top-style:dotted'}"><td style="padding:3px 8px 3px 0"><b>${x.half === 0 ? `Round ${x.round}` : '<span style="visibility:hidden">Round 0</span>'}</b> · <b style="color:var(--side-${x.mover.toLowerCase()}-ink)">${x.mover}</b></td><td style="padding:3px 8px"><b>${x.me.toFixed(0)} – ${x.opp.toFixed(0)}</b></td><td class="pl-gain" style="padding:3px 8px;white-space:nowrap">${x.gain?.me == null ? '' : `+${Math.max(0, x.gain.me).toFixed(1)} – +${Math.max(0, x.gain.opp).toFixed(1)}`}</td><td style="padding:3px 8px">${x.ahead == null ? '' : `${pct(x.ahead)} of games`}</td><td style="padding:3px 8px">${x.left.me == null ? '' : `${x.left.me.toFixed(1)} – ${x.left.opp.toFixed(1)}`}</td><td class="muted" style="padding:3px 0 3px 8px">${bs ? `${bs.me.toFixed(0)} – ${bs.opp.toFixed(0)}${bs.ahead == null ? '' : ` · ${pct(bs.ahead)}`}` : ''}</td></tr>`; }).join('')}
    </tbody></table>
    <div class="tiny muted" style="margin-top:4px">Averages over the 1,500 games after each player turn (A and B as on the army lists). VP this turn: what each player scores in that player turn (you – them), from the score before it. The last row is the end of the battle and includes the end-of-battle points.</div>${logHtml}
    <div class="tiny muted" style="margin-top:6px" id="board-playout-how">Here ${what}; the mission forecast then scores that game 1,500 times (dice, cards, units destroyed). The moves follow one simple rule: nobody plans ahead. Vehicles and monsters go round dense terrain (<span id="board-playout-fly">${ctx.esc(FLY_NOTE)}</span>); a unit with nothing to shoot or charge Advances, but does not walk into a place where it is likely destroyed; reserves come on from round 2 and units get out of their transports; a unit that is more likely destroyed than not takes no further part; nobody stands on anybody else. Cards count for this round only.</div></div>`;
}
// ---- stratagems in the odds (1.149.0): for the targets of "Your turn", what each attacker's stratagems add to
// its attack (app.js stratOdds: the same matchup with the stratagem switched on). stratMemo.key = nextMemo.key.
let stratMemo = { key: null, state: 'idle' };
function weighStrats(key, v) {
  if (stratMemo.key === key || !ctx.stratOdds) return;
  const me = v.me, jobs = [];
  for (const k of v.my.kills.slice(0, 4)) for (const b of k.by) {
    const [, ak] = b.key.split(':'), [, dk] = k.key.split(':');
    if (b.shoot) jobs.push({ key: `${b.key}>${k.key}|shooting`, atkSide: me, atkKey: ak, defKey: dk, phase: 'shooting' });
    if (b.charge || b.engaged) jobs.push({ key: `${b.key}>${k.key}|fight`, atkSide: me, atkKey: ak, defKey: dk, phase: 'fight' });
  }
  stratMemo = { key, state: jobs.length ? 'pending' : 'done', best: {} };
  if (!jobs.length) return;
  const start = (fn) => (typeof setTimeout === 'function' ? setTimeout(fn, 900) : fn());
  start(() => stratMemo.key === key && ctx.stratOdds(jobs).then((res) => {
    if (stratMemo.key !== key) return;
    // per target: the stratagem that adds most to one attack on it (a stratagem that adds nothing is not named)
    const best = {};
    for (const [jk, r] of Object.entries(res ?? {})) {
      if (!r.base) continue;
      const [ad, phase] = jk.split('|'), [atk, def] = ad.split('>');
      for (const x of r.strats) {
        const dP = x.pWipe - r.base.pWipe, dW = x.meanWounds - r.base.meanWounds;
        if (!(dP >= 0.05 || (dW >= 1 && dW >= 0.15 * Math.max(1, r.base.meanWounds)))) continue;
        const score = dP * 100 + dW;
        if (!best[def] || score > best[def].score) best[def] = { score, atk, phase, name: x.name, cp: x.cp, label: x.label, p0: r.base.pWipe, p1: x.pWipe, w0: r.base.meanWounds, w1: x.meanWounds, W: r.base.totalWounds };
      }
    }
    stratMemo = { key, state: 'done', best, n: jobs.length };
    console.log(`[board] stratagems for my targets: ${jobs.length} attacks looked at, a stratagem worth using on ${Object.keys(best).length} target(s) (${Object.entries(best).map(([d, x]) => `${x.name} ${Math.round(x.p0 * 100)}% -> ${Math.round(x.p1 * 100)}%`).join('; ') || 'none'})`);
    if (nextMemo.key === key) nextHostsRedraw();
  }));
}
function nextTurnData(compute = true) {
  const lv = livePlan(), l = currentLayout(), st = ctx.state;
  if (!lv || !l) return null;
  const me = st.armies[ctx.me?.()] ? ctx.me() : 'A', opp = otherSide(me);
  const g = gameNow(), dep = DEPLOYMENTS[l.deployment];
  const toks = placed(), inside = embarkedIn(stepTokens());
  const pair = ctx.pairTable?.() ?? null;
  const hand = g.hand?.[opp] ?? [], myHand = g.hand?.[me] ?? [];
  const key = JSON.stringify([l.id, me, g.round, g.turn, g.first, g.cp, hand, myHand, !!pair, zoneOf('A'), lv.shock, lv.secured, lv.out, [...inside], toks.map(t => [t.tk, f2(t.x), f2(t.y), t.rot, t.per, t.gap, t.u.left, t.u.wNow, stepTokens()[t.tk]?.mo ?? 0])]);
  // (the in-cover / standing-still / half-range odds arrive after the first ones: the cards are worked out again with
  //  them, under the same key - the moves weighed, the play-out and a plan from Claude for this table stay)
  const more = !!ctx.pairsComplete?.();
  if (nextMemo.key === key && nextMemo.more === more) return { ...nextMemo.v, g, fresh: liveFresh(lv, g) };
  // (the work is put off until after the frame a unit was dropped in: see nextTurnHtml)
  if (!compute) return { pending: true, prev: nextMemo.v ? { ...nextMemo.v, g, fresh: liveFresh(lv, g) } : null };
  const unitOf = (t) => ({ key: t.tk, name: t.u.cu.name, x: t.x, y: t.y, models: t.models, move: t.u.move, ranges: t.u.ranges, melee: t.u.melee, oc: t.u.oc, points: t.u.cu.points ?? 0,
    keywords: t.u.cu.keywords ?? [], lone: t.u.flags?.loneOperative || 0, left: t.u.left, total: t.u.total, shocked: !!lv.shock?.[t.tk], ld: t.u.ld ?? null, bands: t.u.bands ?? [], wFrac: t.u.wTot > 0 ? t.u.wNow / t.u.wTot : undefined, halfAt: t.u.halfRangeWeapons?.length ? Math.min(...t.u.halfRangeWeapons) / 2 : 0, ...kindsOf(t.u.cu) });
  const ext = (fp) => fp.r ?? Math.max(fp.rx ?? 0, fp.hw ?? 0, fp.ry ?? 0, fp.hh ?? 0);
  // not on the table and not destroyed: in reserves (20.03 / 20.04, 24.09), or inside a transport (18.04: it is set up
  // within 3" of the transport and then moves - measured from the transport)
  // (lv.out: a unit the player has marked as not in this game yet - not set up, not in reserves: it is not counted)
  const offOf = (X) => st.armies[X].units.filter(u => !toks.some(t => t.tk === `${X}:${u.key}`) && !unitInfo(X, u.key)?.dead && !lv.out?.[`${X}:${u.key}`]).map(u => ({ tk: `${X}:${u.key}`, u: unitInfo(X, u.key) })).filter(x => x.u);
  const reserveOf = (X) => offOf(X).filter(x => !inside.has(x.tk)).map(({ tk, u }) => ({ key: tk, name: u.cu.name, oc: u.oc, ranges: u.ranges, bands: u.bands ?? [], melee: u.melee, deepStrike: !!u.flags?.deepStrike,
    base: Math.max(0.5, ...u.models.map(m => ext(m.fp))), points: u.cu.points ?? 0, keywords: u.cu.keywords ?? [], left: u.left, total: u.total, ld: u.ld ?? null }));
  const riderOf = (X) => offOf(X).filter(x => inside.has(x.tk)).map(({ tk, u }) => {
    const tt = toks.find(t => t.tk === inside.get(tk));
    if (!tt) return null;
    const rT = Math.max(...tt.models.map(m => Math.hypot(m.dx, m.dy) + ext(m.fp)));
    return { key: tk, name: u.cu.name, x: tt.x, y: tt.y, models: u.models, move: u.move + 3 + rT, shootMove: Math.max(u.move, tt.u.move) + 3 + rT, ranges: u.ranges, bands: u.bands ?? [], melee: u.melee, oc: u.oc, points: u.cu.points ?? 0,
      keywords: u.cu.keywords ?? [], left: u.left, total: u.total, ld: u.ld ?? null, embarked: tt.u.cu.name, ...kindsOf(u.cu) };
  }).filter(Boolean);
  // whose turn comes when: the player with the first turn of each battle round, and so the battle round of my turn
  // and of their next one, and how many turns of theirs are still to come after mine
  const first = g.first ?? (g.started ? g.turn : me), myNow = g.turn === me || !g.started;
  const myRound = myNow ? g.round : first === me ? g.round + 1 : g.round;
  const theirRound = myNow ? (first === me ? g.round : g.round + 1) : g.round;
  const theirTurnsLeft = Math.max(0, first === me ? 5 - myRound + 1 : 5 - myRound);
  const pick = (list, X) => list?.find(z => z.player === zoneOf(X))?.poly ?? null;
  const geo = { zones: { A: pick(dep?.zones, 'A'), B: pick(dep?.zones, 'B') }, territories: { A: pick(dep?.territories, 'A'), B: pick(dep?.territories, 'B') }, pieces: l.pieces, objectives: l.objectives };
  // the objectives by whose side they are on, named as on Forecast
  const sides = new Map(objectiveSides(l, dep, zoneOf('A')).map(o => [o.id, o]));
  const objs = l.objectives.map(o => { const sd = sides.get(o.id) ?? {}; return { ...o, cls: sd.cls, side: sd.side, label: sd.cls === 'home' ? (sd.side === me ? 'Your home' : 'Their home') : sd.cls === 'central' ? 'Centre' : sd.side === me ? 'Your side' : 'Their side' }; });
  const seen = {};
  for (const o of objs) if (objs.filter(x => x.label === o.label).length > 1) o.label = `${o.label} ${(seen[o.label.replace(/ \d+$/, '')] = (seen[o.label.replace(/ \d+$/, '')] ?? 0) + 1)}`;
  const t0 = performance.now?.() ?? 0;
  const base = { me, mine: toks.filter(t => t.side === me).map(unitOf), theirs: toks.filter(t => t.side === opp).map(unitOf), pair, geo, objs, round: g.round,
    reserves: { mine: reserveOf(me), theirs: reserveOf(opp) }, riders: { mine: riderOf(me), theirs: riderOf(opp) }, secured: { ...(lv.secured ?? {}) },
    cp: g.started ? { me: g.cp?.[me] ?? 0, them: g.cp?.[opp] ?? 0 } : {}, theirRound, theirTurnsLeft };
  const res = pair ? nextTurn({ ...base, hand }) : null;
  // my turn: the same measurements from my side; a unit's risk is what their next turn does to it where it stands
  const my = res ? myTurn({ ...base, round: Math.min(5, myRound), hand: myHand, theirHand: hand, threats: res.threats, risk: Object.fromEntries(res.threats.map(t => [t.key, t.likely])) }) : null;
  const onBoard = new Set(toks.map(t => t.tk));
  const off = st.armies[opp].units.filter(u => !onBoard.has(`${opp}:${u.key}`) && !unitInfo(opp, u.key)?.dead && !lv.out?.[`${opp}:${u.key}`]);
  const v = { me, opp, g, res, my, hand, myHand, fresh: liveFresh(lv, g), myRound, theirRound, theirTurnsLeft, counted: theirRound >= 2 && theirRound <= 3,
    embarked: off.filter(u => inside.has(`${opp}:${u.key}`)).map(u => u.name), reserves: off.filter(u => !inside.has(`${opp}:${u.key}`)).map(u => u.name),
    mineOn: toks.filter(t => t.side === me).length, theirsOn: toks.filter(t => t.side === opp).length };
  if (my) console.log(`[board] my turn (${me}), battle round ${myRound}, ${theirTurnsLeft} of their turns still to come: ${my.units.filter(u => u.job.kind === 'take').length} units sent to take an objective, ${my.units.filter(u => u.job.kind === 'reinforce').length} to reinforce one, ${my.units.filter(u => u.job.kind === 'screen').length} to screen, ${my.units.filter(u => u.job.kind === 'arrive').length} in reserves, ${my.warnings.length} stratagems they can answer with, ${my.units.filter(u => u.job.kind === 'hold').length} holding, ${my.kills.length} targets (best ${my.kills[0] ? `${my.kills[0].name} ${Math.round(my.kills[0].p * 100)}%` : '-'}), ${my.cards.filter(c => c.verdict === 'yes').length} of ${myHand.length} cards by moving (${my.vp} VP)`);
  if (res) console.log(`[board] their next turn (${opp}): ${res.threats.filter(x => x.likely >= 0.25).length} of my units likely destroyed at 25%+, ${res.swing.filter(o => o.verdict === 'lose' || o.verdict === 'take').length} objectives they can take, ${res.cards.filter(c => c.verdict === 'yes').length} of ${hand.length} cards by moving (${res.vpAtStake} VP) — ${((performance.now?.() ?? 0) - t0).toFixed(0)} ms`);
  // (for the play-out: the units that are not on the table - in reserves, or inside a transport that is)
  const offUnit = (X, cu) => { const u = unitInfo(X, cu.key); if (!u || u.dead) return null; const tk = `${X}:${cu.key}`;
    return { key: tk, name: cu.name, x: 0, y: 0, models: tokenModels(u, {}), move: u.move, ranges: u.ranges, melee: u.melee, oc: u.oc, points: cu.points ?? 0, keywords: cu.keywords ?? [], lone: u.flags?.loneOperative || 0, left: u.left, total: u.total, deepStrike: !!u.flags?.deepStrike, flags: u.flags ?? {}, ...kindsOf(cu), ...(inside.has(tk) ? { in: inside.get(tk) } : {}) }; };
  const offPlay = (X) => st.armies[X].units.filter(u => !onBoard.has(`${X}:${u.key}`) && !lv.out?.[`${X}:${u.key}`]).map(u => offUnit(X, u)).filter(Boolean);
  base.off = { [me]: offPlay(me), [opp]: offPlay(opp) };
  nextMemo = { key, v, base, more };
  coachKick();
  if (boardState().sharedIn && res && typeof setTimeout === 'function') setTimeout(takeShared, 0);
  if (my) weighStrats(key, v);
  if (my) weighMoves(key, v, base.mine, l.pieces, objs.find(o => o.cls === 'home' && o.side === me) ?? null, base.theirs, pair, base);
  return v;
}
// ---- a suggestion tapped on a card, shown on the map: the unit ringed, its suggested move as a dashed arrow to
// dashed bases, its target (or who attacks it) as solid arrows. b.hint = { kind: 'my-unit' | 'my-kill' | 'their-unit', tk };
// what is drawn is read from the cards' own data each time, so it follows the table.
const HINT = { ring: '#f2c200', move: '#1d6fd1', hit: '#c0392b' };
/** -> { units: [tk] (ringed), move: { tk, x, y, dist, label, hosted, vp } | null, hits: [{ from, to, pct, how }], text } | null */
function hintData() {
  const b = boardState(), h = b.hint, d = nextMemo.v;
  if (!h || !d?.res || !livePlan()) return null;
  if (String(h.kind).startsWith('coach')) return coachHint(h);
  const pct = (p) => `${Math.round(p * 100)}%`;
  const full = (tk) => { const [s, k] = tk.split(':'); return ctx.state.armies[s]?.units.find(u => u.key === k)?.name ?? tk; };
  if (h.kind === 'my-unit') {
    const u = d.my?.units.find(x => x.key === h.tk);
    if (!u) return null;
    const k = moveMemo.key === nextMemo.key ? moveMemo.kept?.moves.find(x => x.unit === h.tk) : null;
    const j = u.job;
    const move = k ? { tk: h.tk, x: k.x, y: k.y, dist: k.dist, label: k.label, hosted: !!k.hosted, back: k.kind !== 'obj', vp: k.addVp, via: k.via ?? null }
      : j.x != null && j.dist > 0.05 && !u.reserve && !u.embarked ? { tk: h.tk, x: j.x, y: j.y, dist: j.dist, label: j.label, hosted: false, back: j.kind === 'card' || j.kind === 'screen', vp: null } : null;
    const hits = u.attack ? [{ from: h.tk, to: u.attack.key, pct: pct(u.attack.p), how: u.attack.how }] : [];
    const bits = [move ? (k?.kind === 'back' ? `pull back ${fmtIn(move.dist)} towards your home` : move.back ? `move ${fmtIn(move.dist)}: ${move.label}` : `move ${fmtIn(move.dist)} ${move.via?.length ? 'round the terrain in its way ' : ''}${move.hosted ? `into the terrain area of ${move.label}` : `to within range of ${move.label}`}`) : u.job.kind === 'hold' ? `hold ${u.job.label}` : '',
      u.attack ? `${u.attack.how} ${full(u.attack.key)} (${pct(u.attack.p)} destroyed)` : ''].filter(Boolean);
    return { units: [h.tk], move, hits, text: `${full(h.tk)}: ${bits.join('; then ') || 'nothing suggested'}` };
  }
  if (h.kind === 'my-kill') {
    const k = d.my?.kills.find(x => x.key === h.tk);
    if (!k) return null;
    return { units: [h.tk], move: null, hits: k.by.map(x => ({ from: x.key, to: h.tk, pct: '', how: '' })), text: `${full(h.tk)}: ${pct(k.p)} destroyed by ${k.by.map(x => full(x.key)).join(', ')}` };
  }
  const t = d.res.threats.find(x => x.key === h.tk);
  if (!t) return null;
  const by = t.by.slice(0, 5);
  return { units: [h.tk], move: null, hits: by.map(x => ({ from: x.key, to: h.tk, pct: '', how: '', theirs: true })), text: `${full(h.tk)}: ${pct(t.likely)} likely destroyed, ${pct(t.focus)} if focused, by ${by.map(x => full(x.key)).join(', ')}` };
}
/** An arrow on the map (board inches): a line with a head, an optional label at its middle. */
function arrowSvg(x1, y1, x2, y2, col, dash, label) {
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (len < 0.3) return '';
  const ux = (x2 - x1) / len, uy = (y2 - y1) / len, hx = x2 - ux * 1.5, hy = y2 - uy * 1.5;
  const head = `${f2(x2)},${f2(y2)} ${f2(hx - uy * 0.75)},${f2(hy + ux * 0.75)} ${f2(hx + uy * 0.75)},${f2(hy - ux * 0.75)}`;
  const lab = label ? `<text x="${f2((x1 + x2) / 2)}" y="${f2((y1 + y2) / 2 - 0.5)}" font-size="1.25" font-weight="700" text-anchor="middle" fill="${col}" paint-order="stroke" stroke="${C.mat}" stroke-width="0.4" font-family="system-ui,sans-serif">${ctx.esc(label)}</text>` : '';
  return `<line x1="${f2(x1)}" y1="${f2(y1)}" x2="${f2(hx)}" y2="${f2(hy)}" stroke="${C.mat}" stroke-width="0.9" stroke-linecap="round"/><line x1="${f2(x1)}" y1="${f2(y1)}" x2="${f2(hx)}" y2="${f2(hy)}" stroke="${col}" stroke-width="0.45" stroke-linecap="round" ${dash ? 'stroke-dasharray="1 0.7"' : ''}/><polygon points="${head}" fill="${col}" stroke="${C.mat}" stroke-width="0.15"/>${lab}`;
}
function hintSvg() {
  const hd = hintData();
  if (!hd) return '';
  const toks = new Map(placed().map(t => [t.tk, t]));
  const reach = (t) => Math.max(...t.models.map(m => Math.hypot(m.dx, m.dy) + Math.max(m.fp.r ?? 0, m.fp.rx ?? 0, m.fp.hw ?? 0)));
  const arrow = (x1, y1, x2, y2, col, dash, label, id) => {
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (len < 0.3) return '';
    const ux = (x2 - x1) / len, uy = (y2 - y1) / len, hx = x2 - ux * 1.5, hy = y2 - uy * 1.5;
    const head = `${f2(x2)},${f2(y2)} ${f2(hx - uy * 0.75)},${f2(hy + ux * 0.75)} ${f2(hx + uy * 0.75)},${f2(hy - ux * 0.75)}`;
    const lab = label ? `<text x="${f2((x1 + x2) / 2)}" y="${f2((y1 + y2) / 2 - 0.5)}" font-size="1.25" font-weight="700" text-anchor="middle" fill="${col}" paint-order="stroke" stroke="${C.mat}" stroke-width="0.4" font-family="system-ui,sans-serif">${ctx.esc(label)}</text>` : '';
    return `<g data-hint="${id}"><line x1="${f2(x1)}" y1="${f2(y1)}" x2="${f2(hx)}" y2="${f2(hy)}" stroke="${C.mat}" stroke-width="0.9" stroke-linecap="round"/><line x1="${f2(x1)}" y1="${f2(y1)}" x2="${f2(hx)}" y2="${f2(hy)}" stroke="${col}" stroke-width="0.45" stroke-linecap="round" ${dash ? 'stroke-dasharray="1 0.7"' : ''}/><polygon points="${head}" fill="${col}" stroke="${C.mat}" stroke-width="0.15"/>${lab}</g>`;
  };
  const out = [];
  for (const tk of hd.units) { const t = toks.get(tk); if (t) out.push(`<circle data-hint="ring" data-tk="${ctx.esc(tk)}" cx="${f2(t.x)}" cy="${f2(t.y)}" r="${f2(reach(t) + 0.8)}" fill="none" stroke="${HINT.ring}" stroke-width="0.45"/><circle cx="${f2(t.x)}" cy="${f2(t.y)}" r="${f2(reach(t) + 0.8)}" fill="none" stroke="#111" stroke-width="0.12" stroke-dasharray="0.6 0.5"/>`); }
  // (the coach's whole plan: several moves at once - hd.moves; a card's row: one - hd.move)
  const hMoves = hd.moves ?? (hd.move ? [hd.move] : []);
  for (const mv of hMoves) {
    const t = toks.get(mv.tk);
    if (t) {
      out.push(`<g data-hint="ghost" data-tk="${ctx.esc(mv.tk)}" transform="translate(${f2(mv.x)},${f2(mv.y)})" opacity="0.9">${t.models.map(m => shapeSvg(m.fp, m.dx, m.dy, 'rgba(29,111,209,0.18)', HINT.move, 0.16, m.rot)).join('')}</g>`);
      // (a unit that goes round dense terrain: by the corners of its path, the arrow on the last leg)
      const legs = [[t.x, t.y], ...(mv.via ?? []), [mv.x, mv.y]];
      for (let i = 1; i < legs.length - 1; i++) out.push(`<line data-hint="via" x1="${f2(legs[i - 1][0])}" y1="${f2(legs[i - 1][1])}" x2="${f2(legs[i][0])}" y2="${f2(legs[i][1])}" stroke="${HINT.move}" stroke-width="0.45" stroke-linecap="round" stroke-dasharray="1 0.7"/>`);
      out.push(arrow(legs.at(-2)[0], legs.at(-2)[1], mv.x, mv.y, HINT.move, true, fmtIn(mv.dist), 'move'));
    }
  }
  for (const h of hd.hits) {
    const a0 = toks.get(h.from), z = toks.get(h.to);
    if (!a0 || !z) continue;
    // after its suggested move, the attack starts where the move ends
    const mvh = hMoves.find(m => m.tk === h.from);
    const a = mvh ? { x: mvh.x, y: mvh.y } : a0;
    const len = Math.hypot(z.x - a.x, z.y - a.y) || 1, back = Math.min(len * 0.4, reach(z) * 0.6);
    out.push(arrow(a.x, a.y, z.x - (z.x - a.x) / len * back, z.y - (z.y - a.y) / len * back, HINT.hit, false, h.pct, 'hit'));
  }
  return `<g id="hint-layer" data-kind="${boardState().hint.kind}" data-tk="${ctx.esc(boardState().hint.tk ?? '')}" pointer-events="none">${out.join('')}</g>`;
}
/** Above the map while a suggestion is shown on it: what the arrows mean, in full names, and a way to clear it. */
function hintBarHtml() {
  const hd = hintData();
  if (!hd) return '';
  return `<div class="card hint-bar" id="board-hint-bar"><div class="row" style="gap:8px;align-items:center"><span class="grow small"><b>On the map:</b> ${ctx.esc(hd.text)}.${hd.move ? ` <span class="muted">Dashed blue: the move${hd.move.hosted && !hd.move.back ? ' (a base in the terrain area the objective is in counts as in range)' : ''}.</span>` : ''}${hd.hits.length ? ' <span class="muted">Red: the attack.</span>' : ''}</span>
    <button class="icon-btn" data-action="board-hint-clear" id="board-hint-clear" aria-label="Clear the suggestion from the map">✕</button></div></div>`;
}

/** Card rows for "Their next turn" and "My turn": what it pays, by moving / by a kill / not this turn, and why. */
function cardRows(cards, offTurnNote, good = false) {
  const esc = ctx.esc, pct = (p) => `${Math.round(p * 100)}%`;
  const ICON = { yes: '✅', now: '⏳', kill: '🎯', ask: '❓', no: '—' };
  return cards.map(c => `<div class="next-card" data-card="${esc(c.id)}" data-verdict="${c.verdict}"><div class="row" style="gap:6px;align-items:baseline"><span>${ICON[c.verdict]}</span><b>${esc(c.name)}</b><span class="grow"></span>
        <span class="verd ${c.verdict === 'yes' || c.verdict === 'now' ? (good ? 'ok' : 'bad') : c.verdict === 'kill' ? 'warn' : ''}">${c.verdict === 'no' ? 'not this turn' : `${c.vp} VP${c.verdict === 'kill' && c.p != null ? ` · ${pct(c.p)}` : c.verdict === 'ask' ? ' ?' : ''}`}</span></div>
        <div class="tiny muted">${(good ? c.offTurn : c.when === 'mine') ? `<b>${esc(offTurnNote)}</b> ` : ''}${esc(c.why)}</div></div>`).join('');
}
// ---- "Ask for a plan" (advise.mjs, server/calc-advise.js): the cards' own data and both armies' rules text go to
// Claude, which writes a short plan for the turn. Off unless the server has an API key. Asked for only on a tap,
// after the player has agreed once to what is sent. b.advice = { key (the table it was asked for), state: 'asking' |
// 'done' | 'error', text, error, round, turn, ms }
let adviseInfo = null;
const ADVISE_OK_KEY = 'w40k_calc_advise_ok_v1';
const adviseAgreed = () => { try { return localStorage.getItem(ADVISE_OK_KEY) === '1'; } catch { return false; } };
/** A unit that is not on the table and not destroyed: when and where it can arrive (20.03 / 20.04, 24.09: planeval ARRIVE). */
function reserveNote(X, key, round) {
  const ds = !!unitInfo(X, key)?.flags?.deepStrike;
  if (round < 2) return 'in reserves: cannot arrive before battle round 2';
  if (round > 3) return 'in reserves: a unit still in reserves at the end of battle round 3 is destroyed';
  return ds ? 'in reserves: can arrive this turn by Deep Strike, anywhere more than 8" from all enemy units'
    : `in reserves: can arrive this turn wholly within 6" of a battlefield edge and more than 8" from all enemy units${round < 3 ? ', not in the enemy deployment zone' : ''}`;
}
/** What is sent for the table on screen (null until the cards have worked it out). */
function adviseRequest() {
  const d = nextMemo.v, st = ctx.state;
  if (!d?.res || !d.my) return null;
  const g = gameNow(), ms = missionsFor(dispOf('A'), dispOf('B')), toks = new Map(placed().map(t => [t.tk, t])), inside = embarkedIn(stepTokens());
  // (unit stats and weapons: the datasheet lines, as on the enemy cheat sheet)
  const plus = (v) => (/^\d+$/.test(String(v)) ? `${v}+` : v);
  const sheet = (X, u) => { try { const it = unitIntel(u, st.armies[X]); return { stats: it.stats.map(p => `${it.stats.length > 1 ? `${p.member}: ` : ''}M${p.M} T${p.T} Sv${plus(p.Sv)}${p.InSv ? ` invulnerable ${plus(p.InSv)}` : ''} W${p.W} Ld${plus(p.Ld)} OC${p.OC}`), weapons: it.weapons.map(w => `${w.count}x ${w.label}, ${w.melee ? 'melee' : w.range}, ${w.stats}${(w.tags ?? []).length ? ` [${w.tags.map(t => String(t?.label ?? t)).join(', ')}]` : ''}`) }; } catch { return {}; } };
  const armyOf = (X) => { const ai = armyIntel(st.armies[X]); return { faction: st.armies[X].faction, rules: [...(ai.armyRules ?? []), ...(ai.detachmentRules ?? [])].filter(r => r?.name && r.text).map(r => ({ name: r.name, text: r.text })),
    units: st.armies[X].units.map(u => ({ name: u.name, points: u.points, models: u.models, keywords: u.keywords ?? [], ...sheet(X, u), abilities: abilitiesOf(u).map(a => ({ name: a.name, text: a.text })) })), stratagems: ai.stratagems }; };
  const l = currentLayout(), lv = livePlan(), base = nextMemo.base;
  const flags = {};
  for (const u of [...(base?.mine ?? []), ...(base?.theirs ?? [])]) { const hs = (u.total ?? 0) >= 2 && u.left * 2 <= u.total; if (u.shocked || hs) flags[u.name] = { battleShocked: !!u.shocked, halfStrength: hs }; }
  const gapOf = (a, z) => { let m = Infinity; for (const p of a.models) for (const q of z.models) m = Math.min(m, Math.hypot(a.x + p.dx - z.x - q.dx, a.y + p.dy - z.y - q.dy) - (p.fp.r ?? Math.max(p.fp.rx ?? 0, p.fp.hw ?? 0)) - (q.fp.r ?? Math.max(q.fp.rx ?? 0, q.fp.hw ?? 0))); return Math.max(0, m); };
  const gaps = Object.fromEntries((base?.mine ?? []).map(u => [u.name, (base.theirs ?? []).map(t => ({ enemy: t.name, inches: Math.round(gapOf(u, t) * 10) / 10 })).sort((x, y) => x.inches - y.inches).slice(0, 5)]));
  const terrain = (l?.pieces ?? []).filter(p => p.poly?.length >= 3 && p.cls !== 'feature').map(p => { const xs = p.poly.map(q => q[0]), ys = p.poly.map(q => q[1]); return { kind: `${p.cat ?? 'terrain'} area`, at: [Math.round((Math.min(...xs) + Math.max(...xs)) / 2), Math.round((Math.min(...ys) + Math.max(...ys)) / 2)], size: [Math.round(Math.max(...xs) - Math.min(...xs)), Math.round(Math.max(...ys) - Math.min(...ys))] }; });
  const first = g.first ?? (g.started ? g.turn : d.me);
  const nowOf = (X) => st.armies[X].units.map(u => { const tk = `${X}:${u.key}`, t = toks.get(tk); return { name: u.name, modelsLeft: t ? t.models.length : 0, at: t ? [t.x, t.y] : null, status: t ? undefined : unitInfo(X, u.key)?.dead ? 'destroyed' : livePlan()?.out?.[tk] ? 'not in this game' : inside.has(tk) ? 'embarked in a transport' : reserveNote(X, u.key, g.round) }; });
  const card = (id) => { const c = SECONDARIES.find(x => x.id === id); return c ? { name: c.name, text: c.text } : { name: id, text: '' }; };
  return advisePayload({
    armies: { me: armyOf(d.me), them: armyOf(d.opp) },
    game: { round: g.round, mine: g.turn === d.me || !g.started, phase: g.phase, myMission: ms[d.me], theirMission: ms[d.opp], myCP: g.cp?.[d.me] ?? 0, theirCP: g.cp?.[d.opp] ?? 0, myVP: g.vp?.[d.me] ?? 0, theirVP: g.vp?.[d.opp] ?? 0,
      myMissionText: PRIMARIES[ms[d.me]]?.text ?? null, theirMissionText: PRIMARIES[ms[d.opp]]?.text ?? null, first: first === d.me ? 'me' : 'them', theirTurnsLeft: d.theirTurnsLeft ?? null },
    flags, gaps, terrain,
    hands: { me: (g.hand?.[d.me] ?? []).map(card), them: (g.hand?.[d.opp] ?? []).map(card) },
    unitsNow: { me: nowOf(d.me), them: nowOf(d.opp) },
    res: d.res, my: d.my, moves: moveMemo.key === nextMemo.key && moveMemo.state === 'done' ? moveMemo : null,
  });
}
async function askForPlan() {
  const b = boardState(), key = nextMemo.key, g = gameNow();
  const req = adviseRequest();
  if (!req) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) { b.advice = { key, state: 'error', error: 'you are offline, and a plan needs a connection', round: g.round, turn: g.turn }; refreshBoard(); return; }
  const size = payloadSize(req), t0 = Date.now();
  b.advice = { key, state: 'asking', round: g.round, turn: g.turn };
  console.log(`[board] asking for a plan: ${size.static} + ${size.dynamic} characters`);
  const redraw = () => nextHostsRedraw();
  redraw();
  try {
    const r = await fetch('/api/calc-advise', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `The server answered ${r.status}`);
    b.advice = { key, state: 'done', text: String(j.text ?? ''), round: g.round, turn: g.turn, ms: Date.now() - t0, left: j.left, truncated: !!j.truncated };
    b.planOnMap = true; b.planFocus = null;
    console.log(`[board] plan received in ${b.advice.ms} ms (${b.advice.text.split(/\s+/).length} words, ${j.model})`);
  } catch (err) {
    b.advice = { key, state: 'error', error: err?.message || 'Could not get a plan', round: g.round, turn: g.turn };
    console.log(`[board] no plan: ${b.advice.error}`);
  }
  // the map too: the plan's steps are drawn on it
  refreshBoard();
  if (b.advice.state === 'done') planIntoView();
}
// ---- the same by hand, with no server and no API key: the prompt is copied, pasted into Claude (claude.ai or the
// Claude app), and Claude's answer is pasted back here. The pasted plan is kept with the live table (lv.advice).
const sigOf = (key) => { let h = 5381; for (let i = 0; i < key.length; i++) h = ((h << 5) + h + key.charCodeAt(i)) | 0; return String(h >>> 0); };
/** The plan on screen: one asked for or pasted in this visit, else the one kept with the live table. */
function currentAdvice() {
  const b = boardState();
  if (b.advice) return b.advice;
  const kept = livePlan()?.advice;
  return kept ? { ...kept, state: 'done', key: kept.sig === sigOf(nextMemo.key ?? '') ? nextMemo.key : null } : null;
}
/**
 * The prompt through the device's share sheet (1.150.0): one tap, pick Claude, send. It is also put on the
 * clipboard, for a share sheet that drops long text. The answer comes back by itself when the app is opened
 * again (answerOnReturn) or, on an installed Android app, by sharing it here from Claude (boardSharedText).
 */
async function sharePrompt() {
  const b = boardState(), req = adviseRequest();
  if (!req || !navigator.share) return copyPrompt();
  const text = promptText(req);
  b.promptCopy = { chars: text.length, ok: false, text: null, shared: false };
  try { await navigator.clipboard.writeText(text); b.promptCopy.ok = true; } catch { /* the share sheet carries it */ }
  b.pasteOpen = true; b.awaiting = { since: Date.now(), prompt: text.slice(0, 200) };
  refreshBoard();
  try { await navigator.share({ text }); b.promptCopy.shared = true; console.log(`[board] prompt for Claude: ${text.length} characters, shared`); }
  catch (err) { console.log(`[board] prompt for Claude: share sheet closed (${err?.name ?? err})${b.promptCopy.ok ? '; it is on the clipboard' : ''}`); if (!b.promptCopy.ok) b.promptCopy.text = text; }
  refreshBoard();
}
/** Does this text read like Claude's answer (and not the prompt that was sent, or something else on the clipboard)? */
function looksLikeAnswer(t, b) {
  // (as it will be shown: Claude's markdown taken off, so **ACTIONS** reads as ACTIONS)
  const text = tidyAnswer(String(t ?? '')).trim();
  if (text.length < 80 || text.length > 20000) return false;
  if (b.awaiting?.prompt && text.startsWith(b.awaiting.prompt.slice(0, 60))) return false;
  return /(^|\n)\s*ACTIONS\s*(\n|$)/.test(text) && /(^|\n)\s*(MOVE|ATTACK|HOLD)\s*\|/.test(text);
}
/** Back in the app with a prompt out: if the answer is on the clipboard, show the plan without another tap. */
async function answerOnReturn() {
  const b = boardState();
  if (!b.pasteOpen || !b.awaiting || !livePlan() || document.visibilityState !== 'visible') return;
  try {
    const t = await navigator.clipboard.readText();
    if (!looksLikeAnswer(t, b)) return;
    console.log('[board] Claude\'s answer found on the clipboard on the way back: shown');
    b.pasteDraft = t; b.awaiting = null;
    pasteAnswer(t);
  } catch { /* no permission to read the clipboard without a tap: the paste button is there */ }
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { answerOnReturn(); });
/** Text shared to the app (manifest share_target; app.js reads the address): Claude's answer goes onto the live table. */
export function boardSharedText(text) {
  const b = boardState();
  if (!looksLikeAnswer(text, { awaiting: null })) { console.log('[board] text shared to the app does not read like a plan (no ACTIONS lines): kept in the paste box'); b.pasteDraft = String(text ?? ''); b.pasteOpen = true; return false; }
  b.pasteDraft = text; b.sharedIn = text;
  console.log(`[board] a plan was shared to the app: ${text.length} characters`);
  return true;
}
/** The Board opens on its live table for a plan that was shared in; the plan is shown once the turn cards are worked out (takeShared). */
export function boardTakeShared() {
  const b = boardState();
  if (!b.sharedIn) return false;
  return !!livePlan() || openLive();
}
function takeShared() {
  const b = boardState();
  if (!b.sharedIn || !livePlan() || !nextMemo.v?.res) return;
  const t = b.sharedIn; b.sharedIn = null;
  pasteAnswer(t);
}
async function copyPrompt() {
  const b = boardState(), req = adviseRequest();
  if (!req) return;
  const text = promptText(req);
  b.promptCopy = { chars: text.length, ok: false, text: null };
  try { await navigator.clipboard.writeText(text); b.promptCopy.ok = true; } catch { b.promptCopy.text = text; }   // no clipboard: the prompt is shown, to select and copy
  b.pasteOpen = true; b.awaiting = { since: Date.now(), prompt: text.slice(0, 200) };
  console.log(`[board] prompt for Claude: ${text.length} characters, ${b.promptCopy.ok ? 'copied' : 'shown (the clipboard is not available)'}`);
  refreshBoard();
  if (!b.promptCopy.ok) document.getElementById('board-advise-prompt')?.select();
}
function pasteAnswer(fromText = null) {
  const b = boardState(), lv = livePlan(), g = gameNow();
  try {
    const text = tidyAnswer(fromText ?? document.getElementById('board-advise-paste')?.value ?? b.pasteDraft ?? '');
    if (!text) { b.pasteError = 'Paste Claude’s answer into the box first, then tap Show the plan.'; refreshBoard(); return; }
    if (!lv) { b.pasteError = 'Open the Live table first: the plan is kept with it.'; refreshBoard(); return; }
    b.advice = { key: nextMemo.key, state: 'done', text, round: g.round, turn: g.turn, pasted: true };
    lv.advice = { text, round: g.round, turn: g.turn, pasted: true, sig: sigOf(nextMemo.key ?? '') };
    b.pasteOpen = false; b.promptCopy = null; b.pasteDraft = ''; b.pasteError = null; b.planOnMap = true; b.planFocus = null;
    const pd = planData();
    console.log(`[board] plan pasted in: ${text.split(/\s+/).length} words, ${pd?.actions.filter(x => x.ok).length ?? 0} of ${pd?.actions.length ?? 0} actions drawn on the map, for round ${g.round}, ${g.turn}'s turn`);
    persistBoard();
    refreshBoard();
    planIntoView();
  } catch (err) {
    b.pasteError = `Could not show the plan: ${err?.message ?? err}`;
    console.log(`[board] ${b.pasteError}`);
    refreshBoard();
  }
}
async function pasteFromClipboard() {
  const b = boardState();
  try { const t = await navigator.clipboard.readText(); b.pasteDraft = t; pasteAnswer(t); }
  catch { b.pasteError = 'Your browser did not allow reading the clipboard: press and hold in the box and choose Paste.'; refreshBoard(); }
}
/** Bring something into view if it is not (the map with the plan drawn on it; the plan's text). */
function intoView(id, block = 'center') {
  const el = document.getElementById(id), r = el?.getBoundingClientRect();
  // the map: at once (a smooth scroll is cut short when the board redraws on the way)
  const smooth = id !== 'board-host' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (r && (r.top < 70 || r.bottom > (window.innerHeight || 0))) el.scrollIntoView({ block, behavior: smooth ? 'smooth' : 'auto' });
}
/** The map with a plan drawn on it: on Play › Table the map itself (the line about the plan is under it), else the line above the map. */
const planMapId = () => (ctx.state.view === 'table' ? 'board-host' : 'board-plan-bar');
/** After a plan arrives: the map when the plan is drawn on it, else the plan's text. */
function planIntoView() {
  const drawn = planData()?.actions.some(x => x.ok);
  intoView(drawn ? planMapId() : 'board-advise-text', drawn ? 'start' : 'center');
}
/** Above the map while a plan is drawn on it: that it is Claude's plan, the step picked, and where its text is. */
function planBarHtml() {
  const b = boardState(), pd = planData();
  if (!pd || b.planOnMap === false) return '';
  const ok = pd.actions.filter(x => x.ok);
  if (!ok.length) return '';
  const esc = ctx.esc, VERB0 = { move: 'moves to', attack: 'attacks', hold: 'holds', stratagem: 'gets' };
  const VERB = new Proxy({}, { get: (_, k) => VERB0[k] });
  const f = b.planFocus != null ? pd.actions[b.planFocus] : null;
  return `<div class="card hint-bar plan-bar" id="board-plan-bar" data-actions="${ok.length}" data-focus="${f ? b.planFocus + 1 : ''}"><div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
      <span class="grow small"><b>🗺 Claude’s plan is drawn on the map</b>: ${f ? `step ${b.planFocus + 1} of ${pd.actions.length}, <b>${esc(f.unit)}</b> ${VERB[f.kind]} <b>${esc(f.target)}</b>.` : `${ok.length} step${ok.length === 1 ? '' : 's'}, numbered in the plan’s order.`}
        <span class="muted">Blue dashed: a move. Red: an attack. Green ring: stays on its objective.${pd.stale ? ' <span style="color:var(--warn-ink)">The table has changed since the plan was written.</span>' : ''}</span></span>
      ${f ? '<button class="btn ghost" data-action="board-plan-focus" data-i="-1" id="board-plan-all">Show all steps</button>' : ''}
      <button class="btn" data-action="board-plan-read" id="board-plan-read">Read the plan ↓</button>
      <button class="icon-btn" data-action="board-plan-map" aria-label="Take the plan off the map">✕</button></div></div>`;
}

// ---- the plan drawn on the map: Claude's ACTIONS lines (advise.parsePlan) against the units on the table
const PLAN = { move: '#1d6fd1', attack: '#c0392b', hold: '#2e9e5b', stratagem: '#8e44ad' };
let planMemo = { key: null, v: null };
/** -> { text (the plan without its ACTIONS lines), actions: [resolved, with where a move ends], stale } | null */
function planData() {
  const a = currentAdvice(), d = nextMemo.v, l = currentLayout();
  if (!a || a.state !== 'done' || !d?.my || !l) return null;
  const toks = placed(), key = `${a.text.length}|${a.text.slice(0, 80)}|${nextMemo.key}`;
  if (planMemo.key === key) return planMemo.v;
  const parsed = parsePlan(a.text);
  const names = (X) => ctx.state.armies[X].units.map(u => ({ key: `${X}:${u.key}`, name: u.name }));
  const objs = d.my.swing.map(o => ({ id: o.id, name: o.label }));
  const byTk = new Map(toks.map(t => [t.tk, t]));
  const actions = resolveActions(parsed.actions, { mine: names(d.me), theirs: names(d.opp), objectives: objs }).map((x) => {
    if (!x.ok) return x;
    const t = byTk.get(x.unitKey);
    if (!t && x.how === 'arrive') return { ...x, ok: false, why: `${x.unit} is in reserves: set it up in range of ${x.target}, more than 8" from their units` };
    if (!t) return { ...x, ok: false, why: `${x.unit} is not on the table` };
    if (x.kind === 'stratagem') return { ...x, there: true };
    if (x.kind === 'attack') return byTk.get(x.targetKey) ? x : { ...x, ok: false, why: `${x.target} is not on the table` };
    const o = d.my.swing.find(q => q.id === x.objId), unit = { key: t.tk, name: x.unit, x: t.x, y: t.y, models: t.models, move: 99 };
    const gap = objectiveGap(unit, o, l.pieces);
    if (gap <= 0) return { ...x, there: true };
    // where the move ends: a straight line, just far enough for a model to be in range of the objective
    const end = moveCandidates([unit], [{ ...o, movers: [{ key: t.tk, via: 'move' }] }], l.pieces)[0];
    return end ? { ...x, x: end.x, y: end.y, dist: end.dist, far: x.how !== 'advance' && end.dist > t.u.move + 0.01, M: t.u.move } : { ...x, ok: false, why: `no straight move puts ${x.unit} in range of ${x.target}` };
  });
  planMemo = { key, v: { text: parsed.text, actions, stale: a.key !== nextMemo.key } };
  return planMemo.v;
}
function planSvg() {
  const b = boardState(), pd = planData();
  if (!pd || b.planOnMap === false || !pd.actions.some(x => x.ok)) return '';
  const toks = new Map(placed().map(t => [t.tk, t]));
  const reach = (t) => Math.max(...t.models.map(m => Math.hypot(m.dx, m.dy) + Math.max(m.fp.r ?? 0, m.fp.rx ?? 0, m.fp.hw ?? 0)));
  const ends = new Map(pd.actions.filter(x => x.ok && x.kind === 'move' && !x.there).map(x => [x.unitKey, x]));
  const out = [];
  const focus = b.planFocus != null && pd.actions[b.planFocus]?.ok ? b.planFocus : null;
  pd.actions.forEach((x, i) => {
    const t = x.ok ? toks.get(x.unitKey) : null;
    if (!t) return;
    const at = out.length;
    planOne(x, i, t);
    if (focus != null && focus !== i && out.length > at) out[out.length - 1] = out[out.length - 1].replace('<g data-plan=', '<g opacity="0.18" data-dim="1" data-plan=');
  });
  function planOne(x, i, t) {
    // the action's number (as in the list under the plan): on the ring, where the move ends, or along the attack
    const badge = (bx, by) => `<g data-plan-n="${i + 1}"><circle cx="${f2(bx)}" cy="${f2(by)}" r="0.95" fill="${PLAN[x.kind]}" stroke="${C.mat}" stroke-width="0.15"/><text x="${f2(bx)}" y="${f2(by)}" font-size="1.2" font-weight="700" text-anchor="middle" dominant-baseline="central" fill="#fff" font-family="system-ui,sans-serif">${i + 1}</text></g>`;
    if (x.kind === 'hold' || x.there) {
      const R = reach(t) + (x.kind === 'stratagem' ? 1.3 : 0.7);
      out.push(`<g data-plan="${x.kind === 'stratagem' ? 'stratagem' : 'hold'}" data-tk="${ctx.esc(x.unitKey)}"><circle cx="${f2(t.x)}" cy="${f2(t.y)}" r="${f2(R)}" fill="none" stroke="${PLAN[x.kind === 'stratagem' ? 'stratagem' : 'hold']}" stroke-width="0.4"${x.kind === 'stratagem' ? ' stroke-dasharray="0.5 0.5"' : ''}/>${badge(t.x - R * 0.71, t.y - R * 0.71)}</g>`);
    } else if (x.kind === 'move') {
      out.push(`<g data-plan="move" data-tk="${ctx.esc(x.unitKey)}" data-dist="${x.dist.toFixed(2)}"><g transform="translate(${f2(x.x)},${f2(x.y)})" opacity="0.9">${t.models.map(m => shapeSvg(m.fp, m.dx, m.dy, 'rgba(29,111,209,0.18)', PLAN.move, 0.16, m.rot)).join('')}</g>${arrowSvg(t.x, t.y, x.x, x.y, PLAN.move, true, `${x.how ? `${x.how} ` : ''}${fmtIn(x.dist)}${x.far ? ' ⚠' : ''}`)}${badge(x.x + reach(t) + 0.6, x.y)}</g>`);
    } else {
      const z = toks.get(x.targetKey), from = ends.get(x.unitKey) ?? t;
      if (!z) return;
      const len = Math.hypot(z.x - from.x, z.y - from.y) || 1, back = Math.min(len * 0.4, reach(z) * 0.6);
      const ex = z.x - (z.x - from.x) / len * back, ey = z.y - (z.y - from.y) / len * back;
      out.push(`<g data-plan="attack" data-tk="${ctx.esc(x.unitKey)}" data-target="${ctx.esc(x.targetKey)}">${arrowSvg(from.x, from.y, ex, ey, PLAN.attack, false, x.how ?? '')}${badge(from.x + (ex - from.x) * 0.6, from.y + (ey - from.y) * 0.6)}</g>`);
    }
  }
  return `<g id="plan-layer" data-actions="${pd.actions.filter(x => x.ok).length}" pointer-events="none">${out.join('')}</g>`;
}
// ---- the played-out game on the map (1.156.0): on the plan "Played out", the player turn on screen is drawn over the
// units - where each unit moved from (blue dashed arrow, from a ring where it stood), whom it shot (red) or fought
// (dark red), its charges (orange, with the chance the charge roll comes off), what that did to each target (the
// chance it is destroyed this turn and about how many models it loses), the units that came on or got out of a
// transport, and ☠ on a unit more likely destroyed than not (grey in the turns after). The play-out rolls no dice:
// every figure is a chance or an average, never one roll's result.
const PO = { move: '#1d6fd1', shoot: '#c0392b', fight: '#8b1a1a', charge: '#e67e22', arrive: '#2e9e5b', dead: '#c0392b', gone: '#7f8c8d' };
/** The player turns of the played-out plan on screen: [{ l (its log entry), X }], the one being looked at last; null when none. */
function playoutTurns() {
  const p = plan();
  if (!p?.playout || !Array.isArray(p.log)) return null;
  const i = curIndex(), F = firstOf() ?? p.first ?? 'A', S = otherSide(F), b = boardState();
  if (i < 1) return null;
  const sides = halfOn() ? [F] : b.byTurn ? [S] : [F, S];
  const turns = sides.map(X => ({ X, l: p.log.find(l => l.round === i && l.side === X) })).filter(x => x.l);
  if (!turns.length) return null;
  // the units destroyed in an EARLIER player turn (grey ☠ from then on)
  const ord = (r, X) => 2 * r + (X === F ? 0 : 1), now = ord(i, sides[0]);
  const gone = new Map();
  for (const l of p.log) if (ord(l.round, l.side) < now) for (const x of l.lost ?? []) gone.set(x.unit, { ...x, round: l.round });
  return { turns, gone, F, i };
}
/** Est. models lost: the average wounds over a model's wounds (the target's wounds spread over its models left). */
function modelsLost(a) { return a.left > 0 && a.wounds > 0 ? Math.min(a.left, Math.round(a.mu / (a.wounds / a.left))) : null; }
function playoutSvg() {
  const pt = playoutTurns(), b = boardState();
  if (!pt || b.playMap === false) return '';
  const toks = new Map(placed().map(t => [t.tk, t]));
  const reach = (t) => Math.max(...t.models.map(m => Math.hypot(m.dx, m.dy) + Math.max(m.fp.r ?? 0, m.fp.rx ?? 0, m.fp.hw ?? 0)));
  const esc = ctx.esc, pct = (p) => (p < 0.005 ? '<1%' : `${Math.round(p * 100)}%`);
  const text = (x, y, s, col, size = 1.15, extra = '') => `<text x="${f2(x)}" y="${f2(y)}" font-size="${size}" font-weight="700" text-anchor="middle" fill="${col}" paint-order="stroke" stroke="${C.mat}" stroke-width="0.4" font-family="system-ui,sans-serif"${extra}>${esc(s)}</text>`;
  const cross = (t, col, op = 1) => { const r = Math.max(1.2, reach(t) * 0.75); return `<g opacity="${op}"><line x1="${f2(t.x - r)}" y1="${f2(t.y - r)}" x2="${f2(t.x + r)}" y2="${f2(t.y + r)}" stroke="${col}" stroke-width="0.5" stroke-linecap="round"/><line x1="${f2(t.x - r)}" y1="${f2(t.y + r)}" x2="${f2(t.x + r)}" y2="${f2(t.y - r)}" stroke="${col}" stroke-width="0.5" stroke-linecap="round"/></g>`; };
  const out = [];
  for (const [tk, g] of pt.gone) { const t = toks.get(tk); if (t) out.push(`<g data-po="gone" data-tk="${esc(tk)}">${cross(t, PO.gone, 0.8)}${text(t.x, t.y + reach(t) + 1.3, `☠ round ${g.round}`, PO.gone, 1)}</g>`); }
  for (const { l } of pt.turns) {
    // moves: from where the unit stood (a ring) to where it is now
    for (const m of l.moves) {
      const t = toks.get(m.unit);
      if (!t) continue;
      if (m.kind === 'arrive') { out.push(`<g data-po="arrive" data-tk="${esc(m.unit)}"><circle cx="${f2(t.x)}" cy="${f2(t.y)}" r="${f2(reach(t) + 0.7)}" fill="none" stroke="${PO.arrive}" stroke-width="0.4" stroke-dasharray="0.8 0.5"/>${text(t.x, t.y - reach(t) - 1.4, '⤓ arrives', PO.arrive, 1)}</g>`); continue; }
      if (m.fx == null || Math.hypot(t.x - m.fx, t.y - m.fy) < 0.3) continue;
      const col = m.kind === 'charge' ? PO.charge : PO.move;
      const lab = m.kind === 'charge' ? `charge ${m.chargeP != null && m.chargeP < 0.995 ? `${pct(m.chargeP)} to make it` : '(in reach)'}` : m.kind === 'disembark' ? 'gets out' : `${m.adv ? 'Advance ' : ''}${fmtIn(m.dist)}`;
      out.push(`<g data-po="${m.kind === 'charge' ? 'charge' : 'move'}" data-tk="${esc(m.unit)}"${m.chargeP != null ? ` data-cp="${m.chargeP}"` : ''}><circle cx="${f2(m.fx)}" cy="${f2(m.fy)}" r="0.7" fill="none" stroke="${col}" stroke-width="0.25" stroke-dasharray="0.4 0.3"/>${arrowSvg(m.fx, m.fy, t.x, t.y, col, m.kind !== 'charge', lab)}</g>`);
    }
    // attacks: an arrow from each attacker to its target; on the target, what it did
    for (const a of l.attacks ?? []) {
      const z = toks.get(a.unit);
      if (!z) continue;
      for (const by of a.by) {
        const t = toks.get(by.key);
        if (!t) continue;
        const len = Math.hypot(z.x - t.x, z.y - t.y) || 1, back = Math.min(len * 0.4, reach(z) * 0.6);
        const col = PO[by.how] ?? PO.shoot;
        out.push(`<g data-po="attack" data-how="${by.how}" data-tk="${esc(by.key)}" data-target="${esc(a.unit)}">${arrowSvg(t.x, t.y, z.x - (z.x - t.x) / len * back, z.y - (z.y - t.y) / len * back, col, false, by.how === 'shoot' ? '' : by.how === 'charge' ? 'fights' : 'fights')}</g>`);
      }
      const ml = modelsLost(a), dead = (l.lost ?? []).find(x => x.unit === a.unit);
      out.push(`<g data-po="result" data-target="${esc(a.unit)}" data-p="${a.p}" data-dead="${dead ? 1 : 0}">${dead ? cross(z, PO.dead) : ''}${text(z.x, z.y + reach(z) + 1.4, `${dead ? '☠ ' : ''}${pct(a.p)} destroyed${ml != null && !dead ? ` · ≈${ml} of ${a.left} model${a.left === 1 ? '' : 's'}` : ''}`, dead ? PO.dead : PO.shoot, 1.1)}</g>`);
    }
  }
  return `<g id="playout-layer" data-turns="${pt.turns.map(x => `${x.l.round}${x.X}`).join(',')}" pointer-events="none">${out.join('')}</g>`;
}
/** Above the map on the plan "Played out": what happened in the player turn on screen, in words, with the key to the map. */
function playoutTurnHtml() {
  const pt = playoutTurns();
  const p = plan();
  if (!p?.playout) return '';
  const esc = ctx.esc, b = boardState(), on = b.playMap !== false, pct = (v) => (v < 0.005 ? 'under 1%' : `${Math.round(v * 100)}%`);
  const nm = (X) => `<b style="color:var(--side-${X.toLowerCase()}-ink)">${esc(ctx.state.armies[X]?.faction ?? X)}</b>`;
  const HOW = { shoot: 'shoots', fight: 'fights', charge: 'charges' };
  if (!pt) return `<div class="card tiny muted" id="board-po-turn" data-turns="" style="margin-top:6px">Played out: pick a player turn from round ${p.log?.[0]?.round ?? ''} on to see on the map what happened in it.</div>`;
  const body = pt.turns.map(({ l, X }) => {
    if (l.done) return `<div><b>Round ${l.round}</b> · ${nm(X)} had moved already when the play-out started.</div>`;
    const moves = l.moves.filter(m => m.kind !== 'charge' && (m.kind === 'arrive' || (m.fx != null && m.dist > 0)));
    const charges = l.moves.filter(m => m.kind === 'charge');
    const line = (a) => { const ml = modelsLost(a), dead = (l.lost ?? []).find(x => x.unit === a.unit);
      return `<div data-po-line="${esc(a.unit)}">${a.by.map(by => `${esc(shortName(by.name))} <span class="muted">${HOW[by.how] ?? by.how}${by.how === 'charge' && by.cp != null && by.cp < 0.995 ? ` (if the charge comes off: ${pct(by.cp)})` : ''}</span>`).join(' + ')} → <b>${esc(shortName(a.name))}</b>: ${pct(a.p)} destroyed this turn${ml != null ? `, about ${ml} of ${a.left} model${a.left === 1 ? '' : 's'} lost` : ''}${dead ? ` <b style="color:var(--warn-ink)">· ☠ likely destroyed by now (${pct(dead.p)})</b>` : a.now - a.p > 0.005 ? ` · ${pct(a.now)} by now` : ''}</div>`; };
    return `<div data-po-turn="${l.round}${X}" style="margin-top:4px"><b>Round ${l.round}</b> · ${nm(X)}'s turn: ${moves.length} move${moves.length === 1 ? '' : 's'}, ${charges.length} charge${charges.length === 1 ? '' : 's'}, ${(l.attacks ?? []).length} unit${(l.attacks ?? []).length === 1 ? '' : 's'} attacked, ${(l.lost ?? []).length} destroyed
      ${charges.map(m => `<div data-po-charge="${esc(m.unit)}"><span style="color:${PO.charge}">⚡</span> ${esc(shortName(m.name))} charges ${esc(shortName(m.label))}: ${m.chargeP != null && m.chargeP < 0.995 ? `the charge roll comes off ${pct(m.chargeP)} of the time` : 'in reach without a roll'}${(l.attacks ?? []).some(a => a.by.some(by => by.key === m.unit)) ? '' : ' · it ends in reach of nothing it can fight'}</div>`).join('')}
      ${(l.attacks ?? []).map(line).join('') || '<div class="muted">No attacks: nothing in range and sight, nor in engagement range.</div>'}</div>`;
  }).join('');
  return `<div class="card tiny" id="board-po-turn" data-turns="${pt.turns.map(x => `${x.l.round}${x.X}`).join(',')}" style="margin-top:6px">
    <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap">${ctx.chip('board-playout-map', on, '🗺 On the map', 'id="board-po-map"')}<span class="muted">Blue dashed: a move, from the ring where it stood. Orange: a charge. Red: a shot; dark red: a fight. ✕ ☠: likely destroyed (grey: in an earlier turn). Chances and averages, not one roll of the dice.</span></div>
    ${body}</div>`;
}
/** Under the plan text: what is drawn on the map, in the plan's own order, and what could not be placed. */
function planActionsHtml(pd) {
  if (!pd?.actions.length) return `<div class="tiny muted" id="board-plan-none" style="margin-top:6px">This answer has no ACTIONS lines, so there is nothing to draw on the map. Copy a new prompt: it asks Claude for them.</div>`;
  const esc = ctx.esc, on = boardState().planOnMap !== false, HOW = { advance: 'Advances to', 'fall back': 'Falls Back to', arrive: 'arrives on', shoot: 'shoots', charge: 'charges', fight: 'fights' }, VERB0 = { move: 'moves to', attack: 'attacks', hold: 'holds', stratagem: 'gets' };
  const VERB = new Proxy({}, { get: (_, k) => VERB0[k] });
  const ok = pd.actions.filter(x => x.ok).length;
  return `<div class="row" style="gap:6px;margin-top:8px;align-items:center;flex-wrap:wrap" id="board-plan-map-row">${ctx.chip('board-plan-map', on, `🗺 On the map (${ok})`, 'id="board-plan-map"')}<span class="tiny muted">Blue dashed: a move, to where it ends. Red: an attack. Green ring: stays on its objective. Purple dashed ring: a stratagem on that unit. Numbers follow the list.</span></div>
    <div class="tiny muted" style="margin-top:4px" id="board-plan-tap">Tap a step to see only that one on the map.</div>
    <ol class="plan-actions" id="board-plan-actions">${pd.actions.map((x, i) => `<li data-ok="${x.ok ? 1 : 0}" data-kind="${x.kind}" class="${x.ok ? 'tap' : ''} ${boardState().planFocus === i ? 'on' : ''}" ${x.ok ? `role="button" data-action="board-plan-focus" data-i="${i}"` : ''} style="color:${x.ok ? 'inherit' : 'var(--text-muted)'}"><span style="color:${x.ok ? PLAN[x.kind] : 'inherit'};font-weight:600">${esc(shortName(x.unit))}</span> ${HOW[x.how] ?? VERB[x.kind]} <b>${esc(x.kind === 'stratagem' ? x.target : shortName(x.target))}</b>${x.ok ? (x.kind === 'move' ? (x.there ? ' <span class="muted">(already in range)</span>' : ` <span class="muted">(${fmtIn(x.dist)}${x.far ? `: more than its ${x.M}" Move, it needs an Advance` : ''})</span>`) : '') : ` <span class="muted">— not drawn: ${esc(x.why)}</span>`}</li>`).join('')}</ol>`;
}
/** The plan section of the Your turn card: copy the prompt and paste the answer (always), or ask through the server (where it is switched on). */
function adviceHtml() {
  if (!nextMemo.v?.my) return '';
  const esc = ctx.esc, b = boardState(), a = currentAdvice(), api = !!adviseInfo?.enabled;
  const stale = a && a.key !== nextMemo.key;
  const what = 'Both army lists and the units on this table are sent to Anthropic’s Claude through this app’s server, which writes the plan. This app’s server keeps none of it; Anthropic handles it under its API terms. It takes about half a minute.';
  const ask = (label, primary = true) => (api ? `<button class="btn ${primary ? 'primary' : 'ghost'}" data-action="board-advise" id="board-advise">${label}</button>` : '');
  const copy = (label, primary = !api) => `<button class="btn ${primary ? 'primary' : 'ghost'}" data-action="board-advise-copy" id="board-advise-copy">${label}</button>`;
  const share = typeof navigator !== 'undefined' && navigator.share ? `<button class="btn ghost" data-action="board-advise-share" id="board-advise-share" title="Send the prompt to the Claude app through the share sheet">⇪ Send to Claude</button>` : '';
  const pc = b.promptCopy;
  // copied (or shown): where to paste it, and the box for the answer
  const pasteBox = b.pasteOpen ? `<div class="card" id="board-advise-pastebox" style="margin-top:6px;padding:10px">
      ${pc ? `<div class="small" id="board-advise-copied">${pc.ok ? `✓ Prompt copied (${pc.chars.toLocaleString('en')} characters).` : 'Your browser did not allow copying. Select all of this and copy it:'} Paste it into a new chat with Claude: <a href="https://claude.ai/new" target="_blank" rel="noopener">claude.ai</a> or the Claude app.</div>` : ''}
      ${pc && !pc.ok ? `<textarea id="board-advise-prompt" class="paste" readonly rows="4" aria-label="The prompt for Claude">${esc(pc.text)}</textarea>` : ''}
      <label class="lab tiny muted" for="board-advise-paste" style="display:block;margin-top:8px">Then paste Claude’s answer here</label>
      <textarea id="board-advise-paste" class="paste" rows="5" placeholder="Paste the answer">${esc(b.pasteDraft ?? '')}</textarea>
      ${b.pasteError ? `<div class="small" id="board-advise-paste-error" style="color:var(--warn-ink);margin-top:4px">${esc(b.pasteError)}</div>` : ''}
      <div class="row" style="gap:6px;margin-top:6px;flex-wrap:wrap"><button class="btn primary" data-action="board-advise-paste" id="board-advise-show">Show the plan</button><button class="btn" data-action="board-advise-clip" id="board-advise-clip">Paste from clipboard and show</button><button class="btn ghost" data-action="board-advise-paste-cancel">Cancel</button></div></div>` : '';
  let body;
  if (b.adviseAsk && !adviseAgreed()) body = `<div class="warnbox" id="board-advise-consent"><div>${what}</div><div class="row" style="gap:6px;margin-top:6px"><button class="btn primary" data-action="board-advise-agree" id="board-advise-agree">Send and ask</button><button class="btn ghost" data-action="board-advise-cancel">Not now</button></div></div>`;
  else if (a?.state === 'asking') body = `<div class="small muted" id="board-advise-wait">⏳ Claude is reading the table… about half a minute.</div>`;
  else if (a?.state === 'done') body = `<div class="small" id="board-advise-here" style="margin-bottom:6px"><b>✓ ${a.pasted ? 'This is the plan you pasted.' : 'This is Claude’s plan.'}</b> ${planData()?.actions.some(x => x.ok) ? 'Its steps are drawn on the map above, numbered; the full text is here.' : 'Read it here.'}</div>
      <div class="plan-text" id="board-advise-text" data-stale="${stale ? 1 : 0}" data-pasted="${a.pasted ? 1 : 0}">${esc(planData()?.text ?? a.text)}</div>
      ${planActionsHtml(planData())}
      <div class="tiny ${stale ? '' : 'muted'}" id="board-advise-note" style="margin-top:4px${stale ? ';color:var(--warn-ink)' : ''}">${stale ? '⚠ The table has changed since this plan was written.' : `${a.pasted ? 'Pasted in' : 'Written'} for round ${a.round}, ${esc(a.turn)}’s turn.`}${a.truncated ? ' The answer was cut short.' : ''} A suggestion from an AI model reading the cards above: check it against the table.</div>
      <div class="row" style="gap:6px;margin-top:6px;flex-wrap:wrap">${copy(stale ? '📋 Copy a new prompt for this table' : '📋 Copy the prompt again', !api && stale)}${ask(stale ? 'Ask again for this table' : 'Ask again', stale)}<button class="btn ghost" data-action="board-advise-clear" id="board-advise-clear">Clear</button></div>${pasteBox}`;
  else if (a?.state === 'error') body = `<div class="small" id="board-advise-error" style="color:var(--warn-ink)">No plan: ${esc(a.error)}</div><div class="row" style="gap:6px;margin-top:6px">${ask('Try again')}${copy('📋 Copy the prompt instead', false)}</div>${pasteBox}`;
  else body = `<div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">${copy('📋 Copy prompt for Claude')}${share}${ask('✨ Ask Claude directly', false)}</div>
      <div class="tiny muted" style="margin-top:4px" id="board-advise-help">Copies a prompt with the cards above and both armies’ stratagem and ability text. Paste it into Claude (claude.ai or the Claude app, with your own plan), then paste its answer back here to keep the plan with the table.${api ? ' Ask Claude directly sends it through this app’s server instead; you are asked first.' : ''}</div>${pasteBox}`;
  return `<div class="lab tiny muted" style="margin-top:10px">Plan from Claude</div><div id="board-advise-box" data-state="${a?.state ?? 'idle'}" data-api="${api ? 1 : 0}">${body}</div>`;
}

/** "My turn": one suggestion per unit of mine (take / hold an objective, a card, its target), the targets worth destroying, my cards. */
function myTurnHtml(d) {
  const m = d.my;
  if (!m) return '';
  const esc = ctx.esc, b = boardState(), st = ctx.state;
  const pct = (p) => `${Math.round(p * 100)}%`;
  const ink = (X) => `var(--side-${X.toLowerCase()}-ink)`;
  const myNow = d.g.turn === d.me || !d.g.started;
  const open = b.myOpen !== false;
  const head = `<div class="row" style="gap:6px;align-items:center"><div class="title grow" id="board-my-title">🧭 ${myNow ? 'Your turn' : 'Your next turn'} · <span style="color:${ink(d.me)}">${esc(st.armies[d.me].faction)}</span></div>
      <button class="icon-btn" data-action="board-my-toggle" aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} your turn">${open ? '▴' : '▾'}</button></div>`;
  if (!open) return `<div class="card" id="board-my" data-open="0">${head}</div>`;
  const pick = (tk, html) => html;
  const JOB = { take: ['bad', '→ Take'], reinforce: ['bad', '＋ Reinforce'], screen: ['warn', '⛨ Screen'], arrive: ['bad', '⤓ Arrive on'], hold: ['ok', '■ Hold'], card: ['warn', '★'], none: ['', ''] };
  // moves weighed with the forecast (for the table this card was worked out for)
  const mv = moveMemo.key === nextMemo.key ? moveMemo : { state: 'idle' };
  const keptOf = new Map((mv.kept?.moves ?? []).map(x => [x.unit, x])), aloneOf = new Map((mv.best ?? []).map(x => [x.unit, x]));
  const sgn = (n, d = 0) => `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(d)}`;
  const movesLine = mv.state === 'pending' ? `<div class="small muted" id="board-my-moves" data-state="pending">⏳ Weighing ${mv.n} move${mv.n === 1 ? '' : 's'} with the forecast…</div>`
    : mv.state !== 'done' ? ''
      : mv.kept.moves.length ? `<div class="small" id="board-my-moves" data-state="done" data-kept="${mv.kept.moves.length}" data-win="${mv.kept.win.toFixed(3)}" data-base="${mv.base.win.toFixed(3)}">📈 Forecast: with ${mv.kept.moves.length === 1 ? 'this move' : `these ${mv.kept.moves.length} moves`} you win <b>${pct(mv.kept.win)}</b> of games instead of ${pct(mv.base.win)} (<b>${sgn(mv.kept.vp - mv.base.vp)} VP</b> of margin). The table as it stands counts for this battle round and the next${mv.reply ? ', with the other player’s likely reply to each move played in' : ''}; later rounds are forecast as on Forecast.</div>`
        : `<div class="small muted" id="board-my-moves" data-state="done" data-kept="0">📈 Forecast: none of the ${mv.n} move${mv.n === 1 ? '' : 's'} tried beats standing still by ${MOVE_MIN_VP} VP or more${mv.reply ? ', once the other player has replied' : ''} (you win ${pct(mv.base?.win ?? 0)} as it stands).</div>`;
  // units the forecast moves come first
  const ordered = [...m.units].sort((x, y) => (keptOf.get(y.key)?.addVp ?? -1) - (keptOf.get(x.key)?.addVp ?? -1));
  const all = !!b.myAll, busy = ordered.filter(u => u.job.kind !== 'none' || u.attack || u.risk >= 0.25 || keptOf.has(u.key)), shown = all ? ordered : busy.slice(0, 8);
  const unitsHtml = shown.map(u => {
    const [cls, verb] = JOB[u.job.kind];
    const k = keptOf.get(u.key), alone = aloneOf.get(u.key);
    // the forecast's move for this unit; else the measured job (a "take" the forecast does not back is said so)
    const jv = u.job.kind === 'take' && u.job.via === 'fallback' ? '↩ Fall Back to take' : u.job.kind === 'arrive' && !u.job.obj ? '⤓ In reserves' : verb;
    const job = k ? `<span class="verd go" data-move="${esc(k.obj ?? k.kind)}" data-kind="${k.kind}" data-dvp="${k.addVp.toFixed(2)}">${k.kind === 'back' ? `↩ Pull back ${fmtIn(k.dist)}` : k.kind === 'safe' ? `↔ Shift ${fmtIn(k.dist)}: ${esc(k.label)}` : k.kind === 'card' ? `★ Move ${fmtIn(k.dist)} for ${esc(k.label)}` : `→ Move ${fmtIn(k.dist)} ${k.hosted ? 'into' : 'to'} ${esc(k.label)}`} · ${sgn(k.addVp)} VP</span>`
      : u.job.kind === 'none' ? '' : mv.state === 'done' && u.job.kind === 'take' && u.job.via !== 'fallback' ? `<span class="verd them">${verb} ${esc(u.job.label)}?</span>`
        : `<span class="verd ${cls === 'bad' ? 'go' : cls}">${jv} ${esc(u.job.label ?? '')}</span>`;
    const thereNote = k && k.riskThere != null && (k.riskThere >= 0.05 || k.riskHere >= 0.05) ? ` <span data-risk-there="${k.riskThere.toFixed(3)}" style="color:${k.riskThere >= 0.25 ? 'var(--warn-ink)' : 'inherit'}">· ${pct(k.riskThere)} destroyed in their turn after the move${Math.abs(k.riskThere - k.riskHere) >= 0.05 ? ` (${pct(k.riskHere)} where it stands)` : ''}</span>` : '';
    const fNote = k ? (k.kind === 'obj' ? ` <span class="muted">· ${k.hosted ? 'a base in the terrain area the objective is in counts as in range' : 'ends within 3" of the objective'}</span>` : '') + thereNote : alone ? ` <span class="muted">· ${alone.kind === 'obj' ? `moving onto ${esc(alone.label)}` : 'that move'} alone ${sgn(alone.dVp)} VP, little on top of the other moves</span>`
      : mv.state === 'done' && u.job.kind === 'take' && u.job.via !== 'fallback' ? ' <span class="muted">· the forecast sees no gain in it</span>' : '';
    const from = u.reserve ? 'once it has arrived' : u.job.kind === 'hold' ? 'from the objective' : ['take', 'reinforce', 'screen', 'card'].includes(u.job.kind) ? 'from where that move ends' : '';
    const noAtk = u.job.wait ? '' : u.job.via === 'fallback' ? 'a unit that Falls Back does not shoot or charge' : u.job.action || u.job.act ? `it starts the ${esc(u.job.act ?? u.job.card ?? 'card')} action: no shooting or charge` : `nothing in reach to attack${from ? ` ${from}` : ''}`;
    const atk = u.attack ? `${esc(u.attack.how.replace(/^./, ch => ch.toUpperCase()))} <b style="color:${ink(d.opp)}">${esc(shortName(u.attack.name))}</b> <span class="muted">(${u.attack.p < 0.05 ? 'it will not destroy it; nothing better in reach' : `${pct(u.attack.p)} destroyed${u.attack.with > 1 ? ` with ${u.attack.with - 1} other${u.attack.with > 2 ? 's' : ''}` : ''}`}${from ? `, ${from}` : ''}${u.attack.share ? `; ${pct(u.attack.share)} of its shooting reaches` : ''}${u.attack.cover ? '; it has cover' : ''}${u.attack.boost === 'still' ? '; standing still: Heavy' : u.attack.boost === 'half' ? '; within half range' : ''})</span>${u.attack.back >= 0.05 ? ` <span data-back="${u.attack.back.toFixed(3)}" style="color:var(--warn-ink)">· ${pct(u.attack.back)} it is destroyed when they fight back</span>` : ''}` : `<span class="muted">${noAtk}</span>`;
    const extra = [u.embarked ? `inside ${esc(shortName(u.embarked))}: it gets out within 3" first` : '', u.job.freed ? `free to leave ${esc(u.job.freed)}: it is held without it` : '', u.job.short ? `<span style="color:var(--warn-ink)">not enough OC in reach to keep it against ${u.job.short}</span>` : '',
      u.shock ? `<span data-shock="${u.shock.toFixed(3)}" style="color:var(--warn-ink)">at half-strength: battle-shock roll in your Command phase (fails ${pct(u.shock)}: no OC)</span>` : '',
      u.hide ? `<span data-hide="1">Hidden if it holds its fire: ${pct(u.hide.quiet)} destroyed instead of ${pct(u.hide.loud)}</span>` : ''].filter(Boolean).map(x => ` <span class="muted">· ${x}</span>`).join('');
    return `<div class="next-unit tap${boardState().hint?.kind === 'my-unit' && boardState().hint.tk === u.key ? ' on' : ''}" role="button" tabindex="0" data-action="board-hint" data-kind="my-unit" data-tk="${esc(u.key)}" data-unit="${esc(u.key)}" data-job="${u.job.kind}" data-target="${esc(u.attack?.key ?? '')}">
      <div class="row" style="gap:6px;align-items:baseline">${pick(u.key, `<b style="color:${ink(d.me)}">${esc(shortName(u.name))}</b>`)}<span class="grow"></span>${job}</div>
      <div class="tiny">${atk}${u.job.note && !k ? ` <span class="muted">· ${esc(u.job.note)}</span>` : ''}${extra}${fNote}${u.risk >= 0.25 && !(k && k.riskThere != null) ? ` <span style="color:var(--warn-ink)">· ${pct(u.risk)} destroyed in their turn where it stands</span>` : ''}</div></div>`;
  }).join('');
  const killsHtml = m.kills.slice(0, 4).map(k => `<div class="next-obj tap${boardState().hint?.kind === 'my-kill' && boardState().hint.tk === k.key ? ' on' : ''}" role="button" tabindex="0" data-action="board-hint" data-kind="my-kill" data-tk="${esc(k.key)}" data-kill="${esc(k.key)}" data-p="${k.p.toFixed(3)}"><div class="row" style="gap:6px;align-items:center">${pick(k.key, `<b style="color:${ink(d.opp)}">${esc(shortName(k.name))}</b>`)}<span class="tiny muted">${k.points} pts</span><span class="grow"></span><span class="riskbar" aria-hidden="true"><i style="width:${Math.round(Math.min(1, k.p) * 100)}%"></i></span><b class="next-pct">${pct(k.p)}</b></div>
      <div class="tiny muted">${k.by.map(x => `${esc(shortName(x.name))}${x.reserve ? ' ⤓' : ''} ${[x.shoot ? `🎯${x.shoot.now ? '' : '→'}` : '', x.engaged ? '⚔' : x.charge ? `⚔${pct(x.charge)}` : ''].filter(Boolean).join(' ')}`).join(' · ')}</div>${(() => { const sx = stratMemo.key === nextMemo.key && stratMemo.state === 'done' ? stratMemo.best[k.key] : null; if (!sx) return ''; const cpNow = d.g.cp?.[d.me] ?? 0; const full = (tk) => { const [s2, k2] = tk.split(':'); return st.armies[s2]?.units.find(u => u.key === k2)?.name ?? tk; };
        return `<div class="tiny" data-strat="${esc(sx.name)}" data-p0="${sx.p0.toFixed(3)}" data-p1="${sx.p1.toFixed(3)}" style="color:#2e7d4f">✚ <b>${esc(sx.name)}</b> (${sx.cp} CP${d.g.started && cpNow < sx.cp ? `, you have ${cpNow}` : ''}) on ${esc(shortName(full(sx.atk)))} when it ${sx.phase === 'fight' ? 'fights' : 'shoots'}: ${sx.p1 - sx.p0 >= 0.05 ? `${pct(sx.p1)} destroyed on its own instead of ${pct(sx.p0)}` : `${sx.w1.toFixed(1)} wounds on average instead of ${sx.w0.toFixed(1)} (of ${Math.round(sx.W)})`}</div>`; })()}<div style="display:none"></div>
      ${k.why.length ? `<div class="tiny" data-why="${k.why.length}">Worth more than its points: ${esc(k.why.join('; '))}</div>` : ''}
      ${!k.isHalf && k.shockFail > 0 && k.half - k.p >= 0.15 ? `<div class="tiny muted" data-half="${k.half.toFixed(3)}">${pct(k.half)} it is left at half-strength or less: a battle-shock roll on ${k.ld}+ in their Command phase (fails ${pct(k.shockFail)}: no OC)</div>` : ''}</div>`).join('');
  const warnHtml = m.warnings.length ? `<div class="lab tiny muted" style="margin-top:10px">They can answer with${d.g.started ? ` · they have ${d.g.cp?.[d.opp] ?? 0} CP` : ''}</div><div id="board-my-warnings">${m.warnings.map(w => `<div class="tiny" data-warn="${w.kind}">• ${esc(w.text)}</div>`).join('')}</div>` : '';
  const cardsHtml = !d.myHand.length ? `<div class="small muted" id="board-my-nocards">No cards in your hand on the tracker (Play).</div>` : cardRows(m.cards, 'At the end of their turn, as the table stands:', true);
  // (1.174.0: the plan to follow is the coach's; this card keeps what the coach does not count)
  const coachNote = '<p class="tiny muted" id="board-my-coachnote" style="margin:4px 0 6px">The plan to follow is the Coach’s (<b>🧭 Plan</b>, above): it is planned again as the turn goes, and in test games it beat this card’s advice. This card keeps what the coach does not count: your cards, reserves, stratagems and the forecast.</p>';
  return `<div class="card" id="board-my" data-state="ready" data-vp="${m.vp}" data-moves="${mv.state}">${head}${coachNote}
    ${movesLine}
    ${playOutHtml(d)}
    <div class="lab tiny muted" style="margin-top:8px">Each unit <span id="board-my-tap">· tap a row to see it on the map</span></div><div id="board-my-units">${unitsHtml || '<div class="small muted">Nothing in reach of an objective or a target this turn.</div>'}</div>
    ${m.units.length > shown.length || all ? `<button class="chip" data-action="board-my-all" id="board-my-all" style="margin-top:4px">${all ? 'Fewer' : `All ${m.units.length} units`}</button>` : ''}
    ${m.kills.length ? `<div class="lab tiny muted" style="margin-top:10px">Targets, best first${d.theirTurnsLeft === 0 ? ' · the last turn of the battle: only what scores counts' : ''}</div><div id="board-my-kills">${killsHtml}</div>` : ''}
    ${warnHtml}
    <div class="lab tiny muted" style="margin-top:10px">Your cards${d.myHand.length && m.vp ? ` · <b style="color:#2e9e5b">${m.vp} VP by moving alone</b>` : ''}</div><div id="board-my-cards">${cardsHtml}</div>
    ${adviceHtml()}
    <div class="tiny muted" style="margin-top:8px" id="board-my-how">A suggestion per unit, not a plan checked move by move. Moves (→ with VP): each move onto an objective in reach, and a pull back for a unit at risk, is played out to the end of the game by the mission forecast (1,500 games each; the positions on the table count for the battle round in progress and the one after it, the rounds after that are forecast as on Forecast) and kept if it beats standing still by ${MOVE_MIN_VP} VP of margin or more, alone and on top of the other moves. Also weighed: the least exposed place for a unit at risk (↔, staying on its objective) and the place a card of yours is scored from (★). Each unit gets one action: where it goes first (keep an objective with the OC it needs, take one, ＋ add OC where they can take one from you next turn, ⛨ shut their reserves out, ⤓ arrive), then its target from where that leaves it. A unit on an objective shoots from it and only charges what stands next to it; a unit locked in combat can only Fall Back to move, and then does not shoot or charge; a unit doing an action does neither. Targets: worth in victory points - what the unit holds, what it can take from you or score for them next turn (their cards), your own cards, and its points for the turns of theirs still to come (none in the last turn). Shooting counts the weapons that reach, cover, and a line of sight after the move (straight moves: check it on the table). A vehicle, monster, bike or cavalry unit goes round dense terrain; climbing is not counted. <span id="board-my-fly">${ctx.esc(FLY_NOTE)}.</span> Stratagems are not in the odds: where one of yours adds to an attack it is named under the target.</div>
  </div>`;
}
let nextTimer = null;
// ---------------------------------------------------------------------------
// The coach (coach.mjs, 1.174.0): the plan of my turn on one card that stays beside the map, a phase at a time -
// Move, Shoot, Charge, Fight - with what to watch out for on top and the table as the plan leaves it at the end.
// The plan is worked out in a worker (app.js coachRun) for the table as it stands: every unit moved on the map, every
// step ticked off and every loss recorded plans the rest of the turn again. What is ticked is kept with the live
// table (lv.coachDone = { stamp: 'round:turn', stayed, shot, charged, fought }); a new player turn starts it afresh.
// coachMemo: { key (of the table, the phase and the ticks it was worked out for), state: 'idle' | 'pending' | 'done' |
// 'error', plan (coach.plainPlan, kept while the next one is worked out), inp (coachInput it was made for) }.
let coachMemo = { key: null, state: 'idle', plan: null, inp: null };
let coachTimer = null;
const COACH_STEPS = [['movement', 'Move'], ['shooting', 'Shoot'], ['charge', 'Charge'], ['fight', 'Fight']];
/** The arena's result for the coach's advice (tools/arena, 2026-12-04): shown with the plan, as tested - not a promise. */
const COACH_TESTED = 'Played out with dice in a simplified game (Space Wolves v Custodes, 45 layouts, 9 missions; every game twice, the armies swapped, so 50% is no better than the other player): following this plan beat the older turn-card advice in 95% of 80 games, and a player who charges everything in 62% of 600 (66% of 400 with four other pairs of armies).';
/** The plan's "lost in their turn" against what the dice then took (scratch calib: 120 arena games against the charge-everything player, a share of the unit as it stood when the plan was made). */
const RISK_TESTED = 'Checked against dice in 120 test games: their best reply alone called units safe that then lost 16% of their wounds in the next enemy turn (one in eleven destroyed); mixed, the units called safe lose 3%, and over all units the plan says 21% lost where the dice take 25%. A unit of yours that has charged loses more than its figure says against a player who charges everything (about 33% said, 42% lost: it is already worn by the fight, and what is near goes for it); against a player who plays the objectives the figure is about right (34% said, 37% lost in 80 games).';
/** The set-up, measured the same way (arena.autoDeploy 'forward' against 'back'; tools/arena/run.mjs --p 'v2:{"deploy":"back"}'). */
const DEPLOY_TESTED = 'set up at the back of its zone, the same plan won 46% of 600 games against itself set up forward (4 VP a game fewer), and 55% instead of 62% against a player who charges everything';

/** What is ticked off this player turn. */
function coachDone(lv = livePlan(), g = gameNow()) {
  if (!lv) return { stamp: '', stayed: {}, shot: {}, charged: {}, fought: {} };
  const stamp = `${g.round}:${g.turn}`;
  if (lv.coachDone?.stamp !== stamp) lv.coachDone = { stamp, stayed: {}, shot: {}, charged: {}, fought: {} };
  return lv.coachDone;
}
/**
 * Where my units stood when this player turn began: "the turn starts here" on the card (dn.from), else the table kept
 * when the turn before was done (lv.snaps), else - the first turn of the game - the table when its positions were
 * confirmed (lv.t0), else the Deploy step. -> { tokens: { [tk]: { x, y } }, turn (a turn was played before this one) }
 */
function coachBefore(lv, dn) {
  if (dn.from) return { tokens: dn.from, turn: false };
  if (lv.snaps?.length) return { tokens: lv.snaps[lv.snaps.length - 1].tokens, turn: true };
  return { tokens: lv.t0 ?? lv.steps[Math.max(0, lv.steps.length - 2)]?.tokens ?? {}, turn: false };
}
/** The table as the coach is asked about it: -> { c (coach.coachPlan's input), myTurn, phase, key } | null */
function coachInput() {
  const d = nextMemo.v, base = nextMemo.base, lv = livePlan();
  if (!d || !base?.pair || !lv || !base.mine.length || !base.theirs.length) return null;
  const g = gameNow(), me = d.me, opp = d.opp;
  const myTurn = !g.over && g.turn === me;
  const ms = missionsFor(dispOf('A'), dispOf('B'));
  const dn = coachDone(lv, g), moved = {};
  if (myTurn) {
    // a unit that is not where it stood when my turn began has moved (one that was not on the table then has arrived:
    // it does not move again); one ticked as staying has too (0")
    const before = coachBefore(lv, dn);
    for (const t of placed()) {
      if (t.side !== me) continue;
      const was = before.tokens[t.tk];
      if (!was || was.in) { if (before.turn) moved[t.tk] = 0; continue; }
      const dd = Math.hypot(t.x - was.x, t.y - was.y);
      if (dd > 0.05) moved[t.tk] = Math.round(dd * 100) / 100;
    }
    for (const tk of Object.keys(dn.stayed)) moved[tk] ??= 0;
  }
  const phase = myTurn && g.phase && g.phase !== 'command' ? g.phase : 'movement';
  const assault = new Map(placed().map(t => [t.tk, t.u.assaultRanges ?? []]));
  const done = myTurn ? { moved, shot: { ...dn.shot }, charged: { ...dn.charged }, fought: { ...dn.fought } } : {};
  const c = { me, mine: base.mine.map(u => ({ ...u, assaultRanges: assault.get(u.key) ?? [] })), theirs: base.theirs, pair: base.pair, geo: base.geo, objs: base.objs,
    round: Math.min(5, d.myRound), hand: d.myHand, theirHand: d.hand, mission: ms[me] ?? null, theirMission: ms[opp] ?? null,
    theirTurnsLeft: d.theirTurnsLeft, theirRound: d.theirRound, rounds: 5, secured: base.secured, reserves: { theirs: base.reserves?.theirs ?? [] }, phase, done,
    cp: g.started ? { me: g.cp?.[me] ?? 0, them: g.cp?.[opp] ?? 0 } : {} };
  return { c, myTurn, phase, me, opp, key: JSON.stringify([nextMemo.key, !!nextMemo.more, phase, myTurn, done, ms[me], ms[opp], c.cp]) };
}
function coachKick() {
  if (coachTimer || typeof setTimeout !== 'function') return;
  coachTimer = setTimeout(() => { coachTimer = null; coachCompute(); }, 0);
}
function coachCompute() {
  const inp = coachInput();
  if (!inp || coachMemo.key === inp.key) return;
  const key = inp.key, t0 = performance.now?.() ?? 0;
  coachMemo = { ...coachMemo, key, state: 'pending' };
  const run = ctx.coachPlan ? ctx.coachPlan(inp.c) : import('./coach.mjs').then(m => (m ? m.plainPlan(m.coachPlan(inp.c)) : { error: 'a newer version of the app replaced this one: reload' })).catch(err => ({ error: String(err?.message ?? err) }));
  Promise.resolve(run).then((plan) => {
    if (coachMemo.key !== key) return;
    if (!plan || plan.error) {
      coachMemo = { key, state: 'error', plan: null, inp, error: plan?.error ?? 'no plan came back' };
      console.log(`[board] coach: no plan (${coachMemo.error})`);
    } else {
      coachMemo = { key, state: 'done', plan, inp };
      const n = (k) => plan.moves.filter(m => m.kind === k).length;
      console.log(`[board] coach (${inp.me}, ${inp.myTurn ? `my turn, ${inp.phase}` : 'my next turn'}, round ${inp.c.round}): ${plan.moves.length} units - ${n('take')} onto an objective, ${n('advance')} moving up, ${n('charge')} charging, ${n('fight')} fighting, ${n('hold')} holding, ${plan.moves.filter(m => m.shoot).length} shooting; ${plan.objectives.filter(o => o.owner === 'me').length} objectives mine after it, primary ${plan.score.now.toFixed(1)} VP now + ${plan.score.next.toFixed(1)} next; worth ${plan.value.toFixed(1)} — ${((performance.now?.() ?? 0) - t0).toFixed(0)} ms`);
    }
    coachRedraw();
  });
  coachRedraw();
}
/** The map into view when it is not on screen (a phone, a portrait tablet: the cards are under it). */
function mapIntoView() {
  if (typeof document === 'undefined') return;
  const host = document.getElementById('board-host'), r = host?.getBoundingClientRect();
  if (r && (r.bottom < 120 || r.top > (window.innerHeight || 0) - 120)) host.scrollIntoView({ block: 'center', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
/** The coach's card again, and what it has drawn on the map (not the map itself: a unit may be on its way under a finger). */
function coachRedraw() {
  if (typeof document === 'undefined') return;
  const host = document.getElementById('board-coach-host');
  if (host) host.innerHTML = coachHtml();
  if (boardState().hint?.kind?.startsWith('coach')) {
    const layer = document.getElementById('hint-layer'), svg = hintSvg();
    if (layer && svg) layer.outerHTML = svg; else if (layer) layer.remove();
    const bar = document.getElementById('board-hint-bar'), html = hintBarHtml();
    if (bar && html) bar.outerHTML = html; else if (bar) bar.remove();
  }
}
const coachName = (tk) => { const [s, k] = String(tk).split(':'); return ctx.state.armies[s]?.units.find(u => u.key === k)?.name ?? tk; };
/** What a unit does in the Movement phase, in words (plain text). */
function coachMoveText(m) {
  const tgt = m.target ? coachName(m.target) : '';
  if (m.kind === 'charge') return (m.moveDist ?? 0) > 0.05 ? `move ${fmtIn(m.moveDist)} towards ${tgt}, then charge it` : `stay${m.held ? ' on its objective' : ''}, then charge ${tgt}`;
  if (m.kind === 'fight') return `stay in the fight with ${coachName(m.target ?? '') || m.label}`;
  if (m.kind === 'take') return `${m.fallback ? 'Fall Back' : 'move'} ${fmtIn(m.dist)} onto ${m.label}`;
  if (m.kind === 'shoot') return `move ${fmtIn(m.dist)} into range of ${m.label}`;
  if (m.kind === 'advance') return m.safe ? `move ${fmtIn(m.dist)} ${m.label}` : m.adv && m.obj ? `Advance ${fmtIn(m.dist)} onto ${m.label}` : `${m.adv ? 'Advance' : 'move'} ${fmtIn(m.dist)} towards ${m.label}`;
  if (m.kind === 'hold') return `hold ${m.label}`;
  return 'stay where it is';
}
/** A row of the coach's card on the map: b.hint = { kind: 'coach' | 'coach-all' | 'coach-threat' | 'coach-target', tk }. */
function coachHint(h) {
  const plan = coachMemo.plan, inp = coachMemo.inp;
  if (!plan || !inp) return null;
  const pct = (p) => `${Math.round(p * 100)}%`;
  const moveOf = (m) => {
    if (m.fixed) return null;
    const dist = m.kind === 'charge' ? (m.moveDist ?? 0) : m.dist;
    return dist > 0.05 ? { tk: m.unit, x: m.mx ?? m.x, y: m.my ?? m.y, dist, label: m.label, hosted: false, back: true, vp: null, via: null } : null;
  };
  const hitsOf = (m, what = 'all') => {
    const out = [];
    if (m.shoot && what !== 'melee') out.push({ from: m.unit, to: m.shoot, pct: '🎯', how: 'shoot' });
    if (m.kind === 'charge' && what !== 'shoot') out.push({ from: m.unit, to: m.target, pct: `⚔ ${m.need}+`, how: 'charge' });
    else if (m.kind === 'fight' && m.fight && what !== 'shoot') out.push({ from: m.unit, to: m.fight.target, pct: '⚔', how: 'fight' });
    return out;
  };
  if (h.kind === 'coach') {
    const m = plan.moves.find(x => x.unit === h.tk);
    if (!m) return null;
    const mv = moveOf(m), bits = [m.fixed && m.kind !== 'charge' && m.kind !== 'fight' ? '' : coachMoveText(m), m.shoot ? `shoot ${coachName(m.shoot)}` : ''].filter(Boolean);
    return { units: [h.tk], move: mv, moves: mv ? [mv] : [], hits: hitsOf(m), text: `${coachName(h.tk)}: ${bits.join('; ') || 'nothing more this turn'}` };
  }
  if (h.kind === 'coach-all') {
    const step = inp.phase, moves = step === 'movement' ? plan.moves.map(moveOf).filter(Boolean) : [];
    const hits = plan.moves.flatMap(m => hitsOf(m, step === 'shooting' ? 'shoot' : step === 'movement' ? 'all' : 'melee'));
    return { units: [], move: moves[0] ?? null, moves, hits, text: `the coach's whole plan: ${moves.length} move${moves.length === 1 ? '' : 's'}, ${hits.filter(x => x.how === 'shoot').length} shooting, ${hits.filter(x => x.how !== 'shoot').length} in combat` };
  }
  if (h.kind === 'coach-threat') {
    const t = plan.threats.find(x => x.unit === h.tk);
    if (!t) return null;
    return { units: [h.tk], move: null, moves: [], hits: t.by.map(x => ({ from: x.key, to: h.tk, pct: '', how: '', theirs: true })),
      text: `${coachName(h.tk)}: about ${pct(t.loss)} of it lost in their turn as the plan leaves it (${pct(t.p)} destroyed), to ${t.by.map(x => coachName(x.key)).join(', ')}` };
  }
  if (h.kind === 'coach-target') {
    const on = plan.on?.[h.tk];
    if (!on) return null;
    const hits = plan.moves.flatMap(m => hitsOf(m).filter(x => x.to === h.tk));
    return { units: [h.tk], move: null, moves: plan.moves.filter(m => hits.some(x => x.from === m.unit)).map(moveOf).filter(Boolean), hits,
      text: `${coachName(h.tk)}: ${pct(on.pk)} destroyed this turn by everything the plan puts on it (${on.by.map(coachName).join(', ')})` };
  }
  return null;
}
/** Models left (and the wounds of a damaged model) of a unit, as two small steppers: the same record as "Models left" (app.js 'loss'). */
function coachLossMini(tk) {
  const [side, key] = String(tk).split(':'), ui = unitInfo(side, key), cu = ctx.state.armies[side]?.units.find(u => u.key === key);
  if (!ui || !cu) return '';
  const esc = ctx.esc, at = `data-side="${side}" data-unit="${esc(key)}"`;
  const g1 = (ctx.groupsLeft?.(side, cu) ?? []).find(x => x.left > 0 && x.W > 1);
  const step = (lab, val, minus, plus) => `<span class="mini-step" data-lab="${lab}">${minus}<b>${val}<small>${lab}</small></b>${plus}</span>`;
  return `<span class="coach-loss" data-loss-tk="${esc(tk)}">${ui.total > 1
    ? step('models', `${ui.left}/${ui.total}`, `<button data-action="loss-unit" ${at} data-delta="-1" aria-label="One model fewer in ${esc(cu.name)}">−</button>`, `<button data-action="loss-unit" ${at} data-delta="1" aria-label="One model back in ${esc(cu.name)}">+</button>`)
    : `<button class="mini-kill" data-action="loss-unit" ${at} data-delta="-1" aria-label="${esc(cu.name)} is destroyed">☠ destroyed</button>`}${g1
    ? step('wounds', `${g1.wl}/${g1.W}`, `<button data-action="loss" ${at} data-group="${esc(g1.key)}" data-field="woundsLeftFirst" data-delta="-1" aria-label="One wound fewer on ${esc(g1.name)}">−</button>`, `<button data-action="loss" ${at} data-group="${esc(g1.key)}" data-field="woundsLeftFirst" data-delta="1" aria-label="One wound back on ${esc(g1.name)}">+</button>`)
    : ''}</span>`;
}
const COACH_TABS = [['mine', '🧭 Plan', 'The coach\'s plan for your turn, a phase at a time'], ['odds', '🔮 Odds', 'Their next turn and yours: what each side can destroy'], ['here', '📈 From here', 'The forecast from the tracker as it stands']];
const COACH_TAB_KEY = 'w40k_calc_coach_tab';
/** The Coach card's open tab (kept on this device, like the move trails). */
function coachTabNow() {
  const b = boardState();
  if (b.coachTab == null) { try { b.coachTab = localStorage.getItem(COACH_TAB_KEY) || 'mine'; } catch { b.coachTab = 'mine'; } }
  return COACH_TABS.some(t => t[0] === b.coachTab) ? b.coachTab : 'mine';
}
function coachHtml() {
  const lv = livePlan();
  if (!lv) return '';
  const esc = ctx.esc, b = boardState(), st = ctx.state, g = gameNow();
  const nd = nextTurnData(false);
  if (nd?.pending) nextKick();
  const d = nextMemo.v, me = d?.me ?? (st.armies[ctx.me?.()] ? ctx.me() : 'A'), opp = otherSide(me);
  const myTurn = !g.over && g.turn === me;
  const open = b.coachOpen !== false;
  const ink = (X) => `var(--side-${X.toLowerCase()}-ink)`;
  const pct = (p) => `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`;
  const when = g.over ? 'the game is over' : myTurn ? `your turn · round ${g.round}` : `your next turn · round ${Math.min(5, d?.myRound ?? g.round)}`;
  const allOn = b.hint?.kind === 'coach-all';
  // (1.194.0) one card on Play: the coach's plan, both turns' odds (their next turn and yours) and the forecast from here
  const tab = coachTabNow();
  const tabs = `<div class="seg compact coach-tabs" id="board-coach-tabs" role="tablist" aria-label="Coach">${COACH_TABS.map(([k, lab, tip]) => `<button role="tab" data-action="board-coach-tab" data-value="${k}" id="board-coach-tab-${k}" class="${tab === k ? 'on' : ''}" aria-selected="${tab === k}" title="${esc(tip)}">${esc(lab)}</button>`).join('')}</div>`;
  const head = (extra = '') => `<div class="row coach-head"><div class="title grow" id="board-coach-title">🧭 Coach <span class="coach-when" style="color:${ink(me)}">${esc(when)}</span></div>${tab === 'mine' ? extra : ''}
      <button class="icon-btn" data-action="board-coach-toggle" aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} the coach">${open ? '▴' : '▾'}</button></div>${open ? tabs : ''}`;
  if (!open) return `<div class="card coach" id="board-coach" data-open="0">${head()}</div>`;
  if (tab === 'odds') return `<div class="card coach" id="board-coach" data-tab="odds" data-state="other">${head()}<div id="board-next-host" class="coach-pane">${nextTurnHtml()}</div></div>`;
  if (tab === 'here') return `<div class="card coach" id="board-coach" data-tab="here" data-state="other">${head()}<div id="mission-forecast" class="coach-pane">${ctx.fromHere?.() ?? ''}</div>
    <p class="tiny muted" style="margin:6px 0 0">The forecast from the tracker as it stands: the round, the scores and the models left.</p></div>`;
  if (g.over) return `<div class="card coach" id="board-coach" data-state="over">${head()}<p class="hint" style="margin:6px 0 0">The game is over: nothing left to plan.</p></div>`;
  if (!d || !d.mineOn || !d.theirsOn) return `<div class="card coach" id="board-coach" data-state="empty">${head()}<p class="hint" style="margin:6px 0 0">Place both armies on the live table: the coach then plans your turn, a phase at a time.</p></div>`;
  const inp = coachInput();
  if (!d.res || !inp) return `<div class="card coach" id="board-coach" data-state="wait">${head()}<p class="muted small" style="margin:6px 0 0">Working out the unit-vs-unit odds of these two lists…</p></div>`;
  // (not while the turn cards are still being worked out for a table that just changed: they start the coach when they are done)
  if (coachMemo.key !== inp.key && !nd?.pending) coachKick();
  const plan = coachMemo.plan, was = coachMemo.inp;
  if (!plan || !was) return `<div class="card coach" id="board-coach" data-state="${coachMemo.state === 'error' ? 'error' : 'wait'}">${head()}<p class="muted small" id="board-coach-wait" style="margin:6px 0 0">${coachMemo.state === 'error' ? `The plan could not be worked out (${esc(String(coachMemo.error ?? '').split('\n')[0])}).` : 'Planning your turn…'}</p></div>`;
  const fresh = coachMemo.key === inp.key && coachMemo.state === 'done' && !nd?.pending;
  // (rows are drawn for the plan in hand; while a newer one is on its way the card says so and keeps its place)
  const phase = was.phase, live = was.myTurn, pi = COACH_STEPS.findIndex(x => x[0] === phase);
  const dn = coachDone(lv, g), moved = was.c.done?.moved ?? {};
  const cpMe = g.started ? g.cp?.[me] ?? 0 : null, cpThem = g.started ? g.cp?.[opp] ?? 0 : null;
  const moves = plan.moves, byU = new Map(moves.map(m => [m.unit, m]));
  const theirs = new Map(was.c.theirs.map(t => [t.key, t])), mine = new Map(was.c.mine.map(u => [u.key, u]));
  const nm = (tk, X) => `<b style="color:${ink(X)}">${esc(coachName(tk))}</b>`;
  const hintOn = (kind, tk) => b.hint?.kind === kind && b.hint.tk === tk;
  const isDone = (step, tk) => (step === 'movement' ? moved[tk] != null : step === 'shooting' ? !!dn.shot[tk] : step === 'charge' ? !!dn.charged[tk] : !!dn.fought[tk]);
  const tick = (step, tk, label) => (live ? `<button class="coach-tick${isDone(step, tk) ? ' on' : ''}" data-action="board-coach-tick" data-step="${step}" data-tk="${esc(tk)}" aria-pressed="${isDone(step, tk)}" aria-label="${esc(label)}">${isDone(step, tk) ? '✓' : ''}</button>` : '<span class="coach-dot" aria-hidden="true"></span>');
  const row = (step, m, main, { sub = '', right = '', extra = '', kind = 'coach', cls = '' } = {}) => {
    const on = hintOn(kind, m.unit);
    return `<div class="coach-row${on ? ' on' : ''}${isDone(step, m.unit) && live ? ' done' : ''}${cls ? ` ${cls}` : ''}" data-step="${step}" data-unit="${esc(m.unit)}" data-kind="${esc(m.kind)}"${m.target ? ` data-target="${esc(m.target)}"` : ''}${m.shoot ? ` data-shoot="${esc(m.shoot)}"` : ''}>
      ${tick(step, m.unit, `${coachName(m.unit)}: ${step === 'movement' ? 'moved' : step === 'shooting' ? 'has shot' : step === 'charge' ? 'charge rolled' : 'has fought'}`)}
      <div class="coach-body tap" role="button" tabindex="0" data-action="board-coach-pick" data-kind="${kind}" data-tk="${esc(m.unit)}" aria-pressed="${on}">
        <div class="coach-main">${main}</div>${sub ? `<div class="coach-sub">${sub}</div>` : ''}${on ? extra : ''}</div>
      ${right ? `<span class="coach-odds">${right}</span>` : ''}</div>`;
  };
  const section = (id, n, title, count, body, foot = '') => {
    const i = COACH_STEPS.findIndex(x => x[0] === id), past = live && i >= 0 && i < pi, now = live && i === pi;
    return `<section class="coach-sec${now ? ' now' : ''}${past ? ' past' : ''}" data-sec="${id}"${now ? ' data-now="1"' : ''}><h4><span class="coach-n">${past ? '✓' : n}</span>${esc(title)}${count ? ` <span class="coach-count">${esc(count)}</span>` : ''}</h4>${past ? '' : body}${now ? foot : ''}</section>`;
  };
  const nextBtn = (i) => (COACH_STEPS[i + 1] ? `<button class="btn primary block coach-next" data-action="mission-phase" data-value="${COACH_STEPS[i + 1][0]}" id="board-coach-next">${esc(COACH_STEPS[i][1])} done → ${esc(COACH_STEPS[i + 1][1])}</button>` : '<p class="coach-note">After the fights: “Turn done ▶” on the bar below ends your turn.</p>');
  const whyHtml = (m) => {
    const alt = (m.alt ?? []).filter(a => a.value > -50).map(a => `${a.kind === 'stay' ? 'stay' : a.kind === 'charge' ? `charge ${shortName(a.label)}` : a.kind === 'take' ? `take ${a.label}` : a.kind === 'fight' ? 'stay in the fight' : `${a.label || a.kind}`} (${a.value.toFixed(1)} VP)`);
    return `<ul class="coach-why">${(m.why ?? []).map(w => `<li>${esc(w)}</li>`).join('')}${m.value > 0.05 ? `<li>Worth about ${m.value.toFixed(1)} VP more than staying put.</li>` : ''}${alt.length ? `<li class="muted">Next best: ${esc(alt.join(' · '))}</li>` : ''}</ul>`;
  };

  // (15.02) a Command Re-roll re-rolls a charge roll in full, or the one dice of an Advance roll: worth saying when I have the CP
  // and the roll is no sure thing
  const rerollTxt = (p0) => (live && cpMe !== 0 && p0 > 0.02 && p0 < 0.9 ? ` · <span class="coach-cp" data-reroll="${(1 - (1 - p0) ** 2).toFixed(3)}">Command Re-roll (1 CP): <b>${pct(1 - (1 - p0) ** 2)}</b></span>` : '');
  // ---- 1 · Move
  const moveLen = (m) => (m.kind === 'charge' ? (m.moveDist ?? 0) : m.dist ?? 0);
  const toMove = moves.filter(m => !m.fixed && moveLen(m) > 0.05).sort((p, q) => q.value - p.value);
  const toStay = moves.filter(m => !m.fixed && !(moveLen(m) > 0.05));
  const haveMoved = moves.filter(m => m.fixed && live && phase === 'movement');
  const moveMain = (m) => {
    const t = m.target ? nm(m.target, opp) : '';
    const what = m.kind === 'charge' ? `move <b>${fmtIn(m.moveDist)}</b> towards ${t}, then charge`
      : m.kind === 'take' ? `${m.fallback ? '<b>Fall Back</b>' : 'move'} <b>${fmtIn(m.dist)}</b> onto <b>${esc(m.label)}</b>`
      : m.kind === 'shoot' ? `move <b>${fmtIn(m.dist)}</b> into range of <b>${esc(shortName(m.label))}</b>`
      : m.safe ? `move <b>${fmtIn(m.dist)}</b> ${esc(m.label)}` : m.adv && m.obj ? `<b>Advance</b> ${fmtIn(m.dist)} onto <b>${esc(m.label)}</b>`
        // (a move that stays on its objective is made for the shot it gets, not for where it points)
        : m.holds?.length && !m.adv ? `move <b>${fmtIn(m.dist)}</b>, still on <b>${esc(plan.objectives.find(o => o.id === m.holds[0])?.label ?? '')}</b>${m.shoot ? `, into range of ${nm(m.shoot, opp)}` : ` (towards ${esc(m.label)})`}`
          : `${m.adv ? '<b>Advance</b>' : 'move'} <b>${fmtIn(m.dist)}</b> towards <b>${esc(m.label)}</b>`;
    return `${nm(m.unit, me)} <span class="coach-verb">→ ${what}</span>`;
  };
  const stayMain = (m) => `${nm(m.unit, me)} <span class="coach-verb">${m.kind === 'charge' ? `■ ${m.held ? `stay on <b>${esc(plan.objectives.find(o => o.id === m.held)?.label ?? 'its objective')}</b>` : 'stay'}, then charge ${nm(m.target, opp)}` : m.kind === 'fight' ? `⚔ in combat with ${nm(m.target, opp)}` : m.kind === 'hold' ? `■ hold <b>${esc(m.label)}</b>` : '■ stay'}</span>`;
  const applyBtn = (m) => (live && phase === 'movement' ? `<div class="row coach-acts"><button class="chip" data-action="board-coach-apply" data-tk="${esc(m.unit)}">📍 Move it there on the map</button></div>` : '');
  const riskNote = (m) => (m.risk >= 0.35 ? `<span class="coach-risk">⚠ about ${pct(m.risk)} of it lost in their turn there</span>` : '');
  const moveBody = `${toMove.map(m => row('movement', m, moveMain(m), { sub: [m.why?.[0] ? `${esc(m.why[0])}${m.advRoll ? ` (${pct(m.advP)})${rerollTxt(m.advP)}` : ''}` : '', m.note && m.note !== m.why?.[0] ? `<span class="coach-note" data-note="${m.crowd ? 'crowd' : m.short ? 'short' : 'apart'}">${esc(m.note)}</span>` : '', riskNote(m)].filter(Boolean).join(' · '), right: fmtIn(moveLen(m)), extra: whyHtml(m) + applyBtn(m) })).join('')}
    ${toStay.map(m => row('movement', m, stayMain(m), { sub: [m.kind === 'hold' && m.why?.length ? esc(m.why[m.why.length - 1]) : '', riskNote(m)].filter(Boolean).join(' · '), extra: whyHtml(m), cls: 'stay' })).join('')}
    ${haveMoved.map(m => row('movement', m, `${nm(m.unit, me)} <span class="coach-verb">${moved[m.unit] > 0.05 ? `✓ moved ${fmtIn(moved[m.unit])}` : '✓ stays'}${m.holds?.length ? ` · on ${esc(plan.objectives.find(o => o.id === m.holds[0])?.label ?? '')}` : ''}</span>`, { cls: 'stay' })).join('')}`;
  const offMine = [...(nextMemo.base?.reserves?.mine ?? []).map(u => u.name), ...(nextMemo.base?.riders?.mine ?? []).map(u => `${u.name} (in ${u.embarked})`)];
  const offNote = offMine.length ? `<p class="coach-note" id="board-coach-off">Not on the table, so not in this plan: ${esc(offMine.map(shortName).join(', '))}. Where they can arrive is on “Your turn” below the map.</p>` : '';
  const nMoved = Object.values(moved).filter(v => v > 0.05).length;
  const moveFoot = `${toMove.length > 1 ? `<button class="chip coach-all-btn" data-action="board-coach-apply-all" id="board-coach-apply-all">📍 Move all ${toMove.length} on the map as suggested</button>` : ''}
    ${offNote}${nMoved ? `<div class="coach-donelist" id="board-coach-moved">${nMoved} unit${nMoved === 1 ? ' is' : 's are'} not where ${nMoved === 1 ? 'it' : 'they'} stood when your turn began: counted as moved. <button class="linkish" data-action="board-coach-restart" id="board-coach-restart">Not so: my turn starts from here</button></div>` : ''}${nextBtn(0)}`;

  // ---- 2 · Shoot: a target at a time, with everything that shoots it
  const shooters = moves.filter(m => m.shoot);
  const tOrder = [...new Set([...plan.kills.map(k => k.key), ...shooters.map(m => m.shoot)])].filter(tk => shooters.some(m => m.shoot === tk));
  const targetHead = (tk, right, sub) => `<div class="coach-target tap${hintOn('coach-target', tk) ? ' on' : ''}" role="button" tabindex="0" data-action="board-coach-pick" data-kind="coach-target" data-tk="${esc(tk)}" data-target="${esc(tk)}">
      <div class="coach-main">${nm(tk, opp)}</div><span class="coach-odds">${right}</span>${sub ? `<div class="coach-sub">${sub}</div>` : ''}</div>${live ? `<div class="coach-lossrow">${coachLossMini(tk)}</div>` : ''}`;
  const shootBody = tOrder.length ? tOrder.map(tk => {
    const k = plan.kills.find(x => x.key === tk), list = shooters.filter(m => m.shoot === tk), t = theirs.get(tk);
    const sMu = k?.shootMu ?? 0, W = k?.wounds ?? 0;
    // (the unit with nothing else in its sights first: if the target falls early, the others are free for another)
    const byOf = (m) => k?.by.find(x => x.key === m.unit), inOrder = [...list].sort((p, q) => (byOf(p)?.order ?? 99) - (byOf(q)?.order ?? 99));
    return `<div class="coach-group" data-group="${esc(tk)}">${targetHead(tk, k ? (k.shootP >= 0.05 ? pct(k.shootP) : `~${sMu.toFixed(1)} W`) : '', `${k ? `shooting: ${pct(k.shootP)} destroyed, about ${sMu.toFixed(1)} of its ${Math.round(W)} wounds` : ''}${t && k?.why?.length ? ` · ${esc(k.why.join(', '))}` : ''}`)}
      ${inOrder.map((m, i) => { const by = byOf(m), solo = inOrder.length > 1 && by?.alt != null && !(by.alt > 0); return row('shooting', m, `${inOrder.length > 1 ? `<span class="coach-ord" data-order="${i + 1}" aria-label="shoots number ${i + 1}">${i + 1}</span>` : ''}🎯 ${nm(m.unit, me)}`, { sub: solo ? 'nothing else in its sights' : '', right: by?.sMu ? `~${by.sMu.toFixed(1)} W` : '', cls: 'sub' }); }).join('')}</div>`;
  }).join('') : `<p class="coach-note">${phase === 'charge' || phase === 'fight' ? 'The shooting is over.' : 'Nothing in range and in sight worth a shot.'}</p>`;
  const shootNote = tOrder.some(tk => shooters.filter(m => m.shoot === tk).length > 1) ? '<p class="coach-note" id="board-coach-shootorder">Shoot a target at a time, in the order given: the unit with nothing else in its sights first. Record the losses as you go: when a target falls early, the units still to shoot are given another.</p>' : '';
  const shotList = live ? moves.filter(m => dn.shot[m.unit]) : [];
  const shotHtml = shotList.length ? `<div class="coach-donelist">✓ shot: ${shotList.map(m => `<button class="linkish" data-action="board-coach-tick" data-step="shooting" data-tk="${esc(m.unit)}" title="Tap to take the tick back">${esc(shortName(coachName(m.unit)))}</button>`).join(', ')}</div>` : '';

  // ---- 3 · Charge
  const chargers = moves.filter(m => m.kind === 'charge');
  const chargeActs = (m) => (live && (phase === 'charge' || phase === 'shooting' || phase === 'movement') ? `<div class="row coach-acts"><button class="chip" data-action="board-coach-charge" data-ok="1" data-tk="${esc(m.unit)}">✓ Made it: put it in combat</button><button class="chip" data-action="board-coach-charge" data-ok="0" data-tk="${esc(m.unit)}">✗ Failed</button></div>` : '');
  const chargeBody = chargers.length ? chargers.map(m => row('charge', m, `⚔ ${nm(m.unit, me)} <span class="coach-verb">→ ${nm(m.target, opp)}</span>`, {
    sub: `needs <b>${m.need}+</b> on 2D6${rerollTxt(m.chargeP)}${m.fight ? ` · in the fight: ${pct(m.fight.kill)} destroyed by itself${m.fight.others ? `, ${pct(m.fight.all)} with all on it` : ''}` : ''}${m.tie?.length ? ` · <span class="coach-tie" data-tie="${m.tie.length}">ties them up: ${m.tie.map(x => `${esc(shortName(coachName(x.unit)))} ${pct(x.was)} → ${pct(x.now)} lost in their turn`).join(', ')}</span>` : ''}`, right: pct(m.chargeP), extra: whyHtml(m) + chargeActs(m) })).join('')
    : `<p class="coach-note">${phase === 'fight' ? 'The charges are over.' : 'No charge worth its risk this turn.'}</p>`;
  const chargedList = live ? moves.filter(m => dn.charged[m.unit]) : [];
  const chargedHtml = chargedList.length ? `<div class="coach-donelist">✓ charge rolled: ${chargedList.map(m => `<button class="linkish" data-action="board-coach-tick" data-step="charge" data-tk="${esc(m.unit)}" title="Tap to take the tick back">${esc(shortName(coachName(m.unit)))}</button>`).join(', ')}</div>` : '';

  // ---- 4 · Fight: a target at a time
  // (12.04) in the order to fight them: units that charged first, then where striking first saves most (coach.fightOrder)
  const fighters = moves.filter(m => m.fight).sort((p, q) => (p.fight.order ?? 99) - (q.fight.order ?? 99));
  const ordered = fighters.filter(m => m.fight.order != null), nCh = ordered.filter(m => m.fight.first).length, nOn = ordered.length - nCh;
  const ord = (m) => (ordered.length > 1 && m.fight.order != null ? `<span class="coach-ord" data-order="${m.fight.order}" aria-label="fight number ${m.fight.order}">${m.fight.order}</span>` : '');
  const fightNote = ordered.length > 1 ? `<p class="coach-note" id="board-coach-fightorder" data-first="${esc(ordered[0].unit)}" data-chargers="${nCh}" data-ongoing="${nOn}">${
    nCh && nOn ? 'Fight in this order: your units that charged first. In the fights that were on already they pick first, then you, turn about.'
    : nCh ? `Fight in this order: your units that charged all fight before theirs${cpThem == null || cpThem >= 2 ? ', unless a Counteroffensive puts one of theirs straight after your first' : ''}.`
      : 'Fight in this order: nobody charged, so you pick first, then they do, turn about. First the fight where striking first saves most.'}</p>` : '';
  // the rows stand in the order to fight them (12.04); fights in a row at the same target share its heading
  const fTargets = new Set(fighters.map(m => m.fight.target)).size;
  const fRuns = [];
  for (const m of fighters) { const last = fRuns.at(-1); if (last && last.tk === m.fight.target) last.list.push(m); else fRuns.push({ tk: m.fight.target, list: [m] }); }
  const fightBody = fRuns.length ? fightNote + fRuns.map(({ tk, list }) => {
    const on = plan.on?.[tk];
    return `<div class="coach-group" data-group="${esc(tk)}">${targetHead(tk, on ? pct(on.pk) : '', `${on ? `${pct(on.pk)} destroyed this turn with everything on it${list.some(m => m.kind === 'charge') ? ' (charge rolls counted)' : ''}` : ''}`)}
      ${list.map(m => row('fight', m, `${ord(m)}⚔ ${nm(m.unit, me)}`, { sub: `${m.kind === 'charge' ? 'fights first if the charge comes off · ' : ''}${pct(m.fight.kill)} destroyed by itself${m.fight.back > 0.15 ? ` · about ${pct(m.fight.back)} of it lost to what fights back` : ''}`, cls: 'sub' })).join('')}</div>`;
  }).join('') : '<p class="coach-note">No fight this turn.</p>';
  const foughtList = live ? moves.filter(m => dn.fought[m.unit]) : [];
  const foughtHtml = foughtList.length ? `<div class="coach-donelist">✓ fought: ${foughtList.map(m => `<button class="linkish" data-action="board-coach-tick" data-step="fight" data-tk="${esc(m.unit)}" title="Tap to take the tick back">${esc(shortName(coachName(m.unit)))}</button>`).join(', ')}</div>` : '';

  // ---- the table as the plan leaves it
  const objRow = (o) => {
    const who = o.owner === 'me' ? 'yours' : o.owner === 'them' ? 'theirs' : 'nobody’s';
    const change = o.owner !== o.was ? (o.owner === 'me' ? ' · <b class="ok">taken</b>' : o.was === 'me' ? ' · <b class="bad">given up</b>' : '') : '';
    const keep = o.owner === 'me' ? (o.keep >= 0.85 ? ' · safe' : ` · <span class="${o.keep < 0.5 ? 'bad' : 'warn'}">${pct(o.keep)} kept</span>${o.bring > o.mine || o.bringAll > o.mine ? ` (they can bring OC ${Math.round(Math.max(o.bring, o.bringAll))})` : ''}`) : '';
    return `<div class="coach-obj" data-obj="${esc(o.id)}" data-owner="${o.owner ?? ''}"><span class="coach-pip ${o.owner ?? 'none'}" aria-hidden="true"></span><b>${esc(o.label)}</b> <span class="muted">${who} · OC ${Math.round(o.mine)} v ${Math.round(o.theirs)}</span>${change}${keep}</div>`;
  };
  const sc = plan.score;
  const scoreLine = `<div class="coach-score" id="board-coach-score">Primary: <b>${sc.now > 0.05 ? `+${sc.now.toFixed(sc.now % 1 ? 1 : 0)} VP at the end of this turn` : 'nothing at the end of this turn'}</b>${was.c.round < 5 ? `, about <b>+${sc.next.toFixed(1)} VP</b> in your next Command phase` : ''}${sc.deny > 0.05 ? ` · they score about ${sc.deny.toFixed(sc.deny % 1 ? 1 : 0)} in theirs` : ''}</div>`;
  const hurt = plan.threats.filter(t => t.loss >= 0.2).slice(0, b.coachAll ? 99 : 4);
  const threatHtml = hurt.length ? hurt.map(t => `<div class="coach-threat tap${hintOn('coach-threat', t.unit) ? ' on' : ''}" role="button" tabindex="0" data-action="board-coach-pick" data-kind="coach-threat" data-tk="${esc(t.unit)}" data-loss="${t.loss.toFixed(3)}">
      <span class="riskbar" aria-hidden="true"><i style="width:${Math.round(Math.min(1, t.loss) * 100)}%"></i></span><b>${pct(t.loss)}</b> of ${nm(t.unit, me)} <span class="muted">lost to ${esc(t.by.slice(0, 3).map(x => shortName(x.name)).join(', '))}${t.by.length > 3 ? ` +${t.by.length - 3}` : ''}</span></div>`).join('')
    : '<p class="coach-note">Nothing of theirs does much to you where this leaves your units.</p>';
  const endBody = `<div class="coach-objs" id="board-coach-objs">${plan.objectives.map(objRow).join('')}</div>${was.c.mission ? scoreLine : ''}${coachActionNote(was.c.mission) ? `<p class="coach-note" id="board-coach-action">⚠ ${esc(coachActionNote(was.c.mission))}</p>` : ''}
    <div class="coach-lab" id="board-coach-reply-lab">Their turn: what you stand to lose</div>${threatHtml}`;

  // ---- what to watch out for (on top)
  const problems = [];
  for (const o of plan.objectives) {
    if (o.owner === 'me' && o.keep < 0.5) {
      // (when they cannot bring more OC than I have there, it is lost because what holds it is destroyed first)
      const bring = Math.round(Math.max(o.bring, o.bringAll)), dead = moves.filter(m => m.holds?.includes(o.id) && m.risk >= 0.5);
      problems.push({ w: 3 - o.keep, html: `<b>${esc(o.label)}</b> is likely lost in their turn: they can bring OC ${bring} against your ${Math.round(o.mine)}${o.movers?.length ? ` (${esc(o.movers.slice(0, 2).map(x => shortName(x.name)).join(', '))})` : ''}${bring <= Math.round(o.mine) && dead.length ? `, and ${esc(dead.slice(0, 2).map(m => shortName(m.name)).join(' and '))} ${dead.length > 1 ? 'are' : 'is'} likely destroyed there first` : ''}` });
    }
    else if (o.was === 'me' && o.owner !== 'me') problems.push({ w: 2.5, html: `The plan gives up <b>${esc(o.label)}</b>: what the unit does elsewhere is worth more` });
  }
  for (const t of plan.threats) if (t.loss >= 0.5) problems.push({ w: 1 + t.loss, tk: t.unit, kind: 'coach-threat', html: `${nm(t.unit, me)}: about <b>${pct(t.loss)}</b> of it lost in their turn (${esc(t.by.slice(0, 2).map(x => shortName(x.name)).join(', '))})` });
  for (const u of was.c.mine) if (u.shocked) problems.push({ w: 1.6, tk: u.key, kind: 'coach', html: `${nm(u.key, me)} is battle-shocked: OC 0, it holds nothing` });
  // (08.03: a unit that was battle-shocked when my turn began rolls too, at half-strength or not, and stays battle-shocked
  //  unless it succeeds. "Turn done" took its ⚡ off - playtools BATTLE_SHOCK_FLAG - so it is asked for here. Such a unit
  //  is still battle-shocked when it rolls: no Insane Bravery on it, 01.07 "cannot target that unit with stratagems")
  const wasShocked = new Set(live && g.phase === 'command' ? shockedAtTurnStart(livePlan()?.snaps, g, me) : []), rolled = new Set();
  if (live && g.phase === 'command') for (const t of d.res?.threats ?? []) {
    if (!t.isHalf || !(t.shockFail > 0) || mine.get(t.key)?.shocked) continue;
    rolled.add(t.key);
    const holds = byU.get(t.key)?.holds ?? [], lab = holds.length ? plan.objectives.find(o => o.id === holds[0])?.label : null;
    problems.push({ w: lab ? 2.8 : 1.5, tk: t.key, kind: 'coach', shock: true, html: `${nm(t.key, me)} is at half strength or less: a battle-shock roll on <b>${t.ld}+</b> now (fails ${pct(t.shockFail)}: no OC${lab ? `, and it holds <b>${esc(lab)}</b>` : ''})${wasShocked.has(t.key) ? '. It was battle-shocked: if the roll fails it stays so, tick ⚡ again' : cpMe !== 0 && lab && !stratUses(g, me, 'Insane Bravery') ? '. <span class="coach-cp">Insane Bravery (1 CP) passes it, once per battle (15.04)</span>' : ''}` });
  }
  for (const u of was.c.mine) if (wasShocked.has(u.key) && !u.shocked && !rolled.has(u.key) && shockFail(u.ld) > 0) problems.push({ w: 1.7, tk: u.key, kind: 'coach', shock: true, html: `${nm(u.key, me)} was battle-shocked: a battle-shock roll on <b>${u.ld}+</b> now, above half strength too (08.03; fails ${pct(shockFail(u.ld))}: it stays battle-shocked, tick ⚡ again)` });
  for (const m of chargers) if (m.chargeP < 0.5 && !dn.charged[m.unit]) problems.push({ w: 1.2, tk: m.unit, kind: 'coach', html: `${nm(m.unit, me)}’s charge needs ${m.need}+ (${pct(m.chargeP)}): the plan does not count on it` });
  problems.sort((p, q) => q.w - p.w);
  const shownP = b.coachAll ? problems : problems.slice(0, 3);
  const probHtml = problems.length ? `<div class="coach-problems" id="board-coach-problems" data-n="${problems.length}"><div class="coach-lab warn">⚠ Watch out</div>${shownP.map(p => `<div class="coach-problem${p.tk ? ' tap' : ''}"${p.tk ? ` role="button" tabindex="0" data-action="board-coach-pick" data-kind="${p.kind}" data-tk="${esc(p.tk)}"` : ''}>${p.html}</div>`).join('')}${problems.length > 3 ? `<button class="linkish tiny" data-action="board-coach-more">${b.coachAll ? 'Fewer' : `${problems.length - 3} more`}</button>` : ''}</div>` : '';

  // ---- the stratagems of the other player's turn. Theirs against my plan (plan.answers) go with the phase of mine they are
  // played in; mine in their turn (nextTurn's) open "Their turn now"
  const ansRow = (a) => {
    const i = a.text.indexOf(': '), head = i > 0 ? a.text.slice(0, i) : a.text, body = i > 0 ? a.text.slice(i + 2) : '';
    return `<div class="coach-answer${a.unit ? ' tap' : ''}" data-answer="${esc(a.kind)}"${a.unit ? ` role="button" tabindex="0" data-action="board-coach-pick" data-kind="${live ? 'coach' : 'their-unit'}" data-tk="${esc(a.unit)}"` : ''}><b>${esc(head)}</b>${body ? ` ${esc(body)}` : ''}</div>`;
  };
  const ansBlock = (list, lab, attrs) => (list.length ? `<div class="coach-answers" ${attrs} data-n="${list.length}"><div class="coach-lab">${lab}</div>${list.map(ansRow).join('')}</div>` : '');
  const ANS_LAB = { movement: 'When your moves are done, they can', shooting: 'As you start to shoot, they can', charge: 'When your charges are done, they can', fight: 'In the fights, they can' };
  // (my own core stratagems of this turn, where one is worth a look: plan.tricks)
  const myTricks = (when) => (live ? ansBlock((plan.tricks ?? []).filter(a => a.when === when), `Worth a command point${cpMe != null ? ` · you have ${cpMe} CP` : ''}`, `data-who="mine" data-when="${when}"`) : '');
  const theirAns = (when) => (live ? ansBlock((plan.answers ?? []).filter(a => (a.when ?? 'movement') === when), `${ANS_LAB[when]}${cpThem != null ? ` · they have ${cpThem} CP` : ''}`, `data-who="them" data-when="${when}"`) : '');
  const myAns = live ? '' : ansBlock(d.res?.answers ?? [], `You can answer with${cpMe != null ? ` · you have ${cpMe} CP` : ''}`, 'id="board-coach-answers" data-who="me"');

  // ---- their turn as it is played: what of mine is in their reach on the table as it stands, and my losses as they happen
  const reach = live ? [] : (d.res.threats ?? []).filter(t => t.by.length);
  const byShort = (x) => `${esc(shortName(x.name))}${x.shoot ? ' 🎯' : ''}${x.engaged ? ' ⚔' : x.charge ? ` ⚔${pct(x.charge)}` : ''}`;
  const wn = (x) => (x >= 9.95 ? String(Math.round(x)) : x.toFixed(1).replace(/\.0$/, ''));
  const reachAll = (t) => Math.min(t.wounds ?? 0, t.muAll ?? 0);
  const reachOdds = (t) => (t.likely >= 0.05 ? pct(t.likely) : reachAll(t) >= 0.5 ? `~${wn(reachAll(t))} W` : '–');
  const reachSub = (t) => `${t.likely >= 0.05 ? `chance it is destroyed this turn${t.focus >= t.likely + 0.05 ? ` · <b>${pct(t.focus)}</b> if all in reach go for it` : ''}`
    : reachAll(t) >= 0.5 ? `of its ${wn(t.wounds)} wounds, if all in reach go for it` : 'little to fear as they stand'}<br>${t.by.slice(0, 3).map(byShort).join(', ')}${t.by.length > 3 ? ` +${t.by.length - 3}` : ''}`;
  const theirsHtml = live ? '' : `<section class="coach-sec now" data-sec="theirs" data-n="${reach.length}"><h4><span class="coach-n">!</span>Their turn now${reach.length ? ` <span class="coach-count">${reach.length} of yours in reach</span>` : ''}</h4>
      ${myAns}
      ${reach.length ? reach.slice(0, b.coachAll ? 99 : 5).map(t => `<div class="coach-group"><div class="coach-target coach-reach${hintOn('their-unit', t.key) ? ' on' : ''}" role="button" tabindex="0" data-action="board-coach-pick" data-kind="their-unit" data-tk="${esc(t.key)}" data-likely="${t.likely.toFixed(3)}" data-focus="${t.focus.toFixed(3)}">
          <div class="coach-main">${nm(t.key, me)}</div><span class="coach-odds${t.likely >= 0.5 ? ' bad' : t.likely >= 0.2 ? ' warn' : ''}">${reachOdds(t)}</span>
          <div class="coach-sub">${reachSub(t)}</div></div>
          <div class="coach-lossrow">${coachLossMini(t.key)}</div></div>`).join('')
        : '<p class="coach-note">Nothing of theirs can shoot or charge a unit of yours this turn.</p>'}
      ${reach.length > 5 ? `<button class="linkish tiny" data-action="board-coach-more">${b.coachAll ? 'Fewer' : `${reach.length - 5} more`}</button>` : ''}
      <p class="coach-note">Move their units on the map as they move: this list and your next turn below follow.</p></section>`;

  const steps = live ? `<div class="coach-steps" id="board-coach-steps" role="group" aria-label="Phase of your turn">${COACH_STEPS.map(([id, lab], i) => `<button class="coach-step${i === pi ? ' on' : ''}${i < pi ? ' past' : ''}" data-action="mission-phase" data-value="${id}" aria-pressed="${i === pi}"><span>${i < pi ? '✓' : i + 1}</span>${esc(lab)}</button>`).join('')}</div>`
    : '<p class="coach-note" id="board-coach-preview"><b>Your next turn</b>, as the table stands. It is planned again with every unit that moves.</p>';
  const allBtn = `<button class="chip nocheck${allOn ? ' on' : ''}" data-action="board-coach-all" id="board-coach-all" aria-pressed="${allOn}" aria-label="${allOn ? 'Take the plan off the map' : 'Draw the whole plan on the map'}" title="The whole plan drawn on the map">🗺 ${allOn ? 'Plan on map ✓' : 'Plan on map'}</button>`;
  return `<div class="card coach" id="board-coach" data-state="${fresh ? 'ready' : 'updating'}" data-phase="${phase}" data-live="${live ? 1 : 0}" data-units="${moves.length}">
    ${head(allBtn)}
    ${fresh ? '' : '<div class="coach-busy" id="board-coach-busy">Planning again for the table as it is now…</div>'}
    ${theirsHtml}${steps}${probHtml}
    ${section('movement', 1, 'Move', `${toMove.length} to move`, moveBody + theirAns('movement'), moveFoot)}
    ${section('shooting', 2, 'Shoot', tOrder.length ? `${tOrder.length} target${tOrder.length === 1 ? '' : 's'}` : '', shootNote + shootBody + shotHtml + myTricks('shooting') + theirAns('shooting'), nextBtn(1))}
    ${section('charge', 3, 'Charge', chargers.length ? `${chargers.length}` : '', chargeBody + chargedHtml + theirAns('charge'), nextBtn(2))}
    ${section('fight', 4, 'Fight', fTargets ? `${fTargets} target${fTargets === 1 ? '' : 's'}` : '', fightBody + foughtHtml + theirAns('fight'), nextBtn(3))}
    ${section('end', '★', 'As this leaves the table', '', endBody)}
    ${foldHtml('coach-how', 'How the coach decides, and what it does not know', `<ul class="keep tiny">
        <li>Everything is weighed in victory points over the rest of the game: what your primary mission (${esc(was.c.mission ?? 'not set')}) pays for each objective now and in your next Command phase, what it takes from theirs, the cards in both hands that pay for control or a kill, and a unit’s points for the turns still to come.</li>
        <li>Your attacks are counted a target at a time (two units that only together destroy a target are both sent), less what fights back; then their turn against where the plan leaves you. A unit of theirs you are in combat with is mostly out of it (it fights you, or Falls Back and does not shoot or charge, 09.07): a charge made for that says "ties them up" and what it saves.</li>
        <li id="board-coach-how-risk">What a unit of yours stands to lose in their turn is two answers mixed half and half: their best reply (their units on the targets worth most to them) and the same attacks spread (each of their units on something it reaches). ${esc(RISK_TESTED)}</li>
        <li>It plans again from the table as it is: move a unit on the map, tick a step, record a loss, and the rest of the turn follows.</li>
        <li><b>Not counted:</b> stratagems and command points (the core stratagems they can answer with are named under each phase; the odds do not include them), ${esc(COACH_NO_ACTIONS)}, units arriving from reserves or getting out of a transport, pile-in and consolidation moves, a unit’s own abilities beyond its weapons (a Fights First of theirs among them), and where single models stand. A charge is measured in a straight line from where the move ends. <span id="board-coach-how-heroic">${esc(HEROIC_NOTE)}.</span> Cards and reserves are on the cards below the map.</li>
        <li>Where a move ends (core rules 09.05 and 09.06: after a normal or advance move the unit must be unengaged; engagement range is 2", 03.04): no move of the plan ends within engagement range of their models; it ends beside them or short of them, and a charge is rolled from there. A unit is planned as a block that keeps its formation: where two of yours are sent to the same ground, the later one is set down beside the earlier or stops short, and its row says "tight there" when the whole block has no room (fit its models in around your others: the plan keeps the move rather than leave the unit far behind).</li>
        <li>The order of the fights (core rules 12.04): units that charged fight first; when the last of them has fought, the other fights are picked turn about, starting with the other player (with no charge at all: with you). Among your own, the fight where striking first saves most comes first.</li>
        <li>${esc(COACH_TESTED)} Where the army starts counts too: ${esc(DEPLOY_TESTED)}. The simulated game leaves out the same things, and its players are scripts, not people.</li>
      </ul>`, { id: 'board-coach-how' })}
  </div>`;
}

function nextTurnHtml() {
  const lv = livePlan();
  if (!lv) return '';
  const theirs = theirTurnHtml();
  const d = nextMemo.v;
  const mine = d?.my && /data-state="(ready|updating)"/.test(theirs) ? myTurnHtml({ ...d, g: gameNow() }) : '';
  // the card of the turn that is on comes first
  const g = gameNow(), me = d?.me ?? 'A';
  return g.started && g.turn !== me ? theirs + mine : mine + theirs;
}
/** Under the live map (1.194.0): what changed on the table this turn (while the positions are not confirmed) and the
 *  prediction record. The two turn cards are the Coach card's 🔮 Odds tab. */
function updateHostHtml() { return livePlan() ? updateListHtml() + gameLogHtml() : ''; }
/** The turn cards (in the Coach card, when its Odds tab is open) and the list under the map, drawn again. */
function nextHostsRedraw() {
  if (typeof document === 'undefined') return;
  const host = document.getElementById('board-next-host');
  if (host) host.innerHTML = nextTurnHtml();
  const up = document.getElementById('board-update-host');
  if (up) up.innerHTML = updateHostHtml();
}
/** The turn cards worked out after this frame (a drop stays snappy), then drawn again - the coach's card with them. */
function nextKick() {
  if (nextTimer || typeof setTimeout !== 'function') return;
  nextTimer = setTimeout(() => {
    nextTimer = null;
    nextTurnData(true);
    nextHostsRedraw();
    const ch = document.getElementById('board-coach-host');
    if (ch) ch.innerHTML = coachHtml();
  }, 40);
}
function theirTurnHtml() {
  let d = nextTurnData(false);
  if (!d) return '';
  let updating = false;
  if (d.pending) {
    // work it out after this frame (a drop stays snappy); until then the card shows what it had
    nextKick();
    updating = true;
    d = d.prev ?? { pendingOnly: true };
  }
  const esc = ctx.esc, b = boardState(), st = ctx.state, lv = livePlan();
  if (d.pendingOnly) return `<div class="card" id="board-next" data-state="wait"><div class="title">🔮 Their next turn</div><p class="muted small" style="margin:6px 0 0">Working it out…</p></div>`;
  const pct = (p) => `${Math.round(p * 100)}%`;
  const ink = (X) => `var(--side-${X.toLowerCase()}-ink)`;
  const theirTurn = d.g.turn === d.opp && d.g.started;
  const title = `${theirTurn ? 'Their turn now' : 'Their next turn'} · <span style="color:${ink(d.opp)}">${esc(st.armies[d.opp].faction)}</span>`;
  const open = b.nextOpen !== false;
  const head = `<div class="row" style="gap:6px;align-items:center"><div class="title grow" id="board-next-title">🔮 ${title}</div>
      <button class="icon-btn" data-action="board-next-toggle" aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} their next turn">${open ? '▴' : '▾'}</button></div>`;
  if (!open) return `<div class="card" id="board-next" data-open="0">${head}</div>`;
  if (!d.mineOn || !d.theirsOn) return `<div class="card" id="board-next" data-state="empty">${head}<p class="hint" style="margin:6px 0 0">Place both armies on the live table to see what they can do next turn.</p></div>`;
  if (!d.res) return `<div class="card" id="board-next" data-state="wait">${head}<p class="muted small" id="board-next-wait" style="margin:6px 0 0">Working out the unit-vs-unit odds of these two lists…</p></div>`;
  const r = d.res;
  const pick = (tk, html) => html;
  // --- my units at risk
  const risky = r.threats.filter(t => t.by.length);
  const all = !!b.nextAll, shown = all ? risky : risky.slice(0, 5);
  const bar = (p) => `<span class="riskbar" aria-hidden="true"><i style="width:${Math.round(Math.min(1, p) * 100)}%"></i></span>`;
  const byTxt = (x) => `${esc(shortName(x.name))}${x.reserve ? ' ⤓' : x.embarked ? ' 🚚' : ''} ${[x.shoot ? `🎯${x.shoot.now ? '' : '→'}${x.shoot.cover ? '☂' : ''}` : '', x.engaged ? '⚔ in combat' : x.charge ? `⚔${pct(x.charge)}` : ''].filter(Boolean).join(' ')}`;
  // (08.03 / 01.07) at or below half-strength it takes a battle-shock roll in my next Command phase: failed, it has no OC
  const halfTxt = (t) => (!(t.shockFail > 0) ? '' : t.isHalf ? ` <span data-half="1" style="color:var(--warn-ink)">· at half-strength: battle-shock roll on ${t.ld}+ in your Command phase (fails ${pct(t.shockFail)}: no OC)</span>`
    : t.half - t.likely >= 0.15 ? ` <span data-half="${t.half.toFixed(3)}">· ${pct(t.half)} left at half-strength or less: then a battle-shock roll on ${t.ld}+ (fails ${pct(t.shockFail)}: no OC)</span>` : '');
  const unitsHtml = risky.length ? `${shown.map(t => `<div class="next-unit tap${boardState().hint?.kind === 'their-unit' && boardState().hint.tk === t.key ? ' on' : ''}" role="button" tabindex="0" data-action="board-hint" data-kind="their-unit" data-tk="${esc(t.key)}" data-unit="${esc(t.key)}" data-likely="${t.likely.toFixed(3)}" data-focus="${t.focus.toFixed(3)}">
        <div class="row" style="gap:6px;align-items:center">${pick(t.key, `<b style="color:${ink(d.me)}">${esc(shortName(t.name))}</b>`)}<span class="grow"></span>${bar(t.likely)}<b class="next-pct">${pct(t.likely)}</b><span class="tiny muted">likely · ${pct(t.focus)} if focused</span></div>
        <div class="tiny muted">${t.by.slice(0, 4).map(byTxt).join(' · ')}${t.by.length > 4 ? ` · +${t.by.length - 4}` : ''}${halfTxt(t)}</div></div>`).join('')}
      ${risky.length > 5 ? `<button class="chip" data-action="board-next-all" id="board-next-all" style="margin-top:4px">${all ? 'Fewer' : `All ${risky.length} units in reach`}</button>` : ''}`
    : '<div class="small muted">Nothing of theirs can shoot or charge a unit of yours next turn.</div>';
  // --- objectives
  const mv = (m) => `${esc(shortName(m.name))} (OC ${m.oc}${m.via === 'advance' ? `, Advance ${m.need}+` : m.via === 'charge' ? `, charge ${m.need}+: ${pct(m.p)}` : m.via === 'fight' ? ', in combat on it' : m.via === 'fallback' ? ', Falls Back onto it' : m.via === 'reserves' ? `, ${m.deepStrike ? 'Deep Strike' : 'from reserves'}` : ''}${m.embarked ? `, out of ${esc(shortName(m.embarked))}` : ''})`;
  const VERD = {
    theirs: ['them', 'They control it'], lose: ['bad', 'They can take it'], contest: ['warn', 'They can tie it (nobody controls)'], advance: ['warn', 'Only with an Advance'],
    charge: ['warn', 'Only with a charge'], reserves: ['warn', 'Only from reserves'],
    safe: ['ok', 'Yours unless they kill the holders'], take: ['bad', 'Empty: they can take it'], open: ['', 'Out of their reach'],
  };
  const objHtml = r.swing.map(o => {
    const [cls, text] = VERD[o.verdict] ?? ['', o.verdict];
    const moveIn = o.movers.filter(m => m.via === 'move'), adv = o.movers.filter(m => m.via === 'advance');
    const moveIn2 = [...moveIn, ...o.movers.filter(m => m.via === 'fallback')], chg = o.movers.filter(m => m.via === 'charge' || m.via === 'fight'), rsv = o.movers.filter(m => m.via === 'reserves');
    const who = o.verdict === 'advance' ? adv : o.verdict === 'charge' ? chg : o.verdict === 'reserves' ? rsv : moveIn2.length ? moveIn2 : adv;
    const upTo = o.verdict === 'advance' ? o.maxAdvance : o.verdict === 'charge' ? o.maxCharge : o.verdict === 'reserves' ? o.maxAll : o.max;
    const secs = lv.secured?.[o.id], secTxt = !secs ? '🔓 Not secured' : secs === d.me ? '🔒 Secured by you' : '🔒 Secured by them';
    const hold = o.holders.filter(h => h.oc > 0 || h.risk > 0);
    return `<div class="next-obj" data-obj="${esc(o.id)}" data-verdict="${o.verdict}"><div class="row" style="gap:6px;align-items:baseline"><b>${esc(o.label)}</b><span class="tiny muted">you ${o.mine} · them ${o.theirs} OC</span><span class="grow"></span><span class="verd ${cls}">${text}</span></div>
      ${who.length && o.verdict !== 'theirs' && o.verdict !== 'open' ? `<div class="tiny muted">${who.slice(0, 3).map(mv).join(' · ')}${who.length > 3 ? ` · +${who.length - 3}` : ''} → up to ${upTo} OC</div>` : ''}
      <button class="chip nocheck${secs ? ' on' : ''}" data-action="board-secure" data-obj="${esc(o.id)}" data-secured="${esc(secs ?? '')}" style="margin-top:3px;font-size:11px;padding:1px 8px" aria-label="Who has secured ${esc(o.label)}">${secTxt}</button>
      ${hold.length && o.verdict !== 'theirs' ? `<div class="tiny muted">Held by ${hold.slice(0, 3).map(h => `${esc(shortName(h.name))}${h.risk >= 0.05 ? ` <span style="color:var(--warn-ink)">(${pct(h.risk)} destroyed)</span>` : ''}`).join(' · ')}</div>` : ''}</div>`;
  }).join('');
  // --- their cards
  const cardsHtml = !d.hand.length ? `<div class="small muted" id="board-next-nocards">No cards in ${esc(d.opp)}'s hand on the tracker (Play: draw their cards there to see which they can score).</div>`
    : cardRows(r.cards, 'At the end of your turn, as the table stands:');
  const notes = [
    d.reserves.length ? `In reserves ⤓: ${esc(d.reserves.slice(0, 4).map(shortName).join(', '))}${d.reserves.length > 4 ? ` and ${d.reserves.length - 4} more` : ''}. ${d.counted ? `Counted for battle round ${d.theirRound}: set up more than 8" from your units (without Deep Strike: within 6" of a battlefield edge), then their guns and a charge on a 9+.` : d.theirRound < 2 ? 'Not counted: reserves cannot arrive before battle round 2.' : 'Not counted: a unit still in reserves after battle round 3 is destroyed.'} A unit that is not in this game at all: tap ⤓ next to it in the army list.` : '',
    d.embarked.length ? `Embarked 🚚 and counted from their transport: ${esc(d.embarked.slice(0, 4).map(shortName).join(', '))} (set up within 3" of it, then a move, guns and a charge).` : '',
  ].filter(Boolean);
  const answersHtml = (r.answers ?? []).length ? `<div class="lab tiny muted" style="margin-top:10px">You can answer with${d.g.started ? ` · you have ${d.g.cp?.[d.me] ?? 0} CP` : ''}</div><div id="board-next-answers">${r.answers.map(a => `<div class="tiny" data-answer="${a.kind}">• ${esc(a.text)}</div>`).join('')}</div>` : '';
  return `<div class="card" id="board-next" data-state="${updating ? 'updating' : 'ready'}" data-opp="${d.opp}" data-vp="${r.vpAtStake}"${updating ? ' style="opacity:.6"' : ''}>${head}
    ${d.fresh ? '' : `<div class="tiny" id="board-next-stale" style="color:var(--warn-ink);margin-top:2px">⚠ From positions that are not confirmed for this turn.</div>`}
    <div class="lab tiny muted" style="margin-top:8px">Your units they can destroy</div><div id="board-next-units">${unitsHtml}</div>
    <div class="lab tiny muted" style="margin-top:10px">Objectives</div><div id="board-next-objs">${objHtml}</div>
    <div class="lab tiny muted" style="margin-top:10px">Their cards${d.hand.length && r.vpAtStake ? ` · <b style="color:var(--warn-ink)">${r.vpAtStake} VP by moving alone</b>` : ''}</div><div id="board-next-cards">${cardsHtml}</div>
    ${answersHtml}
    ${notes.length ? `<div class="tiny muted" id="board-next-off" style="margin-top:8px">${notes.join('<br>')}</div>` : ''}
    <div class="tiny muted" style="margin-top:8px" id="board-next-how">Likely: each of their units attacks the target it is worth most against. If focused: everything in reach attacks that unit. 🎯 can shoot it now, 🎯→ after a normal move, ☂ your unit has cover (their BS is 1 worse), ⚔ charge odds, ⤓ arriving from reserves, 🚚 getting out of a transport. A unit shoots with the weapons that reach; one locked in combat only fights. Objectives count a charge onto your holders (then 3" + 3" onto the objective) and reserves. 🔒 mark an objective a rule has secured (it stays its player’s with nobody in range). Moves are straight lines (terrain in the way is not checked); their army’s own stratagems are not counted.</div>
  </div>`;
}

// ---- branches (plantree.mjs)
/** Show path i, at the first turn after the split at `at` (or where it was). */
function viewPath(root, i, at) {
  root.v = i;
  const n = resolveSteps(root.variants, i).length;
  root.variants[i].cur = Math.min(n - 1, Math.max(at + 1, 0));
  const b = boardState();
  b.sel = b.sel2 = null;
}
/** Remove these paths (indices); the view goes to the nearest path that is left. */
function removePaths(root, idx) {
  const curId = root.variants[root.v]?.id;
  const gone = new Set(idx.map(i => root.variants[i].id));
  let keep = root.variants[root.v];
  while (keep && gone.has(keep.id)) keep = root.variants.find(v => v.id === keep.parent);
  root.variants = root.variants.filter(v => !gone.has(v.id));
  root.v = Math.max(0, root.variants.findIndex(v => v.id === (keep?.id ?? curId)));
}
/** The split a control in the tree panel belongs to: { pi, at }. */
function treeTarget(el) {
  const box = el.closest('.tsplit');
  const root = planRoot();
  if (!box || !root) return null;
  const pi = root.variants.findIndex(v => v.id === box.dataset.pi);
  return pi < 0 ? null : { pi, at: Number(box.dataset.at) };
}
/** Where a unit stands in a step (for the charge distance of a chance split). */
function tokenAt(tokens, tk) {
  const pos = tokens?.[tk];
  if (!pos || pos.in) return null; // not on the board (or embarked)
  const [side, key] = tk.split(':');
  const u = unitInfo(side, key);
  return u ? { x: pos.x, y: pos.y, models: tokenModels(u, pos) } : null;
}
/**
 * The worked-out chance of a chance split ("a unit is destroyed"): from the calculator's unit-vs-unit odds
 * (ctx.pairWipe: { shoot, fight } = chance the attacker destroys it alone), and for a charge the 2D6 odds of
 * the gap between the two units in the turn of the split (11.04). -> { p, why } | null
 */
export function splitChance(split) {
  const root = planRoot();
  const a = split?.auto;
  if (!root || !a?.atk || !a?.def || a.atk.split(':')[0] === a.def.split(':')[0]) return null;
  const pw = ctx.pairWipe?.(a.atk, a.def);
  if (!pw) return { p: null, why: 'working out the unit-vs-unit odds…' };
  if (a.how === 'shoot') return { p: pw.shoot, why: `destroyed by its shooting: ${Math.round(pw.shoot * 100)}%` };
  if (a.how !== 'charge') return { p: pw.fight, why: `destroyed in a fight: ${Math.round(pw.fight * 100)}%` };
  const step = resolveSteps(root.variants, split.pi)[split.at];
  const s1 = tokenAt(step?.tokens, a.atk), s2 = tokenAt(step?.tokens, a.def);
  if (!s1 || !s2) return { p: null, why: `place both units on the board in ${step?.name ?? 'that turn'} for the charge distance` };
  const gap = unitGap(s1, s2);
  if (gap <= ENGAGEMENT_RANGE) return { p: pw.fight, why: `already engaged; destroyed in a fight: ${Math.round(pw.fight * 100)}%` };
  const need = chargeRollNeeded(gap), pc = chargeOdds(need);
  return { p: pc * pw.fight, why: `charge ${gap.toFixed(1)}" needs ${need}+: ${Math.round(pc * 100)}% × destroyed in the fight ${Math.round(pw.fight * 100)}%` };
}
const autoP = (split) => splitChance(split)?.p ?? null;

/** The branches panel: every split of the plan on screen, its options, their chances, and "it happened". */
function treeHtml() {
  const root = planRoot();
  if (!root) return '';
  const vs = root.variants, ri = rootOf(vs, root.v);
  if (!vs.some((v, i) => v.parent != null && rootOf(vs, i) === ri)) return '';
  const esc = ctx.esc;
  // (each option's forecast, once worked out: missionview branchStats through plantree evaluate - the best option at a
  //  decision, the options weighted by their chance at a chance split)
  const { stats } = branchNumbers();
  const tree = evaluate(treeOf(vs, ri, autoP), (vi) => stats[vi] ?? null);
  const units = (X) => (ctx.state.armies[X]?.units ?? []).map(u => [`${X}:${u.key}`, `${X} · ${u.name}`]);
  // (a game under review: what happened is "As played" - no option is marked as chosen or happened)
  const rvTree = !!vs[ri].review;
  const sel = (input, val, opts, label) => `<select class="sel" data-input="${input}" aria-label="${label}"><option value="">${label}…</option>${opts.map(([v, n]) => `<option value="${esc(v)}" ${v === val ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
  const node = (n) => {
    if (!n.split) return '';
    const s = n.split, meta = vs[s.pi].splits[s.at];
    const after = resolveSteps(vs, s.pi)[s.at]?.name ?? `step ${s.at}`;
    const ch = s.kind === 'chance' ? splitChance({ ...meta, pi: s.pi, at: s.at }) : null;
    const auto = s.kind === 'chance' ? `<div class="tauto">${ctx.seg('board-split-auto', meta.auto ? 'wipe' : 'typed', [['typed', 'Type the chances'], ['wipe', 'A unit is destroyed']], 'compact')}
      ${meta.auto ? `<div class="row" style="gap:6px;margin-top:6px;flex-wrap:wrap">${sel('board-split-atk', meta.auto.atk, [...units('A'), ...units('B')], 'Attacker')}${sel('board-split-def', meta.auto.def, [...units('A'), ...units('B')], 'Unit destroyed')}</div>
        <div style="margin-top:6px">${ctx.seg('board-split-how', meta.auto.how ?? 'fight', [['shoot', 'Shooting'], ['fight', 'Fight'], ['charge', 'Charge + fight']], 'compact')}</div>
        <div class="tiny" style="margin-top:4px" data-auto-why>${ch ? `From the calculator: <b>${ch.p == null ? '…' : `${Math.round(ch.p * 100)}%`}</b> (${esc(ch.why)}). Type a chance below to use your own.` : 'Pick the attacking unit and the unit at risk.'}</div>` : ''}</div>` : '';
    const opts = n.options.map((o, oi) => {
      const on = o.vi === root.v, gone = s.chosen && s.chosen !== o.id, hit = s.chosen === o.id;
      return `<div class="topt${on ? ' on' : ''}${gone ? ' gone' : ''}" data-vid="${esc(o.id)}">
        <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap">
          <button class="chip nocheck${on ? ' on' : ''}" data-action="board-branch-view" data-vid="${esc(o.id)}" aria-label="Show ${esc(o.label)} on the board">${on ? '◉' : '○'}</button>
          <input class="sel grow tlabel" data-input="board-branch-label" data-vid="${esc(o.id)}" value="${esc(o.label)}" maxlength="40" aria-label="Name of this option">
          ${s.kind === 'chance' ? `<span class="tpct"><input class="num" type="number" min="0" max="100" inputmode="numeric" data-input="board-branch-p" data-vid="${esc(o.id)}" value="${o.typed ? Math.round(o.p * 100) : ''}" placeholder="${Math.round(o.p * 100)}" aria-label="Chance of ${esc(o.label)} (%)">%</span>` : ''}
          ${rvTree ? '' : `<button class="mini${hit ? ' on' : ''}" data-action="board-branch-chosen" data-vid="${esc(o.id)}">${hit ? '✓ ' : ''}${s.kind === 'chance' ? 'Happened' : 'Chosen'}</button>`}
          ${o.vi !== s.pi ? `<button class="icon-btn" data-action="board-branch-delete" data-vid="${esc(o.id)}" aria-label="Delete the branch ${esc(o.label)}">✕</button>` : ''}
        </div>
        ${o.node.value && typeof o.node.value === 'object' ? `<div class="tiny tstat" data-vid="${esc(o.id)}" data-win="${o.node.value.win.toFixed(4)}">${statLine(o.node.value)}${o.node.partial ? '*' : ''}</div>` : ''}
        ${o.node.split && !gone ? `<div class="tsub">${node(o.node)}</div>` : ''}</div>`;
    }).join('');
    return `<div class="tsplit" data-pi="${esc(vs[s.pi].id)}" data-at="${s.at}" data-kind="${s.kind}">
      <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap"><span class="small">After <b>${esc(after)}</b></span>${ctx.seg('board-split-kind', s.kind, [['decision', '◆ My decision'], ['chance', '● Chance']], 'compact')}</div>
      ${auto}${opts}
      <button class="btn ghost" style="margin-top:4px" data-action="board-branch-add">＋ Another option</button></div>`;
  };
  return `<div class="card" id="board-tree" style="margin-top:8px"><div class="title">Branches of “${esc(vs[ri].name)}”</div>
    <div class="tiny muted" style="margin:2px 0 6px">◉ is on the board: <b>${esc(choiceLabel(vs, root.v))}</b>. Turns before a split are shared by every branch. ${rvTree ? `“${esc(REVIEW_NAME)}” is what happened; the branch map above compares each alternative with it.` : 'Tap “Happened” or “Chosen” when you know; Forecast compares the branches.'}</div>
    ${node(tree)}</div>`;
}

// ---- the branch map: every path of the plan at a glance (turns left to right, one row per path); tap a turn of a
// path to put it on the board; each path's win chance from the forecast (Mission → Plan, or ⚡ here); compare the
// positions of another path at the same turn (ghost bases on the board)
const shortStep = (name, i) => (i === 0 ? 'D' : /^Turn (\d+)/.exec(name ?? '')?.[1] ? `T${/^Turn (\d+)/.exec(name)[1]}` : String(i));
/** The part of the path on screen each variant owns: variant index -> [first step, last step]. */
function pathOwners(vs, vi) {
  const c = chain(vs, vi), out = new Map();
  c.forEach((k, j) => {
    const start = j === 0 ? 0 : vs[k].from + 1;
    const end = j === c.length - 1 ? resolveSteps(vs, k).length - 1 : vs[c[j + 1]].from;
    out.set(k, [start, end]);
  });
  return out;
}
function treeMapData() {
  const root = planRoot();
  if (!root) return null;
  const vs = root.variants, ri = rootOf(vs, root.v);
  if (!vs.some((v, k) => v.parent != null && rootOf(vs, k) === ri)) return null;
  const { w, stats, trials, refs } = branchNumbers();
  const ev = evaluate(treeOf(vs, ri, autoP), (vi) => stats[vi] ?? w.wins[vi] ?? null);
  return { root, vs, ri, ev, rows: treeRows(ev), w, stats, trials, refs: refs ?? {} };
}
/**
 * Each path's forecast (missionview branchStats: win, margin, losses on both sides), and the win chances alone.
 * (Kept for the rest of one drawing of the page: the branches panel and the branch map both ask, and each ask works out
 * every path's forecast inputs again to see whether its numbers are still current.)
 */
let numbersMemo = null;
function branchNumbers() {
  if (numbersMemo) return numbersMemo;
  const bs = ctx.branchStats?.();
  numbersMemo = !bs ? { w: ctx.branchWins?.() ?? { wins: {}, busy: false }, stats: {}, refs: {} }
    : { w: { wins: Object.fromEntries(Object.entries(bs.stats).map(([k, x]) => [k, x.win])), busy: bs.busy, table: bs.table }, stats: bs.stats, trials: bs.trials, refs: bs.refs ?? {}, luck: bs.luck ?? {} };
  queueMicrotask(() => { numbersMemo = null; });
  return numbersMemo;
}
// compact numbers for the branch figures: 1,240 / +8 / −21
const nfmt = (v) => Math.round(v).toLocaleString('en-US');
const sgn = (v) => { const r = Math.round(v); return r > 0 ? `+${nfmt(r)}` : r < 0 ? `−${nfmt(-r)}` : '0'; };
/** One line of a path's (or an option's) forecast: win, margin, what each side loses. */
function statLine(v) {
  if (v == null || typeof v !== 'object') return '';
  const pts = (l) => (l ? `~${nfmt(l.points)} pts` : '…');
  return `win <b>${Math.round(v.win * 100)}%</b> · VP ${sgn(v.margin)} · you lose ${pts(v.lostMe)} · they lose ${pts(v.lostThem)}`;
}
/**
 * The paths side by side (1.225.0): win chance, average VP margin, the points each side loses in the rest of the game,
 * and under each the difference from the reference path - the one that happened (every split on the way marked), else
 * the first path not ruled out (at each split the parent's own continuation: with nothing marked, the main path). Then
 * the path on the board: the range of the losses and the units most likely destroyed on each side.
 */
function treeStatsHtml(d) {
  const { root, vs, rows, stats } = d;
  const esc = ctx.esc;
  if (!rows.some(r => stats[r.vi])) return '';
  const ref = rows.find(r => !r.gone) ?? rows[0], rs = stats[ref.vi];
  const labOf = (r) => r.path.at(-1)?.label ?? vs[r.vi].name;
  // (better for me: a higher win chance and margin, fewer of my points lost, more of theirs)
  const delta = (v, base, up, k) => {
    if (base == null || v == null) return '';
    const dv = v - base;
    if (Math.abs(dv) < 0.5) return `<span class="d" data-d="${k}">±0</span>`;
    return `<span class="d ${(dv > 0) === up ? 'up' : 'down'}" data-d="${k}">${sgn(dv)}</span>`;
  };
  const body = rows.map(r => {
    const s = stats[r.vi], isRef = r === ref, on = r.vi === root.v;
    if (!s) return `<tr data-vi="${r.vi}" class="${on ? 'on' : ''}${r.gone ? ' gone' : ''}"><td>${esc(labOf(r))}</td><td colspan="4" class="muted">…</td></tr>`;
    const b = isRef ? null : rs;
    const mark = r.gone ? '' : r.path.some(c => c.hit) && r.path.every(c => c.hit || (c.kind !== 'chance' && !c.open)) ? '✓ ' : r.onBest ? '★ ' : '';
    return `<tr data-vi="${r.vi}" data-win="${s.win.toFixed(4)}" data-margin="${s.margin.toFixed(2)}" data-lost-me="${(s.lostMe?.points ?? 0).toFixed(1)}" data-lost-them="${(s.lostThem?.points ?? 0).toFixed(1)}" class="${on ? 'on' : ''}${r.gone ? ' gone' : ''}${isRef ? ' ref' : ''}">
      <td title="${esc(choiceLabel(vs, r.vi))}">${mark}${esc(labOf(r))}${isRef ? ' <span class="d">vs</span>' : ''}</td>
      <td><b>${Math.round(s.win * 100)}%</b>${delta(s.win * 100, b && b.win * 100, true, 'win')}</td>
      <td>${sgn(s.margin)}${delta(s.margin, b?.margin, true, 'margin')}</td>
      <td title="8 games in 10: ${nfmt(s.lostMe?.p10 ?? 0)}–${nfmt(s.lostMe?.p90 ?? 0)} pts">${nfmt(s.lostMe?.points ?? 0)}${delta(s.lostMe?.points, b?.lostMe?.points, false, 'lostMe')}</td>
      <td title="8 games in 10: ${nfmt(s.lostThem?.p10 ?? 0)}–${nfmt(s.lostThem?.p90 ?? 0)} pts">${nfmt(s.lostThem?.points ?? 0)}${delta(s.lostThem?.points, b?.lostThem?.points, true, 'lostThem')}</td></tr>`;
  }).join('');
  // the path on the board: the spread of the losses, the units most likely destroyed on each side
  const cur = stats[root.v];
  const top = (u) => Object.entries(u ?? {}).filter(([, p]) => p >= 0.05).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, p]) => `${esc(shortName(n))} ${Math.round(p * 100)}%`).join(', ') || 'none likely';
  const curHtml = cur ? `<div class="tiny" id="board-tree-risk" style="margin-top:4px"><b>${esc(labOf(rows.find(r => r.vi === root.v) ?? ref))}</b>: you lose ~${nfmt(cur.lostMe?.points ?? 0)} pts (8 games in 10: ${nfmt(cur.lostMe?.p10 ?? 0)}–${nfmt(cur.lostMe?.p90 ?? 0)}), they lose ~${nfmt(cur.lostThem?.points ?? 0)} (${nfmt(cur.lostThem?.p10 ?? 0)}–${nfmt(cur.lostThem?.p90 ?? 0)}).
    Most likely destroyed: <span id="board-tree-risk-me">yours ${top(cur.unitsMe)}</span> · <span id="board-tree-risk-them">theirs ${top(cur.unitsThem)}</span></div>` : '';
  return `<table class="dist tm-stats" id="board-tree-stats"><thead><tr><th>Path</th><th>Win</th><th>VP ±</th><th>You lose</th><th>They lose</th></tr></thead><tbody>${body}</tbody></table>
    <div class="tiny muted" id="board-tree-stats-note">Average of ${nfmt(d.trials ?? 1500)} simulated games a path: a win chance a few % apart is the dice, not the plan. Points lost from here to the end of the battle. Small figures: the difference from <b>${esc(labOf(ref))}</b> (${ref.path.some(c => c.hit) ? 'what happened' : 'the main path'}); green is better for you.</div>${curHtml}`;
}
// ---- a game under review (1.226.0, review.mjs): what happened, turn by turn, and each alternative's forecast against
// the forecast of what was done from the same moment
/** The review the plan on screen belongs to: { root, vs, ri, meta } | null */
function reviewInfo() {
  const root = planRoot();
  if (!root) return null;
  const vs = root.variants, ri = rootOf(vs, Math.min(root.v, vs.length - 1));
  return vs[ri]?.review ? { root, vs, ri, meta: vs[ri].review } : null;
}
/** Each unit's points, and the battle round each destroyed unit went in (the review's own record). */
function reviewDeaths(meta) {
  const rc = { log: meta.lossLog ?? { A: {}, B: {} }, dead: meta.dead ?? {}, cap: null };
  const dead = {}, points = {};
  for (const X of ['A', 'B']) for (const cu of ctx.state.armies[X]?.units ?? []) {
    const tk = `${X}:${cu.key}`;
    points[tk] = cu.points ?? 0;
    for (let r = 0; r <= 5; r++) if (unitInfo(X, cu.key, r, rc)?.dead) { dead[tk] = r; break; }
  }
  return { dead, points };
}
/**
 * Luck vs decisions of a review (1.227.0): review.mjs luckSummary over the forecasts worked out (missionview
 * branchStats: the luck forecasts by key, the alternatives and the "As played" forecasts they are set against).
 */
function luckData(info) {
  const { vs, ri, meta } = info, nb = branchNumbers();
  const values = {};
  for (const sp of luckSpecs(meta).specs) { const v = nb.luck?.[luckKey(ri, sp.key)]; if (v) values[sp.key] = v; }
  // the alternatives explored (⑂ What if…), each with the "As played" forecast from the same moment (its ref)
  const decisions = [];
  vs.forEach((v, vi) => {
    const rp = vi === ri ? null : reviewPath(vs, vi);
    if (!rp || rp.root || rp.ri !== ri) return;
    const key = refKey(rp, resolveSteps(vs, vi).length - 1);
    decisions.push({ at: rp.at, vi, label: v.branch?.label ?? v.name, kind: rp.kind, ref: nb.refs?.[key] ?? null, alt: nb.stats?.[vi] ?? null });
  });
  const sum = luckSummary(meta, { values, losses: turnLosses(meta, reviewDeaths(meta)), decisions });
  return { ...sum, busy: !!nb.w?.busy, table: !!nb.w?.table, trials: nb.trials ?? 1500, have: Object.keys(values).length };
}
function luckHtml(info) {
  const { meta, ri } = info, esc = ctx.esc;
  if (!meta.luck) return '';
  const L = luckData(info), T = L.totals, sp = L.specs, me = meta.me === 'B' ? 'B' : 'A';
  if (!sp.N) return `<div class="lk" id="board-luck" data-state="none"><div class="tiny muted">No turn of this game was ended on the tracker: there is nothing to split into luck and decisions.</div></div>`;
  const pc = (v) => `${Math.round(v * 100)}%`;
  const pts = (v) => sgn(v * 100);
  // a swing: green / red when it is more than the forecast's noise, grey under it
  const sw = (dv, k) => (dv ? `<span class="d${Math.abs(dv.win) < LUCK_NOISE ? '' : dv.win > 0 ? ' up' : ' down'}" data-d="${k}" title="VP margin ${sgn(dv.margin)}">${pts(dv.win)}</span>` : '');
  const valTxt = (v) => (v == null ? '…' : v.actual ? ({ win: 'won', loss: 'lost', draw: 'draw' }[v.result] ?? pc(v.win)) : pc(v.win));
  const f4 = (x) => (x == null ? '' : x.toFixed(4)), f2 = (x) => (x == null ? '' : x.toFixed(2));
  const who = (X) => `<b style="color:var(--side-${X.toLowerCase()}-ink)">${X === me ? 'You' : 'Opp'}</b>`;
  const lossCell = (e, a) => `${e == null ? '…' : nfmt(e)} · <b>${a == null ? '–' : nfmt(a)}</b>`;
  const busy = L.busy ? `<span class="tiny muted" id="board-luck-busy"> · working out ${sp.specs.length - L.have > 0 ? `${sp.specs.length - L.have} forecast${sp.specs.length - L.have === 1 ? '' : 's'}` : 'the alternatives'}…</span>` : '';
  const head = `<div class="small" style="margin-top:6px"><b>⚖ Luck vs decisions</b>${T.complete && L.verdict.headline ? `: <span id="board-luck-headline" data-kind="${L.verdict.kind}">${esc(L.verdict.headline)}</span>` : ''}${busy}</div>`;
  if (!T.complete && L.busy) {
    return `<div class="lk" id="board-luck" data-state="busy">${head}<div class="tiny muted">The game as played, forecast from the deployment and from before and after each of its ${sp.N} player turns: ${sp.specs.length} forecasts of ${nfmt(L.trials)} simulated games each.</div></div>`;
  }
  if (!T.complete) {
    return `<div class="lk" id="board-luck" data-state="stale">${head}<div class="row tiny" style="gap:6px;align-items:center;margin-top:2px"><span class="grow muted">Not worked out, or out of date (the lists, the board or the game changed since).</span>
      <button class="chip" data-action="board-review-luck-run" id="board-luck-run">⚡ Work it out</button></div></div>`;
  }
  // the turns: before → after (the dice of that turn), and the moves of each battle round before its first turn
  let prev = T.start;
  const body = L.rows.map(r => {
    const mv = r.n % 2 === 0 ? `<tr class="lk-moves" data-round="${r.round}" data-moves="${f4(r.moves?.win)}" data-moves-margin="${f2(r.moves?.margin)}"><td colspan="4">Round ${r.round} moves (both armies) vs standing still: ${valTxt(prev)} → ${valTxt(r.before)} ${sw(r.moves, 'moves')}</td></tr>` : '';
    prev = r.after;
    const e = r.lost.exp, a = r.lost.act;
    return `${mv}<tr data-n="${r.n}" data-round="${r.round}" data-mover="${r.mover}" data-mine="${r.mine ? 1 : 0}" data-key-before="${esc(luckKey(ri, r.keys.before))}" data-key-after="${r.keys.after ? esc(luckKey(ri, r.keys.after)) : ''}"${r.actual ? ' data-actual="1"' : ''}
      data-before="${f4(r.before.win)}" data-after="${f4(r.after.win)}" data-before-margin="${f2(r.before.margin)}" data-after-margin="${f2(r.after.margin)}" data-luck="${f4(r.luck.win)}" data-luck-margin="${f2(r.luck.margin)}"
      data-exp-me="${f2(e.me)}" data-act-me="${a.me ?? ''}" data-exp-them="${f2(e.them)}" data-act-them="${a.them ?? ''}">
      <td>T${r.n + 1} · ${who(r.mover)}</td><td>${valTxt(r.before)} → ${valTxt(r.after)}${sw(r.luck, 'luck')}</td><td>${lossCell(e.me, a.me)}</td><td>${lossCell(e.them, a.them)}</td></tr>`;
  }).join('');
  const turns = `<table class="dist tm-stats lk-turns" id="board-luck-turns"><thead><tr><th>Turn</th><th>You win: before → after</th><th>You lose: exp. · real</th><th>They lose: exp. · real</th></tr></thead><tbody>${body}</tbody></table>`;
  // the totals: start, the dice by side, the moves, the end; the decisions you tested
  const D = L.decisions, best = D.best;
  const trow = (id, label, v, signed) => `<tr id="${id}" data-win="${f4(v?.win)}" data-margin="${f2(v?.margin)}"><td>${label}</td><td>${v == null ? '…' : signed ? `<b>${pts(v.win)}</b>` : `<b>${valTxt(v)}</b>`}</td><td>${v == null ? '' : sgn(v.margin)}</td></tr>`;
  const costV = D.splits.length ? { win: -D.cost.win, margin: -D.cost.margin } : null;
  const totals = `<table class="dist tm-stats lk-totals" id="board-luck-totals"><thead><tr><th></th><th>You win</th><th>VP ±</th></tr></thead><tbody>
    ${trow('board-luck-start', 'Forecast after deployment', T.start, false)}
    ${trow('board-luck-dice-mine', 'Dice in your turns', T.luck.mine, true)}
    ${trow('board-luck-dice-theirs', 'Dice in their turns', T.luck.theirs, true)}
    ${trow('board-luck-moves', 'Moves vs standing still', T.moves, true)}
    ${trow('board-luck-end', L.partial ? 'Forecast now (not over)' : 'Result', T.end, false)}
    ${costV ? trow('board-luck-cost', `Decisions you tested${best ? ` (best: Turn ${best.round})` : ''}`, costV, true) : ''}</tbody></table>`;
  // the decisions: each split, its best alternative against "As played" from the same moment
  const decTxt = D.splits.length
    ? D.splits.map(x => `<span data-split="${x.at}" data-round="${x.round}" data-vi="${x.vi}" data-gain="${f4(x.win)}" data-gain-margin="${f2(x.margin)}">Turn ${x.round}: “${esc(x.label)}” <b>${pts(x.win)}%</b> (VP ${sgn(x.margin)})${x.n > 1 ? ` · best of ${x.n}` : ''}</span>`).join(' · ')
      + ` <span class="muted">against ${esc(REVIEW_NAME)} forecast from the same moment.</span>`
    : D.tested ? '' : `None tested. ${L.suggest.length ? `Where a different move might have mattered most: ${L.suggest.map(x => `<b>Turn ${x.round}</b> (${x.kind === 'dice' ? `dice in ${x.mine ? 'your' : 'their'} turn` : 'the moves'} ${pts(x.win)}%)`).join(', ')}. ` : ''}Go to that turn of “${esc(REVIEW_NAME)}” and tap <b>⑂ What if…</b>.`;
  const missing = D.missing ? ` <span id="board-luck-dec-missing">${D.missing} alternative${D.missing === 1 ? '' : 's'} not worked out${L.busy ? ' yet' : ''}.</span>${L.busy ? '' : ' <button class="chip" data-action="board-review-luck-run" id="board-luck-run">⚡ Work out</button>'}` : '';
  const dec = `<div class="tiny" id="board-luck-decision"${best ? ` data-round="${best.round}" data-vi="${best.vi}" data-label="${esc(best.label)}" data-gain="${f4(best.win)}" data-gain-margin="${f2(best.margin)}"` : ''} data-cost="${f4(D.cost.win)}" data-cost-margin="${f2(D.cost.margin)}" data-tested="${D.tested}" style="margin-top:4px"><b>Decisions:</b> ${decTxt}${missing}</div>`;
  const lostTot = (k, X) => (T.lost[k][X] == null ? '…' : nfmt(T.lost[k][X]));
  return `<div class="lk" id="board-luck" data-state="done" data-start="${f4(T.start.win)}" data-end="${f4(T.end.win)}" data-start-margin="${f2(T.start.margin)}" data-end-margin="${f2(T.end.margin)}"
    data-luck-total="${f4(T.luck.total.win)}" data-luck-mine="${f4(T.luck.mine.win)}" data-luck-theirs="${f4(T.luck.theirs.win)}" data-moves="${f4(T.moves.win)}" data-luck-total-margin="${f2(T.luck.total.margin)}" data-moves-margin="${f2(T.moves.margin)}" data-partial="${L.partial ? 1 : 0}">
    ${head}
    <div class="tiny" id="board-luck-verdict" style="margin-top:2px">${esc(L.verdict.line)}</div>
    ${totals}${dec}
    ${turns}
    <div class="tiny" id="board-luck-lost" style="margin-top:2px">Points lost, expected turn by turn · real: you <b>${lostTot('exp', 'me')} · ${lostTot('act', 'me')}</b>, they <b>${lostTot('exp', 'them')} · ${lostTot('act', 'them')}</b>.</div>
    <div class="tiny muted" id="board-luck-how" style="margin-top:4px">Each figure is a forecast of ${nfmt(L.trials)} simulated games: about ±2% on a win chance, so a swing under 3% (grey) is noise, not luck or a decision. <b>Dice</b>: the forecast after a turn less the one before it, with the same positions: what the dice did in that turn, and anything else in it the forecast did not see coming (targets picked, VP it did not expect). <b>Moves</b>: a round’s real positions against standing where the round before left them. <b>Decisions</b>: only the alternatives you tried. Start + dice + moves = the end. The forecast does not see stratagems or most army rules.</div></div>`;
}
function reviewCardHtml(info) {
  const { meta } = info, esc = ctx.esc, b = boardState();
  const me = meta.me === 'B' ? 'B' : 'A', opp = otherSide(me), first = meta.first === 'B' ? 'B' : 'A';
  const nm = (X) => esc(ctx.state.armies[X]?.faction ?? X);
  const { dead, points } = reviewDeaths(meta);
  const o = outcome(meta, { points, dead });
  const res = o.result === 'win' ? 'you won' : o.result === 'loss' ? 'you lost' : o.result === 'draw' ? 'a draw' : `not over (battle round ${meta.rounds})`;
  const nameOf = (tk) => { const [X, k] = tk.split(':'); return ctx.state.armies[X]?.units.find(u => u.key === k)?.name ?? tk; };
  // the units each player destroyed in their turn (a unit of X lost in battle round r: in the other player's turn of r)
  const killedIn = (round, turn) => Object.entries(dead).filter(([tk, r]) => r === round && !tk.startsWith(`${turn}:`)).map(([tk]) => shortName(nameOf(tk)));
  const open = !!b.revTurns;
  const rows = (meta.turns ?? []).map(t => {
    const tot = totalsOf(t.vp, meta.ready), k = killedIn(t.round, t.turn);
    return `<tr data-n="${t.n}" data-round="${t.round}" data-turn="${t.turn}" data-vp-me="${tot[me]}" data-vp-them="${tot[opp]}"${t.said ? ` data-said="${t.said.win.toFixed(4)}"` : ''}>
      <td>R${t.round} · <b style="color:var(--side-${t.turn.toLowerCase()}-ink)">${t.turn === me ? 'You' : 'Opp'}</b></td><td>${tot[me]}–${tot[opp]}</td>
      <td>${t.said ? `${Math.round(t.said.win * 100)}% <span class="d">${sgn(t.said.margin)}</span>` : '<span class="muted">–</span>'}</td><td>${k.length ? esc(k.join(', ')) : '<span class="muted">–</span>'}</td></tr>`;
  }).join('');
  const table = open ? `<table class="dist tm-stats rv-turns" id="board-review-turns"><thead><tr><th>Turn</th><th>VP</th><th>Forecast said</th><th>Destroyed</th></tr></thead><tbody>${rows || '<tr><td colspan="4" class="muted">No turn was ended on the tracker.</td></tr>'}</tbody></table>
    <div class="tiny muted">VP: yours–theirs after each player turn (Battle Ready in). Forecast said: your win chance the forecast gave in that turn, and its VP margin (kept by the 📒 prediction record${meta.log ? '' : ': not found for this game'}). Destroyed: the units that player’s turn destroyed.</div>` : '';
  const notes = meta.notes ?? [];
  return `<div class="card tm" id="board-review" data-game="${esc(meta.game ?? '')}" data-result="${o.result ?? ''}" data-margin="${o.margin}" data-lost-me="${o.lostMe}" data-lost-them="${o.lostThem}" data-turns="${(meta.turns ?? []).length}">
    <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap"><span class="small grow">📼 <b>${esc(meta.name || 'This game')}</b>: ${res} <b>${o.score.me}–${o.score.them}</b> VP</span>
      <button class="chip${open ? ' on' : ''}" data-action="board-review-turns" id="board-review-turns-btn" aria-expanded="${open}">Turn by turn</button>
      <button class="chip${meta.luck ? ' on' : ''}" data-action="board-review-luck" id="board-review-luck-btn" aria-expanded="${!!meta.luck}" title="Would other decisions have mattered? The forecast before and after every turn of the game: what the dice did, what the moves did, and what the alternatives you tried would have done">⚖ Luck vs decisions</button></div>
    <div class="tiny" id="board-review-losses">You lost <b>${nfmt(o.lostMe)} pts</b> (${o.unitsMe} unit${o.unitsMe === 1 ? '' : 's'}) · they lost <b>${nfmt(o.lostThem)} pts</b> (${o.unitsThem} unit${o.unitsThem === 1 ? '' : 's'}) · ${nm(first)} went first.</div>
    ${table}
    ${luckHtml(info)}
    ${notes.length ? `<div class="tiny" id="board-review-notes" style="color:var(--warn-ink);margin-top:4px">${notes.map(n => `<div>⚠ ${esc(n)}</div>`).join('')}</div>` : ''}
    <div class="tiny muted" id="board-review-how" style="margin-top:4px">“${esc(REVIEW_NAME)}” is the table at the end of each battle round of the game. Go to a turn and tap <b>⑂ What if…</b> to play it differently: the forecast starts from the real game at that moment (score, units lost, cards scored) and is set against what you did, forecast from the same moment.</div></div>`;
}
/**
 * The alternatives of a review side by side: for each moment they leave the game, what happened from then on, "As
 * played" forecast from then on, and each alternative with its difference from that forecast (the same dice: the gap
 * is the decision, not luck).
 */
function reviewStatsHtml(d, info) {
  const { root, vs, rows, stats } = d, refs = d.refs ?? {}, esc = ctx.esc, { meta } = info;
  const me = meta.me === 'B' ? 'B' : 'A';
  const groups = new Map();
  for (const r of rows) {
    const rp = reviewPath(vs, r.vi);
    if (!rp || rp.root) continue;
    const key = refKey(rp, resolveSteps(vs, r.vi).length - 1);
    if (!groups.has(key)) groups.set(key, { key, rp, rows: [] });
    groups.get(key).rows.push(r);
  }
  if (!groups.size) return '';
  const deaths = reviewDeaths(meta);
  const delta = (v, base, up, k) => {
    if (base == null || v == null) return '';
    const dv = v - base;
    if (Math.abs(dv) < 0.5) return `<span class="d" data-d="${k}">±0</span>`;
    return `<span class="d ${(dv > 0) === up ? 'up' : 'down'}" data-d="${k}">${sgn(dv)}</span>`;
  };
  const cells = (s, b) => `<td><b>${Math.round(s.win * 100)}%</b>${delta(s.win * 100, b && b.win * 100, true, 'win')}</td>
      <td>${sgn(s.margin)}${delta(s.margin, b?.margin, true, 'margin')}</td>
      <td title="8 games in 10: ${nfmt(s.lostMe?.p10 ?? 0)}–${nfmt(s.lostMe?.p90 ?? 0)} pts">${nfmt(s.lostMe?.points ?? 0)}${delta(s.lostMe?.points, b?.lostMe?.points, false, 'lostMe')}</td>
      <td title="8 games in 10: ${nfmt(s.lostThem?.p10 ?? 0)}–${nfmt(s.lostThem?.p90 ?? 0)} pts">${nfmt(s.lostThem?.points ?? 0)}${delta(s.lostThem?.points, b?.lostThem?.points, true, 'lostThem')}</td>`;
  const data = (s) => `data-win="${s.win.toFixed(4)}" data-margin="${s.margin.toFixed(2)}" data-lost-me="${(s.lostMe?.points ?? 0).toFixed(1)}" data-lost-them="${(s.lostThem?.points ?? 0).toFixed(1)}"`;
  const body = [...groups.values()].map(gr => {
    const { rp } = gr, ref = refs[gr.key] ?? null;
    const from = (rp.startRound - 1) * 2 + rp.startTurn;
    const h = outcome(meta, deaths, from);
    const who = rp.side === me ? 'your turn' : 'their turn';
    const head = `<tr class="rv-head"><td colspan="5">From Turn ${rp.startRound}, ${who}${rp.kind === 'chance' ? ' (● chance)' : ''}</td></tr>`;
    const happened = `<tr class="rv-real" data-happened="${esc(gr.key)}" data-margin="${h.margin}" data-lost-me="${h.lostMe}" data-lost-them="${h.lostThem}">
      <td title="What happened in the game from this moment">What happened</td><td>${h.result ? { win: 'won', loss: 'lost', draw: 'draw' }[h.result] : '–'}</td><td>${sgn(h.margin)}</td><td>${nfmt(h.lostMe)}</td><td>${nfmt(h.lostThem)}</td></tr>`;
    const refRow = ref ? `<tr class="ref" data-ref="${esc(gr.key)}" ${data(ref)}><td title="What you did, forecast from this moment">${esc(REVIEW_NAME)} <span class="d">forecast</span></td>${cells(ref, null)}</tr>`
      : `<tr class="ref" data-ref="${esc(gr.key)}"><td>${esc(REVIEW_NAME)} <span class="d">forecast</span></td><td colspan="4" class="muted">…</td></tr>`;
    const alts = gr.rows.map(r => {
      const s = stats[r.vi], on = r.vi === root.v, lab = r.path.at(-1)?.label ?? vs[r.vi].name;
      if (!s) return `<tr data-vi="${r.vi}" data-ref-key="${esc(gr.key)}" class="${on ? 'on' : ''}"><td>${esc(lab)}</td><td colspan="4" class="muted">…</td></tr>`;
      return `<tr data-vi="${r.vi}" data-ref-key="${esc(gr.key)}" ${data(s)} class="${on ? 'on' : ''}"><td title="${esc(choiceLabel(vs, r.vi))}">${esc(lab)}</td>${cells(s, ref)}</tr>`;
    }).join('');
    return head + happened + refRow + alts;
  }).join('');
  const cur = stats[root.v];
  const top = (u) => Object.entries(u ?? {}).filter(([, p]) => p >= 0.05).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, p]) => `${esc(shortName(n))} ${Math.round(p * 100)}%`).join(', ') || 'none likely';
  const curHtml = cur ? `<div class="tiny" id="board-tree-risk" style="margin-top:4px"><b>${esc(choiceLabel(vs, root.v))}</b>: you lose ~${nfmt(cur.lostMe?.points ?? 0)} pts (8 games in 10: ${nfmt(cur.lostMe?.p10 ?? 0)}–${nfmt(cur.lostMe?.p90 ?? 0)}), they lose ~${nfmt(cur.lostThem?.points ?? 0)} (${nfmt(cur.lostThem?.p10 ?? 0)}–${nfmt(cur.lostThem?.p90 ?? 0)}).
    Most likely destroyed: <span id="board-tree-risk-me">yours ${top(cur.unitsMe)}</span> · <span id="board-tree-risk-them">theirs ${top(cur.unitsThem)}</span></div>` : '';
  return `<table class="dist tm-stats rv-stats" id="board-review-stats"><thead><tr><th>Path</th><th>Win</th><th>VP ±</th><th>You lose</th><th>They lose</th></tr></thead><tbody>${body}</tbody></table>
    <div class="tiny muted" id="board-review-stats-note">From that moment to the end of the battle: points lost, and the VP margin at the end. <b>${esc(REVIEW_NAME)} forecast</b> is what you did, forecast from the same moment with the same dice (${nfmt(d.trials ?? 1500)} simulated games): the small figures under each alternative are the difference from it (green is better for you; a few % is the dice). The gap between it and <b>What happened</b> is how the dice and your opponent actually went.</div>${curHtml}`;
}
function treeMapHtml() {
  const rv = reviewInfo();
  const d = treeMapData();
  // (a game under review: its card even before the first alternative)
  if (!d) return rv ? reviewCardHtml(rv) : '';
  const { root, vs, ri, ev, rows, w } = d;
  const esc = ctx.esc;
  const card = rv ? reviewCardHtml(rv) : '';
  // (a review: "As played" is what happened - its row shows the final score, not a forecast)
  const real = rv ? (() => { const o = outcome(rv.meta, reviewDeaths(rv.meta)); return `${o.score.me}–${o.score.them}`; })() : null;
  const steps = new Map(rows.map(r => [r.vi, resolveSteps(vs, r.vi)]));
  const ncol = Math.max(...[...steps.values()].map(s => s.length));
  const rowOf = new Map(rows.map((r, i) => [r.vi, i]));
  const twoLines = rows.some(r => r.path.length > 1);
  const W = 360, X0 = 12, RH = twoLines ? 36 : 30, Y0 = 30, CW = Math.min(30, 150 / Math.max(1, ncol - 1));
  const x = (c) => X0 + c * CW, y = (r) => Y0 + r * RH;
  const LX = x(ncol - 1) + 16, H = y(rows.length - 1) + 16;
  const own = (vi) => [vs[vi].parent != null ? vs[vi].from + 1 : 0, steps.get(vi).length - 1];
  const onPath = pathOwners(vs, root.v);
  const isOn = (vi, c) => { const r = onPath.get(vi); return !!r && c >= r[0] && c <= r[1]; };
  const cur = curIndex();
  const fullSteps = resolveSteps(vs, ri);
  const parts = [];
  // turn names along the top
  for (let c = 0; c < ncol; c++) {
    const nm = [...steps.values()].find(s => s[c])?.[c]?.name;
    parts.push(`<text class="tm-col" x="${x(c)}" y="12" text-anchor="middle">${esc(shortStep(nm, c))}</text>`);
  }
  parts.push(`<text class="tm-col" x="${W - 4}" y="12" text-anchor="end">${Object.keys(w.wins).length ? 'You win' : ''}</text>`);
  // lines: the turns of each path, and where a branch leaves its parent
  for (const r of rows) {
    const vi = r.vi, [s0, s1] = own(vi), yy = y(rowOf.get(vi));
    const fade = r.gone ? ' gone' : '';
    if (vs[vi].parent != null) {
      const pi = vs.findIndex(v => v.id === vs[vi].parent), py = y(rowOf.get(pi)), x1 = x(vs[vi].from), x2 = x(s0), xm = (x1 + x2) / 2;
      parts.push(`<path class="tm-edge${isOn(vi, s0) ? ' on' : ''}${fade}" d="M${x1} ${py} C${xm} ${py} ${xm} ${yy} ${x2} ${yy}"/>`);
    }
    for (let c = s0; c < s1; c++) parts.push(`<line class="tm-edge${isOn(vi, c + 1) ? ' on' : ''}${fade}" x1="${x(c)}" y1="${yy}" x2="${x(c + 1)}" y2="${yy}"/>`);
  }
  // the turns: tap one to put that path, at that turn, on the board
  for (const r of rows) {
    const vi = r.vi, [s0, s1] = own(vi), yy = y(rowOf.get(vi));
    for (let c = s0; c <= s1; c++) {
      const split = vs[vi].splits?.[c] && optionsAt(vs, vi, c).length > 1 ? vs[vi].splits[c] : null;
      const on = isOn(vi, c), here = on && c === cur;
      const cls = `tm-node${on ? ' on' : ''}${r.gone ? ' gone' : ''}`;
      const shape = split?.kind === 'chance' ? `<circle class="${cls}" cx="${x(c)}" cy="${yy}" r="6"/>`
        : split ? `<rect class="${cls}" x="${x(c) - 5}" y="${yy - 5}" width="10" height="10" transform="rotate(45 ${x(c)} ${yy})"/>`
          : `<circle class="${cls}" cx="${x(c)}" cy="${yy}" r="4"/>`;
      parts.push(`<g class="tm-go" data-action="board-tree-go" data-vid="${esc(vs[vi].id)}" data-i="${c}" role="button" aria-label="${esc(choiceLabel(vs, vi))}, ${esc(steps.get(vi)[c]?.name ?? '')}">
        <circle cx="${x(c)}" cy="${yy}" r="${Math.max(10, CW / 2)}" fill="transparent"/>${here ? `<circle class="tm-here" cx="${x(c)}" cy="${yy}" r="9"/>` : ''}${shape}</g>`);
    }
  }
  // one label per path: the last choice on the way there, its chance, the win chance; tap it to show that path
  for (const r of rows) {
    const vi = r.vi, yy = y(rowOf.get(vi)), last = r.path.at(-1);
    const on = vi === root.v;
    const lab = last?.label ?? vs[vi].name;
    const room = Math.max(6, Math.floor((W - LX - 46) / 6.6));
    const txt = lab.length > room ? `${lab.slice(0, room - 1)}…` : lab;
    const chance = r.path.some(c => c.kind === 'chance' && !c.hit) && !r.gone ? ` <tspan class="tm-p">${Math.round(r.reach * 100)}%</tspan>` : '';
    const mark = rv || r.gone ? '' : r.path.length && r.path.every(c => c.hit || c.kind !== 'chance' && !c.open) && r.path.some(c => c.hit) ? '✓ ' : r.onBest ? '★ ' : '';
    const wv = w.wins[vi], isReal = real != null && vi === ri;
    parts.push(`<g class="tm-row${on ? ' on' : ''}${r.gone ? ' gone' : ''}" data-action="board-tree-go" data-vid="${esc(vs[vi].id)}" data-i="-1" role="button" aria-label="Show ${esc(choiceLabel(vs, vi))}">
      <rect x="${LX - 6}" y="${yy - RH / 2 + 2}" width="${W - LX + 6}" height="${RH - 4}" rx="6" class="tm-hit"/>
      <text class="tm-lab" x="${LX}" y="${yy + (r.path.length > 1 ? 0 : 4)}">${mark}${esc(txt)}${chance}</text>${r.path.length > 1 ? `<text class="tm-sub" x="${LX}" y="${yy + 12}">after ${esc(r.path.slice(0, -1).map(c => c.label).join(' ▸ ').slice(0, room + 8))}</text>` : ''}
      <text class="tm-win" x="${W - 6}" y="${yy + 4}" text-anchor="end">${isReal ? esc(real) : wv == null ? (w.busy ? '…' : '') : `${Math.round(wv * 100)}%`}</text></g>`);
  }
  const svg = `<svg class="tm-svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="The branches of this plan: turns left to right, one row per path">${parts.join('')}</svg>`;
  // the plan's worth, the best decision now; or work the win chances out
  // (a review: "As played" itself is not forecast; the forecasts of it its alternatives are set against are)
  const refsMissing = rv ? rows.some(r => { const rp = reviewPath(vs, r.vi); return rp && !rp.root && d.refs[refKey(rp, resolveSteps(vs, r.vi).length - 1)] == null; }) : false;
  const missing = rows.some(r => w.wins[r.vi] == null && !(rv && r.vi === ri)) || refsMissing;
  const top = ev.split && !ev.split.chosen && ev.split.kind === 'decision' && ev.best ? ev.options.find(o => o.id === ev.best) : null;
  const evWin = scoreOf(ev.value);
  const head = rv ? 'what you did, and what else you could have done' : evWin != null ? `You win <b>${Math.round(evWin * 100)}%${ev.partial ? '*' : ''}</b>${top ? ` · best now: <b>${esc(top.label)}</b>` : ''}` : 'Win chance of each path:';
  const act = w.table ? '<span class="tiny muted">(not worked out in table mode)</span>'
    : w.busy ? '<span class="tiny muted" id="board-tree-busy">working out…</span>'
      : missing ? `<button class="chip" data-action="board-tree-forecast" id="board-tree-forecast">⚡ Work out ${rv ? 'the alternatives' : 'win chances'}</button>` : '';
  // compare: another path's units at this turn, as ghost bases on the board
  const cmpId = boardState().cmp;
  const others = rows.filter(r => r.vi !== root.v);
  const cmpSel = `<select class="sel" data-input="board-cmp" id="board-cmp" aria-label="Compare with another path"><option value="">Compare with…</option>${others.map(r => `<option value="${esc(vs[r.vi].id)}" ${vs[r.vi].id === cmpId ? 'selected' : ''}>${esc(choiceLabel(vs, r.vi))}</option>`).join('')}</select>`;
  const diff = compareInfo();
  const shut = !!boardState().tmHide;
  const fold = `<button class="icon-btn" data-action="board-tree-fold" id="board-tree-fold" aria-expanded="${!shut}" aria-label="${shut ? 'Show' : 'Hide'} the branch map">${shut ? '▸' : '▾'}</button>`;
  if (shut) {
    return `${card}<div class="card tm" id="board-treemap" data-shut="1"><div class="row" style="gap:6px;align-items:center">${fold}<span class="small grow">⑂ On the board: <b>${esc(choiceLabel(vs, root.v))}</b>${evWin != null ? ` · you win ${Math.round(evWin * 100)}%` : ''}</span></div>
      ${diff ? `<div class="tiny" id="board-cmp-info" style="margin-top:4px">${diff}</div>` : ''}</div>`;
  }
  return `${card}<div class="card tm" id="board-treemap"${rv ? ' data-review="1"' : ''}>
    <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap">${fold}<span class="small grow">⑂ <b>${esc(vs[ri].name)}</b>: ${head}</span>${act}</div>
    ${svg}
    <div class="tiny muted">Tap a turn to see it · ◆ your decision · ● chance${rv ? ` · “${esc(vs[ri].name)}”: the final score` : ' · ★ best · % = chance to get there'}</div>
    ${rv ? reviewStatsHtml(d, rv) : treeStatsHtml(d)}
    <div class="row" style="gap:6px;margin-top:6px;align-items:center">${cmpSel}</div>
    ${diff ? `<div class="tiny" id="board-cmp-info" style="margin-top:4px">${diff}</div>` : ''}</div>`;
}

/** The path picked under "Compare with…": its units at the turn on screen (or its last turn). On the live table with
 *  📐 vs plan on (1.194.0): my units where the plan behind the table has them at the end of the round on screen. */
function compareTokens() {
  const root = planRoot(), id = boardState().cmp;
  if (root && livePlan()) {
    const src = boardState().vsPlan ? liveSource() : null;
    if (!src) return null;
    const at = Math.min(curIndex(), src.steps.length - 1), all = src.steps[at]?.tokens ?? {}, me = ctx.me?.() ?? 'A';
    const mine = Object.fromEntries(Object.entries(all).filter(([tk]) => tk.startsWith(`${me}:`)));
    return { k: -1, vsPlan: true, name: `your plan “${src.v.name}”`, label: src.v.name, step: `${at === 0 ? 'deployment' : `the end of ${src.steps[at]?.name ?? ''}`}${at < curIndex() ? ' (the plan’s last step)' : ''}`, tokens: positioned(mine), embarked: embarkedIn(mine), side: me };
  }
  // 👻 another layout's plan, moved here by objective role (my units)
  const gk = boardState().layGhost, gsrc = root && gk && gk !== planKey() ? boardState().plans?.[gk] : null, gl = gsrc ? layoutOfKey(gk) : null, here = currentLayout();
  if (gsrc && gl && here) {
    const vs = gsrc.variants ?? [], gi = vs[gsrc.v ?? 0] && !vs[gsrc.v ?? 0].live ? gsrc.v ?? 0 : Math.max(0, vs.findIndex(v => !v.live));
    const st = resolveSteps(vs, gi), at = Math.min(curIndex(), st.length - 1), me = meSide();
    const moved = carryTokens(st[at]?.tokens ?? {}, gl, here, { zoneA: zoneOf('A'), deploy: at === 0, radius: unitRadius, models: unitShape }).tokens;
    for (const tk of Object.keys(moved)) if (!tk.startsWith(`${me}:`)) delete moved[tk];
    return { k: -1, layGhost: true, name: `your plan on ${layoutWithMission(gl)}`, label: gl.id, step: `${at === 0 ? 'deployment' : `the end of ${st[at]?.name ?? ''}`}, moved here by objective role`, tokens: positioned(moved), embarked: embarkedIn(moved), side: me };
  }
  if (!root || !id) return null;
  const k = root.variants.findIndex(v => v.id === id);
  if (k < 0 || k === root.v || rootOf(root.variants, k) !== rootOf(root.variants, root.v)) return null;
  const st = resolveSteps(root.variants, k);
  const at = Math.min(curIndex(), st.length - 1);
  const all = st[at]?.tokens ?? {};
  return { k, name: choiceLabel(root.variants, k), label: root.variants[k].branch?.label ?? root.variants[k].name, step: st[at]?.name ?? '', tokens: positioned(all), embarked: embarkedIn(all) };
}
const GHOST_MIN = 0.25; // inches: a unit nearer than this to where it is in the other path is "in the same place"
/** Tokens with a position (embarked units left out). */
const positioned = (tokens) => Object.fromEntries(Object.entries(tokens ?? {}).filter(([, p]) => !p?.in));
function compareInfo() {
  const c = compareTokens();
  if (!c) return '';
  const esc = ctx.esc, onSide = ([tk]) => !c.side || tk.startsWith(`${c.side}:`);
  const mine = Object.fromEntries(Object.entries(positioned(stepTokens())).filter(onSide)), myEmb = embarkedIn(stepTokens()), lines = [];
  const name = (tk) => { const [s, k] = tk.split(':'); return unitInfo(s, k)?.cu.name ?? tk; };
  for (const tk of new Set([...Object.keys(mine), ...Object.keys(c.tokens)])) {
    const a = mine[tk], g = c.tokens[tk];
    if (a && g) { const dd = Math.hypot(a.x - g.x, a.y - g.y); if (dd > GHOST_MIN) lines.push(`${esc(name(tk))} ${dd.toFixed(1)}" away`); }
    else if (a) lines.push(c.embarked.has(tk) ? `${esc(name(tk))} is in a transport there` : `${esc(name(tk))} is not on the board there`);
    else lines.push(myEmb.has(tk) ? `${esc(name(tk))} is in a transport here` : `${esc(name(tk))} is only on the board there`);
  }
  return `Dashed bases: <b>${esc(c.name)}</b> at ${esc(c.step)}. ${lines.length ? lines.join(' · ') : c.vsPlan || c.layGhost ? 'Every unit of yours is where that plan has it.' : 'Every unit is in the same place.'}`;
}
function ghostSvg() {
  const c = compareTokens();
  if (!c) return '';
  const mine = Object.fromEntries(Object.entries(positioned(stepTokens())).filter(([tk]) => !c.side || tk.startsWith(`${c.side}:`)));
  const out = [`<g id="board-ghosts" pointer-events="none"${c.vsPlan ? ' data-vs-plan="1"' : ''}${c.layGhost ? ` data-lay-ghost="${ctx.esc(c.label)}"` : ''}>`];
  for (const [tk, g] of Object.entries(c.tokens)) {
    const [side, key] = tk.split(':');
    const u = unitInfo(side, key);
    if (!u) continue;
    const a = mine[tk];
    if (a && Math.hypot(a.x - g.x, a.y - g.y) <= GHOST_MIN) continue;
    if (a) out.push(`<line x1="${f2(a.x)}" y1="${f2(a.y)}" x2="${f2(g.x)}" y2="${f2(g.y)}" stroke="${C[side]}" stroke-width="0.18" stroke-dasharray="0.6 0.4" opacity="0.8"/>`);
    out.push(`<g data-ghost="${tk}" transform="translate(${f2(g.x)},${f2(g.y)})" opacity="0.85">${tokenModels(u, g).map(m => shapeSvg(m.fp, m.dx, m.dy, 'none', C[side], 0.16, m.rot)).join('').replaceAll('stroke-width="0.16"', 'stroke-width="0.16" stroke-dasharray="0.45 0.3"')}</g>`);
  }
  // a unit that is gone in the other path: a dashed cross over it
  for (const tk of Object.keys(mine)) {
    if (c.tokens[tk] || c.embarked.has(tk)) continue;
    const a = mine[tk];
    out.push(`<g data-ghost-gone="${tk}" stroke="#c0392b" stroke-width="0.25" stroke-dasharray="0.5 0.3"><line x1="${f2(a.x - 1.6)}" y1="${f2(a.y - 1.6)}" x2="${f2(a.x + 1.6)}" y2="${f2(a.y + 1.6)}"/><line x1="${f2(a.x + 1.6)}" y1="${f2(a.y - 1.6)}" x2="${f2(a.x - 1.6)}" y2="${f2(a.y + 1.6)}"/></g>`);
  }
  out.push('</g>');
  return out.join('');
}

// Going first / going second: the first turn is a roll-off AFTER both armies are deployed (Event Companion,
// "Determine first turn: roll off, the winner takes the first turn"), so the two versions of a plan share
// their deployment and differ from Turn 1 on. variant.when: 'first' | 'second' (from my side of the table).
const deployKey = (vv) => JSON.stringify(Object.entries(vv.steps?.[0]?.tokens ?? {}).map(([tk, t]) => [tk, Math.round(t.x * 10), Math.round(t.y * 10), Math.round(t.rot ?? 0), t.per ?? 0, t.in ?? null, t.gap ?? null]).sort());
function splitNote() {
  const root = planRoot();
  const f = root?.variants.find(v => v.when === 'first'), s = root?.variants.find(v => v.when === 'second');
  if (!f || !s) return '';
  const same = deployKey(f) === deployKey(s);
  return `<div class="tiny ${same ? 'muted' : ''}" id="board-split-note" data-same="${same ? 1 : 0}" style="flex-basis:100%;${same ? '' : 'color:var(--warn-ink)'}">${same
    ? `“${ctx.esc(f.name)}” and “${ctx.esc(s.name)}” start from the same deployment: you deploy before the roll-off for the first turn. Plan Turn 1 onwards in each; Mission compares them.`
    : `⚠ The deployment differs between “${ctx.esc(f.name)}” and “${ctx.esc(s.name)}”, but you deploy before the roll-off for the first turn. <button class="btn ghost" data-action="board-plan-sync-deploy" id="board-plan-sync">Use this deployment in both</button>`}</div>`;
}

let lastCorners = null;     // { taps, sw, sh, turn } of the last photo taken in this session
// one table photo per plan step (the first plan keeps the original keys)
function photoKey() {
  const root = planRoot(), p = plan();
  return p ? (root.v ? `${planKey()}#v${root.v}#${curIndex()}` : `${planKey()}#${curIndex()}`) : null;
}
function currentPhoto() {
  return photoFor(photoKey(), BOARD, () => { refreshBoard(); });
}
// how much of the map to draw over a photo
const MAP_OVER_PHOTO = { photo: 0, both: 0.45, map: 1 };

// ---- A battle round by player turn. A plan keeps one step per battle round (the table at the END of the round:
// models left, reserves and the forecast all count in rounds). A unit only moves in its own player's turn, so the
// table after the FIRST player's turn of round r needs no data of its own: the first player's units as in step r,
// the other player's units still as in step r - 1. boardState().half shows that; a unit moved there is moved in
// the step it belongs to (the first player's in this round's, the other player's in the round before).
/** Who has the first turn of each round, for the plan on screen: its going-first / going-second tag, the game on the tracker, or the choice made here. */
function firstOf() {
  const p = plan(), me = ctx.state.armies[ctx.me?.()] ? ctx.me() : 'A';
  const root = planRoot(), top = root ? root.variants[rootOf(root.variants, root.v)] : null;
  const when = p?.when ?? top?.when;
  // (a game under review: who went first in that game, whatever is on the tracker now)
  if (top?.review) return top.review.first ?? top.first ?? null;
  return when ? (when === 'first' ? me : otherSide(me)) : gameNow().first ?? p?.first ?? top?.first ?? null;
}
/** Can this step be looked at by player turn? (not the deployment, a drop drill, or the table now of the live table) */
function halfCan() { const p = plan(), i = curIndex(); return !!p && i >= 1 && !p.drill && !(p.live && i === curSteps().length - 1); }
const halfOn = () => !!boardState().byTurn && !!boardState().half && halfCan() && !!firstOf();
function halfTokens(end, prev, F) {
  const src = (tk) => (String(tk).startsWith(`${F}:`) ? end : prev);
  return new Proxy({}, {
    get: (_, tk) => (typeof tk === 'string' ? src(tk)[tk] : undefined),
    set: (_, tk, v) => { src(tk)[tk] = v; return true; },
    deleteProperty: (_, tk) => { delete src(tk)[tk]; return true; },
    has: (_, tk) => typeof tk === 'string' && tk in src(tk),
    ownKeys: () => [...Object.keys(end).filter(tk => tk.startsWith(`${F}:`)), ...Object.keys(prev).filter(tk => !tk.startsWith(`${F}:`))],
    getOwnPropertyDescriptor: (_, tk) => (typeof tk === 'string' && tk in src(tk) ? { value: src(tk)[tk], writable: true, enumerable: true, configurable: true } : undefined),
  });
}
function stepTokens() {
  const steps = curSteps(), i = curIndex(), st = steps[i];
  if (!st) return {};
  st.tokens ??= {};
  return halfOn() ? halfTokens(st.tokens, (steps[i - 1].tokens ??= {}), firstOf()) : st.tokens;
}
/**
 * The turn chips. By battle round: Deploy, Turn 1, Turn 2... With "By player turn" on and the first player known:
 * each round is a pair, the first player's turn and the other player's (the end of the round), in that order and
 * in the players' colours - "2 A | B" - so a tap picks the round and the player turn at once.
 */
function stepChipsHtml() {
  const esc = ctx.esc, steps = curSteps(), cur = curIndex(), p = plan(), b = boardState();
  const plain = (s, i) => `<button class="chip ${i === cur ? 'on' : ''}" data-action="board-step" data-i="${i}">${esc(s.name)}</button>`;
  const F = b.byTurn && !p.drill ? firstOf() : null;
  if (!F) return steps.map(plain).join('');
  const S = otherSide(F), on = halfOn();
  const nm = (X) => esc(ctx.state.armies[X]?.faction ?? X), ink = (X) => `var(--side-${X.toLowerCase()}-ink)`;
  return steps.map((s, i) => {
    if (i < 1) return plain(s, i);
    // (the table now of the live table is one position: it follows the game, not a plan of two halves)
    if (p.live && i === steps.length - 1) return `<button class="chip ${i === cur ? 'on' : ''}" data-action="board-step" data-i="${i}" id="board-turn-now">${i} · now</button>`;
    const half = (h, X) => `<button class="chip pt ${i === cur && on === !!h ? 'on' : ''}" data-action="board-half-pick" data-i="${i}" data-h="${h}" data-side="${X}" aria-pressed="${i === cur && on === !!h}" aria-label="Battle round ${i}, after ${nm(X)} has moved${h ? '' : ' (the end of the round)'}" title="Round ${i}: after ${nm(X)} has moved${h ? '' : ' (the end of the round)'}"><b style="color:${ink(X)}">${X}</b></button>`;
    return `<span class="pt-pair" data-round="${i}"><span class="pt-n">${i}</span>${half(1, F)}${half(0, S)}</span>`;
  }).join('');
}
/** Under the chips with "By player turn" on: who has the first turn (asked when the plan does not know), or what is on the board, with ◀ ▶. */
function halfRowHtml() {
  const p = plan(), esc = ctx.esc;
  if (!p || p.drill || curSteps().length < 2 || !boardState().byTurn) return '';
  const F = firstOf(), i = curIndex(), n = curSteps().length;
  const nm = (X) => `<b style="color:var(--side-${X.toLowerCase()}-ink)">${esc(ctx.state.armies[X]?.faction ?? X)}</b>`;
  if (!F) return `<div class="row tiny" id="board-half-row" data-first="" style="gap:6px;align-items:center;flex-wrap:wrap;margin-top:6px"><span class="muted">By player turn: who has the first turn?</span>
    ${['A', 'B'].map(X => `<button class="chip" data-action="board-half-first" data-value="${X}">${esc(ctx.state.armies[X]?.faction ?? X)}</button>`).join('')}</div>`;
  const S = otherSide(F), on = halfOn();
  // (a position in player turns: 2 per round from Turn 1 on; the deployment is 0)
  const pos = i < 1 ? 0 : 2 * i - (on ? 1 : 0), last = 2 * (n - 1) - (p.live ? 1 : 0);
  const what = i < 1 ? 'Deployment' : p.live && i === n - 1 ? `Round ${i}: the table now` : on ? `Round ${i}, after ${nm(F)} has moved · ${nm(S)} still stands where ${i > 1 ? `round ${i - 1}` : 'deployment'} left it` : `Round ${i}, after ${nm(S)} has moved too (the end of the round)`;
  return `<div class="row tiny" id="board-half-row" data-first="${F}" data-half="${on ? 1 : 0}" data-pos="${pos}" style="gap:6px;align-items:center;margin-top:6px">
    <button class="icon-btn" data-action="board-half-go" data-d="-1" id="board-half-prev" aria-label="The player turn before" ${pos <= 0 ? 'disabled' : ''}>◀</button>
    <button class="icon-btn" data-action="board-half-go" data-d="1" id="board-half-next" aria-label="The next player turn" ${pos >= last ? 'disabled' : ''}>▶</button>
    <span class="grow" id="board-half-note">${what}</span></div>`;
}

// ---------------------------------------------------------------------------
// Units on the board

const unitCache = new Map();
/**
 * A unit on the board as of a plan step (models left by that step's battle round: Deploy 0, Turn N = N).
 * rc: the models lost of a review path (1.226.0, lossCtx: the game's own record, not the tracker's; on a branch, only
 * what was lost before the forecast of that branch starts). Left out: the plan on screen's (screenState).
 */
function unitInfo(side, key, round, rc) {
  if (round === undefined) { const s = screenState(); round = s.cur; if (rc === undefined) rc = s.rc; }
  const army = ctx.state.armies[side];
  const cu = army?.units.find(u => u.key === key);
  if (!cu) return null;
  if (rc?.cap) round = Math.min(round, rc.cap[side] ?? round);
  const hulls = hullSizes(), mine = cu.members.map(m => hulls[m.dcUnit.name]).filter(Boolean);
  // models left (the game on the tracker): the board shows the models that are left
  // (a review: the models lost in that game, kept with it - not whatever game is on the tracker now)
  const gl = (rc ? ctx.groupsLeft?.(side, cu, round, rc.log) : ctx.groupsLeft?.(side, cu, round)) ?? [];
  const aliveOf = new Map();
  for (const g of gl) aliveOf.set(g.member, (aliveOf.get(g.member) ?? 0) + g.left);
  const lostSig = gl.some(g => g.left < g.count || (g.wl ?? g.W) < g.W) ? gl.map(g => `${g.left}/${g.wl ?? ''}`).join(',') : '';
  // wounds: what the unit started with, and what it has now (models lost, and the wounds one damaged model has lost)
  const wTot = gl.reduce((a, g) => a + g.count * (g.W || 1), 0), wNow = gl.reduce((a, g) => a + g.left * (g.W || 1) - (g.left > 0 && g.wl != null && g.wl < g.W ? g.W - g.wl : 0), 0);
  const ck = `${side}|${key}|${cu.name}|${cu.models}|${(army.roster?.detachments ?? []).map(d => d?.ref?.id).join(',')}|${JSON.stringify(mine)}|${lostSig}`;
  if (!unitCache.has(ck)) {
    const bu = boardUnit(cu, army);
    const total = bu.members.reduce((a, m) => a + m.count, 0);
    if (lostSig) bu.members = bu.members.map((m, i) => ({ ...m, count: aliveOf.get(cu.members[i].index) ?? m.count })).filter(m => m.count > 0);
    const left = bu.members.reduce((a, m) => a + m.count, 0);
    // a hull size you measured replaces the rough one (length across the token, width down it)
    for (const m of bu.members) { const h = hulls[m.label]; if (h && m.fp.approx && m.fp.shape === 'rect') m.fp = { shape: 'rect', hw: h.l / 2, hh: h.w / 2, measured: true }; }
    // Objective Control: each model's OC (datasheet), summed over the unit
    const oc = bu.members.reduce((a, m) => a + (m.oc || 0) * m.count, 0);
    unitCache.set(ck, { cu, ...bu, oc, left, total, wTot, wNow, dead: left === 0, models: left ? coherentFormation(bu.members) : [], formations: new Map() });
  }
  const u = unitCache.get(ck);
  // (a review: a unit ticked destroyed on the tracker with no models-lost record is gone from the round it went in)
  const dr = rc?.dead?.[`${side}:${key}`];
  if (dr != null && dr <= round && !u.dead) return { ...u, left: 0, dead: true, models: [] };
  return u;
}
/** The models-lost context of a review path (reviewPath): its own record, and on a branch the rounds that count. */
function lossCtx(rp) {
  return rp ? { log: rp.meta.lossLog ?? { A: {}, B: {} }, dead: rp.meta.dead ?? {}, cap: rp.root ? null : rp.cap } : null;
}
/** The step on screen and its models-lost context (one planRoot for both: unitInfo runs for every token). */
function screenState() {
  const root = planRoot();
  if (!root) return { cur: 0, rc: null };
  const vi = Math.min(root.v, root.variants.length - 1), p = root.variants[vi];
  const n = resolveSteps(root.variants, vi).length;
  return { cur: p ? Math.min(p.cur ?? 0, Math.max(0, n - 1)) : 0, rc: lossCtx(reviewPath(root.variants, vi)) };
}

// a placed unit's models: its formation width (models per row) and facing
function tokenModels(u, pos) {
  // in coherency by default (03.03); a row width the player chose is kept, only the spacing closes up
  // pos.gap: the space between bases the player chose (inches; none = the widest coherent up to 1")
  const per = pos.per ?? 5, gap = Number.isFinite(pos.gap) ? pos.gap : null;
  const fk = `${per}${pos.per != null ? 'k' : ''}${gap != null ? `g${gap}` : ''}`;
  if (!u.formations.has(fk)) {
    u.formations.set(fk, gap != null ? formation(u.members, { gap, perRow: Math.min(per, u.members.reduce((n, m) => n + m.count, 0)) })
      : coherentFormation(u.members, { perRow: per, keepRows: pos.per != null }));
  }
  const base = u.formations.get(fk);
  const out = pos.rot ? rotateFormation(base, pos.rot) : base;
  // models moved one by one (pos.mo: { index: [dx, dy] } from the unit's centre, facing included): the rest stay
  // in formation. Moving the whole unit keeps their spacing.
  return pos.mo ? out.map((m, i) => (pos.mo[i] ? { ...m, dx: pos.mo[i][0], dy: pos.mo[i][1] } : m)) : out;
}

// ---- transports: an embarked unit is { in: transportTk } in the step's tokens (no position: it moves with the
// transport and is not on the battlefield — it controls no objective, it cannot be seen). Its transport must be on
// the board in that step, else the unit counts as not placed.
/** Embarked units of these tokens: Map passengerTk -> transportTk (only while the transport is on the board). */
function embarkedIn(tokens) {
  const out = new Map();
  for (const [tk, pos] of Object.entries(tokens ?? {})) if (pos?.in && tokens[pos.in] && !tokens[pos.in].in) out.set(tk, pos.in);
  return out;
}
/** The passengers of transport `ttk` in this step, with the spaces each takes. */
function passengersOf(ttk, tokens = stepTokens()) {
  const t = unitInfo(...ttk.split(':')), tr = t && transportOf(t.cu);
  return [...embarkedIn(tokens)].filter(([, x]) => x === ttk).map(([tk]) => {
    const u = unitInfo(...tk.split(':'));
    return { tk, name: u?.cu.name ?? tk, spaces: tr && u ? passengerCheck(tr, u.cu).spaces : 0 };
  });
}

function placed() { return placedIn(stepTokens()); }
/** The units on the board in a step's tokens (embarked and destroyed ones left out). */
function placedIn(tokens) {
  const out = [];
  for (const [tk, pos] of Object.entries(tokens ?? {})) {
    if (pos?.in) continue; // embarked
    const [side, key] = tk.split(':');
    const u = unitInfo(side, key);
    if (u && !u.dead) out.push({ tk, side, key, x: pos.x, y: pos.y, rot: pos.rot ?? 0, per: pos.per ?? 5, gap: Number.isFinite(pos.gap) ? pos.gap : null, models: tokenModels(u, pos), u });
  }
  return out;
}

// ---- drop-order drill (droporder.mjs): a plan of its own whose Deploy step is set up one unit at a time,
// alternating from the Defender. plan().drill = { first, log: [{ X, tk }], res: [tk] } (res = strategic reserves).
const isTitanic = (side, key) => (unitInfo(side, key)?.cu.keywords ?? []).some(k => /^TITANIC$/i.test(k));
function drillInfo() {
  const p = plan();
  if (!p?.drill || curIndex() !== 0) return null;
  const toks = stepTokens(), emb = embarkedIn(toks), res = new Set(p.drill.res ?? []);
  const totals = { A: 0, B: 0 };
  for (const side of ['A', 'B']) for (const u of ctx.state.armies[side]?.units ?? []) {
    const tk = `${side}:${u.key}`;
    if (!res.has(tk) && !emb.has(tk)) totals[side]++;
  }
  const log = (p.drill.log ?? []).filter(e => toks[e.tk] && !emb.has(e.tk) && !res.has(e.tk));
  const s = dropState(p.drill.first, totals, log, (tk) => isTitanic(...tk.split(':')));
  return { d: p.drill, s, log, res, emb, toks };
}
function drillHtml(di) {
  const esc = ctx.esc, st = ctx.state, { s, log, res } = di, X = s.next;
  const Y = (P) => (P === 'A' ? 'B' : 'A');
  const unitBtns = X ? st.armies[X].units.filter(u => !di.toks[`${X}:${u.key}`] && !res.has(`${X}:${u.key}`)).map(u => {
    const tk = `${X}:${u.key}`, ti = isTitanic(X, u.key);
    return `<span class="drill-u"><button class="chip" data-action="board-place" data-side="${X}" data-key="${esc(u.key)}" style="border-color:${C[X]}">＋ ${esc(u.name)}${ti ? ' <span class="tiny">(TITANIC: skip your next drop)</span>' : ''}</button><button class="icon-btn" data-action="board-drill-res" data-tk="${esc(tk)}" aria-label="Put ${esc(u.name)} in reserves" title="Strategic reserves: not set up">⤓</button></span>`;
  }).join('') : '';
  const resList = [...res].map(tk => { const [sd, k] = tk.split(':'); const u = unitInfo(sd, k); return u ? `<button class="chip" data-action="board-drill-res" data-tk="${esc(tk)}" style="border-color:${C[sd]}">↩ ${esc(u.cu.name)}</button>` : ''; }).join('');
  const nameOf = (tk) => { const [sd, k] = tk.split(':'); return unitInfo(sd, k)?.cu.name ?? tk; };
  const ahead = s.finishesFirst ? `${s.finishesFirst} finishes first${s.lastRun ? `; then ${s.lastRun.side} sets up its last ${s.lastRun.n} knowing where all of ${Y(s.lastRun.side)} is` : ''}.` : '';
  return `<div class="card drill" id="board-drill" style="margin-top:6px;border-color:${X ? C[X] : 'var(--line)'}">
    <div class="row" style="gap:6px;align-items:center"><span class="grow" id="board-drill-turn">${X
      ? `🎯 Drop ${log.length + 1}: <b style="color:${C[X]}">${X}</b> (${esc(st.armies[X].faction)}) sets up a unit`
      : '✓ Every unit is set up'}</span>
      ${log.length ? '<button class="chip" data-action="board-drill-undo" id="board-drill-undo">↶ Undo</button>' : ''}
      <button class="chip" data-action="board-drill-end" id="board-drill-end" title="Stop the drill; the set-up stays as a plan">End drill</button></div>
    <div class="tiny muted" id="board-drill-left" style="margin-top:2px">Units still to set up: A ${s.left.A} · B ${s.left.B}. ${esc(ahead)}</div>
    ${X ? `<div class="unit-strip drill-tray ${ctx.wide?.() ? 'wrap' : ''}" id="board-drill-tray">${unitBtns}</div>` : ''}
    ${resList ? `<div class="row tiny" style="margin-top:6px;gap:4px;flex-wrap:wrap;align-items:center" id="board-drill-res"><span class="muted">In reserves (not set up):</span>${resList}</div>` : ''}
    ${log.length ? `<details class="tiny" style="margin-top:6px" id="board-drill-log"><summary>Order so far (${log.length})</summary><ol style="margin:4px 0 0 18px;padding:0">${log.map(e => `<li><b style="color:${C[e.X]}">${e.X}</b> ${esc(nameOf(e.tk))}</li>`).join('')}</ol></details>` : ''}
    <details class="tiny muted" style="margin-top:4px"><summary>How the drops work</summary>Players set up one unit at a time, starting with the Defender; a TITANIC unit makes its player skip their next turn to set up; once one player is done the other sets up the rest. Units in reserves (⤓) and units embarked in a transport are not set up on their own.</details>
  </div>`;
}

// ---- Scout moves (24.31 / 24.32), planned on the Deploy step: pos.scout = { x, y } is where the unit ends its
// Scout move (drawn as a dashed ghost you can drag); the unit itself stays at its deployment position. Turn 1
// starts from the Scout position. A DEDICATED TRANSPORT whose passengers all have Scouts can make one too.
function scoutDist(side, key, toks = stepTokens()) {
  const u = unitInfo(side, key);
  if (!u) return 0;
  if (u.flags?.scouts) return u.flags.scouts;
  if (!(u.cu.keywords ?? []).some(k => /^DEDICATED TRANSPORT$/i.test(k))) return 0;
  const inside = [...embarkedIn(toks)].filter(([, x]) => x === `${side}:${key}`).map(([tk]) => unitInfo(...tk.split(':'))?.flags?.scouts ?? 0);
  return inside.length && inside.every(n => n > 0) ? Math.min(...inside) : 0;
}
function myZone(side) {
  const l = currentLayout();
  return (l && DEPLOYMENTS[l.deployment]?.zones.find(z => z.player === zoneOf(side))?.poly) ?? null;
}
/** Every planned Scout move in the Deploy step: [{ tk, side, name, X, moved, msgs }]. Enemies are checked where they
 * end up after their own Scout moves (players alternate them). */
function scoutMoves() {
  if (curIndex() !== 0) return [];
  const toks = placed(), raw = stepTokens(), out = [];
  const after = (t) => (raw[t.tk]?.scout ? { ...t, x: raw[t.tk].scout.x, y: raw[t.tk].scout.y } : t);
  for (const t of toks) {
    const sc = raw[t.tk]?.scout;
    if (!sc) continue;
    const X = scoutDist(t.side, t.key);
    const chk = scoutCheck({ X, from: t, to: { ...t, x: sc.x, y: sc.y } }, { myDZ: myZone(t.side), enemies: toks.filter(o => o.side !== t.side).map(after) });
    if (!X) chk.msgs.unshift('has no Scouts ability (24.31)');
    out.push({ tk: t.tk, side: t.side, name: t.u.cu.name, X, ...chk });
  }
  return out;
}
function scoutSvg() {
  const mv = scoutMoves();
  if (!mv.length) return '';
  const raw = stepTokens(), out = ['<g id="board-scouts">'];
  for (const s of mv) {
    const pos = raw[s.tk], u = unitInfo(...s.tk.split(':')), sc = pos.scout, bad = s.msgs.length > 0;
    const col = bad ? '#c0392b' : C[s.side];
    out.push(`<line x1="${f2(pos.x)}" y1="${f2(pos.y)}" x2="${f2(sc.x)}" y2="${f2(sc.y)}" stroke="${col}" stroke-width="0.22" stroke-dasharray="0.7 0.4" pointer-events="none"/>`);
    const ms = tokenModels(u, pos), ext = ms.reduce((a, m) => { const h = halfBase(m.fp); return { x0: Math.min(a.x0, m.dx - h.hx), x1: Math.max(a.x1, m.dx + h.hx), y0: Math.min(a.y0, m.dy - h.hy), y1: Math.max(a.y1, m.dy + h.hy) }; }, { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity });
    out.push(`<g data-scout="${s.tk}" data-ok="${bad ? 0 : 1}" transform="translate(${f2(sc.x)},${f2(sc.y)})" opacity="0.9" style="cursor:grab">`
      // grab area over the whole formation (as for a unit)
      + `<rect class="scout-grab" x="${f2(ext.x0 - 0.4)}" y="${f2(ext.y0 - 0.4)}" width="${f2(ext.x1 - ext.x0 + 0.8)}" height="${f2(ext.y1 - ext.y0 + 0.8)}" fill="${C[s.side]}" fill-opacity="0.04"/>`
      + tokenModels(u, pos).map(m => shapeSvg(m.fp, m.dx, m.dy, C[s.side], col, 0.2, m.rot)).join('').replaceAll('stroke-width="0.2"', 'stroke-width="0.2" stroke-dasharray="0.4 0.25" fill-opacity="0.18"')
      + `<text x="0" y="${f2(-1.9)}" font-size="0.9" text-anchor="middle" fill="${col}" stroke="#ffffff" stroke-width="0.3" paint-order="stroke" font-family="system-ui,sans-serif" font-weight="700" pointer-events="none">Scout ${s.moved.toFixed(1)}"/${s.X}"${bad ? ' ✗' : ''}</text></g>`);
  }
  out.push('</g>');
  return out.join('');
}
/** Turn 1 starts where the Scout move ends: move this unit there in the next step too, if it had not been moved. */
function scoutToTurn1(tk, from, to) {
  const t1 = curSteps()[1]?.tokens?.[tk];
  if (t1 && from && Math.hypot(t1.x - from.x, t1.y - from.y) < 0.05) Object.assign(t1, { x: to.x, y: to.y });
}

// ---- "What it can see" (sight.visibleCells): squares where a 32 mm model would be visible to the selected unit
let seeCache = { key: null, v: null };
function seeOf(sel) {
  const l = currentLayout();
  if (!l) return null;
  const key = `${l.id}|${sel.tk}|${sel.x.toFixed(2)}|${sel.y.toFixed(2)}|${sel.rot}|${sel.models.length}|${sel.models.map(m => `${m.dx.toFixed(2)},${m.dy.toFixed(2)}`).join(';')}`;
  if (seeCache.key !== key) {
    const t0 = performance.now();
    seeCache = { key, v: visibleCells(sel, l.pieces) };
    const n = seeCache.v.cells.reduce((s, c) => s + c, 0);
    console.log(`[board] what ${sel.tk} can see: ${n} of ${seeCache.v.cells.length} squares (${Math.round(performance.now() - t0)} ms)`);
  }
  return seeCache.v;
}
function seeSvg(sel) {
  const v = seeOf(sel);
  if (!v) return '';
  // one rectangle per run of seen squares down a column
  return seeLayer({ cells: v, color: C[sel.side] }).svg;
}

// ---- 👁 Sight (1.199.0): any one model on the board, what it can see. The tool under the map turns it on; a tap on a
// model picks it (any unit, either army), a tap on it again lets it go; b.sight = { tk, i } follows the unit from step
// to step. Shaded: where a model on a 32 mm base would be visible to it; a line to each model of the other army it
// sees (solid: all of it, dashed: part of it), a grey ring on each one it cannot see. Geometric only, as 👁 What it can see.
// 1.204.0: finer - 8 sight points round each base (not 4), the lines drawn along the clear line found (rim to rim past
// a corner, not middle to middle), and the shading worked out to 1/8" at its edges (sight.visibleCellsFine). The 1"
// squares show at once; the fine edge follows a moment later (SIGHT_RIM / SIGHT_LEVELS), so a tap never waits on it.
const SIGHT_RIM = 8, SIGHT_LEVELS = 3;
let sightCache = { key: '', v: null };
let sightFineTimer = 0;
function sightPick() {
  const b = boardState();
  if (b.mode !== 'sight' || !b.sight) return null;
  const t = placed().find(x => x.tk === b.sight.tk), m = t?.models[b.sight.i];
  return t && m ? { t, m, i: b.sight.i, x: t.x + m.dx, y: t.y + m.dy } : null;
}
function sightOf(pk) {
  const l = currentLayout();
  if (!l || !pk) return null;
  const { t, i } = pk, others = placed().filter(u => u.side !== t.side);
  const sig = (u) => `${u.tk}@${u.x.toFixed(2)},${u.y.toFixed(2)},${u.rot}:${u.models.map(m => `${m.dx.toFixed(2)},${m.dy.toFixed(2)}`).join(';')}`;
  const key = `${l.id}|${i}|${sig(t)}|${others.map(sig).join('|')}`;
  if (sightCache.key !== key) {
    const t0 = performance.now(), one = { ...t, models: [t.models[i]] };
    const cells = visibleCells(one, l.pieces, { rim: SIGHT_RIM });
    const sees = modelSees(t, i, others, l.pieces, undefined, { rim: SIGHT_RIM });
    const units = others.map((u, k) => ({ u, sees: sees[k], n: sees[k].filter(x => x.any).length }));
    const seen = units.reduce((a, r) => a + r.n, 0), total = units.reduce((a, r) => a + r.u.models.length, 0);
    sightCache = { key, v: { cells, fine: false, units, seen, total } };
    console.log(`[board] sight: model ${i + 1} of ${t.tk} sees ${seen} of ${total} enemy models (${units.filter(r => r.n).length} of ${units.length} units), ${cells.cells.reduce((a, c) => a + c, 0)} squares of 1" (${Math.round(performance.now() - t0)} ms, ${SIGHT_RIM} points round each base)`);
    // the fine edge, after the board has been drawn: swapped into #sight-shade when it is still the same model and places
    clearTimeout(sightFineTimer);
    sightFineTimer = setTimeout(() => {
      if (sightCache.key !== key) return;
      const t1 = performance.now();
      const fine = visibleCellsFine(one, l.pieces, { rim: SIGHT_RIM, levels: SIGHT_LEVELS });
      if (sightCache.key !== key) return;
      sightCache.v.cells = fine; sightCache.v.fine = true;
      const on = fine.cells.reduce((a, c) => a + c, 0);
      console.log(`[board] sight: fine edge for model ${i + 1} of ${t.tk}: ${on} squares of ${fine.step}" (${fine.evals} worked out of ${fine.cells.length}, ${Math.round(performance.now() - t1)} ms)`);
      const g = document.getElementById('sight-shade');
      if (g) { g.innerHTML = shadeBody(fine, C[t.side]); g.setAttribute('data-seen', String(on)); g.setAttribute('data-fine', '1'); g.setAttribute('data-step', String(fine.step)); }
    }, 30);
  }
  return sightCache.v;
}
/**
 * The squares seen, as ONE picture: a pixel per square (canvas -> PNG), drawn over the table with its pixels kept
 * square (image-rendering: pixelated), so the 1/8" edge has no seams between thousands of rects. Without a canvas
 * (no document): a rect per run down each column.
 */
/** The 👁 Sight shading: one pixelated PNG through the page's canvas (rects without one): @w40k/board/layers shadeBody. */
const shadeCanvas = () => globalThis.document?.createElement?.('canvas') ?? null;
function shadeBody(c, hex) {
  return layerShadeBody(c, hex, shadeCanvas);
}
/** Under the map: shading (under the bases). */
function sightShadeSvg() {
  const pk = sightPick(), v = sightOf(pk);
  if (!v) return '';
  return sightShadeLayer({ cells: v.cells, color: C[pk.t.side], fine: !!v.fine, canvas: shadeCanvas }).svg;
}
/** Over the bases: the model picked, its lines to the models it sees, a ring on the ones it does not. */
function sightLinesSvg() {
  const pk = sightPick(), v = sightOf(pk);
  if (!v) return '';
  // along the clear line found (middle to middle when that one is clear; else rim to rim, past the corner)
  const targets = v.units.flatMap(row => row.u.models.map((m, j) => ({ x: row.u.x + m.dx, y: row.u.y + m.dy, fp: m.fp, sees: row.sees[j] })));
  return sightLinesLayer({ tk: pk.t.tk, i: pk.i, from: { x: pk.x, y: pk.y, fp: pk.m.fp }, targets, color: C[pk.t.side] }).svg;
}
/** The tool under the map, and what the model picked sees. */
function sightChip() {
  const on = boardState().mode === 'sight';
  return `<button class="chip ${on ? 'on' : ''}" data-action="board-sight" id="board-sight-chip" aria-pressed="${on}" title="Line of sight from one model: tap the tool, then any model on the map">👁 Sight</button>`;
}
function sightInfoHtml() {
  const b = boardState();
  if (b.mode !== 'sight') return '';
  const pk = sightPick(), v = sightOf(pk), esc = ctx.esc;
  if (!pk || !v) return `<div class="tiny" id="board-sight-info" style="margin-top:4px">👁 <b>Tap a model</b> on the map (either army) to see what it can see. One model at a time; tap it again, or 👁 Sight, to stop.</div>`;
  const name = shortName(pk.t.u.cu.name), n = pk.t.models.length;
  const list = v.units.map(r => `<span data-sight-unit="${esc(r.u.tk)}" style="white-space:nowrap">${esc(shortName(r.u.u.cu.name))} <b>${r.n}/${r.u.models.length}</b></span>`).join(' · ');
  const stepBtn = (d, lab, aria) => `<button class="chip" style="padding:0 8px;min-height:26px" data-action="board-sight-step" data-d="${d}" id="board-sight-${d > 0 ? 'next' : 'prev'}" aria-label="${aria}">${lab}</button>`;
  const stepper = n > 1 ? ` <span style="white-space:nowrap">${stepBtn(-1, '◀', 'previous model')} model <b id="board-sight-k">${pk.i + 1}</b> of ${n} ${stepBtn(1, '▶', 'next model')}</span>` : '';
  return `<div class="tiny" id="board-sight-info" style="margin-top:4px">👁 <b style="color:${C[pk.t.side]}">${esc(name)}</b>${stepper}: sees <b>${v.seen} of ${v.total}</b> enemy models${v.units.length ? ` — ${list}` : ''}.
    <span class="muted">Each line is a clear sight line found (solid: all of it visible; dashed: part of it, the line runs past what hides the rest); grey ring: not visible. Shaded: where a 32 mm model would be visible to it, to 1/8" at the edge. 8 points round each base; ◀ ▶ steps through the models of the unit. Terrain only (13.x sight lines through areas and features); no Hidden, Stealth or other rules.</span>
    <button class="linkish tiny" data-action="board-sight-clear" id="board-sight-clear">Let it go</button></div>`;
}

// ---- hull sizes you measured (vehicles and monsters without a base: the data has no hull dimensions)
const HULL_KEY = 'w40k_calc_hulls_v1';
let hullMemo = null;
function hullSizes() { if (!hullMemo) { try { hullMemo = JSON.parse(localStorage.getItem(HULL_KEY) ?? '{}') ?? {}; } catch { hullMemo = {}; } } return hullMemo; }

// The 3D view's button sits on the map's corner (in the steps row it would push the tools to a row of their own
// on a tablet, and the map down off the screen)
const view3dBtn = () => '<button class="chip board-3d-btn" data-action="board-3d" id="board-3d" title="3D view: this layout and plan in 3D, to turn around and zoom into">🧊 3D</button>';

// ---- Live AR (arview.mjs) and the 3D Board (view3d.mjs): what is drawn on the table
function arData() {
  const l = currentLayout(), dep = l && DEPLOYMENTS[l.deployment], root = planRoot();
  const plans = boardPlans(), pv = plans[Math.min(root?.v ?? 0, plans.length - 1)];
  // sergeants (3D): the first models of each datasheet in the formation, as many as its composition has (looked up
  // here, when the 3D view or AR opens: not in boardUnit, which the Board and the live table run all the time)
  const sgtMarks = (key, models) => {
    const [side, k] = String(key).split(':');
    const cu = ctx.state.armies[side]?.units.find(x => x.key === k);
    const marks = models.map(() => null), seen = new Map();
    for (const mem of (cu?.members ?? []).filter(m => m.role !== 'leader').map(m => ({ label: m.dcUnit.name, sgts: sergeantsOf(m.dcUnit, m.ru.model_count ?? 1) }))) {
      const names = mem.sgts.flatMap(sg => Array(sg.n).fill(sg.name));
      if (!names.length) continue;
      models.forEach((m, i) => {
        if (m.leader || m.label !== mem.label) return;
        const k = seen.get(mem.label) ?? 0;
        if (k < names.length) marks[i] = names[k];
        seen.set(mem.label, k + 1);
      });
    }
    return marks;
  };
  const unitsOf = (st) => ['A', 'B'].flatMap(side => (st?.[side] ?? []).map((u) => {
    const sg = sgtMarks(u.key, u.models);
    return { side, name: u.name, color: C[side], key: u.key, kw: u.keywords ?? [], models: u.models.map((m, i) => ({ x: u.x + m.dx, y: u.y + m.dy, fp: m.fp, rot: m.rot ?? 0, label: m.label ?? null, leader: !!m.leader, ...(sg[i] ? { sgt: sg[i] } : {}) })) };
  }));
  return {
    w: BOARD.w, h: BOARD.h, layout: l?.id ?? null,
    zones: (dep?.zones ?? []).map(z => ({ poly: z.poly, color: C[zoneOf('A') === z.player ? 'A' : 'B'] })),
    objectives: (l?.objectives ?? []).map(o => ({ x: o.x, y: o.y })), objRange: OBJECTIVE_RANGE,
    pieces: (l?.pieces ?? []).filter(p => p.poly?.length >= 3).map(p => ({ id: p.id, poly: p.poly, cls: p.cls, cat: p.cat, h: p.h, parent: p.parent ?? null })),
    steps: (pv?.steps ?? []).map(st => ({ name: st.name, units: unitsOf(st) })),
    cur: curIndex(), diagram: cornerDiagram,
  };
}

function zoneCentroid(side) {
  const l = currentLayout();
  const dep = l && DEPLOYMENTS[l.deployment];
  const z = dep?.zones.find(zz => zz.player === zoneOf(side));
  if (!z) return { x: BOARD.w / 2, y: side === 'A' ? 10 : 50 };
  const xs = z.poly.map(p => p[0]), ys = z.poly.map(p => p[1]);
  let cx = xs.reduce((a, b) => a + b, 0) / xs.length, cy = ys.reduce((a, b) => a + b, 0) / ys.length;
  if (!inPoly(cx, cy, z.poly)) { cx = z.poly[0][0] * 0.6 + cx * 0.4; cy = z.poly[0][1] * 0.6 + cy * 0.4; }
  return { x: cx, y: cy };
}

// First free spot for a new unit: inside its deployment zone, nearest the
// zone's centre, at least 1" from every unit already on the board.
/** The units of an army that can still be set up on this step: not on the table, not inside a transport, not destroyed, not left out. */
function restOf(side) {
  const tokens = stepTokens(), lv = livePlan();
  return (ctx.state.armies[side]?.units ?? []).filter(u => !tokens[`${side}:${u.key}`] && !unitInfo(side, u.key)?.dead && !lv?.out?.[`${side}:${u.key}`]);
}
/**
 * "Place the rest": every unit of this army that is not on the table yet is set up in its deployment zone in one go -
 * a cheap unit with OC on the home objective, the others forward, towards the objectives, bases clear of each other and
 * of what is placed already (arena.autoDeploy). A starting point: the units are then dragged to where they really stand.
 * -> how many were set up
 */
function placeRest(side) {
  const l = currentLayout(), dep = l ? DEPLOYMENTS[l.deployment] : null;
  const zone = dep?.zones.find(z => z.player === zoneOf(side))?.poly;
  const rest = restOf(side);
  if (!zone || !rest.length || drillInfo()) return 0;
  const sides = new Map(objectiveSides(l, dep, zoneOf('A')).map(o => [o.id, o]));
  const objs = l.objectives.map(o => ({ ...o, cls: sides.get(o.id)?.cls, side: sides.get(o.id)?.side }));
  const ext = (fp) => fp.r ?? Math.max(fp.rx ?? 0, fp.hw ?? 0, fp.ry ?? 0, fp.hh ?? 0);
  const taken = placed().flatMap(t => t.models.map(m => ({ x: t.x + m.dx, y: t.y + m.dy, r: ext(m.fp) })));
  const units = rest.map(cu => { const u = unitInfo(side, cu.key); return u ? { key: `${side}:${cu.key}`, name: cu.name, models: tokenModels(u, {}), oc: u.oc, points: cu.points ?? 0 } : null; }).filter(Boolean);
  const out = autoDeploy(units, side, { geo: { zones: { [side]: zone }, pieces: l.pieces }, objs }, () => 0, { style: 'forward', jitter: 1, taken });
  const tokens = stepTokens();
  for (const u of out) tokens[u.key] = { x: Math.round(u.x * 100) / 100, y: Math.round(u.y * 100) / 100, ...(u.rot ? { rot: u.rot } : {}) };
  console.log(`[board] place the rest: ${out.length} of ${rest.length} units of ${side} set up in the deployment zone (${out.map(u => `${u.name} ${u.x.toFixed(1)},${u.y.toFixed(1)}${u.rot ? ' turned' : ''}`).join('; ')})`);
  return out.length;
}
function freeSpot(side, key) {
  const u = unitInfo(side, key);
  const l = currentLayout();
  const zone = l && DEPLOYMENTS[l.deployment]?.zones.find(z => z.player === zoneOf(side));
  const c = zoneCentroid(side);
  const others = placed();
  const ext = u ? u.models.reduce((a, m) => ({
    hx: Math.max(a.hx, Math.abs(m.dx) + (m.fp.r ?? m.fp.rx ?? m.fp.hw)),
    hy: Math.max(a.hy, Math.abs(m.dy) + (m.fp.r ?? m.fp.ry ?? m.fp.hh)),
  }), { hx: 1, hy: 1 }) : { hx: 1, hy: 1 };
  const cands = [];
  for (let x = ext.hx; x <= BOARD.w - ext.hx; x += 1) {
    for (let y = ext.hy; y <= BOARD.h - ext.hy; y += 1) cands.push({ x, y, d: Math.hypot(x - c.x, y - c.y) });
  }
  cands.sort((p, q) => p.d - q.d);
  for (const p of cands) {
    if (zone && !u?.models.every(m => inPoly(p.x + m.dx, p.y + m.dy, zone.poly))) continue;
    if (u && others.some(o => unitGap({ x: p.x, y: p.y, models: u.models }, o) < 1)) continue;
    return { x: p.x, y: p.y };
  }
  return { x: c.x, y: c.y };
}

// ---------------------------------------------------------------------------
// SVG

const f2 = (n) => Math.round(n * 100) / 100;

// ---- the map turned on screen (b.settings.rot: 0 / 90 / 180 / 270, clockwise): a phone held sideways, or the table
// seen from the long edge. Everything is drawn in table inches inside <g id="board-rot">, turned by ROT_M; the viewBox
// (b.view, pan and zoom) is in screen-facing ("display") units. Text and label pills are turned back upright by
// calc.css (#board-svg[data-rot]), each round its own centre.
const ROTS = [0, 90, 180, 270];
const ROT_M = { 0: [1, 0, 0, 1, 0, 0], 90: [0, 1, -1, 0, BOARD.h, 0], 180: [-1, 0, 0, -1, BOARD.w, BOARD.h], 270: [0, -1, 1, 0, 0, BOARD.w] };
/** The map's turn on screen (the shared image is never turned). */
const boardRot = (forExport = false) => (forExport ? 0 : (ROTS.includes(boardState().settings.rot) ? boardState().settings.rot : 0));
/** A table position in display units (as the viewBox counts). */
function toDisp(x, y, r = boardRot()) { const [a, b, c, d, e, f] = ROT_M[r]; return { x: a * x + c * y + e, y: b * x + d * y + f }; }
/** "Up" on screen, as a direction on the table (a unit's name goes on that side of it). */
function screenUp(r = boardRot()) { const [, b, , d] = ROT_M[r]; return { x: -b || 0, y: -d || 0 }; }

// ---- table set-up measurements: for each terrain piece its corner nearest a board edge, and each objective, in
// inches from the nearest side edge (↔) and the nearest short edge (↕) — to set up the real table from the layout
const fontK0 = (vb) => Math.max(0.55, Math.min(1.2, vb.w / fullView().w));
const fmtIn = (v) => `${Math.round(v * 4) / 4}"`.replace('.25"', '¼"').replace('.5"', '½"').replace('.75"', '¾"');
export function edgeMeasure(x, y) {
  const dx = Math.min(x, BOARD.w - x), dy = Math.min(y, BOARD.h - y);
  return { dx, dy, fromLeft: x <= BOARD.w - x, fromTop: y <= BOARD.h - y };
}
function measureSvg(l, k) {
  if (!l) return '';
  // the terrain areas (a wall or feature that sits on an area is placed with it), one label each, none on top of another
  return measureLayer({ pieces: l.pieces ?? [], objectives: l.objectives ?? [], fontK: k, board: BOARD }).svg;
}

/** The letter on a base: the first letter of the first word of the datasheet name ("Prosecutor Squad" -> P). */
export const baseLetter = (name) => (/[A-Za-z0-9]/.exec(String(name ?? '')) ?? ['?'])[0].toUpperCase();
/** Half width / height of a base footprint (round r, oval rx/ry, hull hw/hh). */
const halfBase = (fp) => ({ hx: fp.r ?? fp.rx ?? fp.hw ?? 0.5, hy: fp.r ?? fp.ry ?? fp.hh ?? 0.5 });

/**
 * The grab area of a unit's token (1.210.0): a pad round EACH model (its base + GRAB_PAD) and a GRAB_BAND-wide band
 * between models in coherency (bases up to GRAB_LINK" apart), not one box round the
 * whole formation - a unit strung out on a diagonal no longer covers the units and terrain under its box. One group
 * at one opacity, so where pads overlap they do not show darker.
 */
const GRAB_PAD = 0.45, GRAB_LINK = 2.2, GRAB_BAND = 1.4;
function grabPadsSvg(t, fill, isSel) {
  const pad = (m) => {
    const fp = m.fp;
    if (fp.shape === 'round') return `<circle cx="${f2(m.dx)}" cy="${f2(m.dy)}" r="${f2(fp.r + GRAB_PAD)}"/>`;
    const tr = m.rot ? ` transform="rotate(${f2(m.rot)} ${f2(m.dx)} ${f2(m.dy)})"` : '';
    if (fp.shape === 'oval') return `<ellipse cx="${f2(m.dx)}" cy="${f2(m.dy)}" rx="${f2(fp.rx + GRAB_PAD)}" ry="${f2(fp.ry + GRAB_PAD)}"${tr}/>`;
    return `<rect x="${f2(m.dx - fp.hw - GRAB_PAD)}" y="${f2(m.dy - fp.hh - GRAB_PAD)}" width="${f2(2 * (fp.hw + GRAB_PAD))}" height="${f2(2 * (fp.hh + GRAB_PAD))}" rx="${f2(GRAB_PAD)}"${tr}/>`;
  };
  // and a band between models close enough to be in coherency (2" between bases, and a little): the middle of a
  // formation and the gaps along a line still pick the unit up; the empty corners of the box round it do not
  const ms = t.models, links = [];
  for (let i = 0; i < ms.length; i++) for (let j = i + 1; j < ms.length; j++) {
    const a = ms[i], c = ms[j], ra = halfBase(a.fp), rc = halfBase(c.fp);
    if (Math.hypot(a.dx - c.dx, a.dy - c.dy) <= Math.max(ra.hx, ra.hy) + Math.max(rc.hx, rc.hy) + GRAB_LINK) links.push(`M${f2(a.dx)} ${f2(a.dy)}L${f2(c.dx)} ${f2(c.dy)}`);
  }
  const band = links.length ? `<path d="${links.join('')}" fill="none" stroke="${fill}" stroke-width="${GRAB_BAND}" stroke-linecap="round"/>` : '';
  return `<g class="tok-grab" data-grab="${ms.length}" data-links="${links.length}" fill="${fill}" opacity="${isSel ? 0.12 : 0.04}">${band}${ms.map(pad).join('')}</g>`;
}
/**
 * The unit whose grab area (grabPadsSvg: the pads round its bases, the band between them) is under (x, y) inches,
 * the topmost first, with its base nearest there; null: none. A unit in models mode has none (a drag between its
 * bases pans the map), nor where a Scout ghost's base is. For BoardUI's board (PlannerHooks.grabAt): a press there is
 * on that unit, as on the calc's.
 */
function grabAt(x, y) {
  // (a Scout ghost's base under the pointer is the ghost's: the grab area round its unit's bases does not cover it)
  if (scoutGhostAt(x, y)) return null;
  const b = boardState(), toks = placed();
  const toSeg = (px, py, a, c) => {
    const vx = c.dx - a.dx, vy = c.dy - a.dy, L = vx * vx + vy * vy;
    const k = L ? Math.max(0, Math.min(1, ((px - a.dx) * vx + (py - a.dy) * vy) / L)) : 0;
    return Math.hypot(px - (a.dx + k * vx), py - (a.dy + k * vy));
  };
  for (let n = toks.length - 1; n >= 0; n--) {
    const t = toks[n];
    if (t.tk === b.modelsOf) continue;
    const lx = x - t.x, ly = y - t.y, ms = t.models;
    const onPad = ms.some((m) => {
      const fp = m.fp, ux = lx - m.dx, uy = ly - m.dy, a = -(m.rot ?? 0) * Math.PI / 180;
      const px = ux * Math.cos(a) - uy * Math.sin(a), py = ux * Math.sin(a) + uy * Math.cos(a);
      if (fp.shape === 'round') return Math.hypot(ux, uy) <= fp.r + GRAB_PAD;
      if (fp.shape === 'oval') return (px / (fp.rx + GRAB_PAD)) ** 2 + (py / (fp.ry + GRAB_PAD)) ** 2 <= 1;
      return Math.abs(px) <= fp.hw + GRAB_PAD && Math.abs(py) <= fp.hh + GRAB_PAD;
    });
    let onBand = false;
    for (let i = 0; !onPad && !onBand && i < ms.length; i++) for (let j = i + 1; j < ms.length; j++) {
      const a = ms[i], c = ms[j], ra = halfBase(a.fp), rc = halfBase(c.fp);
      if (Math.hypot(a.dx - c.dx, a.dy - c.dy) > Math.max(ra.hx, ra.hy) + Math.max(rc.hx, rc.hy) + GRAB_LINK) continue;
      if (toSeg(lx, ly, a, c) <= GRAB_BAND / 2) { onBand = true; break; }
    }
    if (!onPad && !onBand) continue;
    let i = 0, best = Infinity;
    ms.forEach((m, j) => { const d = Math.hypot(m.dx - lx, m.dy - ly); if (d < best) { best = d; i = j; } });
    return { tk: t.tk, i };
  }
  return null;
}
// shapeSvg (one base) is @w40k/board/layers' (moved there from here, unchanged)

/** From how far the unit can be seen where it stands: Lone Operative (24.24), or Hidden (13.09: 15"); 0 = from anywhere. */
function detectionOf(t) {
  const l = currentLayout();
  const lone = t.u.flags?.loneOperative || 0;
  const hide = !!l && canHide({ x: t.x, y: t.y, models: t.models, keywords: t.u.cu.keywords ?? [] }, l.pieces);
  const d = Math.min(lone || Infinity, hide ? HIDDEN_RANGE : Infinity);
  return { range: Number.isFinite(d) ? d : 0, lone, hide };
}

const MOVE_RINGS = new Set(['move', 'advance', 'charge']);
/** Deep Strike (24.09) and Infiltrators (24.20) units must be set up more than 8" from every enemy model. */
const SCREEN_RANGE = 8;
/** Where a unit on the board started this turn: its position on the previous step (null on Deploy, or if it was not on the board). */
function turnStart(t) {
  const i = curIndex();
  if (i < 1) return null;
  const pos = curSteps()[i - 1]?.tokens?.[t.tk];
  if (!pos) return null;
  return { x: pos.x, y: pos.y, models: tokenModels(t.u, pos) };
}
/** "Move trails" toggle (a viewing preference, kept in localStorage, not in the plan or share links). */
const TRAILS_KEY = 'w40k_calc_board_trails_v1';
function trailsOn() {
  const b = boardState();
  if (b.trails == null) { try { b.trails = localStorage.getItem(TRAILS_KEY) === '1'; } catch { b.trails = false; } }
  return b.trails;
}
// ---- How a unit moved this turn (a turn step only): pos.how 'adv' (Advanced, 09.06) or 'fb' (Fell Back, 09.07);
// none = a normal move or it stayed put. pos.howAuto: set by the app (dragged further than its Move), so it is cleared
// again if the unit is dragged back within its Move; one the player picked is never changed. pos.roll: the Advance roll.
const HOW = { adv: { icon: '⏩', label: 'Advanced', short: 'Adv', col: '#d35400' }, fb: { icon: '↩', label: 'Fell Back', short: 'FB', col: '#7d3c98' } };
function howOf(tk) {
  if (curIndex() < 1) return null;
  const h = stepTokens()[tk]?.how;
  return HOW[h] ? h : null;
}
/** The furthest the unit may go this turn: its Move, or Move + the Advance roll (6 + bonuses until a roll is entered). */
function moveLimit(u, pos) {
  if (pos?.how !== 'adv') return u.move;
  return u.move + (pos.roll ? pos.roll + (u.advance?.bonus ?? 0) : advanceMax(u.advance));
}
/** After a unit is dragged on a turn step: further than its Move -> Advanced (unless the player set how it moved). */
function autoHow(tk) {
  if (curIndex() < 1) return;
  const pos = stepTokens()[tk];
  if (!pos || (pos.how && !pos.howAuto)) return;
  const tr = unitTrails().find(r => r.tk === tk), u = unitInfo(...tk.split(':'));
  if (!u) return;
  if (tr && tr.dist > u.move + 0.01) {
    if (pos.how !== 'adv') console.log(`[board] move type: ${tk} moved ${tr.dist.toFixed(1)}" > M${u.move}" -> Advanced (auto)`);
    pos.how = 'adv'; pos.howAuto = true;
  } else if (pos.howAuto) {
    console.log(`[board] move type: ${tk} back within M${u.move}" -> normal move (auto Advance cleared)`);
    delete pos.how; delete pos.howAuto; delete pos.roll;
  }
}
// ---- A move, then a charge, in the same turn: pos.ch = where the unit stood at the end of its move (x, y and how its
// models stood); pos.x / pos.y are where the charge took it. Turning "Then charged" on freezes the end of the move there,
// so the next drags are the charge; turning it off puts the unit back where its move ended.
const CHARGE_COL = '#a93226';
const POS_SHAPE = ['x', 'y', 'rot', 'mo', 'per', 'gap'];
function chargeOf(tk) {
  if (curIndex() < 1) return null;
  const c = stepTokens()[tk]?.ch;
  return c && Number.isFinite(c.x) ? c : null;
}
/** The unit as it stood at the end of its move (before the charge): { x, y, models }. */
function moveEnd(t) {
  const c = chargeOf(t.tk);
  return c ? { x: c.x, y: c.y, models: tokenModels(t.u, { ...stepTokens()[t.tk], ...c }) } : null;
}
/** Where each charging unit's move ended: its bases dashed there, so the stop before the charge shows on the map. */
function chargeMarksSvg() {
  if (curIndex() < 1) return '';
  const out = [];
  for (const t of placed()) {
    const e = moveEnd(t);
    if (!e) continue;
    out.push(`<g data-move-end="${t.tk}" transform="translate(${f2(e.x)},${f2(e.y)})" opacity="0.75" pointer-events="none">${e.models.map(m => shapeSvg(m.fp, m.dx, m.dy, 'none', CHARGE_COL, 0.12, m.rot)).join('').replaceAll('stroke-width="0.12"', 'stroke-width="0.12" stroke-dasharray="0.3 0.22"')}</g>`);
  }
  return out.length ? `<g id="board-move-ends">${out.join('')}</g>` : '';
}
/** The furthest any model went from a to b (same models in both). */
function legDist(a, b) {
  const centre = Math.hypot(b.x - a.x, b.y - a.y);
  if (a.models.length !== b.models.length) return centre;
  return Math.max(0, ...b.models.map((m, i) => Math.hypot(b.x + m.dx - (a.x + a.models[i].dx), b.y + m.dy - (a.y + a.models[i].dy))));
}
/** How far each unit on the board has moved this turn: [{ tk, side, from, to, dist, over, how, limit, charge }]. dist is the furthest
 *  any of its models went (what the Move characteristic limits), from where it stood at the end of the last step. */
export function unitTrails() {
  const out = [];
  for (const t of placed()) {
    const s = turnStart(t);
    if (!s) continue;
    // with a charge: the move is to where it stood before charging, the charge from there to here
    const e = moveEnd(t), mEnd = e ?? t;
    const dist = legDist(s, mEnd);
    let charge = null;
    if (e) {
      // to the 0.1" shown (a drag is not more exact than that): "4.0"" needs 4+, not 5+
      const cd = Math.round(legDist(e, t) * 10) / 10, need = chargeRollNeeded(cd);
      charge = { from: { x: e.x, y: e.y }, to: { x: t.x, y: t.y }, dist: cd, need, odds: chargeOdds(need), over: cd > CHARGE_MAX + 0.01 };
    }
    if (dist < 0.05 && !charge) continue;
    const pos = stepTokens()[t.tk], how = howOf(t.tk), limit = moveLimit(t.u, pos);
    // an Advance: the inches past its Move (to the 0.1" shown, up to the whole inch the D6 must give: 8" + 3")
    const advBy = how === 'adv' ? Math.max(0, Math.ceil(Math.round((dist - t.u.move) * 10) / 10 - 1e-9)) : null;
    out.push({ tk: t.tk, side: t.side, from: { x: s.x, y: s.y }, to: { x: mEnd.x, y: mEnd.y }, dist, move: t.u.move, how, limit, over: dist > limit + 0.01, charge, advBy });
  }
  return out;
}
/** Dotted line from where each unit started the turn to where it is now, labelled with the inches moved and how
 *  (Adv / FB, in their own colour, with an arrowhead); red when further than it may go (its Move, or Move + Advance). */
function trailsSvg(fontK) {
  const tr = unitTrails();
  if (!tr.length) return '';
  return trailsLayer({ trails: tr, fontK, colors: { A: C.A, B: C.B } }).svg;
}
/** The toggle under the map (both layouts); only on a turn step - Deploy has no previous position. */
function trailsChip() {
  if (curIndex() < 1) return '';
  return ctx.chip('board-trails', trailsOn(), '⋯ Moves', 'id="board-trails-chip" title="Dotted line from where each unit started the turn, with the inches it moved"');
}
function ringRadius(u, kind) {
  if (kind === 'move') return u.move;
  if (kind === 'advance') return u.move + 6;
  if (kind === 'charge') return u.move + 7;
  if (kind === 'engage') return ENGAGEMENT_RANGE;
  if (kind === 'screen') return SCREEN_RANGE;
  if (kind.startsWith('r')) return Number(kind.slice(1));
  return 0;
}

/** Where a unit's name goes: above it on screen (the map turned: the side of the unit that is up on screen). */
function nameAt(t, fontK, rot) {
  const rad = (m) => m.fp.r ?? Math.max(m.fp.rx ?? 0, m.fp.hw ?? 0, m.fp.ry ?? 0, m.fp.hh ?? 0);
  if (!rot) return `x="0" y="${f2(Math.min(...t.models.map(m => m.dy - (m.fp.r ?? Math.max(m.fp.rx ?? 0, m.fp.hw ?? 0)))) - 0.35 * fontK)}"`;
  const u = screenUp(rot), d = Math.max(...t.models.map(m => m.dx * u.x + m.dy * u.y + rad(m))) + 0.35 * fontK + 0.5 * 0.95 * fontK;
  return `x="${f2(u.x * d)}" y="${f2(u.y * d)}" dominant-baseline="central"`;
}
/** The first letter of each model's datasheet name on its base (Prosecutor Squad: P; an attached Trajann: T). */
function tokLettersSvg(t) {
  return `<g class="tok-letters" pointer-events="none" font-family="system-ui,sans-serif" font-weight="700" text-anchor="middle" dominant-baseline="central" fill="#ffffff">${t.models.map(m => {
    const h = halfBase(m.fp), fs = Math.max(0.35, Math.min(1.6, Math.min(h.hx, h.hy) * 1.25));
    return `<text x="${f2(m.dx)}" y="${f2(m.dy)}" font-size="${f2(fs)}">${ctx.esc(baseLetter(m.label))}</text>`;
  }).join('')}</g>`;
}
/** A unit's name on the map: ⚡ shocked, its move (⏩ / ↩ …), ⚔ charged, the name, its enhancement, 🚚+n passengers
 * (models mode: the name alone). */
function tokNameSvg(t, fontK, rot, plain = false) {
  const text = plain ? ctx.esc(shortName(t.u.cu.name))
    : `${plan()?.live && plan().shock?.[t.tk] ? '⚡ ' : ''}${howOf(t.tk) ? `${HOW[howOf(t.tk)].icon} ` : ''}${chargeOf(t.tk) ? '⚔ ' : ''}${ctx.esc(shortName(t.u.cu.name))}${enhTag(t.u.cu)}${(() => { const n = passengersOf(t.tk).length; return n ? ` 🚚+${n}` : ''; })()}`;
  return `<text ${nameAt(t, fontK, rot)} font-size="${f2(0.95 * fontK)}" text-anchor="middle" fill="${C.text}" font-family="system-ui,sans-serif" font-weight="600" paint-order="stroke" stroke="${C.mat}" stroke-width="${f2(0.25 * fontK)}"${plain ? ' pointer-events="none"' : ''}>${text}</text>`;
}
export function boardSvg({ forExport = false } = {}) {
  const r = boardPartsOf({ forExport });
  return r ? r.svg : '';
}
/**
 * The Board's SVG as its parts (one board P2: the same overlays feed BoardUI's layers):
 * { svg, parts, under: [i0, i1), tokens: [i1, i2), over: [i2, i3) } - indices into parts after the map. `view`: a
 * viewBox to size labels for (default: the calc's own camera).
 */
function boardPartsOf({ forExport = false, view = null } = {}) {
  const b = boardState();
  const l = currentLayout();
  if (!l) return null;
  const dep = DEPLOYMENTS[l.deployment];
  const rot = boardRot(forExport);
  const vb = view ?? (forExport || !b.view ? fullView(rot) : b.view);
  const parts = [];
  const photo = currentPhoto();
  const photoMode = photo ? (b.settings.photoMap ?? 'both') : 'map';
  // the map (battlefield, table photo, zones, terrain, objectives): @w40k/board's renderer under the calc's theme (calcmap.mjs)
  parts.push(calcMapSvg(l, { C, featureFill, zoneA: zoneOf('A'), photo: photo ? { href: forExport ? photo.dataUrl : photo.url, mode: photoMode } : null }));
  const iUnder = parts.length;
  if (b.measure && !forExport) parts.push(measureSvg(l, fontK0(vb)));
  if (!forExport || b.danger) parts.push(dangerSvg(b));
  if (b.arrive) parts.push(arriveSvg(b));
  if (b.screen) parts.push(screenSvg(b));
  if (!forExport && b.mode === 'sight') parts.push(sightShadeSvg());
  // over a photo the bases are see-through so the real models show underneath
  const tokAlpha = photo && photoMode !== 'map' ? 0.5 : 1;
  const toks = placed();
  const fontK = Math.max(0.55, Math.min(1.2, vb.w / fullView(rot).w)); // label size follows the zoom
  // range rings of the selected unit (union of per-model circles, uniform tint)
  const sel = toks.find(t => t.tk === b.sel);
  if (sel && !forExport) {
    const kinds = Object.keys(b.rings).filter(k => b.rings[k]);
    const start = turnStart(sel);
    for (const k of kinds) {
      if (k === 'see') { parts.push(seeSvg(sel)); continue; }
      if (k === 'detect') {
        // who can see it: only models inside this line (dashed, in the enemy's colour)
        const det = detectionOf(sel).range;
        if (det) parts.push(detectRingLayer({ radius: det, models: layerModelsOf([sel]), enemyColor: C[sel.side === 'A' ? 'B' : 'A'] }).svg);
        continue;
      }
      const R = ringRadius(sel.u, k);
      // movement rings (Move, Advance, Charge) are measured from where the unit started this turn:
      // its position at the end of the previous step, so they stay put while the unit is moved
      const o = MOVE_RINGS.has(k) && start ? start : { x: sel.x, y: sel.y, models: sel.models };
      parts.push(rangeRingsLayer({ kind: k, radius: R, models: layerModelsOf([o]), color: C[sel.side], from: o === start ? 'start' : 'here' }).svg);
    }
    // where it started this turn: a dashed outline, once it has been moved away from there
    if (start && kinds.some(k => MOVE_RINGS.has(k)) && Math.hypot(start.x - sel.x, start.y - sel.y) > 0.05) {
      parts.push(startOutlineLayer({ unit: sel.tk, at: { x: start.x, y: start.y }, models: start.models, color: C[sel.side] }).svg);
    }
  }
  if (!forExport) parts.push(ghostSvg());
  parts.push(scoutSvg());
  parts.push(chargeMarksSvg());
  const iTok = parts.length;
  // BoardUI's board draws the bases: the calc's token (its grab area, its name) goes under them, its letters over them
  const uiToks = [], uiLetters = [];
  for (const t of toks) {
    const isSel = t.tk === b.sel || t.tk === b.sel2 || (b.selMoreFor === b.sel && !!b.selMore?.includes(t.tk));
    const fill = C[t.side];
    if (!forExport && b.modelsOf === t.tk) {
      // models mode: each base is its own handle (no grab area: a drag between bases pans the map)
      parts.push(`<g class="tok models-mode" data-tok="${t.tk}" data-models="1" transform="translate(${f2(t.x)},${f2(t.y)})">`
        + t.models.map((m, i) => {
          const h = halfBase(m.fp), fs = Math.max(0.35, Math.min(1.6, Math.min(h.hx, h.hy) * 1.25));
          return `<g data-model="${i}" transform="translate(${f2(m.dx)},${f2(m.dy)})" style="cursor:move">`
            + `<circle r="${f2(Math.max(h.hx, h.hy) + 0.45)}" fill="${fill}" fill-opacity="0.001" stroke="${C.sel}" stroke-width="0.12" stroke-dasharray="0.35 0.25"/>`
            + shapeSvg(m.fp, 0, 0, fill, C.sel, 0.22, m.rot)
            + `<text font-size="${f2(fs)}" text-anchor="middle" dominant-baseline="central" fill="#fff" font-weight="700" font-family="system-ui,sans-serif" pointer-events="none">${ctx.esc(baseLetter(m.label))}</text></g>`;
        }).join('')
        + tokNameSvg(t, fontK, rot, true) + '</g>');
      // (BoardUI's board: each base marked as a handle, the name; the bases are BoardUI's, the letters over them)
      uiToks.push(`<g class="tok models-mode" data-tok="${t.tk}" data-models="1" transform="translate(${f2(t.x)},${f2(t.y)})" pointer-events="none">`
        + t.models.map((m, i) => { const h = halfBase(m.fp); return `<g data-model="${i}" transform="translate(${f2(m.dx)},${f2(m.dy)})"><circle r="${f2(Math.max(h.hx, h.hy) + 0.45)}" fill="${fill}" fill-opacity="0.001" stroke="${C.sel}" stroke-width="0.12" stroke-dasharray="0.35 0.25"/></g>`; }).join('')
        + tokNameSvg(t, fontK, rot, true) + '</g>');
      uiLetters.push(`<g data-tok="${t.tk}" transform="translate(${f2(t.x)},${f2(t.y)})" pointer-events="none">${tokLettersSvg(t)}</g>`);
      continue;
    }
    const dim = !forExport && b.modelsOf && toks.some(x => x.tk === b.modelsOf) ? ' opacity="0.35"' : '';
    parts.push(`<g class="tok" data-tok="${t.tk}" transform="translate(${f2(t.x)},${f2(t.y)})" style="cursor:grab"${dim}>`
      + grabPadsSvg(t, fill, isSel)
      + `<g fill-opacity="${tokAlpha}">${t.models.map(m => shapeSvg(m.fp, m.dx, m.dy, fill, isSel ? C.sel : '#ffffff', isSel ? 0.22 : 0.08, m.rot)).join('')}</g>`
      // the first letter of each model's datasheet name on its base (Prosecutor Squad: P; an attached Trajann: T)
      + tokLettersSvg(t)
      + tokNameSvg(t, fontK, rot) + '</g>');
    // (BoardUI's board: the grab area and the name under its bases, the letters over them)
    uiToks.push(`<g class="tok" data-tok="${t.tk}" transform="translate(${f2(t.x)},${f2(t.y)})" pointer-events="none"${dim}>${grabPadsSvg(t, fill, isSel)}${tokNameSvg(t, fontK, rot)}</g>`);
    uiLetters.push(`<g data-tok="${t.tk}" transform="translate(${f2(t.x)},${f2(t.y)})" pointer-events="none"${dim}>${tokLettersSvg(t)}</g>`);
  }
  const iOver = parts.length;
  if (!forExport || b.noteMap) parts.push(`<g id="note-layer">${notesLayerSvg(toks, fontK, rot)}</g>`);
  if (trailsOn()) parts.push(trailsSvg(fontK));
  if (!forExport) parts.push(planSvg());
  if (!forExport) parts.push(playoutSvg());
  if (!forExport) parts.push(hintSvg());
  // who controls each objective in this step: OC of each army's units in range
  // (on the hosting terrain area, or within 3" + the marker); the Mission tab's
  // board-plan forecast uses the same measurement
  parts.push('<g id="obj-control" pointer-events="none">');
  for (const o of l.objectives) {
    const oc = { A: 0, B: 0 };
    // 14.02: the OC of the MODELS within range (not the whole unit's when one model is there)
    for (const t of toks) if (t.u.oc && !(plan()?.live && plan().shock?.[t.tk])) oc[t.side] += ocInRange({ ...t, oc: t.u.oc }, o, l.pieces);
    if (!oc.A && !oc.B) continue;
    const ctl = oc.A > oc.B ? 'A' : oc.B > oc.A ? 'B' : 'tie';
    const col = ctl === 'tie' ? '#777' : C[ctl];
    const w = 4.6 * fontK, h = 1.25 * fontK, y = o.y + 1.1;
    parts.push(`<g data-obj="${o.id}" data-control="${ctl}" data-oca="${oc.A}" data-ocb="${oc.B}">`
      + `<circle cx="${o.x}" cy="${o.y}" r="1.05" fill="none" stroke="${col}" stroke-width="0.3"/>`
      + `<rect class="lbl" x="${f2(o.x - w / 2)}" y="${f2(y)}" width="${f2(w)}" height="${f2(h)}" rx="${f2(0.3 * fontK)}" fill="#ffffff" stroke="${col}" stroke-width="0.1"/>`
      + `<text x="${o.x}" y="${f2(y + h * 0.75)}" font-size="${f2(0.8 * fontK)}" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="700" fill="${C.text}">A ${oc.A} · B ${oc.B}</text></g>`);
  }
  parts.push('</g>');
  // gap line between two selected units
  const sel2 = toks.find(t => t.tk === b.sel2);
  if (sel && sel2) {
    const g = unitGap(sel, sel2);
    const [p, q] = closestCentres(sel, sel2);
    parts.push(`<line x1="${f2(p[0])}" y1="${f2(p[1])}" x2="${f2(q[0])}" y2="${f2(q[1])}" stroke="${C.ruler}" stroke-width="0.12"/>`
      + label((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, `${g.toFixed(1)}"`));
  }
  if (!forExport && b.mode === 'sight') parts.push(sightLinesSvg());
  if (!forExport) parts.push(`<g id="ruler-layer">${rulerSvg(b.ruler)}</g>`, `<g id="model-drag-layer" pointer-events="none">${uiDragLabel}</g>`);
  if (!forExport && b.mode === 'meas') parts.push(`<g id="meas-layer">${measSvg(b.meas)}</g>`);
  const size = forExport ? 'width="880" height="1200"' : '';
  const svg = `<svg id="board-svg" xmlns="http://www.w3.org/2000/svg" viewBox="${f2(vb.x)} ${f2(vb.y)} ${f2(vb.w)} ${f2(vb.h)}" ${size}${rot ? ` data-rot="${rot}"` : ''} preserveAspectRatio="xMidYMid meet" style="touch-action:none;display:block;width:100%;height:auto;background:${forExport ? '#ffffff' : 'transparent'}"><g id="board-rot"${rot ? ` transform="matrix(${ROT_M[rot].join(' ')})"` : ''}>${parts.join('')}</g></svg>`;
  return { svg, parts, under: [iUnder, iTok], tokens: [iTok, iOver], over: [iOver, parts.length], uiToks, uiLetters };
}

// Next-turn danger from one army: where its units can shoot after a normal
// move (M + longest range) and charge (M + the 2D6 charge roll: likely >= 80%,
// possible >= 40%). Terrain and line of sight are ignored and the edge is
// blurred ~1": a planning envelope, not a measurement.
// ---- exposure heat map: for each 1" square, how much of that army can reach it next turn — 1 for each unit that can
// shoot it after a normal move (move + range, no line of sight), plus each unit's chance to charge it (move, then a
// 2D6 charge: rule 11.04 odds). Tap a square for the list.
function threatsAt(side, x, y, toks = placed().filter(t => t.side === side)) {
  const out = [];
  for (const t of toks) {
    const maxR = t.u.ranges.length ? Math.max(...t.u.ranges) : 0;
    let dmin = Infinity;
    for (const m of t.models) dmin = Math.min(dmin, Math.hypot(x - (t.x + m.dx), y - (t.y + m.dy)) - Math.max(m.fp.r ?? 0, m.fp.rx ?? 0, m.fp.hw ?? 0));
    const shoot = maxR > 0 && dmin <= t.u.move + maxR;
    // or Advance (M + D6) and shoot its Assault weapons (every gun, with a rule for it): the chance the roll is enough
    const aR = t.u.assaultRanges?.length ? Math.max(...t.u.assaultRanges) : 0;
    const advance = !shoot && aR > 0 ? advanceOdds(dmin - t.u.move - aR, t.u.advance) : 0;
    const charge = t.u.melee ? chargeOdds(chargeRollNeeded(Math.max(0, dmin - t.u.move))) : 0;
    if (shoot || advance > 0.005 || charge > 0.005) out.push({ tk: t.tk, name: t.u.cu.name, shoot, advance, charge });
  }
  return out;
}
const heatCache = { key: null, cells: null, max: 0 };
function heatCells(side) {
  const toks = placed().filter(t => t.side === side);
  const key = side + JSON.stringify(toks.map(t => [t.tk, t.x, t.y, t.rot, t.per, t.gap]));
  if (heatCache.key === key) return heatCache;
  const cells = [];
  let max = 0;
  for (let y = 0; y < BOARD.h; y++) for (let x = 0; x < BOARD.w; x++) {
    const th = threatsAt(side, x + 0.5, y + 0.5, toks);
    const s = th.reduce((a, t) => a + (t.shoot ? 1 : t.advance) + t.charge, 0);
    if (s > 0) { cells.push({ x, y, s }); max = Math.max(max, s); }
  }
  Object.assign(heatCache, { key, cells, max });
  return heatCache;
}
function heatSvg(side, at = null) {
  const h = heatCells(side);
  if (!h.cells.length) return at ? `<circle id="heat-at" cx="${f2(at.x)}" cy="${f2(at.y)}" r="0.6" fill="none" stroke="#111" stroke-width="0.2" pointer-events="none"/>` : '';
  return heatLayer({ side, cells: h.cells, max: h.max, at }).svg;
}

function dangerSvg(b) {
  const side = b.danger;
  if (!side) return '';
  const kinds = b.dangerKinds ?? { shoot: true, charge: true };
  if (kinds.heat) {
    return heatSvg(side, b.heatAt ?? null);
  }
  // shooting: hatched squares (what they can see and reach); charges: solid. All of it on the board only.
  const charges = kinds.charge ? placed().filter(x => x.side === side).map(t => {
    const likely = t.u.melee ? chargeReach(t.u.move, 0.8) : null, possible = t.u.melee ? chargeReach(t.u.move, 0.4) : null;
    return { models: layerModelsOf([t]), likely: likely || null, possible: possible || null };
  }) : [];
  const shoot = kinds.shoot ? shootCells(side) : null;
  return dangerLayer({ side, color: C[side], shoot, shootAdvance: shoot?.adv ?? null, charges, board: BOARD }).svg;
}

// Where an army can shoot next turn, square by square (1"): a square is hatched when a unit of that army can move
// (a normal move: its M, round the walls it cannot cross) to somewhere a model of it can SEE the square (13.x sight
// lines through the layout's terrain, a 32 mm base as the target) with the square within its longest gun's range
// (sight.shotReachCells). `adv`: the squares only its ASSAULT weapons reach, after an Advance (M + D6, counted at
// the full 6" plus its +N to Advance rolls: 10.05; every gun counts when a rule lets it shoot after an Advance,
// adapter.advanceRules). Cached per unit position, so dragging your own units does not recompute it.
const dzCache = new Map();
function reachOf(l, t, move, range) {
  const key = `${l.id}|${t.tk}|${t.x.toFixed(2)}|${t.y.toFixed(2)}|${t.rot}|${t.models.length}|${move}|${range}|${t.models.map(m => `${m.dx.toFixed(1)},${m.dy.toFixed(1)}`).join(';')}`;
  let v = dzCache.get(key);
  if (v) return { v, fresh: false };
  const t1 = performance.now();
  const r = shotReachCells({ x: t.x, y: t.y, models: t.models, keywords: t.u.cu.keywords ?? [] }, l.pieces, { move, range });
  v = r.cells;
  console.log(`[board] shooting danger: ${t.u.cu.name} (M${move}" + ${range}") reaches ${v.reduce((s, c) => s + c, 0)} squares from ${r.spots} spot(s) in ${Math.round(performance.now() - t1)} ms`);
  dzCache.set(key, v);
  if (dzCache.size > 300) dzCache.delete(dzCache.keys().next().value);
  return { v, fresh: true };
}
function shootCells(side) {
  const l = currentLayout();
  if (!l) return null;
  const t0 = performance.now();
  let fresh = 0;
  const acc = { cols: 44, rows: 60, step: 1, cells: new Uint8Array(44 * 60) };
  const adv = { cols: 44, rows: 60, step: 1, cells: new Uint8Array(44 * 60) };
  const toks = placed().filter(x => x.side === side && x.u.ranges.length);
  for (const t of toks) {
    const r = reachOf(l, t, t.u.move, Math.max(...t.u.ranges));
    if (r.fresh) fresh++;
    for (let k = 0; k < r.v.length; k++) if (r.v[k]) acc.cells[k] = 1;
  }
  const advancers = [];
  for (const t of toks.filter(x => x.u.assaultRanges?.length)) {
    const r = reachOf(l, t, t.u.move + advanceMax(t.u.advance), Math.max(...t.u.assaultRanges));
    if (r.fresh) fresh++;
    let added = 0;
    for (let k = 0; k < r.v.length; k++) if (r.v[k] && !acc.cells[k]) { if (!adv.cells[k]) added++; adv.cells[k] = 1; }
    const rules = (t.u.advance?.from ?? []).map(f => `${f.name}: ${f.what}`).join(', ');
    advancers.push(`${t.u.cu.name} (Advance up to ${advanceMax(t.u.advance)}", ${Math.max(...t.u.assaultRanges)}" ${t.u.advance?.shootAll ? 'any gun' : 'Assault'}${rules ? ` - ${rules}` : ''}: +${added})`);
  }
  const n = acc.cells.reduce((s, c) => s + c, 0), na = adv.cells.reduce((s, c) => s + c, 0);
  if (fresh) console.log(`[board] shooting danger from ${side}: ${n} of ${acc.cells.length} squares after a normal move, ${na} more after an Advance${advancers.length ? ` - ${advancers.join(', ')}` : ' (no Assault weapons)'} (${fresh} reach(es) worked out, ${Math.round(performance.now() - t0)} ms)`);
  return { ...acc, n, total: acc.cells.length, adv: { ...adv, n: na } };
}
/** One rectangle per run of marked squares down a column. */

// Where an army's reserves can be set up in this step (planeval.arrivalZones): hatched = within 6" of an edge
// (any unit in reserves), tinted = anywhere for a Deep Strike unit; nothing within 8" of the other army's models.
function arriveInfo(b) {
  const X = b.arrive, Y = X === 'A' ? 'B' : 'A';
  const p = plan(), l = currentLayout();
  if (!X || !p || !l) return null;
  const toks = placed();
  const round = Math.max(2, curIndex());      // step N = battle round N; at Deploy and Turn 1 it shows the first arrivals (round 2)
  const onBoard = new Set([...toks.map(t => t.tk), ...embarkedIn(stepTokens()).keys()]);
  const army = ctx.state.armies[X];
  const off = army.units.filter(u => !onBoard.has(`${X}:${u.key}`));
  const ds = (list) => list.filter(u => unitInfo(X, u.key)?.flags?.deepStrike);
  const zone = DEPLOYMENTS[l.deployment]?.zones?.find(z => z.player === zoneOf(Y))?.poly ?? null;
  return { X, Y, round, off, dsOff: ds(off), dsAny: ds(army.units).length > 0, zone, zones: arrivalZones(toks.filter(t => t.side === Y), round), early: earlyArrival(army) };
}
function arriveSvg(b) {
  const a = arriveInfo(b);
  if (!a) return '';
  return arriveLayer({ side: a.X, color: C[a.X], zones: a.zones, zone: a.zone, deepStrike: !!a.dsAny, board: BOARD }).svg;
}
function arriveBar() {
  const b = boardState();
  const a = arriveInfo(b);
  const short = (u) => shortName(u.name);
  return `<span class="lab tiny muted">⇣ Reserves can arrive</span>
    ${ctx.seg('board-arrive', b.arrive ?? 'off', [['off', 'Off'], ['A', 'A'], ['B', 'B']], 'compact')}
    ${arriveDetailHtml(b)}`;
}
/** With the reserves overlay on: where that army's reserves can arrive this step. */
function arriveDetailHtml(b) {
  const a = arriveInfo(b);
  const short = (u) => shortName(u.name);
  return `${a ? `<span class="tiny muted" style="flex-basis:100%" id="board-arrive-note">Battle round ${a.round}${curIndex() < 2 ? ' (the first round reserves can arrive)' : ''}${a.zones.late ? ' — a unit still in reserves at the end of round 3 is destroyed' : ''}. Hatched: wholly within 6" of an edge, for any unit in reserves${a.zones.zoneClosed ? `; not in ${a.Y}'s deployment zone before round 3` : ''} (20.04).${a.dsAny ? ` Tinted: anywhere for a Deep Strike unit (24.09).` : ` ${a.X} has no Deep Strike unit.`} Clear: within 8" of ${a.Y}'s models. Every base must fit; a unit needs room for all its models.
      ${a.early ? `<br><span id="board-arrive-early"><b>${ctx.esc(a.early.name)}</b> (${ctx.esc(a.early.owner)}): one unit a turn arrives as if the battle round were one higher, so it can come in battle round 1${a.zones.zoneClosed ? `, and into ${a.Y}'s deployment zone now` : ''}.</span>` : ''}
      <br>${a.off.length ? `Not on the board in this step: <b>${a.off.map(u => `${ctx.esc(short(u))}${a.dsOff.includes(u) ? ' (Deep Strike)' : ''}`).join(', ')}</b>.` : `All of ${a.X}'s units are on the board in this step.`}</span>` : ''}`;
}

// ---- 🛡 8" screen: everything within 8" of an army's models, where the other army's Deep Strike (24.09) and
// Infiltrators (24.20) units cannot be set up
function screenInfo(b) {
  const X = b.screen;
  if (!X || !plan()) return null;
  const Y = X === 'A' ? 'B' : 'A';
  const toks = placed().filter(t => t.side === X);
  const army = ctx.state.armies[Y];
  const flag = (f) => (army?.units ?? []).filter(u => unitInfo(Y, u.key)?.flags?.[f]).map(u => shortName(u.name));
  return { X, Y, toks, models: toks.reduce((n, t) => n + t.models.length, 0), ds: flag('deepStrike'), inf: flag('infiltrators') };
}
/** Placed tokens' models as @w40k/board/layers LayerModels: base centres in inches and the calc footprint. */
function layerModelsOf(toks) {
  return toks.flatMap(t => t.models.map(m => ({ x: t.x + m.dx, y: t.y + m.dy, fp: m.fp })));
}
function screenSvg(b) {
  const a = screenInfo(b);
  if (!a) return '';
  // the union of the circles in one flat tint, and a dashed edge where it ends
  return screenLayer({ side: a.X, color: C[a.X], range: SCREEN_RANGE, models: layerModelsOf(a.toks) }).svg;
}
function screenBar() {
  const b = boardState();
  return `<span class="lab tiny muted">🛡 8" screen</span>
    ${ctx.seg('board-screen', b.screen ?? 'off', [['off', 'Off'], ['A', 'A'], ['B', 'B']], 'compact')}
    ${screenDetailHtml(b)}`;
}
/** With the screen overlay on: what the shading means and who it keeps out. */
function screenDetailHtml(b) {
  const a = screenInfo(b);
  if (!a) return '';
  const esc = ctx.esc;
  const who = [a.ds.length ? `Deep Strike: <b>${a.ds.map(esc).join(', ')}</b>` : '', a.inf.length ? `Infiltrators: <b>${a.inf.map(esc).join(', ')}</b>` : ''].filter(Boolean).join(' · ');
  return `<span class="tiny muted" style="flex-basis:100%" id="board-screen-note">${a.models ? `Shaded: within 8" of ${a.X}'s ${a.models} model${a.models === 1 ? '' : 's'} on the board. ${ctx.state.armies[a.Y]?.practice ? 'Enemy' : `${a.Y}'s`} Deep Strike (24.09) and Infiltrators (24.20) units must be set up more than 8" away, so they cannot land in the shading.` : `None of ${a.X}'s models are on the board in this step.`}
    ${ctx.state.armies[a.Y]?.practice ? '' : `<br>${who || `${a.Y} has no Deep Strike or Infiltrators units.`}`}</span>`;
}

// ---- 📐 Bases: two base circles you line up with bases on the table photo (or anywhere on the map); the
// distance between their closest points (01.04), and how sure it is on a photo (measure.mjs)
function measInfo(m) {
  if (!m?.a || !m?.b) return null;
  const r = baseToBase(m.a, m.b);
  const key = photoKey(), shown = (boardState().settings.photoMap ?? 'both') !== 'map';
  const sa = shown && photoScaleAt(key, BOARD, m.a.x, m.a.y), sb = shown && photoScaleAt(key, BOARD, m.b.x, m.b.y);
  const err = sa && sb ? measureError({ sA: sa.s, sB: sb.s, sCorner: sa.sCorner, dist: r.edge }) : null;
  return { ...r, err, ppi: sa && sb ? Math.min(sa.s, sb.s) : null };
}
function measSvg(m) {
  if (!m?.a) return '';
  const R = (mm) => Math.max(0.18, (mm || 0) / 25.4 / 2);
  const mark = (k, p) => `<g data-meas="${k}" style="cursor:grab"><circle cx="${f2(p.x)}" cy="${f2(p.y)}" r="${f2(R(p.mm) + 0.9)}" fill="#000" fill-opacity="0.001"/>`
    + `<circle cx="${f2(p.x)}" cy="${f2(p.y)}" r="${f2(R(p.mm))}" fill="${C.ruler}" fill-opacity="0.12" stroke="${C.ruler}" stroke-width="0.1"/>`
    + `<path d="M${f2(p.x - 0.3)} ${f2(p.y)}H${f2(p.x + 0.3)}M${f2(p.x)} ${f2(p.y - 0.3)}V${f2(p.y + 0.3)}" stroke="${C.ruler}" stroke-width="0.06"/>`
    + `<text x="${f2(p.x)}" y="${f2(p.y - R(p.mm) - 0.35)}" font-size="0.8" text-anchor="middle" fill="${C.ruler}" stroke="#fff" stroke-width="0.25" paint-order="stroke" font-weight="700" font-family="system-ui,sans-serif">${k.toUpperCase()}</text></g>`;
  const i = measInfo(m);
  let line = '';
  if (i) {
    const [p, q] = [i.p, i.q], mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2;
    const txt = `${fmtBase(i.edge)}${i.err != null ? ` ±${i.err.toFixed(1)}` : ''}`;
    const w = Math.max(2.6, txt.length * 0.58 + 0.4);
    line = `<line x1="${f2(p[0])}" y1="${f2(p[1])}" x2="${f2(q[0])}" y2="${f2(q[1])}" stroke="${C.ruler}" stroke-width="0.12" pointer-events="none"/>`
      + `<g id="meas-label" pointer-events="none"><rect class="lbl" x="${f2(mx - w / 2)}" y="${f2(my - 0.8)}" width="${f2(w)}" height="1.4" rx="0.3" fill="#fff" stroke="${C.ruler}" stroke-width="0.06"/><text x="${f2(mx)}" y="${f2(my + 0.32)}" font-size="0.95" text-anchor="middle" font-weight="700" font-family="system-ui,sans-serif" fill="#111">${txt}</text></g>`;
  }
  return line + mark('a', m.a) + (m.b ? mark('b', m.b) : '');
}
function measPanel() {
  const b = boardState(), m = b.meas ?? {}, i = measInfo(m);
  const sizeSeg = (k) => m[k] ? `<div class="modrow" style="margin-top:6px"><div class="lab tiny muted">Base ${k.toUpperCase()}</div><div class="seg compact" id="board-meas-mm-${k}">${BASE_SIZES.map(v => `<button data-action="board-meas-mm" data-which="${k}" data-value="${v}" class="${v === m[k].mm ? 'on' : ''}">${v ? `${v}` : 'Point'}</button>`).join('')}</div></div>` : '';
  return `<div class="card" id="board-meas">
    <div class="row" style="gap:6px;align-items:baseline"><span class="title grow">📐 Base to base</span>${m.a ? '<button class="chip" data-action="board-meas-clear">Clear</button>' : ''}</div>
    ${i ? `<div style="font-size:28px;font-weight:800;line-height:1.1" id="board-meas-edge">${fmtBase(i.edge)}${i.err != null ? ` <span class="small muted" style="font-weight:600">± ${i.err.toFixed(1)}"</span>` : ''}</div>
      <div class="tiny muted" id="board-meas-centre">Centre to centre ${i.centre.toFixed(1)}"${i.ppi ? ` · the photo shows ${Math.round(i.ppi)} px per inch there` : ''}</div>`
      : `<div class="small" style="margin-top:4px">${m.a ? 'Tap the second base.' : 'Tap a base, then another.'}</div>`}
    ${sizeSeg('a')}${sizeSeg('b')}
    <div class="tiny muted" style="margin-top:6px">Drag a circle onto the base in the photo (zoom in with ＋ first), and pick the base size: the number is between the closest edges, as 40k measures. <b>Point</b> measures to a spot (a hull, an objective's centre). A tap with both down starts again.
    ${i?.err != null ? ' The ± is an estimate from how sharp the photo is there and how well the corners were tapped: a photo from higher and more square-on is better. Not a table ruling.' : ' Add a table photo (below) to measure on the real table.'}</div>
    <div class="tiny" style="margin-top:6px"><a href="./ar-test.html" id="ar-test-link">Live AR measuring test →</a> <span class="muted">checks whether this tablet can measure the table in AR, and how accurately.</span></div>
  </div>`;
}

function rulerSvg(r) {
  if (!r) return '';
  const { x1, y1, x2, y2 } = r;
  return `<line x1="${f2(x1)}" y1="${f2(y1)}" x2="${f2(x2)}" y2="${f2(y2)}" stroke="${C.ruler}" stroke-width="0.12"/>`
    + `<circle cx="${f2(x1)}" cy="${f2(y1)}" r="0.25" fill="${C.ruler}"/>` + label((x1 + x2) / 2, (y1 + y2) / 2, `${Math.hypot(x2 - x1, y2 - y1).toFixed(1)}"`, 'ruler-label');
}

function label(x, y, text, id = '') {
  return `<g ${id ? `id="${id}"` : ''}><rect class="lbl" x="${f2(x - 1.3)}" y="${f2(y - 0.75)}" width="2.6" height="1.3" rx="0.3" fill="#ffffff" stroke="${C.ruler}" stroke-width="0.05"/><text x="${f2(x)}" y="${f2(y + 0.3)}" font-size="0.85" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="700" fill="${C.ruler}">${text}</text></g>`;
}

/** On the map and the phone's Place strip, after the name: 👑 for the Warlord's unit, 🎖 and the enhancement's
 *  first word (two Telemons: "🎖Augury", "🎖Memento"). */
function enhTag(cu) {
  const { enh, warlord } = unitBadges(cu);
  return `${warlord.length ? ' 👑' : ''}${enh.length ? ` 🎖${ctx.esc(enh.map(x => x.name.split(/\s+/)[0]).join('/'))}` : ''}`;
}
function shortName(n) {
  // a cut name keeps its "(2)": two units of one datasheet must not read the same on the map and in the cards
  const m = / \(\d+\)$/.exec(n), tail = m ? m[0] : '', s = tail ? n.slice(0, -tail.length) : n;
  return n.length > 22 ? `${s.slice(0, 21 - tail.length)}…${tail}` : n;
}

function closestCentres(a, b) {
  let best = null, bd = Infinity;
  for (const ma of a.models) for (const mb of b.models) {
    const p = [a.x + ma.dx, a.y + ma.dy], q = [b.x + mb.dx, b.y + mb.dy];
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d < bd) { bd = d; best = [p, q]; }
  }
  return best;
}

// ---------------------------------------------------------------------------
// HTML around the SVG

/** Plan steps (Deploy, Turn 1, ...), ＋ Next turn, ⑂ Branch here and Move / Ruler. */

// ---- 🗺 Layouts (1.195.0): every layout and mission my disposition can meet, on Plan, one tap away. The
// opponent's Force Disposition picks the pair of primaries (MATCHUPS); A / B / C the map. Each layout keeps its own
// plan (planKey: layout + lists), so going back finds it as it was. An empty layout can start from a copy of the plan
// made on another one, moved by objective role (layoutcopy.mjs); "👻 Ghost" draws where that plan's units would be here.
const meSide = () => (ctx.state.armies[ctx.me?.()] ? ctx.me() : 'A');
const layoutOfKey = (key) => LAYOUTS.find(l => l.id === String(key ?? '').split('|')[0]) ?? null;
/** Units of a side placed anywhere in a plan (its plans, not the live table). */
function unitsPlaced(root, X) {
  const tks = new Set();
  for (const vv of root?.variants ?? []) if (!vv.live) for (const st of vv.steps ?? []) for (const [tk, p] of Object.entries(st?.tokens ?? {})) if (tk.startsWith(`${X}:`) && (Number.isFinite(p?.x) || p?.in)) tks.add(tk);
  return tks.size;
}
/** My disposition and the opponent's on a layout (mine is the one I have, where the pairing has it). */
function layoutSides(l) {
  const me = meSide(), [d1, d2] = layoutDisps(l), mine = d2 === dispOf(me) ? d2 : d1 === dispOf(me) ? d1 : d1;
  const theirs = mine === d1 ? d2 : d1, ms = missionsFor(mine, theirs);
  return { mine, theirs, my: ms.A, their: ms.B };
}
/** Layouts with a plan of mine for these two lists: [{ key, layout, units, root }]. */
function layoutPlans() {
  const b = boardState(), sig = ctx.signature(), me = meSide(), out = [];
  for (const [key, root] of Object.entries(b.plans ?? {})) {
    if (!key.endsWith(`|${sig}`)) continue;
    const layout = layoutOfKey(key), units = unitsPlaced(root, me);
    if (layout && units) out.push({ key, layout, units, root });
  }
  return out.sort((x, y) => x.layout.id.localeCompare(y.layout.id));
}
const layoutName = (l) => `Layout ${layoutLetter(l.variant)} · ${DEPLOYMENTS[l.deployment]?.name ?? ''}`;
const layoutWithMission = (l) => `${layoutName(l)} · ${layoutSides(l).my ?? '?'}`;
/** A unit's size from its centre (for fitting it inside a deployment zone). */
function unitRadius(tk) {
  const [s, k] = tk.split(':'), u = unitInfo(s, k);
  if (!u) return 1.5;
  let r = 0;
  for (const m of tokenModels(u, {})) { const fp = m.fp ?? {}; r = Math.max(r, Math.hypot(m.dx, m.dy) + (fp.r ?? Math.max(fp.rx ?? 0, fp.hw ?? 0, 0.6))); }
  return Math.max(1, Math.min(5, r));
}
/** A unit's models as round bases from its centre, as placed at pos (for fitting units in a zone without overlaps). */
function unitShape(tk, pos) {
  const [sd, k] = tk.split(':'), u = unitInfo(sd, k);
  if (!u) return null;
  return tokenModels(u, pos).map(m => { const fp = m.fp ?? {}; return { dx: m.dx, dy: m.dy, r: fp.r ?? Math.max(fp.rx ?? 0, fp.hw ?? 0, fp.hh ?? 0, 0.6) }; });
}
/** A small map of a layout: the two deployment zones (mine in my colour) and the objectives. */
function layoutThumb(l) {
  const dep = DEPLOYMENTS[l.deployment], me = meSide(), myZone = zoneOf(me);
  const zones = (dep?.zones ?? []).map(z => `<polygon points="${z.poly.map(p => p.join(',')).join(' ')}" fill="${z.player === myZone ? C[me] : C[otherSide(me)]}" opacity="0.35"/>`).join('');
  const objs = l.objectives.map(o => `<circle cx="${o.x}" cy="${o.y}" r="1.9" fill="#1f1f1f"/>`).join('');
  return `<svg class="lay-thumb" viewBox="0 0 ${BOARD.w} ${BOARD.h}" aria-hidden="true"><rect width="${BOARD.w}" height="${BOARD.h}" fill="${C.mat}"/>${zones}${objs}</svg>`;
}
function layoutPickHtml() {
  const esc = ctx.esc, me = meSide(), opp = otherSide(me), myD = dispOf(me), cur = currentLayout(), locked = setupLocked();
  const planned = new Map(layoutPlans().map(p => [p.layout.id, p]));
  const order = [dispOf(opp), ...DISPOSITIONS.map(d => d.id).filter(d => d !== dispOf(opp))];
  const groups = order.map(d => {
    const ms = missionsFor(myD, d), lays = layoutsFor(myD, d);
    return `<div class="lay-grp" data-disp="${esc(d)}"><div class="lay-grp-h small"><b>${esc(ms.A ?? '?')}</b> <span class="muted">v ${esc(ms.B ?? '?')}</span>
        <span class="tiny muted">· they: ${esc(dispositionName(d))}${listDisp(opp) === d ? ' (their list)' : ''}</span></div>
      <div class="lay-row">${lays.map(l => {
        const p = planned.get(l.id), on = cur?.id === l.id;
        return `<button class="lay-btn${on ? ' on' : ''}" data-action="board-lay-go" data-disp="${esc(d)}" data-layout="${esc(l.id)}" aria-pressed="${on}" ${locked && !on ? 'disabled' : ''} title="${esc(layoutName(l))}: you play ${esc(ms.A ?? '?')}, they play ${esc(ms.B ?? '?')}">${layoutThumb(l)}
          <span class="lay-txt"><b>${layoutLetter(l.variant)}</b> ${esc(DEPLOYMENTS[l.deployment]?.name ?? '')}<span class="tiny lay-st${p ? ' done' : ''}">${on ? '● on the map' : p ? `✓ ${p.units} placed` : 'not planned'}</span></span></button>`;
      }).join('')}</div></div>`;
  }).join('');
  return `<div class="lay-pick" id="board-lay-picker">
    ${locked ? `<div class="lockbox" id="board-lay-lock"><span class="grow">🔒 A game is on the tracker: the layout is locked so the map does not change under it.</span><button class="btn ghost" data-action="board-setup-unlock">Change anyway</button></div>` : ''}
    <div class="tiny muted" style="margin:6px 0">You: <b>${esc(dispositionName(myD))}</b>. Each row is a disposition they could bring (the pair of primaries it makes), each card a map. Every layout keeps its own plan.</div>
    ${groups}</div>`;
}
/** The steps row's 🗺 chip on Plan: the layout on the map; it opens every layout and mission (1.195.0). */
function layoutChipHtml() {
  // (on the Deploy step only, with the rest of the map set-up: on a turn step the row is full and would push the map down)
  if (ctx.state.view === 'table' || livePlan() || !planRoot() || curIndex() !== 0) return '';
  const l = currentLayout();
  if (!l) return '';
  const b = boardState(), ms = missionsFor(dispOf('A'), dispOf('B')), me = meSide(), open = !!b.layPick;
  return `<button class="chip nocheck${open ? ' on' : ''}" data-action="board-lay-pick" id="board-lay-pick" aria-expanded="${open}" title="${ctx.esc(`${layoutName(l)} · you play ${ms[me] ?? '?'} v ${ms[otherSide(me)] ?? '?'}: every layout and mission`)}">🗺 Layout ${layoutLetter(l.variant)} ${open ? '▴' : '▾'}</button>`;
}
function layoutBarHtml() {
  if (ctx.state.view === 'table' || livePlan() || !planRoot()) return '';
  const l = currentLayout();
  if (!l) return '';
  const b = boardState(), esc = ctx.esc, me = meSide(), opp = otherSide(me), open = !!b.layPick && curIndex() === 0;
  const ms = missionsFor(dispOf('A'), dispOf('B'));
  const others = layoutPlans().filter(p => p.layout.id !== l.id);
  const root = planRoot(), empty = unitsPlaced(root, me) === 0;
  const from = others.find(p => p.key === b.layFrom) ?? others[0];
  const ghostOn = others.some(p => p.key === b.layGhost);
  const name = (tk) => { const [s, k] = tk.split(':'); return unitInfo(s, k)?.cu.name ?? tk; };
  const note = b.layNote?.to === l.id ? b.layNote : null;
  // (only when there is something to show: the map keeps its place on screen otherwise)
  if (!open && !note && !ghostOn && !(empty && from)) return '';
  return `<div class="card lay-bar" id="board-lay-bar" data-layout="${esc(l.id)}">
    <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap">
      <span class="grow small" id="board-lay-now">🗺 <b>${esc(layoutName(l))}</b> · you <b>${esc(ms[me] ?? '?')}</b> <span class="muted">v ${esc(ms[opp] ?? '?')}</span></span>
      ${open ? '<button class="icon-btn" data-action="board-lay-pick" id="board-lay-close" aria-label="Close the layouts">✕</button>' : ''}
    </div>
    ${open ? layoutPickHtml() : ''}
    ${note ? `<div class="tiny" id="board-lay-note" style="margin-top:6px">📋 Copied from <b>${esc(note.from)}</b>: each unit moved by its nearest objective (home, expansion or centre) to the same one here${note.check.length ? `. Check ${note.check.length === 1 ? 'one unit' : `${note.check.length} units`}: ${[['zone', 'moved to fit your zone'], ['crowded', 'no room left in your zone (it overlaps another unit)'], ['far', 'far from every objective (placed by the nearest)']].map(([k, lab]) => { const us = note.check.filter(c => c.why === k); return us.length ? `<span data-check="${k}">${lab}: ${us.map(c => `<b>${esc(shortName(name(c.tk)))}</b>`).join(', ')}</span>` : ''; }).filter(Boolean).join('; ')}` : ''}. <button class="linkish tiny" data-action="board-lay-note-off" aria-label="Close">✕</button></div>` : ''}
    ${empty && from ? `<div class="lay-carry" id="board-lay-carry"><div class="small"><b>Start from a plan you made on another layout?</b> <span class="muted">A copy, moved by objective role: each unit keeps where it stood from its objective (home, expansion or centre) around the same kind here; on Deploy, inside your zone. The other plan stays as it is.</span></div>
      <div class="row" style="gap:6px;margin-top:6px"><select class="sel grow" data-input="board-lay-from" id="board-lay-from" aria-label="Plan to copy">${others.map(p => `<option value="${esc(p.key)}" ${p.key === from.key ? 'selected' : ''}>${esc(layoutWithMission(p.layout))} (${p.units} placed)</option>`).join('')}</select>
      <button class="btn primary" data-action="board-lay-copy" id="board-lay-copy">Copy it here</button></div></div>` : ''}
    ${others.length && (open || ghostOn) ? `<div class="row" style="gap:6px;margin-top:6px;align-items:center"><span class="tiny muted">👻 Ghost</span><select class="sel grow" data-input="board-lay-ghost" id="board-lay-ghost" aria-label="Draw the plan of another layout here"><option value="">another layout's plan: off</option>${others.map(p => `<option value="${esc(p.key)}" ${p.key === b.layGhost ? 'selected' : ''}>${esc(layoutWithMission(p.layout))}</option>`).join('')}</select></div>
      ${ghostOn ? `<div class="tiny" id="board-lay-ghost-info" style="margin-top:4px">${compareInfo()}</div>` : ''}` : ''}
  </div>`;
}
/** Copy the plan of another layout here, moved by objective role (an empty plan only: undo takes it back). */
function copyPlanFrom(key) {
  const b = boardState(), src = b.plans?.[key], from = layoutOfKey(key), to = currentLayout(), k = planKey();
  if (!src || !from || !to || !k || key === k) return false;
  const root = cloneJson(src);
  const back = root.variants?.[root.v ?? 0]?.live ? root.variants[root.v].back : root.v;
  root.variants = (root.variants ?? []).filter(v => !v.live);
  if (!root.variants.length) return false;
  root.v = Math.max(0, Math.min(back ?? 0, root.variants.length - 1));
  delete root.meta;
  const check = new Map();
  for (const vv of root.variants) {
    delete vv.score; delete vv.drill;
    vv.steps = (vv.steps ?? []).map((st, i) => {
      if (!st) return st;
      const r = carryTokens(st.tokens, from, to, { zoneA: zoneOf('A'), deploy: vv.parent == null && i === 0, radius: unitRadius, models: unitShape });
      for (const [tk, why] of Object.entries(r.flags)) if (tk.startsWith(`${meSide()}:`) && (why !== 'far' || !check.has(tk))) check.set(tk, why);
      return { ...st, tokens: r.tokens };
    });
    vv.cur = 0;
  }
  b.plans[k] = root;
  b.layNote = { to: to.id, from: layoutWithMission(from), check: [...check].map(([tk, why]) => ({ tk, why })) };
  b.sel = b.sel2 = null;
  console.log(`[board] layouts: the plan of ${from.id} copied to ${to.id} by objective role (${root.variants.length} plan${root.variants.length === 1 ? '' : 's'}; ${check.size} unit${check.size === 1 ? '' : 's'} to check)`);
  return true;
}

// ---- 🔮 Simulate (one board, S6): the what-if on the table on screen, then "Play this branch" as an engine live game.
// Both lazy (whatiftab.mjs / livegame.mjs): the engine, the AI and the sim only load when the player opens it.
/** Both armies have units on the board in this step (the engine needs two sides). */
function whatIfReady() {
  const sides = new Set(placed().map(t => t.side));
  return !!currentLayout() && sides.has('A') && sides.has('B') && !!ctx.state.armies?.A && !!ctx.state.armies?.B;
}
/** The step on screen as a CalcLiveTable (livetable.mjs): positions, embarked, and on the live table who is out / shocked. */
function whatIfTable() {
  const l = currentLayout(), g = gameNow(), lv = livePlan();
  const round = Math.max(1, lv ? g.round : curIndex());
  return liveTable({
    layout: l.id, deployment: l.deployment, round, active: g.turn ?? 'A', firstTurn: g.first ?? undefined,
    armies: ctx.state.armies, placed: placed(), embarked: Object.fromEntries(embarkedIn(stepTokens())),
    out: lv ? Object.keys(lv.out ?? {}) : [], shock: lv ? Object.keys(lv.shock ?? {}).filter(tk => lv.shock[tk]) : [],
    // a game under way: the tracker's CP and VP (a plan starts both at 0)
    ...(lv && g.started && g.cp ? { cp: { A: g.cp.A ?? 0, B: g.cp.B ?? 0 } } : {}),
    ...(lv && g.started && g.vp ? { vp: { A: g.vp.A ?? 0, B: g.vp.B ?? 0 } } : {}),
  });
}
/** The 🔮 Simulate button: on the map under 🧊 3D (it takes no row, so the board does not move), once both armies are on the board. */
function whatIfChipHtml() {
  if (!whatIfReady()) return '';
  return '<button class="chip board-3d-btn board-whatif-btn" data-action="board-whatif" id="board-whatif" aria-label="Simulate" title="Simulate from this table: the engine plays the game on from here many times (the AI on both seats); compare options, then play a branch on">🔮<span class="lbl"> Simulate</span></button>';
}
/**
 * A Simulate module (whatiftab / livegame): loaded on demand and, offline, only from the service worker's cache, which
 * holds it once Simulate has been opened online (sw.js LAZY). A failed load says so instead of a TypeError.
 */
async function loadOnDemand(load, what) {
  let mod = null, err = null;
  try { mod = await load(); } catch (e) { err = e; }
  if (mod) return mod;
  console.warn(`[whatif] ${what} did not load (online: ${navigator.onLine}):`, err);
  throw new Error(navigator.onLine === false
    ? 'you are offline, and Simulate has not been opened on this device with a connection yet (it is kept for offline use once opened online)'
    : `its code did not load (${err?.message ?? 'no module'}); check the connection and try again`);
}
/** The what-if's and the live game's board in the calc's look (calcmap.mjs calcTheme, @w40k/board BoardUIOptions.theme). */
function whatIfTheme(l, { boardMap = false } = {}) {
  // (#board-map, the group id, is the calc's own board's only: the planner's board, never the what-if's over it)
  const { mapGroupId, ...theme } = calcTheme({ C, featureFill, zoneA: zoneOf('A'), pieces: l.pieces });
  return boardMap ? { ...theme, mapGroupId } : theme;
}
// ---- One board (the planner -> BoardUI move): the Board is @w40k/board's BoardUI over a PlannerSession (boardui.mjs,
// lazy), the default since P5 (the whole calc e2e passes there). ?board=legacy is the calc's own board, kept as a
// fallback for one release. The map's quarter turn is BoardUI's view rotation (USER DECISION, P3: rotate.ts).
const BOARD_UI = typeof location !== 'undefined' && new URLSearchParams(location.search).get('board') !== 'legacy';
let boardUiHooks = null, boardUiP = null, boardUiMod = null;
/** The board host's contents: the BoardUI mount point (or, ?board=legacy, the calc's SVG map); then the map's extras. */
function boardHostHtml() {
  const extras = `${terrainKeyHtml()}${view3dBtn()}${whatIfChipHtml()}`;
  return BOARD_UI ? `<div id="board-ui-host" class="board-ui-host"></div><div id="board-host-extras">${extras}</div>` : `${boardSvg()}${extras}`;
}
/**
 * BoardUI's board: the calc's overlays (zones of danger, arrival, screens, rings, start outline, ghost, Scout ghost, charge
 * marks under the units; notes, trails, plan, play-out, hints, objective control, the gap line, sight lines, ruler,
 * base to base over them) as BoardUI layers in inches: the same markup as the calc's own board, labels at full size.
 */
function boardUiLayers() {
  const r = boardPartsOf({ view: fullView(0) });
  if (!r) return [];
  // 📷 the table photo under the map (the map faded over it: boardUiMapOpacity)
  const photo = currentPhoto(), photoMode = photo ? (boardState().settings.photoMap ?? 'both') : 'map';
  return [
    ...(photo && photoMode !== 'map' ? [photoLayer({ url: photo.url, mode: photoMode, board: BOARD })] : []),
    // (#board-rot: an empty group in board inches - the calc's anchor for inches <-> screen, its own board's turned group)
    { id: 'calc-under', slot: 'under-units', units: 'in', svg: '<g id="board-rot"></g>' + r.parts.slice(...r.under).join('') },
    // each unit as the calc draws it round its bases: its grab area (seen faintly; a press there is on the unit:
    // plannerHooks.grabAt) and its name (⏩ / ↩ / ⚔, its enhancement, passengers), in place of BoardUI's name plates
    { id: 'calc-tok', slot: 'under-units', units: 'in', svg: `<g id="calc-toks">${r.uiToks.join('')}</g>` },
    // the first letter of each model's datasheet on its base, then the calc's overlays
    { id: 'calc-letters', slot: 'over-units', units: 'in', svg: `<g id="calc-letters">${r.uiLetters.join('')}</g>` },
    { id: 'calc-over', slot: 'over-units', units: 'in', svg: r.parts.slice(...r.over).join('') },
  ];
}
/** How much of the map is drawn over the table photo (#board-map's opacity, as on the calc's board): 1 with none. */
function boardUiMapOpacity() {
  const photoMode = currentPhoto() ? (boardState().settings.photoMap ?? 'both') : 'map';
  return MAP_OVER_PHOTO[photoMode] ?? 1;
}
/** The armies for the BoardUI table (its units are replaced by the planner's): a missing side borrows the other's. */
function tableArmies() {
  const a = ctx.state.armies ?? {};
  return { A: a.A ?? a.B, B: a.B ?? a.A };
}
/** Mount / refresh the BoardUI board on the step on screen (needs a layout; the table's units are the planner's:
 * a side with no army loaded borrows the other's, so the board mounts with one army loaded). */
function syncBoardUi() {
  if (!BOARD_UI) return;
  const host = document.getElementById('board-ui-host'), l = currentLayout();
  if (!host || !l || !(ctx.state.armies?.A || ctx.state.armies?.B)) return;
  trackUiPointer();
  boardUiHooks ??= plannerHooks();
  const key = `${l.id}|${l.deployment}|${zoneOf('A')}`;
  // built already for this table: re-attach and redraw at once (a re-render must not leave the board out for a frame)
  if (boardUiMod?.attachBoardUi(host, key)) { boardUiMod.refreshBoardUi(boardUiLayers(), boardRot()); return; }
  boardUiP = (boardUiP ?? Promise.resolve()).then(async () => {
    const M = boardUiMod = await loadOnDemand(() => import('./boardui.mjs'), 'boardui');
    const inst = await M.mountBoardUi({ host, key, rotation: boardRot(), hooks: boardUiHooks, table: liveTable({ layout: l.id, deployment: l.deployment, round: 1, active: 'A', armies: tableArmies(), placed: [], embarked: {}, out: [], shock: [] }), theme: whatIfTheme(l, { boardMap: true }), mapOpacity: boardUiMapOpacity });
    M.refreshBoardUi(boardUiLayers(), boardRot());
    return inst;
  }).catch((e) => console.error('[board-ui] could not mount:', e));
}
let whatIfOpen = null;
async function openWhatIfOverlay() {
  if (whatIfOpen) return;
  const esc = ctx.esc, l = currentLayout();
  const table = whatIfTable();
  const label = `${curSteps()[curIndex()]?.name ?? 'This step'} · ${l.id} · battle round ${table.round}, ${table.active}'s turn`;
  const ov = document.createElement('div');
  ov.id = 'whatif-ov';
  ov.className = 'whatif-ov';
  ov.innerHTML = `<div class="whatif-ov-bar"><b id="whatif-ov-title">🔮 Simulate</b><span class="tiny muted grow">${esc(label)}</span><button class="btn ghost" id="whatif-close" aria-label="Close the simulation">✕ Close</button></div><div id="whatif-body" class="whatif-body"><p class="muted" id="whatif-loading">Loading the engine and the AI…</p></div>`;
  document.body.appendChild(ov);
  const state = { handle: null, live: null };
  whatIfOpen = state;
  const close = () => { try { state.handle?.destroy(); } catch (e) { console.warn('[whatif] close:', e); } ov.remove(); whatIfOpen = null; console.log('[whatif] closed'); };
  ov.querySelector('#whatif-close').addEventListener('click', close);
  const body = ov.querySelector('#whatif-body');
  console.log(`[whatif] opening on ${label}: ${Object.keys(table.tokens).length} tokens`);
  try {
    const W = await loadOnDemand(() => import('./whatiftab.mjs'), 'whatiftab');
    if (whatIfOpen !== state) return;
    body.innerHTML = '';
    const r = await W.openWhatIf(body, {
      table, label, theme: whatIfTheme(l),
      onPlayBranch: (after, option) => openLiveFromBranch(ov, body, state, after, option),
    });
    state.handle = r.handle;
  } catch (e) {
    console.error('[whatif] could not open:', e);
    body.innerHTML = `<p class="warn" id="whatif-error">The simulation could not start: ${esc(String(e?.message ?? e))}</p>`;
  }
}
/** "Play this branch": the what-if closes, the live game opens on the state after the option. */
async function openLiveFromBranch(ov, body, state, after, option) {
  try { state.handle?.destroy(); } catch (e) { console.warn('[whatif] destroy:', e); }
  state.handle = null;
  ov.querySelector('#whatif-ov-title').textContent = '▶ Live game';
  body.innerHTML = '<p class="muted" id="whatif-loading">Loading the engine…</p>';
  let L;
  try { L = await loadOnDemand(() => import('./livegame.mjs'), 'livegame'); } catch (e) {
    console.error('[whatif] live game could not load:', e);
    body.innerHTML = `<p class="warn" id="whatif-error">The live game could not start: ${ctx.esc(String(e?.message ?? e))}</p>`;
    return;
  }
  body.innerHTML = '<div class="calc-live"><div id="calc-live-board" class="calc-live-board"></div><div id="calc-live-panel" class="calc-live-panel"></div></div>';
  state.live = await L.openLiveGame({ board: body.querySelector('#calc-live-board'), panel: body.querySelector('#calc-live-panel'), state: after, theme: whatIfTheme(currentLayout()), caption: `live game · from the what-if (${option?.label ?? option?.id ?? 'option'})` });
  console.log(`[whatif] play this branch: ${option?.label ?? option?.id ?? '?'} -> live game`);
}

function stepsRowHtml() {
  const b = boardState(), p = plan(), esc = ctx.esc;
  // a game under review (1.226.0): "As played" is the game's record - no turn is added to it or dropped; an
  // alternative starts at a turn of it (⑂ What if…: the turn on screen played differently), and is planned on
  const root = p ? planRoot() : null, rvp = root ? reviewPath(root.variants, Math.min(root.v, root.variants.length - 1)) : null, ci = curIndex();
  const whatIf = rvp && ci >= 1 ? `<button class="chip" data-action="board-review-branch" id="board-review-branch" data-i="${ci}" title="Play this turn differently: a branch of the game from the end of the turn before, forecast from that moment">⑂ What if… (Turn ${ci})</button>` : '';
  return `<div class="row" style="gap:6px;flex-wrap:wrap">
        ${p ? stepChipsHtml() : ''}
        ${p?.live ? '' : rvp ? `${rvp.root ? '' : '<button class="chip" data-action="board-step-add">＋ Next turn</button>'}${whatIf}` : `<button class="chip" data-action="board-step-add">＋ Next turn</button>
        <button class="chip" data-action="board-branch" id="board-branch" title="Split the plan after this turn: your decision, or a chance outcome">⑂ Branch here</button>
        ${cutInfo() ? `<button class="chip" data-action="board-plan-cut" id="board-plan-cut" title="Off plan from here: drop every planned turn after this one, so the next turn starts from where your units are now">✂ Drop later turns</button>` : ''}`}
        ${ctx.state.view === 'table' || rvp ? '' : liveIndex() >= 0 && liveBegun(planRoot().variants[liveIndex()]) ? '<span class="chip-note tiny" id="board-game-on" title="A game is under way: its table and the tracker are on Play. To start another from a different plan: New game on Play\'s 📋 Tracker">🔴 Game on: Play</span>'
          : '<button class="chip" data-action="board-live" id="board-live" title="Start the game from this plan: the table starts where this plan has your units now; the table and the tracker are on Play" aria-label="Start the game from this plan">▶ Start the game</button>'}
        ${p && !p.drill && curSteps().length > 1 ? `<button class="chip ${b.byTurn ? 'on' : ''}" data-action="board-by-turn" id="board-by-turn" aria-pressed="${!!b.byTurn}" title="Look at each battle round one player turn at a time">👥 By player turn</button>` : ''}
        <button class="chip" data-action="board-ar" id="board-ar" title="Live AR: this layout and plan over the camera view of your table">🥽 AR</button>
        ${layoutChipHtml()}
        <span class="grow"></span>
        <span class="row board-tools"><span class="row undo-host" id="board-undo-host">${undoButtons()}</span>${ctx.seg('board-mode', b.mode, [['move', '✋ Move'], ['ruler', '📏 Ruler'], ['meas', '📐 Bases']], 'compact')}</span>
        <span class="undo-note-row" id="board-undo-note-host">${undoNote()}</span>
      </div>${halfRowHtml()}${playoutTurnHtml()}`;
}

/** The later unit-vs-unit odds (cover, standing still, half range) are in: only the turn cards are drawn again, if they are on screen. */
export function boardOddsIn() {
  if (typeof document !== 'undefined' && livePlan()) nextHostsRedraw();
  const ch = typeof document !== 'undefined' ? document.getElementById('board-coach-host') : null;
  if (ch && livePlan()) ch.innerHTML = coachHtml();
}
export function boardView() {
  const st = ctx.state;
  const b = boardState();
  const esc = ctx.esc;
  if (!st.armies.A || !st.armies.B) return `<p class="hint">Load both armies to plan on the board.</p>`;
  // (a plan shared to the app is waiting: it belongs on the live table, opened as soon as the Board can)
  if (b.sharedIn && !livePlan()) { try { openLive(); } catch { /* not ready yet: the next draw tries again */ } }
  if (triMode()) return triView();
  const l = currentLayout();
  const ms = missionsFor(dispOf('A'), dispOf('B'));
  const dep = l ? DEPLOYMENTS[l.deployment] : null;
  const p = plan();
  const locked = setupLocked();
  // the mission set-up (dispositions, layout, zones) only on the Deploy step: later turns are about moving units
  const onDeploy = curIndex() === 0;
  const dispSel = (side) => `<select class="sel" data-input="board-disp" data-side="${side}" aria-label="Force Disposition of army ${side}">
      ${DISPOSITIONS.map(d => `<option value="${d.id}" ${d.id === dispOf(side) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>`;
  const toks = placed();
  const onBoard = new Set([...toks.map(t => t.tk), ...embarkedIn(stepTokens()).keys()]);
  const tray = (side) => st.armies[side].units.filter(u => !onBoard.has(`${side}:${u.key}`) && !unitInfo(side, u.key)?.dead)
    .map(u => `<button class="chip" data-action="board-place" data-side="${side}" data-key="${esc(u.key)}" style="border-color:${C[side]}">＋ ${esc(u.name)}${enhTag(u)}</button>`).join('');
  const dead = ['A', 'B'].reduce((n, X) => n + st.armies[X].units.filter(u => !onBoard.has(`${X}:${u.key}`) && unitInfo(X, u.key)?.dead).length, 0);
  const left = st.armies.A.units.length + st.armies.B.units.length - onBoard.size - dead;
  // The map comes first (one column on a phone; the left pane on a tablet): the plan
  // steps and the units still to place sit right above it, everything else below / beside.
  const wideNow = ctx.wide?.() ?? false;
  const reuse = reusablePlan();
  // plan steps, Move / Ruler and the units still to place: above the map on a phone
  // (one swipeable line), at the top of the side pane on a tablet (the map gets the height)
  const stepsRow = stepsRowHtml();
  const di = drillInfo();
  const trayHtml = di ? drillHtml(di) : left ? `<div class="unit-strip ${wideNow ? 'wrap' : ''}" id="board-tray" aria-label="Units not on the board: tap one to place it">
        <span class="tiny muted" style="flex:none">Place ${left}:</span>${['A', 'B'].map(X => (restOf(X).length >= 2 ? `<button class="chip" data-action="board-place-all" data-side="${X}" id="board-place-all-${X}" style="border-color:${C[X]}">⚡ All of ${X} (${restOf(X).length})</button>` : '')).join('')}${tray('A')}${tray('B')}</div>` : '';
  // Play › Table: the map keeps one size; the live table's cards (they change height) go under it
  const cardsNarrow = `<div id="board-live-host" style="margin-top:8px">${liveBarHtml()}${updateCardHtml()}${planBarHtml()}${hintBarHtml()}</div>
      <div id="board-models-host" style="margin-top:8px">${modelsBar()}</div>`;
  const mapNarrow = `<div class="board-wrap card" id="board-host" style="padding:4px;${wideNow ? '' : 'margin-top:8px'}">${boardHostHtml()}</div>
      <div class="row tiny muted" style="margin-top:4px;gap:6px;flex-wrap:wrap"><span class="grow" style="min-width:12em">Pinch or use ± to zoom · drag empty space to pan</span>
        <span id="board-sight-host">${sightChip()}</span><span id="board-trails-host">${trailsChip()}</span>
        <button class="icon-btn" data-action="board-zoom" data-z="0.7" aria-label="Zoom in">＋</button>
        <button class="icon-btn" data-action="board-zoom" data-z="1.4" aria-label="Zoom out">－</button>
        <button class="icon-btn" data-action="board-zoom" data-z="0" aria-label="Fit board">⤢</button>
        <button class="icon-btn" data-action="board-turn-map" id="board-turn-map" data-rot="${boardRot()}" aria-label="Turn the map a quarter turn" title="Turn the map a quarter turn (now ${boardRot()}°): sideways for a landscape screen">🔄</button></div>
      <div id="board-sight-info-host">${sightInfoHtml()}</div>`;
  return `<div id="board-dock" class="board-dock">${dockHtml()}</div><div class="blay${st.view === 'table' ? ' live-view' : ''}"><div class="col map">
    <section class="section b-steps">
      ${wideNow ? '' : stepsRow + trayHtml}
      ${wideNow ? '' : `<div id="board-treemap-host">${treeMapHtml()}</div>`}
      ${reuse ? `<div class="warnbox" id="board-reuse" style="display:flex;gap:8px;align-items:center"><span class="grow">You planned this layout with this list against <b>${esc(reuse.vs)}</b> (${reuse.n} unit positions).</span><button class="btn primary" data-action="board-reuse">Use my deployment</button></div>` : ''}
      ${st.view === 'table' ? `${mapNarrow}${cardsNarrow}` : `${cardsNarrow}${mapNarrow}`}
      ${layoutBarHtml()}
    </section>
    </div><div class="col side">
    ${wideNow ? `<section class="section">${stepsRow}<div id="board-treemap-host">${treeMapHtml()}</div></section>` : ''}
    <section class="section" id="board-panel">${selectionPanel()}</section>
    <div id="board-coach-host">${coachHtml()}</div>
    <div id="board-update-host">${updateHostHtml()}</div>
    <div id="board-warnings-host">${stepWarningsHtml()}</div>
    ${wideNow && trayHtml ? `<section class="section">${trayHtml}</section>` : ''}
    ${onDeploy ? '' : `<section class="section"><div class="row" style="gap:6px" id="board-setup-turn">
      <span class="tiny muted grow">Dispositions, layout and zones are set on the Deploy step.</span>
      <button class="btn ghost" data-action="board-share">⇪ Share image</button>
      <button class="btn ghost" data-action="share-link" data-from="board" id="share-board">🔗 Share link</button></div>
      ${ctx.shareLinkHtml?.('board') ?? ''}</section>`}
    <div id="board-score-host">${scoreCardHtml()}</div>
    <div id="board-notes-host">${notesCardHtml()}</div>
    ${(onDeploy || plan()?.live) && libHtml() ? `<section class="section">${libHtml()}</section>` : ''}
    ${!onDeploy ? '' : `<section class="section"><div class="card" id="board-setup">
      ${locked ? `<div class="lockbox" id="board-setup-lock"><span class="grow">🔒 Mission set-up locked: a game is on the tracker (round ${ctx.gameRound?.() ?? '?'}). Changing it now changes both primaries and the map under that game.</span>
        <button class="btn ghost" data-action="board-setup-unlock" id="board-setup-unlock">Change anyway</button></div>` : ''}
      <fieldset class="plain" ${locked ? 'disabled' : ''}>
      <div class="row" style="gap:8px">
        <div class="grow"><div class="lab tiny muted">A · ${esc(st.armies.A.faction)}</div>${dispSel('A')}</div>
        <div class="grow"><div class="lab tiny muted">B · ${esc(st.armies.B.faction)}</div>${dispSel('B')}</div>
      </div>
      ${['A', 'B'].filter(dispOverridden).map(X => `<div class="warnbox" id="board-disp-override-${X}" style="display:flex;gap:8px;align-items:center"><span class="grow"><b>${X}</b> is set to <b>${esc(dispositionName(dispOf(X)))}</b> here, but ${X}'s list says <b>${esc(dispositionName(listDisp(X)))}</b>. The missions and layouts follow the one set here.</span>
        <button class="btn" data-action="board-disp-list" data-side="${X}">Use the list's</button></div>`).join('')}
      <div class="tiny muted" id="board-layout-source" style="margin-top:8px">Layouts: ${esc(LAYOUTS_SOURCE.version)} (${esc(LAYOUTS_SOURCE.date)}; ${esc(LAYOUTS_SOURCE.note)}). Checked ${esc(longDate(LAYOUTS_SOURCE.checked))}: ${esc(LAYOUTS_SOURCE.sample)}.</div>
      <div class="row" style="margin-top:6px">${ctx.chip('board-measure', !!b.measure, '📏 Table set-up measurements', 'id="board-measure-chip"')}</div>
      <div class="modrow" style="margin-top:8px"><div class="lab">Layout (official GW 11e)</div>${ctx.seg('board-variant', l?.variant ?? 1, [[1, 'Layout A'], [2, 'Layout B'], [3, 'Layout C']], 'compact')}</div>
      <div class="small" style="margin-top:8px" id="board-mission"><b>A</b> plays <b>${esc(ms.A ?? '?')}</b> · <b>B</b> plays <b>${esc(ms.B ?? '?')}</b><br><span class="muted">${esc(dep?.name ?? '')} · A deploys in the <span style="color:var(--side-a-ink)">blue</span> zone</span></div>
      </fieldset>
      <div class="row" style="margin-top:8px;gap:6px">
        <button class="btn ghost grow" data-action="board-swap-zones" ${locked ? 'disabled' : ''}>⇅ Swap zones</button>
        <button class="btn ghost grow" data-action="board-share">⇪ Share image</button>
        <button class="btn ghost grow" data-action="share-link" data-from="board" id="share-board">🔗 Share link</button>
      </div>
      ${ctx.shareLinkHtml?.('board') ?? ''}
    </div></section>`}
    <section class="section">
      <div class="row" style="gap:6px;flex-wrap:wrap;align-items:center" id="board-danger-bar">${dangerBar()}</div>
      <div class="row" style="gap:6px;margin-top:6px;flex-wrap:wrap;align-items:center" id="board-arrive-bar">${arriveBar()}</div>
      <div class="row" style="gap:6px;margin-top:6px;flex-wrap:wrap;align-items:center" id="board-screen-bar">${screenBar()}</div>
      ${ctx.state.view === 'table' ? '' : planToolsHtml()}
    </section>
  </div></div>`;
}

// ---------------------------------------------------------------------------
// Tablet: three columns — my army | steps, map and plan tools | the opponent's army

const otherSide = (X) => (X === 'A' ? 'B' : 'A');
const sideInk = (X) => `var(--side-${X.toLowerCase()}-ink)`;

function triView() {
  const st = ctx.state, b = boardState(), esc = ctx.esc;
  const me = st.armies[ctx.me?.()] ? ctx.me() : 'A', opp = otherSide(me);
  const onDeploy = curIndex() === 0;
  const reuse = reusablePlan();
  const di = drillInfo();
  // Play › Table: the map keeps one size (as tall as the screen allows); what changes height goes under it
  const live = st.view === 'table';
  const aboveMap = `      ${onDeploy ? triSetupRow() : ''}
      <div id="board-meas-host">${b.mode === 'meas' ? `<div style="margin-bottom:8px">${measPanel()}</div>` : ''}</div>
      ${di ? drillHtml(di) : ''}
      ${reuse ? `<div class="warnbox" id="board-reuse" style="display:flex;gap:8px;align-items:center"><span class="grow">You planned this layout with this list against <b>${esc(reuse.vs)}</b> (${reuse.n} unit positions).</span><button class="btn primary" data-action="board-reuse">Use my deployment</button></div>` : ''}
      <div id="board-live-host">${liveBarHtml()}${updateCardHtml()}${planBarHtml()}${hintBarHtml()}</div>
      <div id="board-models-host">${modelsBar()}</div>
`;
  const mapBlock = `      <div class="board-wrap card" id="board-host" style="padding:4px">${boardHostHtml()}</div>
      <div class="row tiny muted" style="margin-top:4px;gap:6px;flex-wrap:wrap"><span class="grow" style="min-width:12em">Pinch or ± to zoom · drag to pan · tap a unit here or in its list</span>
        <span id="board-sight-host">${sightChip()}</span><span id="board-trails-host">${trailsChip()}</span>
        <button class="icon-btn" data-action="board-zoom" data-z="0.7" aria-label="Zoom in">＋</button>
        <button class="icon-btn" data-action="board-zoom" data-z="1.4" aria-label="Zoom out">－</button>
        <button class="icon-btn" data-action="board-zoom" data-z="0" aria-label="Fit board">⤢</button>
        <button class="icon-btn" data-action="board-turn-map" id="board-turn-map" data-rot="${boardRot()}" aria-label="Turn the map a quarter turn" title="Turn the map a quarter turn (now ${boardRot()}°): sideways for a landscape screen">🔄</button></div>
      <div id="board-sight-info-host">${sightInfoHtml()}</div>
`;
  return `<div class="tri ${onDeploy ? 'deploy' : ''}${live ? ' live-view' : ''}${live && livePlan() ? ' coached' : ''}${b.byTurn && curSteps().length > 1 ? ' byturn' : ''}" id="board-tri" data-me="${me}">
    <aside class="tri-l tri-army" id="board-army-${me}" data-side="${me}" style="--side-ink:${sideInk(me)}">${live ? `<div id="board-coach-host">${coachHtml()}</div>` : ''}<div id="board-army-${me}-in">${armyColInner(me)}</div></aside>
    <div class="tri-c">
      <section class="section b-steps">${stepsRowHtml()}<div id="board-treemap-host">${treeMapHtml()}</div></section>
      ${live ? `${mapBlock}${aboveMap}` : `${aboveMap}${mapBlock}`}
      ${layoutBarHtml()}
    </div>
    <div class="tri-t">
      <div id="board-update-host">${updateHostHtml()}</div>
      <div id="board-warnings-host">${stepWarningsHtml()}</div>
      <div id="board-notes-host">${notesCardHtml()}</div>
    ${(onDeploy || plan()?.live) && libHtml() ? `<section class="section">${libHtml()}</section>` : ''}
      <section class="section">${triBelowMap(onDeploy)}${ctx.state.view === 'table' ? '' : planToolsHtml()}</section>
    </div>
    <aside class="tri-r tri-army" id="board-army-${opp}" data-side="${opp}" style="--side-ink:${sideInk(opp)}"><div id="board-army-${opp}-in">${armyColInner(opp)}</div></aside>
  </div>`;
}

/** Deploy step, above the map: the layout letter, the deployment, swap zones (locked during a game). */
function triSetupRow() {
  const l = currentLayout(), dep = l ? DEPLOYMENTS[l.deployment] : null, locked = setupLocked();
  return `<div class="card tri-setup" id="board-setup">
    ${locked ? `<div class="lockbox" id="board-setup-lock"><span class="grow">🔒 Mission set-up locked: a game is on the tracker (round ${ctx.gameRound?.() ?? '?'}). Changing it now changes both primaries and the map under that game.</span>
      <button class="btn ghost" data-action="board-setup-unlock" id="board-setup-unlock">Change anyway</button></div>` : ''}
    <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
      <fieldset class="plain row" style="gap:8px;align-items:center" ${locked ? 'disabled' : ''}><span class="lab tiny muted">Layout</span>${ctx.seg('board-variant', l?.variant ?? 1, [[1, 'A'], [2, 'B'], [3, 'C']], 'compact')}</fieldset>
      <span class="small grow">${ctx.esc(dep?.name ?? '')}</span>
      <button class="btn ghost" data-action="board-swap-zones" ${locked ? 'disabled' : ''}>⇅ Swap zones</button>
    </div></div>`;
}

/** Below the map: on Deploy the rest of the set-up (missions, measurements, sources); always Share. */
function triBelowMap(onDeploy) {
  const b = boardState(), esc = ctx.esc, l = currentLayout(), dep = l ? DEPLOYMENTS[l.deployment] : null;
  const ms = missionsFor(dispOf('A'), dispOf('B'));
  const share = `<button class="btn ghost" data-action="board-share">⇪ Share image</button>
      <button class="btn ghost" data-action="share-link" data-from="board" id="share-board">🔗 Share link</button>`;
  if (!onDeploy) return `<div class="row" style="gap:6px;align-items:center;flex-wrap:wrap" id="board-setup-turn">
      <span class="tiny muted grow">Dispositions, layout and zones are set on the Deploy step.</span>${share}</div>${ctx.shareLinkHtml?.('board') ?? ''}`;
  return `<div class="small" id="board-mission"><b>A</b> plays <b>${esc(ms.A ?? '?')}</b> · <b>B</b> plays <b>${esc(ms.B ?? '?')}</b> · <span class="muted">${esc(dep?.name ?? '')} · A deploys in the <span style="color:var(--side-a-ink)">blue</span> zone</span></div>
    <div class="row" style="gap:6px;margin-top:6px;align-items:center;flex-wrap:wrap">${ctx.chip('board-measure', !!b.measure, '📏 Table set-up measurements', 'id="board-measure-chip"')}<span class="grow"></span>${share}</div>
    ${ctx.shareLinkHtml?.('board') ?? ''}
    <details class="tiny muted" style="margin-top:6px"><summary>Where the layouts come from</summary><div id="board-layout-source">Layouts: ${esc(LAYOUTS_SOURCE.version)} (${esc(LAYOUTS_SOURCE.date)}; ${esc(LAYOUTS_SOURCE.note)}). Checked ${esc(longDate(LAYOUTS_SOURCE.checked))}: ${esc(LAYOUTS_SOURCE.sample)}.</div></details>`;
}

/** One army's column: who they are, their mission, their overlays, the matchup card when one of theirs is the target, their units. */
// ---- Practice: the whole game planned with no opponent, and its score. One row per battle round: the plan's step
// for that round (Turn N; a round not planned yet keeps the last step's positions), the objectives my units control
// there, the primary VP those score (forecast.plannedPrimary: the objectives only), what I add for kills and actions,
// my secondary VP, and the running total. Kept on the plan (variant.score, the path's first plan, like its note).
function scoreSheet() { return cleanScore(notePlan()?.score) ?? cleanScore({ ready: true }) ?? { c: [], e: [], s: [], o: [], endP: 0, endS: 0, ready: true }; }
function practiceScore() {
  const opp = practiceOpp();
  if (!opp || !planRoot() || livePlan()) return null;
  return planScore(otherSide(opp), curSteps(), scoreSheet());
}
/** The score of a plan's steps for my side (the practice score sheet; on the live table, the plan behind it). */
function planScore(me, steps, sc) {
  const opp = otherSide(me), l = currentLayout(), dep = l ? DEPLOYMENTS[l.deployment] : null;
  if (!l || !dep || !steps?.length) return null;
  const mission = missionsFor(dispOf('A'), dispOf('B'))[me] ?? null;
  const objs = objectiveSides(l, dep, zoneOf('A')).map(o => ({ id: o.id, cls: o.cls, side: o.side }));
  const owner = [], quarters = [];
  for (let r = 0; r <= MISSION_RULES.rounds; r++) {
    const toks = placedIn(steps[Math.min(r, steps.length - 1)]?.tokens).filter(t => t.side === me);
    const own = {};
    for (const o of l.objectives) {
      let oc = 0;
      for (const t of toks) if (t.u.oc) oc += ocInRange({ ...t, oc: t.u.oc }, o, l.pieces);
      if (oc > 0) own[o.id] = me;
    }
    owner.push(own);
    quarters.push(new Set(toks.map(t => (t.x < BOARD.w / 2 ? 0 : 1) + (t.y < BOARD.h / 2 ? 0 : 2))).size);
  }
  const prim = plannedPrimary(mission, objs, owner, me, quarters);
  const R = MISSION_RULES;
  let primTotal = 0, secTotal = 0;
  const rows = prim.rounds.map(pr => {
    const add = (k) => sc[k]?.[pr.r] ?? 0;
    // the primary is capped at 15 a battle round and 45 in all, the secondaries the same (missions-11e RULES):
    // the Command phase first, then the end of my turn, then (secondaries) the end of my opponent's turn
    const pRoom = () => Math.max(0, Math.min(R.primaryRoundCap - pRound, R.primaryCap - primTotal - pRound));
    let pRound = 0;
    const pC = Math.max(0, Math.min(pr.C + add('c'), pRoom())); pRound += pC;
    const pE = Math.max(0, Math.min(pr.EOT + add('e'), pRoom())); pRound += pE;
    let sRound = 0;
    const sRoom = () => Math.max(0, Math.min(R.secondaryRoundCap - sRound, R.secondaryCap - secTotal - sRound));
    const sOwn = Math.min(add('s'), sRoom()); sRound += sOwn;
    const sOpp = Math.min(add('o'), sRoom()); sRound += sOpp;
    primTotal += pRound; secTotal += sRound;
    return { r: pr.r, planned: pr.r < steps.length, from: Math.min(pr.r, steps.length - 1),
      // objectives held at the Command phase (what the round before left; in R5 its part is scored at the end of the turn) and at the end of the turn
      heldC: pr.r === R.rounds ? pr.h.total : Object.keys(owner[pr.r - 1]).length, held: pr.h.total,
      autoC: pr.C, autoE: pr.EOT, c: add('c'), e: add('e'), s: add('s'), o: add('o'),
      pC, pE, sOwn, sOpp, prim: pRound, sec: sRound, round: pRound + sRound, run: primTotal + secTotal };
  });
  // the end of the battle: not under the 15-a-round limit, only the 45 in all
  const endP = Math.max(0, Math.min(prim.end + (sc.endP ?? 0), R.primaryCap - primTotal));
  const endS = Math.max(0, Math.min(sc.endS ?? 0, R.secondaryCap - secTotal));
  primTotal += endP; secTotal += endS;
  const ready = sc.ready !== false;
  const total = primTotal + secTotal + (ready ? R.battleReady : 0);
  return { me, mission, oppMission: missionsFor(dispOf('A'), dispOf('B'))[opp] ?? null, rows, autoEnd: prim.end, end: endP, endP: sc.endP ?? 0, endS: sc.endS ?? 0, endSec: endS, primTotal, secTotal, ready, total, steps: steps.length };
}
/** On the live table (1.194.0): what the plan behind it scores for me, round by round - the tracker puts it beside
 *  the VP actually scored. { name, me, rows: [{ r, vp, run }], total } or null. */
export function boardPlannedVp() {
  const lv = livePlan(), src = lv ? liveSource() : null, root = planRoot();
  if (!src || !root) return null;
  const k = root.variants.indexOf(src.v), head = k >= 0 ? root.variants[rootOf(root.variants, k)] : src.v;
  const me = ctx.me?.() ?? 'A';
  // (an untouched score sheet cleans to null: nothing typed in)
  const g = planScore(me, src.steps, cleanScore(head?.score) ?? { c: [], e: [], s: [], o: [], endP: 0, endS: 0, ready: true });
  if (!g) return null;
  return { name: src.v.name, me, rows: g.rows.map(r => ({ r: r.r, vp: r.round, run: r.run })), end: g.end + g.endSec, total: g.primTotal + g.secTotal };
}
/** The live bar's vs-plan line: VP the plan has by the end of this round, beside the VP scored so far. */
function planVpHtml() {
  const p = boardPlannedVp(), g = gameNow();
  if (!p) return '';
  const R = Math.max(1, Math.min(g.round, p.rows.length)), plan = p.rows[R - 1]?.run ?? 0;
  const have = ctx.gameScore?.()?.scored?.[p.me] ?? null;
  return ` <span id="board-vs-plan-vp" data-plan="${plan}" data-have="${have ?? ''}">· VP: the plan has <b>${plan}</b> by the end of round ${R}${have == null ? '' : `; you have <b>${have}</b>`}.</span>`;
}
function scoreCardHtml() {
  const g = practiceScore();
  if (!g) return '';
  const esc = ctx.esc, cur = curIndex(), R = MISSION_RULES;
  // one box for each moment something is scored. A primary box shows the VP worked out from the objectives held then
  // (grey, as its placeholder); type the VP you would score then (kills, actions, markers, holding more): the
  // difference is kept, so moving units later still changes it. Secondary boxes are typed in.
  const box = (k, r, v, lab, { auto = null, max = 15, tip = '' } = {}) => {
    const shown = auto == null ? (v || '') : v ? auto + v : '';
    return `<input class="sc-in${auto != null && v ? ' sc-own' : ''}" type="number" inputmode="numeric" min="0" max="${max}" step="1" data-input="board-score" data-k="${k}" data-r="${r}"${auto == null ? '' : ` data-auto="${auto}"`} value="${shown}" placeholder="${auto ?? 0}" aria-label="${lab}" title="${tip || lab}">`;
  };
  const rows = g.rows.map(x => {
    const go = x.planned ? `<button class="linkish" data-action="board-step" data-i="${x.r}" title="Go to Turn ${x.r}">R${x.r}</button>`
      : x.r === g.steps ? `<button class="linkish" data-action="board-score-add" data-r="${x.r}" title="Plan battle round ${x.r}: a new turn from where the last one ended" style="white-space:nowrap">R${x.r}＋</button>`
      : `<span class="muted">R${x.r}</span>`;
    const star = x.planned ? '' : '<span class="muted">*</span>';
    const tipC = `Primary, battle round ${x.r}, ${x.r === R.rounds ? 'Command phase part (round 5: scored at the end of your turn)' : 'your Command phase (start of your turn)'}: ${x.autoC} VP worked out from ${x.r === R.rounds ? x.held : x.heldC} objectives held`;
    const tipE = `Primary, battle round ${x.r}, end of your turn: ${x.autoE} VP worked out from ${x.held} objectives held`;
    return `<tr data-round="${x.r}" class="${x.planned && x.r === cur ? 'cur' : ''}">
      <td>${go}</td>
      <td class="num" title="${x.planned ? '' : `Not planned yet: as Turn ${x.from}. `}Objectives held at the end of your turn (at the start of it: ${x.heldC})">${x.held}${star}</td>
      <td>${box('c', x.r, x.c, `Primary VP in your Command phase, battle round ${x.r}`, { auto: x.autoC, tip: tipC })}</td>
      <td>${box('e', x.r, x.e, `Primary VP at the end of your turn, battle round ${x.r}`, { auto: x.autoE, tip: tipE })}</td>
      <td>${box('s', x.r, x.s, `Secondary VP at the end of your turn, battle round ${x.r}`)}</td>
      <td>${box('o', x.r, x.o, `Secondary VP at the end of your opponent's turn, battle round ${x.r}`)}</td>
      <td class="num" title="This round: ${x.round} VP"><b data-run>${x.run}</b></td></tr>`;
  }).join('');
  const endRun = g.rows[g.rows.length - 1].run + g.end + g.endSec;
  const endRow = `<tr data-round="end" class="sc-end"><td colspan="2" title="End of the battle: not under the 15-a-round limit, only the 45 in all">End</td>
      <td colspan="2">${box('endP', 0, g.endP, 'Primary VP at the end of the battle', { auto: g.autoEnd, max: 45, tip: `Primary at the end of the battle: ${g.autoEnd} VP worked out` })}</td>
      <td colspan="2">${box('endS', 0, g.endS, 'Secondary VP at the end of the battle', { max: 45 })}</td>
      <td class="num"><b data-run>${endRun}</b></td></tr>`;
  return `<div class="card score-card" id="board-score" data-total="${g.total}" data-prim="${g.primTotal}" data-sec="${g.secTotal}" style="margin-top:8px">
    <div><b>📋 Game plan · my score</b></div>
    <div class="tiny muted">${esc(g.mission ?? '')} · ${g.me} (me)</div>
    <table class="score-tbl" style="margin-top:6px"><colgroup><col class="sc-c-rnd"><col class="sc-c-obj"><col span="4"><col class="sc-c-tot"></colgroup><thead>
      <tr><th rowspan="2">Rnd</th><th rowspan="2" title="Objectives your units hold at the end of your turn">Obj</th><th colspan="2" class="sc-grp">Primary</th><th colspan="2" class="sc-grp">Secondary</th><th rowspan="2" class="num">Total</th></tr>
      <tr><th id="board-score-h-c" title="Start of your turn: your Command phase (battle round 5: the end of your turn)">Cmd phase</th><th id="board-score-h-e" title="End of your turn">End of turn</th><th id="board-score-h-s" title="End of your turn">End of turn</th><th id="board-score-h-o" title="End of your opponent's turn">Opp's turn</th></tr></thead>
      <tbody>${rows}${endRow}</tbody></table>
    <div class="tiny muted" style="margin-top:2px">Grey: worked out from the objectives held; type to change. ${g.rows.some(x => !x.planned) ? '* not planned yet: the last planned turn\'s positions. ' : ''}Plan a round with ＋.</div>
    <div class="row" style="gap:6px;margin-top:6px;align-items:center;flex-wrap:wrap">
      ${ctx.chip('board-score-ready', g.ready, `Battle Ready +${R.battleReady}`, 'id="board-score-ready" title="10 VP for a fully painted army (based, on the table)"')}
      <span class="grow"></span><span id="board-score-total">Primary <b>${g.primTotal}</b> · Secondary <b>${g.secTotal}</b> · <b>${g.total}</b> VP</span></div>
    <div class="pc-head" id="board-score-card-head">📜 <b>My primary: ${esc(g.mission ?? '?')}</b></div>
    ${primaryCardHtml(g.mission, esc, { id: 'board-score-card' })}
    ${g.oppMission ? `<details class="more pc-opp" id="board-score-opp"><summary class="tiny"><span>Opponent's primary: <b>${esc(g.oppMission)}</b> <span class="muted">(their card)</span></span></summary>${primaryCardHtml(g.oppMission, esc, { id: 'board-score-opp-card' })}</details>` : ''}
  </div>`;
}
/** Draw the score card again (the totals change), keeping the focus in the box being typed in. */
function refreshScore() {
  const h = document.getElementById('board-score-host');
  if (!h) return;
  const a = document.activeElement, keep = a?.dataset?.input === 'board-score' && h.contains(a) ? { k: a.dataset.k, r: a.dataset.r } : null;
  h.innerHTML = scoreCardHtml();
  if (keep) h.querySelector(`input[data-input="board-score"][data-k="${keep.k}"][data-r="${keep.r}"]`)?.focus();
}

function armyColInner(X) {
  const st = ctx.state, b = boardState(), esc = ctx.esc;
  const a = st.armies[X];
  if (!a) return '';
  const onDeploy = curIndex() === 0, locked = setupLocked();
  const toks = placed();
  const emb = embarkedIn(stepTokens());
  const byTk = new Map(toks.map(t => [t.tk, t]));
  const ms = missionsFor(dispOf('A'), dispOf('B'));
  const pts = a.units.reduce((n, u) => n + (u.points || 0), 0);
  const me = (ctx.me?.() ?? 'A') === X;
  const score = ctx.gameScore?.(), g = st.mission?.game;
  const live = score?.started && g;
  const di = drillInfo();
  const s1 = byTk.get(b.sel) ?? null, s2 = byTk.get(b.sel2) ?? null;
  const onBoardN = a.units.filter(u => byTk.has(`${X}:${u.key}`) || emb.has(`${X}:${u.key}`)).length;
  const dispSel = `<select class="sel" data-input="board-disp" data-side="${X}" aria-label="Force Disposition of army ${X}">
      ${DISPOSITIONS.map(d => `<option value="${d.id}" ${d.id === dispOf(X) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>`;
  const rows = a.units.map(u => {
    const tk = `${X}:${u.key}`, t = byTk.get(tk);
    const dot = `<span class="tri-dot" aria-hidden="true"></span>`;
    const ui = unitInfo(X, u.key);
    if (ui?.dead) return `<div class="tri-unit off dead" data-dead="${esc(tk)}">${dot}<span class="nm">${esc(u.name)}${badgeLine(u)}</span><button class="linkish tiny" data-action="loss-reset" data-side="${X}" data-unit="${esc(u.key)}" title="Destroyed (no models left): tap to bring it back at full strength">destroyed ↺</button></div>`;
    const lost = ui && ui.left < ui.total ? `${ui.left}/${ui.total} · ` : '';
    if (t) {
      const isSel = tk === b.sel, isTgt = tk === b.sel2, isMore = b.selMoreFor === b.sel && !!b.selMore?.includes(tk);
      const row = `<button class="tri-unit ${isSel || isMore ? 'sel' : ''} ${isTgt ? 'tgt' : ''}" data-action="board-pick" data-tk="${esc(tk)}" aria-pressed="${isSel || isTgt || isMore}">${dot}${noteFor(tk) || stNote(tk) ? '<span class="note-dot" title="Has a note">✎</span>' : ''}<span class="nm">${esc(u.name)}${badgeLine(u)}</span><span class="tiny muted">${lost}${isTgt ? 'target' : isMore ? 'also attacks' : 'on board'}</span></button>`;
      return isSel ? `<div class="tri-selbox">${row}<div id="board-panel">${triUnitPanel(t, toks)}</div></div>` : row;
    }
    if (emb.has(tk)) return `<div class="tri-unit off">${dot}<span class="nm">${esc(u.name)}${badgeLine(u)}</span><span class="tiny muted">embarked</span></div>`;
    // in a drop drill the drill card in the middle sets units up, one at a time
    if (di) return `<div class="tri-unit off">${dot}<span class="nm">${esc(u.name)}${badgeLine(u)}</span><span class="tiny muted">${di.res.has(tk) ? 'reserves' : 'to set up'}</span></div>`;
    // on the live table a unit that is not on it counts as in reserves; ⤓ marks it as not in this game (not counted)
    const lvp = livePlan(), isOut = !!lvp?.out?.[tk];
    const place = `<button class="tri-unit off" data-action="board-place" data-side="${X}" data-key="${esc(u.key)}"${lvp ? ' style="flex:1;min-width:0"' : ''}>${dot}<span class="nm">${esc(u.name)}${badgeLine(u)}</span><span class="tiny tri-add">${onDeploy ? '＋ Place' : isOut ? 'not counted ＋' : 'reserves ＋'}</span></button>`;
    return lvp ? `<div class="row" style="gap:4px;align-items:stretch" data-off="${esc(tk)}" data-out="${isOut ? 1 : 0}">${place}<button class="icon-btn" data-action="board-out" data-tk="${esc(tk)}" aria-pressed="${!isOut}" aria-label="${isOut ? `Count ${esc(u.name)} as in reserves` : `${esc(u.name)} is not in this game: do not count it`}" title="${isOut ? 'Not counted. Tap: in reserves' : 'In reserves (counted from battle round 2). Tap: not in this game'}">${isOut ? '⦸' : '⤓'}</button></div>` : place;
  }).join('');
  if (a.practice) {
    // practice: no opponent's units - its column holds the opponent's Force Disposition (it picks the mission) and
    // my game plan's score sheet
    return `<div class="row" style="align-items:baseline;gap:6px"><b class="tri-letter">${X}</b><b class="grow ellipsis">${esc(a.faction)}</b></div>
    ${onDeploy ? `<fieldset class="plain" style="margin-top:6px" ${locked ? 'disabled' : ''}>${dispSel}</fieldset>` : `<div class="tiny" style="margin-top:4px">${esc(dispositionName(dispOf(X)))}</div>`}
    <div id="board-score-host">${scoreCardHtml()}</div>`;
  }
  return `<div class="row" style="align-items:baseline;gap:6px"><b class="tri-letter">${X}</b><b class="grow ellipsis">${esc(a.faction)}${me ? ' <span class="tiny muted">(me)</span>' : ''}</b><span class="tiny muted">${pts} pts</span></div>
    ${onDeploy ? `<fieldset class="plain" style="margin-top:6px" ${locked ? 'disabled' : ''}>${dispSel}</fieldset>${dispOverridden(X) ? `<div class="warnbox" id="board-disp-override-${X}"><b>${X}</b> is set to <b>${esc(dispositionName(dispOf(X)))}</b> here, but ${X}'s list says <b>${esc(dispositionName(listDisp(X)))}</b>. The missions and layouts follow the one set here.
      <button class="btn" style="margin-top:6px" data-action="board-disp-list" data-side="${X}">Use the list's</button></div>` : ''}` : ''}
    <div class="tiny" style="margin-top:4px">Plays <b>${esc(ms[X] ?? '?')}</b>${live ? ` · <span id="board-score-${X}">VP ${score[X]} · CP ${g[X]?.cp ?? 0}</span>` : ''}</div>
    <div class="chips" style="margin-top:6px">
      <button class="chip ${b.danger === X ? 'on' : ''}" data-action="board-danger" data-value="${b.danger === X ? 'off' : X}" id="board-danger-${X}" aria-pressed="${b.danger === X}" aria-label="Danger next turn from ${X}" title="Where ${X} can shoot and charge next turn">⚠ Danger</button>
      <button class="chip ${b.arrive === X ? 'on' : ''}" data-action="board-arrive" data-value="${b.arrive === X ? 'off' : X}" id="board-arrive-${X}" aria-pressed="${b.arrive === X}" aria-label="Where ${X}'s reserves can arrive" title="Where ${X}'s reserves can arrive">⇣ Reserves</button>
      <button class="chip ${b.screen === X ? 'on' : ''}" data-action="board-screen" data-value="${b.screen === X ? 'off' : X}" id="board-screen-${X}" aria-pressed="${b.screen === X}" aria-label="Everything within 8 inches of ${X}'s models" title="Within 8&quot; of ${X}'s models: the other army's Deep Strike and Infiltrators units cannot be set up there">🛡 8" screen</button>
    </div>
    ${b.danger === X ? `<div class="row tri-detail" style="gap:6px;flex-wrap:wrap;align-items:center">${dangerDetailHtml(b)}</div>` : ''}
    ${b.arrive === X ? `<div class="row tri-detail" style="gap:6px;flex-wrap:wrap;align-items:center">${arriveDetailHtml(b)}</div>` : ''}
    ${b.screen === X ? `<div class="row tri-detail" style="gap:6px;flex-wrap:wrap;align-items:center">${screenDetailHtml(b)}</div>` : ''}
    ${s1 && s2 && s2.side === X ? pairHtml(s1, s2) : ''}
    <div class="row wrap-row" style="margin-top:8px;gap:6px;align-items:center"><span class="lab tiny muted" id="board-units-lab-${X}" style="flex:1 0 auto;white-space:nowrap">Units · ${onBoardN}/${a.units.length} on the board</span>
      ${!di && restOf(X).length >= 2 ? `<button class="chip" data-action="board-place-all" data-side="${X}" id="board-place-all-${X}" title="Set up every unit that is not on the table yet in ${X}'s deployment zone: a starting point to drag from">⚡ Place the rest (${restOf(X).length})</button>` : ''}</div>
    ${onDeploy && me && !di && restOf(X).length ? `<p class="coach-note" id="board-deploy-tip">Set up <b>forward</b>, towards the objectives, as ⚡ Place the rest does. In test games played out with dice: ${esc(DEPLOY_TESTED)}.</p>` : ''}
    <div class="tri-list">${rows}</div>`;
}

/** The selected unit, under its row: what to show around it first; position, facing and formation folded. */
function triUnitPanel(s1, toks) {
  const b = boardState();
  return `<div class="tiny muted">${statsLine(s1)}</div>
    ${howHtml(s1)}
    ${datasheetHtml(s1)}
    ${notesPanel(s1)}
    ${foldHtml('rings', 'Show around it', `<div class="chips tri-rings">${ringsHtml(s1)}</div>${seeNote()}`, { id: 'board-rings-fold' })}
    ${coherencyHtml(s1)}
    <div class="row" style="gap:6px;margin-top:6px;flex-wrap:wrap">${modelsBtn(s1)}${stepTokens()[s1.tk]?.mo && b.modelsOf !== s1.tk ? '<button class="chip" data-action="board-models-reset">↺ Formation</button>' : ''}</div>
    <div class="row" style="gap:6px;margin-top:6px">
      <button class="chip ${b.posOpen ? 'on' : ''}" data-action="board-pos-toggle" id="board-pos-toggle" aria-expanded="${!!b.posOpen}">Position · facing · formation ${b.posOpen ? '▴' : '▾'}</button>
      <span class="grow"></span><button class="icon-btn" data-action="board-remove" aria-label="Remove from board">✕</button></div>
    ${b.posOpen ? `<div id="board-pos-box">${posHtml(s1)}${spacingHtml(s1)}</div>` : ''}
    ${shockHtml(s1)}
    ${lossHtml(s1)}
    ${transportPanel(s1)}
    ${scoutPanel(s1)}
    ${hullPanel(s1)}
    ${threatHtml(s1, toks)}`;
}

/** Plans (Main, copies, going first / second), the drop drill, branches and the table photo. */
function planToolsHtml() {
  const st = ctx.state, b = boardState(), esc = ctx.esc;
  return `      <div class="row" style="gap:6px;margin-top:6px;flex-wrap:wrap;align-items:center" id="board-variants">
        <span class="lab tiny muted">Plan</span>
        ${planRoot() ? planRoot().variants.map((vv, i) => (vv.parent != null || vv.live ? '' : `<button class="chip ${i === rootOf(planRoot().variants, planRoot().v) ? 'on' : ''}" data-action="board-plan-pick" data-i="${i}">${esc(vv.name)}</button>`)).join('') : ''}
        <button class="chip" data-action="board-plan-copy">＋ Copy plan</button>
        ${plan()?.drill ? '' : ctx.chip('board-drill-ask', !!b.drillAsk, '🎯 Drop drill', 'id="board-drill-ask" title="Practise the deployment: set up one unit at a time, alternating"')}
        ${planRoot() && !planRoot().variants.some(vv => vv.when) ? '<button class="chip" data-action="board-plan-split" id="board-plan-split">⇄ Going first / second</button>' : ''}
        ${planRoot()?.variants.length > 1 ? '<button class="icon-btn" data-action="board-plan-rename" aria-label="Rename this plan">✎</button><button class="icon-btn" data-action="board-plan-delete" aria-label="Delete this plan">✕</button>' : ''}
      </div>
      ${b.drillAsk && !plan()?.drill ? `<div class="card" id="board-drill-start" style="margin-top:6px"><div class="small">Who is the <b>Defender</b>? They set up first. The drill is a new plan with an empty Deploy step: your real deployment stays as it is.</div>
        <div class="row" style="gap:6px;margin-top:6px">${['A', 'B'].map(X => `<button class="btn grow" data-action="board-drill-start" data-first="${X}" style="border-color:${C[X]}">${X} · ${esc(st.armies[X].faction)}</button>`).join('')}</div></div>` : ''}
      ${splitNote()}
      <div id="board-tree-host">${treeHtml()}</div>
      <div id="board-photo-bar" style="margin-top:6px">${photoBar()}</div>`;
}

function heatInfoHtml(b) {
  const esc = ctx.esc, h = heatCells(b.danger), at = b.heatAt;
  const list = at ? threatsAt(b.danger, at.x, at.y).sort((p, q) => (q.charge + (q.shoot ? 1 : q.advance)) - (p.charge + (p.shoot ? 1 : p.advance))) : null;
  return `<span class="tiny" id="board-heat-info" style="flex-basis:100%">${!h.cells.length ? 'Nothing of that army is on the board in this step.'
    : `Darker = more of ${esc(b.danger)} can reach that square next turn (up to ${h.max.toFixed(1)}: 1 per unit that can shoot it after moving, or its chance to Advance far enough to shoot it with Assault weapons, plus each unit’s chance to charge it). Tap a square for who.`}
    ${list ? `<br><b>At ${at.x.toFixed(0)}" across, ${at.y.toFixed(0)}" down:</b> ${list.length ? list.map(t => `${esc(t.name)} ${[t.shoot ? 'shoot' : '', !t.shoot && t.advance > 0.005 ? `Advance + shoot ${Math.round(t.advance * 100)}%` : '', t.charge > 0.005 ? `charge ${Math.round(t.charge * 100)}%` : ''].filter(Boolean).join(' + ')}`).join(' · ') : 'nothing can reach it'}` : ''}</span>`;
}

function dangerBar() {
  const b = boardState();
  const kinds = b.dangerKinds ?? { shoot: true, charge: true };
  return `<span class="lab tiny muted">⚠ Danger next turn</span>
    ${ctx.seg('board-danger', b.danger ?? 'off', [['off', 'Off'], ['A', 'From A'], ['B', 'From B']], 'compact')}
    ${dangerDetailHtml(b)}`;
}
/** With a danger overlay on: heat map / shooting / charges and what the shading means. */
function dangerDetailHtml(b) {
  const kinds = b.dangerKinds ?? { shoot: true, charge: true };
  return `${b.danger ? `${ctx.chip('board-danger-kind', !!kinds.heat, '🔥 Heat map', 'data-k="heat" id="board-heat-chip"')}${kinds.heat ? heatInfoHtml(b) : ''}${kinds.heat ? '' : `${ctx.chip('board-danger-kind', !!kinds.shoot, 'Shooting', 'data-k="shoot"')}${ctx.chip('board-danger-kind', !!kinds.charge, 'Charges', 'data-k="charge"')}`}
    <span class="tiny muted" style="flex-basis:100%" id="board-danger-note">Hatched: squares a unit of ${ctx.esc(b.danger)} can shoot next turn: it makes a normal move (its M, round walls it cannot cross) and then sees the square with the square in range of its longest gun; sparser hatching the other way: only with its Assault weapons after an Advance (M + D6, counted at 6" plus any +1 to Advance rolls; every gun if a rule lets it shoot after Advancing); clear squares are out of sight or out of reach from anywhere it can move to. Red: where it can charge (dark ≥ 80%, light ≥ 40%; ignores terrain).</span>` : ''}`;
}

function photoBar() {
  const b = boardState();
  const p = plan();
  if (!p) return '';
  const photo = currentPhoto();
  const pick = (label, cls) => `<label class="btn ${cls}" style="cursor:pointer">${label}<input type="file" accept="image/*" data-input="board-photo" hidden></label>`;
  if (!photo) {
    return `<div class="row" style="gap:6px;align-items:center">${pick('📷 Table photo', 'ghost')}
      <span class="tiny muted grow">Trace the real table: photo from above, tap the 4 corners, then drag the tokens onto the models.</span></div>`;
  }
  return `<div class="row" style="gap:6px;flex-wrap:wrap;align-items:center">
      ${ctx.seg('board-photo-map', b.settings.photoMap ?? 'both', [['photo', 'Photo'], ['both', 'Photo + map'], ['map', 'Map']], 'compact')}
      <button class="btn ghost" data-action="board-photo-adjust">✥ Corners</button>
      <button class="btn ghost" data-action="board-photo-turn" aria-label="Turn the photo">↻ Turn</button>
      ${pick('📷 New', 'ghost')}
      <button class="icon-btn" data-action="board-photo-remove" aria-label="Remove the photo">✕</button>
    </div>
    <div class="tiny muted" style="margin-top:2px">Photo for <b>${ctx.esc(curSteps()[curIndex()]?.name ?? '')}</b> · terrain on the photo not matching the map? The table differs from the GW layout — trust the photo. Tap bases, not heads: tall models lean in photos.</div>`;
}

// little map for the corner screen: zones, and corners numbered 1-4 clockwise from the top-left
function cornerDiagram(next) {
  const l = currentLayout();
  const dep = l && DEPLOYMENTS[l.deployment];
  const zones = (dep?.zones ?? []).map(z => {
    const side = zoneOf('A') === z.player ? 'A' : 'B';
    return `<polygon points="${z.poly.map(p => p.join(',')).join(' ')}" fill="${C[side]}" fill-opacity="0.35"/>`;
  }).join('');
  const terrain = (l?.pieces ?? []).map(p => `<polygon points="${p.poly.map(q => q.join(',')).join(' ')}" fill="${p.cls === 'area' ? C.feature : featureFill(p)}" fill-opacity="${p.cls === 'area' ? 0.35 : 0.8}"/>`).join('');
  const pts = [[0, 0], [BOARD.w, 0], [BOARD.w, BOARD.h], [0, BOARD.h]];
  const marks = pts.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="${i === next ? 6 : 4.5}" fill="${i === next ? C.sel : '#ffffff'}" stroke="#000" stroke-width="0.8"/>`
    + `<text x="${x}" y="${y + 2.6}" font-size="7" font-weight="700" text-anchor="middle" font-family="system-ui,sans-serif">${i + 1}</text>`).join('');
  return `<svg viewBox="-7 -7 58 74" width="58" height="74"><rect x="0" y="0" width="${BOARD.w}" height="${BOARD.h}" fill="${C.mat}" stroke="#000" stroke-width="0.6"/>${zones}${terrain}${marks}</svg>`;
}

async function photoTask(fn, label) {
  try {
    const ok = await fn();
    if (ok !== false) persistBoard();
  } catch (err) {
    console.warn(`[calc] photo ${label} failed`, err);
    alert(`Could not use that photo (${err?.message ?? err}).`);
  }
  refreshBoard();
}

// Phone: the selected unit's main actions stay at the bottom of the screen, so the
// map does not scroll away (the full panel is below the map; on a tablet it is beside it).
function dockHtml() {
  if (triMode()) return '';
  const b = boardState();
  if (b.mode === 'meas') { const i = measInfo(b.meas); return i ? `<div class="row" style="gap:8px;align-items:baseline" id="board-meas-dock"><span class="title grow">📐 ${fmtBase(i.edge)}${i.err != null ? ` <span class="small muted">± ${i.err.toFixed(1)}"</span>` : ''}</span><span class="tiny muted">centre ${i.centre.toFixed(1)}"</span><button class="chip" data-action="board-meas-clear">Clear</button></div>` : ''; }
  const esc = ctx.esc;
  const toks = placed();
  const s1 = toks.find(t => t.tk === b.sel);
  if (!s1) return '';
  const s2 = toks.find(t => t.tk === b.sel2);
  const u = s1.u;
  const ringChip = (k, lab) => ctx.chip('board-ring', !!b.rings[k], lab, `data-k="${k}"`);
  const det = detectionOf(s1);
  const hw = howOf(s1.tk);
  const howChip = curIndex() >= 1 && !stepTokens()[s1.tk]?.in ? `<button class="chip ${hw ? 'on' : ''}" data-action="board-how" data-value="${hw === 'adv' ? 'move' : 'adv'}" id="dock-how" aria-pressed="${!!hw}" title="Mark how it moved this turn (more in the unit's panel)">${hw ? `${HOW[hw].icon} ${HOW[hw].label}` : `${HOW.adv.icon} Advanced?`}</button>` : '';
  const chOn = !!chargeOf(s1.tk);
  const chargeChip = curIndex() >= 1 && !stepTokens()[s1.tk]?.in ? `<button class="chip ${chOn ? 'on' : ''}" data-action="board-charge" data-value="${chOn ? 'off' : 'on'}" id="dock-charge" aria-pressed="${chOn}" title="${chOn ? 'Take the charge back' : 'Its move ends here; drag it again for the charge'}">⚔ ${chOn ? 'Charged' : 'Charge…'}</button>` : '';
  const rings = [howChip, chargeChip, ringChip('move', `Move ${u.move}"`), ringChip('screen', '🛡 8"'), u.melee ? ringChip('charge', 'Charge') : '', ...u.ranges.map(r => ringChip(`r${r}`, `Range ${r}"`)), det.range ? ringChip('detect', `Seen ${det.range}"`) : ''].join('');
  let pair = '';
  if (s2) {
    const gap = unitGap(s1, s2), enemy = s1.side !== s2.side;
    // the matchup's odds: the panel below works them out (oddsHtml), the dock repeats the headline
    const nx = enemy ? extraAttackers(s1).length : 0;
    pair = `<span class="small" id="dock-gap">${nx ? `<b>+${nx}</b> ` : ''}→ ${esc(s2.u.cu.name)}: <b>${gap.toFixed(1)}"</b></span>
      ${enemy ? `<span data-odds-mini data-atk="${esc(s1.key)}" data-tgt="${esc(s2.key)}">${oddsMini(s1.key, s2.key)}</span>` : ''}
      ${enemy && u.ranges.length ? '<button class="chip on nocheck" data-action="board-attack" data-phase="shooting">🎯 Shoot →</button>' : ''}
      ${enemy && u.melee ? '<button class="chip on nocheck" data-action="board-attack" data-phase="fight">⚔ Fight →</button>' : ''}`;
  }
  return `<div class="dock-in"><div class="row" style="gap:8px">
      <b class="grow ellipsis" style="color:var(--side-${s1.side.toLowerCase()}-ink)">${esc(u.cu.name)}</b>
      <button class="icon-btn" data-action="board-rotate" data-deg="-15" aria-label="Rotate 15° left">⟲</button>
      <button class="icon-btn" data-action="board-rotate" data-deg="15" aria-label="Rotate 15° right">⟳</button>
      <button class="icon-btn" data-action="board-deselect" aria-label="Clear the selection">✕</button></div>
    <div class="dock-chips">${pair}${rings}</div></div>`;
}

/** The selected transport's passengers: who is inside (spaces used / capacity), embark, disembark. */
function hullPanel(s1) {
  const esc = ctx.esc;
  const seen = new Set();
  const rows = s1.u.members.filter(m => m.fp.shape === 'rect' && (m.fp.approx || m.fp.measured) && !seen.has(m.label) && seen.add(m.label));
  if (!rows.length) return '';
  const rough = rows.some(m => !m.fp.measured);
  return foldHtml('hull', `Hull size${rough ? ' · rough' : ''}`, `<div class="card" style="padding:8px">${rows.map(m => `<div class="row" style="gap:6px;align-items:center;flex-wrap:wrap">
      <span class="grow small"><b>${esc(m.label)}</b> hull: ${m.fp.measured ? 'your measurement' : '<span class="bad">rough size</span> (no hull dimensions in the data)'}</span>
      <input class="sel" style="width:72px" type="number" min="1" max="30" step="0.1" inputmode="decimal" data-input="board-hull" data-label="${esc(m.label)}" data-dim="l" value="${(m.fp.hw * 2).toFixed(1)}" aria-label="Hull length in inches">
      <span class="tiny">×</span>
      <input class="sel" style="width:72px" type="number" min="1" max="30" step="0.1" inputmode="decimal" data-input="board-hull" data-label="${esc(m.label)}" data-dim="w" value="${(m.fp.hh * 2).toFixed(1)}" aria-label="Hull width in inches">
      <span class="tiny">"</span></div>`).join('')}
    <div class="tiny muted" style="margin-top:4px">Measure your model's hull (length × width, in inches) and enter it: ranges, gaps and sight lines are then measured from it, for every list with this datasheet.</div>
  </div>`, { id: 'board-hull' });
}
function scoutPanel(s1) {
  if (curIndex() !== 0) return '';
  const X = scoutDist(s1.side, s1.key), pos = stepTokens()[s1.tk];
  if (!X && !pos?.scout) return '';
  const s = scoutMoves().find(m => m.tk === s1.tk);
  return foldHtml('scout', `🏃 Scouts ${X}"${s ? ` · moves ${s.moved.toFixed(1)}" ${s.msgs.length ? '✗' : '✓'}` : ''}`, `<div class="card" style="padding:8px">
    <div class="row" style="gap:6px;align-items:center">${ctx.chip('board-scout', !!pos?.scout, pos?.scout ? 'Planned' : 'Plan a Scout move', 'id="board-scout-chip"')}</div>
    ${s?.msgs.length ? `<ul class="keep warn tiny" style="margin:4px 0 0">${s.msgs.map(m => `<li>${ctx.esc(m)}</li>`).join('')}</ul>` : ''}
    <div class="tiny muted" style="margin-top:4px">${pos?.scout ? 'Drag the dashed ghost to where the move ends; the unit stays where it deployed. Turn 1 starts from the ghost.' : 'Before the first turn, from wholly within your deployment zone: up to ' + X + '", ending more than 8" from enemy units.'} Players alternate Scout moves, starting with whoever takes the first turn. Straight-line check: terrain is not.</div>
  </div>`, { id: 'board-scout' });
}
function transportPanel(s1) {
  const tr = transportOf(s1.u.cu);
  if (!tr) return '';
  const esc = ctx.esc, toks = stepTokens(), inside = passengersOf(s1.tk, toks);
  const used = inside.reduce((n, p) => n + p.spaces, 0);
  const emb = embarkedIn(toks);
  const cands = ctx.state.armies[s1.side].units.map(cu => ({ cu, tk: `${s1.side}:${cu.key}` }))
    .filter(c => c.tk !== s1.tk && !emb.has(c.tk))
    .map(c => ({ ...c, chk: passengerCheck(tr, c.cu) }));
  const ok = cands.filter(c => c.chk.ok);
  const opt = (c) => { const fits = used + c.chk.spaces <= tr.capacity; return `<option value="${esc(c.tk)}" ${fits ? '' : 'disabled'}>${esc(c.cu.name)} — ${c.chk.spaces} space${c.chk.spaces === 1 ? '' : 's'}${fits ? '' : ' (no room)'}${toks[c.tk] ? '' : ' · not placed yet'}</option>`; };
  return foldHtml('transport', `🚚 Transport · ${used} of ${tr.capacity} spaces used`, `<div class="card" style="padding:8px">
    <div class="tiny muted">${tr.phrase ? `Carries ${esc(tr.phrase)} models` : 'Carries Infantry of this army (the rules data names no other)'}${tr.exclude.length ? `; not ${esc(tr.exclude.join(' / '))}` : ''}${tr.multipliers.length ? `; ${esc(tr.multipliers.map(m => `${m.keyword} take ${m.spaces}`).join(', '))}` : ''}.</div>
    ${inside.map(p => `<div class="row" style="gap:6px;align-items:center;margin-top:6px" data-passenger="${esc(p.tk)}"><span class="grow">${esc(p.name)} <span class="tiny muted">${p.spaces} spaces</span></span>
      <button class="btn" data-action="board-disembark" data-tk="${esc(p.tk)}">Disembark</button></div>`).join('')}
    ${ok.length ? `<select class="sel" style="margin-top:6px" data-input="board-embark" aria-label="Embark a unit"><option value="">＋ Embark a unit…</option>${ok.map(opt).join('')}</select>` : '<div class="tiny muted" style="margin-top:6px">No other unit of this army can embark.</div>'}
    <div class="tiny muted" style="margin-top:4px">Embarked units are off the battlefield: they move with the transport, control no objective and cannot be targeted. They stay inside in later turns until they disembark (set up wholly within 3" of the transport).</div></div>`, { id: 'board-transport' });
}

function ringsHtml(s1) {
  const b = boardState(), u = s1.u;
  const ringChip = (k, lab) => ctx.chip('board-ring', !!b.rings[k], lab, `data-k="${k}"`);
  const det = detectionOf(s1);
  return [
    det.range ? ringChip('detect', det.lone && det.lone <= det.range ? `Seen only within ${det.range}" (Lone Operative)` : `Seen only within ${det.range}" while Hidden`) : '',
    ringChip('see', '👁 What it can see'),
    ringChip('move', `Move ${u.move}"${u.moveBonus ? ` (+${u.moveBonus}" ${u.moveBonusFrom ?? 'detachment'})` : ''}`),
    ringChip('advance', `Move + Advance (max ${u.move + 6}")`),
    u.melee ? ringChip('charge', `Charge threat (${u.move}" + 7" avg)`) : '',
    ringChip('engage', 'Engagement 2"'),
    ringChip('screen', '🛡 Screen 8" (no Deep Strike / Infiltrators)'),
    ...u.ranges.map(r => ringChip(`r${r}`, `Range ${r}"`)),
  ].join('');
}
/** A turn step: how the unit moved (normal / Advanced / Fell Back), its Advance roll, what that means this turn. */
function howHtml(s1) {
  if (curIndex() < 1) return '';
  const pos = stepTokens()[s1.tk];
  if (!pos || pos.in) return '';
  const how = howOf(s1.tk), u = s1.u, tr = unitTrails().find(r => r.tk === s1.tk);
  const shootAll = !!u.advance?.shootAll;
  const what = how === 'adv' ? `Advanced (09.06): ${shootAll ? 'can shoot every gun (its rules)' : u.assaultRanges?.length ? 'shoots only Assault weapons' : 'no shooting (no Assault weapons)'} and cannot charge this turn.`
    : how === 'fb' ? 'Fell Back (09.07): cannot shoot or charge this turn, unless a rule says it can.'
    : 'Normal move (or it stayed put): it can shoot and charge.';
  // an Advance: its Move plus the Advance it needs, and the roll that gives it (its Advance rules: +1, re-rolls...)
  const bonus = u.advance?.bonus ?? 0, rollNeed = tr?.advBy > 0 ? Math.max(1, tr.advBy - bonus) : 0;
  const advPart = how === 'adv' && tr?.advBy > 0
    ? ` = M${u.move}" + ${tr.advBy}" of Advance: ${tr.advBy > 6 + bonus ? '<b class="bad">more than any Advance roll</b>' : `needs ${rollNeed}+ on the Advance roll${bonus ? ` (+${bonus})` : ''}, ${Math.round(advanceOdds(tr.advBy, u.advance) * 100)}%${pos.roll ? `; rolled ${pos.roll}` : ''}`}`
    : '';
  const moved = tr ? `Moved ${tr.dist.toFixed(1)}"${advPart || ` of ${how === 'adv' && !pos.roll ? 'up to ' : ''}${moveLimit(u, pos)}"`}${tr.over ? ' <b class="bad">too far</b>' : ''}. ` : '';
  const auto = how && pos.howAuto ? ` <span class="muted">(set because it went further than its Move)</span>` : '';
  const rolls = how === 'adv' ? `<div class="row" style="gap:6px;margin-top:4px;align-items:center"><span class="lab tiny muted" style="flex:none">Advance roll</span>${ctx.seg('board-how-roll', pos.roll ?? 0, [[0, '?'], [1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5'], [6, '6']], 'compact roll-seg')}${u.advance?.bonus ? `<span class="tiny muted">+${u.advance.bonus}</span>` : ''}</div>` : '';
  const ch = chargeOf(s1.tk), c = tr?.charge;
  const noCharge = how ? ` <b class="bad">${HOW[how].label} units cannot charge</b> unless a rule says they can.` : '';
  const chargeRow = ch
    ? `<div class="row" style="gap:6px;margin-top:6px;align-items:center;flex-wrap:wrap" id="board-charge" data-on="1">
        <button class="chip on" data-action="board-charge" data-value="off" id="board-charge-btn" aria-pressed="true" title="Take the charge back: the unit goes back to where its move ended">⚔ Then charged ✕</button>
        <span class="tiny grow" id="board-charge-note" style="flex-basis:100%">${c ? `Charged <b>${c.dist.toFixed(1)}"</b> from where its move ended (the dashed bases): ${c.over ? `<b class="bad">more than ${CHARGE_MAX}"</b>, too far for any charge roll.` : `needs <b>${c.need}+</b> on 2D6 (${Math.round(c.odds * 100)}%).`}` : 'Drag it to where the charge takes it: the dashed bases stay where its move ended.'}${noCharge}</span></div>`
    : `<div class="row" style="gap:6px;margin-top:6px" id="board-charge" data-on="0"><button class="chip" data-action="board-charge" data-value="on" id="board-charge-btn" aria-pressed="false" title="Its move ends here; drag it again for the charge">⚔ Then charged…</button></div>`;
  return `<div class="modrow" id="board-how" data-how="${how ?? 'move'}" style="margin-top:6px"><div class="lab tiny muted">How it moved this turn</div>
    ${ctx.seg('board-how', how ?? 'move', [['move', 'Normal'], ['adv', `${HOW.adv.icon} Advanced`], ['fb', `${HOW.fb.icon} Fell Back`]], 'compact how-seg')}
    ${rolls}
    <div class="tiny" id="board-how-note" style="margin-top:4px">${moved}${what}${auto}</div>
    ${chargeRow}</div>`;
}
/** A unit's enhancements and Warlord, under its name in the unit lists (two Telemons read apart by them). */
function badgeLine(cu) {
  const { enh, warlord } = unitBadges(cu);
  if (!enh.length && !warlord.length) return '';
  const esc = ctx.esc;
  return `<span class="nm-badge" data-badge="${esc(cu.key)}">${warlord.length ? '👑 Warlord' : ''}${warlord.length && enh.length ? ' · ' : ''}${enh.map(e => `🎖 ${esc(e.name)}`).join(' · ')}</span>`;
}
const dsMemo = new WeakMap();   // a unit's datasheet, worked out once per imported army
/** The selected unit's datasheet on the Board (1.209.0): enhancements and their rules, the profile, weapons,
 *  abilities; the same as Intel (adapter.mjs unitIntel), so a plan does not need a trip to the Intel tab. */
function datasheetHtml(s1) {
  const esc = ctx.esc, cu = s1.u.cu, army = ctx.state.armies[s1.side];
  if (!cu || !army) return '';
  let it = dsMemo.get(cu);
  if (!it) {
    try { it = unitIntel(cu, army); } catch (e) { console.warn(`[board] datasheet of ${s1.tk}: ${e?.message ?? e}`); return ''; }
    dsMemo.set(cu, it);
    const b0 = unitBadges(cu);
    console.log(`[board] datasheet: ${cu.name} (${it.stats.length} profiles, ${it.weapons.length} weapons, ${b0.enh.map(e => e.name).join(', ') || 'no enhancement'}${b0.warlord.length ? ', Warlord' : ''})`);
  }
  const { enh, warlord } = unitBadges(cu);
  const many = cu.members.length > 1;
  const head = [warlord.length ? `<div class="small" data-ds-warlord="1">👑 <b>Warlord</b>${many ? ` <span class="muted">(${esc(warlord.join(', '))})</span>` : ''}</div>` : '',
    ...enh.map(e => `<div class="small" data-ds-enh="${esc(e.name)}" style="margin-top:2px">🎖 <b>${esc(e.name)}</b>${many ? ` <span class="muted">on ${esc(e.who)}</span>` : ''}${e.text ? `<div class="tiny muted ruletext">${esc(e.text)}</div>` : ''}</div>`)].join('');
  const line = (p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.M)}"</td><td>${esc(p.T)}</td><td>${esc(p.Sv)}+${p.InSv ? `/${esc(p.InSv)}++` : ''}</td><td>${esc(p.W)}</td><td>${esc(p.Ld)}+</td><td>${esc(p.OC)}</td></tr>`;
  const tbl = `<table class="dist" style="margin-top:6px" id="board-ds-stats"><thead><tr><th>Model</th><th>M</th><th>T</th><th>Sv</th><th>W</th><th>Ld</th><th>OC</th></tr></thead><tbody>${it.stats.map(line).join('')}</tbody></table>`;
  const weap = it.weapons.map(w => `<div class="tiny" data-ds-weapon style="margin-top:3px"><b>${w.count}× ${esc(w.label)}</b> <span class="muted">${esc(w.range)} · ${esc(w.stats)}</span>${w.tags?.length ? ` <span class="muted">[${esc(w.tags.join(', '))}]</span>` : ''}</div>`).join('');
  const abil = it.abilities.length ? `<details class="more" style="margin-top:6px"><summary class="tiny">Abilities (${it.abilities.length})</summary>${it.abilities.map(a => `<div class="tiny" style="margin-top:3px"><b>${esc(a.name)}</b>${many ? ` <span class="muted">${esc(a.member)}</span>` : ''}<div class="muted">${esc(a.text)}</div></div>`).join('')}</details>` : '';
  const sum = [`${it.models} model${it.models === 1 ? '' : 's'}`, it.points ? `${it.points} pts` : '', it.fnp ? `FNP ${it.fnp}+` : ''].filter(Boolean).join(' · ');
  return foldHtml('datasheet', `📋 Datasheet <span class="tiny muted">· ${esc(sum)}</span>`, `<div id="board-datasheet" data-tk="${esc(s1.tk)}">${head}${tbl}${weap ? `<div style="margin-top:6px">${weap}</div>` : ''}${abil}</div>`, { id: 'board-ds-fold' });
}
const statsLine = (s1) => `${s1.u.left < s1.u.total ? `<b>${s1.u.left}</b> of ${s1.u.total} models left` : `${s1.u.cu.models} models`} · M${s1.u.move}"${s1.u.ranges.length ? ` · ranges ${s1.u.ranges.map(r => `${r}"`).join(', ')}` : ''}${s1.models.some(m => m.fp.approx) ? ' · footprint approximate' : ''}`;
/** Facing, nudge arrows, formation and the gap between bases. */
function posHtml(s1) {
  return `<div class="row" style="gap:6px;margin-top:8px;align-items:center">
      <span class="lab tiny muted grow">Facing ${Math.round(((s1.rot % 360) + 360) % 360)}°</span>
      <button class="icon-btn" data-action="board-rotate" data-deg="-45" aria-label="Rotate 45° left">↺</button>
      <button class="icon-btn" data-action="board-rotate" data-deg="-15" aria-label="Rotate 15° left">⟲</button>
      <button class="icon-btn" data-action="board-rotate" data-deg="15" aria-label="Rotate 15° right">⟳</button>
      <button class="icon-btn" data-action="board-rotate" data-deg="45" aria-label="Rotate 45° right">↻</button>
    </div>
    <div class="row" style="gap:6px;margin-top:6px;align-items:center">
      <span class="lab tiny muted grow" id="board-pos">${s1.x.toFixed(1)}" from left · ${s1.y.toFixed(1)}" from top</span>
      <button class="icon-btn" data-action="board-nudge" data-dx="-0.5" data-dy="0" aria-label="Nudge left">←</button>
      <button class="icon-btn" data-action="board-nudge" data-dx="0" data-dy="-0.5" aria-label="Nudge up">↑</button>
      <button class="icon-btn" data-action="board-nudge" data-dx="0" data-dy="0.5" aria-label="Nudge down">↓</button>
      <button class="icon-btn" data-action="board-nudge" data-dx="0.5" data-dy="0" aria-label="Nudge right">→</button>
    </div>
    ${s1.models.length > 2 ? (() => {
      const n = s1.models.length;
      const opts = [2, 3, 5, 10].filter(k => k < n).map(k => [k, String(k)]);
      opts.push([n, 'Line']);
      return `<div class="modrow" style="margin-top:6px"><div class="lab tiny muted">Formation (models per row)</div>${ctx.seg('board-formation', Math.min(s1.per, n), opts, 'compact')}</div>`;
    })() : ''}`;
}
/** Models left for the game on the tracker: shared with the Attack tab (attacker and target). */
/** Live table: is this unit battle-shocked? (OC "-" until it passes a battle-shock roll in its own Command phase, 08.03) */
function shockHtml(s1) {
  const lv = livePlan();
  if (!lv) return '';
  const on = !!lv.shock?.[s1.tk];
  return `<div class="row" style="gap:6px;margin-top:6px;align-items:center" id="board-shock-row">${ctx.chip('board-shock', on, '⚡ Battle-shocked', `id="board-shock" data-tk="${ctx.esc(s1.tk)}"`)}${on ? `<span class="tiny muted" id="board-shock-note">${ctx.esc(BATTLE_SHOCK_FLAG)}</span>` : ''}</div>`;
}
function lossHtml(s1) {
  const round = curIndex();
  // (a game under review: the models lost are that game's record - shown, not changed here)
  const rc = screenState().rc;
  if (rc) return foldHtml('loss', `Models left · ${s1.u.left}/${s1.u.total}`, `<div class="tiny muted" id="board-review-loss">${rc.cap ? 'The models lost before this alternative starts are as in the game; after that, the forecast decides.' : 'As lost in the game reviewed, by this turn (its record: change it on the tracker).'}</div>`, { id: 'board-losses' }).replace('class="more board-fold"', 'class="more board-fold board-losses"');
  const steppers = ctx.lossSteppers?.(s1.side, s1.u.cu, { round }) ?? '';
  if (!steppers) return '';
  const lost = s1.u.left < s1.u.total;
  return foldHtml('loss', `Models left${lost ? ` · ${s1.u.left}/${s1.u.total}` : ''}`, `${steppers}
    <div class="tiny muted">${round ? `Lost in Turn ${round} (battle round ${round})` : 'Set at deployment'}: gone from this turn on, not in earlier turns. The same models are gone on the Attack tab for that round, whether this unit attacks or is the target. A unit with none left is taken off the board.</div>`, { id: 'board-losses' }).replace('class="more board-fold"', 'class="more board-fold board-losses"');
}
const spacingHtml = (s1) => (s1.models.length > 1 ? `<div class="modrow" style="margin-top:6px" id="board-spacing"><div class="lab tiny muted">Gap between bases</div>${ctx.seg('board-spacing', s1.gap ?? 'auto', [['auto', 'Auto'], [0, 'Touching'], [0.25, '¼"'], [0.5, '½"'], [1, '1"'], [2, '2"']], 'compact')}</div>` : '');
function coherencyHtml(s1) {
  // 03.03: within 2" of one other model and within 9" of every other model of the unit
  const c = coherency(s1.models);
  return c.ok ? '' : `<div class="tiny" id="board-coherency" style="color:var(--warn-ink);margin-top:4px">⚠ Not in coherency: ${c.widest > COHERENCY.all ? `two models are ${c.widest.toFixed(1)}" apart (every model must be within ${COHERENCY.all}" of every other)` : `${c.alone} model${c.alone > 1 ? 's are' : ' is'} more than ${COHERENCY.near}" from any other`} (03.03). Use fewer models per row.</div>`;
}
const seeNote = () => (boardState().rings.see ? '<div class="tiny muted" id="board-see-note" style="margin-top:4px">👁 Shaded: where a model on a 32 mm base would be visible to this unit (any part of it, 13.x sight lines through light and dense terrain). Geometric only — no rule that changes visibility, and not a table ruling.</div>' : '');
/** The matchup card: gap, line of sight, cover, and Shoot → / Fight → into the calculator. */
function pairHtml(s1, s2) {
  const esc = ctx.esc, b = boardState();
  const enemy = s1.side !== s2.side;
  const extras = enemy ? extraAttackers(s1) : [];
  const atks = [s1, ...extras];
  const sight = enemy ? pairSight(s1, s2) : null;
  const gap = unitGap(s1, s2);
  const ranged = atks.some(t => t.u.ranges.length), melee = atks.some(t => t.u.melee);
  const spec = enemy && (ranged || melee) ? matchSpec(s1, s2, sight) : null;
  const ch = spec ? atks.find(t => t.key === spec.charger) : null;
  // more of your units on the board that could join (several attackers into one target)
  const canAdd = enemy && placed().some(t => t.side === s1.side && t.tk !== s1.tk && !extras.some(x => x.tk === t.tk));
  const extraRow = (t) => {
    const g = unitGap(t, s2), v = t.u.ranges.length ? pairSight(t, s2) : null;
    const lab = v ? { clear: '✅', partial: '◐', blocked: '⛔' }[v.verdict] : '';
    return `<div class="row small" style="gap:6px;align-items:center;margin-top:4px" data-extra="${esc(t.tk)}"><span class="grow">+ <b style="color:var(--side-${t.side.toLowerCase()}-ink)">${esc(t.u.cu.name)}</b> · ${g.toFixed(1)}"${v ? ` · ${lab} ${v.attackersSeeing}/${v.attackerTotal} see${v.cover ? ' · cover' : ''}` : ''}</span>
      <button class="icon-btn" data-action="board-extra-remove" data-tk="${esc(t.tk)}" aria-label="Take ${esc(t.u.cu.name)} out of this attack">✕</button></div>`;
  };
  const meleeAtks = atks.filter(t => t.u.melee);
  // several attackers: short names in the title (a unit with a leader is "Leader + Unit + ...": the first name)
  const nm = (t) => esc(extras.length ? shortName(t.u.cu.name) : t.u.cu.name);
  // folded (1.158.0: every section of the selected unit folds): the summary still gives the gap and the odds headline
  return foldHtml('pair', `${atks.map(nm).join(' + ')} → ${esc(s2.u.cu.name)} · ${gap.toFixed(1)}"${spec ? ` <span data-odds-mini data-atk="${esc(s1.key)}" data-tgt="${esc(s2.key)}">${oddsMini(s1.key, s2.key)}</span>` : ''}`, `<div class="card" id="board-pair" style="margin-top:4px">
      <div class="small" id="board-gap">Gap${extras.length ? ` from ${esc(shortName(s1.u.cu.name))}` : ''}: <b>${gap.toFixed(1)}"</b> (closest bases)${gap <= ENGAGEMENT_RANGE ? ' · engaged' : ''}</div>
      ${sight ? sightHtml(sight, s1, s2) : ''}
      ${extras.length ? `<div id="board-extras" style="margin-top:6px">${extras.map(extraRow).join('')}</div>` : ''}
      ${canAdd ? `<div class="row" style="gap:6px;margin-top:6px;align-items:center">${b.adding ? `<span class="small grow" id="board-adding" style="color:var(--warn-ink)">Tap another of your units to add it to this attack</span><button class="chip" data-action="board-add-attacker" aria-pressed="true">Cancel</button>`
        : `<button class="chip" data-action="board-add-attacker" id="board-add-attacker" aria-pressed="false">＋ Add attacker</button>`}</div>` : ''}
      ${meleeAtks.length > 1 ? `<div class="modrow" style="margin-top:6px" id="board-charger"><div class="lab tiny muted">Charges (Shoot, charge and fight)</div><div class="chips">${meleeAtks.map(t => ctx.chip('board-charger', t.key === spec.charger, `${esc(shortName(t.u.cu.name))} · ${unitGap(t, s2).toFixed(1)}"`, `data-value="${esc(t.key)}"`)).join('')}</div></div>` : ''}
      ${spec ? `<div data-odds-host>${oddsHtml(spec)}</div><div data-hint-host>${hintBody()}</div>${rulesHtml(spec)}${weaponsHtml(spec)}` : ''}
      ${enemy ? `<div class="row pair-details" style="gap:6px;margin-top:8px;flex-wrap:wrap">
        ${ranged ? `<button class="btn ghost grow" data-action="board-attack" data-phase="shooting">🎯 Shooting details →</button>` : ''}
        ${melee ? `<button class="btn ghost grow" data-action="board-attack" data-phase="fight">⚔ Fight details →</button>` : ''}
      </div>${melee ? `<button class="btn ghost block" style="margin-top:6px" data-action="board-attack" data-phase="chain">⚡ ${ranged ? 'Shoot, charge and fight' : 'Charge and fight'} details →</button>` : ''}<div class="tiny muted" style="margin-top:4px">The odds above use each unit's own gap as the distance (half range set from it)${sight ? ', cover and the models that can see' : ''}, and each unit's rules and modifiers on the Attack tab${extras.length ? `. Together: all of them shoot or fight this target${melee ? `; in Shoot, charge and fight they all shoot, then ${esc(ch?.u.cu.name ?? '')} charges` : ''}` : ''}. Details opens the Attack tab set up the same way: weapons, the full spread of results, rules to switch on.</div>` : ''}
    </div>`, { id: 'board-pair-fold' });
}
/** The other units of yours added to the selected unit's attack (＋ Add attacker), still on the board. */
function extraAttackers(s1) {
  const b = boardState();
  if (!s1 || b.selMoreFor !== s1.tk || !b.selMore?.length) return [];
  const toks = placed();
  return b.selMore.map(tk => toks.find(t => t.tk === tk)).filter(t => t && t.side === s1.side && t.tk !== s1.tk);
}
/** The Board's attack on one target by the selected unit and the units added to it. */
function matchSpec(s1, s2, sight1) {
  const b = boardState();
  const per = [s1, ...extraAttackers(s1)].map((t, i) => {
    const { side, target, round, ...a } = pairSpec(t, s2, i === 0 ? sight1 : t.u.ranges.length ? pairSight(t, s2) : null);
    return a;
  });
  // the charger: the one picked, else the melee unit closest to the target (the likeliest charge)
  const closest = per.filter(a => a.melee).sort((x, y) => x.chargeGap - y.chargeGap)[0];
  const chargerKey = per.some(a => a.attacker === b.charger && a.melee) ? b.charger : closest?.attacker ?? per[0].attacker;
  const c = per.find(a => a.attacker === chargerKey);
  const rangedA = per.filter(a => a.ranged);
  return {
    side: s1.side, target: s2.key, round: curIndex(), attacker: s1.key, charger: chargerKey, attackers: per,
    ranged: rangedA.length > 0, melee: per.some(a => a.melee),
    // the charge: the charging unit's own gap
    distance: c.distance, chargeGap: c.chargeGap, gapShown: c.gapShown,
    noSight: rangedA.length > 0 && rangedA.every(a => a.inRange === 0),
  };
}

// ---- The matchup's odds on the Board (1.x): what the Attack tab would show for Shoot / Fight / Shoot, charge
// and fight, worked out in the background (app.js boardMatchup, a copy of the Attack tab's set-up) so the Board
// answers without leaving it. One matchup at a time; worked out again when the gap, sight, models left, the lists
// or this attacker's Attack-tab settings change (app.js matchupKey).
/** How the Attack tab is set up from the Board for s1 -> s2 (shared by the odds and "details →"). */
function pairSpec(s1, s2, sight) {
  const gap = unitGap(s1, s2), u = s1.u;
  return {
    side: s1.side, attacker: s1.key, target: s2.key, distance: Math.round(gap), round: curIndex(),
    halfRange: u.halfRangeWeapons.length ? gap <= Math.min(...u.halfRangeWeapons) / 2 : false,
    // the charge roll must reach the gap itself, not the gap rounded (7.2" needs an 8): up to the next ½" (the chain's stepper)
    chargeGap: Math.ceil(gap * 2 - 1e-6) / 2,
    ...(sight ? { cover: sight.cover, inRange: sight.seeingBody < sight.body ? sight.seeingBody : null, reach: sight.reach } : {}),
    ranged: u.ranges.length > 0, melee: !!u.melee, gapShown: gap.toFixed(1),
  };
}
let oddsMemo = { key: null, spec: null, res: null, state: 'idle', timer: null };
function oddsHtml(spec) {
  if (!ctx.boardMatchup || !ctx.matchupKey) return '';
  const key = ctx.matchupKey(spec);
  if (oddsMemo.key !== key) {
    clearTimeout(oddsMemo.timer);
    const prev = oddsMemo.spec && oddsMemo.spec.attacker === spec.attacker && oddsMemo.spec.target === spec.target ? oddsMemo.res : null;
    oddsMemo = { key, spec, res: prev, state: 'pending', timer: null };
    // dragging a unit changes the gap many times a second: work it out once it settles
    const run = () => {
      if (oddsMemo.key !== key) return;
      ctx.boardMatchup(spec).then((res) => {
        if (oddsMemo.key !== key) return;
        oddsMemo = { ...oddsMemo, res, state: 'done' };
        for (const el of document.querySelectorAll('[data-odds-host]')) el.innerHTML = oddsBody();
        // then: would a stratagem change it? (one run per stratagem not on yet - after the odds, not before)
        if (ctx.boardStratHints) {
          oddsMemo.hints = { state: 'pending', best: [] };
          ctx.boardStratHints(spec).then((best) => {
            if (oddsMemo.key !== key) return;
            oddsMemo.hints = { state: 'done', best };
            for (const el of document.querySelectorAll('[data-hint-host]')) el.innerHTML = hintBody();
          });
        }
        for (const el of document.querySelectorAll('[data-odds-mini]')) el.innerHTML = oddsMini(el.dataset.atk, el.dataset.tgt);
      });
    };
    oddsMemo.timer = typeof setTimeout === 'function' ? setTimeout(run, 250) : run();
  }
  return oddsBody();
}
const pctOf = (p) => (p >= 0.995 ? '>99%' : p > 0 && p < 0.005 ? '<1%' : `${Math.round(p * 100)}%`);
const f1 = (n) => (Math.round(n * 10) / 10).toFixed(1);
function oddsBody() {
  const m = oddsMemo, sp = m.spec, r = m.res;
  if (!sp) return '';
  const busy = m.state !== 'done';
  if (!r) return `<div class="board-odds busy" id="board-odds" data-state="pending"><div class="tiny muted">Working out the odds…</div></div>`;
  const row = (id, icon, label, x, note = '', dmg = null) => `<tr id="board-odds-${id}"${x ? ` data-kills="${x.meanKills.toFixed(2)}" data-wipe="${x.pWipe.toFixed(3)}"` : ''}><th>${icon} ${label}</th>${x
    ? `<td><b>${f1(x.meanKills)}</b><span> of ${x.totalModels}</span></td><td><b>${pctOf(x.pWipe)}</b></td><td>${dmg ?? (Number.isFinite(x.meanWounds) ? f1(x.meanWounds) : '–')}</td>`
    : `<td colspan="3" class="muted">${note || 'nothing to attack with'}</td>`}</tr>`;
  const sub = (id, txt) => (txt ? `<tr class="sub"><td colspan="4" class="tiny muted" id="board-odds-${id}">${txt}</td></tr>` : '');
  const gap = sp.chargeGap ?? sp.distance, engaged = gap <= ENGAGEMENT_RANGE;
  const rows = [];
  const many = (sp.attackers?.length ?? 1) > 1;
  if (sp.ranged) rows.push(row('shoot', '🎯', many ? 'All shoot' : 'Shoot', r.shoot, sp.noSight || sp.inRange === 0 ? `none of ${many ? 'their' : 'its'} models can see it in range` : ''));
  if (sp.melee) {
    rows.push(row('fight', '⚔', many ? 'All fight' : 'Fight', r.fight));
    if (r.fight && !engaged) rows.push(sub('fight-note', many ? 'if they were all in combat (none charged)' : 'if the two were in combat (not charged)'));
    const c = r.chain, need = Math.max(2, Math.ceil(gap - 1e-9));
    rows.push(row('chain', '⚡', sp.ranged ? (many ? 'Shoot, 1 charges' : 'Shoot, charge, fight') : 'Charge, fight', c, '', '–'));
    const chargeTxt = need > 12 ? `${sp.gapShown ?? gap}" away: too far to charge (12" at most)` : c ? `charge lands ${pctOf(c.pChargeGivenSurvive)} (${need}+ on 2D6)${c.own && c.own.meanLost > 0.05 ? ` · it loses ${f1(c.own.meanLost)} of ${c.own.totalModels} models` : ''}` : '';
    rows.push(sub('charge', chargeTxt));
  }
  // what the odds assume for this side's attacks (app.js assumeOf, 1.215.0), and the stratagem the worker picked
  const st = [['🎯', r.shoot?.strat], ['⚔', r.fight?.strat ?? r.chain?.strats?.fight]].filter(([, x]) => x);
  const lv = ctx.assumeName?.(sp.side) ?? '';
  const assumed = lv ? `<div class="tiny muted" id="board-odds-assumed" style="margin-top:2px"${st.length ? ` data-strat="${ctx.esc(st.map(([, x]) => x.id).join(','))}"` : ''}>Assumes ${ctx.esc(lv.toLowerCase())}${st.length ? `: ${st.map(([i, x]) => `${i} <b>${ctx.esc(x.name)}</b> (${x.cp}CP)`).join(' · ')}` : ''} · ⚙ Rules & stratagems to change</div>` : '';
  return `<div class="board-odds${busy ? ' busy' : ''}" id="board-odds" data-state="${busy ? 'pending' : 'done'}">
    <table><thead><tr><th></th><th>Avg kills</th><th>Destroyed</th><th>Avg dmg</th></tr></thead><tbody>${rows.join('')}</tbody></table>${assumed}</div>`;
}
/** The weapons that attack in this matchup, each with − n + (app.js boardCount: this matchup only). Shooting
 * weapons start from each one's own range (the models that see the target within it); a count set here wins. */
function weaponsHtml(spec) {
  if (!ctx.boardWeapons) return '';
  const b = boardState(), esc = ctx.esc, open = !!b.weaponsOpen;
  // closed: no weapon choice worked out (it runs on the page's thread); the reach per range says enough
  const rs = Object.entries(spec.reach ?? {}), short = rs.filter(([, x]) => x.body + x.lead === 0).map(([r]) => `${r}"`);
  const cut = short.length && short.length < rs.length ? ` · ${short.join(', ')} weapons may be out of range` : '';
  const head = (sum) => `<button class="chip${open ? ' on' : ''}" data-action="board-weapons" id="board-weapons-btn" aria-expanded="${open}">🔫 Weapons${sum}${cut}</button>`;
  if (!open) return `<div class="row" style="margin-top:8px">${head(' · set how many fire')}</div>`;
  let groups;
  try { groups = ctx.boardWeapons(spec); } catch (err) { console.error('[board] weapons of the matchup', err); return ''; }
  const tally = (ph) => { const gs = groups.filter(g => g.phase === ph); return gs.length ? ` · ${ph === 'fight' ? '⚔' : '🎯'} ${gs.reduce((a, g) => a + g.rows.filter(r => r.count > 0).length, 0)}/${gs.reduce((a, g) => a + g.rows.length, 0)}` : ''; };
  const sum = tally('shooting') + tally('fight'), many = new Set(groups.map(g => g.attacker)).size > 1;
  const rowHtml = (g, r) => {
    const note = r.blocked ? r.blocked : r.reach ? (r.reach.out ? `${r.reach.distance}" away: out of range?` : `${r.reach.n}/${r.reach.of} see it within ${r.reach.range}"`) : '';
    // a hint, never a cut: still firing although no model seems to reach -> orange, the player decides
    const warn = !!r.reach && (r.reach.out || r.reach.n === 0) && r.count > 0;
    return `<div class="weapon${r.count ? '' : ' off'}" data-wrow="${esc(r.id)}" data-phase="${g.phase}" data-atk="${esc(g.attacker)}" data-count="${r.count}"${warn ? ' data-warn="1"' : ''}><div class="grow"><div class="wname">${esc(r.label)}</div>
      <div class="wstats">${esc(r.range)}${note ? ` · <span${warn ? ' style="color:var(--warn-ink)"' : ''}>${esc(note)}</span>` : ''}${r.manual ? ' · <b>set by hand</b>' : ''}</div></div>
      <div class="stepper"><button data-action="board-wcount" data-phase="${g.phase}" data-atk="${esc(g.attacker)}" data-row="${esc(r.id)}" data-delta="-1" aria-label="Fewer ${esc(r.label)}" ${r.blocked ? 'disabled' : ''}>−</button>
      <div class="val">${r.count}/${r.max}</div>
      <button data-action="board-wcount" data-phase="${g.phase}" data-atk="${esc(g.attacker)}" data-row="${esc(r.id)}" data-delta="1" aria-label="More ${esc(r.label)}" ${r.blocked ? 'disabled' : ''}>+</button></div></div>`;
  };
  return `<div style="margin-top:8px" id="board-weapons">${head(sum)}
    ${groups.map(g => `<div class="lab tiny muted" style="margin-top:6px">${g.phase === 'fight' ? '⚔ Fight' : '🎯 Shooting'}${many ? ` · <b>${esc(g.name)}</b>` : ''}${g.set ? ` · <button class="chip" data-action="board-wauto" data-phase="${g.phase}" data-atk="${esc(g.attacker)}">↺ Auto</button>` : ''}</div>${g.rows.map(r => rowHtml(g, r)).join('') || '<div class="tiny muted">None</div>'}`).join('')}
    <div class="tiny muted" style="margin-top:4px">Orange: no model seems to see the target within that weapon's range. The Board is approximate, so nothing is taken out for you: use − if it really cannot reach. − / + sets how many fire for this matchup only; the odds update, and Details → takes the counts to the Attack tab.</div></div>`;
}
/** The best stratagem for the matchup, per phase (app.js boardStratHints), with a button to use it. */
function hintBody() {
  const h = oddsMemo.hints, sp = oddsMemo.spec, esc = ctx.esc;
  if (!h || !sp) return '';
  if (h.state !== 'done') return '<div class="tiny muted" id="board-strat-hint" data-state="pending">💡 Checking your stratagems…</div>';
  if (!h.best.length && ctx.assumeLevel?.(sp.side) === 'max') return '<div class="tiny muted" id="board-strat-hint" data-state="done" data-n="0" data-assumed="1">💡 The best stratagem is already in the odds (the setting assumes it).</div>';
  if (!h.best.length) return '<div class="tiny muted" id="board-strat-hint" data-state="done" data-n="0">💡 None of your stratagems would change this much.</div>';
  const many = (sp.attackers?.length ?? 1) > 1;
  const line = (x) => (x.combo ? `<div class="row small" style="gap:6px;align-items:center;margin-top:4px" data-hint-combo="${esc(x.phase)}">
      <span class="grow">💡 ${x.phase === 'fight' ? '⚔' : '🎯'} Together: ${x.combo.map(c => `<b>${esc(c.name)}</b> on ${esc(shortName(c.unit))}`).join(' + ')} (${x.cp}CP): destroyed ${pctOf(x.base.pWipe)} → <b>${pctOf(x.with.pWipe)}</b> <span class="muted">· dmg ${f1(x.base.meanWounds)} → ${f1(x.with.meanWounds)}</span></span>
      <button class="chip" data-action="board-rule-combo" data-phase="${esc(x.phase)}" data-pairs="${esc(JSON.stringify(x.combo.map(c => [c.attacker, c.id])))}">Use all</button></div>` : single(x));
  const single = (x) => `<div class="row small" style="gap:6px;align-items:center;margin-top:4px" data-hint="${esc(x.phase)}|${esc(x.id)}">
      <span class="grow">💡 ${x.phase === 'fight' ? '⚔' : '🎯'} <b>${esc(x.name)}</b> (${x.cp}CP)${many ? ` on ${esc(shortName(x.unit))}` : ''}: destroyed ${pctOf(x.base.pWipe)} → <b>${pctOf(x.with.pWipe)}</b> <span class="muted">· dmg ${f1(x.base.meanWounds)} → ${f1(x.with.meanWounds)}</span></span>
      <button class="chip" data-action="board-rule" data-phase="${esc(x.phase)}" data-atk="${esc(x.attacker)}" data-id="${esc(x.id)}">Use</button></div>`;
  return `<div id="board-strat-hint" data-state="done" data-n="${h.best.length}">${h.best.map(line).join('')}</div>`;
}
/** Rules & stratagems for the matchup: each attacker's situation, abilities and stratagems per phase, and the
 * target's rules - the Attack tab's chips, for this matchup only (app.js boardRules). */
function rulesHtml(spec) {
  if (!ctx.boardRules) return '';
  const b = boardState(), esc = ctx.esc, open = !!b.rulesOpen;
  if (!open) return `<div class="row" style="margin-top:6px"><button class="chip" data-action="board-rules" id="board-rules-btn" aria-expanded="false">⚙ Rules & stratagems</button></div>`;
  let data;
  try { data = ctx.boardRules(spec); } catch (err) { console.error('[board] rules of the matchup', err); return ''; }
  const nOn = data.reduce((a, p) => a + p.attackers.reduce((x, at) => x + at.strats.filter(r => r.on).length, 0), 0);
  const chipR = (act, r, attrs) => `<button class="chip${r.on ? ' on' : ''}" data-action="${act}" ${attrs} data-id="${esc(r.id)}" aria-pressed="${r.on}" title="${esc(r.text)}">${esc(r.label)}${r.cp != null && act !== 'board-drule' && !/\dCP\)/.test(r.label) ? ` <span class="tiny muted">${r.cp}CP</span>` : ''}${r.cond ? ` <span class="tiny muted">(${esc(r.cond)})</span>` : ''}</button>`;
  const many = (spec.attackers?.length ?? 1) > 1;
  // each phase folds away (the first one starts open): a unit with many stratagems makes a long list
  const isOpen = (p, i) => (b.rulesShut?.[p.phase] != null ? !b.rulesShut[p.phase] : i === 0);
  const onIn = (p) => p.attackers.reduce((x, at) => x + at.strats.filter(r => r.on).length + at.sit.filter(r => r.on && !r.auto).length, 0);
  const phaseHtml = (p, i) => !isOpen(p, i) ? `<div class="board-rules-phase" data-phase="${p.phase}" data-open="0" style="margin-top:8px"><button class="linkish small" data-action="board-rules-phase" data-phase="${p.phase}" aria-expanded="false">▸ <b>${p.phase === 'fight' ? '⚔ Fight' : '🎯 Shooting'}</b>${onIn(p) ? ` · ${onIn(p)} on` : ''}</button></div>`
    : `<div class="board-rules-phase" data-phase="${p.phase}" data-open="1" style="margin-top:8px"><button class="linkish small" data-action="board-rules-phase" data-phase="${p.phase}" aria-expanded="true">▾ <b>${p.phase === 'fight' ? '⚔ Fight' : '🎯 Shooting'}</b></button>
    ${p.attackers.map(a => {
      const at = `data-phase="${p.phase}" data-atk="${esc(a.attacker)}"`;
      return `<div data-rules-atk="${esc(a.attacker)}" style="margin-top:4px">${many ? `<div class="tiny"><b>${esc(shortName(a.name))}</b></div>` : ''}
        ${a.sit.length ? `<div class="chips">${a.sit.map(x => `<button class="chip${x.on ? ' on' : ''}" data-action="board-sit" ${at} data-key="${x.key}" aria-pressed="${x.on}" ${x.auto ? 'disabled title="From the models left"' : ''}>${esc(x.label)}${x.auto ? ' <span class="tiny muted">(models left)</span>' : ''}</button>`).join('')}</div>` : ''}
        ${a.abil.length ? `<div class="lab tiny muted" style="margin-top:4px">Abilities (on when their condition is met; tap to override)</div><div class="chips">${a.abil.map(r => chipR('board-rule', r, at)).join('')}</div>` : ''}
        ${a.strats.length ? `<div class="lab tiny muted" style="margin-top:4px">Stratagems (tap to use)</div><div class="chips">${a.strats.map(r => chipR('board-rule', r, at)).join('')}</div>` : ''}
        ${!a.abil.length && !a.strats.length ? '<div class="tiny muted">No abilities or stratagems the calculator reads for this phase.</div>' : ''}</div>`;
    }).join('')}
    ${p.def.rules.length ? `<div class="lab tiny muted" style="margin-top:6px">Target: ${esc(shortName(p.def.name))} (its rules and stratagems)</div><div class="chips">${p.def.rules.map(r => chipR('board-drule', r, `data-phase="${p.phase}"`)).join('')}</div>` : ''}</div>`;
  return `<div style="margin-top:6px" id="board-rules"><button class="chip on" data-action="board-rules" id="board-rules-btn" aria-expanded="true">⚙ Rules & stratagems${nOn ? ` · ${nOn} stratagem${nOn > 1 ? 's' : ''} on` : ''}</button>
    ${data.map(phaseHtml).join('')}
    <div class="tiny muted" style="margin-top:4px">For this matchup only; the odds update at once. One stratagem per unit in a phase, and each stratagem once a phase (15.01). Details → takes them to the Attack tab.</div>
    ${ctx.assumeHtml ? `<div class="lab tiny muted" style="margin-top:8px">Assumed in every matchup's odds</div>${ctx.assumeHtml('assume-board')}` : ''}</div>`;
}
/** The phone dock: one line, the likeliest headline (destroyed % of each attack). */
function oddsMini(atk, tgt) {
  const m = oddsMemo, r = m.res, sp = m.spec;
  if (!sp || sp.attacker !== atk || sp.target !== tgt) return '';
  if (!r) return '<span class="tiny muted">…</span>';
  const bits = [];
  if (r.shoot) bits.push(`🎯 ${f1(r.shoot.meanKills)} · ${pctOf(r.shoot.pWipe)}`);
  if (r.fight) bits.push(`⚔ ${f1(r.fight.meanKills)} · ${pctOf(r.fight.pWipe)}`);
  if (r.chain && sp.ranged) bits.push(`⚡ ${pctOf(r.chain.pWipe)}`);
  return bits.length ? `<span class="small${m.state !== 'done' ? ' muted' : ''}" id="dock-odds">${bits.join(' <span class="muted">|</span> ')}</span>` : '';
}

function selectionPanel() {
  const b = boardState();
  if (b.mode === 'meas') return measPanel();
  const esc = ctx.esc;
  const toks = placed();
  const s1 = toks.find(t => t.tk === b.sel);
  if (!s1) return `<p class="hint">Tap a unit on the board to see its ranges; tap a second unit to measure the gap between them and calculate the attack.</p>`;
  const s2 = toks.find(t => t.tk === b.sel2);
  return `<div class="card">
    <div class="row"><div class="grow"><div class="title" style="color:var(--side-${s1.side.toLowerCase()}-ink)">${esc(s1.u.cu.name)}</div>
      <div class="muted tiny">${statsLine(s1)}</div>${badgeLine(s1.u.cu).replace('class="nm-badge"', 'class="nm-badge tiny"')}</div>
      <button class="icon-btn" data-action="board-remove" aria-label="Remove from board">✕</button></div>
    <div class="row" style="gap:6px;margin-top:8px;flex-wrap:wrap">${modelsBtn(s1)}${stepTokens()[s1.tk]?.mo ? '<button class="chip" data-action="board-models-reset">↺ Formation</button>' : ''}</div>
    ${howHtml(s1)}
    ${datasheetHtml(s1)}
    ${notesPanel(s1)}
    ${foldHtml('pos', 'Position · facing · formation', `${posHtml(s1)}${spacingHtml(s1)}`, { id: 'board-pos-fold' })}
    ${shockHtml(s1)}
    ${lossHtml(s1)}
    ${transportPanel(s1)}
    ${scoutPanel(s1)}
    ${hullPanel(s1)}
    ${coherencyHtml(s1)}
    ${foldHtml('rings', 'Show around this unit', `<div class="chips">${ringsHtml(s1)}</div>${seeNote()}`, { id: 'board-rings-fold' })}
    ${s2 ? pairHtml(s1, s2) : ''}
    ${threatHtml(s1, toks)}
  </div>`;
}

// line of sight from s1 to s2 (shooting): any of s1's models within its longest range
function pairSight(s1, s2) {
  const l = currentLayout();
  if (!l || !s1.u.ranges.length) return null;
  const range = Math.max(...s1.u.ranges);
  const unitOf = (t) => ({ x: t.x, y: t.y, models: t.models, keywords: t.u.cu.keywords ?? [] });
  const v = sightVerdict(unitOf(s1), unitOf(s2), l.pieces, { range });
  // models that can see AND are in range, not counting attached leaders (the calculator's "models in range")
  const body = s1.models.filter(m => !m.leader).length;
  const seeingBody = v.seeingMask.filter((on, i) => on && !s1.models[i].leader).length;
  // per weapon range: the models that see the target within it (a 12" weapon among 24" ones)
  const leadTotal = s1.models.filter(m => m.leader).length, reach = {};
  for (const r of s1.u.ranges) {
    const within = (i) => (v.seeGap?.[i] ?? (v.seeingMask[i] ? 0 : Infinity)) <= r + 1e-9;
    reach[r] = { body: s1.models.filter((m, i) => !m.leader && within(i)).length, lead: s1.models.filter((m, i) => m.leader && within(i)).length, leadTotal };
  }
  return { ...v, range, body, seeingBody, reach };
}

function sightHtml(v, s1, s2) {
  const lab = { clear: '✅ Clear', partial: '◐ Partly visible', blocked: '⛔ Blocked' }[v.verdict];
  return `<div class="small" id="board-sight" data-verdict="${v.verdict}" data-borderline="${v.borderline ? 1 : 0}" style="margin-top:4px">
      Line of sight: <b>${lab}</b> · ${v.targetSeen}/${v.targetTotal} target models visible · ${v.attackersSeeing}/${v.attackerTotal} of yours see them within ${v.range}"
      <br>Benefit of cover: <b>${v.cover ? `yes (${v.coverWhy})` : 'no'}</b>${v.hidden ? ` · <b id="board-hidden">Hidden</b>: ${v.nearest.toFixed(1)}" away, and infantry in an area with a light or dense feature is only visible within ${v.detect}"${v.goneToGround ? ` (${HIDDEN_RANGE}" less ${GONE_TO_GROUND}": gone to ground)` : ''} while it has not shot this turn or the turn before (13.09)` : v.hiddenCapable ? ` · can be Hidden from more than ${v.detect}"` : ''}
      ${v.borderline ? '<br><span style="color:var(--warn-ink)">⚠ Borderline — moving either unit ½" changes this. Check on the table.</span>' : ''}
      <br><span class="tiny muted">11e terrain rules on the map's footprints; model heights, windows and floors are not modelled.</span></div>`;
}

// What the 11th edition does not allow at the plan step on screen: a unit outside its deployment zone,
// Infiltrators / Scouts too close, reserves in round 1, away from an edge or in the enemy zone without
// Deep Strike, within 8" of the enemy (planeval.planWarnings - the Mission tab lists the whole plan).
function stepWarningsHtml() {
  const root = planRoot(), p = plan(), l = currentLayout();
  if (!root || !p || !l) return '';
  if (p.live) return '';   // the live table is what happened on the table, not a plan to check
  const dep = DEPLOYMENTS[l.deployment];
  const pick = (list, X) => list?.find(z => z.player === zoneOf(X))?.poly ?? null;
  const geo = { zones: { A: pick(dep?.zones, 'A'), B: pick(dep?.zones, 'B') }, territories: { A: pick(dep?.territories, 'A'), B: pick(dep?.territories, 'B') }, pieces: l.pieces, objectives: l.objectives,
    early: { A: earlyArrival(ctx.state.armies.A)?.name ?? null, B: earlyArrival(ctx.state.armies.B)?.name ?? null } };
  const steps = boardPlans()[Math.min(root.v, root.variants.length - 1)]?.steps ?? [];
  const name = curSteps()[curIndex()]?.name;
  const ws = planWarnings(steps, geo).filter(w => w.step === name);
  for (const s of scoutMoves()) for (const m of s.msgs) ws.push({ side: s.side, unit: s.name, msg: `Scout move: ${m}` });
  if (!ws.length) return '';
  return `<div class="card" id="board-warnings" style="margin-top:8px"><div class="lab tiny muted">Check this step (11th edition rules)</div>
    <ul class="keep warn">${ws.slice(0, 6).map(w => `<li${w.info ? ' class="info"' : ''} data-unit="${ctx.esc(w.unit)}"><b style="color:var(--side-${w.side.toLowerCase()}-ink)">${ctx.esc(shortName(w.unit))}</b> ${ctx.esc(w.msg)}</li>`).join('')}</ul>
    ${ws.length > 6 ? `<div class="tiny muted">and ${ws.length - 6} more</div>` : ''}</div>`;
}

// enemy units that threaten s1 next turn (normal move + shooting range / charge roll)
function threatHtml(s1, toks) {
  // who can SEE it: a Lone Operative only from 12" (24.24); infantry that can be Hidden here only from
  // 15" while it has not shot (13.09). The enemy must move that close to shoot, whatever its range.
  const l = currentLayout();
  const lone = s1.u.flags?.loneOperative || 0;
  const hide = !!l && canHide({ x: s1.x, y: s1.y, models: s1.models, keywords: s1.u.cu.keywords ?? [] }, l.pieces);
  const base = { detect: lone || Infinity };
  const rows = toks.filter(t => t.side !== s1.side).map(t => {
    const o = { move: t.u.move, ranges: t.u.ranges, melee: t.u.melee };
    const th = threatTo(t, s1, { ...o, ...base });
    // ... and when it stays hidden
    const thHid = hide ? threatTo(t, s1, { ...o, detect: Math.min(base.detect, HIDDEN_RANGE) }) : th;
    return { t, th, onlyIfShot: !!th.shoot && !thHid.shoot };
  }).filter(x => x.th.shoot || (x.th.charge ?? 0) >= 0.03)
    .sort((a, b) => (b.th.charge ?? 0) - (a.th.charge ?? 0) || a.th.gap - b.th.gap);
  if (!toks.some(t => t.side !== s1.side)) return '';
  const pct = (p) => `${Math.round(p * 100)}%`;
  const notes = [
    lone ? `<b>Lone Operative</b>: only visible within ${lone}", so only units that can move to within ${lone}" can shoot it (24.24).` : '',
    hide ? `<b id="board-can-hide">Can be Hidden here</b> (infantry in an area with a light or dense feature): while it has not shot this turn or the turn before, only models within ${HIDDEN_RANGE}" can see it (13.09).` : '',
  ].filter(Boolean).join(' ');
  return foldHtml('threats', `Threatened next turn by · ${rows.length ? `${rows.length} unit${rows.length === 1 ? '' : 's'}` : 'none'}`, `
    <div id="board-threats" class="small" data-hide="${hide ? 1 : 0}" data-lone="${lone}">${rows.length ? rows.map(({ t, th, onlyIfShot }) => `<div class="row" style="gap:6px"><span class="grow" style="color:var(--side-${t.side.toLowerCase()}-ink)">${ctx.esc(shortName(t.u.cu.name))}</span>
      ${th.shoot ? `<span>🎯 ${th.shoot.range}"${th.shoot.margin < 1 ? ' <span style="color:var(--warn-ink)">(just)</span>' : ''}${onlyIfShot ? ' <span class="muted">(not while Hidden)</span>' : ''}</span>` : ''}
      ${th.charge != null && th.charge >= 0.03 ? `<span>⚔ charge ${pct(th.charge)}</span>` : ''}</div>`).join('')
      : '<span class="muted">Nothing can reach it next turn (move + range / charge).</span>'}
      ${notes ? `<div class="tiny" style="margin-top:2px">${notes}</div>` : ''}
      <div class="tiny muted">After a normal move, ignoring terrain and line of sight.</div></div>`, { id: 'board-threats-fold' });
}

// ---------------------------------------------------------------------------
// Partial re-render (keeps scroll position and the pointer gesture alive)

export function refreshBoard() {
  const host = document.getElementById('board-host');
  if (BOARD_UI) {
    // (the BoardUI board keeps its element: only the extras are redrawn, and the board from the planner)
    const ex = document.getElementById('board-host-extras');
    if (ex) ex.innerHTML = terrainKeyHtml() + view3dBtn() + whatIfChipHtml();
    syncBoardUi();
  } else if (host) host.innerHTML = boardSvg() + terrainKeyHtml() + view3dBtn() + whatIfChipHtml();
  refreshUndo();
  const mb = document.getElementById('board-models-host');
  if (mb) mb.innerHTML = modelsBar();
  const lb = document.getElementById('board-live-host');
  if (lb) lb.innerHTML = liveBarHtml() + updateCardHtml() + planBarHtml() + hintBarHtml();
  nextHostsRedraw();
  const ch = document.getElementById('board-coach-host');
  if (ch) ch.innerHTML = coachHtml();
  const tri = document.getElementById('board-tri');
  if (tri) {
    // three columns: each army's column holds its units, the selected unit and the matchup card
    for (const X of ['A', 'B']) { const el = document.getElementById(`board-army-${X}-in`); if (el) el.innerHTML = armyColInner(X); }
    const mh = document.getElementById('board-meas-host');
    if (mh) { const b = boardState(); mh.innerHTML = b.mode === 'meas' ? `<div style="margin-bottom:8px">${measPanel()}</div>` : ''; }
    revealSelected();
  } else {
    const panel = document.getElementById('board-panel');
    if (panel) panel.innerHTML = selectionPanel();
  }
  const warn = document.getElementById('board-warnings-host');
  if (warn) warn.innerHTML = stepWarningsHtml();
  const dock = document.getElementById('board-dock');
  if (dock) dock.innerHTML = dockHtml();
  const bar = document.getElementById('board-photo-bar');
  if (bar) bar.innerHTML = photoBar();
  const dbar = document.getElementById('board-danger-bar');
  if (dbar) dbar.innerHTML = dangerBar();
  const abar = document.getElementById('board-arrive-bar');
  if (abar) abar.innerHTML = arriveBar();
  const sbar = document.getElementById('board-screen-bar');
  if (sbar) sbar.innerHTML = screenBar();
  refreshScore();
  const tree = document.getElementById('board-tree-host');
  if (tree) tree.innerHTML = treeHtml();
  const tmap = document.getElementById('board-treemap-host');
  if (tmap) tmap.innerHTML = treeMapHtml();
  wireBoard();
}

// ---------------------------------------------------------------------------
// Pointer handling: drag tokens, pan, pinch-zoom, ruler, tap-to-select

/** A point on screen in table inches (through the turned map). */
function toBoard(svg, clientX, clientY) { return toUnits(svg.querySelector('#board-rot') ?? svg, svg, clientX, clientY); }
/** A point on screen in the viewBox's display units (pan and pinch). */
function toView(svg, clientX, clientY) { return toUnits(svg, svg, clientX, clientY); }
function toUnits(el, svg, clientX, clientY) {
  const pt = svg.createSVGPoint();
  pt.x = clientX; pt.y = clientY;
  const m = el.getScreenCTM();
  if (!m) return { x: 0, y: 0 };
  const p = pt.matrixTransform(m.inverse());
  return { x: p.x, y: p.y };
}

function fullView(r = boardRot()) { const side = r % 180 ? [BOARD.h, BOARD.w] : [BOARD.w, BOARD.h]; return { x: -0.5, y: -0.5, w: side[0] + 1, h: side[1] + 1 }; }

function setView(v) {
  const b = boardState();
  const full = fullView();
  // zoom out to 1.6x the board (room around it on any screen); once the whole
  // board is in view, keep it centred instead of drifting with the old pan
  const w = Math.max(6, Math.min(full.w * 1.6, v.w));
  const h = w * (full.h / full.w);
  let x, y;
  if (w >= full.w) {
    x = full.x + (full.w - w) / 2;
    y = full.y + (full.h - h) / 2;
  } else {
    x = Math.max(full.x - w * 0.25, Math.min(full.x + full.w - w * 0.75, v.x));
    y = Math.max(full.y - h * 0.25, Math.min(full.y + full.h - h * 0.75, v.y));
  }
  b.view = { x, y, w, h };
  const svg = document.getElementById('board-svg');
  if (svg) svg.setAttribute('viewBox', `${f2(x)} ${f2(y)} ${f2(w)} ${f2(h)}`);
}

export function zoomBoard(factor) {
  const b = boardState();
  if (!factor) { b.view = null; refreshBoard(); return; }
  const v = b.view ?? fullView();
  // zoom around the selected unit when there is one (otherwise the view's centre)
  const sp = b.sel && stepTokens()[b.sel], selPos = sp ? toDisp(sp.x, sp.y) : null;
  const cx = selPos && factor < 1 ? selPos.x : v.x + v.w / 2, cy = selPos && factor < 1 ? selPos.y : v.y + v.h / 2;
  const w = v.w * factor;
  setView({ x: cx - w / 2, y: cy - (w * (fullView().h / fullView().w)) / 2, w });
}

// ---- One board, S5 (.llm/one-board-plan.md): the planner's own operations, shared by the board's gestures below and
// a @w40k/board PlannerSession (plannerHooks). Inches, the board's coordinates; free placement (no rules check: the
// rings, trails and labels show what a move means).
/** Move a unit as a block (facing and formation kept) to (x, y), clamped to the board. `obj`: a scout position. */
function planMoveUnit(tk, x, y, obj = null) {
  const pos = obj ?? stepTokens()[tk];
  const cx = Math.max(0, Math.min(BOARD.w, x)), cy = Math.max(0, Math.min(BOARD.h, y));
  if (pos) Object.assign(pos, { x: cx, y: cy });
  return { x: cx, y: cy };
}
/** After a unit's move: its move type (Advanced past M, automatically) and, for a charge, the log line. Not saved. */
function planMovedUnit(tk) {
  autoHow(tk);
  if (chargeOf(tk)) { const c = unitTrails().find(r => r.tk === tk)?.charge; if (c) console.log(`[board] charge: ${tk} charged ${c.dist.toFixed(1)}" from the end of its move (needs ${c.need}+${c.over ? ', more than 12"' : ''})`); }
}
/** One base of a unit, taken to be moved on its own: its unit, its token, every other base on the board (it may not overlap them). */
function planModelGrip(tk, i) {
  const pos = stepTokens()[tk], t = placed().find(x => x.tk === tk), m = t?.models[i];
  if (!pos || !m) return null;
  // every other base on the board (its own unit's and the other units'): the dragged base may not overlap them
  const others = [];
  for (const u of placed()) u.models.forEach((o, j) => { if (!(u.tk === tk && j === i)) others.push({ x: u.x + o.dx, y: u.y + o.dy, fp: o.fp, rot: o.rot ?? 0 }); });
  return { tk, i, pos, t, m, others, last: [pos.x + m.dx, pos.y + m.dy], from: turnStart(t) };
}
/** Move a gripped base towards (x, y): clear of every other base (it slides along their edges), else it stays put. */
function planMoveModel(g, x, y) {
  const pos = g.pos;
  const free = clearOfBases(g, Math.max(0, Math.min(BOARD.w, x)), Math.max(0, Math.min(BOARD.h, y)));
  const [ax, ay] = free ?? g.last;     // wedged in: it stays at its last free spot
  g.last = [ax, ay];
  (pos.mo ??= {})[g.i] = [Math.round((ax - pos.x) * 100) / 100, Math.round((ay - pos.y) * 100) / 100];
  return { x: ax, y: ay };
}
/**
 * The planner as a BoardUI PlannerSession drives it (callbacks; inches): the units on the board, select, move a
 * unit / one base (live), end a move (move type, saved for undo, redrawn), undo / redo, and each unit's reach.
 */
// ---- One board P2: the calc's own board tools as BoardUI host gestures (Z2's PlannerHooks.pointer; ev in inches).
// The same rules as the calc's board (wireBoard): the ruler, base to base, the sight pick and the Scout ghost. A
// gesture's state changes as the pointer moves; the board is redrawn when it ends (a redraw in the middle would drop
// the board's pointer capture).
let uiGesture = null;
/** (BoardUI's board) The label of the base being dragged (plannerHooks.dragAt), drawn in #model-drag-layer until the drop. */
let uiDragLabel = '';
/**
 * A tap on the map, clear of the units (x, y inches): "place by tapping" puts the unit named in the update card there
 * (then the next one); else the selection is let go (and the heat map's point moves there).
 */
function mapTapAt(p) {
  const b = boardState();
  if (b.placing && livePlan() && stepTokens()[b.placing] && !stepTokens()[b.placing].in) {
    const pos = stepTokens()[b.placing], tk = b.placing;
    pos.x = Math.max(0, Math.min(BOARD.w, p.x)); pos.y = Math.max(0, Math.min(BOARD.h, p.y));
    const lv = livePlan(); (lv.seen ??= {})[tk] = 'same';
    const rest = updateRows()?.todo ?? [];
    b.placing = rest[0]?.tk ?? null; b.sel = b.placing; b.sel2 = null;
    console.log(`[board] placed by tapping: ${tk} -> ${pos.x.toFixed(1)}, ${pos.y.toFixed(1)}; next ${b.placing ?? '-'}`);
    persistBoard();
    refreshBoard();
    return;
  }
  b.sel = null; b.sel2 = null; b.modelsOf = null;
  if (b.danger && b.dangerKinds?.heat) b.heatAt = { x: Math.max(0, Math.min(BOARD.w, p.x)), y: Math.max(0, Math.min(BOARD.h, p.y)) };
  refreshBoard();
}
// (BoardUI's board) the pointer on screen through a gesture on BoardUI's board: its pan keeps the board point under the
// finger, so a tap on the map is told from a pan by how far the pointer went on screen (the calc's board: 0.3")
let uiPtr = null, uiTap = null;
function trackUiPointer() {
  if (trackUiPointer.on || typeof document === 'undefined') return;
  trackUiPointer.on = true;
  document.addEventListener('pointerdown', (e) => {
    if (uiPtr?.down) { uiPtr.multi = true; uiPtr.down++; return; } // a second finger: a pinch, not a tap
    uiPtr = e.target?.closest?.('#board-ui-host') ? { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, far: 0, down: 1, multi: false } : null;
  }, true);
  document.addEventListener('pointermove', (e) => { if (uiPtr && e.pointerId === uiPtr.id) uiPtr.far = Math.max(uiPtr.far, Math.abs(e.clientX - uiPtr.x) + Math.abs(e.clientY - uiPtr.y)); }, true);
  const lift = () => { if (uiPtr) uiPtr.down = Math.max(0, uiPtr.down - 1); };
  document.addEventListener('pointerup', lift, true);
  document.addEventListener('pointercancel', (e) => { lift(); if (uiPtr) uiPtr.multi = true; }, true);
}
/** The pointer went less than 0.3" on screen (at the board's scale) with one finger: a tap. */
function uiPtrIsTap() {
  if (!uiPtr || uiPtr.multi) return false;
  const m = document.getElementById('board-rot')?.getScreenCTM();
  const pxPerIn = m ? Math.hypot(m.a, m.b) : 0;
  return pxPerIn > 0 && uiPtr.far / pxPerIn <= 0.3;
}
/** The Scout ghost under (x, y) inches: its unit's token key, the ghost and the base hit; null when none. */
function scoutGhostAt(x, y) {
  if (curIndex() !== 0) return null;
  const raw = stepTokens();
  for (const t of placed()) {
    const sc = raw[t.tk]?.scout;
    if (!sc) continue;
    for (const m of t.models) {
      const h = halfBase(m.fp);
      if (Math.hypot(sc.x + m.dx - x, sc.y + m.dy - y) <= Math.max(h.hx, h.hy) + 0.1) return { tk: t.tk, sc };
    }
  }
  return null;
}
function boardUiPointer(ev) {
  const b = boardState();
  const p = { x: ev.x, y: ev.y };
  if (ev.phase === 'down') {
    uiGesture = null;
    uiDragLabel = '';   // (a drag that never dropped: its label goes)
    console.log(`[board-ui] pointer down at ${p.x.toFixed(2)},${p.y.toFixed(2)} (unit ${ev.unitTk ?? '-'}, model ${ev.modelIndex ?? '-'}, mode ${b.mode})`);
    if (b.mode === 'sight' && ev.unitTk) {
      const t = placed().find(x => x.tk === ev.unitTk);
      if (t) {
        let i = 0, best = Infinity;
        t.models.forEach((m, j) => { const d = Math.hypot(t.x + m.dx - p.x, t.y + m.dy - p.y); if (d < best) { best = d; i = j; } });
        uiGesture = { kind: 'sight', tk: t.tk, i, start: p };
        return true;
      }
    }
    if (b.mode === 'meas') {
      const m = (b.meas ??= {});
      // a handle under the pointer is dragged; else one end is put down (a, then b, then a again)
      const near = (q) => q && Math.hypot(q.x - p.x, q.y - p.y) <= (q.mm ?? 32) / 25.4 / 2 + 0.3;
      let k = near(m.b) ? 'b' : near(m.a) ? 'a' : null;
      if (!k) {
        if (!m.a || (m.a && m.b)) { m.a = { x: p.x, y: p.y, mm: m.a?.mm ?? 32 }; if (m.b) m.b = null; k = 'a'; }
        else { m.b = { x: p.x, y: p.y, mm: m.a.mm }; k = 'b'; }
      }
      uiGesture = { kind: 'meas', k, dx: p.x - m[k].x, dy: p.y - m[k].y };
      return true;
    }
    if (b.mode === 'ruler') {
      uiGesture = { kind: 'ruler', start: p };
      b.ruler = { x1: p.x, y1: p.y, x2: p.x, y2: p.y };
      return true;
    }
    // the Scout ghost (a unit's token over it wins, as on the calc's board)
    const g = !ev.unitTk && scoutGhostAt(p.x, p.y);
    if (g) {
      uiGesture = { kind: 'scout', tk: g.tk, obj: g.sc, from: { ...g.sc }, dx: p.x - g.sc.x, dy: p.y - g.sc.y, start: p, moved: false };
      return true;
    }
    // on the map, clear of the units: BoardUI pans; lifted where it went down, a tap on the map (mapTapAt)
    uiTap = ev.unitTk ? null : p;
    return false;
  }
  if (!uiGesture) {
    if (ev.phase === 'up' && uiTap) {
      const tap = uiPtrIsTap();
      uiTap = null;
      if (tap && !ev.unitTk) { console.log(`[board-ui] tap on the map at ${p.x.toFixed(2)},${p.y.toFixed(2)}`); mapTapAt(p); }
    }
    return false;
  }
  const g = uiGesture;
  if (ev.phase === 'move') {
    if (g.kind === 'ruler') b.ruler = { x1: g.start.x, y1: g.start.y, x2: p.x, y2: p.y };
    else if (g.kind === 'meas') Object.assign(b.meas[g.k], { x: Math.max(0, Math.min(BOARD.w, p.x - g.dx)), y: Math.max(0, Math.min(BOARD.h, p.y - g.dy)) });
    else if (g.kind === 'scout') {
      if (Math.hypot(p.x - g.start.x, p.y - g.start.y) > 0.2) g.moved = true;
      planMoveUnit(g.tk, p.x - g.dx, p.y - g.dy, g.obj);
    }
    return true;
  }
  if (ev.phase === 'up') {
    uiGesture = null;
    if (g.kind === 'sight') {
      if (Math.hypot(p.x - g.start.x, p.y - g.start.y) <= 0.6) {
        const same = b.sight?.tk === g.tk && b.sight?.i === g.i;
        b.sight = same ? null : { tk: g.tk, i: g.i };
        console.log(`[board] sight: ${same ? `let go of model ${g.i + 1} of ${g.tk}` : `model ${g.i + 1} of ${g.tk}`}`);
        const ih = document.getElementById('board-sight-info-host'); if (ih) ih.innerHTML = sightInfoHtml();
      }
    } else if (g.kind === 'meas') {
      const i = measInfo(b.meas);
      if (i) console.log(`[board] base to base: ${i.edge.toFixed(2)}" (centre ${i.centre.toFixed(2)}")`);
      const mh = document.getElementById('board-meas-host');
      if (mh) mh.innerHTML = `<div style="margin-bottom:8px">${measPanel()}</div>`;
    } else if (g.kind === 'ruler') {
      console.log(`[board] ruler: ${Math.hypot(b.ruler.x2 - b.ruler.x1, b.ruler.y2 - b.ruler.y1).toFixed(1)}"`);
    } else if (g.kind === 'scout') {
      if (g.moved) { scoutToTurn1(g.tk, g.from, g.obj); console.log(`[board] scout move ${g.tk} -> ${g.obj.x.toFixed(1)},${g.obj.y.toFixed(1)}`); persistBoard(); }
      else { b.sel = g.tk; b.sel2 = null; }
    }
    refreshBoard();
    return true;
  }
  return true;
}

export function plannerHooks() {
  let grip = null, dragGrip = null;
  return {
    board: { w: BOARD.w, h: BOARD.h },
    units: () => placed().map(t => ({ tk: t.tk, side: t.side, x: t.x, y: t.y, rot: t.rot, models: t.models.map(m => ({ dx: m.dx, dy: m.dy, rot: m.rot ?? 0, fp: { ...m.fp }, label: m.label })) })),
    selected: () => boardState().sel ?? null,
    // (one board P2, Z2's hooks 57b5287f6) the target the gap / odds are worked out for; models mode
    target: () => boardState().sel2 ?? null,
    modelsOf: () => boardState().modelsOf ?? null,
    // a tap on a unit, as on the map: selects it (a second tap lets go; with a unit of the other army selected, picks
    // the target); a double-tap moves its models one by one (again: as a block), as the calc's own board
    tapUnit: (tk) => {
      const b = boardState();
      // (timed by the press's input time: uiPtr, the pointer on BoardUI's board)
      if (doubleTap(tk, uiPtr?.t)) {
        b.sel = tk; b.sel2 = null;
        b.modelsOf = b.modelsOf === tk ? null : tk;
        console.log(`[board] models mode ${b.modelsOf ? 'on' : 'off'}: ${tk} (double-tap)`);
      } else {
        selectToken(tk);
        if (b.modelsOf && b.modelsOf !== b.sel) b.modelsOf = null;
      }
      refreshBoard();
    },
    // the calc's own tools on the board: 📏 ruler, 📐 base to base, 👁 sight pick, the Scout ghost; a tap on the map (boardUiPointer)
    pointer: (ev) => boardUiPointer(ev),
    // a press on a unit's grab area (the pads round its bases and the band between them) is on the unit
    grabAt: (x, y) => grabAt(x, y),
    // one base dragged (models mode): the calc's label (how far it has moved of its Move, ⚠ coherency) follows it,
    // worked out on a copy (the base is moved on the drop: moveModel)
    dragAt: (tk, i, x, y) => {
      if (i === null) return;
      // (a new drag - another base, or a pause since the last move - takes the board as it is now)
      if (!dragGrip || dragGrip.tk !== tk || dragGrip.i !== i || Date.now() - dragGrip.at > 600) dragGrip = planModelGrip(tk, i);
      if (dragGrip) dragGrip.at = Date.now();
      const layer = document.querySelector('#board-svg #model-drag-layer');
      if (!dragGrip || !layer) { uiDragLabel = ''; return; }
      const g = { ...dragGrip, pos: { ...dragGrip.pos, mo: { ...(dragGrip.pos.mo ?? {}) } } };
      planMoveModel(g, x, y);
      // (kept until the drop: a redraw in the middle of the drag draws it again)
      layer.innerHTML = uiDragLabel = modelDragLabel(g);
    },
    // the calc's token keys on the board's markup (its e2e and its own lookups find them as on the calc's board)
    unitAttrs: (tk) => `data-tok="${tk}"`,
    modelAttrs: (tk, i) => `data-tok-model="${tk}:${i}"`,
    moveUnit: (tk, x, y) => (stepTokens()[tk] ? planMoveUnit(tk, x, y) : null),
    endMove: (tk) => { planMovedUnit(tk); persistBoard(); refreshBoard(); },
    moveModel: (tk, i, x, y) => {
      if (!grip || grip.tk !== tk || grip.i !== i) grip = planModelGrip(tk, i);
      return grip ? planMoveModel(grip, x, y) : null;
    },
    endModelMove: (tk) => { grip = null; dragGrip = null; uiDragLabel = ''; autoHow(tk); persistBoard(); refreshBoard(); },
    undo: () => { const ok = undoBoard(); if (ok) ctx.rerender?.(); return ok; },
    redo: () => { const ok = redoBoard(); if (ok) ctx.rerender?.(); return ok; },
    reach: (tk) => { const u = unitInfo(...tk.split(':')); return u ? { move: ringRadius(u, 'move'), advance: ringRadius(u, 'advance'), charge: ringRadius(u, 'charge') } : null; },
    trail: (tk) => { const r = unitTrails().find(x => x.tk === tk); return r ? { dist: r.dist, how: howOf(tk) ?? null, charge: r.charge ? { dist: r.charge.dist, need: r.charge.need } : null } : null; },
  };
}

let gesture = null;
function wireBoard() {
  const svg = document.getElementById('board-svg');
  if (!svg || svg.dataset.wired) return;
  svg.dataset.wired = '1';
  const pointers = new Map();
  svg.addEventListener('pointerdown', (ev) => {
    svg.setPointerCapture(ev.pointerId);
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    const b = boardState();
    const p = toBoard(svg, ev.clientX, ev.clientY);
    if (pointers.size === 2) {
      const [a, c] = [...pointers.values()];
      gesture = { kind: 'pinch', d0: Math.hypot(a.x - c.x, a.y - c.y), view0: { ...(b.view ?? fullView()) }, mid: toView(svg, (a.x + c.x) / 2, (a.y + c.y) / 2) };
      return;
    }
    const tokEl = ev.target.closest?.('[data-tok]'), scEl = ev.target.closest?.('[data-scout]');
    if (b.mode === 'sight' && tokEl) {
      // 👁 Sight: the model under the finger (the nearest base of the unit tapped); nothing moves
      const tk = tokEl.dataset.tok, t = placed().find(x => x.tk === tk);
      if (t) {
        let i = 0, best = Infinity;
        t.models.forEach((m, j) => { const d = Math.hypot(t.x + m.dx - p.x, t.y + m.dy - p.y); if (d < best) { best = d; i = j; } });
        gesture = { kind: 'sight', tk, i, start: p };
        return;
      }
    }
    if (b.mode === 'meas') {
      const mEl = ev.target.closest?.('[data-meas]');
      const m = (b.meas ??= {});
      let k = mEl?.dataset.meas;
      if (!k) {
        if (!m.a || (m.a && m.b)) { m.a = { x: p.x, y: p.y, mm: m.a?.mm ?? 32 }; if (m.b) m.b = null; k = 'a'; }
        else { m.b = { x: p.x, y: p.y, mm: m.a.mm }; k = 'b'; }
      }
      gesture = { kind: 'meas', k, dx: p.x - m[k].x, dy: p.y - m[k].y };
      const layer = svg.querySelector('#meas-layer');
      if (layer) layer.innerHTML = measSvg(m);
      return;
    }
    if (b.mode !== 'ruler' && scEl) {
      const tk = scEl.dataset.scout, sc = stepTokens()[tk]?.scout;
      if (sc) { gesture = { kind: 'drag', tk, el: scEl, obj: sc, from: { ...sc }, dx: p.x - sc.x, dy: p.y - sc.y, start: p, moved: false, t0: Date.now() }; return; }
    }
    if (b.mode === 'ruler') {
      gesture = { kind: 'ruler', start: p, t0: Date.now() };
      b.ruler = { x1: p.x, y1: p.y, x2: p.x, y2: p.y };
    } else if (tokEl?.dataset.models && ev.target.closest?.('[data-model]')) {
      // models mode: this base only
      const tk = tokEl.dataset.tok, i = Number(ev.target.closest('[data-model]').dataset.model);
      const grip = planModelGrip(tk, i);
      if (!grip) return;
      const { pos, m } = grip;
      gesture = { kind: 'model', ...grip, el: ev.target.closest('[data-model]'), dx: p.x - (pos.x + m.dx), dy: p.y - (pos.y + m.dy), start: p, moved: false };
    } else if (tokEl) {
      const tk = tokEl.dataset.tok;
      const pos = stepTokens()[tk];
      gesture = { kind: 'drag', tk, el: tokEl, dx: p.x - pos.x, dy: p.y - pos.y, start: p, moved: false, t0: Date.now() };
    } else {
      gesture = { kind: 'pan', start: { x: ev.clientX, y: ev.clientY }, view0: { ...(b.view ?? fullView()) }, moved: false, rect: svg.getBoundingClientRect() };
    }
  });
  svg.addEventListener('pointermove', (ev) => {
    if (!pointers.has(ev.pointerId) || !gesture) return;
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    const b = boardState();
    if (gesture.kind === 'pinch' && pointers.size === 2) {
      const [a, c] = [...pointers.values()];
      const d = Math.hypot(a.x - c.x, a.y - c.y) || 1;
      const k = gesture.d0 / d;
      const v0 = gesture.view0;
      const w = v0.w * k;
      const h = w * (fullView().h / fullView().w);
      setView({ x: gesture.mid.x - (gesture.mid.x - v0.x) * (w / v0.w), y: gesture.mid.y - (gesture.mid.y - v0.y) * (h / v0.h), w });
      return;
    }
    const p = toBoard(svg, ev.clientX, ev.clientY);
    if (gesture.kind === 'drag') {
      if (Math.hypot(p.x - gesture.start.x, p.y - gesture.start.y) > 0.2) gesture.moved = true;
      const { x, y } = planMoveUnit(gesture.tk, p.x - gesture.dx, p.y - gesture.dy, gesture.obj); // keep facing and formation
      gesture.el.setAttribute('transform', `translate(${f2(x)},${f2(y)})`);
    } else if (gesture.kind === 'model') {
      const g = gesture, pos = g.pos;
      if (Math.hypot(p.x - g.start.x, p.y - g.start.y) > 0.15) g.moved = true;
      if (!g.moved) return;
      planMoveModel(g, p.x - g.dx, p.y - g.dy);
      g.el.setAttribute('transform', `translate(${f2(pos.mo[g.i][0])},${f2(pos.mo[g.i][1])})`);
      const layer = svg.querySelector('#model-drag-layer');
      if (layer) layer.innerHTML = modelDragLabel(g);
    } else if (gesture.kind === 'pan') {
      const v0 = gesture.view0;
      // (the svg letterboxes its viewBox, preserveAspectRatio meet: the view's inches per px are the larger ratio, so the map stays under the finger)
      const scale = Math.max(v0.w / gesture.rect.width, (v0.h ?? 0) / gesture.rect.height);
      const dx = (ev.clientX - gesture.start.x) * scale, dy = (ev.clientY - gesture.start.y) * scale;
      if (Math.abs(dx) + Math.abs(dy) > 0.3) gesture.moved = true;
      if (b.view) setView({ x: v0.x - dx, y: v0.y - dy, w: v0.w });
    } else if (gesture.kind === 'meas') {
      const m = b.meas;
      Object.assign(m[gesture.k], { x: Math.max(0, Math.min(BOARD.w, p.x - gesture.dx)), y: Math.max(0, Math.min(BOARD.h, p.y - gesture.dy)) });
      const layer = svg.querySelector('#meas-layer');
      if (layer) layer.innerHTML = measSvg(m);
    } else if (gesture.kind === 'ruler') {
      b.ruler = { x1: gesture.start.x, y1: gesture.start.y, x2: p.x, y2: p.y };
      // redraw only the ruler layer: replacing the SVG would drop the pointer capture
      const layer = svg.querySelector('#ruler-layer');
      if (layer) layer.innerHTML = rulerSvg(b.ruler);
    }
  });
  const end = (ev) => {
    pointers.delete(ev.pointerId);
    if (!gesture) return;
    const b = boardState();
    const g = gesture;
    if (g.kind === 'pinch') { if (pointers.size === 0) gesture = null; return; }
    gesture = null;
    if (g.kind === 'meas') {
      const i = measInfo(b.meas);
      if (i) console.log(`[board] base to base: ${i.edge.toFixed(2)}" (centre ${i.centre.toFixed(2)}")${i.err != null ? ` ±${i.err.toFixed(2)} on the photo, ${Math.round(i.ppi)} px/inch` : ''}`);
      // three columns: the measuring panel is above the map; on a phone it is the selection panel
      const mh = document.getElementById('board-meas-host');
      if (mh) mh.innerHTML = `<div style="margin-bottom:8px">${measPanel()}</div>`;
      else { const panel = document.getElementById('board-panel'); if (panel) panel.innerHTML = selectionPanel(); }
      const dock = document.getElementById('board-dock'); if (dock) dock.innerHTML = dockHtml();
      return;
    }
    if (g.kind === 'sight') {
      const p = toBoard(svg, ev.clientX, ev.clientY);
      if (Math.hypot(p.x - g.start.x, p.y - g.start.y) > 0.6) return;
      const same = b.sight?.tk === g.tk && b.sight?.i === g.i;
      b.sight = same ? null : { tk: g.tk, i: g.i };
      console.log(`[board] sight: ${same ? `let go of model ${g.i + 1} of ${g.tk}` : `model ${g.i + 1} of ${g.tk}`}`);
      refreshBoard();
      const ih = document.getElementById('board-sight-info-host'); if (ih) ih.innerHTML = sightInfoHtml();
      return;
    }
    if (g.kind === 'model') {
      if (!g.moved) {
        // a double-tap on a base: leave models mode
        if (doubleTap(g.tk, ev.timeStamp)) { b.modelsOf = null; console.log(`[board] models mode off: ${g.tk}`); refreshBoard(); }
        return;
      }
      const t = placed().find(x => x.tk === g.tk), c = t ? coherency(t.models) : { ok: true };
      console.log(`[board] model ${g.i} of ${g.tk} -> ${g.pos.mo[g.i].join(', ')}${c.ok ? '' : ' (not in coherency)'}`);
      autoHow(g.tk);
      persistBoard();
      refreshBoard();
      return;
    }
    if (g.kind === 'drag') {
      // a double-tap on a unit: move its models one by one (again: back to moving it as a block)
      if (!g.moved && !g.obj && doubleTap(g.tk, ev.timeStamp)) {
        b.sel = g.tk; b.sel2 = null;
        b.modelsOf = b.modelsOf === g.tk ? null : g.tk;
        console.log(`[board] models mode ${b.modelsOf ? 'on' : 'off'}: ${g.tk} (double-tap)`);
        refreshBoard();
        return;
      }
      if (!g.moved && !g.obj) { selectToken(g.tk); if (b.modelsOf && b.modelsOf !== b.sel) b.modelsOf = null; }
      if (g.obj && g.moved) { scoutToTurn1(g.tk, g.from, g.obj); console.log(`[board] scout move ${g.tk} -> ${g.obj.x.toFixed(1)},${g.obj.y.toFixed(1)}`); }
      if (g.obj && !g.moved) { b.sel = g.tk; b.sel2 = null; }
      if (g.moved && !g.obj) planMovedUnit(g.tk);
      persistBoard();
      refreshBoard();
    } else if (g.kind === 'pan' && !g.moved) {
      mapTapAt(toBoard(svg, ev.clientX, ev.clientY));
    }
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  svg.addEventListener('wheel', (ev) => { ev.preventDefault(); zoomBoard(ev.deltaY > 0 ? 1.15 : 0.87); }, { passive: false });
}

// Two taps on the same unit (or base) within 400 ms
let lastTap = null;
/**
 * A second tap on the same unit within 400 ms. `t`: the tap's input time (its pointer event's timeStamp): taps are timed
 * as the player made them, not as they were handled, so a slow redraw after the first tap does not break a double-tap.
 */
function doubleTap(tk, t) {
  const now = Number.isFinite(t) ? t : performance.now();
  const dbl = !!lastTap && lastTap.tk === tk && now - lastTap.t >= 0 && now - lastTap.t < 400;
  lastTap = dbl ? null : { tk, t: now };
  return dbl;
}
/**
 * Where the dragged base can go near (x, y) without overlapping another base: pushed out of each base it would
 * overlap, along the line between their centres (it slides along the edge), a few passes; null when it cannot get
 * clear (wedged between bases). Base edges from edgeRadius: round, oval and rectangular bases alike.
 */
function clearOfBases(g, x, y) {
  const fp = g.m.fp, rot = g.m.rot ?? 0, EPS = 0.01;
  for (let pass = 0; pass < 8; pass++) {
    let moved = false;
    for (const o of g.others) {
      let ux = x - o.x, uy = y - o.y, d = Math.hypot(ux, uy);
      if (d > 12) continue;
      if (d < 1e-6) { ux = x - g.last[0]; uy = y - g.last[1]; d = Math.hypot(ux, uy); if (d < 1e-6) { ux = 1; uy = 0; d = 1; } ux /= d; uy /= d; d = 0; } else { ux /= d; uy /= d; }
      const need = edgeRadius(fp, -ux, -uy, rot) + edgeRadius(o.fp, ux, uy, o.rot) + EPS;
      if (d < need) { x = o.x + ux * need; y = o.y + uy * need; moved = true; }
    }
    if (!moved) break;
  }
  x = Math.max(0, Math.min(BOARD.w, x)); y = Math.max(0, Math.min(BOARD.h, y));
  for (const o of g.others) {
    const d = Math.hypot(x - o.x, y - o.y);
    if (d < 1e-6) return null;
    const ux = (x - o.x) / d, uy = (y - o.y) / d;
    if (d < edgeRadius(fp, -ux, -uy, rot) + edgeRadius(o.fp, ux, uy, o.rot) - 0.005) return null;
  }
  return [x, y];
}
/** While a model is dragged: how far it has moved this turn against the unit's Move, and coherency (03.03). */
function modelDragLabel(g) {
  const t = g.t, pos = g.pos, models = tokenModels(t.u, pos), m = models[g.i];
  if (!m) return '';
  const x = pos.x + m.dx, y = pos.y + m.dy;
  const s0 = g.from?.models?.[g.i];
  const moved = s0 ? Math.hypot(x - (g.from.x + s0.dx), y - (g.from.y + s0.dy)) : null;
  const c = coherency(models);
  const over = moved != null && moved > t.u.move + 0.01;
  const txt = `${moved != null ? `${moved.toFixed(1)}" / ${t.u.move}"` : 'deploying'}${c.ok ? '' : ' ⚠ coherency'}`;
  const w = 0.6 * txt.length + 0.8, h = 1.5, ly = y - (m.fp.r ?? Math.max(m.fp.rx ?? 0, m.fp.hw ?? 0)) - 2;
  const col = over || !c.ok ? '#c0392b' : '#111';
  return `<g id="model-drag-label" data-moved="${moved != null ? moved.toFixed(2) : ''}" data-coherent="${c.ok ? 1 : 0}">`
    + (s0 ? `<line x1="${f2(g.from.x + s0.dx)}" y1="${f2(g.from.y + s0.dy)}" x2="${f2(x)}" y2="${f2(y)}" stroke="${col}" stroke-width="0.12" stroke-dasharray="0.4 0.3"/>` : '')
    + `<rect class="lbl" x="${f2(x - w / 2)}" y="${f2(ly - h / 2)}" width="${f2(w)}" height="${h}" rx="0.35" fill="#fff" stroke="${col}" stroke-width="0.1"/>`
    + `<text x="${f2(x)}" y="${f2(ly + 0.38)}" font-size="1" text-anchor="middle" font-weight="700" font-family="system-ui,sans-serif" fill="${col}">${ctx.esc(txt)}</text></g>`;
}
/** Above the map in models mode: what is going on, back to formation, done. */
function modelsBar() {
  const b = boardState();
  const t = b.modelsOf && placed().find(x => x.tk === b.modelsOf);
  if (!t) return '';
  const pos = stepTokens()[t.tk];
  return `<div class="warnbox models-bar" id="board-models-bar" style="display:flex;gap:8px;align-items:center;margin:0 0 8px"><span class="grow">☝ <b>${ctx.esc(t.u.cu.name)}</b>: drag a base to move that model. Double-tap or Done to move the unit as a block again.</span>
    ${pos?.mo ? '<button class="btn ghost" data-action="board-models-reset" id="board-models-reset">↺ Formation</button>' : ''}
    <button class="btn primary" data-action="board-models-done" id="board-models-done">Done</button></div>`;
}
const modelsBtn = (s1) => (s1.models.length > 1 ? `<button class="chip ${boardState().modelsOf === s1.tk ? 'on' : ''}" data-action="board-models" id="board-models-btn" aria-pressed="${boardState().modelsOf === s1.tk}">☝ Move models one by one</button>` : '');

// Tap rules: a unit of the same army becomes the selection; an enemy unit is
// paired with it (gap + attack); tapping the selected unit again clears it.
function selectToken(tk) {
  const b = boardState();
  if (b.selMoreFor !== b.sel) { b.selMore = []; b.selMoreFor = b.sel; }
  // ＋ Add attacker: a tap on another unit of the same army adds it to (or takes it out of) the attack
  if (b.adding && b.sel && b.sel2 && tk !== b.sel && tk.split(':')[0] === b.sel.split(':')[0]) {
    b.selMore = b.selMore.includes(tk) ? b.selMore.filter(x => x !== tk) : [...b.selMore, tk];
    b.adding = false;
    console.log(`[board] attack on ${b.sel2}: ${[b.sel, ...b.selMore].join(' + ')}`);
    return;
  }
  b.adding = false;
  if (b.selMore.includes(tk)) { b.selMore = b.selMore.filter(x => x !== tk); return; }
  if (b.sel === tk) { b.sel = null; b.sel2 = null; return; }
  if (b.sel2 === tk) { b.sel2 = null; return; }
  if (!b.sel || b.sel.split(':')[0] === tk.split(':')[0]) { b.sel = tk; b.sel2 = null; b.selMore = []; b.selMoreFor = tk; return; }
  b.sel2 = tk;
}

// ---------------------------------------------------------------------------
// Actions (called from app.js's click / change handlers)

export function boardAction(action, el) {
  const b = boardState();
  const st = ctx.state;
  switch (action) {
    case 'board-undo':
      b.toPlanNote = null;   // (a "Moved to the plan" note no longer says what is on the table)
      return undoBoard() ? 'render' : null;
    case 'board-redo':
      b.toPlanNote = null;
      return redoBoard() ? 'render' : null;
    case 'board-models': {
      const tk = b.sel;
      if (!tk) return null;
      b.modelsOf = b.modelsOf === tk ? null : tk;
      console.log(`[board] models mode ${b.modelsOf ? 'on' : 'off'}: ${tk}`);
      refreshBoard();
      return null;
    }
    case 'board-models-done':
      b.modelsOf = null;
      refreshBoard();
      return null;
    case 'board-models-reset': {
      const pos = stepTokens()[b.modelsOf ?? b.sel];
      if (!pos?.mo) return null;
      delete pos.mo;
      console.log(`[board] ${b.modelsOf ?? b.sel}: models back in formation`);
      persistBoard();
      refreshBoard();
      return null;
    }
    case 'board-pick':
      // three columns: a tap on a unit in an army's list = a tap on it on the map
      selectToken(el.dataset.tk);
      console.log(`[board] picked ${el.dataset.tk} from the list (sel ${b.sel ?? '-'}, target ${b.sel2 ?? '-'})`);
      refreshBoard();
      return null;
    case 'board-pos-toggle':
      b.posOpen = !b.posOpen;
      refreshBoard();
      return null;
    case 'board-open-setup': {
      // from the Mission tab's set-up checklist: the Board, on the Deploy step (where the set-up is)
      const p = plan();
      if (p) p.cur = 0;
      b.sel = b.sel2 = null;
      st.view = 'board';
      st.sheet = null;
      persistBoard();
      return 'render';
    }
    case 'board-setup-unlock':
      if (!window.confirm('A game is on the tracker. Change the mission set-up anyway? The primaries, the deployment map and the board plans follow the new set-up; the scores on the tracker stay.')) return null;
      b.unlock = true;
      console.log('[board] mission set-up unlocked during a game');
      return 'render';
    case 'board-disp-list':
      if (setupLocked()) return 'render';
      console.log(`[board] ${el.dataset.side}: disposition back to the list's (${listDisp(el.dataset.side)})`);
      delete b.settings[`disp${el.dataset.side}`];
      b.sel = b.sel2 = null;
      persistBoard();
      return 'render';
    case 'board-measure':
      b.measure = !b.measure;
      persistBoard();
      return 'render';
    case 'board-variant':
      if (setupLocked()) { console.log('[board] layout change ignored: set-up locked during a game'); return 'render'; }
      b.settings.variant = Number(el.dataset.value);
      b.sel = b.sel2 = null;
      persistBoard();
      return 'render';
    case 'board-swap-zones':
      if (setupLocked()) return 'render';
      b.settings.swapZones = !b.settings.swapZones;
      persistBoard();
      return 'render';
    case 'board-mode':
      b.mode = el.dataset.value;
      b.ruler = null;
      if (b.mode !== 'sight') b.sight = null;
      return 'render';
    case 'board-sight':
      // 👁 Sight on: a tap on a model picks it; off: back to moving units
      if (b.mode === 'sight') { b.mode = 'move'; b.sight = null; } else { b.mode = 'sight'; b.ruler = null; }
      console.log(`[board] sight tool ${b.mode === 'sight' ? 'on' : 'off'}`);
      return 'render';
    case 'board-sight-step': {
      // ◀ ▶: the next / previous model of the same unit
      const t = b.sight && placed().find(x => x.tk === b.sight.tk);
      if (!t) return;
      const n = t.models.length;
      b.sight = { tk: t.tk, i: (b.sight.i + Number(el.dataset.d) + n) % n };
      console.log(`[board] sight: step to model ${b.sight.i + 1} of ${n} of ${t.tk}`);
      return 'render';
    }
    case 'board-sight-clear':
      b.sight = null;
      console.log('[board] sight: let go');
      return 'render';
    case 'board-meas-clear':
      b.meas = null;
      refreshBoard();
      return null;
    case 'board-meas-mm': {
      const m = b.meas, k = el.dataset.which === 'b' ? 'b' : 'a';
      if (!m?.[k]) return null;
      m[k].mm = Number(el.dataset.value) || 0;
      refreshBoard();
      return null;
    }
    case 'board-ar': {
      import('./arview.mjs').then(async (A) => {
        // (undefined: this version's AR module is gone from the server; vite:preloadError in app.js offers the reload)
        if (!A) { console.log('[board] AR: its module could not load (a newer version replaced it)'); return; }
        if (!(await A.arSupported())) {
          console.log('[board] AR not supported here');
          globalThis.alert?.('This device or browser cannot run AR. It needs Chrome on an Android tablet or phone with ARCore ("Google Play Services for AR"). 📐 Bases on a table photo works everywhere.');
          return;
        }
        const d = arData();
        console.log(`[board] AR: layout ${d.layout}, ${d.steps.length} plan steps, ${d.steps[d.cur]?.units.length ?? 0} units in "${d.steps[d.cur]?.name ?? '?'}"`);
        await A.startAR(d);
      }).catch((e) => {
        console.warn('[board] AR failed', e);
        globalThis.alert?.(`AR could not start: ${e?.message ?? e}`);
      });
      return null;
    }
    case 'board-3d': {
      const d = arData();
      console.log(`[board] 3D: layout ${d.layout}, ${d.steps.length} plan steps, ${d.steps[d.cur]?.units.length ?? 0} units in "${d.steps[d.cur]?.name ?? '?'}"`);
      import('./view3d.mjs').then((V) => {
        // (undefined: this version's 3D module is gone from the server; vite:preloadError in app.js offers the reload)
        if (!V) { console.log('[board] 3D: its module could not load (a newer version replaced it)'); return; }
        return V.start3d(d);
      }).catch((e) => {
        console.warn('[board] 3D failed', e);
        globalThis.alert?.(`The 3D view could not start: ${e?.message ?? e}`);
      });
      return null;
    }
    case 'board-place': {
      const side = el.dataset.side, key = el.dataset.key;
      const tk = `${side}:${key}`;
      const di = drillInfo();
      if (di && di.s.next !== side) { console.log(`[board] drill: not ${side}'s turn to set up (next: ${di.s.next})`); return null; }
      const spot = freeSpot(side, key);
      stepTokens()[tk] = spot;
      b.sel = tk; b.sel2 = null;
      if (di) { di.d.log = [...di.log, { X: side, tk }]; console.log(`[board] drill: drop ${di.d.log.length} ${tk}${isTitanic(side, key) ? ' (TITANIC)' : ''}`); }
      persistBoard();
      return 'render';
    }
    case 'board-place-all': {
      // every unit of this army that is not on the table yet, set up in one go (arena.autoDeploy): a starting point to drag from
      const side = el.dataset.side, n = placeRest(side);
      if (!n) return null;
      b.sel = b.sel2 = null;
      persistBoard();
      return 'render';
    }
    case 'board-rotate': {
      const pos = b.sel && stepTokens()[b.sel];
      if (!pos) return null;
      pos.rot = (((pos.rot ?? 0) + Number(el.dataset.deg)) % 360 + 360) % 360;
      if (pos.mo) {
        // models moved one by one turn with the unit, around its centre
        const a = Number(el.dataset.deg) * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
        for (const k of Object.keys(pos.mo)) { const [x, y] = pos.mo[k]; pos.mo[k] = [Math.round((x * c - y * sn) * 100) / 100, Math.round((x * sn + y * c) * 100) / 100]; }
      }
      persistBoard();
      refreshBoard();
      return null;
    }
    case 'board-disembark': {
      // set up wholly within 3" of the transport: just beside it (toward the board's centre), facing as before
      const toks = stepTokens(), tk = el.dataset.tk, pos = toks[tk], t = toks[pos?.in];
      if (!pos || !t) return null;
      const tu = unitInfo(...pos.in.split(':')), pu = unitInfo(...tk.split(':'));
      const ext = (ms) => ms.reduce((a, m) => Math.max(a, Math.abs(m.dy) + (m.fp.r ?? Math.max(m.fp.ry ?? 0, m.fp.hh ?? 0, m.fp.rx ?? 0, m.fp.hw ?? 0))), 0);
      const dir = t.y < BOARD.h / 2 ? 1 : -1;
      const p0 = { ...pos }; delete p0.in;
      const d = (tu ? ext(tokenModels(tu, t)) : 2) + (pu ? ext(tokenModels(pu, { ...p0, x: 0, y: 0 })) : 1) + 1;
      toks[tk] = { ...p0, x: t.x, y: Math.min(BOARD.h - 1, Math.max(1, t.y + dir * d)) };
      b.sel = tk; b.sel2 = null;
      console.log(`[board] ${tk} disembarks from ${pos.in}`);
      persistBoard();
      return 'render';
    }
    case 'board-spacing': {
      const pos = b.sel && stepTokens()[b.sel];
      if (!pos) return null;
      if (pos.mo && !window.confirm('Put the models moved one by one back in formation?')) return null;
      delete pos.mo;
      if (el.dataset.value === 'auto') delete pos.gap; else pos.gap = Number(el.dataset.value);
      persistBoard();
      refreshBoard();
      return null;
    }
    case 'board-formation': {
      const pos = b.sel && stepTokens()[b.sel];
      if (!pos) return null;
      if (pos.mo && !window.confirm('Put the models moved one by one back in formation?')) return null;
      delete pos.mo;
      pos.per = Number(el.dataset.value);
      persistBoard();
      refreshBoard();
      return null;
    }
    case 'board-remove':
      if (b.sel) { const toks = stepTokens(); for (const [tk, x] of embarkedIn(toks)) if (x === b.sel) delete toks[tk]; delete toks[b.sel]; }
      b.sel = b.sel2 = null;
      persistBoard();
      return 'render';
    case 'board-ring':
      b.rings[el.dataset.k] = !b.rings[el.dataset.k];
      refreshBoard();
      return null;
    case 'board-lay-pick':
      b.layPick = !b.layPick; console.log(`[board] layouts: the picker ${b.layPick ? 'opened' : 'closed'}`);
      // (the layouts panel is under the map, 1.198.0: bring it into view once it is drawn)
      if (b.layPick && typeof window !== 'undefined') setTimeout(() => intoView('board-lay-bar', 'start'), 0);
      return 'render';
    case 'board-lay-go': {
      if (setupLocked()) { console.log('[board] layouts: change ignored, set-up locked during a game'); return 'render'; }
      const lay = LAYOUTS.find(x => x.id === el.dataset.layout), d = el.dataset.disp;
      if (!lay || !DISPOSITIONS.some(x => x.id === d)) return null;
      const opp = otherSide(meSide()), was = planKey();
      // (their list's own disposition is not kept as an override)
      if (d === listDisp(opp)) delete b.settings[`disp${opp}`]; else b.settings[`disp${opp}`] = d;
      b.settings.variant = lay.variant;
      if (was && was !== planKey()) b.layFrom = was;
      if (b.layGhost === planKey()) b.layGhost = null;
      b.sel = b.sel2 = null; b.layPick = false;
      console.log(`[board] layouts: ${lay.id} (they: ${d}${d === listDisp(opp) ? ', their list' : ''}); ${layoutPlans().some(p => p.layout.id === lay.id) ? 'its plan is there' : 'no plan yet'}`);
      persistBoard();
      return 'render';
    }
    case 'board-lay-copy': {
      const sel = typeof document !== 'undefined' ? document.getElementById('board-lay-from') : null;
      // (the empty plan is the start the copy is undone back to: an empty plan's first save is not an undo step)
      planRoot(); recordHistory();
      if (copyPlanFrom(sel?.value || b.layFrom)) persistBoard();
      return 'render';
    }
    case 'board-lay-note-off': b.layNote = null; return 'render';
    case 'board-reuse':
      if (reusePlan()) persistBoard();
      return 'render';
    case 'board-lib-save':
      b.libNote = null;
      libSave(el.dataset.turns === '1', el.dataset.live === '1');
      return 'render';
    case 'board-lib-goto': {
      // practice: open the layout (and mission) a saved deployment is for
      if (!practiceOpp() || !openLayout(el.dataset.layout, el.dataset.disp)) return null;
      b.sel = b.sel2 = null;
      b.libNote = null;
      persistBoard();
      return 'render';
    }
    case 'board-lib-open':
      // 🗺 Coverage (1.215.0): a tap on a layout (or one of its plans) goes there and puts that plan on the board
      return libOpen(el.dataset.layout, el.dataset.disp, el.dataset.id || null) ? 'render' : null;
    case 'board-note-tag': {
      const pos = b.sel && stepTokens()[b.sel], tag = el.dataset.tag;
      if (!pos || livePlan() || !NOTE_TAGS.some(x => x[0] === tag)) return null;
      const tags = new Set(pos.note?.tags ?? []);
      if (tags.has(tag)) tags.delete(tag); else tags.add(tag);
      setNote(pos, { tags: NOTE_TAGS.map(x => x[0]).filter(x => tags.has(x)) });
      console.log(`[board] notes: ${b.sel} tags ${JSON.stringify(pos.note?.tags ?? [])} on ${curSteps()[curIndex()]?.name}`);
      persistBoard();
      refreshBoard();
      const nh = document.getElementById('board-notes-host'); if (nh) nh.innerHTML = notesCardHtml();
      return null;
    }
    case 'board-unote-keep': {
      // this plan's note on the unit (this step) copied into its 📌 standing note (added after what it says)
      const tk = el.dataset.tk, [X, key] = String(tk ?? '').split(':'), army = ctx.state.armies[X];
      const n = noteOf(stepTokens()[tk]), was = stNote(tk);
      const text = standingFromNote(n, n ? tagNames(n) : [], was);
      b.uNotes ??= {};
      if (!text) b.unoteMsg = { tk, text: 'This plan has no note on it here yet: write why or next first.' };
      else if (text === was) b.unoteMsg = { tk, text: 'Already in its 📌 note.' };
      else {
        setStandingNote(b.uNotes, army, key, text);
        b.unoteMsg = { tk, text: `Kept for every plan with ${army?.name ? `list “${army.name}”` : 'this list'}.` };
        try { localStorage.setItem(LS_KEY, boardJson(b)); } catch { /* best effort */ }
      }
      console.log(`[board] notes: 📌 keep for every plan, ${tk} on ${curSteps()[curIndex()]?.name}: ${b.unoteMsg.text} "${stNote(tk)}"`);
      return 'render';
    }
    case 'board-note-map': b.noteMap = !b.noteMap; console.log(`[board] notes on the map ${b.noteMap ? 'on' : 'off'}`); return 'render';
    case 'board-notes-toggle': b.notesOpen = !(b.notesOpen ?? true); return 'render';
    case 'board-notes-copy': {
      const txt = notesText(), n = txt.split('\n').filter(x => x.startsWith('• ')).length;
      const done = (how) => { b.notesMsg = how; const nh = document.getElementById('board-notes-host'); if (nh) nh.innerHTML = notesCardHtml(); };
      globalThis.__lastNotesText = txt;
      console.log(`[board] notes: copied as text (${n} units, ${txt.length} characters)`);
      (navigator.clipboard?.writeText(txt) ?? Promise.reject(new Error('no clipboard'))).then(() => done(`Copied: the plan and ${n} unit note${n === 1 ? '' : 's'}.`), () => { globalThis.prompt?.('Copy the notes', txt); done('Shown to copy.'); });
      return null;
    }
    case 'board-lib-load':
      libLoad(el.dataset.id, el.dataset.turns === '1');
      return 'render';
    case 'board-lib-set-new': case 'board-lib-set-copy': case 'board-lib-set-rename': case 'board-lib-set-delete': case 'board-lib-set-export': {
      const army = ctx.state.armies[mySide()];
      if (!army) return null;
      const f = army.faction, cur = activeSet(f), nm = setName(f, cur);
      b.setNote = null; b.libNote = null;
      if (action === 'board-lib-set-new') {
        const name = String(globalThis.prompt?.('Name the new plan set (e.g. the list or the event it is for)', `${f} – game plan`) ?? '').trim();
        if (!name) return null;
        const r = newSet(b.libSets, { name, faction: f });
        b.libSets = r.sets; setActive(f, r.set.id);
        b.setNote = `New set “${r.set.name}”: save a plan on each layout into it.`;
        console.log(`[board] plan sets: new "${r.set.name}" (${f})`);
      } else if (action === 'board-lib-set-copy') {
        const name = String(globalThis.prompt?.('Name the copy', `${nm} (copy)`) ?? '').trim();
        if (!name) return null;
        const r = copySet(b.lib, b.libSets, cur, { name, faction: f });
        if (r.error) { b.setNote = r.error; return 'render'; }
        b.lib = r.lib; b.libSets = r.sets; setActive(f, r.set.id);
        b.setNote = `Copied “${nm}” as “${r.set.name}”: ${r.n} plan${r.n === 1 ? '' : 's'}.`;
        console.log(`[board] plan sets: copied "${nm}" as "${r.set.name}" (${r.n} plans)`);
      } else if (action === 'board-lib-set-rename') {
        if (cur === DEFAULT_SET) return null;
        const name = String(globalThis.prompt?.('Rename this plan set', nm) ?? '').trim();
        if (!name || name === nm) return null;
        b.libSets = renameSet(b.libSets, cur, name, f);
        console.log(`[board] plan sets: "${nm}" renamed "${setName(f, cur)}"`);
      } else if (action === 'board-lib-set-delete') {
        const all = (b.lib ?? []).filter(e => (e.set ?? DEFAULT_SET) === cur && (!e.faction || e.faction === f)).length;
        if (!(globalThis.confirm?.(cur === DEFAULT_SET ? `Delete all ${all} plan${all === 1 ? '' : 's'} in “${nm}”? Plans already on the board stay.` : `Delete the plan set “${nm}” and its ${all} plan${all === 1 ? '' : 's'}? Plans already on the board stay. Export it first to keep a copy.`) ?? true)) return null;
        const r = deleteSet(b.lib, b.libSets, cur, f);
        b.lib = r.lib; b.libSets = r.sets;
        if (cur !== DEFAULT_SET) setActive(f, DEFAULT_SET);
        b.setNote = `Deleted “${nm}”${r.removed ? ` (${r.removed} plan${r.removed === 1 ? '' : 's'})` : ''}.`;
        console.log(`[board] plan sets: deleted "${nm}" (${r.removed} plans); ${b.lib.length} saved in all`);
      } else {
        const data = exportSet(b.lib, b.libSets, cur, f);
        const file = `plan-set-${nm.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'plans'}.json`;
        globalThis.__lastPlanSet = data;   // (tests read what was exported)
        try {
          const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
          const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file; document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        } catch (err) { console.log(`[board] plan sets: export failed: ${err}`); }
        b.setNote = `Exported “${nm}” (${data.entries.length} plan${data.entries.length === 1 ? '' : 's'}) as ${file}. ⤒ Import set on another device adds it there.`;
        console.log(`[board] plan sets: exported "${nm}" as ${file}: ${data.entries.length} plans`);
        return 'render';
      }
      persistBoard();
      return 'render';
    }
    case 'board-lib-rename': {
      const e = (b.lib ?? []).find(x => x.id === el.dataset.id);
      if (!e) return null;
      const name = String(globalThis.prompt?.('Name this saved plan', e.name) ?? '').trim();
      if (!name || name === e.name) return null;
      console.log(`[board] library: "${e.name}" renamed "${name.slice(0, 40)}"`);
      e.name = name.slice(0, 40);
      b.libNote = null;
      persistBoard();
      return 'render';
    }
    case 'board-lib-delete': {
      const e = (b.lib ?? []).find(x => x.id === el.dataset.id);
      if (!e || !(globalThis.confirm?.(`Delete the saved plan "${e.name}"? The plans on the board stay as they are.`) ?? true)) return null;
      b.lib = b.lib.filter(x => x !== e);
      b.libNote = { layout: e.layout, text: `Deleted “${e.name}”.` };
      console.log(`[board] library: deleted "${e.name}"; ${b.lib.length} saved in all`);
      persistBoard();
      return 'render';
    }
    case 'board-plan-cut': {
      // off plan from here: every planned turn after this one goes (and the branches made after it)
      const root = planRoot(), at = curIndex(), inf = cutInfo();
      if (!inf) return null;
      const stName = curSteps()[at]?.name ?? 'this turn';
      const what = [inf.steps ? `the ${inf.steps} planned turn${inf.steps === 1 ? '' : 's'} after ${stName}` : '', inf.branches.length ? `${inf.branches.length} branch${inf.branches.length === 1 ? '' : 'es'} made after it` : ''].filter(Boolean).join(' and ');
      if (!(globalThis.confirm?.(`Drop ${what}? From here you plan turn by turn: ＋ Next turn starts from where the units are now.`) ?? true)) return null;
      const r = dropAfter(root.variants, root.v, at);
      root.variants = r.variants;
      root.v = Math.max(0, r.v);
      root.variants[root.v].cur = at;
      b.sel = b.sel2 = null;
      console.log(`[board] off plan after ${stName}: dropped ${r.steps} planned turn(s) and ${r.branches} branch(es) of "${root.variants[root.v].name}"`);
      persistBoard();
      return 'render';
    }
    case 'board-deselect':
      b.sel = b.sel2 = null;
      refreshBoard();
      return null;
    case 'board-trails': {
      b.trails = !trailsOn();
      try { localStorage.setItem(TRAILS_KEY, b.trails ? '1' : '0'); } catch { /* best effort */ }
      console.log(`[board] move trails ${b.trails ? 'shown' : 'hidden'}`);
      refreshBoard();
      const th = document.getElementById('board-trails-host');
      if (th) th.innerHTML = trailsChip();
      return null;
    }
    case 'board-zoom': {
      // (BoardUI's camera, about the selected unit when zooming in)
      const z = Number(el.dataset.z), sp = b.sel && stepTokens()[b.sel];
      // (⤢ fits and redraws the board's hosts, as zoomBoard(0) on the calc's own board)
      if (BOARD_UI && boardUiMod?.zoomBoardUi(z, sp ? { x: sp.x, y: sp.y } : null)) { if (!z) refreshBoard(); return null; }
      zoomBoard(z);
      return null;
    }
    case 'board-turn-map': {
      // a quarter turn clockwise; the view starts fitted again (it was in the old turn's units)
      const r = (boardRot() + 90) % 360;
      if (r) b.settings.rot = r; else delete b.settings.rot;
      b.view = null;
      console.log(`[board] map turned ${r}° (${r % 180 ? 'landscape' : 'portrait'})`);
      persistBoard();
      return 'render';
    }
    case 'board-playout-map': b.playMap = b.playMap === false; console.log(`[board] played out: what happened ${b.playMap ? 'shown on' : 'taken off'} the map`); return 'render';
    case 'board-by-turn': b.byTurn = !b.byTurn; if (!b.byTurn) b.half = false; b.sel = b.sel2 = null; return 'render';
    case 'board-half-pick': { const p = plan(); if (!p) return null; p.cur = Number(el.dataset.i); b.half = el.dataset.h === '1'; b.sel = b.sel2 = null; persistBoard(); return 'render'; }
    case 'board-half-first': { const p = plan(); if (p) { p.first = el.dataset.value === 'B' ? 'B' : 'A'; b.half = true; persistBoard(); } return 'render'; }
    case 'board-half-go': {
      // a player turn on or back: deployment, round 1 first player, round 1 end, round 2 first player, ...
      const p = plan(), n = curSteps().length;
      if (!p || !firstOf()) return null;
      const i = curIndex(), pos = (i < 1 ? 0 : 2 * i - (halfOn() ? 1 : 0)) + Number(el.dataset.d);
      const max = 2 * (n - 1) - (p.live ? 1 : 0);
      if (pos < 0 || pos > max) return null;
      p.cur = Math.ceil(pos / 2); b.half = pos % 2 === 1; b.sel = b.sel2 = null;
      persistBoard();
      return 'render';
    }
    case 'board-step': {
      const p = plan();
      if (!p) return null;
      p.cur = Number(el.dataset.i);
      b.sel = b.sel2 = null;
      persistBoard();
      return 'render';
    }
    case 'board-plan-pick': {
      const root = planRoot();
      root.v = Number(el.dataset.i);
      b.sel = b.sel2 = null;
      persistBoard();
      return 'render';
    }
    case 'board-drill-ask':
      b.drillAsk = !b.drillAsk;
      return 'render';
    case 'board-drill-start': {
      const root = planRoot();
      if (!root) return null;
      const used = new Set(root.variants.map(x => x.name));
      let name = 'Drop drill';
      for (let n = 2; used.has(name); n++) name = `Drop drill ${n}`;
      root.variants.push({ name, steps: [{ name: curSteps()[0]?.name ?? 'Deploy', tokens: {} }], cur: 0, drill: { first: el.dataset.first === 'B' ? 'B' : 'A', log: [], res: [] } });
      ensureIds(root.variants);
      root.v = root.variants.length - 1;
      b.drillAsk = false; b.sel = b.sel2 = null;
      persistBoard();
      console.log(`[board] drop drill started: ${el.dataset.first} is the Defender`);
      return 'render';
    }
    case 'board-drill-res': {
      const p = plan(), tk = el.dataset.tk;
      if (!p?.drill || !tk) return null;
      const res = new Set(p.drill.res ?? []);
      if (res.has(tk)) res.delete(tk); else { res.add(tk); delete stepTokens()[tk]; }
      p.drill.res = [...res];
      persistBoard();
      return 'render';
    }
    case 'board-drill-undo': {
      const p = plan(), di = drillInfo();
      if (!p?.drill || !di?.log.length) return null;
      const last = di.log[di.log.length - 1];
      delete stepTokens()[last.tk];
      for (const [ptk, x] of di.emb) if (x === last.tk) delete stepTokens()[ptk]; // its passengers too
      p.drill.log = di.log.slice(0, -1);
      if (b.sel === last.tk) b.sel = null;
      persistBoard();
      return 'render';
    }
    case 'board-drill-end': {
      const p = plan();
      if (!p?.drill) return null;
      console.log(`[board] drop drill ended after ${p.drill.log?.length ?? 0} drops`);
      delete p.drill;
      persistBoard();
      return 'render';
    }
    case 'board-scout': {
      const pos = b.sel && stepTokens()[b.sel];
      if (!pos || curIndex() !== 0) return null;
      if (pos.scout) { scoutToTurn1(b.sel, pos.scout, pos); delete pos.scout; }
      else {
        // start the ghost up to X" toward the middle of the board (the player drags it from there)
        const X = scoutDist(...b.sel.split(':')) || 6, dx = BOARD.w / 2 - pos.x, dy = BOARD.h / 2 - pos.y, d = Math.hypot(dx, dy) || 1, k = Math.min(X, d) / d;
        pos.scout = { x: +(pos.x + dx * k * 0.98).toFixed(2), y: +(pos.y + dy * k * 0.98).toFixed(2) };
        scoutToTurn1(b.sel, pos, pos.scout);
      }
      console.log(`[board] scout move ${b.sel}: ${pos.scout ? 'planned' : 'removed'}`);
      persistBoard();
      return 'render';
    }
    case 'board-plan-copy': {
      // a copy of the current plan to try something else (e.g. aggressive vs defensive)
      const root = planRoot(), cur = plan();
      const used = new Set(root.variants.map(x => x.name));
      const name = VARIANT_NAMES.find(n => !used.has(n)) ?? `Plan ${root.variants.length + 1}`;
      // a copy of the path on screen, as a plan of its own (no branches)
      root.variants.push({ name, steps: JSON.parse(JSON.stringify(curSteps())), cur: curIndex() });
      ensureIds(root.variants);
      root.v = root.variants.length - 1;
      persistBoard();
      return 'render';
    }
    case 'board-plan-split': {
      // this plan becomes the going-first version; a copy of it is the going-second version
      const root = planRoot(), cur = plan();
      const base = cur.name === 'Main' ? '' : cur.name.slice(0, 15);
      cur.when = 'first';
      cur.name = base ? `${base} (first)` : 'Going first';
      root.variants.splice(root.v + 1, 0, { name: base ? `${base} (second)` : 'Going second', when: 'second', steps: JSON.parse(JSON.stringify(curSteps())), cur: curIndex() });
      ensureIds(root.variants);
      persistBoard();
      console.log(`[board] plan split into "${cur.name}" and its going-second version`);
      return 'render';
    }
    case 'board-plan-sync-deploy': {
      // the deployment on screen (this version's Deploy step) goes into the other version too
      const root = planRoot(), cur = plan();
      for (const vv of root.variants) if (vv !== cur && vv.when && vv.when !== cur.when) vv.steps[0].tokens = JSON.parse(JSON.stringify(cur.steps[0].tokens ?? {}));
      persistBoard();
      return 'render';
    }
    case 'board-plan-rename': {
      const cur = plan();
      const name = (globalThis.prompt?.('Name this plan', cur.name) ?? '').trim();
      if (name) { cur.name = name.slice(0, 24); persistBoard(); }
      return 'render';
    }
    case 'board-plan-delete': {
      // the plan picked in the row (a root path) and all its branches
      const root = planRoot(), ri = rootOf(root.variants, root.v);
      const all = subtree(root.variants, ri);
      if (root.variants.length - all.length < 1 || !(globalThis.confirm?.(`Delete the plan "${root.variants[ri].name}"${all.length > 1 ? ` and its ${all.length - 1} branch${all.length > 2 ? 'es' : ''}` : ''}?`) ?? true)) return null;
      removePaths(root, all);
      persistBoard();
      return 'render';
    }
    case 'board-live': {
      // the live table on / off (off: back to the plan that was on screen)
      const root = planRoot(), lv = livePlan();
      if (!root) return null;
      if (lv) root.v = Math.min(lv.back ?? 0, root.variants.length - 1);
      else if (!openLive()) return null;
      b.sel = b.sel2 = null; b.modelsOf = null;
      persistBoard();
      return 'render';
    }
    case 'board-live-confirm': {
      const lv = livePlan(), g = gameNow();
      if (!lv) return null;
      lv.stamp = { round: g.round, turn: g.turn, phase: g.phase };
      // (before the first turn is done there is no table kept yet: this one is where the game began - the coach counts moves from it)
      if (!lv.snaps?.length && (!lv.t0 || g.phase === 'command')) lv.t0 = cloneJson(stepTokens());
      console.log(`[board] live table: positions confirmed for round ${g.round}, ${g.turn}'s turn (${g.phase})`);
      persistBoard();
      refreshBoard();
      return null;
    }
    case 'board-shock': {
      const lv = livePlan(), tk = el.dataset.tk;
      if (!lv || !tk) return null;
      lv.shock ??= {};
      if (lv.shock[tk]) delete lv.shock[tk]; else lv.shock[tk] = true;
      console.log(`[board] live table: ${tk} ${lv.shock[tk] ? 'battle-shocked' : 'no longer battle-shocked'}`);
      persistBoard();
      refreshBoard();
      return null;
    }
    case 'board-out': {
      // a unit that is not on the live table: in reserves (counted), or not in this game (not counted)
      const lv = livePlan(), tk = el.dataset.tk;
      if (!lv || !tk) return null;
      lv.out ??= {};
      if (lv.out[tk]) delete lv.out[tk]; else lv.out[tk] = true;
      console.log(`[board] live table: ${tk} ${lv.out[tk] ? 'is not in this game (not counted)' : 'is in reserves (counted)'}`);
      persistBoard();
      return 'render';
    }
    case 'board-secure': {
      // 14.03: an objective a rule has secured for a player stays theirs with nobody in range (none -> you -> them -> none)
      const lv = livePlan(), id = el.dataset.obj, me = nextMemo.v?.me ?? 'A';
      if (!lv || !id) return null;
      lv.secured ??= {};
      const cur = lv.secured[id];
      if (!cur) lv.secured[id] = me; else if (cur === me) lv.secured[id] = otherSide(me); else delete lv.secured[id];
      console.log(`[board] live table: objective ${id} ${lv.secured[id] ? `secured by ${lv.secured[id]}` : 'not secured'}`);
      persistBoard();
      refreshBoard();
      return null;
    }
    case 'board-hint': {
      // a row of the cards: that unit selected and ringed on the map, its move and its attack drawn
      const same = b.hint && b.hint.kind === el.dataset.kind && b.hint.tk === el.dataset.tk;
      b.hint = same ? null : { kind: el.dataset.kind, tk: el.dataset.tk };
      b.sel = same ? b.sel : el.dataset.tk; b.sel2 = null; b.modelsOf = null;
      console.log(`[board] suggestion on the map: ${b.hint ? `${b.hint.kind} ${b.hint.tk} — ${hintData()?.text ?? 'nothing to draw'}` : 'cleared'}`);
      refreshBoard();
      // the map into view (on a phone the cards are below it)
      const host = document.getElementById('board-host'), r = host?.getBoundingClientRect();
      if (b.hint && r && (r.bottom < 120 || r.top > (window.innerHeight || 0) - 120)) host.scrollIntoView({ block: 'center', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      return null;
    }
    case 'board-advise': {
      // the first time the player is told what is sent and agrees; after that a tap asks
      if (!adviseAgreed()) { b.adviseAsk = true; refreshBoard(); return null; }
      askForPlan();
      return null;
    }
    case 'board-advise-agree': {
      try { localStorage.setItem(ADVISE_OK_KEY, '1'); } catch { /* asked again next time */ }
      b.adviseAsk = false;
      askForPlan();
      return null;
    }
    case 'board-advise-cancel': b.adviseAsk = false; refreshBoard(); return null;
    case 'board-advise-copy': copyPrompt(); return null;
    case 'board-advise-paste': pasteAnswer(); return null;
    case 'board-advise-clip': pasteFromClipboard(); return null;
    case 'board-plan-map': b.planOnMap = b.planOnMap === false; b.planFocus = null; refreshBoard(); return null;
    case 'board-plan-focus': {
      const i = Number(el.dataset.i);
      b.planFocus = i < 0 || b.planFocus === i ? null : i;
      b.planOnMap = true;
      refreshBoard();
      if (b.planFocus != null) intoView(planMapId(), 'start');
      return null;
    }
    case 'board-plan-read': intoView('board-advise-here'); return null;
    case 'board-advise-paste-cancel': b.pasteOpen = false; b.promptCopy = null; b.pasteError = null; refreshBoard(); return null;
    case 'board-advise-clear': { const lv = livePlan(); b.advice = null; if (lv?.advice) { delete lv.advice; persistBoard(); } refreshBoard(); return null; }
    case 'board-hint-clear': b.hint = null; refreshBoard(); return null;
    case 'board-next-toggle': b.nextOpen = b.nextOpen === false; refreshBoard(); return null;
    case 'board-next-all': b.nextAll = !b.nextAll; refreshBoard(); return null;
    case 'board-upd-toggle': b.updOpen = !(b.updOpen ?? !liveFresh(livePlan(), gameNow())); refreshBoard(); return null;
    case 'board-upd-loss': b.updLoss = !b.updLoss; refreshBoard(); return null;
    case 'board-upd-place': b.placing = el.dataset.tk || null; b.sel = b.placing; b.sel2 = null; if (b.placing) console.log(`[board] place by tapping: ${b.placing}`); refreshBoard(); return null;
    case 'board-upd-same': { const lv = livePlan(); if (!lv) return null; (lv.seen ??= {})[el.dataset.tk] = 'same'; if (b.placing === el.dataset.tk) { b.placing = (updateRows()?.todo ?? [])[0]?.tk ?? null; b.sel = b.placing; } persistBoard(); refreshBoard(); return null; }
    case 'board-upd-rest': { const lv = livePlan(); if (!lv) return null; for (const r of updateRows()?.todo ?? []) (lv.seen ??= {})[r.tk] = 'same'; b.placing = null; persistBoard(); refreshBoard(); return null; }
    // ('board-pick' is handled once, at the top of this switch: a second label for it here was unreachable)
    case 'board-advise-share': sharePrompt(); return null;
    case 'board-log-toggle': b.logOpen = !b.logOpen; refreshBoard(); return null;
    case 'board-log-optin': { const st2 = logStore(); st2.optIn = !st2.optIn; logSave(st2); console.log(`[board] prediction record: sending finished games ${st2.optIn ? 'on' : 'off'}`); refreshBoard(); return null; }
    case 'board-log-clear': { const st2 = logStore(); logSave({ optIn: st2.optIn, current: null, done: [] }); console.log('[board] prediction record deleted'); refreshBoard(); return null; }
    case 'board-log-export': {
      const st2 = logStore(), blob = new Blob([JSON.stringify({ format: 'combat-calc-gamelog-file', v: 1, current: st2.current, done: st2.done }, null, 1)], { type: 'application/json' });
      const a2 = document.createElement('a'); a2.href = URL.createObjectURL(blob); a2.download = 'combat-calc-prediction-record.json'; document.body.appendChild(a2); a2.click(); a2.remove();
      setTimeout(() => URL.revokeObjectURL(a2.href), 5000);
      return null;
    }
    case 'board-playout': runPlayOut(); return null;
    // Play › Table "🔀 What if…" (SIM, whatif.mjs); 'board-whatif' is the map's 🔮 Simulate (C1, whatiftab.mjs) below
    case 'board-whatif-table': void openWhatIf(); return null;
    case 'board-playout-log': b.playLog = !b.playLog; refreshBoard(); return null;
    case 'board-playout-plan': if (playOutToPlan()) { b.sel = b.sel2 = null; return 'render'; } return null;
    // ---- the coach's card
    case 'board-coach-toggle': b.coachOpen = b.coachOpen === false; refreshBoard(); return null;
    case 'board-to-plan': {
      if (!livePlan()) return null;
      b.sel = b.sel2 = null; b.modelsOf = null;
      moveToPlan();
      return 'render';
    }
    case 'board-vs-plan': b.vsPlan = !b.vsPlan; console.log(`[board] vs plan: ${b.vsPlan ? 'the plan\'s positions drawn on the live table' : 'off'}`); refreshBoard(); return null;
    case 'board-coach-tab': b.coachTab = el.dataset.value; b.coachOpen = true; try { localStorage.setItem(COACH_TAB_KEY, b.coachTab); } catch { /* best effort */ } console.log(`[board] coach: the ${b.coachTab} tab`); refreshBoard(); return null;
    case 'board-coach-more': b.coachAll = !b.coachAll; coachRedraw(); return null;
    case 'board-coach-all': b.hint = b.hint?.kind === 'coach-all' ? null : { kind: 'coach-all', tk: '' }; console.log(`[board] coach: the whole plan ${b.hint ? 'on the map' : 'off the map'}`); refreshBoard(); if (b.hint) mapIntoView(); return null;
    case 'board-coach-pick': {
      // a row of the plan: that unit ringed on the map, its move and its attacks drawn (the selection stays as it is)
      const kind = el.dataset.kind || 'coach', same = b.hint && b.hint.kind === kind && b.hint.tk === el.dataset.tk;
      b.hint = same ? null : { kind, tk: el.dataset.tk };
      console.log(`[board] coach on the map: ${b.hint ? `${kind} ${b.hint.tk} — ${hintData()?.text ?? 'nothing to draw'}` : 'cleared'}`);
      refreshBoard();
      if (b.hint) mapIntoView();
      return null;
    }
    case 'board-coach-restart': {
      // "my turn starts from here": where my units stand now is where they stood when the turn began (nothing has moved)
      const lv = livePlan(); if (!lv) return null;
      const dn = coachDone(lv), me = st.armies[ctx.me?.()] ? ctx.me() : 'A';
      dn.from = Object.fromEntries(placed().filter(t => t.side === me).map(t => [t.tk, { x: t.x, y: t.y }]));
      dn.stayed = {};
      console.log(`[board] coach: my turn starts from the table as it is (${Object.keys(dn.from).length} units)`);
      persistBoard(); refreshBoard();
      return null;
    }
    case 'board-coach-tick': {
      // a step ticked off (or the tick taken back): the rest of the turn is planned again without it
      const lv = livePlan(); if (!lv) return null;
      const dn = coachDone(lv), tk = el.dataset.tk, step = el.dataset.step;
      const box = step === 'movement' ? dn.stayed : step === 'shooting' ? dn.shot : step === 'charge' ? dn.charged : dn.fought;
      if (box[tk]) delete box[tk]; else box[tk] = 1;
      console.log(`[board] coach: ${tk} ${step} ${box[tk] ? 'ticked off' : 'tick taken back'}`);
      persistBoard(); refreshBoard();
      return null;
    }
    case 'board-coach-apply': case 'board-coach-apply-all': {
      // the suggested move(s) made on the map: the unit stands where the plan sends it (the move part of a charge)
      const plan = coachMemo.plan, tokens = stepTokens();
      if (!plan || !livePlan()) return null;
      const list = plan.moves.filter(m => !m.fixed && (action === 'board-coach-apply-all' || m.unit === el.dataset.tk) && ((m.kind === 'charge' ? m.moveDist ?? 0 : m.dist) > 0.05));
      let n = 0;
      for (const m of list) { const pos = tokens[m.unit]; if (!pos || pos.in) continue; pos.x = Math.max(0, Math.min(BOARD.w, Math.round((m.mx ?? m.x) * 100) / 100)); pos.y = Math.max(0, Math.min(BOARD.h, Math.round((m.my ?? m.y) * 100) / 100)); n++; }
      console.log(`[board] coach: ${n} move${n === 1 ? '' : 's'} made on the map as suggested (${list.map(m => m.unit).join(', ')})`);
      if (!n) return null;
      if (b.hint?.kind === 'coach' && list.some(m => m.unit === b.hint.tk)) b.hint = null;
      persistBoard(); refreshBoard();
      return null;
    }
    case 'board-coach-charge': {
      // the charge roll is made: it came off (the unit is put in combat with its target) or it did not (it stays)
      const lv = livePlan(), plan = coachMemo.plan, tk = el.dataset.tk, m = plan?.moves.find(x => x.unit === tk);
      if (!lv || !m || m.kind !== 'charge') return null;
      const ok = el.dataset.ok === '1', pos = stepTokens()[tk];
      if (ok && pos && !pos.in) { pos.x = Math.max(0, Math.min(BOARD.w, Math.round(m.x * 100) / 100)); pos.y = Math.max(0, Math.min(BOARD.h, Math.round(m.y * 100) / 100)); }
      coachDone(lv).charged[tk] = 1;
      if (b.hint?.kind === 'coach' && b.hint.tk === tk) b.hint = null;
      console.log(`[board] coach: charge of ${tk} on ${m.target} ${ok ? 'came off: in combat' : 'failed'}`);
      persistBoard(); refreshBoard();
      return null;
    }
    case 'board-my-toggle': b.myOpen = b.myOpen === false; refreshBoard(); return null;
    case 'board-my-all': b.myAll = !b.myAll; refreshBoard(); return null;
    case 'board-score-ready': {
      const v = notePlan();
      if (!v) return null;
      const sc = cleanScore(v.score) ?? { ready: true };
      sc.ready = sc.ready === false;
      const clean = cleanScore(sc);
      if (clean) v.score = clean; else delete v.score;
      console.log(`[board] score: Battle Ready ${sc.ready ? 'on' : 'off'}`);
      persistBoard();
      refreshScore();
      return null;
    }
    // 🔮 Simulate (S6): not part of the fall-through below
    case 'board-whatif': {
      if (whatIfReady()) openWhatIfOverlay();
      return null;
    }
    case 'board-score-add':
      // plan the next battle round: a new turn after the last planned one
      if (plan()) plan().cur = curSteps().length - 1;
      // falls through
    case 'board-step-add': {
      const p = plan();
      if (!p) return null;
      const steps = curSteps();
      const nt = JSON.parse(JSON.stringify(steps[curIndex()]?.tokens ?? steps[steps.length - 1]?.tokens ?? {}));
      for (const pos of Object.values(nt)) if (pos?.scout) { pos.x = pos.scout.x; pos.y = pos.scout.y; delete pos.scout; } // Turn 1 starts after the Scout moves
      for (const pos of Object.values(nt)) if (pos?.note) delete pos.note;   // a new turn's notes start empty (the turn before's "next" is shown)
      for (const pos of Object.values(nt)) if (pos) { delete pos.how; delete pos.howAuto; delete pos.roll; delete pos.ch; } // and every unit has not moved yet
      p.steps.push({ name: `Turn ${steps.length}`, tokens: nt });
      p.cur = curSteps().length - 1;
      persistBoard();
      return 'render';
    }
    // ---- branches: split the plan after a turn (plantree.mjs)
    case 'board-branch': {
      const root = planRoot(), vs = root.variants, at = curIndex();
      // the path that owns this turn (a shared turn of a branch belongs to an ancestor)
      let pi = root.v;
      while (vs[pi].parent != null && at <= vs[pi].from) pi = vs.findIndex(v => v.id === vs[pi].parent);
      const nb = branchPlan(vs, pi, at, { kind: 'decision' });
      viewPath(root, vs.indexOf(nb), at);
      console.log(`[board] branch after ${curSteps()[at]?.name}: "${nb.branch.label}" (${vs.length} paths)`);
      persistBoard();
      return 'render';
    }
    case 'board-review-branch': {
      // ⑂ What if… (a game under review): the turn on screen played differently - a branch after the turn before it,
      // from the path that owns that turn (review.mjs reviewBranch: only the turn that changes is copied)
      const root = planRoot(), vs = root?.variants, i = curIndex();
      if (!root || i < 1 || !reviewPath(vs, root.v)) return null;
      const at = i - 1;
      let pi = root.v;
      while (vs[pi].parent != null && at <= vs[pi].from) pi = vs.findIndex(v => v.id === vs[pi].parent);
      const nb = reviewBranch(vs, pi, at);
      viewPath(root, vs.indexOf(nb), at);
      b.tmHide = false;
      const rp = reviewPath(vs, vs.indexOf(nb));
      console.log(`[board] review: "${nb.branch.label}" branches "${choiceLabel(vs, pi)}" after ${resolveSteps(vs, pi)[at]?.name}; its forecast starts in battle round ${rp?.startRound}, ${rp?.startTurn === 0 ? 'the first' : 'the second'} player turn (${rp?.side}'s) (${vs.length} paths)`);
      persistBoard();
      return 'render';
    }
    case 'board-review-luck': {
      // ⚖ Luck vs decisions (1.227.0): on demand - ~15 forecasts of the game as played; off again on a second tap
      const info = reviewInfo();
      if (!info) return null;
      info.meta.luck = !info.meta.luck;
      if (!info.meta.luck) delete info.meta.luck;
      persistBoard();
      const L = info.meta.luck ? luckData(info) : null;
      console.log(`[board] review: luck vs decisions ${L ? `on (${L.specs.specs.length} forecast(s) for ${L.specs.N} player turn(s), ${L.have} already worked out; ${L.decisions.tested} alternative(s) explored)` : 'off'}`);
      if (L && (!L.totals.complete || L.decisions.missing)) ctx.forecastBranches?.();
      refreshBoard();
      return null;
    }
    case 'board-review-luck-run':
      console.log('[board] review: luck vs decisions - working it out again');
      ctx.forecastBranches?.();
      refreshBoard();
      return null;
    case 'board-review-turns':
      b.revTurns = !b.revTurns;
      refreshBoard();
      return null;
    case 'board-branch-add': {
      const root = planRoot(), vs = root.variants, t = treeTarget(el);
      if (!t) return null;
      // (a review: another alternative at that turn, only the turn that changes copied)
      if (vs[rootOf(vs, t.pi)]?.review) { const nb = reviewBranch(vs, t.pi, t.at); viewPath(root, vs.indexOf(nb), t.at); persistBoard(); return 'render'; }
      const nb = branchPlan(vs, t.pi, t.at);
      viewPath(root, vs.indexOf(nb), t.at);
      persistBoard();
      return 'render';
    }
    case 'board-tree-go': {
      // the branch map: that path on the board, at that turn (the row label: the turn on screen, or the path's first own turn)
      const root = planRoot();
      const i = root.variants.findIndex(v => v.id === el.dataset.vid);
      if (i < 0) return null;
      const n = resolveSteps(root.variants, i).length;
      const at = Number(el.dataset.i);
      const own = root.variants[i].parent != null ? root.variants[i].from + 1 : 0;
      const keep = i === root.v ? curIndex() : Math.max(curIndex(), own);
      root.v = i;
      root.variants[i].cur = Math.min(n - 1, at >= 0 ? at : keep);
      b.sel = b.sel2 = null;
      if (b.cmp === root.variants[i].id) b.cmp = null;
      persistBoard();
      return 'render';
    }
    case 'board-tree-fold':
      b.tmHide = !b.tmHide;
      persistBoard();
      refreshBoard();
      return null;
    case 'board-tree-forecast':
      ctx.forecastBranches?.();
      refreshBoard();
      return null;
    case 'board-branch-view': {
      const root = planRoot(), t = treeTarget(el);
      const i = root.variants.findIndex(v => v.id === el.dataset.vid);
      if (i < 0 || !t) return null;
      viewPath(root, i, t.at);
      persistBoard();
      return 'render';
    }
    case 'board-branch-chosen': {
      // at the table: this option was decided, or this outcome happened (tap again to undo)
      const root = planRoot(), t = treeTarget(el);
      if (!t) return null;
      const meta = root.variants[t.pi].splits[t.at];
      meta.chosen = meta.chosen === el.dataset.vid ? null : el.dataset.vid;
      const i = root.variants.findIndex(v => v.id === el.dataset.vid);
      if (meta.chosen && i >= 0) viewPath(root, i, t.at);
      console.log(`[board] branch ${meta.chosen ? `"${el.dataset.vid}" happened` : 'reopened'} after step ${t.at}`);
      persistBoard();
      return 'render';
    }
    case 'board-branch-delete': {
      const root = planRoot(), vs = root.variants;
      const i = vs.findIndex(v => v.id === el.dataset.vid);
      if (i < 0 || vs[i].parent == null) return null;
      const all = subtree(vs, i);
      if (!(globalThis.confirm?.(`Delete the branch "${vs[i].branch?.label ?? vs[i].name}"${all.length > 1 ? ` and the ${all.length - 1} below it` : ''}?`) ?? true)) return null;
      const pi = vs.findIndex(v => v.id === vs[i].parent), at = vs[i].from;
      removePaths(root, all);
      const p2 = root.variants.findIndex(v => v.id === (vs[pi]?.id));
      if (p2 >= 0 && optionsAt(root.variants, p2, at).length < 2) delete root.variants[p2].splits[at];
      persistBoard();
      return 'render';
    }
    case 'board-split-kind': case 'board-split-auto': case 'board-split-how': {
      const root = planRoot(), t = treeTarget(el);
      if (!t) return null;
      const meta = root.variants[t.pi].splits[t.at];
      if (action === 'board-split-kind') meta.kind = el.dataset.value;
      if (action === 'board-split-auto') meta.auto = el.dataset.value === 'wipe' ? { atk: null, def: null, how: 'fight', ...(meta.auto ?? {}) } : null;
      if (action === 'board-split-how') (meta.auto ??= {}).how = el.dataset.value;
      persistBoard();
      return 'render';
    }
    case 'board-add-attacker':
      b.adding = !b.adding;
      refreshBoard();
      return null;
    case 'board-extra-remove':
      b.selMore = (b.selMore ?? []).filter(tk => tk !== el.dataset.tk);
      console.log(`[board] ${el.dataset.tk} taken out of the attack (${b.selMore.length} added)`);
      refreshBoard();
      return null;
    case 'board-charger':
      b.charger = el.dataset.value;
      refreshBoard();
      return null;
    case 'board-rules':
      b.rulesOpen = !b.rulesOpen;
      refreshBoard();
      return null;
    case 'board-rules-phase': {
      const ph = el.dataset.phase;
      b.rulesShut ??= {};
      b.rulesShut[ph] = el.getAttribute('aria-expanded') === 'true';
      refreshBoard();
      return null;
    }
    case 'board-rule-combo': {
      const toks = placed();
      const s1 = toks.find(t => t.tk === b.sel), s2 = toks.find(t => t.tk === b.sel2);
      if (!s1 || !s2 || s1.side === s2.side) return null;
      const spec = matchSpec(s1, s2, s1.u.ranges.length ? pairSight(s1, s2) : null);
      let pairs = [];
      try { pairs = JSON.parse(el.dataset.pairs ?? '[]'); } catch { /* not ours */ }
      for (const [atk, id] of pairs) if (atk && id) ctx.boardRuleToggle?.(spec, el.dataset.phase, atk, id);
      refreshBoard();
      return null;
    }
    case 'board-rule':
    case 'board-sit':
    case 'board-drule': {
      const toks = placed();
      const s1 = toks.find(t => t.tk === b.sel), s2 = toks.find(t => t.tk === b.sel2);
      if (!s1 || !s2 || s1.side === s2.side) return null;
      const spec = matchSpec(s1, s2, s1.u.ranges.length ? pairSight(s1, s2) : null);
      const d = el.dataset;
      const ok = action === 'board-rule' ? ctx.boardRuleToggle?.(spec, d.phase, d.atk, d.id)
        : action === 'board-sit' ? ctx.boardSitToggle?.(spec, d.phase, d.atk, d.key) : ctx.boardDefRuleToggle?.(spec, d.phase, d.id);
      if (!ok) return null;
      refreshBoard();
      return null;
    }
    case 'board-weapons':
      b.weaponsOpen = !b.weaponsOpen;
      refreshBoard();
      return null;
    case 'board-wcount':
    case 'board-wauto': {
      const toks = placed();
      const s1 = toks.find(t => t.tk === b.sel), s2 = toks.find(t => t.tk === b.sel2);
      if (!s1 || !s2 || s1.side === s2.side) return null;
      const spec = matchSpec(s1, s2, s1.u.ranges.length ? pairSight(s1, s2) : null);
      if (action === 'board-wauto') ctx.boardCountsAuto?.(spec, el.dataset.phase, el.dataset.atk);
      else if (!ctx.boardCount?.(spec, el.dataset.phase, el.dataset.row, Number(el.dataset.delta), el.dataset.atk)) return null;
      refreshBoard();
      return null;
    }
    case 'board-attack': {
      const toks = placed();
      const s1 = toks.find(t => t.tk === b.sel), s2 = toks.find(t => t.tk === b.sel2);
      if (!s1 || !s2 || s1.side === s2.side) return null;
      const chain = el.dataset.phase === 'chain';
      const phase = chain ? 'shooting' : el.dataset.phase;
      const { ranged, melee, gapShown, noSight, ...spec } = matchSpec(s1, s2, s1.u.ranges.length ? pairSight(s1, s2) : null);
      ctx.openAttack({ chain, phase, ...spec });
      return 'render';
    }
    case 'board-share':
      shareImage();
      return null;
    case 'board-nudge': {
      const pos = b.sel && stepTokens()[b.sel];
      if (!pos) return null;
      pos.x = Math.max(0, Math.min(BOARD.w, pos.x + Number(el.dataset.dx)));
      pos.y = Math.max(0, Math.min(BOARD.h, pos.y + Number(el.dataset.dy)));
      persistBoard();
      refreshBoard();
      return null;
    }
    case 'board-danger':
      b.danger = el.dataset.value === 'off' ? null : el.dataset.value;
      refreshBoard();
      return null;
    case 'board-how': {
      const pos = stepTokens()[b.sel];
      if (!pos || curIndex() < 1) return null;
      const v = el.dataset.value;
      if (v === 'adv' || v === 'fb') { if (pos.how !== v) delete pos.roll; pos.how = v; } else { delete pos.how; delete pos.roll; }
      delete pos.howAuto;   // the player's choice: dragging no longer changes it
      console.log(`[board] move type: ${b.sel} -> ${pos.how ?? 'normal'} (set by the player)`);
      persistBoard();
      refreshBoard();
      return null;
    }
    case 'board-charge': {
      const pos = stepTokens()[b.sel];
      if (!pos || pos.in || curIndex() < 1) return null;
      if (el.dataset.value === 'on' && !pos.ch) {
        // the end of its move is where it stands now; from here on a drag is the charge
        pos.ch = Object.fromEntries(POS_SHAPE.filter(k => pos[k] !== undefined).map(k => [k, JSON.parse(JSON.stringify(pos[k]))]));
        console.log(`[board] charge: ${b.sel} - move ends at ${pos.x.toFixed(1)}, ${pos.y.toFixed(1)}; drag it for the charge`);
      } else if (el.dataset.value === 'off' && pos.ch) {
        // back to where the move ended
        for (const k of POS_SHAPE) { if (pos.ch[k] !== undefined) pos[k] = pos.ch[k]; else delete pos[k]; }
        delete pos.ch;
        console.log(`[board] charge removed: ${b.sel} back to the end of its move (${pos.x.toFixed(1)}, ${pos.y.toFixed(1)})`);
      } else return null;
      persistBoard();
      refreshBoard();
      return null;
    }
    case 'board-how-roll': {
      const pos = stepTokens()[b.sel];
      if (!pos || pos.how !== 'adv') return null;
      const r = Number(el.dataset.value);
      if (r >= 1 && r <= 6) pos.roll = r; else delete pos.roll;
      console.log(`[board] advance roll: ${b.sel} -> ${pos.roll ?? '?'}`);
      persistBoard();
      refreshBoard();
      return null;
    }
    case 'board-arrive':
      b.arrive = el.dataset.value === 'off' ? null : el.dataset.value;
      refreshBoard();
      return null;
    case 'board-screen':
      b.screen = el.dataset.value === 'off' ? null : el.dataset.value;
      refreshBoard();
      return null;
    case 'board-danger-kind': {
      b.dangerKinds ??= { shoot: true, charge: true };
      b.dangerKinds[el.dataset.k] = !b.dangerKinds[el.dataset.k];
      refreshBoard();
      return null;
    }
    case 'board-photo-map':
      b.settings.photoMap = el.dataset.value;
      persistBoard();
      refreshBoard();
      return null;
    case 'board-photo-adjust': {
      const key = photoKey();
      photoTask(() => adjustPhoto(key, BOARD, { diagram: cornerDiagram }), 'adjust');
      return null;
    }
    case 'board-photo-turn': {
      const key = photoKey();
      photoTask(() => turnPhoto(key, BOARD), 'turn');
      return null;
    }
    case 'board-photo-remove': {
      const key = photoKey();
      photoTask(() => removePhoto(key), 'remove');
      return null;
    }
    default:
      return null;
  }
}

export function boardChange(el) {
  const b = boardState();
  if (el.dataset.input === 'board-unote') {
    applyNote(el);    // a standing note is not part of the plan: no undo step, kept at once
    try { localStorage.setItem(LS_KEY, boardJson(b)); } catch { /* best effort */ }
    refreshNotes();
    return false;
  }
  if (el.dataset.input === 'board-note' || el.dataset.input === 'board-plan-note') {
    if (livePlan()) return false;
    applyNote(el);    // (usually already in: each key is kept as it is typed)
    persistBoard();   // one undo step per field edited: the plan as it was when the field was entered
    refreshNotes();   // (the panel is not drawn again: the next field keeps the focus)
    return false;
  }
  if (el.dataset.input === 'board-score') {
    const v = notePlan(), r = Number(el.dataset.r), k = el.dataset.k;
    const WHAT = { c: 'primary added at the start of the turn', e: 'primary added at the end of the turn', s: 'secondary at the end of the turn', o: "secondary at the end of the opponent's turn", endP: 'primary added at the end of the battle', endS: 'secondary at the end of the battle' };
    if (!v || !WHAT[k] || (k.startsWith('end') ? r !== 0 : !(r >= 1 && r <= MISSION_RULES.rounds))) return false;
    const sc = cleanScore(v.score) ?? cleanScore({ ready: true }) ?? { ready: true };
    // a primary box shows the worked-out VP + what I add: keep the difference (empty: as worked out)
    const typed = el.value === '' ? null : Number(el.value), auto = el.dataset.auto == null ? null : Number(el.dataset.auto);
    const val = typed == null || !Number.isFinite(typed) ? 0 : auto == null ? typed : typed - auto;
    if (k.startsWith('end')) sc[k] = val; else (sc[k] ??= [])[r] = val;
    const clean = cleanScore(sc);
    if (clean) v.score = clean; else delete v.score;
    console.log(`[board] score: ${k.startsWith('end') ? 'end of battle' : `round ${r}`} ${WHAT[k]} ${k.startsWith('end') ? clean?.[k] ?? 0 : clean?.[k]?.[r] ?? 0} VP; total ${practiceScore()?.total ?? '-'}`);
    persistBoard();
    refreshScore();
    return false;
  }
  if (el.dataset.input === 'board-hull') {
    const v = Number(el.value), label = el.dataset.label;
    if (!label || !(v >= 1 && v <= 30)) return null;
    const hulls = hullSizes(), s = b.sel && placed().find(t => t.tk === b.sel);
    const cur = s?.u.members.find(m => m.label === label)?.fp;
    const h = hulls[label] ?? { l: +(cur?.hw * 2 || 5).toFixed(1), w: +(cur?.hh * 2 || 3).toFixed(1) };
    h[el.dataset.dim === 'w' ? 'w' : 'l'] = +v.toFixed(1);
    hulls[label] = h;
    try { localStorage.setItem(HULL_KEY, JSON.stringify(hulls)); } catch { /* best effort */ }
    hullMemo = hulls;
    unitCache.clear();
    console.log(`[board] hull of ${label}: ${h.l}" x ${h.w}"`);
    return 'render';
  }
  if (el.dataset.input === 'board-embark') {
    const tk = el.value, ttk = b.sel;
    if (!tk || !ttk) return null;
    const toks = stepTokens(), old = toks[tk] ?? {};
    toks[tk] = { in: ttk, ...(old.per != null ? { per: old.per } : {}), ...(old.rot != null ? { rot: old.rot } : {}), ...(Number.isFinite(old.gap) ? { gap: old.gap } : {}) };
    console.log(`[board] ${tk} embarks in ${ttk}`);
    persistBoard();
    return 'render'; // the units still to place (above the map) change too
  }
  if (el.dataset.input === 'board-cmp') { b.cmp = el.value || null; persistBoard(); refreshBoard(); return null; }
  if (el.dataset.input === 'board-lay-from') { b.layFrom = el.value || null; return null; }
  if (el.dataset.input === 'board-lay-ghost') { b.layGhost = el.value || null; console.log(`[board] layouts: ghost of ${b.layGhost ?? 'nothing'}`); return true; }
  if (el.dataset.input === 'board-lib-set') {
    const army = ctx.state.armies[mySide()];
    if (!army) return false;
    setActive(army.faction, el.value);
    b.setNote = null; b.libNote = null;
    console.log(`[board] plan sets: "${setName(army.faction, el.value)}" active for ${army.faction}`);
    persistBoard();
    return true;
  }
  if (el.dataset.input === 'board-lib-set-file') {
    const file = el.files?.[0], army = ctx.state.armies[mySide()];
    el.value = '';
    if (file && army) importSetFile(file, army.faction);
    return false;
  }
  if (el.dataset.input === 'board-photo') {
    const file = el.files?.[0];
    const key = photoKey();
    el.value = '';
    // (on the live table the corners start where they were on the last photo: the phone seldom moves between turns)
    const init = livePlan() ? lastCorners : null;
    if (file && key) photoTask(async () => { const ok = await startPhoto(file, key, BOARD, { diagram: cornerDiagram, init }); const info = ok ? photoInfo(key) : null; if (info) lastCorners = { taps: info.taps, sw: info.sw, sh: info.sh, turn: info.turn }; return ok; }, 'import');
    return false;
  }
  if (el.dataset.input === 'board-branch-label' || el.dataset.input === 'board-branch-p') {
    const root = planRoot(), t = treeTarget(el);
    if (!t) return false;
    const vs = root.variants, meta = vs[t.pi].splits[t.at];
    const isMain = el.dataset.vid === vs[t.pi].id, kid = vs.find(v => v.id === el.dataset.vid);
    if (el.dataset.input === 'board-branch-label') {
      const val = el.value.trim().slice(0, 40) || (isMain ? 'As planned' : 'Option');
      if (isMain) meta.label = val; else if (kid) { kid.branch.label = val; kid.name = val; }
    } else {
      const raw = el.value.trim();
      const p = raw === '' ? null : Math.max(0, Math.min(100, Number(raw))) / 100;
      if (isMain) meta.p = p; else if (kid) kid.branch.p = p;
    }
    persistBoard();
    return true;
  }
  if (el.dataset.input === 'board-split-atk' || el.dataset.input === 'board-split-def') {
    const root = planRoot(), t = treeTarget(el);
    if (!t) return false;
    const vs = root.variants, meta = vs[t.pi].splits[t.at];
    meta.auto ??= { how: 'fight' };
    meta.auto[el.dataset.input === 'board-split-atk' ? 'atk' : 'def'] = el.value || null;
    if (el.dataset.input === 'board-split-def' && el.value) {
      // the first branch is "it happens": that unit is taken off the board from the next turn of that branch on
      const opts = optionsAt(vs, t.pi, t.at), kid = vs[opts[1]?.vi];
      const name = ctx.state.armies[el.value[0]]?.units.find(u => `${el.value[0]}:${u.key}` === el.value)?.name ?? 'The unit';
      if (kid) {
        kid.steps.forEach((st, k) => { if (st && k > t.at) delete st.tokens?.[el.value]; });
        if (/^(It happens|Option \d+)$/.test(kid.branch.label)) { kid.branch.label = `${name} destroyed`; kid.name = kid.branch.label; }
      }
      if (/^(It does not happen|Option 1|As planned)$/.test(meta.label ?? '')) meta.label = `${name} survives`;
    }
    persistBoard();
    return true;
  }
  if (el.dataset.input === 'board-disp') {
    if (setupLocked()) { console.log('[board] disposition change ignored: set-up locked during a game'); return 'render'; }
    b.settings[`disp${el.dataset.side}`] = el.value;
    b.sel = b.sel2 = null;
    persistBoard();
    return true;
  }
  return false;
}

let coachPhaseShown = null;
export function afterRender() {
  wireBoard();
  syncBoardUi();
  const sb = boardState();
  if (sb.scrollBoard) { sb.scrollBoard = false; document.getElementById('board-host')?.scrollIntoView({ block: 'start' }); }
  revealSelected();
  // the coach's card: when the phase moves on, its column goes back to the top (the phase that is on comes first there)
  const card = document.getElementById('board-coach'), ph = card ? `${card.dataset.phase ?? ''}|${card.dataset.live ?? ''}` : null;
  if (ph !== coachPhaseShown) { const col = card?.closest('.tri-army'); if (col && coachPhaseShown != null && ph != null) col.scrollTop = 0; coachPhaseShown = ph; }
}
/** Three columns: keep the selected unit (and the matchup card) in view inside its army's column. */
let revealedFor = null;
function revealSelected() {
  // (only when the selection changes: otherwise the column keeps its place - the coach's card is in it, and a tap on one of
  //  its rows must not scroll it away)
  const b = boardState(), key = `${b.sel ?? ''}|${b.sel2 ?? ''}|${curIndex()}`;
  if (key === revealedFor && livePlan()) return;
  revealedFor = key;
  for (const q of ['#board-tri .tri-selbox', '#board-tri #board-pair']) {
    const el = document.querySelector(q), col = el?.closest('.tri-army');
    if (!el || !col || col.scrollHeight <= col.clientHeight + 1) continue;
    const r = el.getBoundingClientRect(), c = col.getBoundingClientRect();
    if (r.top < c.top || r.top > c.bottom - 60) col.scrollTop += r.top - c.top - 8;
  }
}

// ---------------------------------------------------------------------------
// Export the current step as a PNG (Web Share on phones, download elsewhere)

async function shareImage() {
  const l = currentLayout();
  const p = plan();
  const svgText = boardSvg({ forExport: true });
  const img = new Image();
  const url = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' }));
  try {
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    const canvas = document.createElement('canvas');
    const HEAD = 88;
    canvas.width = 880; canvas.height = 1200 + HEAD;
    const g = canvas.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(img, 0, HEAD, 880, 1200);
    // header: missions, layout, deployment and step, so a shared picture explains itself
    const ms = missionsFor(dispOf('A'), dispOf('B'));
    const dep = l ? DEPLOYMENTS[l.deployment]?.name : '';
    g.fillStyle = '#1b1b1a';
    g.font = '600 24px system-ui, sans-serif';
    g.fillText(`${curSteps()[curIndex()]?.name ?? 'Plan'} · ${dispositionName(dispOf('A'))} vs ${dispositionName(dispOf('B'))} · Layout ${l ? layoutLetter(l.variant) : ''} · ${dep ?? ''}`, 16, 28);
    g.font = '18px system-ui, sans-serif';
    g.fillStyle = C.A; g.fillText(`■ A ${ctx.state.armies.A?.faction ?? ''}: ${ms.A ?? ''}`, 16, 54);
    g.fillStyle = C.B; g.fillText(`■ B ${ctx.state.armies.B?.faction ?? ''}: ${ms.B ?? ''}`, 450, 54);
    g.font = '16px system-ui, sans-serif';
    g.fillStyle = C.dense; g.fillText('■ Dense terrain', 16, 78);
    g.fillStyle = C.light; g.fillText('■ Light terrain', 160, 78);
    const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
    const name = `${l?.id ?? 'board'}-${(curSteps()[curIndex()]?.name ?? 'plan').replace(/\s+/g, '-').toLowerCase()}.png`;
    const file = new File([blob], name, { type: 'image/png' });
    ctx.state.lastBoardImage = { name, size: blob.size };
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Battle plan' });
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    console.log(`[calc] board image ${name}: ${blob.size} bytes`);
  } catch (err) {
    console.warn('[calc] board image failed', err);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// for the Mission tab: every plan for this layout + lists, each step's units
// at their planned positions (only units placed on the board in that step)
/**
 * One step of a path as the forecast reads it (boardPlans): the units on the battlefield with their measured facts,
 * and the embarked ones. si: the step (its battle round: the models lost by then count); rc: a review path's
 * models-lost context (lossCtx), null for any other plan.
 */
function stepEntry(st, si, rc) {
  const out = { name: st.name, A: [], B: [], embarked: { A: [], B: [] } };
  const inside = embarkedIn(st.tokens);
  for (const [tk, x] of inside) { const [s, k] = tk.split(':'), u = unitInfo(s, k, si, rc), tu = unitInfo(...x.split(':'), si, rc); if (u && !(rc && u.dead)) out.embarked[s].push({ key: tk, name: u.cu.name, in: x, transport: tu?.cu.name ?? x }); }
  for (const [tk, pos] of Object.entries(st.tokens ?? {})) {
    if (pos?.in) continue; // embarked: not on the battlefield
    const [side, key] = tk.split(':');
    const u = unitInfo(side, key, si, rc);
    if (!u || u.dead) continue;   // no models left by this turn's round: destroyed
    out[side].push({ key: tk, name: u.cu.name, x: pos.x, y: pos.y, models: tokenModels(u, pos), move: u.move, ranges: u.ranges, melee: u.melee, oc: u.oc, points: u.cu.points ?? 0,
      keywords: u.cu.keywords ?? [], lone: u.flags?.loneOperative || 0, flags: u.flags ?? {} });
  }
  return out;
}
/** The units of each side destroyed by battle round `round` (a review branch's start: rc caps the rounds), by name. */
function destroyedBy(round, rc) {
  const out = { A: [], B: [] };
  for (const X of ['A', 'B']) for (const cu of ctx.state.armies[X]?.units ?? []) if (unitInfo(X, cu.key, round, rc)?.dead) out[X].push(cu.name);
  return out;
}
/**
 * What the forecast of a review path needs (1.226.0): "As played" itself ({ root: true }: not forecast - it is what
 * happened), or an alternative: who went first, where its forecast starts (the player turn it changes) and each
 * player's state then (review.mjs startState: the real score, the units destroyed before, the cards scored), and the
 * key of the forecast of "As played" from the same moment it is compared with (refKey).
 */
function reviewEntry(rp, last, rc) {
  const m = rp.meta;
  if (rp.root) return { root: true, me: m.me, first: m.first, game: m.game ?? null };
  return {
    root: false, me: m.me, first: rp.first, at: rp.at, side: rp.side, kind: rp.kind, startRound: rp.startRound, startTurn: rp.startTurn, last,
    start: startState(m, rp.startRound, rp.startTurn, destroyedBy(rp.startRound, rc)), ref: refKey(rp, last),
  };
}
export function boardPlans() {
  const root = planRoot();
  if (!root) return [];
  // (fates: the "a unit is destroyed" chance splits on the way to this path, forecast.mjs BP.fates. 1.226.1: the attack
  //  is in the attacker's turn of the battle round of the split's step - the positions its chance is measured from (a
  //  split after Deploy: round 1) - and the fate names the attacker: in the "destroyed" branch it spends its attacks on
  //  the unit; in the other, its attack did not destroy it, and the attacker's other units may still do so. Before
  //  1.226.1: the round after, and "not destroyed in that turn by anything".)
  const nameOf = (tk) => { const [s, k] = String(tk).split(':'); return ctx.state.armies[s]?.units.find(u => u.key === k)?.name ?? null; };
  // (a review of a game played - review.mjs: step r is the table at the END of battle round r, and a branch after step
  //  `at` replays battle round at + 1 from the attacker's turn on, so its chance outcome is in that round)
  const fateRound = (vi, at) => (reviewPath(root.variants, vi) ? at + 1 : Math.max(1, at));
  const fatesOf = (vi) => chanceFates(root.variants, vi).map(f => ({ side: f.def.split(':')[0], name: nameOf(f.def), round: fateRound(vi, f.at), by: f.atk ? f.atk.split(':')[0] : otherSide(f.def.split(':')[0]), atk: f.atk ? nameOf(f.atk) : null, dies: f.dies, how: f.how }))
    .filter(f => f.name);
  return root.variants.map((vv, vi) => {
    // (a review path: the models lost come from the game reviewed, and on a branch only those before its start count)
    const rp = reviewPath(root.variants, vi), rc = lossCtx(rp);
    const steps = resolveSteps(root.variants, vi);
    return {
      index: vi, name: choiceLabel(root.variants, vi), when: vv.when ?? null, id: vv.id, parent: vv.parent ?? null, live: !!vv.live, fates: fatesOf(vi),
      steps: steps.map((st, si) => stepEntry(st, si, rc)), review: rp ? reviewEntry(rp, steps.length - 1, rc) : null,
    };
  });
}
/**
 * The forecasts of "As played" the alternatives of a review are compared with (1.226.0): one per start and length -
 * the steps of the game as played up to the last turn the alternative plans, the models lost before its start only,
 * forecast from the same moment with the same seed (missionview runForecast). -> [{ key, label, plan, review }]
 */
export function boardReviewRefs() {
  const root = planRoot();
  if (!root) return [];
  const out = new Map();
  root.variants.forEach((vv, vi) => {
    const rp = reviewPath(root.variants, vi);
    if (!rp || rp.root) return;
    const last = resolveSteps(root.variants, vi).length - 1, key = refKey(rp, last);
    if (out.has(key)) return;
    const rc = lossCtx(rp);
    const steps = resolveSteps(root.variants, rp.ri).slice(0, last + 1).map((st, si) => stepEntry(st, si, rc));
    const review = reviewEntry(rp, last, rc);
    out.set(key, { key, label: `${REVIEW_NAME}, forecast from Turn ${rp.at + 1}`, review, plan: { index: null, name: REVIEW_NAME, when: null, live: false, fates: [], steps, review } });
  });
  return [...out.values()];
}
/**
 * The forecasts of a luck-vs-decisions review (1.227.0, review.mjs luckSpecs): for each review whose ⚖ was tapped
 * (review.luck), "As played" forecast from the deployment and from the start of each player turn, knowing the
 * positions up to a given battle round, with the real state at that moment - built as the refs above are (the same
 * start for the same moment and length: B_n of my turn of round r is the ref of an alternative made in Turn r).
 * -> [{ key: 'luck:<ri>:<spec key>', spec, ri, label, plan, review }]
 */
export function boardLuckRefs() {
  const root = planRoot();
  if (!root) return [];
  const out = [];
  root.variants.forEach((vv, ri) => {
    if (vv.parent != null || !vv.review?.luck) return;
    const meta = vv.review, all = resolveSteps(root.variants, ri);
    for (const sp of luckSpecs(meta).specs) {
      const rp = luckPath(meta, ri, sp), rc = lossCtx(rp);
      const steps = all.slice(0, sp.last + 1).map((st, si) => stepEntry(st, si, rc));
      const review = reviewEntry(rp, sp.last, rc);
      out.push({ key: luckKey(ri, sp.key), spec: sp.key, ri, label: `${REVIEW_NAME}, forecast from player turn ${sp.start + 1} with the positions to ${sp.last ? `Turn ${sp.last}` : 'the deployment'}`, review,
        plan: { index: null, name: REVIEW_NAME, when: null, live: false, fates: [], steps, review } });
    }
  });
  return out;
}
const luckKey = (ri, k) => `luck:${ri}:${k}`;
/**
 * "📼 Review this game" (1.226.0): the game on the tracker (a saved game, loaded) as a plan of its own, "As played",
 * made from its live table and its record (review.mjs buildReview) - or the one made before, brought up to date when
 * the game has gone on since. Put on the board at Turn 1. mission: the tracker's state (me, first, battleReady, game);
 * at: when the game was saved (to find its prediction record). -> { ok: true, vi, made, notes } | { ok: false, why }
 */
export function boardReview({ id = null, name = '', at = null, mission = null } = {}) {
  const root = planRoot();
  if (!root) return { ok: false, why: 'this game has no board layout, so there is no table to go back over.' };
  const m = mission ?? {}, g = m.game ?? {}, vs = root.variants, armies = ctx.state.armies;
  const units = {}, groups = {};
  for (const X of ['A', 'B']) {
    units[X] = (armies[X]?.units ?? []).map(cu => ({ key: cu.key, name: cu.name }));
    // each unit's model groups at full strength (an empty record of models lost: none lost)
    groups[X] = Object.fromEntries((armies[X]?.units ?? []).map(cu => [cu.key, Object.fromEntries((ctx.groupsLeft?.(X, cu, 0, { A: {}, B: {} }) ?? []).map(gr => [gr.key, gr.count]))]));
  }
  const ready = m.battleReady ?? {};
  const store = logStore();
  const log = matchLog([...(store.done ?? []), ...(store.current ? [store.current] : [])], {
    factions: { A: armies.A?.faction, B: armies.B?.faction }, me: m.me ?? 'A', layout: currentLayout()?.id ?? null,
    final: g.over ? totalsOf({ A: g.A, B: g.B }, ready) : null, at: Date.parse(at ?? '') || Date.now(),
  });
  const pi = playedIndex(vs);
  const r = buildReview({ id, name, me: m.me ?? 'A', first: m.first ?? null, game: g, ready, played: pi >= 0 ? vs[pi] : null, units, lossDead: deathRounds(g.lossLog, groups), log });
  if (!r.ok) { console.log(`[board] review: not made (${r.why})`); return r; }
  let vi = id ? vs.findIndex(v => v.parent == null && v.review?.game === id) : -1;
  const made = vi < 0;
  if (made) {
    const used = new Set(vs.map(v => v.name));
    let nm = REVIEW_NAME;
    for (let n = 2; used.has(nm); n++) nm = `${REVIEW_NAME} ${n}`;
    vs.push({ name: nm, steps: r.steps, cur: Math.min(1, r.steps.length - 1), review: r.review, first: r.review.first });
    ensureIds(vs);
    vi = vs.length - 1;
  } else {
    // (made before: the game may have gone on since - the steps and the record follow it; the branches stay)
    const v = vs[vi], kids = vs.filter(k => k.parent === v.id);
    const steps = r.steps;
    for (const k of kids) while (steps.length <= k.from + 1) steps.push({ name: `Turn ${steps.length}`, tokens: cloneJson(steps[steps.length - 1].tokens) });
    v.steps = steps; v.review = { ...r.review, ...(v.review?.luck ? { luck: true } : {}) }; v.first = r.review.first;
    v.cur = Math.min(v.cur ?? 1, steps.length - 1);
  }
  root.v = vi;
  if (made) vs[vi].cur = Math.min(1, vs[vi].steps.length - 1);
  const b = boardState();
  b.sel = b.sel2 = null; b.cmp = null; b.tmHide = false;
  console.log(`[board] review: "${vs[vi].name}" ${made ? 'made' : 'brought up to date'} from "${name}" (${r.steps.length - 1} battle round(s), ${r.review.turns.length} player turn(s), ${Object.keys(r.review.dead).length} unit(s) destroyed without a models-lost record, prediction record ${log ? 'found' : 'not found'}${r.notes.length ? `; notes: ${r.notes.join(' | ')}` : ''})`);
  persistBoard();
  return { ok: true, vi, made, notes: r.notes, name: vs[vi].name };
}

/** The plan trees for the Mission tab: [{ ri (root index), name, tree }] for every plan that has branches. */
export function boardTrees() {
  const root = planRoot();
  if (!root) return [];
  const vs = root.variants;
  // (a review's branches are compared on the Board's review card, against "As played" forecast from the same moment)
  return vs.map((v, i) => i).filter(i => vs[i].parent == null && !vs[i].review && vs.some((v, k) => v.parent != null && rootOf(vs, k) === i))
    .map(ri => ({ ri, name: vs[ri].name, tree: treeOf(vs, ri, autoP), stepName: (pi, at) => resolveSteps(vs, pi)[at]?.name ?? `step ${at}` }));
}

/** The board of a saved game: the settings, and the plans made with these two lists (signature `sig`). */
export function boardSnapshot(sig) {
  const b = boardState();
  const plans = Object.fromEntries(Object.entries(b.plans).filter(([k]) => k.endsWith(`|${sig}`)));
  const { photoMap, ...settings } = b.settings;
  return JSON.parse(JSON.stringify({ settings, plans }));
}
/** For a share link: the settings and the plan for the layout on screen (no table photo). */
export function boardShareSnap() {
  const b = boardState(), k = planKey(), root = planRoot();
  const { photoMap, ...settings } = b.settings;
  return JSON.parse(JSON.stringify({ settings, plans: k && root ? { [k]: { ...root, meta: undefined } } : {} }));
}
export function persistBoardNow() { persistBoard(); }
/** Put a saved game's board back: its layout and dispositions, and its plans (other plans stay). */
export function boardRestore(snap) {
  const b = boardState();
  b.hist = null;      // a saved game put back is not an undoable change
  b.settings = { ...(b.settings.photoMap ? { photoMap: b.settings.photoMap } : {}), ...(snap?.settings ?? {}) };
  Object.assign(b.plans, JSON.parse(JSON.stringify(snap?.plans ?? {})));
  b.sel = b.sel2 = null; b.view = null; b.danger = null; b.arrive = null; b.screen = null;
  persistBoard();
}

// for the Mission tab: the mission, layout and which deployment zone is A's
/** Event / round set-up: the layout letter of the round, dispositions back to what the lists say. */
export function boardSetup({ variant = null, listDispositions = false } = {}) {
  const b = boardState();
  if (variant != null) b.settings.variant = variant;
  if (listDispositions) { delete b.settings.dispA; delete b.settings.dispB; }
  b.sel = b.sel2 = null;
  persistBoard();
}
/** A different list was loaded into `side`: its disposition comes from the new list again. */
export function boardListChanged(side) {
  const b = boardState();
  if (b.settings[`disp${side}`] == null) return;
  console.log(`[board] ${side}: new list, the disposition picked on the Board (${b.settings[`disp${side}`]}) is dropped`);
  delete b.settings[`disp${side}`];
  persistBoard();
}
/** For the Mission tab's set-up checklist. */
export function boardSetupInfo() {
  const st = ctx.state, b = boardState();
  const deploy = curSteps()[0]?.tokens ?? {};
  const keys = new Set(Object.keys(deploy));
  const count = (X) => (st.armies[X]?.units ?? []).filter(u => keys.has(`${X}:${u.key}`)).length;
  return {
    listDisp: { A: listDisp('A'), B: listDisp('B') },
    overridden: { A: dispOverridden('A'), B: dispOverridden('B') },
    swapped: !!b.settings.swapZones, locked: setupLocked(),
    placed: { A: count('A'), B: count('B') },
    total: { A: st.armies.A?.units.length ?? 0, B: st.armies.B?.units.length ?? 0 },
  };
}
/** Layout ids on which a plan holds units of my list (signature `sig` on side X). */
export function plannedLayouts(X, sig) {
  const out = new Set();
  for (const r of Object.values(boardState().plans)) {
    if (r?.variants && r.meta?.[X === 'A' ? 'a' : 'b'] === sig && sideTokens(r, X) > 0) out.add(r.meta.layout);
  }
  return out;
}

export function boardContext() {
  const l = currentLayout();
  return {
    layout: l, deployment: l ? DEPLOYMENTS[l.deployment] : null,
    dispA: dispOf('A'), dispB: dispOf('B'), missions: missionsFor(dispOf('A'), dispOf('B')),
    zoneA: zoneOf('A'), zoneB: zoneOf('B'), colors: { A: C.A, B: C.B },
  };
}

// for tests
export function _boardDebug() {
  return {
    // practice: the game plan's score (scoreCardHtml) and where the objectives are
    planner: plannerHooks,
    // one board P0 (the planner -> BoardUI move): the board's gesture state, the same on either board path
    gestures: (() => { const b = boardState(); const mi = b.meas ? measInfo(b.meas) : null; return { sel: b.sel ?? null, sel2: b.sel2 ?? null, mode: b.mode, modelsOf: b.modelsOf ?? null, ruler: b.ruler ?? null, meas: mi ? { edge: mi.edge, centre: mi.centre } : null, measAt: b.meas ? { a: b.meas.a ?? null, b: b.meas.b ?? null } : null, sight: b.sight ?? null, view: b.view ?? null, rot: boardRot() }; })(),
    score: practiceScore(), objectives: (currentLayout()?.objectives ?? []).map(o => ({ id: o.id, x: o.x, y: o.y })),
    // test hook: show a given 💡 line (e.g. a combination the test armies never produce) on the current matchup
    showHints: (best) => { if (!oddsMemo.spec) return false; oddsMemo.hints = { state: 'done', best }; for (const el of document.querySelectorAll('[data-hint-host]')) el.innerHTML = hintBody(); return true; }, moveNoise: (seeds) => moveNoise(seeds), live: (() => { const root = planRoot(), i = liveIndex(root), lv = i >= 0 ? root.variants[i] : null; return lv ? { on: !!livePlan(), steps: lv.steps.map(x => x.name), cur: lv.cur, stamp: lv.stamp, shock: lv.shock, secured: lv.secured ?? {}, out: lv.out ?? {}, snaps: (lv.snaps ?? []).map(x => ({ round: x.round, turn: x.turn, units: Object.keys(x.tokens).length })), from: lv.liveFrom } : null; })(),
    next: (() => { const d = nextTurnData(); return d ? { opp: d.opp, fresh: d.fresh, hand: d.hand, reserves: d.reserves, res: d.res, my: d.my, play: playMemo.key === nextMemo.key ? playMemo : { state: 'idle' }, log: logStore(), strats: stratMemo.key === nextMemo.key ? stratMemo : { state: 'idle' }, advise: { info: adviseInfo, state: currentAdvice()?.state ?? null, text: currentAdvice()?.text ?? null, pasted: !!currentAdvice()?.pasted, plan: planData(), pasteError: boardState().pasteError ?? null, kept: livePlan()?.advice ?? null, prompt: () => { const r = adviseRequest(); return r ? promptText(r) : null; }, agreed: adviseAgreed(), size: (() => { const r = adviseRequest(); return r ? payloadSize(r) : null; })(), request: adviseRequest }, hint: boardState().hint ?? null, hintText: hintData()?.text ?? null, moves: moveMemo.key === nextMemo.key ? moveMemo : null } : null; })(),
    // (1.226.0) the game under review: its record, the path on screen, each review path as the forecast reads it
    review: (() => {
      const info = reviewInfo();
      if (!info) return null;
      const { vs, ri, meta, root } = info, rp = reviewPath(vs, root.v);
      return { name: vs[ri].name, vi: root.v, ri, meta, path: rp ? { root: rp.root, at: rp.at ?? null, side: rp.side ?? null, startRound: rp.startRound ?? null, startTurn: rp.startTurn ?? null, cap: rp.cap ?? null } : null,
        paths: vs.map((v, i) => ({ i, name: choiceLabel(vs, i), review: rootOf(vs, i) === ri, steps: resolveSteps(vs, i).map(x => x.name) })),
        plans: () => boardPlans().filter(x => x.review).map(x => ({ index: x.index, name: x.name, review: x.review, fates: x.fates, units: x.steps.map(st => ({ A: st.A.map(u => u.name), B: st.B.map(u => u.name) })) })),
        refs: () => boardReviewRefs().map(r => ({ key: r.key, label: r.label, review: r.review, units: r.plan.steps.map(st => ({ A: st.A.map(u => u.name), B: st.B.map(u => u.name) })) })),
        // (1.227.0) luck vs decisions: the forecasts it needs (keys as in the compare rows) and the summary as shown
        luckRefs: () => boardLuckRefs().map(r => ({ key: r.key, spec: r.spec, review: r.review, steps: r.plan.steps.length })),
        luck: () => { const L = luckData(info); return { specs: { N: L.specs.N, D: luckKey(ri, L.specs.D), B: L.specs.B.map(k => luckKey(ri, k)), A: L.specs.A.map(k => (k ? luckKey(ri, k) : null)) }, rows: L.rows, totals: L.totals, decisions: L.decisions, verdict: L.verdict, suggest: L.suggest, busy: L.busy }; } };
    })(),
    stepTokens: stepTokens(), half: halfOn(), first: firstOf(), cur: curIndex(), layout: currentLayout()?.id, tokens: placed().map(t => ({ tk: t.tk, x: t.x, y: t.y, rot: t.rot, per: t.per })),
    // (1.195.0) each placed unit's model bases on the board, and the pairs of units of one side whose bases overlap
    bases: (() => { const all = placed().map(t => ({ tk: t.tk, ms: (unitShape(t.tk, stepTokens()[t.tk]) ?? []).map(m => ({ x: t.x + m.dx, y: t.y + m.dy, r: m.r })) })); const ov = []; for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) { const a = all[i], c = all[j]; if (a.tk[0] === c.tk[0] && a.ms.some(m => c.ms.some(n => Math.hypot(m.x - n.x, m.y - n.y) < m.r + n.r - 0.05))) ov.push([a.tk, c.tk]); } return { overlaps: ov }; })(), plan: plan(), sel: boardState().sel, hint: boardState().hint ?? null, sel2: boardState().sel2, selMore: boardState().selMoreFor === boardState().sel ? boardState().selMore ?? [] : [], photoKey: photoKey(), photo: photoInfo(photoKey()), photos: _photoDebug(),
    units: placed().map(t => ({ tk: t.tk, x: t.x, y: t.y, models: t.models, keywords: t.u.cu.keywords ?? [], ranges: t.u.ranges, assaultRanges: t.u.assaultRanges ?? [], advance: t.u.advance ?? null, move: t.u.move })), danger: boardState().danger ?? null, trails: trailsOn(), trailList: unitTrails(),
    arrive: (() => { const a = arriveInfo(boardState()); return a ? { for: a.X, round: a.round, off: a.off.map(u => u.name), deepStrike: a.dsOff.map(u => u.name), zones: a.zones, zone: a.zone } : null; })(),
    // the coach: the plan in hand, what it was worked out for, what is ticked off (input: the table as it would be asked now)
    coach: { state: coachMemo.state, fresh: !!coachMemo.key && coachMemo.key === coachInput()?.key, complete: !!ctx.pairsComplete?.(), plan: coachMemo.plan, phase: coachMemo.inp?.phase ?? null, myTurn: coachMemo.inp?.myTurn ?? null, done: coachMemo.inp?.c.done ?? null, input: () => coachInput()?.c ?? null } };
}
export { footprint };
