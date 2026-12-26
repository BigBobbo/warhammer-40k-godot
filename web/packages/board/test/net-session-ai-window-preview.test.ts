// NetBoardSession's preview / trial contexts and an AI seat's stratagem window (wave 12, Y3's human-game --active g70,
// Orks human P1 vs Custodes AI P2: page-1 error "UnportedRuleError: AIDecisionMaker.decide_window_stratagem (set
// ctx.windowDecider) — fight_phase_start for P2"). Since the isAi option (60d141d83) the client's contexts know the AI
// seat, so a trial that crosses into the Fight phase (the human's END_CHARGE through BoardUI.runAll -> dispatchAll ->
// trial) opens the AI's fight_phase_start window (Custodes' Ka'tah offers) and asks ctx.windowDecider, which those
// contexts did not have: the engine threw and the human's End Charge never reached the room. The client never decides
// the AI's windows (the room's AI seat does; its result carries the choice), so a preview answers them with no use.
// Fixture: g70 replayed with the AI to the end of P1's round-3 Charge phase (P1 human, P2 AI).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { NetBoardSession } from '../src/index.ts';
import type { Dict } from '../src/flows.ts';
import { engineTables } from './support/cf-g01.ts';

const STATE = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/g70-p1-charge-end-r3.json.gz', import.meta.url))).toString()) as Dict;

function session(isAi?: (p: number) => boolean): NetBoardSession {
  const client = { state: structuredClone(STATE), decisions: new Map<string, never>(), submit() {}, decide() {} };
  return new NetBoardSession(client, engineTables(), 1, isAi === undefined ? {} : { isAi });
}

test('the fixture: P1 (human) in its Charge phase, round 3; P2 is Custodes', () => {
  assert.deepEqual([Number(STATE.meta.battle_round), Number(STATE.meta.phase), Number(STATE.meta.active_player)], [3, 9, 1]);
  assert.ok(Object.values(STATE.units as Dict).some((u) => Number((u as Dict).owner) === 2 && /custodes/i.test(JSON.stringify((u as Dict).meta?.keywords ?? []))));
});

test('trial of the human\'s END_CHARGE with the AI seat known: the AI\'s fight_phase_start window is answered in the preview (no UnportedRuleError)', () => {
  const net = session((p) => p === 2);
  let t: ReturnType<NetBoardSession['trialState']> | undefined;
  assert.doesNotThrow(() => { t = net.trialState([{ type: 'END_CHARGE', player: 1 }]); });
  assert.equal(t!.verdict.valid, true, t!.verdict.reason);
  assert.equal(Number(t!.state.meta.phase), 10, 'the trial reached the Fight phase');
  assert.equal(net.trial([{ type: 'END_CHARGE', player: 1 }]).valid, true);
});

test('dispatchAll (BoardUI.runAll) of END_CHARGE sends it to the room', () => {
  const sent: Dict[] = [];
  const client = { state: structuredClone(STATE), decisions: new Map<string, never>(), submit(a: Dict) { sent.push(a); }, decide() {} };
  const net = new NetBoardSession(client, engineTables(), 1, { isAi: (p) => p === 2 });
  const v = net.dispatchAll([{ type: 'END_CHARGE', player: 1 }]);
  assert.equal(v.valid, true, v.reason);
  assert.deepEqual(sent.map((a) => a.type), ['END_CHARGE']);
});

test('two humans (no AI seat): unchanged — no AI window to answer, the trial reaches the Fight phase', () => {
  const t = session().trialState([{ type: 'END_CHARGE', player: 1 }]);
  assert.equal(t.verdict.valid, true, t.verdict.reason);
});
