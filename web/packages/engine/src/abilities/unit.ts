// UnitAbilityManager, the generic part (UnitAbilityManager.gd:2955-4509, minus
// the Ork-named 10e helpers): datasheet / leader / enhancement / aura ability
// effects applied as unit flags at the start of the combat phases and cleared
// at their end, the Movement-phase eligibility grants, once-per-battle and
// once-per-round ledgers, and the queries the phases read.
//
// Manager state (Godot member fields) -> state:
//   _active_ability_effects, _applied_this_phase, _active_aura_effects,
//   _once_per_battle_used, _once_per_round_used, _scatter_used_this_turn
//       -> state.unit_ability_manager.{active_ability_effects, applied_this_phase,
//          active_aura_effects, once_per_battle_used, once_per_round_used,
//          scatter_used_this_turn}  (Godot's save dump; extended hash)
//   _once_per_battle_order, _gilded_champion_block (NOT saved by Godot)
//       -> state.unit_ability_ledgers.{once_per_battle_order, gilded_champion_block}
//          (outside both hashes, so Godot's dump compares equal)
// Flags are written through `tx` in Godot's order (Godot applied each batch
// with PhaseManager.apply_state_changes as it went); the manager lists are
// built in memory and written once per call.
//
// Not here: Big Booms (Codex: Orks, Phase 3), the 10e Ork-name helpers
// (Throat Slittas, Sneaky Surprise, Scatter!, Outflank kept as plain name
// queries), enhancement rows owned by a codex (hook owns_name).

import type { Change } from '../core/diff.ts';
import type { Tx } from '../core/tx.ts';
import { gameLogAbility } from '../core/game-log.ts';
import { gdInt } from '../compat/f32.ts';
import type { EngineContext } from '../engine/context.ts';
import { str as gdStr } from '../compat/format.ts';
import { applyEffects, clearedFlagKeys } from '../effects/primitives.ts';
import {
  ADVANCE_AND_CHARGE,
  ADVANCE_AND_SHOOT,
  AUTO_ADVANCE_6,
  FALL_BACK_AND_CHARGE,
  FALL_BACK_AND_SHOOT,
  FLAT_ADVANCE,
} from '../effects/vocabulary.ts';
import type { AbilityTablesData } from '../data/abilities/tables.ts';
import { modelDistancePxState } from '../rules/state-geometry.ts';
import { modelInObjectiveRange } from '../missions/objectiveRange.ts';
import { stateTerrainPieces } from '../missions/util.ts';
import type { HookEnv } from '../codex/hooks.ts';

export type Dict = { [key: string]: any };
export type State = { [key: string]: any };

const has = (o: unknown, k: string): boolean => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
const get = <T = any>(o: unknown, k: string, d: unknown): T => (has(o, k) ? (o as Dict)[k] : d) as T;
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = <T>(v: T): T => structuredClone(v);

// GameStateData.Phase
const COMMAND = 6, MOVEMENT = 7, SHOOTING = 8, CHARGE = 9, FIGHT = 10, SCORING = 11, DEPLOYMENT = 1;

/** ctx.data.abilityTables (src/data/generated/abilities-tables.json). */
export function abilityTables(ctx: EngineContext): AbilityTablesData {
  const t = ctx.data.abilityTables;
  if (t === undefined || t === null) throw new Error('abilities: ctx.data.abilityTables is not loaded');
  return t;
}

/** UnitAbilityManager.ABILITY_EFFECTS[name] or {}. */
export function abilityDef(ctx: EngineContext, name: string): Dict {
  const all = abilityTables(ctx).ABILITY_EFFECTS;
  return has(all, name) ? all[name] : {};
}

// ── manager state ──────────────────────────────────────────────────────

export interface UnitAbilityManagerState {
  active_ability_effects: Dict[];
  applied_this_phase: { [unitId: string]: string[] };
  active_aura_effects: { [key: string]: string };
  once_per_battle_used: { [key: string]: boolean };
  once_per_round_used: { [key: string]: number };
  scatter_used_this_turn: { [unitId: string]: boolean };
}

export interface UnitAbilityLedgers {
  once_per_battle_order: string[];
  gilded_champion_block: { [key: string]: { round: number; phase: number; player: number } };
}

const UAM = 'unit_ability_manager';
const LEDGERS = 'unit_ability_ledgers';

/** A deep copy of state.unit_ability_manager with Godot's defaults filled in. */
export function uamState(state: State): UnitAbilityManagerState {
  const d = isDict(state[UAM]) ? state[UAM] : {};
  return {
    active_ability_effects: clone(Array.isArray(d.active_ability_effects) ? d.active_ability_effects : []),
    applied_this_phase: clone(isDict(d.applied_this_phase) ? d.applied_this_phase : {}),
    active_aura_effects: clone(isDict(d.active_aura_effects) ? d.active_aura_effects : {}),
    once_per_battle_used: clone(isDict(d.once_per_battle_used) ? d.once_per_battle_used : {}),
    once_per_round_used: clone(isDict(d.once_per_round_used) ? d.once_per_round_used : {}),
    scatter_used_this_turn: clone(isDict(d.scatter_used_this_turn) ? d.scatter_used_this_turn : {}),
  };
}

