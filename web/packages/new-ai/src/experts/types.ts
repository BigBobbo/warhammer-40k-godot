// The contract every expert follows (design section 2). An expert looks at the battle and suggests
// options; the judge says how good each is; the brain commits one step. Experts never call each other.
import type { Decision } from '@w40k/net';
import type { World } from '../facts/world.ts';
import type { Judge } from '../judge/index.ts';
import type { PlacementTool } from '../placement/index.ts';
import type { Dict, Seat } from '../position.ts';
import type { Rules } from '../rules.ts';

/** One way things could turn out. */
export interface Outcome {
  readonly p: number;
  readonly world: World;
  /** Win chance the picture does not show yet (say, shooting still to come). */
  readonly bonus?: number;
}

export interface Option {
  /** The expert that suggests it. */
  readonly by: string;
  readonly label: string;
  /** The unit it is about, where that matters for the order of things. */
  readonly unit?: string;
  /** The engine actions that carry it out, in order. A rough option (with `finish`) may leave them empty. */
  readonly actions: readonly Dict[];
  readonly outcomes: readonly Outcome[];
  /** Turns a rough idea into exact, placed models; null when it does not fit after all. */
  readonly finish?: () => Option | null;
}

/** What an expert may look at. Nothing here holds the real game: `rules` is a private, redacted copy. */
export interface Look {
  readonly seat: Seat;
  readonly world: World;
  readonly rules: Rules;
  readonly judge: Judge;
  readonly place: PlacementTool;
  /** What the engine offers this seat now. */
  readonly offers: readonly Dict[];
  /** How many times its usual number of ideas the expert should come up with (1: as in the game people play). */
  readonly wide: number;
  /** The AI's own dice, for choices that should not be predictable (assumption A2). */
  readonly random: () => number;
}

export interface Expert {
  readonly name: string;
  /** Options for this seat's next step. */
  suggest(look: Look): Option[];
  /** Options to answer a question the game asks mid-action, or [] to leave it to the default answer. */
  answer?(look: Look, d: Decision): Option[];
  /** Questions it wants whatever the phase (Fire Overwatch, say, is asked in the enemy's Movement phase, 15.08). Without it the phase decides. */
  claims?(d: Decision, w: World): boolean;
}

export interface ExpertTeam {
  readonly setup: Expert;
  readonly command: Expert;
  readonly movement: Expert;
  readonly shooting: Expert;
  readonly charge: Expert;
  readonly fight: Expert;
}
