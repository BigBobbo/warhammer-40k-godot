// The terrain areas of the official boards (Warhammer Event Companion v1.4), as the mission cards use them.
//
// Godot reads every terrain piece on its own, by its centre, and takes a deployment zone for a territory. The cards of the
// official boards say more: bases joined by the open eye are "a single terrain area", and each player's territory is
// drawn. A model or an area is "within" something when any part of it is (01.04). These rules hold on boards that carry
// their own territories; every other board keeps Godot's reading.

import type { V } from '../compat/f32.ts';
import { baseOverlapsPolygonPx, whollyWithinPx } from '../geometry/polygon.ts';
import { stateObjectives } from './objectives.ts';
import { arrOf, dictOf, gdIntOf, geomModel, get, isAlive, isDict, polygonPx, posPx } from './util.ts';
import type { Dict } from './util.ts';
import { boardTerritoryPx, deploymentZonePolygonPx, polygonsOverlapPx } from './zones.ts';

export interface OfficialArea {
  /** The first base's id: the id the whole area goes by. */
  id: string;
  /** Every base of the area (more than one where the card joins them). */
  ids: string[];
  feature: Dict;
  polys: V[][];
}

/** Terrain never moves: one reading per terrain array. */
const cache = new WeakMap<object, OfficialArea[]>();

/** The board's terrain areas, or null on a board without the cards' own territories. */
export function officialAreas(state: Dict): OfficialArea[] | null {
  if (boardTerritoryPx(state, 1) === null) return null;
  const features = arrOf(get(dictOf(get(state, 'board', {})), 'terrain_features', []));
  const known = cache.get(features);
  if (known !== undefined) return known;
  const out = new Map<string, OfficialArea>();
  for (const f of features) {
    if (!isDict(f) || String(f.piece_class ?? '') !== 'area') continue;
    const id = String(f.id);
    const link = String(f.link_group ?? '');
    const key = link !== '' ? `link:${link}` : `id:${id}`;
    const poly = polygonPx(f.polygon);
    const joined = out.get(key);
    if (joined === undefined) out.set(key, { id, ids: [id], feature: f, polys: [poly] });
    else {
      joined.ids.push(id);
      joined.polys.push(poly);
    }
  }
  const areas = [...out.values()];
  cache.set(features, areas);
  return areas;
}

export function modelWithinArea(model: Dict, area: OfficialArea): boolean {
  const gm = geomModel(model);
  return area.polys.some((p) => baseOverlapsPolygonPx(gm, p));
}

/** The unit has a living model within the area. */
export function unitWithinArea(unit: Dict, area: OfficialArea): boolean {
  return arrOf(get(unit, 'models', [])).some((m) => isAlive(m) && get<unknown>(m, 'position', null) !== null && modelWithinArea(dictOf(m), area));
}

/** The player's units on the battlefield with a living model within the area. */
export function unitsWithinArea(state: Dict, player: number, area: OfficialArea): string[] {
  const units = dictOf(get(state, 'units', {}));
  return Object.keys(units).filter((id) => {
    const u = dictOf(units[id]);
    return gdIntOf(get(u, 'owner', 0)) === player && (get<unknown>(u, 'embarked_in', null) ?? '') === '' && unitWithinArea(u, area);
  });
}

function areaTouches(area: OfficialArea, zone: readonly V[] | null): boolean {
  return zone !== null && zone.length > 0 && area.polys.some((p) => polygonsOverlapPx(p, zone));
}

export function areaInTerritory(state: Dict, area: OfficialArea, player: number): boolean {
  return areaTouches(area, boardTerritoryPx(state, player));
}

export function areaInDeploymentZone(state: Dict, area: OfficialArea, player: number): boolean {
  return areaTouches(area, deploymentZonePolygonPx(state, player));
}

/** The objective whose terrain area this is, if any. */
export function areaObjective(state: Dict, area: OfficialArea): Dict | null {
  return stateObjectives(state).find((o) => arrOf(get(o, 'source_pieces', [])).some((id) => area.ids.includes(String(id)))) ?? null;
}

/** Every living model of the unit with its whole base inside the outline (01.04 "wholly within"). */
export function unitWhollyWithin(unit: Dict, outline: readonly V[]): boolean {
  const alive = arrOf(get(unit, 'models', [])).filter(isAlive).map(dictOf);
  return alive.length > 0 && alive.every((m) => {
    const p = posPx(get(m, 'position', null));
    return p !== null && whollyWithinPx(p, geomModel(m), Number(m.rotation ?? 0), outline);
  });
}
