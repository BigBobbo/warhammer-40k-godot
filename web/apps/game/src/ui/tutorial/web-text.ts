// What the instructor card says in the web game. Godot's lesson texts (40k/data/tutorials/lessons) name Godot's own
// screen: a dice log down the left, a big red button in the top right-hand corner, a toolbar along the bottom, radio
// buttons, pad glyphs. The web game has other places and other button labels, and not one screen but four:
//   desktop          army list on the left, panel on the right, End button in the bar at the top, mouse + keys
//   tablet           the same screen, a finger
//   phone upright    tabs along the bottom, a bar of buttons above them
//   phone, side on   one column on the right: panel, buttons, tabs
// (and a narrow browser window: the phone's screen with a mouse). The steps whose Godot words do not hold on every one
// of them are written here, in both voices, [standard, orky]; the rest keep Godot's.
//
// Where the screens differ the text switches: <<wide: ... || phone: ... || side: ...>>; the first case that holds is
// said, none = nothing. Cases: wide / phone / side (the layout), phones (either phone layout), keys (mouse and keyboard) / finger, pc
// (wide with a mouse), tablet (wide with a finger). A case may hold another switch. Click is
// said as tap to a finger (touchify; it also runs before this, so no case may be named after the mouse). e2e/tutorial.ts checks that
// every name in bold is on the screen of each of the four.
import { touchify, type Device, type Dict, type Lesson } from '@w40k/tutorial';

export interface Screen { layout: 'wide' | 'phone' | 'side'; device: Device }

const CASES: { [name: string]: (s: Screen) => boolean } = {
  wide: (s) => s.layout === 'wide',
  phone: (s) => s.layout === 'phone',
  side: (s) => s.layout === 'side',
  phones: (s) => s.layout !== 'wide',
  keys: (s) => s.device !== 'touch',
  finger: (s) => s.device === 'touch',
  pc: (s) => s.layout === 'wide' && s.device !== 'touch',
  tablet: (s) => s.layout === 'wide' && s.device === 'touch',
};

/** `text` as this screen says it: the switches resolved, click -> tap for a finger. */
export function webWords(text: string, screen: Screen): string {
  const pick = (_m: string, body: string): string => {
    for (const part of body.split('||')) {
      const at = part.indexOf(':');
      const holds = CASES[part.slice(0, at).trim()];
      if (holds === undefined) throw new Error(`tutorial text: unknown case in <<${body}>>`);
      if (holds(screen)) return part.slice(at + 1).replace(/^ /, '');
    }
    return '';
  };
  let said = text;
  for (let prev = ''; prev !== said;) said = (prev = said).replace(/<<((?:(?!<<|>>)[\s\S])*)>>/g, pick); // the innermost first
  return screen.device === 'touch' ? touchify(said) : said;
}

/** The screen the card is on now: the HUD's layout (ui-kit layout.ts) and the pointer. */
export function screenNow(device: Device): Screen {
  const hud = document.querySelector('.uk-hud.uk-phone');
  return { layout: hud === null ? 'wide' : hud.classList.contains('uk-land') ? 'side' : 'phone', device };
}

/** [standard, orky] */
type Said = readonly [string, string];
interface StepText { bark?: Said; body?: Said; hint?: Said; blocked?: Said }

// Places, said the same way everywhere. PANEL: a button of the unit in hand (the phone repeats those in its bar).
// LIST: something only in the panel itself. END: the End ... Phase button.
const PANEL = '<<wide: in the panel on the right||phone: in the bar above the tabs||side: on the right>>';
const PANEL_O = '<<wide: in da panel on da right||phone: in da bar above da tabs||side: on da right>>';
const LIST = '<<wide: in the panel on the right||phones: in the [b]Controls[/b] tab>>';
const LIST_O = '<<wide: in da panel on da right||phones: in da [b]Controls[/b] tab>>';
const END = '<<wide: in the bar at the top||phone: just above the tabs||side: at the bottom right above the tabs>>';
const END_O = '<<wide: in da bar at da top||phone: just above da tabs||side: at da bottom right above da tabs>>';
const ARMY = '<<wide: the army list on the left||phones: the [b]Army[/b] tab>>';
const ARMY_O = '<<wide: da army list on da left||phones: da [b]Army[/b] tab>>';
const TABS = '<<phone: along the bottom||side: at the bottom right>>';
const TABS_O = '<<phone: along da bottom||side: at da bottom right>>';
const ALL = '<<keys: {key:select_all}||finger: [b]Select all[/b]>>';
/** Choosing a unit that is not on the board yet. */
const offBoard = (unit: string): string => `<<wide: click [b]${unit}[/b] under [b]Off the board[/b] in the panel on the right||phones: click [b]Choose a unit[/b], then [b]${unit}[/b]>>, then click [b]Place on the board[/b]`;
const offBoardO = (unit: string): string => `<<wide: click [b]${unit}[/b] under [b]Off the board[/b] in da panel on da right||phones: click [b]Choose a unit[/b], den [b]${unit}[/b]>>, den click [b]Place on the board[/b]`;

