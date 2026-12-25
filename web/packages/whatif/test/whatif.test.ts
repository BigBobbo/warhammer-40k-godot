import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { branch, paired, parseReport, serializeReport, sideView, summarize } from '@w40k/sim';
import type { BranchReport, Choice, PairedMetric, PlayoutResult } from '@w40k/sim';
import { createMiniScenario, miniState } from '@w40k/sim/testing/mini';
import { adaptReport, margins, pairedVerdict } from '../src/adapt.ts';
import { BASELINE, defaultLabel, describeAction, legalIn, nextOptionId, stateAfter, whereOf } from '../src/options.ts';
import { applyDefaultHorizon, DEFAULT_HORIZON, loadSession, saveSession, STORAGE_KEY } from '../src/session.ts';
import type { WhatIfSession } from '../src/session.ts';
import { effectiveHorizon, esc, histogramHtml, optionsHtml, runHtml, statsHtml } from '../src/render.ts';
import { recordGame, recordedSource, stateSource } from '../src/sources.ts';

const scenario = createMiniScenario();
const root = miniState({ start: 'movement' });
const allTo = (to: string): Choice => ({ id: to, label: `All to ${to}`, actions: [...['U1_0', 'U1_1', 'U1_2'].map((unit_id) => ({ type: 'MINI_MOVE', unit_id, to })), { type: 'END_MOVEMENT' }] });

test('options: legal actions, step checks by real dispatch, labels and ids', () => {
  const l = legalIn(scenario, root, 1);
  assert.equal(l.actor, 1);
  assert.equal(l.where, 'R1 · P1 · MOVEMENT');
  assert.ok(l.actions.some((a) => a.type === 'END_MOVEMENT'));
  assert.equal(describeAction({ type: 'MINI_MOVE', unit_id: 'U1_0', to: 'open' }), 'MINI_MOVE to=open unit_id=U1_0');
  assert.equal(describeAction({ type: 'X', description: 'Deploy U' }), 'Deploy U');
  const ok = stateAfter(scenario, root, allTo('objective').actions, 5);
  assert.equal(ok.ok, true);
  assert.equal(ok.state.meta.phase, Phase.SHOOTING);
  assert.equal(whereOf(ok.state), 'R1 · P1 · SHOOTING');
  const bad = stateAfter(scenario, root, [{ type: 'MINI_MOVE', unit_id: 'U2_0', to: 'open' }], 5);
  assert.equal(bad.ok, false);
  assert.match(bad.error!, /rejected/);
  assert.equal(root.meta.phase, Phase.MOVEMENT, 'root untouched');
  assert.equal(nextOptionId(['ai', 'opt1', 'opt3']), 'opt2');
  assert.equal(defaultLabel([]), BASELINE.label);
  assert.equal(defaultLabel(allTo('open').actions), 'MINI_MOVE to=open unit_id=U1_0 (+3)');
});

test('sources: a recorded game timeline rebuilds the exact state at each point', () => {
  const game = recordGame(scenario, miniState(), 7, 'greedy', { startPhase: true });
  const src = recordedSource('rec', 'rec', scenario, game, new Set([Phase.MOVEMENT]));
  const tl = src.timeline();
  assert.ok(tl.length >= 8, `${tl.length} movement points`);
  assert.ok(tl.every((p) => p.phase === Phase.MOVEMENT));
  for (const p of tl.slice(0, 4)) {
    const st = src.stateAt(p.index);
    assert.equal(whereOf(st), p.label);
    assert.deepEqual(src.stateAt(p.index), st, 'deterministic');
  }
  assert.equal(stateSource('s', 'S', root).stateAt(null).meta.phase, Phase.MOVEMENT);
});

