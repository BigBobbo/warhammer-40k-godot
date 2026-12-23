export { CodexHooks, HOOK_NAMES, HOOK_SPECS } from './hooks.ts';
export type { Dict, HookArgs, HookEnv, HookImpl, HookImplResult, HookKind, HookKinds, HookName, HookResult, HookSpec, HooksOfKind } from './hooks.ts';
export * from './common.ts';
export { CodexDispatcher, codexDispatcherFor } from './dispatcher.ts';
export type { CodexApplyResult, CodexDispatcherSpec, CodexStratagemGroup, CodexValidation } from './dispatcher.ts';
export { CUSTODES_DISPATCHER, ORK_DISPATCHER, codexDispatchers, registryDispatcher } from './stratagem-dispatchers.ts';
// SMCodex11e / SWCodex11e (the AI's codex stratagem ai_kind / ai_score, AIDecisionMaker.decide_window_stratagem).
export { SM_DISPATCHER } from './space_marines/codex.ts';
export { SW_DISPATCHER } from './space_wolves/codex.ts';
export * from './ledgers.ts';
export { CODEX_MODULES, registerCodexModules } from './register.ts';
export { registerOrks } from './orks/index.ts';
export * as orks from './orks/index.ts';
// OrkCodexMovement.delicious_squigs_targets / _preview (Main._prompt_delicious_squigs: the S panel's revive set-up; ui-kit).
export { deliciousSquigsPreview, deliciousSquigsTargets } from './orks/stratagems/index.ts';
export { registerCustodes } from './custodes/index.ts';
export * as custodes from './custodes/index.ts';
export { registerAstartes } from './astartes/index.ts';
export { registerSpaceMarines } from './space_marines/index.ts';
export { hasSwCommandAction, swAiCommandAction } from './space_wolves/ai.ts';
export * as astartesDoctrines from './astartes/doctrines.ts';
export * as astartesCommon from './astartes/common.ts';
export { splitKind as swSplitKind, DISPLAY as SW_DISPLAY } from './space_wolves/abilities-core.ts';
// The free rule-card choosers AIDecisionMaker.decide_window_stratagem calls (the AI package's RULE_AI).
export { aiDecide as smDetachmentsAAiDecide } from './space_marines/detachments-a.ts';
export { aiDecide as smDetachmentsBAiDecide } from './space_marines/detachments-b.ts';
export { aiDecide as swDetachmentsAiDecide } from './space_wolves/detachments.ts';
// Datasheet ability-card AI scores the AI's window decider delegates to (AIDecisionMaker.gd:27032-27048).
export * as swAbilityCards from './space_wolves/abilities-cards.ts';
export * as smAbilityCardsA from './space_marines/abilities-a-cards.ts';
export * as smAbilityCardsB from './space_marines/abilities-b-cards.ts';
export * as smAbilitiesC from './space_marines/abilities-c.ts';
