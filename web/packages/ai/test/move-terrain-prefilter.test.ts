// move/terrain-prefilter.ts: the pieces handed to the engine's can_move_through_11e and charge terrain
// penalty must give exactly the engine's answer over all pieces. Fuzzed over the terrain of every
// recorded codex-free game's initial board: short and long segments anywhere, near and through
// pieces, from vertices and polygon edges, centre line and swept bases of every shape, keyword sets
// that pass dense terrain or not, FLY and not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { canMoveThrough11e, chargeTerrainPenalty, type TerrainPiece } from '@w40k/engine/geometry';
import { PhaseRegistry, createContext, type State } from '@w40k/engine/core';
import { createAiContext } from '../src/context.ts';
import { createAiMemory } from '../src/memory.ts';
import { vec, type V } from '@w40k/engine/compat';
import { piecesForChargePenalty, piecesForMoveThrough } from '../src/move/terrain-prefilter.ts';
import { ABILITY_EFFECTS, REPLAY_DIR, loadAiData } from './support/setup-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- recorded JSON
type Obj = { [k: string]: any };

let seed = 777;
const rnd = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const BASES: (Obj | null)[] = [
  null,
  { base_mm: 25, base_type: 'circular', base_dimensions: {} },
  { base_mm: 40, base_type: 'circular', base_dimensions: {} },
  { base_mm: 90, base_type: 'oval', base_dimensions: { length: 90, width: 52 } },
  { base_mm: 120, base_type: 'oval', base_dimensions: {} },
  { base_mm: 100, base_type: 'rectangular', base_dimensions: { length: 100, width: 60 } },
];
const KWS: string[][] = [['INFANTRY'], ['VEHICLE'], ['MONSTER', 'TITANIC'], ['INFANTRY', 'FLY'], ['BEAST']];
const px = (p: Obj): V => vec(Math.fround(Number(p.x) * 40), Math.fround(Number(p.y) * 40));

function segments(pieces: readonly TerrainPiece[]): [V, V][] {
  const out: [V, V][] = [];
  const pts: V[] = [];
  for (const pc of pieces) for (const q of ((pc as unknown as Obj).polygon ?? []) as Obj[]) pts.push(px(q));
  for (let i = 0; i < 150; i++) {
    const a = vec(rnd() * 1760, rnd() * 2400);
    const len = [20, 80, 240, 600, 1500][i % 5];
    const t = rnd() * Math.PI * 2;
    out.push([a, vec(a.x + Math.cos(t) * len, a.y + Math.sin(t) * len)]);
  }
  for (let i = 0; i < 150 && pts.length > 1; i++) {
    const a = pts[Math.floor(rnd() * pts.length)];
    const b = pts[Math.floor(rnd() * pts.length)];
    const j = (d: number): number => (rnd() - 0.5) * d;
    out.push([vec(a.x + j(i % 3 === 0 ? 0 : 30), a.y + j(i % 3 === 0 ? 0 : 30)), vec(b.x + j(60), b.y + j(60))]);
  }
  return out;
}

test('terrain prefilter: can_move_through_11e and the charge penalty answer as over all pieces', () => {
  const files = readdirSync(REPLAY_DIR).filter((f) => f.startsWith('cf_') && f.endsWith('.json.gz')).sort();
  assert.ok(files.length >= 4);
  let blocked = 0;
  let penalised = 0;
  let dropped = 0;
  let checked = 0;
  for (const f of files) {
    const b = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(join(REPLAY_DIR, f))))) as Obj;
    const st = (b.initial_snapshot ?? b.initial_state) as Obj;
    // The AI's own feature list (engine terrainOf: categories, heights, can_move_through kept).
    const c = createAiContext({ mem: createAiMemory(), data: loadAiData(), abilityEffects: ABILITY_EFFECTS, engine: createContext({ registry: new PhaseRegistry([]) }), state: st as State });
    const pieces = c.terrain.terrainFeatures();
    assert.ok(pieces.length > 0, `${f}: terrain`);
    for (const [a, z] of segments(pieces)) {
      const ai = { x: a.x / 40, y: a.y / 40 };
      const zi = { x: z.x / 40, y: z.y / 40 };
      for (const base of BASES) {
        const extent = base === null ? 0 : Math.max(base.base_mm, base.base_dimensions.length ?? base.base_mm, base.base_dimensions.width ?? base.base_mm * 0.6) * (40 / 25.4);
        const model = base === null ? null : { ...base, position: ai };
        const kept = piecesForMoveThrough(pieces, a, z, extent);
        dropped += pieces.length - kept.length;
        for (const kw of KWS) {
          const all = canMoveThrough11e(kw, ai, zi, pieces, [], model, 11);
          const some = canMoveThrough11e(kw, ai, zi, kept, [], model, 11);
          assert.deepEqual(some, all, `${f}: can_move_through ${JSON.stringify([a, z, base, kw])}`);
          if (!all.allowed) blocked++;
          checked++;
        }
      }
      const keptP = piecesForChargePenalty(pieces, a, z);
      for (const kw of KWS) {
        for (const fly of [false, true]) {
          const all = chargeTerrainPenalty(ai, zi, fly, kw, pieces);
          const some = chargeTerrainPenalty(ai, zi, fly, kw, keptP);
          assert.ok(Object.is(some, all), `${f}: charge penalty ${JSON.stringify([a, z, kw, fly])} ${some} vs ${all}`);
          if (all > 0) penalised++;
        }
      }
    }
  }
  assert.ok(blocked > 500, `blocked ${blocked}`);
  assert.ok(penalised > 500, `penalised ${penalised}`);
  assert.ok(dropped > checked / 10, `the prefilter drops pieces (${dropped})`);
});
