// Ports of the Godot transport tests' asserts that need no damage chain:
//   40k/tests/test_transport_audit_2026_07.gd (items 1-4)
//   40k/tests/test_iss058_disembark_11e.gd (eligibility, modes, distances,
//     after-effects, TransportManager 18.02 wiring)
// Not ported here, with the owner:
//   audit 5 (get_eligible_targets skips embarked units)   -> targeting, item 2.2
//   audit 6 (CONFIRM_DISEMBARK overlap gate; a source pin)  -> MovementPhase, item 2.12
//   audit 7 (FIRING DECK weapon loans in get_unit_weapons)  -> weapons, item 2.1
//   iss058 combat/emergency hazard rolls (before_moving) and the 18.05
//     destruction casualties (resolve_transport_destroyed)  -> damage, item 2.4
//   audit 3 tests FormationsPhase._validate_declare_transport_embarkation,
//     which copies TransportManager's keyword + weighted-capacity rules; the
//     same fixtures are asserted here against those rules (canEmbark,
//     unitCapacityCost); the Formations validator itself is item 2.9.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyChanges } from '../src/core/diff.ts';
import { createContext } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import { REPO_ROOT, GENERATED_DIR } from '../src/data/build.ts';
import { loadArmyList, parseFiringDeckValue } from '../src/data/army/index.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import * as T from '../src/rules/transports.ts';
import * as D from '../src/rules/disembark-move.ts';
import type { RulesEnv } from '../src/rules/transports.ts';

type Dict = { [k: string]: any };
const env = (units: Dict): RulesEnv => ({ ctx: createContext({ registry: new PhaseRegistry() }), state: { units } });

// ── test_transport_audit_2026_07 ────────────────────────────────────────

test('audit 1: Firing Deck capacity parsed from the ability name / description', () => {
  assert.equal(parseFiringDeckValue({ name: 'Firing Deck 11', description: 'The unit gains the Firing Deck ability (11).' }), 11);
  assert.equal(parseFiringDeckValue({ name: 'FIRING DECK', description: 'Firing Deck 6' }), 6);
  assert.equal(parseFiringDeckValue({ name: 'TRANSPORT', description: 'capacity of 22' }), 0);
});

const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
const battlewagons = loadArmyList(readFileSync(join(REPO_ROOT, '40k/armies/battlewagons.json'), 'utf8'), 1, { tables }, 'battlewagons');

test('audit 1+2: battlewagons army: firing_deck 11, MEGA ARMOUR / JUMP PACK x2, read by the transport rules', () => {
  const units = battlewagons.units as Dict;
  const wagons = Object.keys(units).filter((id) => (units[id].meta?.keywords ?? []).includes('BATTLEWAGON'));
  assert.ok(wagons.length > 0);
  const e = env(units);
  for (const id of wagons) {
    const ardCase = (units[id].meta?.wargear ?? []).some((w: unknown) => String(w).includes('Ard Case'));
    if (!ardCase) {
      assert.equal(units[id].transport_data.firing_deck, 11, id);
      assert.equal(T.hasFiringDeck(e, id), true, id);
      assert.equal(T.firingDeckCapacity(e, id), 11, id);
    }
  }
  const mult = units[wagons[0]].transport_data.capacity_multipliers;
  assert.equal(Number(mult['MEGA ARMOUR']), 2);
  assert.equal(Number(mult['JUMP PACK']), 2);
});