export function uamLedgers(state: State): UnitAbilityLedgers {
  const d = isDict(state[LEDGERS]) ? state[LEDGERS] : {};
  return {
    once_per_battle_order: clone(Array.isArray(d.once_per_battle_order) ? d.once_per_battle_order : []),
    gilded_champion_block: clone(isDict(d.gilded_champion_block) ? d.gilded_champion_block : {}),
  };
}

/** Diffs writing the changed manager fields (Godot key order of get_state_for_save). */
function writeUam(state: State, next: UnitAbilityManagerState): Change[] {
  const cur = isDict(state[UAM]) ? state[UAM] : null;
  const out: Change[] = [];
  if (cur === null) {
    out.push({ op: 'set', path: UAM, value: { ...next } });
    return out;
  }
  for (const k of ['active_ability_effects', 'applied_this_phase', 'once_per_battle_used', 'once_per_round_used', 'active_aura_effects', 'scatter_used_this_turn'] as const) {
    if (JSON.stringify(cur[k]) !== JSON.stringify(next[k])) out.push({ op: 'set', path: `${UAM}.${k}`, value: next[k] });
  }
  return out;
}

function writeLedgers(state: State, next: UnitAbilityLedgers): Change[] {
  const cur = uamLedgers(state);
  if (JSON.stringify(cur) === JSON.stringify(next)) return [];
  return [{ op: 'set', path: LEDGERS, value: next }];
}

// ── helpers ────────────────────────────────────────────────────────────

/** UnitAbilityManager._get_ability_name. */
export function abilityName(ability: unknown): string {
  if (typeof ability === 'string') return ability;
  if (isDict(ability)) return gdStr(get(ability, 'name', ''));
  return '';
}

/** UnitAbilityManager._has_alive_models. */
export function hasAliveModels(unit: Dict): boolean {
  return get<Dict[]>(unit, 'models', []).some((m) => get(m, 'alive', true));
}

/** UnitAbilityManager._is_combat_phase: Shooting, Fight, Charge. */
export function isCombatPhase(phase: number): boolean {
  return phase === SHOOTING || phase === FIGHT || phase === CHARGE;
}

/** UnitAbilityManager._is_relevant_for_phase(effect_def, phase). */
export function isRelevantForPhase(def: Dict, phase: number): boolean {
  const t = get(def, 'attack_type', 'all');
  if (t === 'all') return true;
  if (t === 'melee' && phase === FIGHT) return true;
  if (t === 'ranged' && (phase === SHOOTING || phase === CHARGE)) return true;
  return false;
}

/** UnitAbilityManager._phase_to_string. */
export function abilityPhaseToString(phase: number): string {
  switch (phase) {
    case DEPLOYMENT: return 'deployment';
    case COMMAND: return 'command';
    case MOVEMENT: return 'movement';
    case SHOOTING: return 'shooting';
    case CHARGE: return 'charge';
    case FIGHT: return 'fight';
    case SCORING: return 'scoring';
    default: return 'unknown';
  }
}

/** UnitAbilityManager._inject_weapon_filter: copy target_weapon_names into each effect. */
export function injectWeaponFilter(effects: Dict[], def: Dict): Dict[] {
  const names = get<unknown[]>(def, 'target_weapon_names', []);
  if (!Array.isArray(names) || names.length === 0) return effects;
  return effects.map((e) => ({ ...e, target_weapon_names: names }));
}

/** UnitAbilityManager._get_combined_unit_for_enhancement: the bodyguard that lists the character, else itself. */
export function combinedUnitFor(state: State, charUnitId: string): string {
  const units = state.units ?? {};
  for (const uid of Object.keys(units)) {
    const att = get<unknown[]>(get(units[uid], 'attachment_data', {}), 'attached_characters', []);
    if (Array.isArray(att) && att.includes(charUnitId)) return uid;
  }
  return charUnitId;
}

/** UnitAbilityManager._closest_model_distance (edge to edge, inches; INF when none). */
export function closestModelDistance(a: Dict, b: Dict): number {
  let min = Infinity;
  for (const ma of get<Dict[]>(a, 'models', [])) {
    if (!get(ma, 'alive', true) || get(ma, 'position', null) === null) continue;
    for (const mb of get<Dict[]>(b, 'models', [])) {
      if (!get(mb, 'alive', true) || get(mb, 'position', null) === null) continue;
      min = Math.min(min, modelDistancePxState(ma, mb) / 40.0);
    }
  }
  return min;
}

const embarked = (u: Dict): boolean => {
  const e = get<unknown>(u, 'embarked_in', '');
  return e !== null && e !== undefined && e !== '';
};

/** UnitAbilityManager._is_unit_within_controlled_objective_range (MissionManager.objective_control_state + model_in_objective_range). */
export function unitWithinControlledObjectiveRange(state: State, unit: Dict): boolean {
  const owner = get(unit, 'owner', 0);
  if (owner == 0) return false;
  const objectives = get<Dict[]>(state.board ?? {}, 'objectives', []);
  if (objectives.length === 0) return false;
  const control = get<Dict>(get(state, 'mission_manager', {}), 'objective_control_state', {});
  const features = stateTerrainPieces(state);
  for (const obj of objectives) {
    if (get(control, gdStr(get(obj, 'id', '')), 0) != owner) continue;
    if (get(obj, 'position', null) === null) continue;
    for (const m of get<Dict[]>(unit, 'models', [])) {
      if (!get(m, 'alive', true) || get(m, 'position', null) === null) continue;
      if (modelInObjectiveRange(m, obj, features)) return true;
    }
  }
  return false;
}

