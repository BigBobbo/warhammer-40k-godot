// What the experts have learned by playing (design section 7, training loop 3). In thousands of practice games every kind of
// option was made a little more or a little less attractive at random (scripts/tune.ts); training/tune.py worked out which
// of these changes win points. The result is a small table: win chance to add to a kind of option, for each army.

export interface Leanings {
  readonly games: number;
  /** Win chance to add, by keyOf(). */
  readonly add: Readonly<Record<string, number>>;
  /** How much more (0.1 = 10%) an expert's guess of what a step still leads to counts, by `army|expert`. */
  readonly bonus: Readonly<Record<string, number>>;
}

/** What the brain asks. */
export interface Lean {
  add(key: string): number;
  bonus(key: string): number;
}

const TWINS = / (Alpha|Beta|Gamma)\b/g;
/** Words after which a label only names the target. */
const VERBS = / (shoots|charges|strikes) .*$/;

/** The kind of option: the army, the expert, and the label without the target or which of several like units it is. */
export function keyOf(army: string, by: string, label: string): string {
  const l = label.replace(TWINS, '').replace(VERBS, ' $1');
  const [who, what] = l.split(': ');
  // "FIRE OVERWATCH: Gunwagon" is about the stratagem, "Telemon Heavy Dreadnought: Cleanse" about the action
  const kind = what === undefined ? l : who!.includes('Dreadnought') || /(Squad|Custodians|Gauntlets|Meganobz|Gretchin|Stormboyz|Gunwagon|Squigbuggies|Blastajet|Thraka|Valoris)/.test(who!) ? what : who!;
  return `${army}|${by}|${kind.replace(/ into .*$/, '').replace(/ obj_\w+$/, '').replace(/^discard .*/, 'discard')}`;
}

/** The same table without one expert's part: for a phase that has a trained model instead (.llm/new-ai-phase-models.md). */
export function withoutNudges(t: Leanings, by: string): Leanings {
  const rest = (x: Readonly<Record<string, number>>): Record<string, number> => Object.fromEntries(Object.entries(x).filter(([k]) => k.split('|')[1] !== by));
  return { ...t, add: rest(t.add), bonus: rest(t.bonus) };
}

export const createLeaning = (t: Leanings): Lean => ({ add: (k) => t.add[k] ?? 0, bonus: (k) => t.bonus[k] ?? 0 });
