import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { branch, parseReport, playOut, runPlayout, serializeReport, stripResults } from '../src/index.ts';
import type { Choice } from '../src/index.ts';
import { createMiniScenario, miniState } from '../src/testing/mini.ts';

const scenario = createMiniScenario();
const root = () => miniState({ start: 'movement' });

const allTo = (to: string, ids = ['U1_0', 'U1_1', 'U1_2']): Choice => ({
  id: `all_${to}`,
  label: `Everyone to ${to}`,
  actions: [...ids.map((unit_id) => ({ type: 'MINI_MOVE', unit_id, to })), { type: 'END_MOVEMENT' }],
});

test('branch: every option runs the same seed set; perspective and baseline defaults', async () => {
  const rep = await branch(root(), [allTo('cover'), allTo('objective'), allTo('open')], { scenario, n: 30, seeds: { base: 11 }, policy: 'greedy' });
  assert.equal(rep.kind, 'branch');
  assert.equal(rep.meta.perspective, 1, 'the active player');
  assert.equal(rep.meta.baseline, 'all_cover');
  assert.equal(rep.options.length, 3);
  for (const o of rep.options) {
    assert.deepEqual(o.results!.map((r) => r.seed), rep.meta.seeds);
    assert.equal(o.summary.valid, 30);
  }
  assert.equal(rep.options[0].vsBaseline, undefined);
  assert.equal(rep.options[1].vsBaseline!.score.n, 30);
  assert.equal(rep.options[1].label, 'Everyone to objective');
});

test('CRN: two identical options give identical results and a zero paired difference', async () => {
  const a = allTo('objective');
  const rep = await branch(root(), [a, { ...a, id: 'same' }], { scenario, n: 25, seeds: { base: 4 }, policy: 'random' });
  assert.deepEqual(rep.options[0].results, rep.options[1].results);
  const d = rep.options[1].vsBaseline!;
  for (const m of ['score', 'vpMargin', 'kills', 'losses'] as const) {
    assert.equal(d[m].diff.mean, 0);
    assert.equal(d[m].diff.sd, 0);
    assert.equal(d[m].same, 1);
  }
});

test('CRN: dice at the same game position are the same in every option, even after one option rolled more', () => {
  // Root: player 1's SHOOTING. Option A shoots once before ending the phase, option B ends it at once.
  const s = root();
  s.meta.phase = Phase.SHOOTING;
  const shootFirst: Choice = { id: 'shoot', actions: [{ type: 'MINI_SHOOT', unit_id: 'U1_0', target_id: 'U2_0' }, { type: 'END_SHOOTING' }] };
  const hold: Choice = { id: 'hold', actions: [{ type: 'END_SHOOTING' }] };
  for (const seed of [1, 2, 3, 4, 5]) {
    const ra = runPlayout(scenario, s, shootFirst, seed, 0, 'greedy', { trace: true, untilRound: 1 });
    const rb = runPlayout(scenario, s, hold, seed, 0, 'greedy', { trace: true, untilRound: 1 });
    // Player 2's first shot of round 1: same position [1, 2, SHOOTING, 0] in both options.
    const firstP2 = (r: typeof ra) => r.trace!.find((t) => t.player === 2 && t.action.type === 'MINI_SHOOT')!;
    const da = (firstP2(ra).dice as Array<{ rolls: number[] }>)[0].rolls;
    const db = (firstP2(rb).dice as Array<{ rolls: number[] }>)[0].rolls;
    const k = Math.min(da.length, db.length);
    assert.ok(k > 0);
    assert.deepEqual(da.slice(0, k), db.slice(0, k), `seed ${seed}: player 2's dice do not depend on player 1's extra roll`);
  }
});

test('CRN tightens the comparison: the paired interval is narrower than comparing independent seed sets', async () => {
  const opts = { scenario, n: 120, policy: 'greedy' as const };
  const rep = await branch(root(), [allTo('cover'), allTo('objective')], { ...opts, seeds: { base: 21 } });
  const paired = rep.options[1].vsBaseline!.vpMargin.diff;
  // Same comparison with an independent seed set for the second option.
  const ind1 = rep.options[0].view.vpMargin;
  const ind2 = (await branch(root(), [allTo('objective')], { ...opts, seeds: { base: 9001 } })).options[0].view.vpMargin;
  const independentHalf = 1.959963984540054 * Math.sqrt((ind1.sd * ind1.sd) / ind1.n + (ind2.sd * ind2.sd) / ind2.n);
  const pairedHalf = (paired.ci95[1] - paired.ci95[0]) / 2;
  assert.ok(pairedHalf < independentHalf, `paired ±${pairedHalf.toFixed(2)} should be tighter than independent ±${independentHalf.toFixed(2)}`);
});

