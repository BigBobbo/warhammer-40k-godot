// Bundle the official 11e GW terrain layouts, deployment zones and mission
// matchups (already in the game: 40k/terrain_layouts, 40k/deployment_zones,
// 40k/data/40kdc) for the Combat Calc board planner.
//
// Run: cd server && npm run gen:calc-terrain
//
// The layouts' GEOMETRY for the web apps comes from the official Event Companion cards, not from the game data:
// server/tools/data/terrain-11e-pdf-layouts.json (written by scripts/40kdc/rebuild-layouts-from-pdf.py, which
// measures the PDF) replaces every piece's polygon, adds the pieces the game data lacks (and removes the few the card
// replaces with another piece) and sets the objectives' hosts.
// The game's own files (40k/terrain_layouts) are not changed. Every one of the 45 layouts must have an entry and
// every piece must be covered, so a stale or partial corrections file fails here instead of shipping mixed data.
//
// Event Companion v1.4 (Dec 2026) replaced 26 layouts with new ones (most on another deployment), drawn as raster
// pictures: server/tools/data/terrain-11e-v14-layouts.json (written by scripts/40kdc/ec14/rebuild-v14-layouts.py)
// holds those WHOLE layouts (deployment, pieces, objectives), which replace the v1.2 geometry for those ids.
//   --base-json FILE   also write the UNCORRECTED layouts (the game data, same format) to FILE: the rebuild tool's input
//   --v12-json FILE    write the layouts with the v1.2 corrections only (no v1.4 replacements) to FILE: the v1.4 tool's input
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..', '..', '40k');
const OUT = join(here, '..', '..', 'web', 'packages', 'data', 'src', 'terrain-11e.mjs');   // @w40k/data/terrain-11e (Phase 0 S7)
const rd = (p) => JSON.parse(readFileSync(p, 'utf8'));
const arr = (x) => (Array.isArray(x) ? x : Object.values(x)[0]);
const r2 = (v) => Math.round(v * 100) / 100;
const argv = process.argv.slice(2);
const BASE_JSON = argv.includes('--base-json') ? argv[argv.indexOf('--base-json') + 1] : null;
const V12_JSON = argv.includes('--v12-json') ? argv[argv.indexOf('--v12-json') + 1] : null;
const PDF_FIX = join(here, 'data', 'terrain-11e-pdf-layouts.json');
const V14_FIX = join(here, 'data', 'terrain-11e-v14-layouts.json');

// 11e cards with two central objectives (see the file's _comment)
const SIX = new Set(rd(join(here, 'data', 'gdm-11e-six-objective-layouts.json')).layouts);
const centroid = (poly) => {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [x0, y0] = poly[j], [x1, y1] = poly[i], f = x0 * y1 - x1 * y0;
    a += f; cx += (x0 + x1) * f; cy += (y0 + y1) * f;
  }
  return a ? [cx / (3 * a), cy / (3 * a)] : poly[0];
};

const layouts = [];
for (const f of readdirSync(join(ROOT, 'terrain_layouts')).filter(f => f.endsWith('.json')).sort()) {
  const j = rd(join(ROOT, 'terrain_layouts', f));
  if (j.source !== 'gw-11e' || !j.pieces || !j.mission_matchup_id) continue;
  layouts.push({
    id: j.id,
    matchup: j.mission_matchup_id,
    variant: j.variant,
    deployment: (j.recommended_deployments ?? [])[0] ?? null,
    objectives: (j.objectives ?? []).flatMap(o => {
      const role = o.zone !== 'no_mans_land' ? 'home' : o.id === 'obj_center' ? 'central' : 'expansion';
      const one = { id: o.id, role, x: r2(o.position[0]), y: r2(o.position[1]), zone: o.zone, host: o.source_pieces ?? [] };
      if (role !== 'central' || !SIX.has(j.id) || (o.source_pieces ?? []).length !== 2) return [one];
      // two central objectives: one on each central terrain piece
      return o.source_pieces.map((pid, i) => {
        const piece = j.pieces.find(p => p.id === pid);
        const [x, y] = centroid(piece.polygon);
        return { id: `obj_center_${i + 1}`, role, x: r2(x), y: r2(y), zone: o.zone, host: [pid] };
      });
    }),
    pieces: j.pieces.map(p => ({
      id: p.id,
      cls: p.piece_class,                 // 'area' | 'feature'
      cat: p.category ?? null,            // 'exposed' | 'light' | 'dense' (13.03-13.05)
      parent: p.parent_area_id ?? null,   // feature -> its terrain area
      link: p.link_group ?? null,         // halves of one area
      h: p.height_inches ?? null,
      height: p.height ?? null,           // 'tall' | 'medium' | ...
      traits: p.traits ?? [],
      poly: (p.polygon ?? []).map(([x, y]) => [r2(x), r2(y)]),
    })),
  });
}

