// FightPhase.gd helpers: 19.03 Attached-unit folding (3934-4071), move-payload
// keys (6352-6449), engagement (4666-4777, 4920-4951), melee targets
// (3622-3721), fight priority and the 12.08 eligibility / engagement stamps
// (3370-3410, 3910-3949, 4336-4372).
//
// Godot's direct GameState writes (flags.is_engaged / fight_priority /
// was_eligible_to_fight / selected_for_overrun_fight, "same direct-GameState
// idiom as _set_engagement_flags") are applied here as diffs on the live
// state: the resulting state, and both hashes, are the same.

import type { Change } from '../../core/diff.ts';
import { checkUnitsInEngagementRange } from '../../rules/engagement.ts';
import { attachedUnitModels, attachedUnitTargetId, isAttachedCharacter } from '../../rules/attached.ts';
import { unitHasKeyword } from '../../weapons/keywords.ts';
import { eligibleToFight } from '../../rules/fight-sequencer.ts';
import { coercePos } from '../setup/placement.ts';
import { godotDefect } from '../../engine/defects.ts';
import type { FightRt, Dict } from './runtime.ts';
import { FIGHTS_FIRST, FIGHTS_LAST, NORMAL, aliveModel, flagsOf, get, gdInt, isEmpty, metaName, modelsOf, truthy } from './runtime.ts';

// ── 19.03 attached-unit support ────────────────────────────────────────

/** _fight_attached_char_ids: the character units attached to unit_id (existing only). */
export function attachedCharIds(rt: FightRt, unitId: string): string[] {
  const out: string[] = [];
  for (const c of (get(get(rt.unit(unitId), 'attachment_data', {}), 'attached_characters', []) ?? []) as unknown[]) {
    if (!isEmpty(rt.unit(String(c)))) out.push(String(c));
  }
  return out;
}

/** _fight_move_group_ids */
export function moveGroupIds(rt: FightRt, unitId: string): string[] {
  return [unitId, ...attachedCharIds(rt, unitId)];
}

/** _fight_group_ids */
export function groupIds(rt: FightRt, unitId: string): string[] {
  if (unitId === '') return [];
  return moveGroupIds(rt, unitId);
}

/** _is_in_active_fight_group */
export function inActiveFightGroup(rt: FightRt, unitId: string): boolean {
  return groupIds(rt, rt.L.active_fighter_id).includes(unitId);
}

/**
 * _fight_is_attached_character: attached_to back-pointer or any bodyguard's forward list.
 * GODOT DEFECT Y6-16: no 19.05 guard. A CHARACTER whose bodyguard has no models left is its own unit again
 * (RulesEngine.is_attached_character / attached_unit_target_id check the bodyguard is still standing, and the
 * FightSequencer lists the character as a fighter of its own), but this check still calls it attached: its PILE_IN /
 * CONSOLIDATE / Counter-Offensive are refused ("select its bodyguard") and the pile-in / consolidation steps skip it.
 * Fixed profile: RulesEngine.is_attached_character (the bodyguard must still be standing).
 */
export function fightIsAttachedCharacter(rt: FightRt, unitId: string): boolean {
  if (!godotDefect(rt.ctx, 'Y6-16')) return isAttachedCharacter(unitId, rt.state); // GODOT DEFECT Y6-16 fixed: the 19.05 guard
  const unit = rt.unit(unitId);
  const at = get(unit, 'attached_to', null);
  if (at !== null && at !== undefined) return true;
  const units = rt.units();
  for (const otherId of Object.keys(units)) {
    if (otherId === unitId) continue;
    const chars = (get(get(units[otherId], 'attachment_data', {}), 'attached_characters', []) ?? []) as unknown[];
    if (chars.includes(unitId)) return true;
  }
  return false;
}

/** _fight_split_move_key */
export function splitMoveKey(baseUnitId: string, key: unknown): { unit_id: string; model_key: string } {
  const s = String(key);
  const sep = s.indexOf(':');
  if (sep < 0) return { unit_id: baseUnitId, model_key: s };
  return { unit_id: s.substring(0, sep), model_key: s.substring(sep + 1) };
}

