// eval/abilities.ts vs Godot's AIAbilityAnalyzer over every unit of every army.
// Oracle: 40k/tools/parity/export_ai_abilities_goldens.gd -> fixtures/godot-ai-abilities.json.gz
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readGolden } from './support/golden.ts';
import * as A from '../src/eval/abilities.ts';

const G = readGolden('godot-ai-abilities.json.gz');
const FX = G.ability_effects as A.AbilityEffectsTable;

type Patch = [string, (string | number)[], unknown][];
function applyPatch(units: Record<string, unknown>, patch: Patch): Record<string, Record<string, unknown>> {
  const board = structuredClone(units) as Record<string, Record<string, unknown>>;
  for (const [uid, path, value] of patch) {
    let cur: Record<string | number, unknown> = board[uid];
    for (let i = 0; i < path.length - 1; i++) {
      if (!Array.isArray(cur) && !Object.hasOwn(cur, path[i])) cur[path[i]] = {};
      cur = cur[path[i]] as Record<string | number, unknown>;
    }
    cur[path[path.length - 1]] = structuredClone(value);
  }
  return board;
}

function query(uid: string, board: Record<string, Record<string, unknown>>) {
  const u = board[uid];
  const has: Record<string, boolean> = {};
  for (const n of [...A.getAbilityNames(u), 'Stealth', 'Lone Operative', 'Core', 'Deadly Demise D3', 'Leader', '']) has[n] = A.unitHasAbility(u, n);
  const containing: Record<string, boolean> = {};
  for (const t of ['fall back', 'Advance', 'charge', 'shoot', 'deadly demise', 'feel no pain', 'leader', 're-roll', '']) containing[t] = A.unitHasAbilityContaining(u, t);
  return {
    profile: A.getUnitAbilityProfile(FX, uid, u, board),
    names: A.getAbilityNames(u),
    descriptions: A.getAbilityDescriptions(u),
    has,
    containing,
    leader_bonuses: A.getLeaderBonuses(FX, uid, u, board),
    can_fall_back_and_charge: A.canFallBackAndCharge(FX, uid, u, board),
    can_fall_back_and_shoot: A.canFallBackAndShoot(FX, uid, u, board),
    can_advance_and_charge: A.canAdvanceAndCharge(FX, uid, u, board),
    can_advance_and_shoot: A.canAdvanceAndShoot(FX, uid, u, board),
    fnp: A.getUnitFnp(u),
    stealth: A.hasStealth(u),
    lone_operative: A.hasLoneOperative(u),
    lone_operative_protected: A.isLoneOperativeProtected(u),
    offensive_ranged: A.getOffensiveMultiplierRanged(FX, uid, u, board),
    offensive_melee: A.getOffensiveMultiplierMelee(FX, uid, u, board),
    defensive: A.getDefensiveMultiplier(FX, uid, u, board),
    deadly_demise: A.hasDeadlyDemise(u),
    deadly_demise_value: A.getDeadlyDemiseValue(u),
    doomed: A.isUnitDoomed(u),
  };
}

test('golden header: 11e, clean tree, every army', () => {
  assert.equal(G.edition, 11);
  assert.ok(!String(G.git_commit).endsWith('-dirty'), String(G.git_commit));
  assert.ok(G.armies.length >= 17, `${G.armies.length} armies`);
  assert.ok(G.query_count >= 1500, `${G.query_count} queries`);
});

test('the effects table the analyzer reads = the engine data layer\'s ABILITY_EFFECTS', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const engine = JSON.parse(readFileSync(join(here, '..', '..', 'engine', 'src', 'data', 'generated', 'abilities-tables.json'), 'utf8'));
  assert.deepEqual(engine.ABILITY_EFFECTS, FX);
});

test('get_fnp_damage_multiplier(-1..8)', () => {
  for (const [v, m] of G.fnp_multipliers) assert.equal(A.getFnpDamageMultiplier(v), m, `fnp ${v}`);
});

for (const army of G.armies) {
  test(`AIAbilityAnalyzer over ${army.name} (${army.cases.length} cases)`, () => {
    let n = 0;
    for (const c of army.cases) {
      const board = applyPatch(army.units, c.patch);
      for (const uid of c.query) {
        // JSON round trip drops `undefined` and compares key order like the golden
        const got = JSON.parse(JSON.stringify(query(uid, board)));
        assert.deepEqual(got, c.results[uid], `${army.name} ${c.label} ${uid}`);
        assert.deepEqual(Object.keys(got.profile), Object.keys(c.results[uid].profile), 'profile key order');
        n++;
      }
    }
    assert.ok(n > 0);
  });
}
