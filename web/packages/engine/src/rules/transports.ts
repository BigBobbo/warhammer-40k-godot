// Transports (checklist 2.5, non-damage half): TransportManager.gd (852 lines)
// as pure functions over the state. Godot reads GameState globally and writes
// it in place; here every function takes the injected env ({ctx, state}, the
// codex HookEnv) and the writes come back as Godot-format diffs
// ({op:"set", path, value}) that the caller applies (core/diff.ts), in the
// order Godot wrote the fields, so the result (values and key order) is the
// state Godot leaves behind.
//
// Oracle: test/transports-attachments.test.ts against
// 40k/tools/parity/export_transport_attach_goldens.gd (every army in
// 40k/armies: every transport x every unit, passenger sets, attached units,
// disembark placement at range thresholds with the transport at rest and
// after it moved, the DisembarkMove templates).
//
// Ported (TransportManager.gd line numbers):
//   get_attached_unit_group 28, get_disembark_group 53,
//   align_disembark_positions 78, is_attached_passenger 100, can_embark 107,
//   can_disembark 173, embark_unit 203 (diffs), disembark_unit 242 (diffs),
//   _get_unit_capacity_cost 319, _get_embarked_model_count 352,
//   _get_model_transport_slots 366, _get_alive_model_count 377,
//   _has_required_keywords 390, _keyword_runs_match 409,
//   _has_any_excluded_keyword 437, get_embarkable_units 449,
//   get_embarked_units 484, has_firing_deck 498, get_firing_deck_capacity 506,
//   _get_transport_bounding_radius_px 720, _get_transport_center 732,
//   is_transport_with_embarked 744, get_embarked_unit_ids 752,
//   reset_disembark_flags 759 (diffs), is_model_within_embark_range 776,
//   is_unit_within_embark_range 784, is_position_within_disembark_range 806,
//   _farthest_base_point_distance_inches 822,
//   is_transport_with_embarked_units 847.
// NOT ported here:
//   resolve_transport_destroyed 517-714: the emergency-disembark casualties
//     (CasualtyPreference / Allocation.apply_mortal_wounds_11e / FNP) are the
//     damage chain (item 2.4). Its placement helpers (center, bounding radius)
//     are ported. The shared kill scan that calls it:
//     .llm/port-inventory/destruction-copies-diff.md.
//   Signals: embark_requested / disembark_requested have no emitter; the
//     *_completed signals come back as `events` (phase_signal).
//   TransportFactory.gd (175 lines) is NOT a rules module: it builds the
//     ENet / WebSocket MultiplayerPeer and resolves the relay URL. Nothing to
//     port into the engine; the web client's network layer replaces it
//     (plan Phase 6).
//
// Codex call sites go through ctx.codex (src/codex/hooks.ts):
//   embark_blocked (SMCodexB, :127), embark_block_reason (SMAbilitiesA, :166),
//   transport_allows_shock_disembark (SMAbilitiesB, :194),
//   transport_space_per_model (SWArmyRules11e, :336), transport_space
//   (OrkAbilities11e, :344), on_unit_disembarked (CustodesDetachments, :312).
//
// Godot rule gaps copied as-is (plan §10.3; none is in
// tools/ai_lab/rules_audit_11e.json, found while porting):
//   T1 can_embark checks capacity_keywords / excluded_keywords on the unit
//      handed in only, not on the CHARACTERs attached to it (19.03: the
//      attached unit has all their keywords), so e.g. a JUMP PACK leader can
//      board with an INFANTRY bodyguard. Capacity does count their models.
//   T2 embark / disembark range is measured to the transport's FIRST model
//      only (models[0]); right for every single-model transport in the data.
//   T3 disembark_unit still writes the pre-11e cannot_move / cannot_charge
//      pair from transport.flags.moved; the 11e mode effects come on top from
//      DisembarkMove.after_moving_effects (MovementPhase applies both).
//
// Differences from Godot that cannot matter for valid states (documented, not
// reproduced): Godot raises a script error (and the function aborts) on a
// transport without `transport_data.embarked_units`/`capacity`, a unit without
// `owner` in get_embarkable_units, or a model without `alive` in
// is_unit_within_embark_range; here those read as []/0/missing/true.

