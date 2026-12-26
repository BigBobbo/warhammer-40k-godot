// Setup phases: the handlers' availableActions (the phases' get_available_actions,
// Godot parity) and the gate "every offer validates at every recorded setup hash point".
//
// Corpus: every recorded bundle (test/fixtures/replay/ cf_ + codex games,
// replay-extra/, and replay-astartes/ when present) is replayed through its
// setup phases; at each hash point inside a setup phase the registered
// handler's availableActions are listed and each offer goes through the same
// handler's validate.
//
// Two kinds of Godot offer are not a complete action on their own, as in Godot:
//   * payload templates: the caller adds the placement (DEPLOY_UNIT and
//     SCOUT_RESERVES_DEPLOY: model_positions; DECLARE_TRANSPORT_EMBARKATION:
//     unit_ids). Bare, they fail on that payload only; with the payload of the
//     recorded action for the same unit they validate.
//   * the confirm of a move being staged (CONFIRM_SCOUT_MOVE / CONFIRM_REDEPLOY):
//     Godot offers it for every active move, also while the models are still
//     being placed (coherency not yet restored). It must validate where Godot's
//     player actually confirmed (the recorded next action).
//   * budget-priced offers: FormationsPhase lists DECLARE_RESERVES for every undeclared
//     unit (with attached_character_ids, so a caller can price the 50% reserves budget)
//     and only validate refuses one over the limit. Such an offer may fail on the
//     reserves points / unit limits only; the recorded declaration must validate.
// And every recorded setup action is among the offers at its hash point, except
// the per-model staging steps (SET_SCOUT_MODEL_DEST / SET_REDEPLOY_MODEL_POS,
// which Godot never lists) and PLACE_IN_RESERVES (DeploymentPhase keeps it in
// validate/process as an AI fallback but excludes it from get_available_actions:
// reserves are declared in Formations).
import { describe, test } from 'node:test';
import { godotDefectsWithout } from '../src/engine/defects.ts';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { createContext, dispatch, PhaseRegistry, startPhase } from '../src/core/index.ts';
import { applyStateChanges } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import type { Action, EngineContext, State } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Phase, PHASE_NAMES, UnitStatus } from '../src/state/schema.ts';
import { engineContextFor, fromBundle, replay } from '../src/replay/index.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import {
  declaredReservesCount,
  declaredReservesPoints,
  deploymentPhase,
  deploymentUndeployedUnitNames,
  firstTurnRollOffPhase,
  formationsPhase,
  redeploymentPhase,
  rollOffPhase,
  scoutPhase,
  SETUP_PHASE_HANDLERS,
  setupQueries,
} from '../src/phases/setup/index.ts';
import type { SetupPhaseHandler } from '../src/phases/setup/index.ts';
import { DEFAULT_SERVICES, UnportedRuleError } from '../src/phases/setup/index.ts';
import { GENERATED_DIR, REPO_ROOT } from '../src/data/build.ts';
import { loadArmyListDetailed } from '../src/data/army/index.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import { smCtx } from './support/sm11e.ts';

type Obj = { [k: string]: any };

const SETUP = new Set<number>([Phase.FORMATIONS, Phase.ROLL_OFF, Phase.DEPLOYMENT, Phase.REDEPLOYMENT, Phase.FIRST_TURN_ROLLOFF, Phase.SCOUT]);
/** Payload templates: the error a bare offer fails with (and nothing else). */
const TEMPLATE: { [type: string]: RegExp } = {
  DEPLOY_UNIT: /^Missing required field: model_positions$/,
  SCOUT_RESERVES_DEPLOY: /^Must provide a position for each alive model/,
  DECLARE_TRANSPORT_EMBARKATION: /^No units specified for embarkation$/,
};
/** Offers Godot lists without pricing a budget: the only errors they may fail with. */
const BUDGETED: { [type: string]: RegExp } = {
  DECLARE_RESERVES: /^Exceeds 50% reserves (points limit: \d+ \+ \d+ > \d+ \(of \d+ total\)|unit limit: \d+ \+ \d+ > \d+ \(of \d+ total units\))$/,
};
const STAGED_CONFIRM = new Set(['CONFIRM_SCOUT_MOVE', 'CONFIRM_REDEPLOY']);
const NEVER_OFFERED = new Set(['SET_SCOUT_MODEL_DEST', 'SET_REDEPLOY_MODEL_POS', 'PLACE_IN_RESERVES']);

const FIXTURES = new URL('./fixtures/', import.meta.url);
const CORPUS_DIRS = ['replay/', 'replay-extra/', 'replay-astartes/'];

function corpus(): Array<{ dir: string; file: string; url: URL }> {
  const out: Array<{ dir: string; file: string; url: URL }> = [];
  for (const dir of CORPUS_DIRS) {
    const d = new URL(dir, FIXTURES);
    if (!existsSync(d)) continue;
    for (const file of readdirSync(d).filter((f) => f.endsWith('.json.gz')).sort()) out.push({ dir, file, url: new URL(file, d) });
  }
  return out;
}