interface Work {
  m: UnitAbilityManagerState;
  diffs: Change[];
}

function applyFlags(tx: Tx, w: Work, changes: Change[]): void {
  if (changes.length === 0) return;
  tx.apply('mid_action', changes);
  w.diffs.push(...changes);
}

function track(w: Work, unitId: string, name: string): void {
  if (!has(w.m.applied_this_phase, unitId)) w.m.applied_this_phase[unitId] = [];
  w.m.applied_this_phase[unitId].push(name);
}

/** GDScript int(unit.get("owner", 0)) (the Game Log entry's player). */
function ownerInt(u: Dict): number {
  return gdInt(Number(get(u, 'owner', 0)));
}

// ── lifecycle ──────────────────────────────────────────────────────────

/** UnitAbilityManager.on_phase_start(phase): apply every ability effect in Shooting / Charge / Fight. */
export function onPhaseStart(ctx: EngineContext, state: State, tx: Tx, phase: number): Change[] {
  if (!isCombatPhase(phase)) return [];
  return applyAllAbilityEffects(ctx, state, tx, phase);
}

/** UnitAbilityManager.on_phase_end(phase): clear the ability flags (combat phases, or anything applied this phase). */
export function onPhaseEnd(ctx: EngineContext, state: State, tx: Tx, phase: number): Change[] {
  if (isCombatPhase(phase) || Object.keys(uamState(state).applied_this_phase).length > 0) return clearAllAbilityEffects(ctx, state, tx);
  return [];
}

/** UnitAbilityManager.on_movement_phase_start: the eligibility grants (fall back / advance and X). */
export function onMovementPhaseStart(ctx: EngineContext, state: State, tx: Tx): Change[] {
  return applyEligibilityEffects(ctx, state, tx);
}

/** UnitAbilityManager.on_movement_phase_end. */
export function onMovementPhaseEnd(ctx: EngineContext, state: State, tx: Tx): Change[] {
  return clearAllAbilityEffects(ctx, state, tx);
}

/** UnitAbilityManager._apply_all_ability_effects(phase). */
export function applyAllAbilityEffects(ctx: EngineContext, state: State, tx: Tx, phase: number): Change[] {
  const w: Work = { m: uamState(state), diffs: [] };
  w.m.active_ability_effects = [];
  w.m.applied_this_phase = {};
  w.m.active_aura_effects = {};
  const units = state.units ?? {};
  for (const uid of Object.keys(units)) {
    const unit = units[uid] as Dict;
    if (!hasAliveModels(unit)) continue;
    applyLeaderAbilities(ctx, state, tx, w, uid, unit, phase);
    applyUnitAbilities(ctx, state, tx, w, uid, unit, phase);
  }
  applyEnhancementAbilities(ctx, state, tx, w, phase);
  applyAuraAbilities(ctx, state, tx, w, phase);
  const d = writeUam(state, w.m);
  tx.apply('mid_action', d);
  return [...w.diffs, ...d];
}

function applyLeaderAbilities(ctx: EngineContext, state: State, tx: Tx, w: Work, bodyguardId: string, bodyguard: Dict, phase: number): void {
  const chars = get<unknown[]>(get(bodyguard, 'attachment_data', {}), 'attached_characters', []);
  if (!Array.isArray(chars) || chars.length === 0) return;
  const units = state.units ?? {};
  for (const cidRaw of chars) {
    const cid = gdStr(cidRaw);
    const cu = get<Dict>(units, cid, {});
    if (Object.keys(cu).length === 0 || !hasAliveModels(cu)) continue;
    for (const ab of get<unknown[]>(get(cu, 'meta', {}), 'abilities', [])) {
      const name = abilityName(ab);
      if (name === '' || name === 'Core') continue;
      const def = abilityDef(ctx, name);
      if (Object.keys(def).length === 0 || !get(def, 'implemented', false)) continue;
      if (get(def, 'condition', '') !== 'while_leading' || get(def, 'target', '') !== 'led_unit') continue;
      if (!isRelevantForPhase(def, phase)) continue;
      if (get(def, 'once_per_battle', false) && isOncePerBattleUsed(state, bodyguardId, name)) continue;
      let effects = get<Dict[]>(def, 'effects', []);
      if (effects.length === 0) continue;
      effects = injectWeaponFilter(effects, def);
      const diffs = applyEffects(effects, bodyguardId);
      if (diffs.length === 0) continue;
      applyFlags(tx, w, diffs);
      for (const e of effects) {
        if (get(e, 'type', '') === 'grant_invuln') {
          applyFlags(tx, w, [{ op: 'set', path: `units.${bodyguardId}.flags.effect_invuln_source`, value: name }]);
          break;
        }
      }
      w.m.active_ability_effects.push({ ability_name: name, source_unit_id: cid, target_unit_id: bodyguardId, effects, attack_type: get(def, 'attack_type', 'all'), condition: 'while_leading' });
      track(w, bodyguardId, name);
      // GameEventLog.add_ability_entry (UnitAbilityManager._apply_leader_abilities)
      const charName = gdStr(get(get(cu, 'meta', {}), 'name', cid));
      const bgName = gdStr(get(get(bodyguard, 'meta', {}), 'name', bodyguardId));
      gameLogAbility(ctx, ownerInt(bodyguard), `${charName} ability '${name}' active on ${bgName} (${gdStr(get(def, 'description', name))})`);
    }
  }
}

