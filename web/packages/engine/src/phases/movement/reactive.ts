// MovementPhase.gd reactive prompts after a move (lines 1735-1810, 5158-5641):
//   * FIRE OVERWATCH per move / set-up (P2-88): 10e only — at 11e (15.08)
//     it is offered once, in the movement_phase_end window (end.ts). The
//     check only logs, as Godot.
//   * KRUMP AND RUN / ON TO DA NEXT (OA-8) and SCATTER! / MORE GITZ OVER
//     'ERE! (OA-42): Ork faction rows and the Grot Tanks ability. The gates
//     that decide whether they can trigger are ported; when one can, the
//     reaction itself is codex (Z1/Z2): UnportedRuleError.

import type { Change } from '../../core/diff.ts';
import { str as gdStr } from '../../compat/format.ts';
import { findFactionStratagemByName, getStratagem } from '../../stratagems/registry.ts';
import { canUseStratagem } from '../../stratagems/validate.ts';
import { hasScatter, isScatterUsedThisTurn } from '../../abilities/unit.ts';
import { UnitStatus } from '../../state/schema.ts';
import { currentPlayer, getUnit, isUnitDestroyedCheck } from '../base.ts';
import { unported } from '../unported.ts';
import { logPhase } from './context.ts';
import type { MCtx } from './context.ts';
import type { Dict } from './local.ts';

const CODEX = '3 Codex: Orks (Z1/Z2)';

/** MovementPhase._check_fire_overwatch_opportunity: no per-move offer at 11e (15.08). Returns triggered. */
export function checkFireOverwatchOpportunity(m: MCtx, unitId: string, trigger: string): boolean {
  const name = gdStr(getUnit(m.state, unitId).meta?.name ?? unitId);
  logPhase(m, () => `[11e 15.08] no per-move Fire Overwatch offer (${name}, ${trigger}) — it is offered at the end of the opponent's Movement phase`);
  return false;
}

/** MovementPhase._check_krump_and_run_opportunity: the faction row lookup; a usable row is codex. */
export function checkKrumpAndRunOpportunity(m: MCtx, fellBackUnitId: string, _changes: readonly Change[]): boolean {
  const defender = currentPlayer(m.state) === 1 ? 2 : 1;
  for (const candidate of ['Krump and Run', 'On to da Next', "Where D'ya Fink You're Going?"]) {
    const id = findFactionStratagemByName(m.ctx, m.state, defender, candidate);
    if (id === '') continue;
    if (m.ctx.codex.any('handles', { ctx: m.ctx, state: m.state }, getStratagem(m.ctx, m.state, id))) continue;
    if (!canUseStratagem(m.ctx, m.state, defender, id).can_use) return false;
    return unported(CODEX, `MovementPhase._check_krump_and_run_opportunity (${candidate})`, `P${defender} after ${fellBackUnitId} fell back`);
  }
  return false;
}

/** MovementPhase._check_scatter_opportunity: a Scatter! unit or a MORE GITZ / CONNIVING RUNTS row is codex. */
export function checkScatterOpportunity(m: MCtx, triggerUnitId: string, _changes: readonly Change[]): boolean {
  const defender = currentPlayer(m.state) === 1 ? 2 : 1;
  for (const candidate of ["More Gitz Over 'Ere!", 'Conniving Runts']) {
    const id = findFactionStratagemByName(m.ctx, m.state, defender, candidate);
    if (id !== '' && canUseStratagem(m.ctx, m.state, defender, id).can_use) return unported(CODEX, `MovementPhase._check_scatter_opportunity (${candidate})`, `after ${triggerUnitId} moved`);
  }
  const units = (m.state.units ?? {}) as Dict;
  for (const uid of Object.keys(units)) {
    const u = units[uid] as Dict;
    if (Math.trunc(Number(u.owner ?? 0)) !== defender || isUnitDestroyedCheck(u) || (u.status ?? 0) != UnitStatus.DEPLOYED) continue;
    if (hasScatter(m.state, uid) && !isScatterUsedThisTurn(m.state, uid)) return unported(CODEX, 'MovementPhase._check_scatter_opportunity (Scatter!)', `${uid} may react to ${triggerUnitId}`);
  }
  return false;
}
