// AIPlayer._execute_ai_scout_movement (AIPlayer.gd:2985-3084) — AI4: a
// BEGIN_SCOUT_MOVE decision's `_ai_scout_destinations` become
// SET_SCOUT_MODEL_DEST actions + CONFIRM_SCOUT_MOVE (SKIP_SCOUT_MOVE when no
// model could be staged or the confirm fails). (Normal / advance / fall-back
// movement staging is AI3's driver/movement.ts.)

import { get, isEmpty, type Dict } from '../gd.ts';
import type { DriverHandle } from './interfaces.ts';

export interface ScoutDriver extends DriverHandle {
  bumpActions(): void;
  unitName(unitId: string): string;
}

/** _execute_ai_scout_movement(player, decision) */
export function executeAiScoutMovement(drv: ScoutDriver, player: number, decision: Dict): void {
  const unitId = String(get(decision, 'unit_id', ''));
  const destinations = get(decision, '_ai_scout_destinations', {}) as Dict;
  const unitName = drv.unitName(unitId);
  if (unitId === '' || isEmpty(destinations)) {
    drv.c.log('AIPlayer: AI scout movement called with no unit or destinations');
    return;
  }
  let staged = 0;
  let failed = 0;
  const reasons: string[] = [];
  for (const mid of Object.keys(destinations)) {
    const d = destinations[mid] as unknown[];
    drv.bumpActions();
    const r = drv.submit({ type: 'SET_SCOUT_MODEL_DEST', unit_id: unitId, model_id: mid, player, destination: { x: d[0], y: d[1] } });
    if (r.success) staged += 1;
    else {
      failed += 1;
      reasons.push(Array.isArray(r.errors) && r.errors.length > 0 ? String(r.errors[0]) : String(r.error ?? 'unknown'));
    }
  }
  if (staged > 0) {
    drv.bumpActions();
    const cr = drv.submit({ type: 'CONFIRM_SCOUT_MOVE', unit_id: unitId, player });
    if (!cr.success) {
      const em = String(cr.error ?? cr.errors ?? '');
      drv.bumpActions();
      drv.submit({ type: 'SKIP_SCOUT_MOVE', unit_id: unitId, player, _ai_description: `${unitName} scout move skipped (confirm failed: ${em})` });
    } else drv.c.log(`AIPlayer: Confirmed scout movement for ${unitId} (${staged}/${staged + failed} models staged)`);
  } else {
    drv.bumpActions();
    drv.submit({ type: 'SKIP_SCOUT_MOVE', unit_id: unitId, player, _ai_description: `${unitName} scout move skipped (staging failed: ${reasons[0] ?? 'unknown'})` });
  }
}
