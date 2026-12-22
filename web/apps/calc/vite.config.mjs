// Combat Calc (/calc/): Vite root src/, public files public/ (manifest, icons, ar-test.html, events/), output
// web/dist/calc, a generated service worker (Phase 0, .llm/phase0-workspace-design.md §2.2). One entry, index.html;
// its inline module script imports app.js, and the 12 `new Worker(new URL('./worker.mjs', import.meta.url))` sites
// become one ES worker chunk. Build: cd web && npm run build. Dev: npm run dev:calc.
import { appConfig } from '../../tools/vite/app-preset.mjs';
import { appById } from '../../tools/vite/apps.mjs';

const { base, outSub, sw, devPort } = appById('calc');
export default appConfig({ app: 'calc', base, outSub, sw, devPort, inputs: { index: 'index.html' } });
