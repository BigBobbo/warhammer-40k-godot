// Deterministic test scene, in inches (engine rule 2.3.1: positions are {x, y} in inches).
// 60" x 44" Strike Force board, 21 units / 150 models, 12 ruins, 5 objectives, 2 deployment zones.
// Both renderers (pixi, svg) consume exactly this data, so the comparison is like for like.

export const BOARD = { w: 60, h: 44 };
export const MM = 1 / 25.4;
export const ARMY_COLORS = {
  a: { fill: 0x3b7dd8, stroke: 0x0d2a52, zone: 0x3b7dd8, label: 0xdbe9ff },
  b: { fill: 0xd2483b, stroke: 0x4a0f0a, zone: 0xd2483b, label: 0xffe0dc },
};

// base: ['round', mm] | ['oval', wmm, hmm] | ['rect', w", h"]
const UNIT_DEFS = [
  // Army A (blue), deploys along the bottom edge (y 32..44)
  ['a', 'Infantry Squad', 20, ['round', 25], 8, 38, 1],
  ['a', 'Infantry Squad', 10, ['round', 25], 19, 40, 1],
  ['a', 'Kasrkin', 10, ['round', 28.5], 29, 39, 1],
  ['a', 'Custodian Guard', 5, ['round', 40], 38, 37, 3],
  ['a', 'Leman Russ', 1, ['rect', 5, 3.5], 38, 41.6, 13],
  ['a', 'Allarus Terminators', 3, ['round', 50], 48, 38, 4],
  ['a', 'Heavy Weapons Team', 3, ['round', 50], 55.8, 41, 3],
  ['a', 'Sentinels', 3, ['oval', 60, 35], 14, 31, 7],
  ['a', 'Vertus Praetors', 3, ['oval', 90, 52], 27, 31, 4],
  ['a', 'Tempestus Scions', 10, ['round', 32], 46, 26, 1],
  ['a', 'Ratlings', 7, ['round', 25], 54, 32, 1],
  // Army B (red), deploys along the top edge (y 0..12)
  ['b', 'Boyz', 20, ['round', 32], 10, 6, 1],
  ['b', 'Boyz', 20, ['round', 32], 41, 6, 1],
  ['b', 'Gretchin', 11, ['round', 25], 24, 4, 1],
  ['b', 'Nobz', 5, ['round', 40], 28, 10, 2],
  ['b', 'Meganobz', 3, ['round', 50], 52.5, 4, 3],
  ['b', 'Deffkoptas', 3, ['oval', 60, 35], 18, 14, 4],
  ['b', 'Squighog Boyz', 3, ['oval', 90, 52], 44, 16.5, 3],
  ['b', 'Battlewagon', 1, ['rect', 6.5, 4], 56, 12.5, 16],
  ['b', 'Stormboyz', 5, ['round', 32], 6, 18, 1],
  ['b', 'Lootas', 4, ['round', 32], 35, 13.5, 1],
];

// Ruins footprints: 6 polygons + their point mirror through the board centre.
const RUINS_HALF = [
  [[4, 20], [10, 20], [10, 23], [7, 23], [7, 26], [4, 26]],
  [[16, 18], [22, 18], [22, 22], [16, 22]],
  [[24, 14], [30, 14], [30, 16], [26, 16], [26, 20], [24, 20]],
  [[12, 6], [16, 6], [16, 12], [12, 12]],
  [[34, 20], [38, 20], [38, 24], [34, 24]],
  [[44, 8], [50, 10], [48, 14], [42, 12]],
];

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function baseShape(def) {
  if (def[0] === 'round') return { shape: 'circle', w: def[1] * MM, h: def[1] * MM };
  if (def[0] === 'oval') return { shape: 'oval', w: def[1] * MM, h: def[2] * MM };
  return { shape: 'rect', w: def[1], h: def[2] };
}

