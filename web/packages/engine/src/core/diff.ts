// The action-pipeline diff format and its applier (web migration plan §2.3 rule 2).
//
// A change is {op, path, value?, index?} on a dot-path into the state, exactly
// as Godot's phases return them. This file copies the semantics of the ONE
// live applier, GameState.apply_state_changes (40k/autoloads/GameState.gd
// 1961-2087), quirks included (port-inventory core-state R1). It does NOT
// copy GameManager.apply_diff, the network/playback applier with different
// rules (errors on a missing parent, ignores "add").
//
// Ops (every op any Godot code emits or applies; grep 2026-12-21: 762 "set",
// 49 "remove", 0 "add" literals, no other op names):
//
//   set     Walk the path. At every intermediate segment: if the current value
//           is a Dictionary, the segment is a KEY (even "1", "2": dictionary
//           keys win over int-like segments) and a missing key is created as
//           {}; else if the segment is a valid int and the current value is an
//           Array with that index, step into it; else the change is DROPPED
//           (Godot push_error). Final segment: Dictionary -> key assignment;
//           Array + valid in-range int -> element assignment; else DROPPED.
//   add     Walk the WHOLE path with "array-first" rules: an int-like segment
//           must index an Array (so "players.1.x" never resolves through the
//           "1" dictionary key); any other segment must be an EXISTING
//           dictionary key. If the target is an Array, append value. Any miss
//           is a SILENT no-op.
//   remove  With an `index` field: walk the whole path (array-first, as add)
//           and remove_at(index) if the target is an Array and 0 <= index <
//           size. Without `index`: walk to the parent (array-first) and erase
//           the final key if the parent is a Dictionary that has it (an
//           int-like final key is still looked up as a dictionary key here).
//           Misses are SILENT no-ops.
//   other   Unknown op: push_error, change skipped, the batch continues.
//
// A change without `path` (or a `set` without `value`) is a GDScript runtime
// error that aborts the rest of that apply_state_changes call; the TS applier
// reports it and stops the batch the same way.
//
// Differences from Godot that cannot matter for saved/replayed games:
//   * Values are deep-copied on apply. Godot stores the diff's Dictionary or
//     Array BY REFERENCE, so code that later mutates the value in place also
//     mutates state without a diff (a hidden write that the per-action state
//     hash catches; see the diff goldens' `residual`).
//   * Godot dictionaries can hold int keys distinct from string keys; a JSON
//     state cannot, and every key here is a string.
//
// Reverse diffs (undo) are designed fresh (port-inventory C10 / core-state
// R2: Godot's GameManager reverse diffs are computed after the phase already
// applied the change and are not a usable oracle). Every successfully applied
// change yields one ReverseOp that restores the exact previous value, key
// order included, using strict key/index segments instead of dot-paths.

import { bumpStateEpoch, firstPathSegment, noteAttachWrite, noteStateWrite } from './epoch.ts';
import { GodotPackedVector2Array, GodotVector2, GodotVector3 } from '../state/schema.ts';
import { godotIsValidInt, godotToInt, hasOwn, isDict, setOwn, splitPath } from './paths.ts';

export type ChangeOp = 'set' | 'add' | 'remove';

/** One diff as Godot phases produce it. Unknown extra keys are allowed (and ignored). */
export interface Change {
  op: ChangeOp | string;
  path: string;
  value?: unknown;
  index?: number;
  [extra: string]: unknown;
}

export type Segment = string | number;

/** How to undo one applied change. Strict navigation: numbers index arrays, strings are own dictionary keys. */
export type ReverseOp =
  | { kind: 'restore'; segs: Segment[]; existed: true; value: unknown; pos: number }
  | { kind: 'restore'; segs: Segment[]; existed: false }
  | { kind: 'pop'; segs: Segment[] }
  | { kind: 'insert'; segs: Segment[]; index: number; value: unknown };