function applyUnitAbilities(ctx: EngineContext, state: State, tx: Tx, w: Work, unitId: string, unit: Dict, phase: number): void {
  for (const ab of get<unknown[]>(get(unit, 'meta', {}), 'abilities', [])) {
    const name = abilityName(ab);
    if (name === '' || name === 'Core') continue;
    const def = abilityDef(ctx, name);
    if (Object.keys(def).length === 0 || !get(def, 'implemented', false)) continue;
    const condition = get(def, 'condition', '');
    if (condition === 'arrived_from_reserves') {
      if (get(unit, 'arrived_from_reserves_turn', -1) != get(state.meta ?? {}, 'battle_round', 1)) continue;
    } else if (condition !== 'always') continue;
    if (get(def, 'target', '') !== 'unit') continue;
    if (!isRelevantForPhase(def, phase)) continue;
    if (has(w.m.applied_this_phase, unitId) && w.m.applied_this_phase[unitId].includes(name)) continue;
    let effects = get<Dict[]>(def, 'effects', []);
    const upgrade = get<Dict[]>(def, 'objective_upgrade_effects', []);
    if (Array.isArray(upgrade) && upgrade.length > 0 && unitWithinControlledObjectiveRange(state, unit)) effects = upgrade;
    if (effects.length === 0) continue;
    effects = injectWeaponFilter(effects, def);
    const diffs = applyEffects(effects, unitId);
    if (diffs.length === 0) continue;
    applyFlags(tx, w, diffs);
    w.m.active_ability_effects.push({ ability_name: name, source_unit_id: unitId, target_unit_id: unitId, effects, attack_type: get(def, 'attack_type', 'all'), condition });
    track(w, unitId, name);
    // GameEventLog.add_ability_entry (UnitAbilityManager._apply_unit_abilities)
    const unitName = gdStr(get(get(unit, 'meta', {}), 'name', unitId));
    gameLogAbility(ctx, ownerInt(unit), `${unitName} ability '${name}' active (${gdStr(get(def, 'description', name))})`);
  }
}

function applyEnhancementAbilities(ctx: EngineContext, state: State, tx: Tx, w: Work, phase: number): void {
  const units = state.units ?? {};
  const env: HookEnv = { ctx, state };
  for (const uid of Object.keys(units)) {
    const unit = units[uid] as Dict;
    if (!hasAliveModels(unit)) continue;
    const enhancements = get<unknown[]>(get(unit, 'meta', {}), 'enhancements', []);
    if (!Array.isArray(enhancements) || enhancements.length === 0) continue;
    for (const en of enhancements) {
      if (en === '') continue;
      // WP-O5: a Codex: Orks (11e) enhancement is OrkEnhancements11e's (hook owns_name).
      if (typeof en === 'string' && ctx.codex.any('owns_name', env, unit as never, en as never)) continue;
      const name = gdStr(en);
      const def = abilityDef(ctx, name);
      if (Object.keys(def).length === 0 || !get(def, 'implemented', false)) continue;
      if (get(def, 'condition', '') !== 'enhancement') continue;
      let target = uid;
      if (get(def, 'target', '') === 'bearer_unit') target = combinedUnitFor(state, uid);
      const kw = gdStr(get(def, 'requires_bodyguard_keyword', ''));
      if (kw !== '') {
        if (target === uid) continue;
        const bg = get<Dict>(units, target, {});
        if (!get<unknown[]>(get(bg, 'meta', {}), 'keywords', []).some((k) => gdStr(k).toUpperCase() === kw.toUpperCase())) continue;
      }
      if (has(w.m.applied_this_phase, target) && w.m.applied_this_phase[target].includes(name)) continue;
      if (!isRelevantForPhase(def, phase)) continue;
      const effects = get<Dict[]>(def, 'effects', []);
      if (effects.length === 0) continue;
      const diffs = applyEffects(effects, target);
      if (diffs.length === 0) continue;
      applyFlags(tx, w, diffs);
      w.m.active_ability_effects.push({ ability_name: name, source_unit_id: uid, target_unit_id: target, effects, attack_type: get(def, 'attack_type', 'all'), condition: 'enhancement' });
      track(w, target, name);
    }
  }
  const BIONIK = 'Bionik Workshop — Hit Bonus';
  for (const uid of Object.keys(units)) {
    const unit = units[uid] as Dict;
    if (!hasAliveModels(unit)) continue;
    if (get(get(unit, 'flags', {}), 'bionik_workshop_bonus', '') !== 'hit') continue;
    if (has(w.m.applied_this_phase, uid) && w.m.applied_this_phase[uid].includes(BIONIK)) continue;
    const def = abilityDef(ctx, BIONIK);
    if (!isRelevantForPhase(def, phase)) continue;
    const effects = get<Dict[]>(def, 'effects', []);
    const diffs = applyEffects(effects, uid);
    if (diffs.length === 0) continue;
    applyFlags(tx, w, diffs);
    w.m.active_ability_effects.push({ ability_name: BIONIK, source_unit_id: uid, target_unit_id: uid, effects, attack_type: 'melee', condition: 'enhancement_flag' });
    track(w, uid, BIONIK);
  }
}