test('adapt: report -> table rows, paired differences only when beyond the dice, risk, verdict', async () => {
  const rep = await branch(root, [{ ...BASELINE }, allTo('objective'), { ...allTo('objective'), id: 'same', label: 'Same again' }, allTo('open')], { scenario, n: 120, seeds: { base: 5 }, policy: 'random' });
  const v = adaptReport(rep, root);
  assert.equal(v.perspective, 1);
  assert.equal(v.rows.length, 4);
  assert.equal(v.rows[0].baseline, true);
  assert.equal(v.rows[0].diff, undefined);
  const same = v.rows[2].diff!;
  const obj = v.rows[1].diff!;
  assert.deepEqual([obj.margin.mean, obj.win.mean], [same.margin.mean, same.win.mean], 'identical options, identical figures (CRN)');
  assert.equal(v.rows[1].diff!.margin.tone, 1, 'objective beats the baseline beyond the dice');
  assert.equal(v.verdict.kind, 'better');
  assert.match(v.verdict.text, /All to objective is better than Let the AI play: \+\d\.\d VP/);
  const r = v.risk.objective;
  assert.ok(r.mine.every((u) => u.id.startsWith('U1_')) && r.theirs.every((u) => u.id.startsWith('U2_')));
  assert.ok(r.mine.length <= 3 && r.mine.every((u, i, a) => i === 0 || a[i - 1].p >= u.p));
  assert.equal(margins(rep.options[1].results, 1).length, 120);
  // Rendering
  const html = statsHtml(v, null, null);
  assert.equal((html.match(/<tr class/g) ?? []).length, 4);
  assert.match(html, /data-valid="120"/);
  assert.match(html, /class="d up"/);
  assert.match(html, /id="whatif-verdict" data-kind="better"/);
  assert.match(statsHtml(v, { done: 3, total: 10 }, 'open'), /Provisional · 3\/10/);
  // Per option: the mean VP margin's 95% CI and the paired verdict vs the baseline (same dice).
  for (const row of v.rows) assert.ok(row.margin.lo <= row.margin.mean && row.margin.mean <= row.margin.hi, `${row.id}: CI holds the mean`);
  assert.deepEqual(v.rows.map((x) => x.paired.kind), ['baseline', 'better', 'better', v.rows[3].paired.kind]);
  assert.match(v.rows[1].paired.text, /^better: \+\d\.\d VP \(\+\d\.\d…\+\d\.\d\)$/);
  assert.equal(v.rows[1].paired.text, v.rows[2].paired.text, 'identical options, identical verdicts (CRN)');
  assert.match(html, /<th[^>]*>vs baseline<\/th>/);
  assert.match(html, /data-paired="baseline" data-text="baseline"[^>]*><span class="wi-pv-k wi-pv-baseline">baseline<\/span><\/td>/);
  assert.match(html, /data-paired="better" data-text="better: \+[^"]*"[^>]*><span class="wi-pv-k wi-pv-better">better<\/span><span class="d">\+\d\.\d VP<\/span><span class="d">\+\d\.\d…\+\d\.\d<\/span><\/td>/);
  assert.equal((html.match(/class="wi-pv"/g) ?? []).length, 4);
  assert.match(histogramHtml(rep.options.map((o) => ({ id: o.id, label: o.label ?? o.id, margins: margins(o.results, 1) }))), /<rect class="hbar"/);
});

test('adapt: nothing beats the baseline, one option does worse: the verdict names it (not "within the dice")', async () => {
  const rep = await branch(root, [allTo('objective'), { ...allTo('objective'), id: 'same', label: 'Same again' }, { ...BASELINE }], { scenario, n: 120, seeds: { base: 5 }, policy: 'random' });
  const v = adaptReport(rep, root);
  assert.equal(v.rows[0].baseline, true);
  assert.deepEqual(v.rows.slice(1).map((x) => x.paired.kind), ['close', 'worse']);
  assert.equal(v.verdict.kind, 'baseline');
  assert.equal(v.verdict.best, 'objective');
  assert.equal(v.verdict.text, 'No option beats All to objective: Let the AI play does worse in the same games; the rest are within the dice.');
});

// A synthetic report: per option, one result per seed index (winner, VP), as branch() would build it.
function syntheticReport(options: Array<{ id: string; label: string; games: Array<[0 | 1 | 2, number, number]> }>): BranchReport {
  const res = (games: Array<[0 | 1 | 2, number, number]>): PlayoutResult[] =>
    games.map(([winner, a, b], index) => ({ index, seed: 1000 + index, stop: 'horizon', ended: false, winner, vp: [a, b], kills: [0, 0], losses: [0, 0], modelsLost: [0, 0], pointsLost: [0, 0], destroyed: [], round: 2, phase: 0, actions: 10, rejected: 0 }) as PlayoutResult);
  const all = options.map((o) => res(o.games));
  const metrics: PairedMetric[] = ['win', 'score', 'vpMargin', 'kills', 'losses', 'pointsMargin', 'pointsLost', 'pointsKilled'];
  return {
    format: 'w40k-sim-report/1',
    kind: 'branch',
    meta: { seeds: all[0].map((r) => r.seed), perspective: 1, baseline: options[0].id },
    options: options.map((o, i) => {
      const summary = summarize(all[i]);
      return { id: o.id, label: o.label, summary, view: sideView(summary, 1), results: all[i], ...(i === 0 ? {} : { vsBaseline: Object.fromEntries(metrics.map((m) => [m, paired(all[0], all[i], 1, m)])) }) };
    }),
  } as unknown as BranchReport;
}

