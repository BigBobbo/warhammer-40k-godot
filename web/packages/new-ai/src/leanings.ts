// What the movement expert has learned from long looks (design section 7, training loop 3; training/leanings.py): some kinds
// of move turn out better or worse than they look at first. A small table of win chance to add to such an option.

export interface Leanings {
  readonly looks: number;
  readonly games: number;
  /** No option is moved by more than this. */
  readonly most: number;
  /** By kind of move ("advance") and by kind of move for a unit ("advance Gunwagon"); both count. */
  readonly add: Readonly<Record<string, number>>;
}

const MODES = new Set(['normal', 'advance', 'fall_back', 'end']);

/** The kind of move, and the same for this unit. training/leanings.py must agree. */
export function kindsOf(label: string): [string, string] {
  const w = label.split(' ').filter((x) => !['Alpha', 'Beta', 'Gamma'].includes(x));
  return [MODES.has(w[0]!) ? w[0]! : w.at(-1)!, w.join(' ')];
}

/** The win chance to add to an option of the movement expert. */
export function createLeaning(t: Leanings): (label: string) => number {
  return (label) => {
    const [kind, whole] = kindsOf(label);
    const v = (t.add[kind] ?? 0) + (whole === kind ? 0 : t.add[whole] ?? 0);
    return Math.max(-t.most, Math.min(t.most, v));
  };
}
