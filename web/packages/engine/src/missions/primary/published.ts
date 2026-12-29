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
import { objectiveById, stateObjectives } from '../objectives.ts';
import { MM } from '../state.ts';
import { arrOf, dictOf, gdIntOf, get, isAlive, stateTerrainPieces, truthy } from '../util.ts';
import type { Dict } from '../util.ts';
import {
  activePlayer,
  battleRound,
  controllerOf,
  eqInt,
  isHomeObjective11e,
  mmView,
  objectiveInEnemyTerritory11e,
  playerModelInTerrain11e,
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
    default:
      return [];
  }
}

const VP: { readonly [check: string]: number } = { sabotage: 3, vanguard: 4, gather_intel: 7, secure_asset: 4, surveil: 4 };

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
  switch (check) {
    case 'sabotage':
    case 'secure_asset':
    case 'gather_intel':
      return unitControlsObjective(ctx, state, unitId, player, target);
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
  if (check === 'surveil') return !surveilPays(state, player) && !shielded(state, target) ? VP.surveil : 0;
  const bonus = check === 'sabotage' && objectivesInRange(state, unitId).some((id) => objectiveInEnemyTerritory11e(state, id, player)) ? 2 : 0;
  return (VP[check] ?? 0) + bonus;
}

/** The unit started the action on `target`: remembered until the end of the turn (`complete`: it completes at once). */
export function noteActionStarted(w: MmWork, check: string, unitId: string, player: number, target: string): void {
  const st = w.pst(player);
  st.action_targets = { ...dictOf(get(st, 'action_targets', {})), [unitId]: target };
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
    const at: Dict = {};
    for (const id of gdIntOf(pk) === player ? Object.keys(unitsOf(w.state)) : []) {
      if (gdIntOf(get(unitsOf(w.state)[id], 'owner', 0)) !== 3 - player || !unitOnBattlefield11e(w.state, id)) continue;
      const on = objectivesInRange(w.state, id);
      if (on.length > 0) at[id] = on;
    }
    st.enemies_on_objectives_at_turn_start = at;
  }
  w.log(`11e turn start P${player} \u2014 units on objectives noted`);
}

/** "started the turn within range of": a destroyed enemy unit that did, of these objectives (null: a game without the note). */
export function startedOnObjective(v: MmRead, player: number, destroyed: readonly string[], objectives: readonly string[]): boolean | null {
  const at = get<unknown>(dictOf(get(v.d.primary_state_11e, String(player), {})), 'enemies_on_objectives_at_turn_start', null);
  if (at === null) return null;
  return destroyed.some((id) => arrOf(get(at, id, [])).some((o) => objectives.includes(str(o))));
}

// ------------------------------------------------------------ what happens during the turn

const setPst = (player: number, key: string, value: unknown): Change => ({ op: 'set', path: `${MM}.primary_state_11e.${player}.${key}`, value });

/**
 * Purge and Secure: "destroyed this turn by a friendly unit that was within range of one or more objectives". Called when
 * `unitId` is found destroyed by `destroyerId`, which stands where it made the attack.
 */
export function noteDestroyedBy(state: State, unitId: string, destroyerId: string): Change[] {
  if (destroyerId === '' || !publishedMissions(state)) return [];
  const owner = gdIntOf(get(dictOf(get(unitsOf(state), destroyerId, {})), 'owner', 0));
  if (owner !== activePlayer(state) || gdIntOf(get(dictOf(get(unitsOf(state), unitId, {})), 'owner', 0)) !== 3 - owner) return [];
  const card = dictOf(get(mmView(state).d.player_primary_missions, String(owner), {}));
  if (get<unknown>(card, 'id', '') !== 'purge_and_secure' || truthy(get(pstOf(state, owner), 'destroyed_from_objective_this_turn', false))) return [];
  return objectivesInRange(state, destroyerId).length === 0 ? [] : [setPst(owner, 'destroyed_from_objective_this_turn', true)];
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
  const scouts = [1, 2].filter((p) => get<unknown>(dictOf(get(mmView(state).d.player_primary_missions, String(p), {})), 'id', '') === 'surveil_the_foe' && arrOf(get(pstOf(state, 3 - p), 'decoyed', [])).length > 0);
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
