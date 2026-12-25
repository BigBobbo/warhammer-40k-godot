// A unit destroyed while in reserves (AI4 / coordinator, from Z2's cf_g01 seq-439 run: Deffkoptas B, Warbikers C and D,
// every model dead, the status still IN_RESERVES as Godot leaves it): boardView's offBoard says so instead of 'in reserves'.
// Fixture: that run's room state, P2 made active, and (TEST SETUP) the dead models' current_wounds set to 0: the run had
// alive=false with wounds left, which the save loader's alive/wounds repair would turn back into live models.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { boardView } from '../src/view.ts';
import type { Dict } from '../src/flows.ts';

const DEAD = ['U_DEFFKOPTAS_B', 'U_WARBIKERS_C', 'U_WARBIKERS_D'];

test('offBoard: a unit destroyed in reserves is "destroyed in reserves"; a live one stays "in reserves"', () => {
  const r = loadSave(readFileSync(new URL('./fixtures/z2_dead_reserves_seq439.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  const st = r.state as Dict;
  for (const u of DEAD) assert.ok(st.units[u].status === 7 && st.units[u].models.every((m: Dict) => m.alive === false), `${u}: in reserves, every model dead`);
  const off = boardView(st as never).offBoard;
  for (const u of DEAD) assert.equal(off.find((o) => o.id === u)?.why, 'destroyed in reserves', u);
  // the same state with one model of a dead unit alive again: back to 'in reserves'
  st.units.U_WARBIKERS_D.models[0].alive = true;
  st.units.U_WARBIKERS_D.models[0].current_wounds = 1;
  assert.equal(boardView(st as never).offBoard.find((o) => o.id === 'U_WARBIKERS_D')?.why, 'in reserves');
});
