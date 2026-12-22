// The Ork code inside MovementPhase.gd (checklist 3.2 "Ork code in phases":
// Movement ~1k), for the Movement phase port (2.12).
//
// Most of MovementPhase's `_ork11e_*` / Krump and Run / Scatter! code is
// MOVEMENT PHASE FLOW, not codex rules, and stays in the phase port:
//   * the 11e window plumbing every codex uses: unit_selected_to_move /
//     enemy_selected_to_fall_back (_ork11e_open_selected_to_move_windows),
//     enemy_ended_move (_ork11e_try_enemy_ended_move_window + the staged
//     positions), movement_phase_start / movement_phase_end windows;
//   * the follow-up executors that drive the phase's own move machinery
//     (_ork11e_begin_reactive_normal_move -> active_moves + CONFIRM_UNIT_MOVE,
//     _ork11e_begin_assault_disembark -> CONFIRM_DISEMBARK, their AI paths);
//   * Krump and Run / Scatter! (10e reactive stratagem / ability flows: at 11e
//     every Ork stratagem row is a codex row, which _check_krump_and_run_opportunity
//     skips; Scatter! is the 10e Gretchin ability).
// Their codex decisions are hooks (assault_disembark_candidates,
// assault_disembark_off_diffs, where_dya_fink_extra_hazard, …: Ork stratagems,
// src/codex/orks/stratagems). What is rule computation without phase
// machinery is here:
//   _ork11e_move_type                                    MovementPhase.gd:5643-5653
//   _ork11e_setup_reactive_active_move (the record)       :6375-6410
//   _ork11e_auto_reactive_move: centroid, heading, cap, and the translation
//     search (legality is the phase's _ork11e_translation_legal, injected)  :6444-6504
//   _ork11e_auto_move_target                              :6506-6537

import type { V } from '../../../compat/f32.ts';
import { add, dist, divS, length, mulS, normalized, sub, vec } from '../../../compat/f32.ts';
import { rotatedF32 } from '../../../rules/reactive-move.ts';
import { gint, gstr, units } from '../../common.ts';
import type { Dict } from '../../common.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const PX = 40.0;

/** MovementPhase._ork11e_move_type(mode). */
export function moveTypeOf(mode: string): string {
  switch (mode) {
    case 'NORMAL':
      return 'normal';
    case 'ADVANCE':
      return 'advance';
    case 'FALL_BACK':
      return 'fall_back';
    case 'SURGE':
      return 'surge';
  }
  return mode.toLowerCase();
}

/**
 * MovementPhase._ork11e_setup_reactive_active_move(unit_id, max_inches, source):
 * the active_moves record of a reactive normal move. `pivotValue` is the
 * phase's get_pivot_value_for_unit(unit_id); `positionOf` its _get_model_position.
 * Original positions / rotations cover the unit and its attached characters'
 * alive models, keyed "<unit>:<model id>".
 */
export function reactiveActiveMove(state: Dict, unitId: string, maxInches: number, source: string, pivotValue: unknown, positionOf: (m: Dict) => unknown): Dict {
  const rec: Dict = {
    mode: 'NORMAL',
    mode_locked: true,
    completed: false,
    took_to_skies: false,
    shw_mobile: false,
    move_cap_inches: maxInches,
    advance_roll: 0,
    model_moves: [],
    staged_moves: [],
    original_positions: {},
    original_rotations: {},
    model_distances: {},
    dice_rolls: [],
    battle_shocked: false,
    pivot_value: pivotValue,
    pivot_cost_applied: false,
    group_moves: [],
    group_selection: [],
    group_formation: {},
    is_reactive_move: true,
    reactive_source: 'ork11e',
    ork11e_source: source,
  };
  const all = units(state);
  const group: string[] = [unitId];
  for (const cid of dictOr(dictOr(all[unitId]).attachment_data).attached_characters ?? []) group.push(gstr(cid));
  for (const gid of group) {
    for (const m of dictOr(all[gid]).models ?? []) {
      if (!(m.alive ?? true)) continue;
      const key = `${gid}:${gstr(m.id ?? '')}`;
      rec.original_positions[key] = positionOf(m);
      rec.original_rotations[key] = m.rotation ?? 0.0;
    }
  }
  return rec;
}

