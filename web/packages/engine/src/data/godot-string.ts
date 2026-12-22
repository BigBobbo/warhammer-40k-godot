// Godot 4.4 String helpers whose JS look-alikes behave differently.
//
// - strip_edges(): removes code points <= 32 at both ends (String::strip_edges
//   compares `operator[](i) <= 32`). JS trim() also strips U+00A0, U+FEFF, ...
//   and keeps control characters < 0x09.
// - to_lower()/to_upper(): one code point to one code point (ucaps tables);
//   JS can change the length ("ß".toUpperCase() === "SS").
// - FileAccess.get_line(): ends a line at "\n" or "\0", drops every "\r".

export function stripEdges(s: string, left = true, right = true): string {
  let b = 0;
  let e = s.length;
  if (left) while (b < e && s.charCodeAt(b) <= 32) b++;
  if (right) while (e > b && s.charCodeAt(e - 1) <= 32) e--;
  return s.slice(b, e);
}

function mapChars(s: string, f: (c: string) => string): string {
  let out = '';
  for (const c of s) {
    const m = f(c);
    out += [...m].length === 1 ? m : c;
  }
  return out;
}

/** Perf (not in Godot): a bounded memo for a pure string function (cleared when full). */
function memo(fn: (s: string) => string): (s: string) => string {
  const m = new Map<string, string>();
  return (s: string): string => {
    let r = m.get(s);
    if (r === undefined) {
      r = fn(s);
      if (m.size >= 8192) m.clear();
      m.set(s, r);
    }
    return r;
  };
}

export const toLower = memo((s: string): string => mapChars(s, (c) => c.toLowerCase()));
export const toUpper = memo((s: string): string => mapChars(s, (c) => c.toUpperCase()));

/**
 * The lines FileAccess.get_line() returns while `!eof_reached()` for a file with
 * this text: every "\r" dropped, split on "\n", a final "" when the text ends
 * with "\n" (Godot's loop reads one more, empty line at EOF). A "\0" ends a
 * line like "\n" does.
 */
export function fileLines(text: string): string[] {
  return text.replace(/\r/g, '').split(/[\n\0]/);
}