export interface DiffIssue {
  /** Position of the change in its batch. */
  at: number;
  change: unknown;
  /** dropped: Godot push_error, change skipped. aborted: runtime error, rest of the batch skipped. unknown_op. */
  kind: 'dropped' | 'aborted' | 'unknown_op';
  message: string;
}

export interface ApplyResult {
  /** Reverse ops in application order (undo applies them back to front). */
  reverse: ReverseOp[];
  /** Changes Godot would have reported with push_error (or aborted on). Silent no-ops are not issues. */
  issues: DiffIssue[];
  /** Number of changes that modified the state. */
  applied: number;
}

type Dict = { [key: string]: unknown };

/** Deep copy for state values: plain objects and arrays are copied; Vector2/3 are immutable; packed arrays are copied. */
export function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(cloneValue) as T;
  // Plain dicts first (perf: the common case; no class instance has these prototypes).
  const proto = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) {
    const src = value as Dict;
    const out: Dict = {};
    const keys = Object.keys(src);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = cloneValue(src[k]);
      if (k === '__proto__') setOwn(out, k, v);
      else out[k] = v;
    }
    return out as T;
  }
  if (value instanceof GodotVector2 || value instanceof GodotVector3) return value;
  if (value instanceof GodotPackedVector2Array) return new GodotPackedVector2Array(value.data.slice()) as T;
  return value;
}

// ------------------------------------------------------------------ owned values (perf, M3)
//
// setValue / addToArray / applyStrictOps copy every value they store
// (cloneValue): that copy is what keeps a recorded change (Tx.batches, the
// dispatch result, network sync, replay recordings) from being altered by a
// later write into the state. A producer that builds a fresh value and drops
// it can mark it `owned(v)`: the next store keeps it uncopied (one use; any
// later store of the same value copies as before).
//
// A value stored uncopied is the change record's own object, so it must never
// be written in place afterwards:
// - appliers: every walk (set / add / remove / strict ops / undo) replaces a
//   stored-uncopied ("shared") container by a one-level copy before writing
//   below it (copy on write), so applier writes never reach a record;
// - anything else (a direct `obj.k = v` on state): not allowed. Under
//   W40K_OWNED_FREEZE=1 owned values are deep-frozen when stored, so such a
//   writer throws at the write (the gate: full suites + bench roots in that mode).
// The owned value must be what cloneValue would store: plain dicts with
// Object.prototype, arrays, primitives, Godot value classes (checked in the
// freeze mode). Stored state is identical either way (values and key order).

const OWNED = new WeakSet<object>();
const SHARED = new WeakSet<object>();
const FREEZE = (globalThis as { process?: { env?: { [k: string]: string | undefined } } }).process?.env?.W40K_OWNED_FREEZE === '1';

/** Mark a freshly built value its producer drops: the next applier store keeps it uncopied (see above). */
export function owned<T>(value: T): T {
  if (value !== null && typeof value === 'object') OWNED.add(value);
  return value;
}

/** Whether the test-mode freeze gate is on (W40K_OWNED_FREEZE=1). */
export function ownedFreezeEnabled(): boolean {
  return FREEZE;
}

/** The value an applier stores: the owned value itself (once), else cloneValue(value). */
function storedValue(value: unknown): unknown {
  if (VIEW_STORE) {
    // An applied view: a copy (as before), the owned mark left for the live store.
    const c = cloneValue(value);
    if (VIEW !== null && c !== null && typeof c === 'object') VIEW.add(c);
    return c;
  }
  if (value !== null && typeof value === 'object' && OWNED.delete(value)) {
    if (FREEZE) freezeOwned(value, '');
    SHARED.add(value);
    return value;
  }
  return cloneValue(value);
}

