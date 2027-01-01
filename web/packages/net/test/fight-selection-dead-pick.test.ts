// The Fight step asks a seat to pick its next fighter, and the only unit it lists dies in that same step (a neighbour's mortal wounds as it is
// destroyed): the question must not stay open, or the room waits for ever on a seat with nobody to pick (new AI, seed 15460015).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { stillOpen } from '../src/index.ts';
import type { Decision } from '../src/index.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON
type Dict = { [key: string]: any };
const saved = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/fight-pick-dead-15460015.json.gz', import.meta.url))).toString()) as Dict;
const RAVEN = 'U_STORMRAVEN_GUNSHIP_A';
const pick = { current_subphase: 'REMAINING_COMBATS', selecting_player: 2, eligible_units: { [RAVEN]: { name: 'Stormraven Gunship' } } };
const asked = { id: 'd993.1', kind: 'fight_selection', player: 2, actingPlayer: 2, phase: 10, data: pick, responses: [], openedSeq: 993 } as unknown as Decision;

/** The saved game as it was, its own (older) _pending_fight_selection_data included; only the Stormraven's life changes. */
function stateWith(alive: boolean): Dict {
  const s = structuredClone(saved);
  for (const m of s.units[RAVEN].models) m.alive = alive;
  return s;
}

test('a fight selection closes when every unit it lists is dead, and stays open while one lives', () => {
  assert.equal(saved.units[RAVEN].models.some((m: Dict) => m.alive !== false), false, 'the saved game: the Stormraven is destroyed');
  assert.deepEqual(Object.keys(saved.phase_state.fight._pending_fight_selection_data.eligible_units), ['U_LIEUTENANT_WITH_COMBI_WEAPON_A'], 'the fight still keeps an older question, about a unit that lives');
  assert.equal(stillOpen(asked, stateWith(false), null), false);
  assert.equal(stillOpen(asked, stateWith(true), null), true);
});
