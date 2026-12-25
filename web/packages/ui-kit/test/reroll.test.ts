// CommandRerollDialog's FREE-ABILITY MODE (CommandRerollDialog.gd:13-55, :78-178) on a real state: g03's
// Ork advances during the WAAAGH! (human seat): the advance re-roll is the free Waaagh! re-roll —
// "<ability> — Free Re-roll - Player N", "Re-roll (Free)", "Keep Roll" — and costs no CP; the paid
// re-rolls of the same game keep the Command Re-roll texts. After a reload the state alone rebuilds the
// same prompt (pendingRequests -> movementRerollRequest).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { cloneValue, dispatch } from '@w40k/engine/core';
import type { Action } from '@w40k/engine/core';
import { engineContextFor, replaySegments } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { pendingRequests, requestFromEvent, requestFromResult } from '../src/prompt.ts';
import type { DecisionRequest } from '../src/prompt.ts';
import type { State } from '../src/model.ts';
import { loadSource } from './fixture.ts';

const G03 = fileURLToPath(new URL('../../engine/test/fixtures/replay/g03_cvo_disruption_vs_purge_the_foe_2_4003.json.gz', import.meta.url));

test('advance re-roll prompt: the Waaagh! free re-roll shows Godot\'s FREE-ABILITY texts and costs no CP; paid re-rolls keep the Command Re-roll texts', () => {
  const source = loadSource(G03);
  const hum = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  const caps = new Map<number, State>();
  replaySegments(source, Phase.MOVEMENT, { assistUnportedEntry: true, atHashPoint: (st, step) => void caps.set(step.step, cloneValue(st) as State) });
  let free = 0;
  let paid = 0;
  let reloads = 0;
  for (const [k, s0] of [...caps].sort((x, y) => x[0] - y[0])) {
    const a = source.steps[k + 1]?.action;
    if (a?.type !== 'BEGIN_ADVANCE') continue;
    const st = cloneValue(s0) as State;
    const r = dispatch(hum, st, a);
    if (!r.success || (r.result as State | undefined)?.awaiting_reroll !== true) continue;
    const req = requestFromResult(st, (r.action ?? a) as Action, r.result as State, hum) as DecisionRequest;
    const player = Number(req.player);
    const freeName = String(st.phase_state.movement._reroll_pending_data?.free_ability ?? '');
    // After a reload (the state alone, JSON round-trip): the same prompt comes back first, from phase_state.movement.
    const reloaded = JSON.parse(JSON.stringify(st)) as State;
    const again = pendingRequests(hum, reloaded)[0];
    assert.deepEqual(again, req, `reload rebuilds the advance re-roll prompt for ${String(a.actor_unit_id)}`);
    reloads++;
    // The decision_required event (live, or the room's open decision after a reload): the same prompt plus Godot's
    // roll context line (CommandRerollDialog context_text).
    const ev = (r.events ?? []).find((e) => e.type === 'decision_required' && (e as State).kind === 'command_reroll') as State;
    const text = String(ev.data.roll_context.context_text);
    assert.match(text, /^Advance roll: \d/);
    const fromEv = requestFromEvent(hum, reloaded, ev)!;
    assert.deepEqual({ ...fromEv, body: undefined }, { ...req, body: undefined }, 'requestFromEvent: the same CommandRerollDialog');
    assert.equal(fromEv.body, `${req.body}\n${text}`);
    // ev.data alone builds it when the offers do not cover it. TEST SETUP: the state with MovementPhase's pending
    // re-roll keys cleared, so only the event knows about the pause.
    const bare = cloneValue(reloaded) as State;
    bare.phase_state.movement._awaiting_reroll_decision = false;
    const fromData = requestFromEvent(hum, bare, ev)!;
    assert.deepEqual([fromData.dialog, fromData.title, fromData.options[0].action, fromData.decline!.action, fromData.dice?.[0]?.rolls.map((d) => d.value)], [req.dialog, req.title, req.options[0].action, req.decline!.action, req.dice?.[0]?.rolls.map((d) => d.value)]);
    if (freeName !== '') {
      assert.equal(req.title, `${freeName} — Free Re-roll - Player ${player}`);
      assert.match(req.body!, new RegExp(`^${freeName.toUpperCase()} — FREE RE-ROLL\\nUnit Ability — Free Re-roll\\n.+: FREE — costs no CP$`));
      assert.deepEqual([req.options[0].label, req.decline!.label], ['Re-roll (Free)', 'Keep Roll']);
      const cp = Number(st.players[String(player)].cp);
      const used = cloneValue(st) as State;
      assert.ok(dispatch(hum, used, req.options[0].action).success, 'Re-roll (Free) accepted');
      assert.equal(Number(used.players[String(player)].cp), cp, 'the free re-roll costs no CP');
      assert.ok(dispatch(hum, cloneValue(st) as State, req.decline!.action).success, 'Keep Roll accepted');
      free++;
    } else {
      assert.equal(req.title, 'Command Re-roll');
      assert.equal(req.options[0].label, 'Use Command Re-roll (1 CP)');
      paid++;
    }
  }
  assert.ok(free >= 10 && paid >= 1, `${free} free, ${paid} paid advance re-rolls`);
  assert.equal(reloads, free + paid, 'every pause rebuilt from the state');
});
