// Ports of the GDScript asserts for the modifier stack and the ledger:
//   40k/tests/test_iss016_modifier_stack.gd  — "the ±1 cap lives in the stack"
//     and collect_hit_context_11e. Not ported: the edition-10 assert (11e only,
//     plan §10.1) and "engine integration: resolve_shoot consumes the stack"
//     (resolve_shoot is checklist item 2.4/2.6).
//   40k/tests/test_modifier_provenance.gd    — section 1 (ModifierLedger
//     formatting). Not ported: sections 2-5 run a full melee resolution with a
//     Custodes codex rule (items 2.6 and 3.x).
// collect_hit_context_11e reads functions other sessions port (AbilityRegistry,
// UnitAbilities, engagement queries). Here they are small stand-ins that give
// Godot's answers for these boards (one 32 mm shooter 5" from four targets, no
// terrain); the oracle test (effects-modifiers-goldens.test.ts) checks the same
// function against Godot's recorded answers on 260 boards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../src/rules/modifier-ledger.ts';
import { collectHitContext11e, ModifierStack, plungingFireApplies } from '../src/rules/modifier-stack.ts';
import type { HitContextDeps } from '../src/rules/modifier-stack.ts';
import { unitHasCover11e } from '../src/geometry/terrain.ts';

type O = { [k: string]: any };

