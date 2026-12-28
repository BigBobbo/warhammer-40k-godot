// AI5-DEPLOY-FIT (new games), AI5-ROUTE, AI5-MASS and AI5-CHARGE-TRADE (opt-in) (.llm/defect-fix-plan.md), on the Search and
// Destroy Orks vs Custodes recording (cf_g08).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type Action, type State } from '@w40k/engine/core';
import { dist, vec, type V } from '@w40k/engine/compat';
import { FIXED_DEFECT_IDS, OPT_IN_DEFECT_IDS, godotDefectsWithout, type GodotDefectId } from '@w40k/engine/engine';
import { legCostInches } from '@w40k/engine/preview/movement';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { Phase, UnitStatus } from '@w40k/engine/state';
import { createAiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { handleFailedDeployment } from '../src/driver/deploy-fallback.ts';
import { initialObjectiveOcNeeds } from '../src/eval/assignment.ts';
import { estimateMeleeDamage, getModelPosition, getUnitCentroid } from '../src/eval/damage.ts';
import { createAiMemory } from '../src/memory.ts';
import { chargePointsTrade } from '../src/phases/charge.ts';
import { planRoute } from '../src/move/route.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { enginePorts } from '../src/ports/engine.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';
import { engineDataTables } from './support/engine-data.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- recorded bundle JSON

const FILE = 'cf_g08_ovc_purge_the_foe_vs_purge_the_foe_1_4008.json.gz';
const BUNDLE = readBundle(FILE);
const DATA = loadAiData();

function rig(fixes: readonly GodotDefectId[], edit: (s: Obj) => void) {
  const state: State = cloneValue(BUNDLE.final_snapshot);
  edit(state as Obj);
  const eng = engineContextFor(fromBundle(BUNDLE, FILE), { data: engineDataTables() as never, settings: { godotDefects: godotDefectsWithout(...fixes) } });
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine: eng, state, ports: enginePorts(eng, state, nodeLoadoutContext()) });
  return { c, eng, state, s: state as Obj };
}

test('AI5-DEPLOY-FIT is in new games; the other switches are opt-in', () => {
  assert.ok(FIXED_DEFECT_IDS.includes('AI5-DEPLOY-FIT'));
  for (const id of ['AI5-ROUTE', 'AI5-MASS', 'AI5-CHARGE-TRADE'] as const) {
    assert.ok(OPT_IN_DEFECT_IDS.includes(id), id);
    assert.ok(!FIXED_DEFECT_IDS.includes(id), id);
  }
});

test('AI5-DEPLOY-FIT: a refused bike squad is set up where the Deployment phase accepts it, not put in reserves', () => {
  for (const id of ['U_WARBIKERS_C', 'U_WARBIKERS_D', 'U_DEFFKOPTAS_A', 'U_DEFFKOPTAS_B']) {
    const r = rig(FIXED_DEFECT_IDS, (s) => {
      Object.assign(s.meta, { phase: Phase.DEPLOYMENT, active_player: 1, battle_round: 1 });
      s.units[id].status = UnitStatus.UNDEPLOYED;
      for (const m of s.units[id].models) Object.assign(m, { alive: true, position: null });
    });
    const phase = r.eng.registry.get(Phase.DEPLOYMENT)!;
    const out = handleFailedDeployment(r.c, r.s, 1, { type: 'DEPLOY_UNIT', unit_id: id, model_positions: [] }, (a) => {
      const v = phase.validate(r.eng, r.state, a as Action);
      return { success: v.valid, error: (v.errors ?? []).join('; ') };
    });
    assert.equal(out.accepted?.type, 'DEPLOY_UNIT', `${id}: ${JSON.stringify(out.submitted.map((a) => a.type))}`);
  }
});

