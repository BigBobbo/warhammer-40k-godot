// 3D Board (Board → 🧊 3D), the part without WebGL: what is drawn, where and how tall, in board inches.
// view3d.mjs turns this into a Three.js scene; the tests read it headless (tests/calc-scene3d.test.mjs).
//
// Coordinates: x across the 44" edge, y down the 60" edge (as on the 2D board), z up. The data is the AR view's
// (boardview.arData()): the layout's terrain pieces, deployment zones, objectives and each plan step's units.
//
// Spike, tier 1: units are tokens on their real bases, not miniatures. The body over each base is one of a few
// stand-in shapes picked from the unit's keywords and its base (trooper, rider, monster, walker, vehicle hull),
// sized from the base so a Gretchin is short and a Knight is tall. Terrain: an area is a low plate (with some
// rubble on a dense one), a feature (a ruin wall) stands at the height the layout gives it.
//
// Telling units apart: each unit has an accent colour (ACCENTS) on its bases' rims and its models' heads. A character
// model (an attached leader, or a CHARACTER unit on its own) is a little taller, has a gold rim and a banner in its
// unit's accent, and its own name when the camera is close. A sergeant (Sergeant, Pack Leader, Nob...): a silver crest
// on its head, a silver ring inside its rim and its own name close up.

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
    const models = u.models.map((m) => {
      const character = charOf(m), body = bodyOf(m.fp, kw);
      // a sergeant (Sergeant, Pack Leader, Nob...: boardview marks them from the unit composition); its own name
      const sergeant = !character && m.sgt ? String(m.sgt) : null;
      return { x: m.x, y: m.y, rot: m.rot ?? 0, fp: m.fp, label: sergeant ?? m.label ?? null, character, sergeant, body: character ? { ...body, h: body.h * 1.12 } : body };
    });
    const cx = models.reduce((a, m) => a + m.x, 0) / Math.max(1, models.length), cy = models.reduce((a, m) => a + m.y, 0) / Math.max(1, models.length);
    const top = Math.max(0, ...models.map(m => m.body.h)) + BASE_H;
    return { key: u.key ?? null, name: u.name, side: u.side, color: u.color, accent: accentOf(u), attached, characters: models.filter(m => m.character).length, sergeants: models.filter(m => m.sergeant).length, cx, cy, top, models };
  });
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
  const kinds = {};
  for (const u of s.units) for (const m of u.models) kinds[m.body.kind] = (kinds[m.body.kind] ?? 0) + 1;
  return `step ${s.step} "${s.steps[s.step] ?? '-'}": ${s.terrain.walls.length} walls, ${s.terrain.plates.length} areas, ${s.terrain.rubble.length} rubble, ${s.objectives.length} objectives, ${s.units.length} units (${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(', ') || 'none'})`;
}
