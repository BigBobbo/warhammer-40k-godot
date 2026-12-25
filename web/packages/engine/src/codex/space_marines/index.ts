// Codex: Space Marines (11e) (checklist 3.6): every SM module's hook
// implementations. registerCodexModules (../register.ts) replays these in
// Godot's per-hook call order (HOOK_SPECS[name].impls), so the order here
// does not matter.

import type { CodexHooks } from '../hooks.ts';
import { registerSmAbilitiesA } from './abilities-a.ts';
import { registerSmAbilitiesB } from './abilities-b.ts';
import { registerSmAbilitiesC } from './abilities-c.ts';
import { registerSmCodexAMovement } from './codex-a-movement.ts';
import { registerSmCodexB } from './codex-b.ts';
import { registerSmCodex } from './codex.ts';
import { registerSmDetachmentsA } from './detachments-a.ts';
import { registerSmDetachmentsB } from './detachments-b.ts';

export { SM_DISPATCHER, SM_GROUPS, MARKER_EFFECT } from './codex.ts';
export type { SmCodexGroup } from './group-api.ts';

/** Register every Space Marines module. */
export function registerSpaceMarines(codex: CodexHooks): CodexHooks {
  registerSmCodex(codex);
  registerSmCodexAMovement(codex);
  registerSmCodexB(codex);
  registerSmAbilitiesA(codex);
  registerSmAbilitiesB(codex);
  registerSmAbilitiesC(codex);
  registerSmDetachmentsA(codex);
  registerSmDetachmentsB(codex);
  return codex;
}
