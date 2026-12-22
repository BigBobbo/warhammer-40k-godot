import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phase } from '@w40k/engine/state';
import { branch, parseReport, serializeReport } from '@w40k/sim';
import type { Choice } from '@w40k/sim';
import { createMiniScenario, miniState } from '@w40k/sim/testing/mini';
import { adaptReport, margins } from '../src/adapt.ts';
import { BASELINE, defaultLabel, describeAction, legalIn, nextOptionId, stateAfter, whereOf } from '../src/options.ts';
import { loadSession, saveSession, STORAGE_KEY } from '../src/session.ts';
import type { WhatIfSession } from '../src/session.ts';
import { esc, histogramHtml, optionsHtml, statsHtml } from '../src/render.ts';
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
  assert.match(histogramHtml(rep.options.map((o) => ({ id: o.id, label: o.label ?? o.id, margins: margins(o.results, 1) }))), /<rect class="hbar"/);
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
