// The engine's real phase registry: one entry per ported phase handler.
// Phase 2 adds handlers here in game order. Setup phases (2.9) are in.

import { PhaseRegistry } from '../core/registry.ts';
import type { PhaseHandler } from '../core/registry.ts';
import { SETUP_PHASE_HANDLERS } from '../phases/setup/index.ts';
import { CHARGE_PHASE_HANDLER } from '../phases/charge/index.ts';

export const PORTED_PHASE_HANDLERS: readonly PhaseHandler[] = [...SETUP_PHASE_HANDLERS, CHARGE_PHASE_HANDLER];

export function engineRegistry(): PhaseRegistry {
  return new PhaseRegistry(PORTED_PHASE_HANDLERS);
}
