// 3D Board (Board → 🧊 3D), the part without WebGL: what is drawn, where and how tall, in board inches.
// view3d.mjs turns this into a Three.js scene; the tests read it headless (tests/calc-scene3d.test.mjs).
//
// Coordinates: x across the 44" edge, y down the 60" edge (as on the 2D board), z up. The data is the AR view's
// (boardview.arData()): the layout's terrain pieces, deployment zones, objectives and each plan step's units.
//
// Units stand on their real bases. A datasheet that has a model in a model kit (models/<kit>-kit.mjs: the Adeptus
// Custodes, built in Blender; models3d.mjs loads them) gets that miniature, sized to its base and turned to face the
// nearest enemy model; one the player has a model of their own for (My models: setMine) gets that, the same way.
// Every other model is a stand-in shape picked from the unit's keywords and its base (trooper, rider, monster,
// walker, vehicle hull), sized from the base so a Gretchin is short and a Knight is tall; it is also what a kit model
// shows until its kit is loaded. Terrain: an area is a low plate (with some rubble on a dense one), a
// feature (a ruin wall) stands at the height the layout gives it.
//
// Telling units apart: each unit has an accent colour (ACCENTS) on its bases' rims and its models' heads. A character
// model (an attached leader, or a CHARACTER unit on its own) is a little taller, has a gold rim and a banner in its
// unit's accent, and its own name when the camera is close. A sergeant (Sergeant, Pack Leader, Nob...): a silver crest
// on its head, a silver ring inside its rim and its own name close up.

import { CUSTODES_KIT } from './models/custodes-kit.mjs';

export const BASE_H = 0.12;        // base thickness, inches (about 3mm)
export const PLATE_H = 0.15;       // a terrain area's footprint plate
export const OBJ_R = 20 / 25.4;    // objective marker: 40mm across

// Each unit of an army has an accent of its own (its bases' rims, its models' heads, the dot on its name), so two
// units of the same army side by side can be told apart. The army's colour stays on the bodies. No gold or
// near-gold here: gold marks characters. After 10 units of one army the accents come round again.
export const ACCENTS = ['#ffffff', '#2ec4b6', '#ff5fa2', '#a3e635', '#a78bfa', '#22d3ee', '#ef4444', '#d6b98c', '#94a3b8', '#8b5a2b'];
export const CHAR_GOLD = '#e2b34a';
export const SGT_SILVER = '#d9dee5';

const has = (kw, ...names) => names.some(n => kw.includes(n));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
/** Keywords as upper-case words ("Vehicle", "VEHICLE" → "VEHICLE"). */
const kwSet = (kw) => (kw ?? []).map(k => String(k).toUpperCase().trim());

/** Half sizes of a footprint (round r, oval rx/ry, hull hw/hh). */
export function halfOf(fp) {
  if (!fp) return { hx: 0.5, hy: 0.5 };
  if (fp.shape === 'round') return { hx: fp.r, hy: fp.r };
  if (fp.shape === 'oval') return { hx: fp.rx, hy: fp.ry };
  return { hx: fp.hw ?? 0.5, hy: fp.hh ?? 0.5 };
}

/**
 * The stand-in body for one model: { kind, h } (h: the model's height over its base, inches).
 * kind: 'hull' (vehicle without a base or on a big flying base), 'walker', 'monster', 'rider', 'trooper'.
 */
export function bodyOf(fp, keywords) {
  const kw = kwSet(keywords);
  const { hx, hy } = halfOf(fp), big = Math.max(hx, hy), small = Math.min(hx, hy);
  if (fp?.shape === 'rect' || (has(kw, 'VEHICLE') && !has(kw, 'WALKER') && big > 1.2)) {
    const h = has(kw, 'AIRCRAFT') ? 1.6 : clamp(small * 1.15, 1.0, 3.2);
    return { kind: 'hull', h };
  }
  if (has(kw, 'WALKER') || (has(kw, 'VEHICLE') && has(kw, 'TITANIC'))) return { kind: 'walker', h: clamp(big * 2.4, 2.2, 7) };
  if (has(kw, 'MONSTER')) return { kind: 'monster', h: clamp(big * 2.2, 1.8, 6) };
  if (has(kw, 'MOUNTED', 'BIKER', 'CAVALRY', 'BEAST') || (fp?.shape === 'oval' && hx / hy > 1.3)) return { kind: 'rider', h: clamp(1.0 + big * 0.5, 1.2, 2.2) };
  return { kind: 'trooper', h: clamp(0.62 + big * 0.95, 0.85, 2.4) };
}

