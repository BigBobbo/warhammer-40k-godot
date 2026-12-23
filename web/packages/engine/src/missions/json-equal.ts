// JSON equality without the strings: jsonEqual(a, b) === (JSON.stringify(a) === JSON.stringify(b))
// for every value JSON.stringify accepts. Walks plain dicts (Object.prototype or null prototype)
// and arrays the way JSON.stringify serialises them:
//   - a dict's own enumerable string keys in Object.keys order, skipping undefined / function /
//     symbol values (so key order matters, as in the strings);
//   - an array's undefined / function / symbol elements (and holes) are null;
//   - a non-finite number is null (NaN equals null, Infinity equals null), -0 is 0;
//   - top level: undefined, a function and a symbol all serialise to undefined (equal).
// Anything else (a value with toJSON, e.g. the Godot value classes, Date; a class instance; a
// boxed primitive; a bigint, which JSON.stringify throws on) is compared by JSON.stringify of
// the two top-level values: exact, just not fast.
// Perf: SmmWork.diffs() compares the secondary-missions working copy with its start (L14 JSON
// equality on the cp3 SMM path; it was a JSON.stringify of the dump per SMM call).

const EXOTIC = Symbol('json-equal: exotic');

function absent(v: unknown): boolean {
  return v === undefined || typeof v === 'function' || typeof v === 'symbol';
}

function checkPlain(o: object): void {
  if (Array.isArray(o)) return;
  const proto = Object.getPrototypeOf(o);
  if ((proto !== Object.prototype && proto !== null) || typeof (o as { toJSON?: unknown }).toJSON === 'function') throw EXOTIC;
}

/** A primitive as JSON writes it (absent -> undefined; inArray: absent -> null). */
function prim(v: unknown, inArray: boolean): unknown {
  if (absent(v)) return inArray ? null : undefined;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'bigint') throw EXOTIC;
  return v;
}

function eq(a: unknown, b: unknown, inArray: boolean): boolean {
  const ao = a !== null && typeof a === 'object';
  const bo = b !== null && typeof b === 'object';
  if (ao) checkPlain(a as object);
  if (bo) checkPlain(b as object);
  if (!ao || !bo) return !ao && !bo && prim(a, inArray) === prim(b, inArray);
  const aa = Array.isArray(a);
  if (aa !== Array.isArray(b)) return false;
  if (aa) {
    const x = a as unknown[];
    const y = b as unknown[];
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) if (!eq(x[i], y[i], true)) return false;
    return true;
  }
  const x = a as { [k: string]: unknown };
  const y = b as { [k: string]: unknown };
  const kx = Object.keys(x);
  const ky = Object.keys(y);
  let i = 0;
  let j = 0;
  for (;;) {
    while (i < kx.length && absent(x[kx[i]])) i++;
    while (j < ky.length && absent(y[ky[j]])) j++;
    if (i === kx.length || j === ky.length) return i === kx.length && j === ky.length;
    if (kx[i] !== ky[j] || !eq(x[kx[i]], y[ky[j]], false)) return false;
    i++;
    j++;
  }
}

/** JSON.stringify(a) === JSON.stringify(b) (see the header). */
export function jsonEqual(a: unknown, b: unknown): boolean {
  try {
    return eq(a, b, false);
  } catch (e) {
    if (e !== EXOTIC) throw e;
    return JSON.stringify(a) === JSON.stringify(b);
  }
}
