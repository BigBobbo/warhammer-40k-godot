// ConsolidateDialog's mode picker in the web prompt (ConsolidateDialog._build_mode_picker; Z5's
// cus11e_enh_unstoppable_destroyer row): when the phase offers a free choice of 12.08 consolidation mode
// (Codex: Adeptus Custodes UNSTOPPABLE DESTROYER, WP-C46), the Consolidate prompt offers one move per mode,
// the CONSOLIDATE carries chosen_mode (+ chosen_objective in Objective mode), and the reach is the unit's
// consolidation distance (4"). State: the Godot-run G-FIGHT-CUS case unstoppable_destroyer_consolidate
// (engine test fixtures), replayed to the step before Godot's CONSOLIDATE {chosen_mode: 'objective'}.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { applyStateChanges, bumpStateEpoch, cloneValue, dispatch, enterPipeline, exitPipeline, runDeferredCompletions, startPhase, trackState, transitionToPhase, Tx } from '@w40k/engine/core';
import type { Action, EngineContext } from '@w40k/engine/core';
import { engineContextFor } from '@w40k/engine/replay';
import { SeedSource } from '@w40k/engine/rng';
import { loadSave, Phase } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { loadAllFactionStratagemsDiffs } from '@w40k/engine/stratagems';
import { consolidateRequest, fightStepTags } from '../src/forms.ts';
import type { State } from '../src/model.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- golden JSON
const PX = 40.0;
const GOLDENS = JSON.parse(gunzipSync(readFileSync(new URL('../../engine/test/fixtures/godot-fight-custodes-goldens.json.gz', import.meta.url))).toString('utf8')) as Obj;
const CASE = (GOLDENS.cases as Obj[]).find((c) => c.name === 'unstoppable_destroyer_consolidate')!;
const U = 'U_CUSTODIAN_GUARD_A';

/** The case's game (export_fight_custodes_goldens.gd: usage reset, 6 CP, COMMAND entry, its prep, FIGHT entry) up to its CONSOLIDATE. */
function atConsolidate(): { ctx: EngineContext; state: State; godot: Obj } {
  const r = loadSave(readFileSync(new URL(`../../../../40k/tests/saves/${String(CASE.fixture)}.w40ksave`, import.meta.url)), { codec: nodeGzipCodec });
  assert.ok(r.ok);
  const state = r.state as State;
  const ctx = engineContextFor({ initialState: state }, { seats: { isAi: () => false, networked: false }, seeds: new SeedSource({ testModeSeed: Number(CASE.test_seed), counter: 0 }), settings: { autoAllocateWounds: true }, logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } });
  const s = state as Obj;
  s.stratagem_manager = { ...(s.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
  s.players['1'].cp = 6;
  s.players['2'].cp = 6;
  s.meta.phase = Phase.COMMAND;
  startPhase(ctx, state);
  const prep = CASE.prep as Obj;
  for (const [p, det] of Object.entries<string>(prep.detachments ?? {})) {
    s.factions[p].detachment = det;
    applyStateChanges(state, loadAllFactionStratagemsDiffs(ctx, state));
  }
  for (const [uid, spec] of Object.entries<Obj>(prep.place ?? {})) (s.units[uid].models as Obj[]).forEach((m, i) => void (m.position = { x: (spec.x + i * (spec.dx ?? 1)) * PX, y: (spec.y + i * (spec.dy ?? 0)) * PX }));
  for (const [uid, n] of Object.entries<number>(prep.alive ?? {})) (s.units[uid].models as Obj[]).forEach((m, i) => { if (i >= n) { m.alive = false; m.current_wounds = 0; } });
  for (const [uid, w] of Object.entries<number>(prep.wounds ?? {})) for (const m of s.units[uid].models as Obj[]) if (m.alive !== false) m.current_wounds = w;
  for (const [uid, names] of Object.entries<string[]>(prep.enhancements ?? {})) s.units[uid].meta.enhancements = [...(s.units[uid].meta.enhancements ?? []), ...names];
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
  const steps = CASE.steps as Obj[];
  const k = steps.findIndex((st) => st.action.type === 'CONSOLIDATE');
  for (const st of steps.slice(0, k)) {
    const res = dispatch(ctx, state, structuredClone(st.action) as Action);
    assert.ok(res.success, `${String(st.action.type)}: ${JSON.stringify(res.error ?? res.errors)}`);
  }
  return { ctx, state, godot: steps[k].action };
}

test('Consolidate prompt, UNSTOPPABLE DESTROYER: one move per available 12.08 mode, chosen_mode on the CONSOLIDATE, 4" reach', () => {
  const { ctx, state, godot } = atConsolidate();
  assert.equal(godot.chosen_mode, 'objective', "Godot's dialog picked Objective Consolidation");
  const req = consolidateRequest(state, U, ctx)!;
  assert.ok(req);
  assert.match(String(req.body), /^Unstoppable Destroyer — mode:/);
  // ConsolidateDialog: "<Mode> Consolidation" per mode, Objective mode once per objective of its context
  assert.deepEqual(req.options.map((o) => [o.id, o.action.chosen_mode, o.action.chosen_objective ?? null]), [
    ['mode:ongoing', 'ongoing', null],
    ['mode:engaging', 'engaging', null],
    ['mode:objective:obj_center', 'objective', 'obj_center'],
  ]);
  assert.match(req.options[2].label, /^Objective Consolidation: .* onto CENTER/);
  for (const o of req.options) {
    assert.equal(o.board?.kind, 'consolidate');
    assert.equal(o.board?.maxInches, 4, 'UNSTOPPABLE DESTROYER: 4" (FightController._fight_move_base_cap)');
  }
  // Godot's own objective move, drafted on the Objective option: legal, and the action is Godot's
  const obj = req.options[2].board!;
  const moves = Object.fromEntries(Object.entries<Obj>(godot.movements).map(([key, v]) => [key, { x: Number(v.x), y: Number(v.y) }]));
  assert.equal(obj.validate(moves).valid, true, JSON.stringify(obj.validate(moves).errors));
  const sent = obj.action(moves) as Obj;
  assert.deepEqual([sent.type, sent.unit_id, sent.chosen_mode, sent.chosen_objective], ['CONSOLIDATE', U, 'objective', 'obj_center']);
  assert.ok(dispatch(ctx, cloneValue(state) as State, sent as Action).success);
  // the same move under the default (Ongoing) option is refused (12.08: end closer to the closest enemy)
  assert.equal(req.options[0].board!.validate(moves).valid, false);
});

test('fightStepTags at the Consolidate step: the unit\'s 12.08 mode tag (_populate_consolidation_step_panel) and the waiting note', () => {
  const { ctx, state } = atConsolidate();
  const t = fightStepTags(ctx, state, 'CONSOLIDATE', [U]);
  assert.match(t.tags[U] ?? '', /^(Ongoing|Engaging|Objective( \(.+\))?|No move possible)$/, JSON.stringify(t.tags));
  assert.equal(t.waiting?.(1), 'Waiting for Player 1 to finish their consolidation moves...');
});
