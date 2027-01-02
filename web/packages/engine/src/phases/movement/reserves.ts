// MovementPhase.gd reinforcements (20.04 INGRESS MOVE, 24.09 Deep Strike):
// PLACE_REINFORCEMENT and PLACE_RAPID_INGRESS_REINFORCEMENT (15.07), the
// set-up overlap gate (03.02), attached characters arriving with their
// bodyguard (24.10, auto-placed when the action omits them), the Custodes
// unit_selected_to_ingress window and the SM drop-pod window sites. Lines
// 2341-2517, 2570-2710, 4152-4920.

import type { Change } from '../../core/diff.ts';
import type { Action, ProcessResult, State } from '../../core/registry.ts';
import { add, dist, f, mulS, TAU, vec } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { str as gdStr } from '../../compat/format.ts';
import { UnitStatus } from '../../state/schema.ts';
import { baseRadiusPx } from '../../geometry/bases.ts';
import { getMoveType } from '../../rules/movetypes/registry.ts';
import type { IngressMove } from '../../rules/movetypes/arrival-moves.ts';
import { consumeWindowDiffs, openStratagemWindow } from '../../engine/windows/queue.ts';
import { currentPlayer, deploymentZoneForPlayer, getUnit, isEmpty } from '../base.ts';
import { modelOutsideBoard, modelsOverlapPx, zonePolyPx, shapeWhollyInPolygon } from '../setup/placement.ts';
import { unitHasDeepStrike } from '../setup/queries.ts';
import { modelDistancePxState } from '../../rules/state-geometry.ts';
import { unported } from '../unported.ts';
import { result, logPhase } from './context.ts';
import type { MCtx } from './context.ts';
import { checkModelsCoherency, isTouchingWithinTolerance, keywordsOf, overlapsWallAt, posDict } from './geometry.ts';
import { ml, mlGet, setMl } from './local.ts';
import type { Dict } from './local.ts';
import { moveEnv, requestDeferredObjectiveCheck, withEnemyEndedMove } from './moves.ts';
import { checkFireOverwatchOpportunity } from './reactive.ts';
import { completeMovementPhase } from './end.ts';
import { pmOverlapsPolygonPx } from '../../geometry/polygon.ts';
import { pxModelFromState } from '../../rules/state-geometry.ts';
import { cloneStructured } from '../../core/structured-clone.ts';
import { owned } from '../../core/diff.ts';
import { godotDefect } from '../../engine/defects.ts';

const truthy = (v: unknown): boolean => v !== null && v !== undefined && v !== false && v !== 0 && v !== '';
const gdInt = (v: unknown): number => Math.trunc(Number(v ?? 0)) || 0;
const has = (o: unknown, k: string): boolean => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);

/** MovementPhase._reinforcement_pos_to_vec2: Vector2 / {x, y} / [x, y], else null. */
export function posToVec(pos: unknown): V | null {
  if (pos === null || pos === undefined) return null;
  if (Array.isArray(pos)) return pos.length >= 2 ? vec(Number(pos[0]), Number(pos[1])) : null;
  if (typeof pos === 'object' && has(pos, 'x') && has(pos, 'y')) return vec(Number((pos as Dict).x), Number((pos as Dict).y));
  return null;
}

interface ArrivalGroup {
  unit_id: string;
  unit: Dict;
  positions: unknown[];
  rotations: unknown[];
  check_board_bounds: boolean;
}

/** MovementPhase._collect_arrival_groups: the bodyguard first, then every attached CHARACTER still in reserves. */
function collectArrivalGroups(m: MCtx, unit: Dict, unitId: string, positions: unknown[], rotations: unknown[], action: Action): ArrivalGroup[] {
  const groups: ArrivalGroup[] = [{ unit_id: unitId, unit, positions, rotations, check_board_bounds: false }];
  const cp = (action.character_model_positions ?? {}) as Dict;
  const cr = (action.character_model_rotations ?? {}) as Dict;
  for (const cidU of (unit.attachment_data?.attached_characters ?? []) as unknown[]) {
    const cid = gdStr(cidU);
    const cu = getUnit(m.state, cid);
    if (isEmpty(cu)) continue;
    if ((cu.status ?? 0) != UnitStatus.IN_RESERVES) continue;
    groups.push({ unit_id: cid, unit: cu, positions: (cp[cid] ?? []) as unknown[], rotations: (cr[cid] ?? []) as unknown[], check_board_bounds: true });
  }
  return groups;
}

