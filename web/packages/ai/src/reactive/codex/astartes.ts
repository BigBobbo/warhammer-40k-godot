// Space Marines / Space Wolves free rule-card choosers of decide_window_stratagem
// (AIDecisionMaker.gd:26968-26985): SWDetachments11e.ai_decide, then
// SMDetachmentsA.ai_decide, then SMDetachmentsB.ai_decide. Each is a
// synchronous codex function of Godot's codex scripts; the engine holds their
// ports (src/codex/space_marines/detachments-a.ts / -b.ts,
// src/codex/space_wolves/detachments.ts), which read the live GameState as
// Godot's Common.unit / TerrainManager do. {} = no pick.

import { smDetachmentsAAiDecide, smDetachmentsBAiDecide, swDetachmentsAiDecide } from '@w40k/engine/codex';
import type { AiContext } from '../../context.ts';
import type { Dict } from '../../gd.ts';

/** SWDetachments11e.ai_decide (:392 -> SWEnhancements11e.ai_decide): Howlmaw. */
export function swRuleAiDecide(c: AiContext, _player: number, _windowId: string, offers: readonly Dict[]): Dict {
  return swDetachmentsAiDecide(c.gameState.state as Dict, offers);
}

/** SMDetachmentsA.ai_decide (:1027): Exhortation, Combined Arms, Auspex, Shadow Masters, Execute and Redeploy, Damocles. */
export function smRuleAiDecideA(c: AiContext, player: number, windowId: string, offers: readonly Dict[], ctx: Dict): Dict {
  return smDetachmentsAAiDecide({ ctx: c.engine, state: c.gameState.state as Dict }, player, windowId, offers as Dict[], ctx);
}

/** SMDetachmentsB.ai_decide (:731): Narthecis Gauntlet. */
export function smRuleAiDecideB(_c: AiContext, player: number, windowId: string, offers: readonly Dict[], ctx: Dict): Dict {
  return smDetachmentsBAiDecide(player, windowId, offers as Dict[], ctx);
}