import type { Change } from '../core/diff.ts';
import type { EngineEvent } from '../engine/events.ts';
import { truthy } from '../core/queries.ts';
import { UnitStatus } from '../state/schema.ts';
import { godotSortCustom } from '../compat/sort.ts';
import { gdFormat, str } from '../compat/format.ts';
import { toUpper } from '../data/godot-string.ts';
import type { HookEnv } from '../codex/hooks.ts';
import { closestEdgePointPx, edgePointPx, makeShape, rectWorldCorners, shapeBounds, baseExtentPx, baseRadiusPx, mmToPx } from '../geometry/bases.ts';
import type { PxModel, Shape } from '../geometry/bases.ts';
import { modelDistancePxPrepared } from '../geometry/measure.ts';
import { add, dist, divS, f, length, maxf, mulS, TAU, vec, ZERO } from '../compat/f32.ts';
import type { V } from '../compat/f32.ts';

// ───────────────────────────────────────────────────────────── types ──

type Dict = { [key: string]: any };

/** What every function here reads: the injected context and the live state (Godot's GameState.state). */
export type RulesEnv = HookEnv;

export interface Validity {
  valid: boolean;
  reason?: string;
}

/** A write: the diffs Godot's in-place mutation amounts to, and the signals it emitted. */
export interface WriteResult {
  diffs: Change[];
  events: EngineEvent[];
}

/** A board position (px) as Godot accepts it: a Dictionary {x, y} or a Vector2. */
export interface Pos {
  x: number;
  y: number;
}

const NO_WRITE = (): WriteResult => ({ diffs: [], events: [] });

function units(env: RulesEnv): Dict {
  return (env.state.units ?? {}) as Dict;
}

/** GameState.get_unit(unit_id): the unit or {} (a fresh empty dict, never written to). */
function getUnit(env: RulesEnv, unitId: string): Dict {
  const u = units(env);
  return Object.hasOwn(u, unitId) && u[unitId] != null ? u[unitId] : {};
}

const isEmpty = (d: Dict): boolean => Object.keys(d).length === 0;
const has = (d: Dict | null | undefined, k: string): boolean => d != null && typeof d === 'object' && Object.hasOwn(d, k);
const get = (d: Dict | null | undefined, k: string, dflt: unknown): any => (has(d, k) ? (d as Dict)[k] : dflt);
const keywordsOf = (u: Dict): unknown[] => get(get(u, 'meta', {}), 'keywords', []) as unknown[];
/** Godot Array.has / `in` for the plain values in unit data. */
const arrayHas = (arr: readonly unknown[], v: unknown): boolean => arr.some((x) => x === v);
const log = (env: RulesEnv, msg: string): void => env.ctx.logger.debug(msg);

// ─────────────────────────────────────────────────── attached groups ──

/**
 * get_attached_unit_group (:28). 19.03: an Attached unit is ONE unit; returns
 * the bodyguard id first, then its attached character ids. A leader id
 * resolves to its whole attached unit.
 */
export function getAttachedUnitGroup(env: RulesEnv, unitId: string): string[] {
  const us = units(env);
  const unit = get(us, unitId, {}) as Dict;
  if (isEmpty(unit)) return [unitId];
  let rootId = unitId;
  const attachedTo = get(unit, 'attached_to', null);
  if (attachedTo !== null && str(attachedTo) !== '' && has(us, str(attachedTo))) rootId = str(attachedTo);
  const group = [rootId];
  for (const charId of get(get(get(us, rootId, {}), 'attachment_data', {}), 'attached_characters', []) as unknown[]) {
    const cid = str(charId);
    if (cid !== rootId && !group.includes(cid) && has(us, cid)) group.push(cid);
  }
  return group;
}

/** get_disembark_group (:53): the part of the attached unit embarked in the SAME transport (bodyguard first). */
export function getDisembarkGroup(env: RulesEnv, unitId: string): string[] {
  const us = units(env);
  const transportId = get(get(us, unitId, {}), 'embarked_in', null);
  if (transportId === null) return [unitId];
  const out: string[] = [];
  for (const gid of getAttachedUnitGroup(env, unitId)) {
    if (get(get(us, gid, {}), 'embarked_in', null) === transportId) out.push(gid);
  }
  if (out.length === 0) out.push(unitId);
  return out;
}

