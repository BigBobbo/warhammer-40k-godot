// The Custodes codex follow-ups MovementPhase._execute_window_followup runs
// (MovementPhase.gd:5986-6088; session Z4, with the coordinator's go-ahead in
// Y3's phase):
//   cus11e_reactive_charge  NO ESCAPE: the charge CustodesCodexMovement.resolve_reactive_charge
//                           auto-resolves (2D6 + the unit's charge-roll modifier, surge solve)
//   cus11e_shoot            RAPID REACTIONS: auto-resolved normal shooting at the forced
//                           target, one resolve_shoot per component of the Attached unit
// Both resolve at once (`return false`); their diffs are applied and merged
// into the window answer (_window_sync_diffs). GameEventLog lines are UI.

import type { Change } from '../../core/diff.ts';
import { str as gdStr } from '../../compat/format.ts';
import { createAttackEnv } from '../../attack/env.ts';
import { resolveShoot } from '../../attack/ranged.ts';
import { windowEventsDetect } from '../../engine/windows/events.ts';
import { base as windowBase, setBase } from '../../engine/windows/state.ts';
import { loadoutOf } from '../../stratagems/live-rules.ts';
import { getWeaponProfile } from '../../weapons/catalog.ts';
import { logPhase } from './context.ts';
import type { MCtx } from './context.ts';
import { appendDiceLog } from './local.ts';
import type { Dict } from './local.ts';
import { cloneStructured } from '../../core/structured-clone.ts';

/** GameState.get_unit_display_name: meta.display_name, else meta.name, else the id. */
function displayName(state: Dict, unitId: string): string {
  const u = state.units?.[unitId];
  if (u === undefined || u === null) return unitId;
  const meta = u.meta ?? {};
  return gdStr(Object.hasOwn(meta, 'display_name') ? meta.display_name : Object.hasOwn(meta, 'name') ? meta.name : unitId);
}

/** A deep copy of the state as GameState.create_snapshot() (resolve_shoot writes its board in place). */
function snapshotBoard(state: Dict): Dict {
  const { history: _h, phase_log: _p, ...rest } = state;
  return cloneStructured(rest);
}

/** MovementPhase._cus11e_followup_reactive_charge (NO ESCAPE). */
export function cus11eFollowupReactiveCharge(m: MCtx, player: number, followup: Dict): void {
  const env = { ctx: m.ctx, state: m.state };
  const res = (m.ctx.codex.first('resolve_reactive_charge', env, player, followup) ?? {}) as Dict;
  const unitId = gdStr(followup.unit_id ?? '');
  logPhase(m, gdStr(res.message ?? ''));
  const rolls = (res.rolls ?? []) as unknown[];
  if (rolls.length === 2) {
    appendDiceLog(m.state, m.tx, {
      context: 'charge_roll',
      unit_id: unitId,
      rolls,
      total: Math.trunc(Number(res.roll ?? 0)),
      targets: [gdStr(res.target_id ?? '')],
      charge_failed: !res.success,
      source: 'NO ESCAPE',
    });
  }
  const diffs = (res.diffs ?? []) as Change[];
  if (diffs.length > 0) {
    m.tx.apply('window_followup', diffs);
    m.w.run.syncDiffs.push(...diffs);
  }
}

/** MovementPhase._cus11e_followup_shoot (RAPID REACTIONS). */
export function cus11eFollowupShoot(m: MCtx, player: number, followup: Dict): void {
  const unitId = gdStr(followup.unit_id ?? '');
  const targetId = gdStr(followup.forced_target_id ?? '');
  const source = gdStr(followup.source ?? 'Stratagem');
  const unitName = displayName(m.state, unitId);
  const targetName = displayName(m.state, targetId);
  const env = { ctx: m.ctx, state: m.state };
  const assignments = m.ctx.codex.concat('forced_shoot_assignments', env, unitId, targetId) as Dict[];
  if (assignments.length === 0) {
    logPhase(m, () => `${source}: ${unitName} has no ranged weapon that can target ${targetName} — no attacks`);
    return;
  }
  const byShooter = new Map<string, Dict[]>();
  for (const a of assignments) {
    const sh = gdStr(a._shooter ?? unitId);
    const { _shooter: _s, ...clean } = a;
    byShooter.set(sh, [...(byShooter.get(sh) ?? []), clean]);
  }
  let hits = 0;
  let wounds = 0;
  let casualties = 0;
  const legacy = loadoutOf(m.ctx).legacy;
  for (const [shooter, list] of byShooter) {
    const board = snapshotBoard(m.state);
    const names = list.map((a) => gdStr(getWeaponProfile(gdStr(a.weapon_id), board, { legacy }).name ?? a.weapon_id));
    logPhase(m, () => `${source}: ${displayName(m.state, shooter)} shoots ${targetName} (normal shooting, auto-resolved) with ${names.join(', ')}`);
    const aenv = createAttackEnv(m.ctx, m.state, loadoutOf(m.ctx));
    const res = resolveShoot(aenv, { type: 'SHOOT', actor_unit_id: shooter, payload: { assignments: list } }, board, m.ctx.seeds.make()) as Dict;
    for (const db of (res.dice ?? []) as Dict[]) {
      const c = gdStr(db.context ?? '');
      if (['to_hit', 'auto_hit', 'to_wound'].includes(c) && !Object.hasOwn(db, 'target_unit_id')) db.target_unit_id = targetId;
      appendDiceLog(m.state, m.tx, db);
      if (c === 'to_hit' || c === 'auto_hit') hits += Math.trunc(Number(db.successes ?? 0));
      else if (c === 'to_wound') wounds += Math.trunc(Number(db.successes ?? 0));
    }
    const diffs = (res.diffs ?? []) as Change[];
    for (const d of diffs) {
      const path = gdStr((d as Dict).path ?? '');
      if (path.startsWith(`units.${targetId}.`) && path.endsWith('.alive') && (d as Dict).value === false) casualties += 1;
    }
    if (diffs.length > 0) {
      // Event attribution (framework F9): these are the RAPID REACTIONS shooter's attacks.
      windowEventsDetect(m.w);
      const prev = gdStr(windowBase(m.state)._ev_action_attacker ?? '');
      setBase(m.w, '_ev_action_attacker', shooter);
      m.tx.apply('window_followup', diffs);
      m.w.run.syncDiffs.push(...diffs);
      windowEventsDetect(m.w);
      setBase(m.w, '_ev_action_attacker', prev);
    }
    // "until that enemy unit has attacked" effects end with its attacks (CustodesCodex11e, SWCodex11e, SMCodex11e).
    const ended = m.ctx.codex.each('on_unit_has_attacked', env, shooter);
    if (ended.length > 0) m.tx.apply('window_followup', ended);
  }
  logPhase(m, () => `${source}: ${unitName} → ${targetName}: ${hits} hit(s), ${wounds} wound(s), ${casualties} model(s) slain`);
  void player;
}
