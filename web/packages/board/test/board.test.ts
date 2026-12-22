// Board renderer: SVG snapshots of a recorded game (cf_g01) at 3 actions, and
// the bundle reconstruction checked against Godot's recorded state hashes.
//   UPDATE=1 node --test test/board.test.ts   rewrites test/snapshots/*.svg
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { computeStateHash, parseGodotJson } from '@w40k/engine/state';
import { actionCount, actionLabel, boardView, renderBoardSvg, resolveAnchor, stateAtAction } from '../src/index.ts';
import type { BundleLike } from '../src/index.ts';

// The 2.0.0 recording the SVG snapshots were made from (exporter 2.1.0 re-recordings add the phase-completing actions).
const FIXTURE = new URL('../../engine/test/fixtures/replay-legacy-2.0/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
const B = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(FIXTURE)))) as BundleLike & { [k: string]: any };

/** First action index (1-based count) whose action has `type` and phase, else throws. */
function after(type: string, nth = 1): number {
  let k = 0;
  for (let i = 0; i < B.actions.length; i++) if (String(B.actions[i].action?.type) === type && ++k === nth) return i + 1;
  throw new Error(`no ${type} #${nth}`);
}

const CASES: Array<{ name: string; n: () => number }> = [
  { name: 'cf_g01-deployed', n: () => resolveAnchor(B, 'first-turn') },
  { name: 'cf_g01-after-first-movement', n: () => after('END_MOVEMENT') },
  { name: 'cf_g01-r3-after-fight', n: () => resolveAnchor(B, 'r3-fight') },
];

test('stateAtAction reproduces Godot state_hash_after at sampled actions', () => {
  const N = actionCount(B);
  assert.ok(N > 100, `cf_g01 has ${N} actions`);
  assert.equal(computeStateHash(stateAtAction(B, 0)), B.initial_state_hash, 'initial');
  for (const n of [1, 7, Math.floor(N / 3), Math.floor(N / 2), N - 1, N, ...CASES.map((c) => c.n())]) {
    assert.equal(computeStateHash(stateAtAction(B, n)), B.actions[n - 1].state_hash_after, `after action ${n} (${actionLabel(B, n)})`);
  }
});

for (const c of CASES) {
  test(`SVG snapshot: ${c.name}`, () => {
    const n = c.n();
    const state = stateAtAction(B, n);
    const svg = renderBoardSvg(state, { caption: actionLabel(B, n) });
    assert.equal(renderBoardSvg(state, { caption: actionLabel(B, n) }), svg, 'deterministic');
    const file = new URL(`./snapshots/${c.name}.svg`, import.meta.url);
    if (process.env.UPDATE === '1') writeFileSync(file, svg + '\n');
    assert.ok(existsSync(file), `snapshot ${c.name}.svg missing (UPDATE=1 to write)`);
    assert.equal(svg + '\n', readFileSync(file, 'utf8'), `${c.name}.svg changed (UPDATE=1 to accept)`);
  });
}

test('view: every deployed unit drawn with the engine base shapes, ovals in the engine orientation', () => {
  const state = stateAtAction(B, CASES[0].n());
  const v = boardView(state);
  assert.equal(v.widthPx, 44 * 40);
  assert.equal(v.heightPx, 60 * 40);
  assert.equal(v.zones.length, 2);
  assert.ok(v.terrain.length > 0, 'terrain');
  assert.ok(v.objectives.length > 0, 'objectives');
  const drawn = new Set(v.units.map((u) => u.id));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
  for (const [id, u] of Object.entries(state.units as { [k: string]: any })) {
    if (drawn.has(id)) continue;
    assert.ok(v.offBoard.some((o) => o.id === id), `${id} neither drawn nor listed off-board`);
    void u;
  }
  for (const u of v.units)
    for (const m of u.models) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
      const src = (state.units[u.id].models as any[]).find((x) => String(x.id) === m.modelId);
      assert.ok(m.x >= 0 && m.x <= v.widthPx && m.y >= 0 && m.y <= v.heightPx, `${u.id}/${m.modelId} on the board`);
      if (src.base_type === 'oval') {
        assert.equal(m.base.type, 'oval');
        if (m.base.type === 'oval') {
          // engine makeShape: a = length / 2 along local x, b = width / 2 (mm -> px)
          assert.ok(Math.abs(m.base.rx - (Number(src.base_dimensions.length) * 40) / 25.4 / 2) < 1e-6, 'rx = length / 2');
          assert.ok(Math.abs(m.base.ry - (Number(src.base_dimensions.width) * 40) / 25.4 / 2) < 1e-6, 'ry = width / 2');
        }
      }
      assert.ok(Math.abs(m.rotationDeg - (Number(src.rotation ?? 0) * 180) / Math.PI) < 1e-9, 'rotation radians -> degrees, same sense');
    }
});

test('svg: data hooks + number format', () => {
  const svg = renderBoardSvg(stateAtAction(B, CASES[1].n()), { labels: false, hud: false });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 1760 2400"/);
  assert.ok(!/\d\.\d{3}/.test(svg), 'at most 2 decimals');
  assert.ok(!/<text/.test(svg), 'no labels / hud when off');
  assert.match(svg, /data-model="m1"/);
  assert.match(svg, /class="objective" data-objective=/);
});
