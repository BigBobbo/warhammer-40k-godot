// SMCodexACommand.gd (scripts/codex/space_marines): Codex: Space Marines (11e) stratagem group.
// SKELETON (session Z5): the registry constants are transcribed from Godot;
// the rule functions are ported by the group's work package. Until then the
// dispatcher reports them as unported (UnportedRuleError).

import type { Change } from '../../core/diff.ts';
import { unported } from '../../phases/unported.ts';
import type { HookEnv } from '../hooks.ts';
import type { SmCodexGroup } from './group-api.ts';

/** scripts/codex/space_marines/SMCodexACommand.gd:41 IDS / IMPLEMENTED / AI_KIND. */
export const smCodexACommand: SmCodexGroup = {
  name: "SMCodexACommand",
  ids: ["adaptive-strategy-gladius-task-force", "might-of-the-machine-spirit-ironstorm-spearhead", "storm-and-secure-gauntlet-task-force", "mortis-snares-phobos-shadow-force"],
  implemented: {"adaptive-strategy-gladius-task-force": true, "might-of-the-machine-spirit-ironstorm-spearhead": true, "storm-and-secure-gauntlet-task-force": true, "mortis-snares-phobos-shadow-force": true},
  // Every row of the group is ported (dispatcher guard: a Godot-implemented row missing here raises).
  ported: ["adaptive-strategy-gladius-task-force", "might-of-the-machine-spirit-ironstorm-spearhead", "storm-and-secure-gauntlet-task-force", "mortis-snares-phobos-shadow-force"],
  aiKind: {"adaptive-strategy-gladius-task-force": "utility", "might-of-the-machine-spirit-ironstorm-spearhead": "utility", "storm-and-secure-gauntlet-task-force": "utility", "mortis-snares-phobos-shadow-force": "utility"},
};

/** SMCodexACommand.snare_baseline (MORTIS SNARES; SMCodex11e.on_action_begin). SKELETON. */
export function snareBaseline(_env: HookEnv, actionType: string): Change[] {
  return unported('3.6 Space Marines stratagems', 'SMCodexACommand.snare_baseline', actionType);
}

/** SMCodexACommand.snare_detect (MORTIS SNARES; SMCodex11e.on_action_applied). SKELETON. */
export function snareDetect(_env: HookEnv, phaseName: string): Change[] {
  return unported('3.6 Space Marines stratagems', 'SMCodexACommand.snare_detect', phaseName);
}
