// Godot oracle for the parts of the setup slice the recorded games never reach
// (the bundles start at DEPLOYMENT and no Scout unit stays on the table):
// 40k/tools/parity/export_ai_setup_goldens.gd runs Godot's real
//   _evaluate_all_objectives (+ the objective helpers)   -> eval/objectives.ts
//   _decide_formations and its scorers                    -> phases/formations.ts
//   _decide_scout / _find_best_scout_objective / moves    -> phases/scout.ts
// on states taken from the committed replay bundles, and this test runs the TS
// port on the same states. Numbers compare exactly (17-digit goldens).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PhaseRegistry, createContext, type EngineContext } from '@w40k/engine/core';
import { createAiContext, type AiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { evaluateAllObjectives, unitAliveOc, unitGapToObjectivePx, unitObjectivePresence } from '../src/eval/objectives.ts';
import { decideFormations, scoreLeaderBodyguardPairing, scoreUnitForEmbarkation, scoreUnitForReserves, getMaxWeaponRange, evaluateTransportEmbarkation } from '../src/phases/formations.ts';
import { computeScoutMovement, decideScout, findBestScoutObjective, getScoutDistanceFromUnit } from '../src/phases/scout.ts';
import { getEnemyUnits, getObjectives, getUnitsForPlayer } from '../src/util.ts';
import { validatePlan } from '../src/plans/validate.ts';
import { armyUnitsForFile, findPlanMatchFor, listPlans, resolveGameIdentity } from '../src/plans/match.ts';
import { num, readGolden } from './support/golden.ts';
import { ABILITY_EFFECTS, loadAiData, readOracleBundle } from './support/setup-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- goldens and bundles are untyped JSON
type Obj = { [k: string]: any };

const G: Obj = readGolden('godot-ai-setup.json.gz');
const data = loadAiData();
const engine: EngineContext = createContext({ registry: new PhaseRegistry([]) });
const bundles = new Map<string, Obj>();
const bundle = (f: string): Obj => {
  if (!bundles.has(f)) bundles.set(f, readOracleBundle(f)); // the 2.0.0 recording the golden was exported against
  return bundles.get(f)!;
};
const stateOf = (f: string, key: string): Obj => structuredClone(key === 'initial' ? bundle(f).initial_snapshot : bundle(f).snapshots[key]);

/** Golden values -> comparable plain JSON: Godot Vector2 objects lose their `_type` tag; non-finite floats are numbers again. */
function norm(v: unknown): unknown {
  if (v === 'Infinity' || v === '-Infinity' || v === 'NaN') return num(v);
  if (Array.isArray(v)) return v.map(norm);
  if (v !== null && typeof v === 'object') {
    const o: Obj = {};
    for (const [k, x] of Object.entries(v as Obj)) if (k !== '_type') o[k] = norm(x);
    return o;
  }
  return v;
}
const plain = (v: unknown): unknown => norm(JSON.parse(JSON.stringify(v, (_k, x) => (x instanceof Map ? Object.fromEntries(x) : x))));

function ctxFor(state: Obj, overrides: Obj = {}): AiContext {
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  for (const [k, v] of Object.entries(overrides)) mem.config.configOverrides.set(k, v);
  return createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine, state });
}

test('golden header', () => {
  assert.equal(G.format, 'w40k-ai-setup-goldens');
  assert.equal(G.version, 1);
  assert.equal(G.bundles.length, 18);
  assert.ok(G.objectives.length > 300, `${G.objectives.length} objective cases`);
  assert.equal(G.formations.length, 36);
  assert.ok(G.scout.length > 100, `${G.scout.length} scout cases`);
});

