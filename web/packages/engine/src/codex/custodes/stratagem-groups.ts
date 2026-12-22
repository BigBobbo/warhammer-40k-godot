// Codex: Adeptus Custodes (11e) stratagem groups: Godot's registry constants
// of each group script (transcribed; CustodesCodex11e._groups() order). The
// groups' rule functions are ported with the Custodes stratagems (checklist
// 3.3); until then the dispatcher reports them as unported.

import type { CodexStratagemGroup } from '../dispatcher.ts';

/** scripts/codex/custodes/CustodesCodexFight.gd:36 IDS / IMPLEMENTED / AI_KIND. */
export const custodesCodexFight: CodexStratagemGroup = {
  name: "CustodesCodexFight",
  ids: ["anathema-blademastery-null-maiden-vigil", "duty-unto-death-auric-champions", "grim-responsibility-shadowkeepers", "shield-of-honour-guardians-of-the-throne", "avenge-the-fallen-honoured-companions", "emperors-domain-honoured-companions", "bearers-of-his-light-emissaries-imperatus", "slayers-of-nightmares-emissaries-imperatus", "indomitable-guardians-shadowkeepers", "lightning-wrath-dread-host", "honoured-interred-might-of-the-moritoi"],
  implemented: { "anathema-blademastery-null-maiden-vigil": true, "duty-unto-death-auric-champions": true, "grim-responsibility-shadowkeepers": true, "shield-of-honour-guardians-of-the-throne": true, "avenge-the-fallen-honoured-companions": true, "emperors-domain-honoured-companions": true, "bearers-of-his-light-emissaries-imperatus": true, "slayers-of-nightmares-emissaries-imperatus": true, "indomitable-guardians-shadowkeepers": true, "lightning-wrath-dread-host": true, "honoured-interred-might-of-the-moritoi": true },
  aiKind: { "anathema-blademastery-null-maiden-vigil": "offensive", "duty-unto-death-auric-champions": "defensive", "grim-responsibility-shadowkeepers": "offensive", "shield-of-honour-guardians-of-the-throne": "defensive", "avenge-the-fallen-honoured-companions": "offensive", "emperors-domain-honoured-companions": "utility", "bearers-of-his-light-emissaries-imperatus": "offensive", "slayers-of-nightmares-emissaries-imperatus": "offensive", "indomitable-guardians-shadowkeepers": "utility", "lightning-wrath-dread-host": "utility", "honoured-interred-might-of-the-moritoi": "offensive" },
};

/** scripts/codex/custodes/CustodesCodexShooting.gd:24 IDS / IMPLEMENTED / AI_KIND. */
export const custodesCodexShooting: CodexStratagemGroup = {
  name: "CustodesCodexShooting",
  ids: ["psy-chaff-volley-null-maiden-vigil", "purgation-sweep-null-maiden-vigil", "prime-target-guardians-of-the-throne", "tip-of-the-talon-aquilan-shield", "advanced-stabilisers-grav-assault-force", "inevitable-annihilation-grav-assault-force", "vigil-unending-lions-of-the-emperor", "in-auramite-clad-guardians-of-the-throne", "in-auramite-clad-emperors-chosen"],
  implemented: { "psy-chaff-volley-null-maiden-vigil": true, "purgation-sweep-null-maiden-vigil": true, "prime-target-guardians-of-the-throne": true, "tip-of-the-talon-aquilan-shield": true, "advanced-stabilisers-grav-assault-force": true, "inevitable-annihilation-grav-assault-force": true, "vigil-unending-lions-of-the-emperor": true, "in-auramite-clad-guardians-of-the-throne": true, "in-auramite-clad-emperors-chosen": true },
  aiKind: { "psy-chaff-volley-null-maiden-vigil": "offensive", "purgation-sweep-null-maiden-vigil": "offensive", "prime-target-guardians-of-the-throne": "offensive", "tip-of-the-talon-aquilan-shield": "offensive", "advanced-stabilisers-grav-assault-force": "utility", "inevitable-annihilation-grav-assault-force": "offensive", "vigil-unending-lions-of-the-emperor": "defensive", "in-auramite-clad-guardians-of-the-throne": "defensive", "in-auramite-clad-emperors-chosen": "defensive" },
};

