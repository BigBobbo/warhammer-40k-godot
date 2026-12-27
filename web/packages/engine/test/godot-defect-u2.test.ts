// GODOT DEFECT U2 (.llm/defect-fix-plan.md): OrkCodexCommon.is_on_battlefield needs no placed model
// (Custodes / SW need one). Fixed (meta.rules_profile lists U2): an Ork codex check also needs an alive
// model with a position. Driven through a real Ork path: Try Dat Button! eligibility (Dread Mob) of a
// DEPLOYED Deff Dread whose models were never placed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/index.ts';
import { isOnBattlefield, isOnBattlefieldPlaced } from '../src/codex/common.ts';
import { tryDatEligible } from '../src/codex/orks/detachments.ts';
import { UnitStatus } from '../src/state/schema.ts';

type Dict = { [k: string]: any };
const ctx = createContext({ registry: new PhaseRegistry([]), codex: registerCodexModules() });

function board(fixed: boolean, placed: boolean): Dict {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/ork11e_o34_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error('fixture');
  const s = r.state as unknown as Dict;
  s.factions['1'].detachment = 'Dread Mob';
  const dread = s.units.U_DEFF_DREAD_A;
  dread.status = UnitStatus.DEPLOYED;
  if (!placed) for (const m of dread.models) m.position = null;
  if (fixed) s.meta.rules_profile = { fixed: ['U2'] };
  return s;
}

test('U2 Godot-faithful: a DEPLOYED Deff Dread with no placed model counts as on the battlefield (Try Dat eligible)', () => {
  const s = board(false, false);
  assert.equal(isOnBattlefield(s.units.U_DEFF_DREAD_A, s), true);
  assert.equal(tryDatEligible({ ctx, state: s }, s.units.U_DEFF_DREAD_A), true);
});

test('U2 fixed: the same Deff Dread is not on the battlefield (no positioned model); placed it is', () => {
  const s = board(true, false);
  assert.equal(isOnBattlefield(s.units.U_DEFF_DREAD_A, s), false);
  assert.equal(tryDatEligible({ ctx, state: s }, s.units.U_DEFF_DREAD_A), false, 'Try Dat Button! is not offered');
  const p = board(true, true);
  assert.equal(isOnBattlefield(p.units.U_DEFF_DREAD_A, p), true);
  assert.equal(tryDatEligible({ ctx, state: p }, p.units.U_DEFF_DREAD_A), true, 'a placed Deff Dread stays eligible');
});

test('U2: the board-less generic helper keeps the Godot shape; the Custodes/SW helper always needs a placed model', () => {
  const s = board(true, false);
  assert.equal(isOnBattlefield(s.units.U_DEFF_DREAD_A), true);
  assert.equal(isOnBattlefieldPlaced(s.units.U_DEFF_DREAD_A), false);
});