/**
 * align_disembark_positions (:78): a full-length array on a unit WITH
 * casualties is model-indexed (dead slots padded); anything else is read in
 * alive order. Returns model index -> position, in Godot's insertion order.
 */
export function alignDisembarkPositions<P>(unit: Dict, positions: readonly P[]): Map<number, P> {
  const models = get(unit, 'models', []) as Dict[];
  const alive: number[] = [];
  for (let i = 0; i < models.length; i++) if (truthy(get(models[i], 'alive', true))) alive.push(i);
  const out = new Map<number, P>();
  if (positions.length === models.length && alive.length !== models.length) {
    for (const i of alive) out.set(i, positions[i]);
  } else {
    for (let k = 0; k < Math.min(positions.length, alive.length); k++) out.set(alive[k], positions[k]);
  }
  return out;
}

/** is_attached_passenger (:100): an attached CHARACTER boards with its bodyguard, never on its own. */
export function isAttachedPassenger(env: RulesEnv, unitId: string): boolean {
  const us = units(env);
  const attachedTo = get(get(us, unitId, {}), 'attached_to', null);
  return attachedTo !== null && str(attachedTo) !== '' && has(us, str(attachedTo));
}

// ─────────────────────────────────────────────────────── capacity ──

/**
 * _get_unit_capacity_cost (:319): alive models x the first matching
 * capacity multiplier (MEGA ARMOUR 2, …), at least the codex per-model space
 * (Wulfen BESTIAL FORMS), then the codex whole-unit override (Gretchin
 * DOWNTRODDEN). 11e only.
 */
export function unitCapacityCost(env: RulesEnv, unit: Dict, transport: Dict): number {
  const multipliers = get(get(transport, 'transport_data', {}), 'capacity_multipliers', {}) as Dict;
  const unitKeywords = keywordsOf(unit);
  let cost = 0;
  if (has(unit, 'models')) {
    for (const model of unit.models as Dict[]) {
      if (!truthy(get(model, 'alive', true))) continue;
      let modelCost: number = 1;
      for (const kw of Object.keys(multipliers)) {
        if (arrayHas(unitKeywords, kw)) {
          modelCost = multipliers[kw];
          break;
        }
      }
      // maxi(model_cost, int(SWArmyRules11e.transport_space_per_model(unit))): both to int.
      modelCost = Math.max(Math.trunc(modelCost), Math.trunc(env.ctx.codex.sum('transport_space_per_model', env, unit)));
      cost += modelCost;
    }
  }
  if (cost > 0) {
    const uid = str(get(unit, 'id', ''));
    if (uid !== '') {
      const space = Math.trunc(env.ctx.codex.fold('transport_space', env, uid, cost));
      if (space !== cost) {
        log(env, `TransportManager: Downtrodden — ${uid} takes ${space} transport space(s) instead of ${cost}`);
        cost = space;
      }
    }
  }
  return cost;
}

/** _get_embarked_model_count (:352): capacity-weighted count of what the transport holds. */
export function embarkedModelCount(env: RulesEnv, transportId: string): number {
  const transport = getUnit(env, transportId);
  if (isEmpty(transport) || !has(transport, 'transport_data')) return 0;
  let count = 0;
  for (const embarkedId of (get(transport.transport_data, 'embarked_units', []) as unknown[]) ?? []) {
    const unit = getUnit(env, str(embarkedId));
    if (!isEmpty(unit)) count += unitCapacityCost(env, unit, transport);
  }
  return count;
}

/** _get_model_transport_slots (:366, MA-24): slots for one model from meta.model_profiles. */
export function modelTransportSlots(unit: Dict, model: Dict): number {
  const modelType = get(model, 'model_type', null);
  if (modelType === null || modelType === '') return 1;
  const profiles = get(get(unit, 'meta', {}), 'model_profiles', {}) as Dict;
  if (isEmpty(profiles)) return 1;
  const profile = get(profiles, str(modelType), {}) as Dict;
  return Math.trunc(Number(get(profile, 'transport_slots', 1)));
}

/** _get_alive_model_count (:377): slot-aware alive model count. */
export function aliveModelSlots(unit: Dict): number {
  let count = 0;
  if (has(unit, 'models')) {
    const hasProfiles = Object.keys(get(get(unit, 'meta', {}), 'model_profiles', {}) as Dict).length > 0;
    for (const model of unit.models as Dict[]) {
      if (!truthy(get(model, 'alive', true))) continue;
      count += hasProfiles ? modelTransportSlots(unit, model) : 1;
    }
  }
  return count;
}