test('objective evaluation (_evaluate_all_objectives + helpers) matches Godot', () => {
  let n = 0;
  for (const cs of G.objectives) {
    const snap = stateOf(cs.bundle, cs.snapshot);
    const c = ctxFor(snap, cs.variant === 'fixes' ? G.fixes : {});
    const p = cs.player as number;
    if (Object.keys(cs.vp_input).length > 0) {
      const prim = structuredClone(cs.vp_input.primary);
      const sec = structuredClone(cs.vp_input.secondary);
      if (p === 1) {
        c.mem.caches.primaryAwarenessP1 = prim;
        c.mem.caches.secondaryAwarenessP1 = sec;
      } else {
        c.mem.caches.primaryAwarenessP2 = prim;
        c.mem.caches.secondaryAwarenessP2 = sec;
      }
    }
    c.mem.caches.currentPlayer = p;
    const objs = getObjectives(snap);
    const friendly = getUnitsForPlayer(snap, p);
    const evals = evaluateAllObjectives(c, snap, objs, p, getEnemyUnits(snap, p), friendly, cs.round);
    const where = `${cs.bundle} ${cs.snapshot} P${p} ${cs.variant}`;
    assert.deepEqual(plain(evals), norm(cs.evaluations), where);
    assert.equal(c.mem.persist.lastVpStakesLine, cs.vp_stakes_line, where);
    assert.deepEqual(Object.fromEntries(c.mem.caches.paramReads), cs.param_reads, where);
    for (const [uid, row] of Object.entries(cs.helpers as Obj)) {
      const u = friendly[uid] as Obj;
      assert.equal(unitAliveOc(c, u, 1), row.alive_oc, `${where} ${uid} alive_oc`);
      assert.equal(unitObjectivePresence(c, u, snap, objs), row.presence, `${where} ${uid} presence`);
      assert.deepEqual(objs.map((op) => unitGapToObjectivePx(c, u, op)), norm(row.gaps), `${where} ${uid} gaps`);
    }
    n++;
  }
  assert.equal(n, G.objectives.length);
});

test('formations decisions and scorers match Godot', () => {
  for (const cs of G.formations) {
    const where = `${cs.bundle} P${cs.player}`;
    const p = cs.player as number;
    // The decision sequence: each call gets the list Godot got (the recorded
    // list after the call minus the _ai_description the decider wrote into it).
    const snap = stateOf(cs.bundle, 'initial');
    const c = ctxFor(snap);
    c.mem.caches.currentPlayer = p;
    for (const [i, step] of (cs.steps as Obj[]).entries()) {
      const given: Obj[] = structuredClone(step.available_after).map((a: Obj) => {
        delete a._ai_description;
        return a;
      });
      const decision = decideFormations(c, snap, given, p);
      assert.deepEqual(plain(decision), norm(step.decision), `${where} step ${i}`);
      assert.deepEqual(plain(given), norm(step.available_after), `${where} step ${i} (list after the call)`);
      if (decision.type === 'DESIGNATE_WARLORD') snap.units[String(decision.unit_id)].meta.is_warlord = true;
    }
    const s0 = stateOf(cs.bundle, 'initial');
    const c0 = ctxFor(s0);
    c0.mem.caches.currentPlayer = p;
    for (const [uid, row] of Object.entries(cs.reserves_scores as Obj)) {
      const u = s0.units[uid];
      const t1: Obj = {}, t2: Obj = {};
      assert.equal(scoreUnitForReserves(c0, u, uid, 'strategic_reserves', t1), row.strategic_reserves, `${where} ${uid} SR`);
      assert.deepEqual(t1, row.sr_terms, `${where} ${uid} SR terms`);
      assert.equal(scoreUnitForReserves(c0, u, uid, 'deep_strike', t2), row.deep_strike, `${where} ${uid} DS`);
      assert.deepEqual(t2, row.ds_terms, `${where} ${uid} DS terms`);
      assert.equal(getMaxWeaponRange(u), row.max_range, `${where} ${uid} max range`);
      const n = (u.models as Obj[]).filter((m) => m.alive !== false).length;
      assert.equal(scoreUnitForEmbarkation(c0, u, uid, n), cs.embark_scores[uid], `${where} ${uid} embark`);
    }
    for (const [key, score] of Object.entries(cs.pair_scores as Obj)) {
      const [cid, bid] = key.split('|');
      assert.equal(scoreLeaderBodyguardPairing(c0, cid, bid, s0.units), score, `${where} pair ${key}`);
    }
    if (Object.keys(cs.embark).length > 0) {
      const st = stateOf(cs.bundle, 'initial');
      const ct = ctxFor(st);
      ct.mem.caches.currentPlayer = p;
      st.units[cs.embark.transport_id].transport_data = structuredClone(cs.embark.transport_data);
      const tActions = [{ type: 'DECLARE_TRANSPORT_EMBARKATION', transport_id: cs.embark.transport_id, player: p, declared_unit_ids: [] }];
      const rActions = structuredClone((cs.available as Obj[]).filter((a) => a.type === 'DECLARE_RESERVES'));
      assert.deepEqual(plain(evaluateTransportEmbarkation(ct, st, tActions, p, {}, rActions)), norm(cs.embark.decision), `${where} embark`);
    }
  }
});

