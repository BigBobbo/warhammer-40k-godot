// @w40k/ai — port of the Godot AI (AIDecisionMaker.gd & co). See
// .llm/port-inventory/ai.md and .llm/web-migration-plan.md §4 Phase 4.
// Ported so far: params (+ generated defaults), memory, records, rng, data,
// eval/abilities, eval/damage, the injected AiContext, eval/objectives,
// eval/strategy, plans (validate / match / consume), the setup-phase deciders
// (formations, deployment, redeployment, scout, roll-offs), decide() for those
// phases and the driver's failed-deployment chain; the Shooting phase decider,
// its stratagem use (GRENADE, proactive faction pass) and the stratagem-window /
// FIRE OVERWATCH answers (session AI1).
export * from './params.ts';
export * from './memory.ts';
export * from './records.ts';
export * from './rng.ts';
export * from './data.ts';
export { GODOT_STATICS, GODOT_AIPLAYER_FIELDS } from './memory-map.ts';
export { AI_CONSTS, AI_PARAMS } from './params.defaults.ts';
export * as abilities from './eval/abilities.ts';
export * as damage from './eval/damage.ts';
export { atan2f, atanf } from './f32math.ts';
export * from './context.ts';
export { decide, AiNotPortedError } from './decide.ts';
export * as objectives from './eval/objectives.ts';
export * as strategy from './eval/strategy.ts';
export * as plans from './plans/consume.ts';
export * as planMatch from './plans/match.ts';
export * as planValidate from './plans/validate.ts';
export * as deployment from './phases/deployment.ts';
export * as formations from './phases/formations.ts';
export * as scout from './phases/scout.ts';
export * as rolloff from './phases/rolloff.ts';
export * as deployFallback from './driver/deploy-fallback.ts';
export * as shooting from './phases/shooting.ts';
export * as shootingEval from './eval/shooting.ts';
export * as shootingStratagems from './eval/stratagems.ts';
export * as windowStratagem from './reactive/window-stratagem.ts';
export * as suggest from './suggest.ts';
export { engineRules, engineStratagems, engineHiddenTerrain } from './ports/engine-ports.ts';
export type * from './driver/interfaces.ts';
export { registerPhasePlugin, phasePlugin, registeredPhases } from './phases/registry.ts';
export { registerAll, PHASE_OWNERS } from './phases/register.ts';
export { enginePorts, stateSecondaries } from './ports/engine.ts';
export * as reactiveWindow from './reactive/window.ts';
export { AiWindowDecider } from './reactive/window-decider.ts';
export { AiDecider } from './reactive/decider.ts';