test('AI5-ROUTE: every planned leg fits the Move and ends nearer by route; off in the faithful profile', () => {
  const wakeUp = (s: Obj): void => {
    Object.assign(s.meta, { phase: Phase.MOVEMENT, active_player: 1, battle_round: 3 });
    for (const u of Object.values<Obj>(s.units)) if (u.owner === 2) for (const m of u.models) m.alive = false; // an open board
  };
  const on = rig([...FIXED_DEFECT_IDS, 'AI5-ROUTE'], wakeUp);
  const off = rig(FIXED_DEFECT_IDS, wakeUp);
  on.c.mem.caches.currentPlayer = 1;
  let planned = 0;
  for (const u of Object.values<Obj>(on.s.units)) {
    if (u.owner !== 1 || u.attached_to || getUnitCentroid(u) === null) continue;
    const move = Number(u.meta.stats.move);
    const target = vec(880, 1200);
    assert.equal(planRoute(off.c, off.s.units[u.id], u.id, target, move, off.s, {}, {}, false), null);
    const plan = planRoute(on.c, u, u.id, target, move, on.s, {}, {}, false);
    if (plan === null) continue;
    planned += 1;
    for (const m of u.models as Obj[]) {
      if (m.alive === false) continue;
      const from = getModelPosition(m) as V;
      const [x, y] = plan.dests[m.id] as number[];
      const wp = plan.waypoints.find((w) => w.model_id === m.id)?.wp as V | undefined;
      const legs = wp === undefined ? [[from, vec(x, y)]] : [[from, wp], [wp, vec(x, y)]];
      const cost = legs.reduce((t, [a, b]) => t + legCostInches(on.eng, on.state, u.id, a, b), 0);
      assert.ok(cost <= move + 0.02, `${u.id} ${m.id}: ${cost} > ${move}`);
      assert.ok(dist(from, vec(x, y)) > 1, `${u.id} ${m.id} moves`);
    }
  }
  assert.ok(planned >= 1, `units routed: ${planned}`);
});

test('AI5-MASS: no cap on a mid-board need; nobody is fed into an enemy home we cannot flip', () => {
  const evals = [
    { id: 'obj_center', state: 'enemy_weak', oc_needed: 3, enemy_oc: 2, friendly_oc: 0, projected_enemy_oc: 40 },
    { id: 'obj_home_2', is_enemy_home: true, state: 'enemy_strong', oc_needed: 22, enemy_oc: 21, friendly_oc: 0, projected_enemy_oc: 0,
      friendly_arrivals: [{ oc: 5, moves: 2, nearest: true }, { oc: 6, moves: 1, nearest: false }, { oc: 50, moves: 3, nearest: true }] },
  ];
  const need = (fixes: readonly GodotDefectId[]) => initialObjectiveOcNeeds(rig(fixes, () => {}).c, evals, {});
  const off = need(FIXED_DEFECT_IDS), on = need([...FIXED_DEFECT_IDS, 'AI5-MASS']);
  assert.ok((off.get('obj_center') as number) < 41);
  assert.equal(on.get('obj_center'), 41);
  assert.equal(off.get('obj_home_2'), 22);
  assert.equal(on.get('obj_home_2'), 0);
});

test('AI5-CHARGE-TRADE: Stormboyz lose the exchange with a Custodian Guard, the Guard wins it', () => {
  const { c, s } = rig(FIXED_DEFECT_IDS, (st) => {
    for (const u of Object.values<Obj>(st.units)) for (const m of u.models) Object.assign(m, { alive: true, current_wounds: m.wounds });
  });
  const named = (n: string): Obj => Object.values<Obj>(s.units).find((u) => u.meta.name === n)!;
  const boyz = named('Stormboyz'), guard = named('Custodian Guard');
  const hp = (u: Obj): number => u.models.reduce((t: number, m: Obj) => t + Number(m.wounds ?? 1), 0);
  const trade = (a: Obj, b: Obj) => chargePointsTrade(c, a, b, estimateMeleeDamage(c, a, b), hp(b));
  const orks = trade(boyz, guard), cus = trade(guard, boyz);
  assert.ok(orks.dealt < orks.cost, JSON.stringify(orks));
  assert.ok(orks.cost <= Number(boyz.meta.points) + 1e-9, 'never more than the squad is worth');
  assert.ok(cus.dealt > cus.cost, JSON.stringify(cus));
});