function freezeOwned(v: unknown, at: string): void {
  if (v === null || typeof v !== 'object' || Object.isFrozen(v)) return;
  if (v instanceof GodotVector2 || v instanceof GodotVector3) return void Object.freeze(v);
  if (v instanceof GodotPackedVector2Array) {
    Object.freeze(v.data);
    return void Object.freeze(v);
  }
  if (Array.isArray(v)) {
    if (Object.getPrototypeOf(v) !== Array.prototype) throw new TypeError(`owned value at '${at}': an Array subclass (cloneValue would not store it as is)`);
    v.forEach((x, i) => freezeOwned(x, `${at}.${i}`));
    return void Object.freeze(v);
  }
  if (Object.getPrototypeOf(v) !== Object.prototype) throw new TypeError(`owned value at '${at}': not a plain dict with Object.prototype (cloneValue would store a copy of another shape)`);
  for (const k of Object.keys(v)) freezeOwned((v as Dict)[k], `${at}.${k}`);
  Object.freeze(v);
}

/** One level of a shared container, its own children marked shared in turn (copy on write). */
function unshare(v: Dict | unknown[]): Dict | unknown[] {
  if (Array.isArray(v)) {
    const out = v.slice();
    for (const x of out) if (x !== null && typeof x === 'object') SHARED.add(x);
    return out;
  }
  const out: Dict = {};
  for (const k of Object.keys(v)) {
    const x = v[k];
    if (x !== null && typeof x === 'object') SHARED.add(x);
    setOwn(out, k, x);
  }
  return out;
}

/** container[key] for a write below it: a shared dict / array is replaced by its one-level copy first. */
function writableChild(container: Dict | unknown[], key: string | number): unknown {
  const v = (container as Dict)[key as string];
  if (VIEW !== null) return viewChild(container, key, v);
  if (v === null || typeof v !== 'object' || !SHARED.has(v) || !(Array.isArray(v) || isDict(v))) return v;
  const c = unshare(v as Dict | unknown[]);
  if (Array.isArray(container)) container[key as number] = c;
  else setOwn(container, key as string, c);
  return c;
}

// ------------------------------------------------------------------ applied views (perf)
//
// appliedView(state, changes): the state after `changes` as a NEW object, equal (values and key
// order) to applyChanges(cloneValue(state), changes), for code that needs "the state once these
// diffs were applied" only to read it (Godot ran on its live GameState after
// apply_state_changes). Instead of a deep copy of the whole state, the walks copy on write: the
// root and every container a change writes below are copied one level, every other container is
// shared with `state`. Neither `state` nor the changes are modified; stored values are copied as
// applyChanges copies them (an owned() mark is left for the live store).
//
// The view must only be read (it may be passed to appliedView again): a write into a shared
// container would reach `state`. Under W40K_OWNED_FREEZE=1 the view is the full copy,
// deep-frozen, so such a writer throws at the write (the gate: full suites + bench roots).

let VIEW: WeakSet<object> | null = null; // containers of the view being built (written in place)
let VIEW_STORE = false; // storedValue: copy, never consume an owned mark

/** container[key] for a write below it while building a view: a container not of the view is copied one level. */
function viewChild(container: Dict | unknown[], key: string | number, v: unknown): unknown {
  if (v === null || typeof v !== 'object' || VIEW === null || VIEW.has(v) || !(Array.isArray(v) || isDict(v))) return v;
  let c: Dict | unknown[];
  if (Array.isArray(v)) c = v.slice();
  else {
    const d: Dict = {};
    for (const k of Object.keys(v)) setOwn(d, k, v[k]);
    c = d;
  }
  VIEW.add(c);
  if (Array.isArray(container)) container[key as number] = c;
  else setOwn(container, key as string, c);
  return c;
}

/** Deep-freeze what cloneValue copied (dicts, arrays, packed arrays); values it shares (Vector2, …) are left alone. */
function freezeView(v: unknown): void {
  if (v === null || typeof v !== 'object' || Object.isFrozen(v)) return;
  if (v instanceof GodotPackedVector2Array) Object.freeze(v.data);
  else if (Array.isArray(v)) v.forEach(freezeView);
  else if (isDict(v)) for (const k of Object.keys(v)) freezeView(v[k]);
  else return;
  Object.freeze(v);
}

