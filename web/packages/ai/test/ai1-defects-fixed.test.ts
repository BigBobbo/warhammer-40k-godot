// AI1-1..4, AI1-7, AI1-8 (.llm/defect-fix-plan.md §6 "AI1: AI shooting"; wave 13): the AI decision-quality defects
// copied from Godot, each FIXED behind its switch. Faithful (GODOT_FAITHFUL, every Godot golden / replay) keeps
// Godot's behaviour; each test pins both sides, so the fixed half fails without the fix.
//   AI1-1  the grenade targets come from the EXPLOSIVES stratagem's own list (15.05: unengaged, within 8" of and
//          visible to a thrower model), not Godot's centre-to-centre 8" list (no LoS, no bases, engaged kept)
//   AI1-2  _estimate_unit_ranged_strength reads `ballistic_skill` (the data has no `bs`: Godot rates all BS 4+)
//   AI1-3  _estimate_unit_shooting_value: the real BS, x the alive models, case-insensitive dice
//   AI1-4  _score_grenade_target: the remaining wounds are the models' current_wounds
//   AI1-7  GILDED CHAMPION: the codex panel scores 0.0; fixed, the named heuristic (2.4 / 2.0) scores it
//   AI1-8  HONOURED INTERRED: 1.5 < the 2.0 use threshold; fixed, 2.2
// Base state: Y6's live G-FIGHT-CUS golden (Custodes P1 vs Orks P2, round 2, the engine's fight phase).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { applyStateChanges, cloneValue, dispatch, type Action, type State } from '@w40k/engine/core';
import { GODOT_FAITHFUL, godotDefectsWithout, type GodotDefectId } from '@w40k/engine/engine';
import { engineContextFor, nodeLoadoutContext, type ReplaySource } from '@w40k/engine/replay';
import { loadAllFactionStratagemsDiffs } from '@w40k/engine/stratagems';
import { createAiContext, type AiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { enginePorts } from '../src/ports/engine.ts';
import { evaluateProactiveFactionStratagems, scoreGrenadeTarget } from '../src/eval/stratagems.ts';
import { ai12Fixed, estimateUnitRangedStrength, rangedStrengthBs } from '../src/eval/threat.ts';
import { estimateUnitRangedStrength as meleeRangedStrength } from '../src/eval/melee.ts';
import { estimateUnitRangedStrength as windowRangedStrength } from '../src/reactive/window.ts';
import { ai13Fixed, estimateUnitShootingValue } from '../src/phases/shooting-actions.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';
import { engineDataTables } from './support/engine-data.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };

const FIXTURE = new URL('../../engine/test/fixtures/godot-fight-custodes-goldens.json.gz', import.meta.url);
const GOLDEN = JSON.parse(gunzipSync(readFileSync(FIXTURE)).toString('utf8')) as Obj;
const BASE = (GOLDEN.cases as Obj[]).find((c) => c.ai_probe !== undefined)!.ai_probe.game_state as Obj;
const DATA = loadAiData();

/** A fresh copy of the base state (optionally P1 on another detachment, its stratagems re-loaded). */
function baseState(detachment?: string): Obj {
  const s = cloneValue(BASE) as Obj;
  if (detachment !== undefined) {
    s.factions['1'].detachment = detachment;
    const engine = engineContextFor({ initialState: s } as unknown as ReplaySource, { data: engineDataTables() as never });
    applyStateChanges(s as State, loadAllFactionStratagemsDiffs(engine, s as State));
  }
  return s;
}

/** The AI context on `s`, Godot-faithful (`fixed` null) or with `fixed` played fixed. */
function aiOn(s: Obj, fixed: GodotDefectId | null): { c: AiContext; engine: ReturnType<typeof engineContextFor> } {
  const engine = engineContextFor({ initialState: s } as unknown as ReplaySource, {
    data: engineDataTables() as never,
    settings: { godotDefects: fixed === null ? GODOT_FAITHFUL : godotDefectsWithout(fixed) },
  } as never);
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine, state: s as State, log: () => {}, ports: enginePorts(engine, s as State, nodeLoadoutContext()) });
  return { c, engine };
}

const PX = 40; // px per inch
/** Place `uid`'s models in a row from (x, y), `gap` px apart. */
function place(s: Obj, uid: string, x: number, y: number, gap = 60): void {
  s.units[uid].models.forEach((m: Obj, i: number) => { m.position = { x: x + i * gap, y }; });
}
/** Park every unit off to the board's far edges, out of the way (P1 bottom row, P2 top row). */
function parkAll(s: Obj): void {
  let i1 = 0, i2 = 0;
  for (const uid of Object.keys(s.units)) {
    const u = s.units[uid];
    if (u.owner === 1) place(s, uid, 60 + 700 * (i1++ % 2), 2300 + 40 * Math.floor(i1 / 2), 50);
    else place(s, uid, 60 + 700 * (i2++ % 2), 60 + 40 * Math.floor(i2 / 2), 50);
  }
}

