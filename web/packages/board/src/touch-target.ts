// Forgiving taps (WEB DEVIATION, .llm/phone-ux-plan.md): on a phone a 32 mm base is about 10 px across with the whole
// board in view, far under a fingertip, so most taps landed on empty board. A touch goes to the nearest model whose
// edge is within TOUCH_SLOP_PX of the finger. A model that is no use now (it cannot act and is no target) has to be
// closer by TOUCH_IDLE_PENALTY_PX to win over one that is.

/** How far outside a model's edge a finger still counts as on it (CSS px). */
export const TOUCH_SLOP_PX = 22;
export const TOUCH_IDLE_PENALTY_PX = 6;

export interface TouchCandidate {
  /** Centre and radius on screen (CSS px). */
  x: number;
  y: number;
  r: number;
  /** The unit can act, or is a target / highlighted: what the player most likely means. */
  useful: boolean;
}

/** The index of the model a finger at (x, y) means, -1 when none is near enough. */
export function touchPick(models: readonly TouchCandidate[], x: number, y: number, slop = TOUCH_SLOP_PX): number {
  let best = -1;
  let bestD = slop;
  models.forEach((m, i) => {
    const d = Math.hypot(m.x - x, m.y - y) - m.r + (m.useful ? 0 : TOUCH_IDLE_PENALTY_PX);
    if (d < bestD) {
      best = i;
      bestD = d;
    }
  });
  return best;
}
