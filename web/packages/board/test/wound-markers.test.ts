// Board parity #2: TokenDrawUtils.draw_wound_pips / draw_health_bar on multi-wound models (TokenDrawUtils.gd:80-160).
// cf_g01 after the R3 fight: Wazdakka Gutsmek has 2 of 10 wounds left.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '@w40k/engine/state';
import { renderBoardSvg, resolveAnchor, stateAtAction } from '../src/index.ts';
import type { BundleLike } from '../src/index.ts';

const FIXTURE = new URL('../../engine/test/fixtures/replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', import.meta.url);
const B = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(FIXTURE)))) as BundleLike;

/** The <g class="model"> markup of one model. */
function modelMarkup(svg: string, unit: string, model: string): string {
  const at = svg.indexOf(`data-unit="${unit}" data-model="${model}"`);
  assert.ok(at > 0, `${unit}/${model} drawn`);
  const start = svg.lastIndexOf('<g class="model', at);
  return svg.slice(start, svg.indexOf('\n', start));
}

test('wound pips + health bar: Wazdakka at 2/10 (2 green pips, 8 lost, a red-ward bar at 20% with "2/10")', () => {
  const svg = renderBoardSvg(stateAtAction(B, resolveAnchor(B, 'r3-fight')));
  const m = modelMarkup(svg, 'U_WAZDAKKA_GUTSMEK_A', 'm1');
  assert.match(m, /data-wounds="2\/10"/);
  assert.equal((m.match(/<circle class="pip"/g) ?? []).length, 2, 'wounds left: green');
  assert.equal((m.match(/<circle class="pip lost"/g) ?? []).length, 8, 'wounds lost: dark red');
  assert.match(m, /fill="rgb\(77,217,77\)" fill-opacity="0.9"/);
  assert.match(m, /fill="rgb\(153,38,26\)" fill-opacity="0.7"/);
  assert.match(m, /<g class="health-bar" data-ratio="0.2">/);
  // ratio 0.2 <= 0.5: Color(0.9, 0.2 + 0.4 * 0.6, 0.1) = rgb(230, 112, 26)
  assert.match(m, /class="fill"[^>]*fill="rgb\(230,112,26\)"/);
  assert.ok(m.includes('>2/10</text>'), 'more than 3 wounds: the count over the bar');
  // the markers sit in the token's unrotated frame: only the base shape carries the model's rotation
  assert.ok(!/<g class="model[^>]*transform="[^"]*rotate/.test(m), 'the model group itself is not rotated');
});

test('single-wound models carry no pips or bar; full-wound multi-wound models show all pips green and a full bar', () => {
  const svg = renderBoardSvg(stateAtAction(B, resolveAnchor(B, 'first-turn')));
  for (const g of svg.split('\n').filter((l) => l.startsWith('<g class="model'))) {
    const w = /data-wounds="(\d+)\/(\d+)"/.exec(g);
    if (!w) {
      assert.ok(!g.includes('class="wound-pips"') && !g.includes('class="health-bar"'), 'single-wound: none');
      continue;
    }
    const [cur, tot] = [Number(w[1]), Number(w[2])];
    assert.equal(cur, tot, 'deployed: unhurt');
    assert.equal((g.match(/<circle class="pip"/g) ?? []).length, Math.min(tot, 12));
    assert.match(g, /data-ratio="1"/);
  }
});
