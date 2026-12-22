// Cross-check of the ported leaf kernels against the 11e attack goldens
// (test/fixtures/godot-attack-goldens-11e.json.gz, real RulesEngine.resolve_shoot /
// resolve_melee_attacks output). The full attack pipeline is checklist item
// 2.4-2.6; what is visible in the dice records already is checked here:
//   ranged to_hit   every recorded die re-evaluated with evaluateHitRoll
//                   (threshold, HitModifier bits, crit threshold, fail band),
//                   re-rolls fed from the record -> rolls_modified, successes, crits
//   to_wound (both) every die re-evaluated with evaluateWoundRoll -> wounds, crits;
//                   the threshold equals the S-vs-T chart for the weapon vs the target
//   save            the needed roll equals calculateSaveNeeded(sv, ap) when no invuln is used
//   ledger          every recorded modifier_ledger entry has the ModifierLedger shape
//                   and lines()/compact() render it
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { evaluateHitRoll, evaluateWoundRoll, woundThreshold } from '../src/attack/sequence.ts';
import { calculateSaveNeeded, getAttachedUnitToughness } from '../src/rules/thresholds.ts';
import { toInt } from '../src/compat/strings.ts';
import * as L from '../src/rules/modifier-ledger.ts';

type O = { [k: string]: any };
const G = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-attack-goldens-11e.json.gz', import.meta.url))).toString('utf8')) as O;
const CASES: O[] = [...G.matrix, ...G.abilities, ...G.iss041b.cases.filter((c: O) => c.output?.dice)];

/** A D6Roller that answers re-rolls from a record ({original, rerolled_to} in order). */
function recorded(rerolls: O[], what: string): { rollD6(n: number): number[]; left(): number } {
  let i = 0;
  return {
    rollD6(n: number): number[] {
      assert.equal(n, 1);
      if (i >= rerolls.length) throw new Error(`${what}: a re-roll the record does not have`);
      return [rerolls[i++].rerolled_to];
    },
    left: () => rerolls.length - i,
  };
}

const plusInt = (s: string): number => toInt(s);

test('ranged to_hit dice: evaluateHitRoll reproduces every recorded die', () => {
  let blocks = 0;
  let dice = 0;
  let withMods = 0;
  for (const c of CASES) {
    for (const db of c.output.dice as O[]) {
      if (db.context !== 'to_hit') continue;
      const rng = recorded(db.rerolls, c.key);
      const thr = plusInt(db.threshold);
      const band = db.hit_fail_band ?? 1;
      let hits = 0;
      let crits = 0;
      const finals: number[] = [];
      for (const raw of db.rolls_raw as number[]) {
        const ev = evaluateHitRoll(raw, thr, db.modifiers_applied, db.critical_hit_threshold, rng, band);
        finals.push(ev.final_roll);
        if (ev.is_hit) hits++;
        if (ev.is_crit) crits++;
        if (ev.rerolled) {
          const r = db.rerolls[db.rerolls.length - rng.left() - 1];
          assert.equal(r.original, raw, `${c.key}: re-roll order`);
        }
        dice++;
      }
      assert.equal(rng.left(), 0, `${c.key}: every recorded re-roll used`);
      assert.deepEqual(finals, db.rolls_modified, `${c.key}: rolls_modified`);
      assert.equal(hits, db.successes, `${c.key}: hits`);
      assert.equal(crits, db.critical_hits, `${c.key}: critical hits`);
      if (db.modifiers_applied) withMods++;
      blocks++;
    }
  }
  assert.ok(blocks > 250 && dice > 2000 && withMods > 20, `blocks ${blocks}, dice ${dice}, with modifier bits ${withMods}`);
});

test('to_wound dice (ranged + melee): evaluateWoundRoll reproduces every recorded die', () => {
  let blocks = 0;
  let withCrits = 0;
  for (const c of CASES) {
    for (const db of c.output.dice as O[]) {
      if (db.context !== 'to_wound' && db.context !== 'wound_roll_melee') continue;
      if (db.wound_modifiers_applied === undefined) continue;
      const rng = recorded(db.wound_rerolls ?? [], c.key);
      const thr = plusInt(db.threshold);
      let wounds = 0;
      let crits = 0;
      for (const raw of db.rolls_raw as number[]) {
        const ev = evaluateWoundRoll(raw, db.wound_modifiers_applied, thr, db.critical_wound_threshold, rng);
        if (ev.is_wound) wounds++;
        if (ev.is_crit) crits++;
      }
      assert.equal(rng.left(), 0, `${c.key}: every recorded re-roll used`);
      assert.equal(wounds, db.wounds_from_rolls, `${c.key}: wounds`);
      // RulesEngine counts critical wounds only for a [DEVASTATING WOUNDS] weapon (RulesEngine.gd:5484)
      assert.equal(db.devastating_wounds_weapon ? crits : 0, db.critical_wounds, `${c.key}: critical wounds`);
      if (db.devastating_wounds_weapon && crits > 0) withCrits++;
      blocks++;
    }
  }
  assert.ok(blocks > 250 && withCrits > 10, `blocks ${blocks}, devastating crits ${withCrits}`);
});

test('to_wound threshold = S-vs-T chart (weapon Strength vs the target unit Toughness, 19.02)', () => {
  let checked = 0;
  for (const c of CASES) {
    const board = c.input.board;
    const assignments: O[] = c.input.action.payload?.assignments ?? [];
    if (assignments.length !== 1) continue;
    const a = assignments[0];
    const actor = board.units[c.input.action.actor_unit_id];
    const target = board.units[a.target_unit_id ?? a.target];
    const wname = a.weapon_id ?? a.weapon;
    const weapon = (actor?.meta?.weapons ?? []).find((w: O) => w.name === wname || w.name.toLowerCase().replaceAll(' ', '_') === wname);
    if (!weapon || !target) continue;
    for (const db of c.output.dice as O[]) {
      if (db.context !== 'to_wound' && db.context !== 'wound_roll_melee') continue;
      const s = toInt(String(weapon.strength));
      assert.equal(db.threshold, `${woundThreshold(s, getAttachedUnitToughness(target, board))}+`, `${c.key}: S${s}`);
      checked++;
    }
  }
  assert.ok(checked > 200, `checked ${checked}`);
});

test('save threshold = calculateSaveNeeded(sv, ap) when no invulnerable save is used', () => {
  let checked = 0;
  for (const c of CASES) {
    for (const db of c.output.dice as O[]) {
      if (db.context !== 'save' || db.using_invuln) continue;
      const r = calculateSaveNeeded(toInt(db.sv), db.ap, false, 0);
      assert.equal(`${r.armour}+`, db.threshold, `${c.key}: sv ${db.sv} ap ${db.ap}`);
      checked++;
    }
  }
  assert.ok(checked > 300, `checked ${checked}`);
});

test('modifier_ledger entries in the attack goldens have the ModifierLedger shape and render', () => {
  const sources = new Set<string>();
  for (const c of CASES) {
    for (const db of c.output.dice as O[]) {
      for (const e of (db.modifier_ledger ?? []) as O[]) {
        assert.deepEqual(Object.keys(e).filter((k) => k !== 'cancelled').sort(), ['detail', 'effect', 'kind', 'source']);
        assert.ok([L.KIND_HIT, L.KIND_WOUND].includes(e.kind));
        sources.add(e.source);
      }
      const led = db.modifier_ledger ?? [];
      for (const line of L.lines(led)) assert.match(line.text, /^.+: .+/);
      L.compact(led);
    }
  }
  assert.ok(sources.size >= 3, [...sources].join(', '));
});
