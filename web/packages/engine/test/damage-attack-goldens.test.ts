// The 11e save / allocation / damage chain against the 11e attack goldens
// (test/fixtures/godot-attack-goldens-11e.json.gz: real RulesEngine.resolve_shoot /
// resolve_melee_attacks output at edition 11, every RNG draw recorded).
//
// BOUNDARY: the save stage of each attack batch. Inputs taken from the record:
//   - the RNG position: the recorded draws before the batch's save roll are
//     replayed on a fresh GodotRng(seed) (the hit/wound stage is item 2.6);
//   - the wound counts: wounds_to_save = the save block's batch size, devastating
//     crits = the wound block's critical_wounds when the weapon has [DEVASTATING WOUNDS];
//   - AP = the save block's AP (the AP chain is item 2.6).
// Everything else is computed by the port: damage_raw, melta, half damage, FNP,
// precision group, the AI defender's casualty preference (CasualtyPreference via
// engineAutoPreference with ctx.seats), groups, order, damage, diffs.
// CHECKED: every draw the port makes equals the recorded draws that follow
// (same values, same order); every dice block of the stage (feel_no_pain, save
// with allocation_11e events/order, devastating_wounds_11e) deep-equals the
// record; the variable_damage block's rolls equal damage_roll_log; the target
// unit's diffs equal output.diffs (same order). [HAZARDOUS] checks (boundary: after
// the attack) are run through resolveHazardousCheck: draws, dice blocks, diffs.
// Precision visibility: the default wiring (null = O's real visibility, 13.09 hidden gate + LoS);
// no golden with a precision weapon has terrain, so every CHARACTER group is visible.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { GodotRng } from '../src/rng/index.ts';
import { createContext } from '../src/engine/index.ts';
import { PhaseRegistry } from '../src/core/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { getWeaponProfile } from '../src/weapons/catalog.ts';
import { getMeltaValue, hasPrecision, hasDevastatingWounds } from '../src/weapons/keywords.ts';
import { modelDistanceInches } from '../src/rules/transports.ts';
import { applySavesViaAllocation11e, precisionGroup11e } from '../src/damage/allocation-11e.ts';
import { getUnitFnpVs, getUnitHalfDamage } from '../src/damage/fnp.ts';
import { engineAutoPreference } from '../src/damage/casualty-preference.ts';
import { resolveHazardousCheck } from '../src/damage/hazardous.ts';
import type { DiceRng } from '../src/rules/dice.ts';

type O = { [k: string]: any };
const G = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-attack-goldens-11e.json.gz', import.meta.url))).toString('utf8')) as O;
const CASES: O[] = [...G.matrix, ...G.abilities, ...G.iss041b.cases.filter((c: O) => c.rng && c.output?.dice)];

/** A DiceRng that records every draw as the fixture does. */
function recording(rng: GodotRng): { rng: DiceRng; calls: unknown[][] } {
  const calls: unknown[][] = [];
  return {
    calls,
    rng: {
      rollD6(n: number) { const r = rng.rollD6(n); calls.push(['roll_d6', n, r]); return r; },
      randiRange(a: number, b: number) { const r = rng.randiRange(a, b); calls.push(['randi_range', a, b, r]); return r; },
      randi() { const r = rng.randi(); calls.push(['randi', r]); return r; },
      randf() { const r = rng.randf(); calls.push(['randf', r]); return r; },
      randfRange(a: number, b: number) { const r = rng.randfRange(a, b); calls.push(['randf_range', a, b, r]); return r; },
    },
  };
}

function replayTo(seed: number, calls: unknown[][], n: number): GodotRng {
  const rng = new GodotRng(BigInt(seed));
  for (const c of calls.slice(0, n)) {
    if (c[0] === 'roll_d6') rng.rollD6(c[1] as number);
    else if (c[0] === 'randi_range') rng.randiRange(c[1] as number, c[2] as number);
    else if (c[0] === 'randi') rng.randi();
    else if (c[0] === 'randf') rng.randf();
    else rng.randfRange(c[1] as number, c[2] as number);
  }
  return rng;
}

const isHit = (ctx: string): boolean => ctx === 'to_hit' || ctx === 'hit_roll_melee' || ctx === 'auto_hit';
const isWound = (ctx: string): boolean => ctx === 'to_wound' || ctx === 'wound_roll_melee';
const sameCall = (a: unknown[], b: unknown[]): boolean => JSON.stringify(a) === JSON.stringify(b);

