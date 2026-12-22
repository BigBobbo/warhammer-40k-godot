// Registry of per-phase AI plug-ins (src/driver/interfaces.ts). decide()
// dispatches COMMAND / MOVEMENT / SHOOTING / CHARGE / FIGHT / SCORING through
// it; the setup phases stay built into decide() (V, already ported). Phase
// sessions register in src/phases/register.ts (one line each, in their slot).

import type { PhasePlugin } from '../driver/interfaces.ts';

const plugins = new Map<number, PhasePlugin>();

/** Register a phase's AI plug-in. A second registration for the same phase is a bug (two owners). */
export function registerPhasePlugin(plugin: PhasePlugin): void {
  const prev = plugins.get(plugin.phase);
  if (prev !== undefined && prev !== plugin) throw new Error(`AI phase ${plugin.phase} already registered by ${prev.owner}, now ${plugin.owner}`);
  plugins.set(plugin.phase, plugin);
}

export function phasePlugin(phase: number): PhasePlugin | undefined {
  return plugins.get(phase);
}

/** Registered phases (ascending), for coverage reports. */
export function registeredPhases(): Array<{ phase: number; owner: string }> {
  return [...plugins.values()].map((p) => ({ phase: p.phase, owner: p.owner })).sort((a, b) => a.phase - b.phase);
}