describe('AI1-2: _estimate_unit_ranged_strength reads `ballistic_skill`', () => {
  const unit = (bs: string): Obj => ({ models: [{ alive: true }, { alive: true }], meta: { weapons: [{ type: 'Ranged', attacks: '2', damage: '1', ballistic_skill: bs }] } });
  test('faithful: a BS 2+ and a BS 5+ unit score the same (Godot reads `bs`: BS 4+ for all)', () => {
    const { c } = aiOn(baseState(), null);
    assert.equal(ai12Fixed(c), false);
    assert.equal(estimateUnitRangedStrength(c, unit('2')), estimateUnitRangedStrength(c, unit('5')));
    assert.equal(rangedStrengthBs({ ballistic_skill: '2' }, false), 4);
  });
  test('fixed: a BS 2+ unit scores higher than a BS 5+ one, in all three copies', () => {
    const { c } = aiOn(baseState(), 'AI1-2');
    assert.equal(ai12Fixed(c), true);
    const hi = estimateUnitRangedStrength(c, unit('2'));
    const lo = estimateUnitRangedStrength(c, unit('5'));
    assert.ok(hi > lo, `BS2 ${hi} > BS5 ${lo}`);
    // 2 models x 2 attacks x 5/6 hit x 1/2 x 1/2 x 1 damage
    assert.equal(hi, 2 * 2 * (5 / 6) * 0.25);
    assert.equal(meleeRangedStrength(unit('2') as never, true), hi);
    assert.equal(windowRangedStrength(unit('2'), true), hi);
    assert.equal(meleeRangedStrength(unit('2') as never), meleeRangedStrength(unit('5') as never), 'the copies default to Godot');
    // "3+" and a legacy `bs` still read; a Torrent "N/A" keeps Godot's 4
    assert.equal(rangedStrengthBs({ ballistic_skill: '3+' }, true), 3);
    assert.equal(rangedStrengthBs({ bs: '5+' }, true), 5);
    assert.equal(rangedStrengthBs({ ballistic_skill: 'N/A' }, true), 4);
  });
  test('fixed on the real army: Custodes (BS 2+) out-rate the same weapons at Godot\'s BS 4+', () => {
    const s = baseState();
    const cal = s.units.U_CALADIUS_A;
    const faithful = estimateUnitRangedStrength(aiOn(s, null).c, cal);
    const fixed = estimateUnitRangedStrength(aiOn(s, 'AI1-2').c, cal);
    assert.ok(fixed > faithful, `Caladius fixed ${fixed} vs faithful ${faithful}`);
  });
});

describe('AI1-3: _estimate_unit_shooting_value', () => {
  const snap = (models: number, attacks: string, bs: string): Obj => ({
    units: { U: { models: Array.from({ length: models }, () => ({ alive: true })), meta: { weapons: [{ type: 'Ranged', attacks, ballistic_skill: bs, strength: '4', ap: '0' }] } } },
  });
  test('faithful: BS 4 for everyone, one model, lower-case dice read as 0 attacks', () => {
    const { c } = aiOn(baseState(), null);
    assert.equal(ai13Fixed(c), false);
    assert.equal(estimateUnitShootingValue(snap(5, '2', '2'), 'U'), estimateUnitShootingValue(snap(1, '2', '5'), 'U'));
    assert.equal(estimateUnitShootingValue(snap(1, 'd6', '3'), 'U'), 0);
  });
  test('fixed: the real BS, x the alive models, "d6" read as 3.5', () => {
    const { c } = aiOn(baseState(), 'AI1-3');
    assert.equal(ai13Fixed(c), true);
    const one = estimateUnitShootingValue(snap(1, '2', '3'), 'U', true);
    // 2 attacks x 4/6 hit x 3/6 wound (S4) x 3/6 fail (AP0)
    assert.equal(one, 2 * (4 / 6) * (3 / 6) * (3 / 6));
    assert.equal(estimateUnitShootingValue(snap(5, '2', '3'), 'U', true), one * 5);
    assert.ok(estimateUnitShootingValue(snap(1, '2', '2'), 'U', true) > estimateUnitShootingValue(snap(1, '2', '5'), 'U', true));
    assert.equal(estimateUnitShootingValue(snap(1, 'd6', '3'), 'U', true), 3.5 * (4 / 6) * (3 / 6) * (3 / 6));
    assert.equal(estimateUnitShootingValue(snap(1, 'D3+1', '3'), 'U', true), 3 * (4 / 6) * (3 / 6) * (3 / 6));
  });
});

