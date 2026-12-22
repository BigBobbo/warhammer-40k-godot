// Narrow ports to Godot managers the setup phases call but that belong to
// other checklist items (port-inventory §4: 2.5 attachments/transports, 2.8
// stratagem/ability framework). Method names and argument order follow the
// Godot functions, so the real TS modules (session L: src/rules/attachments.ts,
// src/rules/transports.ts) can be plugged in through ctx.services unchanged;
// every method takes the live `state` first (Godot read GameState globally).
//
// The defaults below delegate to the ported modules (CharacterAttachmentManager
// and TransportManager: src/rules/attachments.ts, src/rules/transports.ts,
// checked against Godot by test/transports-attachments.test.ts), or throw
// FactionAbilityManager redeploy slice: the codex hooks + Godot's table (3.2, session Z1); a game that actually needs
// the rule stops with a clear reason instead of a guess.

import type { Dict } from './state-types.ts';
import type { EngineContext } from '../engine/context.ts';
import type { Change } from '../core/diff.ts';
import { attachmentRole, canAttach, enhancementCanLeadExtras } from '../rules/attachments.ts';
import { getAttachedUnitGroup, hasRequiredKeywords, unitCapacityCost } from '../rules/transports.ts';
import type { CommandMissionsPort, SecondaryInteractionResponder } from './command/missions-port.ts';
import type { CommandPhaseService } from './command/services.ts';

type State = { [key: string]: any };

/** CharacterAttachmentManager.gd (checklist 2.5). */
export interface CharacterAttachmentManagerPort {
  /** CharacterAttachmentManager.get_enhancement_can_lead_extras(character) (static). */
  get_enhancement_can_lead_extras(ctx: EngineContext, state: State, character: Dict): string[];
  /** CharacterAttachmentManager.can_attach(character_id, bodyguard_id) -> {valid, reason?}. */
  can_attach(ctx: EngineContext, state: State, character_id: string, bodyguard_id: string): { valid: boolean; reason?: string };
  /** CharacterAttachmentManager.attachment_role(character) -> "leader" | "support". */
  attachment_role(ctx: EngineContext, state: State, character: Dict): string;
}

/** TransportManager.gd (checklist 2.5). */
export interface TransportManagerPort {
  /** TransportManager.get_attached_unit_group(unit_id, state): bodyguard first, then its attached characters. */
  get_attached_unit_group(ctx: EngineContext, state: State, unit_id: string): string[];
  /** TransportManager._get_unit_capacity_cost(unit, transport). */
  _get_unit_capacity_cost(ctx: EngineContext, state: State, unit: Dict, transport: Dict): number;
  /** TransportManager._has_required_keywords(unit, required_keywords). */
  _has_required_keywords(ctx: EngineContext, state: State, unit: Dict, required_keywords: unknown[]): boolean;
}

/** FactionAbilityManager.gd redeploy-enhancement slice (checklist 2.8; its state is not in GameState yet). */
export interface FactionAbilityManagerPort {
  has_razgit_magik_map(ctx: EngineContext, state: State, player: number): boolean;
  get_razgit_eligible_units(ctx: EngineContext, state: State, player: number): Array<{ unit_id: string; unit_name: string }>;
  get_redeploy_enhancement_name(ctx: EngineContext, state: State, player: number): string;
  get_razgit_redeploys_remaining(ctx: EngineContext, state: State, player: number): number;
  is_razgit_redeploy_available(ctx: EngineContext, state: State, player: number): boolean;
  /** Godot mutates the manager in place; the port returns that write (faction_ability_manager.razgit_redeploys_used) for the caller to apply. */
  mark_razgit_redeploy_used(ctx: EngineContext, state: State, player: number): Change[];
}

export interface RulesServices {
  CharacterAttachmentManager: CharacterAttachmentManagerPort;
  TransportManager: TransportManagerPort;
  FactionAbilityManager: FactionAbilityManagerPort;
  /** Secondary / primary mission calls of the Command phase (item 2.10, src/phases/command/missions-port.ts); default: unported. */
  CommandMissions?: Partial<CommandMissionsPort>;
  /** AIPlayer's synchronous answer to a when-drawn secondary interaction (src/phases/command/missions-port.ts); default: unported for AI seats. */
  SecondaryInteractionResponder?: SecondaryInteractionResponder;
  /** CommandPhase._get_effective_leadership / _has_battle_shock_immunity for other modules (src/phases/command/services.ts). */
  CommandPhase?: CommandPhaseService;
}


