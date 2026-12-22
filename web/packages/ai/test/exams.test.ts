// The 13 AI exams (40k/tests/exams, aspirational/, slow/) on the TS AI (AI1b).
//
// 1. Decision parity: every AI call Godot made in the exam's phase (decide and
//    the stratagem windows of that phase), from Godot's state and memory at the
//    call (test/support/ai-trace-oracle.ts over the exam traces), must give
//    Godot's answer.
// 2. Node exam: played by the TS driver on the engine from Godot's position up to
//    where Godot GRADED (godot-exam-results.json godot_stop: Godot's exam runner
//    grades after the AI has played on past the exam phase, so the TS run makes
//    the same number of AI decide calls), graded by the hand-translated
//    assertions (test/support/exam-harness.ts); verdict and every assertion value
//    must equal Godot's. A phase on the way whose engine handler has no
//    get_available_actions yet cannot be played: the test checks it stops there
//    with the owner's NotPortedError and reports it (t.diagnostic).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTraceOracle, readTrace } from './support/ai-trace-oracle.ts';
import { EXAM_IDS, examId, examSpec, grade, runExam } from './support/exam-harness.ts';
import { loadAiData } from './support/setup-oracle.ts';

const data = loadAiData();
const godot = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'godot-exam-results.json'), 'utf8')).results;

/** Decision rows that diverge for a known, named reason outside the AI (the owner fixes it). */
const KNOWN_DIVERGENCE: { [id: string]: { seqs: number[]; why: string } } = {
  // (sec02 #0, UNLEASH THE LIONS: matches since Z4 dispatches the Custodes stratagem rows.)
};

/**
 * Exams whose AI decisions hit an unported dependency owned by another session: every
 * diverging row must be that NotPortedError (rows that do not reach it must still match).
 * When the owner ports it the rows must match outright: remove the entry then.
 */
const KNOWN_NOT_PORTED: { [id: string]: RegExp } = {
  // (sc02: the Ork Kult of Speed movement group AI (OrkCodexMovement.ai_score) is ported now (Z2); the rows match.)
};

/**
 * Node runs that reach Godot's grading point but grade differently for a named reason outside
 * the AI (a known divergence or a gap its owner fixes): the test checks the verdict still
 * differs, so the entry must go once it does not.
 */
const KNOWN_GRADE_DIVERGENCE: { [id: string]: string } = {
  // KNOWN DIVERGENCE, not a defect (plan 10.1, 11e only; Y1 e151af7, godot-defects-copied.md):
  // the exam's state has no 11e primary missions (mission_manager.player_primary_missions = {}),
  // so Godot's MissionManager.score_primary_objectives falls back to the 10e current_mission
  // dispatch and scores 5 VP; the engine scores nothing and logs a warning.
  sec02_command_phase_scores_held_objectives: '10e primary fallback (MissionManager.score_primary_objectives, current_mission): known divergence, plan 10.1 (11e only)',
};

for (const path of EXAM_IDS) {
  const id = examId(path);
  const trace = readTrace(`exam_${id}`);
  test(`exam ${id}: Godot's AI decisions in phase ${examSpec(path).phase} are reproduced`, (t) => {
    if (trace === null) {
      // sc02 (Orks, slow list): Godot's run exceeds the exporter's 15 min budget in this container.
      t.diagnostic(`no trace fixture for ${id}`);
      assert.equal(id, 'sc02_screen_covers_the_gap');
      return;
    }
    const phases = trace.slim.phases as number[];
    const r = runTraceOracle(`exam_${id}`, data, { memory: 'row', phases, kinds: ['decide_window_stratagem', 'evaluate_fire_overwatch'] });
    assert.equal(r.stopped, null, r.stopped ?? '');
    assert.deepEqual(r.skipped, []);
    const known = KNOWN_DIVERGENCE[id]?.seqs ?? [];
    const notPorted = KNOWN_NOT_PORTED[id];
    if (notPorted !== undefined) {
      const bad = r.checks.filter((c) => !c.ok);
      assert.ok(bad.length > 0, `${id} now matches: remove it from KNOWN_NOT_PORTED`);
      assert.deepEqual(bad.filter((c) => !notPorted.test(c.detail)).map((c) => `#${c.seq} ${c.kind} ${c.type}: ${c.detail}`), []);
      t.diagnostic(`blocked: ${bad.length}/${r.checks.length} calls stop at ${bad[0].detail}`);
      return;
    }
    assert.deepEqual(r.checks.filter((c) => !c.ok && !known.includes(c.seq)).map((c) => `#${c.seq} ${c.kind} ${c.type}: ${c.detail}`), []);
    for (const s of known) assert.ok(r.checks.some((c) => c.seq === s && !c.ok), `#${s} now matches: remove it from KNOWN_DIVERGENCE (${KNOWN_DIVERGENCE[id].why})`);
    t.diagnostic(`${r.checks.filter((c) => c.ok).length}/${r.checks.length} calls match`);
  });

  test(`exam ${id}: Node run graded like Godot`, (t) => {
    if (trace === null) return;
    if (godot[id] === undefined) {
      // sc02 (Orks, slow list): Godot's run hits the exam's 120 s wall-clock cap here; no RESULT.
      t.diagnostic(`no Godot result for ${id}`);
      assert.equal(id, 'sc02_screen_covers_the_gap');
      return;
    }
    const run = runExam(path, data);
    if (run.stopped !== '') {
      assert.match(run.stopped, /NotPortedError: .*get_available_actions for \w+: Y\d/, run.stopped);
      t.diagnostic(`not playable in Node yet: ${run.stopped}`);
      return;
    }
    const g = grade(id, run);
    const ref = godot[id];
    if (KNOWN_GRADE_DIVERGENCE[id] !== undefined) {
      assert.notEqual(g.every((x) => x.ok) ? 'PASS' : 'FAIL', ref.verdict, `${id} now grades like Godot: remove it from KNOWN_GRADE_DIVERGENCE`);
      t.diagnostic(`known divergence: ${KNOWN_GRADE_DIVERGENCE[id]}`);
      return;
    }
    assert.equal(g.every((x) => x.ok) ? 'PASS' : 'FAIL', ref.verdict);
    // Godot prints the value with str(float) (14 significant digits).
    g.forEach((x, i) => {
      const gv = Number(/^got (\S+),/.exec(String(ref.assertions[i].detail))![1]);
      assert.ok(Math.abs(x.value - gv) <= 1e-9 * Math.max(1, Math.abs(gv)), `${x.name}: ts ${x.value} vs godot ${gv}`);
    });
    t.diagnostic(`${ref.verdict}${run.noAiCall ? ' (no AI call in the phase)' : ` after ${run.actions.length} actions`}`);
  });
}
