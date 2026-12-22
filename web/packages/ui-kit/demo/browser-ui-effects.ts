// Browser stand-in for @w40k/engine's replay/godot-ui-effects.ts (re-exported by
// @w40k/engine/replay; it reads src/data/generated with node:fs at module load):
// the Godot UI-side stamping the replay harness applies between recorded steps.
// The demo never replays a recording, so these only say so if called.

import type { State } from '@w40k/engine/core';

const NODE_ONLY = 'godot-ui-effects is Node-only (replay harness); the ui-kit demo does not replay recordings';

export function nodeLoadoutContext(): never {
  throw new Error(NODE_ONLY);
}

export function applyTokenLoadoutStamping(_state: State, _ctx?: unknown): string[] {
  throw new Error(NODE_ONLY);
}

export function applyShootingPanelStamping(_state: State): string[] {
  throw new Error(NODE_ONLY);
}