/** The state after `changes`, as a new read-only object sharing every unwritten container with `state` (see above). */
export function appliedView(state: Dict, changes: ReadonlyArray<unknown>): Dict {
  const prevView = VIEW;
  const prevStore = VIEW_STORE;
  VIEW_STORE = true;
  try {
    if (FREEZE) {
      VIEW = null;
      const full = cloneValue(state);
      applyChangesNow(full, changes);
      freezeView(full);
      return full;
    }
    const root: Dict = {};
    for (const k of Object.keys(state)) setOwn(root, k, state[k]);
    VIEW = new WeakSet([root]);
    applyChangesNow(root, changes);
    return root;
  } finally {
    VIEW = prevView;
    VIEW_STORE = prevStore;
  }
}

// ------------------------------------------------------------------ scratch states (perf)
//
// scratchState(state): a working copy of the state for code that applies diffs to it and reads
// them back (Godot ran such cascades on its live GameState, or on a create_snapshot copy) while
// the live state must stay as it is. It reads exactly like a deep copy, but nothing is copied up
// front: every applier write on it (applyChanges / applyReverse / applyStrictOps) copies on
// write the containers it goes through, as appliedView does, so the live state is never reached.
// A direct write (`obj.k = v`) into it is not allowed: it could reach the live state. That rules
// out code that mutates the models it is handed: the damage helpers (applyMortalWounds,
// applyDamageToUnitPool, materializeAllocation11e write current_wounds / alive in place), so a
// cascade that can reach them (the kill scan's transport destruction, mortal-wound abilities)
// needs a real copy. Under
// W40K_OWNED_FREEZE=1 the scratch is a full copy whose containers are deep-frozen and shared
// (the owned-value copy on write), so a direct writer throws at the write (the gate).

const SCRATCH = new WeakMap<object, { own: WeakSet<object> | null }>();

/** A copy-on-write working copy of `state` for applier writes and reads (see above). */
export function scratchState(state: Dict): Dict {
  const root: Dict = {};
  if (FREEZE) {
    for (const k of Object.keys(state)) {
      const c = cloneValue(state[k]);
      if (c !== null && typeof c === 'object') {
        freezeView(c);
        SHARED.add(c);
      }
      setOwn(root, k, c);
    }
    SCRATCH.set(root, { own: null });
    return root;
  }
  for (const k of Object.keys(state)) setOwn(root, k, state[k]);
  SCRATCH.set(root, { own: new WeakSet([root]) });
  return root;
}

/** Enter the scratch mode for an applier on a scratchState; returns the modes to restore. */
function enterScratch(sc: { own: WeakSet<object> | null }): [WeakSet<object> | null, boolean] {
  const prev: [WeakSet<object> | null, boolean] = [VIEW, VIEW_STORE];
  VIEW = sc.own;
  VIEW_STORE = true;
  return prev;
}

function leaveScratch(prev: [WeakSet<object> | null, boolean]): void {
  VIEW = prev[0];
  VIEW_STORE = prev[1];
}

/** Apply a batch in order, mutating `state` (GameState.apply_state_changes). */
export function applyChanges(state: Dict, changes: ReadonlyArray<unknown>): ApplyResult {
  const sc = SCRATCH.get(state);
  if (sc === undefined) return applyChangesNow(state, changes);
  const prev = enterScratch(sc);
  try {
    return applyChangesNow(state, changes);
  } finally {
    leaveScratch(prev);
  }
}

/** Undo: apply reverse ops back to front (the last applied change is undone first). */
export function applyReverse(state: Dict, reverse: ReadonlyArray<ReverseOp>): void {
  const sc = SCRATCH.get(state);
  if (sc === undefined) return applyReverseNow(state, reverse);
  const prev = enterScratch(sc);
  try {
    applyReverseNow(state, reverse);
  } finally {
    leaveScratch(prev);
  }
}

/** Apply strict ops in order (values deep-copied); returns their reverse ops. Throws if a parent is missing. */
export function applyStrictOps(state: Dict, ops: ReadonlyArray<StrictOp>): ReverseOp[] {
  const sc = SCRATCH.get(state);
  if (sc === undefined) return applyStrictOpsNow(state, ops);
  const prev = enterScratch(sc);
  try {
    return applyStrictOpsNow(state, ops);
  } finally {
    leaveScratch(prev);
  }
}

