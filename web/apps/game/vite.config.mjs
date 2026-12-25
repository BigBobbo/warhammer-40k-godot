// The game app's Vite build: the workspace app preset (web/tools/vite/app-preset.mjs: version plugin, service
// worker with this version's SHELL) with apps/game as the app directory (root src/, publicDir public/), served
// at /game/. Plus `virtual:w40k-releases`: the newest releases of 40k/data/version_history.json for What's New
// (the version plugin keeps only the version string of the changelog in bundles).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { appConfig } from '../../tools/vite/app-preset.mjs';
import { appById } from '../../tools/vite/apps.mjs';
import { VERSION_HISTORY } from '../../tools/vite/version-plugin.mjs';

const APP_DIR = fileURLToPath(new URL('.', import.meta.url)).replace(/\/$/, '');
const RELEASES = 'virtual:w40k-releases';

function releasesPlugin(n = 8) {
  return {
    name: 'w40k-releases',
    resolveId(id) {
      return id === RELEASES ? '\0' + RELEASES : undefined;
    },
    load(id) {
      if (id !== '\0' + RELEASES) return undefined;
      const h = JSON.parse(readFileSync(VERSION_HISTORY, 'utf8'));
      const rel = (h.releases ?? []).slice(0, n).map((r) => ({ version: String(r.version), date: String(r.date ?? ''), summary: String(r.summary ?? ''), changes: (r.changes ?? []).map(String) }));
      return `export default ${JSON.stringify(rel)};`;
    },
  };
}

// The web Combat Calc's attack math (web/apps/calc/src/engine.mjs) for the in-game Mathhammer panel
// (the HUD's Mathhammer tab, src/ui/mount.ts): aliased as @w40k/calc-engine, as the ui-kit demo does (demo/vite.config.ts).
const CALC_ENGINE = fileURLToPath(new URL('../calc/src/engine.mjs', import.meta.url));

const { base: at, outSub, sw, devPort } = appById('game');
const base = appConfig({ app: 'game', base: at, outSub, sw, devPort, appDir: APP_DIR });
export default {
  ...base,
  plugins: [releasesPlugin(), ...base.plugins],
  resolve: { ...(base.resolve ?? {}), alias: [...((base.resolve ?? {}).alias ?? []), { find: /^@w40k\/calc-engine$/, replacement: CALC_ENGINE }] },
  server: { ...base.server, host: '127.0.0.1' },
};
