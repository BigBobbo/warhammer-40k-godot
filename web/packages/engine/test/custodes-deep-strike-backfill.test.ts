// Godot scenario sp/custodes_custodian_guard_deep_strike.json (its engine half; R1 coverage: "no fixture", the rest of it
// is the FormationsDeclarationDialog, an app-shell UI step). The vendored 40kdc dataset dropped Deep Strike from the
// on-foot Adeptus Custodes range, so a web-built list's Custodian Guard offered only Strategic Reserves.
// ArmyListManager._backfill_custodes_deep_strike (web: data/army/load.ts backfillCustodesDeepStrike) grants it at load:
//   step 2: load "custodes_web_built_repro" (its Custodian Guard JSON has NO Deep Strike) -> unit_has_deep_strike true
//   step 4: load "custodes_lions" -> the Prosecutor Squad (Sisters of Silence) stays non-Deep-Strike
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { REPO_ROOT, GENERATED_DIR } from '../src/data/build.ts';
import { loadArmyList } from '../src/data/army/index.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import { registerCodexModules } from '../src/codex/index.ts';
import { unitHasDeepStrike } from '../src/phases/setup/queries.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- army JSON

const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
const ctx = createContext({ registry: new PhaseRegistry([]), codex: registerCodexModules() });
const raw = (name: string): string => readFileSync(join(REPO_ROOT, `40k/armies/${name}.json`), 'utf8');
const load = (name: string): Obj => loadArmyList(raw(name), 1, { tables }, name) as Obj;
const stateOf = (army: Obj): Obj => ({ meta: { active_player: 1 }, units: army.units });

test('custodes_custodian_guard_deep_strike step 2: a 40kdc-built Custodian Guard with no Deep Strike gets it at load', () => {
  // NOTE: the repo's custodes_web_built_repro.json has since become an 11e-codex "Custodian Guard Sodality" WITH Deep
  // Strike (the scenario's description says the JSON has none), so Godot's scenario no longer reaches the backfill. The
  // regression is the vendored 40kdc "Custodian Guard" datasheet without it: that list is rebuilt here (name + no Deep
  // Strike) and loaded, as the description says.
  const src = JSON.parse(raw('custodes_web_built_repro')) as Obj;
  const cg = src.units.U_CUSTODIAN_GUARD_A as Obj;
  cg.meta.name = 'Custodian Guard';
  cg.meta.abilities = (cg.meta.abilities as Obj[]).filter((a) => String(a?.name ?? a) !== 'Deep Strike');
  const army = loadArmyList(JSON.stringify(src), 1, { tables }, 'custodes_web_built_repro') as Obj;
  assert.equal(unitHasDeepStrike(ctx as never, stateOf(army) as never, 'U_CUSTODIAN_GUARD_A'), true, 'backfilled at load');
  const ds = ((army.units.U_CUSTODIAN_GUARD_A.meta.abilities ?? []) as Obj[]).filter((a) => a?.name === 'Deep Strike');
  assert.deepEqual(ds, [{ name: 'Deep Strike', type: 'Core', description: 'The unit has the Deep Strike ability.' }], "Godot's backfill entry, once");
  // idempotent: the list as committed (a Sodality, Deep Strike already there) keeps exactly one, and deep strikes
  const asIs = load('custodes_web_built_repro');
  assert.equal(((asIs.units.U_CUSTODIAN_GUARD_A.meta.abilities ?? []) as Obj[]).filter((a) => a?.name === 'Deep Strike').length, 1);
  assert.equal(unitHasDeepStrike(ctx as never, stateOf(asIs) as never, 'U_CUSTODIAN_GUARD_A'), true);
  // the gate: another faction's same-named unit is never touched (_backfill_custodes_deep_strike's keyword check)
  const other = JSON.parse(JSON.stringify(src)) as Obj;
  other.units.U_CUSTODIAN_GUARD_A.meta.keywords = (other.units.U_CUSTODIAN_GUARD_A.meta.keywords as string[]).filter((k) => k !== 'ADEPTUS CUSTODES');
  const o = loadArmyList(JSON.stringify(other), 1, { tables }, 'not_custodes') as Obj;
  assert.equal(unitHasDeepStrike(ctx as never, stateOf(o) as never, 'U_CUSTODIAN_GUARD_A'), false);
});

test('the 11e codex datasheet "Custodian Guard Sodality" carries Deep Strike in its own data (no backfill needed)', () => {
  // read as text (the engine does not import @w40k/data): the overlay's one-line record for the datasheet
  const text = readFileSync(join(REPO_ROOT, 'web/packages/data/src/codex/codex-11e-datasheets.mjs'), 'utf8');
  const line = text.split('\n').find((l) => l.startsWith('{"id":"custodian-guard-sodality"'));
  assert.ok(line, 'custodian-guard-sodality in the codex datasheets');
  const rec = JSON.parse(line!.replace(/,\s*$/, '')) as Obj;
  assert.ok((rec.ability_ids as string[]).includes('deep-strike'), String(rec.ability_ids));
});

test('custodes_custodian_guard_deep_strike step 4: the Prosecutor Squad (custodes_lions) stays non-Deep-Strike', () => {
  const army = load('custodes_lions');
  const pros = Object.keys(army.units).filter((u) => army.units[u]?.meta?.name === 'Prosecutor Squad');
  assert.ok(pros.length > 0, 'custodes_lions has a Prosecutor Squad');
  for (const u of pros) assert.equal(unitHasDeepStrike(ctx as never, stateOf(army) as never, u), false, u);
});
