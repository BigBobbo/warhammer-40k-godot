// W12-3 parity-audit row 30: Dakkastorm, the Dakkajet DATASHEET ABILITY (each
// successful Hit roll of a ranged attack scores a Critical Hit) — not the Kult
// of Speed stratagem of the same name (effect_dakkastorm_kos, tested elsewhere).
// Godot: RulesEngine.gd:10925 has_dakkastorm, applied after the hit tally in the
// ranged hit step (every regular hit becomes critical) and again in
// reroll_hit_die's re-tally (RulesEngine.gd:1066-1258).
// Web: src/attack/faction.ts:128 hasDakkastorm, read at src/attack/ranged.ts:628
// (the auto and staged hit step) and src/attack/reroll.ts:54 (rerollHitDie).
// The o34 Dakkajet carries Strafing Run, not Dakkastorm, so the ability is added
// to it; its Dual Supa-shoota has [LETHAL HITS], so the extra critical hits show
// up as automatic wounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '../src/core/diff.ts';
import { hasDakkastorm } from '../src/attack/faction.ts';
import { resolveShootHits } from '../src/attack/ranged.ts';
import { rerollHitDie } from '../src/attack/reroll.ts';
import { GodotRng } from '../src/rng/index.ts';
import * as T from './support/ork-row-attack.ts';
import type { Dict } from './support/ork-row-attack.ts';

const JET = 'U_DAKKAJET_A';
const CG = 'U_CUSTODIAN_GUARD_C';

function board(ability: boolean): Dict {
  const s = T.reload();
  if (ability) T.addAbility(s, JET, 'Dakkastorm');
  T.placeUnit(s, JET, 20, 12);
  T.placeUnit(s, CG, 20, 24, 2.0);
  return s;
}

test('Dakkastorm: the ability read', () => {
  assert.equal(hasDakkastorm(T.u(board(true), JET)), true, 'with the ability');
  assert.equal(hasDakkastorm(T.u(board(false), JET)), false, 'the fixture Dakkajet (Strafing Run only): no');
});

test('Dakkastorm: every successful ranged Hit roll is a Critical Hit (auto + interactive), [LETHAL HITS] then auto-wounds them all', () => {
  const s = board(true);
  const ctl = board(false);
  const wid = T.rangedWeapon(s, JET);
  for (const [name, fn] of [['auto', T.auto], ['interactive', T.interactive]] as const) {
    let regularInControl = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const ra = fn(cloneValue(s), JET, T.assign(s, JET, wid, CG), seed);
      const rb = fn(cloneValue(ctl), JET, T.assign(ctl, JET, wid, CG), seed);
      const a = T.block(ra, 'to_hit');
      const b = T.block(rb, 'to_hit');
      assert.deepEqual(a.rolls_raw, b.rolls_raw, `${name} seed ${seed}: same dice`);
      assert.equal(a.successes, b.successes, `${name}: same number of hits`);
      assert.equal(Number(a.critical_hits), Number(a.successes), `${name} seed ${seed}: every hit critical (${a.critical_hits}/${a.successes})`);
      assert.equal(Number(a.regular_hits ?? 0), 0, `${name}: no regular hits`);
      const sixes = (b.rolls_raw as number[]).filter((r) => r === 6).length;
      assert.equal(Number(b.critical_hits), sixes, `${name}: control crits only on the 6s`);
      regularInControl += Number(b.successes) - Number(b.critical_hits);
      const wa = T.block(ra, 'to_wound');
      const wb = T.block(rb, 'to_wound');
      if (Number(a.successes) > 0) {
        assert.equal(Number(wa.lethal_hits_auto_wounds), Number(a.successes), `${name}: [LETHAL HITS] auto-wounds every (critical) hit`);
        assert.equal(Number(wb.lethal_hits_auto_wounds), sixes, `${name}: control auto-wounds only the 6s`);
      }
    }
    assert.ok(regularInControl > 0, `${name}: the control has regular hits to convert`);
  }
});

test('Dakkastorm: a Command Re-roll of a hit die keeps every hit critical (reroll_hit_die re-tally)', () => {
  const s = board(true);
  const ctl = board(false);
  const wid = T.rangedWeapon(s, JET);
  const act = (b: Dict): Dict => ({ type: 'SHOOT', actor_unit_id: JET, payload: { assignments: [T.assign(b, JET, wid, CG)] } });
  let checked = 0;
  for (let seed = 1; seed <= 20 && checked < 3; seed++) {
    const ha = resolveShootHits(T.aenv(s), act(s), cloneValue(s), new GodotRng(BigInt(seed))).hit_context as Dict;
    const hb = resolveShootHits(T.aenv(ctl), act(ctl), cloneValue(ctl), new GodotRng(BigInt(seed))).hit_context as Dict;
    assert.equal(Number(ha.critical_hits), Number(ha.hits), 'staged hit stage: all hits critical');
    const idx = (ha.hit_evals as Dict[]).findIndex((e) => e.is_hit !== true);
    if (idx < 0) continue;
    // Re-roll the failed die with an rng that turns it into a non-6 hit (raw 4 or 5 with Strafing Run's +1).
    for (let r = 1; r < 400; r++) {
      const probe = new GodotRng(BigInt(r)).rollD6(1)[0];
      if (probe !== 4 && probe !== 5) continue;
      const ca = cloneValue(ha);
      const cb = cloneValue(hb);
      const ra = rerollHitDie(ca, idx, new GodotRng(BigInt(r)));
      const rb = rerollHitDie(cb, idx, new GodotRng(BigInt(r)));
      assert.ok(ra.success && rb.success, `reroll succeeded ${String(ra.error ?? rb.error ?? '')}`);
      assert.equal(Number(ca.hits), Number(ha.hits) + 1, 'the re-rolled die now hits');
      assert.equal(Number(ca.critical_hits), Number(ca.hits), 'Dakkastorm: still every hit critical after the re-roll');
      assert.equal(Number(ca.regular_hits), 0, 'Dakkastorm: no regular hits');
      assert.ok(Number(cb.regular_hits) > 0, 'control: the re-rolled 4/5 is a regular hit');
      checked += 1;
      break;
    }
  }
  assert.ok(checked > 0, 'a failed die was re-rolled into a hit');
});
