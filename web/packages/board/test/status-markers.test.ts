// Board parity #3: per-unit status markers (Godot TokenDrawUtils.gd:163-281, TokenVisual.gd:137-154, 1402-1443):
// the action tick under the base, the fought wash + check, the engaged crossed swords (by fight priority) and the T09
// exhaustion dim — each derived from the state as Godot derives it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '@w40k/engine/state';
import { boardView, renderBoardSvg, resolveAnchor, stateAtAction } from '../src/index.ts';
import type { BundleLike } from '../src/index.ts';

const FIXTURE = new URL('../../engine/test/fixtures/replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', import.meta.url);
const B = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(FIXTURE)))) as BundleLike;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON
type Dict = { [k: string]: any };

function tickOf(f: Dict): string {
  if (f.has_fought) return 'fought';
  if (f.has_charged || f.charged_this_turn) return 'charged';
  if (f.performed_action) return 'action';
  if (f.has_shot) return 'shot';
  if (f.moved || f.advanced || f.fell_back) return 'moved';
  return '';
}

for (const anchor of ['movement-end', 'shooting', 'fight', 'fight-2', 'r3-fight']) {
  test(`status markers match the state's flags at ${anchor}`, () => {
    const st = stateAtAction(B, resolveAnchor(B, anchor)) as Dict;
    const v = boardView(st);
    const svg = renderBoardSvg(st);
    let ticks = 0;
    for (const u of v.units) {
      const f = (st.units[u.id].flags ?? {}) as Dict;
      assert.equal(u.statusTick, tickOf(f), `${u.id} tick`);
      assert.equal(u.fought, f.has_fought === true, `${u.id} fought`);
      assert.equal(u.engagedPriority, f.is_engaged === true && f.has_fought !== true ? Number(f.fight_priority ?? 1) : null, `${u.id} engaged`);
      const head = new RegExp(`<g class="unit[^"]*" data-unit="${u.id}"[^>]*>`).exec(svg)?.[0] ?? '';
      assert.equal(head.includes(' exhausted'), u.exhausted, `${u.id} exhausted class`);
      if (u.statusTick && u.models.some((m) => m.alive)) {
        ticks++;
        assert.ok(svg.includes(`data-tick="${u.statusTick}"`), `${u.id} tick drawn`);
      }
    }
    if (anchor !== 'movement-end') assert.ok(ticks > 0, 'some unit has acted');
  });
}

test('the fight phase: fought units are washed + checked and exhausted; engaged ones carry the swords', () => {
  const st = stateAtAction(B, resolveAnchor(B, 'r3-fight')) as Dict;
  const v = boardView(st);
  const svg = renderBoardSvg(st);
  const fought = v.units.filter((u) => u.fought && u.models.some((m) => m.alive));
  assert.ok(fought.length > 0, 'someone fought in R3');
  for (const u of fought) assert.ok(u.exhausted, `${u.id}: fought this fight phase → dimmed`);
  assert.equal((svg.match(/<g class="fought">/g) ?? []).length, fought.reduce((n, u) => n + u.models.filter((m) => m.alive).length, 0));
  for (const u of v.units.filter((x) => x.engagedPriority !== null)) assert.ok(svg.includes(`<g class="engaged" data-priority="${u.engagedPriority}">`));
});
