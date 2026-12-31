// 02.02.04 (heal) with 01.02.03 (a model that comes back is set up), for the "heals" of every army.
import { godotDefect } from '../engine/defects.ts';
import type { Change } from '../core/index.ts';
import type { HookEnv } from './hooks.ts';
import { healUnitDiffs } from './orks/stratagems/movement.ts';

export interface Healed { diffs: Change[]; healed: number; revived: number }
type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

/**
 * GODOT DEFECT REVIVE-SPOT (copied, `old`): most healing abilities wake a destroyed model where it fell, on top of whoever stands
 * there now, a character too. Fixed: it is set up again as 01.02.03 says, in the way the Orks' stratagem already did: in coherency,
 * clear of other models and walls, engaged with no new enemy; with no room it does not come back.
 */
export function heal(env: HookEnv, state: Dict, unitId: string, amount: number, old: () => object): Healed {
  if (godotDefect(env.ctx, 'REVIVE-SPOT')) return old() as Healed;
  const { diffs, healed, revived } = healUnitDiffs(state === env.state ? env : { ...env, state: state as never }, unitId, amount);
  return { diffs, healed, revived };
}