/** applyChanges without the scratch check. */
function applyChangesNow(state: Dict, changes: ReadonlyArray<unknown>): ApplyResult {
  if (changes.length > 0) bumpStateEpoch(state);
  const res: ApplyResult = { reverse: [], issues: [], applied: 0 };
  for (let i = 0; i < changes.length; i++) {
    const change = changes[i];
    if (!isDict(change)) {
      // `for change in changes: _apply_single_change(change)` with a typed
      // Dictionary parameter: a non-dictionary is a runtime error.
      res.issues.push({ at: i, change, kind: 'aborted', message: 'change is not a Dictionary' });
      break;
    }
    const op = change.op;
    if (op !== 'set' && op !== 'add' && op !== 'remove') {
      res.issues.push({ at: i, change, kind: 'unknown_op', message: `Unknown state change operation: ${op === undefined ? '' : String(op)}` });
      continue;
    }
    if (typeof change.path !== 'string') {
      res.issues.push({ at: i, change, kind: 'aborted', message: `change has no String path (${op})` });
      break;
    }
    noteStateWrite(state, firstPathSegment(change.path));
    noteAttachWrite(state, change.path);
    if (op === 'set' && !hasOwn(change, 'value')) {
      res.issues.push({ at: i, change, kind: 'aborted', message: `set without value at '${change.path}'` });
      break;
    }
    let rev: ReverseOp | null | string;
    if (op === 'set') rev = setValue(state, change.path, change.value);
    else if (op === 'add') rev = addToArray(state, change.path, change.value);
    else if (hasOwn(change, 'index')) {
      const idx = change.index;
      if (typeof idx !== 'number' && typeof idx !== 'boolean') {
        res.issues.push({ at: i, change, kind: 'aborted', message: `remove index is not a number at '${change.path}'` });
        break;
      }
      rev = removeFromArray(state, change.path, Math.trunc(Number(idx)));
    } else rev = removeProperty(state, change.path);
    if (typeof rev === 'string') res.issues.push({ at: i, change, kind: 'dropped', message: rev });
    else if (rev !== null) {
      res.reverse.push(rev);
      res.applied++;
    }
  }
  return res;
}

/**
 * Diff-only replay helper: apply a batch (applyChanges) and return how many of
 * its changes did NOT modify the state: Godot drops (push_error), silent
 * no-ops (add/remove misses) and the changes an abort skipped. A recorded
 * Godot game must replay with 0.
 */
export function applyStateChanges(state: Dict, changes: ReadonlyArray<unknown>): number {
  return changes.length - applyChanges(state, changes).applied;
}

/** _set_state_value. Returns the reverse op, or an error message (dropped). */
function setValue(state: Dict, path: string, value: unknown): ReverseOp | string {
  const parts = splitPath(path);
  let current: unknown = state;
  const segs: Segment[] = [];
  let createdAt = -1; // first segment whose dictionary was created by this set
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (isDict(current)) {
      if (!hasOwn(current, part)) {
        if (createdAt < 0) createdAt = i;
        setOwn(current, part, {});
      }
      segs.push(part);
      current = writableChild(current, part);
    } else if (godotIsValidInt(part)) {
      const index = godotToInt(part);
      if (Array.isArray(current) && index >= 0 && index < current.length) {
        segs.push(index);
        current = writableChild(current, index);
      } else {
        return `diff path '${path}' has out-of-range array index '${part}' at segment ${i} — change DROPPED`;
      }
    } else {
      return `diff path '${path}' traverses non-container at segment ${i} ('${part}') — change DROPPED`;
    }
  }
  const finalKey = parts[parts.length - 1];
  let rev: ReverseOp;
  if (isDict(current)) {
    const existed = hasOwn(current, finalKey);
    rev = existed
      ? { kind: 'restore', segs: [...segs, finalKey], existed: true, value: current[finalKey], pos: Object.keys(current).indexOf(finalKey) }
      : { kind: 'restore', segs: [...segs, finalKey], existed: false };
    setOwn(current, finalKey, storedValue(value));
  } else if (godotIsValidInt(finalKey)) {
    const index = godotToInt(finalKey);
    if (Array.isArray(current) && index >= 0 && index < current.length) {
      rev = { kind: 'restore', segs: [...segs, index], existed: true, value: current[index], pos: index };
      current[index] = storedValue(value);
    } else {
      // Godot leaves the dictionaries it created on the way.
      return `diff path '${path}' final array index out of range — change DROPPED`;
    }
  } else {
    return `diff path '${path}' cannot set key '${finalKey}' on ${typeName(current)} — change DROPPED`;
  }
  if (createdAt >= 0) return { kind: 'restore', segs: segs.slice(0, createdAt + 1), existed: false };
  return rev;
}