const sameOffer = (o: Obj, a: Obj): boolean =>
  o.type === a.type && String(o.unit_id ?? '') === String(a.unit_id ?? '') && String(o.choice ?? '') === String(a.choice ?? '') &&
  String(o.character_id ?? '') === String(a.character_id ?? '') && String(o.bodyguard_id ?? '') === String(a.bodyguard_id ?? '') &&
  String(o.transport_id ?? '') === String(a.transport_id ?? '');

interface Tally {
  points: number;
  offers: number;
  recordedChecked: number;
  budgetRefused: number;
  types: Set<string>;
  failures: string[];
}

/** Every offer at a setup hash point (state) validates, under the template / staged-confirm rules above. */
function checkPoint(ctx: EngineContext, state: State, recorded: Action | null, where: string, t: Tally): void {
  const phase = Number(state.meta.phase);
  const h = ctx.registry.get(phase) as unknown as SetupPhaseHandler;
  assert.equal(typeof h.availableActions, 'function', `${PHASE_NAMES[phase] ?? phase} handler has availableActions`);
  const offers = h.availableActions(ctx, state);
  t.points++;
  for (const o of offers) {
    t.offers++;
    t.types.add(`${PHASE_NAMES[phase] ?? phase}:${String(o.type)}`);
    const v = h.validate(ctx, state, o as Action);
    const errs = (v.errors ?? []).map(String);
    const tag = `${where} ${PHASE_NAMES[phase] ?? phase} ${String(o.type)} ${String(o.unit_id ?? o.description ?? '')}`;
    const isNext = recorded !== null && sameOffer(o, recorded as Obj);
    if (Object.prototype.hasOwnProperty.call(TEMPLATE, String(o.type))) {
      if (v.valid) continue;
      if (errs.length === 0 || !errs.every((e) => TEMPLATE[String(o.type)].test(e))) t.failures.push(`${tag}: template offer fails on more than its payload: ${JSON.stringify(errs)}`);
      if (isNext) {
        const filled = h.validate(ctx, state, { ...(recorded as Obj), ...o, ...pick(recorded as Obj, ['model_positions', 'model_rotations', 'unit_ids']) } as Action);
        if (!filled.valid) t.failures.push(`${tag}: with the recorded payload: ${JSON.stringify(filled.errors)}`);
      }
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(BUDGETED, String(o.type)) && !v.valid) {
      t.budgetRefused++;
      if (errs.length === 0 || !errs.every((e) => BUDGETED[String(o.type)].test(e))) t.failures.push(`${tag}: budget-priced offer fails on more than the budget: ${JSON.stringify(errs)}`);
      if (isNext) t.failures.push(`${tag}: the recorded declaration is refused: ${JSON.stringify(errs)}`);
      continue;
    }
    if (STAGED_CONFIRM.has(String(o.type)) && !isNext) continue;
    if (!v.valid) t.failures.push(`${tag}: ${JSON.stringify(errs)}`);
  }
  if (recorded !== null && Number(state.meta.phase) === phase) {
    const type = String(recorded.type ?? '');
    if (NEVER_OFFERED.has(type)) {
      if (offers.some((o) => o.type === type)) t.failures.push(`${where}: ${type} is offered (Godot never lists it)`);
    } else {
      t.recordedChecked++;
      if (!offers.some((o) => sameOffer(o, recorded as Obj))) t.failures.push(`${where}: the recorded ${type} ${String((recorded as Obj).unit_id ?? '')} is not among the offers ${JSON.stringify(offers.map((o) => `${o.type}:${o.unit_id ?? ''}`))}`);
    }
  }
}

function pick(o: Obj, keys: string[]): Obj {
  const out: Obj = {};
  for (const k of keys) if (Object.prototype.hasOwnProperty.call(o, k)) out[k] = o[k];
  return out;
}

test('every registered setup handler exposes availableActions', () => {
  for (const h of SETUP_PHASE_HANDLERS) assert.equal(typeof h.availableActions, 'function', PHASE_NAMES[h.phase]);
  const ctx = engineContextFor(fromBundle(JSON.parse(gunzipSync(readFileSync(corpus()[0].url)).toString()), 'any'));
  for (const p of SETUP) assert.equal(typeof (ctx.registry.get(p) as unknown as Obj).availableActions, 'function', `registered ${PHASE_NAMES[p]}`);
});

const all = { points: 0, offers: 0, recordedChecked: 0, budgetRefused: 0, types: new Set<string>(), failures: [] as string[], bundles: 0 };