/**
 * MovementPhase._ork11e_auto_move_target(player, unit_id, centroid, followup):
 * away from `away_from_unit_id` (goal "away"), else the nearest objective
 * the player does not control (MissionManager.objective_control_state), else
 * the nearest enemy unit centre; null = Vector2.INF.
 */
export function autoMoveTarget(
  state: Dict,
  player: number,
  centroid: V,
  followup: Dict,
  objectiveControl: Dict,
  unitCenter: (u: Dict) => V | null,
  isDestroyed: (u: Dict) => boolean,
): V | null {
  const all = units(state);
  const awayId = gstr(followup.away_from_unit_id ?? '');
  if (gstr(followup.goal ?? '') === 'away' && awayId !== '') {
    const ec = unitCenter(dictOr(all[awayId]));
    if (ec !== null && length(sub(centroid, ec)) > 1.0) return add(centroid, mulS(normalized(sub(centroid, ec)), 24.0 * PX));
  }
  let best: V | null = null;
  let bestD = Infinity;
  for (const obj of dictOr(state.board).objectives ?? []) {
    if (gint(objectiveControl[gstr(obj.id ?? '')] ?? 0, 0) === player) continue;
    const op = obj.position;
    if (op === null || op === undefined) continue;
    const opv = vec(Number(op.x ?? 0), Number(op.y ?? 0));
    const d = dist(centroid, opv);
    if (d < bestD) {
      bestD = d;
      best = opv;
    }
  }
  if (best !== null) return best;
  for (const eid of Object.keys(all)) {
    const e = dictOr(all[eid]);
    if (gint(e.owner, 0) === player || isDestroyed(e)) continue;
    const ec2 = unitCenter(e);
    if (ec2 === null) continue;
    const d = dist(centroid, ec2);
    if (d < bestD) {
      bestD = d;
      best = ec2;
    }
  }
  return best;
}

/**
 * The AI translation search of _ork11e_auto_reactive_move: the centroid of
 * `entries`' positions, the heading (to the target; straight ahead for the
 * player when there is none), the distance cap (cap - 0.05", and short of
 * the target by 1" unless moving away), then 4 fractions x 10 headings until
 * `legal(v)` (the phase's _ork11e_translation_legal) accepts one. null: no
 * legal translation (the unit stays where it is).
 */
export function autoReactiveTranslation(entries: ReadonlyArray<{ pos: V }>, player: number, cap: number, followup: Dict, target: V | null, legal: (v: V) => boolean): V | null {
  if (entries.length === 0) return null;
  let centroid = vec(0, 0);
  for (const e of entries) centroid = add(centroid, e.pos);
  centroid = divS(centroid, entries.length);
  const dir = target !== null && length(sub(target, centroid)) > 1.0 ? normalized(sub(target, centroid)) : vec(0, player === 1 ? -1 : 1);
  let maxPx = Math.max(0.0, cap - 0.05) * PX;
  if (target !== null && gstr(followup.goal ?? '') !== 'away') maxPx = Math.min(maxPx, Math.max(0.5 * PX, length(sub(target, centroid)) - 1.0 * PX));
  for (const frac of [1.0, 0.75, 0.5, 0.25]) {
    for (const ang of [0, 30, -30, 60, -60, 90, -90, 135, -135, 180]) {
      const v = mulS(mulS(rotatedF32(dir, (ang * Math.PI) / 180), maxPx), frac);
      if (legal(v)) return v;
    }
  }
  return null;
}

/** The centroid of `entries` (float32 sum / count), as _ork11e_auto_reactive_move computes it. */
export function centroidOf(entries: ReadonlyArray<{ pos: V }>): V {
  let c = vec(0, 0);
  for (const e of entries) c = add(c, e.pos);
  return divS(c, entries.length);
}