/** UnitAbilityManager._collect_aura_sources: the unit's own aura abilities, then its attached characters' (measured from the unit). */
export function collectAuraSources(ctx: EngineContext, state: State, unitId: string, unit: Dict): Array<{ ability_name: string; effect_def: Dict; source_unit_id: string; position_unit: Dict }> {
  const out: Array<{ ability_name: string; effect_def: Dict; source_unit_id: string; position_unit: Dict }> = [];
  const scan = (abilities: unknown[], sourceId: string): void => {
    for (const ab of abilities) {
      const name = abilityName(ab);
      if (name === '' || name === 'Core') continue;
      const def = abilityDef(ctx, name);
      if (Object.keys(def).length === 0 || !get(def, 'implemented', false)) continue;
      if (get(def, 'condition', '') !== 'aura') continue;
      out.push({ ability_name: name, effect_def: def, source_unit_id: sourceId, position_unit: unit });
    }
  };
  scan(get<unknown[]>(get(unit, 'meta', {}), 'abilities', []), unitId);
  const units = state.units ?? {};
  for (const cidRaw of get<unknown[]>(get(unit, 'attachment_data', {}), 'attached_characters', [])) {
    const cid = gdStr(cidRaw);
    const cu = get<Dict>(units, cid, {});
    if (Object.keys(cu).length === 0 || !hasAliveModels(cu)) continue;
    scan(get<unknown[]>(get(cu, 'meta', {}), 'abilities', []), cid);
  }
  return out;
}

/** UnitAbilityManager._find_units_in_aura_range: alive, not embarked, matching side, within range (measured from `sourceUnit`). */
export function findUnitsInAuraRange(state: State, sourceUnitId: string, sourceUnit: Dict, range: number, target: string, sourceOwner: unknown): Array<{ unit_id: string; distance: number }> {
  const out: Array<{ unit_id: string; distance: number }> = [];
  const units = state.units ?? {};
  for (const oid of Object.keys(units)) {
    if (oid === sourceUnitId) continue;
    const other = units[oid] as Dict;
    if (!hasAliveModels(other) || embarked(other)) continue;
    const owner = get(other, 'owner', 0);
    if (target === 'friendly' && owner != sourceOwner) continue;
    if (target === 'enemy' && owner == sourceOwner) continue;
    const d = closestModelDistance(sourceUnit, other);
    if (d <= range) out.push({ unit_id: oid, distance: d });
  }
  return out;
}

function applyAuraToUnit(ctx: EngineContext, state: State, tx: Tx, w: Work, targetId: string, name: string, sourceId: string, effects: Dict[], def: Dict): void {
  const diffs = applyEffects(effects, targetId);
  if (diffs.length === 0) return;
  applyFlags(tx, w, diffs);
  w.m.active_aura_effects[`${targetId}:${name}`] = sourceId;
  w.m.active_ability_effects.push({ ability_name: name, source_unit_id: sourceId, target_unit_id: targetId, effects, attack_type: get(def, 'attack_type', 'all'), condition: 'aura' });
  track(w, targetId, name);
  // GameEventLog.add_ability_entry (UnitAbilityManager._apply_aura_to_unit); names read from the state after the flags
  const units = state.units ?? {};
  const target = get<Dict>(units, targetId, {});
  const sourceName = gdStr(get(get(get<Dict>(units, sourceId, {}), 'meta', {}), 'name', sourceId));
  const targetName = gdStr(get(get(target, 'meta', {}), 'name', targetId));
  gameLogAbility(ctx, ownerInt(target), `Aura '${name}' from ${sourceName} active on ${targetName} (${gdStr(get(def, 'description', name))})`);
}

function applyAuraAbilities(ctx: EngineContext, state: State, tx: Tx, w: Work, phase: number): void {
  const units = state.units ?? {};
  for (const sid of Object.keys(units)) {
    const src = units[sid] as Dict;
    if (!hasAliveModels(src)) continue;
    for (const a of collectAuraSources(ctx, state, sid, src)) {
      let effects = get<Dict[]>(a.effect_def, 'effects', []);
      if (effects.length === 0) continue;
      effects = injectWeaponFilter(effects, a.effect_def);
      if (!isRelevantForPhase(a.effect_def, phase)) continue;
      const range = Number(get(a.effect_def, 'aura_range', 6.0));
      const target = gdStr(get(a.effect_def, 'aura_target', 'friendly'));
      const owner = get(src, 'owner', 0);
      const nearby = findUnitsInAuraRange(state, a.source_unit_id, a.position_unit, range, target, owner);
      if (target === 'friendly' || target === 'all') {
        if (!has(w.m.active_aura_effects, `${sid}:${a.ability_name}`)) applyAuraToUnit(ctx, state, tx, w, sid, a.ability_name, a.source_unit_id, effects, a.effect_def);
      }
      for (const t of nearby) {
        if (has(w.m.active_aura_effects, `${t.unit_id}:${a.ability_name}`)) continue;
        applyAuraToUnit(ctx, state, tx, w, t.unit_id, a.ability_name, a.source_unit_id, effects, a.effect_def);
      }
    }
  }
}

const ELIGIBILITY_TYPES: readonly string[] = [FALL_BACK_AND_SHOOT, FALL_BACK_AND_CHARGE, ADVANCE_AND_CHARGE, ADVANCE_AND_SHOOT, FLAT_ADVANCE, AUTO_ADVANCE_6];

