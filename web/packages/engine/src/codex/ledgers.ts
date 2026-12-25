// Codex per-phase ledgers (checklist 3.1; port-inventory §5.2 "Codex per-phase
// ledgers (statics)"). Godot keeps these in static script variables, outside
// GameState and outside every save; here they live in state.phase_state.codex
// (typed in phases/state.ts CodexPhaseLedgers, outside the hashed view) and are
// written only through diffs:
//
//   magna_used          CustodesDetachments.gd:152  Magna Imperator: one hit / one wound
//                       re-roll per Attached unit per phase; cleared by on_phase_end (:1203)
//   orb_hits            CustodesEnhancements.gd:1092  Auriferous Orb hit tally (head|stamp ->
//                       [target heads]); cleared by on_phase_end (:1225)
//   machine_spirit_used SMAbilitiesA.gd:867  key "head|phase_key|kind" (per phase by its key)
//   reroll_one_used     SMDetachmentsA.gd:166  key "head|phase_stamp|kind|src" (per phase by its key)
//   snare_settled /     SMCodexACommand.gd:77-79  MORTIS SNARES movement baseline (positions
//   snare_action_type   after the last settled action; Godot's `_snare_state` identity check
//                       becomes "the baseline is in this state's phase_state")
//
// Lifetime: as in Godot. Nothing resets phase_state.codex wholesale; the
// Custodes on_phase_end hooks clear magna_used / orb_hits (custodes/), the SM
// ledgers keep growing with phase-stamped keys, and the MORTIS SNARES baseline
// is replaced by each settled action. One difference is deliberate: Godot's
// statics survive a load and are shared by every game in the process (§5.1);
// here they belong to the state (a loaded save starts with what it holds).

import type { Change } from '../core/diff.ts';
import type { CodexPhaseLedgers } from '../phases/state.ts';
import type { Vec2 } from '../phases/state-types.ts';

export type LedgerName = 'magna_used' | 'orb_hits' | 'machine_spirit_used' | 'reroll_one_used';

type Dict = { [key: string]: any };

const LEDGER_ROOT = 'phase_state.codex';

/** The live ledgers (read-only view; empty ledgers when phase_state has none yet). */
export function codexLedgers(state: Dict): CodexPhaseLedgers {
  const c = state?.phase_state?.codex;
  return {
    magna_used: c?.magna_used ?? {},
    orb_hits: c?.orb_hits ?? {},
    machine_spirit_used: c?.machine_spirit_used ?? {},
    reroll_one_used: c?.reroll_one_used ?? {},
    snare_settled: c?.snare_settled ?? {},
    snare_action_type: c?.snare_action_type ?? '',
  };
}

/** A ledger key must be one path segment (no '.'): every Godot key here is "a|b|c". */
function seg(key: string): string {
  if (key.includes('.')) throw new Error(`codex ledger key "${key}" contains '.'`);
  return key;
}

/** Diffs that create phase_state.codex when a state has none (loaded saves, bare tests). */
function ensureRoot(state: Dict): Change[] {
  if (state?.phase_state?.codex !== undefined) return [];
  const empty: CodexPhaseLedgers = { magna_used: {}, orb_hits: {}, machine_spirit_used: {}, reroll_one_used: {}, snare_settled: {}, snare_action_type: '' };
  return [{ op: 'set', path: LEDGER_ROOT, value: empty } as Change];
}

/** `ledger.has(key)`. */
export function ledgerHas(state: Dict, ledger: LedgerName, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(codexLedgers(state)[ledger], key);
}

/** `ledger[key] = value` as diffs (default true: the "used" ledgers). */
export function ledgerSetDiffs(state: Dict, ledger: LedgerName, key: string, value: unknown = true): Change[] {
  return [...ensureRoot(state), { op: 'set', path: `${LEDGER_ROOT}.${ledger}.${seg(key)}`, value } as Change];
}

/** `ledger.clear()` as diffs (nothing when already empty). */
export function ledgerClearDiffs(state: Dict, ledger: LedgerName): Change[] {
  if (Object.keys(codexLedgers(state)[ledger]).length === 0) return [];
  return [...ensureRoot(state), { op: 'set', path: `${LEDGER_ROOT}.${ledger}`, value: {} } as Change];
}

/** CustodesEnhancements.note_orb_hits: append `targetHead` to ledger[key] once. */
export function orbHitsAppendDiffs(state: Dict, key: string, targetHead: string): Change[] {
  const arr: string[] = [...(codexLedgers(state).orb_hits[key] ?? [])];
  if (arr.includes(targetHead)) return [];
  arr.push(targetHead);
  return ledgerSetDiffs(state, 'orb_hits', key, arr);
}

/** SMCodexACommand MORTIS SNARES: store a new movement baseline. */
export function snareBaselineDiffs(state: Dict, settled: { [unitModel: string]: Vec2 }, actionType: string): Change[] {
  return [
    ...ensureRoot(state),
    { op: 'set', path: `${LEDGER_ROOT}.snare_settled`, value: settled } as Change,
    { op: 'set', path: `${LEDGER_ROOT}.snare_action_type`, value: actionType } as Change,
  ];
}