test('adapt: the Win column and its paired test are the same metric (a draw is not a win); a trade-off is worded as one', () => {
  // 100 paired games. Baseline: 60 wins (+4 VP), 30 draws, 10 losses. "Hold": 85 wins of the same games but
  // 2-3 VP less in each: more wins, fewer VP. The score (win 1, draw ½) moves only 87.5 - 75 = +12.5%, the wins +25%.
  const base: Array<[0 | 1 | 2, number, number]> = [];
  const hold: Array<[0 | 1 | 2, number, number]> = [];
  for (let i = 0; i < 100; i++) {
    const w: 0 | 1 | 2 = i < 60 ? 1 : i < 90 ? 0 : 2;
    base.push([w, w === 1 ? 10 : w === 0 ? 6 : 4, 6]);
    const h: 0 | 1 | 2 = i < 85 ? 1 : i < 90 ? 0 : 2;
    hold.push([h, (w === 1 ? 10 : w === 0 ? 6 : 4) - 2 - (i % 2), 6]);
  }
  const v = adaptReport(syntheticReport([{ id: 'ai', label: 'Let the AI play', games: base }, { id: 'hold', label: 'Hold', games: hold }]), miniState({ start: 'movement' }));
  const row = v.rows[1];
  assert.equal(Math.round(row.win.p * 100), 85);
  assert.equal(Math.round(row.diff!.win.mean), 25, 'the paired win difference is the Win column difference (85% - 60%)');
  assert.equal(row.diff!.win.tone, 1, '+25% wins in the same games is beyond the dice');
  assert.equal(row.paired.kind, 'mixed');
  assert.equal(v.verdict.kind, 'mixed');
  assert.match(v.verdict.text, /^A trade-off against Let the AI play, no clear best: Hold wins 25% more of the same games but loses 2.5 VP \(95% CI -2\.6…-2\.4\)\.$/);
  // A report saved before the paired 'win' metric: the score stands in.
  const old = syntheticReport([{ id: 'ai', label: 'Let the AI play', games: base }, { id: 'hold', label: 'Hold', games: hold }]);
  delete (old.options[1].vsBaseline as Partial<Record<PairedMetric, unknown>>).win;
  assert.equal(Math.round(adaptReport(old, miniState({ start: 'movement' })).rows[1].diff!.win.mean * 10) / 10, 12.5);
});

test('adapt: no verdict when play-outs fail', async () => {
  const rep = await branch(root, [{ ...BASELINE }, { id: 'bad', label: 'bad', actions: [{ type: 'MINI_MOVE', unit_id: 'U2_0', to: 'open' }] }], { scenario, n: 10, seeds: { base: 1 } });
  const v = adaptReport(rep, root);
  assert.equal(v.rows[1].valid, 0);
  assert.equal(v.verdict.kind, 'invalid');
});

test('session: save / load round trip, report included; junk ignored', async () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const report = await branch(root, [{ ...BASELINE }, allTo('cover')], { scenario, n: 5, seeds: { base: 2 } });
  const s: WhatIfSession = { format: 'w40k-whatif/1', sourceId: 'mini-r1', point: null, options: [{ ...BASELINE }, allTo('cover')], baseline: 'ai', run: { n: 5, seedBase: null, untilRound: 3, policy: 'random' }, report, reportRoot: 42 };
  saveSession(storage, s);
  assert.deepEqual(loadSession(storage), JSON.parse(JSON.stringify(s)));
  assert.equal(serializeReport(loadSession(storage)!.report!), serializeReport(parseReport(serializeReport(report))));
  store.set(STORAGE_KEY, '{"format":"other"}');
  assert.equal(loadSession(storage), null);
  store.set(STORAGE_KEY, 'not json');
  assert.equal(loadSession(storage), null);
});

