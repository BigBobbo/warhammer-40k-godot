// MovementPhase.gd transports and surge (checklist 2.12; lines 6833-6999,
// 8306-9213): DISEMBARK_UNIT (opens the dialog: a UI step, reported as a
// decision event), CONFIRM_DISEMBARK (11e 18.04 modes, 19.03 attached units
// leave together, attached CHARACTERs auto-placed when the payload omits
// them, combat-disembark hazards, the template's AFTER effects, the transport
// write through TransportManager = src/rules/transports.ts, the deferred
// tactical-disembark move set-up), EMBARK_UNIT, BEGIN_SURGE_MOVE (21.02).
//
// call_deferred("_initialize_movement_for_disembarked_unit") runs, like the
// objective recompute, at the start of the next action (index.ts flushDeferred).

import type { Change } from '../../core/diff.ts';
import type { Action, ProcessResult } from '../../core/registry.ts';
import { add, mulS, TAU, vec } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { str as gdStr } from '../../compat/format.ts';
import { UnitStatus } from '../../state/schema.ts';
import { baseRadiusPx } from '../../geometry/bases.ts';
import { getMoveType } from '../../rules/movetypes/registry.ts';
import { hazardRolls } from '../../rules/battleshock.ts';
import { pivotValueForUnit } from '../../rules/movement.ts';
import { alignDisembarkPositions, canDisembark, canEmbark, disembarkUnit, getAttachedUnitGroup, getDisembarkGroup, isPositionWithinDisembarkRange } from '../../rules/transports.ts';
import { disembarkSelectMode, disembarkSetupDistanceInches } from '../../rules/disembark-move.ts';
import { checkUnitsInEngagementRange } from '../../rules/engagement.ts';
import { modelDistancePxState } from '../../rules/state-geometry.ts';
import { applyMortalWounds11e } from '../../damage/allocation.ts';
import { engineAutoPreference } from '../../damage/casualty-preference.ts';
import { mortalWoundsAfterFnp } from '../../damage/fnp.ts';
import { currentPlayer, getUnit, isEmpty, payloadRngSeed } from '../base.ts';
import { modelsOverlapPx } from '../setup/placement.ts';
import { unported } from '../unported.ts';
import { result, logPhase } from './context.ts';
import type { MCtx } from './context.ts';
import { alive, checkModelsCoherency, effectiveEr, inErShapeAware, isUnitEngagedMp, positionOutsideBoardBounds, posDict, toV } from './geometry.ts';
import { appendDiceLog, getMove, ml, mlGet, putMove, setMl } from './local.ts';
import type { Dict } from './local.ts';
import { CODEX_ORKS, lazyRng, moveEnv, openSelectedToMoveWindows, unitMovement, withEnemyEndedMove } from './moves.ts';
import { cloneStructured } from '../../core/structured-clone.ts';

const truthy = (v: unknown): boolean => v !== null && v !== undefined && v !== false && v !== 0 && v !== '';
const gdInt = (v: unknown): number => Math.trunc(Number(v ?? 0)) || 0;
const env = (m: MCtx) => ({ ctx: m.ctx, state: m.state });

/** The 18.04 mode, as DisembarkMove.select_mode picks it (11e). */
function disembarkMode(m: MCtx, unitId: string, action: Action): string {
  const p = (action.payload ?? {}) as Dict;
  return gdStr(disembarkSelectMode(env(m), unitId, { can_setup_tactical: Object.prototype.hasOwnProperty.call(p, 'can_setup_tactical') ? p.can_setup_tactical : true }).mode);
}

/** MovementPhase._validate_disembark_unit. */
export function validateDisembarkUnit(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return { valid: false, errors: ['Missing actor_unit_id'] };
  const unit = getUnit(m.state, unitId);
  if (isEmpty(unit)) return { valid: false, errors: ['Unit not found'] };
  if (unit.embarked_in === null || unit.embarked_in === undefined) return { valid: false, errors: ['Unit is not embarked'] };
  const v = canDisembark(env(m), unitId);
  if (!v.valid) return { valid: false, errors: [gdStr(v.reason)] };
  return { valid: true, errors: [] };
}