/** MovementPhase._validate_reinforcement_setup_overlaps (03.02). */
function validateSetupOverlaps(m: MCtx, groups: ArrivalGroup[]): Dict {
  const errors: string[] = [];
  const arriving = new Set(groups.map((g) => g.unit_id));
  const placed: Dict[] = [];
  const units = (m.state.units ?? {}) as Dict;
  for (const g of groups) {
    const models = (g.unit.models ?? []) as Dict[];
    const kw = keywordsOf(g.unit);
    for (let i = 0; i < g.positions.length; i++) {
      if (i >= models.length) break;
      const pos = g.positions[i];
      if (pos === null || pos === undefined || (models[i].alive ?? true) === false) continue;
      const pv = posToVec(pos);
      if (pv === null) continue;
      const check: Dict = { ...models[i], position: posDict(pv) };
      if (i < g.rotations.length && g.rotations[i] !== null && g.rotations[i] !== undefined) check.rotation = Number(g.rotations[i]);
      const label = gdStr(check.id ?? `m${i + 1}`);
      let found = false;
      for (const oid of Object.keys(units)) {
        if (arriving.has(oid)) continue;
        for (const om of (units[oid].models ?? []) as Dict[]) {
          if ((om.alive ?? true) === false || om.position === null || om.position === undefined) continue;
          if (modelsOverlapPx(check, om) && !isTouchingWithinTolerance(check, om)) {
            errors.push(`Model ${label} cannot be set up overlapping a model of ${oid}`);
            found = true;
            break;
          }
        }
        if (found) break;
      }
      for (const pm of placed) {
        if (modelsOverlapPx(check, pm) && !isTouchingWithinTolerance(check, pm)) {
          errors.push(`Models ${label} and ${gdStr(pm.id ?? '?')} of the arriving unit cannot be set up overlapping each other`);
          break;
        }
      }
      if (overlapsWallAt(m.ctx, m.state, check, pv, kw.map(String))) errors.push(`Model ${label} cannot be set up overlapping a wall`);
      // GODOT DEFECT Z3-8 (.llm/godot-defects-copied.md): MovementPhase._collect_arrival_groups turns the board-bounds test
      // on for the attached CHARACTERS only (check_board_bounds), and the 11e ingress template (IngressMove.validate_setup)
      // has none, so a Deep Strike bodyguard set up partly or wholly off the battlefield is accepted (Godot live check:
      // .llm/evidence/z1-arrival-clicks/godot/result-ds-offboard.json). Fixed: every arriving model is tested.
      if ((g.check_board_bounds || !godotDefect(m.ctx, 'Z3-8')) && modelOutsideBoard(pv, check, m.state)) errors.push(`Model ${label} cannot be set up off the battlefield`);
      placed.push(check);
    }
  }
  return { valid: errors.length === 0, errors };
}

/** AI4-RI-NULLPOS fixed: the refusal for an arrival that does not set up every alive model (null when it does). */
function arrivalNullPosErrors(unit: Dict, unitId: string, posArr: readonly unknown[]): { valid: false; errors: string[] } | null {
  const models = (unit.models ?? []) as Dict[];
  if (!models.some((mo) => (mo.alive ?? true) !== false)) return { valid: false, errors: [`${unitId} has no models left to set up`] };
  const missing: number[] = [];
  for (let i = 0; i < models.length; i++) if ((models[i].alive ?? true) !== false && posToVec(posArr[i]) === null) missing.push(i);
  if (missing.length > 0) return { valid: false, errors: [`Every model must be set up: no position for model(s) ${missing.join(', ')} of ${unitId}`] };
  return null;
}

/**
 * A per-model set-up check: the board's per-model arrival (Godot DeploymentController: each model placed and judged on
 * its own) validates a PLACE action that sets up the one model being placed (`per_model_check: true`). It is judged by
 * every per-model rule, but not by the AI4-RI-NULLPOS "every model must be set up" rule, which is for the set-up as
 * confirmed; and it is never a set-up itself (processPlaceReinforcement / processPlaceRapidIngressReinforcement refuse
 * it). Without this, in the fixed profile every per-model click was refused "Every model must be set up: no position
 * for model(s) 1..5" (integrator, human-game --active --profile fixed, cf_g01 seq 178 / 214).
 */
export function isPerModelCheck(action: Action): boolean {
  return (action as Dict).per_model_check === true;
}

const PER_MODEL_CHECK_REFUSAL = 'A per-model set-up check (per_model_check) is not a set-up: confirm the placed models instead';

/**
 * MovementPhase._validate_place_reinforcement (11e branch: the 20.04 ingress template).
 * GODOT DEFECT Z3-6: the 11e branch checks no unit coherency (IngressMove.validate_setup has no coherency test; the
 * 10e branch's _check_models_coherency is never reached) — only Godot's UI Confirm stops an incoherent arrival.
 * Fixed behind the switch: 03.03 UNIT COHERENCY over the arriving models — the unit and its attached characters, one
 * unit on the battlefield (2" to a mate and 9" to every other model); a per-model check (one model placed so far) is
 * not a set-up and is not checked.
 */
