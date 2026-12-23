// CustodesCommon.gd helpers that src/codex/common.ts does not cover (checklist
// 3.3): engagement (RulesEngine.check_units_in_engagement_range /
// is_unit_engaged, src/rules/engagement.ts), group distances, the enemy /
// friendly "heads", objective range (MissionManager.model_in_objective_range),
// line of sight (RulesEngine._has_los_to_target_unit) and the scratch-state
// runner Godot's "apply the diffs, then keep reading GameState" code needs.
//
// Every helper reads the state it is given (Godot: GameState.state through
// CustodesCommon.state()); nothing is global.

import { applyChanges, cloneValue } from '../../core/diff.ts';
import type { Change } from '../../core/diff.ts';
import { Tx } from '../../core/tx.ts';
import type { BatchSource } from '../../core/tx.ts';
import type { Segment, StrictOp } from '../../core/diff.ts';
import { godotIsValidInt, godotToInt, splitPath } from '../../core/paths.ts';
import type { HookEnv } from '../hooks.ts';
import { unported } from '../../phases/unported.ts';
import { modelInObjectiveRange } from '../../missions/objectiveRange.ts';
import { stateTerrainPieces } from '../../missions/util.ts';
import { checkUnitsInEngagementRange, isUnitEngaged } from '../../rules/engagement.ts';
import { createTargetingMemo, hasLosToTargetUnit } from '../../rules/visibility.ts';
import { gdFormat, str as gdStr } from '../../compat/format.ts';
import { PX_PER_INCH, attachedGroupIds, gbool, gint, gstr, hasKeyword, headId, isAlive, isOnBattlefieldPlaced, unit, unitDistanceInches, units } from '../common.ts';
import { makeShape } from '../../geometry/bases.ts';
import type { Dict } from '../common.ts';
import { gameLog as coreGameLog } from '../../core/game-log.ts';

export const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
export const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
export const arrOr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const hasKey = (o: unknown, k: string): boolean => isDict(o) && Object.prototype.hasOwnProperty.call(o, k);
export const flagsOfUnit = (u: unknown): Dict => dictOr(dictOr(u).flags);

/** CustodesCommon.log_info: the injected logger (Godot: DebugLogger). */
export function logInfo(env: HookEnv, msg: string): void {
  env.ctx.logger.info(msg);
}

/**
 * CustodesCommon.game_log(player, msg): GameEventLog.add_player_entry — the player-facing Game Log (core gameLog: a
 * game_log event for the run in progress). `line` is the debug logger line written with it, default `msg`: a port that
 * logged the entry's text (or its module's _log line beside it) keeps that debug log byte-identical.
 */
export function gameLog(env: HookEnv, player: number, msg: string, line: string = msg): void {
  coreGameLog(env.ctx, player, msg, line);
}

export function logError(env: HookEnv, msg: string): void {
  env.ctx.logger.error(msg);
}

/** Godot `"%.1f" % x` and friends. */
export { gdFormat, gdStr };

// --- engagement (CustodesCommon.gd:175-205, 272-291) ---------------------------------

/** CustodesCommon.is_engaged(unit_id) = RulesEngine.is_unit_engaged. */
export function isEngaged(state: Dict, unitId: string): boolean {
  return isUnitEngaged(unitId, state);
}

/** CustodesCommon.engaged_enemy_ids: enemy unit ids engaged with any component of `unitId`'s Attached unit (board order). */
export function engagedEnemyIds(state: Dict, unitId: string): string[] {
  const out: string[] = [];
  const all = units(state);
  const owner = gint(unit(state, unitId).owner, 0);
  for (const gid of attachedGroupIds(state, unitId)) {
    const gu = dictOr(all[gid]);
    if (Object.keys(gu).length === 0 || !isAlive(gu)) continue;
    for (const eid of Object.keys(all)) {
      const eu = dictOr(all[eid]);
      if (gint(eu.owner, 0) === owner || !isOnBattlefieldPlaced(eu) || out.includes(eid)) continue;
      if (checkUnitsInEngagementRange(gu, eu, state)) out.push(eid);
    }
  }
  return out;
}

/** CustodesCommon.group_engaged_with: any component of `aId` engaged with any component of `bId`. */
export function groupEngagedWith(state: Dict, aId: string, bId: string): boolean {
  for (const ga of attachedGroupIds(state, aId)) {
    const ua = unit(state, ga);
    if (Object.keys(ua).length === 0 || !isAlive(ua)) continue;
    for (const gb of attachedGroupIds(state, bId)) {
      const ub = unit(state, gb);
      if (Object.keys(ub).length === 0 || !isAlive(ub)) continue;
      if (checkUnitsInEngagementRange(ua, ub, state)) return true;
    }
  }
  return false;
}