function shootBoard(weaponSpecial: string, targetAbilities: unknown[], shooterFlags: O = {}, attackerElevation = 0.0): O {
  const shooterModel: O = { id: 'ms0', position: { x: 100, y: 100 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 2, current_wounds: 2 };
  if (attackerElevation > 0.0) shooterModel.elevation_inches = attackerElevation;
  const targets = [0, 1, 2, 3].map((i) => ({ id: `mt${i}`, position: { x: 300, y: 100 + i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1 }));
  return {
    units: {
      U_SHOOTER: {
        id: 'U_SHOOTER',
        owner: 1,
        flags: shooterFlags,
        meta: { name: 'Shooters', keywords: ['INFANTRY'], stats: { toughness: 4, save: 4, wounds: 2 }, weapons: [{ name: 'Test Gun', type: 'Ranged', range: '24', attacks: '6', ballistic_skill: '3', strength: '8', ap: '0', damage: '1', special_rules: weaponSpecial }] },
        models: [shooterModel],
      },
      U_TARGET: { id: 'U_TARGET', owner: 2, flags: {}, meta: { name: 'Targets', keywords: ['INFANTRY'], stats: { toughness: 4, save: 7, wounds: 1 }, abilities: targetAbilities }, models: targets },
    },
    meta: { phase: 8, active_player: 1, battle_round: 2 },
  };
}

/** Stand-in for AbilityRegistry.from_weapon on these single-keyword strings. */
const fromWeapon = (p: O): O[] =>
  String(p.special_rules ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s !== '')
    .map((s) => ({ id: s.replaceAll(' ', '_') }));

/** Stand-in for UnitAbilities.unit_has (datasheet ability, case-insensitive). */
const unitHas = (u: O, a: string): boolean => (u.meta?.abilities ?? []).some((x: unknown) => String(typeof x === 'string' ? x : (x as O).name).toLowerCase() === a);

const DEPS: HitContextDeps = {
  fromWeapon,
  unitHas,
  terrain: {
    unitHasCover11e: (u, atk) => unitHasCover11e(u as O, Object.keys(atk).length ? (atk as O) : null, [], { grantsCover: (uu) => unitHas(uu as O, 'stealth') }),
    plungingFireApplies,
  },
  // the shooter is 5" from every target: nobody is engaged
  engagement: { checkUnitsInEngagementRange: () => false, isUnitEngaged: () => false, isUnitUnengaged: () => true },
};

const profileOf = (b: O): O => b.units.U_SHOOTER.meta.weapons[0];
const ctx = (b: O, opts: O = {}): ModifierStack => collectHitContext11e(b.units.U_SHOOTER, b.units.U_TARGET, profileOf(b), b, DEPS, opts);

test('iss016: the ±1 dice-roll cap lives in the stack', () => {
  let stack = new ModifierStack();
  stack.add('hit_roll', 1, 'ability_a');
  stack.add('hit_roll', 1, 'ability_b');
  assert.equal(stack.net('hit_roll'), 1, '+2 worth of hit bonuses nets +1 (acceptance)');
  stack.add('hit_roll', -1, 'debuff');
  assert.ok(stack.net('hit_roll') === 1 && stack.rawSum('hit_roll') === 1, '+2-1 nets +1 (raw sum then cap)');
  stack = new ModifierStack();
  stack.add('hit_roll', -1, 'a');
  stack.add('hit_roll', -1, 'b');
  assert.equal(stack.net('hit_roll'), -1, '-2 worth of penalties nets -1');
  stack = new ModifierStack();
  stack.add('bs', 1, 'cover');
  stack.add('bs', 1, 'something_else');
  assert.equal(stack.net('bs'), 2, 'characteristic (BS) modifiers accumulate UNcapped');
  stack.add('bs', -1, 'plunging_fire');
  assert.equal(stack.net('bs'), 1, 'worsen + improve sum (3 entries -> +1)');
  assert.ok(stack.sources('bs').includes('plunging_fire') && stack.sources('hit_roll').length === 0, 'sources() lists contributing sources');
});

test('iss016: collect_hit_context_11e', () => {
  let b = shootBoard('', ['Stealth']);
  let c = ctx(b);
  assert.ok(c.net('bs') === 1 && c.sources('bs').includes('benefit_of_cover'), `STEALTH target grants benefit of cover -> BS worsened by 1 (24.33/13.08): ${c.describe()}`);
  b = shootBoard('ignores cover', ['Stealth']);
  c = ctx(b);
  assert.equal(c.net('bs'), 0, `IGNORES COVER weapon: no BS worsening: ${c.describe()}`);
  b = shootBoard('', ['Stealth'], {}, 3.0);
  c = ctx(b, { attacker_models: b.units.U_SHOOTER.models });
  assert.ok(c.net('bs') === 0 && c.sources('bs').length === 2, `cover + plunging fire cancel out: ${c.describe()}`);
  b = shootBoard('', [], {}, 3.0);
  c = ctx(b, { attacker_models: b.units.U_SHOOTER.models });
  assert.ok(c.net('bs') === -1 && c.sources('bs').includes('plunging_fire'), `plunging fire alone improves BS by 1 (22.05): ${c.describe()}`);
  b = shootBoard('heavy', [], { remained_stationary: true });
  c = ctx(b);
  assert.ok(c.net('hit_roll') === 1 && c.sources('hit_roll').includes('heavy'), `[HEAVY] stationary unengaged unit: +1: ${c.describe()}`);
  b = shootBoard('heavy', [], { remained_stationary: true, set_up_this_turn: true });
  assert.equal(ctx(b).net('hit_roll'), 0, '[HEAVY] denied when the unit was set up this turn (24.16)');
  b = shootBoard('heavy', [], {});
  assert.equal(ctx(b).net('hit_roll'), 0, '[HEAVY] denied when the unit moved');
});

test('provenance 1: ModifierLedger formatting', () => {
  const led: L.LedgerEntry[] = [];
  L.note(led, 'Against All Odds', L.KIND_WOUND, L.PLUS_ONE, 'no other friendly unit within 6"');
  L.note(led, '[TWIN-LINKED]', L.KIND_WOUND, L.REROLL_FAILED);
  L.note(led, 'Against All Odds', L.KIND_WOUND, L.PLUS_ONE, 'no other friendly unit within 6"');
  const lines = L.lines(led, L.KIND_WOUND);
  assert.equal(lines.length, 2, 'de-duplicates repeated source+effect (3 notes -> 2 lines)');
  assert.ok(lines[0].text.startsWith('Against All Odds: +1 to wound'), lines[0].text);
  assert.ok(lines[0].text.includes('within 6"'), 'carries the reason');
  assert.ok(lines[1].text.includes('re-roll failed wound rolls'), lines[1].text);
  assert.equal(L.lines(led, L.KIND_HIT).length, 0, 'kind filter excludes the other third');
  assert.equal(L.hasSource(led, 'Against All Odds'), true);
  assert.equal(L.hasSource(led, 'Oath of Moment'), false);
  const led2: L.LedgerEntry[] = [];
  L.note(led2, 'Against All Odds', L.KIND_HIT, L.PLUS_ONE);
  L.note(led2, 'Captain-General', L.KIND_HIT, L.IGNORED);
  L.markIgnored(led2, L.KIND_HIT, [L.PLUS_ONE, L.MINUS_ONE]);
  const l2 = L.lines(led2, L.KIND_HIT);
  assert.ok(l2[0].text.includes('(cancelled)'), 'a stripped modifier is marked cancelled');
  assert.ok(!l2[1].text.includes('(cancelled)'), 'the suppressing rule itself is not cancelled');
  const led3: L.LedgerEntry[] = [];
  L.noteStack(led3, ['benefit_of_cover', 'heavy'], L.KIND_HIT, L.MINUS_ONE);
  const texts = L.lines(led3, L.KIND_HIT).map((e) => e.text + '|').join('');
  assert.ok(texts.includes('Benefit of cover') && texts.includes('[HEAVY]'), `11e stack source ids become display names: ${texts}`);
});