export function validatePlaceReinforcement(m: MCtx, action: Action): Dict {
  const errors: string[] = [];
  for (const f of ['unit_id', 'model_positions']) if (!has(action, f)) errors.push('Missing required field: ' + f);
  if (errors.length > 0) return { valid: false, errors };
  const unitId = gdStr(action.unit_id);
  const positions = action.model_positions;
  const unit = getUnit(m.state, unitId);
  if (isEmpty(unit)) return { valid: false, errors: ['Unit not found: ' + unitId] };
  if ((unit.status ?? 0) != UnitStatus.IN_RESERVES) return { valid: false, errors: ['Unit is not in reserves: ' + unitId] };
  const active = currentPlayer(m.state);
  if ((unit.owner ?? 0) != active) return { valid: false, errors: ['Unit does not belong to active player'] };
  const henv = { ctx: m.ctx, state: m.state };
  let round = gdInt(m.state.meta?.battle_round ?? 1);
  round = gdInt(m.ctx.codex.fold('ingress_battle_round', henv, unit, round));
  if (round < 2 && !m.ctx.codex.any('can_ingress_first_round', henv, unit) && !m.ctx.codex.any('allows_first_round_ingress', henv, unit)) {
    return { valid: false, errors: [`Reserves cannot arrive until Battle Round 2 (currently Round ${round})`] };
  }
  const reserveType = has(unit, 'reserve_type') ? gdStr(unit.reserve_type) : 'strategic_reserves';
  const placementType = has(action, 'placement_type') ? gdStr(action.placement_type) : reserveType;
  if (placementType === 'deep_strike' && reserveType === 'strategic_reserves' && !unitHasDeepStrike(m.ctx, m.state, unitId)) {
    return { valid: false, errors: ['Unit does not have Deep Strike ability — cannot use Deep Strike placement rules'] };
  }
  const posArr = Array.isArray(positions) ? positions : [];
  // GODOT DEFECT AI4-RI-NULLPOS: the own-turn arrival has the same gap as Rapid Ingress: Godot skips a null position and
  // checks the placed models only, so a unit with no alive model (or an alive model with no position) "arrives". Fixed
  // behind the switch: every alive model of the arriving unit needs a position, and a unit with none cannot arrive.
  if (!godotDefect(m.ctx, 'AI4-RI-NULLPOS') && !isPerModelCheck(action)) {
    const np = arrivalNullPosErrors(unit, unitId, posArr);
    if (np !== null) return np;
  }
  const groups = collectArrivalGroups(m, unit, unitId, posArr, (action.model_rotations ?? []) as unknown[], action);
  if (Array.isArray(positions)) {
    const ov = validateSetupOverlaps(m, groups);
    if (!ov.valid) return ov;
  }
  const posVecs: V[] = [];
  const posModels: Dict[] = [];
  for (const g of groups) {
    const gm = (g.unit.models ?? []) as Dict[];
    for (let pi = 0; pi < g.positions.length; pi++) {
      const p = g.positions[pi];
      if (p === null || p === undefined) continue;
      const pv = posToVec(p);
      if (pv === null) continue;
      posVecs.push(pv);
      const md: Dict = pi < gm.length && gm[pi] !== null && typeof gm[pi] === 'object' ? { ...gm[pi] } : {};
      if (pi < g.rotations.length && g.rotations[pi] !== null && g.rotations[pi] !== undefined) md.rotation = Number(g.rotations[pi]);
      posModels.push(md);
    }
  }
  const zone = zonePolyPx(deploymentZoneForPlayer(m.state, 3 - active));
  const size = (m.state.board?.size ?? {}) as Dict;
  const check = (getMoveType('ingress') as IngressMove).validateSetup(moveEnv(m), unitId, m.state, posVecs, {
    battle_round: round,
    deep_strike: placementType === 'deep_strike',
    board_size_inches: { x: Number(size.width), y: Number(size.height) },
    opponent_zone: zone,
    models: posModels,
  });
  if (!check.valid) return { valid: false, errors: check.errors };
  // GODOT DEFECT Z3-6 (fixed): the arrival is set up in unit coherency (03.03), bodyguard and characters together
  if (!godotDefect(m.ctx, 'Z3-6') && !isPerModelCheck(action)) {
    const finals: Dict[] = [];
    for (const g of groups) {
      const gm = (g.unit.models ?? []) as Dict[];
      for (let pi = 0; pi < g.positions.length && pi < gm.length; pi++) {
        if ((gm[pi].alive ?? true) === false) continue;
        const pv = posToVec(g.positions[pi]);
        if (pv === null) continue;
        const md: Dict = { ...gm[pi], position: posDict(pv) };
        if (pi < g.rotations.length && g.rotations[pi] !== null && g.rotations[pi] !== undefined) md.rotation = Number(g.rotations[pi]);
        finals.push(md);
      }
    }
    const coh = checkModelsCoherency(m.ctx, finals);
    if (!coh.valid) return { valid: false, errors: coh.errors };
  }
  logPhase(m, () => `[11e] Ingress set-up validated for ${unitId} (${placementType}, round ${round})`);
  return { valid: true, errors: [] };
}

/** MovementPhase._arrival_footprint. */
function arrivalFootprint(unit: Dict, positions: unknown[], rotations: unknown[]): Dict[] {
  const out: Dict[] = [];
  const models = (unit.models ?? []) as Dict[];
  for (let i = 0; i < positions.length; i++) {
    if (i >= models.length) break;
    if ((models[i].alive ?? true) === false) continue;
    const pv = posToVec(positions[i]);
    if (pv === null) continue;
    const mo: Dict = { ...models[i], position: posDict(pv) };
    if (i < rotations.length && rotations[i] !== null && rotations[i] !== undefined) mo.rotation = Number(rotations[i]);
    out.push(mo);
  }
  return out;
}

/** MovementPhase._auto_placement_spot_is_clear. */
function autoSpotClear(m: MCtx, candidate: Dict, footprint: readonly Dict[], keywords: readonly unknown[], owner: number): boolean {
  for (const o of footprint) if (modelsOverlapPx(candidate, o)) return false;
  const minEnemyPx = 8.0 * 40.0;
  const units = (m.state.units ?? {}) as Dict;
  for (const oid of Object.keys(units)) {
    const ou = units[oid] as Dict;
    const enemy = gdInt(ou.owner) !== owner;
    for (const om of (ou.models ?? []) as Dict[]) {
      if ((om.alive ?? true) === false || om.position === null || om.position === undefined) continue;
      if (modelsOverlapPx(candidate, om)) return false;
      if (enemy && modelDistancePxState(candidate, om) <= minEnemyPx) return false;
    }
  }
  const pos = posToVec(candidate.position)!;
  if (overlapsWallAt(m.ctx, m.state, candidate, pos, keywords.map(String))) return false;
  if (modelOutsideBoard(pos, candidate, m.state)) return false;
  return true;
}

