// GODOT DEFECT X5 (copied; fixed behind the switch). RulesEngine.prepare_save_resolution's per-model has_cover
// (a display flag in model_save_profiles; 11e saves do not read it) is the 10e check on board.terrain_features,
// which a game state does not have (its terrain is under board.board), so it is false in a game. Fixed: the 11e
// verdict, 13.08 BENEFIT OF COVER (TerrainManager.unit_has_cover_11e against the shooter's first living model,
// with its ability short-circuits such as Stealth) or a cover effect.
// State: the Ork save ork11e_o34_active, the Boyz given the Stealth datasheet ability, a Custodian Guard shot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/index.ts';
import { prepareSaveResolution } from '../src/attack/save-data.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

type Dict = { [k: string]: any };
const BOYZ = 'U_BOYZ_B';
const SHOOTER = 'U_CUSTODIAN_GUARD_A';

function coverFlags(fixed: boolean, stealth: boolean): boolean[] {
  const ctx = createContext({ registry: new PhaseRegistry([]), codex: registerCodexModules() });
  if (fixed) withGodotDefectsFixed(ctx, 'X5');
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/ork11e_o34_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error('fixture');
  const s = r.state as unknown as Dict;
  if (stealth) s.units[BOYZ].meta.abilities.push({ name: 'Stealth', type: 'Core', description: 'Benefit of Cover against ranged attacks.' });
  const res = prepareSaveResolution(createAttackEnv(ctx, s, loadoutCtx()), 1, BOYZ, SHOOTER, { ap: -1, keywords: [], special_rules: '' }, s);
  return (res.model_save_profiles as Dict[]).map((p) => p.has_cover === true);
}

test('GODOT DEFECT X5 (faithful): has_cover is false in a game state, even for a Stealth unit', () => {
  const flags = coverFlags(false, true);
  assert.ok(flags.length > 0);
  assert.ok(flags.every((f) => !f), JSON.stringify(flags));
});

test('X5 fixed: has_cover is the 11e verdict (13.08): true for a Stealth unit, false without cover', () => {
  const withStealth = coverFlags(true, true);
  assert.ok(withStealth.length > 0 && withStealth.every((f) => f), JSON.stringify(withStealth));
  assert.ok(coverFlags(true, false).every((f) => !f), 'no terrain, no ability: no cover');
});
