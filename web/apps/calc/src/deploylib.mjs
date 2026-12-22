// Saved plans library for the Board: my deployment (and, if I want, the turns after it) kept by name for a
// layout, e.g. "A – Aggressive" / "A – Defensive", to load at the start of any game on that layout whoever
// the opponent is. Only my side's units are kept. Pure module (no DOM): tests/calc-deploylib.test.mjs.
//
// An entry: { id, name, note, layout, faction, disp, zone, saved, units: { key: name }, steps: [{ name, tokens }] }
//   - note: the plan's note (a line); each unit's note is on its position (tokens[key].note = { why, next, tags })
//   - disp: my Force Disposition when it was saved (a layout is a pairing: which side of it I was, for the mission)
//   - layout: the layout id (one per pairing of Force Dispositions and letter, either order)
//   - zone: the deployment zone (1 / 2) my side had when it was saved. Loaded with the other zone it is turned
//     half a turn around the centre of the table: every 11e deployment map and terrain layout is the same
//     rotated 180°, so the plan means the same thing from the other side.
//   - tokens: by unit key without the side ("u3"); units: the unit names, to find each unit again in a list that
//     changed a little since (units are matched by key and name, then by name).
//
// "Drop the turns after this" (dropAfter): a loaded game plan stops being a plan the moment the game goes
// another way. Every planned turn after the one on screen goes (with the branches made after it), so the next
// turn starts from where the units are now, not from where the old plan had them.

import { BOARD } from '@w40k/data/terrain-11e';
import { subtree } from './plantree.mjs';

export const LIB_MAX = 400;   // (80 before plan sets, 1.207.0: a set per list now, one plan or more per layout)
const clone = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));
const r2 = (v) => Math.round(v * 100) / 100;

/** A position turned 180° around the centre of the table (the same spot seen from the other deployment zone). */
export function mirrorPos(pos, W = BOARD.w, H = BOARD.h) {
  const out = clone(pos);
  if (typeof out.x === 'number') out.x = r2(W - out.x);
  if (typeof out.y === 'number') out.y = r2(H - out.y);
  out.rot = (((out.rot ?? 0) + 180) % 360 + 360) % 360;
  // models moved one by one: offsets from the unit's centre on the table, turned with it
  if (out.mo) for (const k of Object.keys(out.mo)) { const [x, y] = out.mo[k]; out.mo[k] = [r2(-x) || 0, r2(-y) || 0]; }
  if (out.scout) out.scout = { ...out.scout, x: r2(W - out.scout.x), y: r2(H - out.scout.y) };
  return out;
}

/** My side's tokens of a step, keyed by unit key (no side). An embarked unit keeps its transport (also mine). */
function mineOf(tokens, me) {
  const out = {};
  for (const [tk, pos] of Object.entries(tokens ?? {})) {
    if (!tk.startsWith(`${me}:`) || !pos) continue;
    const p = clone(pos);
    if (p.in != null) { if (String(p.in).startsWith(`${me}:`)) p.in = String(p.in).slice(me.length + 1); else delete p.in; }
    out[tk.slice(me.length + 1)] = p;
  }
  return out;
}

/**
 * A library entry from the path on screen. steps: the resolved steps ([{ name, tokens }], Deploy first);
 * units: my army's units now ([{ key, name }]); withTurns: keep Turn 1+ too (else the Deploy step only).
 */
/**
 * A practice game's score sheet (Board › practice, variant.score), by when each part is scored. Per battle round 1-5
 * (index 0 unused): c = primary VP added at the start of my turn (Command phase), e = primary VP added at the end of
 * my turn (kills, actions... on top of what the plan's objectives score), s = secondary VP at the end of my turn,
 * o = secondary VP at the end of my opponent's turn. endP / endS: primary / secondary VP at the end of the battle.
 * ready: Battle Ready. (An older sheet's p, one primary box a round, is read as e.)
 * -> a clean copy (0..15 a box, 0..45 at the end), or null when there is nothing in it.
 */