/** _fight_payload_for_model */
export function payloadForModel(baseUnitId: string, payload: Dict, unitId: string, index: number, model: Dict): unknown {
  const keys: string[] = [];
  const mid = String(get(model, 'id', ''));
  if (unitId === baseUnitId) {
    keys.push(String(index));
    if (mid !== '') keys.push(mid);
  }
  keys.push(`${unitId}:${index}`);
  if (mid !== '') keys.push(`${unitId}:${mid}`);
  for (const k of keys) if (Object.prototype.hasOwnProperty.call(payload, k)) return payload[k];
  return null;
}

/** _fight_model_index_for_key: array index ("0") or model id ("m1"); -1 when none. */
export function modelIndexForKey(models: Dict[], key: unknown): number {
  for (let i = 0; i < models.length; i++) {
    if (String(i) === String(key) || String(get(models[i], 'id', '')) === String(key)) return i;
  }
  return -1;
}

/**
 * ASSIGN_ATTACKS.attacking_models as the unit's model places ("0", "1", ...), whether the sender named places or model ids.
 * GODOT DEFECT FIGHT-MODEL-IDS: the phase accepts both, but _melee_weapon_swingers knows places only, so an assignment
 * with ids is accepted and nobody swings. Fixed: an id means its model (a number that is a place is read as the place).
 */
export function attackingModelRefs(rt: FightRt, unitId: string, refs: unknown[]): unknown[] {
  if (godotDefect(rt.ctx, 'FIGHT-MODEL-IDS')) return refs; // GODOT DEFECT FIGHT-MODEL-IDS fixed: ids become places
  const models = modelsOf(rt.unit(unitId));
  const places = refs.map((e) => {
    const s = String(e);
    if (/^\d+$/.test(s) && Number(s) < models.length) return s;
    const i = modelIndexForKey(models, s);
    return i < 0 ? s : String(i);
  });
  return [...new Set(places)];
}

/** _resolve_fight_model */
export function resolveFightModel(rt: FightRt, unitId: string, key: unknown): Dict {
  const models = modelsOf(rt.unit(unitId));
  const i = modelIndexForKey(models, key);
  return i < 0 ? {} : models[i];
}

/** _fight_folded_board: attached characters' models appended to unit_id (characters removed), move flags OR-merged. */
export function foldedBoard(rt: FightRt, unitId: string, board: Dict): Dict {
  const chars = attachedCharIds(rt, unitId);
  if (chars.length === 0) return board;
  // Path copy: the bodyguard entry (models list, flags) and the units map are new; every reader of the
  // folded board only reads it (afterMovingConditions), so the shared model / unit objects are not written.
  const units: Dict = { ...((board.units ?? {}) as Dict) };
  const folded: Dict = { ...board, units };
  const orig = units[unitId] as Dict | undefined;
  if (orig === undefined || isEmpty(orig)) return folded;
  const b: Dict = { ...orig, models: Array.isArray(orig.models) ? [...orig.models] : [], flags: orig.flags && typeof orig.flags === 'object' ? { ...orig.flags } : {} };
  units[unitId] = b;
  for (const cid of chars) {
    const cu = units[cid];
    if (cu === undefined || isEmpty(cu)) continue;
    for (const m of modelsOf(cu)) b.models.push(m);
    for (const flag of ['charged_this_turn', 'selected_for_overrun_fight', 'was_eligible_to_fight', 'fights_first']) {
      if (truthy(get(flagsOf(cu), flag, false))) b.flags[flag] = true;
    }
    delete units[cid];
  }
  return folded;
}

/** _fight_attached_display_name: "Custodian Guard + Blade Champion". */
export function attachedDisplayName(rt: FightRt, unitId: string): string {
  const meta = get(rt.unit(unitId), 'meta', {});
  const name = String(get(meta, 'display_name', get(meta, 'name', unitId)));
  const names = attachedCharIds(rt, unitId).map((c) => {
    const cm = get(rt.unit(c), 'meta', {});
    return String(get(cm, 'display_name', get(cm, 'name', c)));
  });
  return names.length === 0 ? name : `${name} + ${names.join(', ')}`;
}

