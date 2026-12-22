// Codex: Orks (11e) stratagems (checklist 3.2, session Z2): the five ported
// group scripts in OrkCodex11e._groups() order, the dispatcher's hook
// implementations (StratagemManager's codex dispatch sites) and the public
// helpers the phases call.
//
// Hooks registered (source tags = the Godot function; register.ts orders
// them by HOOK_SPECS[*].impls):
//   OrkCodex11e: handles, is_implemented, validate, apply, clear,
//     eligible_targets, cp_cost_for, variant_label, allows_battle_shocked_target
//   OrkCodexFight.fod_roll_modifier
//   OrkCodexMovement: where_dya_fink_forces_desperate_escape,
//     where_dya_fink_extra_hazard, assault_disembark_candidates
// (OrkCodexMovement.transport_grants_assault_disembark is registered by
// ../index.ts.) Each implementation answers only for an Ork codex row
// (the dispatcher's `custom:ork11e` marker), returning the hook's neutral
// value otherwise, so the other codices' implementations of the same hook
// are unaffected.

import type { CodexHooks, HookEnv } from '../../hooks.ts';
import type { CodexStratagemGroup, Dict } from '../../dispatcher.ts';
import { CodexDispatcher } from '../../dispatcher.ts';
import { FIGHT_GROUP, fodRollModifier } from './fight.ts';
import { SHOOTING_GROUP } from './shooting.ts';
import { SHOOTING_REACTIVE_GROUP } from './shooting-reactive.ts';
import { MOVEMENT_GROUP, assaultDisembarkCandidates, whereDyaFinkExtraHazard, whereDyaFinkForcesDesperateEscape } from './movement.ts';
import { OTHER_GROUP } from './other.ts';

export { FIGHT_GROUP, fodRollModifier, fodRollModifierForMode, FLAG_FOD_MODE, FLAG_FOD_PENDING, FLAG_FOD_SOURCE, FOD_PASS } from './fight.ts';
export { SHOOTING_GROUP, rangedProfile } from './shooting.ts';
export { SHOOTING_REACTIVE_GROUP, objectiveRangeGapInches, gunCrazyWeaponsInRange, avgValue } from './shooting-reactive.ts';
export {
  MOVEMENT_GROUP,
  assaultDisembarkCandidates,
  controlledObjectives,
  deliciousSquigsPreview,
  deliciousSquigsTargets,
  healUnitDiffs,
  isAttachedUnit,
  isAttachedUnitEngaged,
  objectiveLabel,
  unitsEngagedWithEachOther,
  whereDyaFinkExtraHazard,
  whereDyaFinkForcesDesperateEscape,
  FLAG_ERE_WE_GO,
  FLAG_MIND_ON_MISSION,
  FLAG_MOBILE,
  FLAG_PLUS_MOVE,
  FLAG_READIED_BRAWLERS,
  FLAG_WHERE_DYA_FINK,
} from './movement.ts';
export { OTHER_GROUP } from './other.ts';

/** The ported groups in OrkCodex11e._groups() order. */
export const ORK_STRATAGEM_GROUPS: readonly CodexStratagemGroup[] = Object.freeze([FIGHT_GROUP, SHOOTING_GROUP, SHOOTING_REACTIVE_GROUP, MOVEMENT_GROUP, OTHER_GROUP]);

/** OrkCodex11e.gd with every group ported. */
export const ORK_CODEX_DISPATCHER = new CodexDispatcher({
  key: 'ork',
  label: 'Ork codex',
  script: 'OrkCodex11e',
  marker: 'custom:ork11e',
  groups: ORK_STRATAGEM_GROUPS,
  item: '3.2 Ork stratagems',
});

const D = ORK_CODEX_DISPATCHER;

/** Register the Ork stratagem hook implementations on `codex`. */
export function registerOrkStratagems(codex: CodexHooks): CodexHooks {
  codex.register('handles', (_env, strat) => D.handles(strat), 'OrkCodex11e.handles');
  codex.register('is_implemented', (_env, strat) => D.isImplemented(strat), 'OrkCodex11e.is_implemented');
  codex.register('validate', (env, strat, player, tid, ctx) => (D.handles(strat) ? (D.validate(env, strat, player, tid, ctx ?? {}) as Dict) : undefined), 'OrkCodex11e.validate');
  // `first` hook: an Array of diffs, or {diffs, followup} (design §3.2) from the owning
  // dispatcher; undefined for a row that is not an Ork codex row (never [], which would win).
  codex.register('apply', (env, strat, tid, ctx) => (D.handles(strat) ? (D.apply(env, strat, tid, ctx ?? {}) as never) : undefined), 'OrkCodex11e.apply');
  codex.register('clear', (env, strat, uid) => (D.handles(strat) ? D.clear(env, strat, uid) : []), 'OrkCodex11e.clear');
  codex.register('eligible_targets', (env, strat, player, windowId, ctx) => (D.handles(strat) ? D.eligibleTargets(env, strat, player, windowId, ctx ?? {}) : []), 'OrkCodex11e.eligible_targets');
  codex.register('cp_cost_for', (_env, strat, ctx) => (D.handles(strat) ? D.cpCostFor(strat, ctx ?? {}) : 0), 'OrkCodex11e.cp_cost_for');
  codex.register('variant_label', (_env, strat, variantId) => (D.handles(strat) ? D.variantLabel(strat, variantId) : ''), 'OrkCodex11e.variant_label');
  codex.register('allows_battle_shocked_target', (env, strat, ctx) => D.handles(strat) && D.allowsBattleShockedTarget(env, strat, ctx ?? {}), 'OrkCodex11e.allows_battle_shocked_target');
  codex.register('fod_roll_modifier', (env, unitId) => fodRollModifier(env.state, unitId), 'OrkCodexFight.fod_roll_modifier');
  codex.register('where_dya_fink_forces_desperate_escape', (env, unitId, board) => whereDyaFinkForcesDesperateEscape(env, unitId, board), 'OrkCodexMovement.where_dya_fink_forces_desperate_escape');
  codex.register('where_dya_fink_extra_hazard', (env, unitId, board) => whereDyaFinkExtraHazard(env, unitId, board), 'OrkCodexMovement.where_dya_fink_extra_hazard');
  codex.register('assault_disembark_candidates', (env, transportId) => assaultDisembarkCandidates(env.state, transportId), 'OrkCodexMovement.assault_disembark_candidates');
  return codex;
}

/** AIDecisionMaker.decide_window_stratagem helpers (Phase 4 AI calls these). */
export function orkAiKind(strat: Dict): string {
  return D.aiKind(strat);
}

export function orkAiScore(env: HookEnv, strat: Dict, player: number, targetUnitId: string, windowId: string, ctx: Dict): number {
  return D.aiScore(env, strat, player, targetUnitId, windowId, ctx);
}
