// Ported Godot windowed scenarios in a browser game, through window.__game
// and the Playwright driver (src/playwright.ts): every scenario in scenarios/
// on a desktop viewport and a phone (Pixel 7 emulation), screenshots per
// scenario step, and verify_delivery at the end of each run (no error lines,
// no console / page errors). Target: the game-test host (default), or any
// page given by --url that installs window.__game and loads ?scenario=<id>
// (the board; web/apps/game via --app).
//
//   npm run test:e2e -w @w40k/game-test [-- --only <id>] [-- --out DIR] [-- --url http://host/game/ | -- --app]
// --app: web/apps/game built and previewed with the fixture / scenario mounts (startAppServer).
// Output: web/test-results/game-test/<viewport>/<id>/ (git-ignored) + report.json.

import { pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { GameDriver } from '../src/playwright.ts';
import type { PageLike, ScenarioReport } from '../src/playwright.ts';
import type { Scenario } from '../src/scenario.ts';
import { SCENARIO_DIR, startAppServer, startHostServer, WEB } from './host-server.ts';

const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const out = resolve(arg('out', join(WEB, 'test-results', process.argv.includes('--app') ? 'game-test-app' : 'game-test')));
const only = arg('only', '');
mkdirSync(out, { recursive: true });

const scenarios: Scenario[] = readdirSync(SCENARIO_DIR)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => JSON.parse(readFileSync(join(SCENARIO_DIR, f), 'utf8')) as Scenario)
  .filter((s) => only === '' || s.id === only);

interface Browser {
  newContext(o?: unknown): Promise<{ newPage(): Promise<PageLike & { goto(u: string): Promise<unknown> }>; close(): Promise<void> }>;
  close(): Promise<void>;
}
const pw = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<Browser> }; devices: { [name: string]: Record<string, unknown> } };
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await pw.chromium.launch(exe ? { executablePath: exe } : {});
const VIEWPORTS: { [name: string]: Record<string, unknown> } = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  phone: { ...pw.devices['Pixel 7'] },
};

const external = arg('url', '');
const target = process.argv.includes('--app') ? 'app' : external !== '' ? 'url' : 'host';
const server = target === 'url' ? { url: external, close: async () => {} } : target === 'app' ? await startAppServer() : await startHostServer();
const reports: ScenarioReport[] = [];
try {
  for (const sc of scenarios) {
    for (const vp of sc.viewports ?? ['desktop', 'phone']) {
      const ctx = await pinned(browser.newContext(VIEWPORTS[vp]));
      const page = await ctx.newPage();
      const driver = new GameDriver(page);
      const dir = join(out, vp, sc.id);
      mkdirSync(dir, { recursive: true });
      let rep: ScenarioReport;
      try {
        await page.goto(`${server.url}?scenario=${encodeURIComponent(sc.id)}`);
        await driver.ready();
        rep = await driver.runScenario(sc, { shotDir: dir, viewport: vp });
      } catch (e) {
        rep = { id: sc.id, viewport: vp, status: 'fail', steps: [{ index: -1, act: 'boot', status: 'fail', detail: e instanceof Error ? e.message : String(e) }], verify: null, screenshots: [] };
      }
      reports.push(rep);
      writeFileSync(join(dir, 'report.json'), JSON.stringify(rep, null, 2));
      const bad = rep.steps.find((s) => s.status !== 'pass');
      process.stdout.write(`${rep.status === 'pass' ? 'PASS' : 'FAIL'} ${vp.padEnd(7)} ${sc.id}: ${rep.steps.length} steps, ${rep.screenshots.length} screenshots, verify ${rep.verify?.verdict ?? '-'}${bad ? ` — step ${bad.index} ${bad.act}: ${bad.detail}` : ''}\n`);
      if (rep.verify && rep.verify.verdict !== 'PASS') for (const c of rep.verify.checks.filter((x) => !x.ok)) process.stdout.write(`    verify ${c.name}: ${c.detail}\n`);
      await ctx.close();
    }
  }
} finally {
  await server.close();
  await browser.close();
}
writeFileSync(join(out, 'report.json'), JSON.stringify(reports, null, 2));
const failed = reports.filter((r) => r.status !== 'pass');
process.stdout.write(`\n${reports.length - failed.length}/${reports.length} scenario runs passed; output ${out}\n`);
if (failed.length > 0) process.exitCode = 1;