test('render: escapes user text', () => {
  assert.equal(esc('<b>"x"&'), '&lt;b&gt;&quot;x&quot;&amp;');
  const html = optionsHtml([{ ...BASELINE }, { id: 'x', label: '<img src=x>', actions: [{ type: 'END_MOVEMENT' }] }], 'ai', null, false);
  assert.ok(!html.includes('<img'));
  assert.match(html, /&lt;img src=x&gt;/);
});

test('paired verdict: better / worse / mixed / within the dice / none, from the paired diffs', () => {
  const d = (tone: -1 | 0 | 1, mean: number, lo: number, hi: number) => ({ mean, lo, hi, significant: tone !== 0, better: 0, worse: 0, tone });
  const row = (m: ReturnType<typeof d>, w: ReturnType<typeof d>) => ({ baseline: false, valid: 10, diff: { margin: m, win: w, lostMe: d(0, 0, 0, 0), lostThem: d(0, 0, 0, 0) } });
  assert.deepEqual(pairedVerdict({ baseline: true, valid: 10, diff: undefined }), { kind: 'baseline', text: 'baseline', label: 'baseline' });
  assert.deepEqual(pairedVerdict({ baseline: false, valid: 0, diff: undefined }), { kind: 'none', text: '—', label: '—' });
  assert.deepEqual(pairedVerdict(row(d(1, 1.6, 0.4, 2.8), d(0, 2, -1, 5))), { kind: 'better', text: 'better: +1.6 VP (+0.4…+2.8)', label: 'better', vp: '+1.6 VP', ci: '+0.4…+2.8' });
  assert.deepEqual(pairedVerdict(row(d(0, 0.3, -0.2, 0.8), d(1, 4, 1, 7))), { kind: 'better', text: 'better: +0.3 VP (-0.2…+0.8)', label: 'better', vp: '+0.3 VP', ci: '-0.2…+0.8' });
  assert.deepEqual(pairedVerdict(row(d(-1, -2, -3, -1), d(0, -1, -3, 1))), { kind: 'worse', text: 'worse: -2.0 VP (-3.0…-1.0)', label: 'worse', vp: '-2.0 VP', ci: '-3.0…-1.0' });
  assert.deepEqual(pairedVerdict(row(d(1, 1, 0.5, 1.5), d(-1, -4, -7, -1))), { kind: 'mixed', text: 'mixed: +1.0 VP (+0.5…+1.5), -4% wins', label: 'mixed', vp: '+1.0 VP', ci: '+0.5…+1.5' });
  assert.deepEqual(pairedVerdict(row(d(0, 0.1, -0.5, 0.7), d(0, 0, -2, 2))), { kind: 'close', text: 'within the dice: +0.1 VP (-0.5…+0.7)', label: 'within the dice', vp: '+0.1 VP', ci: '-0.5…+0.7' });
});

test('run row: horizon from the start\'s round (fastest first) to the full game, a stale earlier round means the start\'s, last-run speed + estimate', () => {
  const st = { n: 200, seedBase: null, untilRound: null, policy: 'ai' };
  const h = runHtml(st, 7, [{ id: 'ai', label: 'AI' }], null, 5, 3);
  assert.deepEqual([...h.matchAll(/<option value="(\d*)"[^>]*>([^<]+)</g)].map((m) => [m[1], m[2]]), [['3', 'Round 3 (fastest)'], ['4', 'Round 4'], ['5', 'Round 5'], ['', 'Full game (slowest)']]);
  assert.match(h, /<option value="" selected>Full game/);
  assert.equal(effectiveHorizon(1, 3), 3);
  assert.equal(effectiveHorizon(4, 3), 4);
  assert.equal(effectiveHorizon(null, 3), null);
  assert.match(runHtml({ ...st, untilRound: 1 }, 7, [], null, 5, 3), /<option value="3" selected>Round 3 \(fastest\)/);
  assert.ok(!h.includes('whatif-rate'));
  const same = runHtml(st, 7, [], null, 5, 1, { perSecond: 2.18, untilRound: null, options: 3 });
  assert.match(same, /id="whatif-rate" data-rate="2.180">last run 2.2 play-outs\/s \(full game\) · <span id="whatif-estimate" data-s="275" data-scaled="0">this run ≈ 5 min</);
  // Another horizon: scaled by the rounds covered from the start's round (full game = 5 rounds from R1).
  const other = runHtml({ ...st, untilRound: 1 }, 7, [], null, 5, 1, { perSecond: 2.18, untilRound: null, options: 3 });
  assert.match(other, /last run 2.2 play-outs\/s \(full game\) · <span id="whatif-estimate" data-s="55" data-scaled="1">this run ≈ 55 s \(estimated from the last run of the full game\)</);
  // The default run (round 1 from R1, 18.7 play-outs/s, 3 x 200 ≈ 32 s), then Round 3 chosen: ≈ 3 x 32 s.
  const up = runHtml({ ...st, untilRound: 3 }, 7, [], null, 5, 1, { perSecond: 18.7, untilRound: 1, options: 3 });
  assert.match(up, /data-s="96" data-scaled="1">this run ≈ 96 s \(estimated from the last run to round 1\)/);
  assert.match(runHtml({ ...st, untilRound: 1 }, 7, [], null, 5, 1, { perSecond: 18.7, untilRound: 1, options: 3 }), /data-s="32" data-scaled="0">this run ≈ 32 s</);
  // From an R2 start, the full game covers rounds 2-5: 4x the round-2 run.
  assert.match(runHtml(st, 7, [], null, 5, 2, { perSecond: 18.7, untilRound: 2, options: 3 }), /data-s="128" data-scaled="1">this run ≈ 2 min/);
});