for (const { dir, file, url } of corpus()) {
  test(`every offer validates at every recorded setup hash point: ${dir}${file}`, () => {
    const source = fromBundle(JSON.parse(gunzipSync(readFileSync(url)).toString()), file);
    const firstPlay = source.steps.find((s) => s.kind === 'action' && !SETUP.has(s.phase));
    const ctx = engineContextFor(source);
    const t: Tally = { points: 0, offers: 0, recordedChecked: 0, budgetRefused: 0, types: new Set(), failures: [] };
    const pending: Array<{ step: number; run: () => void }> = [];
    const r = replay(source, {
      mode: 'engine',
      ctx,
      maxActions: firstPlay?.actionIndex ?? 0,
      beforeAction: (s) => void applyTokenLoadoutStamping(s),
      atHashPoint: (s, step) => {
        if (!SETUP.has(Number(s.meta.phase))) return;
        const nxt = source.steps[step.step + 1];
        const recorded = nxt !== undefined && nxt.kind === 'action' && nxt.phase === Number(s.meta.phase) ? (nxt.action ?? null) : null;
        // Checked now (the state moves on), kept only if the replay got past this hash point.
        const before = t.failures.length;
        checkPoint(ctx, s, recorded, `step ${step.step}`, t);
        const added = t.failures.splice(before);
        pending.push({ step: step.step, run: () => t.failures.push(...added) });
      },
    });
    for (const p of pending) if (r.stop === null || p.step < r.stop.step) p.run();
    assert.ok(r.stop === null || !SETUP.has(r.stop.phase), `the setup phases replay: ${r.stop?.reason} ${r.stop?.detail}`);
    assert.ok(t.points > 0, 'setup hash points seen');
    assert.deepEqual(t.failures, []);
    all.bundles++;
    all.points += t.points;
    all.offers += t.offers;
    all.recordedChecked += t.recordedChecked;
    all.budgetRefused += t.budgetRefused;
    for (const x of t.types) all.types.add(x);
  });
}

test('corpus coverage of the setup offers', () => {
  const n = corpus().length;
  assert.ok(n >= 18, `bundles: ${n}`);
  assert.equal(all.bundles, n, 'every bundle checked');
  for (const k of ['DEPLOYMENT:DEPLOY_UNIT', 'DEPLOYMENT:END_DEPLOYMENT', 'REDEPLOYMENT:END_REDEPLOYMENT_PHASE', 'FIRST_TURN_ROLLOFF:ROLL_OFF_FIRST_TURN', 'FIRST_TURN_ROLLOFF:CONFIRM_FIRST_TURN', 'SCOUT:END_SCOUT_PHASE']) {
    assert.ok(all.types.has(k), `${k} offered somewhere`);
  }
  if (corpus().some((c) => c.dir === 'replay-astartes/')) {
    for (const k of ['SCOUT:BEGIN_SCOUT_MOVE', 'SCOUT:SKIP_SCOUT_MOVE', 'SCOUT:CONFIRM_SCOUT_MOVE']) assert.ok(all.types.has(k), `${k} offered somewhere`);
  }
  // replay-extra g70-g73 (replay-coverage-bundles.test.ts) start at FORMATIONS.
  if (corpus().some((c) => c.dir === 'replay-extra/' && /^g7[0-3]_/.test(c.file))) {
    for (const k of ['FORMATIONS:DECLARE_LEADER_ATTACHMENT', 'FORMATIONS:DECLARE_TRANSPORT_EMBARKATION', 'FORMATIONS:DECLARE_RESERVES', 'FORMATIONS:CONFIRM_FORMATIONS', 'ROLL_OFF:ROLL_OFF_DEPLOYMENT']) {
      assert.ok(all.types.has(k), `${k} offered somewhere`);
    }
    assert.ok(all.budgetRefused > 0, 'an over-budget DECLARE_RESERVES offer is seen (the BUDGETED rule is exercised)');
  }
  assert.ok(all.recordedChecked > 0);
});

// ── the phases the corpus does not reach (its games start at deployment) ──

function makeCtx(handler: SetupPhaseHandler, parts: Obj = {}): EngineContext {
  return createContext({ registry: new PhaseRegistry([handler]), seeds: new SeedSource({ testModeSeed: 7 }), ...parts });
}

function baseState(phase: number, extra: Obj = {}): State {
  return {
    meta: { active_player: 1, turn_number: 1, battle_round: 1, phase, ...extra },
    units: {},
    board: { size: { width: 44, height: 60 }, deployment_zones: [], objectives: [], terrain: [], terrain_features: [] },
    players: { '1': { cp: 0, vp: 0 }, '2': { cp: 0, vp: 0 } },
    factions: {},
    phase_log: [],
    history: [],
  };
}

/** Each offer validates (templates: only their payload missing; a staged confirm and `except` are not checked). */
function assertOffersValidate(ctx: EngineContext, h: SetupPhaseHandler, s: State, except: (o: Obj) => boolean = () => false): Obj[] {
  const offers = h.availableActions(ctx, s);
  for (const o of offers) {
    if (STAGED_CONFIRM.has(String(o.type)) || except(o)) continue;
    const v = h.validate(ctx, s, o as Action);
    if (Object.prototype.hasOwnProperty.call(TEMPLATE, String(o.type)) && !v.valid) {
      assert.ok((v.errors ?? []).every((e) => TEMPLATE[String(o.type)].test(String(e))), `${o.type}: ${JSON.stringify(v.errors)}`);
      continue;
    }
    assert.equal(v.valid, true, `${o.type} ${o.description}: ${JSON.stringify(v.errors)}`);
  }
  return offers;
}