/** UnitAbilityManager._apply_eligibility_effects (Movement phase start). */
export function applyEligibilityEffects(ctx: EngineContext, state: State, tx: Tx): Change[] {
  const w: Work = { m: uamState(state), diffs: [] };
  w.m.active_ability_effects = [];
  w.m.applied_this_phase = {};
  const units = state.units ?? {};
  for (const uid of Object.keys(units)) {
    const unit = units[uid] as Dict;
    if (!hasAliveModels(unit)) continue;
    for (const cidRaw of get<unknown[]>(get(unit, 'attachment_data', {}), 'attached_characters', [])) {
      const cid = gdStr(cidRaw);
      const cu = get<Dict>(units, cid, {});
      if (Object.keys(cu).length === 0 || !hasAliveModels(cu)) continue;
      for (const ab of get<unknown[]>(get(cu, 'meta', {}), 'abilities', [])) {
        const name = abilityName(ab);
        if (name === '') continue;
        const def = abilityDef(ctx, name);
        if (Object.keys(def).length === 0 || !get(def, 'implemented', false)) continue;
        if (get(def, 'condition', '') !== 'while_leading') continue;
        if (get(def, 'once_per_battle', false) && isOncePerBattleUsed(state, uid, name)) continue;
        const el = get<Dict[]>(def, 'effects', []).filter((e) => ELIGIBILITY_TYPES.includes(gdStr(get(e, 'type', ''))));
        if (el.length === 0) continue;
        const diffs = applyEffects(el, uid);
        if (diffs.length === 0) continue;
        applyFlags(tx, w, diffs);
        w.m.active_ability_effects.push({ ability_name: name, source_unit_id: cid, target_unit_id: uid, effects: el, attack_type: 'all', condition: 'while_leading' });
        track(w, uid, name);
      }
    }
    for (const ab of get<unknown[]>(get(unit, 'meta', {}), 'abilities', [])) {
      const name = abilityName(ab);
      if (name === '') continue;
      const def = abilityDef(ctx, name);
      if (Object.keys(def).length === 0 || !get(def, 'implemented', false)) continue;
      if (get(def, 'condition', '') !== 'always') continue;
      const el = get<Dict[]>(def, 'effects', []).filter((e) => ELIGIBILITY_TYPES.includes(gdStr(get(e, 'type', ''))));
      if (el.length === 0) continue;
      const target = combinedUnitFor(state, uid);
      const diffs = applyEffects(el, target);
      if (diffs.length === 0) continue;
      applyFlags(tx, w, diffs);
      w.m.active_ability_effects.push({ ability_name: name, source_unit_id: uid, target_unit_id: target, effects: el, attack_type: 'all', condition: 'always' });
      track(w, target, name);
    }
  }
  const d = writeUam(state, w.m);
  tx.apply('mid_action', d);
  return [...w.diffs, ...d];
}

/** UnitAbilityManager._clear_all_ability_effects: every tracked effect's flags removed, lists emptied. */
export function clearAllAbilityEffects(_ctx: EngineContext, state: State, tx: Tx): Change[] {
  const m = uamState(state);
  const out: Change[] = [];
  const units = state.units ?? {};
  for (const entry of m.active_ability_effects) {
    const tid = gdStr(get(entry, 'target_unit_id', ''));
    const unit = get<Dict>(units, tid, {});
    if (Object.keys(unit).length === 0) continue;
    const flags = get<Dict>(unit, 'flags', {});
    const effects = get<Dict[]>(entry, 'effects', []);
    const keys = clearedFlagKeys(effects, flags);
    const d: Change[] = keys.map((k) => ({ op: 'remove', path: `units.${tid}.flags.${k}` }));
    for (const e of effects) {
      if (get(e, 'type', '') === 'grant_invuln') {
        if (has(flags, 'effect_invuln_source') && !keys.includes('effect_invuln_source')) d.push({ op: 'remove', path: `units.${tid}.flags.effect_invuln_source` });
        break;
      }
    }
    if (d.length > 0) {
      tx.apply('mid_action', d);
      out.push(...d);
    }
  }
  m.active_ability_effects = [];
  m.applied_this_phase = {};
  const w = writeUam(state, m);
  tx.apply('mid_action', w);
  return [...out, ...w];
}

// ── ledgers ────────────────────────────────────────────────────────────

/** UnitAbilityManager.mark_once_per_battle_used. */
export function markOncePerBattleUsed(state: State, tx: Tx, unitId: string, name: string): Change[] {
  const key = `${unitId}:${name}`;
  const m = uamState(state);
  m.once_per_battle_used[key] = true;
  const l = uamLedgers(state);
  l.once_per_battle_order = l.once_per_battle_order.filter((k) => k !== key);
  l.once_per_battle_order.push(key);
  const d = [...writeUam(state, m), ...writeLedgers(state, l)];
  tx.apply('mid_action', d);
  return d;
}

/** UnitAbilityManager.is_once_per_battle_used (incl. the GILDED CHAMPION same-phase block). */
export function isOncePerBattleUsed(state: State, unitId: string, name: string): boolean {
  const key = `${unitId}:${name}`;
  if (get(uamState(state).once_per_battle_used, key, false)) return true;
  const block = get<Dict>(uamLedgers(state).gilded_champion_block, key, {});
  if (Object.keys(block).length > 0
    && Math.trunc(Number(get(block, 'round', -1))) === Math.trunc(Number(get(state.meta ?? {}, 'battle_round', 1)))
    && Math.trunc(Number(get(block, 'phase', -1))) === Math.trunc(Number(state.meta?.phase))
    && Math.trunc(Number(get(block, 'player', -1))) === Math.trunc(Number(state.meta?.active_player))) return true;
  return false;
}

