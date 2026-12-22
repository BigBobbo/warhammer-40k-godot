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

// ---------------------------------------------------------------- live-state write check (tests)

export class LiveStateWrite extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'LiveStateWrite';
  }
}

/** The first path where `b` differs from `a` (JSON values), or '' when equal. */
export function firstDiff(a: unknown, b: unknown, path = 'state'): string {
  if (a === b) return '';
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return Number.isNaN(a) && Number.isNaN(b) ? '' : `${path}: ${JSON.stringify(a)?.slice(0, 80)} -> ${JSON.stringify(b)?.slice(0, 80)}`;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return `${path}: array/object changed`;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  for (const k of kb) if (!Object.hasOwn(a as object, k)) return `${path}.${k}: added ${JSON.stringify((b as Record<string, unknown>)[k])?.slice(0, 80)}`;
  for (const k of ka) {
    if (!Object.hasOwn(b as object, k)) return `${path}.${k}: removed`;
    const d = firstDiff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`);
    if (d !== '') return d;
  }
  return '';
}

/** Run `fn`; throw LiveStateWrite naming the first changed path if it wrote into `state`. */
export function assertNoWrites<T>(state: object, label: string, fn: () => T): T {
  const before = structuredClone(state);
  const r = fn();
  const d = firstDiff(before, state);
  if (d !== '') throw new LiveStateWrite(`${label} wrote the live state — ${d}`);
  return r;
}

/** Wrap a decider's decide() (window / in-action) with the write check. */
export function guardDecider<D extends { decide: (...a: never[]) => unknown }>(d: D, label: string, stateOf: (...a: never[]) => object): D {
  const inner = d.decide.bind(d) as (...a: never[]) => unknown;
  (d as { decide: (...a: never[]) => unknown }).decide = (...a: never[]) => assertNoWrites(stateOf(...a), label, () => inner(...a));
  return d;
}
