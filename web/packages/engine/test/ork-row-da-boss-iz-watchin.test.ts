// Da Boss Iz Watchin' (OA-46, Nob with Waaagh! Banner): while the Waaagh! is
// active the unit has a 4+ invulnerable save and OC 5. Godot
// FactionAbilityManager._apply_waaagh_effects -> _apply_da_boss_iz_watchin
// (FactionAbilityManager.gd:474) and _clear_waaagh_effects (source-keyed
// clear); MissionManager.model_oc reads effect_oc_override. Web:
// src/codex/orks/army-rules.ts applyDaBossIzWatchinInPlace + missions/oc.ts.
// Driven through the CALL_WAAAGH handler (CommandPhase) on ork11e_o34_active,
// with the ability given to the Nobz (no shipped army file carries it); the
// invuln is read through the ranged save-allocation builder and the OC
// through MissionManager.model_oc.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { applyChanges } from '../src/core/diff.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/index.ts';
import { orkCommandPhase as CMD } from '../src/codex/orks/index.ts';
import * as AR from '../src/codex/orks/army-rules.ts';
import { modelOc } from '../src/missions/oc.ts';
import { prepareSaveResolution } from '../src/attack/save-data.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

type Dict = { [k: string]: any };
const ctx = createContext({ registry: new PhaseRegistry([]), codex: registerCodexModules() });
const NOB = 'U_NOBZ_A';
const BOYZ = 'U_BOYZ_B';
const SHOOTER = 'U_CUSTODIAN_GUARD_A';

function reload(withAbility: boolean): Dict {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/ork11e_o34_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error('fixture');
  const s = r.state as unknown as Dict;
  s.faction_ability_manager = { player_abilities: { 1: ['Waaagh!'], 2: [] }, waaagh_used: { 1: false, 2: false }, waaagh_active: { 1: false, 2: false } };
  s.meta.active_player = 1;
  if (withAbility) s.units[NOB].meta.abilities.push({ name: "Da Boss Iz Watchin'", type: 'Datasheet', description: 'While the Waaagh! is active for your army, models in this unit have a 4+ invulnerable save and an Objective Control characteristic of 5.' });
  return s;
}

const ocs = (s: Dict, uid: string): number[] => (s.units[uid].models as Dict[]).map((m) => modelOc(s.units[uid], m, ctx, s));
/** The invulnerable save each target model would roll against a -4 AP shot (prepare_save_resolution). */
function invulns(s: Dict, uid: string): number[] {
  const res = prepareSaveResolution(createAttackEnv(ctx, s, loadoutCtx()), 1, uid, SHOOTER, { ap: -4, keywords: [], special_rules: '' }, s);
  return (res.model_save_profiles as Dict[]).map((p) => Number(p.invuln_value));
}
function callWaaagh(s: Dict): void {
  const res = CMD.handleCallWaaagh({ ctx, state: s }, 1);
  assert.ok(res.success, 'CALL_WAAAGH accepted');
  applyChanges(s, res.changes);
}

test("Da Boss Iz Watchin': 4+ invuln and OC 5 while the Waaagh! is active, cleared when it ends", () => {
  const s = reload(true);
  const printedOc = Number(s.units[NOB].meta.stats.objective_control);
  assert.notEqual(printedOc, 5, 'fixture: the Nobz do not print OC 5');
  assert.ok(ocs(s, NOB).every((oc) => oc === printedOc), 'before the Waaagh!: printed OC');
  assert.ok(invulns(s, NOB).every((v) => v === 0 || v > 4), `before the Waaagh!: no 4+ invuln ${JSON.stringify(invulns(s, NOB))}`);

  callWaaagh(s);
  const f = s.units[NOB].flags;
  assert.equal(f.effect_invuln, 4);
  assert.equal(f.effect_invuln_source, "Da Boss Iz Watchin'");
  assert.deepEqual(ocs(s, NOB), (s.units[NOB].models as Dict[]).map(() => 5), 'riled up: every model has OC 5');
  assert.deepEqual(invulns(s, NOB), (s.units[NOB].models as Dict[]).map(() => 4), 'riled up: every model saves on a 4+ invuln');
  // Other riled-up Orks only get the Waaagh!'s 5+.
  assert.equal(s.units[BOYZ].flags.effect_invuln, 5);
  assert.ok(invulns(s, BOYZ).every((v) => v === 5), 'Boyz: 5+ invuln');
  assert.ok(ocs(s, BOYZ).every((oc) => oc === Number(s.units[BOYZ].meta.stats.objective_control)), 'Boyz: printed OC');

  applyChanges(s, AR.deactivateWaaagh({ ctx, state: s }, s, 1));
  assert.ok(!('effect_oc_override' in s.units[NOB].flags) && !('effect_invuln' in s.units[NOB].flags), 'the Waaagh! ends: the override and the invuln are cleared');
  assert.ok(ocs(s, NOB).every((oc) => oc === printedOc), 'back to the printed OC');
});

test("control: the same Nobz without Da Boss Iz Watchin' get the Waaagh!'s 5+ and keep their OC", () => {
  const s = reload(false);
  const printedOc = Number(s.units[NOB].meta.stats.objective_control);
  callWaaagh(s);
  assert.equal(s.units[NOB].flags.effect_invuln, 5);
  assert.ok(invulns(s, NOB).every((v) => v === 5));
  assert.ok(ocs(s, NOB).every((oc) => oc === printedOc));
});