test('roll-off: the offers at each step validate (RollOffPhase.get_available_actions)', () => {
  const ctx = makeCtx(rollOffPhase);
  const s = baseState(Phase.ROLL_OFF);
  startPhase(ctx, s);
  assert.deepEqual(assertOffersValidate(ctx, rollOffPhase, s).map((a) => a.type), ['ROLL_OFF_DEPLOYMENT']);
  assert.equal(dispatch(ctx, s, { type: 'ROLL_OFF_DEPLOYMENT', dice_roll: [2, 5] }).success, true);
  const choice = assertOffersValidate(ctx, rollOffPhase, s);
  assert.deepEqual(choice.map((a) => `${a.type}:${a.choice}:${a.player}`), ['CHOOSE_DEPLOYMENT:first:2', 'CHOOSE_DEPLOYMENT:second:2'], 'the winner chooses');
});

test('formations: every offer validates, incl. the transport template, and the handler carries them', () => {
  const ctx = makeCtx(formationsPhase);
  const s = baseState(Phase.FORMATIONS);
  s.factions = { '1': { name: 'Space Marines', points: 1000 }, '2': { name: 'Orks', points: 1000 } };
  const models = (n: number, base = 32): Obj[] => Array.from({ length: n }, (_, i) => ({ id: `m${i + 1}`, wounds: 2, current_wounds: 2, base_mm: base, position: null, alive: true }));
  const mk = (id: string, owner: number, meta: Obj, n: number, base = 32, extra: Obj = {}): Obj => ({ id, squad_id: id, owner, status: UnitStatus.UNDEPLOYED, meta, models: models(n, base), ...extra });
  s.units.intercessors_a = mk('intercessors_a', 1, { name: 'Intercessor Squad A', keywords: ['INFANTRY', 'PRIMARIS', 'IMPERIUM'], points: 90 }, 5);
  s.units.captain_a = mk('captain_a', 1, { name: 'Captain', keywords: ['CHARACTER', 'INFANTRY', 'PRIMARIS', 'IMPERIUM'], leader_data: { can_lead: ['INFANTRY', 'PRIMARIS'] }, points: 80 }, 1, 40);
  s.units.captain_b = mk('captain_b', 1, { name: 'Lieutenant', keywords: ['CHARACTER', 'INFANTRY', 'PRIMARIS', 'IMPERIUM'], leader_data: { can_lead: ['INFANTRY', 'PRIMARIS'] }, points: 70 }, 1, 40);
  s.units.impulsor_a = mk('impulsor_a', 1, { name: 'Impulsor', keywords: ['VEHICLE', 'TRANSPORT', 'IMPERIUM'], points: 115 }, 1, 100, { transport_data: { capacity: 6, capacity_keywords: ['INFANTRY'], embarked_units: [], current_capacity_used: 0 } });
  s.units.assault_a = mk('assault_a', 1, { name: 'Assault Intercessors', keywords: ['INFANTRY', 'PRIMARIS', 'IMPERIUM'], abilities: [{ name: 'Deep Strike', type: 'Core' }], points: 80 }, 5);
  s.units.boyz_a = mk('boyz_a', 2, { name: 'Boyz', keywords: ['INFANTRY', 'ORKS'], points: 90 }, 3);
  s.units.boyz_b = mk('boyz_b', 2, { name: 'Boyz B', keywords: ['INFANTRY', 'ORKS'], points: 90 }, 3);
  startPhase(ctx, s);
  s.units.captain_a.meta.is_warlord = true;
  const offers = assertOffersValidate(ctx, formationsPhase, s);
  const types = new Set(offers.map((a) => a.type));
  for (const k of ['DECLARE_LEADER_ATTACHMENT', 'DECLARE_TRANSPORT_EMBARKATION', 'DECLARE_RESERVES', 'DESIGNATE_WARLORD', 'CONFIRM_FORMATIONS']) assert.ok(types.has(k), k);
  const emb = offers.find((a) => a.type === 'DECLARE_TRANSPORT_EMBARKATION')!;
  assert.equal(formationsPhase.validate(ctx, s, { ...emb, unit_ids: ['intercessors_a'] } as unknown as Action).valid, true, 'the template with a payload');
  assert.deepEqual(formationsPhase.availableActions(ctx, s), offers, 'the handler and formationsAvailableActions agree');
});

