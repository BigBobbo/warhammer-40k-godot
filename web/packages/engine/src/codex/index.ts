export { CodexHooks, HOOK_NAMES, HOOK_SPECS } from './hooks.ts';
export type { Dict, HookArgs, HookEnv, HookImpl, HookImplResult, HookKind, HookKinds, HookName, HookResult, HookSpec, HooksOfKind } from './hooks.ts';
export * from './common.ts';
export { CodexDispatcher, codexDispatcherFor } from './dispatcher.ts';
export type { CodexApplyResult, CodexDispatcherSpec, CodexStratagemGroup, CodexValidation } from './dispatcher.ts';
export { CUSTODES_DISPATCHER, ORK_DISPATCHER, codexDispatchers, registryDispatcher } from './stratagem-dispatchers.ts';
export * from './ledgers.ts';
export { CODEX_MODULES, registerCodexModules } from './register.ts';
export { registerOrks } from './orks/index.ts';
export * as orks from './orks/index.ts';
export { registerCustodes } from './custodes/index.ts';
export { registerAstartes } from './astartes/index.ts';
export { registerSpaceMarines } from './space_marines/index.ts';
export { hasSwCommandAction, swAiCommandAction } from './space_wolves/ai.ts';
// The free rule-card choosers AIDecisionMaker.decide_window_stratagem calls (the AI package's RULE_AI).
export { aiDecide as smDetachmentsAAiDecide } from './space_marines/detachments-a.ts';
export { aiDecide as smDetachmentsBAiDecide } from './space_marines/detachments-b.ts';
export { aiDecide as swDetachmentsAiDecide } from './space_wolves/detachments.ts';
export * as smAbilitiesC from './space_marines/abilities-c.ts';
