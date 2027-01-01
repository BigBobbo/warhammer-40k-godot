// Package entry "./rules" (checklist 2.1): the one barrel for the rules leaf
// kernels. Dice / model stats / Attached units / unit abilities (session H,
// direct imports) and the modifier ledger / modifier stack / hit-wound
// modifiers / thresholds / 11e attack keywords (session I, dependency-injected
// through ./deps.ts; defaultRulesDeps in ./default-deps.ts wires the real
// ports). Weapon stat parsing and keyword predicates are "./weapons".
export * from './dice.ts';
export * from './model-stats.ts';
export * from './attached.ts';
export * from './gun-copies.ts';
export * from './unit-abilities.ts';
export * as ledger from './modifier-ledger.ts';
export type { Ledger, LedgerEntry, LedgerLine } from './modifier-ledger.ts';
export * from './modifier-stack.ts';
export * from './modifiers.ts';
export * from './thresholds.ts';
export * from './attack-keywords.ts';
export * from './deps.ts';
export * from './default-deps.ts';
