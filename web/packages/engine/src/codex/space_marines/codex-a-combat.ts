// SMCodexACombat.gd (scripts/codex/space_marines): Codex: Space Marines (11e) stratagem group.
// SKELETON (session Z5): the registry constants are transcribed from Godot;
// the rule functions are ported by the group's work package. Until then the
// dispatcher reports them as unported (UnportedRuleError).

import type { SmCodexGroup } from './group-api.ts';

/** scripts/codex/space_marines/SMCodexACombat.gd:68 IDS / IMPLEMENTED / AI_KIND. */
export const smCodexACombat: SmCodexGroup = {
  name: "SMCodexACombat",
  ids: ["storm-of-devastation-gladius-task-force", "a-worthy-death-gladius-task-force", "armour-of-contempt-gladius-task-force", "might-of-angels-gladius-task-force", "headhunter-doctrine-ironstorm-spearhead", "layered-ceramite-ironstorm-spearhead", "hurtling-targets-stormlance-task-force", "strike-from-the-shadows-phobos-shadow-force", "strike-from-the-shadows-phobos-shock-force", "relentless-assault-tacticus-attack-force", "umbral-evasion-phobos-shock-force"],
  implemented: {"storm-of-devastation-gladius-task-force": true, "a-worthy-death-gladius-task-force": true, "armour-of-contempt-gladius-task-force": true, "might-of-angels-gladius-task-force": true, "headhunter-doctrine-ironstorm-spearhead": true, "layered-ceramite-ironstorm-spearhead": true, "hurtling-targets-stormlance-task-force": true, "strike-from-the-shadows-phobos-shadow-force": true, "strike-from-the-shadows-phobos-shock-force": true, "relentless-assault-tacticus-attack-force": true, "umbral-evasion-phobos-shock-force": true},
  // Every row of the group is ported (dispatcher guard: a Godot-implemented row missing here raises).
  ported: ["storm-of-devastation-gladius-task-force", "a-worthy-death-gladius-task-force", "armour-of-contempt-gladius-task-force", "might-of-angels-gladius-task-force", "headhunter-doctrine-ironstorm-spearhead", "layered-ceramite-ironstorm-spearhead", "hurtling-targets-stormlance-task-force", "strike-from-the-shadows-phobos-shadow-force", "strike-from-the-shadows-phobos-shock-force", "relentless-assault-tacticus-attack-force", "umbral-evasion-phobos-shock-force"],
  aiKind: {"storm-of-devastation-gladius-task-force": "offensive", "a-worthy-death-gladius-task-force": "defensive", "armour-of-contempt-gladius-task-force": "defensive", "might-of-angels-gladius-task-force": "offensive", "headhunter-doctrine-ironstorm-spearhead": "offensive", "layered-ceramite-ironstorm-spearhead": "defensive", "hurtling-targets-stormlance-task-force": "defensive", "strike-from-the-shadows-phobos-shadow-force": "offensive", "strike-from-the-shadows-phobos-shock-force": "offensive", "relentless-assault-tacticus-attack-force": "offensive", "umbral-evasion-phobos-shock-force": "defensive"},
};

/** SMCodexACombat.gd:104-105 (A WORTHY DEATH Fight On Death mode). */
export const FOD_MODE_WORTHY = 'sm11e_worthy_death';
export const WORTHY_PASS = 4;
