// Registrations of the per-phase AI plug-ins (src/driver/interfaces.ts).
// Each owner edits ONLY its own two slots (an import at the top, a call in
// registerAll) and keeps the spacer lines so parallel edits merge cleanly.
// Registration is lazy (decide() calls registerAll() on first use), so phase
// modules may import decide.ts helpers without an ESM cycle hazard.
// A phase without a registration throws AiNotPortedError naming its owner.

import { Phase } from '@w40k/engine/state';
import { registerPhasePlugin } from './registry.ts';

// --- AI4 (command, scoring)
import { commandPlugin } from './command.ts';
import { scoringPlugin } from './scoring.ts';

// --- AI3 (movement) import slot
import { decideMovement } from './movement.ts';

// --- AI1 (shooting) import slot
import { shootingPlugin } from './shooting.ts';

// --- AI2 (charge, fight) import slot
import { chargePlugin } from './charge.ts';
import { fightPlugin } from './fight.ts';

let done = false;

export function registerAll(): void {
  if (done) return;
  done = true;
  // --- AI4
  registerPhasePlugin(commandPlugin);
  registerPhasePlugin(scoringPlugin);

  // --- AI3 (movement) call slot
  registerPhasePlugin({ phase: Phase.MOVEMENT, owner: 'AI3', decide: decideMovement });

  // --- AI1 (shooting) call slot
  registerPhasePlugin(shootingPlugin);

  // --- AI2 (charge, fight) call slot
  registerPhasePlugin(chargePlugin);
  registerPhasePlugin(fightPlugin);
}

export const PHASE_OWNERS: ReadonlyMap<number, string> = new Map([
  [Phase.COMMAND, 'AI4'],
  [Phase.MOVEMENT, 'AI3'],
  [Phase.SHOOTING, 'AI1'],
  [Phase.CHARGE, 'AI2'],
  [Phase.FIGHT, 'AI2'],
  [Phase.SCORING, 'AI4'],
]);
