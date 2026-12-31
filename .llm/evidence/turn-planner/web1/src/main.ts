import { createScenario } from '@w40k/sim/ai-game-browser'; import { bench } from './core.ts';
const st = await (await fetch('/state.json')).json(); const sc = await createScenario({ dataUrl: '/d/', aiDataUrl: '/ai-data.json' });
(window as any).mainBench = (n: number) => bench(sc, st, 500, n);
(window as any).workers = (k: number, n: number) => Promise.all(Array.from({ length: k }, (_, i) => new Promise((ok) => { const w = new Worker(new URL('./w.ts', import.meta.url), { type: 'module' }); w.onmessage = (e) => { ok(e.data); w.terminate(); }; w.postMessage({ st, sd: 500, n }); })));
(window as any).heap = () => (performance as any).memory?.usedJSHeapSize / 1e6; (window as any).ready = 1;