function formationsBoard(): Dict {
  return {
    U_TRANSPORT: { id: 'U_TRANSPORT', owner: 1, flags: {}, meta: { keywords: ['ORKS', 'TRANSPORT', 'VEHICLE'], stats: {} },
      transport_data: { capacity: 12, capacity_keywords: ['ORKS', 'INFANTRY'], capacity_multipliers: { 'MEGA ARMOUR': 2 }, excluded_keywords: [], embarked_units: [], firing_deck: 0 },
      models: [{ id: 'm1', alive: true, position: null }] },
    U_BIKERS: { id: 'U_BIKERS', owner: 1, flags: {}, meta: { keywords: ['ORKS', 'MOUNTED'], stats: {} }, models: [{ id: 'm1', alive: true, position: null }] },
    U_BOYZ: { id: 'U_BOYZ', owner: 1, flags: {}, meta: { keywords: ['ORKS', 'INFANTRY'], stats: {} },
      models: [{ id: 'm1', alive: true, position: null }, { id: 'm2', alive: true, position: null }] },
    U_MEGA: { id: 'U_MEGA', owner: 1, flags: {}, meta: { keywords: ['ORKS', 'INFANTRY', 'MEGA ARMOUR'], stats: {} },
      models: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'].map((id) => ({ id, alive: true, position: null })) },
  };
}

test('audit 3: ALL capacity keywords required; MEGA ARMOUR weighs 2 (TransportManager rules)', () => {
  const b = formationsBoard();
  const e = env(b);
  assert.equal(T.canEmbark(e, 'U_BIKERS', 'U_TRANSPORT').valid, false, 'MOUNTED unit rejected (needs ORKS+INFANTRY)');
  assert.match(T.canEmbark(e, 'U_BIKERS', 'U_TRANSPORT').reason ?? '', /requires \["ORKS", "INFANTRY"\] keywords/);
  assert.equal(T.canEmbark(e, 'U_BOYZ', 'U_TRANSPORT').valid, true, 'ORKS INFANTRY accepted');
  assert.equal(T.unitCapacityCost(e, b.U_MEGA, b.U_TRANSPORT), 12, '6 MEGA ARMOUR models weigh 12 slots');
  assert.equal(T.canEmbark(e, 'U_MEGA', 'U_TRANSPORT').valid, true, 'fits capacity 12 exactly');
  applyChanges(e.state, T.embarkUnit(e, 'U_MEGA', 'U_TRANSPORT').diffs);
  const both = T.canEmbark(e, 'U_BOYZ', 'U_TRANSPORT');
  assert.equal(both.valid, false, 'weighted capacity rejects 12+2 > 12');
  assert.equal(both.reason, 'Insufficient capacity (14/12)');
});

test('audit 4: EMBARK clears every model position (no phantom footprint)', () => {
  const b = formationsBoard();
  b.U_BOYZ.models[0].position = { x: 100, y: 100 };
  b.U_BOYZ.models[1].position = { x: 140, y: 100 };
  const e = env(b);
  const r = T.embarkUnit(e, 'U_BOYZ', 'U_TRANSPORT');
  applyChanges(e.state, r.diffs);
  assert.deepEqual(b.U_BOYZ.models.map((m: Dict) => m.position), [null, null]);
  assert.equal(b.U_BOYZ.embarked_in, 'U_TRANSPORT');
  assert.deepEqual(b.U_TRANSPORT.transport_data.embarked_units, ['U_BOYZ']);
  assert.deepEqual(r.events, [{ type: 'phase_signal', name: 'embark_completed', data: { transport_id: 'U_TRANSPORT', unit_id: 'U_BOYZ' } }]);
});

// ── test_iss058_disembark_11e ───────────────────────────────────────────

function cargoBoard(transportFlags: Dict): Dict {
  return {
    U_CARGO: { id: 'U_CARGO', owner: 1, embarked_in: 'U_TRUKK', flags: {}, meta: { keywords: ['INFANTRY'], stats: { move: 6 } },
      models: ['m0', 'm1', 'm2'].map((id) => ({ id, alive: true, base_mm: 32, base_type: 'circular', position: null })) },
    U_TRUKK: { id: 'U_TRUKK', owner: 1, flags: transportFlags, meta: { keywords: ['VEHICLE', 'TRANSPORT'], stats: { move: 12 } },
      models: [{ id: 't0', alive: true, base_mm: 100, base_type: 'circular', position: { x: 800, y: 800 } }] },
  };
}
const fxHas = (fx: Dict[], fragment: string): boolean => fx.some((f) => String(f.path ?? '').includes(fragment));

test('iss058 eligibility (18.04)', () => {
  assert.equal(D.disembarkEligible(env(cargoBoard({})), 'U_CARGO').eligible, true, 'embarked unit eligible');
  const b = cargoBoard({});
  b.U_CARGO.flags.embarked_this_phase = true;
  assert.equal(D.disembarkEligible(env(b), 'U_CARGO').eligible, false, 'cannot disembark the phase it embarked');
  const c = cargoBoard({});
  c.U_CARGO.embarked_in = '';
  assert.equal(D.disembarkEligible(env(c), 'U_CARGO').eligible, false, 'non-embarked unit not eligible');
});

test('iss058 mode selection (transport state, mandatory)', () => {
  let sel = D.disembarkSelectMode(env(cargoBoard({ moved_this_phase: true })), 'U_CARGO');
  assert.ok(sel.mode === 'rapid' && sel.mandatory, 'normal-moved -> RAPID');
  sel = D.disembarkSelectMode(env(cargoBoard({})), 'U_CARGO');
  assert.ok(sel.mode === 'tactical' && sel.mandatory, 'unmoved -> TACTICAL');
  assert.equal(D.disembarkEligible(env(cargoBoard({ moved_this_phase: true, advanced: true })), 'U_CARGO').eligible, false, 'advanced: not eligible');
  assert.equal(D.disembarkEligible(env(cargoBoard({ moved_this_phase: true, fell_back: true })), 'U_CARGO').eligible, false, 'fell back: not eligible');
  sel = D.disembarkSelectMode(env(cargoBoard({})), 'U_CARGO', { can_setup_tactical: false });
  assert.ok(sel.mode === 'combat' && sel.mandatory, 'tactical impossible -> COMBAT');
});

test('iss058 set-up distances and after-effects', () => {
  assert.equal(D.disembarkSetupDistanceInches({ mode: 'rapid' }), 3.0);
  assert.equal(D.disembarkSetupDistanceInches({ mode: 'tactical' }), 3.0);
  assert.equal(D.disembarkSetupDistanceInches({ mode: 'combat' }), 6.0);
  let fx = D.disembarkAfterMovingEffects('U_CARGO', { mode: 'rapid' });
  assert.ok(fxHas(fx, 'cannot_charge') && !fxHas(fx, 'battle_shocked'), 'rapid: cannot charge');
  fx = D.disembarkAfterMovingEffects('U_CARGO', { mode: 'tactical' });
  assert.ok(fxHas(fx, 'pending_post_disembark_move') && !fxHas(fx, 'cannot_charge'), 'tactical: pending move');
  fx = D.disembarkAfterMovingEffects('U_CARGO', { mode: 'combat' });
  assert.ok(fxHas(fx, 'battle_shocked') && fxHas(fx, 'cannot_charge'), 'combat: battle-shocked and cannot charge');
  assert.equal(D.emergencyDisembarkSetupDistanceInches(), 6.0);
  fx = D.emergencyDisembarkAfterMovingEffects('U_CARGO');
  assert.ok(fxHas(fx, 'battle_shocked') && fxHas(fx, 'cannot_charge') && fxHas(fx, 'embarked_in'), 'emergency: shocked, no charge, unembarked');
});

test('iss058 step 2: TransportManager 18.02 — a unit set up this turn cannot embark', () => {
  const units: Dict = {
    U_TM_TRUKK: { id: 'U_TM_TRUKK', owner: 1, flags: {}, transport_data: { capacity: 12, embarked_units: [] },
      meta: { name: 'Trukk', keywords: ['VEHICLE', 'TRANSPORT'], stats: {} },
      models: [{ id: 't0', alive: true, wounds: 10, current_wounds: 10, base_mm: 100, base_type: 'circular', position: { x: 800, y: 800 } }] },
    U_TM_BOYZ: { id: 'U_TM_BOYZ', owner: 1, flags: { set_up_this_turn: true }, meta: { name: 'Boyz', keywords: ['INFANTRY'], stats: {} },
      models: [{ id: 'b0', alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x: 820, y: 820 } }] },
  };
  const e = env(units);
  const ce = T.canEmbark(e, 'U_TM_BOYZ', 'U_TM_TRUKK');
  assert.ok(!ce.valid && (ce.reason ?? '').includes('18.02'), JSON.stringify(ce));
  delete units.U_TM_BOYZ.flags.set_up_this_turn;
  assert.equal(T.canEmbark(e, 'U_TM_BOYZ', 'U_TM_TRUKK').valid, true, 'flag cleared: embark allowed');
});
