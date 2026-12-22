// @w40k/ai — port of the Godot AI (AIDecisionMaker.gd & co). See
// .llm/port-inventory/ai.md and .llm/web-migration-plan.md §4 Phase 4.
// Ported so far: params (+ generated defaults), memory, records, rng, data,
// eval/abilities, eval/damage. Phase deciders are not ported yet.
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
