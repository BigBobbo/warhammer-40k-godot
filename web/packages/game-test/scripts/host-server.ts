// Builds the game-test host (host/: the engine-only TEST HOST, not a player
// board) with Vite and serves it with three read-only mounts:
// /engine-data/<file> (the engine's src/data/generated tables),
// /fixtures/<name>.w40ksave (40k/tests/saves, then 40k/saves: the fixtures
// ScenarioRunner.gd loads) and /scenarios/<id>.json (this package's ported
// scenarios). Used by scripts/e2e.ts; `node scripts/host-server.ts` serves it
// for a manual look (prints the URL); `--app` serves the game app instead
// (startAppServer).

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
export const PKG = resolve(here, '..');
export const WEB = resolve(PKG, '../..');
export const REPO = resolve(WEB, '..');
const GENERATED = resolve(WEB, 'packages/engine/src/data/generated');
const FIXTURE_DIRS = [resolve(REPO, '40k/tests/saves'), resolve(REPO, '40k/saves')];
export const SCENARIO_DIR = resolve(PKG, 'scenarios');
/** Web-only scenarios (no Godot original, so not in the ported list the tests pin): served at /scenarios/<id>.json too. */
export const WEB_ONLY_SCENARIO_DIR = resolve(SCENARIO_DIR, 'web-only');

export function fixtureFile(name: string): string | null {
  for (const d of FIXTURE_DIRS) {
    const f = join(d, `${name}.w40ksave`);
    if (existsSync(f)) return f;
  }
  return null;
}

type Req = { url?: string };
type Res = { setHeader(k: string, v: string): void; end(b: string | Uint8Array): void; statusCode: number };

function mount(req: Req, res: Res, next: () => void): void {
  const url = decodeURIComponent((req.url ?? '').split('?')[0]);
  let file: string | null = null;
  let type = 'application/json';
  let m: RegExpExecArray | null;
  if ((m = /\/engine-data\/([\w.-]+\.json)$/.exec(url))) file = join(GENERATED, m[1]);
  else if ((m = /\/fixtures\/([^/]+)\.w40ksave$/.exec(url))) {
    file = fixtureFile(m[1]);
    type = 'application/octet-stream';
  } else if ((m = /\/scenarios\/([\w.-]+)\.json$/.exec(url))) {
    // the Playwright twins' scenarios (Z5, twins/derive.ts) live in scenarios/twins/ so e2e.ts does not play them as ports
    file = join(SCENARIO_DIR, `${m[1]}.json`);
    if (!existsSync(file) && m[1].startsWith('twin_')) file = join(SCENARIO_DIR, 'twins', `${m[1]}.json`);
    if (!existsSync(file)) file = join(WEB_ONLY_SCENARIO_DIR, `${m[1]}.json`);
  }
  else return next();
  if (file === null || !existsSync(file)) {
    res.statusCode = 404;
    res.end('');
    return;
  }
  res.setHeader('content-type', type);
  res.end(readFileSync(file));
}

export interface HostServer {
  url: string;
  close(): Promise<void>;
}

export async function startHostServer(): Promise<HostServer> {
  const { build, preview } = (await import('vite')) as unknown as {
    build(c: unknown): Promise<unknown>;
    preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
  };
  const plugin = {
    name: 'game-test-mounts',
    configurePreviewServer(server: { middlewares: { use(fn: (req: Req, res: Res, next: () => void) => void): void } }) {
      server.middlewares.use(mount);
    },
  };
  const config = {
    root: resolve(PKG, 'host'),
    base: './',
    logLevel: 'warn',
    configFile: false,
    plugins: [plugin],
    build: { outDir: join(WEB, '.build', 'game-test-host'), emptyOutDir: true, target: 'es2022', minify: false, chunkSizeWarningLimit: 20_000 },
  };
  await build(config);
  const server = await preview({ ...config, preview: { port: 0, strictPort: false, host: '127.0.0.1' } });
  return { url: server.resolvedUrls.local[0], close: () => server.close() };
}

/**
 * The game app (web/apps/game) built with its own Vite config and previewed at
 * /game/ with the same three mounts, so its ?scenario=<id> (src/ui/test-host.ts)
 * finds the ported scenarios and their fixtures.
 */
export async function startAppServer(appDir = resolve(WEB, 'apps/game')): Promise<HostServer> {
  const { build, preview } = (await import('vite')) as unknown as {
    build(c: unknown): Promise<unknown>;
    preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
  };
  const plugin = {
    name: 'game-test-mounts',
    configurePreviewServer(server: { middlewares: { use(fn: (req: Req, res: Res, next: () => void) => void): void } }) {
      server.middlewares.use(mount);
    },
  };
  const configFile = join(appDir, 'vite.config.mjs');
  const outDir = join(WEB, '.build', 'game-test-app');
  process.env.VITE_W40K_TEST_HOOK = '1'; // a test build: main.ts installs window.__game (release builds leave it out)
  if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  const server = await preview({ configFile, logLevel: 'warn', plugins: [plugin], build: { outDir }, preview: { port: 0, strictPort: false, host: '127.0.0.1' } });
  const u = server.resolvedUrls.local[0];
  return { url: u.endsWith('/game/') ? u : `${u.replace(/\/$/, '')}/game/`, close: () => server.close() };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes('--app')) {
    const s = await startAppServer();
    process.stdout.write(`game app (with game-test mounts): ${s.url}?scenario=<id>\n`);
  } else {
    const s = await startHostServer();
    process.stdout.write(`game-test host: ${s.url}?scenario=<id> | ?fixture=<save>&phase=<n>&seed=<n>\n`);
  }
}