export const SCORE_KEYS = ['c', 'e', 's', 'o'];
export function cleanScore(sc) {
  if (!sc || typeof sc !== 'object') return null;
  // the primary boxes (c, e, endP) are what I change the worked-out primary by, so they may take some off (-15..15)
  const num = (v, max = 15, min = 0) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : 0; };
  const arr = (a, min = 0) => Array.from({ length: 6 }, (_, i) => (i ? num(a?.[i], 15, min) : 0));
  const out = { c: arr(sc.c, -15), e: arr(sc.e ?? sc.p, -15), s: arr(sc.s), o: arr(sc.o), endP: num(sc.endP, 45, -45), endS: num(sc.endS, 45), ready: sc.ready !== false };
  return SCORE_KEYS.some(k => out[k].some(Boolean)) || out.endP || out.endS || !out.ready ? out : null;
}
export function captureEntry({ id, name, note = null, score = null, layout, faction = '', disp = null, zone = 1, me = 'A', units = [], steps = [], withTurns = false, saved = null }) {
  const keep = withTurns ? steps.filter(Boolean) : steps.slice(0, 1);
  const out = keep.map((st, i) => ({ name: st.name ?? (i ? `Turn ${i}` : 'Deploy'), tokens: mineOf(st.tokens, me) }));
  const used = new Set(out.flatMap(st => Object.keys(st.tokens)));
  const names = {};
  for (const u of units) if (used.has(u.key)) names[u.key] = u.name;
  return { id: id ?? `d${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`, name: String(name ?? 'My plan').slice(0, 40), ...(note ? { note: String(note).slice(0, 300) } : {}), ...(withTurns && cleanScore(score) ? { score: cleanScore(score) } : {}), layout, faction, ...(disp ? { disp } : {}), zone, saved, units: names, steps: out };
}

/** How many of my units an entry places, and its planned turns after the deployment. */
export function entryInfo(entry) {
  const units = new Set((entry?.steps ?? []).flatMap(st => Object.keys(st.tokens ?? {})));
  const notes = new Set((entry?.steps ?? []).flatMap(st => Object.entries(st.tokens ?? {}).filter(([, p]) => p?.note).map(([k]) => k)));
  return { units: units.size, turns: Math.max(0, (entry?.steps?.length ?? 1) - 1), notes: notes.size };
}

/**
 * Each saved unit's key in my army now: the same key with the same name; else the first unit of that name not
 * taken yet. -> { map: { savedKey: keyNow }, missing: [saved names not in the army] }
 */
export function matchUnits(entry, units) {
  const map = {}, missing = [], taken = new Set();
  const byKey = new Map(units.map(u => [u.key, u]));
  const saved = Object.entries(entry?.units ?? {});
  // (units saved without a name: by key only)
  for (const st of entry?.steps ?? []) for (const k of Object.keys(st.tokens ?? {})) if (!(k in (entry.units ?? {}))) saved.push([k, null]);
  const seen = new Set();
  const todo = saved.filter(([k]) => (seen.has(k) ? false : seen.add(k)));
  for (const [k, nm] of todo) {
    const u = byKey.get(k);
    if (u && (nm == null || u.name === nm)) { map[k] = k; taken.add(k); }
  }
  for (const [k, nm] of todo) {
    if (k in map) continue;
    const u = nm != null ? units.find(x => x.name === nm && !taken.has(x.key)) : null;
    if (u) { map[k] = u.key; taken.add(u.key); } else missing.push(nm ?? k);
  }
  return { map, missing };
}

/**
 * The steps of an entry for my side now: [{ name, tokens }] with tokens keyed `${me}:key`, turned 180° when
 * `mirror`, up to the Deploy step only unless `withTurns`. -> { steps, placed, missing }
 */
export function entrySteps(entry, { me = 'A', units = [], mirror = false, withTurns = false } = {}) {
  const { map, missing } = matchUnits(entry, units);
  const src = withTurns ? entry.steps : entry.steps.slice(0, 1);
  const steps = src.map((st) => {
    const tokens = {};
    for (const [k, pos] of Object.entries(st.tokens ?? {})) {
      const now = map[k];
      if (!now) continue;
      const p = mirror ? mirrorPos(pos) : clone(pos);
      if (p.in != null) { const t = map[p.in]; if (t) p.in = `${me}:${t}`; else continue; } // its transport is not in the list: left off
      tokens[`${me}:${now}`] = p;
    }
    return { name: st.name, tokens };
  });
  return { steps, placed: Object.keys(steps[0]?.tokens ?? {}).length, missing };
}

