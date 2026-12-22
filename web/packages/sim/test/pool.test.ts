import { test } from 'node:test';
import assert from 'node:assert/strict';
import { branch, createPool, inProcessExecutor, planGuidedShards, planShards, playOut } from '../src/index.ts';
import type { Choice, Endpoint, PlayoutResult, WorkerReply, WorkerRequest } from '../src/index.ts';
import { createNodePool } from '../src/node.ts';
import { startBrowserWorker } from '../src/browser-worker.ts';
import type { WorkerScope } from '../src/browser-worker.ts';
import { miniState } from '../src/testing/mini.ts';

const MODULE = new URL('../src/testing/mini-scenario.ts', import.meta.url).href;
const byModule = { module: MODULE };
const byId = { id: 'mini' };
const root = () => miniState({ start: 'movement' });
const choices: Choice[] = ['cover', 'objective', 'open'].map((to) => ({
  id: to,
  actions: [...['U1_0', 'U1_1', 'U1_2'].map((unit_id) => ({ type: 'MINI_MOVE', unit_id, to })), { type: 'END_MOVEMENT' }],
}));

test('planShards: covers options x seeds exactly once, round-robin over options', () => {
  const shards = planShards(3, 10, 4);
  assert.deepEqual(shards.slice(0, 4).map((s) => [s.option, s.start, s.end]), [[0, 0, 4], [1, 0, 4], [2, 0, 4], [0, 4, 8]]);
  const seen = new Set<string>();
  for (const s of shards) for (let i = s.start; i < s.end; i++) seen.add(`${s.option}:${i}`);
  assert.equal(seen.size, 30);
  assert.deepEqual(planShards(2, 0, 5), []);
});

test('planGuidedShards: covers options x seeds exactly once, round-robin, shards shrink to single play-outs', () => {
  const shards = planGuidedShards(3, 200, 19, 4);
  const seen = new Set<string>();
  for (const s of shards) for (let i = s.start; i < s.end; i++) {
    const k = `${s.option}:${i}`;
    assert.ok(!seen.has(k), `${k} twice`);
    seen.add(k);
  }
  assert.equal(seen.size, 600);
  assert.deepEqual(shards.map((s) => s.id), shards.map((_, i) => i));
  // Round-robin: every round has the same seed range for each option, options in order.
  for (let r = 0; r < shards.length; r += 3) assert.deepEqual(shards.slice(r, r + 3).map((s) => [s.option, s.start, s.end]), [0, 1, 2].map((o) => [o, shards[r].start, shards[r].end]));
  const sizes = shards.filter((s) => s.option === 0).map((s) => s.end - s.start);
  assert.deepEqual(sizes, [19, 19, 19, 19, 19, 19, 19, 19, 18, 12, 7, 5, 3, 2, 1]);
  for (let i = 1; i < sizes.length; i++) assert.ok(sizes[i] <= sizes[i - 1], 'non-increasing');
  assert.deepEqual(planGuidedShards(2, 0, 5, 4), []);
  assert.deepEqual(planGuidedShards(1, 3, 25, 1).map((s) => [s.start, s.end]), [[0, 2], [2, 3]]);
});

test('deterministic sharding: worker_threads pools of 1, 2 and 3 give exactly the in-process results', { timeout: 120000 }, async () => {
  const base = { n: 24, seeds: { base: 17 }, policy: 'random' as const, hash: true };
  const ref = await branch(root(), choices, { ...base, scenario: byModule, executor: inProcessExecutor({ chunk: 7 }) });
  for (const size of [1, 2, 3]) {
    const pool = createNodePool({ size, chunk: size === 2 ? 1 : undefined });
    try {
      let calls = 0;
      const rep = await branch(root(), choices, { ...base, scenario: byModule, executor: pool, progress: () => { calls += 1; } });
      assert.deepEqual(rep, ref, `pool of ${size}`);
      assert.ok(calls > 0);
      // A second run on the same pool (workers reload the new run's state).
      const again = await playOut(root(), { ...base, n: 5, scenario: byModule, executor: pool });
      const local = await playOut(root(), { ...base, n: 5, scenario: byModule });
      assert.deepEqual(again, local);
    } finally {
      await pool.close();
    }
  }
});

test('node pool: scenarios registered by id through `setup` modules; runs queue on one pool', { timeout: 60000 }, async () => {
  const pool = createNodePool({ size: 2, setup: [MODULE] });
  try {
    const [a, b] = await Promise.all([
      playOut(root(), { scenario: byId, n: 10, seeds: { base: 1 }, policy: 'greedy', executor: pool }),
      playOut(root(), { scenario: byId, n: 10, seeds: { base: 2 }, policy: 'greedy', executor: pool }),
    ]);
    assert.deepEqual(a, await playOut(root(), { scenario: byModule, n: 10, seeds: { base: 1 }, policy: 'greedy' }).then((r) => ({ ...r, meta: { ...r.meta, scenario: byId } })));
    assert.equal(b.summary.n, 10);
  } finally {
    await pool.close();
  }
});

test('node pool: a scenario that cannot load rejects the run; a Scenario object is refused', { timeout: 60000 }, async () => {
  const pool = createNodePool({ size: 1 });
  try {
    await assert.rejects(playOut(root(), { scenario: { id: 'not-registered' }, n: 2, executor: pool }), /not registered/);
    const { createMiniScenario } = await import('../src/testing/mini.ts');
    await assert.rejects(playOut(root(), { scenario: createMiniScenario(), n: 2, executor: pool }), /ScenarioRef/);
    // The pool still works after failures.
    const ok = await playOut(root(), { scenario: byModule, n: 2, executor: pool });
    assert.equal(ok.summary.n, 2);
  } finally {
    await pool.close();
  }
});

/** In-thread "workers": the browser worker entry over a fake dedicated-worker scope. */
function fakeBrowserEndpoint(): Endpoint {
  let toMain: ((m: WorkerReply) => void) | null = null;
  const scope: WorkerScope = {
    postMessage: (m) => queueMicrotask(() => toMain?.(structuredClone(m) as WorkerReply)),
    onmessage: null,
  };
  startBrowserWorker(scope);
  return {
    post: (msg: WorkerRequest) => {
      const copy = structuredClone(msg);
      queueMicrotask(() => scope.onmessage?.({ data: copy } as MessageEvent));
    },
    listen(onMessage) {
      toMain = onMessage;
    },
    terminate() {},
  };
}

test('browser worker entry + generic pool (fake Web Worker scope): same results as in-process', async () => {
  await import('../src/testing/mini-scenario.ts'); // registers {id: 'mini'} (an app worker does this itself)
  const pool = createPool({ size: 3, spawn: fakeBrowserEndpoint, chunk: 2 });
  try {
    const opts = { n: 12, seeds: { base: 8 }, policy: 'random' as const, hash: true };
    const viaPool = await branch(root(), choices, { ...opts, scenario: byId, executor: pool });
    const local = await branch(root(), choices, { ...opts, scenario: byId });
    assert.deepEqual(viaPool, local);
    const rs: PlayoutResult[] = viaPool.options[2].results!;
    assert.deepEqual(rs.map((r) => r.index), [...Array(12).keys()]);
    // The last run's timing: every shard counted once, worker compute measured, wall covers it.
    const st = pool.lastRunStats!()!;
    assert.equal(st.workers, 3);
    assert.equal(st.perWorker.reduce((a, w) => a + w.shards, 0), st.shards);
    assert.ok(st.perWorker.every((w) => w.compute >= 0 && w.wait >= 0));
    assert.ok(st.wall > 0 && st.main >= 0);
  } finally {
    await pool.close();
  }
});