/** MovementPhase._auto_place_attached_character_model: the first clear spot on rings around the squad's centre. */
function autoPlaceAttachedCharacterModel(m: MCtx, charModel: Dict, charUnit: Dict, positions: unknown[], footprint: readonly Dict[]): V | null {
  let sum = vec(0, 0);
  let n = 0;
  for (const p of positions) {
    const pv = posToVec(p);
    if (pv !== null) {
      sum = add(sum, pv);
      n += 1;
    }
  }
  if (n === 0) return null;
  const anchor = vec(sum.x / n, sum.y / n);
  const kw = keywordsOf(charUnit);
  const owner = gdInt(charUnit.owner);
  const step = Math.max(baseRadiusPx(Number(charModel.base_mm ?? 32)) * 2.0, 40.0);
  const cand: Dict = { ...charModel };
  for (let ring = 1; ring < 13; ring++) {
    const radius = step * ring;
    for (let spoke = 0; spoke < 12; spoke++) {
      const angle = (TAU * spoke) / 12.0;
      const p = add(anchor, mulS(vec(Math.cos(angle), Math.sin(angle)), radius));
      cand.position = posDict(p);
      if (autoSpotClear(m, cand, footprint, kw, owner)) return p;
    }
  }
  logPhase(m, 'WARNING: no clear auto-placement spot for attached character; using squad centre offset');
  return add(anchor, vec(step, 0.0));
}

/** The position / rotation / status diffs of an arriving unit and its attached characters (shared by both placements). */
function arrivalChanges(m: MCtx, action: Action, unitId: string, positions: unknown[], rotations: unknown[]): { changes: Change[]; attached: string[] } {
  const changes: Change[] = [];
  for (let i = 0; i < positions.length; i++) {
    const pos = positions[i] as Dict | null;
    if (pos === null || pos === undefined) continue;
    const pv = posToVec(pos);
    changes.push({ op: 'set', path: `units.${unitId}.models.${i}.position`, value: owned({ x: Array.isArray(pos) ? pv!.x : Number(pos.x), y: Array.isArray(pos) ? pv!.y : Number(pos.y) }) });
    if (i < rotations.length && rotations[i] !== null && rotations[i] !== undefined) changes.push({ op: 'set', path: `units.${unitId}.models.${i}.rotation`, value: rotations[i] });
  }
  changes.push({ op: 'set', path: `units.${unitId}.status`, value: UnitStatus.DEPLOYED });
  changes.push({ op: 'set', path: `units.${unitId}.arrived_from_reserves_turn`, value: gdInt(m.state.meta?.battle_round ?? 1) });
  changes.push(...getMoveType('ingress')!.afterMovingEffects(moveEnv(m), unitId, {}));
  logPhase(m, () => `[11e] ${unitId} arrived via ingress move (may charge; no further moves this phase)`);
  return { changes, attached: [] };
}

/** Deploy the attached characters still in reserves with their bodyguard (positions from the action or auto-placed). */
function attachedArrivalChanges(m: MCtx, action: Action, unit: Dict, positions: unknown[], rotations: unknown[]): { changes: Change[]; attached: string[] } {
  const changes: Change[] = [];
  const attached = ((unit.attachment_data?.attached_characters ?? []) as unknown[]).map(gdStr);
  const cpos = (action.character_model_positions ?? {}) as Dict;
  const crot = (action.character_model_rotations ?? {}) as Dict;
  const footprint = arrivalFootprint(unit, positions, rotations);
  for (const cid of attached) {
    const cu = getUnit(m.state, cid);
    if ((cu.status ?? 0) != UnitStatus.IN_RESERVES) continue;
    const cps = (cpos[cid] ?? []) as unknown[];
    const crs = (crot[cid] ?? []) as unknown[];
    const cms = (cu.models ?? []) as Dict[];
    for (let ci = 0; ci < cms.length; ci++) {
      let p: V | null = ci < cps.length ? posToVec(cps[ci]) : null;
      const r = ci < crs.length && crs[ci] !== null && crs[ci] !== undefined ? Number(crs[ci]) : null;
      if (p === null) p = autoPlaceAttachedCharacterModel(m, cms[ci], cu, positions, footprint);
      if (p !== null) {
        changes.push({ op: 'set', path: `units.${cid}.models.${ci}.position`, value: owned(posDict(p)) });
        if (r !== null) changes.push({ op: 'set', path: `units.${cid}.models.${ci}.rotation`, value: r });
        const fm: Dict = { ...cms[ci], position: posDict(p) };
        if (r !== null) fm.rotation = r;
        footprint.push(fm);
      }
    }
    changes.push({ op: 'set', path: `units.${cid}.status`, value: UnitStatus.DEPLOYED });
    logPhase(m, () => `Attached character ${gdStr(cu.meta?.name ?? cid)} arrived with bodyguard from reserves`);
  }
  return { changes, attached };
}