// ---- model kits: datasheet name (lower case) -> { kit, id }
export const KITS = [CUSTODES_KIT];
// a datasheet name as the kits list it: lower case, one kind of hyphen ("Contemptor‑Galatus" from a pasted list), single spaces
const kitKey = (name) => String(name ?? '').toLowerCase().replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ').trim();
const KIT_OF = new Map(KITS.flatMap(k => Object.entries(k.byName).map(([name, id]) => [kitKey(name), { kit: k, id }])));

/** Does any model of the plan (any of its steps) have a kit model? The kits are only loaded then. */
export function usesKits(d) {
  return (d?.steps ?? []).some(s => (s.units ?? []).some(u => (u.models ?? []).some(m => m.label && KIT_OF.has(kitKey(m.label)))));
}

// ---- my models (mymodels.mjs; models3d.loadMine reads them): the player's own, in place of a kit model or a stand-in.
// datasheet name -> the ids of its models (the poses: a unit's models take them in turn); their sizes in MINE_KIT
const MINE_KIT = { id: 'mine', models: {} };
const MINE = new Map();
/**
 * My models, as models3d has stood them up: [{ sheet, ids, models: { id: { min, max, h, head (as a kit manifest's),
 * base (mm; [long, short]; null: a hull; undefined: none of its own), fit: 'base' | 'hull' | 'native', own (it has
 * its own base: it stands in the board's base's place), mul (the player's size) } } }]. [] for none.
 */
export function setMine(entries) {
  MINE.clear(); MINE_KIT.models = {};
  for (const e of entries ?? []) {
    const k = kitKey(e.sheet);
    MINE.set(k, [...(MINE.get(k) ?? []), ...(e.ids ?? [])]);
    Object.assign(MINE_KIT.models, e.models);
  }
}
/** Does a model of the plan (any of its steps) have a model of mine? */
export function usesMine(d) {
  return MINE.size > 0 && (d?.steps ?? []).some(s => (s.units ?? []).some(u => (u.models ?? []).some(m => m.label && MINE.has(kitKey(m.label)))));
}

/**
 * The kit model for a model of datasheet `label` on footprint `fp`, or null when no kit has one:
 * { kit, id, scale: [sx, sy, sz] (scene x, y up, z), h (the top of its head over the base: names and markers go
 * above it), top (its highest point: a spear tip, a banner), back (its rearmost point, x: a character's banner pole
 * stands behind it), dx (how far to shift it along x so it sits in the middle of its footprint), hull, foot }.
 * Sized by the footprint against the base the model was built on (within 0.8-1.25x). A hull (built without a base)
 * is fitted to a footprint that was measured (length along x); on the rough one the board gives any vehicle it has
 * no size for (5.2 x 3.2") it keeps the size it was built at, so a Land Raider stays bigger than a Rhino, and `foot`
 * is then its own outline ({ hw, hh }: sceneSpec draws its hull band and halo to that).
 * A datasheet with a model of mine (setMine) has that instead (`vi`: which of its poses, the model's place among its
 * unit's models of that datasheet): fitted to its base whole (one scale, by the longer side: 0.6-1.6x), or a hull as
 * a kit's, or as it is (no base of its own); `own`: it has its own base, it stands in the board's base's place.
 */
export function kitOf(label, fp, vi = 0) {
  const mine = label ? MINE.get(kitKey(label)) : null;
  const hit = mine?.length ? { kit: MINE_KIT, id: mine[Math.abs(Math.trunc(vi)) % mine.length] } : label ? KIT_OF.get(kitKey(label)) : null;
  const mm = hit?.kit.models[hit.id];
  if (!mm) return null;
  const { hx, hy } = halfOf(fp);
  const len = Math.max(0.1, mm.max[0] - mm.min[0]), wid = Math.max(0.1, mm.max[1] - mm.min[1]), hull = mm.fit ? mm.fit === 'hull' : mm.base == null;
  let sx, sz;
  if (mm.fit === 'native') sx = sz = 1;
  else if (hull) {
    if (fp?.approx) sx = sz = 1;
    else { sx = (hx * 2) / len; sz = (hy * 2) / wid; }
  } else if (mm.fit === 'base') {
    const [bl, bw] = Array.isArray(mm.base) ? mm.base : [mm.base, mm.base];
    sx = sz = clamp(Math.max(hx, hy) / (Math.max(bl, bw) / 25.4 / 2), 0.6, 1.6);
  } else {
    const [bl, bw] = Array.isArray(mm.base) ? mm.base : [mm.base, mm.base];
    sx = clamp(hx / (bl / 25.4 / 2), 0.8, 1.25); sz = clamp(hy / (bw / 25.4 / 2), 0.8, 1.25);
  }
  const mul = Number(mm.mul) > 0 ? Number(mm.mul) : 1;
  sx *= mul; sz *= mul;
  const sy = (sx + sz) / 2;
  // (a hull's outline is centred on its footprint; a model on a base keeps its feet where it was built: the middle)
  const dx = hull ? -((mm.max[0] + mm.min[0]) / 2) * sx : 0;
  return {
    kit: hit.kit.id, id: hit.id, scale: [sx, sy, sz], h: mm.head[2] * sy, top: mm.h * sy, back: mm.min[0] * sx + dx, dx,
    hull, foot: hull && fp?.approx ? { hw: (len * sx) / 2, hh: (wid * sz) / 2 } : null, own: !!mm.own, mine: hit.kit === MINE_KIT,
  };
}

