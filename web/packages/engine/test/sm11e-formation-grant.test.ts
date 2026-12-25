// Port of the FormationsPhase half of tests/test_sm11e_abilities_c.gd section 21
// (Thunderhawk Insertion / Cerebrex Logic Engine, :1112-1151): the
// SM11E_FORMATION_GRANT action through the TS FormationsPhase (validate,
// process, get_available_actions) and an AI player's pick at CONFIRM_FORMATIONS
// (FormationsPhase.gd:593-610, :771-783, :1373-1379). The SMAbilitiesC side
// (formation_* functions) is asserted in test/sm11e-abilities-c.test.ts.
// Same board as that test: the cus11e_c5_active save with the SM and Ork
// codex-test armies loaded through the TS loader, every unit unplaced.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as C from '../src/codex/space_marines/abilities-c.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import { applyStateChanges } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { REPO_ROOT, GENERATED_DIR } from '../src/data/build.ts';
import { loadArmyListDetailed } from '../src/data/army/index.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import type { EngineContext } from '../src/engine/context.ts';
import { formationsAvailableActions, formationsPhase } from '../src/phases/setup/formations.ts';
import { unitHasDeepStrike, unitHasScout, scoutDistance } from '../src/phases/setup/queries.ts';
import { loadFixture, smCtx } from './support/sm11e.ts';
import type { Obj } from './support/sm11e.ts';

const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
const armyText = (name: string): string => readFileSync(join(REPO_ROOT, '40k/armies', `${name}.json`), 'utf8');
const SM_ARMY: Obj = loadArmyListDetailed(armyText('sm11e_codex_test'), 1, { tables }, 'sm11e_codex_test').army;
const ORK_ARMY: Obj = loadArmyListDetailed(armyText('ork11e_codex_test'), 2, { tables }, 'ork11e_codex_test').army;
const BASE: Obj = loadFixture('cus11e_c5_active');

/** _fresh(P_FORM) of the Godot test (as test/sm11e-abilities-c.test.ts). */
function fresh(): Obj {
  const S: Obj = structuredClone(BASE);
  S.units = {};
  for (const [army, owner] of [[SM_ARMY, 1], [ORK_ARMY, 2]] as Array<[Obj, number]>) {
    for (const k of Object.keys(army.units ?? {})) {
      const u = structuredClone(army.units[k]);
      u.id = k;
      u.owner = owner;
      u.flags = {};
      u.status = 0;
      delete u.attached_to;
      delete u.embarked_in;
      u.attachment_data = { attached_characters: [] };
      for (const m of u.models ?? []) {
        m.alive = true;
        m.position = null;
      }
      S.units[k] = u;
    }
  }
  S.factions['1'] = structuredClone(SM_ARMY.faction ?? {});
  S.factions['2'] = structuredClone(ORK_ARMY.faction ?? {});
  S.meta.phase = 0;
  S.meta.active_player = 1;
  S.meta.battle_round = 1;
  S.meta.formations_p1_confirmed = false;
  S.meta.formations_p2_confirmed = false;
  return S;
}

const grants = (ctx: EngineContext, S: Obj): Obj[] => formationsAvailableActions(ctx, S).filter((a) => a.type === 'SM11E_FORMATION_GRANT');