/** UnitAbilityManager.get_used_once_per_battle_abilities(unit_id), oldest first. */
export function getUsedOncePerBattleAbilities(state: State, unitId: string): string[] {
  const prefix = `${unitId}:`;
  const used: string[] = [];
  const m = uamState(state);
  for (const key of uamLedgers(state).once_per_battle_order) if (key.startsWith(prefix) && get(m.once_per_battle_used, key, false)) used.push(key.slice(prefix.length));
  for (const key of Object.keys(m.once_per_battle_used)) {
    if (m.once_per_battle_used[key] && key.startsWith(prefix)) {
      const n = key.slice(prefix.length);
      if (!used.includes(n)) used.push(n);
    }
  }
  return used;
}

/** UnitAbilityManager.restore_once_per_battle_use (GILDED CHAMPION): one more use, not in this phase. */
export function restoreOncePerBattleUse(state: State, tx: Tx, unitId: string, name: string): Change[] {
  const key = `${unitId}:${name}`;
  const m = uamState(state);
  delete m.once_per_battle_used[key];
  const l = uamLedgers(state);
  l.once_per_battle_order = l.once_per_battle_order.filter((k) => k !== key);
  l.gilded_champion_block[key] = { round: Number(get(state.meta ?? {}, 'battle_round', 1)), phase: Math.trunc(Number(state.meta?.phase)), player: Number(state.meta?.active_player) };
  const d = [...writeUam(state, m), ...writeLedgers(state, l)];
  tx.apply('mid_action', d);
  return d;
}

/** UnitAbilityManager.mark_once_per_round_used(player, name). */
export function markOncePerRoundUsed(state: State, tx: Tx, player: number, name: string): Change[] {
  const m = uamState(state);
  m.once_per_round_used[`${player}:${name}`] = Number(get(state.meta ?? {}, 'battle_round', 1));
  const d = writeUam(state, m);
  tx.apply('mid_action', d);
  return d;
}

/** UnitAbilityManager.is_once_per_round_used(player, name). */
export function isOncePerRoundUsed(state: State, player: number, name: string): boolean {
  const last = Number(get(uamState(state).once_per_round_used, `${player}:${name}`, 0));
  return last >= Number(get(state.meta ?? {}, 'battle_round', 1));
}

/** UnitAbilityManager.mark_scatter_used_this_turn / is_ / clear_scatter_turn_tracking. */
export function markScatterUsedThisTurn(state: State, tx: Tx, unitId: string): Change[] {
  const m = uamState(state);
  m.scatter_used_this_turn[unitId] = true;
  const d = writeUam(state, m);
  tx.apply('mid_action', d);
  return d;
}
export function isScatterUsedThisTurn(state: State, unitId: string): boolean {
  return !!get(uamState(state).scatter_used_this_turn, unitId, false);
}
export function clearScatterTurnTracking(state: State, tx: Tx): Change[] {
  const m = uamState(state);
  if (Object.keys(m.scatter_used_this_turn).length === 0) return [];
  m.scatter_used_this_turn = {};
  const d = writeUam(state, m);
  tx.apply('mid_action', d);
  return d;
}

// ── queries ────────────────────────────────────────────────────────────

/** UnitAbilityManager.get_active_ability_effects_for_unit. */
export function getActiveAbilityEffectsForUnit(state: State, unitId: string): Dict[] {
  return uamState(state).active_ability_effects.filter((e) => get(e, 'target_unit_id', '') === unitId);
}

/** UnitAbilityManager.unit_has_active_ability. */
export function unitHasActiveAbility(state: State, unitId: string, name: string): boolean {
  return uamState(state).active_ability_effects.some((e) => get(e, 'target_unit_id', '') === unitId && get(e, 'ability_name', '') === name);
}

/** UnitAbilityManager.get_aura_abilities_on_unit. */
export function getAuraAbilitiesOnUnit(state: State, unitId: string): Dict[] {
  return uamState(state).active_ability_effects
    .filter((e) => get(e, 'target_unit_id', '') === unitId && get(e, 'condition', '') === 'aura')
    .map((e) => ({ ability_name: get(e, 'ability_name', ''), source_unit_id: get(e, 'source_unit_id', '') }));
}

/** UnitAbilityManager.is_unit_in_aura. */
export function isUnitInAura(state: State, unitId: string, name: string): boolean {
  return has(uamState(state).active_aura_effects, `${unitId}:${name}`);
}

function unitsWithinAura(state: State, sourceUnitId: string, range: number, friendly: boolean): string[] {
  const units = state.units ?? {};
  const src = get<Dict>(units, sourceUnitId, {});
  if (Object.keys(src).length === 0) return [];
  const owner = get(src, 'owner', 0);
  const out: string[] = [];
  for (const oid of Object.keys(units)) {
    if (oid === sourceUnitId) continue;
    const other = get<Dict>(units, oid, {});
    if (!hasAliveModels(other)) continue;
    if (friendly ? get(other, 'owner', 0) != owner : get(other, 'owner', 0) == owner) continue;
    if (embarked(other)) continue;
    if (closestModelDistance(src, other) <= range) out.push(oid);
  }
  return out;
}

