// RulesEngine.resolve_transport_destruction on a board WITH terrain against
// Godot's (40k/tools/parity/export_transport_terrain_goldens.gd): the 18.05
// emergency-disembark placement rejects spots where
// Measurement.model_overlaps_any_wall says the terrain forbids the base
// (TerrainManager walls + solid_terrain_endpoint_blocker_11e). The engine's
// default check is phases/setup/placement.ts modelOverlapsAnyWall over the
// live state's board.terrain_features (no opts.terrainBlocks given).
// Compared: the result, the board after and every die drawn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cloneValue } from '../src/core/diff.ts';
import { resolveTransportDestruction } from '../src/damage/transport-destruction.ts';
import { ctxFor, recording } from './support/allocation-goldens.ts';

type O = Record<string, any>;
const G = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-transport-terrain-goldens.json.gz', import.meta.url))).toString('utf8')) as O;

/** The golden's board with the layout's terrain put back (recorded once in the golden). */
function withTerrain(board: O): O {
  const b = cloneValue(board) as O;
  b.board.terrain_features = cloneValue(G.terrain_features);
  return b;
}
const strip = (b: O): O => {
  const out = cloneValue(b) as O;
  delete out.board.terrain_features;
  return out;
};

test('resolve_transport_destruction on a terrain board matches Godot (model_overlaps_any_wall in the 18.05 placement)', () => {
  const tally = { cases: 0, terrain_changed_placement: 0 };
  for (const c of G.cases as O[]) {
    const key = `${c.piece} ${JSON.stringify(c.offset)} ${c.variant} seed${c.seed}`;
    const board = withTerrain(c.input);
    const rec = recording(c.seed);
    const out = resolveTransportDestruction({ ctx: ctxFor('human'), state: board }, 'U_RHINO', board, rec.rng);
    assert.deepEqual(out, c.out, key);
    assert.deepEqual(strip(board), c.board_after, `${key}: board`);
    assert.deepEqual(rec.calls, c.rng.calls, `${key}: draws`);
    // The same destruction with no terrain on the board: where it differs, the terrain check decided a placement.
    const bare = cloneValue(c.input) as O;
    const out2 = resolveTransportDestruction({ ctx: ctxFor('human'), state: bare }, 'U_RHINO', bare, recording(c.seed).rng);
    if (JSON.stringify(out2) !== JSON.stringify(out)) tally.terrain_changed_placement += 1;
    tally.cases += 1;
  }
  console.log(`transport destruction on terrain: ${JSON.stringify(tally)}`);
  assert.ok(tally.cases > 0 && tally.terrain_changed_placement > 0, 'the terrain decided at least one placement');
});
