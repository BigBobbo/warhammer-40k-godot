// The primary missions as the published cards score them (Warhammer Event Companion v1.4, Primary Mission deck), for
// games that play GODOT DEFECT MISSION-CARDS fixed. Godot stood in for the cards' actions (it paid for merely standing on
// an objective when nobody took the action, and never paid for Surveil the Foe) and misread three scoring lines. A fixed
// game gets the cards below when its dispositions are drawn, and their actions (16.01) are the only way to score them:
//
//   Determined Acquisition  2VP once for any newly controlled objective; neither line counts the home objective
//   Purge and Secure        a kill also counts when the destroying unit was within range of an objective
//   Secure Asset            4VP only for the Secure Asset action
//   Surveil the Foe         the Surveil the Foe action; ending a move at a marked objective takes the markers off at once
//   Sabotage                only the Sabotage action, paid per unit; the unit must control its objective
//   Vanguard Operation      only the Vanguard Operation action
//   Gather Intel            only the Extract Intelligence action, on any objective but your own home
//   Triangulation           only the Triangulate action (from round 2), never by merely controlling an objective
//   Smoke and Mirrors       only the Decoy action; objectives count while they are decoyed, also at the end of the battle
//   Vital Link              only the Maintain Control action places an operation marker
//   Extract Relic, Locate and Deny   only the Sensor Sweep action removes a marker, which its player picks
//   Death Trap              the Booby Trap action, at once; a kill pays for where the destroyed unit started the turn
//   Consecrate              the units that destroyed a unit consecrate what they are within range of; no control needed
//   Delaying Action         a central and an expansion objective; no home objective counts, the opponent's included
//   Punishment              units that destroyed a friendly unit last turn may be condemned; one at least
//
// "Destroyed this turn" is this turn's, not this battle round's, and an Attached unit is destroyed once, with its last
// model (19.02): every card that counts destroyed units reads it from destroyedRoots below.

