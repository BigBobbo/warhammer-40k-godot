// GameState.gd setup queries (lines 389-1065, non-codex), as pure functions
// over state. Codex call sites go through ctx.codex (hook names from
// src/codex/hook-sites.generated.ts); with nothing registered each returns the
// codex-free answer.
//
// Hook-neutral corrections (the generated neutral is not the codex-free value):
//   * reserves_points_value (OrkDetachments11e.gd:661) returns the unit's
//     points unless Skyborne Loons applies; its generated neutral is 0. With
//     no implementation registered the call sites use int(meta.points).
//   * scouts_distance is four separate codex functions in Godot (Ork, SM A,
//     SM B, SM C), combined as `sum` here; a codex-free army gets 0 from
//     each, which is exact. Phase 3 must keep their order (GameState.gd:804-830).

import type { EngineContext, State } from '../../core/registry.ts';
import { UnitStatus } from '../../state/schema.ts';
import { deploymentZoneForPlayer, getUnit, isEmpty, notNull } from '../base.ts';
import type { Dict } from '../base.ts';
import { servicesOf } from '../services.ts';
import { cannotBeMoved } from '../../rules/immobile.ts';

const env = (ctx: EngineContext, state: State) => ({ ctx, state });
const keywordsOf = (u: Dict): unknown[] => (Array.isArray(u?.meta?.keywords) ? u.meta.keywords : []);
const abilitiesOf = (u: Dict): unknown[] => (Array.isArray(u?.meta?.abilities) ? u.meta.abilities : []);
const abilityName = (a: unknown): string => (typeof a === 'string' ? a : a !== null && typeof a === 'object' ? String((a as Dict).name ?? '') : '');

/** int(x) for JSON numbers (GDScript int() truncates). */
export const gdInt = (v: unknown): number => Math.trunc(Number(v ?? 0)) || 0;

// ── formations (GameState.gd:399-501) ───────────────────────────────────

/** GameState.get_characters_for_player: CHARACTERs that can lead (Leader data or enhancement extras). */
export function charactersForPlayer(ctx: EngineContext, state: State, player: number): string[] {
  const out: string[] = [];
  const cam = servicesOf(ctx).CharacterAttachmentManager;
  for (const id of Object.keys(state.units ?? {})) {
    const u = state.units[id];
    if (u.owner != player) continue;
    if (!keywordsOf(u).includes('CHARACTER')) continue;
    const canLead = (u.meta?.leader_data?.can_lead ?? []) as unknown[];
    if (canLead.length === 0 && cam.get_enhancement_can_lead_extras(ctx, state, u).length === 0) continue;
    out.push(id);
  }
  return out;
}

/** GameState.get_transports_for_player. */
export function transportsForPlayer(state: State, player: number): string[] {
  return Object.keys(state.units ?? {}).filter((id) => state.units[id].owner == player && Object.prototype.hasOwnProperty.call(state.units[id], 'transport_data'));
}

/** GameState.get_eligible_bodyguards_for_character. */
export function eligibleBodyguardsForCharacter(ctx: EngineContext, state: State, characterId: string): string[] {
  const character = getUnit(state, characterId);
  if (isEmpty(character)) return [];
  const canLead = [...((character.meta?.leader_data?.can_lead ?? []) as unknown[])];
  for (const extra of servicesOf(ctx).CharacterAttachmentManager.get_enhancement_can_lead_extras(ctx, state, character)) {
    if (!canLead.includes(extra)) canLead.push(extra);
  }
  if (canLead.length === 0) return [];
  const owner = character.owner ?? 0;
  const out: string[] = [];
  for (const id of Object.keys(state.units ?? {})) {
    if (id === characterId) continue;
    const u = state.units[id];
    if ((u.owner ?? 0) != owner) continue;
    const kws = keywordsOf(u);
    if (kws.includes('CHARACTER')) continue;
    const upper = kws.map((k) => String(k).toUpperCase());
    if (canLead.some((k) => upper.includes(String(k).toUpperCase()))) out.push(id);
  }
  return out;
}

/** GameState.formations_declared. */
export function formationsDeclared(state: State): boolean {
  return Boolean(state.meta?.formations_declared ?? false);
}

/** GameState.get_leader_attachments_for_player. */
export function leaderAttachmentsForPlayer(state: State, player: number): Dict {
  return (state.meta?.formations?.[String(player)]?.leader_attachments ?? {}) as Dict;
}

