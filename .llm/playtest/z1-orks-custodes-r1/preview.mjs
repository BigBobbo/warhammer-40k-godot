import { preview } from '/home/user/warhammer-40k-godot/web/node_modules/vite/dist/node/index.js';
const web = '/home/user/warhammer-40k-godot/web';
const srv = await preview({ configFile: `${web}/apps/game/vite.config.mjs`, logLevel: 'warn', build: { outDir: `${web}/.build/game-e2e-cloud` }, preview: { port: 19481, host: '127.0.0.1', strictPort: true } });
console.log('PREVIEW', srv.resolvedUrls.local[0]);