/** The entries for this layout and army (and plan set, when given), newest first. */
export function entriesFor(lib, layout, faction = null, set = null) {
  return (lib ?? []).filter(e => e && e.layout === layout && (!faction || !e.faction || e.faction === faction) && (set == null || setOf(e) === set))
    .sort((a, b) => String(b.saved ?? '').localeCompare(String(a.saved ?? '')));
}

/**
 * Every layout with saved entries for this army, to find them all (a practice opens any of them):
 * [{ layout, entries (newest first) }], the layout saved to most recently first.
 */
export function libLayouts(lib, faction = null, set = null) {
  const by = new Map();
  for (const e of lib ?? []) {
    if (!e?.layout || (faction && e.faction && e.faction !== faction) || (set != null && setOf(e) !== set)) continue;
    if (!by.has(e.layout)) by.set(e.layout, []);
    by.get(e.layout).push(e);
  }
  const newest = (es) => es.reduce((m, e) => (String(e.saved ?? '') > m ? String(e.saved ?? '') : m), '');
  return [...by.entries()].map(([layout, es]) => ({ layout, entries: entriesFor(es, layout) }))
    .sort((a, b) => newest(b.entries).localeCompare(newest(a.entries)));
}

/** The two Force Dispositions of a layout's pairing ("take-and-hold-vs-purge-the-foe" -> ['take-and-hold', 'purge-the-foe']). */
export function layoutDisps(layout) {
  const [a, b] = String(layout?.matchup ?? '').split('-vs-');
  return [a ?? null, b ?? a ?? null];
}

/** Put an entry in the library: one of the same name on the same layout, army and plan set is replaced. -> the library */
export function putEntry(lib, entry) {
  const out = (lib ?? []).filter(e => !(e.layout === entry.layout && e.faction === entry.faction && e.name === entry.name && setOf(e) === setOf(entry)) && e.id !== entry.id);
  out.unshift(entry);
  return out.slice(0, LIB_MAX);
}

// ---- plan sets (1.207.0)
// A plan set is one game plan for an army across every layout: "Custodes – Spears GT" holds a deployment (with or
// without turns) for each layout it has been planned on. Each saved plan belongs to one set (entry.set; none = the
// "My plans" set every library had before sets). One set per army is active: saving puts the plan in it, and a
// game on any layout lists that set's plans. A set goes to a file and comes back (another device, a friend) whole.
//   sets: [{ id, name, faction, created }]   (the "My plans" set is not stored: it is there for every army)

export const DEFAULT_SET = 'default';
export const DEFAULT_SET_NAME = 'My plans';
export const SET_FORMAT = 'combat-calc-plan-set';
export const SET_NAME_MAX = 40;
/** The set a saved plan is in. */
export function setOf(e) { return e?.set ?? DEFAULT_SET; }
const forArmy = (x, faction) => !faction || !x?.faction || x.faction === faction;
const newId = (p) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

