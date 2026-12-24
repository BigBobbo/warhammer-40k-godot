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
}

export const OVERRIDES: { [lessonSlashStep: string]: StepOverride } = {
  // ── T1 ──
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
  't3_get_movin/boyz_move_after_disembark': {
    gap: 5,
    why: 'no staged move: a web drop sends BEGIN + STAGE + CONFIRM_UNIT_MOVE at once, so the confirm is allowed and the drop locks the move in',
    allowAdd: ['CONFIRM_UNIT_MOVE'],
    prompt: {
      kbm: "The wagon hasn't moved yet, so the Boyz get their own move too. Click a Boy, hit [b]Select all[/b] under the unit to grab the whole squad, then one drag shifts them all. Dropping them locks the move in.",
      kbm_orky: "Da wagon ain't moved yet, so da Boyz get their own move too. Click a Boy, hit [b]Select all[/b] under da unit to grab da whole mob, den one drag shifts 'em all. Droppin' 'em locks it in.",
      touch: "The wagon hasn't moved yet, so the Boyz get their own move too. Tap a Boy, then [b]Select all[/b] to grab the whole squad; one drag shifts them all. Letting go locks the move in.",
      touch_orky: "Da wagon ain't moved yet, so da Boyz get their own move too. Tap a Boy, den [b]Select all[/b] to grab da whole mob; one drag shifts 'em all. Lettin' go locks it in.",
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
  't3_get_movin/wagon_move': {
    gap: 5,
    why: 'no staged move: one web drop is the whole move (BEGIN + STAGE + CONFIRM_UNIT_MOVE), so the confirm is allowed and the drop ends the step',
    allowAdd: ['CONFIRM_UNIT_MOVE'],
    // not on STAGE_MODEL_MOVE (Godot's done): the drop's CONFIRM_UNIT_MOVE comes after it, and end_phase's gate refuses it
    done: { any: [{ action: { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: 'U_BATTLEWAGON_T' } }, { state: 'units.U_BATTLEWAGON_T.flags.moved', equals: true }] },
    prompt: {
      kbm: "Drag the wagon's hull forward and drop it. The ruler shows the inches as you drag; dropping it locks the move in, so pick your spot before you let go.",
      kbm_orky: "Drag da wagon's hull forward an' drop it. Da ruler shows da inches as ya drag; droppin' it locks da move in, so pick yer spot before ya let go.",
      touch: "Drag the wagon's hull forward and lift your finger to drop it. The ruler shows the inches; letting go locks the move in.",
      touch_orky: "Drag da wagon's hull forward an' lift yer finger to drop it. Da ruler shows da inches; lettin' go locks it in.",
    },
    hint: { text: 'Grab the middle of the hull. Too far and the drop is refused — try a shorter drag.', text_orky: 'Grab da middle of da hull. Too far an\' da drop gets refused — try a shorter drag.' },
  },
  't3_get_movin/wagon_turn': { gap: 6, why: 'no rotate keys or buttons while moving a vehicle on the web', skip: true },
  't3_get_movin/wagon_confirm': { gap: 5, why: 'no separate End This Unit\'s Move on the web: the drop in wagon_move already locked the move in', skip: true },

  // ── T6 ──
  't6_krumpin/pile_in_move': {
    gap: 1,
    why: 'no Auto Pile In on the web: the boys are dragged one at a time (Shift-drag; a plain drag moves the whole squad); on touch not even that (gap 14), so the phone text confirms in place',
    prompt: {
      kbm: "Hold [b]Shift[/b] and drag each back-rank boy up to 3\" toward the Custodes (a plain drag grabs the whole squad, and the front five can't move). When the panel says the move is legal, click [b]Confirm move[/b].",
      kbm_orky: "Hold [b]Shift[/b] an' drag each back-rank boy up to 3\" toward da Custodes (a plain drag grabs da whole mob, an' da front five can't budge). When da panel says da move is legal, click [b]Confirm move[/b].",
      touch: "On a phone the boys can't be dragged one at a time yet, and the front five can't move — so tap [b]Confirm move[/b] to pile in where they stand. The back rank sits this fight out; on a computer, Shift-drag moves them one by one.",
      touch_orky: "On a phone da boyz can't be dragged one at a time yet, an' da front five can't budge — so tap [b]Confirm move[/b] to pile in where dey stand. Da back rank sits dis one out; on a computer, Shift-drag shoves 'em one by one.",
    },
    anchor: { css: '.uk-prompt[data-uk-dialog="PileInDialog"]' },
  },
  't6_krumpin/pick_fighter': {
    gap: 2,
    why: 'no UNITS THAT CAN FIGHT list on the web: the fighter is picked with its Select button in the actions panel',
    prompt: {
      kbm: "Click the [b]Select[/b] button for the Boyz in the panel on the right — one button, because the boss leads that squad and they fight as one unit. They charged, so they swing before the Custodes do.",
      kbm_orky: "Click da [b]Select[/b] button for da Boyz in da panel on da right — one button, 'cos da boss leads dat mob an' dey fight as one unit. Dey charged, so dey swing before da Custodes do.",
      touch: "Tap the [b]Select[/b] button for the Boyz — one button, because the boss leads that squad and they fight as one unit. They charged, so they swing before the Custodes do.",
      touch_orky: "Tap da [b]Select[/b] button for da Boyz — one button, 'cos da boss leads dat mob an' dey fight as one unit. Dey charged, so dey swing first.",
    },
  },
  't6_krumpin/roll_it_out': {
    gap: 3,
    why: 'no fight resolution dock on the web: the steps are the action buttons in the panel (no Fast Roll, no Done)',
    prompt: {
      kbm: "Now roll it out with the buttons in the panel on the right: [b]Roll to wound[/b], then [b]Continue to saving throws[/b] — for the squad's choppas [b]and[/b] the boss's klaw, because it's all one activation. Keep going until the buttons move on to the Custodes.",
      kbm_orky: "Now roll it out wiv da buttons in da panel on da right: [b]Roll to wound[/b], den [b]Continue to saving throws[/b] — for da mob's choppas [b]an'[/b] da boss's klaw, 'cos it's all one activation. Keep goin' till da buttons move on to da Custodes.",
      touch: "Now roll it out with the buttons in the panel: [b]Roll to wound[/b], then [b]Continue to saving throws[/b] — choppas [b]and[/b] klaw, all one activation. Keep going until the buttons move on to the Custodes.",
      touch_orky: "Now roll it out wiv da buttons: [b]Roll to wound[/b], den [b]Continue to saving throws[/b] — choppas [b]an'[/b] klaw, all one activation. Keep goin' till da buttons move on to da Custodes.",
    },
    hint: { text: 'The top button in the panel is always the next roll. One activation covers the whole unit, boss and all.', text_orky: 'Da top button in da panel is always da next roll. One activation covers da whole unit, boss an\' all.' },
  },
  't6_krumpin/enemy_swings': {
    gap: 3,
    why: 'no fight resolution dock on the web: the Custodes\' rolls are stepped with the action buttons; the save card is the same',
    prompt: {
      kbm: "Your squad has swung — boss and all, in the one activation — so it's the Custodes' turn. That's alternating activation. Step through [b]their[/b] hits and wounds with the buttons on the right, then [b]Roll saves[/b] on the card.",
      kbm_orky: "Yer mob has swung — boss an' all, in da one activation — so it's da Custodes' turn. Dat's alternatin' activation. Step frough [b]deir[/b] hits an' wounds wiv da buttons on da right, den [b]Roll saves[/b] on da card.",
      touch: "Your squad has swung, so it's the Custodes' turn — alternating activation. Step through their rolls with the buttons, then [b]Roll saves[/b] on the card.",
      touch_orky: "Yer mob has swung, so it's da Custodes' turn — alternatin' activation. Step frough deir rolls wiv da buttons, den [b]Roll saves[/b] on da card.",
    },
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
    gap: 6,
    why: 'touch has no turn buttons while deploying (gap 6), so the phone text says to skip; plus wording: the web lists undeployed units under "Off the board" and starts the set-up with Place on the board; the mouse wheel zooms instead of turning. Touch has no turn buttons (gap 6), so the phone text says to skip',
    prompt: {
      kbm: "Click [b]Battlewagon[/b] under [b]Off the board[/b], then [b]Place on the board[/b] — a ghost follows your mouse. It's a long vehicle, so aim it BEFORE you drop it: {key:rotate_left}/{key:rotate_right} turn it 15° a tap. Give it a few taps.",
      kbm_orky: "Click [b]Battlewagon[/b] under [b]Off the board[/b], den [b]Place on the board[/b] — a ghost follows yer mouse. It's a long ol' fing, so aim it BEFORE ya drop it: {key:rotate_left}/{key:rotate_right} turn it 15° a tap. Give it a few taps.",
      touch: "Tap [b]Battlewagon[/b] under [b]Off the board[/b], then [b]Place on the board[/b]. It's a long vehicle, so on a computer you'd aim it with Q / E before dropping it — the phone has no turn buttons yet, so tap [b]Skip Step[/b] and drop it as it points.",
      touch_orky: "Tap [b]Battlewagon[/b] under [b]Off the board[/b], den [b]Place on the board[/b]. It's a long 'un, so on a computer ya'd aim it wiv Q / E before droppin' it — da phone's got no turn buttons yet, so tap [b]Skip Step[/b] an' drop it as it points.",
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
  't2_musterin/nudge_wagon': { gap: 13, why: 'cp17 cannot pick a placed model back up (Godot: Shift-click repositions it); Z3 has it on its tip, and the checklist probes already read it, so this skip goes when it reaches the checkpoint', skip: true },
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