test('redeployment: BEGIN / SKIP offers validate; CONFIRM once staged; END when none pending (RedeploymentPhase.get_available_actions)', () => {
  const ctx = makeCtx(redeploymentPhase);
  const s = baseState(Phase.REDEPLOYMENT);
  s.units = { A: { id: 'A', owner: 2, status: UnitStatus.DEPLOYED, flags: {}, meta: { name: 'Alpha', keywords: ['INFANTRY'], abilities: [{ name: 'Phantasm' }] }, models: [{ id: 'm1', alive: true, base_mm: 32, position: { x: 100, y: 100 } }] } };
  startPhase(ctx, s);
  let offers = assertOffersValidate(ctx, redeploymentPhase, s);
  assert.deepEqual(offers.map((a) => `${a.type}:${a.unit_id}`), ['BEGIN_REDEPLOY:A', 'SKIP_REDEPLOY:A']);
  assert.equal(offers[0].description, 'Redeploy Alpha');
  assert.equal(dispatch(ctx, s, { type: 'BEGIN_REDEPLOY', unit_id: 'A' }).success, true);
  offers = assertOffersValidate(ctx, redeploymentPhase, s);
  assert.deepEqual(offers.map((a) => a.type), ['SKIP_REDEPLOY', 'CONFIRM_REDEPLOY'], 'an active redeploy: confirm, no second BEGIN');
});

test('redeployment: a Razgit unit is skipped without slots and offers SEND_TO_STRATEGIC_RESERVES with the Magik Map', () => {
  const s = baseState(Phase.REDEPLOYMENT, { active_player: 1 });
  s.units = { R: { id: 'R', owner: 1, status: UnitStatus.DEPLOYED, flags: {}, meta: { name: 'Lootas', keywords: ['INFANTRY'], abilities: [] }, models: [{ id: 'm1', alive: true, base_mm: 32, position: { x: 100, y: 100 } }] } };
  s.phase_state = { redeploy: { current_redeploy_player: 1, redeploy_units_pending: { '1': ['R'], '2': [] }, redeploy_units_completed: [], active_redeploy: {} } };
  const fam = (remaining: number, map: boolean): EngineContext => makeCtx(redeploymentPhase, {
    services: {
      ...DEFAULT_SERVICES,
      FactionAbilityManager: {
        ...DEFAULT_SERVICES.FactionAbilityManager,
        get_razgit_redeploys_remaining: () => remaining,
        has_razgit_magik_map: () => map,
        is_razgit_redeploy_available: () => remaining > 0,
        get_redeploy_enhancement_name: () => "Razgit's Magik Map",
      },
    },
  });
  assert.deepEqual(redeploymentPhase.availableActions(fam(0, true), s).map((a) => a.type), [], 'no slots: the unit is skipped (and nothing to end yet)');
  const ctx = fam(1, true);
  const offers = assertOffersValidate(ctx, redeploymentPhase, s, (o) => o.type === 'BEGIN_REDEPLOY');
  assert.deepEqual(offers.map((a) => a.type), ['BEGIN_REDEPLOY', 'SEND_TO_STRATEGIC_RESERVES', 'SKIP_REDEPLOY']);
  // GODOT DEFECT Y2-4 (copied): the Razgit unit is offered BEGIN_REDEPLOY, which _validate_begin_redeploy refuses
  // (no redeploy ability), so only Strategic Reserves / skip are playable for it.
  assert.deepEqual(redeploymentPhase.validate(ctx, s, offers[0] as Action).errors, ['Unit does not have a redeployment ability: R']);
  assert.equal(offers[1].description, "Razgit's Magik Map: Send Lootas to Strategic Reserves");
  assert.deepEqual(redeploymentPhase.availableActions(fam(1, false), s).map((a) => a.type), ['BEGIN_REDEPLOY', 'SKIP_REDEPLOY'], 'no Magik Map: no Strategic Reserves offer');
});

