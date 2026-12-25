// Dot-path helpers with Godot 4.4 String semantics (GameState.gd diff paths).

/** Godot String.is_valid_int(): optional sign (only when length > 1), then ASCII digits only. */
export function godotIsValidInt(s: string): boolean {
  const len = s.length;
  if (len === 0) return false;
  let from = 0;
  if (len !== 1 && (s[0] === '+' || s[0] === '-')) from = 1;
  for (let i = from; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

/**
 * Godot String.to_int() for a string that passed godotIsValidInt.
 * Values beyond int64 clamp in Godot; any such value is far outside every
 * array, which is the only thing the diff applier uses it for.
 */
export function godotToInt(s: string): number {
  const n = Number(s);
  return Object.is(n, -0) ? 0 : n;
}

/** Godot String.split("."): never empty ("" -> [""]). */
export function splitPath(path: string): string[] {
  return path.split('.');
}

/** Object.prototype.hasOwnProperty, safe for any key. */
export function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** A plain JSON-like object (a Godot Dictionary): not an array, not a Godot value class. */
export function isDict(v: unknown): v is { [key: string]: unknown } {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** obj[key] = value as an own data property (also for "__proto__"). */
export function setOwn(obj: { [key: string]: unknown }, key: string, value: unknown): void {
  if (key === '__proto__') Object.defineProperty(obj, key, { value, writable: true, enumerable: true, configurable: true });
  else obj[key] = value;
}

/** Join path segments the way Godot diff paths are written ("units.U_A.models.0.position"). */
export function joinPath(segs: ReadonlyArray<string | number>): string {
  return segs.map(String).join('.');
}
