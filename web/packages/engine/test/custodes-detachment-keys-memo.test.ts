// CustodesDetachments reads a player's detachment keys through a per-faction memo (perf: the OC and
// attack-modifier hooks ask per model). Exactness: after every kind of change to the faction's
// `detachment` / `detachments` — replaced, edited in place, grown, shrunk, non-string items, the
// faction dictionary swapped — detachmentsOf / hasDet answer what player_detachment_keys answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playerDetachmentKeys } from '../src/data/army/army-detachments.ts';
import { detachmentsOf, hasDet } from '../src/codex/custodes/detachments.ts';

type Dict = { [key: string]: any };

test('Custodes detachment keys memo = player_detachment_keys after in-place and wholesale changes', () => {
  const state: Dict = { factions: { '1': { name: 'Adeptus Custodes', detachment: 'Shield Host', detachments: ['Shield Host', "Talons of the Emperor"] }, '2': { detachment: 'War Horde' } } };
  const steps: Array<[string, (s: Dict) => void]> = [
    ['as built', () => undefined],
    ['primary replaced', (s) => { s.factions['1'].detachment = 'Lions of the Emperor'; }],
    ['list item edited in place', (s) => { s.factions['1'].detachments[1] = 'Auric Champions'; }],
    ['list grown in place', (s) => { s.factions['1'].detachments.push('Null Maiden Vigil'); }],
    ['list shrunk in place', (s) => { s.factions['1'].detachments.length = 1; }],
    ['list replaced', (s) => { s.factions['1'].detachments = ['Solar Spearhead', 'Shield Host']; }],
    ['list removed', (s) => { delete s.factions['1'].detachments; }],
    ['non-string item', (s) => { s.factions['1'].detachments = [{ name: 'Shield Host' }, 'Auric Champions']; }],
    ['back to strings', (s) => { s.factions['1'].detachments = ['Auric Champions']; }],
    ['faction dictionary swapped', (s) => { s.factions['1'] = { detachment: 'Talons of the Emperor', detachments: ['Talons of the Emperor'] }; }],
    ['factions swapped', (s) => { s.factions = { '1': { detachment: 'Shield Host' } }; }],
  ];
  let checked = 0;
  let held = 0;
  for (const [label, change] of steps) {
    change(state);
    for (const player of [0, 1, 2, 3]) {
      const want = playerDetachmentKeys(player, state.factions ?? {});
      for (let rep = 0; rep < 2; rep++) {
        const got = detachmentsOf(state, player);
        assert.deepEqual(got, want, `${label}: P${player} detachmentsOf (call ${rep + 1})`);
        got.push('mutated by the caller');
        for (const det of ['shield host', 'lions of the emperor', 'auric champions', 'talons of the emperor', 'war horde', 'null maiden vigil', 'solar spearhead', 'mutated by the caller']) {
          const yes = want.includes(det);
          assert.equal(hasDet(state, player, det), yes, `${label}: P${player} hasDet ${det}`);
          checked++;
          if (yes) held++;
        }
      }
    }
  }
  assert.ok(checked > 300 && held > 30, `${checked} answers checked, ${held} of them a detachment the player has`);
});
