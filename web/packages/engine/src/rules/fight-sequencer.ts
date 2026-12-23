// The 11e Fight step selection sequence (12.04-12.06; checklist 2.7):
// scripts/rules/FightSequencer.gd (400) as a pure reducer. Godot keeps the
// sequencer on a RefCounted held by FightPhase (FightPhase.gd:103), outside
// GameState, so a mid-fight save lost it. Here its six fields are plain JSON
// (FightSequencerState, `phase_state.fight.sequencer_11e`): every operation
// takes a state and returns a NEW state plus the result Godot returned; the
// input state is never mutated. `passed` is keyed by the player as a string
// ("1"/"2"), the JSON form of Godot's int keys.
//
// Codex call sites: has_fights_first (CustodesDetachments :96),
// group_fights_first (SMAbilitiesC :99), restrict_fight_candidates
// (CustodesCodex11e :189, SMCodex11e :191). The last is a FILTER chain in Godot
// (each implementation narrows the candidate list it is handed); the hook
// registry types it "concat" with neutral [] — which would empty the list — so
// it is consulted only when an implementation is registered, and then each
// implementation must return the full narrowed list. Flagged to the codex owner. GODOT DEFECT R6
// (hook registry, not a rule defect): .llm/godot-defects-copied.md.

import { str } from '../compat/format.ts';
import { truthy } from '../core/queries.ts';
import type { FightSequencerState } from '../phases/state-types.ts';
import { attachedUnitComponentIds, isAttachedCharacter } from './attached.ts';
import { unitHas } from './unit-abilities.ts';
import { alive, anyAlive, distIn, get, isEmpty, modelsOf, ownerOf, positioned, unitsOf } from './movetypes/common.ts';
import type { Dict, MoveEnv } from './movetypes/common.ts';

export type { FightSequencerState };

/** FightSequencer.UNABLE_TO_FIGHT_DISTANCE_INCHES (core rules p.74). */
export const UNABLE_TO_FIGHT_DISTANCE_INCHES = 5.0;
/** FightSequencer.FIGHT_DONE_FLAG */
export const FIGHT_DONE_FLAG = 'fight_done_turn';

export interface FightSelection {
  done: boolean;
  player: number;
  step: string;
  candidates: string[];
}

/** FightSequencer.turn_key: "<battle round>:<active player>". */
export function turnKey(board: Dict): string {
  const meta = get(board, 'meta', {});
  return `${Math.trunc(Number(get(meta, 'battle_round', 0)))}:${Math.trunc(Number(get(meta, 'active_player', 0)))}`;
}

/** A fresh sequencer (the RefCounted's field defaults). */
export function emptySequencer(): FightSequencerState {
  return { active_player: 1, picker: 1, step: 'fights_first', fought: {}, engaged_at_step_start: {}, passed: {} };
}

const clone = (s: FightSequencerState): FightSequencerState => structuredClone(s);
const other = (player: number): number => (player === 1 ? 2 : 1);
const unitAt = (board: Dict, id: string): Dict => (get(unitsOf(board), id, {}) ?? {}) as Dict;
const groupIds = (unitId: string, board: Dict): string[] => attachedUnitComponentIds(unitId, board).map((x: unknown) => str(x));

/** FightSequencer.begin: reset for a new Fight phase and take the provisional engagement snapshot. */
export function sequencerBegin(env: MoveEnv, board: Dict, activePlayer: number): FightSequencerState {
  const s = emptySequencer();
  s.active_player = activePlayer;
  s.picker = activePlayer;
  return snapshotStepStart(env, s, board);
}

/** FightSequencer.snapshot_step_start: engagement of every unit at the start of the Fight step (12.04 / 12.06). */
export function snapshotStepStart(env: MoveEnv, seq: FightSequencerState, board: Dict): FightSequencerState {
  const s = clone(seq);
  s.engaged_at_step_start = {};
  for (const unitId of Object.keys(unitsOf(board))) s.engaged_at_step_start[unitId] = env.eng.isUnitEngaged(unitId, board);
  return s;
}

/** FightSequencer.is_fights_first(unit). */
export function isFightsFirst(env: MoveEnv, unit: Dict): boolean {
  if (truthy(get(get(unit, 'flags', {}), 'fights_first', false))) return true;
  if (env.ctx.codex.any('has_fights_first', env, unit)) return true;
  if (env.ctx.codex.any('group_fights_first', env, unit)) return true;
  return unitHas(unit, 'fights first');
}

