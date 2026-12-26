// Y6-8 fixed mode: VIGIL UNENDING (Custodes RULES.md:120, "-1 D ... until that enemy unit has attacked") and IN AURAMITE
// CLAD (:157, "-1 AP ... until that enemy unit has attacked") end when that enemy unit has attacked. GODOT DEFECT Y6-8
// (copied): CustodesCodexShooting.on_unit_has_attacked erases the markers in place when the attacker's fight ends, but
// the window USE's diffs are applied again after the resumed attack (BasePhase.gd:901-911, 938-940), so both outlive the
// attack and every later attacker in the phase still gets -1 D / -1 AP. The fix also returns the erase in the action's
// changes (phases/fight/flow.ts finishFightActivation).
//
// The three Godot goldens of fight-custodes-godot-goldens.test.ts (export_fight_custodes_goldens.gd, save
// cus11e_c5_active): Meganobz is selected to fight, the Custodes player answers the window with the stratagem against it
// (step 7, the USE resumes Meganobz's attacks inside the same action). Faithful: the marker is still there after step 7
// (the golden, byte-identical, and fight-custodes-godot-goldens.test.ts replays it). Fixed: it is gone, and a later
// attacker's AP / damage against the unit is unmodified.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { applyStateChanges, bumpStateEpoch, dispatch, enterPipeline, exitPipeline, PhaseRegistry, runDeferredCompletions, startPhase, trackState, transitionToPhase, Tx } from '../src/core/index.ts';
import type { Action, EngineContext, PhaseHandler, State } from '../src/core/index.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { PORTED_PHASE_HANDLERS } from '../src/replay/registry.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Phase } from '../src/state/schema.ts';
import { loadAllFactionStratagemsDiffs } from '../src/stratagems/index.ts';
import { godotDefectsWithout, GODOT_FAITHFUL } from '../src/engine/defects.ts';
import type { GodotDefectId } from '../src/engine/defects.ts';
import { modifyAp } from '../src/codex/custodes/stratagems/shooting.ts';

type Obj = { [k: string]: any };
const PX = 40.0;
const HOLD = 'test_no_phase_advance';
const SAVES = new URL('../../../../40k/tests/saves/', import.meta.url);
const FIXTURE = fileURLToPath(new URL('./fixtures/godot-fight-custodes-goldens.json.gz', import.meta.url));

function untag(v: unknown): any {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(untag);
  const o = v as Obj;
  if (o._type === 'Vector2') return { x: o.x, y: o.y };
  const out: Obj = {};
  for (const k of Object.keys(o)) out[k] = untag(o[k]);
  return out;
}
const CASES = (untag(JSON.parse(gunzipSync(readFileSync(FIXTURE)).toString('utf8'))) as Obj).cases as Obj[];

function heldRegistry(): PhaseRegistry {
  return new PhaseRegistry(PORTED_PHASE_HANDLERS.map((h): PhaseHandler => (h.phase !== Phase.FIGHT ? h : { ...h, completionHold: (c, s, tx) => h.completionHold?.(c, s, tx) ?? HOLD })));
}