/** GameState.get_reserves_declarations_for_player. */
export function reservesDeclarationsForPlayer(state: State, player: number): Dict[] {
  return (state.meta?.formations?.[String(player)]?.reserves ?? []) as Dict[];
}

// ── abilities / keywords (GameState.gd:534-612) ─────────────────────────

/** GameState.unit_has_ability(unit_id, name): exact match on ability.name. */
export function unitHasAbility(state: State, unitId: string, name: string): boolean {
  const u = getUnit(state, unitId);
  if (isEmpty(u)) return false;
  return abilitiesOf(u).some((a) => a !== null && typeof a === 'object' && String((a as Dict).name ?? '') === name);
}

/** GameState.unit_has_deep_strike. */
export function unitHasDeepStrike(ctx: EngineContext, state: State, unitId: string): boolean {
  if (unitHasAbility(state, unitId, 'Deep Strike')) return true;
  const u = getUnit(state, unitId);
  if (isEmpty(u)) return false;
  if (u.flags?.ork11e_ab_da_jump_ds) return true;
  // OrkEnhancements11e.grants_deep_strike, then SMAbilitiesC.grants_deep_strike (hook `any`).
  return ctx.codex.any('grants_deep_strike', env(ctx, state), u);
}

/** GameState.unit_has_infiltrators. */
export function unitHasInfiltrators(ctx: EngineContext, state: State, unitId: string): boolean {
  if (unitHasAbility(state, unitId, 'Infiltrators')) return true;
  return ctx.codex.any('grants_infiltrators', env(ctx, state), getUnit(state, unitId));
}

/** GameState.unit_is_fortification. */
export function unitIsFortification(state: State, unitId: string): boolean {
  const u = getUnit(state, unitId);
  if (isEmpty(u)) return false;
  return keywordsOf(u).some((k) => String(k).toUpperCase() === 'FORTIFICATION');
}

/** GameState.unit_is_aircraft. */
export function unitIsAircraft(state: State, unitId: string): boolean {
  const u = getUnit(state, unitId);
  if (isEmpty(u)) return false;
  return keywordsOf(u).some((k) => String(k).toUpperCase() === 'AIRCRAFT');
}

/** GameState.unit_must_start_in_reserves (11e 23.01: AIRCRAFT). */
export function unitMustStartInReserves(state: State, unitId: string): boolean {
  return unitIsAircraft(state, unitId);
}

// ── points and counts (GameState.gd:1013-1063) ──────────────────────────

/** GameState.is_placeholder_unit: a stale army-header row ("UNKNOWN" keyword). */
export function isPlaceholderUnit(unit: Dict): boolean {
  return keywordsOf(unit).includes('UNKNOWN');
}

/** OrkDetachments11e.reserves_points_value(u) via the codex hook; int(meta.points) when none is registered. */
export function reservesPointsValue(ctx: EngineContext, state: State, unit: Dict): number {
  if (ctx.codex.has('reserves_points_value')) return gdInt(ctx.codex.sum('reserves_points_value', env(ctx, state), unit));
  return gdInt(unit?.meta?.points ?? 0);
}

/** GameState.get_total_army_points (sums meta.points as Godot does: float points stay float). */
export function totalArmyPoints(state: State, player: number): number {
  let total = 0;
  for (const id of Object.keys(state.units ?? {})) {
    const u = state.units[id];
    if (u.owner == player && !isPlaceholderUnit(u)) total += Number(u.meta?.points ?? 0);
  }
  return gdInt(total);
}

/** GameState.get_reserves_points. */
export function reservesPoints(ctx: EngineContext, state: State, player: number): number {
  let total = 0;
  for (const id of Object.keys(state.units ?? {})) {
    const u = state.units[id];
    if (u.owner == player && u.status == UnitStatus.IN_RESERVES && !isPlaceholderUnit(u)) total += reservesPointsValue(ctx, state, u);
  }
  return total;
}

/** GameState.get_total_unit_count. */
export function totalUnitCount(state: State, player: number): number {
  return Object.keys(state.units ?? {}).filter((id) => state.units[id].owner == player && !isPlaceholderUnit(state.units[id])).length;
}

