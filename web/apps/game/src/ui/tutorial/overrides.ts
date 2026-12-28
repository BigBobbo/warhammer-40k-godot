// Web overrides of Godot's lesson steps, ONLY where the web game truly lacks the feature a step teaches
// (coordinator rule, 2026-12-24). Every entry names its row in .llm/tutorial-parity-gaps.md (owner + status);
// when the feature lands, its overrides are deleted and Godot's step runs as written.
import type { Condition, Dict, Lesson, Step } from '@w40k/tutorial';
import type { WebAnchor } from './probes.ts';

export interface StepOverride {
  /**
   * The parity-gap row (.llm/tutorial-parity-gaps.md) this override stands in for; null for wording only: the web has
   * the control under another name or in another place (no missing feature, so no gap row).
   */
  gap: number | null;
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
  /** The step's checklist item ids in the order the web shows them (items not named keep their order, after these). */
  checklistOrder?: string[];
}

export const OVERRIDES: { [lessonSlashStep: string]: StepOverride } = {
  // ── T1 ──
  't1_basics/camera': {
    gap: null,
    why: 'wording: the web board starts as the whole table and does not pan until zoomed in (Godot pans at any zoom), so the step says to zoom in first and its list starts with Zoom in',
    checklistOrder: ['zoom_in', 'pan_up', 'pan_down', 'pan_left', 'pan_right', 'zoom_out'],
    prompt: {
      kbm: "You're seeing the whole table, so [b]zoom in first[/b]: roll the mouse wheel (or tap {key:zoom_in}) until the board fills the view. Then pan around with the arrow keys (or {key:camera_pan_up} {key:camera_pan_left} {key:camera_pan_down} {key:camera_pan_right}), and zoom back out.",
      kbm_orky: "Yer seein' da whole table, so [b]zoom in first[/b]: roll da mouse wheel (or tap {key:zoom_in}) till da board fills da view. Den pan around wiv da arrow keys (or {key:camera_pan_up} {key:camera_pan_left} {key:camera_pan_down} {key:camera_pan_right}), an' zoom back out.",
      touch: "You're seeing the whole table, so [b]zoom in first[/b]: spread two fingers apart until the board fills the view. Then drag with [b]two fingers[/b] to pan — up, down, left and right — and [b]pinch[/b] to zoom back out.",
      touch_orky: "Yer seein' da whole table, so [b]zoom in first[/b]: spread two fingers apart till da board fills da view. Den drag wiv [b]two fingers[/b] to pan — up, down, left an' right — an' [b]pinch[/b] to zoom back out.",
    },
    hint: {
      kbm: "Board not moving? You're still zoomed too far out: roll the wheel (or tap {key:zoom_in}) until the board fills the view, then use the arrow keys. Stuck on one? [i]Skip Step[/i] moves on.",
      kbm_orky: "Board not budgin'? Yer zoomed too far out: roll da wheel (or tap {key:zoom_in}) till da board fills da view, den use da arrow keys. Stuck on one? [i]Skip Step[/i] moves on.",
      touch: "Board not moving? You're still zoomed too far out: spread two fingers apart until the board fills the view, then drag with two fingers. Stuck on one? [i]Skip Step[/i] moves on.",
      touch_orky: "Board not budgin'? Yer zoomed too far out: spread two fingers till da board fills da view, den drag wiv two fingers. Stuck on one? [i]Skip Step[/i] moves on.",
    },
  },
  't1_basics/open_datasheet': {
    gap: null,
    why: 'wording (touch): the phone opens the datasheet with Datasheet on the Unit tab (ui-kit unit card), not an [Info] toolbar button',
    prompt: {
      touch: "Open the [b]Unit[/b] tab under the board and tap [b]Datasheet[/b] to open the unit's full datasheet.",
      touch_orky: "Open da [b]Unit[/b] tab under da board an' tap [b]Datasheet[/b] to open da unit's full datasheet.",
    },
  },
  't1_basics/close_datasheet': {
    gap: null,
    why: 'wording (touch): the phone closes it with Hide datasheet, not an [Esc] toolbar button',
    prompt: {
      touch: "Close it — tap [b]Hide datasheet[/b].",
      touch_orky: "Shut it — tap [b]Hide datasheet[/b].",
    },
  },
  // ── T3 ──
  't3_get_movin/disembark_start': {
    gap: null,
    why: 'wording: the web lists embarked units under "Off the board" and starts the disembark with its Disembark button (Godot: the [Embarked] row, then OK)',
    prompt: {
      kbm: "Click [b]Boyz[/b] under [b]Off the board[/b] on the right (or in the army list), then click [b]Disembark Boyz from Battlewagon[/b] to start the disembark.",
      kbm_orky: "Click [b]Boyz[/b] under [b]Off the board[/b] on da right (or in da army list), den click [b]Disembark Boyz from Battlewagon[/b] to get 'em out.",
      touch: "Tap [b]Boyz[/b] under [b]Off the board[/b] (or in the army list), then tap [b]Disembark Boyz from Battlewagon[/b] to start the disembark.",
      touch_orky: "Tap [b]Boyz[/b] under [b]Off the board[/b] (or in da army list), den tap [b]Disembark Boyz from Battlewagon[/b] to get 'em out.",
    },
  },

  't3_get_movin/disembark_place': {
    gap: null,
    why: 'wording: the web places the 10 Boyz one click each and sets the attached Warboss up with them, then Confirm move locks the disembark in (Godot: 11 clicks, the Warboss last, locked on the last one)',
    prompt: {
      kbm: "Click a spot inside the glowing ring for [b]each[/b] Boy — [b]10[/b] clicks. The [b]Warboss[/b] is part of the squad, so he gets out with them. Keep them close together and not on top of each other, then click [b]Confirm move[/b].",
      kbm_orky: "Click a spot inside da glowin' ring for [b]each[/b] Boy — [b]10[/b] clicks. Da [b]Warboss[/b] is part of da mob, so he gets out wiv 'em. Keep 'em close an' not on top of each uvver, den click [b]Confirm move[/b].",
      touch: "Tap a spot inside the glowing ring for [b]each[/b] Boy — [b]10[/b] taps. The [b]Warboss[/b] gets out with them. Keep them close together, then tap [b]Confirm move[/b].",
      touch_orky: "Tap a spot inside da glowin' ring for [b]each[/b] Boy — [b]10[/b] taps. Da [b]Warboss[/b] gets out wiv 'em. Keep 'em close, den tap [b]Confirm move[/b].",
    },
  },
  't3_get_movin/wagon_mode': {
    gap: null,
    why: 'wording: the web\'s Advance button picks the mode and locks it in one click (Godot: the Advance radio, then Confirm Movement Mode)',
    prompt: {
      kbm: "Now the wagon: click the [b]Battlewagon[/b], then hit [b]Advance[/b] in the panel on the right — that picks the mode and locks it in.",
      kbm_orky: "Now da wagon: click da [b]Battlewagon[/b], den hit [b]Advance[/b] in da panel on da right — dat picks da mode an' locks it in.",
      touch: "Now the wagon: tap the [b]Battlewagon[/b], then tap [b]Advance[/b] — that picks the mode and locks it in.",
      touch_orky: "Now da wagon: tap da [b]Battlewagon[/b], den tap [b]Advance[/b] — dat picks da mode an' locks it in.",
    },
    hint: { text: 'The Advance button is in the unit\'s actions on the right. The dice add to the wagon\'s move.', text_orky: 'Da Advance button\'s in da unit\'s actions on da right. Da dice add to da wagon\'s move.' },
  },


  // ── T6 ──
  't6_krumpin/pile_in_move': {
    gap: 1,
    why: 'no Auto Pile In on the web yet (Y5\'s PileInDialog button, not merged): the step names only the drag (a drag moves one boy; Shift-drag the whole squad)',
    prompt: {
      kbm: "Drag each back-rank boy up to 3\" toward the Custodes — a drag moves one boy, and the front five can't move. When the panel says the move is legal, click [b]Confirm move[/b].",
      kbm_orky: "Drag each back-rank boy up to 3\" toward da Custodes — a drag shoves one boy, an' da front five can't budge. When da panel says da move is legal, click [b]Confirm move[/b].",
      touch: "Drag each back-rank boy up to 3\" toward the Custodes — a finger drag moves one boy (the front five can't move). When the panel says the move is legal, tap [b]Confirm move[/b].",
      touch_orky: "Drag each back-rank boy up to 3\" toward da Custodes — a finger drag shoves one boy (da front five can't budge). When da panel says da move is legal, tap [b]Confirm move[/b].",
    },
    anchor: { css: '.uk-prompt[data-uk-dialog="PileInDialog"]' },
  },

  't6_krumpin/enemy_swings': {
    gap: null,
    why: 'the web save card (ui-kit WoundAllocation) answers the saves with ALLOCATE_SAVES (its auto flow) where Godot\'s sends APPLY_MELEE_SAVES: allowed here too',
    allowAdd: ['ALLOCATE_SAVES'],
  },

  // ── T7 ──
  't7_runnin_da_show/mission_choice': {
    gap: 12,
    why: 'the web queues the Ork WAAAGH! prompt ahead of the guards dialog (Godot: a command-panel button; the guards open straight after the review), so the Waaagh is allowed here and the step names both',
    allowAdd: ['CALL_WAAAGH'],
    prompt: {
      kbm: "Army rules and missions both want you now. The Orks' big one shows first: hit [b]CALL DA WAAAGH![/b] — once per battle, every Ork can Advance and still charge, hits harder in melee and gets a 5+ invulnerable save. Then the mission card wants a guard on each objective: pick them yourself, or take the game's suggestion with [b]Keep Auto Picks[/b].",
      kbm_orky: "Army rules an' missions both want ya now. Da Orks' big 'un shows first: hit [b]CALL DA WAAAGH![/b] — once per battle, every Ork can Advance an' still charge, hits harder in melee an' gets a 5+ invuln. Den da mission card wants a guard on each objective: pick 'em yerself, or take da game's suggestion wiv [b]Keep Auto Picks[/b].",
      touch: "Army rules and missions both want you now. Tap [b]CALL DA WAAAGH![/b] first — once per battle, every Ork gets meaner. Then the mission card wants a guard on each objective: tap [b]Keep Auto Picks[/b] to take the game's suggestion.",
      touch_orky: "Army rules an' missions both want ya now. Tap [b]CALL DA WAAAGH![/b] first — once per battle, every Ork gets meaner. Den da mission card wants guards: tap [b]Keep Auto Picks[/b] to take da game's suggestion.",
    },
    anchor: { css: '.uk-prompt[data-uk-dialog="OrkWaaaghBox"] .uk-btn.uk-primary, .uk-prompt[data-uk-dialog="GuardDialog"] .uk-prompt-foot button' },
  },
  't7_runnin_da_show/waaagh': {
    gap: 12,
    why: 'the Waaagh may already be called in mission_choice (the web shows its prompt first): done on the Waaagh being active too',
    done: { any: [{ action: { type: 'CALL_WAAAGH' } }, { state: 'faction_ability_manager.waaagh_active.1', equals: true }] },
  },

  // ── T2 ──
  't2_musterin/embark_boyz': {
    gap: null,
    why: 'wording: the web Formations form embarks a unit with its "embark" dropdown (Godot: a TRANSPORT EMBARKATION checkbox)',
    prompt: {
      kbm: "Under [b]TRANSPORT EMBARKATION[/b], set the [b]Boyz[/b] row to [b]Battlewagon[/b] — the squad (and the Boss with them) starts the battle inside the wagon.",
      kbm_orky: "Under [b]TRANSPORT EMBARKATION[/b], set da [b]Boyz[/b] row to [b]Battlewagon[/b] — da mob (an' da Boss wiv 'em) starts da fight inside da wagon.",
    },
  },
  't2_musterin/roll_off': {
    gap: null,
    why: 'wording: the web rolls off with the Roll off button in the actions panel, and the winner picks with its Deploy first / second buttons (Godot: a roll-off dialog)',
    prompt: {
      kbm: "Deployment roll-off: click [b]Roll off[/b] in the panel on the right (again on a tie). The winner picks who deploys first: if you win, choose [b]Deploy first[/b] or [b]Deploy second[/b].",
      kbm_orky: "Deployment roll-off: click [b]Roll off[/b] in da panel on da right (again on a tie). Da winner picks who deploys first: if ya win, pick [b]Deploy first[/b] or [b]Deploy second[/b].",
    },
  },
  't2_musterin/rotate_wagon': {
    gap: null,
    why: 'wording: the web lists undeployed units under "Off the board" and starts the set-up with Place on the board; the mouse wheel zooms instead of turning; the phone\'s turn buttons are ⟲ / ⟳ in the panel',
    prompt: {
      kbm: "Click [b]Battlewagon[/b] under [b]Off the board[/b], then [b]Place on the board[/b] — a ghost follows your mouse. It's a long vehicle, so aim it BEFORE you drop it: {key:rotate_left}/{key:rotate_right} turn it 15° a tap. Give it a few taps.",
      kbm_orky: "Click [b]Battlewagon[/b] under [b]Off the board[/b], den [b]Place on the board[/b] — a ghost follows yer mouse. It's a long ol' fing, so aim it BEFORE ya drop it: {key:rotate_left}/{key:rotate_right} turn it 15° a tap. Give it a few taps.",
      touch: "Tap [b]Battlewagon[/b] under [b]Off the board[/b], then [b]Place on the board[/b]. It's a long vehicle, so aim it BEFORE you drop it: tap [b]⟲[/b] / [b]⟳[/b] in the panel to turn it 15° a tap. Give it a few taps.",
      touch_orky: "Tap [b]Battlewagon[/b] under [b]Off the board[/b], den [b]Place on the board[/b]. It's a long 'un, so aim it BEFORE ya drop it: tap [b]⟲[/b] / [b]⟳[/b] in da panel to turn it 15° a tap. Give it a few taps.",
    },
    hint: { text: 'The ghost only turns while the wagon is in your hand and not yet dropped. Dropped it already? Undo on the unit card picks it back up, then turn it.', text_orky: "Da ghost only turns while da wagon's in yer hand an' not yet dropped. Dropped it already? Undo on da unit card picks it back up, den turn it." },
  },
  't2_musterin/confirm_wagon': {
    gap: null,
    why: 'wording: the web\'s button is Confirm Deploy, in the panel on the right',
    prompt: {
      kbm: "Happy with where it sits? Hit [b]Confirm Deploy[/b] in the panel on the right to lock the wagon in.",
      kbm_orky: "Happy wiv where it sits? Hit [b]Confirm Deploy[/b] in da panel on da right to lock da wagon in.",
    },
    hint: { text: 'Confirm Deploy sits under the unit\'s formation buttons. Undo and Reset are next to it.', text_orky: "Confirm Deploy sits under da unit's formation buttons. Undo an' Reset are next to it." },
  },
  't2_musterin/deploy_grots': {
    gap: null,
    why: 'wording: Off the board + Place on the board start the set-up; Tight lays five a click; the button is Confirm Deploy',
    prompt: {
      kbm: "The enemy deploys between your units — that's the alternation. Now: click [b]Gretchin[/b] under [b]Off the board[/b], then [b]Place on the board[/b], pick the [b]Tight[/b] formation and click open ground in your zone — five grots a click — until the whole squad is down, then [b]Confirm Deploy[/b].",
      kbm_orky: "Da enemy deploys between yer units — dat's da alternation. Now: click [b]Gretchin[/b] under [b]Off the board[/b], den [b]Place on the board[/b], pick da [b]Tight[/b] formation an' click open ground in yer zone — five grots a click — till da whole mob's down, den [b]Confirm Deploy[/b].",
    },
  },
  't2_musterin/nudge_wagon': {
    gap: null,
    why: 'wording (touch): on the web a tap lifts a placed model and a second tap drops it (Godot: drag it with a finger)',
    prompt: {
      touch: "Parked a bit off? You can shift a model that's already down: [b]tap[/b] the wagon to pick it up again, then [b]tap[/b] its new spot to drop it.",
      touch_orky: "Parked a bit off? Ya can shove a model dat's already down: [b]tap[/b] da wagon to pick it up again, den [b]tap[/b] its new spot to drop it.",
    },
  },
};