import type { Change } from '../../core/diff.ts';
import type { EngineContext, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { str } from '../../compat/format.ts';
import { godotDefectOn } from '../../engine/defects.ts';
import { attachedUnitComponentIds, attachedUnitTargetId } from '../../rules/attached.ts';
import { isTargetWithinRangeInches } from '../../rules/engagement.ts';
import { boardTargetingMemo } from '../../rules/targeting-memo-cache.ts';
import { checkTargetVisibilityCore } from '../../rules/visibility.ts';
import { Phase } from '../../state/schema.ts';
import { areaInTerritory, areaObjective, officialAreas, unitsWithinArea, unitWithinArea } from '../areas.ts';
import { modelInRangeOfHosts, objectiveHostAreas11e, objectivePosPx } from '../objectiveRange.ts';
import { unitOcInRange } from '../oc.ts';
import { objectiveById, objectiveIdsByDesignation, stateObjectives } from '../objectives.ts';
import { MM } from '../state.ts';
import { arrOf, dictOf, gdIntOf, get, hasAliveModel, isAlive, posPx, stateTerrainPieces, truthy } from '../util.ts';
import type { Dict } from '../util.ts';
import {
  activePlayer,
  battleRound,
  boobyTrapCandidates11e,
  centralObjectiveIds11e,
  controllerOf,
  eqInt,
  featurePoly,
  homeObjectiveId11e,
  isHomeObjective11e,
  mmView,
  objectiveInEnemyTerritory11e,
  playerModelInTerrain11e,
  terrainContainsObjective11e,
  terrainFeatures,
  unitOnBattlefield11e,
  unitsOf,
  unitTerrainAreaInEnemyTerritory11e,
} from './helpers.ts';
import type { MmRead } from './helpers.ts';
import type { MmWork } from './state.ts';

/** GODOT DEFECT MISSION-CARDS: does this game score the missions as published? */
export const publishedMissions = (state: unknown): boolean => !godotDefectOn(state, 'MISSION-CARDS');

/** The rules that differ from Godot's cards, by card id: the replaced rules, in the card's order. */
const PUBLISHED: { readonly [id: string]: { readonly rules: (old: Dict[]) => Dict[]; readonly text?: string } } = {
  determined_acquisition: {
    rules: () => [
      { when: 'eot', type: 'hold_new', vp: 2, exclude_home: true },
      { when: 'command', type: 'per_objective', vp_per: 3, exclude_home: true, rounds: [2, 5] },
      { when: 'command', type: 'per_objective', vp_per: 3, exclude_home: true, zone: 'enemy_territory', rounds: [2, 5] },
    ],
    text: "Take-and-Hold against Disruption. End of turn pays once when you control at least one objective that you did not control at the start of the turn (your home objective never counts). From the second battle round, each non-home objective you control pays at the end of your Command phase, and pays again if it is within the opponent's territory.",
  },
  purge_and_secure: { rules: (old) => [old[0], { when: 'eot', type: 'destroyed_from_objective', vp: 3, exclusive_group: 'purge_kill' }, ...old.slice(1)] },
  secure_asset: { rules: (old) => [{ when: 'eot', type: 'asset_secured', vp: 4 }, ...old.slice(1)] },
  surveil_the_foe: { rules: (old) => [{ when: 'eot', type: 'surveilled', vp: 4 }, ...old.slice(1)] },
  sabotage: { rules: (old) => [{ when: 'eot', type: 'sabotage_per_unit', vp_per: 3, enemy_territory_bonus: 2 }, ...old.slice(1)] },
  vanguard_operation: { rules: (old) => [{ when: 'eot', type: 'vanguard_completed', vp: 4 }, ...old.slice(1)] },
  gather_intel: { rules: (old) => old.map((r) => (r.type === 'intel_tokens_placed' ? { ...r, type: 'intel_completed' } : r)) },
  delaying_action: { rules: (old) => old.map((r) => (r.type === 'hold_central_plus_nml' ? { ...r, type: 'hold_central_plus_expansion' } : r.type === 'hold_min' ? { ...r, zone: 'nml' } : r)) },
};

/** The card as published (the generated card itself for the ones Godot scores right). */
export function publishedCard(card: Dict): Dict {
  const p = PUBLISHED[str(get(card, 'id', ''))];
  if (p === undefined) return card;
  const { approximate: _a, ...rest } = structuredClone(card);
  const rules = p.rules(arrOf(rest.rules) as Dict[]).map((r) => {
    const { approximate: _r, ...rule } = r;
    return rule;
  });
  return { ...rest, rules, ...(p.text === undefined ? {} : { text: p.text }) };
}

// ------------------------------------------------------------ units as the cards count them (19.01: an Attached unit is one)

/** The unit's ids: itself and what is attached to it (whichever of them is named). */
export function groupIds(state: State, unitId: string): string[] {
  return attachedUnitComponentIds(attachedUnitTargetId(unitId, state), state).map(str);
}

/** The objectives the unit is within range of (14.02), nearest centre order as the board lists them. */
export function objectivesInRange(state: State, unitId: string): string[] {
  const features = stateTerrainPieces(state);
  const models = groupIds(state, unitId).flatMap((id) => {
    const u = dictOf(get(unitsOf(state), id, {}));
    return (get<unknown>(u, 'embarked_in', null) ?? '') === '' ? arrOf(get(u, 'models', [])) : [];
  }).filter((m) => isAlive(m) && get<unknown>(m, 'position', null) !== null).map(dictOf);
  if (models.length === 0) return [];
  return stateObjectives(state).filter((o) => {
    const hosts = objectiveHostAreas11e(o, features);
    const at = objectivePosPx(o);
    return models.some((m) => modelInRangeOfHosts(m, at, hosts));
  }).map((o) => str(get(o, 'id', '')));
}

/** 14.02: the player controls the objective, and the unit is within range of it with OC to show for it. */
export function unitControlsObjective(ctx: EngineContext, state: State, unitId: string, player: number, objId: string): boolean {
  if (!eqInt(controllerOf(mmView(state), objId), player)) return false;
  const obj = objectiveById(state, objId);
  const hosts = objectiveHostAreas11e(obj, stateTerrainPieces(state));
  const units = unitsOf(state);
  return groupIds(state, unitId).some((id) => unitOcInRange(id, dictOf(units[id]), obj, hosts, units, ctx, state) > 0);
}

const pstOf = (state: State, player: number): Dict => dictOf(get(mmView(state).d.primary_state_11e, String(player), {}));

// ------------------------------------------------------------ the actions

export interface ActionTarget {
  id: string;
  label: string;
}

/** The objective as the board labels it: "obj_nml_2" is "NML 2". */
export const objectiveLabel = (objId: string): string => objId.replace(/^obj_/, '').replaceAll('_', ' ').toUpperCase();

/** The actions of the cards the web game adds to Godot's three. `effect` / `mission_check` as in actions.ts. */
export function publishedActionDefinitions(cardId: string, pk: string): Dict[] {
  const base = { starts: 'shooting', units: {}, player: gdIntOf(pk) };
  switch (cardId) {
    case 'sabotage':
      return [{ ...base, id: `mission_sabotage_p${pk}`, name: 'Sabotage', use_limit: '', completes: 'end_of_turn', effect: 'mission:sabotage', mission_check: 'sabotage', description: "Sabotage the objective this unit is within range of (not your home). Completes at the end of your turn if this unit controls it: 3 VP, +2 VP if it is within range of an objective in the opponent's territory. Each unit needs its own objective." }];
    case 'vanguard_operation':
      return [{ ...base, id: `mission_vanguard_p${pk}`, name: 'Vanguard Operation', use_limit: 'once_per_turn', completes: 'end_of_turn', effect: 'mission:vanguard', mission_check: 'vanguard', description: "Operate from a terrain area in your opponent's territory. Completes at the end of your turn if no enemy units are within that area: 4 VP. Once per turn." }];
    case 'gather_intel':
      return [{ ...base, id: `mission_extract_intel_p${pk}`, name: 'Extract Intelligence', use_limit: '', completes: 'end_of_turn', effect: 'mission:gather_intel', mission_check: 'gather_intel', description: 'Extract intelligence at the objective this unit is within range of (from Round 2; not your home, and none you have marked already). Completes at the end of your turn if this unit controls it: 7 VP and one of your markers. Each unit needs its own objective.' }];
    case 'secure_asset':
      return [{ ...base, id: `mission_secure_asset_p${pk}`, name: 'Secure Asset', use_limit: 'once_per_turn', completes: 'end_of_turn', effect: 'mission:secure_asset', mission_check: 'secure_asset', description: 'Secure the asset at the objective this unit is within range of (not your home). Completes at the end of your turn if this unit controls it: 4 VP. Once per turn.' }];
    case 'surveil_the_foe':
      return [{ ...base, id: `mission_surveil_p${pk}`, name: 'Surveil the Foe', use_limit: '', completes: 'immediately', effect: 'mission:surveil', mission_check: 'surveil', description: 'Surveil one enemy unit within 18" that this unit can see. Completes at once: 4 VP at the end of your turn, unless every unit you surveilled is within range of an objective with an operation marker.' }];
    case 'triangulation':
      return [{ ...base, id: `mission_triangulate_p${pk}`, name: 'Triangulate', use_limit: 'once_per_turn', completes: 'end_of_turn', effect: 'mission:triangulate', mission_check: 'triangulate', description: 'Triangulate the objective this unit is within range of (from Round 2; not your home). Completes at the end of your turn if this unit controls it. Your triangulated objectives score at the end of each of your turns: 3 VP for one, 6 for two, 10 for three or more. Once per turn.' }];
    case 'smoke_and_mirrors':
      return [{ ...base, id: `mission_decoy_p${pk}`, name: 'Decoy', use_limit: '', completes: 'end_of_turn', effect: 'mission:decoy', mission_check: 'decoy', description: "Decoy the objective this unit is within range of (not your home, and none that is decoyed). Completes at the end of your turn if this unit controls it. Every decoyed objective scores 2 VP at the end of each of your turns, +2 VP in the opponent's territory. Each unit needs its own objective." }];
    case 'vital_link':
      return [{ ...base, id: `mission_maintain_control_p${pk}`, name: 'Maintain Control', use_limit: 'once_per_turn', completes: 'end_of_turn', effect: 'mission:maintain_control', mission_check: 'maintain_control', description: 'Place one of your operation markers at the central objective this unit is within range of. Completes at the end of your turn if this unit controls it: +1 VP at the end of each of your turns while you control that objective. Once per turn.' }];
    case 'extract_relic':
    case 'locate_and_deny':
      return [{ ...base, id: `mission_sensor_sweep_p${pk}`, name: 'Sensor Sweep', use_limit: 'once_per_turn', completes: 'end_of_turn', effect: 'mission:sensor_sweep', mission_check: 'sensor_sweep', description: `Sweep from the central objective this unit is within range of. Completes at the end of your turn if this unit controls it: remove one operation marker of your choice${cardId === 'extract_relic' ? ' and score 4 VP' : ''}. Once per turn, and not while only one marker is left.` }];
    case 'death_trap':
      return [{ ...base, id: `mission_booby_trap_p${pk}`, name: 'Booby Trap', use_limit: '', completes: 'immediately', effect: 'mission:booby_trap', mission_check: 'booby_trap', description: 'Trap the terrain area this unit is within: one with an objective (not your home), or any that is not within your deployment zone. Completes at once: 2 VP at the end of this turn, 5 VP if the area is an objective. Each area can be trapped once.' }];
    default:
      return [];
  }
}

const VP: { readonly [check: string]: number } = { sabotage: 3, vanguard: 4, gather_intel: 7, secure_asset: 4, surveil: 4, decoy: 2, maintain_control: 1 };

/** The actions that complete at the end of the turn "if your unit controls that objective". */
const NEEDS_CONTROL: readonly string[] = ['sabotage', 'secure_asset', 'gather_intel', 'triangulate', 'decoy', 'maintain_control', 'sensor_sweep'];

const relicMarkers = (state: State): string[] => arrOf(mmView(state).d.relic_markers_11e).map(str);
const cardIdOf = (state: State, player: number): string => str(get(dictOf(get(mmView(state).d.player_primary_missions, String(player), {})), 'id', ''));

/** Death Trap: is the trapped area an objective? */
export function trappedObjective(state: State, areaId: string): boolean | null {
  const area = officialAreas(state)?.find((a) => a.id === areaId);
  return area === undefined ? null : areaObjective(state, area) !== null;
}

/** What the unit may name for the action now; empty: it cannot start it. (01.04: any part of a model counts.) */
export function actionTargets(ctx: EngineContext, state: State, check: string, unitId: string, player: number): ActionTarget[] {
  const st = pstOf(state, player);
  const taken = Object.values(dictOf(get(st, 'action_targets', {}))).map(str);
  const objectives = (free: (id: string) => boolean): ActionTarget[] =>
    objectivesInRange(state, unitId).filter((id) => !isHomeObjective11e(state, id, player) && free(id)).map((id) => ({ id, label: objectiveLabel(id) }));
  switch (check) {
    case 'sabotage':
      return objectives((id) => !taken.includes(id));
    case 'secure_asset':
      return objectives(() => true);
    case 'gather_intel':
      return battleRound(state) < 2 ? [] : objectives((id) => !taken.includes(id) && !arrOf(get(st, 'intel_tokens', [])).includes(id));
    case 'triangulate':
      return battleRound(state) < 2 ? [] : objectives((id) => !arrOf(get(st, 'triangulated', [])).includes(id));
    case 'decoy':
      return objectives((id) => !taken.includes(id) && !arrOf(get(st, 'decoyed', [])).includes(id));
    case 'maintain_control':
    case 'sensor_sweep': {
      if (check === 'sensor_sweep' && relicMarkers(state).length <= 1) return [];
      const centrals = centralObjectiveIds11e(state);
      return objectivesInRange(state, unitId).filter((id) => centrals.includes(id)).map((id) => ({ id, label: objectiveLabel(id) }));
    }
    case 'booby_trap': {
      const ids = groupIds(state, unitId);
      return boobyTrapCandidates11e(mmView(state), player).filter((a) => a.units.some((u) => ids.includes(u))).map((a) => ({ id: a.id, label: a.label.replace(/ \(\d+ VP\)$/, '') }));
    }
    case 'vanguard': {
      const areas = officialAreas(state);
      if (areas === null) {
        const id = unitTerrainAreaInEnemyTerritory11e(state, unitId, player);
        return id === '' ? [] : [{ id, label: 'this terrain area' }];
      }
      const units = groupIds(state, unitId).map((id) => dictOf(unitsOf(state)[id]));
      return areas.filter((a) => areaInTerritory(state, a, 3 - player) && units.some((u) => unitWithinArea(u, a)))
        .map((a) => ({ id: a.id, label: areaObjective(state, a) === null ? 'this terrain area' : objectiveLabel(str(areaObjective(state, a)!.id)) }));
    }
    case 'surveil': {
      const seen = arrOf(get(st, 'surveilled_this_turn', [])).map(str);
      const units = unitsOf(state);
      const deps = { memo: boardTargetingMemo(state), env: { ctx, state } };
      const mine = groupIds(state, unitId).filter((id) => unitOnBattlefield11e(state, id)).map((id) => dictOf(units[id]));
      const out: ActionTarget[] = [];
      for (const id of Object.keys(units)) {
        const foe = dictOf(units[id]);
        if (gdIntOf(get(foe, 'owner', 0)) !== 3 - player || seen.includes(id) || attachedUnitTargetId(id, state) !== id || !unitOnBattlefield11e(state, id)) continue;
        const theirs = groupIds(state, id).filter((x) => unitOnBattlefield11e(state, x)).map((x) => dictOf(units[x]));
        if (!mine.some((a) => theirs.some((t) => isTargetWithinRangeInches(a, t, 18)))) continue;
        if (!mine.some((a) => theirs.some((t) => checkTargetVisibilityCore(a, t, 999, false, '', state, deps).visible))) continue;
        const meta = dictOf(get(foe, 'meta', {}));
        out.push({ id, label: str(get(meta, 'display_name', get(meta, 'name', id))) });
      }
      return out;
    }
    default:
      return [];
  }
}

/** 16.01 COMPLETES: would the action the unit started on `target` complete if the turn ended now? */
export function actionCompletes(ctx: EngineContext, state: State, check: string, unitId: string, player: number, target: string): boolean {
  if (!groupIds(state, unitId).some((id) => unitOnBattlefield11e(state, id))) return false;
  if (NEEDS_CONTROL.includes(check)) return unitControlsObjective(ctx, state, unitId, player, target);
  switch (check) {
    case 'vanguard': {
      const area = officialAreas(state)?.find((a) => a.id === target);
      if (area !== undefined) return unitsWithinArea(state, 3 - player, area).length === 0;
      const feature = terrainFeatures(state).find((f) => get<unknown>(f, 'id', '') === target);
      return feature !== undefined && !playerModelInTerrain11e(state, 3 - player, feature);
    }
    default:
      return true;
  }
}

/** The VP the action earns if it completes, for whoever has to choose (the AIs, the button labels). 0: it adds nothing now. */
export function actionVp(state: State, check: string, unitId: string, player: number, target: string): number {
  switch (check) {
    case 'surveil':
      return !surveilPays(state, player) && !shielded(state, target) ? VP.surveil : 0;
    case 'triangulate': {
      const n = arrOf(get(pstOf(state, player), 'triangulated', [])).length;
      return tier(n + 1) - tier(n);
    }
    case 'decoy':
      return VP.decoy + (objectiveInEnemyTerritory11e(state, target, player) ? 2 : 0);
    case 'booby_trap':
      return (trappedObjective(state, target) ?? terrainContainsObjective11e(state, target)) ? 5 : 2;
    case 'sensor_sweep': {
      const last = relicMarkers(state).length === 2 && relicMarkers(state).some((id) => markerStanding(state, id, player) === 2);
      return (cardIdOf(state, player) === 'extract_relic' ? 4 : 0) + (last ? 4 : 0);
    }
    default: {
      const bonus = check === 'sabotage' && objectivesInRange(state, unitId).some((id) => objectiveInEnemyTerritory11e(state, id, player)) ? 2 : 0;
      return (VP[check] ?? 0) + bonus;
    }
  }
}

const tier = (n: number): number => (n >= 3 ? 10 : n === 2 ? 6 : n === 1 ? 3 : 0);

/** What the action goes on earning in each later turn, on top of actionVp: its marker stays on the battlefield. */
export function actionVpLater(state: State, check: string, unitId: string, player: number, target: string): number {
  if (['triangulate', 'decoy', 'maintain_control'].includes(check)) return actionVp(state, check, unitId, player, target);
  return check === 'sensor_sweep' && relicMarkers(state).length > 1 ? 1 : 0;
}

/** Who stands in the marker's terrain area: 2 only the player, -2 only the opponent, 0 nobody or both. */
function markerStanding(state: State, markerId: string, player: number): number {
  const feature = terrainFeatures(state).find((x) => get<unknown>(x, 'id', '') === markerId);
  if (feature === undefined) return 0;
  return (playerModelInTerrain11e(state, player, feature) ? 2 : 0) - (playerModelInTerrain11e(state, 3 - player, feature) ? 2 : 0);
}

/**
 * Sensor Sweep: the operation markers from the one the player would rather lose first to the one worth keeping: the last
 * marker pays whoever stands alone in its terrain area, so the opponent's areas go first, then the ones far from home.
 */
export function markersToSweep(state: State, player: number): string[] {
  const at = (id: string): { x: number; y: number } | null => posPx(get(objectiveById(state, id), 'position', null));
  const mine = at(homeObjectiveId11e(state, player));
  const theirs = at(homeObjectiveId11e(state, 3 - player));
  const keep = (id: string): number => {
    const poly = featurePoly(terrainFeatures(state).find((x) => get<unknown>(x, 'id', '') === id) ?? {});
    if (poly.length === 0 || mine === null || theirs === null) return markerStanding(state, id, player);
    const c = { x: poly.reduce((s, p) => s + p.x, 0) / poly.length, y: poly.reduce((s, p) => s + p.y, 0) / poly.length };
    const lead = Math.hypot(c.x - theirs.x, c.y - theirs.y) - Math.hypot(c.x - mine.x, c.y - mine.y);
    return markerStanding(state, id, player) + lead / Math.max(1, Math.hypot(mine.x - theirs.x, mine.y - theirs.y));
  };
  return relicMarkers(state).map((id) => ({ id, k: keep(id) })).sort((a, b) => a.k - b.k || (a.id < b.id ? -1 : 1)).map((x) => x.id);
}

/** The player's unit that is performing the Sensor Sweep, if it would complete as things stand. */
export function sweepingUnit(ctx: EngineContext | null, state: State, player: number): string {
  if (ctx === null) return '';
  const targets = dictOf(get(pstOf(state, player), 'action_targets', {}));
  return Object.keys(targets).find((id) => str(get(dictOf(get(dictOf(get(unitsOf(state), id, {})), 'flags', {})), 'performing_action', '')) === `mission_sensor_sweep_p${player}`
    && !truthy(get(dictOf(get(dictOf(unitsOf(state)[id]), 'flags', {})), 'battle_shocked', false)) && actionCompletes(ctx, state, 'sensor_sweep', id, player, str(targets[id]))) ?? '';
}

// ------------------------------------------------------------ Consecrate

/** Each consecration unit and the objectives it may consecrate now: within range, not the home, not consecrated. */
function consecrators(state: State, player: number, st: Dict): [string, string[]][] {
  const done = arrOf(get(st, 'consecrated', []));
  return arrOf(get(st, 'consecration_units', [])).map(str)
    .map((id): [string, string[]] => [id, objectivesInRange(state, livingHead(state, id)).filter((o) => !isHomeObjective11e(state, o, player) && !done.includes(o))])
    .filter(([, objs]) => objs.length > 0);
}

/** Which unit consecrates which of `wanted` (each unit one, 16.01-free): as many as there can be, the first ones first. */
export function consecrationPlan(state: State, player: number, wanted: readonly string[] | null = null, st: Dict = pstOf(state, player)): Map<string, string> {
  const who = consecrators(state, player, st);
  const foeHome = homeObjectiveId11e(state, 3 - player);
  const all = [...new Set(who.flatMap(([, objs]) => objs))].sort((a, b) => Number(b === foeHome) - Number(a === foeHome));
  const by = new Map<string, string>();
  const place = (obj: string, seen: Set<string>): boolean => {
    for (const [unit, objs] of who) {
      if (seen.has(unit) || !objs.includes(obj)) continue;
      seen.add(unit);
      const other = [...by].find(([, u]) => u === unit)?.[0];
      if (other !== undefined && !place(other, seen)) continue;
      by.set(obj, unit);
      return true;
    }
    return false;
  };
  for (const obj of wanted ?? all) place(obj, new Set());
  return by;
}

/** Every objective some consecration unit may consecrate now. */
export function consecrationTargets(state: State, player: number, st: Dict = pstOf(state, player)): string[] {
  return [...new Set(consecrators(state, player, st).flatMap(([, objs]) => objs))];
}

export function consecrate(w: MmWork, player: number, wanted: readonly string[] | null): string[] {
  const st = w.pst(player);
  const plan = consecrationPlan(w.state, player, wanted, st);
  for (const [obj, unit] of plan) {
    st.consecrated = [...arrOf(get(st, 'consecrated', [])), obj];
    st.consecration_units = arrOf(get(st, 'consecration_units', [])).filter((id) => str(id) !== unit);
    w.log(`11e Consecrated ${obj} by ${unit} (P${player})`);
  }
  return [...plan.keys()];
}

/** The unit started the action on `target`: remembered until the end of the turn. Surveil the Foe completes at once. */
export function noteActionStarted(w: MmWork, check: string, unitId: string, player: number, target: string): void {
  const st = w.pst(player);
  st.action_targets = { ...dictOf(get(st, 'action_targets', {})), [unitId]: target };
  if (check === 'booby_trap') {
    st.trapped = [...arrOf(get(st, 'trapped', [])), target];
    st.trapped_this_turn = [...arrOf(get(st, 'trapped_this_turn', [])), target];
    w.log(`11e Booby Trapped ${target} by ${unitId} (P${player})`);
    return;
  }
  if (check !== 'surveil') return;
  st.surveilled_this_turn = [...arrOf(get(st, 'surveilled_this_turn', [])), target];
  w.log(`11e Surveil the Foe: ${unitId} surveilled ${target} (P${player})`);
}

/** EFFECT of an action that completed at the end of the turn. */
export function applyActionEffect(w: MmWork, check: string, unitId: string, player: number): void {
  const st = w.pst(player);
  const target = str(get(dictOf(get(st, 'action_targets', {})), unitId, ''));
  switch (check) {
    case 'sabotage':
      st.sabotaged_this_turn = [...arrOf(get(st, 'sabotaged_this_turn', [])), target];
      st.saboteurs_this_turn = [...arrOf(get(st, 'saboteurs_this_turn', [])), unitId];
      break;
    case 'secure_asset':
      st.asset_secured_this_turn = true;
      break;
    case 'vanguard':
      st.vanguard_completed_this_turn = true;
      break;
    case 'gather_intel':
      st.intel_tokens = [...arrOf(get(st, 'intel_tokens', [])), target];
      st.intel_units_this_turn = gdIntOf(get(st, 'intel_units_this_turn', 0)) + 1;
      break;
    case 'triangulate':
      st.triangulated = [...arrOf(get(st, 'triangulated', [])), target];
      break;
    case 'decoy':
      for (const key of ['decoyed', 'decoyed_this_turn']) st[key] = [...arrOf(get(st, key, [])), target];
      break;
    case 'maintain_control': {
      st.operation_markers = gdIntOf(get(st, 'operation_markers', 0)) + 1;
      const at = dictOf(get(st, 'operation_markers_at', {}));
      st.operation_markers_at = { ...at, [target]: gdIntOf(get(at, target, 0)) + 1 };
      break;
    }
    case 'sensor_sweep': {
      const markers = arrOf(w.d.relic_markers_11e).map(str);
      if (markers.length <= 1) return;
      const chosen = str(get(st, 'sweep_marker', ''));
      const gone = markers.includes(chosen) ? chosen : markersToSweep(w.state, player)[0];
      w.d.relic_markers_11e = markers.filter((id) => id !== gone);
      w.d.relic_setup_prompt_pending = false;
      w.touch('relic_markers_11e', 'relic_setup_prompt_pending');
      st.sensor_swept_this_turn = true;
      w.log(`11e Sensor Sweep removed marker ${gone} (P${player}, ${markers.length - 1} left)`);
      break;
    }
    default:
      return;
  }
  w.log(`11e action ${check} completed at ${target} by ${unitId} (P${player})`);
}

// ------------------------------------------------------------ scoring

/** The objective has an operation marker within range: a decoyed objective (Smoke and Mirrors), or one of Gather Intel's. */
function marked(state: State, objId: string): boolean {
  return [1, 2].some((p) => arrOf(get(pstOf(state, p), 'decoyed', [])).includes(objId) || arrOf(get(pstOf(state, p), 'intel_tokens', [])).includes(objId));
}

const shielded = (state: State, unitId: string): boolean => objectivesInRange(state, unitId).some((id) => marked(state, id));

/** Surveil the Foe: "unless each of those units is within range of one or more objectives that have [markers]". */
export function surveilPays(state: State, player: number, st: Dict = pstOf(state, player)): boolean {
  return arrOf(get(st, 'surveilled_this_turn', [])).some((id) => !shielded(state, str(id)));
}

/** What a turn starts with: nothing done yet, and which enemy units stand on which objectives. */
export function startTurn(w: MmWork, player: number): void {
  for (const pk of Object.keys(dictOf(w.d.primary_state_11e))) {
    const st = w.pst(pk);
    st.action_targets = {};
    st.surveilled_this_turn = [];
    st.asset_secured_this_turn = false;
    st.saboteurs_this_turn = [];
    st.destroyed_from_objective_this_turn = false;
    st.sweep_marker = '';
    // the turn that just ended is "the previous turn" now
    const turn = `${battleRound(w.state)}|${player}`;
    if (get<unknown>(st, 'turn_noted', '') !== turn) {
      st.turn_noted = turn;
      st.lost_last_turn = destroyedRoots(w.state, gdIntOf(pk), st).length;
      st.slayers_last_turn = arrOf(get(st, 'slayers_this_turn', []));
      st.slayers_this_turn = [];
    }
    st.living_at_turn_start = [...new Set(Object.keys(unitsOf(w.state)).filter((id) => gdIntOf(get(unitsOf(w.state)[id], 'owner', 0)) === gdIntOf(pk) && hasAliveModel(dictOf(unitsOf(w.state)[id]))).map((id) => rootOf(w.state, id)))];
    const at: Dict = {};
    const within: Dict = {};
    const areas = gdIntOf(pk) === player && ['death_trap', 'search_and_scour'].includes(w.cardId(pk)) ? officialAreas(w.state) : null;
    for (const id of gdIntOf(pk) === player ? Object.keys(unitsOf(w.state)) : []) {
      if (gdIntOf(get(unitsOf(w.state)[id], 'owner', 0)) !== 3 - player || !unitOnBattlefield11e(w.state, id)) continue;
      const on = objectivesInRange(w.state, id);
      if (on.length > 0) at[id] = on;
      const inside = (areas ?? []).filter((a) => unitWithinArea(dictOf(unitsOf(w.state)[id]), a)).map((a) => a.id);
      if (inside.length > 0) within[id] = inside;
    }
    st.enemies_on_objectives_at_turn_start = at;
    if (areas === null) delete st.enemies_in_areas_at_turn_start;
    else st.enemies_in_areas_at_turn_start = within;
  }
  w.log(`11e turn start P${player} \u2014 units on objectives noted`);
}

/** "started the turn within range of": a destroyed enemy unit that did, of these objectives (null: a game without the note). */
export function startedOnObjective(v: MmRead, player: number, destroyed: readonly string[], objectives: readonly string[]): boolean | null {
  const at = get<unknown>(dictOf(get(v.d.primary_state_11e, String(player), {})), 'enemies_on_objectives_at_turn_start', null);
  if (at === null) return null;
  return destroyed.some((id) => arrOf(get(at, id, [])).some((o) => objectives.includes(str(o))));
}

/** "started the turn within a terrain area", trapped by now if the card says so (null: a game without the note). */
export function startedInArea(v: MmRead, player: number, destroyed: readonly string[], trappedOnly: boolean): boolean | null {
  const st = dictOf(get(v.d.primary_state_11e, String(player), {}));
  const at = get<unknown>(st, 'enemies_in_areas_at_turn_start', null);
  if (at === null) return null;
  return destroyed.some((id) => arrOf(get(at, id, [])).some((a) => !trappedOnly || arrOf(get(st, 'trapped', [])).includes(a)));
}

/** Delaying Action: "one or more central objectives and one or more expansion objectives". */
export function holdsCentralAndExpansion(v: MmRead, player: number): boolean {
  const held = (ids: readonly unknown[]): boolean => ids.some((id) => eqInt(controllerOf(v, str(id)), player));
  return held(centralObjectiveIds11e(v.state)) && held(objectiveIdsByDesignation(v.state, 'expansion'));
}

// ------------------------------------------------------------ units destroyed (19.02: an Attached unit with its last model)

/** The unit that stands for an Attached unit all battle long: its bodyguard, whether or not that still lives. */
export function rootOf(state: State, unitId: string): string {
  const units = unitsOf(state);
  const back = str(get(dictOf(get(units, unitId, {})), 'attached_to', null) ?? '');
  if (back !== '' && Object.hasOwn(units, back)) return back;
  return Object.keys(units).find((id) => id !== unitId && arrOf(get(dictOf(get(dictOf(units[id]), 'attachment_data', {})), 'attached_characters', [])).includes(unitId)) ?? unitId;
}

/** The units of the Attached unit `root` stands for, dead or alive. */
const members = (state: State, root: string): string[] => attachedUnitComponentIds(root, state).map(str);
const living = (state: State, id: string): boolean => hasAliveModel(dictOf(get(unitsOf(state), id, {})));
/** Who leads what is left of the unit (its bodyguard, else the first character alive). */
const livingHead = (state: State, root: string): string => members(state, root).find((id) => living(state, id)) ?? root;

/** The player's units destroyed since the turn began, one id for an Attached unit. */
export function destroyedRoots(state: State, owner: number, st: Dict = pstOf(state, owner)): string[] {
  return arrOf(get(st, 'living_at_turn_start', [])).map(str).filter((root) => !members(state, root).some((id) => living(state, id)));
}

/** The same units with everything that was attached to them. */
export const destroyedUnitIds = (state: State, owner: number): string[] => destroyedRoots(state, owner).flatMap((root) => members(state, root));

/** Enemy units destroyed this turn; null: a game without the note (Godot's round counter). */
export function killsThisTurnPublished(state: State, player: number): number | null {
  if (!publishedMissions(state) || get<unknown>(pstOf(state, 3 - player), 'living_at_turn_start', null) === null) return null;
  return destroyedRoots(state, 3 - player).length;
}

// ------------------------------------------------------------ Punishment

/** "on the battlefield and within range of objectives and/or that destroyed one or more friendly units in the previous turn". */
export function condemnable(state: State, player: number): { ids: string[]; max: number } {
  const units = unitsOf(state);
  const there = Object.keys(units).filter((id) => gdIntOf(get(units[id], 'owner', 0)) === 3 - player && attachedUnitTargetId(id, state) === id && unitOnBattlefield11e(state, id));
  const slayers = arrOf(get(pstOf(state, player), 'slayers_last_turn', [])).map(str);
  const ids = there.filter((id) => slayers.includes(rootOf(state, id)) || objectivesInRange(state, id).length > 0);
  // "If you cannot, select one enemy unit that is on the battlefield."
  return ids.length > 0 ? { ids, max: 3 } : { ids: there, max: 1 };
}

/** The condemned unit was on the battlefield when the turn began and nothing of it is now. */
export function condemnedGone(state: State, unitId: string, snapshot: Dict): boolean {
  const ids = members(state, rootOf(state, unitId));
  return ids.some((id) => Object.hasOwn(snapshot, id)) && !ids.some((id) => unitOnBattlefield11e(state, id));
}

// ------------------------------------------------------------ what happens during the turn

const setPst = (player: number, key: string, value: unknown): Change => ({ op: 'set', path: `${MM}.primary_state_11e.${player}.${key}`, value });

/**
 * Called when `unitId` is found destroyed by `destroyerId`, which stands where it made the attack.
 *  - Purge and Secure: "destroyed this turn by a friendly unit that was within range of one or more objectives";
 *  - Consecrate: "each time a friendly unit destroys a unit, that friendly unit becomes a consecration unit" (in any turn);
 *  - Punishment: the enemy units "that destroyed one or more friendly units in the previous turn".
 */
export function noteDestroyedBy(state: State, unitId: string, destroyerId: string): Change[] {
  if (destroyerId === '' || !publishedMissions(state)) return [];
  const owner = gdIntOf(get(dictOf(get(unitsOf(state), destroyerId, {})), 'owner', 0));
  if (gdIntOf(get(dictOf(get(unitsOf(state), unitId, {})), 'owner', 0)) !== 3 - owner) return [];
  if (members(state, rootOf(state, unitId)).some((id) => living(state, id))) return []; // 19.02: not before its last model
  const out: Change[] = [];
  const add = (player: number, key: string, id: string): void => {
    const known = arrOf(get(pstOf(state, player), key, [])).map(str);
    if (!known.includes(id)) out.push(setPst(player, key, [...known, id]));
  };
  if (cardIdOf(state, owner) === 'consecrate') add(owner, 'consecration_units', rootOf(state, destroyerId));
  if (cardIdOf(state, 3 - owner) === 'punishment') add(3 - owner, 'slayers_this_turn', rootOf(state, destroyerId));
  if (owner === activePlayer(state) && cardIdOf(state, owner) === 'purge_and_secure' && !truthy(get(pstOf(state, owner), 'destroyed_from_objective_this_turn', false))
    && objectivesInRange(state, destroyerId).length > 0) out.push(setPst(owner, 'destroyed_from_objective_this_turn', true));
  return out;
}

/** Movement-phase drags put the models down one by one: the move ends when it is confirmed. */
function stillMoving(state: State, unitId: string): boolean {
  if (Number(state.meta.phase) !== Phase.MOVEMENT) return false;
  const move = dictOf(get(dictOf(get(dictOf(get(dictOf(get(state, 'phase_state', {})), 'movement', {})), 'active_moves', {})), attachedUnitTargetId(unitId, state), {}));
  return Object.keys(move).length > 0 && !truthy(get(move, 'completed', false));
}

/**
 * After an action: the units whose move ended in it.
 *  - 16.01: a unit performing an action that moved (other than a pile-in or consolidation move) or left does not complete it.
 *  - Surveil the Foe: "each time a friendly unit ends a move within range of one objective that has any of your opponent's
 *    operation markers within range of it, remove those operation markers" (and, FAQ, the status they gave).
 */
export function onMovesEnded(ctx: EngineContext, state: State, tx: Tx): Change[] {
  if (!publishedMissions(state)) return [];
  const units = unitsOf(state);
  const busy = Object.keys(units).some((id) => str(get(dictOf(get(units[id], 'flags', {})), 'performing_action', '')) !== '');
  const scouts = [1, 2].filter((p) => cardIdOf(state, p) === 'surveil_the_foe' && arrOf(get(pstOf(state, 3 - p), 'decoyed', [])).length > 0);
  if (!busy && scouts.length === 0) return [];
  const moved = new Set<string>();
  const stayed = new Set<string>();
  for (const b of tx.batches) {
    for (const c of b.changes) {
      const parts = str(get(c, 'path', '')).split('.');
      if (parts[0] !== 'units') continue;
      if ((parts[2] === 'models' && parts[4] === 'position') || (parts[2] === 'flags' && parts[3] === 'moved' && get<unknown>(c, 'value', false) === true)) moved.add(parts[1]);
      if (parts[2] === 'flags' && parts[3] === 'remained_stationary' && get<unknown>(c, 'value', false) === true) stayed.add(parts[1]);
    }
  }
  const done = new Set([...moved].filter((id) => !stayed.has(id) && !stillMoving(state, id)).map((id) => attachedUnitTargetId(id, state)));
  const out: Change[] = [];
  const fight = Number(state.meta.phase) === Phase.FIGHT;
  for (const head of done) {
    const here = unitOnBattlefield11e(state, head);
    if (!(fight && here)) {
      for (const id of groupIds(state, head)) {
        if (str(get(dictOf(get(units[id], 'flags', {})), 'performing_action', '')) === '') continue;
        ctx.logger.debug(`MissionManager: 11e 16.01 \u2014 ${id} moved: its action does not complete`);
        out.push({ op: 'set', path: `units.${id}.flags.performing_action`, value: '' }, { op: 'set', path: `units.${id}.flags.action_failed`, value: true });
      }
    }
  }
  for (const p of scouts) {
    const st = pstOf(state, 3 - p);
    const reached = new Set([...done].filter((id) => gdIntOf(get(units[id], 'owner', 0)) === p).flatMap((id) => objectivesInRange(state, id)));
    const gone = arrOf(st.decoyed).map(str).filter((id) => reached.has(id));
    if (gone.length === 0) continue;
    ctx.logger.debug(`MissionManager: 11e Surveil the Foe \u2014 P${p} removed the markers at ${gone.join(', ')}`);
    for (const key of ['decoyed', 'decoyed_ever', 'decoyed_this_turn']) out.push(setPst(3 - p, key, arrOf(get(st, key, [])).filter((id) => !gone.includes(str(id)))));
  }
  return out;
}
