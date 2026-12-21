// The engine's real phase registry: one entry per ported phase handler.
// Phase 2 adds handlers here (deployment first). Empty today, so the replayer
// in engine mode stops at the first action of every game.

import { PhaseRegistry } from '../core/registry.ts';
import type { PhaseHandler } from '../core/registry.ts';

export const PORTED_PHASE_HANDLERS: readonly PhaseHandler[] = [];

export function engineRegistry(): PhaseRegistry {
  return new PhaseRegistry(PORTED_PHASE_HANDLERS);
}
