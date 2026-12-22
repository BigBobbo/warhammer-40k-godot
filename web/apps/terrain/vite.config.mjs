// Terrain Setup (/terrain/): Vite root src/, public files public/, output web/dist/terrain, a generated service worker
// (Phase 0, .llm/phase0-workspace-design.md §2.2). Build: cd web && npm run build. Dev: npm run dev:terrain.
import { appConfig } from '../../tools/vite/app-preset.mjs';
import { appById } from '../../tools/vite/apps.mjs';

const { base, outSub, sw, devPort } = appById('terrain');
export default appConfig({ app: 'terrain', base, outSub, sw, devPort });
