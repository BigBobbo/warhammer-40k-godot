// Godot state diffs ({op, path, value|index}) applied with exactly the semantics of
// GameState.apply_state_changes (40k/autoloads/GameState.gd), on a JSON state
// (string keys). Used by the diff-only replay of bundle format 2: every action's
// `_replay_diffs` then `unrecorded_diffs`, every phase event's `state_diffs`
// (see a bundle's `diff_spec`).
//
//   set    : walk the dot path; at a dictionary the part is a KEY (even "1"),
//            created as {} when missing; at an array an int part is an index.
//            Then set the last part (key, or in-range array index).
//   add    : walk the path (an int-looking part is an ARRAY index only; a missing
//            key stops), then append `value` if it ends on an array.
//   remove : with `index`, walk the path like add and remove array[index];
//            without, walk the parent like add and delete the last key.
// A change that cannot be applied is dropped (Godot logs and drops it too).

import type { CanonicalValue } from './canonical.ts';

type Obj = { [key: string]: CanonicalValue };
export type StateChange = { op: string; path: string; value?: CanonicalValue; index?: number };

const INT_PART = /^[+-]?\d+$/; // String.is_valid_int()

function isObj(v: unknown): v is Obj {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function clone<T>(v: T): T {
  return v !== null && typeof v === 'object' ? structuredClone(v) : v;
}

function walkStrict(cur: CanonicalValue, parts: string[], n: number): CanonicalValue | undefined {
  for (let i = 0; i < n; i++) {
    const part = parts[i];
    if (INT_PART.test(part)) {
      const ix = Number(part);
      if (Array.isArray(cur) && ix >= 0 && ix < cur.length) cur = cur[ix];
      else return undefined;
    } else if (isObj(cur) && Object.prototype.hasOwnProperty.call(cur, part)) {
      cur = cur[part];
    } else {
      return undefined;
    }
  }
  return cur;
}

/** Apply one change in place; returns false when Godot would drop it. */
export function applyStateChange(root: Obj, ch: StateChange): boolean {
  const parts = String(ch.path ?? '').split('.');
  switch (ch.op) {
    case 'set': {
      let cur: CanonicalValue = root;
      for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        if (isObj(cur)) {
          if (!Object.prototype.hasOwnProperty.call(cur, part)) cur[part] = {};
          cur = cur[part];
        } else if (Array.isArray(cur) && INT_PART.test(part) && Number(part) >= 0 && Number(part) < cur.length) {
          cur = cur[Number(part)];
        } else {
          return false;
        }
      }
      const last = parts[parts.length - 1];
      if (isObj(cur)) {
        cur[last] = clone(ch.value ?? null);
        return true;
      }
      if (Array.isArray(cur) && INT_PART.test(last) && Number(last) >= 0 && Number(last) < cur.length) {
        cur[Number(last)] = clone(ch.value ?? null);
        return true;
      }
      return false;
    }
    case 'add': {
      const cur = walkStrict(root, parts, parts.length);
      if (!Array.isArray(cur)) return false;
      cur.push(clone(ch.value ?? null));
      return true;
    }
    case 'remove': {
      if (ch.index !== undefined && ch.index !== null) {
        const cur = walkStrict(root, parts, parts.length);
        const ix = Number(ch.index);
        if (!Array.isArray(cur) || !(ix >= 0 && ix < cur.length)) return false;
        cur.splice(ix, 1);
        return true;
      }
      const cur = walkStrict(root, parts, parts.length - 1);
      const last = parts[parts.length - 1];
      if (!isObj(cur) || !Object.prototype.hasOwnProperty.call(cur, last)) return false;
      delete cur[last];
      return true;
    }
    default:
      return false;
  }
}

/** GameState.apply_state_changes: apply in order, in place. Returns how many were dropped. */
export function applyStateChanges(root: Obj, changes: readonly StateChange[]): number {
  let dropped = 0;
  for (const ch of changes) if (!applyStateChange(root, ch)) dropped++;
  return dropped;
}
