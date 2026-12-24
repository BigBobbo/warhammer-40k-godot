// The web game app with the test hook (window.__game), built and previewed with the game-test
// mounts: shared by the w40k-game MCP server (playwright-game.ts) and the LLM critic's
// screenshots (critic-shots.ts).
//
//   1. builds web/apps/game with VITE_W40K_TEST_HOOK=1 into web/.build/mcp-game
//      (skipBuild reuses the last build when there is one);
//   2. previews it at http://127.0.0.1:<port>/game/ with read-only mounts:
//      /scenarios/<id>.json (the extra scenario dirs first, then packages/game-test/scenarios),
//      /fixtures/<name>.w40ksave (the extra fixture dirs first, then 40k/tests/saves, 40k/saves)
//      and /engine-data/<file>, so ?scenario=<id> loads a scenario (apps/game/src/ui/test-host.ts).

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
export const WEB = resolve(here, '../..');
export const REPO = resolve(WEB, '..');
const APP = join(WEB, 'apps/game');
export const OUT = join(WEB, '.build/mcp-game');
const GENERATED = join(WEB, 'packages/engine/src/data/generated');
export const SCENARIO_DIR = join(WEB, 'packages/game-test/scenarios');
const FIXTURE_DIRS = [join(REPO, '40k/tests/saves'), join(REPO, '40k/saves')];

export interface GamePreviewOptions {
  port?: number;
  /** Reuse web/.build/mcp-game when it exists. */
  skipBuild?: boolean;
  /** Looked up before packages/game-test/scenarios. */
  scenarioDirs?: string[];
  /** Looked up before 40k/tests/saves and 40k/saves. */
  fixtureDirs?: string[];
  log?: (m: string) => void;
}

export interface GamePreview {
  /** http://127.0.0.1:<port>/game/ */
  url: string;
  close(): Promise<void>;
}

type Req = { url?: string };
type Res = { setHeader(k: string, v: string): void; end(b: string | Uint8Array): void; statusCode: number };

export async function startGamePreview(o: GamePreviewOptions = {}): Promise<GamePreview> {
  const { readFileSync } = await import('node:fs');
  const log = o.log ?? ((): void => {});
  const scenarioDirs = [...(o.scenarioDirs ?? []), SCENARIO_DIR];
  const fixtureDirs = [...(o.fixtureDirs ?? []), ...FIXTURE_DIRS];
  const mount = (req: Req, res: Res, next: () => void): void => {
    const url = decodeURIComponent((req.url ?? '').split('?')[0]);
    let file: string | null = null;
    let type = 'application/json';
    let m: RegExpExecArray | null;
    if ((m = /\/engine-data\/([\w.-]+\.json)$/.exec(url))) file = join(GENERATED, m[1]);
    else if ((m = /\/fixtures\/([^/]+)\.w40ksave$/.exec(url))) {
      file = fixtureDirs.map((d) => join(d, `${m![1]}.w40ksave`)).find((f) => existsSync(f)) ?? null;
      type = 'text/plain';
    } else if ((m = /\/scenarios\/([\w.-]+)\.json$/.exec(url))) {
      file = scenarioDirs.map((d) => join(d, `${m![1]}.json`)).find((f) => existsSync(f)) ?? join(SCENARIO_DIR, `${m[1]}.json`);
    }
    if (file === null) return next();
    if (!existsSync(file)) {
      res.statusCode = 404;
      res.end(`not found: ${url}`);
      return;
    }
    res.setHeader('Content-Type', type);
    res.end(readFileSync(file));
  };

  process.env.VITE_W40K_TEST_HOOK = '1';
  const { build, preview } = (await import('vite')) as unknown as {
    build(c: unknown): Promise<unknown>;
    preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
  };
  const configFile = join(APP, 'vite.config.mjs');
  if (o.skipBuild !== true || !existsSync(join(OUT, 'index.html'))) {
    log(`building the game app with VITE_W40K_TEST_HOOK=1 -> ${OUT}`);
    await build({ configFile, logLevel: 'warn', build: { outDir: OUT, emptyOutDir: true } });
  }
  const plugin = { name: 'w40k-mcp-mounts', configurePreviewServer(s: { middlewares: { use(fn: typeof mount): void } }) { s.middlewares.use(mount); } };
  const server = await preview({ configFile, logLevel: 'warn', plugins: [plugin], build: { outDir: OUT }, preview: { port: o.port ?? 5181, strictPort: false, host: '127.0.0.1' } });
  const local = server.resolvedUrls.local[0];
  const url = local.endsWith('/game/') ? local : `${local.replace(/\/$/, '')}/game/`;
  return { url, close: () => server.close() };
}

export function chromiumExecutable(): string | null {
  for (const c of [process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, '/opt/pw-browsers/chromium']) if (c && existsSync(c)) return c;
  return null;
}