/**
 * Which way a kit model at `at` ({ x, y, side, color }: where it stands, its army) faces (degrees, the 2D board's:
 * 0 = +x, 90 = +y, y down): towards the nearest enemy model of the step, each model on its own (a unit round an enemy
 * faces it from every side), else the enemy's deployment zone, else the middle of the board. A model on a long base
 * (a bike, a tank) keeps the line its base was turned to and faces whichever end of it is towards that (sceneSpec).
 */
export function faceOf(at, enemies, zones, board) {
  let t = null, best = Infinity;
  for (const e of enemies) {
    for (const m of e.models ?? []) {
      // (an enemy right on top of it gives no direction: the next nearest)
      const d = Math.hypot(m.x - at.x, m.y - at.y);
      if (d >= 0.5 && d < best) { best = d; t = [m.x, m.y]; }
    }
  }
  if (!t) {
    const z = zones.find(zz => zz.color && zz.color !== at.color);
    if (z?.poly?.length) t = [z.poly.reduce((a, p) => a + p[0], 0) / z.poly.length, z.poly.reduce((a, p) => a + p[1], 0) / z.poly.length];
  }
  if (!t || Math.hypot(t[0] - at.x, t[1] - at.y) < 0.5) t = [board.w / 2, board.h / 2];
  if (Math.hypot(t[0] - at.x, t[1] - at.y) < 0.5) t = [at.x, at.y + (at.side === 'B' ? -1 : 1)];
  return Math.atan2(t[1] - at.y, t[0] - at.x) * 180 / Math.PI;
}
const longBase = (fp) => fp?.shape === 'rect' || (fp?.shape === 'oval' && fp.rx > fp.ry * 1.05);

/** Is (x, y) inside the polygon [[x, y], ...]? */
export function inPoly(x, y, poly) {
  let ins = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
}

/** A small seeded random (the same rubble every time a layout is drawn). */
function rng(seedStr) {
  let s = 2166136261;
  for (const ch of String(seedStr)) s = Math.imul(s ^ ch.charCodeAt(0), 16777619);
  return () => { s = Math.imul(s ^ (s >>> 15), 2246822507); s = Math.imul(s ^ (s >>> 13), 3266489909); s ^= s >>> 16; return (s >>> 0) / 4294967296; };
}

/** Rubble on a dense area: a few blocks inside the area and off its walls. */
function rubbleOf(area, walls) {
  const r = rng(area.id ?? JSON.stringify(area.poly)), xs = area.poly.map(p => p[0]), ys = area.poly.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const out = [];
  for (let t = 0; t < 60 && out.length < 7; t++) {
    const x = x0 + r() * (x1 - x0), y = y0 + r() * (y1 - y0);
    if (!inPoly(x, y, area.poly) || walls.some(w => inPoly(x, y, w.poly))) continue;
    out.push({ x, y, w: 0.3 + r() * 0.7, d: 0.25 + r() * 0.5, h: 0.15 + r() * 0.45, rot: r() * 180 });
  }
  return out;
}

/**
 * The scene for one plan step. `d` is boardview.arData(); `step` the plan step to show (default: the current one).
 * Returns { board, zones, objectives, terrain: { plates, walls, rubble }, units, step, steps }.
 */
