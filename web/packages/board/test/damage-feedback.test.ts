// Board parity #4: DamageFeedbackVisual from the state between two renders. cf_g01: a recorded shooting / fight
// action that wounds or kills models gives hits / deaths / DESTROYED where the models lost wounds or died.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '@w40k/engine/state';
import { actionCount, stateAtAction } from '../src/index.ts';
import type { BundleLike } from '../src/index.ts';
import { damageFeedbackSvg, damageFx, fxSnapshot, liveFx } from '../src/damage-feedback.ts';

const FIXTURE = new URL('../../engine/test/fixtures/replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', import.meta.url);
const B = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(FIXTURE)))) as BundleLike;

test('every recorded action: hits where current_wounds dropped, deaths where a model died, DESTROYED where a unit was wiped', () => {
  const N = actionCount(B);
  let prev = fxSnapshot(stateAtAction(B, 0));
  let hits = 0;
  let deaths = 0;
  let wiped = 0;
  for (let i = 1; i <= N; i++) {
    const next = fxSnapshot(stateAtAction(B, i));
    const fx = damageFx(prev, next, 1000, () => 0.5);
    for (const f of fx) {
      if (f.kind === 'destroyed') {
        wiped++;
        assert.ok(Object.values(next[f.unitId].models).every((m) => !m.alive), `${f.unitId} wiped at ${i}`);
        continue;
      }
      const pm = prev[f.unitId].models[f.modelId];
      const nm = next[f.unitId].models[f.modelId];
      assert.ok(pm.alive, 'was alive');
      if (f.kind === 'death') {
        deaths++;
        assert.ok(!nm.alive);
        assert.equal(f.damage, Math.max(1, pm.cw));
      } else {
        hits++;
        assert.ok(nm.alive && nm.cw < pm.cw);
        assert.equal(f.damage, pm.cw - nm.cw);
      }
      assert.deepEqual([f.x, f.y], [pm.x, pm.y], 'at the model');
    }
    prev = next;
  }
  assert.ok(hits > 0 && deaths > 0 && wiped > 0, `cf_g01 has hits (${hits}), deaths (${deaths}) and wiped units (${wiped})`);
});

test('the svg: a hit = flash + "-N", a death = ring + debris + skull + "-N", a wipe = DESTROYED; expired effects drop out', () => {
  const f0 = { unitId: 'U', modelId: 'm1', x: 100, y: 200, r: 25, maxWounds: 3, name: 'Boyz', start: 0, jitter: 0.5 };
  const list = [
    { ...f0, kind: 'hit' as const, damage: 2 },
    { ...f0, modelId: 'm2', kind: 'death' as const, damage: 1 },
    { ...f0, modelId: '', kind: 'destroyed' as const, damage: 0 },
  ];
  const svg = damageFeedbackSvg(list, 100);
  assert.match(svg, /<g class="damage-feedback" data-count="3"/);
  assert.match(svg, /class="fx-hit"[^>]*data-damage="2"/);
  assert.ok(svg.includes('>-2</text>') && svg.includes('>-1</text>'));
  assert.ok(svg.includes('fx-ring') && svg.includes('💀'));
  assert.ok(svg.includes('DESTROYED: Boyz'));
  assert.match(svg, /animation: w40k-fx-float 1.2s [^;]* -0.1s/, 'resumed 0.1 s in');
  assert.equal(liveFx(list, 1300).length, 2, 'the hit (1.2 s) is over');
  assert.equal(liveFx(list, 2400).length, 0);
  assert.equal(damageFeedbackSvg(list, 5000), '');
});
