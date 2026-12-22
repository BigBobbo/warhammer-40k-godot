// Window follow-ups (design §3.2, BasePhase.gd:986-1057): a used stratagem
// may hand the phase that opened the window something to do next.
//   * generic ones run in every phase (BasePhase._execute_generic_window_followup):
//     new_reserve_unit (INFESTED WAR ZONE), ork11e_reoffer;
//   * the rest belong to the phase (WindowPhaseSpec.executeFollowup). The core
//     ones whose phase code is not ported yet are NAMED CONTINUATIONS here that
//     throw UnportedRuleError, so a phase port can wire them by name:
//       snap_shooting      FIRE OVERWATCH 15.08 (MovementPhase._execute_window_followup
//                          -> 15.09 snap shooting through the attack pipeline, 2.6/2.12)
//     and the core stratagems resolved by bespoke phase prompts rather than
//     window follow-ups (listed for the phase ports, see README):
//       heroic_intervention_move   ChargePhase USE_HEROIC_INTERVENTION -> charge roll + move (2.14)
//       rapid_ingress_move         MovementPhase rapid ingress arrival (2.12)
//       explosives_resolution      RulesEngine.resolve_explosives_11e (2.4)
//       crushing_impact_resolution RulesEngine.resolve_crushing_impact_11e (2.4)
//       tank_shock_mortal_wounds   RulesEngine.apply_mortal_wounds (2.4)

import type { Change } from '../../core/diff.ts';
import { str as gdStr } from '../../compat/format.ts';
import { unported } from '../../phases/unported.ts';
import { UnitStatus } from '../../state/schema.ts';
import { base, setBase } from './state.ts';
import type { Dict, WindowCtx, WindowEntry } from './state.ts';
import { cloneStructured } from '../../core/structured-clone.ts';

/** Continuations for follow-ups / resolutions owned by phases not ported yet, by name. */
export const UNPORTED_CONTINUATIONS: { readonly [name: string]: { item: string; site: string } } = Object.freeze({
  snap_shooting: { item: '2.6 attack pipeline / 2.12 movement', site: 'MovementPhase._execute_window_followup snap_shooting (FIRE OVERWATCH 15.08/15.09)' },
  heroic_intervention_move: { item: '2.14 charge', site: 'ChargePhase USE_HEROIC_INTERVENTION charge roll + APPLY_HEROIC_INTERVENTION_MOVE (15.11)' },
  rapid_ingress_move: { item: '2.12 movement', site: 'MovementPhase USE_RAPID_INGRESS ingress move (15.07 / 20.04)' },
  explosives_resolution: { item: '2.4 allocation/damage', site: 'RulesEngine.resolve_explosives_11e (15.05)' },
  crushing_impact_resolution: { item: '2.4 allocation/damage', site: 'RulesEngine.resolve_crushing_impact_11e (15.06)' },
  tank_shock_mortal_wounds: { item: '2.4 allocation/damage', site: 'RulesEngine.apply_mortal_wounds (TANK SHOCK / GRENADE)' },
});

/** Run a named continuation: throws UnportedRuleError naming the item and Godot site. */
export function continuation(name: string, detail = ''): never {
  const c = UNPORTED_CONTINUATIONS[name];
  if (c === undefined) throw new Error(`windows: unknown continuation ${name}`);
  return unported(c.item, c.site, detail);
}

/**
 * The default phase follow-up executor for core follow-up types: snap_shooting
 * is a named continuation (unported); anything else is Godot's loud refusal.
 */
export function executeCoreFollowup(_w: WindowCtx, player: number, windowId: string, followup: Dict): boolean {
  if (gdStr(followup.type ?? '') === 'snap_shooting') continuation('snap_shooting', `${windowId} P${player}: ${gdStr(followup.shooter_unit_id ?? '')} -> ${gdStr(followup.target_unit_id ?? '')}`);
  return false;
}

/** BasePhase._execute_generic_window_followup: {handled, diffs (already applied)}. */
export function executeGenericWindowFollowup(w: WindowCtx, player: number, windowId: string, followup: Dict, _ctx: Dict): { handled: boolean; diffs: Change[] } {
  switch (gdStr(followup.type ?? '')) {
    case 'new_reserve_unit': {
      const diffs = followupNewReserveUnit(w, player, followup);
      if (diffs.length > 0) w.tx.apply('window_followup', diffs);
      return { handled: true, diffs };
    }
    case 'ork11e_reoffer':
      setBase(w, '_window_queue', [{ player, window_id: windowId, ctx: cloneStructured(followup.ctx ?? {}) }, ...(base(w.state)._window_queue as WindowEntry[])]);
      return { handled: true, diffs: [] };
  }
  return { handled: false, diffs: [] };
}

/**
 * BasePhase._followup_new_reserve_unit: a fresh copy of the (destroyed) source
 * unit in Strategic Reserves at full strength, id "<src>_R<n>" (first free n >= 2).
 */
export function followupNewReserveUnit(w: WindowCtx, player: number, followup: Dict): Change[] {
  const srcId = gdStr(followup.source_unit_id ?? '');
  const units = w.state.units ?? {};
  const src = units[srcId];
  if (src === undefined || src === null || Object.keys(src).length === 0) {
    w.ctx.logger.error(`[StratagemWindow] new_reserve_unit: source unit '${srcId}' not found — no unit added`);
    return [];
  }
  let n = 2;
  let newId = `${srcId}_R${n}`;
  while (Object.prototype.hasOwnProperty.call(units, newId)) {
    n += 1;
    newId = `${srcId}_R${n}`;
  }
  const unit: Dict = cloneStructured(src);
  unit.id = newId;
  unit.owner = player;
  if (Object.prototype.hasOwnProperty.call(unit, 'squad_id')) unit.squad_id = newId;
  unit.status = UnitStatus.IN_RESERVES;
  unit.reserve_type = 'strategic_reserves';
  unit.flags = {};
  unit.attached_to = null;
  unit.attachment_data = { attached_characters: [] };
  unit.embarked_in = null;
  unit.disembarked_this_phase = false;
  const meta: Dict = unit.meta ?? {};
  const baseName = gdStr(meta.display_name ?? meta.name ?? srcId);
  meta.display_name = `${baseName} #${n}`;
  unit.meta = meta;
  const defaultWounds = meta.stats?.wounds ?? 1;
  for (const m of (unit.models ?? []) as Dict[]) {
    m.alive = true;
    m.current_wounds = Object.prototype.hasOwnProperty.call(m, 'wounds') ? m.wounds : defaultWounds;
    m.position = null;
    m.status_effects = [];
  }
  return [{ op: 'set', path: `units.${newId}`, value: unit }];
}
