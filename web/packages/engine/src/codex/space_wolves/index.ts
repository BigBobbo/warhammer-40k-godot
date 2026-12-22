// Codex: Space Marines (11e) Space Wolves (checklist 3.7, session Z3b): the
// hook implementations of SWDetachments11e.gd, SWEnhancements11e.gd and
// SWAbilities11e.gd. SWCommon / SWArmyRules11e are registered by
// ../astartes (session Z5). registerCodexModules (../register.ts) replays
// these in Godot's per-hook call order, so the order here does not matter.

import type { CodexHooks } from '../hooks.ts';
import { registerSwAbilities } from './abilities.ts';
import { registerSwDetachments } from './register-detachments.ts';

export * as swDetachments from './detachments.ts';
export { registerSwDetachments };

/** Register every Space Wolves module (detachments, enhancements, datasheet abilities). */
export function registerSpaceWolves(codex: CodexHooks): CodexHooks {
  registerSwDetachments(codex);
  registerSwAbilities(codex);
  return codex;
}