/** A step's checklist with the items named in `order` first, in that order. */
function reorder(c: NonNullable<Step['checklist']>, order: readonly string[]): NonNullable<Step['checklist']> {
  const rank = (id: string): number => (order.includes(id) ? order.indexOf(id) : order.length);
  return { ...c, items: [...c.items].sort((a, b) => rank(a.id) - rank(b.id)) };
}

/** The lesson with its web overrides applied (steps skipped, allow extended, done / prompt / anchor replaced, checklist reordered). */
export function applyOverrides(lesson: Lesson, table: typeof OVERRIDES = OVERRIDES): Lesson {
  const steps: Step[] = [];
  for (const s of lesson.steps) {
    const o = table[`${lesson.id}/${s.id}`];
    if (!o) { steps.push(s); continue; }
    if (o.skip) continue;
    const allow = s.allow === '*' ? '*' : [...new Set([...(s.allow ?? []), ...(o.allowAdd ?? [])])];
    steps.push({ ...s, allow, ...(o.done ? { done: o.done } : {}), ...(o.prompt ? { prompt: { ...s.prompt, ...o.prompt } } : {}), ...(o.anchor ? { anchor: o.anchor } : {}), ...(o.hint ? { hint: o.hint } : {}), ...(o.checklistOrder && s.checklist ? { checklist: reorder(s.checklist, o.checklistOrder) } : {}) });
  }
  return { ...lesson, steps };
}
