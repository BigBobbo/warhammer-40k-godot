// The SM codex stratagem group interface (SMCodex11e.gd:24-73 "GROUP-SCRIPT
// API"): CodexStratagemGroup (the generic dispatcher's) plus the OPTIONAL
// engine consumers the SMCodex11e dispatcher folds over every group that
// implements them (Godot: has_method). Every function takes the HookEnv first
// (Godot read GameState globally). Godot's in-place writes (clear,
// on_unit_has_attacked) return diffs here.

import type { Change } from '../../core/diff.ts';
import type { CodexStratagemGroup } from '../dispatcher.ts';
import type { HookEnv } from '../hooks.ts';
import type { Dict } from '../common.ts';

export type { Dict };

export interface SmCodexGroup extends CodexStratagemGroup {
  /** ARMOUR OF CONTEMPT: AP of one attack batch against target. */
  modifyAp?(env: HookEnv, ap: number, attacker: Dict, target: Dict): number;
  /** Hit-roll modifier bits (HURTLING TARGETS, UMBRAL EVASION, MIGHT OF THE MACHINE SPIRIT). */
  hitBits?(env: HookEnv, bits: number, attacker: Dict, target: Dict, isMelee: boolean, ledger: unknown[]): number;
  woundBits?(env: HookEnv, bits: number, attacker: Dict, target: Dict, isMelee: boolean, ledger: unknown[]): number;
  ignoresBsWorsening?(env: HookEnv, attacker: Dict, isMelee: boolean): boolean;
  /** Fills out.lethal (source name), out.sustained (int), out.strength (int), out.sources. */
  attackGrants?(env: HookEnv, out: Dict, attacker: Dict, target: Dict, isMelee: boolean): void;
  fnpVsMortal?(env: HookEnv, unit: Dict): number;
  /** Godot void + in-place writes: here the diffs. */
  onUnitHasAttacked?(env: HookEnv, attackerUnitId: string): Change[];
  ignoresMovePenalties?(env: HookEnv, unit: Dict): boolean;
  advanceRollSix?(env: HookEnv, unitId: string): boolean;
  disembarkWithin?(env: HookEnv, unitId: string): boolean;
  restrictFightCandidates?(env: HookEnv, player: number, candidates: unknown[]): unknown[];
}
