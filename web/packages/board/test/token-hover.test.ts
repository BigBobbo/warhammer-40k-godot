// Z2 gap sweep row 67 (token-hover.ts, Main._show_token_hover). Golden from the live Godot game (4.4.1 via the MCP
// bridge, save cus11e_c5_active, a hover over the Gretchin: .llm/evidence/z2-gap-sweep/godot-row67-hover-card.jpg):
// "Gretchin" / "M:6"  T:2  Sv:6+  W:1  OC:1" / "Models: 10/10  Wounds: 10/10" / "GRETCHIN, GROTS, INFANTRY...".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { hoverCardAt, statusMarkerLines, tokenHoverCard } from '../src/token-hover.ts';
import type { Dict } from '../src/flows.ts';

const state = (): Dict => {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/cus11e_c5_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  return r.state;
};

test('the Gretchin card matches the live Godot card (name, stats, models / wounds, three keywords)', () => {
  const s = state();
  const card = tokenHoverCard(s, 'U_GRETCHIN_C')!;
  assert.equal(card.stats, 'M:6"  T:2  Sv:6+  W:1  OC:1');
  assert.equal(card.models, 'Models: 10/10  Wounds: 10/10');
  assert.match(card.html, /<b><span style="color:#CC6666">Gretchin<\/span><\/b>/);
  assert.match(card.html, /<i>GRETCHIN, GROTS, INFANTRY\.\.\.<\/i>/);
});

test('invulnerable save, an effect\'s better one, and lost wounds / dead models', () => {
  const s = state();
  const id = Object.keys(s.units).find((u) => Number(s.units[u].meta?.stats?.invuln ?? 0) > 0)!;
  const u = s.units[id];
  const inv = Number(u.meta.stats.invuln);
  assert.ok(tokenHoverCard(s, id)!.stats.endsWith(`Inv:${inv}++`));
  u.flags = { ...(u.flags ?? {}), effect_invuln: inv - 1, effect_invuln_source: 'Test' };
  const eff = tokenHoverCard(s, id)!;
  assert.ok(eff.stats.endsWith(`Inv:${inv - 1}++`) && eff.html.includes('(Test)'));
  const g = s.units.U_GRETCHIN_C;
  g.models[0].alive = false;
  assert.equal(tokenHoverCard(s, 'U_GRETCHIN_C')!.models, 'Models: 9/10  Wounds: 9/9');
});

test('status markers: battle-shocked, engaged with Fights First, this turn\'s actions, Marked for Death', () => {
  const lines = statusMarkerLines({ flags: { battle_shocked: true, is_engaged: true, fight_priority: 0, charged_this_turn: true, has_shot: true, moved: true, marked_for_death: 'alpha' } }).join('\n');
  assert.match(lines, /! Battle-shocked/);
  assert.match(lines, /Engaged<\/b><\/span> .*\(Fights First\)/);
  assert.match(lines, /This turn:.*Charged.*Shot.*Moved/);
  assert.match(lines, /Marked for Death \(Alpha\)/);
  assert.equal(statusMarkerLines({ flags: {} }).length, 0);
});

test('the hovered model\'s profile block (label, id, weapons) and the card placement', () => {
  const s = state();
  const u = s.units.U_GRETCHIN_C;
  // no model profiles and no resolved ranged loadout (as the live Godot card above): no profile block
  assert.ok(!tokenHoverCard(s, 'U_GRETCHIN_C', String(u.models[0].id))!.html.includes('hover-profile'));
  // a unit with model profiles: the hovered model's label, id, its own wounds and its weapons
  u.meta.model_profiles = { boss: { label: 'Runtherd', weapons: ['Slugga', 'Grabba stikk'], stats_override: { wounds: 2 } } };
  u.meta.weapons = [{ name: 'Slugga', type: 'Ranged', range: 12, attacks: 1, ballistic_skill: 5, strength: 4, ap: 0, damage: 1 }, { name: 'Grabba stikk', type: 'Melee', attacks: 3, weapon_skill: 4, strength: 5, ap: -1, damage: 2 }];
  u.models[0].model_type = 'boss';
  u.models[0].wounds = 2;
  u.models[0].current_wounds = 1;
  const html = tokenHoverCard(s, 'U_GRETCHIN_C', String(u.models[0].id))!.html;
  assert.match(html, new RegExp(`Runtherd</span></b> <span style="color:#888888">\\(${String(u.models[0].id)}\\)</span>  <span style="color:#9BD49B">W:1/2</span>`));
  assert.match(html, /• Slugga <span style="color:#888888">12"  A1 BS5 S4 AP0 D1<\/span>/);
  assert.match(html, /• Grabba stikk <span style="color:#888888">A3 WS4 S5 AP-1 D2<\/span>/);
  assert.match(html, /Wounds 2/);
  assert.deepEqual(hoverCardAt({ x: 100, y: 100 }, { w: 200, h: 100 }, { w: 1000, h: 800 }), { x: 116, y: 90 });
  assert.deepEqual(hoverCardAt({ x: 950, y: 790 }, { w: 200, h: 100 }, { w: 1000, h: 800 }), { x: 734, y: 696 });
});