describe('fixed: Y2-5', () => {
  // SUPREME COMMANDER: "If this model is in your army, it must be your WARLORD" (space-marines
  // SPACE_MARINES_GENERIC.md:411). Godot offers DESIGNATE_WARLORD for every other CHARACTER and then refuses each
  // (GODOT DEFECT Y2-5); fixed: with a Supreme Commander in the army only that unit is offered.
  const smFormations = (fixed: boolean): { ctx: EngineContext; s: Obj; supreme: string } => {
    const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
    const army: Obj = loadArmyListDetailed(readFileSync(join(REPO_ROOT, '40k/armies', 'sm11e_codex_test.json'), 'utf8'), 1, { tables }, 'sm11e_codex_test').army;
    const ctx = smCtx({ registry: new PhaseRegistry([formationsPhase]), seeds: new SeedSource({ testModeSeed: 7 }), ...(fixed ? { settings: { godotDefects: godotDefectsWithout('Y2-5') } as never } : {}) });
    const s = baseState(Phase.FORMATIONS);
    for (const k of Object.keys(army.units ?? {})) {
      const u = structuredClone(army.units[k]);
      Object.assign(u, { id: k, owner: 1, status: UnitStatus.UNDEPLOYED, flags: {} });
      s.units[k] = u;
    }
    s.units.boyz_a = { id: 'boyz_a', owner: 2, status: UnitStatus.UNDEPLOYED, flags: {}, meta: { name: 'Boyz', keywords: ['INFANTRY', 'ORKS'], points: 90 }, models: [{ id: 'm1', alive: true, base_mm: 32, position: null }] };
    s.factions = { '1': structuredClone(army.faction ?? {}), '2': { name: 'Orks' } };
    startPhase(ctx, s);
    const supreme = Object.keys(s.units).find((k) => s.units[k].meta?.name === 'Roboute Guilliman')!;
    for (const k of Object.keys(s.units)) if (s.units[k].meta) s.units[k].meta.is_warlord = false;
    return { ctx, s, supreme };
  };
  const warlordOffers = (ctx: EngineContext, s: Obj): Obj[] => formationsPhase.availableActions(ctx, s).filter((a) => a.type === 'DESIGNATE_WARLORD');
  test('no Warlord yet: only the Supreme Commander is offered, and the offer validates', () => {
    const { ctx, s, supreme } = smFormations(true);
    const dw = warlordOffers(ctx, s);
    assert.deepEqual(dw.map((a) => a.unit_id), [supreme]);
    assert.equal(formationsPhase.validate(ctx, s, dw[0] as Action).valid, true);
  });
  test('the Supreme Commander already Warlord: no DESIGNATE_WARLORD offer at all', () => {
    const { ctx, s, supreme } = smFormations(true);
    s.units[supreme].meta.is_warlord = true;
    assert.deepEqual(warlordOffers(ctx, s), []);
    assertOffersValidate(ctx, formationsPhase, s, (o) => o.type === 'DESIGNATE_WARLORD');
  });
  test('faithful mode still offers the other CHARACTERs (Godot)', () => {
    const { ctx, s, supreme } = smFormations(false);
    s.units[supreme].meta.is_warlord = true;
    assert.ok(warlordOffers(ctx, s).length > 0);
  });
});

describe('fixed: Y2-4', () => {
  // Razgit's Magik Map is a 10th-edition Freebooter Krew enhancement, not 11e content (user decision, C1 source
  // check): its unit is not offered BEGIN_REDEPLOY (Godot offers one _validate_begin_redeploy always refuses).
  test('a Razgit unit gets Strategic Reserves / skip only, no redeploy offer', () => {
    const s = baseState(Phase.REDEPLOYMENT, { active_player: 1 });
    s.units = { R: { id: 'R', owner: 1, status: UnitStatus.DEPLOYED, flags: {}, meta: { name: 'Lootas', keywords: ['INFANTRY'], abilities: [] }, models: [{ id: 'm1', alive: true, base_mm: 32, position: { x: 100, y: 100 } }] } };
    s.phase_state = { redeploy: { current_redeploy_player: 1, redeploy_units_pending: { '1': ['R'], '2': [] }, redeploy_units_completed: [], active_redeploy: {} } };
    const ctx = makeCtx(redeploymentPhase, {
      settings: { godotDefects: godotDefectsWithout('Y2-4') },
      services: {
        ...DEFAULT_SERVICES,
        FactionAbilityManager: {
          ...DEFAULT_SERVICES.FactionAbilityManager,
          get_razgit_redeploys_remaining: () => 1,
          has_razgit_magik_map: () => true,
          is_razgit_redeploy_available: () => true,
          get_redeploy_enhancement_name: () => "Razgit's Magik Map",
        },
      },
    });
    const offers = assertOffersValidate(ctx, redeploymentPhase, s);
    assert.deepEqual(offers.map((a) => a.type), ['SEND_TO_STRATEGIC_RESERVES', 'SKIP_REDEPLOY']);
  });
});

test('scout: reserve Scouts get SCOUT_RESERVES_DEPLOY (template) + keep-in-reserves; END only when nothing is pending', () => {
  const ctx = makeCtx(scoutPhase);
  const s = baseState(Phase.SCOUT);
  s.units = { S: { id: 'S', owner: 1, status: UnitStatus.IN_RESERVES, flags: {}, meta: { name: 'Scouts', keywords: ['INFANTRY'], abilities: [{ name: 'Scouts 6"' }] }, models: [{ id: 'm1', alive: true, base_mm: 32, position: null }] } };
  s.phase_state = { scout: { current_scout_player: 1, scout_units_pending: { '1': [], '2': [] }, scout_reserve_units_pending: { '1': ['S'], '2': [] }, scout_units_completed: [], active_scout_moves: {} } };
  const offers = assertOffersValidate(ctx, scoutPhase, s);
  assert.deepEqual(offers.map((a) => a.type), ['SCOUT_RESERVES_DEPLOY', 'SKIP_SCOUT_MOVE']);
  assert.equal(offers[1].description, 'Keep Scouts in reserves');
  s.phase_state.scout.scout_reserve_units_pending['1'] = [];
  assert.deepEqual(scoutPhase.availableActions(ctx, s).map((a) => a.type), ['END_SCOUT_PHASE']);
});

