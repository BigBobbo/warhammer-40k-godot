// MainMenu._sort_army_options ("Sort By:"): Alphabetical by name, Newest First by created_date (a list with no date last).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sortArmyOptions } from '../src/core/cloud-armies.ts';
import type { ArmyOption } from '../src/core/cloud-armies.ts';

const opts: ArmyOption[] = [
  { id: 'orks', name: 'Orks 2000', source: 'local', date: '2025-01-10' },
  { id: 'custodes', name: 'adeptus custodes', source: 'local', date: '2025-03-01' },
  { id: 'cloud1', name: 'My List', source: 'cloud' },
  { id: 'bw', name: 'battlewagons', source: 'local', date: '2026-05-02' },
];

test('Alphabetical: by name (Godot compares the strings as they are)', () => {
  assert.deepEqual(sortArmyOptions(opts, 'alphabetical').map((o) => o.id), ['cloud1', 'orks', 'custodes', 'bw']);
});

test('Newest First: by created_date descending, undated last; the input is not changed', () => {
  assert.deepEqual(sortArmyOptions(opts, 'newest_first').map((o) => o.id), ['bw', 'custodes', 'orks', 'cloud1']);
  assert.deepEqual(opts.map((o) => o.id), ['orks', 'custodes', 'cloud1', 'bw']);
});
