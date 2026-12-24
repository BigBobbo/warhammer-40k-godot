// The Shooting phase's hover forecast card (Godot HoverForecast.gd, T05): the engine's forecast formatted as the card,
// and the card's placement beside the cursor (_reposition).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { HoverForecast } from '@w40k/engine/preview/shooting';
import { apText, hoverForecastHtml, num, placeCard } from '../src/hover-forecast.ts';

const FC: HoverForecast = {
  weapon_id: 'w', weapon_name: 'Twin adrathic destructor', target_id: 'U_K', target_name: 'Kommandos', target_owner: 2, shooter_id: 'U_S',
  attacks: 1, bs: 3, base_bs: 2, bs_no_cover: 2, hit_modifier: 0, hit_display: '3+', is_torrent: false, in_cover: true, cover_fraction: 1, cover_bs_delta: 1,
  s: 6, t: 5, wound_display: '3+', ap: -2, save: 6, modified_save: 8, invuln: 0, best_save: 7, d: 3, damage_raw: '3',
  expected_hits: 0.667, expected_wounds: 0.444, expected_unsaved: 0.444, expected_damage: 1.333, expected_effective_damage: 1.0, expected_models_killed: 1.0,
  active_tags: ['Twin-Linked', 'Cover (13.08)'], weapon_choice: 'best', weapons_in_range: 3, all_weapons_damage: 4.04,
};

test('the card reads as HoverForecast.show_forecast writes it', () => {
  const h = hoverForecastHtml(FC);
  const text = h.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ');
  assert.ok(text.includes('Twin adrathic destructor → Kommandos'), text);
  assert.ok(/A 1\s+BS 3\+\s+S 6 vs T 5\s+AP -2\s+D 3/.test(text), text);
  assert.ok(text.includes('Benefit of cover: BS 2+ → 3+'), 'the cover row');
  assert.ok(text.includes('Hit 3+  ·  Wound 3+  ·  Save none'), text);
  assert.ok(text.includes('1 att → 0.7 hit → 0.4 wnd → 0.4 unsaved'), text);
  assert.ok(text.includes('≈ 1.3 damage  (≈ 1.0 models)'), text);
  assert.ok(text.includes('Twin-Linked') && !text.includes('Cover (13.08)'), 'the tags, without the cover tag');
  assert.ok(text.includes('Best of 3 weapons  ·  all 3 weapons ≈ 4.0 damage'), text);
  assert.ok(h.includes('color:#E633B3'), 'the target in its player slot colour');
  const bare = hoverForecastHtml({ ...FC, in_cover: false, weapons_in_range: 1, active_tags: [], best_save: 4, invuln: 4, modified_save: 5 });
  assert.ok(!bare.includes('Benefit of cover') && !bare.includes('hf-footer') && bare.includes('<b>4+ inv</b>'));
  assert.equal(num(2), '2');
  assert.equal(num(2.5), '2.5');
  assert.equal(apText(0), '0');
  assert.equal(apText(-1), '-1');
});

test('_reposition: above-right of the cursor, else the first corner that fits, else clamped', () => {
  const vp = { w: 1000, h: 800 };
  const size = { w: 300, h: 150 };
  assert.deepEqual(placeCard({ x: 400, y: 400 }, size, vp), { x: 418, y: 236 });
  assert.deepEqual(placeCard({ x: 900, y: 400 }, size, vp), { x: 582, y: 236 }, 'above-left at the right edge');
  assert.deepEqual(placeCard({ x: 900, y: 50 }, size, vp), { x: 582, y: 72 }, 'below-left at the top-right corner');
  assert.deepEqual(placeCard({ x: 100, y: 50 }, size, vp), { x: 118, y: 72 }, 'below-right at the top-left corner');
  assert.deepEqual(placeCard({ x: 10, y: 10 }, { w: 2000, h: 2000 }, vp), { x: 6, y: 6 }, 'clamped');
});