export const STEP_TEXT: { readonly [lessonSlashStep: string]: StepText } = {
  // ── T1 Scouting the Field ──
  't1_basics/welcome': {
    body: [
      'Welcome to Basic Training. You know the rules of the tabletop — this teaches how [b]the app[/b] works. Use [i]Skip Step[/i] or [i]Exit Tutorial[/i] on this card any time.',
      "Welcome to Basic Trainin'. You know da rules of da tabletop — dis teaches how [b]da app[/b] works. Use [i]Skip Step[/i] or [i]Exit Tutorial[/i] on dis card any time.",
    ],
  },
  // (the web board does not pan at the whole-table view it starts in)
  't1_basics/camera': {
    body: [
      "You're seeing the whole table, so [b]zoom in first[/b]: <<keys: roll the mouse wheel (or tap {key:zoom_in}) until the board fills the view. Then pan around with the arrow keys (or {key:camera_pan_up} {key:camera_pan_left} {key:camera_pan_down} {key:camera_pan_right}), and zoom back out.||finger: spread two fingers apart until the board fills the view. Then drag with [b]two fingers[/b] to pan — up, down, left and right — and [b]pinch[/b] to zoom back out.>>",
      "Yer seein' da whole table, so [b]zoom in first[/b]: <<keys: roll da mouse wheel (or tap {key:zoom_in}) till da board fills da view. Den pan around wiv da arrow keys (or {key:camera_pan_up} {key:camera_pan_left} {key:camera_pan_down} {key:camera_pan_right}), an' zoom back out.||finger: spread two fingers apart till da board fills da view. Den drag wiv [b]two fingers[/b] to pan — up, down, left an' right — an' [b]pinch[/b] to zoom back out.>>",
    ],
    hint: [
      "Board not moving? You're still zoomed too far out: <<keys: roll the wheel (or tap {key:zoom_in}) until the board fills the view, then use the arrow keys||finger: spread two fingers apart until the board fills the view, then drag with two fingers>>. Stuck on one? [i]Skip Step[/i] on this card moves on.",
      "Board not budgin'? Yer zoomed too far out: <<keys: roll da wheel (or tap {key:zoom_in}) till da board fills da view, den use da arrow keys||finger: spread two fingers till da board fills da view, den drag wiv two fingers>>. Stuck on one? [i]Skip Step[/i] on dis card moves on.",
    ],
  },
  't1_basics/select_wagon': {
    body: [
      `Click [b]Battlewagon[/b] in ${ARMY} — or click its token on the board, in your deployment zone.`,
      `Click [b]Battlewagon[/b] in ${ARMY_O} — or click its token on da board, in yer deployment zone.`,
    ],
    hint: [
      `The army list is <<wide: the column to the left of the board||phone: behind the [b]Army[/b] tab, in the row along the bottom||side: behind the [b]Army[/b] tab, at the bottom right>>. Or go straight for the wagon: it's the big rectangle on the board.`,
      `Da army list is <<wide: da column to da left of da board||phone: behind da [b]Army[/b] tab, in da row along da bottom||side: behind da [b]Army[/b] tab, at da bottom right>>. Or go straight for da wagon: it's da big rectangle on da board.`,
    ],
  },
  't1_basics/open_datasheet': {
    body: [
      "<<pc: Press {key:datasheet_modal} to open the unit's full datasheet.||tablet: Tap [b]Info[/b] in the rows of small buttons in the panel on the right to open the unit's full datasheet.||phones: Open the [b]Unit[/b] tab and click [b]Datasheet[/b] to see the unit's full datasheet.>>",
      "<<pc: Press {key:datasheet_modal} to open da unit's full datasheet.||tablet: Tap [b]Info[/b] in da rows of small buttons in da panel on da right to open da unit's full datasheet.||phones: Open da [b]Unit[/b] tab an' click [b]Datasheet[/b] to see da unit's full datasheet.>>",
    ],
    hint: [
      "Nothing happens? The wagon has to be selected first: click it on the board, then try again.",
      "Nuffin' 'appens? Da wagon's gotta be picked first: click it on da board, den try again.",
    ],
  },
  't1_basics/close_datasheet': {
    body: [
      'Close it — <<pc: press [b][Escape][/b], or click the [b]✕[/b] in its corner||tablet: tap the [b]✕[/b] in its corner||phones: click [b]Hide datasheet[/b]>>.',
      'Shut it — <<pc: press [b][Escape][/b], or click da [b]✕[/b] in its corner||tablet: tap da [b]✕[/b] in its corner||phones: click [b]Hide datasheet[/b]>>.',
    ],
  },
  't1_basics/log_panel': {
    body: [
      `The game writes down everything that happens. <<wide: Look at the tabs at the bottom of the right-hand column.||phones: Look at the tabs ${TABS}: slide the row to the left to find these two.>> [b]Log[/b] is the story so far; [b]Dice[/b], next to it, catches every roll — nothing has been rolled yet, so it's empty. Open Fire puts it to work.`,
      `Da game writes down everyfing wot 'appens. <<wide: Look at da tabs at da bottom of da right-hand column.||phones: Look at da tabs ${TABS_O}: slide da row to da left to find dese two.>> [b]Log[/b] is da story so far; [b]Dice[/b], next to it, catches every roll — nuffin's been rolled yet, so it's empty. Dakka Time puts it to work.`,
    ],
  },
  't1_basics/controls_reference_open': {
    body: [
      '<<pc: Press {key:hotkey_help}, or click [b]?[/b] at the top left,||tablet: Tap [b]?[/b] at the top left||phone: Click [b]☰[/b] at the top left, then [b]? Shortcuts[/b],||side: Click [b]☰[/b] at the top of the right-hand column, then [b]? Shortcuts[/b],>> to see every keyboard shortcut in the game.<<finger:  Everything on it has a button too, but it comes in handy with a keyboard.>>',
      "<<pc: Press {key:hotkey_help}, or click [b]?[/b] at da top left,||tablet: Tap [b]?[/b] at da top left||phone: Click [b]☰[/b] at da top left, den [b]? Shortcuts[/b],||side: Click [b]☰[/b] at da top of da right-hand column, den [b]? Shortcuts[/b],>> to see every keyboard shortcut in da game.<<finger:  Everyfing on it's got a button too, but it's handy if ya've got a keyboard.>>",
    ],
    hint: [
      '<<wide: The [b]?[/b] is the third button in the top left-hand corner, next to the cog.||phones: [b]? Shortcuts[/b] is in the menu that [b]☰[/b] opens.>>',
      "<<wide: Da [b]?[/b] is da third button in da top left-hand corner, next to da cog.||phones: [b]? Shortcuts[/b] is in da menu dat [b]☰[/b] opens.>>",
    ],
  },
  't1_basics/controls_reference_close': {
    body: [
      '<<keys: Press {key:hotkey_help} again, or click its [b]×[/b],||finger: Tap its [b]×[/b]>> to put the cheat sheet away.',
      '<<keys: Press {key:hotkey_help} again, or click its [b]×[/b],||finger: Tap its [b]×[/b]>> to put da cheat sheet away.',
    ],
  },
  't1_basics/end_phase_intro': {
    bark: ['SEE THAT END BUTTON?', 'SEE DAT END BUTTON?'],
    body: [
      `The [b]End Movement Phase[/b] button ${END} ends the current phase for good. [b]Don't[/b] press it yet — first, a bit of moving.`,
      `Da [b]End Movement Phase[/b] button ${END_O} ends da current phase for good. [b]Don't[/b] press it yet — first, a bit of movin'.`,
    ],
  },
  't1_basics/move_grots': {
    body: [
      `Click [b]Gretchin[/b] in ${ARMY}. There are a lot of them, so <<pc: press {key:select_all} (or click [b]Select all[/b] in the panel on the right)||tablet: tap [b]Select all[/b] in the panel on the right||phones: open the [b]Controls[/b] tab and click [b]Select all[/b]>> — that grabs [b]every[/b] grot at once. Now drag any one of them forward and the whole squad shifts together. Much faster.`,
      `Click [b]Gretchin[/b] in ${ARMY_O}. Loads of 'em, so <<pc: press {key:select_all} (or click [b]Select all[/b] in da panel on da right)||tablet: tap [b]Select all[/b] in da panel on da right||phones: open da [b]Controls[/b] tab an' click [b]Select all[/b]>> — dat grabs [b]every[/b] grot at once. Now drag any one of 'em forward an' da whole mob shifts togevver. Much faster.`,
    ],
    hint: [
      `Pick the Gretchin first, then ${ALL} to select them all — one drag moves the lot. If they don't all fit where you drop them, only the ones that fit land; the rest stay selected, so drag them again somewhere else.`,
      `Pick da Gretchin first, den ${ALL} to select 'em all — one drag moves da lot. If dey don't all fit where ya drop 'em, only da ones dat fit land; da rest stay selected, so drag 'em again somewhere else.`,
    ],
  },
  't1_basics/confirm_grots': {
    body: [
      `Grots left behind? Only the ones that fit got placed — the rest are still selected, so drag them again somewhere they fit (${ALL}<<phones:  in [b]Controls[/b]>> re-grabs the lot). When every grot is down, press [b]End This Unit's Move[/b] ${PANEL}.`,
      `Grots left behind? Only da ones dat fit got placed — da rest are still selected, so drag 'em again somewhere dey fit (${ALL}<<phones:  in [b]Controls[/b]>> re-grabs da lot). When every grot's down, press [b]End This Unit's Move[/b] ${PANEL_O}.`,
    ],
  },

  // ── T2 Mustering the Boyz ──
  't2_musterin/embark_boyz': {
    body: [
      'Under [b]TRANSPORT EMBARKATION[/b], set the [b]Boyz[/b] row to [b]Battlewagon[/b] — the squad (and the Boss with them) starts the battle inside the wagon.',
      "Under [b]TRANSPORT EMBARKATION[/b], set da [b]Boyz[/b] row to [b]Battlewagon[/b] — da mob (an' da Boss wiv 'em) starts da fight inside da wagon.",
    ],
  },
  't2_musterin/roll_off': {
    body: [
      `Deployment roll-off: click [b]Roll off to determine who deploys first[/b] ${PANEL}. The winner picks who deploys first: if you win, choose [b]DEPLOY FIRST[/b] or [b]DEPLOY SECOND[/b]; if the AI wins, click [b]Continue[/b].`,
      `Deployment roll-off: click [b]Roll off to determine who deploys first[/b] ${PANEL_O}. Da winner picks who deploys first: if ya win, pick [b]DEPLOY FIRST[/b] or [b]DEPLOY SECOND[/b]; if da AI wins, click [b]Continue[/b].`,
    ],
    hint: ['A tie? The same button rolls again.', 'A tie? Da same button rolls again.'],
  },
  't2_musterin/rotate_wagon': {
    body: [
      `Time to deploy: ${offBoard('Battlewagon')}. <<keys: A ghost of the wagon follows your mouse over the board. >>It's a long vehicle, so aim it BEFORE you drop it: <<keys: {key:rotate_left}/{key:rotate_right} (or roll the mouse wheel) turn it 15° a tap||finger: tap [b]⟲[/b] / [b]⟳[/b] ${PANEL} to turn it 15° a tap>>. Give it a few taps.`,
      `Time to deploy: ${offBoardO('Battlewagon')}. <<keys: A ghost of da wagon follows yer mouse over da board. >>It's a long ol' fing, so aim it BEFORE ya drop it: <<keys: {key:rotate_left}/{key:rotate_right} (or roll da mouse wheel) turn it 15° a tap||finger: tap [b]⟲[/b] / [b]⟳[/b] ${PANEL_O} to turn it 15° a tap>>. Give it a few taps.`,
    ],
    hint: [
      `Turn the wagon before it goes down. Dropped it already? [b]Undo[/b] ${PANEL} picks it back up, then turn it.`,
      `Turn da wagon before it goes down. Dropped it already? [b]Undo[/b] ${PANEL_O} picks it back up, den turn it.`,
    ],
    blocked: [
      'turn the wagon first — <<keys: Q and E, or the mouse wheel||finger: the ⟲ and ⟳ buttons>> — then drop it and Confirm Deploy.',
      'turn da wagon first — <<keys: Q an\' E, or da mouse wheel||finger: da ⟲ an\' ⟳ buttons>> — den drop it an\' Confirm Deploy.',
    ],
  },
  't2_musterin/deploy_wagon': {
    body: [
      "Wagon's aimed — now <<keys: click inside your glowing deployment zone to drop it||finger: put your finger inside your glowing deployment zone. The wagon follows your finger while you hold it down; [b]lift your finger[/b] to drop it there>>.",
      "Wagon's aimed — now <<keys: click inside yer glowin' deployment zone to drop it||finger: stick yer finger inside yer glowin' deployment zone. Da wagon follows yer finger while ya hold it; [b]lift yer finger[/b] to drop it dere>>.",
    ],
    hint: [
      `Your zone is the part of the board that glows blue, <<wide: at the top||phone: at the top||side: on the right>>. Don't worry about getting it exactly right — the next step shows you how to move it. Lost the wagon? Pick [b]Battlewagon[/b] ${LIST} and click [b]Place on the board[/b] again.`,
      `Yer zone is da part of da board dat glows blue, <<wide: at da top||phone: at da top||side: on da right>>. Don't fret about gettin' it spot on — next step shows ya how to shove it about. Lost da wagon? Pick [b]Battlewagon[/b] ${LIST_O} an' click [b]Place on the board[/b] again.`,
    ],
  },
  't2_musterin/nudge_wagon': {
    body: [
      "Parked a bit off? You can shift a model that's already down: <<keys: hold [b]Shift[/b] and click the wagon to pick it up again, move the mouse, then click to drop it. Right-click puts it back||finger: [b]tap[/b] the wagon to pick it up again, then [b]tap[/b] its new spot to drop it>>.",
      "Parked a bit wonky? Ya can shift a model dat's already down: <<keys: hold [b]Shift[/b] an' click da wagon to pick it up again, move da mouse, den click to drop it. Right-click puts it back||finger: [b]tap[/b] da wagon to pick it up again, den [b]tap[/b] its new spot to drop it>>.",
    ],
    hint: [
      "You can only reposition models of the unit you're placing right now, and only before you confirm it. A spot that isn't legal gets refused — try a little to the side.",
      "Ya can only shove models of da unit yer placin' right now, an' only before ya confirm it. A spot dat ain't legal gets refused — try a bit over.",
    ],
    blocked: [
      'reposition the wagon first — pick it up and drop it somewhere better — then you can Confirm Deploy.',
      'shove da wagon about first — pick it up an\' drop it somewhere better — den ya can Confirm Deploy.',
    ],
  },
  't2_musterin/confirm_wagon': {
    body: [
      `Happy with where it sits? Hit [b]Confirm Deploy[/b] ${PANEL} to lock the wagon in.`,
      `Happy wiv where it sits? Hit [b]Confirm Deploy[/b] ${PANEL_O} to lock da wagon in.`,
    ],
    hint: [
      'Not happy? [b]Undo[/b], next to it, takes the wagon back into your hand.',
      "Not happy? [b]Undo[/b], next to it, puts da wagon back in yer hand.",
    ],
  },
  't2_musterin/deploy_grots': {
    body: [
      `The enemy deploys between your units — that's the alternation. Now: ${offBoard('Gretchin')}. Pick the [b]Tight[/b] formation<<phones:  (in the [b]Controls[/b] tab)>> and click open ground in your zone — up to five grots a click — until the whole squad is down, then [b]Confirm Deploy[/b].`,
      `Da enemy deploys between yer units — dat's da alternation. Now: ${offBoardO('Gretchin')}. Pick da [b]Tight[/b] formation<<phones:  (in da [b]Controls[/b] tab)>> an' click open ground in yer zone — up to five grots a click — till da whole mob's down, den [b]Confirm Deploy[/b].`,
    ],
    hint: [
      `The formation buttons — [b]Single[/b], [b]Spread[/b] and [b]Tight[/b], ${LIST} — change how many models a click lays down and how close together. Keep the whole squad inside the glowing zone.`,
      `Da formation buttons — [b]Single[/b], [b]Spread[/b] an' [b]Tight[/b], ${LIST_O} — change how many models a click lays down an' how close togevver. Keep da whole mob inside da glowin' zone.`,
    ],
  },
  't2_musterin/first_turn_roll': {
    body: [
      'Your Boyz are already in the wagon, so the muster is done. One last roll-off decides who takes the first turn — click [b]Roll off to determine who takes the first turn[/b] (again on a tie), then [b]Continue[/b].',
      "Yer Boyz are already in da wagon, so muster's done. One last roll-off decides who takes da first turn — click [b]Roll off to determine who takes the first turn[/b] (again on a tie), den [b]Continue[/b].",
    ],
  },

  // ── T3 Get Moving ──
  't3_get_movin/intro': {
    body: [
      "Every unit can move once a turn. Pick a unit on the board, or from the list <<wide: in the panel on the right||phones: behind the [b]Choose a unit[/b] button>> — we'll get the Boyz out of the wagon first.",
      "Every unit can move once a turn. Pick a unit on da board, or from da list <<wide: in da panel on da right||phones: behind da [b]Choose a unit[/b] button>> — we'll get da Boyz out of da wagon first.",
    ],
  },
  't3_get_movin/disembark_start': {
    body: [
      '<<wide: Click the [b]Boyz + Warboss[/b] row in the panel on the right||phones: Click [b]Choose a unit[/b], then the [b]Boyz + Warboss[/b] row>>, then click [b]Disembark Boyz from Battlewagon[/b] to start the disembark.',
      "<<wide: Click da [b]Boyz + Warboss[/b] row in da panel on da right||phones: Click [b]Choose a unit[/b], den da [b]Boyz + Warboss[/b] row>>, den click [b]Disembark Boyz from Battlewagon[/b] to get 'em out.",
    ],
    hint: ["It's the row that says [b]Embarked in Battlewagon[/b].", "It's da row dat says [b]Embarked in Battlewagon[/b]."],
  },
  't3_get_movin/disembark_place': {
    body: [
      'Click a spot inside the glowing ring for [b]each[/b] Boy — [b]10[/b] clicks. The Warboss is part of the squad, so he gets out with them. Keep them close together and not on top of each other, then click [b]Confirm move[/b].',
      "Click a spot inside da glowin' ring for [b]each[/b] Boy — [b]10[/b] clicks. Da Warboss is part of da mob, so he gets out wiv 'em. Keep 'em close an' not on top of each uvver, den click [b]Confirm move[/b].",
    ],
    hint: [
      `Every base has to be wholly within 3" of the wagon — keep the whole base inside the ring.<<finger:  Hold your finger down to see where a model will land; it drops when you lift.>> [b]Undo[/b] ${PANEL} takes the last one back. Stuck? [b]Cancel[/b] clears them all — then click [b]Disembark: Boyz[/b] to start again.`,
      `Every base has to be wholly wivin 3" of da wagon — keep da whole base inside da ring.<<finger:  Hold yer finger down to see where a model'll land; it drops when ya lift.>> [b]Undo[/b] ${PANEL_O} takes da last one back. Stuck? [b]Cancel[/b] clears 'em all — den click [b]Disembark: Boyz[/b] to start again.`,
    ],
  },
  't3_get_movin/boyz_move_after_disembark': {
    body: [
      `The wagon hasn't moved yet, so the Boyz get their own move too. Click them on the board, then <<pc: press {key:select_all} (or click [b]Select all[/b] in the panel on the right)||tablet: tap [b]Select all[/b] in the panel on the right||phones: open the [b]Controls[/b] tab and click [b]Select all[/b]>> to grab [b]all 11[/b], and one drag shifts the whole squad. Dropping them isn't the end — click [b]End This Unit's Move[/b] ${PANEL} to lock it in.`,
      `Da wagon ain't moved yet, so da Boyz get their own move too. Click 'em on da board, den <<pc: press {key:select_all} (or click [b]Select all[/b] in da panel on da right)||tablet: tap [b]Select all[/b] in da panel on da right||phones: open da [b]Controls[/b] tab an' click [b]Select all[/b]>> to grab [b]all 11[/b], an' one drag shifts da whole mob. Droppin' 'em ain't da end — click [b]End This Unit's Move[/b] ${PANEL_O} to lock it in.`,
    ],
    hint: [
      `Moved them and nothing's happening? The move isn't locked in till you click [b]End This Unit's Move[/b]. They only get this move because the wagon hasn't shifted yet — out first, drive after. ${ALL} re-grabs the whole squad any time, and if they don't all fit where you drop them, only the ones that fit land and the rest stay selected.`,
      `Moved 'em an' nuffin's happenin'? Da move ain't locked in till ya click [b]End This Unit's Move[/b]. Dey only get dis move 'cos da wagon ain't shifted yet — out first, drive after. ${ALL} re-grabs da whole mob any time, an' if dey don't all fit where ya drop 'em, only da ones dat fit land an' da rest stay selected.`,
    ],
  },
  't3_get_movin/wagon_mode': {
    body: [
      'Now the wagon: click the [b]Battlewagon[/b] on the board, then hit <<wide: [b]Advance with Battlewagon[/b] in the panel on the right||phone: [b]Advance[/b] in the bar above the tabs||side: [b]Advance[/b] on the right>> — one click picks the mode and rolls the dice.',
      "Now da wagon: click da [b]Battlewagon[/b] on da board, den hit <<wide: [b]Advance with Battlewagon[/b] in da panel on da right||phone: [b]Advance[/b] in da bar above da tabs||side: [b]Advance[/b] on da right>> — one click picks da mode an' rolls da dice.",
    ],
    hint: [
      `<<wide: [b]Move Battlewagon[/b]||phones: [b]Move[/b]>> is the plain move, right next to it. An Advance adds the dice to the wagon's move.`,
      `<<wide: [b]Move Battlewagon[/b]||phones: [b]Move[/b]>> is da plain move, right next to it. An Advance adds da dice to da wagon's move.`,
    ],
  },
  't3_get_movin/keep_da_roll': {
    body: [
      "Advance adds a D6 to the move — and when a roll is this important, the game offers a [b]Command Re-roll[/b] (costs 1 CP). We're keeping it: click [b]Keep the roll[/b].",
      "Advance adds a D6 to da move — an' when a roll's dis important, da game offers a [b]Command Re-roll[/b] (costs 1 CP). We're keepin' it: click [b]Keep the roll[/b].",
    ],
    hint: ['Save the CP for something bigger.', "Save da CP for somefin' bigger."],
  },
  't3_get_movin/wagon_move': {
    body: [
      "Drag the wagon's hull forward and drop it. You don't have to spend the whole move in one drag — drop it, grab it again, keep going. <<wide: The panel on the right||phones: The [b]Controls[/b] tab>> counts every inch as you go.",
      "Drag da wagon's hull forward an' drop it. Ya don't gotta spend da whole move in one drag — drop it, grab it again, keep goin'. <<wide: Da panel on da right||phones: Da [b]Controls[/b] tab>> counts every inch as ya go.",
    ],
    hint: [
      'Grab the middle of the hull. Little hops are fine — every drop adds to the total till the move is spent. <<wide: [b]Undo Model[/b]||phones: [b]Undo[/b]>> takes the last drop back.',
      "Grab da middle of da hull. Little hops is fine — every drop adds to da total till da move's spent. <<wide: [b]Undo Model[/b]||phones: [b]Undo[/b]>> takes da last drop back.",
    ],
  },
  't3_get_movin/wagon_turn': {
    body: [
      `The wagon isn't on a round base, so which way it points matters. Click <<wide: [b]⟲ 15°[/b] or [b]⟳ 15°[/b]||phones: [b]⟲[/b] or [b]⟳[/b]>> ${PANEL} — 15° a tap.<<keys:  Or grab the hull, [b]keep holding[/b] it, and tap {key:rotate_left} or {key:rotate_right}.>> Turning costs no inches.`,
      `Da wagon ain't on a round base, so which way it points matters. Click <<wide: [b]⟲ 15°[/b] or [b]⟳ 15°[/b]||phones: [b]⟲[/b] or [b]⟳[/b]>> ${PANEL_O} — 15° a tap.<<keys:  Or grab da hull, [b]keep holdin'[/b] it, an' tap {key:rotate_left} or {key:rotate_right}.>> Turnin' costs no inches.`,
    ],
    hint: [
      'No turn buttons? Click the wagon on the board to pick it again.<<keys:  The keys only turn a model you are holding: press and hold on the hull first, then tap them, then let go to drop it.>>',
      "No turn buttons? Click da wagon on da board to pick it again.<<keys:  Da keys only turn a model yer holdin': press an' hold on da hull first, den tap 'em, den let go to drop it.>>",
    ],
  },
  't3_get_movin/wagon_confirm': {
    body: [
      `Happy? [b]End This Unit's Move[/b] ${PANEL} locks the wagon in. (<<wide: [b]Undo Model[/b] and [b]Reset Unit[/b]||phones: [b]Undo[/b] and [b]Reset[/b]>> are right next to it if you're not.)`,
      `Happy? [b]End This Unit's Move[/b] ${PANEL_O} locks da wagon in. (<<wide: [b]Undo Model[/b] an' [b]Reset Unit[/b]||phones: [b]Undo[/b] an' [b]Reset[/b]>> are right next to it if ya ain't.)`,
    ],
  },
  't3_get_movin/end_phase': {
    body: [
      `The grots can stay put — units don't [i]have[/i] to move. Hit [b]End Movement Phase[/b] ${END} — and once more when the game asks if you are sure.`,
      `Da grots can stay put — units don't [i]have[/i] to move. Hit [b]End Movement Phase[/b] ${END_O} — an' once more when da game asks if yer sure.`,
    ],
  },

  // ── T4 Open Fire ──
  't4_dakka/pick_da_boyz': {
    body: [
      `Click your [b]Boyz[/b] squad — on the board or in ${ARMY}. The weapon list ${LIST} fills up with every gun they have, all saying [b](Click to Select)[/b] — nothing is aimed yet.`,
      `Click yer [b]Boyz[/b] mob — on da board or in ${ARMY_O}. Da weapon list ${LIST_O} fills up wiv every gun dey've got, all sayin' [b](Click to Select)[/b] — nuffin's aimed yet.`,
    ],
    hint: [
      'The squad of ten next to the wagon. The Warboss shoots with them — he\'s attached.',
      "Da mob of ten next to da wagon. Da Warboss shoots wiv 'em — he's attached.",
    ],
  },
  't4_dakka/aim_first_gun': {
    body: [
      `Time to aim. Click [b]Slugga[/b] in the weapon list ${LIST} to pick that gun, then click the [b]Witchseekers[/b] on the board. The row swaps from [b](Click to Select)[/b] to their name — that's one gun aimed.`,
      `Time to aim. Click [b]Slugga[/b] in da weapon list ${LIST_O} to pick dat gun, den click da [b]Witchseekers[/b] on da board. Da row swaps from [b](Click to Select)[/b] to deir name — dat's one gun aimed.`,
    ],
    hint: [
      "The Witchseekers are the only squad in range and sight, so they're the only ones this gun can aim at.",
      "Da Witchseekers are da only mob in range an' sight, so dey're da only ones dis gun can aim at.",
    ],
  },
  't4_dakka/aim_da_rest': {
    body: [
      `The Warboss is attached, so he has guns too — and any row still reading [b](Click to Select)[/b] isn't firing. Point the lot at the same squad: hit [b]Apply to 2 Remaining Weapons[/b] at the end of the weapon list ${LIST}, or click each gun and then the Witchseekers.`,
      `Da Warboss is attached, so he's got guns too — an' any row still readin' [b](Click to Select)[/b] ain't firin'. Point da lot at da same mob: hit [b]Apply to 2 Remaining Weapons[/b] at da end of da weapon list ${LIST_O}, or click each gun an' den da Witchseekers.`,
    ],
  },
  't4_dakka/confirm_dakka': {
    body: [
      `Every gun is pointed — now lock them in: click [b]Confirm (3 weapons)[/b] ${PANEL} (it counts your guns).`,
      `Every gun's pointed — now lock 'em in: click [b]Confirm (3 weapons)[/b] ${PANEL_O} (it counts yer guns).`,
    ],
  },
  't4_dakka/roll_da_dice': {
    body: [
      `The game asks how you want to roll. Every gun goes through the same three steps: [b]hit rolls[/b] against its Ballistic Skill, then [b]wound rolls[/b] (your Strength against their Toughness), then the defender's [b]saving throws[/b] — whatever gets through does damage and takes models off.
[b]Fast roll (all at once)[/b] rolls every gun in one go.
[b]Resolve weapon by weapon[/b] fires them one at a time, in the order listed: [b]Roll to wound[/b] after the hits, then [b]Next weapon[/b]. Models killed by the first gun aren't there to soak up the second.
When every gun has fired, click [b]Complete shooting for unit[/b] ${PANEL} to finish the squad's turn.`,
      `Da game asks how ya wanna roll. Every gun goes frough da same three steps: [b]hit rolls[/b] against its Ballistic Skill, den [b]wound rolls[/b] (yer Strength against deir Toughness), den da defender's [b]savin' throws[/b] — whatever gets frough does damage an' takes models off.
[b]Fast roll (all at once)[/b] rolls every gun in one go.
[b]Resolve weapon by weapon[/b] fires 'em one at a time, in da order listed: [b]Roll to wound[/b] after da hits, den [b]Next weapon[/b]. Gits killed by da first gun ain't dere to soak up da second.
When every gun's fired, click [b]Complete shooting for unit[/b] ${PANEL_O} to finish da mob's go.`,
    ],
    hint: [
      `[b]Fast roll the rest[/b] speeds up a gun you are stepping through. Nothing left to press? [b]Complete shooting for unit[/b] is ${PANEL}.`,
      `[b]Fast roll the rest[/b] speeds up a gun yer steppin' frough. Nuffin' left to press? [b]Complete shooting for unit[/b] is ${PANEL_O}.`,
    ],
  },
  't4_dakka/dice_log': {
    body: [
      `Every one of those rolls got written down. Click the [b]Dice[/b] tab <<wide: at the bottom of the right-hand column||phones: ${TABS} (slide the row to the left to find it)>> — hits, wounds and saves, all of it.`,
      `Every one of dem rolls got written down. Click da [b]Dice[/b] tab <<wide: at da bottom of da right-hand column||phones: ${TABS_O} (slide da row to da left to find it)>> — hits, wounds an' saves, da lot of it.`,
    ],
    hint: ['It sits between [b]Log[/b] and [b]Mathhammer[/b].', "It sits between [b]Log[/b] an' [b]Mathhammer[/b]."],
  },
  't4_dakka/end_phase': {
    body: [
      `The wagon and the grots could shoot too — ([b]Shoot All Remaining[/b] ${LIST} does them all in one go) — but we're saving the ammo. Hit [b]End Shooting Phase[/b] ${END}, check the phase summary, then [b]End Shooting Phase[/b] again.`,
      `Da wagon an' da grots could shoot too — ([b]Shoot All Remaining[/b] ${LIST_O} does 'em all in one go) — but we're savin' da ammo. Hit [b]End Shooting Phase[/b] ${END_O}, check da phase summary, den [b]End Shooting Phase[/b] again.`,
    ],
  },

  // ── T5 The Charge ──
  't5_ere_we_go/declare': {
    body: [
      `Click the [b]Boyz[/b] on the board or in ${ARMY}, then pick the [b]Custodian Guard[/b] — click them in the [b]Charge targets[/b] list ${LIST} [i]or[/i] just click them on the board. Then hit [b]Declare charge (1)[/b].`,
      `Click da [b]Boyz[/b] on da board or in ${ARMY_O}, den pick da [b]Custodian Guard[/b] — click 'em in da [b]Charge targets[/b] list ${LIST_O} [i]or[/i] just click da gits on da board. Den hit [b]Declare charge (1)[/b].`,
    ],
  },
  't5_ere_we_go/roll': {
    body: [
      `Hit <<wide: [b]Roll 2D6 for charge distance[/b]||phones: [b]Roll charge 2D6[/b]>> ${PANEL}. Whatever you roll is how many inches [i]every[/i] model in the squad gets — and they all have to end up within engagement range for it to count.`,
      `Hit <<wide: [b]Roll 2D6 for charge distance[/b]||phones: [b]Roll charge 2D6[/b]>> ${PANEL_O}. Whatever ya roll is how many inches [i]every[/i] model in da mob gets — an' dey all gotta end up wivin engagement range for it to count.`,
    ],
    hint: ["The game shows the rolled distance right after — that's your budget.", "Da game shows da rolled distance right after — dat's yer budget."],
  },
  't5_ere_we_go/keep_da_roll': {
    body: [
      "Nine inches — plenty. The game offers a [b]Command Re-roll[/b] on any charge roll (1 CP) in case you come up short; we don't need it. Click [b]Decline Command Re-roll[/b].",
      "Nine inches — plenty. Da game offers a [b]Command Re-roll[/b] on any charge roll (1 CP) in case ya come up short; we don't need it. Click [b]Decline Command Re-roll[/b].",
    ],
    hint: ["Save the CP. You'd only re-roll if the charge fell short.", "Save da CP. Ya'd only re-roll if da charge fell short."],
  },
  't5_ere_we_go/move_in': {
    body: [
      `Now move the squad. Drag each model — or just hit [b]Snap to Contact[/b] ${PANEL} and the whole lot piles into base contact.`,
      `Now shift da mob. Drag each model — or just hit [b]Snap to Contact[/b] ${PANEL_O} an' da whole lot piles into base contact.`,
    ],
    hint: [
      '<<wide: [b]Undo Last Model[/b]||phones: [b]Undo[/b]>> takes back one drop if you put a model somewhere wrong.',
      '<<wide: [b]Undo Last Model[/b]||phones: [b]Undo[/b]>> takes back one drop if ya put a boy somewhere daft.',
    ],
  },
  't5_ere_we_go/confirm': {
    body: [
      `Hit [b]Confirm Charge Moves[/b] ${PANEL} to finish the charge. The squad is now [i]in engagement[/i] — and charging units strike first in the Fight phase.`,
      `Hit [b]Confirm Charge Moves[/b] ${PANEL_O} to finish da charge. Da mob's now [i]in engagement[/i] — an' chargin' units strike first in da Fight phase.`,
    ],
  },
  't5_ere_we_go/end_phase': {
    body: [
      `The wagon and the grots aren't charging today. Hit [b]End Charge Phase[/b] ${END} — and once more when the game asks if you are sure.`,
      `Da wagon an' da grots ain't chargin' today. Hit [b]End Charge Phase[/b] ${END_O} — an' once more when da game asks if yer sure.`,
    ],
  },

  // ── T6 Close Combat ──
  // (the web opens the pile-in box by itself, so this step passes at once; its words show only if the box is shut)
  't6_krumpin/pile_in': {
    body: [
      'Only models within 2" of the enemy can swing — and five of your boys are stuck at the back. Their 3" pile in comes first.',
      'Only models wivin 2" of da enemy can swing — an\' five of yer boyz are stuck at da back. Deir 3" pile in comes first.',
    ],
    hint: [
      `The [b]Boyz + Warboss[/b] row ${LIST} starts it.`,
      `Da [b]Boyz + Warboss[/b] row ${LIST_O} starts it.`,
    ],
    blocked: [
      "not yet — five of your boys can't reach the Custodes. Pile them in first.",
      "not yet — five of yer boyz can't reach da Custodes. Pile 'em in first.",
    ],
  },
  't6_krumpin/pile_in_move': {
    body: [
      'Drag each back-rank boy up to 3" toward the Custodes — or hit [b]Auto Pile In[/b] and let the computer do it. When the box says the move is legal, click [b]Confirm move[/b].',
      'Drag each back-rank boy up to 3" toward da Custodes — or hit [b]Auto Pile In[/b] an\' let da computer do it. When da box says da move is legal, click [b]Confirm move[/b].',
    ],
  },
  't6_krumpin/pick_fighter': {
    body: [
      "<<wide: Click [b]Boyz + Warboss[/b] in the panel on the right||phone: Click [b]Fight[/b] in the bar above the tabs||side: Click [b]Fight[/b] on the right>> — one unit, because the boss leads that squad and they fight together. They charged, so they swing before the Custodes do.",
      "<<wide: Click [b]Boyz + Warboss[/b] in da panel on da right||phone: Click [b]Fight[/b] in da bar above da tabs||side: Click [b]Fight[/b] on da right>> — one unit, 'cos da boss leads dat mob an' dey fight togevver. Dey charged, so dey swing before da Custodes do.",
    ],
    hint: [
      `The list ${LIST} only shows units in engagement range — that's who can fight. The Warboss isn't listed on his own: he's part of the Boyz now.`,
      `Da list ${LIST_O} only shows units in engagement range — dat's who can fight. Da Warboss ain't listed on his own: he's part of da Boyz now.`,
    ],
  },
  't6_krumpin/assign_attacks': {
    body: [
      `First the game offers a stratagem: click [b]Decline EPIC CHALLENGE[/b], we'll save the CP. Then <<wide: the panel on the right||phones: the [b]Controls[/b] tab>> lists each group of models, and each fights with [b]one[/b] melee weapon. Pick a weapon for each group, pick the target, then [b]Fight![/b] The boss has his own row — his Power klaw swings in this same activation.`,
      `First da game offers a stratagem: click [b]Decline EPIC CHALLENGE[/b], we'll save da CP. Den <<wide: da panel on da right||phones: da [b]Controls[/b] tab>> lists each group of models, an' each fights wiv [b]one[/b] melee weapon. Pick a weapon for each group, pick da target, den [b]Fight![/b] Da boss has his own row — his Power klaw swings in dis same activation.`,
    ],
  },
  't6_krumpin/roll_it_out': {
    body: [
      `The dice roll ${LIST}: [b]Fast Roll ⏩[/b] rolls hits, wounds and saves in one go (or step through with [b]Roll to Wound ▶[/b]) — for the squad's choppas [i]and[/i] the boss's klaw, because it's all one activation.`,
      `Da dice roll ${LIST_O}: [b]Fast Roll ⏩[/b] rolls hits, wounds an' saves in one go (or step frough wiv [b]Roll to Wound ▶[/b]) — for da mob's choppas [i]an'[/i] da boss's klaw, 'cos it's all one activation.`,
    ],
    hint: [
      "The first button under the dice always says what's next — keep pressing it till the squad is through. One activation covers the whole unit, boss and all.",
      "Da first button under da dice always says what's next — keep pressin' it till da mob's frough. One activation covers da whole unit, boss an' all.",
    ],
  },
  't6_krumpin/enemy_swings': {
    body: [
      `Your squad has swung — boss and all, in the one activation — so it's the Custodes' turn. That's alternating activation. You see [i]their[/i] hits ${LIST}: click [b]Show Wound Roll ▶[/b], then make your saves with [b]Roll saves[/b].`,
      `Yer mob has swung — boss an' all, in da one activation — so it's da Custodes' turn. Dat's alternatin' activation. Ya see [i]deir[/i] hits ${LIST_O}: click [b]Show Wound Roll ▶[/b], den make yer saves wiv [b]Roll saves[/b].`,
    ],
    hint: [
      'Those are their dice — but the saves are yours to roll. Keep pressing the button on offer till they are done.',
      "Dem's deir dice — but da saves are yours to roll. Keep pressin' da button on offer till dey're done.",
    ],
  },
  't6_krumpin/end_phase': {
    body: [
      `Everyone that could swing has swung, so the phase is done — hit [b]End Fight Phase[/b] ${END}.`,
      `Everyone dat could swing has swung, so da phase is done — hit [b]End Fight Phase[/b] ${END_O}.`,
    ],
  },

  // ── T7 Running the Show ──
  't7_runnin_da_show/review_missions': {
    body: [
      'The Custodes had their turn — now every round opens with the [i]Command phase[/i]: bank a CP, sort your secondaries, fire off army rules. The box on screen lists the missions you can score this round and what each pays. You could [b]Replace[/b] one for 1 CP — we\'ll keep them. Click [b]Continue[/b].',
      "Da Custodes had deir go — now every round opens wiv da [i]Command phase[/i]: bank a CP, sort yer secondaries, fire off army rules. Da box on screen lists da missions ya can score dis round an' what each pays. Ya could [b]Replace[/b] one for 1 CP — we'll keep 'em. Click [b]Continue[/b].",
    ],
    hint: [
      'The same missions are listed <<wide: further down the right-hand column||phones: in the [b]Missions[/b] tab>> too, any time you want to check them.',
      'Da same missions are listed <<wide: further down da right-hand column||phones: in da [b]Missions[/b] tab>> too, any time ya wanna check \'em.',
    ],
  },
  't7_runnin_da_show/mission_choice': {
    hint: [
      'Rather choose? Set the dropdown next to each objective, then [b]Confirm Guards[/b].',
      "Rather choose? Set da dropdown next to each objective, den [b]Confirm Guards[/b].",
    ],
  },
  't7_runnin_da_show/waaagh': {
    body: [
      "Army rules get their own prompt in the Command phase. The Orks get one big one: hit [b]CALL DA WAAAGH![/b] — once per battle, every Ork can Advance and still charge, hits harder in melee and gets a 5+ invulnerable save.",
      "Army rules get deir own prompt in da Command phase. Da Orks get one big 'un: hit [b]CALL DA WAAAGH![/b] — once per battle, every Ork can Advance an' still charge, hits harder in melee an' gets a 5+ invuln.",
    ],
    hint: [
      `Said [i]Not now[/i]? The same button is still ${LIST} until the Command phase ends.`,
      `Said [i]Not now[/i]? Da same button's still ${LIST_O} till da Command phase ends.`,
    ],
  },
  't7_runnin_da_show/stratagems': {
    body: [
      'CP buys [b]stratagems[/b]. <<wide: The list in the right-hand column||phones: Open the [b]Stratagems[/b] tab — it>> shows what you can use right now, what it costs, and greys out the rest with the reason why. Have a look, then click [i]Continue[/i].',
      "CP buys [b]stratagems[/b]. <<wide: Da list in da right-hand column||phones: Open da [b]Stratagems[/b] tab — it>> shows what ya can use right now, what it costs, an' greys out da rest wiv da reason why. Have a look, den click [i]Continue[/i].",
    ],
    hint: [
      "[b]Details[/b] under each one tells you what it does.",
      "[b]Details[/b] under each one tells ya what it does.",
    ],
  },
  't7_runnin_da_show/end_command': {
    body: [
      `That's the Command phase. [b]End Command Phase[/b] ${END} moves you on to Movement — and round two runs Movement, Shooting, Charge, Fight, Scoring, same as round one.`,
      `Dat's da Command phase. [b]End Command Phase[/b] ${END_O} moves ya on to Movement — an' round two runs Movement, Shootin', Charge, Fight, Scorin', same as round one.`,
    ],
  },
};