// ── movement payloads ──────────────────────────────────────────────────

/** _fight_movements_from_action: {key: {x,y}} or a single {position} for model 0. */
export function movementsFromAction(action: Dict): Dict {
  const m = get(action, 'movements', {});
  const movements: Dict = isEmpty(m) ? {} : { ...(m as Dict) };
  if (Object.keys(movements).length === 0 && Object.prototype.hasOwnProperty.call(action, 'position')) {
    const p = get(action, 'position', {});
    movements['0'] = { x: Number(get(p, 'x', 0)), y: Number(get(p, 'y', 0)) };
  }
  return movements;
}

/** _fight_rotations_from_action */
export function rotationsFromAction(action: Dict): Dict {
  const r = get(action, 'rotations', {});
  return isEmpty(r) ? {} : { ...(r as Dict) };
}

/** A payload position as Godot's Vector2 (float32) components: {x, y}. */
export function posOf(p: unknown): { x: number; y: number } {
  const v = coercePos(p);
  return { x: v.x, y: v.y };
}

/** The move diffs of a pile-in / consolidation payload (positions, then pivots). */
export function moveChanges(rt: FightRt, unitId: string, movements: Dict, rotations: Dict, what: string): Change[] {
  const changes: Change[] = [];
  for (const key of Object.keys(movements)) {
    const route = splitMoveKey(unitId, key);
    const idx = modelIndexForKey(modelsOf(rt.unit(route.unit_id)), route.model_key);
    if (idx < 0) {
      rt.log(() => `${what}: movement key ${key} did not resolve to a model — skipped`);
      continue;
    }
    const np = posOf(movements[key]);
    changes.push({ op: 'set', path: `units.${route.unit_id}.models.${idx}.position`, value: { x: np.x, y: np.y } });
  }
  for (const key of Object.keys(rotations)) {
    const route = splitMoveKey(unitId, key);
    const idx = modelIndexForKey(modelsOf(rt.unit(route.unit_id)), route.model_key);
    if (idx < 0) continue;
    changes.push({ op: 'set', path: `units.${route.unit_id}.models.${idx}.rotation`, value: Number(rotations[key]) });
  }
  return changes;
}

// ── keywords / engagement ──────────────────────────────────────────────

/** FightPhase._unit_has_keyword: exact match in meta.keywords. */
export function hasKw(unit: Dict, kw: string): boolean {
  return ((get(get(unit, 'meta', {}), 'keywords', []) ?? []) as unknown[]).includes(kw);
}

/** FightPhase._units_in_engagement_range (barricade-aware, shape-aware, vertical ER): RulesEngine's predicate. */
export function unitsInER(rt: FightRt, u1: Dict, u2: Dict): boolean {
  return checkUnitsInEngagementRange(u1, u2, rt.state);
}

/** BasePhase._is_unit_destroyed_check */
export function unitDestroyed(unit: Dict): boolean {
  const ms = modelsOf(unit);
  if (ms.length === 0) return true;
  return !ms.some(aliveModel);
}

/** FightPhase._is_unit_in_combat (legacy, with the T4-4 Aircraft rules). */
export function isUnitInCombat(rt: FightRt, unit: Dict): boolean {
  if (unitDestroyed(unit)) return false;
  const units = rt.units();
  const owner = get(unit, 'owner', 0);
  const isAircraft = hasKw(unit, 'AIRCRAFT');
  for (const oid of Object.keys(units)) {
    const o = units[oid] as Dict;
    if (get(o, 'owner', 0) == owner) continue;
    if (isAircraft && !hasKw(o, 'FLY')) continue;
    if (hasKw(o, 'AIRCRAFT') && !hasKw(unit, 'FLY')) continue;
    if (unitsInER(rt, unit, o)) return true;
  }
  return false;
}

