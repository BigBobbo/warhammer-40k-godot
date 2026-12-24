// "Watch game k": re-runs one simulated game (its seed, the same scenario and plans) with recording on, in a worker,
// and posts back the frame-exact recording (sim-record.ts) and the play-out result. The simulator is deterministic
// per seed, so this is the game the row reports; the page checks the recording's final VP against the row.
//   page -> worker: { id, label, state, seed, userPlans }
//   worker -> page: { id, ok: true, replay, result, untracked } | { id, ok: false, error }
import { runPlayoutState } from '@w40k/sim';
import { DRIVER } from '@w40k/sim/ai-game-browser';
import { fetchAiData, loadEngineTables } from '../ui/engine-data.ts';
import { createPlanSimScenario } from './sim-scenario.ts';
import { SimRecorder } from './sim-record.ts';

declare const self: { postMessage(m: unknown): void; onmessage: ((e: { data: RecordRequest }) => void) | null };

export interface RecordRequest {
  id: string;
  label: string;
  state: Record<string, unknown>;
  seed: number;
  userPlans: Record<string, unknown>;
}

const tablesP = Promise.all([loadEngineTables(), fetchAiData()]);

self.onmessage = (e) => {
  const q = e.data;
  void (async () => {
    try {
      const [tables, aiData] = await tablesP;
      const rec = new SimRecorder();
      const sc = createPlanSimScenario({ data: tables as never, aiData: { ...aiData, userPlans: q.userPlans }, driver: DRIVER, record: rec });
      const out = runPlayoutState(sc, q.state as never, null, q.seed, 0, undefined, { startPhase: true, hash: true });
      self.postMessage({ id: q.id, ok: true, replay: rec.replay(q.id, q.label, Date.now()), result: out.result, untracked: rec.untracked });
    } catch (err) {
      self.postMessage({ id: q.id, ok: false, error: err instanceof Error ? err.stack ?? err.message : String(err) });
    }
  })();
};