test('deployment: PLACE_IN_RESERVES is never offered (DeploymentPhase.get_available_actions keeps it validate-only)', () => {
  const ctx = makeCtx(deploymentPhase);
  const s = baseState(Phase.DEPLOYMENT, { defender: 1 });
  s.units = { U: { id: 'U', owner: 1, status: UnitStatus.UNDEPLOYED, flags: {}, meta: { name: 'U', keywords: ['INFANTRY'], abilities: [] }, models: [{ id: 'm1', alive: true, base_mm: 32, position: null }] }, V: { id: 'V', owner: 2, status: UnitStatus.UNDEPLOYED, flags: {}, meta: { name: 'V', keywords: ['INFANTRY'], abilities: [] }, models: [{ id: 'm1', alive: true, base_mm: 32, position: null }] } };
  startPhase(ctx, s);
  const offers = assertOffersValidate(ctx, deploymentPhase, s);
  assert.deepEqual(offers.map((a) => a.type), ['DEPLOY_UNIT']);
});

test('first-turn roll-off: the handler carries FirstTurnRollOffPhase.get_available_actions', () => {
  const ctx = makeCtx(firstTurnRollOffPhase);
  const s = baseState(Phase.FIRST_TURN_ROLLOFF);
  startPhase(ctx, s);
  assert.deepEqual(assertOffersValidate(ctx, firstTurnRollOffPhase, s).map((a) => a.type), ['ROLL_OFF_FIRST_TURN']);
});

test('formations, SM codex: Thunderhawk Insertion / Cerebrex picks are offered, validate and apply (SM11E_FORMATION_GRANT)', () => {
  const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
  const army: Obj = loadArmyListDetailed(readFileSync(join(REPO_ROOT, '40k/armies', 'sm11e_codex_test.json'), 'utf8'), 1, { tables }, 'sm11e_codex_test').army;
  const ctx = smCtx({ registry: new PhaseRegistry([formationsPhase]), seeds: new SeedSource({ testModeSeed: 7 }) });
  const s = baseState(Phase.FORMATIONS);
  for (const k of Object.keys(army.units ?? {})) {
    const u = structuredClone(army.units[k]);
    Object.assign(u, { id: k, owner: 1, status: UnitStatus.UNDEPLOYED, flags: {} });
    s.units[k] = u;
  }
  s.units.boyz_a = { id: 'boyz_a', owner: 2, status: UnitStatus.UNDEPLOYED, flags: {}, meta: { name: 'Boyz', keywords: ['INFANTRY', 'ORKS'], points: 90 }, models: [{ id: 'm1', alive: true, base_mm: 32, position: null }] };
  s.factions = { '1': structuredClone(army.faction ?? {}), '2': { name: 'Orks' } };
  startPhase(ctx, s);
  const supreme = Object.keys(s.units).find((k) => s.units[k].meta?.name === 'Roboute Guilliman')!;
  for (const k of Object.keys(s.units)) if (s.units[k].meta) s.units[k].meta.is_warlord = k === supreme;
  const grants = (): Obj[] => formationsPhase.availableActions(ctx, s).filter((a) => a.type === 'SM11E_FORMATION_GRANT');
  // GODOT DEFECT Y2-5 (copied): every other CHARACTER is offered DESIGNATE_WARLORD although Supreme Commander
  // (Roboute Guilliman) must be the Warlord, and _validate_designate_warlord refuses each of them.
  const offers = assertOffersValidate(ctx, formationsPhase, s, (o) => o.type === 'DESIGNATE_WARLORD');
  const dw = offers.filter((o) => o.type === 'DESIGNATE_WARLORD');
  assert.ok(dw.length > 0);
  for (const o of dw) assert.deepEqual(formationsPhase.validate(ctx, s, o as Action).errors, ['Roboute Guilliman has Supreme Commander and must be your Warlord']);
  const g = grants();
  assert.ok(g.some((a) => a.holder_id === 'U_MARNEUS_CALGAR_A' && a.slug === 'thunderhawk_insertion' && a.unit_id === 'U_INTERCESSOR_SQUAD_A'), JSON.stringify(g.map((a) => a.description)));
  assert.ok(g.some((a) => a.holder_id === 'U_CAANOK_VAR_A' && a.slug === 'cerebrex_logic_engine'));
  assert.ok(!g.some((a) => a.unit_id === 'U_REDEMPTOR_DREADNOUGHT_A' && a.slug === 'thunderhawk_insertion'), 'GRAVIS/PHOBOS/TACTICUS only');
  assert.ok(offers.length > g.length);
  const pickTh = g.find((a) => a.slug === 'thunderhawk_insertion' && a.unit_id === 'U_INTERCESSOR_SQUAD_A')!;
  assert.match(String(pickTh.description), /^Thunderhawk Insertion: /);
  // process + apply (dispatch would also run the SM on_action_applied hooks, whose snare_detect is unported: 3.6).
  const r = formationsPhase.process(ctx, s, pickTh as Action, new Tx(s));
  assert.equal(r.success, true);
  applyStateChanges(s, (r as Obj).changes);
  assert.ok(setupQueries.unitHasDeepStrike(ctx, s, 'U_INTERCESSOR_SQUAD_A'), 'Thunderhawk Insertion: the picked unit has Deep Strike');
  assert.ok(!grants().some((a) => a.slug === 'thunderhawk_insertion'), 'used once: no further Thunderhawk offers');
  assert.equal(formationsPhase.validate(ctx, s, pickTh as Action).valid, false, 'a second pick is refused');
  assertOffersValidate(ctx, formationsPhase, s, (o) => o.type === 'DESIGNATE_WARLORD');
});