/** FightSequencer.eligible_to_fight: not fought (sequencer or this turn's stamp), alive, and engaged / engaged at step start / charged. */
export function eligibleToFight(env: MoveEnv, seq: FightSequencerState, unitId: string, board: Dict): boolean {
  if (truthy(get(seq.fought, unitId, false))) return false;
  const unit = unitAt(board, unitId);
  if (isEmpty(unit) || !anyAlive(unit)) return false;
  if (str(get(get(unit, 'flags', {}), FIGHT_DONE_FLAG, '')) === turnKey(board)) return false;
  // Godot checks engagement first; it is a pure function of the board, so the cheap reads go first.
  if (truthy(get(seq.engaged_at_step_start, unitId, false))) return true;
  if (truthy(get(get(unit, 'flags', {}), 'charged_this_turn', false))) return true;
  return env.eng.isUnitEngaged(unitId, board);
}

/**
 * Perf (not in Godot): `env` with RulesEngine.is_unit_engaged answered once per unit per board
 * object. Only for code that reads a constant board while it holds the result (a selection
 * walk, a read-only query): isUnitEngaged is a pure function of the board.
 */
export function withEngagementMemo(env: MoveEnv): MoveEnv {
  if (MEMOIZED.has(env.eng)) return env;
  const inner = env.eng;
  const memo = new Map<string, boolean>();
  let memoBoard: Dict | null = null;
  // Same keys in the same order as the wrapped deps (no shape change for their callers).
  const eng = { ...inner };
  eng.isUnitEngaged = (id: string, board: Dict): boolean => {
    if (board !== memoBoard) {
      memo.clear();
      memoBoard = board;
    }
    let v = memo.get(id);
    if (v === undefined) {
      v = inner.isUnitEngaged(id, board);
      memo.set(id, v);
    }
    return v;
  };
  MEMOIZED.add(eng);
  return { ...env, eng };
}
const MEMOIZED = new WeakSet<object>();

/** FightSequencer.group_eligible_to_fight (19.03): any component eligible. */
export function groupEligibleToFight(env: MoveEnv, seq: FightSequencerState, unitId: string, board: Dict): boolean {
  for (const id of groupIds(unitId, board)) if (eligibleToFight(env, seq, id, board)) return true;
  return false;
}

/** FightSequencer.group_is_fights_first (19.03): any component has Fights First. */
export function groupIsFightsFirst(env: MoveEnv, unitId: string, board: Dict): boolean {
  for (const id of groupIds(unitId, board)) {
    const u = unitAt(board, id);
    if (!isEmpty(u) && isFightsFirst(env, u)) return true;
  }
  return false;
}

/** FightSequencer.eligible_units(board, player, only_fights_first): board order, attached CHARACTERs skipped. */
export function eligibleUnits(env: MoveEnv, seq: FightSequencerState, board: Dict, player: number, onlyFightsFirst: boolean): string[] {
  const out: string[] = [];
  const units = unitsOf(board);
  for (const unitId of Object.keys(units)) {
    if (ownerOf(units[unitId]) !== player) continue;
    if (isAttachedCharacter(unitId, board)) continue;
    if (onlyFightsFirst && !groupIsFightsFirst(env, unitId, board)) continue;
    if (groupEligibleToFight(env, seq, unitId, board)) out.push(unitId);
  }
  return out;
}

/** FightSequencer.selectable_units: eligible units unless the player's pass stands; codex "must be next" restrictions. */
export function selectableUnits(env: MoveEnv, seq: FightSequencerState, board: Dict, player: number, onlyFightsFirst: boolean): string[] {
  if (truthy(get(seq.passed, String(player), false))) return [];
  const cands = eligibleUnits(env, seq, board, player, onlyFightsFirst);
  if (!env.ctx.codex.has('restrict_fight_candidates')) return cands;
  // A filter chain (FightSequencer.gd:189-191: Custodes, then SM): hook kind `fold` over the candidates.
  return (env.ctx.codex.fold('restrict_fight_candidates', env, player, cands) as unknown[]).map((x) => str(x));
}

