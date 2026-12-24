// AI4-SUPREME (= R1-7) as whole games: a FORMATIONS-start AI-vs-AI game (PlanSimulator's start, plan-sim-start.ts)
// with a Supreme Commander on either side, played by the Node benchmark runner. As a new game (plan-sim-start stamps
// this build's fixes with rulesProfileChange(), as the web app's new games do) it gets through Formations and Deployment into round 2; Godot-faithful it reproduces R1's
// recordings g189-g191: CONFIRM_FORMATIONS refused ("... has Supreme Commander and must be your Warlord") until
// the step cap, never leaving Formations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FIXED_DEFECT_IDS } from '@w40k/engine/engine';
import { serializeGameState } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { findSupremeCommanderUnit } from '@w40k/engine/phases/setup';
import { buildPlanSimStart } from '../ai-lab/plan-sim-start.ts';
import { parseBenchArgs, playBenchGame } from '../ai-lab/bench.ts';

const dir = mkdtempSync(join(tmpdir(), 'supreme-'));

function play(army1, army2, fixed) {
  const s = buildPlanSimStart({ army1, army2, layout: 'take_and_hold_mirror_1', faithful: !fixed });
  assert.ok(!('error' in s), s.error);
  const p = join(dir, `${army1}_${fixed ? 'fixed' : 'faithful'}.w40ksave`);
  writeFileSync(p, serializeGameState(s.state, { codec: nodeGzipCodec }));
  return { start: s.state, game: playBenchGame(parseBenchArgs([`--bench-fixture=${p}`, '--bench-seed=7001', '--bench-stop-round=1', '--bench-max-steps=1500'])) };
}

for (const [army1, army2, who] of [['cus11e_codex_test', 'orks', 'Trajann Valoris (P1) and Ghazghkull Thraka (P2)'], ['orks', 'cus11e_codex_test', 'Ghazghkull Thraka (P1) and Trajann Valoris (P2)']]) {
  test(`${army1} vs ${army2}: ${who}; fixed profile completes Formations, faithful loops (R1-7)`, () => {
    const fixed = play(army1, army2, true);
    for (const p of [1, 2]) assert.notEqual(findSupremeCommanderUnit(fixed.start, p), '', `P${p} has a Supreme Commander`);
    assert.equal(fixed.game.result.status, 'completed', String(fixed.game.result.note ?? fixed.game.result.error ?? ''));
    assert.equal(fixed.game.state.meta.battle_round, 2);
    assert.ok(FIXED_DEFECT_IDS.includes('AI4-SUPREME'));
    assert.deepEqual(fixed.game.state.meta.rules_profile, { fixed: [...FIXED_DEFECT_IDS].sort() });
    for (const p of [1, 2]) {
      const sc = findSupremeCommanderUnit(fixed.game.state, p);
      assert.equal(fixed.game.state.units[sc].meta.is_warlord, true, `P${p}'s Supreme Commander is the Warlord`);
    }
    const faithful = play(army1, army2, false);
    assert.equal(faithful.start.meta.rules_profile, undefined);
    assert.equal(faithful.game.result.status, 'stalled');
    assert.equal(faithful.game.state.meta.phase, 0, 'still in Formations');
    const confirms = faithful.game.submitted.filter((a) => a.type === 'CONFIRM_FORMATIONS').length;
    // CONFIRM_FORMATIONS refused again and again (between them the AI may retry its leader attachments); nobody deploys.
    assert.ok(confirms >= 100, `${confirms} CONFIRM_FORMATIONS`);
    assert.equal(faithful.game.submitted.filter((a) => a.type === 'DEPLOY_UNIT').length, 0);
  });
}