/** The plan sets of an army, "My plans" first: [{ id, name, faction, n (plans), layouts (layouts planned) }]. */
export function setsFor(sets, lib, faction = null) {
  const list = [{ id: DEFAULT_SET, name: DEFAULT_SET_NAME, faction: faction ?? '' }, ...(sets ?? []).filter(x => x?.id && x.id !== DEFAULT_SET && forArmy(x, faction))];
  return list.map((x) => {
    const es = (lib ?? []).filter(e => setOf(e) === x.id && forArmy(e, faction));
    return { ...x, n: es.length, layouts: new Set(es.map(e => e.layout)).size };
  });
}
/** A name not used by another set of this army ("Spears", "Spears (2)", ...). */
export function uniqueSetName(sets, name, faction = null) {
  const base = String(name ?? '').trim().slice(0, SET_NAME_MAX) || 'Plan set';
  const used = new Set(setsFor(sets, [], faction).map(x => x.name.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) { const n = `${base.slice(0, SET_NAME_MAX - 5)} (${i})`; if (!used.has(n.toLowerCase())) return n; }
}
/** A new, empty plan set. -> { sets, set } */
export function newSet(sets, { name, faction = '', now = new Date() } = {}) {
  const set = { id: newId('s'), name: uniqueSetName(sets, name, faction), faction, created: now.toISOString() };
  return { sets: [...(sets ?? []), set], set };
}
/** Rename a set ("My plans" keeps its name). -> sets */
export function renameSet(sets, id, name, faction = null) {
  const nm = String(name ?? '').trim().slice(0, SET_NAME_MAX);
  if (!nm || id === DEFAULT_SET) return sets;
  const others = (sets ?? []).filter(x => x.id !== id);
  return (sets ?? []).map(x => (x.id === id ? { ...x, name: uniqueSetName(others, nm, faction ?? x.faction) } : x));
}
/** A copy of a set and every plan in it (this army's), under a new name: the start of a variant. -> { lib, sets, set, n } | { error } */
export function copySet(lib, sets, fromId, { name, faction = '', now = new Date() } = {}) {
  const src = (lib ?? []).filter(e => setOf(e) === fromId && forArmy(e, faction));
  if ((lib ?? []).length + src.length > LIB_MAX) return { error: `That would make ${(lib ?? []).length + src.length} saved plans; the most is ${LIB_MAX}. Delete a set you no longer use first.` };
  const made = newSet(sets, { name, faction, now });
  const copies = src.map(e => ({ ...clone(e), id: newId('d'), set: made.set.id }));
  return { lib: [...copies, ...(lib ?? [])], sets: made.sets, set: made.set, n: copies.length };
}
/** Delete a set and its plans (this army's). "My plans" is not deleted: its plans are. -> { lib, sets, removed } */
export function deleteSet(lib, sets, id, faction = null) {
  const gone = (e) => setOf(e) === id && forArmy(e, faction);
  const removed = (lib ?? []).filter(gone).length;
  return { lib: (lib ?? []).filter(e => !gone(e)), sets: id === DEFAULT_SET ? sets : (sets ?? []).filter(x => x.id !== id), removed };
}
/** A set as a file: its name, army and plans (without the device's ids). */
export function exportSet(lib, sets, id, faction = null, now = new Date()) {
  const x = setsFor(sets, lib, faction).find(s => s.id === id);
  const entries = (lib ?? []).filter(e => setOf(e) === id && forArmy(e, faction)).map(({ id: _i, set: _s, ...e }) => clone(e));
  return { format: SET_FORMAT, v: 1, exported: now.toISOString(), name: x?.name ?? DEFAULT_SET_NAME, faction: faction ?? x?.faction ?? '', entries };
}
/** The plans of a set file that can be used: a layout and a Deploy step with units on it. */
function goodEntry(e) {
  return e && typeof e === 'object' && typeof e.layout === 'string' && e.layout && Array.isArray(e.steps) && e.steps.length
    && e.steps.every(st => st && typeof st.tokens === 'object' && st.tokens) && Object.keys(e.steps[0].tokens).length > 0;
}
/** Read a set file: a new set with its plans (a set of the same name gets "(2)"). -> { lib, sets, set, n, skipped } | { error } */
export function importSet(lib, sets, data, { now = new Date() } = {}) {
  if (!data || typeof data !== 'object' || data.format !== SET_FORMAT || !Array.isArray(data.entries)) return { error: 'This is not a plan set file (export one from 📚 My saved plans › ⤓ Export set).' };
  const good = data.entries.filter(goodEntry);
  if (!good.length) return { error: 'This plan set has no plans in it.' };
  if ((lib ?? []).length + good.length > LIB_MAX) return { error: `That would make ${(lib ?? []).length + good.length} saved plans; the most is ${LIB_MAX}. Delete a set you no longer use first.` };
  const faction = typeof data.faction === 'string' ? data.faction : '';
  const made = newSet(sets, { name: data.name, faction, now });
  const entries = good.map(e => ({ ...clone(e), id: newId('d'), set: made.set.id, faction: e.faction ?? faction, name: String(e.name ?? 'My plan').slice(0, 40) }));
  return { lib: [...entries, ...(lib ?? [])], sets: made.sets, set: made.set, n: entries.length, skipped: data.entries.length - good.length };
}

/**
 * What a plan set covers (1.211.0), for an army playing Force Disposition `disp`: every layout of the pairings with
 * it (one group per opponent's disposition, in `opps` order; layouts A, B, C), with the set's plans on each.
 * Plans on layouts of pairings without `disp` (saved with another disposition) are listed apart.
 * layouts: the LAYOUTS list ({ id, matchup, variant, deployment }).
 * -> { disp, groups: [{ opp, layouts: [{ id, variant, deployment, plans: [names] }] }], planned, total, other: [{ layout, plans }] }
 */
export function setCoverage(lib, layouts, { faction = null, set = null, disp, opps = [] } = {}) {
  const shown = new Set();
  const groups = opps.map((opp) => {
    const ls = (layouts ?? []).filter((l) => { const [a, b] = layoutDisps(l); return (a === disp && b === opp) || (a === opp && b === disp); })
      .sort((x, y) => Number(x.variant) - Number(y.variant));
    return { opp, layouts: ls.map((l) => { shown.add(l.id); return { id: l.id, variant: l.variant, deployment: l.deployment, plans: entriesFor(lib, l.id, faction, set).map(e => e.name) }; }) };
  }).filter(g => g.layouts.length);
  const all = groups.flatMap(g => g.layouts);
  const other = libLayouts(lib, faction, set).filter(g => !shown.has(g.layout)).map(g => ({ layout: g.layout, disp: g.entries[0]?.disp ?? null, plans: g.entries.map(e => e.name) }));
  return { disp, groups, planned: all.filter(x => x.plans.length).length, total: all.length, other };
}

// ---- dropping the rest of a plan

/** The path that owns step `at` of path i: a turn shared with an ancestor belongs to that ancestor. */
function ownerOf(variants, i, at) {
  let pi = i;
  for (let n = 0; n < 50 && variants[pi]?.parent != null && at <= (variants[pi].from ?? -1); n++) {
    const up = variants.findIndex(v => v.id === variants[pi].parent);
    if (up < 0) break;
    pi = up;
  }
  return pi;
}

/**
 * What "Drop the turns after this" would take away on path i at step `at`:
 * { owner, steps: planned turns after it on that path, branches: indexes of the paths split off after it }.
 */
export function afterInfo(variants, i, at) {
  const owner = ownerOf(variants, i, at), o = variants[owner];
  if (!o) return { owner: -1, steps: 0, branches: [] };
  const steps = Math.max(0, o.steps.length - 1 - at);
  const branches = [];
  variants.forEach((v, k) => { if (v.parent === o.id && (v.from ?? -1) >= at) branches.push(...subtree(variants, k)); });
  return { owner, steps, branches: [...new Set(branches)] };
}

/**
 * Drop every turn after step `at` of path i (and the branches made after it). Returns the new variants and the
 * index of the path to show (the owner of that step): { variants, v, steps, branches }.
 */
export function dropAfter(variants, i, at) {
  const info = afterInfo(variants, i, at);
  if (info.owner < 0) return { variants, v: i, steps: 0, branches: 0 };
  const o = variants[info.owner];
  const gone = new Set(info.branches.map(k => variants[k].id));
  o.steps = o.steps.slice(0, at + 1);
  if (o.splits) for (const k of Object.keys(o.splits)) if (Number(k) >= at) delete o.splits[k];
  if (o.splits && !Object.keys(o.splits).length) delete o.splits;
  o.cur = Math.min(o.cur ?? at, at);
  const out = variants.filter(v => !gone.has(v.id));
  return { variants: out, v: out.indexOf(o), steps: info.steps, branches: gone.size };
}
