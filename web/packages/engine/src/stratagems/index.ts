// Stratagem framework (checklist 2.8): StratagemManager.gd 11e framework.
export * from './registry.ts';
export * from './boot.ts';
export * from './validate.ts';
export * from './apply.ts';
export * from './use.ts';
export * from './effects.ts';
export * from './offers.ts';
export { UNPORTED_STRATAGEM_RULES, stratagemRules, isAttachedUnitEngaged, inEngagementRangeShapeAware, unitsInEngagementRange, unitWithinDistanceOfUnit } from './deps.ts';
export type { StratagemRules, SnapTarget, DamageResult, StratagemRng } from './deps.ts';
export * from './core/overwatch.ts';
export * from './core/charge-fight.ts';
export * from './core/shooting-command.ts';
export { windowHeaderText, reactiveHeaderText, unitDisplayName as windowUnitDisplayName } from './window-header.ts';