/** _get_eligible_melee_targets: enemy units (Attached unit folded, attached characters skipped) within ER of the activation. */
export function eligibleMeleeTargets(rt: FightRt, unitId: string): Dict {
  const targets: Dict = {};
  const unit = rt.unit(unitId);
  const units = rt.units();
  const owner = get(unit, 'owner', 0);
  const isAircraft = hasKw(unit, 'AIRCRAFT');
  const hasFly = hasKw(unit, 'FLY');
  const actor = { models: attachedUnitModels(unitId, rt.state) };
  for (const oid of Object.keys(units)) {
    const o = units[oid] as Dict;
    const oowner = get(o, 'owner', 0);
    if (oowner == owner) continue;
    if (isAttachedCharacter(oid, rt.state)) continue;
    const og = { models: attachedUnitModels(oid, rt.state) };
    if (unitsInER(rt, actor, og)) {
      if (isAircraft && !hasKw(o, 'FLY')) continue;
      if (hasKw(o, 'AIRCRAFT') && !hasFly) continue;
      targets[oid] = { name: metaName(o, oid), owner: oowner };
    }
  }
  return targets;
}

/** melee_targets_for_component: the candidates this component's OWN models are engaged with. */
export function meleeTargetsForComponent(rt: FightRt, componentId: string, candidateIds: string[] = []): string[] {
  const out: string[] = [];
  const component = rt.unit(componentId);
  if (isEmpty(component)) return out;
  const cands = candidateIds.length === 0 ? Object.keys(eligibleMeleeTargets(rt, componentId)) : candidateIds;
  for (const tid of cands) {
    const tm = attachedUnitModels(String(tid), rt.state);
    if (tm.length === 0) continue;
    if (unitsInER(rt, component, { models: tm })) out.push(String(tid));
  }
  return out;
}

/** reachable_melee_target_for */
export function reachableMeleeTargetFor(rt: FightRt, componentId: string, preferred: string, candidateIds: string[] = []): string {
  const r = meleeTargetsForComponent(rt, componentId, candidateIds);
  if (r.length === 0) return '';
  if (preferred !== '' && r.includes(preferred)) return preferred;
  return r[0];
}

/** _get_fight_priority (display only: the board tint). */
export function fightPriority(rt: FightRt, unit: Dict): number {
  const flags = flagsOf(unit);
  let ff = truthy(get(flags, 'charged_this_turn', false)) && !truthy(get(flags, 'heroic_intervention', false));
  if (!ff) {
    for (const ab of (get(get(unit, 'meta', {}), 'abilities', []) ?? []) as unknown[]) {
      const s = gdAbilityStr(ab).toLowerCase().replaceAll(' ', '_');
      if (s.includes('fights_first')) {
        ff = true;
        break;
      }
    }
  }
  if (!ff && rt.ctx.codex.any('has_fights_first', rt.env, unit)) ff = true;
  const fl = truthy(get(get(unit, 'status_effects', {}), 'fights_last', false));
  if (ff && fl) {
    rt.log(() => `Unit ${metaName(unit, 'Unknown')} has both Fights First and Fights Last — cancellation applies, fighting in Remaining Combats`);
    return NORMAL;
  }
  if (ff) return FIGHTS_FIRST;
  if (fl) return FIGHTS_LAST;
  return NORMAL;
}

/** GDScript str(ability) for a Dictionary / String ability entry. */
function gdAbilityStr(ab: unknown): string {
  if (typeof ab === 'string') return ab;
  if (isDictLike(ab)) {
    // str(Dictionary) = "{ "k": v, ... }" — only the "fights_first" substring test reads it.
    return JSON.stringify(ab);
  }
  return String(ab);
}
const isDictLike = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