/** FightSequencer.within_distance_of_enemy: any model of the Attached unit within `inches` of an alive, positioned enemy model. */
export function withinDistanceOfEnemy(unitId: string, board: Dict, inches: number): boolean {
  const units = unitsOf(board);
  const owner = ownerOf((get(units, unitId, {}) ?? {}) as Dict);
  for (const memberId of groupIds(unitId, board)) {
    for (const model of modelsOf((get(units, memberId, {}) ?? {}) as Dict)) {
      if (!alive(model) || !positioned(model)) continue;
      for (const otherId of Object.keys(units)) {
        const o = units[otherId];
        if (ownerOf(o) === owner) continue;
        for (const em of modelsOf(o)) {
          if (!alive(em) || !positioned(em)) continue;
          if (distIn(model, em) <= inches) return true;
        }
      }
    }
  }
  return false;
}

/** FightSequencer.can_pass (p.74): the player has eligible units and every one is more than 5" from all enemies. */
export function canPass(env: MoveEnv, seq: FightSequencerState, board: Dict, player: number): boolean {
  const mine = eligibleUnits(env, seq, board, player, false);
  if (mine.length === 0) return false;
  for (const unitId of mine) if (withinDistanceOfEnemy(unitId, board, UNABLE_TO_FIGHT_DISTANCE_INCHES)) return false;
  return true;
}

/** The selection walk shared by next_selection (advancing) and peek_selection (pure). */
function walk(envIn: MoveEnv, seq: FightSequencerState, board: Dict): { picker: number; step: string; sel: FightSelection } {
  const env = withEngagementMemo(envIn); // the walk reads one constant board
  let p = seq.picker;
  let s = seq.step;
  for (;;) {
    const ff = s === 'fights_first';
    const mine = selectableUnits(env, seq, board, p, ff);
    if (mine.length > 0) return { picker: p, step: s, sel: { done: false, player: p, step: s, candidates: mine } };
    const theirs = selectableUnits(env, seq, board, other(p), ff);
    if (theirs.length > 0) return { picker: other(p), step: s, sel: { done: false, player: other(p), step: s, candidates: theirs } };
    if (ff) {
      s = 'remaining';
      continue;
    }
    return { picker: p, step: s, sel: { done: true, player: 0, step: s, candidates: [] } };
  }
}

/** FightSequencer.next_selection: who selects next and from what; advances picker / step as Godot does. */
export function nextSelection(env: MoveEnv, seq: FightSequencerState, board: Dict): { state: FightSequencerState; selection: FightSelection } {
  const w = walk(env, seq, board);
  const s = clone(seq);
  s.picker = w.picker;
  s.step = w.step;
  return { state: s, selection: w.sel };
}

/** FightSequencer.peek_selection: next_selection without advancing anything. */
export function peekSelection(env: MoveEnv, seq: FightSequencerState, board: Dict): FightSelection {
  return walk(env, seq, board).sel;
}

/** FightSequencer.step_over */
export function stepOver(env: MoveEnv, seq: FightSequencerState, board: Dict): boolean {
  return peekSelection(env, seq, board).done;
}

/** FightSequencer.pass_selection: the pass stands until the opponent selects; returns whether the Fight step is over. */
export function passSelection(env: MoveEnv, seq: FightSequencerState, board: Dict, player: number): { state: FightSequencerState; done: boolean } {
  const s = clone(seq);
  s.passed[String(player)] = true;
  s.picker = other(player);
  return { state: s, done: peekSelection(env, s, board).done };
}

export interface FightTypes {
  fight_types: string[];
  fight_type: string;
}

/** FightSequencer.select_to_fight: spend the Attached unit's fight, hand over the pick, report NORMAL / OVERRUN (12.05/12.06). */
export function selectToFight(env: MoveEnv, seq: FightSequencerState, unitId: string, board: Dict): { state: FightSequencerState } & FightTypes {
  const s = clone(seq);
  for (const id of groupIds(unitId, board)) s.fought[id] = true;
  const unit = unitAt(board, unitId);
  s.picker = other(ownerOf(unit));
  delete s.passed[String(s.picker)];
  let engaged = false;
  let engagedAtStart = false;
  for (const id of groupIds(unitId, board)) {
    if (env.eng.isUnitEngaged(id, board)) engaged = true;
    if (truthy(get(s.engaged_at_step_start, id, false))) engagedAtStart = true;
  }
  const types: string[] = [];
  if (engaged) types.push('normal');
  if (!engaged || !engagedAtStart) types.push('overrun');
  return { state: s, fight_types: types, fight_type: types[0] };
}

