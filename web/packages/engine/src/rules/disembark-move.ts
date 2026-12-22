// 18.04 DISEMBARK and 18.05 EMERGENCY DISEMBARK move templates (11e):
// scripts/rules/movetypes/DisembarkMove.gd (133) and
// EmergencyDisembarkMove.gd (45), the parts that need no dice: eligibility,
// mode selection, set-up distance, AFTER MOVING diffs. They are the transport
// half of the 11e move-type registry (MoveTypes.gd); item 2.7 owns the
// registry and should import these rather than re-port them.
//
// NOT ported: before_moving (combat / emergency hazard rolls,
// AttackSequence.hazard_rolls) — dice + mortal wounds, item 2.4/2.7.
//
// Oracle: test/transports-attachments.test.ts (export_transport_attach_goldens.gd,
// "disembark.*" / "emergency_disembark.*" steps).

import type { Change } from '../core/diff.ts';
import { truthy } from '../core/queries.ts';
import { str } from '../compat/format.ts';
import type { RulesEnv } from './transports.ts';

type Dict = { [key: string]: any };

export type DisembarkMode = 'rapid' | 'tactical' | 'combat' | 'assault';

export interface Eligibility {
  eligible: boolean;
  reasons: string[];
}

export interface ModeSelection {
  mode: string;
  mandatory: boolean;
  available: string[];
}

const has = (d: Dict | null | undefined, k: string): boolean => d != null && typeof d === 'object' && Object.hasOwn(d, k);
const get = (d: Dict | null | undefined, k: string, dflt: unknown): any => (has(d, k) ? (d as Dict)[k] : dflt);
const unitOf = (env: RulesEnv, id: string): Dict => get(get(env.state, 'units', {}), id, {}) as Dict;
const flag = (unitId: string, name: string): string => `units.${unitId}.flags.${name}`;

/** MoveType._on_battlefield: an alive model with a position. */
function onBattlefield(unit: Dict): boolean {
  for (const m of get(unit, 'models', []) as Dict[]) if (truthy(get(m, 'alive', true)) && get(m, 'position', null) !== null) return true;
  return false;
}

/** DisembarkMove.eligible: embarked, did not embark this phase, the transport on the battlefield and not advanced (unless shock) / fallen back. */
export function disembarkEligible(env: RulesEnv, unitId: string): Eligibility {
  const unit = unitOf(env, unitId);
  if (Object.keys(unit).length === 0) return { eligible: false, reasons: ['unknown unit'] };
  const raw = get(unit, 'embarked_in', null);
  const transportId = raw !== null ? str(raw) : '';
  if (transportId === '') return { eligible: false, reasons: ['unit is not embarked'] };
  const transport = unitOf(env, transportId);
  if (Object.keys(transport).length === 0 || !onBattlefield(transport)) return { eligible: false, reasons: ['transport not on the battlefield'] };
  if (truthy(get(get(unit, 'flags', {}), 'embarked_this_phase', false))) return { eligible: false, reasons: ['unit embarked this phase (18.04)'] };
  const tf = get(transport, 'flags', {}) as Dict;
  if (truthy(get(tf, 'advanced', false)) && !env.ctx.codex.any('transport_allows_shock_disembark', env, transport)) {
    return { eligible: false, reasons: ['transport made an advance move this phase (18.04)'] };
  }
  if (truthy(get(tf, 'fell_back', false))) return { eligible: false, reasons: ['transport made a fall-back move this phase (18.04)'] };
  return { eligible: true, reasons: [] };
}

/** DisembarkMove.mode_ids. */
export const DISEMBARK_MODE_IDS: readonly DisembarkMode[] = Object.freeze(['rapid', 'tactical', 'combat', 'assault']);

/**
 * DisembarkMove.select_mode: 18.04's ordered, mandatory-if-applicable modes.
 * Codex assault disembark (READIED BRAWLERS, ASSAULT RAMP, …) and shock
 * disembark (RAPID DISEMBARKATION) come first. `canSetupTactical` false (the
 * caller's geometry check failed) falls back to combat.
 */
export function disembarkSelectMode(env: RulesEnv, unitId: string, context: { can_setup_tactical?: unknown } = {}): ModeSelection {
  const unit = unitOf(env, unitId);
  const raw = get(unit, 'embarked_in', null);
  const transport = unitOf(env, raw !== null ? str(raw) : '');
  const tf = get(transport, 'flags', {}) as Dict;
  // OrkCodexMovement / SMAbilitiesA (one `or`), then SMAbilitiesB: the same answer either way.
  if (env.ctx.codex.any('transport_grants_assault_disembark', env, transport)) return { mode: 'assault', mandatory: true, available: ['assault'] };
  if (env.ctx.codex.any('transport_allows_shock_disembark', env, transport)) return { mode: 'rapid', mandatory: true, available: ['rapid'] };
  if (truthy(get(tf, 'moved_this_phase', false))) return { mode: 'rapid', mandatory: true, available: ['rapid'] };
  if (truthy(get(context, 'can_setup_tactical', true))) return { mode: 'tactical', mandatory: true, available: ['tactical'] };
  return { mode: 'combat', mandatory: true, available: ['combat'] };
}

/** DisembarkMove.setup_distance_inches: 6" combat, else 3". */
export function disembarkSetupDistanceInches(context: { mode?: unknown }): number {
  return get(context, 'mode', '') === 'combat' ? 6.0 : 3.0;
}

/** DisembarkMove.after_moving_effects: the AFTER MOVING diffs per mode. */
export function disembarkAfterMovingEffects(unitId: string, context: { mode?: unknown }): Change[] {
  const fx: Change[] = [
    { op: 'set', path: flag(unitId, 'disembarked_this_turn'), value: true },
    { op: 'set', path: `units.${unitId}.embarked_in`, value: null },
  ];
  switch (str(get(context, 'mode', ''))) {
    case 'rapid':
      fx.push({ op: 'set', path: flag(unitId, 'cannot_charge'), value: true });
      break;
    case 'tactical':
      fx.push({ op: 'set', path: flag(unitId, 'pending_post_disembark_move'), value: true });
      break;
    case 'combat':
      fx.push({ op: 'set', path: flag(unitId, 'battle_shocked'), value: true });
      fx.push({ op: 'set', path: flag(unitId, 'cannot_charge'), value: true });
      break;
  }
  return fx;
}

/** EmergencyDisembarkMove.eligible: embarked (the caller asserts the transport was just destroyed). */
export function emergencyDisembarkEligible(env: RulesEnv, unitId: string): Eligibility {
  const raw = get(unitOf(env, unitId), 'embarked_in', null);
  if (raw === null || str(raw) === '') return { eligible: false, reasons: ['unit is not embarked'] };
  return { eligible: true, reasons: [] };
}

/** EmergencyDisembarkMove.setup_distance_inches. */
export function emergencyDisembarkSetupDistanceInches(): number {
  return 6.0;
}

/** EmergencyDisembarkMove.after_moving_effects. */
export function emergencyDisembarkAfterMovingEffects(unitId: string): Change[] {
  return [
    { op: 'set', path: flag(unitId, 'disembarked_this_turn'), value: true },
    { op: 'set', path: `units.${unitId}.embarked_in`, value: null },
    { op: 'set', path: flag(unitId, 'battle_shocked'), value: true },
    { op: 'set', path: flag(unitId, 'cannot_charge'), value: true },
  ];
}
