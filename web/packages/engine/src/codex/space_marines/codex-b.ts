// SMCodexB.gd (scripts/codex/space_marines): Codex: Space Marines (11e) stratagem group.
// SKELETON (session Z5): the registry constants are transcribed from Godot;
// the rule functions are ported by the group's work package. Until then the
// dispatcher reports them as unported (UnportedRuleError).

import type { CodexHooks } from '../hooks.ts';
import type { SmCodexGroup } from './group-api.ts';

/** scripts/codex/space_marines/SMCodexB.gd:40 IDS / IMPLEMENTED. */
export const smCodexB: SmCodexGroup = {
  name: "SMCodexB",
  ids: ["tactical-dreadnought-fortitude-terminator-storm-force", "merciless-veterans-terminator-storm-force", "gunship-extraction-terminator-storm-force", "armour-of-contempt-assault-brethren", "duty-in-death-assault-brethren", "gene-wrought-might-assault-brethren", "armoured-impact-gravis-linebreaker-force", "annihilating-force-gravis-linebreaker-force", "purgation-push-gravis-linebreaker-force", "armour-of-contempt-devastator-brethren", "hail-of-vengeance-devastator-brethren", "storm-of-fire-devastator-brethren", "suppression-volleys-gravis-siege-force", "stand-unyielding-gravis-siege-force", "annihilating-force-gravis-siege-force", "armour-of-contempt-tactical-brethren", "domination-fire-tactical-brethren", "masterful-tactics-tactical-brethren", "adamantine-terror-ironclad-champions", "upstoppable-advance-ironclad-champions", "mercy-is-weakness-ironclad-champions", "point-blank-brutality-tacticus-firestorm-force", "for-the-emperor-tacticus-firestorm-force", "relentless-assault-tacticus-firestorm-force"],
  implemented: {"tactical-dreadnought-fortitude-terminator-storm-force": true, "merciless-veterans-terminator-storm-force": true, "gunship-extraction-terminator-storm-force": true, "armour-of-contempt-assault-brethren": true, "duty-in-death-assault-brethren": true, "gene-wrought-might-assault-brethren": true, "armoured-impact-gravis-linebreaker-force": true, "annihilating-force-gravis-linebreaker-force": true, "purgation-push-gravis-linebreaker-force": true, "armour-of-contempt-devastator-brethren": true, "hail-of-vengeance-devastator-brethren": true, "storm-of-fire-devastator-brethren": true, "suppression-volleys-gravis-siege-force": true, "stand-unyielding-gravis-siege-force": true, "annihilating-force-gravis-siege-force": true, "armour-of-contempt-tactical-brethren": true, "domination-fire-tactical-brethren": true, "masterful-tactics-tactical-brethren": true, "adamantine-terror-ironclad-champions": true, "upstoppable-advance-ironclad-champions": true, "mercy-is-weakness-ironclad-champions": true, "point-blank-brutality-tacticus-firestorm-force": true, "for-the-emperor-tacticus-firestorm-force": true, "relentless-assault-tacticus-firestorm-force": true},
};

/** Register the hooks SMCodexB.gd implements itself (sources "SMCodexB.<godot func>"). SKELETON. */
export function registerSmCodexB(codex: CodexHooks): CodexHooks {
  return codex;
}
