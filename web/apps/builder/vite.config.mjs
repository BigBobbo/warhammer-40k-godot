// Army Builder (/): Vite root src/, public files public/ (js/parser.js, the classic loose-text parser, and
// js/vendor/three-LICENSE.txt, both served verbatim at their old URLs), output web/dist itself (base '/'), no
// service worker (Phase 0, .llm/phase0-workspace-design.md §2.2). index.html is the legacy page byte for byte: its
// /css/style.css link and its inline import('/js/builder/main.js') resolve inside this Vite root. Built first by
// build-all.mjs, without emptying web/dist (dist/calc and dist/terrain live under it).
// Build: cd web && npm run build. Dev: npm run dev:builder.
import { appConfig } from '../../tools/vite/app-preset.mjs';
import { appById } from '../../tools/vite/apps.mjs';

const { base, outSub, sw, devPort } = appById('builder');
export default appConfig({ app: 'builder', base, outSub, sw, devPort });
