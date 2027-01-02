import assert from 'node:assert/strict';
import { test } from 'node:test';
import { print, sameLists, settingFor } from '../scripts/practice.ts';

test('a game played on another day still has its own lists; another list is still another list', () => {
  const played = settingFor(21000000).setup; // two made lists, each with the day it was made
  const today = new Date().toISOString().slice(0, 10);
  const on = (day: string) => ({ ...played, lists: played.lists!.map((l) => (typeof l === 'string' ? l : { ...l, text: l.text.replace(`"created_date":"${today}"`, `"created_date":"${day}"`) })) }) as unknown as typeof played;
  const dayAgo = (n: number): string => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  assert.notEqual(print(on(dayAgo(1))), print(played), 'the day is in the lists');
  assert.ok(sameLists(played, print(played)));
  assert.ok(sameLists(played, print(on(dayAgo(1)))));
  assert.ok(sameLists(played, print(on(dayAgo(30)))));
  assert.ok(!sameLists(played, print(settingFor(21000001).setup)));
});