/** Array-first walk used by add / remove (GameState._add_to_state_array & co). */
function walkArrayFirst(state: Dict, parts: string[], segs: Segment[]): { ok: true; value: unknown } | { ok: false } {
  let current: unknown = state;
  for (const part of parts) {
    if (godotIsValidInt(part)) {
      const index = godotToInt(part);
      if (Array.isArray(current) && index >= 0 && index < current.length) {
        segs.push(index);
        current = writableChild(current, index);
      } else return { ok: false };
    } else if (isDict(current) && hasOwn(current, part)) {
      segs.push(part);
      current = writableChild(current, part);
    } else return { ok: false };
  }
  return { ok: true, value: current };
}

function addToArray(state: Dict, path: string, value: unknown): ReverseOp | null {
  const segs: Segment[] = [];
  const w = walkArrayFirst(state, splitPath(path), segs);
  if (!w.ok || !Array.isArray(w.value)) return null;
  w.value.push(storedValue(value));
  return { kind: 'pop', segs };
}

function removeFromArray(state: Dict, path: string, index: number): ReverseOp | null {
  const segs: Segment[] = [];
  const w = walkArrayFirst(state, splitPath(path), segs);
  if (!w.ok || !Array.isArray(w.value) || !(index >= 0 && index < w.value.length)) return null;
  const [removed] = w.value.splice(index, 1);
  return { kind: 'insert', segs, index, value: removed };
}

function removeProperty(state: Dict, path: string): ReverseOp | null {
  const parts = splitPath(path);
  const segs: Segment[] = [];
  const w = walkArrayFirst(state, parts.slice(0, -1), segs);
  const finalKey = parts[parts.length - 1];
  if (!w.ok || !isDict(w.value) || !hasOwn(w.value, finalKey)) return null;
  const parent = w.value;
  const rev: ReverseOp = { kind: 'restore', segs: [...segs, finalKey], existed: true, value: parent[finalKey], pos: Object.keys(parent).indexOf(finalKey) };
  delete parent[finalKey];
  return rev;
}

function typeName(v: unknown): string {
  if (v === null || v === undefined) return 'Nil';
  if (Array.isArray(v)) return 'Array';
  if (v instanceof GodotVector2) return 'Vector2';
  if (v instanceof GodotVector3) return 'Vector3';
  if (v instanceof GodotPackedVector2Array) return 'PackedVector2Array';
  if (typeof v === 'string') return 'String';
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'number') return Number.isInteger(v) ? 'int' : 'float';
  return typeof v;
}

// ------------------------------------------------------------------ undo

/** applyReverse without the scratch check. */
function applyReverseNow(state: Dict, reverse: ReadonlyArray<ReverseOp>): void {
  if (reverse.length > 0) bumpStateEpoch(state);
  for (const op of reverse) {
    noteStateWrite(state, op.segs[0]);
    noteAttachWrite(state, op.segs);
  }
  for (let i = reverse.length - 1; i >= 0; i--) applyReverseOp(state, reverse[i]);
}

