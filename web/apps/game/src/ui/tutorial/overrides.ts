// Web overrides of Godot's lesson steps, ONLY where the web game truly lacks the feature a step teaches
// (coordinator rule, 2026-12-24). Every entry names its row in .llm/tutorial-parity-gaps.md (owner + status);
// when the feature lands, its overrides are deleted and Godot's step runs as written.
import type { Condition, Dict, Lesson, Step } from '@w40k/tutorial';
import type { WebAnchor } from './probes.ts';

export interface StepOverride {
  /** The parity-gap row (.llm/tutorial-parity-gaps.md) this override stands in for. */
  gap: number;
  why: string;
  /** Drop the step (the feature it teaches does not exist on the web). */
  skip?: true;
  /** Extra allowed action types (the web control sends more actions than Godot's at once). */
  allowAdd?: string[];
  /** Replaces the step's done tree. */
  done?: Condition;
  /** Prompt fields replaced (bark / kbm / touch / text and their _orky twins). */
  prompt?: Dict;
  anchor?: WebAnchor;
  hint?: Dict;
}

export const OVERRIDES: { [lessonSlashStep: string]: StepOverride } = {
  // ── T1 ──
  't1_basics/move_grots': {
    gap: 5,
    why: 'no staged move: a web drop sends BEGIN + STAGE + CONFIRM_UNIT_MOVE at once, so the confirm is allowed here and the move locks in on the drop',
    allowAdd: ['CONFIRM_UNIT_MOVE'],
    done: { any: [{ action: { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'U_GRETCHIN_T' } }, { state: 'units.U_GRETCHIN_T.flags.moved', equals: true }] },
    prompt: {
      kbm: "Click the [b]Gretchin[/b]. There are a lot of them, so hit [b]Select all[/b] under the unit — that grabs [b]every[/b] grot at once. Now drag any one of them forward and the whole squad moves together. Dropping them locks the move in.",
      kbm_orky: "Click da [b]Gretchin[/b]. Dere's loads of 'em, so hit [b]Select all[/b] under da unit — dat grabs [b]every[/b] grot at once. Now drag any one forward an' da whole lot shifts. Droppin' 'em locks da move in.",
      touch: "Tap the [b]Gretchin[/b], then [b]Select all[/b] under the unit to grab every grot. Drag any one of them forward and the whole squad moves together. Letting go locks the move in.",
      touch_orky: "Tap da [b]Gretchin[/b], then [b]Select all[/b] to grab every grot. Drag any one forward an' da whole lot shifts. Lettin' go locks it in.",
    },
    anchor: { unit: 'U_GRETCHIN_T' },
  },
  't1_basics/confirm_grots': { gap: 5, why: 'no separate End This Unit\'s Move on the web: the drop in move_grots already locked the move in', skip: true },
};

/** The lesson with its web overrides applied (steps skipped, allow extended, done / prompt / anchor replaced). */
export function applyOverrides(lesson: Lesson, table: typeof OVERRIDES = OVERRIDES): Lesson {
  const steps: Step[] = [];
  for (const s of lesson.steps) {
    const o = table[`${lesson.id}/${s.id}`];
    if (!o) { steps.push(s); continue; }
    if (o.skip) continue;
    const allow = s.allow === '*' ? '*' : [...new Set([...(s.allow ?? []), ...(o.allowAdd ?? [])])];
    steps.push({ ...s, allow, ...(o.done ? { done: o.done } : {}), ...(o.prompt ? { prompt: { ...s.prompt, ...o.prompt } } : {}), ...(o.anchor ? { anchor: o.anchor } : {}), ...(o.hint ? { hint: o.hint } : {}) });
  }
  return { ...lesson, steps };
}