// ---- the Event Companion geometry (see the header)
const base = JSON.parse(JSON.stringify(layouts));
const fix = BASE_JSON ? Object.fromEntries(layouts.map(L => [L.id, null])) : rd(PDF_FIX).layouts;
let nPoly = 0, nParent = 0, nLink = 0, nAdded = 0, nRemoved = 0, nObj = 0;
for (const L of layouts) {
  const f = fix[L.id];
  if (BASE_JSON) continue;
  if (!f) throw new Error(`${PDF_FIX}: no entry for ${L.id}`);
  const known = new Set(L.pieces.map(p => p.id));
  for (const id of Object.keys(f.pieces)) if (!known.has(id)) throw new Error(`${L.id}: corrections for unknown piece ${id}`);
  // pieces the card does not draw (a different piece stands there: see each entry's replaced_by / why)
  const gone = new Set();
  for (const r of f.removed ?? []) {
    if (!known.has(r.id)) throw new Error(`${L.id}: removes unknown piece ${r.id}`);
    if (f.pieces[r.id]) throw new Error(`${L.id}: ${r.id} is both corrected and removed`);
    gone.add(r.id);
    nRemoved++;
  }
  L.pieces = L.pieces.filter(p => !gone.has(p.id));
  for (const p of L.pieces) {
    const c = f.pieces[p.id];
    if (!c) throw new Error(`${L.id}: no corrected polygon for ${p.id}`);
    p.poly = c.poly.map(([x, y]) => [r2(x), r2(y)]);
    nPoly++;
    if ('parent' in c) { p.parent = c.parent; nParent++; }
    if ('link' in c) { p.link = c.link; nLink++; }
  }
  for (const a of f.added) {
    if (known.has(a.id)) throw new Error(`${L.id}: added piece ${a.id} already exists`);
    L.pieces.push({ id: a.id, cls: a.cls, cat: a.cat, parent: a.parent, link: a.link, h: a.h, height: a.height, traits: a.traits, poly: a.poly.map(([x, y]) => [r2(x), r2(y)]) });
    nAdded++;
  }
  const ids = new Set(L.pieces.map(p => p.id));
  L.objectives = f.objectives.map(o => {
    for (const h of o.host) if (!ids.has(h)) throw new Error(`${L.id}: objective ${o.id} hosted by unknown ${h}`);
    nObj++;
    return { id: o.id, role: o.role, x: r2(o.x), y: r2(o.y), zone: o.zone, host: [...o.host] };
  });
}
if (Object.keys(fix).length !== layouts.length) throw new Error(`${PDF_FIX}: ${Object.keys(fix).length} entries for ${layouts.length} layouts`);
if (!BASE_JSON) console.log(`applied the Event Companion geometry: ${nPoly} polygons, ${nParent} parent links, ${nLink} area links, ${nAdded} added pieces, ${nRemoved} removed pieces, ${nObj} objectives`);

