// The Ork FactionAbilityManager / RulesEngine queries the attack pipeline and
// the Command phase reach (previously UnportedRuleError stubs), checked
// against the Godot source:
//   RulesEngine.unit_has_waaagh_banner_lethal_hits          RulesEngine.gd:6410-6489
//   FactionAbilityManager.targetin_gizmos_sustained          FactionAbilityManager.gd:2292-2303
//   FactionAbilityManager.unit_has_more_dakka_waaagh_sustained  :973-981
//   FactionAbilityManager._clear_plant_waaagh_banner_effects :635-660

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { applyChanges } from '../src/core/diff.ts';
import { registerCodexModules } from '../src/codex/index.ts';
import { targetinGizmosSustained, unitHasMoreDakkaWaaaghSustained, unitHasWaaaghBannerLethalHits } from '../src/attack/faction.ts';
import { clearPlantWaaaghBannerEffects } from '../src/abilities/faction.ts';

type Dict = { [k: string]: any };
const ctx = createContext({ registry: new PhaseRegistry([]), codex: registerCodexModules() });
const model = (x: number, alive = true) => ({ id: `m${x}`, alive, base_mm: 32, position: { x: x * 40, y: 400 } });
const unit = (id: string, owner: number, x: number, extra: Dict = {}): Dict => ({
  id,
  owner,
  meta: { name: id, keywords: ['ORKS', 'INFANTRY'], abilities: [], enhancements: [] },
  flags: {},
  models: [model(x)],
  ...extra,
});

test("Ghazghkull's Waaagh! Banner (Aura): lethal hits within 12\" while the Waaagh! is active", () => {
  const ghaz = unit('G', 1, 0, { meta: { name: 'Ghazghkull', keywords: ['ORKS', 'CHARACTER'], abilities: [{ name: "Ghazghkull's Waaagh! Banner (Aura)" }] } });
  const near = unit('A', 1, 10);
  const far = unit('B', 1, 20);
  const board = { units: { G: ghaz, A: near, B: far } };
  assert.equal(unitHasWaaaghBannerLethalHits(near, board), false, 'no Waaagh!: no lethal hits');
  for (const u of [ghaz, near, far]) u.flags.waaagh_active = true;
  assert.equal(unitHasWaaaghBannerLethalHits(near, board), true, 'within 12" edge-to-edge');
  assert.equal(unitHasWaaaghBannerLethalHits(far, board), false, 'beyond 12"');
  assert.equal(unitHasWaaaghBannerLethalHits(ghaz, board), true, 'the source unit itself (self-aura)');
  ghaz.embarked_in = 'T';
  assert.equal(unitHasWaaaghBannerLethalHits(near, board), false, 'an embarked source does not count');
  delete ghaz.embarked_in;
  ghaz.owner = 2;
  assert.equal(unitHasWaaaghBannerLethalHits(near, board), false, 'an enemy source does not count');
  near.meta.keywords = ['INFANTRY'];
  assert.equal(unitHasWaaaghBannerLethalHits(near, board), false, 'non-ORKS attacker');
});

test('More Dakka! Waaagh! sustained hits: detachment, ORKS INFANTRY/WALKER, Waaagh! active', () => {
  const u = unit('A', 1, 0);
  const s: Dict = { factions: { 1: { detachment: 'More Dakka!' } }, units: { A: u } };
  const env = { ctx, state: s };
  assert.equal(unitHasMoreDakkaWaaaghSustained(env, u), false, 'no Waaagh!');
  u.flags.waaagh_active = true;
  assert.equal(unitHasMoreDakkaWaaaghSustained(env, u), true);
  u.meta.keywords = ['ORKS', 'VEHICLE'];
  assert.equal(unitHasMoreDakkaWaaaghSustained(env, u), false, 'not INFANTRY / WALKER');
  u.meta.keywords = ['ORKS', 'WALKER'];
  s.factions['1'].detachment = 'War Horde';
  assert.equal(unitHasMoreDakkaWaaaghSustained(env, u), false, 'another detachment');
});

test("Targetin' Gizmos (10e Rollin' Deff): sustained 1 while the Waaagh! is active", () => {
  const u = unit('A', 1, 0);
  const s: Dict = { factions: { 1: { detachment: "Rollin' Deff" } }, units: { A: u } };
  const env = { ctx, state: s };
  assert.equal(targetinGizmosSustained(env, u), 0, 'no enhancement');
  u.meta.enhancements = ["Targetin\u2019 Gizmos"];
  assert.equal(targetinGizmosSustained(env, u), 0, 'enhancement, no Waaagh!');
  u.flags.waaagh_active = true;
  assert.equal(targetinGizmosSustained(env, u), 1, 'enhancement + Waaagh!');
});

test('Plant the Waaagh! Banner effects end at the owner\'s Command phase start', () => {
  const u = unit('N', 1, 0, {
    flags: { plant_waaagh_banner_active: true, waaagh_active: true, effect_advance_and_charge: true, effect_invuln: 4, effect_invuln_source: "Da Boss Iz Watchin'", effect_oc_override: 5, effect_oc_source: "Da Boss Iz Watchin'", other: 1 },
  });
  const e = unit('E', 2, 30, { flags: { plant_waaagh_banner_active: true } });
  const s: Dict = { units: { N: u, E: e } };
  const d = clearPlantWaaaghBannerEffects(ctx, s, 1);
  applyChanges(s, d);
  assert.deepEqual(s.units.N.flags, { other: 1 });
  assert.deepEqual(s.units.E.flags, { plant_waaagh_banner_active: true }, 'the other player is untouched');
});