// --- distances / groups (CustodesCommon.gd:236-276) --------------------------------

/** CustodesCommon.nearest_enemy_inches(u): Infinity when no enemy unit is on the battlefield. */
export function nearestEnemyInches(state: Dict, u: Dict): number {
  const owner = gint(u.owner, 0);
  let best = Infinity;
  const all = units(state);
  for (const eid of Object.keys(all)) {
    const eu = dictOr(all[eid]);
    if (gint(eu.owner, 0) === owner || !isOnBattlefieldPlaced(eu)) continue;
    best = Math.min(best, unitDistanceInches(u, eu));
  }
  return best;
}

/** Slack (px) on the box bound: the edge points are float32-rounded (geometry/bases.ts). */
const BOX_MARGIN_PX = 1.0;

/**
 * The bounding box of the centres of a unit's alive, placed models (as unitDistanceInches picks them,
 * positions as pxModelFromState reads them) and the largest base extent (centre to farthest base point:
 * circle r, oval max semi-axis, rectangle half diagonal). null when there is none or a position is not
 * a finite number (then the caller measures).
 */
function centreBox(u: Dict): { x0: number; y0: number; x1: number; y1: number; ext: number } | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, ext = 0;
  for (const m of arrOr(u.models) as Dict[]) {
    if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
    const x = Number(m.position.x ?? 0), y = Number(m.position.y ?? 0);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const s = makeShape(m as never);
    const e = s.type === 'circular' ? s.radius : s.type === 'oval' ? Math.max(s.a, s.b) : Math.hypot(s.length / 2, s.width / 2);
    if (!Number.isFinite(e)) return null;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    if (e > ext) ext = e;
  }
  return x0 === Infinity ? null : { x0, y0, x1, y1, ext };
}

/**
 * `nearestEnemyInches(state, u) <= inches` with an early exit: true at the first enemy unit on the
 * battlefield whose unitDistanceInches is <= inches (the same per-unit distances, so the same answer).
 */
export function anyEnemyWithinInches(state: Dict, u: Dict, inches: number): boolean {
  const owner = gint(u.owner, 0);
  const all = units(state);
  const ub = centreBox(u);
  const reach = inches * PX_PER_INCH + BOX_MARGIN_PX;
  for (const eid of Object.keys(all)) {
    const eu = dictOr(all[eid]);
    if (gint(eu.owner, 0) === owner || !isOnBattlefieldPlaced(eu)) continue;
    // Perf, exact: unitDistanceInches is the least distance between two base edge points; each lies within
    // its base's extent of the model's centre, so it is at least (centre boxes' gap - both largest extents).
    // When that bound is past the range the exact distance is too: skip the enemy unit without measuring.
    if (ub !== null) {
      const eb = centreBox(eu);
      if (eb !== null) {
        const gx = Math.max(0, eb.x0 - ub.x1, ub.x0 - eb.x1), gy = Math.max(0, eb.y0 - ub.y1, ub.y0 - eb.y1);
        if (Math.hypot(gx, gy) - ub.ext - eb.ext > reach) continue;
      }
    }
    const d = unitDistanceInches(u, eu);
    // NaN: Math.min would make the nearest distance NaN, and `NaN > inches` is false — in range.
    if (d <= inches || Number.isNaN(d)) return true;
  }
  return false;
}

/** CustodesCommon.group_has_keyword. */
export function groupHasKeyword(state: Dict, unitId: string, keyword: string): boolean {
  for (const gid of attachedGroupIds(state, unitId)) {
    const gu = unit(state, gid);
    if (Object.keys(gu).length > 0 && hasKeyword(gu, keyword)) return true;
  }
  return false;
}

/** CustodesCommon.group_union: every component's models merged ({owner, models, id = head}). */
export function groupUnion(state: Dict, unitId: string): Dict {
  const models: unknown[] = [];
  const owner = gint(unit(state, unitId).owner, 0);
  for (const gid of attachedGroupIds(state, unitId)) for (const m of arrOr(unit(state, gid).models)) models.push(m);
  return { owner, models, id: headId(state, unitId) };
}