/** _has_required_keywords (:390): every word, else runs of words against the unit's multi-word keywords. */
export function hasRequiredKeywords(unit: Dict, required: readonly unknown[]): boolean {
  if (!has(unit, 'meta') || !has(unit.meta, 'keywords')) return false;
  const unitKeywords = unit.meta.keywords as unknown[];
  let everyWord = true;
  for (const kw of required) {
    if (!arrayHas(unitKeywords, kw)) {
      everyWord = false;
      break;
    }
  }
  if (everyWord) return true;
  return keywordRunsMatch(unitKeywords, required);
}

/** _keyword_runs_match (:409). The TRANSPORT text prints SPACE MARINES for ADEPTUS ASTARTES. */
export function keywordRunsMatch(unitKeywords: readonly unknown[], words: readonly unknown[]): boolean {
  const candidates: string[] = unitKeywords.map((kw) => toUpper(str(kw)));
  if (candidates.includes('ADEPTUS ASTARTES')) candidates.push('SPACE MARINES');
  godotSortCustom(candidates, (a, b) => str(a).split(' ').length > str(b).split(' ').length);
  let i = 0;
  while (i < words.length) {
    let matched = false;
    for (const kw of candidates) {
      const parts = str(kw).split(' ');
      if (i + parts.length > words.length) continue;
      let ok = true;
      for (let j = 0; j < parts.length; j++) {
        if (toUpper(str(words[i + j])) !== parts[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        i += parts.length;
        matched = true;
        break;
      }
    }
    if (!matched) return false;
  }
  return true;
}

/** _has_any_excluded_keyword (:437), e.g. JUMP PACK cannot embark in a Battlewagon. */
export function hasAnyExcludedKeyword(env: RulesEnv | null, unit: Dict, excluded: readonly unknown[]): boolean {
  if (!has(unit, 'meta') || !has(unit.meta, 'keywords')) return false;
  for (const kw of excluded) {
    if (arrayHas(unit.meta.keywords as unknown[], kw)) {
      if (env) log(env, `TransportManager: Unit has excluded keyword '${str(kw)}'`);
      return true;
    }
  }
  return false;
}

// ─────────────────────────────────────────────────── eligibility ──

/** can_embark (:107), 11e branch only (plan §10.1). */
export function canEmbark(env: RulesEnv, unitId: string, transportId: string): Validity {
  const unit = getUnit(env, unitId);
  const transport = getUnit(env, transportId);
  if (isEmpty(unit)) return { valid: false, reason: 'Unit not found' };
  if (isEmpty(transport)) return { valid: false, reason: 'Transport not found' };
  if (!has(transport, 'transport_data')) return { valid: false, reason: 'Not a transport unit' };
  if (get(unit, 'embarked_in', null) !== null) return { valid: false, reason: 'Unit is already embarked' };
  if (env.ctx.codex.any('embark_blocked', env, unit)) {
    return { valid: false, reason: 'PURGATION PUSH: this unit is not eligible to embark within a TRANSPORT until the end of the turn' };
  }
  const td = transport.transport_data as Dict;
  const excluded = get(td, 'excluded_keywords', []) as unknown[];
  if (excluded.length > 0 && hasAnyExcludedKeyword(env, unit, excluded)) {
    return { valid: false, reason: gdFormat('Unit has excluded keyword (%s cannot be transported)', [str(excluded)]) };
  }
  const current = embarkedModelCount(env, transportId);
  let unitModels = 0;
  for (const gid of getAttachedUnitGroup(env, unitId)) {
    const g = getUnit(env, gid);
    if (!isEmpty(g)) unitModels += unitCapacityCost(env, g, transport);
  }
  if (current + unitModels > td.capacity) {
    return { valid: false, reason: gdFormat('Insufficient capacity (%d/%d)', [current + unitModels, td.capacity]) };
  }
  if (has(td, 'capacity_keywords') && (td.capacity_keywords as unknown[]).length > 0) {
    if (!hasRequiredKeywords(unit, td.capacity_keywords)) {
      return { valid: false, reason: gdFormat('Unit type cannot embark (requires %s keywords)', [str(td.capacity_keywords)]) };
    }
  }
  if (truthy(get(unit, 'disembarked_this_phase', false))) {
    return { valid: false, reason: 'Unit already disembarked this turn (18.02: set up on the battlefield this turn)' };
  }
  const flags = get(unit, 'flags', {}) as Dict;
  if (truthy(get(flags, 'set_up_this_turn', false)) || truthy(get(flags, 'arrived_from_reserves', false)) || truthy(get(flags, 'deep_struck', false))) {
    return { valid: false, reason: 'Unit was set up on the battlefield this turn (18.02)' };
  }
  const dcReason = str(env.ctx.codex.first('embark_block_reason', env, transportId) ?? '');
  if (dcReason !== '') return { valid: false, reason: dcReason };
  return { valid: true };
}

/** can_disembark (:173): embarked, transport exists, the transport did not Advance (unless shock disembark) or Fall Back. */
export function canDisembark(env: RulesEnv, unitId: string): Validity {
  const unit = getUnit(env, unitId);
  log(env, `TransportManager: can_disembark(${unitId}) — unit found: ${str(!isEmpty(unit))}`);
  if (isEmpty(unit)) {
    log(env, 'TransportManager: can_disembark — unit not found in live GameState');
    return { valid: false, reason: 'Unit not found' };
  }
  const embarkedIn = get(unit, 'embarked_in', null);
  log(env, `TransportManager: can_disembark — unit embarked_in (live state): ${str(embarkedIn)}`);
  if (!truthy(embarkedIn)) return { valid: false, reason: 'Unit is not embarked' };
  const transport = getUnit(env, str(embarkedIn));
  if (isEmpty(transport)) {
    log(env, `TransportManager: can_disembark — transport ${str(embarkedIn)} not found in live GameState`);
    return { valid: false, reason: 'Transport not found' };
  }
  const tf = get(transport, 'flags', {}) as Dict;
  if (truthy(get(tf, 'advanced', false)) && !env.ctx.codex.any('transport_allows_shock_disembark', env, transport)) {
    return { valid: false, reason: 'Cannot disembark from transport that Advanced' };
  }
  if (truthy(get(tf, 'fell_back', false))) return { valid: false, reason: 'Cannot disembark from transport that Fell Back' };
  return { valid: true };
}

// ────────────────────────────────────────────────────────── writes ──

/**
 * embark_unit (:203) as diffs. 19.03: the bodyguard and every CHARACTER
 * attached to it board together. Invalid -> no diffs (Godot prints and returns).
 */
export function embarkUnit(env: RulesEnv, unitId: string, transportId: string): WriteResult {
  const validation = canEmbark(env, unitId, transportId);
  if (!validation.valid) {
    log(env, `Cannot embark: ${validation.reason}`);
    return NO_WRITE();
  }
  const transport = getUnit(env, transportId);
  const list: unknown[] = [...((get(transport.transport_data, 'embarked_units', null) as unknown[] | null) ?? [])];
  const diffs: Change[] = [];
  for (const gid of getAttachedUnitGroup(env, unitId)) {
    const g = getUnit(env, gid);
    if (isEmpty(g) || get(g, 'embarked_in', null) !== null) continue;
    diffs.push({ op: 'set', path: `units.${gid}.embarked_in`, value: transportId });
    diffs.push({ op: 'set', path: `units.${gid}.status`, value: UnitStatus.DEPLOYED });
    const models = get(g, 'models', []) as Dict[];
    for (let i = 0; i < models.length; i++) diffs.push({ op: 'set', path: `units.${gid}.models.${i}.position`, value: null });
    if (!list.includes(gid)) list.push(gid);
    if (gid !== unitId) log(env, `Attached character ${gid} embarked in transport ${transportId} with ${unitId}`);
  }
  diffs.push({ op: 'set', path: `units.${transportId}.transport_data.embarked_units`, value: list });
  log(env, `Unit ${unitId} embarked in transport ${transportId}`);
  return { diffs, events: [{ type: 'phase_signal', name: 'embark_completed', data: { transport_id: transportId, unit_id: unitId } }] };
}

/**
 * disembark_unit (:242) as diffs: positions (model-indexed or alive-order,
 * see alignDisembarkPositions), embark state cleared, disembarked_this_phase
 * and disembarked_from set, removed from the transport, and the movement
 * restriction when the transport already moved (Mekanised Brutality / READIED
 * BRAWLERS keep the charge). Then the codex on_unit_disembarked diffs.
 * Placement is NOT validated here (MovementPhase._validate_confirm_disembark
 * does that, item 2.12); this is the write only, as in Godot.
 */
export function disembarkUnit(env: RulesEnv, unitId: string, positions: readonly Pos[]): WriteResult {
  const unit = getUnit(env, unitId);
  if (isEmpty(unit) || !truthy(get(unit, 'embarked_in', null))) {
    log(env, 'Cannot disembark: unit not embarked');
    return NO_WRITE();
  }
  const transportId = str(unit.embarked_in);
  const transport = getUnit(env, transportId);
  if (isEmpty(transport)) {
    log(env, 'Cannot disembark: transport not found');
    return NO_WRITE();
  }
  const diffs: Change[] = [];
  const set = (path: string, value: unknown): void => {
    diffs.push({ op: 'set', path: `units.${path}`, value });
  };
  for (const [i, p] of alignDisembarkPositions(unit, positions)) set(`${unitId}.models.${i}.position`, { x: p.x, y: p.y });
  set(`${unitId}.embarked_in`, null);
  set(`${unitId}.disembarked_this_phase`, true);
  set(`${unitId}.disembarked_from`, unit.embarked_in);
  set(`${unitId}.status`, UnitStatus.DEPLOYED);
  const list: unknown[] = [...((get(get(transport, 'transport_data', {}), 'embarked_units', null) as unknown[] | null) ?? [])];
  const at = list.indexOf(unitId);
  if (at >= 0) list.splice(at, 1);
  set(`${transportId}.transport_data.embarked_units`, list);
  const tflags = get(transport, 'flags', {}) as Dict;
  if (truthy(get(tflags, 'moved', false))) {
    set(`${unitId}.flags.cannot_move`, true);
    if (truthy(get(tflags, 'effect_mekanised_brutality', false))) {
      set(`${unitId}.flags.cannot_charge`, false);
      log(env, 'Mekanised Brutality - transport has moved but disembarked unit remains eligible to charge');
    } else if (truthy(get(tflags, 'ork11e_readied_brawlers', false))) {
      set(`${unitId}.flags.cannot_charge`, false);
      log(env, 'READIED BRAWLERS - assault disembark: disembarked unit remains eligible to charge');
    } else {
      set(`${unitId}.flags.cannot_charge`, true);
      log(env, 'Transport has moved - disembarked unit cannot move or charge');
    }
  } else {
    set(`${unitId}.flags.cannot_move`, false);
    set(`${unitId}.flags.cannot_charge`, false);
    log(env, "Transport hasn't moved - disembarked unit can move normally");
  }
  // Codex: Adeptus Custodes (11e) Combat Deployment. Godot's implementation
  // applies its diffs itself (after the writes above); here they follow them.
  diffs.push(...(env.ctx.codex.concat('on_unit_disembarked', env, unitId, transportId) as Change[]));
  log(env, `Unit ${unitId} disembarked from transport ${transportId}`);
  return { diffs, events: [{ type: 'phase_signal', name: 'disembark_completed', data: { unit_id: unitId } }] };
}

/** reset_disembark_flags (:759): every unit's disembarked_this_phase back to false. */
export function resetDisembarkFlags(env: RulesEnv): WriteResult {
  const diffs: Change[] = [];
  const us = units(env);
  for (const uid of Object.keys(us)) {
    if (truthy(get(us[uid], 'disembarked_this_phase', false))) diffs.push({ op: 'set', path: `units.${uid}.disembarked_this_phase`, value: false });
  }
  if (diffs.length > 0) log(env, 'Reset disembark flags for new phase');
  return { diffs, events: [] };
}

// ───────────────────────────────────────────────────────── queries ──

/** get_embarkable_units (:449): the player's units that can board (no transports, no embarked units, no attached characters). */
export function getEmbarkableUnits(env: RulesEnv, transportId: string, player: number): Dict[] {
  const out: Dict[] = [];
  const transport = getUnit(env, transportId);
  if (isEmpty(transport) || !has(transport, 'transport_data')) return out;
  const us = units(env);
  for (const uid of Object.keys(us)) {
    const unit = us[uid];
    if (unit.owner !== player) continue;
    if (has(unit, 'transport_data')) continue;
    if (get(unit, 'embarked_in', null) !== null) continue;
    if (isAttachedPassenger(env, uid)) continue;
    if (canEmbark(env, uid, transportId).valid) out.push(unit);
  }
  return out;
}

/** get_embarked_units (:484). */
export function getEmbarkedUnits(env: RulesEnv, transportId: string): Dict[] {
  const transport = getUnit(env, transportId);
  if (isEmpty(transport) || !has(transport, 'transport_data')) return [];
  const out: Dict[] = [];
  for (const uid of (get(transport.transport_data, 'embarked_units', []) as unknown[]) ?? []) {
    const u = getUnit(env, str(uid));
    if (!isEmpty(u)) out.push(u);
  }
  return out;
}

/** get_embarked_unit_ids (:752): a copy of transport_data.embarked_units. */
export function getEmbarkedUnitIds(env: RulesEnv, transportId: string): unknown[] {
  const transport = getUnit(env, transportId);
  if (isEmpty(transport) || !has(transport, 'transport_data')) return [];
  return [...((get(transport.transport_data, 'embarked_units', []) as unknown[]) ?? [])];
}

/** is_transport_with_embarked (:744) ≡ is_transport_with_embarked_units (:847). */
export function isTransportWithEmbarked(env: RulesEnv, unitId: string): boolean {
  const unit = getUnit(env, unitId);
  if (isEmpty(unit) || !has(unit, 'transport_data')) return false;
  return ((get(unit.transport_data, 'embarked_units', []) as unknown[]) ?? []).length > 0;
}

/** has_firing_deck (:498): transport_data.firing_deck > 0. */
export function hasFiringDeck(env: RulesEnv, transportId: string): boolean {
  return firingDeckCapacity(env, transportId) > 0;
}

/** get_firing_deck_capacity (:506). */
export function firingDeckCapacity(env: RulesEnv, transportId: string): number {
  const transport = getUnit(env, transportId);
  if (isEmpty(transport) || !has(transport, 'transport_data')) return 0;
  return get(transport.transport_data, 'firing_deck', 0) as number;
}

// ─────────────────────────────────────────────────────── geometry ──
// Board px throughout (plan §10.4). Positions read from a dict become a
// float32 Vector2 exactly as Measurement does (Vector2(pos.x, pos.y)).

function posPx(p: unknown): V {
  if (p === null || p === undefined) return ZERO;
  const d = p as Dict;
  return vec(Number(get(d, 'x', 0)), Number(get(d, 'y', 0)));
}

function shapeOf(model: Dict): Shape {
  return makeShape({ base_type: get(model, 'base_type', 'circular'), base_mm: get(model, 'base_mm', 32), base_dimensions: get(model, 'base_dimensions', {}) });
}

/** A model dict as Measurement reads it: position (dict -> Vector2, null -> ZERO), rotation (default 0), base shape. */
export function pxModel(model: Dict): PxModel {
  return { pos: posPx(get(model, 'position', null)), rot: Number(get(model, 'rotation', 0.0)), shape: shapeOf(model) };
}

/** Measurement.model_to_model_distance_inches over Godot model dicts (px state). */
export function modelDistanceInches(m1: Dict, m2: Dict): number {
  return modelDistancePxPrepared(pxModel(m1), pxModel(m2)) / 40;
}

/** _get_transport_bounding_radius_px (:720): half-diagonal of rectangular/oval dims, else base radius. */
export function transportBoundingRadiusPx(transport: Dict): number {
  let best = 0.0;
  for (const model of get(transport, 'models', []) as Dict[]) {
    const dims = get(model, 'base_dimensions', {});
    if (dims !== null && typeof dims === 'object' && !Array.isArray(dims) && Object.keys(dims).length > 0) {
      const l = mmToPx(Number(get(dims, 'length', get(model, 'base_mm', 32))));
      const w = mmToPx(Number(get(dims, 'width', get(model, 'base_mm', 32))));
      best = maxf(best, length(vec(l * 0.5, w * 0.5)));
    } else {
      best = maxf(best, baseRadiusPx(Number(get(model, 'base_mm', 32))));
    }
  }
  return best;
}

/** _get_transport_center (:732): mean of placed model positions (float32 Vector2 sums), ZERO if none. */
export function transportCenter(transport: Dict): V {
  let center: V = ZERO;
  let count = 0;
  for (const model of get(transport, 'models', []) as Dict[]) {
    if (has(model, 'position') && model.position !== null) {
      center = add(center, vec(model.position.x, model.position.y));
      count++;
    }
  }
  if (count > 0) center = divS(center, count);
  return center;
}

/** is_model_within_embark_range (:776): edge-to-edge to the transport's FIRST model. */
export function isModelWithinEmbarkRange(model: Dict, transport: Dict, rangeInches = 3.0): { within_range: boolean; distance_inches: number } {
  const tms = get(transport, 'models', []) as Dict[];
  if (tms.length === 0) return { within_range: false, distance_inches: Infinity };
  const d = modelDistanceInches(model, tms[0]);
  return { within_range: d <= rangeInches, distance_inches: d };
}

/** is_unit_within_embark_range (:784): every alive, placed model within range of the first transport model. */
export function isUnitWithinEmbarkRange(unit: Dict, transport: Dict, rangeInches = 3.0): { within_range: boolean; reason?: string } {
  const tms = get(transport, 'models', []) as Dict[];
  if (tms.length === 0) return { within_range: false, reason: 'Transport has no models' };
  for (const model of get(unit, 'models', []) as Dict[]) {
    if (!truthy(get(model, 'alive', true)) || get(model, 'position', null) === null) continue;
    const d = modelDistanceInches(model, tms[0]);
    if (d > rangeInches) return { within_range: false, reason: gdFormat('Model is %.1f" from transport (max %.1f")', [d, rangeInches]) };
  }
  return { within_range: true };
}

/** DISEMBARK_WHOLLY_EPSILON_INCHES (:804). */
export const DISEMBARK_WHOLLY_EPSILON_INCHES = 0.01;

/**
 * is_position_within_disembark_range (:806): would `model` set up at `pos`
 * (px) be WHOLLY within `rangeInches` of the transport (18.04-18.06)?
 * `distance_inches` is the near-edge gap, `farthest_inches` the hull to the
 * farthest point of the base. `pos` is a Vector2 in Godot: pass float32 values.
 */
export function isPositionWithinDisembarkRange(pos: Pos, model: Dict, transport: Dict, rangeInches = 3.0): { within_range: boolean; distance_inches: number; farthest_inches: number } {
  const tms = get(transport, 'models', []) as Dict[];
  if (tms.length === 0) return { within_range: false, distance_inches: Infinity, farthest_inches: Infinity };
  const atPos: Dict = { ...model, position: { x: pos.x, y: pos.y } };
  const d = modelDistanceInches(atPos, tms[0]);
  const far = farthestBasePointDistanceInches(atPos, tms[0], d);
  return { within_range: far <= rangeInches + DISEMBARK_WHOLLY_EPSILON_INCHES, distance_inches: d, farthest_inches: far };
}

/** Vector2.RIGHT.rotated(angle): Godot real_t (float32) sin/cos on a float32 angle. */
function unitRight(angle: number): V {
  const a = f(angle);
  return vec(f(Math.cos(a)), f(Math.sin(a)));
}

/** _farthest_base_point_distance_inches (:822). */
export function farthestBasePointDistanceInches(modelAtPos: Dict, transportModel: Dict, nearInches: number): number {
  const shape = shapeOf(modelAtPos);
  if (shape.type === 'circular') {
    const b = shapeBounds(shape);
    return nearInches + maxf(b[2], b[3]) / 40;
  }
  const centre = posPx(get(modelAtPos, 'position', null));
  const rot = Number(get(modelAtPos, 'rotation', 0.0));
  let samples: V[];
  if (shape.type === 'rectangular') {
    samples = rectWorldCorners(shape, centre, rot);
  } else {
    const reach = f(baseExtentPx(shape) * 4.0 + 10.0);
    samples = [];
    for (let i = 0; i < 32; i++) {
      const dir = unitRight((TAU * i) / 32.0);
      samples.push(edgePointPx(shape, centre, add(centre, mulS(dir, reach)), centre, rot));
    }
  }
  const tm = pxModel(transportModel);
  let farPx = 0.0;
  for (const edge of samples) farPx = maxf(farPx, dist(closestEdgePointPx(tm.shape, edge, tm.pos, tm.rot), edge));
  return farPx / 40;
}
