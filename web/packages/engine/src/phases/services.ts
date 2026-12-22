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
// UnportedRuleError (FactionAbilityManager, 2.8): a game that actually needs
// the rule stops with a clear reason instead of a guess.

import type { Dict } from './state-types.ts';
import type { EngineContext } from '../engine/context.ts';
import { unported } from './unported.ts';
import { attachmentRole, canAttach, enhancementCanLeadExtras } from '../rules/attachments.ts';
import { getAttachedUnitGroup, hasRequiredKeywords, unitCapacityCost } from '../rules/transports.ts';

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
  /** Godot mutates the manager in place; a port returns the diffs to apply (none today). */
  mark_razgit_redeploy_used(ctx: EngineContext, state: State, player: number): void;
}

export interface RulesServices {
  CharacterAttachmentManager: CharacterAttachmentManagerPort;
  TransportManager: TransportManagerPort;
  FactionAbilityManager: FactionAbilityManagerPort;
}

const FAM = '2.8 FactionAbilityManager';

/** FactionAbilityManager.REDEPLOY_ENHANCEMENTS names (FactionAbilityManager.gd:2004). */
const REDEPLOY_ENHANCEMENT_NAMES = ["Razgit's Magik Map", "Castellan's Mark"];

function hasEnhancementNamed(state: State, player: number, name: string): boolean {
  const target = name.replaceAll('\u2019', "'");
  const units = state.units ?? {};
  for (const id of Object.keys(units)) {
    const u = units[id];
    if (u?.owner != player) continue;
    for (const enh of u?.meta?.enhancements ?? []) {
      const n = typeof enh === 'string' ? enh : typeof enh === 'object' && enh !== null ? String(enh.name ?? '') : '';
      if (n.replaceAll('\u2019', "'") === target) return true;
    }
  }
  return false;
}

/**
 * FactionAbilityManager.get_redeploy_enhancement(player) as far as it can be
 * decided without the manager: no codex redeploy entry for the player and no
 * REDEPLOY_ENHANCEMENTS bearer in the army -> {} (the codex-free answer);
 * anything else needs the unported manager.
 */
function redeployEnhancementOrUnported(ctx: EngineContext, state: State, player: number): null {
  // FactionAbilityManager.gd:2012-2027: the codex entries in Godot's order (Ork Kaptin's Hat, SW,
  // SM Cyber-familiar = redeploy_enhancement; SM Strategium Command = redeploy_entry). Only an
  // entry that applies needs the unported manager; a codex that answers {} leaves the default.
  for (const hook of ['redeploy_enhancement', 'redeploy_entry'] as const) {
    if (!ctx.codex.has(hook)) continue;
    const entry = ctx.codex.first(hook, { ctx, state }, player) as unknown;
    if (entry !== null && typeof entry === 'object' && Object.keys(entry as object).length > 0) {
      unported(FAM, `FactionAbilityManager.get_redeploy_enhancement(${player})`, `codex hook ${hook}: ${JSON.stringify(entry)}`);
    }
  }
  for (const n of REDEPLOY_ENHANCEMENT_NAMES) {
    if (hasEnhancementNamed(state, player, n)) unported(FAM, `FactionAbilityManager.get_redeploy_enhancement(${player})`, `army has ${n}`);
  }
  return null;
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
      redeployEnhancementOrUnported(ctx, state, player);
      return false;
    },
    get_razgit_eligible_units(ctx: EngineContext, state: State, player: number): Array<{ unit_id: string; unit_name: string }> {
      redeployEnhancementOrUnported(ctx, state, player);
      return [];
    },
    get_redeploy_enhancement_name(ctx: EngineContext, state: State, player: number): string {
      redeployEnhancementOrUnported(ctx, state, player);
      return '';
    },
    get_razgit_redeploys_remaining(_ctx: EngineContext, _state: State, player: number): number {
      return unported(FAM, `FactionAbilityManager.get_razgit_redeploys_remaining(${player})`, '_razgit_redeploys_used is manager state');
    },
    is_razgit_redeploy_available(ctx: EngineContext, state: State, player: number): boolean {
      redeployEnhancementOrUnported(ctx, state, player);
      return false;
    },
    mark_razgit_redeploy_used(_ctx: EngineContext, _state: State, player: number): void {
      unported(FAM, `FactionAbilityManager.mark_razgit_redeploy_used(${player})`, '_razgit_redeploys_used is manager state');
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