describe('AI1-4: _score_grenade_target sums current_wounds', () => {
  const target = (current: number[]): Obj => ({ meta: { stats: { wounds: 3 }, keywords: [] }, models: current.map((w) => ({ alive: true, wounds: 3, current_wounds: w })) });
  test('faithful: a wounded target scores as an unhurt one (profile wounds)', () => {
    assert.equal(scoreGrenadeTarget(target([1, 1, 3])), scoreGrenadeTarget(target([3, 3, 3])));
  });
  test('fixed: a wounded target scores higher', () => {
    const hurt = scoreGrenadeTarget(target([1, 1, 3]), true);
    const fresh = scoreGrenadeTarget(target([3, 3, 3]), true);
    assert.ok(hurt > fresh, `hurt ${hurt} > fresh ${fresh}`);
    assert.equal(fresh, scoreGrenadeTarget(target([3, 3, 3])), 'an unhurt target scores as before');
    // 3 MW vs 5 remaining wounds x 5, +1 (<= 3 models of W3+)
    assert.equal(hurt, (3 / 5) * 5 + 1);
  });
});

describe('AI1-1: the grenade targets are the EXPLOSIVES stratagem\'s own list', () => {
  /**
   * Meganobz (P2, GRENADES) at the board centre; around them:
   *   ENGAGED  Custodian Guard A, 6" away and engaged with the Boyz (centre-to-centre in Godot's 8")
   *   FAR      Custodian Wardens, centres 8.6" away but the near edges within 8" (40mm bases: out of Godot's list)
   *   CLEAR    Prosecutors, 5" away, unengaged and visible: on both lists
   */
  function scene(): Obj {
    const s = baseState();
    parkAll(s);
    place(s, 'U_MEGANOBZ_A', 800, 1200, 60); // 3 models: x 800, 860, 920
    place(s, 'U_PROSECUTORS_A', 800, 1200 + 5 * PX, 45);
    place(s, 'U_CUSTODIAN_GUARD_A', 920 + 6 * PX, 1200, 60); // its nearest centre 6" from the last Meganob
    place(s, 'U_BOYZ_B', 920 + 6 * PX, 1200 + 1.4 * PX, 33); // Boyz base-to-base-ish with the Guard: engaged
    place(s, 'U_CUSTODIAN_WARDENS_A', 860, 1200 - 8.6 * PX, 60); // centres 8.6" above the middle Meganob
    s.units.U_MEGANOBZ_A.flags = { ...(s.units.U_MEGANOBZ_A.flags ?? {}), in_engagement: false };
    return s;
  }
  const ids = (list: Obj[]): string[] => list.map((t) => String(t.unit_id)).sort();
  test('faithful: Godot\'s centre-to-centre list keeps the engaged Guard, misses the Wardens', () => {
    const s = scene();
    const { c } = aiOn(s, null);
    const list = ids(c.rules.getGrenadeEligibleTargets('U_MEGANOBZ_A', s));
    assert.ok(list.includes('U_CUSTODIAN_GUARD_A'), `faithful keeps the engaged unit: ${list}`);
    assert.ok(!list.includes('U_CUSTODIAN_WARDENS_A'), `faithful measures centres: ${list}`);
    assert.ok(list.includes('U_PROSECUTORS_A'));
  });
  test('fixed: the engaged Guard is out, the Wardens (edges within 8") are in', () => {
    const s = scene();
    const { c } = aiOn(s, 'AI1-1');
    const list = ids(c.rules.getGrenadeEligibleTargets('U_MEGANOBZ_A', s));
    assert.ok(!list.includes('U_CUSTODIAN_GUARD_A'), `fixed drops the engaged unit: ${list}`);
    assert.ok(list.includes('U_CUSTODIAN_WARDENS_A'), `fixed measures bases: ${list}`);
    assert.ok(list.includes('U_PROSECUTORS_A'));
    for (const t of c.rules.getGrenadeEligibleTargets('U_MEGANOBZ_A', s)) {
      assert.equal(typeof t.unit_name, 'string');
      assert.equal(t.model_count, s.units[String(t.unit_id)].models.filter((m: Obj) => m.alive !== false).length);
    }
  });
});