/** UnitAbilityManager.find_friendly_units_within_aura / find_enemy_units_within_aura. */
export const findFriendlyUnitsWithinAura = (state: State, sourceUnitId: string, range: number): string[] => unitsWithinAura(state, sourceUnitId, range, true);
export const findEnemyUnitsWithinAura = (state: State, sourceUnitId: string, range: number): string[] => unitsWithinAura(state, sourceUnitId, range, false);

/** UnitAbilityManager.get_battle_shock_bonus (always 0). */
export function getBattleShockBonus(_unitId: string): number {
  return 0;
}

function hasNamedAbility(state: State, unitId: string, test: (n: string) => boolean): boolean {
  const unit = get<Dict>(state.units ?? {}, unitId, {});
  if (Object.keys(unit).length === 0) return false;
  return get<unknown[]>(get(unit, 'meta', {}), 'abilities', []).some((a) => test(abilityName(a)));
}

/** UnitAbilityManager.has_deadly_demise (FLYIN' HEADBUTT's ork11e_no_deadly_demise flag removes it). */
export function hasDeadlyDemise(state: State, unitId: string): boolean {
  const unit = get<Dict>(state.units ?? {}, unitId, {});
  if (Object.keys(unit).length === 0) return false;
  if (get(get(unit, 'flags', {}), 'ork11e_no_deadly_demise', false)) return false;
  return hasNamedAbility(state, unitId, (n) => n.startsWith('Deadly Demise'));
}

/** UnitAbilityManager.get_deadly_demise_value: "D6" / "D3" / "1" …, "D3" when unspecified, "" when none. */
export function getDeadlyDemiseValue(state: State, unitId: string): string {
  const unit = get<Dict>(state.units ?? {}, unitId, {});
  if (Object.keys(unit).length === 0) return '';
  for (const a of get<unknown[]>(get(unit, 'meta', {}), 'abilities', [])) {
    const n = abilityName(a);
    if (n.startsWith('Deadly Demise')) {
      const parts = n.split(' ');
      return parts.length >= 3 ? parts[2] : 'D3';
    }
  }
  return '';
}

/** UnitAbilityManager.has_outflank / has_scatter: by ability name. */
export const hasOutflank = (state: State, unitId: string): boolean => hasNamedAbility(state, unitId, (n) => n === 'Outflank');
export const hasScatter = (state: State, unitId: string): boolean => hasNamedAbility(state, unitId, (n) => n === 'Scatter!');

/** UnitAbilityManager.get_ability_attack_type (static). */
export function getAbilityAttackType(ctx: EngineContext, name: string): string {
  return gdStr(get(abilityDef(ctx, name), 'attack_type', 'all'));
}

/** UnitAbilityManager.unit_has_leader_ability (static): an attached, alive character with that ability name. */
export function unitHasLeaderAbility(bodyguard: Dict, name: string, allUnits: Dict): boolean {
  for (const cidRaw of get<unknown[]>(get(bodyguard, 'attachment_data', {}), 'attached_characters', [])) {
    const cu = get<Dict>(allUnits, gdStr(cidRaw), {});
    if (Object.keys(cu).length === 0) continue;
    if (!hasAliveModels(cu)) continue;
    for (const a of get<unknown[]>(get(cu, 'meta', {}), 'abilities', [])) if (abilityName(a) === name) return true;
  }
  return false;
}

/** UnitAbilityManager.get_unit_ability_summary: {name, type, implemented, active, has_definition} per ability (Core skipped). */
export function getUnitAbilitySummary(ctx: EngineContext, state: State, unitId: string): Dict[] {
  const unit = get<Dict>(state.units ?? {}, unitId, {});
  if (Object.keys(unit).length === 0) return [];
  const out: Dict[] = [];
  for (const ab of get<unknown[]>(get(unit, 'meta', {}), 'abilities', [])) {
    const name = abilityName(ab);
    if (name === '' || name === 'Core') continue;
    const def = abilityDef(ctx, name);
    out.push({
      name,
      type: isDict(ab) ? get(ab, 'type', '') : '',
      implemented: get(def, 'implemented', false),
      active: unitHasActiveAbility(state, unitId, name),
      has_definition: Object.keys(def).length > 0,
    });
  }
  return out;
}

/** UnitAbilityManager.get_leader_abilities_for_unit. */
export function getLeaderAbilitiesForUnit(state: State, unitId: string): Dict[] {
  return uamState(state).active_ability_effects
    .filter((e) => get(e, 'target_unit_id', '') === unitId && get(e, 'condition', '') === 'while_leading')
    .map((e) => ({ ability_name: get(e, 'ability_name', ''), source_character_id: get(e, 'source_unit_id', ''), attack_type: get(e, 'attack_type', 'all'), effects: get(e, 'effects', []) }));
}

/** UnitAbilityManager.reset_for_new_game as diffs (the save dump emptied; the unsaved ledgers too). */
export function resetUnitAbilitiesDiffs(): Change[] {
  return [
    { op: 'set', path: UAM, value: { active_ability_effects: [], applied_this_phase: {}, once_per_battle_used: {}, once_per_round_used: {}, active_aura_effects: {}, scatter_used_this_turn: {} } },
    { op: 'set', path: LEDGERS, value: { once_per_battle_order: [], gilded_champion_block: {} } },
  ];
}