/** GameState.get_reserves_unit_count. */
export function reservesUnitCount(state: State, player: number): number {
  return Object.keys(state.units ?? {}).filter((id) => {
    const u = state.units[id];
    return u.owner == player && u.status == UnitStatus.IN_RESERVES && !isPlaceholderUnit(u);
  }).length;
}

export interface EnemyModelPos {
  x: number;
  y: number;
  base_mm: number;
}

/** GameState.get_enemy_model_positions(player): alive models of DEPLOYED/MOVED enemy units (px). */
export function enemyModelPositions(state: State, player: number): EnemyModelPos[] {
  const out: EnemyModelPos[] = [];
  for (const id of Object.keys(state.units ?? {})) {
    const u = state.units[id];
    if (u.owner == player) continue;
    if (u.status != UnitStatus.DEPLOYED && u.status != UnitStatus.MOVED) continue;
    for (const m of (u.models ?? []) as Dict[]) {
      const p = m.position;
      if (notNull(p) && (m.alive ?? true) !== false) out.push({ x: Number(p.x ?? 0), y: Number(p.y ?? 0), base_mm: Number(m.base_mm ?? 32) });
    }
  }
  return out;
}

/** GameState.get_enemy_deployment_zone. */
export function enemyDeploymentZone(state: State, player: number): Dict {
  return deploymentZoneForPlayer(state, 3 - player);
}

// ── Scouts (GameState.gd:678-934) ────────────────────────────────────────

const SCOUT_DISTANCE = /\bscouts?\s*(\d+)/i;
const SCOUT_DESCRIPTION = /\bscouts?\s+(\d+)\s*"/i;

/** GameState._unit_has_scout_own. */
export function unitHasScoutOwn(ctx: EngineContext, state: State, unitId: string): boolean {
  const u = getUnit(state, unitId);
  if (isEmpty(u)) return false;
  for (const a of abilitiesOf(u)) {
    const name = abilityName(a);
    const description = a !== null && typeof a === 'object' ? String((a as Dict).description ?? '') : '';
    if (name.toLowerCase().startsWith('scout')) return true;
    if (description !== '' && SCOUT_DESCRIPTION.test(description)) return true;
  }
  return ctx.codex.sum('scouts_distance', env(ctx, state), u) > 0;
}

/** GameState._get_scout_distance_from_abilities. */
export function scoutDistanceFromAbilities(abilities: unknown[]): number {
  for (const a of abilities) {
    let name = '';
    let description = '';
    let value = 0;
    let parameter = '';
    if (typeof a === 'string') name = a;
    else if (a !== null && typeof a === 'object') {
      const d = a as Dict;
      name = String(d.name ?? '');
      description = String(d.description ?? '');
      value = Number(d.value ?? 0);
      parameter = String(d.parameter ?? '');
    }
    const nameIsScout = name.toLowerCase().startsWith('scout');
    const descMatch = !nameIsScout && description !== '' ? SCOUT_DESCRIPTION.exec(description) : null;
    if (!nameIsScout && descMatch === null) continue;
    if (value > 0) return value;
    const r = SCOUT_DISTANCE.exec(name);
    if (r) return Number(r[1]);
    if (parameter !== '') {
      const pm = SCOUT_DISTANCE.exec('scout ' + parameter);
      if (pm) return Number(pm[1]);
    }
    if (descMatch) return Number(descMatch[1]);
    return 6.0;
  }
  return 0.0;
}

/** GameState._transport_inherits_scout. */
function transportInheritsScout(ctx: EngineContext, state: State, unitId: string): boolean {
  const u = getUnit(state, unitId);
  if (isEmpty(u) || !Object.prototype.hasOwnProperty.call(u, 'transport_data')) return false;
  const embarked = (u.transport_data?.embarked_units ?? []) as string[];
  if (embarked.length === 0) return false;
  return embarked.every((e) => unitHasScoutOwn(ctx, state, e));
}

/** GameState.unit_has_scout. */
export function unitHasScout(ctx: EngineContext, state: State, unitId: string): boolean {
  if (cannotBeMoved(ctx, getUnit(state, unitId))) return false; // 02.02: not even with Scouts on board
  return unitHasScoutOwn(ctx, state, unitId) || transportInheritsScout(ctx, state, unitId);
}

