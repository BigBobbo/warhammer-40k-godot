// GODOT DEFECT U3 (.llm/defect-fix-plan.md): CustodesAbilities.fold turns a backtick into a space where
// OrkAbilities11e.fold drops it, so a Custodes ability printed with a backtick for its apostrophe
// ("Seeker`s Instincts") is never recognised while the Ork codex would recognise its own. Fixed
// (meta.rules_profile lists U3): one shared fold (codex/common.ts foldAbilityName) for both codexes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { foldAbilityName } from '../src/codex/common.ts';
import { fold as orkFold } from '../src/codex/orks/abilities.ts';
import { fold as custodesFold, hasId } from '../src/codex/custodes/abilities.ts';

type Dict = { [k: string]: any };
const GUARD = 'U_CUSTODIAN_GUARD_C';

function board(fixed: boolean): Dict {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/ork11e_o34_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error('fixture');
  const s = r.state as unknown as Dict;
  s.units[GUARD].meta.abilities.push({ name: 'Seeker`s Instincts', type: 'Datasheet' });
  if (fixed) s.meta.rules_profile = { fixed: ['U3'] };
  return s;
}

test('U3: the two Godot folds differ on a backtick; the shared fold is the Ork one', () => {
  assert.equal(custodesFold('Seeker`s Instincts'), 'seeker s instincts');
  assert.equal(orkFold('Seeker`s Instincts'), 'seekers instincts');
  for (const n of ['Seeker`s Instincts', "Da Boss' Ammo Runt (Aura)", 'Waaagh!…Energy', '  Sword of the Throne ']) assert.equal(foldAbilityName(n), orkFold(n), n);
});

test('U3 Godot-faithful: the Custodes codex does not recognise "Seeker`s Instincts"', () => {
  const s = board(false);
  assert.equal(hasId(s, GUARD, 'seekers_instincts'), false);
});

test("U3 fixed: the Custodes codex recognises it (shared fold), and a plain name still matches", () => {
  const s = board(true);
  assert.equal(hasId(s, GUARD, 'seekers_instincts'), true);
  assert.equal(hasId(s, GUARD, 'impenetrable_defence'), true, 'Impenetrable Defence is unchanged');
  assert.equal(hasId(s, GUARD, 'captain_general'), false);
});
