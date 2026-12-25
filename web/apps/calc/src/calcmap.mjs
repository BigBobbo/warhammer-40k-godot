// The Board planner's map (battlefield, the table photo, deployment zones, terrain, objectives) drawn by the shared
// board renderer (one board, S4 / decision D1, .llm/one-board-plan.md): @w40k/board/svg-map renderMapSvg under the
// calc's theme, from the calc's own official Event Companion layout (terrain-11e), nested in the Board's inch-based
// SVG as a 44 x 60 <svg> (its viewBox in board px, 40 to the inch). Pure (no DOM).
//
// The map's BoardView is built here from the layout (no engine code in the calc's bundle); tests/calc-map.test.mjs
// checks it against the engine's own view of the same layout (enginegeo.mjs calcMapView) and the drawing against the
// calc's previous markup (calcMapSvgReference), element by element (x 40).

import { BOARD, DEPLOYMENTS, OBJECTIVE_RANGE } from '@w40k/geometry/board';
import { renderMapSvg } from '@w40k/board/svg-map';
import { photoLayer, MAP_OVER_PHOTO } from '@w40k/board/layers';

const PX = 40;
const f2 = (n) => Math.round(n * 100) / 100;
/** The objective marker (40 mm) and its open-ground range ring, as the calc drew them (inches, 2 decimals). */
const MARKER_R = 0.79;
const RING_R = f2(OBJECTIVE_RANGE);
const px = (p) => ({ x: p[0] * PX, y: p[1] * PX });

/** The layout's map as a @w40k/board BoardView (board px): zones, terrain, objectives; no units. */
export function calcMapBoardView(l, depId = l.deployment) {
  const dep = DEPLOYMENTS[depId];
  const centre = (poly) => ({ x: poly.reduce((a, q) => a + q[0], 0) / poly.length * PX, y: poly.reduce((a, q) => a + q[1], 0) / poly.length * PX });
  const box = (poly) => ({ x: (Math.max(...poly.map(q => q[0])) - Math.min(...poly.map(q => q[0]))) * PX, y: (Math.max(...poly.map(q => q[1])) - Math.min(...poly.map(q => q[1]))) * PX });
  return {
    widthPx: BOARD.w * PX,
    heightPx: BOARD.h * PX,
    zones: (dep?.zones ?? []).map(z => ({ player: z.player, points: z.poly.map(px) })),
    terrain: l.pieces.map(p => ({ id: p.id, type: 'ruins', category: p.cat ?? '', heightCategory: p.height ?? 'tall', points: p.poly.map(px), position: centre(p.poly), size: box(p.poly), walls: [], pieceClass: p.cls })),
    objectives: l.objectives.map(o => ({ id: o.id, x: o.x * PX, y: o.y * PX, markerR: MARKER_R * PX, controlR: RING_R * PX, zone: o.zone, controller: 0, contested: false, controllerName: '', temptingTarget: 0, lootObjective: 0, cardBadges: [], hosts: [...(o.host ?? [])] })),
    units: [],
    offBoard: [],
    meta: { round: 0, activePlayer: 0, phase: -1 },
  };
}

/**
 * The calc's look as a BoardTheme (board px: the calc's inch sizes x 40). `C`: the Board's palette; `featureFill(p)`:
 * a feature's colour by category; `zoneA`: the deployment zone (player 1 / 2) army A holds; `pieces`: the layout's.
 */
export function calcTheme({ C, featureFill, zoneA, pieces }) {
  const byId = new Map(pieces.map(p => [p.id, p]));
  return {
    battlefield: { fill: C.mat, stroke: C.edge, strokeWidth: 0.12 * PX },
    grid: false,
    mapGroupId: 'board-map',
    zone: (z) => {
      const side = zoneA === z.player ? 'A' : 'B';
      return { fill: C[side], fillOpacity: 0.13, stroke: C[side], strokeOpacity: 0.55, strokeWidth: 0.08 * PX };
    },
    terrain: (t) => {
      const p = byId.get(t.id) ?? {}, area = p.cls === 'area', tall = (p.h ?? 0) >= 5;
      return { fill: area ? C.area : featureFill(p), fillOpacity: area ? 1 : (tall ? 0.9 : 0.75), stroke: C.areaEdge, strokeWidth: 0.06 * PX, attrs: `data-cat="${area ? '' : (p.cat ?? '')}"` };
    },
    // hosted: the hosting area outlined; in the open: the 3.79" range; then the marker
    objective: (_o, hosts) => ({
      hostOutline: hosts.length ? { fill: 'none', stroke: C.objEdge, strokeWidth: 0.18 * PX, dash: `${0.7 * PX} ${0.4 * PX}` } : null,
      ring: hosts.length ? null : { fill: C.objRing, stroke: C.objEdge, strokeWidth: 0.08 * PX, r: RING_R * PX },
      marker: { fill: C.obj, stroke: C.objEdge, strokeWidth: 0.12 * PX, r: MARKER_R * PX },
    }),
  };
}

