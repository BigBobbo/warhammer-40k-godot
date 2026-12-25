// The New Game screen's Force Disposition follows the seat's army (core/dispositions.ts; Godot MainMenu
// _refresh_disposition_options, multi_detachment_builder_cloud_army step 8): the dispositions the army's detachments do not
// give are greyed out, a new army defaults to its own pick, an unknown army keeps every disposition.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dispositionChoice } from '../src/core/dispositions.ts';

const ARMY_TABLES = JSON.parse(readFileSync(fileURLToPath(import.meta.resolve('@w40k/engine/data/generated/army-40kdc.json')), 'utf8'));
const OPTIONS = [
  { id: 'take_and_hold', name: 'Take and Hold' },
  { id: 'disruption', name: 'Disruption' },
  { id: 'reconnaissance', name: 'Reconnaissance' },
  { id: 'purge_the_foe', name: 'Purge the Foe' },
  { id: 'priority_assets', name: 'Priority Assets' },
];
// the builder's multi-detachment export (e2e-multi-detachment.mjs): Lions of the Emperor + Solar Watch + Null Maiden Vigil, Reconnaissance
const MULTI = { faction: { name: 'Adeptus Custodes', detachment: 'Lions of the Emperor', detachments: ['Lions of the Emperor', 'Solar Watch', 'Null Maiden Vigil'], force_disposition: 'reconnaissance' }, units: {} };

test('a multi-detachment army: only the dispositions its detachments give; a new army defaults to its own pick', () => {
  const c = dispositionChoice(ARMY_TABLES, MULTI, OPTIONS, 'take_and_hold', true);
  assert.deepEqual([...c.allowed].sort(), ['disruption', 'reconnaissance']);
  assert.deepEqual([...c.disabled].sort(), ['priority_assets', 'purge_the_foe', 'take_and_hold']);
  assert.equal(c.declared, 'reconnaissance');
  assert.equal(c.target, 'reconnaissance');
  assert.equal(c.tooltip, 'Given by Lions of the Emperor + Solar Watch + Null Maiden Vigil: Disruption, Reconnaissance');
});

test('the same army again: an allowed current pick stays; a disallowed one moves to the declared pick, else the first allowed', () => {
  assert.equal(dispositionChoice(ARMY_TABLES, MULTI, OPTIONS, 'disruption', false).target, 'disruption');
  assert.equal(dispositionChoice(ARMY_TABLES, MULTI, OPTIONS, 'purge_the_foe', false).target, 'reconnaissance');
  const noPick = { faction: { ...MULTI.faction, force_disposition: '' }, units: {} };
  assert.equal(dispositionChoice(ARMY_TABLES, noPick, OPTIONS, 'purge_the_foe', true).target, 'disruption');
});

test('a single detachment: Taktikal Brigade gives Take and Hold only; the dash form of the pick is read as the game id', () => {
  const ork = { faction: { name: 'Orks', detachment: 'Taktikal Brigade', force_disposition: 'take-and-hold' }, units: {} };
  const c = dispositionChoice(ARMY_TABLES, ork, OPTIONS, 'disruption', true);
  assert.deepEqual(c.allowed, ['take_and_hold']);
  assert.equal(c.target, 'take_and_hold');
  assert.equal(c.disabled.length, 4);
});

test('an army the dataset does not know (or one that could not be read) keeps every disposition and the current pick', () => {
  const odd = { faction: { name: 'Homebrew', detachment: 'Not A Detachment' }, units: {} };
  for (const army of [odd, null]) {
    const c = dispositionChoice(ARMY_TABLES, army, OPTIONS, 'purge_the_foe', true);
    assert.deepEqual(c.allowed, []);
    assert.deepEqual(c.disabled, []);
    assert.equal(c.target, 'purge_the_foe');
    assert.equal(c.tooltip, 'Force Disposition');
  }
});