/** MovementPhase._process_disembark_unit: the SM unit_selected_to_move window (codex), then the dialog (UI). */
export function processDisembarkUnit(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const unit = getUnit(m.state, unitId);
  const v = canDisembark(env(m), unitId);
  if (!v.valid) return result(false, [], gdStr(v.reason));
  if (m.ctx.codex.any('player_has_window_stratagem', env(m), gdInt(unit.owner), 'unit_selected_to_move')) {
    if (openSelectedToMoveWindows(m, action, 'disembark')) return result(true, []);
  }
  return processDisembarkUnitAfterWindows(m, action);
}

/** MovementPhase._process_disembark_unit_after_windows: the DisembarkDialog is UI (Phase 5): a decision event. */
export function processDisembarkUnitAfterWindows(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  m.tx.emit({ type: 'phase_signal', name: 'disembark_dialog_requested', data: { unit_id: unitId, player: gdInt(getUnit(m.state, unitId).owner) } });
  logPhase(m, () => `Starting disembark for ${gdStr(getUnit(m.state, unitId).meta?.name ?? unitId)}`);
  return result(true, []);
}

/** MovementPhase._resolve_disembark_group_positions. */
function groupPositions(action: Action): Map<string, unknown[]> {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const p = (action.payload ?? {}) as Dict;
  const raw = p.group_positions;
  const out = new Map<string, unknown[]>();
  const positions = (p.positions ?? []) as unknown[];
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length > 0) {
    for (const gid of Object.keys(raw)) out.set(gdStr(gid), raw[gid] as unknown[]);
    if (positions.length > 0) out.set(unitId, positions);
  } else {
    out.set(unitId, positions);
  }
  return out;
}

const vecOf = (pos: unknown): V => (Array.isArray(pos) ? vec(Number(pos[0]), Number(pos[1])) : toV(pos));

/** MovementPhase._model_in_engagement_range(model_data, owner). */
function modelInEngagementRange(m: MCtx, modelData: Dict, owner: number): boolean {
  const enemy = 3 - owner;
  const units = (m.state.units ?? {}) as Dict;
  for (const eid of Object.keys(units)) {
    const eu = units[eid] as Dict;
    if (eu.owner != enemy) continue;
    if (eu.embarked_in !== null && eu.embarked_in !== undefined) continue;
    for (const em of (eu.models ?? []) as Dict[]) {
      if (!truthy(em.alive) || em.position === null || em.position === undefined) continue;
      if (inErShapeAware(modelData, em, effectiveEr())) return true;
    }
  }
  return false;
}

/** MovementPhase._model_engaged_enemy_ids. */
function modelEngagedEnemyIds(m: MCtx, modelData: Dict, owner: number): string[] {
  const out: string[] = [];
  const enemy = 3 - owner;
  const units = (m.state.units ?? {}) as Dict;
  for (const eid of Object.keys(units)) {
    const eu = units[eid] as Dict;
    if (eu.owner != enemy) continue;
    if (eu.embarked_in !== null && eu.embarked_in !== undefined) continue;
    for (const em of (eu.models ?? []) as Dict[]) {
      if (!truthy(em.alive) || em.position === null || em.position === undefined) continue;
      if (inErShapeAware(modelData, em, effectiveEr())) {
        out.push(eid);
        break;
      }
    }
  }
  return out;
}