export function sceneSpec(d, step = d?.cur ?? 0) {
  const pieces = (d?.pieces ?? []).filter(p => p.poly?.length >= 3);
  const walls = pieces.filter(p => p.cls !== 'area').map(p => ({ id: p.id ?? null, poly: p.poly, h: Number(p.h) > 0 ? Number(p.h) : 2, cat: p.cat ?? 'light', parent: p.parent ?? null }));
  const plates = pieces.filter(p => p.cls === 'area').map(p => ({ id: p.id ?? null, poly: p.poly, cat: p.cat ?? 'light', h: Number(p.h) || 0 }));
  const rubble = plates.filter(p => p.cat === 'dense').flatMap(p => rubbleOf(p, walls.filter(w => w.parent === p.id)));
  const si = clamp(step, 0, Math.max(0, (d?.steps?.length ?? 1) - 1));
  const st = d?.steps?.[si];
  // accents: per army, in the order the units first appear over the plan's steps (the same unit keeps its accent
  // from step to step)
  const order = { A: [], B: [] };
  for (const s2 of d?.steps ?? []) for (const u of s2.units ?? []) { const k = u.key ?? u.name, o = (order[u.side] ??= []); if (!o.includes(k)) o.push(k); }
  const accentOf = (u) => ACCENTS[Math.max(0, (order[u.side] ?? []).indexOf(u.key ?? u.name)) % ACCENTS.length];
  const units = (st?.units ?? []).map((u) => {
    const kw = kwSet(u.kw);
    // a character model: a leader attached to the unit, or every model of a CHARACTER unit with no leader in it
    // (a Captain on his own). An attached unit has the leader's CHARACTER keyword: its bodyguard are not characters.
    const attached = u.models.some(m => m.leader);
    const charOf = (m) => (attached ? !!m.leader : kw.includes('CHARACTER'));
    const nth = new Map();   // (each model of a datasheet: its place among the unit's models of it, for my models' poses)
    const models = u.models.map((m) => {
      const vi = nth.get(m.label) ?? 0; nth.set(m.label, vi + 1);
      const character = charOf(m), stand = bodyOf(m.fp, kw), kit = kitOf(m.label, m.fp, vi);
      // a sergeant (Sergeant, Pack Leader, Nob...: boardview marks them from the unit composition); its own name
      const sergeant = !character && m.sgt ? String(m.sgt) : null;
      // a kit model's body is as tall as its head (names and markers go over it); a stand-in character's a little taller
      const body = kit ? { ...stand, h: kit.h } : character ? { ...stand, h: stand.h * 1.12 } : stand;
      // a kit hull on the board's rough footprint: its band (and halo) round its own outline, the size it was built at
      const fp = kit?.foot ? { shape: 'rect', hw: kit.foot.hw, hh: kit.foot.hh, approx: true } : m.fp;
      return { x: m.x, y: m.y, rot: m.rot ?? 0, fp, label: sergeant ?? m.label ?? null, character, sergeant, body, kit };
    });
    const cx = models.reduce((a, m) => a + m.x, 0) / Math.max(1, models.length), cy = models.reduce((a, m) => a + m.y, 0) / Math.max(1, models.length);
    const top = Math.max(0, ...models.map(m => m.body.h)) + BASE_H;
    return { key: u.key ?? null, name: u.name, side: u.side, color: u.color, accent: accentOf(u), attached, characters: models.filter(m => m.character).length, sergeants: models.filter(m => m.sergeant).length, kitModels: models.filter(m => m.kit).length, cx, cy, top, models };
  });
  // kit models face the enemy, each from where it stands (a stand-in keeps its turn: most are round)
  for (const u of units) {
    if (!u.kitModels) continue;
    const enemies = units.filter(e => e.side !== u.side), board = { w: d?.w ?? 44, h: d?.h ?? 60 };
    for (const m of u.models) {
      if (!m.kit) continue;
      const f = faceOf({ x: m.x, y: m.y, side: u.side, color: u.color }, enemies, d?.zones ?? [], board);
      const flip = longBase(m.fp) && Math.cos((f - m.rot) * Math.PI / 180) < 0;
      m.face = longBase(m.fp) ? (flip ? m.rot + 180 : m.rot) : f;
    }
  }
  return {
    board: { w: d?.w ?? 44, h: d?.h ?? 60 },
    zones: d?.zones ?? [],
    objectives: (d?.objectives ?? []).map(o => ({ x: o.x, y: o.y, r: OBJ_R, range: d?.objRange ?? 3 })),
    terrain: { plates, walls, rubble },
    units, step: si, steps: (d?.steps ?? []).map(s => s.name),
  };
}

/** One line for the debug log. */
export function specSummary(s) {
  const kinds = {}, kits = {};
  for (const u of s.units) for (const m of u.models) { kinds[m.body.kind] = (kinds[m.body.kind] ?? 0) + 1; if (m.kit) kits[m.kit.kit] = (kits[m.kit.kit] ?? 0) + 1; }
  const kitTxt = Object.entries(kits).map(([k, n]) => `${n} ${k}`).join(', ');
  return `step ${s.step} "${s.steps[s.step] ?? '-'}": ${s.terrain.walls.length} walls, ${s.terrain.plates.length} areas, ${s.terrain.rubble.length} rubble, ${s.objectives.length} objectives, ${s.units.length} units (${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(', ') || 'none'})${kitTxt ? `; kit models: ${kitTxt}` : ''}`;
}