/** CustodesKatah._group_union (no id field). */
export function katahGroupUnion(state: Dict, head: string): Dict {
  const models: unknown[] = [];
  const owner = gint(unit(state, head).owner, 0);
  for (const gid of attachedGroupIds(state, head)) for (const m of arrOr(unit(state, gid).models)) models.push(m);
  return { owner, models };
}

/** CustodesCommon.group_distance_inches. */
export function groupDistanceInches(state: Dict, aId: string, bId: string): number {
  return unitDistanceInches(groupUnion(state, aId), groupUnion(state, bId));
}

/** CustodesCommon.friendly_heads(player): one id per (Attached) unit on the battlefield, board order. */
export function friendlyHeads(state: Dict, player: number): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(units(state))) {
    const head = headId(state, uid);
    if (out.includes(head)) continue;
    const hu = unit(state, head);
    if (gint(hu.owner, 0) !== player || !isOnBattlefieldPlaced(hu)) continue;
    out.push(head);
  }
  return out;
}

/** CustodesCommon.enemy_heads(player). */
export function enemyHeads(state: Dict, player: number): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(units(state))) {
    const head = headId(state, uid);
    if (out.includes(head)) continue;
    const hu = unit(state, head);
    const o = gint(hu.owner, 0);
    if (o === player || o === 0 || !isOnBattlefieldPlaced(hu)) continue;
    out.push(head);
  }
  return out;
}

/** CustodesCommon.group_label (re-exported shape: "Guard + Blade Champion"). */
export { groupLabel, groupTargetEntry as targetEntry } from '../common.ts';

/** `u.attached_to != null and str(u.attached_to) != ""`. */
export function isAttachedTo(u: Dict): boolean {
  const a = u.attached_to;
  return a !== null && a !== undefined && gstr(a) !== '';
}

// --- objectives (CustodesCommon.gd:378-412) ------------------------------------------

export function objectives(state: Dict): Dict[] {
  return arrOr(dictOr(state.board).objectives) as Dict[];
}

/** MissionManager.model_in_objective_range(m, obj) (terrain-aware, the live terrain). */
export function modelInObjRange(state: Dict, m: Dict, obj: Dict): boolean {
  return modelInObjectiveRange(m, obj, stateTerrainPieces(state));
}

/** CustodesCommon.group_in_objective_range(unit_id, obj, include_dead). */
export function groupInObjectiveRange(state: Dict, unitId: string, obj: Dict, includeDead = false): boolean {
  for (const gid of attachedGroupIds(state, unitId)) {
    for (const m0 of arrOr(unit(state, gid).models)) {
      const m = dictOr(m0);
      if (m.position === null || m.position === undefined) continue;
      if (!includeDead && !gbool(m.alive ?? true)) continue;
      let probe = m;
      if (!gbool(m.alive ?? true)) probe = { ...cloneValue(m), alive: true };
      if (modelInObjRange(state, probe, obj)) return true;
    }
  }
  return false;
}

export function groupInRangeOfAnyObjective(state: Dict, unitId: string): boolean {
  for (const obj of objectives(state)) if (groupInObjectiveRange(state, unitId, obj)) return true;
  return false;
}

// --- line of sight -------------------------------------------------------------------

/** RulesEngine._has_los_to_target_unit(from, to, state) with the codex hooks (hidden gate). */
export function hasLos(env: HookEnv, state: Dict, fromId: string, toId: string): boolean {
  return hasLosToTargetUnit(fromId, toId, state, { memo: createTargetingMemo(), env: { ctx: env.ctx, state } });
}

// --- scratch state: Godot code that applies diffs and keeps reading ---------------------

/**
 * Run `fn` against a copy of `state` with a Tx over it: whatever `fn`
 * applies (tx.apply / scratch.apply) is visible to its later reads, as in
 * Godot where the codex applied its diffs to GameState mid-function. Returns
 * every applied change in order (the hook returns them; its caller applies
 * them to the real state once).
 */
export function withScratch<T>(state: Dict, fn: (scratch: Scratch) => T): { result: T; diffs: Change[] } {
  const s = new Scratch(state);
  const result = fn(s);
  return { result, diffs: s.collected() };
}

const isContainer = (v: unknown): v is Dict | unknown[] => v !== null && typeof v === 'object';

