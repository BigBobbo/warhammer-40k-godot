// Web overrides of what Godot's lesson steps DO on the web: extra allowed actions, another done condition, another
// spotlight. What they SAY is in web-text.ts (applyWebText). An override that stands in for a missing feature names its
// row in .llm/tutorial-parity-gaps.md and is deleted when the feature lands (coordinator rule, 2026-12-24).
import type { Condition, Lesson, Step } from '@w40k/tutorial';
import type { WebAnchor } from './probes.ts';
import { applyWebText } from './web-text.ts';

export interface StepOverride {
  /** The parity-gap row (.llm/tutorial-parity-gaps.md) this override stands in for; null: no feature is missing, the web only places or names the control differently. */
  gap: number | null;
  why: string;
  /** Drop the step (the feature it teaches does not exist on the web). */
  skip?: true;
  /** Extra allowed action types (the web control sends more actions than Godot's at once). */
  allowAdd?: string[];
  /** Replaces the step's done tree. */
  done?: Condition;
  anchor?: WebAnchor;
  /** The step's checklist item ids in the order the web shows them (items not named keep their order, after these). */
  checklistOrder?: string[];
}

/** Off the board's row for a unit in the board's panel; on a phone the bar's "Choose a unit", which opens it. */
const OFF_BOARD = (unit: string): WebAnchor => ({ css: `#offboard-units button[data-unit="${unit}"], [data-uk-act="open-panel"]` });

export const OVERRIDES: { [lessonSlashStep: string]: StepOverride } = {
  't1_basics/camera': {
    gap: null,
    why: 'the web board starts as the whole table and does not pan until zoomed in (Godot pans at any zoom), so the list starts with Zoom in, as the text does',
    checklistOrder: ['zoom_in', 'pan_up', 'pan_down', 'pan_left', 'pan_right', 'zoom_out'],
  },
  't2_musterin/rotate_wagon': { gap: null, why: 'the wagon is picked under "Off the board" in the panel (Godot: the unit list)', anchor: OFF_BOARD('U_BATTLEWAGON_T') },
  't2_musterin/deploy_wagon': { gap: null, why: 'the wagon is in hand by now: the zone to drop it in is what the player looks for (Godot rings the unit list)', anchor: { css: '.uk-board-slot svg.w40k-board polygon.zone[data-player="1"]' } },
  't3_get_movin/disembark_start': { gap: null, why: 'the [Embarked] row is in the panel\'s UNITS list (Godot: the unit list); on a phone behind Choose a unit', anchor: { css: '#move-units [data-unit="U_BOYZ_T"], [data-uk-act="open-panel"]' } },
  't3_get_movin/disembark_place': { gap: null, why: 'ringing the wagon keeps the card off the spots round it (on a tablet it lay over half of them)', anchor: { unit: 'U_BATTLEWAGON_T' } },
  't4_dakka/aim_da_rest': { gap: null, why: 'the web aims the other guns with "Apply to N Remaining Weapons" under the weapon list; ringing the list scrolled the panel back up from it', anchor: { css: '#ApplyToAllButton' } },
  't4_dakka/roll_da_dice': {
    gap: null,
    why: 'the web asks first how to roll (WeaponOrderDialog) and ends with a button in the unit\'s actions (Godot: one dock from start to end)',
    anchor: { css: '.uk-prompt[data-uk-dialog="WeaponOrderDialog"], .uk-prompt[data-uk-dialog="ShootingResolutionDock"], .uk-prompt[data-uk-dialog="WoundAllocation"], .uk-prompt[data-uk-dialog="NextWeaponDialog"], #actions [data-action-type="COMPLETE_SHOOTING_FOR_UNIT"]' },
  },
  't6_krumpin/enemy_swings': {
    gap: null,
    why: 'the web save card (ui-kit WoundAllocation) answers the saves with ALLOCATE_SAVES (its auto flow) where Godot\'s sends APPLY_MELEE_SAVES: allowed here too',
    allowAdd: ['ALLOCATE_SAVES'],
  },
  't7_runnin_da_show/stratagems': {
    gap: null,
    why: 'the stratagems are always on screen on a wide window (Godot: a panel to open, which ends the step), so the step passed before the player could read it: it waits for Continue',
    done: { ack: true },
  },
};

/** A step's checklist with the items named in `order` first, in that order. */
function reorder(c: NonNullable<Step['checklist']>, order: readonly string[]): NonNullable<Step['checklist']> {
  const rank = (id: string): number => (order.includes(id) ? order.indexOf(id) : order.length);
  return { ...c, items: [...c.items].sort((a, b) => rank(a.id) - rank(b.id)) };
}

/** The lesson as the web plays it: the web's words (web-text.ts), steps skipped, allow extended, done / anchor replaced, checklist reordered. */
export function applyOverrides(lesson: Lesson, table: typeof OVERRIDES = OVERRIDES): Lesson {
  const worded = applyWebText(lesson);
  const steps: Step[] = [];
  for (const s of worded.steps) {
    const o = table[`${lesson.id}/${s.id}`];
    if (!o) { steps.push(s); continue; }
    if (o.skip) continue;
    const allow = s.allow === '*' ? '*' : [...new Set([...(s.allow ?? []), ...(o.allowAdd ?? [])])];
    steps.push({ ...s, allow, ...(o.done ? { done: o.done } : {}), ...(o.anchor ? { anchor: o.anchor } : {}), ...(o.checklistOrder && s.checklist ? { checklist: reorder(s.checklist, o.checklistOrder) } : {}) });
  }
  return { ...worded, steps };
}