/** MovementPhase._validate_confirm_disembark. */
export function validateConfirmDisembark(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const positions = ((action.payload as Dict | undefined)?.positions ?? []) as unknown[];
  const groups = groupPositions(action);
  if (positions.length === 0) return { valid: false, errors: ['No positions provided for disembark'] };
  const unit = getUnit(m.state, unitId);
  const transportId = gdStr(unit.embarked_in ?? '');
  const transport = getUnit(m.state, transportId);
  if (isEmpty(transport)) return { valid: false, errors: ['Transport not found'] };
  const tmpl = getMoveType('disembark')!;
  const el = tmpl.eligible(moveEnv(m), unitId, m.state);
  if (!el.eligible) return { valid: false, errors: el.reasons };
  const mode = disembarkMode(m, unitId, action);
  const range = disembarkSetupDistanceInches({ mode });
  logPhase(m, () => `[11e] Disembark mode for ${unitId}: ${mode} (set-up ${range.toFixed(0)}")`);
  const finals: Dict[] = [];
  for (const [gid, gpos] of groups) {
    const gu = getUnit(m.state, gid);
    if (isEmpty(gu)) return { valid: false, errors: [`Disembarking unit not found: ${gid}`] };
    const aliveCount = ((gu.models ?? []) as Dict[]).filter((x) => (x.alive ?? true) !== false).length;
    const aligned = alignDisembarkPositions(gu, gpos as unknown[]);
    if (aligned.size < aliveCount) return { valid: false, errors: [`Disembark needs a position for every model in ${gdStr(gu.meta?.name ?? gid)} (${aligned.size} of ${aliveCount} placed)`] };
    for (const [i, pos] of aligned) {
      const pv = vecOf(pos);
      const rr = isPositionWithinDisembarkRange(pv, gu.models[i], transport, range) as Dict;
      if (!rr.within_range && m.ctx.codex.any('disembark_range_ok', env(m), unitId, rr, range)) rr.within_range = true;
      if (!rr.within_range) return { valid: false, errors: [`Model must be set up wholly within ${range.toFixed(0)}" of transport (its base reaches ${Number(rr.farthest_inches ?? rr.distance_inches).toFixed(1)}" from the hull)`] };
      const atPos = { ...gu.models[i], position: pos };
      if (mode === 'combat') {
        for (const eid of modelEngagedEnemyIds(m, atPos, gdInt(gu.owner))) {
          if (!checkUnitsInEngagementRange(transport, getUnit(m.state, eid), m.state)) return { valid: false, errors: [`Combat Disembark: models may only be set up engaged with enemy units the transport is engaged with (18.04); ${eid} is not engaged with the transport`] };
        }
      } else if (modelInEngagementRange(m, atPos, gdInt(gu.owner))) {
        return { valid: false, errors: ['Cannot disembark within Engagement Range of enemy'] };
      }
      if (positionOutsideBoardBounds(m.state, pv, atPos)) return { valid: false, errors: ['Cannot disembark beyond the board edge'] };
      finals.push(atPos);
    }
  }
  const coh = checkModelsCoherency(m.ctx, finals);
  if (!coh.valid) return { valid: false, errors: coh.errors };
  for (let i = 0; i < finals.length; i++) for (let j = i + 1; j < finals.length; j++) if (modelsOverlapPx(finals[i], finals[j])) return { valid: false, errors: ['Disembark positions overlap each other'] };
  const units = (m.state.units ?? {}) as Dict;
  for (const oid of Object.keys(units)) {
    if (groups.has(oid)) continue;
    const ou = units[oid] as Dict;
    if (ou.embarked_in !== null && ou.embarked_in !== undefined) continue;
    for (const om of (ou.models ?? []) as Dict[]) {
      if ((om.alive ?? true) === false || om.position === null || om.position === undefined) continue;
      for (const placed of finals) if (modelsOverlapPx(placed, om)) return { valid: false, errors: [`Disembark position overlaps a model from ${oid}`] };
    }
  }
  for (const [gid, gpos] of groups) {
    const errs = m.ctx.codex.concat('disembark_setup_errors', env(m), gid, Object.fromEntries(alignDisembarkPositions(getUnit(m.state, gid), gpos as unknown[]))) as unknown[];
    if (errs.length > 0) return { valid: false, errors: errs.map(gdStr) };
  }
  return { valid: true, errors: [] };
}

