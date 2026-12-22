// SMCodexBCombat.gd (scripts/codex/space_marines): Codex: Space Marines (11e) stratagem group.
// SKELETON (session Z5): the registry constants are transcribed from Godot;
// the rule functions are ported by the group's work package. Until then the
// dispatcher reports them as unported (UnportedRuleError).

import type { SmCodexGroup } from './group-api.ts';

/** scripts/codex/space_marines/SMCodexBCombat.gd:70 IDS / IMPLEMENTED / AI_KIND. */
export const smCodexBCombat: SmCodexGroup = {
  name: "SMCodexBCombat",
  ids: ["tactical-dreadnought-fortitude-terminator-storm-force", "merciless-veterans-terminator-storm-force", "armour-of-contempt-assault-brethren", "armour-of-contempt-devastator-brethren", "armour-of-contempt-tactical-brethren", "duty-in-death-assault-brethren", "gene-wrought-might-assault-brethren", "annihilating-force-gravis-linebreaker-force", "annihilating-force-gravis-siege-force", "storm-of-fire-devastator-brethren", "mercy-is-weakness-ironclad-champions", "point-blank-brutality-tacticus-firestorm-force", "relentless-assault-tacticus-firestorm-force"],
  implemented: {"tactical-dreadnought-fortitude-terminator-storm-force": true, "merciless-veterans-terminator-storm-force": true, "armour-of-contempt-assault-brethren": true, "armour-of-contempt-devastator-brethren": true, "armour-of-contempt-tactical-brethren": true, "duty-in-death-assault-brethren": true, "gene-wrought-might-assault-brethren": true, "annihilating-force-gravis-linebreaker-force": true, "annihilating-force-gravis-siege-force": true, "storm-of-fire-devastator-brethren": true, "mercy-is-weakness-ironclad-champions": true, "point-blank-brutality-tacticus-firestorm-force": true, "relentless-assault-tacticus-firestorm-force": true},
  aiKind: {"tactical-dreadnought-fortitude-terminator-storm-force": "defensive", "merciless-veterans-terminator-storm-force": "offensive", "armour-of-contempt-assault-brethren": "defensive", "armour-of-contempt-devastator-brethren": "defensive", "armour-of-contempt-tactical-brethren": "defensive", "duty-in-death-assault-brethren": "defensive", "gene-wrought-might-assault-brethren": "offensive", "annihilating-force-gravis-linebreaker-force": "offensive", "annihilating-force-gravis-siege-force": "offensive", "storm-of-fire-devastator-brethren": "offensive", "mercy-is-weakness-ironclad-champions": "offensive", "point-blank-brutality-tacticus-firestorm-force": "offensive", "relentless-assault-tacticus-firestorm-force": "offensive"},
};
