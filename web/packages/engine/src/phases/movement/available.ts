// MovementPhase.get_available_actions (MovementPhase.gd:7796-8060): the
// actions the Movement phase offers the current player (reinforcements,
// disembarks, the four basic moves, the active-move confirm/reset/undo rows,
// END_MOVEMENT), filtered at 11e through the MoveType registry with the
// surge affordance (21.02) and the top-up of template-eligible basics.
// Godot's debug prints are kept as logger calls.
//
// A pending advance Command Re-roll (_awaiting_reroll_decision, BEGIN_ADVANCE
// result awaiting_reroll) is NOT offered here, as in Godot: MovementPhase's
// get_available_actions has no USE/DECLINE_COMMAND_REROLL rows (unlike
// CommandPhase.gd:470 / ChargePhase.gd:2794). Godot's AI answers it from the
// command_reroll_opportunity signal (AIPlayer._on_command_reroll_opportunity,
// AIPlayer.gd:1570); here that is the `decision_required` event of kind
// command_reroll (advance.ts), whose data.roll_context carries the roll.

import type { EngineContext, State } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { godotDefect } from '../../engine/defects.ts';
import { UnitStatus } from '../../state/schema.ts';
import { str as gdStr, fixedExact } from '../../compat/format.ts';
import { availableMoveTypes, getMoveType } from '../../rules/movetypes/registry.ts';
import { canDisembark } from '../../rules/transports.ts';
import { currentPlayer, getUnit, unitsForPlayer } from '../base.ts';
import { unitHasDeepStrike, unitIsAircraft } from '../setup/queries.ts';
import { mctx, logPhase } from './context.ts';
import type { MCtx } from './context.ts';
import { isUnitEngagedMp } from './geometry.ts';
import { activeMoves, ml } from './local.ts';
import type { Dict } from './local.ts';
import { moveEnv, validateConfirmUnitMove } from './moves.ts';
import { lightningDescentReserves, reservesForPlayer } from './index.ts';
import { surgeMoveInches } from './transports.ts';

const present = (v: unknown): boolean => v !== null && v !== undefined;
const nameOf = (u: Dict, id: string): string => gdStr(u?.meta?.name ?? id);

const BASIC_MAP: { [t: string]: string } = { BEGIN_NORMAL_MOVE: 'normal', BEGIN_ADVANCE: 'advance', BEGIN_FALL_BACK: 'fall_back', REMAIN_STATIONARY: 'remain_stationary' };
const TYPE_FOR_MT: { [mt: string]: string } = { normal: 'BEGIN_NORMAL_MOVE', advance: 'BEGIN_ADVANCE', fall_back: 'BEGIN_FALL_BACK', remain_stationary: 'REMAIN_STATIONARY' };
const LABEL_FOR_MT: { [mt: string]: string } = { normal: 'Move', advance: 'Advance with', fall_back: 'Fall Back with', remain_stationary: 'Remain stationary:' };