/** scripts/codex/custodes/CustodesCodexMovement.gd:30 IDS / IMPLEMENTED / AI_KIND. */
export const custodesCodexMovement: CodexStratagemGroup = {
  name: "CustodesCodexMovement",
  ids: ["unstoppable-momentum-might-of-the-moritoi", "unceasing-onslaught-might-of-the-moritoi", "unlimited-endurance-guardians-of-the-throne", "preternatural-rapidity-dread-host", "swift-as-the-eagle-guardians-of-the-throne", "swift-as-the-eagle-honoured-companions", "at-spears-length-solar-watch", "manoeuvre-and-fire-aquilan-shield", "inexorable-solar-watch", "impenetrable-bastion-emperors-chosen", "no-escape-shadowkeepers", "rapid-reactions-aquilan-shield", "golden-light-of-the-moiraides-dread-host"],
  implemented: { "unstoppable-momentum-might-of-the-moritoi": true, "unceasing-onslaught-might-of-the-moritoi": true, "unlimited-endurance-guardians-of-the-throne": true, "preternatural-rapidity-dread-host": true, "swift-as-the-eagle-guardians-of-the-throne": true, "swift-as-the-eagle-honoured-companions": true, "at-spears-length-solar-watch": true, "manoeuvre-and-fire-aquilan-shield": true, "inexorable-solar-watch": true, "impenetrable-bastion-emperors-chosen": true, "no-escape-shadowkeepers": true, "rapid-reactions-aquilan-shield": true, "golden-light-of-the-moiraides-dread-host": true },
  aiKind: { "unstoppable-momentum-might-of-the-moritoi": "utility", "unceasing-onslaught-might-of-the-moritoi": "utility", "unlimited-endurance-guardians-of-the-throne": "utility", "preternatural-rapidity-dread-host": "utility", "swift-as-the-eagle-guardians-of-the-throne": "defensive", "swift-as-the-eagle-honoured-companions": "defensive", "at-spears-length-solar-watch": "utility", "manoeuvre-and-fire-aquilan-shield": "utility", "inexorable-solar-watch": "utility", "impenetrable-bastion-emperors-chosen": "utility", "no-escape-shadowkeepers": "utility", "rapid-reactions-aquilan-shield": "utility", "golden-light-of-the-moiraides-dread-host": "defensive" },
};

/** scripts/codex/custodes/CustodesCodexOther.gd:22 IDS / IMPLEMENTED / AI_KIND. */
export const custodesCodexOther: CodexStratagemGroup = {
  name: "CustodesCodexOther",
  ids: ["fury-of-the-emperor-lions-of-the-emperor", "unleash-the-lions-lions-of-the-emperor", "gravimetric-grenade-solar-watch", "selfless-service-emissaries-imperatus", "superhuman-focus-guardians-of-the-throne", "superhuman-focus-emperors-chosen", "victory-before-death-grav-assault-force", "gilded-champion-auric-champions"],
  implemented: { "fury-of-the-emperor-lions-of-the-emperor": true, "unleash-the-lions-lions-of-the-emperor": true, "gravimetric-grenade-solar-watch": true, "selfless-service-emissaries-imperatus": true, "superhuman-focus-guardians-of-the-throne": true, "superhuman-focus-emperors-chosen": true, "victory-before-death-grav-assault-force": true, "gilded-champion-auric-champions": true },
  aiKind: { "fury-of-the-emperor-lions-of-the-emperor": "utility", "unleash-the-lions-lions-of-the-emperor": "utility", "gravimetric-grenade-solar-watch": "defensive", "selfless-service-emissaries-imperatus": "utility", "superhuman-focus-guardians-of-the-throne": "utility", "superhuman-focus-emperors-chosen": "utility", "victory-before-death-grav-assault-force": "utility", "gilded-champion-auric-champions": "utility" },
};

/** Godot's _groups() order. */
export const GROUPS: readonly CodexStratagemGroup[] = [custodesCodexFight, custodesCodexShooting, custodesCodexMovement, custodesCodexOther];