test('the choice matters and the paired comparison detects it (mini game, random play after the choice)', async () => {
  // Against random play, taking the objective in turn 1 is worth ~+2 VP margin (measured: +2.14, 95% CI 1.61..2.67).
  const rep = await branch(root(), [allTo('cover'), allTo('objective')], { scenario, n: 100, seeds: { base: 5 }, policy: 'random' });
  const d = rep.options[1].vsBaseline!;
  assert.ok(d.vpMargin.diff.ci95[0] > 0, `objective improves the VP margin: ${JSON.stringify(d.vpMargin.diff.ci95)}`);
  assert.ok(d.score.diff.mean > 0);
  assert.ok(d.vpMargin.better > d.vpMargin.worse);
  const w = rep.options[0].view.win;
  assert.ok(w.ci95[0] <= w.p && w.p <= w.ci95[1]);
});

test('reports serialise as plain JSON and parse back; stripResults drops per-play-out rows', async () => {
  const rep = await branch(root(), [allTo('cover'), allTo('objective')], { scenario: { id: 'mini', module: new URL('../src/testing/mini-scenario.ts', import.meta.url).href }, n: 8, seeds: [1, 2, 3, 4, 5, 6, 7, 8], policy: 'greedy', hash: true });
  const text = serializeReport(rep);
  const back = parseReport(text);
  assert.deepEqual(back, JSON.parse(text));
  assert.deepEqual(back, rep);
  const slim = stripResults(rep);
  assert.equal(slim.options[0].results, undefined);
  assert.ok(serializeReport(slim).length < text.length);
  assert.throws(() => parseReport('{"format":"other"}'), /unsupported/);
  const p = await playOut(root(), { scenario, n: 3, keepResults: false });
  assert.equal(p.results, undefined);
  assert.equal(parseReport(serializeReport(p)).kind, 'playout');
});

test('branch input validation', async () => {
  await assert.rejects(branch(root(), [], { scenario, n: 1 }), /at least one/);
  await assert.rejects(branch(root(), [allTo('cover'), allTo('cover')], { scenario, n: 1 }), /duplicate/);
  await assert.rejects(branch(root(), [allTo('cover')], { scenario, n: 1, baseline: 'nope' }), /baseline/);
});

test('onPartial: provisional reports while running, every option advancing evenly; the final report is unchanged', async () => {
  const seen: Array<{ done: number; ns: number[] }> = [];
  const opts = { scenario, n: 20, seeds: { base: 6 }, policy: 'random' as const };
  const choices = [allTo('cover'), allTo('objective')];
  const { inProcessExecutor } = await import('../src/index.ts');
  const rep = await branch(root(), choices, { ...opts, executor: inProcessExecutor({ chunk: 5 }), onPartial: (r, done) => seen.push({ done, ns: r.options.map((o) => o.summary.n) }) });
  assert.deepEqual(seen.map((s) => s.ns), [[5, 0], [5, 5], [10, 5], [10, 10], [15, 10], [15, 15], [20, 15]]);
  assert.deepEqual(rep, await branch(root(), choices, opts));
  let pp = 0;
  await playOut(root(), { ...opts, executor: inProcessExecutor({ chunk: 4 }), onPartial: (r) => { pp += 1; assert.ok(r.summary.n < 20); } });
  assert.equal(pp, 4);
});

test('Choice.diceSeed: an option replays a recorded game segment with its exact dice; the continuation uses each play-out seed', async () => {
  const { runPlayoutState } = await import('../src/index.ts');
  const recSeed = 777;
  const rec = runPlayoutState(scenario, root(), null, recSeed, 0, 'greedy', { trace: true, untilRound: 1 });
  // Player 1's first turn of the recording: movement + shooting actions.
  const seg = rec.result.trace!.filter((t) => t.round === 1 && t.player === 1 && t.phase !== Phase.SCORING);
  const actual: Choice = { id: 'actual', actions: seg.map((t) => t.action), diceSeed: recSeed };
  const fresh: Choice = { id: 'fresh', actions: seg.map((t) => t.action) };
  for (const s of [1, 2, 3]) {
    const a = runPlayout(scenario, root(), actual, s, 0, 'greedy', { trace: true, untilRound: 1 });
    const recDice = seg.filter((t) => t.dice).map((t) => JSON.stringify(t.dice));
    const gotDice = a.trace!.filter((t) => t.choice && t.dice).map((t) => JSON.stringify(t.dice));
    assert.deepEqual(gotDice, recDice, `seed ${s}: the recorded rolls`);
    const f = runPlayout(scenario, root(), fresh, s, 0, 'greedy', { trace: true, untilRound: 1 });
    assert.notDeepEqual(f.trace!.filter((t) => t.choice && t.dice).map((t) => JSON.stringify(t.dice)), recDice);
    // After the option both continue with the play-out seed: player 2's first shot uses the same dice stream.
    const p2 = (r: typeof a) => (r.trace!.find((t) => t.player === 2 && t.action.type === 'MINI_SHOOT')?.dice as Array<{ rolls: number[] }> | undefined)?.[0].rolls ?? [];
    const k = Math.min(p2(a).length, p2(f).length);
    assert.deepEqual(p2(a).slice(0, k), p2(f).slice(0, k));
  }
  const rep = await branch(root(), [fresh, actual], { scenario, n: 40, seeds: { base: 4 }, policy: 'greedy' });
  assert.equal(rep.options[1].summary.valid, 40);
});
