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

test('mode switch keeps the drafted models still legal under the new mode, reverts the illegal ones (FightController.set_consolidate_mode_11e, sweep row 58)', async () => {
  const { Window } = await import('happy-dom');
  const { mountPrompt } = await import('../src/prompt.ts');
  const { checkConsolidationModelMove, consolidationContext } = await import('@w40k/engine/phases/fight');
  const { ctx, state, godot } = atConsolidate();
  const req = consolidateRequest(state, U, ctx)!;
  const objective = req.options.find((o) => o.id.startsWith('mode:objective'))!;
  const ongoing = req.options.find((o) => o.id === 'mode:ongoing')!;
  // Godot's objective moves (illegal under Ongoing as a whole) ...
  const draft = Object.fromEntries(Object.entries<Obj>(godot.movements).map(([key, v]) => [key, { x: Number(v.x), y: Number(v.y) }]));
  // ... with one model stepped 0.5" toward the closest enemy model instead (a move Ongoing allows)
  const units = (state as Obj).units as Obj;
  const me = units[U];
  // (Godot moved every model: one of them gets the enemy-ward step instead)
  const idx = (me.models as Obj[]).findIndex((m) => m.alive !== false && m.position);
  const m0 = (me.models as Obj[])[idx];
  let best: { x: number; y: number; d: number } | null = null;
  for (const u of Object.values<Obj>(units)) {
    if (u.owner === me.owner) continue;
    for (const e of (u.models ?? []) as Obj[]) {
      if (e.alive === false || !e.position) continue;
      const d = Math.hypot(e.position.x - m0.position.x, e.position.y - m0.position.y);
      if (best === null || d < best.d) best = { x: e.position.x, y: e.position.y, d };
    }
  }
  const step = { x: m0.position.x + ((best!.x - m0.position.x) / best!.d) * 0.5 * PX, y: m0.position.y + ((best!.y - m0.position.y) / best!.d) * 0.5 * PX };
  const mixed = { ...draft, [String(idx)]: step };
  // the engine's per-model verdicts under Ongoing
  const cOngoing = consolidationContext(ctx, state, U, '', 'ongoing');
  const legal = Object.keys(mixed).filter((k) => checkConsolidationModelMove(ctx, state as never, U, k, mixed[k], cOngoing).allowed);
  const illegal = Object.keys(mixed).filter((k) => !legal.includes(k));
  assert.ok(legal.includes(String(idx)), `the step toward the enemy is legal under Ongoing (${legal})`);
  assert.ok(illegal.length > 0, 'some of Godot\'s objective moves are illegal under Ongoing');
  // through the prompt: draft on Objective, switch to Ongoing -> the board gets only the legal models
  const win = new Window({ width: 1200, height: 900 });
  const host = win.document.createElement('div');
  win.document.body.appendChild(host);
  const shown: Obj[] = [];
  const p = mountPrompt(host as unknown as HTMLElement, { ctx, state, viewer: req.player }, { onMoveDraft: (d) => shown.push(d) }, req);
  const btn = (id: string) => p.el.querySelector(`[data-uk-board="${req.options.findIndex((o) => o.id === id)}"]`) as unknown as HTMLElement;
  btn(objective.id).click();
  p.setDraft(mixed);
  btn(ongoing.id).click();
  assert.equal(p.boardMove(), ongoing.board);
  assert.deepEqual(Object.keys(shown[shown.length - 1]).sort(), [...legal].sort(), 'kept = the legal models');
  for (const k of illegal) assert.ok(!(k in shown[shown.length - 1]), `${k} reverted`);
  // a switch with nothing drafted shows nothing
  const shown2: Obj[] = [];
  const p2 = mountPrompt(host as unknown as HTMLElement, { ctx, state, viewer: req.player }, { onMoveDraft: (d) => shown2.push(d) }, req);
  (p2.el.querySelector(`[data-uk-board="${req.options.findIndex((o) => o.id === objective.id)}"]`) as unknown as HTMLElement).click();
  (p2.el.querySelector(`[data-uk-board="${req.options.findIndex((o) => o.id === ongoing.id)}"]`) as unknown as HTMLElement).click();
  assert.equal(shown2.length, 0);
  p.destroy();
  p2.destroy();
});

test('fightStepTags at the Consolidate step: the unit\'s 12.08 mode tag (_populate_consolidation_step_panel) and the waiting note', () => {
  const { ctx, state } = atConsolidate();
  const t = fightStepTags(ctx, state, 'CONSOLIDATE', [U]);
  assert.match(t.tags[U] ?? '', /^(Ongoing|Engaging|Objective( \(.+\))?|No move possible)$/, JSON.stringify(t.tags));
  assert.equal(t.waiting?.(1), 'Waiting for Player 1 to finish their consolidation moves...');
});
