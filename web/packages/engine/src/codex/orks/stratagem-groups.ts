// Codex: Orks (11e) stratagem groups: Godot's registry constants of each
// group script (transcribed; OrkCodex11e._groups() order). The groups' rule
// functions (eligible_targets / validate / apply / clear / ...) are ported
// with the Ork stratagems (checklist 3.2); until then the dispatcher reports
// them as unported.

import type { CodexStratagemGroup } from '../dispatcher.ts';

/** scripts/stratagems/ork_codex/OrkCodexFight.gd:45 IDS / IMPLEMENTED / AI_KIND. */
export const orkCodexFight: CodexStratagemGroup = {
  name: "OrkCodexFight",
  ids: ["hit-em-harder-war-horde", "mow-em-down-war-horde", "unbridled-carnage-green-tide", "armed-to-da-teef-bully-boyz", "orks-is-never-beaten-war-horde", "too-arrogant-to-die-bully-boyz", "crazed-rampage-dread-mob", "keep-it-runnin-blitz-brigade", "instinctive-hunters-da-big-hunt"],
  implemented: { "hit-em-harder-war-horde": true, "mow-em-down-war-horde": true, "unbridled-carnage-green-tide": true, "armed-to-da-teef-bully-boyz": true, "orks-is-never-beaten-war-horde": true, "too-arrogant-to-die-bully-boyz": true, "crazed-rampage-dread-mob": true, "keep-it-runnin-blitz-brigade": true, "instinctive-hunters-da-big-hunt": true },
  aiKind: { "hit-em-harder-war-horde": "offensive", "mow-em-down-war-horde": "offensive", "unbridled-carnage-green-tide": "offensive", "armed-to-da-teef-bully-boyz": "offensive", "orks-is-never-beaten-war-horde": "defensive", "too-arrogant-to-die-bully-boyz": "defensive", "crazed-rampage-dread-mob": "defensive", "keep-it-runnin-blitz-brigade": "utility", "instinctive-hunters-da-big-hunt": "utility" },
};

/** scripts/stratagems/ork_codex/OrkCodexShooting.gd:46 IDS / IMPLEMENTED / AI_KIND. */
export const orkCodexShooting: CodexStratagemGroup = {
  name: "OrkCodexShooting",
  ids: ["close-range-dakka-war-horde", "vindictive-artillerists-madcap-meks", "drive-by-bustin-wreckas", "kustom-dakka-shoota-boyz", "glowin-dakka-shoota-boyz", "never-enough-dakka-shoota-boyz", "long-uncontrolled-bursts-flyboyz", "dakkastorm-kult-of-speed"],
  implemented: { "close-range-dakka-war-horde": true, "vindictive-artillerists-madcap-meks": true, "drive-by-bustin-wreckas": true, "kustom-dakka-shoota-boyz": true, "glowin-dakka-shoota-boyz": true, "never-enough-dakka-shoota-boyz": true, "long-uncontrolled-bursts-flyboyz": true, "dakkastorm-kult-of-speed": true },
  aiKind: { "close-range-dakka-war-horde": "offensive", "vindictive-artillerists-madcap-meks": "offensive", "drive-by-bustin-wreckas": "offensive", "kustom-dakka-shoota-boyz": "offensive", "glowin-dakka-shoota-boyz": "offensive", "never-enough-dakka-shoota-boyz": "offensive", "long-uncontrolled-bursts-flyboyz": "offensive", "dakkastorm-kult-of-speed": "offensive" },
};