/** MovementPhase._cus11e_ingress_window_before_placement: null = place now; else the result of the action that paused. */
function ingressWindowBeforePlacement(m: MCtx, action: Action): ProcessResult | null {
  const unitId = gdStr(action.unit_id ?? '');
  const asked = mlGet(m.state, '_cus11e_ingress_asked');
  if (unitId === '' || has(asked, unitId)) return null;
  asked[unitId] = true;
  setMl(m.tx, '_cus11e_ingress_asked', asked);
  const owner = gdInt(getUnit(m.state, unitId).owner ?? currentPlayer(m.state));
  const mark = m.w.run.syncDiffs.length;
  if (openStratagemWindow(m.w, owner, 'unit_selected_to_ingress', { phase: 'movement', unit_id: unitId }, '_cus11e_resume_after_ingress_window')) {
    setMl(m.tx, '_cus11e_held_ingress_action', cloneStructured(action) as Dict);
    logPhase(m, () => `Reinforcement ${unitId} held — waiting for Player ${owner}'s unit_selected_to_ingress decision`);
    return result(true, []);
  }
  if (m.w.run.syncDiffs.length === mark) return null;
  // An AI decision made synchronously: place now (its diffs are already applied and ride window_sync_diffs).
  return processPlaceReinforcementTail(m, action);
}

/** Resume: unit_selected_to_ingress answered — place the held reinforcement. */
export function resumeAfterIngressWindow(m: MCtx, rctx: Dict): ProcessResult {
  const unitId = gdStr(rctx.unit_id ?? '');
  const held = ml(m.state)._cus11e_held_ingress_action ?? {};
  if (Object.keys(held).length > 0 && gdStr(held.unit_id ?? '') === unitId) {
    setMl(m.tx, '_cus11e_held_ingress_action', {});
    logPhase(m, () => `unit_selected_to_ingress answered — placing the held reinforcement ${unitId}`);
    return processPlaceReinforcement(m, cloneStructured(held) as Action);
  }
  m.tx.emit({ type: 'phase_signal', name: 'cus11e_ingress_unit_ready', data: { unit_id: unitId } });
  return result(true, [], '', { cus11e_ingress_unit_ready: unitId });
}

/** CUS11E_SELECT_INGRESS_UNIT validation. */
export function validateSelectIngress(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.unit_id ?? '');
  const unit = getUnit(m.state, unitId);
  if (isEmpty(unit)) return { valid: false, errors: ['Unit not found: ' + unitId] };
  if (gdInt(unit.status) !== UnitStatus.IN_RESERVES) return { valid: false, errors: [`${unitId} is not in reserves`] };
  if (gdInt(unit.owner) !== currentPlayer(m.state)) return { valid: false, errors: [`${unitId} does not belong to the active player`] };
  return { valid: true, errors: [] };
}

/** MovementPhase._cus11e_process_select_ingress. */
export function processSelectIngress(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.unit_id ?? '');
  const asked = mlGet(m.state, '_cus11e_ingress_asked');
  if (has(asked, unitId)) return result(true, [], '', { cus11e_ingress_unit_ready: unitId });
  asked[unitId] = true;
  setMl(m.tx, '_cus11e_ingress_asked', asked);
  const owner = gdInt(getUnit(m.state, unitId).owner ?? currentPlayer(m.state));
  if (openStratagemWindow(m.w, owner, 'unit_selected_to_ingress', { phase: 'movement', unit_id: unitId }, '_cus11e_resume_after_ingress_window')) {
    logPhase(m, () => `Waiting for Player ${owner}'s unit_selected_to_ingress stratagem decision (${unitId})`);
    return result(true, []);
  }
  return result(true, [], '', { cus11e_ingress_unit_ready: unitId });
}

/** MovementPhase._process_place_reinforcement. */
export function processPlaceReinforcement(m: MCtx, action: Action): ProcessResult {
  if (isPerModelCheck(action)) return { success: false, error: PER_MODEL_CHECK_REFUSAL };
  const held = ingressWindowBeforePlacement(m, action);
  if (held !== null) return held;
  return processPlaceReinforcementTail(m, action);
}

