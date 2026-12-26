// The tutorial's directions on a phone (phone-words.ts): no lesson points at a place the phone layout does not have.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { touchify } from '@w40k/tutorial';
import { phoneWords } from '../src/ui/tutorial/phone-words.ts';
import { OVERRIDES } from '../src/ui/tutorial/overrides.ts';

const DIR = new URL('../../../../40k/data/tutorials/lessons/', import.meta.url);
const ELSEWHERE = /on (the|da) right(?! of|-hand)|toolbar|big red|down (the|da) left|top-right/i;

test('no lesson text a phone shows points at a right-hand panel, a toolbar or a red button', () => {
  let seen = 0;
  for (const f of readdirSync(DIR).filter((n) => n.endsWith('.json'))) {
    const lesson = JSON.parse(readFileSync(new URL(f, DIR), 'utf8')) as { id: string; steps: Array<{ id: string; prompt?: object; hint?: object }> };
    for (const s of lesson.steps) {
      const over = (OVERRIDES as Record<string, { prompt?: object; hint?: object } | undefined>)[`${lesson.id}/${s.id}`];
      const texts = { ...s.prompt, ...over?.prompt } as Record<string, string>;
      const hints = { ...s.hint, ...over?.hint } as Record<string, string>;
      for (const [k, v] of [...Object.entries(texts), ...Object.entries(hints)]) {
        if (typeof v !== 'string' || k.startsWith('pad')) continue;
        seen++;
        const said = phoneWords(touchify(v));
        assert.doesNotMatch(said, ELSEWHERE, `${lesson.id}/${s.id} ${k}: ${said}`);
      }
    }
  }
  assert.ok(seen > 100, `${seen} texts read`);
});

test('both voices', () => {
  assert.equal(phoneWords('Hit the big red button to end the Charge phase.'), 'Hit the big [b]End[/b] button at the bottom to end the Charge phase.');
  assert.equal(phoneWords('Hit da big red button to end da Charge phase.'), 'Hit da big [b]End[/b] button at da bottom to end da Charge phase.');
  assert.equal(phoneWords('Hit [b]Confirm Deploy[/b] in da panel on da right to lock it in.'), 'Hit [b]Confirm Deploy[/b] at da bottom to lock it in.');
});
