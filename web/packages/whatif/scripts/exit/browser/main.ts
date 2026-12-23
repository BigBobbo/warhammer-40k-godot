import type { State } from '@w40k/engine/core';
import { branch } from '@w40k/sim';
import type { Choice } from '@w40k/sim';
import { createBrowserPool } from '@w40k/sim/browser';

interface Root {
  id: string;
  where: string;
  state: State;
  options: Choice[];
  /** Stop after this battle round (undefined = the game end). */
  untilRound?: number;
  /** Enter the phase first (calc tables); false for a mid-phase recording state. */
  startPhase: boolean;
}

(window as unknown as { __runExit: unknown }).__runExit = async (arg: { roots: Root[]; n: number; workers: number; policy: string; dataUrl: string; maxRejections?: number }) => {
  const out = [];
  for (const root of arg.roots) {
    const pool = createBrowserPool({ size: arg.workers, createWorker: () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }) });
    const t0 = performance.now();
    const report = await branch(root.state, root.options, { scenario: { id: 'exit', options: { policy: arg.policy, dataUrl: arg.dataUrl } }, n: arg.n, seeds: { base: 1 }, startPhase: root.startPhase, executor: pool, maxRejections: arg.maxRejections, untilRound: root.untilRound });
    const seconds = (performance.now() - t0) / 1000;
    await pool.close();
    out.push({ root: root.id, where: root.where, report, seconds, workers: arg.workers });
  }
  return out;
};
document.body.textContent = 'exit harness ready';