/** FightSequencer.unselect_to_fight: clear the fought stamp, hand the pick back to the owner. */
export function unselectToFight(seq: FightSequencerState, unitId: string, board: Dict): FightSequencerState {
  const s = clone(seq);
  delete s.fought[unitId];
  const owner = ownerOf(unitAt(board, unitId));
  if (owner > 0) s.picker = owner;
  return s;
}

/** FightSequencer.has_eligible: any (non-attached-character) unit of either player still eligible. */
export function hasEligible(env: MoveEnv, seq: FightSequencerState, board: Dict): boolean {
  for (const unitId of Object.keys(unitsOf(board))) {
    if (isAttachedCharacter(unitId, board)) continue;
    if (groupEligibleToFight(env, seq, unitId, board)) return true;
  }
  return false;
}

/** FightSequencer.mark_fought(unit_id, board = {}): the unit; with a board, its whole Attached unit. */
export function markFought(seq: FightSequencerState, unitId: string, board: Dict = {}): FightSequencerState {
  const s = clone(seq);
  s.fought[unitId] = true;
  if (isEmpty(board)) return s;
  for (const id of groupIds(unitId, board)) s.fought[id] = true;
  return s;
}

/** FightSequencer.after_fight_resolved: back to Fights First when such a unit became eligible during the remaining step. */
export function afterFightResolved(env: MoveEnv, seq: FightSequencerState, board: Dict): FightSequencerState {
  if (seq.step !== 'remaining') return seq;
  if (eligibleUnits(env, seq, board, 1, true).length > 0 || eligibleUnits(env, seq, board, 2, true).length > 0) {
    const s = clone(seq);
    s.step = 'fights_first';
    return s;
  }
  return seq;
}

/** One sequencer operation, as the phase drives it. */
export type SequencerOp =
  | { op: 'begin'; active_player: number }
  | { op: 'snapshot_step_start' }
  | { op: 'next_selection' }
  | { op: 'peek_selection' }
  | { op: 'select_to_fight'; unit_id: string }
  | { op: 'unselect_to_fight'; unit_id: string }
  | { op: 'pass_selection'; player: number }
  | { op: 'mark_fought'; unit_id: string; with_board?: boolean }
  | { op: 'after_fight_resolved' }
  | { op: 'has_eligible' }
  | { op: 'can_pass'; player: number }
  | { op: 'step_over' };

/** The reducer: apply one operation to the sequencer state; `result` is what the Godot method returned (undefined for void). */
export function reduceSequencer(env: MoveEnv, seq: FightSequencerState, board: Dict, op: SequencerOp): { state: FightSequencerState; result: unknown } {
  switch (op.op) {
    case 'begin':
      return { state: sequencerBegin(env, board, op.active_player), result: undefined };
    case 'snapshot_step_start':
      return { state: snapshotStepStart(env, seq, board), result: undefined };
    case 'next_selection': {
      const r = nextSelection(env, seq, board);
      return { state: r.state, result: r.selection };
    }
    case 'peek_selection':
      return { state: seq, result: peekSelection(env, seq, board) };
    case 'select_to_fight': {
      const r = selectToFight(env, seq, op.unit_id, board);
      return { state: r.state, result: { fight_types: r.fight_types, fight_type: r.fight_type } };
    }
    case 'unselect_to_fight':
      return { state: unselectToFight(seq, op.unit_id, board), result: undefined };
    case 'pass_selection': {
      const r = passSelection(env, seq, board, op.player);
      return { state: r.state, result: r.done };
    }
    case 'mark_fought':
      return { state: markFought(seq, op.unit_id, op.with_board === false ? {} : board), result: undefined };
    case 'after_fight_resolved':
      return { state: afterFightResolved(env, seq, board), result: undefined };
    case 'has_eligible':
      return { state: seq, result: hasEligible(env, seq, board) };
    case 'can_pass':
      return { state: seq, result: canPass(env, seq, board, op.player) };
    case 'step_over':
      return { state: seq, result: stepOver(env, seq, board) };
  }
}