/** MovementPhase._auto_disembark_positions: rings out from the placed models (in range, on the board, unengaged, clear, coherent). */
function autoDisembarkPositions(m: MCtx, charUnit: Dict, transport: Dict, placedModels: Dict[], range: number): Dict[] {
  const out: Dict[] = [];
  const anchors = [...placedModels];
  const coherencyPx = 2.0 * 40.0;
  const models = (charUnit.models ?? []) as Dict[];
  for (let mi = 0; mi < models.length; mi++) {
    const model = models[mi];
    if ((model.alive ?? true) === false) continue;
    let found: V | null = null;
    const radius = baseRadiusPx(gdInt(model.base_mm ?? 32));
    for (const anchor of anchors) {
      if (anchor.position === null || anchor.position === undefined) continue;
      const av = vecOf(anchor.position);
      const ar = baseRadiusPx(gdInt(anchor.base_mm ?? 32));
      for (let ring = 0; ring < 6 && found === null; ring++) {
        const d = ar + radius + 2.0 + ring * (radius * 0.5);
        for (let step = 0; step < 24; step++) {
          const angle = (step / 24.0) * TAU;
          const cand = add(av, mulS(vec(Math.cos(angle), Math.sin(angle)), d));
          const test = { ...model, position: { x: cand.x, y: cand.y } };
          if (!(isPositionWithinDisembarkRange(cand, model, transport, range) as Dict).within_range) continue;
          if (positionOutsideBoardBounds(m.state, cand, test)) continue;
          if (modelInEngagementRange(m, test, gdInt(charUnit.owner ?? 1))) continue;
          let overlaps = anchors.some((o) => modelsOverlapPx(test, o));
          if (!overlaps) {
            const units = (m.state.units ?? {}) as Dict;
            for (const oid of Object.keys(units)) {
              const ou = units[oid] as Dict;
              if (ou.embarked_in !== null && ou.embarked_in !== undefined) continue;
              for (const om of (ou.models ?? []) as Dict[]) {
                if ((om.alive ?? true) === false || om.position === null || om.position === undefined) continue;
                if (modelsOverlapPx(test, om)) {
                  overlaps = true;
                  break;
                }
              }
              if (overlaps) break;
            }
          }
          if (overlaps) continue;
          if (!anchors.some((o) => modelDistancePxState(test, o) <= coherencyPx)) continue;
          found = cand;
          break;
        }
      }
      if (found !== null) break;
    }
    if (found === null) {
      logPhase(m, () => `WARNING: no legal auto-disembark position for ${gdStr(charUnit.meta?.name ?? '?')} model ${mi}`);
      return [];
    }
    out.push({ x: found.x, y: found.y });
    anchors.push({ ...model, position: { x: found.x, y: found.y } });
  }
  return out;
}

/** MovementPhase._complete_disembark_group_payload: attached CHARACTERs the caller did not place are auto-placed. */
function completeDisembarkGroupPayload(m: MCtx, action: Action): Action {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const groups = groupPositions(action);
  const group = getDisembarkGroup(env(m), unitId);
  const missing = group.filter((gid) => !groups.has(gid) || (groups.get(gid) ?? []).length === 0);
  const withGroups = (): Action => ({ ...cloneStructured(action), payload: { ...cloneStructured((action.payload ?? {}) as Dict), group_positions: Object.fromEntries(groups) } });
  if (missing.length === 0) return withGroups();
  const unit = getUnit(m.state, unitId);
  const transport = getUnit(m.state, gdStr(unit.embarked_in ?? ''));
  const range = disembarkSetupDistanceInches({ mode: disembarkMode(m, unitId, action) });
  const placed: Dict[] = [];
  for (const [gid, gpos] of groups) {
    const gu = getUnit(m.state, gid);
    let pi = 0;
    for (const mo of (gu.models ?? []) as Dict[]) {
      if ((mo.alive ?? true) === false) continue;
      if (pi >= gpos.length) break;
      placed.push({ ...mo, position: gpos[pi] });
      pi += 1;
    }
  }
  for (const gid of missing) {
    const cu = getUnit(m.state, gid);
    const auto = autoDisembarkPositions(m, cu, transport, placed, range);
    logPhase(m, () => `Auto-placed ${auto.length} model(s) for attached character ${gid} disembarking with ${unitId}`);
    groups.set(gid, auto);
    let api = 0;
    for (const mo of (cu.models ?? []) as Dict[]) {
      if ((mo.alive ?? true) === false) continue;
      if (api >= auto.length) break;
      placed.push({ ...mo, position: auto[api] });
      api += 1;
    }
  }
  return withGroups();
}

