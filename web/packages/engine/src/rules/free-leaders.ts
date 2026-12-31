// Leaders whose bodyguard is gone become separate units (published leader text).
import type { Change } from '../core/diff.ts';
import type { EngineContext, State } from '../core/registry.ts';
import type { Tx } from '../core/tx.ts';
import { godotDefect } from '../engine/defects.ts';
import { checkBodyguardDestroyed } from './attachments.ts';

/**
 * Published leader text: when the bodyguard is destroyed its leaders become separate units. Damage from attacks frees them in the
 * phases themselves; this is for every other way to lose the last bodyguard: models removed for coherency (03.03), and mortal
 * wounds outside attacks (a bomb run in the Movement phase, a hazard roll), which are looked for when a phase ends.
 * GODOT DEFECT LEADER-LEFT-BEHIND: Godot leaves the leader attached to the dead unit, so it cannot be picked to move, charge or fight again.
 */
export function freeLeaders(ctx: EngineContext, state: State, unitIds: readonly string[], batch: string, tx: Tx): Change[] {
  // GODOT DEFECT LEADER-LEFT-BEHIND
  if (godotDefect(ctx, 'LEADER-LEFT-BEHIND')) return [];
  return unitIds.flatMap((id) => {
    const { diffs } = checkBodyguardDestroyed({ ctx, state }, id);
    if (diffs.length > 0) tx.apply(batch, diffs);
    return diffs;
  });
}