/** T5-V13 _set_engagement_flags: is_engaged + fight_priority on every unit in combat (direct GameState writes). */
export function setEngagementFlags(rt: FightRt): void {
  const changes: Change[] = [];
  let count = 0;
  const units = rt.units();
  for (const uid of Object.keys(units)) {
    const unit = units[uid] as Dict;
    if (!isUnitInCombat(rt, unit)) continue;
    changes.push({ op: 'set', path: `units.${uid}.flags.is_engaged`, value: true });
    changes.push({ op: 'set', path: `units.${uid}.flags.fight_priority`, value: fightPriority(rt, unit) });
    count++;
  }
  rt.apply(changes);
  rt.log(() => `T5-V13: Set is_engaged flag on ${count} units`);
}

/** T5-V13 _clear_engagement_flags */
export function clearEngagementFlags(rt: FightRt): Change[] {
  const changes: Change[] = [];
  let cleared = 0;
  const units = rt.units();
  for (const uid of Object.keys(units)) {
    const f = flagsOf(units[uid]);
    if (Object.prototype.hasOwnProperty.call(f, 'is_engaged')) {
      changes.push({ op: 'remove', path: `units.${uid}.flags.is_engaged` });
      cleared++;
    }
    if (Object.prototype.hasOwnProperty.call(f, 'fight_priority')) changes.push({ op: 'remove', path: `units.${uid}.flags.fight_priority` });
  }
  if (cleared > 0) rt.log(() => `T5-V13: Cleared is_engaged flag from ${cleared} units`);
  return changes;
}

/** 12.08 _stamp_fight_eligibility_11e: flags.was_eligible_to_fight on units fought or eligible now (cumulative). */
export function stampFightEligibility(rt: FightRt): void {
  const seq = rt.L.sequencer_11e;
  if (seq === null) return;
  const changes: Change[] = [];
  const units = rt.units();
  rt.engagementScope(() => {
    for (const uid of Object.keys(units)) {
      const unit = units[uid] as Dict;
      if (truthy(get(flagsOf(unit), 'was_eligible_to_fight', false))) continue;
      if (truthy(get(seq.fought, uid, false)) || eligibleToFight(rt.moveEnv, seq, uid, rt.state)) {
        changes.push({ op: 'set', path: `units.${uid}.flags.was_eligible_to_fight`, value: true });
      }
    }
  });
  rt.apply(changes);
  if (changes.length > 0) rt.log(() => `[11e 12.08] Stamped was_eligible_to_fight on ${changes.length} unit(s)`);
}

/** _clear_fight_eligibility_stamps_11e */
export function clearFightEligibilityStamps(rt: FightRt): Change[] {
  const changes: Change[] = [];
  const units = rt.units();
  for (const uid of Object.keys(units)) {
    const f = flagsOf(units[uid]);
    if (Object.prototype.hasOwnProperty.call(f, 'was_eligible_to_fight')) changes.push({ op: 'remove', path: `units.${uid}.flags.was_eligible_to_fight` });
    if (Object.prototype.hasOwnProperty.call(f, 'selected_for_overrun_fight')) changes.push({ op: 'remove', path: `units.${uid}.flags.selected_for_overrun_fight` });
  }
  return changes;
}

/** `GameState.get_unit(id).get("flags", {}).erase(flag)` (a no-op when absent). */
export function eraseFlag(rt: FightRt, unitId: string, flag: string): void {
  const u = rt.unit(unitId);
  if (isEmpty(u)) return;
  if (Object.prototype.hasOwnProperty.call(flagsOf(u), flag)) rt.apply([{ op: 'remove', path: `units.${unitId}.flags.${flag}` }]);
}

/** `gs_unit["flags"][flag] = value` on a unit that exists. */
export function writeFlag(rt: FightRt, unitId: string, flag: string, value: unknown): void {
  if (isEmpty(rt.unit(unitId))) return;
  rt.apply([{ op: 'set', path: `units.${unitId}.flags.${flag}`, value }]);
}

/** Whole-unit owner as Godot's int(unit.owner). */
export const ownerOf = (u: Dict): number => gdInt(get(u, 'owner', 0));

export { attachedUnitTargetId, isAttachedCharacter, unitHasKeyword };