function processPlaceReinforcementTail(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.unit_id);
  const positions = (action.model_positions ?? []) as unknown[];
  const rotations = (action.model_rotations ?? []) as unknown[];
  const henv = { ctx: m.ctx, state: m.state };
  const { changes } = arrivalChanges(m, action, unitId, positions, rotations);
  changes.push(...(m.ctx.codex.concat('on_ingress_move_ended', henv, unitId, positions) as Change[]));
  const unit = getUnit(m.state, unitId);
  const together = attachedArrivalChanges(m, action, unit, positions, rotations);
  changes.push(...together.changes);
  // (REPOSITION-ATTACHED: leaders that left the table with the unit carry the same marks)
  for (const id of together.attached) for (const flag of ['acrobatic_escape_reserves', 'strategic_reserves_redeploy']) if (truthy(getUnit(m.state, id).flags?.[flag] ?? false)) changes.push({ op: 'remove', path: `units.${id}.flags.${flag}` });
  if (truthy(unit.flags?.acrobatic_escape_reserves ?? false)) changes.push({ op: 'remove', path: `units.${unitId}.flags.acrobatic_escape_reserves` });
  if (truthy(unit.flags?.strategic_reserves_redeploy ?? false)) changes.push({ op: 'remove', path: `units.${unitId}.flags.strategic_reserves_redeploy` });
  m.tx.apply('mid_action', changes);
  const reserveType = has(unit, 'reserve_type') ? gdStr(unit.reserve_type) : 'strategic_reserves';
  const placement = has(action, 'placement_type') ? gdStr(action.placement_type) : reserveType;
  logPhase(m, () => `Reinforcement arrived: ${gdStr(unit.meta?.name ?? unitId)} via ${placement === 'deep_strike' ? 'Deep Strike' : 'Strategic Reserves'}`);
  requestDeferredObjectiveCheck(m);
  const homer = m.ctx.codex.concat('on_reinforcement_set_up', henv, unitId) as Change[];
  if (homer.length > 0) {
    m.tx.apply('mid_action', homer);
    changes.push(...homer);
  }
  // WP-M4a DROP POD ASSAULT: the embarked units disembark as the Drop Pod lands (MovementPhase.gd:4840-4844).
  const dp = sm11eDropPodWindow(m, unitId, changes);
  if (dp !== null) return dp;
  return sm11eReinforcementTail(m, unitId, changes);
}

/**
 * MovementPhase._sm11e_drop_pod_window (:4868-4885): a Drop Pod with embarked
 * units was just set up (SMAbilitiesA.drop_pod_landed) — open its owner's
 * sm11e_drop_pod_landed window; null = nothing to do (the caller continues
 * with its own tail).
 */
function sm11eDropPodWindow(m: MCtx, unitId: string, changes: Change[]): ProcessResult | null {
  const dp = m.ctx.codex.first('drop_pod_landed', { ctx: m.ctx, state: m.state }, unitId) as Dict | undefined;
  if (dp === undefined || dp === null || Object.keys(dp).length === 0) return null;
  const diffs = (dp.diffs ?? []) as Change[];
  m.tx.apply('mid_action', diffs);
  changes.push(...diffs);
  if (((dp.units ?? []) as unknown[]).length === 0) return null;
  const owner = Math.trunc(Number(getUnit(m.state, unitId).owner ?? currentPlayer(m.state)));
  if (openStratagemWindow(m.w, owner, 'sm11e_drop_pod_landed', { phase: 'movement', unit_id: unitId }, '_sm11e_resume_after_drop_pod_window')) {
    logPhase(m, () => `Drop Pod Assault: waiting for Player ${owner} to disembark the units in ${unitId}`);
    return result(true, [...changes, ...consumeWindowDiffs(m.w)]);
  }
  changes.push(...consumeWindowDiffs(m.w));
  return sm11eReinforcementTail(m, unitId, changes);
}

/** MovementPhase._sm11e_resume_after_drop_pod_window (:4889-4890): the rest of the set-up. */
export function sm11eResumeAfterDropPodWindow(m: MCtx, rctx: Dict): ProcessResult {
  return sm11eReinforcementTail(m, gdStr(rctx.unit_id ?? ''), []);
}

/** MovementPhase._sm11e_reinforcement_tail (:4911-4920): the tail of _process_place_reinforcement. */
function sm11eReinforcementTail(m: MCtx, unitId: string, changes: Change[]): ProcessResult {
  setMl(m.tx, '_ork11e_eem_pending', { unit_id: unitId, move_type: 'ingress' });
  setMl(m.tx, '_ork11e_pending_move_changes', []);
  checkFireOverwatchOpportunity(m, unitId, 'reinforcement set up');
  return withEnemyEndedMove(m, result(true, changes));
}

