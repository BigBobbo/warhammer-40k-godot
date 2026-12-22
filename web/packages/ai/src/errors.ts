// AI error types shared by decide(), the phase plug-ins and the driver (kept
// in a leaf module so phase plug-ins never import decide.ts just for them).

/** A phase whose AI decider is not ported yet (ai.md §6 port order). */
export class AiNotPortedError extends Error {
  readonly phase: number;
  constructor(phase: number, what: string) {
    super(`AI decider not ported yet: ${what} (phase ${phase})`);
    this.name = 'AiNotPortedError';
    this.phase = phase;
  }
}