/** FactionAbilityManager.REDEPLOY_ENHANCEMENTS (FactionAbilityManager.gd:2004-2007). */
const REDEPLOY_ENHANCEMENTS: ReadonlyArray<Dict> = [
  { name: "Razgit's Magik Map", keywords: ['ORKS', 'INFANTRY'], exclude_bearer: true },
  { name: "Castellan's Mark", keywords: ['ADEPTUS CUSTODES'] },
];

const isObj = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * FactionAbilityManager._find_enhancement_bearer(player, name): the first
 * unit (insertion order) of `player` carrying the enhancement (apostrophes
 * folded, String or {name}) with an alive model; {} when none.
 */
function findEnhancementBearer(state: State, player: number, name: string): Dict {
  const target = name.replaceAll('\u2019', "'");
  const units = state.units ?? {};
  for (const id of Object.keys(units)) {
    const u = units[id];
    if (u?.owner != player) continue;
    let hasIt = false;
    for (const enh of u?.meta?.enhancements ?? []) {
      const n = typeof enh === 'string' ? enh : isObj(enh) ? String(enh.name ?? '') : '';
      if (n.replaceAll('\u2019', "'") === target) {
        hasIt = true;
        break;
      }
    }
    if (!hasIt) continue;
    if (!(u.models ?? []).some((m: Dict) => (m?.alive ?? true) !== false)) continue;
    return { bearer_id: id, bearer_name: String(u?.meta?.name ?? id) };
  }
  return {};
}

/**
 * FactionAbilityManager.get_redeploy_enhancement(player) (:2009-2031): the
 * codex hooks in Godot's order (OrkEnhancements11e Kaptin's Hat, then
 * SWEnhancements11e, SMDetachmentsB — one `first` hook in that order — then
 * SMAbilitiesC.redeploy_entry), then the REDEPLOY_ENHANCEMENTS table.
 */
export function getRedeployEnhancement(ctx: EngineContext, state: State, player: number): Dict {
  const env = { ctx, state };
  const codexEntry = ctx.codex.first('redeploy_enhancement', env, player) as Dict | undefined;
  if (isObj(codexEntry) && Object.keys(codexEntry).length > 0) return codexEntry;
  const smc = ctx.codex.first('redeploy_entry', env, player) as Dict | undefined;
  if (isObj(smc) && Object.keys(smc).length > 0) return smc;
  for (const entry of REDEPLOY_ENHANCEMENTS) if (Object.keys(findEnhancementBearer(state, player, String(entry.name))).length > 0) return entry;
  return {};
}

/** FactionAbilityManager._status_is_deployed: "DEPLOYED" or the int enum (2). */
function statusIsDeployed(status: unknown): boolean {
  if (typeof status === 'string') return status === 'DEPLOYED';
  return Math.trunc(Number(status ?? 0)) === 2;
}

function unitHasKeywordUpper(u: Dict, kw: string): boolean {
  const want = kw.toUpperCase();
  return (u?.meta?.keywords ?? []).some((k: unknown) => String(k).toUpperCase() === want);
}

/** FactionAbilityManager.get_razgit_eligible_units(player) (:2042-2104). */
export function getRazgitEligibleUnits(ctx: EngineContext, state: State, player: number): Array<{ unit_id: string; unit_name: string }> {
  const entry = getRedeployEnhancement(ctx, state, player);
  if (Object.keys(entry).length === 0) return [];
  let bearer = findEnhancementBearer(state, player, String(entry.name ?? ''));
  if (Object.keys(bearer).length === 0 && Object.prototype.hasOwnProperty.call(entry, 'bearer_id')) bearer = { bearer_id: String(entry.bearer_id) };
  if (Object.keys(bearer).length === 0) return [];
  const out: Array<{ unit_id: string; unit_name: string }> = [];
  const units = state.units ?? {};
  for (const id of Object.keys(units)) {
    const u = units[id];
    if (u?.owner != player) continue;
    if (id === bearer.bearer_id && entry.exclude_bearer) continue;
    if (!statusIsDeployed(u.status ?? 0)) continue;
    if (!((entry.keywords ?? []) as unknown[]).every((kw) => unitHasKeywordUpper(u, String(kw)))) continue;
    if (Object.prototype.hasOwnProperty.call(entry, 'any_keywords') && !((entry.any_keywords ?? []) as unknown[]).some((kw) => unitHasKeywordUpper(u, String(kw)))) continue;
    if (!(u.models ?? []).some((m: Dict) => (m?.alive ?? true) !== false)) continue;
    out.push({ unit_id: id, unit_name: String(u?.meta?.name ?? id) });
  }
  return out;
}

