// Codex: Adeptus Custodes (11e) stratagem groups in CustodesCodex11e._groups()
// order. The groups (registry constants + rule functions) are ported in
// ./stratagems/ (checklist 3.3, session Z4); the codex test pins their
// IDS / IMPLEMENTED / AI_KIND against Godot's dump.

import type { CodexStratagemGroup } from '../dispatcher.ts';
import { custodesCodexFight } from './stratagems/fight.ts';
import { custodesCodexShooting } from './stratagems/shooting.ts';
import { custodesCodexMovement } from './stratagems/movement.ts';
import { custodesCodexOther } from './stratagems/other.ts';

export { custodesCodexFight, custodesCodexShooting, custodesCodexMovement, custodesCodexOther };

/** Godot's _groups() order. */
export const GROUPS: readonly CodexStratagemGroup[] = [custodesCodexFight, custodesCodexShooting, custodesCodexMovement, custodesCodexOther];
