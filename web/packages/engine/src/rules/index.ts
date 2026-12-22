// Rules leaf kernels (checklist 2.1). This barrel holds the dice / model-stats /
// attached / unit-abilities / thresholds share; other 2.1 modules (effects,
// modifiers, attack sequence) add their exports here.
export * from './dice.ts';
export * from './model-stats.ts';
export * from './attached.ts';
export * from './unit-abilities.ts';
export * from './thresholds-direct.ts';  // H's direct-import copy; unify with ./thresholds.ts (I, deps-injected)
