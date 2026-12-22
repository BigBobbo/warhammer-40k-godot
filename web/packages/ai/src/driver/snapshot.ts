// GameState.create_snapshot() for the driver (AI4 perf). Godot hands every
// decision a deep copy of the state; copying the whole state per action was
// ~23% of a full AI game (structuredClone + GC). Modes:
//   clone  structuredClone, as Godot (reference behaviour)
//   view   the live state itself (no copy) — equivalent to `clone` as long as
//          no AI code writes into a snapshot and no snapshot is read after the
//          state changed (a later submit). `check` proves both on a run.
//   check  a guard view for tests: a deep Proxy over the live state that throws
//          SnapshotViolation on any write, and on any read once the driver's
//          state epoch moved on (the snapshot would have gone stale vs a copy).
//          structuredClone of a guarded value is routed through unwrap().

export type SnapshotMode = 'clone' | 'view' | 'check';

type Obj = { [k: string]: unknown };

export class SnapshotViolation extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'SnapshotViolation';
  }
}

const TARGET = Symbol('snapshot-target');

/** The raw value behind a guarded snapshot value (deep), for structuredClone / JSON in check mode. */
export function unwrap(v: unknown): unknown {
  if (v === null || typeof v !== 'object') return v;
  const t = (v as { [TARGET]?: unknown })[TARGET];
  const raw = (t ?? v) as Obj | unknown[];
  if (Array.isArray(raw)) return raw.map(unwrap);
  if (Object.getPrototypeOf(raw) !== Object.prototype && Object.getPrototypeOf(raw) !== null) return raw;
  const out: Obj = {};
  for (const k of Object.keys(raw)) out[k] = unwrap((raw as Obj)[k]);
  return out;
}

/** A guarded deep view of `root`, valid while `epoch()` returns `at`. */
export function guardedView(root: object, epoch: () => number, at: number, label = 'snapshot'): Obj {
  const cache = new WeakMap<object, object>();
  const wrap = (target: object, path: string): object => {
    const hit = cache.get(target);
    if (hit !== undefined) return hit;
    const check = (what: string): void => {
      if (epoch() !== at) throw new SnapshotViolation(`${label}: ${what} ${path} after the state changed (a copy would have kept the old value)`);
    };
    const p = new Proxy(target, {
      get(t, k, r) {
        if (k === TARGET) return t;
        check('read of');
        const v = Reflect.get(t, k, r);
        if (v !== null && typeof v === 'object') {
          const proto = Object.getPrototypeOf(v);
          if (Array.isArray(v) || proto === Object.prototype || proto === null) return wrap(v, `${path}.${String(k)}`);
        }
        return v;
      },
      has(t, k) {
        check('`in` on');
        return Reflect.has(t, k);
      },
      ownKeys(t) {
        check('keys of');
        return Reflect.ownKeys(t);
      },
      getOwnPropertyDescriptor(t, k) {
        check('descriptor of');
        return Reflect.getOwnPropertyDescriptor(t, k);
      },
      set(_t, k) {
        throw new SnapshotViolation(`${label}: write to ${path}.${String(k)} (the AI mutated its snapshot)`);
      },
      deleteProperty(_t, k) {
        throw new SnapshotViolation(`${label}: delete of ${path}.${String(k)} (the AI mutated its snapshot)`);
      },
      defineProperty(_t, k) {
        throw new SnapshotViolation(`${label}: defineProperty ${path}.${String(k)} (the AI mutated its snapshot)`);
      },
    });
    cache.set(target, p);
    return p;
  };
  return wrap(root, 'state') as Obj;
}

let patched = false;
/** check mode: structuredClone must see raw values (a Proxy is not cloneable). Idempotent. */
export function patchStructuredCloneForGuards(): void {
  if (patched) return;
  patched = true;
  const orig = globalThis.structuredClone;
  globalThis.structuredClone = ((v: unknown, o?: StructuredSerializeOptions) => orig(unwrap(v), o)) as typeof structuredClone;
}