/** MovementPhase._validate_place_rapid_ingress_reinforcement (legacy set-up checks + coherency). */
export function validatePlaceRapidIngressReinforcement(m: MCtx, action: Action): Dict {
  const errors: string[] = [];
  const l = ml(m.state);
  if (gdStr(l._rapid_ingress_unit_id ?? '') === '') return { valid: false, errors: ['No Rapid Ingress unit selected — use USE_RAPID_INGRESS first'] };
  for (const f of ['unit_id', 'model_positions']) if (!has(action, f)) errors.push('Missing required field: ' + f);
  if (errors.length > 0) return { valid: false, errors };
  const unitId = gdStr(action.unit_id);
  if (unitId !== gdStr(l._rapid_ingress_unit_id)) return { valid: false, errors: [`Unit ${unitId} is not the selected Rapid Ingress unit (${gdStr(l._rapid_ingress_unit_id)})`] };
  const positions = action.model_positions;
  const unit = getUnit(m.state, unitId);
  if (isEmpty(unit)) return { valid: false, errors: ['Unit not found: ' + unitId] };
  if ((unit.status ?? 0) != UnitStatus.IN_RESERVES) return { valid: false, errors: ['Unit is not in reserves: ' + unitId] };
  const player = gdInt(l._rapid_ingress_player);
  if ((unit.owner ?? 0) != player) return { valid: false, errors: [`Unit does not belong to player ${player}`] };
  const round = gdInt(m.state.meta?.battle_round ?? 1);
  if (round < 2) return { valid: false, errors: [`Reserves cannot arrive until Battle Round 2 (currently Round ${round})`] };
  const reserveType = has(unit, 'reserve_type') ? gdStr(unit.reserve_type) : 'strategic_reserves';
  const placementType = has(action, 'placement_type') ? gdStr(action.placement_type) : reserveType;
  if (placementType === 'deep_strike' && reserveType === 'strategic_reserves' && !unitHasDeepStrike(m.ctx, m.state, unitId)) {
    return { valid: false, errors: ['Unit does not have Deep Strike ability — cannot use Deep Strike placement rules'] };
  }
  const posArr = Array.isArray(positions) ? positions : [];
  // GODOT DEFECT AI4-RI-NULLPOS: Godot skips a null position (`if pos == null: continue`) and checks coherency over
  // the placed models only, so a set-up that places none of the unit (every model_positions entry null) is accepted
  // and the unit "arrives" with no model on the table (Z2 human-game, g70 seq 439: Deffkoptas B). Fixed behind the
  // switch: every alive model of the arriving unit needs a position (20.04 / 24.10: the unit is set up).
  if (!godotDefect(m.ctx, 'AI4-RI-NULLPOS') && !isPerModelCheck(action)) {
    const np = arrivalNullPosErrors(unit, unitId, posArr);
    if (np !== null) return np;
  }
  const groups = collectArrivalGroups(m, unit, unitId, posArr, (action.model_rotations ?? []) as unknown[], action);
  if (Array.isArray(positions)) {
    const ov = validateSetupOverlaps(m, groups);
    if (!ov.valid) return ov;
  }
  const henv = { ctx: m.ctx, state: m.state };
  const homer = Array.isArray(positions) && m.ctx.codex.any('homer_setup_ok', henv, unitId, positions);
  if (Array.isArray(positions)) {
    const size = (m.state.board?.size ?? {}) as Dict;
    const bw = Number(size.width);
    const bh = Number(size.height);
    for (const g of groups) {
      const gm = (g.unit.models ?? []) as Dict[];
      const label = g.unit_id === unitId ? '' : `${gdStr(g.unit.meta?.name ?? g.unit_id)} `;
      for (let i = 0; i < g.positions.length; i++) {
        const pos = posToVec(g.positions[i]);
        if (pos === null) continue;
        const xi = pos.x / 40.0;
        const yi = pos.y / 40.0;
        if (xi < 0 || xi > bw || yi < 0 || yi > bh) {
          errors.push(`${label}Model ${i}: position is off the board`);
          continue;
        }
        const md: Dict = i < gm.length ? gm[i] : {};
        const myR = Number(md.base_mm ?? 32) / 2.0 / 25.4;
        for (const e of enemyModelPositions(m.state, player)) {
          const edge = dist(pos, vec(e.x, e.y)) / 40.0 - myR - Number(e.base_mm) / 2.0 / 25.4;
          if (edge < 8.0) {
            errors.push(`${label}Model ${i}: must be >8" from enemy models (currently ${edge.toFixed(1)}")`);
            break;
          }
        }
        if (placementType === 'strategic_reserves' && !homer) {
          const minEdge = Math.min(xi, bw - xi, yi, bh - yi);
          if (!whollyWithinSetupDistance(pos, md, g.rotations, i, bw, bh)) errors.push(`${label}Model ${i}: Strategic Reserves must be set up wholly within 6" of a battlefield edge (base reaches ${(minEdge + myR).toFixed(1)}")`);
          if (round < 3) {
            const probe = dzProbe(md, pos, g.rotations, i);
            const zone = zonePolyPx(deploymentZoneForPlayer(m.state, currentPlayer(m.state)));
            if (modelOverlapsPolygon(probe, zone)) errors.push(`${label}Model ${i}: Strategic Reserves cannot arrive in the opponent's deployment zone before battle round 3`);
          }
        }
        for (const o of omniScramblerPositions(m.state, player)) {
          const edge = dist(pos, vec(o.x, o.y)) / 40.0 - myR - Number(o.base_mm) / 2.0 / 25.4;
          if (edge < 12.0) {
            errors.push(`${label}Model ${i}: cannot be set up within 12" of enemy Omni-scramblers (${gdStr(o.unit_name ?? 'unknown')}) (currently ${edge.toFixed(1)}")`);
            break;
          }
        }
      }
    }
  }
  if (errors.length === 0 && Array.isArray(positions)) errors.push(...((m.ctx.codex.concat('homer_setup_errors', henv, unitId, positions) as unknown[]).map(gdStr)));
  if (errors.length === 0) {
    const finals: Dict[] = [];
    const models = (unit.models ?? []) as Dict[];
    for (let i = 0; i < posArr.length; i++) {
      if (posArr[i] === null || posArr[i] === undefined) continue;
      if (i >= models.length) break;
      if ((models[i].alive ?? true) === false) continue;
      finals.push({ ...models[i], position: posArr[i] });
    }
    const coh = checkModelsCoherency(m.ctx, finals);
    if (!coh.valid) errors.push(...coh.errors);
  }
  return { valid: errors.length === 0, errors };
}

function dzProbe(md: Dict, pos: V, rotations: unknown[], i: number): Dict {
  const p: Dict = { ...md, position: posDict(pos) };
  if (i < rotations.length && rotations[i] !== null && rotations[i] !== undefined) p.rotation = Number(rotations[i]);
  return p;
}