/** GameState.get_scout_distance (codex grants first; see the header note on scouts_distance). */
export function scoutDistance(ctx: EngineContext, state: State, unitId: string): number {
  const u = getUnit(state, unitId);
  if (isEmpty(u)) return 0.0;
  const codexScouts = ctx.codex.sum('scouts_distance', env(ctx, state), u);
  const own = scoutDistanceFromAbilities(abilitiesOf(u));
  if (codexScouts > 0) return Math.max(codexScouts, own);
  if (own > 0) return own;
  if (Object.prototype.hasOwnProperty.call(u, 'transport_data')) {
    const embarked = (u.transport_data?.embarked_units ?? []) as string[];
    if (embarked.length > 0) {
      let min = Infinity;
      for (const e of embarked) {
        const eu = getUnit(state, e);
        if (isEmpty(eu)) return 0.0;
        const d = scoutDistanceFromAbilities(abilitiesOf(eu));
        if (d <= 0) return 0.0;
        min = Math.min(min, d);
      }
      if (min < Infinity) return min;
    }
  }
  return 0.0;
}

/** GameState.get_scout_reserve_units_for_player (11e 24.31). */
export function scoutReserveUnitsForPlayer(ctx: EngineContext, state: State, player: number): string[] {
  const out: string[] = [];
  for (const id of Object.keys(state.units ?? {})) {
    const u = state.units[id];
    if (gdInt(u.owner) !== player) continue;
    if (u.status != UnitStatus.IN_RESERVES) continue;
    if (String(u.reserve_type ?? 'strategic_reserves') !== 'strategic_reserves') continue;
    if (notNull(u.attached_to)) continue;
    if (unitHasScout(ctx, state, id)) out.push(id);
  }
  return out;
}

/** GameState.get_scout_units_for_player: deployed, not embarked, not attached. */
export function scoutUnitsForPlayer(ctx: EngineContext, state: State, player: number): string[] {
  const out: string[] = [];
  for (const id of Object.keys(state.units ?? {})) {
    const u = state.units[id];
    if (u.owner != player) continue;
    if ((u.status ?? 0) != UnitStatus.DEPLOYED) continue;
    if (notNull(u.embarked_in) || notNull(u.attached_to)) continue;
    if (unitHasScout(ctx, state, id)) out.push(id);
  }
  return out;
}

// ── redeployment (GameState.gd:941-993) ─────────────────────────────────

/** GameState.unit_has_redeploy. */
export function unitHasRedeploy(state: State, unitId: string): boolean {
  const u = getUnit(state, unitId);
  if (isEmpty(u)) return false;
  return abilitiesOf(u).some((a) => {
    const n = abilityName(a);
    return n.toLowerCase().includes('redeploy') || n === 'Phantasm' || n === 'Red Corsairs';
  });
}

/** GameState.get_redeploy_units_for_player (incl. the redeploy-enhancement units, OA-2). */
export function redeployUnitsForPlayer(ctx: EngineContext, state: State, player: number): string[] {
  const out: string[] = [];
  for (const id of Object.keys(state.units ?? {})) {
    const u = state.units[id];
    if (u.owner != player) continue;
    if ((u.status ?? 0) != UnitStatus.DEPLOYED) continue;
    if (notNull(u.embarked_in)) continue;
    if (unitHasRedeploy(state, id)) out.push(id);
  }
  const fam = servicesOf(ctx).FactionAbilityManager;
  if (fam.has_razgit_magik_map(ctx, state, player)) {
    for (const ru of fam.get_razgit_eligible_units(ctx, state, player)) {
      const uid = ru.unit_id ?? '';
      if (uid !== '' && !out.includes(uid)) out.push(uid);
    }
  }
  return out;
}

/** SettingsService.unit_skips_collision(unit_id): VEHICLE units when the override is on. */
export function unitSkipsCollision(ctx: EngineContext, state: State, unitId: string): boolean {
  if (!ctx.settings.disableVehicleCollision) return false;
  if (unitId === '') return false;
  const u = getUnit(state, unitId);
  if (isEmpty(u)) return false;
  return keywordsOf(u).includes('VEHICLE');
}

/** SettingsService.keywords_skip_collision(keywords). */
export function keywordsSkipCollision(ctx: EngineContext, keywords: readonly unknown[]): boolean {
  return ctx.settings.disableVehicleCollision && keywords.includes('VEHICLE');
}
