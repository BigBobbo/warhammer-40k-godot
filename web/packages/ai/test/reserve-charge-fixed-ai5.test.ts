// AI5-RESERVE-PLACE and AI5-CHARGE-REACH (.llm/defect-fix-plan.md): fixed behind the defect switch, on the
// Search and Destroy Orks vs Custodes recording (cf_g08).
//   - a reserve unit's planned set-up is one the Movement phase accepts (Godot's is refused: walls, whole bases);
//   - Rapid Ingress plans with the same check;
//   - a charge is priced by its legal end positions: never dearer than Godot's line to the target's centre, and the
//     roll it asks for is one the charge move can actually be made with.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type Action, type EngineContext, type State } from '@w40k/engine/core';
import { FIXED_DEFECT_IDS, OPT_IN_DEFECT_IDS, canPlayRulesProfile, godotDefectsWithout } from '@w40k/engine/engine';
import type { GodotDefectId } from '@w40k/engine/engine';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { Phase, UnitStatus } from '@w40k/engine/state';
import { createAiContext, type AiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { getClosestModelDistanceInches, getClosestModelPairInfo } from '../src/eval/damage.ts';
import { estimateChargeTerrainPenalty } from '../src/eval/melee.ts';
import { ORK_AGGRESSION_FIXED, getFactionAggression } from '../src/eval/threat.ts';
import { createAiMemory } from '../src/memory.ts';
import { chargeReachNeed, computeChargeMove } from '../src/move/charge-move.ts';
import { loadConfigOverrides, loadPlayerProfile } from '../src/params.ts';
import { chargeRollNeeded } from '../src/phases/charge.ts';
import { decideReservesArrival } from '../src/phases/reserves.ts';
import { enginePorts } from '../src/ports/engine.ts';
import { evaluateRapidIngress } from '../src/reactive/evaluators.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';
import { engineDataTables } from './support/engine-data.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- recorded bundle JSON

const FILE = 'cf_g08_ovc_purge_the_foe_vs_purge_the_foe_1_4008.json.gz';
const BUNDLE = readBundle(FILE);
const DATA = loadAiData();
const RESERVES = ['U_WARBIKERS_C', 'U_WARBIKERS_D', 'U_DEFFKOPTAS_A', 'U_DEFFKOPTAS_B'];

/** The recorded game's final board in the Orks' (P1) round-3 Movement phase, with the Ork reserves still to arrive. */
function rig(fixes: GodotDefectId[]): { c: AiContext; eng: EngineContext; state: State } {
  const state: State = cloneValue(BUNDLE.final_snapshot);
  const s = state as Obj;
  Object.assign(s.meta, { phase: Phase.MOVEMENT, active_player: 1, battle_round: 3 });
  s.players['1'].cp = 5;
  for (const id of RESERVES) {
    const u = s.units[id];
    Object.assign(u, { status: UnitStatus.IN_RESERVES, reserve_type: id.includes('DEFFKOPTAS') ? 'deep_strike' : 'strategic_reserves' });
    for (const m of u.models) Object.assign(m, { alive: true, position: null, current_wounds: m.wounds });
  }
  const eng: EngineContext = engineContextFor(fromBundle(BUNDLE, FILE), { data: engineDataTables() as never, settings: { godotDefects: godotDefectsWithout(...fixes) } });
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine: eng, state, ports: enginePorts(eng, state, nodeLoadoutContext()) });
  return { c, eng, state };
}

const phaseErrors = (r: ReturnType<typeof rig>, action: Obj, state: Obj = r.state as Obj): string[] => {
  const v = r.eng.registry.get(Phase.MOVEMENT)!.validate(r.eng, state as State, action as Action);
  return v.valid ? [] : (v.errors ?? ['refused']).map(String);
};

const arrival = (r: ReturnType<typeof rig>, id: string): Obj => {
  const before = JSON.stringify(r.state);
  const a = decideReservesArrival(r.c, r.state as Obj, [{ type: 'PLACE_REINFORCEMENT', unit_id: id }], 1) as Obj;
  assert.equal(JSON.stringify(r.state), before, 'planning writes nothing to the live state');
  return a;
};

describe('fixed: AI5-RESERVE-PLACE', () => {
  for (const id of RESERVES) {
    test(`${id}: the planned set-up is accepted by the Movement phase`, () => {
      const r = rig(['AI5-RESERVE-PLACE']);
      const a = arrival(r, id);
      assert.equal(a.type, 'PLACE_REINFORCEMENT');
      assert.deepEqual(phaseErrors(r, { ...a, player: 1 }), []);
    });
  }

  test('Rapid Ingress plans a set-up the phase accepts once the unit is selected', () => {
    const r = rig(['AI5-RESERVE-PLACE']);
    (r.state as Obj).meta.active_player = 2;
    const before = JSON.stringify(r.state);
    const d = evaluateRapidIngress(r.c, 1, RESERVES.map((unit_id) => ({ unit_id })), r.state as Obj) as Obj;
    assert.equal(JSON.stringify(r.state), before, 'planning (shallow-copy selection + validate) writes nothing to the live state');
    assert.equal(d.type, 'USE_RAPID_INGRESS');
    const s = cloneValue(r.state) as Obj;
    Object.assign(((s.phase_state ??= {}).movement ??= {}), { _rapid_ingress_unit_id: d.unit_id, _rapid_ingress_player: 1, _awaiting_rapid_ingress: false, _rapid_ingress_eligible_units: [] });
    assert.deepEqual(phaseErrors(r, { ...d._placement_action, player: 1 }, s), []);
  });
});