interface Batch { weapon: string; target: string; models: string[]; melee: boolean }

function batchesOf(c: O): Batch[] {
  const a = c.input.action;
  const out: Batch[] = [];
  for (const as of a.payload.assignments as O[]) {
    const b: Batch = a.type === 'FIGHT'
      ? { weapon: as.weapon, target: as.target, models: as.models, melee: true }
      : { weapon: as.weapon_id, target: as.target_unit_id, models: as.model_ids, melee: false };
    const same = out.find((x) => x.weapon === b.weapon && x.target === b.target);
    if (same) same.models = [...same.models, ...b.models]; // 11e gathers identical attacks (04.03)
    else out.push(b);
  }
  return out;
}

function meltaModelsInHalfRange(board: O, actorId: string, b: Batch, profile: O): number {
  const actor = board.units[actorId];
  const target = board.units[b.target];
  const half = Number(profile.range ?? 24) / 2.0;
  let n = 0;
  for (const mid of b.models) {
    const m = (actor.models as O[]).find((x) => x.id === mid);
    if (!m || m.alive === false) continue;
    let best = Infinity;
    for (const t of target.models as O[]) if (t.alive !== false) best = Math.min(best, modelDistanceInches(m, t));
    if (best <= half) n++;
  }
  return n;
}

test('11e attack goldens: the save / allocation / damage stage of every batch reproduces Godot', () => {
  let stages = 0;
  let draws = 0;
  let hazards = 0;
  const failures: string[] = [];
  for (const c of CASES) {
    try {
    const board = cloneValue(c.input.board) as O;
    const ai = String(c.key).endsWith('|ai_defender') || c.context === 'ai_defender';
    const ctx = createContext({ registry: new PhaseRegistry([]), seats: { isAi: () => ai, networked: false } });
    const env = { ctx, state: board };
    const actorId = c.input.action.actor_unit_id as string;
    const batches = batchesOf(c);
    const dice = c.output.dice as O[];
    const calls = c.rng.calls as unknown[][];
    let cursor = 0;
    let bi = -1;
    const myDiffs: O[] = [];
    const targets = new Set<string>();
    for (let i = 0; i < dice.length; i++) {
      const d = dice[i];
      if (isHit(d.context)) {
        bi++;
        if ((d.rolls_raw ?? []).length > 0) {
          const hIdx = calls.findIndex((k, j) => j >= cursor && k[0] === 'roll_d6' && JSON.stringify(k[2]) === JSON.stringify(d.rolls_raw));
          assert.ok(hIdx >= 0, `${c.key}: hit draw`);
          cursor = hIdx + 1 + (d.rerolls?.length ?? 0) + (d.sustained_rolls ?? []).filter((r: O) => r.dice).length;
        }
        continue;
      }
      if (d.context === 'hazardous_check') {
        // [HAZARDOUS] after the attack: the check (+ its damage block) on the attacker
        const b = batches[Math.min(Math.max(bi, 0), batches.length - 1)];
        assert.equal(d.models_checked, b.models.length, `${c.key}: models that fired`);
        const rec = recording(replayTo(c.seed, calls, cursor));
        const hz = resolveHazardousCheck(env, actorId, b.weapon, b.models.length, board, rec.rng);
        assert.deepEqual(rec.calls, calls.slice(cursor, cursor + rec.calls.length), `${c.key}: hazard draws`);
        cursor += rec.calls.length;
        draws += rec.calls.length;
        const want = [d, ...(dice[i + 1]?.context === 'hazardous_damage' ? [dice[i + 1]] : [])];
        assert.deepEqual(hz.dice, want, `${c.key}: hazard dice`);
        myDiffs.push(...hz.diffs);
        targets.add(actorId);
        hazards++;
        continue;
      }
      if (!isWound(d.context)) continue;
      // the wound roll's draw, then (re-rolls are single draws right after it)
      if ((d.rolls_raw ?? []).length > 0) {
        const wIdx = calls.findIndex((k, j) => j >= cursor && k[0] === 'roll_d6' && JSON.stringify(k[2]) === JSON.stringify(d.rolls_raw));
        assert.ok(wIdx >= 0, `${c.key}: wound draw`);
        cursor = wIdx + 1 + (d.wound_rerolls?.length ?? 0);
      } // else: every wound was a [LETHAL HITS] auto-wound, no wound draw
      // this batch's stage blocks: up to the next hit block / hazard / end
      let j = i + 1;
      const stage: O[] = [];
      while (j < dice.length && !isHit(dice[j].context) && !isWound(dice[j].context) && !String(dice[j].context).startsWith('hazardous')) stage.push(dice[j++]);
      const saveBlk = stage.find((x) => x.context === 'save');
      const b = batches[Math.min(Math.max(bi, 0), batches.length - 1)];
      const profile = getWeaponProfile(b.weapon, board) as O;
      const target = board.units[b.target];
      targets.add(b.target);
      const dev = hasDevastatingWounds(b.weapon, board, target);
      assert.equal(!!d.devastating_wounds_weapon, dev, `${c.key}: devastating flag`);
      const woundsToSave = saveBlk ? saveBlk.rolls_raw.length : 0;
      const crits = dev ? (d.critical_wounds as number) : 0;
      if (saveBlk) {
        assert.equal(woundsToSave, dev ? d.regular_wounds : d.successes, `${c.key}: batch size vs wound block`);
        const sIdx = calls.findIndex((k, n) => n >= cursor && sameCall(k, ['roll_d6', woundsToSave, saveBlk.rolls_raw]));
        assert.equal(sIdx, cursor, `${c.key}: the save roll is the next draw after the wound stage`);
      }
      const rec = recording(replayTo(c.seed, calls, cursor));
      const isPsychic = /psychic/i.test(String(profile.special_rules ?? '')) || (profile.keywords ?? []).some((k: string) => String(k).toUpperCase() === 'PSYCHIC');
      const meltaValue = b.melee ? 0 : getMeltaValue(b.weapon, board);
      let meltaWounds = 0;
      if (meltaValue > 0) {
        const inHalf = meltaModelsInHalfRange(board, actorId, b, profile);
        if (inHalf > 0) meltaWounds = inHalf >= b.models.length ? woundsToSave + crits : Math.ceil(((woundsToSave + crits) * inHalf) / b.models.length);
      }
      const result = { diffs: [] as O[], dice: [] as O[] };
      const out = applySavesViaAllocation11e(env, result as never, target, b.target, woundsToSave, crits, saveBlk ? saveBlk.ap : 0,
        String(profile.damage_raw ?? String(profile.damage ?? 1)), rec.rng, {
          actor_unit: board.units[actorId],
          is_melee: b.melee,
          melta_value: meltaValue,
          melta_wounds: meltaWounds,
          half_damage: getUnitHalfDamage(target),
          fnp_value: getUnitFnpVs(target, isPsychic, false, env),
          is_psychic: isPsychic,
          precision_group: precisionGroup11e(env, hasPrecision(b.weapon, board), target, board.units[actorId], board, '', null), // null = the default wiring: O's real visibility
          preferred_targets: engineAutoPreference(target, env),
        });
      // draws: exactly the recorded ones that follow
      assert.deepEqual(rec.calls, calls.slice(cursor, cursor + rec.calls.length), `${c.key}: draws`);
      cursor += rec.calls.length;
      draws += rec.calls.length;
      // dice blocks of the stage (variable_damage is built by the caller from damage_roll_log)
      const want = stage.filter((x) => x.context !== 'variable_damage');
      assert.deepEqual(result.dice, want, `${c.key}: stage dice`);
      const vd = stage.find((x) => x.context === 'variable_damage');
      if (vd) assert.deepEqual(out.damage_roll_log, vd.rolls, `${c.key}: variable damage rolls`);
      else if (!b.melee) assert.equal(out.damage_roll_log.length, 0, `${c.key}: no variable damage`);
      // (the melee resolver logs no variable_damage block; its rolls are checked through the draws)
      myDiffs.push(...result.diffs);
      stages++;
      i = j - 1;
    }
    const want = (c.output.diffs as O[]).filter((x) => [...targets].some((t) => String(x.path).startsWith(`units.${t}.models.`)));
    assert.deepEqual(myDiffs, want, `${c.key}: diffs`);
    } catch (e) {
      failures.push(String((e as Error).message).split('\n')[0]);
    }
  }
  assert.deepEqual(failures, [], `${failures.length} of ${CASES.length} cases differ`);
  console.log(`stages=${stages} hazards=${hazards} draws=${draws}`);
  assert.equal(hazards, 3, "ranged.hazardous x 3 seeds");
  assert.equal(stages, 447, 'every save stage of the 444 cases');
  assert.ok(draws > 400, `only ${draws} draws`);
});