function resolveStrict(state: Dict, segs: ReadonlyArray<Segment>): unknown {
  let cur: unknown = state;
  for (const s of segs) {
    if (typeof s === 'number') {
      if (!Array.isArray(cur) || s < 0 || s >= cur.length) throw new Error(`undo: index ${s} not found`);
      cur = writableChild(cur, s);
    } else {
      if (!isDict(cur) || !hasOwn(cur, s)) throw new Error(`undo: key '${s}' not found`);
      cur = writableChild(cur, s);
    }
  }
  return cur;
}

function applyReverseOp(state: Dict, op: ReverseOp): void {
  if (op.kind === 'pop') {
    const arr = resolveStrict(state, op.segs);
    if (!Array.isArray(arr) || arr.length === 0) throw new Error('undo: pop on a non-array or empty array');
    arr.pop();
    return;
  }
  if (op.kind === 'insert') {
    const arr = resolveStrict(state, op.segs);
    if (!Array.isArray(arr)) throw new Error('undo: insert on a non-array');
    arr.splice(op.index, 0, op.value);
    return;
  }
  const parent = resolveStrict(state, op.segs.slice(0, -1));
  const last = op.segs[op.segs.length - 1];
  if (typeof last === 'number') {
    if (!Array.isArray(parent)) throw new Error('undo: element restore on a non-array');
    parent[last] = op.existed ? op.value : undefined;
    return;
  }
  if (!isDict(parent)) throw new Error(`undo: key restore on a non-dictionary ('${last}')`);
  if (!op.existed) {
    delete parent[last];
    return;
  }
  // Put the key back at its old position, so dictionary iteration order is exactly as before.
  const keys = Object.keys(parent).filter((k) => k !== last);
  if (op.pos >= keys.length) {
    delete parent[last];
    setOwn(parent, last, op.value);
    return;
  }
  const tail = keys.slice(op.pos).map((k) => [k, parent[k]] as const);
  for (const [k] of tail) delete parent[k];
  delete parent[last];
  setOwn(parent, last, op.value);
  for (const [k, v] of tail) setOwn(parent, k, v);
}

// ------------------------------------------------------------------ strict segment ops

/**
 * A write addressed by key/index segments instead of a dot-path: no Godot
 * quirks (keys may contain '.', int-like dictionary keys are plain keys).
 * Used for recorded residual writes (diff goldens) and by tools; phase code
 * emits Godot-style Changes.
 */
export type StrictOp = { op: 'put'; segs: Segment[]; value: unknown } | { op: 'unset'; segs: Segment[] };

/** applyStrictOps without the scratch check. */
function applyStrictOpsNow(state: Dict, ops: ReadonlyArray<StrictOp>): ReverseOp[] {
  if (ops.length > 0) bumpStateEpoch(state);
  for (const op of ops) {
    noteStateWrite(state, op.segs[0]);
    noteAttachWrite(state, op.segs);
  }
  const out: ReverseOp[] = [];
  for (const op of ops) {
    const segs = op.segs;
    const parent = resolveStrict(state, segs.slice(0, -1));
    const last = segs[segs.length - 1];
    if (typeof last === 'number') {
      if (!Array.isArray(parent) || last < 0 || last >= parent.length) throw new Error(`strict op: index ${last} out of range`);
      if (op.op === 'unset') throw new Error('strict op: unset of an array element');
      out.push({ kind: 'restore', segs: segs.slice(), existed: true, value: parent[last], pos: last });
      parent[last] = storedValue(op.value);
      continue;
    }
    if (!isDict(parent)) throw new Error(`strict op: '${last}' on a non-dictionary`);
    const existed = hasOwn(parent, last);
    if (existed) out.push({ kind: 'restore', segs: segs.slice(), existed: true, value: parent[last], pos: Object.keys(parent).indexOf(last) });
    else out.push({ kind: 'restore', segs: segs.slice(), existed: false });
    if (op.op === 'unset') delete parent[last];
    else setOwn(parent, last, storedValue(op.value));
  }
  return out;
}