/** scripts/stratagems/ork_codex/OrkCodexShootingReactive.gd:48 IDS / IMPLEMENTED / AI_KIND. */
export const orkCodexShootingReactive: CodexStratagemGroup = {
  name: "OrkCodexShootingReactive",
  ids: ["grab-it-wreckas", "grot-shields-runt-swarm", "hulking-brutes-bully-boyz", "speediest-freeks-kult-of-speed", "gun-crazy-show-offs-wreckas", "goaded-into-action-da-big-hunt"],
  implemented: { "grab-it-wreckas": true, "grot-shields-runt-swarm": true, "hulking-brutes-bully-boyz": true, "speediest-freeks-kult-of-speed": true, "gun-crazy-show-offs-wreckas": true, "goaded-into-action-da-big-hunt": true },
  aiKind: { "grab-it-wreckas": "utility", "grot-shields-runt-swarm": "defensive", "hulking-brutes-bully-boyz": "defensive", "speediest-freeks-kult-of-speed": "defensive", "gun-crazy-show-offs-wreckas": "utility", "goaded-into-action-da-big-hunt": "utility" },
};

/** scripts/stratagems/ork_codex/OrkCodexMovement.gd:59 IDS / IMPLEMENTED / AI_KIND. */
export const orkCodexMovement: CodexStratagemGroup = {
  name: "OrkCodexMovement",
  ids: ["fungus-fuel-injection-war-horde", "ere-we-go-green-tide", "stomping-juggernaut-dread-mob", "mind-mostly-on-the-mission-taktikal-brigade", "dubious-restraint-taktikal-brigade", "readied-brawlers-blitz-brigade", "scarper-runt-swarm", "whirligig-evasion-flyboyz", "where-dya-fink-youre-going-da-big-hunt", "while-their-backs-are-turned-taktikal-brigade", "dread-power-dread-mob", "delicious-eating-squigs-kult-of-speed"],
  implemented: { "fungus-fuel-injection-war-horde": true, "ere-we-go-green-tide": true, "stomping-juggernaut-dread-mob": true, "mind-mostly-on-the-mission-taktikal-brigade": true, "dubious-restraint-taktikal-brigade": true, "readied-brawlers-blitz-brigade": true, "scarper-runt-swarm": true, "whirligig-evasion-flyboyz": true, "where-dya-fink-youre-going-da-big-hunt": true, "while-their-backs-are-turned-taktikal-brigade": true, "dread-power-dread-mob": true, "delicious-eating-squigs-kult-of-speed": true },
  aiKind: { "fungus-fuel-injection-war-horde": "utility", "ere-we-go-green-tide": "utility", "stomping-juggernaut-dread-mob": "utility", "mind-mostly-on-the-mission-taktikal-brigade": "utility", "dubious-restraint-taktikal-brigade": "utility", "readied-brawlers-blitz-brigade": "utility", "scarper-runt-swarm": "defensive", "whirligig-evasion-flyboyz": "defensive", "where-dya-fink-youre-going-da-big-hunt": "offensive", "while-their-backs-are-turned-taktikal-brigade": "utility", "dread-power-dread-mob": "utility", "delicious-eating-squigs-kult-of-speed": "utility" },
};

/** scripts/stratagems/ork_codex/OrkCodexOther.gd:35 IDS / IMPLEMENTED / AI_KIND. */
export const orkCodexOther: CodexStratagemGroup = {
  name: "OrkCodexOther",
  ids: ["mob-mentality-green-tide", "breakin-heads-war-horde", "impending-krunch-blitz-brigade", "flyin-headbutt-flyboyz", "infested-war-zone-runt-swarm"],
  implemented: { "mob-mentality-green-tide": true, "breakin-heads-war-horde": true, "impending-krunch-blitz-brigade": true, "flyin-headbutt-flyboyz": true, "infested-war-zone-runt-swarm": true },
  aiKind: { "mob-mentality-green-tide": "utility", "breakin-heads-war-horde": "utility", "impending-krunch-blitz-brigade": "utility", "flyin-headbutt-flyboyz": "utility", "infested-war-zone-runt-swarm": "utility" },
};

/** Godot's _groups() order. */
export const GROUPS: readonly CodexStratagemGroup[] = [orkCodexFight, orkCodexShooting, orkCodexShootingReactive, orkCodexMovement, orkCodexOther];