export function buildScene(seed = 40) {
  const rand = mulberry32(seed);
  const units = [];
  const models = [];
  UNIT_DEFS.forEach(([army, name, count, base, ax, ay, maxWounds], ui) => {
    const b = baseShape(base);
    const perRow = Math.ceil(Math.sqrt(count * 1.6));
    const rows = Math.ceil(count / perRow);
    const dx = b.w + 0.6, dy = b.h + 0.6;
    const unit = { id: ui, army, name: `${name}${count > 1 ? ` (${count})` : ''}`, modelIds: [] };
    for (let i = 0; i < count; i++) {
      const r = Math.floor(i / perRow), c = i % perRow;
      const inRow = Math.min(perRow, count - r * perRow);
      const jitter = () => (rand() - 0.5) * 0.25;
      const m = {
        id: models.length, unitId: ui, army, ...b,
        x: ax + (c - (inRow - 1) / 2) * dx + jitter(),
        y: ay + (r - (rows - 1) / 2) * dy + jitter(),
        rot: b.shape === 'circle' ? 0 : (army === 'a' ? 0 : Math.PI),
        maxWounds,
        wounds: maxWounds > 1 && rand() < 0.35 ? Math.max(1, Math.floor(rand() * maxWounds)) : maxWounds,
      };
      unit.modelIds.push(m.id);
      models.push(m);
    }
    units.push(unit);
  });
  const mirror = (poly) => poly.map(([x, y]) => [BOARD.w - x, BOARD.h - y]);
  const terrain = [...RUINS_HALF, ...RUINS_HALF.map(mirror)].map((points, id) => ({ id, points }));
  const objR = 20 * MM; // 40 mm marker
  const objectives = [[30, 22], [10, 22], [50, 22], [30, 6], [30, 38]].map(([x, y], id) => ({
    id, x, y, r: objR, controlR: objR + 3,
  }));
  const zones = [
    { army: 'b', x: 0, y: 0, w: BOARD.w, h: 12 },
    { army: 'a', x: 0, y: BOARD.h - 12, w: BOARD.w, h: 12 },
  ];
  return { board: BOARD, units, models, terrain, objectives, zones };
}

// ---- geometry helpers shared by both renderers and the input controller ----

/** Approximate radius used for edge-to-edge distances of non-round bases (spike-grade). */
export function effRadius(m) {
  return m.shape === 'circle' ? m.w / 2 : Math.sqrt(m.w * m.h) / 2;
}

/** Point-in-base test in inches, honouring rotation for ovals and rectangles. */
export function hitModel(m, px, py) {
  const c = Math.cos(-m.rot), s = Math.sin(-m.rot);
  const lx = (px - m.x) * c - (py - m.y) * s;
  const ly = (px - m.x) * s + (py - m.y) * c;
  const hw = m.w / 2, hh = m.h / 2;
  if (m.shape === 'rect') return Math.abs(lx) <= hw && Math.abs(ly) <= hh;
  return (lx * lx) / (hw * hw) + (ly * ly) / (hh * hh) <= 1;
}

/** Topmost model under a point (models are drawn in id order, so search backwards). */
export function pickModel(models, px, py) {
  for (let i = models.length - 1; i >= 0; i--) if (hitModel(models[i], px, py)) return models[i];
  return null;
}

/** Per-frame drag analysis: coherency (2") with unit mates and engagement (1") with enemies. */
export function analyseDrag(scene, model) {
  const unit = scene.units[model.unitId];
  let coherent = unit.modelIds.length === 1;
  let engaged = 0;
  const r = effRadius(model);
  for (const o of scene.models) {
    if (o === model) continue;
    const d = Math.hypot(o.x - model.x, o.y - model.y) - r - effRadius(o);
    if (o.unitId === model.unitId) { if (d <= 2) coherent = true; }
    else if (o.army !== model.army && d <= 1) engaged++;
  }
  return { coherent, engaged };
}