/** The summary cards' bullets, [standard, orky]. */
export const SUMMARY_TEXT: { readonly [lessonId: string]: readonly [readonly string[], readonly string[]] } = {
  t1_basics: [
    [
      'Camera: pan and zoom anywhere on the table.',
      `Units: pick them on the board or from ${ARMY}; the datasheet has the full stats.`,
      'The [b]Log[/b] tab has the story so far, the [b]Dice[/b] tab every roll once they start.',
      `The [b]End … Phase[/b] button ${END} ends the phase. [b]End This Unit's Move[/b] only ends one unit's move.`,
      'Forgot a shortcut? <<keys: {key:hotkey_help} or >>[b]?[/b] <<wide: at the top left||phones: in the [b]☰[/b] menu>> lists them all.',
      'Next lesson: Mustering the Boyz — deployment, transports and leaders.',
    ],
    [
      "Camera: pan an' zoom anywhere on da table.",
      `Units: pick 'em on da board or from ${ARMY_O}; da datasheet has da full stats.`,
      'Da [b]Log[/b] tab has da story so far, da [b]Dice[/b] tab every roll once dey start.',
      `Da [b]End … Phase[/b] button ${END_O} ends da phase. [b]End This Unit's Move[/b] only ends one unit's move.`,
      "Forgot a shortcut? <<keys: {key:hotkey_help} or >>[b]?[/b] <<wide: at da top left||phones: in da [b]☰[/b] menu>> lists 'em all.",
      "Next lesson: Musterin' da Boyz — deployment, transports an' leaders.",
    ],
  ],
  t2_musterin: [
    [
      'Battle Formations lock in leaders, transport cargo and reserves BEFORE anyone deploys.',
      'The roll-off: roll, read the result, the winner picks who deploys first.',
      'Deploy: pick a unit, [b]Place on the board[/b], click in your zone, and [b]Confirm Deploy[/b] locks it.',
      'Turn a vehicle BEFORE you drop it — 15° a tap with <<keys: {key:rotate_left}/{key:rotate_right}, the mouse wheel or >>[b]⟲[/b] / [b]⟳[/b].<<finger:  Hold a finger down to aim; it drops when you lift.>>',
      'Placed a model badly? <<keys: Shift+click it to pick it up, then click its new spot||finger: Tap it to pick it up, then tap its new spot>>, before you confirm.',
      'Formation buttons (Single / Spread / Tight) place a whole squad quickly.',
      'You and the enemy take turns deploying. Next lesson: Get Moving.',
    ],
    [
      "Battle Formations lock in leaders, transport cargo an' reserves BEFORE anyone deploys.",
      'Da roll-off: roll, read da result, da winner picks who deploys first.',
      "Deploy: pick a unit, [b]Place on the board[/b], click in yer zone, an' [b]Confirm Deploy[/b] locks it.",
      'Turn a vehicle BEFORE ya drop it — 15° a tap wiv <<keys: {key:rotate_left}/{key:rotate_right}, da mouse wheel or >>[b]⟲[/b] / [b]⟳[/b].<<finger:  Hold a finger down to aim; it drops when ya lift.>>',
      'Placed a model wonky? <<keys: Shift+click it to pick it up, den click its new spot||finger: Tap it to pick it up, den tap its new spot>>, before ya confirm.',
      'Formation buttons (Single / Spread / Tight) place a whole squad quick.',
      "You an' da enemy take turns deployin'. Next lesson: Get Movin'.",
    ],
  ],
  t3_get_movin: [
    [
      'To get a squad out of a transport, pick its [i]Embarked[/i] row, click [b]Disembark[/b] and place each base inside the glowing ring. An attached Warboss gets out with them.',
      "Boyz that disembark can still make their own move — but only if the transport hasn't moved yet. Out first, drive after.",
      '[b]Move[/b], [b]Advance[/b] or stay still: one click picks the mode. You can also just drag to make a plain move.',
      'Drag models; <<wide: [b]Undo Model[/b] / [b]Reset Unit[/b]||phones: [b]Undo[/b] / [b]Reset[/b]>> fix mistakes.',
      'Big squad? <<keys: {key:select_all} or >>[b]Select all[/b]<<phones:  in the [b]Controls[/b] tab>> grabs the whole lot — one drag shifts them all.',
      "You don't have to spend a move in one drag — drop, grab again, the inches add up till they're gone.",
      "Turning a model with [b]⟲[/b] / [b]⟳[/b] is free in 11th — it doesn't cost a single inch of the move.",
      `[b]End This Unit's Move[/b] locks one unit. [b]End Movement Phase[/b] ${END} ends the whole phase.`,
      'Next lesson: Open Fire — shooting.',
    ],
    [
      "To get a mob out of a transport, pick its [i]Embarked[/i] row, click [b]Disembark[/b] an' place each base inside da glowin' ring. An attached Warboss gets out wiv 'em.",
      "Boyz dat disembark can still make their own move — but only if da transport ain't moved yet. Out first, drive after.",
      '[b]Move[/b], [b]Advance[/b] or stay still: one click picks da mode. Ya can also just drag to make a plain move.',
      'Drag models; <<wide: [b]Undo Model[/b] / [b]Reset Unit[/b]||phones: [b]Undo[/b] / [b]Reset[/b]>> fix mistakes.',
      "Big mob? <<keys: {key:select_all} or >>[b]Select all[/b]<<phones:  in da [b]Controls[/b] tab>> grabs da whole lot — one drag shifts 'em all.",
      "Ya don't gotta spend a move in one drag — drop, grab again, da inches add up till dey're gone.",
      "Turnin' a model wiv [b]⟲[/b] / [b]⟳[/b] is free in 11th — it don't cost a single inch of da move.",
      `[b]End This Unit's Move[/b] locks one unit. [b]End Movement Phase[/b] ${END_O} ends da whole phase.`,
      "Next lesson: Dakka Time — shootin'.",
    ],
  ],
  t4_dakka: [
    [
      'Click a unit (on the board or in the army list) to make it the shooter, then point each gun at something.',
      `Pick a gun in the weapon list ${LIST}, then click the enemy — that gun is now aimed. [b]Apply to … Remaining Weapons[/b] aims every gun left at the same target.`,
      'In a real game, if only ONE enemy is in range and sight, the guns aim themselves — we switched that off here so you get the practice.',
      '[b]Confirm (N weapons)[/b] locks the targets in; then you choose how to roll.',
      '[b]Fast roll (all at once)[/b] rolls everything; [b]Resolve weapon by weapon[/b] goes step by step.',
      'Each gun rolls to hit, then to wound, then the defender saves — kills from one gun are gone before the next fires.',
      '[b]Complete shooting for unit[/b] finishes the unit — then pick the next shooter or end the phase.',
      'The [b]Dice[/b] tab keeps every roll — check it when a result looks off.',
      "[b]Shoot All Remaining[/b] auto-fires every unit you haven't aimed yourself.",
      'Next lesson: The Charge — charging.',
    ],
    [
      "Click a unit (on da board or in da army list) to make it da shooter, den point each gun at somefin'.",
      `Pick a gun in da weapon list ${LIST_O}, den click da enemy — dat gun's now aimed. [b]Apply to … Remaining Weapons[/b] aims every gun left at da same target.`,
      "In a real game, if only ONE enemy is in range an' sight, da guns aim demselves — we switched dat off 'ere so ya get da practice.",
      '[b]Confirm (N weapons)[/b] locks da targets in; den ya choose how to roll.',
      "[b]Fast roll (all at once)[/b] rolls everyfin'; [b]Resolve weapon by weapon[/b] goes step by step.",
      'Each gun rolls to hit, den to wound, den da defender saves — kills from one gun are gone before da next fires.',
      '[b]Complete shooting for unit[/b] finishes da unit — den pick da next shooter or end da phase.',
      'Da [b]Dice[/b] tab keeps every roll — check it when a result looks fishy.',
      "[b]Shoot All Remaining[/b] auto-fires every unit ya ain't bothered aimin' yerself.",
      "Next lesson: 'Ere We Go! — chargin'.",
    ],
  ],
  t5_ere_we_go: [
    [
      'Pick the charging unit, pick the target(s) in the list or on the board, then [b]Declare charge[/b].',
      '[b]Roll 2D6[/b] — that\'s how far every model can move. Too short and the charge fails.',
      'A [b]Command Re-roll[/b] (1 CP) gets offered on the charge roll — take it if you came up short.',
      '[b]Snap to Contact[/b] moves the whole squad into base contact; drag them yourself if you want it tidy.',
      '[b]Confirm Charge Moves[/b] locks it. Charging units fight first next phase.',
      'Next lesson: Close Combat — the Fight phase.',
    ],
    [
      "Pick da chargin' unit, pick da target(s) in da list or on da board, den [b]Declare charge[/b].",
      "[b]Roll 2D6[/b] — dat's how far every model can move. Too short an' da charge fails.",
      'A [b]Command Re-roll[/b] (1 CP) gets offered on da charge roll — take it if ya came up short.',
      "[b]Snap to Contact[/b] shoves da whole mob into base contact; drag 'em yerself if ya want it tidy.",
      "[b]Confirm Charge Moves[/b] locks it. Chargin' units fight first next phase.",
      "Next lesson: Krumpin' — da Fight phase.",
    ],
  ],
  t6_krumpin: [
    [
      'The Fight phase opens with a [b]Pile in[/b] — shuffle every model up to 3" closer (or [b]Auto Pile In[/b]), then [b]Confirm move[/b]. Only models within 2" of the enemy get to swing, so this is how you get the back rank into the fight.',
      'Then pick a unit <<wide: in the panel on the right||phones: with [b]Fight[/b]>> to activate it. Units that charged swing first — [b]all[/b] of them, before the enemy gets a turn.',
      "A Warboss leading a squad is [b]part of that squad[/b] — one row, [b]Boyz + Warboss[/b], and they fight in the [b]same[/b] activation. He doesn't get a swing of his own.",
      "In the attack panel each [b]group[/b] of models picks its own weapon and target — the squad's choppas, the Nob's big choppa and the [b]Warboss's Power klaw[/b], all in the one panel. Then [b]Fight![/b]",
      '[b]Fast Roll ⏩[/b] rolls the lot; [b]Roll to Wound ▶[/b] takes it step by step.',
      'Then the enemy activates: you see [b]their[/b] hits and wounds, and you roll the saves.',
      'You and the enemy alternate activations till everyone has swung. Last lesson: Running the Show.',
    ],
    [
      'Da Fight phase opens wiv a [b]Pile in[/b] — shuffle every model up to 3" closer (or [b]Auto Pile In[/b]), den [b]Confirm move[/b]. Only models wivin 2" of da enemy get to swing, so dis is how ya get da back rank into da scrap.',
      "Den pick a unit <<wide: in da panel on da right||phones: wiv [b]Fight[/b]>> to activate it. Units dat charged swing first — [b]all[/b] of 'em, before da enemy gets a look in.",
      "A Warboss leadin' a mob is [b]part of dat mob[/b] — one row, [b]Boyz + Warboss[/b], an' dey krump in da [b]same[/b] activation. He don't get a swing of his own.",
      "In da attack panel each [b]group[/b] of models picks its own weapon an' target — da mob's choppas, da Nob's big choppa an' da [b]Warboss's Power klaw[/b], all in da one panel. Den [b]Fight![/b]",
      '[b]Fast Roll ⏩[/b] rolls da lot; [b]Roll to Wound ▶[/b] takes it step by step.',
      "Den da enemy activates: ya see [b]deir[/b] hits an' wounds, an' ya roll da saves.",
      "You an' da enemy alternate activations till everyone's swung. Last lesson: Runnin' da Show.",
    ],
  ],
  t7_runnin_da_show: [
    [
      'Every battle round starts with the [b]Command phase[/b]: +1 CP, then your secondary missions.',
      "The mission review shows what you're scoring for — [b]Replace[/b] one for 1 CP if it doesn't suit you.",
      'Army rules get their own prompt — [b]CALL DA WAAAGH![/b] is once per battle.',
      '<<wide: The column on the right lists your [b]stratagems[/b] and your missions; your army is on the left.||phones: The [b]Stratagems[/b], [b]Missions[/b] and [b]Army[/b] tabs show what your CP buys, what you score and who is left.>>',
      "That's the lot — every phase, every button. Now go fight a real battle.",
    ],
    [
      'Every battle round starts wiv da [b]Command phase[/b]: +1 CP, den yer secondary missions.',
      "Da mission review shows what yer scorin' for — [b]Replace[/b] one for 1 CP if ya don't like it.",
      'Army rules get deir own prompt — [b]CALL DA WAAAGH![/b] is once per battle.',
      "<<wide: Da column on da right lists yer [b]stratagems[/b] an' yer missions; yer army's on da left.||phones: Da [b]Stratagems[/b], [b]Missions[/b] an' [b]Army[/b] tabs show what yer CP buys, what ya score an' who's left.>>",
      "Dat's da lot — every phase, every button. Now go krump somefin' for real.",
    ],
  ],
};

