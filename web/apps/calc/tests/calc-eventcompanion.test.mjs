// What the Event Companion v1.3 (October 2026) changed, as the app applies it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const R = await import('@w40k/data/rulesnote');
const G = await import('@w40k/builder-core/gameformat');
const T = await import('@w40k/data/terrain-11e');

test('the layouts are stamped with their source: v1.4, 26 redrawn, and how they were checked', () => {
  assert.equal(R.LAYOUTS_SOURCE.version, 'Event Companion v1.4');
  assert.match(R.LAYOUTS_SOURCE.note, /26 of the 45 layouts redrawn/);
  assert.ok(R.RULES_SOURCES.includes('Event Companion v1.3'));
  assert.equal(T.LAYOUTS.length, 45, 'the 45 official layouts (15 pairings x A, B, C)');
});

test('v1.3 "Base Size Guide: Wazbom Blastajet updated": 120x92mm oval', () => {
  assert.deepEqual(G.BASE_SIZE_OVERRIDES['wazbom-blastajet'], { shape: 'oval', width: 120, length: 92 });
});
