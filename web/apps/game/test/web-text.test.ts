// What the instructor card says on each of the web's screens (web-text.ts): no lesson points at a place or a button
// that screen does not have. (That the named controls really are on screen is checked live: e2e/tutorial.ts.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { checklistLabel, deviceText, field, parseLesson, promptBody, type Dict, type Lesson } from '@w40k/tutorial';
import { applyOverrides } from '../src/ui/tutorial/overrides.ts';
import { STEP_TEXT, SUMMARY_TEXT, webWords, type Screen } from '../src/ui/tutorial/web-text.ts';

const DIR = new URL('../../../../40k/data/tutorials/lessons/', import.meta.url);
const LESSONS: Lesson[] = readdirSync(DIR).filter((n) => n.endsWith('.json')).sort().map((f) => {
  const p = parseLesson(JSON.parse(readFileSync(new URL(f, DIR), 'utf8')));
  if (!p.ok) throw new Error(`${f}: ${p.errors.join('; ')}`);
  return p.lesson;
});
const SCREENS: { [name: string]: Screen } = {
  desktop: { layout: 'wide', device: 'kbm' },
  tablet: { layout: 'wide', device: 'touch' },
  phone: { layout: 'phone', device: 'touch' },
  'phone on its side': { layout: 'side', device: 'touch' },
  'narrow window': { layout: 'phone', device: 'kbm' },
};
/** Godot's screen and its pad: nowhere on the web. */
const GODOT = /big red|toolbar|(Game|Dice) Log|down (the|da) left|left panel|top[ -]right|radio|Confirm Movement Mode|Keep Roll|All → |▲|Steam Deck|\bpad\b|D-pad|bumper|\bR3\b|\bL3\b|Controller|command panel|\[S\]|unit card|WEAPON RESOLUTION|UNITS THAT CAN FIGHT|\{(?!key:)/i;
const WIDE_ONLY = /panel on (the|da) right|list on (the|da) left|right-hand column(?!, den|, then)|at (the|da) top of (the|da) screen/i;
const PHONE_ONLY = /\[b\](Controls|Army|Unit|Missions|Stratagems)\[\/b\] tab|☰|above (the|da) tabs|Choose a unit/i;
const KEYS = /\bclick|mouse|wheel|\[b\]Shift|Shift\+|Ctrl|\{key:|arrow keys|\bpress (and|an') hold/i;

function* said(lesson: Lesson, s: Screen): Generator<[string, string]> {
  for (const voice of ['standard', 'orky'] as const) {
    for (const st of lesson.steps) {
      if (st.device === 'pad') continue;
      const at = `${lesson.id}/${st.id} ${voice}`;
      yield [`${at} bark`, field(st.prompt, 'bark', voice)];
      yield [`${at} body`, promptBody(st, s.device, voice)];
      yield [`${at} hint`, deviceText(st, 'hint', s.device, voice)];
      yield [`${at} blocked`, deviceText(st, 'blocked_hint', s.device, voice)];
      for (const it of st.checklist?.items ?? []) yield [`${at} checklist`, checklistLabel(it, s.device, voice)];
    }
    const sum = lesson.summary as unknown as Dict;
    yield [`${lesson.id} ${voice} summary`, field(sum, 'bark', voice)];
    for (const b of sum[voice === 'orky' ? 'bullets_orky' : 'bullets'] as string[]) yield [`${lesson.id} ${voice} summary`, b];
  }
}

test('no lesson text points at a place, a button or a device the screen it is on does not have', () => {
  let seen = 0;
  for (const [name, screen] of Object.entries(SCREENS)) for (const lesson of LESSONS.map((l) => applyOverrides(l))) for (const [where, raw] of said(lesson, screen)) {
    if (raw === '') continue;
    seen++;
    const text = webWords(raw, screen).replaceAll('Click to Select', '');
    const at = `${name}: ${where}: ${text}`;
    assert.doesNotMatch(text, /<<|>>|\|\||undefined|  /, at);
    assert.equal((text.match(/\[b\]/g) ?? []).length, (text.match(/\[\/b\]/g) ?? []).length, at);
    assert.doesNotMatch(text, GODOT, at);
    assert.doesNotMatch(text, screen.layout === 'wide' ? PHONE_ONLY : WIDE_ONLY, at);
    if (screen.device === 'touch') assert.doesNotMatch(text, KEYS, at);
    if (screen.layout === 'side') assert.doesNotMatch(text, /along (the|da) bottom|bar above (the|da) tabs/i, at);
  }
  assert.ok(seen > 1000, `${seen} texts read`);
});

test('every web text names a lesson step that exists, in both voices', () => {
  const steps = new Set(LESSONS.flatMap((l) => l.steps.map((s) => `${l.id}/${s.id}`)));
  assert.deepEqual(Object.keys(STEP_TEXT).filter((k) => !steps.has(k)), []);
  assert.deepEqual(Object.keys(SUMMARY_TEXT).sort(), LESSONS.map((l) => l.id).sort());
  for (const [std, orky] of Object.values(SUMMARY_TEXT)) assert.equal(std.length, orky.length);
});

test('webWords: the first case that holds, cases inside cases, click -> tap for a finger', () => {
  const t = 'Click <<wide: left||phones: the tab <<phone: below||side: beside>>>>.<<keys:  Or press Q.>>';
  assert.equal(webWords(t, SCREENS.desktop), 'Click left. Or press Q.');
  assert.equal(webWords(t, SCREENS.tablet), 'Tap left.');
  assert.equal(webWords(t, SCREENS.phone), 'Tap the tab below.');
  assert.equal(webWords(t, SCREENS['phone on its side']), 'Tap the tab beside.');
  assert.throws(() => webWords('<<fridge: x>>', SCREENS.desktop), /unknown case/);
});