test('faithful: AI5-RESERVE-PLACE (Godot) plans set-ups the Movement phase refuses', () => {
  const refused = RESERVES.filter((id) => {
    const r = rig([]);
    const a = arrival(r, id);
    return a.type !== 'PLACE_REINFORCEMENT' || phaseErrors(r, { ...a, player: 1 }).length > 0;
  });
  assert.ok(refused.length > 0, 'at least one of the reserves is refused');
});

test('fixed: AI5-CHARGE-REACH asks for a roll the charge move can be made with, below the line-to-centre price', () => {
  const r = rig(['AI5-CHARGE-REACH']);
  const s = r.state as Obj;
  (s.meta as Obj).phase = Phase.CHARGE;
  const onBoard = (p: number): string[] => Object.keys(s.units).filter((id) => s.units[id].owner === p && s.units[id].status !== UnitStatus.IN_RESERVES
    && s.units[id].models.some((m: Obj) => m.alive !== false && m.position));
  let cheaper = 0;
  let made = 0;
  let priced = 0;
  for (const [player, foe] of [[1, 2], [2, 1]]) {
    for (const uid of onBoard(player)) {
      for (const tid of onBoard(foe)) {
        const d = getClosestModelDistanceInches(s.units[uid], s.units[tid]);
        if (d > 12 || d <= 2) continue;
        const pair = getClosestModelPairInfo(s.units[uid], s.units[tid]);
        const kw = s.units[uid].meta.keywords as string[];
        const line = chargeRollNeeded(d, estimateChargeTerrainPenalty(r.c, pair.pos_a, pair.pos_b, kw.includes('FLY'), kw));
        const need = chargeReachNeed(r.c, s, uid, tid, player);
        if (need > 12) continue;
        if (need < line - 0.5) cheaper += 1;
        assert.ok(need >= d - 1e-4, `${uid} -> ${tid}: the target itself is within the roll (${need} vs ${d})`);
        priced += 1;
        const a = computeChargeMove(r.c, s, uid, Math.ceil(need), [tid], player) as Obj;
        if (a.type === 'APPLY_CHARGE_MOVE') made += 1;
      }
    }
  }
  assert.ok(priced > 0 && made === priced, `every priced roll leads to a charge move (${made} of ${priced})`);
  assert.ok(cheaper > 0, 'some charge is cheaper than the line to the centre');
});

test('AI5-ORK-AGGRESSION: 2.2 for Orks when fixed, Godot\'s 1.2 when faithful, a profile value wins, Custodes unchanged', () => {
  const agg = (r: ReturnType<typeof rig>, p: number) => getFactionAggression(r.c, r.state as Obj, p);
  const fixed = rig(['AI5-ORK-AGGRESSION']);
  const faithful = rig([]);
  assert.equal(agg(fixed, 1), ORK_AGGRESSION_FIXED);
  assert.equal(agg(faithful, 1), 1.2);
  assert.equal(agg(fixed, 2), agg(faithful, 2));
  loadPlayerProfile(fixed.c.mem, 1, { format: 'wh40k_ai_profile', version: 1, profile_name: 't', parameters: { FACTION_AGGRESSION_ORKS: 1.6 }, rules: [] });
  fixed.c.mem.caches.currentPlayer = 1;
  assert.equal(agg(fixed, 1), 1.6);
});

test('new games play AI5-RESERVE-PLACE and AI5-CHARGE-REACH; AI5-ORK-AGGRESSION is opt-in', () => {
  for (const id of ['AI5-RESERVE-PLACE', 'AI5-CHARGE-REACH'] as const) assert.ok(FIXED_DEFECT_IDS.includes(id));
  // AI5-ORK-AGGRESSION is tuning, opt-in only (coordinator decision 2026-12-24): a profile may list it, new games do not.
  assert.ok(!FIXED_DEFECT_IDS.includes('AI5-ORK-AGGRESSION'));
  assert.ok(OPT_IN_DEFECT_IDS.includes('AI5-ORK-AGGRESSION'));
  assert.ok(canPlayRulesProfile({ fixed: [...FIXED_DEFECT_IDS, 'AI5-ORK-AGGRESSION'] }).ok);
});
