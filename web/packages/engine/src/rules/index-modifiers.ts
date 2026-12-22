// Package entry "./rules-modifiers" (checklist 2.1, this session's share of
// src/rules): modifier ledger, modifier stack, hit/wound modifiers,
// thresholds, 11e attack keyword helpers, weapon stat parsing, and the narrow
// dependency interfaces (deps.ts) to the modules session H ports. Session H
// owns src/rules/index.ts ("./rules"); merge can fold this file into it.
export * as ledger from './modifier-ledger.ts';
export type { Ledger, LedgerEntry, LedgerLine } from './modifier-ledger.ts';
export * from './modifier-stack.ts';
export * from './modifiers.ts';
export * from './thresholds.ts';
export * from './attack-keywords.ts';
export * from './weapon-stats.ts';
export * from './deps.ts';