test('default horizon (user decision): the end of battle round 1, i.e. the end of the start\'s round; round N / full game stay on offer', () => {
  assert.equal(DEFAULT_HORIZON, 1);
  const st = { n: 200, seedBase: null, untilRound: DEFAULT_HORIZON, policy: 'ai' };
  for (const from of [1, 2, 3]) {
    const h = runHtml(st, 7, [], null, 5, from);
    assert.match(h, new RegExp(`<option value="${from}" selected>Round ${from} \\(fastest\\)`), `from round ${from}`);
    assert.match(h, /<option value="">Full game \(slowest\)/);
    assert.equal(effectiveHorizon(DEFAULT_HORIZON, from), from);
  }
});

test('a saved session keeps a horizon the user picked; one saved before the default horizon (null = full game, not chosen) takes the default', () => {
  const base: WhatIfSession = { format: 'w40k-whatif/1', sourceId: 'x', point: null, options: [{ ...BASELINE }], baseline: 'ai', run: { n: 200, seedBase: null, untilRound: null, policy: 'ai' }, report: null, reportRoot: null } as unknown as WhatIfSession;
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  saveSession(storage, base);
  assert.equal(applyDefaultHorizon(loadSession(storage)!, DEFAULT_HORIZON).run.untilRound, 1, 'old saved full game, never chosen -> the default');
  saveSession(storage, { ...base, run: { ...base.run, untilRound: null, horizonChosen: true } });
  assert.equal(applyDefaultHorizon(loadSession(storage)!, DEFAULT_HORIZON).run.untilRound, null, 'full game picked by the user -> kept');
  saveSession(storage, { ...base, run: { ...base.run, untilRound: 3, horizonChosen: true } });
  assert.equal(applyDefaultHorizon(loadSession(storage)!, DEFAULT_HORIZON).run.untilRound, 3);
  assert.equal(applyDefaultHorizon(loadSession(storage)!, null).run.untilRound, 3, 'a chosen horizon beats any mount default');
});

test('handoff (Play this branch -> game app): one record under w40k_whatif_handoff_<key>, the game URL, the state hash', async () => {
  const { writeHandoff, handoffKey, HANDOFF_PREFIX } = await import('../src/handoff.ts');
  const { computeStateHash } = await import('@w40k/engine/state');
  const store = new Map<string, string>();
  const st = miniState();
  const r = writeHandoff({ setItem: (k, v) => void store.set(k, v) }, st, 'opt · start', { key: 'abcd1234', now: 7 });
  assert.equal(r.url, '/game/#whatif=abcd1234');
  assert.equal(r.stateHash, String(computeStateHash(st)));
  const rec = JSON.parse(store.get(`${HANDOFF_PREFIX}abcd1234`)!);
  assert.deepEqual({ v: rec.v, label: rec.label, stateHash: rec.stateHash, createdAt: rec.createdAt }, { v: 1, label: 'opt · start', stateHash: r.stateHash, createdAt: 7 });
  assert.equal(String(computeStateHash(rec.state)), r.stateHash, 'the stored state hashes the same after JSON');
  assert.match(handoffKey(), /^[a-z2-9]{12}$/);
});