// ---- Event Companion v1.4: whole layouts in place of the v1.2 geometry (see the header)
const v12 = JSON.parse(JSON.stringify(layouts));
const fix14 = !BASE_JSON && existsSync(V14_FIX) ? rd(V14_FIX).layouts : {};
const TEMPLATE_COUNT = { large: 4, trapezoid: 2, medium: 4, 'long-line': 2, 'short-line': 4 };
let n14 = 0;
for (const [id, f] of Object.entries(fix14)) {
  const L = layouts.find(l => l.id === id);
  if (!L) throw new Error(`${V14_FIX}: unknown layout ${id}`);
  const ids = new Set(f.pieces.map(p => p.id));
  if (ids.size !== f.pieces.length) throw new Error(`${id}: duplicate piece ids`);
  const areas = f.pieces.filter(p => p.cls === 'area');
  for (const [t, n] of Object.entries(TEMPLATE_COUNT)) {
    const got = areas.filter(p => p.id.startsWith(`area-${t}-`)).length;
    if (got !== n) throw new Error(`${id}: ${got} ${t} areas, the kit has ${n}`);
  }
  for (const p of f.pieces) if (p.cls === 'feature' && !ids.has(p.parent)) throw new Error(`${id}: ${p.id} on unknown area ${p.parent}`);
  for (const o of f.objectives) for (const h of o.host) if (!ids.has(h)) throw new Error(`${id}: objective ${o.id} hosted by unknown ${h}`);
  L.deployment = f.deployment;
  L.pieces = f.pieces.map(p => ({ id: p.id, cls: p.cls, cat: p.cat, parent: p.parent, link: p.link, h: p.h, height: p.height, traits: [...p.traits], poly: p.poly.map(([x, y]) => [r2(x), r2(y)]) }));
  L.objectives = f.objectives.map(o => ({ id: o.id, role: o.role, x: r2(o.x), y: r2(o.y), zone: o.zone, host: [...o.host] }));
  n14++;
}
if (!BASE_JSON) console.log(`applied the Event Companion v1.4 layouts: ${n14} replaced`);

const deployments = {};
for (const f of readdirSync(join(ROOT, 'deployment_zones')).filter(f => f.endsWith('.json'))) {
  const j = rd(join(ROOT, 'deployment_zones', f));
  // 11th edition only: the official 40kdc 11e geometry. Skip legacy files that
  // reuse an 11e id (crucible_of_battle_new.json, "stepped zones", is not 11e
  // and used to overwrite the real Crucible of Battle).
  if (!/40kdc 11e dataset/.test(j.description ?? '')) { console.log(`skipping non-11e deployment file ${f}`); continue; }
  deployments[j.id] = {
    name: j.name,
    zones: j.zones.map(z => ({ player: z.player, poly: z.poly.map(p => [r2(p.x), r2(p.y)]) })),
    // each player's territory (their half of the battlefield, 11e)
    territories: (j.territories ?? []).map(t => ({ player: t.player, poly: t.poly.map(p => [r2(p.x), r2(p.y)]) })),
  };
}

const missions = Object.fromEntries(arr(rd(join(ROOT, 'data', '40kdc', 'missions.json'))).map(m => [m.id, m.name]));
const matchups = arr(rd(join(ROOT, 'data', '40kdc', 'missionMatchups.json'))).map(m => ({
  id: m.id, mine: m.disposition, theirs: m.opponent_disposition, mission: missions[m.mission_id] ?? m.mission_id,
}));
const dispositions = arr(rd(join(ROOT, 'data', '40kdc', 'forceDispositions.json'))).map(d => ({ id: d.id, name: d.name }));

if (V12_JSON) {
  writeFileSync(V12_JSON, JSON.stringify({ LAYOUTS: v12, DEPLOYMENTS: deployments, MATCHUPS: matchups }));
  console.log(`wrote the layouts with the v1.2 corrections only -> ${V12_JSON} (${OUT} not written)`);
  process.exit(0);
}

if (BASE_JSON) {
  writeFileSync(BASE_JSON, JSON.stringify({ LAYOUTS: base, DEPLOYMENTS: deployments, MATCHUPS: matchups }));
  console.log(`wrote the uncorrected layouts -> ${BASE_JSON} (${OUT} not written)`);
  process.exit(0);
}

writeFileSync(OUT, `// GENERATED by server/tools/gen-calc-terrain.mjs from 40k/terrain_layouts,
// 40k/deployment_zones and 40k/data/40kdc (official 11e GW layouts), with every layout's geometry (pieces,
// objective hosts) rebuilt from the Event Companion v1.2 cards: server/tools/data/terrain-11e-pdf-layouts.json, and the
// layouts Event Companion v1.4 replaced taken whole from its cards: server/tools/data/terrain-11e-v14-layouts.json. Do not edit.
// Board: 44" x 60" portrait, inches, origin top-left.
export const BOARD = { w: 44, h: 60 };
export const LAYOUTS = ${JSON.stringify(layouts)};
export const DEPLOYMENTS = ${JSON.stringify(deployments)};
export const MATCHUPS = ${JSON.stringify(matchups)};
export const DISPOSITIONS = ${JSON.stringify(dispositions)};
`);
console.log(`wrote ${layouts.length} layouts, ${Object.keys(deployments).length} deployments, ${matchups.length} matchups -> ${OUT}`);