test('formations: SW11E_SPLIT_UNIT / SM11E_FORMATION_GRANT stay UnportedRuleError with no codex registering their hooks', () => {
  const ctx = makeCtx(formationsPhase);
  const s = baseState(Phase.FORMATIONS);
  s.units.a = { id: 'a', owner: 1, status: UnitStatus.UNDEPLOYED, flags: {}, meta: { name: 'a', keywords: ['INFANTRY'] }, models: [] };
  s.units.b = { id: 'b', owner: 1, status: UnitStatus.UNDEPLOYED, flags: {}, meta: { name: 'b', keywords: ['INFANTRY'] }, models: [] };
  startPhase(ctx, s);
  assert.throws(() => formationsPhase.validate(ctx, s, { type: 'SW11E_SPLIT_UNIT', unit_id: 'a', player: 1 }), UnportedRuleError);
  assert.throws(() => formationsPhase.validate(ctx, s, { type: 'SM11E_FORMATION_GRANT', holder_id: 'a', slug: 'x', unit_id: 'b', player: 1 }), UnportedRuleError);
  assert.ok(!formationsPhase.availableActions(ctx, s).some((a) => a.type === 'SW11E_SPLIT_UNIT' || a.type === 'SM11E_FORMATION_GRANT'), 'nothing offered');
});

test('deployment: get_undeployed_unit_names (player filter, same skip rules as _all_units_deployed)', () => {
  const s = baseState(Phase.DEPLOYMENT);
  const u = (id: string, owner: number, status: number, extra: Obj = {}): Obj => ({ id, owner, status, flags: {}, meta: { name: id, ...(extra.meta ?? {}) }, models: [], ...extra.unit });
  s.units = {
    A: u('A', 1, UnitStatus.UNDEPLOYED, { meta: { display_name: 'Alpha' } }),
    B: u('B', 2, UnitStatus.UNDEPLOYED),
    C: u('C', 1, UnitStatus.UNDEPLOYED, { unit: { embarked_in: 'T' } }),
    D: u('D', 1, UnitStatus.UNDEPLOYED, { unit: { attached_to: 'A' } }),
    E: u('E', 2, UnitStatus.IN_RESERVES),
    F: u('F', 2, UnitStatus.DEPLOYED),
  };
  assert.deepEqual(deploymentUndeployedUnitNames(s), ['Alpha', 'B']);
  assert.deepEqual(deploymentUndeployedUnitNames(s, 1), ['Alpha']);
  assert.deepEqual(deploymentUndeployedUnitNames(s, 2), ['B']);
  s.units.A.status = UnitStatus.DEPLOYED;
  s.units.B.status = UnitStatus.DEPLOYED;
  assert.deepEqual(deploymentUndeployedUnitNames(s), []);
});

test('formations: _get_declared_reserves_points / _count exported (declared reserves + attached riders)', () => {
  const ctx = makeCtx(formationsPhase);
  const s = baseState(Phase.FORMATIONS);
  const mk = (id: string, meta: Obj): Obj => ({ id, owner: 1, status: UnitStatus.UNDEPLOYED, flags: {}, meta: { name: id, keywords: ['INFANTRY'], ...meta }, models: [{ id: 'm1', alive: true, base_mm: 32, position: null }] });
  s.units = { a: mk('a', { points: 90 }), cap: mk('cap', { points: 80, keywords: ['CHARACTER', 'INFANTRY'], leader_data: { can_lead: ['INFANTRY'] } }), b: mk('b', { points: 600 }), c: mk('c', { points: 50 }), d: mk('d', { points: 50 }) };
  startPhase(ctx, s);
  assert.equal(declaredReservesPoints(ctx, s, 1), 0);
  assert.equal(dispatch(ctx, s, { type: 'DECLARE_LEADER_ATTACHMENT', character_id: 'cap', bodyguard_id: 'a', player: 1 }).success, true);
  assert.equal(dispatch(ctx, s, { type: 'DECLARE_RESERVES', unit_id: 'a', reserve_type: 'strategic_reserves', player: 1 }).success, true);
  assert.equal(declaredReservesPoints(ctx, s, 1), 170, 'the unit and its declared leader');
  assert.equal(declaredReservesCount(s, 1), 2);
});
