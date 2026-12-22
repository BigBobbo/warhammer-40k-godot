// The worker side of the pool protocol, shared by the Node (worker_threads)
// and browser (Web Worker) entries. Requests are handled strictly in order.

import { runShard } from './executor.ts';
import type { RunSpec } from './executor.ts';
import type { WorkerReply, WorkerRequest } from './protocol.ts';
import { resolveScenario } from './scenario.ts';
import type { Scenario } from './scenario.ts';

export { registerScenario } from './scenario.ts';

const now = (): number => (globalThis as { performance?: { now(): number } }).performance?.now() ?? Date.now();

interface Loaded {
  spec: Omit<RunSpec, 'scenario'>;
  scenario: Promise<Scenario>;
}

/** Returns the message handler for one worker; `post` sends a reply to the pool. */
export function createWorkerHandler(post: (reply: WorkerReply) => void): (req: WorkerRequest) => Promise<void> {
  const runs = new Map<number, Loaded>();
  let chain: Promise<void> = Promise.resolve();

  const handle = async (req: WorkerRequest): Promise<void> => {
    if (req.t === 'load') {
      const spec: Omit<RunSpec, 'scenario'> = { policy: req.policy, state: req.state, choices: req.choices, seeds: req.seeds, opts: req.opts };
      const scenario = resolveScenario(req.scenario).then((s) => {
        if (s.prepare) spec.state = s.prepare(spec.state);
        return s;
      });
      scenario.catch(() => {}); // reported by the first shard that awaits it
      runs.set(req.runId, { spec, scenario });
      return;
    }
    if (req.t === 'drop') {
      runs.delete(req.runId);
      return;
    }
    const run = runs.get(req.runId);
    try {
      if (run === undefined) throw new Error(`run ${req.runId} was not loaded in this worker`);
      const t0 = now();
      const scenario = await run.scenario;
      const t1 = now();
      const results = runShard(scenario, run.spec, req);
      post({ t: 'done', runId: req.runId, shardId: req.shardId, option: req.option, results, ms: { wait: t1 - t0, compute: now() - t1 } });
    } catch (e) {
      post({ t: 'fail', runId: req.runId, shardId: req.shardId, message: e instanceof Error ? `${e.name}: ${e.message}` : String(e) });
    }
  };

  return (req) => {
    chain = chain.then(() => handle(req));
    return chain;
  };
}