/** MovementPhase._process_confirm_disembark. */
export function processConfirmDisembark(m: MCtx, actionIn: Action): ProcessResult {
  const unitId = gdStr(actionIn.actor_unit_id ?? '');
  const action = completeDisembarkGroupPayload(m, actionIn);
  const groups = groupPositions(action);
  const v = validateConfirmDisembark(m, action);
  if (!v.valid) return result(false, [], gdStr((v.errors as unknown[])[0]));
  const tmpl = getMoveType('disembark')!;
  const mode = disembarkMode(m, unitId, action);
  const disChanges: Change[] = [];
  for (const gid of groups.keys()) {
    if (mode === 'combat') {
      const pre = getUnit(m.state, gid);
      const rng = m.ctx.seeds.make();
      const aliveCount = ((pre.models ?? []) as Dict[]).filter((x) => (x.alive ?? true) !== false).length;
      const hz = hazardRolls(pre, aliveCount, rng) as Dict;
      logPhase(m, () => `[11e] Combat disembark hazards for ${gid}: ${JSON.stringify(hz.rolls ?? [])} (${gdInt(hz.failures)} failure(s))`);
      if (gdInt(hz.failures) > 0) {
        const mw = mortalWoundsAfterFnp(pre, gdInt(hz.mortal_wounds), lazyRng(m), [], env(m), false, 'combat_disembark');
        const out = applyMortalWounds11e(pre, mw, engineAutoPreference(pre, env(m)));
        for (const [ridx, w] of out.remaining) disChanges.push({ op: 'set', path: `units.${gid}.models.${gdInt(ridx)}.current_wounds`, value: gdInt(w) });
        for (const di of out.models_destroyed) disChanges.push({ op: 'set', path: `units.${gid}.models.${gdInt(di)}.alive`, value: false });
      }
    }
    disChanges.push(...tmpl.afterMovingEffects(moveEnv(m), gid, { mode }));
  }
  const tid0 = getUnit(m.state, unitId).embarked_in;
  const transportId = tid0 === null || tid0 === undefined ? '' : gdStr(tid0);
  for (const [gid, gpos] of groups) {
    const w = disembarkUnit(env(m), gid, (gpos as unknown[]).map(vecOf));
    m.tx.apply('mid_action', w.diffs as Change[]);
    for (const e of w.events ?? []) m.tx.emit(e as never);
    if (gid !== unitId) logPhase(m, () => `Attached character ${gid} disembarked with ${unitId} (${(gpos as unknown[]).length} model(s))`);
  }
  const unit = getUnit(m.state, unitId);
  logPhase(m, () => `Unit ${gdStr(unit.meta?.name ?? unitId)} disembarked via CONFIRM_DISEMBARK action`);
  if (transportId !== '') disChanges.push(...(m.ctx.codex.concat('on_disembark', env(m), unitId, transportId, mode) as Change[]));
  if (mode === 'tactical' && !truthy(unit.flags?.cannot_move ?? false)) {
    logPhase(m, () => `[11e] Tactical disembark — ${unitId} is selected for a normal/advance move`);
    const q = mlGet(m.state, '_deferred_disembark_init');
    q.push(unitId);
    setMl(m.tx, '_deferred_disembark_init', q);
  } else if (mode === 'tactical') {
    logPhase(m, () => `[11e] Tactical disembark — ${unitId} cannot move (transport moved this turn)`);
  }
  if (mode === 'assault') logPhase(m, () => `[11e] Assault disembark (18.06) — ${unitId} set up within 3" of the transport; still eligible to charge`);
  const ad = ml(m.state)._ork11e_assault_disembark ?? {};
  if (Object.keys(ad).length > 0 && ((ad.remaining ?? []) as unknown[]).includes(unitId)) return unported(CODEX_ORKS, 'MovementPhase._ork11e_after_assault_disembark (READIED BRAWLERS)', unitId);
  const disResult = result(true, disChanges);
  if (mode !== 'assault' && !(m.w.state.phase_state?.base?._window_followup_pending ?? false)) {
    setMl(m.tx, '_ork11e_eem_pending', { unit_id: unitId, move_type: 'disembark' });
    setMl(m.tx, '_ork11e_pending_move_changes', []);
    return withEnemyEndedMove(m, disResult);
  }
  return disResult;
}

/** MovementPhase._initialize_movement_for_disembarked_unit (call_deferred after a tactical disembark). */
export function initializeMovementForDisembarkedUnit(m: MCtx, unitId: string): void {
  logPhase(m, () => `Initializing movement for disembarked unit: ${unitId}`);
  const unit = getUnit(m.state, unitId);
  const moveInches = unitMovement(m, unit);
  const md: Dict = {
    mode: 'NORMAL',
    mode_locked: false,
    completed: false,
    move_cap_inches: moveInches,
    advance_roll: 0,
    model_moves: [],
    staged_moves: [],
    original_positions: {},
    original_rotations: {},
    model_distances: {},
    dice_rolls: [],
    group_moves: [],
    group_selection: [],
    group_formation: {},
    accumulated_distance: 0.0,
  };
  for (const mo of (unit.models ?? []) as Dict[]) {
    // `if model.alive and model.position:` — a {} / (0,0)-free dict position is truthy.
    if (truthy(mo.alive) && mo.position !== null && mo.position !== undefined) {
      const key = `${unitId}:${gdStr(mo.id)}`;
      md.original_positions[key] = posDict(toV(mo.position));
      md.model_distances[key] = 0.0;
    }
  }
  putMove(m.tx, unitId, md);
  m.tx.apply('deferred', [
    { op: 'set', path: `units.${unitId}.flags.move_cap_inches`, value: moveInches },
    { op: 'set', path: `units.${unitId}.flags.movement_active`, value: true },
  ]);
  m.tx.emit({ type: 'phase_signal', name: 'unit_move_begun', data: { unit_id: unitId, mode: 'NORMAL' } });
}