test('SM11E_FORMATION_GRANT through FormationsPhase (test_sm11e_abilities_c.gd:1122-1137)', () => {
  const S = fresh();
  const ctx = smCtx();
  const rows = grants(ctx, S);
  assert.ok(rows.some((a) => a.holder_id === 'U_MARNEUS_CALGAR_A' && a.slug === 'thunderhawk_insertion' && a.unit_id === 'U_INTERCESSOR_SQUAD_A'), `Thunderhawk Insertion rows ${rows.length}`);
  assert.ok(rows.some((a) => a.holder_id === 'U_CAANOK_VAR_A' && a.slug === 'cerebrex_logic_engine'), 'Cerebrex Logic Engine rows');
  assert.ok(!rows.some((a) => a.slug === 'thunderhawk_insertion' && a.unit_id === 'U_REDEMPTOR_DREADNOUGHT_A'), 'no row for an ineligible unit');
  const row = rows.find((a) => a.unit_id === 'U_INTERCESSOR_SQUAD_A' && a.slug === 'thunderhawk_insertion')!;
  assert.equal(row.description, `${C.display('thunderhawk_insertion')}: ${S.units.U_INTERCESSOR_SQUAD_A.meta.name}`, 'row description (FormationsPhase.gd:1378-1379)');
  const bad = formationsPhase.validate(ctx, S, { type: 'SM11E_FORMATION_GRANT', holder_id: 'U_MARNEUS_CALGAR_A', slug: 'thunderhawk_insertion', unit_id: 'U_REDEMPTOR_DREADNOUGHT_A', player: 1 });
  assert.ok(!bad.valid, 'refused for an ineligible unit');
  assert.ok(!unitHasDeepStrike(ctx, S, 'U_INTERCESSOR_SQUAD_A'), 'no Deep Strike before');
  const act = { type: 'SM11E_FORMATION_GRANT', holder_id: 'U_MARNEUS_CALGAR_A', slug: 'thunderhawk_insertion', unit_id: 'U_INTERCESSOR_SQUAD_A', player: 1 };
  assert.ok(formationsPhase.validate(ctx, S, act).valid, 'valid for an Intercessor Squad');
  const res = formationsPhase.process(ctx, S, act, new Tx(S)) as Obj;
  assert.ok(res.success, JSON.stringify(res));
  applyStateChanges(S, res.changes);
  assert.ok(unitHasDeepStrike(ctx, S, 'U_INTERCESSOR_SQUAD_A'), 'Thunderhawk Insertion: the Intercessors have Deep Strike');
  assert.ok(!formationsPhase.validate(ctx, S, { ...act, unit_id: 'U_HELLBLASTER_SQUAD_A' }).valid, 'used once');
  const act2 = { type: 'SM11E_FORMATION_GRANT', holder_id: 'U_CAANOK_VAR_A', slug: 'cerebrex_logic_engine', unit_id: 'U_HELLBLASTER_SQUAD_A', player: 1 };
  assert.ok(!unitHasScout(ctx, S, 'U_HELLBLASTER_SQUAD_A'), 'no Scouts before');
  applyStateChanges(S, (formationsPhase.process(ctx, S, act2, new Tx(S)) as Obj).changes);
  assert.ok(unitHasScout(ctx, S, 'U_HELLBLASTER_SQUAD_A') && scoutDistance(ctx, S, 'U_HELLBLASTER_SQUAD_A') === 6.0, 'Cerebrex Logic Engine: Scouts 6"');
  assert.deepEqual(grants(ctx, S), [], 'no further choices offered once both are made');
});

test('SM11E_FORMATION_GRANT: an AI player takes its pick at CONFIRM_FORMATIONS (test_sm11e_abilities_c.gd:1139-1151)', () => {
  const S = fresh();
  const ctx = smCtx({ seats: { isAi: (p: number) => p === 1, networked: false } });
  const tx = new Tx(S);
  const r = formationsPhase.process(ctx, S, { type: 'CONFIRM_FORMATIONS', player: 1 }, tx) as Obj;
  assert.ok(r.success, JSON.stringify(r).slice(0, 300));
  applyStateChanges(S, r.changes);
  const picked: Obj = S.units.U_MARNEUS_CALGAR_A.flags?.[C.F_FORMATION_PICK] ?? {};
  assert.ok(Object.prototype.hasOwnProperty.call(picked, 'thunderhawk_insertion') && unitHasDeepStrike(ctx, S, String(picked.thunderhawk_insertion)), `AI: takes its Thunderhawk Insertion pick ${JSON.stringify(picked)}`);
});

test('SM11E_FORMATION_GRANT: no SMAbilitiesC registered -> no rows (codex-free army)', () => {
  const S = fresh();
  assert.deepEqual(grants(smCtx({ codex: new CodexHooks() }), S), []);
});