test('scout decisions and moves match Godot', () => {
  for (const cs of G.scout) {
    const where = `${cs.bundle} ${cs.snapshot} P${cs.player} ${cs.unit_id}`;
    const p = cs.player as number;
    const snap = stateOf(cs.bundle, cs.snapshot);
    const c = ctxFor(snap);
    c.mem.caches.currentPlayer = p;
    const unit = snap.units[cs.unit_id];
    const enemies = getEnemyUnits(snap, p);
    const target = findBestScoutObjective(c, unit, getObjectives(snap), enemies, getUnitsForPlayer(snap, p), p, snap);
    assert.deepEqual(plain(target), norm(cs.target), `${where} target`);
    for (const d of ['6', '9']) {
      const mv = target === null ? {} : computeScoutMovement(c, unit, cs.unit_id, target, Number(d), snap, enemies);
      assert.deepEqual(plain(mv), norm(cs.moves[d]), `${where} move ${d}"`);
    }
    const s3 = structuredClone(snap);
    s3.units[cs.unit_id].meta.abilities = [...(s3.units[cs.unit_id].meta.abilities ?? []), structuredClone(cs.ability)];
    const c3 = ctxFor(s3);
    c3.mem.caches.currentPlayer = p;
    const decision = decideScout(c3, s3, [{ type: 'BEGIN_SCOUT_MOVE', unit_id: cs.unit_id }, { type: 'SKIP_SCOUT_MOVE', unit_id: cs.unit_id }], p);
    assert.deepEqual(plain(decision), norm(cs.decision), `${where} decision`);
    assert.equal(getScoutDistanceFromUnit(s3.units[cs.unit_id], s3), cs.scout_distance, `${where} scout distance`);
  }
});

test('PlanValidator verdicts and PlanManager auto-match match Godot', () => {
  const env = data.planEnv;
  const c = ctxFor(stateOf(G.bundles[0], 'initial'));
  const listed = listPlans(c);
  assert.equal(listed.length, G.plans.validate.length);
  for (const [i, row] of (G.plans.validate as Obj[]).entries()) {
    const e = listed[i];
    assert.equal(e.path, row.path);
    assert.equal(e.source, row.source);
    assert.equal(e.name, row.name);
    const armyFile = String((e.plan.keys as Obj).army_file);
    assert.deepEqual(plain(validatePlan(env, e.plan)), norm(row.alone), `${row.path} alone`);
    assert.deepEqual(plain(validatePlan(env, e.plan, { units: armyUnitsForFile(data, armyFile) })), norm(row.with_army), `${row.path} with army`);
    assert.deepEqual(plain(e.metadata), norm(row.badge), `${row.path} badge`);
  }
  const armyUnits = armyUnitsForFile(data, String((listed[0].plan.keys as Obj).army_file));
  assert.ok(G.plans.mutations.length >= 10);
  for (const mu of G.plans.mutations as Obj[]) {
    assert.deepEqual(plain(validatePlan(env, mu.plan)), norm(mu.alone), `mutation ${mu.label} alone`);
    assert.deepEqual(plain(validatePlan(env, mu.plan, { units: armyUnits })), norm(mu.with_army), `mutation ${mu.label} with army`);
  }
  let matched = 0;
  for (const row of G.plans.match as Obj[]) {
    const snap = stateOf(row.bundle, 'initial');
    const cm = ctxFor(snap);
    assert.deepEqual(plain(resolveGameIdentity(row.player, snap)), norm(row.identity), `${row.bundle} P${row.player} identity`);
    const m = findPlanMatchFor(cm, row.player, snap);
    if (row.match === undefined) assert.equal(m, null, `${row.bundle} P${row.player}`);
    else {
      matched++;
      assert.deepEqual(plain({ name: m!.name, path: m!.path, source: m!.source, rank: m!.rank, reason: m!.reason, warnings: m!.warnings }), norm(row.match), `${row.bundle} P${row.player}`);
    }
  }
  assert.ok(matched >= 1, 'no bundle seat auto-matched a plan');
});
