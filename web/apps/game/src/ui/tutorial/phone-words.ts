// The lessons' words on a phone (WEB DEVIATION, .llm/web-deviations.md "phone layout"): Godot's texts point at a panel
// "on the right", a toolbar along the bottom and a red button in the top right-hand corner; on the web's phone layout the
// panel is a sheet behind the tabs, its next actions are in the bar at the bottom, and the ? card is behind ☰.
// Applied to the raw text (BBCode still in it), in both voices.
const the = '(?:the|da)';
const WORDS: ReadonlyArray<[RegExp, string]> = [
  // the ? card
  [new RegExp(`\\[b\\]\\[\\?\\]\\[/b\\] on ${the} toolbar`, 'gi'), '[b]☰[/b] at the top, then [b]? Shortcuts[/b],'],
  [new RegExp(`${the} \\[b\\]\\[\\?\\]\\[/b\\] button sits near ${the} right(?:-hand)? end of ${the} toolbar along ${the} bottom of ${the} screen`, 'gi'), '[b]? Shortcuts[/b] is in the [b]☰[/b] menu, top left'],
  [/\[b\]Close\[\/b\] \(or \[b\]\[\?\]\[\/b\] again\)/gi, '[b]×[/b]'],
  // the End button
  [new RegExp(`(${the}|that|dat) big red button up in ${the} top right-hand corner`, 'gi'), '$1 big button in the bar at the bottom'],
  [/big red button/gi, 'big [b]End[/b] button at the bottom'],
  // lists of units
  [new RegExp(`(?:pick (?:them|'em) from) ${the} unit list on ${the} right`, 'gi'), 'Pick them in the [b]Controls[/b] tab'],
  [new RegExp(`${the} unit list is top-right`, 'gi'), 'The unit list is the [b]Army[/b] tab at the bottom'],
  [new RegExp(`in ${the} unit list(?: on ${the} right)?`, 'gi'), 'in the [b]Army[/b] tab'],
  [new RegExp(`(\\[b\\][^\\[]+\\[/b\\]) under \\[b\\]Off the board\\[/b\\](?: on ${the} right)?`, 'gi'), '$1 in the [b]Controls[/b] tab'],
  // the log
  [new RegExp(` on ${the} panel down ${the} left`, 'gi'), ' at the bottom (swipe the tabs left)'],
  [new RegExp(`${the} panel down ${the} left`, 'gi'), 'The [b]Log[/b] tab'],
  [/\[b\]\[S\] Stratagems\[\/b\] at (?:the|da) bottom/gi, 'the [b]Stratagems[/b] tab'],
  // the panel's own buttons: in the bar, the rest in Controls
  [new RegExp(` (?:in|on) ${the} toolbar(?: along ${the} bottom)?`, 'gi'), ' in the bar at the bottom or [b]Controls[/b]'],
  [new RegExp(` in ${the} weapon list on ${the} right`, 'gi'), ' in the weapon list'],
  [new RegExp(`${the} weapon list on ${the} right`, 'gi'), 'The weapon list'],
  [new RegExp(` in ${the} (?:[A-Z ]+ )?panel on ${the} right`, 'g'), ' at the bottom'],
  [new RegExp(` on ${the} right(?! of|-hand)`, 'gi'), ''],
];

/** The web panel's own names for the move buttons (Godot: End This Unit's Move / Undo Model / Reset Unit), every device. */
const WEB: ReadonlyArray<[RegExp, string]> = [
  [/End This Unit's Move/g, 'Finish move'],
  [/Undo Model/g, 'Undo'],
  [/Reset Unit/g, 'Reset unit'],
];
export const webWords = (text: string): string => WEB.reduce((t, [re, to]) => t.replace(re, to), text);

export function phoneWords(text: string): string {
  const orky = /\bda\b/i.test(text);
  const say = (s: string): string => (orky ? s.replace(/\bthe\b/g, 'da').replace(/\bThe\b/g, 'Da') : s);
  return WORDS.reduce((t, [re, to]) => t.replace(re, say(to)), text);
}