function razgitUsed(state: State, player: number): number {
  return Math.trunc(Number(state.faction_ability_manager?.razgit_redeploys_used?.[String(player)] ?? 0));
}

export const DEFAULT_SERVICES: RulesServices = Object.freeze({
  CharacterAttachmentManager: Object.freeze({
    get_enhancement_can_lead_extras(ctx: EngineContext, state: State, character: Dict): string[] {
      // OrkEnhancements11e.leader_extras + SWEnhancements11e.leader_extras (codex hooks; [] when none registered).
      return enhancementCanLeadExtras({ ctx, state }, character).map(String);
    },
    can_attach(ctx: EngineContext, state: State, character_id: string, bodyguard_id: string): { valid: boolean; reason?: string } {
      return canAttach({ ctx, state }, character_id, bodyguard_id);
    },
    attachment_role(ctx: EngineContext, state: State, character: Dict): string {
      return attachmentRole({ ctx, state }, character);
    },
  }),
  TransportManager: Object.freeze({
    get_attached_unit_group(ctx: EngineContext, state: State, unit_id: string): string[] {
      return getAttachedUnitGroup({ ctx, state }, unit_id);
    },
    _get_unit_capacity_cost(ctx: EngineContext, state: State, unit: Dict, transport: Dict): number {
      return unitCapacityCost({ ctx, state }, unit, transport);
    },
    _has_required_keywords(_ctx: EngineContext, _state: State, unit: Dict, required_keywords: unknown[]): boolean {
      return hasRequiredKeywords(unit, required_keywords);
    },
  }),
  FactionAbilityManager: Object.freeze({
    has_razgit_magik_map(ctx: EngineContext, state: State, player: number): boolean {
      return Object.keys(getRedeployEnhancement(ctx, state, player)).length > 0;
    },
    get_razgit_eligible_units(ctx: EngineContext, state: State, player: number): Array<{ unit_id: string; unit_name: string }> {
      return getRazgitEligibleUnits(ctx, state, player);
    },
    get_redeploy_enhancement_name(ctx: EngineContext, state: State, player: number): string {
      return String(getRedeployEnhancement(ctx, state, player).name ?? '');
    },
    get_razgit_redeploys_remaining(_ctx: EngineContext, state: State, player: number): number {
      return 3 - razgitUsed(state, player);
    },
    is_razgit_redeploy_available(ctx: EngineContext, state: State, player: number): boolean {
      return Object.keys(getRedeployEnhancement(ctx, state, player)).length > 0 && 3 - razgitUsed(state, player) > 0;
    },
    mark_razgit_redeploy_used(ctx: EngineContext, state: State, player: number): Change[] {
      const used = razgitUsed(state, player) + 1;
      ctx.logger.info(`FactionAbilityManager: ${String(getRedeployEnhancement(ctx, state, player).name ?? '')} — player ${player} used redeploy ${used}/3`);
      return [{ op: 'set', path: `faction_ability_manager.razgit_redeploys_used.${player}`, value: used }];
    },
  }),
});

/** ctx.services merged over the defaults. */
export function servicesOf(ctx: EngineContext): RulesServices {
  const s = ctx.services ?? {};
  return {
    CharacterAttachmentManager: s.CharacterAttachmentManager ?? DEFAULT_SERVICES.CharacterAttachmentManager,
    TransportManager: s.TransportManager ?? DEFAULT_SERVICES.TransportManager,
    FactionAbilityManager: s.FactionAbilityManager ?? DEFAULT_SERVICES.FactionAbilityManager,
  };
}
