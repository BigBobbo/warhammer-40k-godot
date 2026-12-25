// Codex: Orks (11e) (checklist 3.2, non-stratagem): every hook implementation
// of OrkEnhancements11e (enhancements.ts), OrkArmyRules11e + the Ork 11e parts
// of FactionAbilityManager (army-rules.ts), OrkAbilities11e (abilities*.ts),
// OrkDetachments11e (detachments.ts), registered on a CodexHooks registry
// (ctx.codex) — registerCodexModules puts them in Godot's per-hook call order.
// The Ork code that lives inside Godot's phases is in phases/ (functions the
// phase ports call). The Ork stratagems (OrkCodex*) are src/codex/orks/stratagems
// (session Z2); this file registers only the OrkCodexMovement helper U ported.

import type { Change } from '../../core/diff.ts';
import type { CodexHooks } from '../hooks.ts';
import { gbool, gint, gstr, inPlaceDiffs, unit, units } from '../common.ts';
import type { Dict } from '../common.ts';
import { hasId, onPhaseTransitionInPlace, orkUnported } from './abilities.ts';
import { detachmentsOf, registerOrkEnhancements } from './enhancements.ts';

import { canUsePsychic, recordPsychicUse, registerOrkArmyRules, reportPsychicBlock, useWarCry, warCryOffers } from './army-rules.ts';
import { registerOrkDetachments, setOrkDetachmentsDeps } from './detachments.ts';
import { registerOrkAbilities, registerOrkAbilitiesPhaseTransition } from './abilities-register.ts';
import { onTargetsConfirmed as enhOnTargetsConfirmed, psykerLevel as enhPsykerLevel } from './enhancements.ts';

export { onPhaseEnd as orkOnPhaseEnd, reservesPointsValue } from './detachments.ts';
export * as orkDetachments from './detachments.ts';

// OrkDetachments11e's calls into OrkArmyRules11e / OrkEnhancements11e (Godot preloads).
// CommandPhase._get_effective_leadership (Roar of Mork) is the Command phase port's (2.11): not set here.
setOrkDetachmentsDeps({
  canUsePsychic: (env, unitId, ability) => canUsePsychic(env.state, unitId, ability, (u) => enhPsykerLevel(env.state, u)),
  recordPsychicUse: (env, unitId, ability) => recordPsychicUse(env, env.state, unitId, ability, (u) => enhPsykerLevel(env.state, u)),
  reportPsychicBlock: (env, unitId, ability, reason) => reportPsychicBlock(env, unitId, ability, reason),
  warCryOffers: (env, player, windowId, ctx) => warCryOffers(env, player, windowId, ctx),
  useWarCry: (env, player) => useWarCry(env, player),
  enhOnTargetsConfirmed: (env, shooterId, assignments) => enhOnTargetsConfirmed(env, shooterId, assignments),
});

export * as orkAbilities from './abilities.ts';
export * as orkAbilitiesActivated from './abilities-activated.ts';
export * as orkAbilitiesCombat from './abilities-combat.ts';
export * as orkArmyRules from './army-rules.ts';
export * from './phases/index.ts';
export * as orkEnhancements from './enhancements.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

/** OrkAbilities11e.transport_space(unit_id, alive_models): Downtrodden Gretchin take half a space each. */
export function transportSpace(state: Dict, unitId: string, aliveModels: number): number {
  if (!hasId(state, unitId, 'downtrodden')) return aliveModels;
  let gretchin = 0;
  let other = 0;
  for (const m of unit(state, unitId).models ?? []) {
    if (!gbool(m.alive ?? true)) continue;
    const mt = gstr(m.model_type ?? m.name ?? '').toLowerCase();
    if (mt.includes('runtherd')) other += 1;
    else gretchin += 1;
  }
  return Math.ceil(gretchin / 2.0) + other;
}

/** OrkCodexMovement.transport_grants_assault_disembark: READIED BRAWLERS on the transport. */
export function transportGrantsAssaultDisembark(transport: Dict): boolean {
  return gbool(dictOr(transport.flags).ork11e_readied_brawlers ?? false);
}

/** Register the Ork implementations (source tags = the Godot function). */
export function registerOrks(codex: CodexHooks): CodexHooks {
  codex.register('transport_space', (env, unitId, alive) => transportSpace(env.state, unitId, alive), 'OrkAbilities11e.transport_space');
  codex.register('transport_grants_assault_disembark', (_env, t) => transportGrantsAssaultDisembark(t), 'OrkCodexMovement.transport_grants_assault_disembark');
  registerOrkAbilitiesPhaseTransition(codex);
  registerOrkAbilities(codex);
  registerOrkEnhancements(codex);
  registerOrkDetachments(codex);
  registerOrkArmyRules(codex);
  return codex;
}

// Taktikal Know-wotz split (ORK11E_SPLIT_UNIT, Z1): the deployment prompt's candidates (board, Z2).
export { ORK11E_SPLIT_UNIT, splitBlockReason, splitCandidates } from './split.ts';