const cache = new Map();
/**
 * The map as a nested <svg> (x 0, y 0, 44 x 60 in the Board's inches). `photo`: { href, mode } (mode 'photo' | 'both' |
 * 'map'), or null: the map fades over it (MAP_OVER_PHOTO) and #board-map carries that opacity, as before. Cached per
 * layout, deployment, zones, photo and mode (the map is the same while the plan changes).
 */
export function calcMapSvg(l, { C, featureFill, zoneA, depId = l.deployment, photo = null }) {
  const mode = photo ? (photo.mode ?? 'both') : 'map';
  const key = `${l.id}|${depId}|${zoneA}|${mode}|${photo?.href ?? ''}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const layers = photo && mode !== 'map' ? [photoLayer({ url: photo.href, mode, board: BOARD })] : [];
  const svg = renderMapSvg(calcMapBoardView(l, depId), { width: BOARD.w, theme: calcTheme({ C, featureFill, zoneA, pieces: l.pieces }), mapOpacity: MAP_OVER_PHOTO[mode] ?? 1, layers });
  if (cache.size > 24) cache.clear();
  cache.set(key, svg);
  return svg;
}

/** The calc's own map markup before the shared renderer (boardview.mjs boardSvg, unchanged): the S4 gate's reference. */
export function calcMapSvgReference(l, { C, featureFill, zoneA, depId = l.deployment, photo = null }) {
  const dep = DEPLOYMENTS[depId];
  const parts = [];
  parts.push(`<rect x="0" y="0" width="${BOARD.w}" height="${BOARD.h}" fill="${C.mat}" stroke="${C.edge}" stroke-width="0.12"/>`);
  const photoMode = photo ? (photo.mode ?? 'both') : 'map';
  if (photo && photoMode !== 'map') parts.push(`<image id="board-photo" href="${photo.href}" x="0" y="0" width="${BOARD.w}" height="${BOARD.h}" preserveAspectRatio="none"/>`);
  parts.push(`<g id="board-map" opacity="${MAP_OVER_PHOTO[photoMode] ?? 1}">`);
  for (const z of dep?.zones ?? []) {
    const side = zoneA === z.player ? 'A' : 'B';
    parts.push(`<polygon points="${z.poly.map(p => p.join(',')).join(' ')}" fill="${C[side]}" fill-opacity="0.13" stroke="${C[side]}" stroke-opacity="0.55" stroke-width="0.08"/>`);
  }
  for (const p of l.pieces) {
    const tall = (p.h ?? 0) >= 5;
    parts.push(`<polygon points="${p.poly.map(q => q.join(',')).join(' ')}" fill="${p.cls === 'area' ? C.area : featureFill(p)}" fill-opacity="${p.cls === 'area' ? 1 : (tall ? 0.9 : 0.75)}" stroke="${C.areaEdge}" stroke-width="0.06" data-cat="${p.cls === 'area' ? '' : (p.cat ?? '')}"/>`);
  }
  for (const o of l.objectives) {
    const hosts = l.pieces.filter(p => o.host.includes(p.id) && p.cls === 'area');
    if (hosts.length) for (const h of hosts) parts.push(`<polygon points="${h.poly.map(q => q.join(',')).join(' ')}" fill="none" stroke="${C.objEdge}" stroke-width="0.18" stroke-dasharray="0.7 0.4"/>`);
    else parts.push(`<circle cx="${o.x}" cy="${o.y}" r="${f2(OBJECTIVE_RANGE)}" fill="${C.objRing}" stroke="${C.objEdge}" stroke-width="0.08"/>`);
    parts.push(`<circle cx="${o.x}" cy="${o.y}" r="0.79" fill="${C.obj}" stroke="${C.objEdge}" stroke-width="0.12"/>`);
  }
  parts.push('</g>');
  return parts.join('');
}
