// The TS-only fast paths behind the FIRE OVERWATCH offer list (the
// movement_phase_end window) and every base-aware LoS check:
//   * lineClear11ePx            == lineOfSight11ePx(...).hasLos
//   * modelTerrainPx            == piecesModelWithinPx / visibilityExclusionsPx per model
//   * fireOverwatchOfferTargets11e on Godot's state at every Movement end of
//     the codex-free games: the fingerprint of the lists from before the
//     fast paths (scripts/bench-overwatch-offers.ts covers the whole corpus).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReplayFile } from '../src/replay/cli.ts';
import { toReplaySource } from '../src/replay/source.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import { fireOverwatchOfferTargets11e } from '../src/stratagems/core/overwatch.ts';
import { Phase } from '../src/state/schema.ts';
import { buildAreaGroupMap, modelTerrainPx, piecesModelWithinPx, prepPieces, visibilityExclusionsPx } from '../src/geometry/terrain.ts';
import { buildPairContextPx, lineClear11ePx, lineOfSight11ePx } from '../src/geometry/los.ts';
import { terrainPieceInches } from '../src/rules/targeting-geometry.ts';
import { vec } from '../src/compat/f32.ts';
import type { GeomModel } from '../src/geometry/bases.ts';

type O = { [k: string]: any };
const DIR = fileURLToPath(new URL('./fixtures/replay/', import.meta.url));
const DIR_LEGACY = DIR.replace(/replay\/$/, 'replay-legacy-2.0/');
const CF = readdirSync(DIR).filter((f) => /^cf_.*\.json\.gz$/.test(f)).sort();
/** The lists the code before the fast paths built (sha256 of the lines, first 16 hex). */
const FINGERPRINT = '549c0c90d93af716';
const OFFERED = 37;
const load = (f: string) => toReplaySource(readReplayFile(DIR + f) as O, basename(f));
/** The recording the fingerprint was taken on: the exporter 2.0.0 one when test/fixtures/replay-legacy-2.0 keeps it (2.1.0 re-recordings insert phase-completing steps, which shifts the step indices in the lines). */
const loadOracle = (f: string) => toReplaySource(readReplayFile((existsSync(DIR_LEGACY + f) ? DIR_LEGACY : DIR) + f) as O, basename(f));

/** Deterministic pseudo-random stream (xorshift32). */
function rng(seed: number): () => number {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    return x / 0x100000000;
  };
}

test('lineClear11ePx and modelTerrainPx equal the full kernels on every cf terrain layout (random models and lines)', () => {
  let lines = 0;
  let models = 0;
  for (const f of CF) {
    const raw = (load(f).initialState as O).board.terrain_features as O[];
    const pieces = raw.map(terrainPieceInches);
    const px = prepPieces(pieces);
    const groupMap = buildAreaGroupMap(pieces);
    const r = rng(lines + 7);
    const model = (): GeomModel => ({ position: { x: r() * 44, y: r() * 60 }, base_mm: [25, 32, 40, 60][Math.floor(r() * 4)], elevation_inches: r() < 0.2 ? 4 : 0 } as unknown as GeomModel);
    for (let i = 0; i < 400; i++) {
      const a = model();
      const b = model();
      const ex = visibilityExclusionsPx(a, b, px, groupMap);
      const ta = modelTerrainPx(a, px)!;
      const tb = modelTerrainPx(b, px)!;
      assert.deepEqual(ta.overlap, piecesModelWithinPx(a, px));
      models++;
      const groups = new Set([...ta.overlap, ...tb.overlap].map((p) => groupMap.get(p.id) ?? 'id:' + p.id));
      assert.deepEqual([...groups].sort(), [...ex.groups].sort());
      assert.deepEqual([...new Set([...ta.centerIn, ...tb.centerIn])].sort(), [...ex.featureIds].sort());
      const ctx = buildPairContextPx(a, b, px, groupMap);
      for (let k = 0; k < 6; k++) {
        const from = vec(r() * 1760, r() * 2400);
        const to = vec(r() * 1760, r() * 2400);
        assert.equal(lineClear11ePx(from, to, px, ctx), lineOfSight11ePx(from, to, px, ctx).hasLos);
        lines++;
      }
    }
  }
  assert.ok(lines > 5000 && models > 1000, `${lines} lines, ${models} models`);
});

test('FIRE OVERWATCH offer lists at every Movement end of the cf games are the pre-fast-path lists', () => {
  const out: string[] = [];
  for (const f of CF) {
    const src = loadOracle(f);
    const ctx = engineContextFor(src, {});
    const g = cloneValue(src.initialState) as O;
    for (let i = 0; i < src.steps.length; i++) {
      const st = src.steps[i];
      if (st.kind === 'phase' && Number(g.meta?.phase) === Phase.MOVEMENT && st.phase === Phase.SHOOTING) {
        const p = Number(g.meta.active_player) === 1 ? 2 : 1;
        out.push(`${f}#${i} ${JSON.stringify(fireOverwatchOfferTargets11e(ctx, g, p))}`);
      }
      for (const b of st.batches ?? []) applyChanges(g, b.changes);
    }
  }
  assert.equal(out.length, 40);
  assert.equal(out.filter((l) => !l.endsWith(' []')).length, OFFERED, 'movement ends with an offer');
  assert.equal(createHash('sha256').update(out.join('\n')).digest('hex').slice(0, 16), FINGERPRINT);
});
