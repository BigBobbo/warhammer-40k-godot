// @w40k/ui-kit: game UI panels rendered from engine State through engine
// queries. See model.ts for the mount contract shared with @w40k/board.
export * from './model.ts';
export * from './unit-card.ts';
export * from './log.ts';
export * from './stratagems.ts';
export * from './secondaries.ts';
export * from './phase-bar.ts';
export * from './dialogs.ts';
export { windowRequest, phaseRequests, interactionRequests, pendingRequests, confirmRequest, requestFromEvent, requestFromResult, promptHtml, mountPrompt } from './prompt.ts';
export type { DecisionRequest, PromptOption } from './prompt.ts';
export * from './hud.ts';
export * from './forms.ts';
export * from './shooting.ts';
export * from './endphase.ts';
export { registerCodexPrompts, unregisterCodexPrompts, codexPromptModules } from './codex/index.ts';
export type { CodexPromptModule } from './codex/index.ts';
import './codex/all.ts';
