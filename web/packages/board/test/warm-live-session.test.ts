// liveSessionFromBundle({ warm }): a recorded game opened mid-phase with the running phase's members
// rebuilt (Y3's warmEntryBeforeAction). g28 #440 and #531 (1-based; Y3's 0-based #439 / #530) are
// FIGHT PILE_INs: a cold entry there has no phase_state.fight (the 11e Pile In step is not live, R1's
// gap); the warm one offers PILE_IN and the recorded actions continue hash-exact to the phase end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '@w40k/engine/state';
import { warmEntryBeforeAction } from '@w40k/engine/replay';
import { liveSessionFromBundle } from '../src/index.ts';
import { availableActionsFor } from '../src/actions.ts';
import type { Dict } from '../src/flows.ts';
import { engineTables } from './support/cf-g01.ts';

const G28 = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL('../../engine/test/fixtures/replay-astartes/g28_wvc_disruption_vs_purge_the_foe_1_4028.json.gz', import.meta.url))))) as Dict;

const recorded = (i: number): Dict => {
  const a = { ...(G28.actions[i].action as Dict) };
  for (const key of Object.keys(a)) if (key.startsWith('_')) delete a[key];
  return a;
};

for (const k of [440, 531]) {
  test(`g28 #${k} (FIGHT PILE_IN), warm: Pile In is live and the recorded actions reproduce Godot's hashes to the end of the Fight phase`, () => {
    const s = liveSessionFromBundle(G28 as never, engineTables(), k, { warm: warmEntryBeforeAction });
    assert.equal(recorded(k - 1).type, 'PILE_IN');
    assert.equal(s.phase, 10);
    assert.ok(s.state.phase_state?.fight !== undefined, 'the FIGHT members are rebuilt');
    const types = (availableActionsFor(s.ctx, s.state).actions as Dict[]).map((a) => a.type);
    assert.ok(types.includes('PILE_IN'), types.join(','));
    let n = 0;
    for (let i = k - 1; i < G28.actions.length && Number(G28.actions[i].phase) === 10 && G28.actions[i].phase_completing !== true; i++) {
      const r = s.dispatch(recorded(i));
      assert.ok(r.success, `#${i + 1} ${recorded(i).type}: ${r.error}`);
      const want = G28.actions[i].state_hash_after;
      if (want !== undefined) assert.equal(s.hash, Number(want), `Godot hash after #${i + 1} ${recorded(i).type}`);
      n++;
    }
    assert.equal(n, k === 440 ? 24 : 14, 'the actions to the phase end (Y3: 24 / 14)');
    // Undo rebuilds from the warm entry with the same contexts.
    const h = s.hash;
    s.undo();
    s.dispatch(recorded(k - 1 + n - 1));
    assert.equal(s.hash, h, 'undo + redo of the last action');
  });
}

test('g28 #440 cold (no warm): no FIGHT members (the gap warm closes)', () => {
  const s = liveSessionFromBundle(G28 as never, engineTables(), 440, { seats: 'human' });
  assert.equal(s.state.phase_state?.fight, undefined);
});