/** MovementPhase._wholly_within_setup_distance: the base wholly inside one of the four 6" edge bands. */
function whollyWithinSetupDistance(pos: V, md: Dict, rotations: unknown[], i: number, bw: number, bh: number): boolean {
  const probe = dzProbe(md, pos, rotations, i);
  const w = bw * 40.0;
  const h = bh * 40.0;
  const b = 6.0 * 40.0;
  const bands: V[][] = [
    [vec(0, 0), vec(w, 0), vec(w, b), vec(0, b)],
    [vec(0, h - b), vec(w, h - b), vec(w, h), vec(0, h)],
    [vec(0, 0), vec(b, 0), vec(b, h), vec(0, h)],
    [vec(w - b, 0), vec(w, 0), vec(w, h), vec(w - b, h)],
  ];
  const rot = Number(probe.rotation ?? 0.0);
  return bands.some((band) => shapeWhollyInPolygon(pos, probe, rot, band));
}


/** Measurement.model_overlaps_polygon(model, poly px). */
function modelOverlapsPolygon(model: Dict, poly: V[]): boolean {
  if (poly.length < 3) return false;
  return pmOverlapsPolygonPx(pxModelFromState(model), poly);
}

/** GameState.get_enemy_model_positions(player) (also preview/movement's exclusion bubbles). */
export function enemyModelPositions(state: State, player: number): Array<{ x: number; y: number; base_mm: number }> {
  const out: Array<{ x: number; y: number; base_mm: number }> = [];
  const units = (state.units ?? {}) as Dict;
  for (const id of Object.keys(units)) {
    const u = units[id] as Dict;
    if (u.owner == player) continue;
    if (u.status != UnitStatus.DEPLOYED && u.status != UnitStatus.MOVED) continue;
    for (const mo of (u.models ?? []) as Dict[]) {
      if (mo.position !== null && mo.position !== undefined && (mo.alive ?? true) !== false) out.push({ x: Number(mo.position.x ?? 0), y: Number(mo.position.y ?? 0), base_mm: Number(mo.base_mm ?? 32) });
    }
  }
  return out;
}

/** GameState.get_omni_scrambler_positions(player): opposing models of units with Omni-scramblers (also preview/movement). */
export function omniScramblerPositions(state: State, player: number): Array<{ x: number; y: number; base_mm: number; unit_name: string }> {
  const out: Array<{ x: number; y: number; base_mm: number; unit_name: string }> = [];
  const units = (state.units ?? {}) as Dict;
  for (const id of Object.keys(units)) {
    const u = units[id] as Dict;
    if (u.owner == player) continue;
    if (u.status != UnitStatus.DEPLOYED && u.status != UnitStatus.MOVED) continue;
    const abilities = (u.meta?.abilities ?? []) as unknown[];
    const hasOmni = abilities.some((a) => (typeof a === 'string' ? a : gdStr((a as Dict)?.name ?? '')) === 'Omni-scramblers');
    if (!hasOmni) continue;
    for (const mo of (u.models ?? []) as Dict[]) {
      if (mo.position !== null && mo.position !== undefined && (mo.alive ?? true) !== false) out.push({ x: Number(mo.position.x ?? 0), y: Number(mo.position.y ?? 0), base_mm: Number(mo.base_mm ?? 32), unit_name: gdStr(u.meta?.name ?? id) });
    }
  }
  return out;
}

/** MovementPhase._process_place_rapid_ingress_reinforcement: the arrival, then the phase ends. */
export function processPlaceRapidIngressReinforcement(m: MCtx, action: Action): ProcessResult {
  if (isPerModelCheck(action)) return { success: false, error: PER_MODEL_CHECK_REFUSAL };
  const unitId = gdStr(action.unit_id);
  const positions = (action.model_positions ?? []) as unknown[];
  const rotations = (action.model_rotations ?? []) as unknown[];
  const henv = { ctx: m.ctx, state: m.state };
  const changes: Change[] = [...(m.ctx.codex.concat('on_rapid_ingress_setup', henv, unitId, positions) as Change[])];
  changes.push(...arrivalChanges(m, action, unitId, positions, rotations).changes);
  const unit = getUnit(m.state, unitId);
  const together = attachedArrivalChanges(m, action, unit, positions, rotations);
  changes.push(...together.changes);
  // (REPOSITION-ATTACHED: leaders that left the table with the unit carry the same marks)
  for (const id of together.attached) for (const flag of ['acrobatic_escape_reserves', 'strategic_reserves_redeploy']) if (truthy(getUnit(m.state, id).flags?.[flag] ?? false)) changes.push({ op: 'remove', path: `units.${id}.flags.${flag}` });
  m.tx.apply('mid_action', changes);
  logPhase(m, () => `Rapid Ingress reinforcement arrived: ${gdStr(unit.meta?.name ?? unitId)} (Player ${gdInt(ml(m.state)._rapid_ingress_player)})`);
  setMl(m.tx, '_rapid_ingress_unit_id', '');
  setMl(m.tx, '_rapid_ingress_player', 0);
  const homer = m.ctx.codex.concat('on_reinforcement_set_up', henv, unitId) as Change[];
  if (homer.length > 0) {
    m.tx.apply('mid_action', homer);
    changes.push(...homer);
  }
  checkFireOverwatchOpportunity(m, unitId, 'rapid ingress set up');
  logPhase(m, 'Ending Movement Phase (after Rapid Ingress placement) - emitting phase_completed signal');
  return completeMovementPhase(m, changes);
}

export { f };