const said = (t: Said): Dict => ({ text: t[0], text_orky: t[1] });

/** The lesson in the web's words: a step's own text replaces Godot's for every device; what is not here stays Godot's. */
export function applyWebText(lesson: Lesson): Lesson {
  const steps = lesson.steps.map((s) => {
    const t = STEP_TEXT[`${lesson.id}/${s.id}`];
    if (t === undefined) return s;
    const { bark, bark_orky } = (s.prompt ?? {}) as Dict;
    const barks: Dict = t.bark ? { bark: t.bark[0], bark_orky: t.bark[1] } : { ...(bark !== undefined ? { bark } : {}), ...(bark_orky !== undefined ? { bark_orky } : {}) };
    return {
      ...s,
      prompt: t.body ? { ...barks, ...said(t.body) } : { ...s.prompt, ...barks },
      ...(t.hint ? { hint: said(t.hint) } : {}),
      ...(t.blocked ? { blocked_hint: said(t.blocked) } : {}),
    };
  });
  const sum = SUMMARY_TEXT[lesson.id];
  if (sum === undefined) return { ...lesson, steps };
  const { bark, bark_orky } = (lesson.summary ?? {}) as Dict;
  return { ...lesson, steps, summary: { ...(bark !== undefined ? { bark } : {}), ...(bark_orky !== undefined ? { bark_orky } : {}), bullets: [...sum[0]], bullets_orky: [...sum[1]] } as Lesson['summary'] };
}