describe('AI1-7: GILDED CHAMPION (Auric Champions)', () => {
  /** Auric Champions, Trajann's Moment Shackle spent. */
  function scene(): Obj {
    const s = baseState('Auric Champions');
    s.unit_ability_manager.once_per_battle_used['U_TRAJANN_A:Moment Shackle'] = true;
    return s;
  }
  test('faithful: the AI never uses it (the codex panel scores 0.0)', () => {
    const s = scene();
    const { c } = aiOn(s, null);
    const a = evaluateProactiveFactionStratagems(c, cloneValue(s) as Obj, 1, 'fight');
    assert.notEqual(a.stratagem_id, 'faction_ac_auric_champions_gilded_champion', JSON.stringify(a));
  });
  test('fixed: the AI uses it on the CHARACTER with the spent ability (2.4 in round 2), and the engine accepts it', () => {
    const s = scene();
    const { c, engine } = aiOn(s, 'AI1-7');
    const a = evaluateProactiveFactionStratagems(c, cloneValue(s) as Obj, 1, 'fight');
    assert.equal(a.type, 'USE_STRATAGEM');
    assert.equal(a.stratagem_id, 'faction_ac_auric_champions_gilded_champion');
    assert.equal(a.target_unit_id, 'U_TRAJANN_A');
    assert.match(String(a._ai_description), /restores spent 'Moment Shackle'/);
    const r = dispatch(engine, s as State, cloneValue({ ...a, player: 1 }) as Action);
    assert.equal(r.success, true, String(r.error ?? (r.errors ?? []).join(' | ')));
    // the codex effect (custodes other.ts gildedApply): one more use of the spent ability, 1 CP paid
    assert.equal(s.units.U_TRAJANN_A.flags.cus11e_gilded_champion, 'Moment Shackle');
    assert.equal(s.players['1'].cp, 7);
  });
  test('fixed: no spent ability, no use', () => {
    const s = baseState('Auric Champions');
    const { c } = aiOn(s, 'AI1-7');
    const a = evaluateProactiveFactionStratagems(c, cloneValue(s) as Obj, 1, 'fight');
    assert.notEqual(a.stratagem_id, 'faction_ac_auric_champions_gilded_champion');
  });
});

describe('AI1-8: HONOURED INTERRED (Might of the Moritoi)', () => {
  /** Might of the Moritoi; the Contemptor with two Custodes units in its 6" aura and an enemy within 12" of them. */
  function scene(): Obj {
    const s = baseState('Might of the Moritoi');
    parkAll(s);
    place(s, 'U_CONTEMPTOR_A', 1000, 1400);
    place(s, 'U_CUSTODIAN_GUARD_A', 1000 - 3 * PX, 1400 + 3 * PX, 60);
    place(s, 'U_CUSTODIAN_GUARD_B', 1000 + 3 * PX, 1400 + 3 * PX, 60);
    place(s, 'U_BOYZ_B', 1000, 1400 - 9 * PX, 33);
    return s;
  }
  test('faithful: the proactive AI holds (1.5 < 2.0)', () => {
    const s = scene();
    const { c } = aiOn(s, null);
    const a = evaluateProactiveFactionStratagems(c, cloneValue(s) as Obj, 1, 'fight');
    assert.notEqual(a.stratagem_id, 'faction_ac_might_of_the_moritoi_honoured_interred', JSON.stringify(a));
  });
  test('fixed: it scores 2.2 and the AI uses it', () => {
    const s = scene();
    const { c, engine } = aiOn(s, 'AI1-8');
    const a = evaluateProactiveFactionStratagems(c, cloneValue(s) as Obj, 1, 'fight');
    assert.equal(a.type, 'USE_STRATAGEM', JSON.stringify(a));
    assert.equal(a.stratagem_id, 'faction_ac_might_of_the_moritoi_honoured_interred');
    assert.match(String(a._ai_description), /2\.2|HONOURED INTERRED/);
    const r = dispatch(engine, s as State, cloneValue({ ...a, player: 1 }) as Action);
    assert.equal(r.success, true, String(r.error ?? (r.errors ?? []).join(' | ')));
  });
  test('fixed: a lone Custodes unit near the enemy (only itself in the aura) is still 0.0', () => {
    const s = scene();
    place(s, 'U_CUSTODIAN_GUARD_B', 60, 2300, 50);
    place(s, 'U_CONTEMPTOR_A', 1500, 2300);
    const { c } = aiOn(s, 'AI1-8');
    const a = evaluateProactiveFactionStratagems(c, cloneValue(s) as Obj, 1, 'fight');
    assert.notEqual(a.stratagem_id, 'faction_ac_might_of_the_moritoi_honoured_interred');
  });
});

