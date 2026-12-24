import { build } from '/home/user/warhammer-40k-godot/web/node_modules/vite/dist/node/index.js';
const web = '/home/user/warhammer-40k-godot/web';
await build({ configFile: `${web}/apps/game/vite.config.mjs`, logLevel: 'warn', build: { outDir: `${web}/.build/game-e2e-cloud`, emptyOutDir: true } });
console.log('built');
