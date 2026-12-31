import { createScenario } from '@w40k/sim/ai-game-browser'; import { bench } from './core.ts';
const sc = createScenario({ dataUrl: '/d/', aiDataUrl: '/ai-data.json' }); onmessage = async (e) => postMessage(bench(await sc, e.data.st, e.data.sd, e.data.n));
