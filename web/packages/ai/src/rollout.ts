// ROLLOUT forced decisions (AIDecisionMaker.gd:385-412): one-shot overrides of a
// move / shoot / charge for {kind, player, unit, round?}, from
// tools/ai_lab/rollout.py. The `used` flag is written into the stored entry,
// as in Godot (it survives a load; port inventory ai.md §3).

import { str } from '@w40k/engine/compat';
import type { AiContext } from './context.ts';
import { gdInt, get, has, truthy, type Dict } from './gd.ts';

/** _take_rollout_override(kind, player, unit_id, battle_round) -> the entry (marked used) or {}. */
export function takeRolloutOverride(c: AiContext, kind: string, player: number, unitId: string, battleRound: number): Dict {
  for (const ov of c.mem.config.rolloutOverrides) {
    if (truthy(get(ov, 'used', false))) continue;
    if (str(get(ov, 'kind', '')) !== kind || gdInt(get(ov, 'player', 0)) !== player || str(get(ov, 'unit', '')) !== unitId) continue;
    if (has(ov, 'round') && gdInt(get(ov, 'round', 0)) !== battleRound) continue;
    ov.used = true;
    c.log(`AIDecisionMaker: [ROLLOUT] override applied: ${JSON.stringify(ov)}`);
    return ov;
  }
  return {};
}