/** MovementPhase.get_available_actions (11e). Read-only: the tx is never written. */
export function movementAvailableActions(ctx: EngineContext, state: State): Dict[] {
  // TS-only addition (not in Godot's MovementPhase.get_available_actions, which offers nothing
  // while _snap_saves is open: Godot's human defender answers the saves_required signal's
  // WoundAllocationOverlay with APPLY_SAVES). Mirrors ShootingPhase's DEFENDER CONTROL LOCK: while
  // a FIRE OVERWATCH snap shot waits for the defender's saves, the ONLY offer is that batch's
  // ALLOCATE_SAVES (engine allocation; End.processSnapAllocateSaves) for the defender.
  const snap = (ml(state)._snap_saves ?? {}) as Dict;
  if (Object.keys(snap).length > 0) {
    return [{ type: 'ALLOCATE_SAVES', player: Math.trunc(Number(snap.defender ?? 0)), payload: {}, description: 'Allocate the FIRE OVERWATCH wounds (05.03)' }];
  }
  const m: MCtx = mctx(ctx, state, {} as unknown as Tx);
  const actions: Dict[] = [];
  const player = currentPlayer(state);
  const units = unitsForPlayer(state, player);
  const round = Number(state.meta?.battle_round ?? 1);
  ctx.logger.info(() => `MovementPhase: get_available_actions — battle_round=${round}, current_player=${player}`);

  // Lightning Descent (Custodes) / Impulsive Recon (Orks): first-round ingress via codex hooks.
  const ld: string[] = round < 2 ? lightningDescentReserves(m, player) : [];
  if (round < 2) {
    for (const o5 of ctx.codex.concat('first_round_ingress_units', { ctx, state }, reservesForPlayer(state, player)) as unknown[]) if (!ld.includes(gdStr(o5))) ld.push(gdStr(o5));
  }
  if (round >= 2 || ld.length > 0) {
    const reserves = round >= 2 ? reservesForPlayer(state, player) : ld;
    ctx.logger.info(() => `MovementPhase: Found ${reserves.length} reserve units for player ${player}: ${JSON.stringify(reserves)}`);
    for (const rid of reserves) {
      const ru = getUnit(state, rid);
      const att = ru.attached_to ?? '';
      if (present(att) && att !== '') continue;
      // GODOT DEFECT AI4-RI-NULLPOS: Godot offers every reserve unit, also one whose models are all dead (destroyed in
      // reserves at the end of battle round 3, status still IN_RESERVES). Fixed behind the switch: not offered.
      if (!godotDefect(ctx, 'AI4-RI-NULLPOS') && !((ru.models ?? []) as Dict[]).some((mo) => (mo.alive ?? true) !== false)) {
        ctx.logger.info(() => `MovementPhase: ${rid} has no models left — not offered PLACE_REINFORCEMENT (AI4-RI-NULLPOS fixed)`);
        continue;
      }
      const reserveType = gdStr(ru.reserve_type ?? 'strategic_reserves');
      let label = reserveType === 'deep_strike' ? 'Deep Strike' : 'Reserves';
      const charNames: string[] = [];
      for (const cid of ((ru.attachment_data ?? {}).attached_characters ?? []) as string[]) {
        const cu = getUnit(state, cid);
        if ((cu.status ?? 0) == UnitStatus.IN_RESERVES) charNames.push(nameOf(cu, cid));
      }
      const suffix = charNames.length > 0 ? ' + ' + charNames.join(', ') : '';
      let dsChoice = false;
      if (reserveType === 'strategic_reserves' && unitHasDeepStrike(ctx, state, rid)) {
        dsChoice = true;
        label = 'Reserves (DS/SR choice)';
      }
      actions.push({ type: 'PLACE_REINFORCEMENT', unit_id: rid, description: `Arrive from ${label}: ${nameOf(ru, rid)}${suffix}`, has_ds_choice: dsChoice });
    }
  }

  ctx.logger.info(() => `MovementPhase: get_available_actions — checking ${units.length} units for player ${player}`);
  for (const [id, u] of units) {
    const embarkedUnits = ((u.transport_data ?? {}).embarked_units ?? []) as unknown[];
    if (present(u.embarked_in) || embarkedUnits.length > 0) {
      ctx.logger.info(() => `MovementPhase:   TRANSPORT-RELATED: ${nameOf(u, id)} (id=${id}) status=${Number(u.status ?? -1)} embarked_in=${gdStr(u.embarked_in ?? null)} embarked_units=${JSON.stringify(embarkedUnits)}`);
    }
  }

  for (const [id, u] of units) {
    const isEmbarked = present(u.embarked_in);
    if ((u.status ?? 0) != UnitStatus.DEPLOYED && !isEmbarked) continue;
    if (present(u.attached_to)) continue;
    const name = nameOf(u, id);
    if (isEmbarked) {
      const tid = gdStr(u.embarked_in);
      const t = getUnit(state, tid);
      const tName = nameOf(t, tid);
      ctx.logger.info(() => `MovementPhase: Found embarked unit ${name} (id=${id}) in transport ${tName} (id=${tid})`);
      const can = canDisembark({ ctx, state }, id);
      ctx.logger.info(() => `MovementPhase: can_disembark result for ${name}: ${JSON.stringify(can)}`);
      if (can.valid) {
        actions.push({ type: 'DISEMBARK_UNIT', actor_unit_id: id, description: `Disembark ${name} from ${tName}` });
        ctx.logger.info(() => `MovementPhase: Added DISEMBARK_UNIT action for ${name}`);
      } else {
        actions.push({ type: 'DISEMBARK_BLOCKED', actor_unit_id: id, description: `${name} (Embarked in ${tName} — ${gdStr(can.reason ?? 'cannot disembark')})` });
        ctx.logger.info(() => `MovementPhase: Disembark not valid for ${name} — reason: ${gdStr(can.reason ?? 'unknown')} (still adding to list as blocked)`);
      }
      continue;
    }
    if ((u.flags ?? {}).moved) continue;
    if (isUnitEngagedMp(state, id)) {
      actions.push({ type: 'BEGIN_FALL_BACK', actor_unit_id: id, description: 'Fall Back with ' + name });
      actions.push({ type: 'REMAIN_STATIONARY', actor_unit_id: id, description: name + ' remains stationary' });
    } else {
      // GODOT DEFECT AI4-AIRCRAFT-MOVE (copied): MovementPhase.get_available_actions (MovementPhase.gd:7928)
      // offers BEGIN_NORMAL_MOVE / BEGIN_ADVANCE to an AIRCRAFT unit too, which _validate_begin_normal_move
      // / _validate_begin_advance (:628, :687; moves.ts) always refuse: "AIRCRAFT can only make ingress moves".
      actions.push({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: id, description: 'Move ' + name });
      actions.push({ type: 'BEGIN_ADVANCE', actor_unit_id: id, description: 'Advance with ' + name });
      actions.push({ type: 'REMAIN_STATIONARY', actor_unit_id: id, description: name + ' remains stationary' });
    }
  }

  // Active moves: completion read from the synced flags.moved (T2-12).
  // GODOT DEFECT Y3-3: CONFIRM_UNIT_MOVE is offered for every unfinished active move, even when
  // _validate_confirm_unit_move will refuse it (broken coherency, a Fall Back ending in engagement
  // range). Copied as-is; RESET_UNIT_MOVE (always offered beside it) is the way out. Fixed (03.01 / 09.07): offered
  // only when _validate_confirm_unit_move accepts it.
  const y33 = godotDefect(ctx, 'Y3-3');
  const am = activeMoves(state);
  for (const id of Object.keys(am)) {
    if ((getUnit(state, id).flags ?? {}).moved) continue;
    if (y33 || validateConfirmUnitMove(m, { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: id }).valid === true) actions.push({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: id, description: 'Confirm move' });
    actions.push({ type: 'RESET_UNIT_MOVE', actor_unit_id: id, description: 'Reset move' });
    if ((am[id].model_moves ?? []).length > 0 || (am[id].staged_moves ?? []).length > 0) {
      actions.push({ type: 'UNDO_LAST_MODEL_MOVE', actor_unit_id: id, description: 'Undo last model' });
    }
  }

  let incomplete = false;
  logPhase(m, '[get_available_actions] Checking if END_MOVEMENT should be available...');
  logPhase(m, () => `[get_available_actions] Active moves (local): ${JSON.stringify(Object.keys(am))}`);
  for (const id of Object.keys(am)) {
    const u = getUnit(state, id);
    const moved = !!(u.flags ?? {}).moved;
    logPhase(m, () => `[get_available_actions]   Unit ${id} (${nameOf(u, id)}): flags.moved = ${moved}`);
    if (!moved) {
      incomplete = true;
      logPhase(m, '[get_available_actions]   → This unit has incomplete moves!');
      break;
    }
  }
  if (!incomplete) {
    for (const [id, u] of units) {
      if ((u.flags ?? {}).movement_active && !(u.flags ?? {}).moved) {
        incomplete = true;
        logPhase(m, () => `[get_available_actions]   → GameState flags show ${id} (${nameOf(u, id)}) has active movement!`);
        break;
      }
    }
  }
  if (!incomplete) {
    logPhase(m, '[get_available_actions] ✓ Adding END_MOVEMENT action');
    actions.push({ type: 'END_MOVEMENT', description: 'End Movement Phase' });
  } else {
    logPhase(m, '[get_available_actions] ✗ NOT adding END_MOVEMENT (incomplete moves exist)');
  }

  // ISS-040 step 2 (11e): the MoveType registry is authoritative for the four basics.
  // The templates (normal / advance / fall back) each ask RulesEngine.is_unit_engaged for the same
  // unit on the same, unchanged board: answer it once per unit for this call (perf, exact).
  const menv0 = moveEnv(m);
  const engaged = new Map<string, boolean>();
  const engagedOnce = (id: string, board: Dict): boolean => {
    if (board !== state) return menv0.eng.isUnitEngaged(id, board);
    let v = engaged.get(id);
    if (v === undefined) {
      v = menv0.eng.isUnitEngaged(id, board);
      engaged.set(id, v);
    }
    return v;
  };
  const menv = { ...menv0, eng: { ...menv0.eng, isUnitEngaged: engagedOnce, isUnitUnengaged: (id: string, board: Dict) => !engagedOnce(id, board) } };
  const availCache = new Map<string, string[]>();
  const offered = new Set<string>();
  const filtered: Dict[] = [];
  for (const a of actions) {
    const t = gdStr(a.type ?? '');
    if (BASIC_MAP[t] !== undefined) {
      const uid = gdStr(a.actor_unit_id ?? '');
      if (!availCache.has(uid)) {
        availCache.set(uid, availableMoveTypes(menv, uid, state));
        ctx.logger.info(() => `MovementPhase: [11e] MoveTypes.available_for(${uid}) -> ${JSON.stringify(availCache.get(uid))}`);
      }
      if (!availCache.get(uid)!.includes(BASIC_MAP[t])) continue;
      offered.add(`${uid}:${BASIC_MAP[t]}`);
    }
    filtered.push(a);
  }
  // Audit #8 (21.02): a surge move for units whose datasheet grants one.
  for (const uid of Object.keys(state.units ?? {})) {
    const su = getUnit(state, uid);
    if (Number(su.owner ?? 0) != player) continue;
    if ((present(su.attached_to) && gdStr(su.attached_to) !== '') || (present(su.embarked_in) && gdStr(su.embarked_in) !== '')) continue;
    const inches = surgeMoveInches(su);
    if (inches > 0.0 && getMoveType('surge')!.eligible(menv, uid, state).eligible) {
      filtered.push({ type: 'BEGIN_SURGE_MOVE', actor_unit_id: uid, description: `Surge ${fixedExact(inches, 0)}" toward the closest enemy: ${nameOf(su, uid)}` });
    }
  }
  // Top-up: template-eligible basics the builder did not offer.
  for (const [uid, mts] of availCache) {
    const uName = nameOf(getUnit(state, uid), uid);
    for (const mt of mts) {
      if (offered.has(`${uid}:${mt}`)) continue;
      filtered.push({ type: TYPE_FOR_MT[mt], actor_unit_id: uid, description: `${LABEL_FOR_MT[mt]} ${uName}` });
      ctx.logger.info(() => `MovementPhase: [11e] top-up offering ${TYPE_FOR_MT[mt]} for ${uid}`);
    }
  }
  // GODOT DEFECT AI4-AIRCRAFT-MOVE (fixed, 23.02 via Godot B7): an AIRCRAFT unit can only make ingress moves, which
  // _validate_begin_normal_move / _validate_begin_advance enforce, so neither is offered to it (REMAIN_STATIONARY stays).
  if (!godotDefect(ctx, 'AI4-AIRCRAFT-MOVE')) {
    const aircraft = new Map<string, boolean>();
    const isAc = (uid: string): boolean => {
      if (!aircraft.has(uid)) aircraft.set(uid, unitIsAircraft(state, uid));
      return aircraft.get(uid)!;
    };
    for (let i = filtered.length - 1; i >= 0; i--) {
      const a = filtered[i];
      if ((a.type === 'BEGIN_NORMAL_MOVE' || a.type === 'BEGIN_ADVANCE') && isAc(gdStr(a.actor_unit_id ?? ''))) filtered.splice(i, 1);
    }
  }
  // GODOT DEFECT Y3-4 (fixed, 15.02): while the Advance roll waits for its Command Re-roll decision the phase's validate
  // refuses these, so they are not offered either (Godot offers them and accepts a second BEGIN_ADVANCE).
  if (ml(state)._awaiting_reroll_decision && !godotDefect(ctx, 'Y3-4')) {
    return filtered.filter((a) => !(String(a.type).startsWith('BEGIN_') || a.type === 'REMAIN_STATIONARY' || a.type === 'END_MOVEMENT'));
  }
  return filtered;
}