/**
 * The scratch copy is COPY-ON-WRITE (session Z3, perf: SIM tree-5 attribution, the deep copy was 0.83% of an
 * Orks-vs-Custodes game): the root is a shallow copy and every write that goes through `apply` / `tx` first copies
 * (shallowly, once) each container on its path, so the caller's state is never written and untouched subtrees are
 * shared. Every write to the scratch MUST go through `apply` / `tx` (applyChanges / applyStrictOps), never in place
 * on `scratch.state` (test/custodes-scratch-cow.test.ts freezes the source state to hold that).
 */
export class Scratch {
  readonly state: Dict;
  readonly tx: Tx;
  readonly #own: Change[][] = [];
  readonly #order: Array<{ kind: 'own'; i: number } | { kind: 'tx'; i: number }> = [];
  #txSeen = 0;
  readonly #owned = new WeakSet<object>();

  constructor(state: Dict) {
    this.state = Object.assign(Object.create(Object.getPrototypeOf(state) as object | null) as Dict, state);
    this.#owned.add(this.state);
    const own = (segs: readonly Segment[]): void => this.#ownPath(segs);
    this.tx = new (class extends Tx {
      override apply(source: BatchSource, changes: ReadonlyArray<Change> | undefined | null): void {
        for (const c of changes ?? []) if (isContainer(c) && typeof c.path === 'string') own(splitPath(c.path));
        super.apply(source, changes);
      }
      override applyStrict(source: BatchSource, ops: ReadonlyArray<StrictOp> | undefined | null): void {
        for (const op of ops ?? []) own(op.segs);
        super.applyStrict(source, ops);
      }
    })(this.state);
  }

  /** Copy (shallowly, once) every container on `segs` that the scratch still shares with the source state. */
  #ownPath(segs: readonly Segment[]): void {
    let parent: unknown = this.state;
    for (const seg of segs) {
      let key: string | number;
      if (Array.isArray(parent)) {
        const sk = String(seg);
        if (typeof seg !== 'number' && !godotIsValidInt(sk)) return;
        key = typeof seg === 'number' ? seg : godotToInt(sk);
        if (key < 0 || key >= parent.length) return;
      } else if (isContainer(parent)) {
        key = String(seg);
        if (!Object.prototype.hasOwnProperty.call(parent, key)) return;
      } else return;
      const holder = parent as Dict;
      const child: unknown = holder[key];
      if (!isContainer(child)) return;
      if (!this.#owned.has(child)) {
        const copy = Array.isArray(child) ? child.slice() : Object.assign(Object.create(Object.getPrototypeOf(child) as object | null) as Dict, child);
        this.#owned.add(copy);
        holder[key] = copy;
        parent = copy;
      } else parent = child;
    }
  }

  /** Apply changes to the copy (Common.apply_diffs). */
  apply(changes: Change[]): void {
    this.#syncTx();
    if (changes.length === 0) return;
    for (const c of changes) if (isContainer(c) && typeof c.path === 'string') this.#ownPath(splitPath(c.path));
    applyChanges(this.state, changes);
    this.#own.push(changes.slice());
    this.#order.push({ kind: 'own', i: this.#own.length - 1 });
  }

  #syncTx(): void {
    while (this.#txSeen < this.tx.batches.length) this.#order.push({ kind: 'tx', i: this.#txSeen++ });
  }

  collected(): Change[] {
    this.#syncTx();
    const out: Change[] = [];
    for (const o of this.#order) out.push(...(o.kind === 'own' ? this.#own[o.i] : this.tx.batches[o.i].changes));
    return out;
  }
}

// --- CommandPhase statics the codex calls (checklist 2.11, session Y2) -------------------

/**
 * CommandPhase._get_effective_leadership / _has_battle_shock_immunity, which
 * the Custodes forced battle-shock rolls read (Huntress' Eye, Shadowkeepers
 * Kaptaris). The Command phase (2.11) owns them: they are injected as
 * `ctx.services.CommandPhase`; without them the roll throws UnportedRuleError.
 */
export interface CommandPhaseQueries {
  _get_effective_leadership(state: Dict, unitId: string): number;
  _has_battle_shock_immunity(keywords: unknown[], abilities: unknown[]): boolean;
}

export function commandPhaseQueries(env: HookEnv): CommandPhaseQueries {
  const q = (env.ctx.services as { CommandPhase?: CommandPhaseQueries }).CommandPhase;
  if (q === undefined) return unported('2.11 Command phase (session Y2)', 'CommandPhase._get_effective_leadership / _has_battle_shock_immunity', 'inject ctx.services.CommandPhase');
  return q;
}
