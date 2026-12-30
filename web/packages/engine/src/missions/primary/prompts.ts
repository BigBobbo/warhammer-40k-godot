// 11e card-action player choice (autoloads/MissionManager.gd 2169-2597): the
// pending-decision queries (plain data; the labels are display strings the UI
// may show as-is), resolve / decline, the Punishment Condemn revision prompt
// and the Extract Relic / Locate and Deny marker set-up prompt, plus the
// board-badge / HUD-summary queries.
//
// Godot's queries read MissionManager's members; here they read
// `state.mission_manager` (a pure view) or, inside a resolve call, the
// working copy, so a resolve validates against the same enumeration Godot's
// does.

import type { EngineContext, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { str } from '../../compat/format.ts';
import { officialAreas } from '../areas.ts';
import { objectiveById, stateObjectives } from '../objectives.ts';
import { arrOf, dictOf, gdIntOf, get, truthy } from '../util.ts';
import type { Dict } from '../util.ts';
import {
  assignBoobyTrapUnits11e,
  battleRound,
  boobyTrapCandidates11e,
  centralObjectiveIds11e,
  controlledCentrals11e,
  operationMarkersAt11e,
  condemnEligibleUnits11e,
  controlledObjectives,
  controllerOf,
  eqInt,
  findKey,
  friendlyUnitInRangeOfObjective11e,
  gdCapitalize,
  inArr,
  isHomeObjective11e,
  killsThisTurn,
  mmView,
  relicEligibleFeatures11e,
  terrainAreaLabel11e,
  terrainFeatures,
  unitsOf,
} from './helpers.ts';
import type { MmRead } from './helpers.ts';
import { refreshCardActionVisuals11e, turnKey } from './lifecycle.ts';
import { condemnable, consecrate, consecrationPlan, consecrationTargets, markersToSweep, publishedMissions, sweepingUnit } from './published.ts';
import { MmWork, withMm } from './state.ts';

export interface CardActionTarget {
  id: string;
  label: string;
}

/** get_pending_card_action_11e's shape ({} when nothing is pending). */
export interface PendingCardAction {
  card_id: string;
  card_name: unknown;
  player: number;
  mode: 'single' | 'multi';
  action_name: string;
  description: string;
  help?: string;
  highlight_kind?: string;
  default_selected?: string[];
  max_picks?: number;
  /** What declining does, when that is not "no action". */
  skip_label?: string;
  targets: CardActionTarget[];
}

export interface PromptResult {
  success: boolean;
  error?: string;
  [key: string]: unknown;
}

function pstOf(v: MmRead, player: number | string): Dict {
  return dictOf(get(v.d.primary_state_11e, String(player), {}));
}

/** MissionManager._objective_target_entry_11e. */
export function objectiveTargetEntry11e(state: State, objId: string): CardActionTarget {
  const obj = objectiveById(state, objId);
  const bits: string[] = [];
  const designation = str(get(obj, 'designation', ''));
  if (designation !== '') bits.push(gdCapitalize(designation));
  switch (str(get(obj, 'zone', ''))) {
    case 'no_mans_land':
      bits.push("No Man's Land");
      break;
    case 'player1':
      bits.push('P1 zone');
      break;
    case 'player2':
      bits.push('P2 zone');
      break;
    default:
      break;
  }
  let label = objId;
  if (bits.length > 0) label += ` (${bits.join(', ')})`;
  return { id: objId, label };
}

/** MissionManager.get_pending_card_action_11e over a view (working copy or live state). */
export function pendingCardAction11e(v: MmRead, player: number, battleRoundArg = -1, ctx: EngineContext | null = null): PendingCardAction | Record<string, never> {
  if (Object.keys(dictOf(v.d.player_primary_missions)).length === 0) return {};
  const pk = String(player);
  const st = pstOf(v, pk);
  if (Object.keys(st).length === 0 || truthy(get(st, 'card_action_resolved_this_turn', false))) return {};
  const br = battleRoundArg < 0 ? battleRound(v.state) : battleRoundArg;
  const card = dictOf(get(v.d.player_primary_missions, pk, {}));
  const cardId = str(get(card, 'id', ''));
  const targets: CardActionTarget[] = [];
  const pending: Dict = { card_id: cardId, card_name: get(card, 'name', '?'), player, mode: 'single' };
  if (publishedMissions(v.state)) return publishedCardAction(v, player, cardId, st, pending, ctx); // GODOT DEFECT MISSION-CARDS fixed
  switch (cardId) {
    case 'triangulation':
      pending.action_name = 'Triangulate';
      pending.description = 'Once per turn: apply the Triangulated descriptor to an objective you control (permanent).';
      for (const objId of controlledObjectives(v, player)) {
        if (!inArr(get(st, 'triangulated', []), objId)) targets.push(objectiveTargetEntry11e(v.state, objId));
      }
      break;
    case 'consecrate':
      if (killsThisTurn(v.state, player) < 1) return {};
      pending.action_name = 'Consecrate';
      pending.description = 'You destroyed a unit this turn: place a Consecrated marker (permanent) on a non-home objective you control.';
      for (const objId of controlledObjectives(v, player)) {
        if (isHomeObjective11e(v.state, objId, player) || inArr(get(st, 'consecrated', []), objId)) continue;
        targets.push(objectiveTargetEntry11e(v.state, objId));
      }
      break;
    case 'smoke_and_mirrors':
      pending.action_name = 'Decoy';
      pending.description =
        'Unlimited uses: place Decoy markers on undecoyed non-home objectives you control. A decoyed objective keeps scoring; its marker is removed if an enemy unit reaches the objective.';
      pending.mode = 'multi';
      for (const objId of controlledObjectives(v, player)) {
        if (isHomeObjective11e(v.state, objId, player) || inArr(get(st, 'decoyed_ever', []), objId)) continue;
        targets.push(objectiveTargetEntry11e(v.state, objId));
      }
      break;
    case 'death_trap': {
      pending.action_name = 'Booby Trap';
      pending.description =
        'A TERRAIN AREA is one of the marked footprints your scenery stands on \u2014 the whole outlined zone, not each individual wall or crate inside it. Tick every area you want to trap; each one needs a different unit of yours standing inside it, and stays Trapped for the rest of the game.';
      pending.help =
        'End of this turn: 2 VP per area you trapped, or 5 VP if the area holds an objective. Separately, 3 VP if you destroyed an enemy unit that began the turn in terrain you had already trapped.';
      pending.mode = 'multi';
      pending.highlight_kind = 'terrain_area';
      const all: string[] = [];
      for (const entry of boobyTrapCandidates11e(v, player)) {
        targets.push({ id: entry.id, label: entry.label });
        all.push(entry.id);
      }
      const best = assignBoobyTrapUnits11e(v, player, all).granted;
      pending.default_selected = best;
      pending.max_picks = best.length;
      break;
    }
    case 'gather_intel':
      if (br < 2) return {};
      pending.action_name = 'Extract Intelligence';
      pending.description = "From Round 2: place intel tokens on No Man's Land objectives your units are in range of (7 VP each this turn).";
      pending.mode = 'multi';
      for (const obj of stateObjectives(v.state)) {
        const objId = str(get(obj, 'id', ''));
        if (get<unknown>(obj, 'zone', '') !== 'no_mans_land' || inArr(get(st, 'intel_tokens', []), objId)) continue;
        if (friendlyUnitInRangeOfObjective11e(v.state, player, objId)) targets.push(objectiveTargetEntry11e(v.state, objId));
      }
      break;
    case 'extract_relic':
    case 'locate_and_deny': {
      const markers = arrOf(v.d.relic_markers_11e);
      if (markers.length <= 1) return {};
      if (!controlledCentrals11e(v, player).some((id) => friendlyUnitInRangeOfObjective11e(v.state, player, id))) return {};
      pending.action_name = 'Sensor Sweep';
      pending.description = 'Once per turn: remove one operation marker of your choice (markers stop being removable when one remains).';
      for (const m of markers) targets.push({ id: str(m), label: `Marker on ${str(m)}` });
      break;
    }
    default:
      return {};
  }
  if (targets.length === 0) return {};
  pending.targets = targets;
  return pending as unknown as PendingCardAction;
}

/**
 * GODOT DEFECT MISSION-CARDS fixed: what a published card still leaves to choose at the end of the turn. Consecrate: "for
 * each of your consecration units, you can select one objective it is within range of"; Sensor Sweep: which operation
 * marker the unit that is completing it removes.
 */
function publishedCardAction(v: MmRead, player: number, cardId: string, st: Dict, pending: Dict, ctx: EngineContext | null): PendingCardAction | Record<string, never> {
  if (cardId === 'consecrate') {
    const targets = consecrationTargets(v.state, player, st);
    if (targets.length === 0) return {};
    const best = [...consecrationPlan(v.state, player, null, st).keys()];
    return {
      ...pending,
      mode: 'multi',
      action_name: 'Consecrate',
      description: 'Each of your units that destroyed a unit may consecrate one objective it is within range of (not your home). A consecrated objective stays so for the rest of the battle.',
      default_selected: best,
      max_picks: best.length,
      targets: targets.map((id) => objectiveTargetEntry11e(v.state, id)),
    } as unknown as PendingCardAction;
  }
  if ((cardId === 'extract_relic' || cardId === 'locate_and_deny') && sweepingUnit(ctx, v.state, player) !== '') {
    const order = markersToSweep(v.state, player);
    if (order.length <= 1) return {};
    return {
      ...pending,
      action_name: 'Sensor Sweep',
      description: 'Your unit completes its Sensor Sweep at the end of this turn: choose the operation marker it removes. The last marker left pays whoever stands alone in its terrain area.',
      default_selected: [order[0]],
      skip_label: 'Let the game choose',
      targets: order.map((id) => ({ id, label: `Marker ${areaLetter(v.state, id)}: ${areaLabel(v.state, id, player)}` })),
    } as unknown as PendingCardAction;
  }
  return {};
}

/** MissionManager.get_pending_card_action_11e(player, battle_round = -1): pure query. */
export function getPendingCardAction11e(ctx: EngineContext | null, state: State, player: number, battleRoundArg = -1): PendingCardAction | Record<string, never> {
  return pendingCardAction11e(mmView(state), player, battleRoundArg, ctx);
}

/** Why the picks cannot be made together ('' when they can): each consecration unit consecrates one objective. */
export function cardActionProblem(state: State, player: number, targetIds: readonly unknown[]): string {
  if (!publishedMissions(state) || str(get(dictOf(get(mmView(state).d.player_primary_missions, String(player), {})), 'id', '')) !== 'consecrate') return '';
  const picks = [...new Set(targetIds.map(str))];
  const done = consecrationPlan(state, player, picks);
  const left = picks.filter((id) => !done.has(id));
  return left.length === 0 ? '' : `No spare unit to consecrate ${left.join(', ')} \u2014 each consecration unit consecrates one objective it is within range of`;
}

/** MissionManager.resolve_card_action_11e(player, target_ids): applies the picks and stands the auto-pick down. */
export function resolveCardAction11e(ctx: EngineContext, state: State, tx: Tx, player: number, targetIds: readonly unknown[]): PromptResult {
  return withMm(ctx, state, tx, (w) => resolveCardActionWork(w, player, targetIds));
}

function resolveCardActionWork(w: MmWork, player: number, targetIds: readonly unknown[]): PromptResult {
  const pending = pendingCardAction11e(w, player, -1, w.ctx) as Dict;
  if (Object.keys(pending).length === 0) return { success: false, error: `No pending card action for player ${player}` };
  const pk = String(player);
  const st = w.pst(pk);
  const validIds = arrOf(pending.targets).map((t) => str(get(t, 'id', '')));
  if (get(pending, 'mode', 'single') === 'single' && targetIds.length > 1) {
    return { success: false, error: `${str(get(pending, 'action_name', 'Card action'))} allows only one target` };
  }
  const picks: string[] = [];
  for (const tid of targetIds) {
    const s = str(tid);
    if (!validIds.includes(s)) return { success: false, error: `Ineligible target ${s} for ${str(get(pending, 'action_name', 'card action'))}` };
    if (!picks.includes(s)) picks.push(s);
  }
  const cardId = str(get(pending, 'card_id', ''));
  if (publishedMissions(w.state)) {
    const problem = cardActionProblem(w.state, player, picks);
    if (problem !== '') return { success: false, error: problem };
    if (cardId === 'consecrate') consecrate(w, player, picks);
    else st.sweep_marker = picks[0] ?? '';
    st.card_action_resolved_this_turn = true;
    refreshCardActionVisuals11e(w);
    return { success: true, card_id: cardId, action_name: get(pending, 'action_name', ''), applied: picks };
  }
  const list = (key: string): unknown[] => {
    if (!Array.isArray(st[key])) st[key] = [];
    return st[key] as unknown[];
  };
  switch (cardId) {
    case 'triangulation':
      for (const tid of picks) {
        list('triangulated').push(tid);
        w.log(`11e Triangulated ${tid} (P${pk}, player choice)`);
      }
      break;
    case 'consecrate':
      for (const tid of picks) {
        list('consecrated').push(tid);
        w.log(`11e Consecrated ${tid} (P${pk}, player choice)`);
      }
      break;
    case 'smoke_and_mirrors':
      if (!Object.hasOwn(st, 'decoyed_this_turn')) st.decoyed_this_turn = [];
      for (const tid of picks) {
        list('decoyed').push(tid);
        list('decoyed_this_turn').push(tid);
        if (!inArr(st.decoyed_ever, tid)) list('decoyed_ever').push(tid);
        w.log(`11e Decoyed ${tid} (P${pk}, player choice)`);
      }
      break;
    case 'death_trap': {
      const assign = assignBoobyTrapUnits11e(w, player, picks);
      if (assign.refused.length > 0) {
        return { success: false, error: `No spare unit to trap ${assign.refused.join(', ')} \u2014 each Booby Trap needs its own unit inside that terrain area` };
      }
      if (!Object.hasOwn(st, 'trapped_this_turn')) st.trapped_this_turn = [];
      for (const tid of assign.granted) {
        list('trapped').push(tid);
        list('trapped_this_turn').push(tid);
        w.log(`11e Booby Trapped ${tid} (P${pk}, player choice, unit ${str(findKey(assign.units, tid))})`);
      }
      break;
    }
    case 'gather_intel':
      for (const tid of picks) {
        list('intel_tokens').push(tid);
        st.intel_placed_this_turn = gdIntOf(get(st, 'intel_placed_this_turn', 0)) + 1;
        w.log(`11e intel token on ${tid} (P${pk}, player choice)`);
      }
      break;
    case 'extract_relic':
    case 'locate_and_deny':
      for (const tid of picks) {
        const i = w.d.relic_markers_11e.indexOf(tid); // Array.erase: first occurrence
        if (i >= 0) w.d.relic_markers_11e.splice(i, 1);
        st.sensor_swept_this_turn = true;
        w.d.relic_setup_prompt_pending = false;
        w.log(`11e Sensor Sweep removed marker ${tid} (P${pk}, player choice, ${w.d.relic_markers_11e.length} left)`);
      }
      break;
    default:
      return { success: false, error: `Card ${cardId} has no resolvable action` };
  }
  st.card_action_resolved_this_turn = true;
  refreshCardActionVisuals11e(w);
  return { success: true, card_id: cardId, action_name: get(pending, 'action_name', ''), applied: picks };
}

/** MissionManager.decline_card_action_11e: nothing placed, the auto-pick stands down. */
export function declineCardAction11e(ctx: EngineContext, state: State, tx: Tx, player: number): PromptResult {
  return withMm(ctx, state, tx, (w) => {
    const pk = String(player);
    const st = w.pst(pk);
    if (Object.keys(st).length === 0) return { success: false, error: `No 11e primary state for player ${player}` };
    st.card_action_resolved_this_turn = true;
    w.log(`11e P${pk} declined their card action this turn`);
    return { success: true, applied: [] };
  });
}

// ------------------------------------------------------------ Punishment: Condemn

/** DialogUtils.unit_label (a UI helper Godot calls here): "<name> (<n> models)". */
export function unitLabel(unit: Dict): string {
  const meta = dictOf(get(unit, 'meta', {}));
  const name = str(get(meta, 'display_name', get(meta, 'name', 'Unit')));
  return `${name} (${arrOf(get(unit, 'models', [])).length} models)`;
}

export interface PendingCondemnChoice {
  player: number;
  card_id: 'punishment';
  card_name: unknown;
  action_name: 'Condemn';
  description: string;
  max_picks: number;
  /** The published card asks for one at least. */
  min_picks?: number;
  eligible: CardActionTarget[];
  current: unknown[];
}

function pendingCondemn(v: MmRead, player: number): PendingCondemnChoice | Record<string, never> {
  const pk = String(player);
  const st = pstOf(v, pk);
  if (Object.keys(st).length === 0 || !truthy(get(st, 'condemn_prompt_pending', false))) return {};
  const card = dictOf(get(v.d.player_primary_missions, pk, {}));
  if (get<unknown>(card, 'id', '') !== 'punishment') return {};
  const units = unitsOf(v.state);
  const eligible: CardActionTarget[] = condemnEligibleUnits11e(v.state, player).map((id) => ({ id, label: unitLabel(dictOf(get(units, id, {}))) }));
  if (eligible.length === 0) return {};
  const published = publishedMissions(v.state); // GODOT DEFECT MISSION-CARDS fixed: one to three, or any one
  const max = published ? condemnable(v.state, player).max : 3;
  return {
    player,
    card_id: 'punishment',
    card_name: get(card, 'name', 'Punishment'),
    action_name: 'Condemn',
    description:
      published
        ? `Choose ${max === 1 ? 'one enemy unit' : 'one to three enemy units that are within range of an objective or destroyed one of your units last turn'}. 5 VP at the end of any turn in which a Condemned unit left the battlefield.`
        : 'Choose up to 3 enemy units in range of an objective to Condemn. 5 VP at the end of any turn in which a Condemned unit left the battlefield.',
    max_picks: max,
    ...(published ? { min_picks: 1 } : {}),
    eligible,
    current: structuredClone(arrOf(get(st, 'condemned', []))),
  };
}

/** MissionManager.get_pending_condemn_choice_11e: pure query. */
export function getPendingCondemnChoice11e(_ctx: EngineContext | null, state: State, player: number): PendingCondemnChoice | Record<string, never> {
  return pendingCondemn(mmView(state), player);
}

/** MissionManager.resolve_condemn_choice_11e(player, unit_ids). */
export function resolveCondemnChoice11e(ctx: EngineContext, state: State, tx: Tx, player: number, unitIds: readonly unknown[]): PromptResult {
  return withMm(ctx, state, tx, (w) => {
    const pending = pendingCondemn(w, player) as Dict;
    if (Object.keys(pending).length === 0) return { success: false, error: `No pending Condemn choice for player ${player}` };
    const max = gdIntOf(get(pending, 'max_picks', 3));
    if (unitIds.length > max) return { success: false, error: `Condemn allows at most ${max} unit${max === 1 ? '' : 's'}` };
    if (unitIds.length < gdIntOf(get(pending, 'min_picks', 0))) return { success: false, error: 'Condemn at least one unit' };
    const validIds = arrOf(pending.eligible).map((e) => str(get(e, 'id', '')));
    const picks: string[] = [];
    for (const uid of unitIds) {
      const s = str(uid);
      if (!validIds.includes(s)) return { success: false, error: `Unit ${s} is not eligible for Condemn` };
      if (!picks.includes(s)) picks.push(s);
    }
    const pk = String(player);
    const st = w.pst(pk);
    st.condemned = picks;
    st.condemn_prompt_pending = false;
    st.condemn_resolved_turn = turnKey(state, player);
    w.log(`11e Punishment \u2014 P${pk} condemns ${str(picks)} (player choice)`);
    refreshCardActionVisuals11e(w);
    return { success: true, condemned: picks };
  });
}

/** MissionManager.dismiss_condemn_prompt_11e: keep the auto picks, close the prompt for this turn. */
export function dismissCondemnPrompt11e(ctx: EngineContext, state: State, tx: Tx, player: number): PromptResult {
  return withMm(ctx, state, tx, (w) => {
    const st = w.pst(String(player));
    if (Object.keys(st).length > 0) {
      st.condemn_prompt_pending = false;
      st.condemn_resolved_turn = turnKey(state, player);
    }
    return { success: true, condemned: structuredClone(arrOf(get(st, 'condemned', []))) };
  });
}

// ------------------------------------------------------------ relic-marker set-up

export interface PendingRelicSetup {
  player: number;
  action_name: 'Mark Terrain Areas';
  description: string;
  required_picks: number;
  eligible: CardActionTarget[];
  current: unknown[];
}

/**
 * get_pending_relic_setup_11e body. GODOT DEFECT PM2 (copied): the "query" has a
 * side effect — when a Sensor Sweep already consumed a marker it clears
 * `_relic_setup_prompt_pending` (MissionManager.gd:2507-2510). Here the write
 * lands on the working copy `w` when one is given and is dropped for a pure
 * view (see getPendingRelicSetup11e).
 */
function pendingRelicSetup(v: MmRead, player: number, w: MmWork | null): PendingRelicSetup | Record<string, never> {
  if (!truthy(v.d.relic_setup_prompt_pending)) return {};
  if (get<unknown>(v.d.player_dispositions, String(player), '') !== 'disruption') return {};
  const eligibleIds = relicEligibleFeatures11e(v.state, player);
  if (eligibleIds.length === 0) return {};
  const required = Math.min(5, eligibleIds.length);
  if (arrOf(v.d.relic_markers_11e).length < required) {
    // GODOT DEFECT PM2: a getter that closes the window
    if (w !== null) w.d.relic_setup_prompt_pending = false;
    return {};
  }
  return {
    player,
    action_name: 'Mark Terrain Areas',
    description: `As the Disruption player, choose the ${required} terrain areas outside your deployment zone that carry the operation markers.`,
    required_picks: required,
    eligible: eligibleIds.map((fid) => ({ id: fid, label: publishedMissions(v.state) ? `Area ${areaLetter(v.state, fid)}: ${areaLabel(v.state, fid, player)}` : fid })),
    current: structuredClone(arrOf(v.d.relic_markers_11e)),
  };
}

/**
 * MissionManager.get_pending_relic_setup_11e(player). With `tx` the Godot
 * side effect (closing the window once a marker is gone) is applied as a diff;
 * without it the call is a pure query returning the same answer.
 */
export function getPendingRelicSetup11e(ctx: EngineContext | null, state: State, player: number, tx?: Tx): PendingRelicSetup | Record<string, never> {
  if (tx === undefined || ctx === null) return pendingRelicSetup(mmView(state), player, null);
  return withMm(ctx, state, tx, (w) => pendingRelicSetup(w, player, w));
}

/** MissionManager.resolve_relic_setup_11e(player, feature_ids): exactly `required_picks` eligible areas. */
export function resolveRelicSetup11e(ctx: EngineContext, state: State, tx: Tx, player: number, featureIds: readonly unknown[]): PromptResult {
  return withMm(ctx, state, tx, (w) => {
    const pending = pendingRelicSetup(w, player, w) as Dict;
    if (Object.keys(pending).length === 0) return { success: false, error: `No pending relic-marker setup for player ${player}` };
    const required = gdIntOf(get(pending, 'required_picks', 5));
    const validIds = arrOf(pending.eligible).map((e) => str(get(e, 'id', '')));
    const picks: string[] = [];
    for (const fid of featureIds) {
      const s = str(fid);
      if (!validIds.includes(s)) return { success: false, error: `Terrain ${s} is not eligible for a marker` };
      if (!picks.includes(s)) picks.push(s);
    }
    if (picks.length !== required) return { success: false, error: `Exactly ${required} terrain areas must be marked (got ${picks.length})` };
    w.d.relic_markers_11e = picks;
    w.d.relic_setup_prompt_pending = false;
    w.log(`11e relic markers revised to ${str(picks)} (P${player} choice)`);
    refreshCardActionVisuals11e(w);
    return { success: true, markers: [...picks] };
  });
}

/** MissionManager.dismiss_relic_setup_11e: keep the auto-picked locations, close the window. */
export function dismissRelicSetup11e(ctx: EngineContext, state: State, tx: Tx, _player: number): PromptResult {
  return withMm(ctx, state, tx, (w) => {
    w.d.relic_setup_prompt_pending = false;
    return { success: true, markers: structuredClone(w.d.relic_markers_11e) };
  });
}

// ------------------------------------------------------------ badges / summaries (plain data)

/** The badge lines refresh_card_action_visuals_11e pushes onto one objective's visual. */
export function getObjectiveBadges11e(state: State, objId: string): string[] {
  const v = mmView(state);
  const badges: string[] = [];
  if (Object.keys(dictOf(v.d.player_primary_missions)).length === 0) return badges;
  const centrals = centralObjectiveIds11e(state);
  for (const pk of ['1', '2']) {
    const st = pstOf(v, pk);
    if (Object.keys(st).length === 0) continue;
    if (inArr(get(st, 'triangulated', []), objId)) badges.push(`TRIANGULATED (P${pk})`);
    if (inArr(get(st, 'consecrated', []), objId)) badges.push(`CONSECRATED (P${pk})`);
    if (inArr(get(st, 'decoyed', []), objId)) badges.push(`DECOY (P${pk})`);
    if (inArr(get(st, 'intel_tokens', []), objId)) badges.push(`INTEL (P${pk})`);
    const markers = centrals.includes(objId) ? operationMarkersAt11e(state, st, [objId]) : 0;
    if (markers > 0) badges.push(`OP MARKERS x${markers} (P${pk})`);
  }
  return badges;
}

/** The letter a terrain area goes by all battle long (new games: the board shows it on the marked areas). */
export function areaLetter(state: State, featureId: string): string {
  const ids = officialAreas(state)?.map((a) => a.id) ?? terrainFeatures(state).map((x) => str(get(x, 'id', '')));
  const i = ids.indexOf(featureId);
  return i < 0 ? '?' : i < 26 ? String.fromCharCode(65 + i) : String(i + 1);
}

/** "Large area \u2014 left, No Man's Land", without the Booby Trap points. */
function areaLabel(state: State, featureId: string, player: number): string {
  const feature = terrainFeatures(state).find((x) => str(get(x, 'id', '')) === featureId);
  return feature === undefined ? featureId : terrainAreaLabel11e(state, feature, player).replace(/ \(\d+ VP\)$/, '');
}

/** MissionManager.get_terrain_badges_11e(feature_id). */
export function getTerrainBadges11e(state: State, featureId: string): string[] {
  const v = mmView(state);
  const lines: string[] = [];
  // while the Disruption player is choosing the five areas every one that may be chosen shows its letter
  if (publishedMissions(state)) {
    for (const pk of ['1', '2']) if (inArr(get(pstOf(v, pk), 'trapped', []), featureId)) lines.push(`TRAPPED (P${pk})`);
    if (inArr(v.d.relic_markers_11e, featureId)) lines.push(`MARKER ${areaLetter(state, featureId)}`);
    else if (truthy(v.d.relic_setup_prompt_pending) && relicEligibleFeatures11e(state, get<unknown>(v.d.player_dispositions, '1', '') === 'disruption' ? 1 : 2).includes(featureId)) lines.push(`AREA ${areaLetter(state, featureId)}`);
    return lines;
  }
  for (const pk of ['1', '2']) if (inArr(get(pstOf(v, pk), 'trapped', []), featureId)) lines.push(`BOOBY TRAP (P${pk})`);
  if (inArr(v.d.relic_markers_11e, featureId)) lines.push('OP MARKER');
  return lines;
}

/** MissionManager.get_card_action_summary_11e(player). */
export function getCardActionSummary11e(state: State, player: number): string[] {
  const v = mmView(state);
  const pk = String(player);
  const st = pstOf(v, pk);
  const out: string[] = [];
  if (Object.keys(st).length === 0) return out;
  const parts: [string, unknown][] = [
    ['Triangulated', get(st, 'triangulated', [])],
    ['Consecrated', get(st, 'consecrated', [])],
    ['Decoys', get(st, 'decoyed', [])],
    ['Intel tokens', get(st, 'intel_tokens', [])],
    ['Booby traps', publishedMissions(state) ? arrOf(get(st, 'trapped', [])).map((id) => areaLabel(state, str(id), player)) : get(st, 'trapped', [])],
  ];
  for (const [name, vals] of parts) {
    const a = arrOf(vals);
    if (a.length > 0) out.push(`${name}: ${a.map((x) => str(x)).join(', ')}`);
  }
  if (gdIntOf(get(st, 'operation_markers', 0)) > 0) out.push(`Operation markers: ${gdIntOf(st.operation_markers)}`);
  const condemned = arrOf(get(st, 'condemned', []));
  if (condemned.length > 0) {
    const units = unitsOf(state);
    const names = condemned.map((uid) => str(get(dictOf(get(dictOf(get(units, str(uid), {})), 'meta', {})), 'name', uid)));
    out.push(`Condemned: ${names.join(', ')}`);
  }
  const cardId = str(get(dictOf(get(v.d.player_primary_missions, pk, {})), 'id', ''));
  const markers = arrOf(v.d.relic_markers_11e);
  if ((cardId === 'extract_relic' || cardId === 'locate_and_deny') && markers.length > 0) {
    out.push(`Relic markers left: ${markers.map((m) => (publishedMissions(state) ? areaLetter(state, str(m)) : str(m))).join(', ')}`);
  }
  return out;
}
