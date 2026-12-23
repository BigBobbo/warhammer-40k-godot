// The Game Log's filter chips and note box (GameLogPanel.gd: FILTER_ORDER / DEFAULT_HIDDEN_CATEGORIES,
// _refine_category_from_text, the note row -> GameEventLog.add_player_note), on the recorded game's log.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { LOG_FILTERS, categoryFromText, logCategory, mountGameLog, noteEntry, sanitizeNote, NOTE_MAX_LENGTH } from '../src/log.ts';
import { mountHud } from '../src/hud.ts';
import type { LogEntry, UiModel } from '../src/model.ts';
import { scenarios } from './scenarios.ts';
import { recordedPoints } from './fixture.ts';

const doc = (): { win: Window; host: HTMLElement } => {
  const win = new Window({ width: 1440, height: 900 });
  const host = win.document.createElement('div');
  win.document.body.appendChild(host);
  return { win, host: host as unknown as HTMLElement };
};

const lastPoint = (): { model: UiModel } => {
  const { points } = recordedPoints();
  const p = points[points.length - 1];
  return { model: { ctx: scenarios().ctx, state: p.state, viewer: 1, log: p.log, selectedUnitId: null } };
};

test('categories: GameLogPanel\'s chips in FILTER_ORDER; its text routing (_refine_category_from_text)', () => {
  assert.deepEqual(LOG_FILTERS.map((f) => f.label), ['Phase', 'Move', 'Shoot', 'Fight', 'Charge', 'Overwatch', 'VP', 'Info', 'Abilities', 'Notes', 'AI']);
  const cases: Array<[string, string]> = [
    ['Fire Overwatch with Wardens', 'overwatch'],
    ['Declare charge: Boyz -> Custodian Guard', 'charge'],
    ['Lootas → Allarus: 4 hits, 2 wounds', 'move'], // no shooting verb: Godot's MOVEMENT base stays
    ['Lootas shot at Allarus', 'shoot'],
    ['Wardens fought Boyz', 'fight'],
    ['Player 1 scored 5 VP', 'vp'],
    ['Used IN AURAMITE CLAD (1 CP) on Witchseeker Squad Alpha', 'info'],
    ['Boyz advanced 4"', 'move'],
    ['Something else', 'move'],
  ];
  for (const [t, cat] of cases) assert.equal(categoryFromText(t), cat, t);
  // A recorded action with no engine text still routes by its type's words.
  assert.equal(logCategory({ seq: 1, round: 1, phase: 9, player: 1, type: 'DECLARE_CHARGE', text: 'Declare Charge Wazdakka' }), 'charge');
  assert.equal(logCategory({ seq: 1, round: 1, phase: 9, player: 1, type: 'NOTE', text: 'P1 note: hi' }), 'note');
});

test('notes: GameEventLog.sanitize_note (one line, 240 chars) and format_player_note ("P2 note: …"); empty -> no entry', () => {
  assert.equal(sanitizeNote('  watch the\nleft flank  '), 'watch the left flank');
  assert.equal(sanitizeNote('x'.repeat(300)).length, NOTE_MAX_LENGTH);
  const { model } = lastPoint();
  const e = noteEntry(99, model.state, 2, ' charge next turn ')!;
  assert.deepEqual([e.type, e.text, e.player, e.category, e.round], ['NOTE', 'P2 note: charge next turn', 2, 'note', Number(model.state.meta.battle_round)]);
  assert.equal(noteEntry(100, model.state, 1, '   '), null);
});

test('the Game Log panel: Abilities hidden by default; Filter opens the chips; a chip hides / shows its entries; the note box emits the trimmed note, clears, and survives a log update', () => {
  const { model } = lastPoint();
  const ability: LogEntry = { seq: 900, round: 1, phase: 6, player: 1, type: 'ABILITY', text: 'P1: Stand Vigil active', category: 'ability' };
  const log = [...(model.log ?? []), ability];
  const notes: string[] = [];
  const { win, host } = doc();
  const p = mountGameLog(host, { ...model, log }, { onNote: (t) => notes.push(t) });
  const entries = (): Element[] => [...p.el.querySelectorAll('.uk-log-entry')] as unknown as Element[];
  const total = log.length;
  assert.equal(entries().length, total - 1, 'the ability line is hidden by default');
  assert.ok(!entries().some((e) => e.getAttribute('data-uk-seq') === '900'));
  assert.match(p.el.querySelector('[data-uk-logfilters]')!.textContent!, /Filter \(1 hidden\)/);
  assert.equal(p.el.querySelector('.uk-log-filters'), null, 'chips closed until Filter is pressed');
  (p.el.querySelector('[data-uk-logfilters]') as unknown as HTMLElement).click();
  const chip = (k: string): HTMLElement => p.el.querySelector(`[data-uk-logfilter="${k}"]`) as unknown as HTMLElement;
  assert.equal(p.el.querySelectorAll('[data-uk-logfilter]').length, LOG_FILTERS.length);
  assert.equal(chip('ability').getAttribute('aria-pressed'), 'false');
  // Abilities on: the line comes back.
  chip('ability').click();
  assert.equal(entries().length, total);
  // Move off: every move-category entry goes, nothing else.
  const moves = entries().filter((e) => e.getAttribute('data-uk-cat') === 'move').length;
  assert.ok(moves > 0, 'the recorded game has movement lines');
  chip('move').click();
  assert.equal(entries().length, total - moves);
  assert.ok(entries().every((e) => e.getAttribute('data-uk-cat') !== 'move'));
  assert.deepEqual([...p.hidden()], ['move']);
  // The note box: Enter / Add sends the trimmed note and clears; an empty one is not sent.
  const input = p.el.querySelector('.uk-log-note-input') as unknown as HTMLInputElement;
  const form = p.el.querySelector('form.uk-log-notebox') as unknown as HTMLFormElement;
  assert.equal(input.getAttribute('placeholder'), 'Add a note to the log…');
  input.value = '  watch the left flank ';
  (form.querySelector('button[type="submit"]') as unknown as HTMLElement).click();
  assert.deepEqual(notes, ['watch the left flank']);
  assert.equal(input.value, '');
  input.value = '   ';
  form.dispatchEvent(new win.Event('submit', { cancelable: true }) as unknown as Event);
  assert.deepEqual(notes, ['watch the left flank'], 'empty note not sent');
  // A half-typed note is not wiped by a log update (the box is outside the re-rendered list).
  input.value = 'half typed';
  const withNote = [...log, noteEntry(901, model.state, 1, 'watch the left flank')!];
  p.update({ ...model, log: withNote });
  assert.equal((p.el.querySelector('.uk-log-note-input') as unknown as HTMLInputElement).value, 'half typed');
  const noteLi = p.el.querySelector('[data-uk-seq="901"]')!;
  assert.equal(noteLi.querySelector('.uk-log-text')!.textContent, 'P1 note: watch the left flank');
  // Notes off hides it; the filters stay as set across updates.
  chip('note').click();
  assert.equal(p.el.querySelector('[data-uk-seq="901"]'), null);
  p.destroy();
});

test('the HUD passes the note box to the host (events.onNote)', () => {
  const { model } = lastPoint();
  const notes: string[] = [];
  const { host } = doc();
  const hud = mountHud(host, model, { onNote: (t) => notes.push(t) });
  const input = hud.panels.log.el.querySelector('.uk-log-note-input') as unknown as HTMLInputElement;
  input.value = 'gg';
  (hud.panels.log.el.querySelector('form.uk-log-notebox button[type="submit"]') as unknown as HTMLElement).click();
  assert.deepEqual(notes, ['gg']);
  hud.destroy();
});
