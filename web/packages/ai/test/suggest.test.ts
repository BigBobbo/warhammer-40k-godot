// The AI SUGGESTION path (src/suggest.ts, the K card): a suggestion is a pure preview, and it is
// the decision the AI itself takes next.
//   - no side effects: the game state (hash and full JSON), the AI's random stream position and
//     every planning cache (_snapshot_planning_state's fields) are equal before and after;
//   - asked twice, it answers the same decision (GODOT DEFECT AI4-SUGGEST-ALTS: _shooting_alternatives
//     is not in _snapshot_planning_state, so a Shooting suggestion consumes the per-weapon
//     alternatives stash and the next answer's decision records lack them; the decision itself is
//     the same — records are compared outside SHOOTING only);
//   - for the seeded live AI the preview copies the generator and the caches are restored, so the
//     suggestion is decide()'s answer: the AI's next decision equals it (minus the suggestion-only
//     additions _ai_unit_order and the rule_based record);
//   - acceptSuggestion runs it for a human seat through the driver (deployment and movement).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext, stateHash } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { AiDriver } from '../src/driver/loop.ts';
import { AiWindowDecider } from '../src/reactive/window-decider.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { snapshotPlanningState } from '../src/memory.ts';
import { ACCEPT_FLAG, acceptDriverFor, acceptSuggestion, requestDriverSuggestion } from '../src/suggest.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state dicts

const bundle = readBundle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz');
const source = fromBundle(bundle, 'cf_g01');
const data = loadAiData();
const loadout = nodeLoadoutContext();

function game(isAi: (p: number) => boolean = () => true) {
  const state = cloneValue(source.initialState) as State;
  const engine = engineContextFor(source);
  const mem = seededAiMemory(data, Number(bundle.seed.ai_seed));
  engine.windowDecider = new AiWindowDecider({ mem, data, abilityEffects: ABILITY_EFFECTS, loadout, engine });
  const decisions: Dict[] = [];
  const drv = new AiDriver({ engine, state, mem, data, abilityEffects: ABILITY_EFFECTS, loadout, isAi, onDecision: (_p, d) => decisions.push(d) });
  drv.start();
  return { drv, state, mem, decisions };
}

const strip = (d: Dict): Dict => {
  const o = cloneValue(d) as Dict;
  for (const k of ['player', '_ai_unit_order', '_ai_thinking_steps', '_ai_thinking_context', '_ai_decision_records']) delete o[k];
  return o;
};
const scoredRecords = (d: Dict): unknown[] => ((d._ai_decision_records ?? []) as Dict[]).filter((r) => r.decision_type !== 'rule_based');

test('suggestions are pure previews and equal the AI\'s next decision, in every battle phase of a game', () => {
  const { drv, state, mem, decisions } = game();
  const seen = new Map<number, number>();
  let compared = 0;
  let unitOrders = 0;
  for (let i = 0; i < 2500 && !drv.gameOver() && [Phase.DEPLOYMENT, Phase.MOVEMENT, Phase.SHOOTING, Phase.CHARGE, Phase.FIGHT].some((p) => (seen.get(p) ?? 0) < 3); i++) {
    const phase = Number(state.meta?.phase);
    const clean = drv.deferred.length === 0 && (seen.get(phase) ?? 0) < 3 && i % 3 === 0;
    if (clean) {
      const before = { hash: stateHash(state), json: JSON.stringify(state), rng: `${String(mem.rng.gen?.seed)}|${String(mem.rng.gen?.state)}`, plan: JSON.stringify(snapshotPlanningState(mem)) };
      const s1 = requestDriverSuggestion(drv);
      const s2 = requestDriverSuggestion(drv);
      assert.equal(stateHash(state), before.hash, `phase ${phase}: state hash unchanged`);
      assert.equal(JSON.stringify(state), before.json, `phase ${phase}: state unchanged`);
      assert.equal(`${String(mem.rng.gen?.seed)}|${String(mem.rng.gen?.state)}`, before.rng, `phase ${phase}: AI random stream untouched`);
      assert.equal(JSON.stringify(snapshotPlanningState(mem)), before.plan, `phase ${phase}: planning caches restored`);
      assert.deepEqual(strip(s2.decision), strip(s1.decision), `phase ${phase}: same decision when asked again`);
      assert.deepEqual(s2.meta, s1.meta);
      if (phase !== Phase.SHOOTING) assert.deepEqual(s2, s1, `phase ${phase}: same answer when asked again`);
      if (s1.decision._ai_unit_order !== undefined) unitOrders += 1;
      const n = decisions.length;
      drv.step();
      const next = decisions[n];
      if (next !== undefined && Number(s1.meta.player) === Number(next.player) && !s1.meta.window) {
        assert.deepEqual(strip(next), strip(s1.decision), `phase ${phase}: the AI's next decision is the suggestion`);
        if (phase !== Phase.SHOOTING) assert.deepEqual(scoredRecords(next), scoredRecords(s1.decision), `phase ${phase}: same scored records`);
        compared += 1;
        seen.set(phase, (seen.get(phase) ?? 0) + 1);
      }
      continue;
    }
    drv.step();
  }
  console.log(`suggestions compared with the AI's next decision: ${compared} ${JSON.stringify(Object.fromEntries(seen))}; with a UNIT-ORDER note: ${unitOrders}`);
  for (const p of [Phase.DEPLOYMENT, Phase.MOVEMENT, Phase.SHOOTING, Phase.CHARGE]) assert.ok((seen.get(p) ?? 0) >= 1, `phase ${p} compared`);
  assert.ok(unitOrders > 0, 'some suggestions carry the UNIT-ORDER note');
});