/** MovementPhase._validate_embark_unit. */
export function validateEmbarkUnit(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return { valid: false, errors: ['Missing actor_unit_id'] };
  const transportId = gdStr((action.payload as Dict | undefined)?.transport_id ?? '');
  if (transportId === '') return { valid: false, errors: ['Missing transport_id in payload'] };
  const unit = getUnit(m.state, unitId);
  if (isEmpty(unit)) return { valid: false, errors: ['Unit not found: ' + unitId] };
  if ((unit.owner ?? 0) != currentPlayer(m.state)) return { valid: false, errors: ['Unit does not belong to active player'] };
  if (!truthy(unit.flags?.moved ?? false)) return { valid: false, errors: ['Unit must complete movement before embarking'] };
  if (truthy(unit.disembarked_this_phase ?? false)) return { valid: false, errors: ['Unit disembarked this phase and cannot re-embark'] };
  const c = canEmbark(env(m), unitId, transportId);
  if (!c.valid) return { valid: false, errors: [gdStr(c.reason)] };
  return { valid: true, errors: [] };
}

/** MovementPhase._process_embark_unit (19.03: the attached unit boards together). */
export function processEmbarkUnit(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const transportId = gdStr((action.payload as Dict | undefined)?.transport_id ?? '');
  const unit = getUnit(m.state, unitId);
  const transport = getUnit(m.state, transportId);
  const changes: Change[] = [];
  const embarked = [...((transport.transport_data?.embarked_units ?? []) as unknown[])];
  for (const gid of getAttachedUnitGroup(env(m), unitId)) {
    changes.push({ op: 'set', path: `units.${gid}.embarked_in`, value: transportId });
    changes.push({ op: 'set', path: `units.${gid}.flags.embarked_this_phase`, value: true });
    if (!embarked.includes(gid)) embarked.push(gid);
    const gm = (getUnit(m.state, gid).models ?? []) as unknown[];
    for (let i = 0; i < gm.length; i++) changes.push({ op: 'set', path: `units.${gid}.models.${i}.position`, value: null });
    if (gid !== unitId) logPhase(m, () => `Attached character ${gid} embarked with ${gdStr(unit.meta?.name ?? unitId)}`);
  }
  changes.push({ op: 'set', path: `units.${transportId}.transport_data.embarked_units`, value: embarked });
  logPhase(m, () => `Unit ${gdStr(unit.meta?.name ?? unitId)} embarked in transport ${gdStr(transport.meta?.name ?? transportId)}`);
  return result(true, changes);
}

/** RulesEngine.get_surge_move_inches: X of a "Surge X\"" ability (0 when none). */
export function surgeMoveInches(unit: Dict): number {
  for (const ab of (unit.meta?.abilities ?? []) as unknown[]) {
    const nm = typeof ab === 'string' ? ab : ab !== null && typeof ab === 'object' ? gdStr((ab as Dict).name ?? '') : '';
    if (nm.toLowerCase().startsWith('surge')) {
      let digits = '';
      for (const c of nm) {
        if (c >= '0' && c <= '9') digits += c;
        else if (digits !== '') break;
      }
      if (digits !== '') return Number(digits);
    }
  }
  return 0.0;
}

