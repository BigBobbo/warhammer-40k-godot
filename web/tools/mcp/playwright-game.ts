// A Playwright MCP server for agents, on the web game app with the test hook
// (Phase 7: the Godot MCP bridge -> Playwright + window.__game, .llm/mcp-to-playwright.md).
//
//   .mcp.json (repo root) starts it as the "w40k-game" MCP server; by hand:
//   node web/tools/mcp/playwright-game.ts      (MCP over stdio; logs on stderr)
//
// What it does, in order:
//   1. builds web/apps/game with VITE_W40K_TEST_HOOK=1 (main.ts installs window.__game, the
//      @w40k/game-test API; release builds leave it out) into web/.build/mcp-game
//      (SKIP_BUILD=1 reuses the last build);
//   2. previews it at http://127.0.0.1:<W40K_MCP_GAME_PORT, default 5181>/game/ with the same
//      read-only mounts as the game-test e2e server (packages/game-test/scripts/host-server.ts):
//      /scenarios/<id>.json (packages/game-test/scenarios), /fixtures/<name>.w40ksave
//      (40k/tests/saves, then 40k/saves) and /engine-data/<file>, so ?scenario=<id> loads a
//      ported scenario (apps/game/src/ui/test-host.ts);
//   3. writes the URL to web/.build/mcp-game-url.txt and stderr;
//   4. runs @playwright/mcp (pinned; fetched by npx on first use) on this process's stdio:
//      headless Chromium (PLAYWRIGHT_CHROMIUM_EXECUTABLE, else the container's
//      /opt/pw-browsers/chromium, else Playwright's own), an in-memory profile, screenshots under
//      web/.build/mcp-output.
// An agent then uses the MCP tools: browser_navigate to <url>?scenario=<id>, browser_evaluate on
// window.__game (phase(), getState(), availableActions(), dispatch(a), selectUnit(id),
// waitForIdle(), logs()), browser_click / browser_snapshot, browser_take_screenshot.
// Nothing else may write to stdout: it is the MCP channel.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLAYWRIGHT_MCP = '@playwright/mcp@0.0.88';
const here = fileURLToPath(new URL('.', import.meta.url));
const WEB = resolve(here, '../..');
const REPO = resolve(WEB, '..');
const APP = join(WEB, 'apps/game');
const OUT = join(WEB, '.build/mcp-game');
const GENERATED = join(WEB, 'packages/engine/src/data/generated');
const SCENARIO_DIR = join(WEB, 'packages/game-test/scenarios');
const FIXTURE_DIRS = [join(REPO, '40k/tests/saves'), join(REPO, '40k/saves')];
const PORT = Number(process.env.W40K_MCP_GAME_PORT ?? 5181);

const log = (m: string): void => void process.stderr.write(`[w40k-game mcp] ${m}\n`);
// Until the MCP server owns stdout, anything printed (Vite, plugins) goes to stderr.
const realStdoutWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => (process.stderr.write as (...a: unknown[]) => boolean)(chunk, ...rest)) as typeof process.stdout.write;
console.log = (...a: unknown[]) => log(a.map(String).join(' '));

type Req = { url?: string };
type Res = { setHeader(k: string, v: string): void; end(b: string | Uint8Array): void; statusCode: number };
function mount(req: Req, res: Res, next: () => void): void {
  const url = decodeURIComponent((req.url ?? '').split('?')[0]);
  let file: string | null = null;
  let type = 'application/json';
  let m: RegExpExecArray | null;
  if ((m = /\/engine-data\/([\w.-]+\.json)$/.exec(url))) file = join(GENERATED, m[1]);
  else if ((m = /\/fixtures\/([^/]+)\.w40ksave$/.exec(url))) {
    file = FIXTURE_DIRS.map((d) => join(d, `${m![1]}.w40ksave`)).find((f) => existsSync(f)) ?? null;
    type = 'text/plain';
  } else if ((m = /\/scenarios\/([\w.-]+)\.json$/.exec(url))) file = join(SCENARIO_DIR, `${m[1]}.json`);
  if (file === null) return next();
  if (!existsSync(file)) {
    res.statusCode = 404;
    res.end(`not found: ${url}`);
    return;
  }
  res.setHeader('Content-Type', type);
  res.end(readFileSync(file));
}

function chromiumExecutable(): string | null {
  for (const c of [process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, '/opt/pw-browsers/chromium']) if (c && existsSync(c)) return c;
  return null;
}

process.env.VITE_W40K_TEST_HOOK = '1';
const { build, preview } = (await import('vite')) as unknown as {
  build(c: unknown): Promise<unknown>;
  preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
};
const configFile = join(APP, 'vite.config.mjs');
if (process.env.SKIP_BUILD !== '1' || !existsSync(join(OUT, 'index.html'))) {
  log(`building the game app with VITE_W40K_TEST_HOOK=1 -> ${OUT}`);
  await build({ configFile, logLevel: 'warn', build: { outDir: OUT, emptyOutDir: true } });
}
const plugin = { name: 'w40k-mcp-mounts', configurePreviewServer(s: { middlewares: { use(fn: typeof mount): void } }) { s.middlewares.use(mount); } };
const server = await preview({ configFile, logLevel: 'warn', plugins: [plugin], build: { outDir: OUT }, preview: { port: PORT, strictPort: false, host: '127.0.0.1' } });
const local = server.resolvedUrls.local[0];
const url = local.endsWith('/game/') ? local : `${local.replace(/\/$/, '')}/game/`;
mkdirSync(join(WEB, '.build'), { recursive: true });
writeFileSync(join(WEB, '.build/mcp-game-url.txt'), `${url}\n`);
log(`game app with window.__game: ${url}  (?scenario=<id>: ${SCENARIO_DIR})`);

const exe = chromiumExecutable();
const args = ['-y', PLAYWRIGHT_MCP, '--headless', '--isolated', '--browser', 'chromium', '--viewport-size', '1280,900', '--output-dir', join(WEB, '.build/mcp-output')];
if (exe !== null) args.push('--executable-path', exe);
log(`starting ${PLAYWRIGHT_MCP}${exe ? ` (chromium ${exe})` : ''}`);
process.stdout.write = realStdoutWrite;
const child = spawn('npx', args, { stdio: 'inherit', cwd: REPO, env: process.env });
const stop = async (code: number): Promise<void> => {
  await server.close().catch(() => {});
  process.exit(code);
};
child.on('exit', (code) => void stop(code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child.kill(sig));