test('acceptSuggestion carries the suggestion out for a human seat (deployment, then a movement plan)', () => {
  const { drv, state } = game((p) => p === 2);
  const human = acceptDriverFor(drv, { isAi: (p) => p === 2 });
  let deployed = 0;
  let moved = 0;
  const planned: string[] = [];
  const movedCount = (): number => planned.filter((u) => (state.units as Dict)[u]?.flags?.moved === true).length;
  for (let i = 0; i < 3000 && !drv.gameOver() && moved === 0; i++) {
    moved = movedCount();
    const phase = Number(state.meta?.phase);
    const active = Number(state.meta?.active_player);
    if (active === 1 && (phase === Phase.DEPLOYMENT || phase === Phase.MOVEMENT) && drv.deferred.length === 0) {
      const s = requestDriverSuggestion(drv);
      const t = String(s.decision.type ?? '');
      if (Number(s.meta.player) === 1 && (t === 'DEPLOY_UNIT' || t.startsWith('BEGIN_'))) {
        const r = acceptSuggestion(human, s.decision, s.meta);
        assert.equal(r.success, true, `${t}: ${String(r.error ?? '')}`);
        if (t === 'DEPLOY_UNIT') deployed += 1;
        // an Advance waits for the human's Command Re-roll answer, then the plan is staged (unit_move_begun)
        else if (s.decision._ai_model_destinations !== undefined) planned.push(String(s.decision.actor_unit_id));
        if (r.deferred === true) {
          // the human answers the Command Re-roll dialog (keeps the roll); the move then exists
          // (unit_move_begun) and the parked plan (_pending_advance_moves) is staged
          const uid = String(s.decision.actor_unit_id);
          const r2 = drv.submit({ type: 'DECLINE_COMMAND_REROLL', actor_unit_id: uid, player: 1 });
          assert.equal(r2.success, true, `DECLINE_COMMAND_REROLL: ${String(r2.error ?? '')}`);
          for (let k = 0; k < 5 && drv.deferred.length > 0; k++) drv.step();
        }
        continue;
      }
    }
    const out = drv.step();
    if (out === 'idle') {
      // the human's other steps (END_* / confirmations): what the AI would do for them; the
      // roll-offs (the AI stays out of them with a human seat): the dialog's roll / choice
      const s = requestDriverSuggestion(drv);
      if (Number(s.meta.player) === 1 && acceptSuggestion(human, s.decision, s.meta).success) continue;
      if (phase === Phase.ROLL_OFF || phase === Phase.FIRST_TURN_ROLLOFF) {
        const a = drv.available()[0];
        if (a !== undefined && drv.submit({ ...a, player: Number(a.player ?? active) }).success) continue;
      }
      console.log(`accept loop stopped at step ${i}, phase ${phase}: ${String(s.decision.type ?? '-')} P${String(s.meta.player)} ${String(s.meta.empty_reason ?? '')}`);
      break;
    }
  }
  assert.ok(deployed > 0, 'deployments accepted');
  assert.ok(movedCount() > 0, `a movement plan accepted, staged and confirmed (${planned.join(', ')})`);
  // the AI seat's own decisions are not accepted for it
  const s = requestDriverSuggestion(drv);
  const r = acceptSuggestion(acceptDriverFor(drv, { isAi: () => true }), s.decision, s.meta);
  assert.equal(r.success, false);
  assert.match(String(r.error), /belongs to the AI|no suggestion|Nobody/);
  assert.equal(ACCEPT_FLAG, '_accepted_suggestion');
});