/** MovementPhase._validate_begin_surge_move (11e 21.02: the SurgeMove template + a stated distance). */
export function validateBeginSurgeMove(m: MCtx, action: Action): Dict {
  const unitId = gdStr(action.actor_unit_id ?? '');
  if (unitId === '') return { valid: false, errors: ['Missing actor_unit_id'] };
  const unit = getUnit(m.state, unitId);
  if (isEmpty(unit)) return { valid: false, errors: ['Unit not found: ' + unitId] };
  const el = getMoveType('surge')!.eligible(moveEnv(m), unitId, m.state);
  if (!el.eligible) return { valid: false, errors: el.reasons };
  const p = (action.payload ?? {}) as Dict;
  const maxIn = Number(Object.prototype.hasOwnProperty.call(p, 'max_inches') ? p.max_inches : surgeMoveInches(unit));
  if (maxIn <= 0.0) return { valid: false, errors: ['No rule grants this unit a surge move (21.02 needs a stated distance)'] };
  return { valid: true, errors: [] };
}

/** MovementPhase._process_begin_surge_move (11e: stated distance, closest enemy as the surge target). */
export function processBeginSurgeMove(m: MCtx, action: Action): ProcessResult {
  const unitId = gdStr(action.actor_unit_id ?? '');
  const unit = getUnit(m.state, unitId);
  const name = gdStr(unit.meta?.name ?? unitId);
  const p = (action.payload ?? {}) as Dict;
  let distance = Number(p.surge_distance ?? 0);
  let target = '';
  if (distance <= 0) {
    distance = Number(Object.prototype.hasOwnProperty.call(p, 'max_inches') ? p.max_inches : surgeMoveInches(unit));
    target = gdStr(getMoveType('surge')!.beforeMoving(moveEnv(m), unitId, m.state, null, {}).surge_target ?? '');
    logPhase(m, () => `[11e 21.02] Surge move: ${name} up to ${distance.toFixed(0)}" toward closest enemy ${target}`);
  }
  if (distance <= 0) {
    distance = m.ctx.seeds.newRng(payloadRngSeed(action)).rollD6(1)[0];
    logPhase(m, () => `Surge move: ${name} → D6 = ${distance}"`);
  }
  const surged = mlGet(m.state, '_surge_moves_this_phase');
  surged[unitId] = true;
  setMl(m.tx, '_surge_moves_this_phase', surged);
  putMove(m.tx, unitId, {
    mode: 'SURGE',
    surge_target: target,
    mode_locked: true,
    completed: false,
    move_cap_inches: distance,
    advance_roll: 0,
    model_moves: [],
    staged_moves: [],
    original_positions: {},
    original_rotations: {},
    model_distances: {},
    dice_rolls: [{ context: 'surge', rolls: [distance] }],
    pivot_value: pivotValueForUnit(unit),
    pivot_cost_applied: false,
    group_moves: [],
    group_selection: [],
    group_formation: {},
  });
  appendDiceLog(m.state, m.tx, { unit_id: unitId, unit_name: name, type: 'Surge Move', roll: distance, result: `Surge cap = ${Math.trunc(distance)}"` });
  m.tx.emit({ type: 'phase_signal', name: 'unit_move_begun', data: { unit_id: unitId, mode: 'SURGE' } });
  return result(
    true,
    [
      { op: 'set', path: `units.${unitId}.flags.surge_moved`, value: true },
      { op: 'set', path: `units.${unitId}.flags.move_cap_inches`, value: distance },
      { op: 'set', path: `units.${unitId}.flags.movement_active`, value: true },
    ],
    '',
    { dice: [{ context: 'surge', n: 1, rolls: [distance] }] },
  );
}

/** MovementPhase.validate_surge_move (the pre-11e checks, kept for other phases' callers). */
export function validateSurgeMove(m: MCtx, unitId: string, unit: Dict): Dict {
  if (Object.prototype.hasOwnProperty.call(ml(m.state)._surge_moves_this_phase ?? {}, unitId)) return { valid: false, errors: ['Unit has already made a surge move this phase'] };
  const se = unit.status_effects;
  if (truthy(unit.flags?.battle_shocked ?? false) || (se !== null && typeof se === 'object' && truthy(se.battle_shocked ?? false))) return { valid: false, errors: ['Battle-shocked units cannot make surge moves'] };
  if (isUnitEngagedMp(m.state, unitId)) return { valid: false, errors: ['Units within Engagement Range cannot make surge moves'] };
  if ((unit.status ?? 0) != UnitStatus.DEPLOYED) return { valid: false, errors: ['Unit is not deployed'] };
  if (!((unit.models ?? []) as Dict[]).some(alive)) return { valid: false, errors: ['Unit has no alive models'] };
  return { valid: true, errors: [] };
}

export { getMove };
