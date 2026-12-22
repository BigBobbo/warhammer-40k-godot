// The 13 AI exams (40k/tests/exams, aspirational/, slow/) on the TS AI (AI1b).
//
// 1. Decision parity: every AI call Godot made in the exam's phase (decide and
//    the stratagem windows of that phase), from Godot's state and memory at the
//    call (test/support/ai-trace-oracle.ts over the exam traces), must give
//    Godot's answer.
// 2. Node exam: the exam's phase played by the TS driver on the engine from
//    Godot's position, graded by the hand-translated assertions
//    (test/support/exam-harness.ts); verdict and every assertion value must
//    equal Godot's (test/fixtures/godot-exam-results.json). A phase whose
//    engine handler has no get_available_actions yet (Y2 command, Y3 movement,
//    Y4 shooting, Y5 charge) cannot be played: the test checks it stops there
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
  // The engine's canUseStratagem refuses Custodes UNLEASH THE LIONS ("cannot be used now"):
  // the Custodes codex stratagem rows are not dispatched yet (Z4), so AI4's command decider
  // falls through to the secondary-card replacement.
  sec02_command_phase_scores_held_objectives: { seqs: [0], why: 'Z4 Custodes stratagem validation (UNLEASH THE LIONS) not ported in the engine' },
};

/**
 * Exams whose AI decisions hit an unported dependency owned by another session: every
 * diverging row must be that NotPortedError (rows that do not reach it must still match).
 * When the owner ports it the rows must match outright: remove the entry then.
 */
const KNOWN_NOT_PORTED: { [id: string]: RegExp } = {
  // Movement decisions run the proactive faction stratagem pass, which scores the Ork
  // Kult of Speed movement group (OrkCodexMovement.ai_score): owner U.
  sc02_screen_covers_the_gap: /threw: NOT-PORTED \(U \(codex \/ faction & unit abilities\)\): OrkCodex11e group AI for delicious-eating-squigs-kult-of-speed/,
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
    const run = runExam(path, data);
    if (run.stopped !== '') {
      assert.match(run.stopped, /NotPortedError: .*get_available_actions for \w+: Y\d/, run.stopped);
      t.diagnostic(`not playable in Node yet: ${run.stopped}`);
      return;
    }
    const g = grade(id, run);
    const ref = godot[id];
    assert.equal(g.every((x) => x.ok) ? 'PASS' : 'FAIL', ref.verdict);
    // Godot prints the value with str(float) (14 significant digits).
    g.forEach((x, i) => {
      const gv = Number(/^got (\S+),/.exec(String(ref.assertions[i].detail))![1]);
      assert.ok(Math.abs(x.value - gv) <= 1e-9 * Math.max(1, Math.abs(gv)), `${x.name}: ts ${x.value} vs godot ${gv}`);
    });
    t.diagnostic(`${ref.verdict}${run.noAiCall ? ' (no AI call in the phase)' : ` after ${run.actions.length} actions`}`);
  });
}
