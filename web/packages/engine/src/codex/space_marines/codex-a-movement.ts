// SMCodexAMovement.gd (scripts/codex/space_marines): Codex: Space Marines (11e) stratagem group.
// SKELETON (session Z5): the registry constants are transcribed from Godot;
// the rule functions are ported by the group's work package. Until then the
// dispatcher reports them as unported (UnportedRuleError).

import type { CodexHooks } from '../hooks.ts';
import type { SmCodexGroup } from './group-api.ts';

/** scripts/codex/space_marines/SMCodexAMovement.gd:66 IDS / IMPLEMENTED / AI_KIND. */
export const smCodexAMovement: SmCodexGroup = {
  name: "SMCodexAMovement",
  ids: ["responsive-tactics-gladius-task-force", "transhuman-reactions-phobos-shock-force", "wind-swift-evasion-stormlance-task-force", "sudden-onslaught-stormlance-task-force", "duty-is-never-done-gauntlet-task-force", "aggressive-disembarkation-gauntlet-task-force", "tactical-withdrawal-phobos-shadow-force", "tactical-focus-tacticus-attack-force", "transhuman-swiftness-tacticus-attack-force"],
  implemented: {"responsive-tactics-gladius-task-force": true, "transhuman-reactions-phobos-shock-force": true, "wind-swift-evasion-stormlance-task-force": true, "sudden-onslaught-stormlance-task-force": true, "duty-is-never-done-gauntlet-task-force": true, "aggressive-disembarkation-gauntlet-task-force": true, "tactical-withdrawal-phobos-shadow-force": true, "tactical-focus-tacticus-attack-force": true, "transhuman-swiftness-tacticus-attack-force": true},
  // Every row of the group is ported (dispatcher guard: a Godot-implemented row missing here raises).
  ported: ["responsive-tactics-gladius-task-force", "transhuman-reactions-phobos-shock-force", "wind-swift-evasion-stormlance-task-force", "sudden-onslaught-stormlance-task-force", "duty-is-never-done-gauntlet-task-force", "aggressive-disembarkation-gauntlet-task-force", "tactical-withdrawal-phobos-shadow-force", "tactical-focus-tacticus-attack-force", "transhuman-swiftness-tacticus-attack-force"],
  aiKind: {"responsive-tactics-gladius-task-force": "utility", "transhuman-reactions-phobos-shock-force": "utility", "wind-swift-evasion-stormlance-task-force": "utility", "sudden-onslaught-stormlance-task-force": "utility", "duty-is-never-done-gauntlet-task-force": "utility", "aggressive-disembarkation-gauntlet-task-force": "utility", "tactical-withdrawal-phobos-shadow-force": "utility", "tactical-focus-tacticus-attack-force": "utility", "transhuman-swiftness-tacticus-attack-force": "offensive"},
};

/** Register the hooks SMCodexAMovement.gd implements itself (sources "SMCodexAMovement.<godot func>"). SKELETON. */
export function registerSmCodexAMovement(codex: CodexHooks): CodexHooks {
  return codex;
}