/** The golden case's game up to and including step `upTo`, with the given defect set (the golden harness's setup). */
function playTo(c: Obj, upTo: number, defects: ReadonlySet<GodotDefectId>): { ctx: EngineContext; state: State } {
  const r = loadSave(readFileSync(fileURLToPath(new URL(`${String(c.fixture)}.w40ksave`, SAVES))), { codec: nodeGzipCodec });
  assert.ok(r.ok);
  const state = r.state as State;
  const ctx = engineContextFor({ initialState: state }, {
    registry: heldRegistry(),
    seats: { isAi: () => false, networked: false },
    seeds: new SeedSource({ testModeSeed: Number(c.test_seed), counter: 0 }),
    settings: { autoAllocateWounds: true, godotDefects: defects },
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  });
  const s = state as Obj;
  s.stratagem_manager = { ...(s.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
  s.players['1'].cp = 6;
  s.players['2'].cp = 6;
  s.meta.phase = Phase.COMMAND;
  startPhase(ctx, state);
  // export_fight_custodes_goldens.gd _apply_prep: these three cases use detachments, place and flags only.
  const prep = c.prep as Obj;
  assert.deepEqual(Object.keys(prep).sort(), ['detachments', 'flags', 'place']);
  for (const [p, det] of Object.entries<string>(prep.detachments)) {
    s.factions[p].detachment = det;
    applyStateChanges(state, loadAllFactionStratagemsDiffs(ctx, state));
  }
  for (const [uid, spec] of Object.entries<Obj>(prep.place)) {
    const models: Obj[] = s.units[uid].models ?? [];
    const n = spec.n ?? models.length;
    for (let i = 0; i < models.length; i++) if (i < n) models[i].position = { x: (Number(spec.x) + i * Number(spec.dx ?? 1.0)) * PX, y: (Number(spec.y) + i * Number(spec.dy ?? 0.0)) * PX };
  }
  for (const [uid, f] of Object.entries<Obj>(prep.flags)) s.units[uid].flags = Object.assign(s.units[uid].flags ?? {}, structuredClone(f));
  bumpStateEpoch(state);
  enterPipeline(state);
  try {
    trackState(state);
    const tx = new Tx(state);
    transitionToPhase(ctx, state, tx, Phase.FIGHT);
    runDeferredCompletions(ctx, state, tx);
  } finally {
    exitPipeline(state);
  }
  for (const step of (c.steps as Obj[]).slice(0, upTo + 1)) {
    const res = dispatch(ctx, state, structuredClone(step.action) as Action);
    assert.equal(res.success, step.success, `${String(c.name)} ${String(step.action.type)}: ${JSON.stringify(res.error ?? res.errors)}`);
  }
  return { ctx, state };
}

const CASE_SPECS = [
  { name: 'vigil_unending', unit: 'U_ALLARUS_CUSTODIANS_A', flag: 'cus11e_vigil_unending', stratagem: 'vigil_unending' },
  { name: 'in_auramite_clad_gott', unit: 'U_CUSTODIAN_GUARD_A', flag: 'cus11e_in_auramite_clad', stratagem: 'in_auramite_clad' },
  { name: 'in_auramite_clad_ec', unit: 'U_CUSTODIAN_GUARD_A', flag: 'cus11e_in_auramite_clad', stratagem: 'in_auramite_clad' },
];

for (const spec of CASE_SPECS) {
  const c = CASES.find((x) => x.name === spec.name)!;
  const useAt = (c.steps as Obj[]).findIndex((s) => s.action.type === 'USE_WINDOW_STRATAGEM' && String(s.action.stratagem_id).includes(spec.stratagem) && s.success);

  test(`Y6-8 faithful: ${spec.name}, the marker outlives the attack (Godot's golden at step ${useAt})`, () => {
    assert.ok(useAt > 0, 'the golden uses the stratagem');
    const goldenFlags = (c.steps as Obj[])[useAt].digest.units[spec.unit].flags as Obj;
    assert.ok(Object.hasOwn(goldenFlags, spec.flag), 'Godot keeps the marker after the attacker has attacked');
    const { state } = playTo(c, useAt, GODOT_FAITHFUL);
    const flags = (state as Obj).units[spec.unit].flags as Obj;
    assert.deepEqual(flags[spec.flag], goldenFlags[spec.flag]);
    // the attacker has attacked within the USE action (its fight activation finished)
    assert.ok(((state as Obj).phase_state.fight.units_that_fought as string[]).includes('U_MEGANOBZ_A'));
  });

  test(`Y6-8 fixed: ${spec.name}, the marker ends when its enemy unit has attacked; a later attacker gets no -1 AP / -1 D`, () => {
    const faithful = playTo(c, useAt, GODOT_FAITHFUL);
    const fixed = playTo(c, useAt, godotDefectsWithout('Y6-8'));
    const S = fixed.state as Obj;
    assert.ok((S.phase_state.fight.units_that_fought as string[]).includes('U_MEGANOBZ_A'), 'Meganobz has attacked');
    const flags = S.units[spec.unit].flags as Obj;
    assert.ok(!Object.hasOwn(flags, spec.flag), `${spec.flag} gone after U_MEGANOBZ_A has attacked (flags ${JSON.stringify(Object.keys(flags))})`);
    const target = S.units[spec.unit] as Obj;
    const ftarget = (faithful.state as Obj).units[spec.unit] as Obj;
    if (spec.flag === 'cus11e_in_auramite_clad') {
      // a later attacker's AP -1 against the unit: unmodified now (faithful: IN AURAMITE CLAD still makes it 0)
      assert.equal(modifyAp({ ctx: fixed.ctx, state: fixed.state } as never, -1, target), -1);
      assert.equal(modifyAp({ ctx: faithful.ctx, state: faithful.state } as never, -1, ftarget), 0);
    } else {
      // VIGIL UNENDING's -1 D is handed back (effect_minus_damage: the marker's prev, 0 here)
      assert.ok(!Object.hasOwn(flags, 'effect_minus_damage'), `no -1 D left (${JSON.stringify(flags.effect_minus_damage)})`);
      assert.equal(Number((ftarget.flags as Obj).effect_minus_damage ?? 0), 1, 'faithful: the -1 D is still on');
    }
  });
}
