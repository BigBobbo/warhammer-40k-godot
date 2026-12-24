// The test host's scenario set-up order (Z5): Godot's ScenarioRunner runs a scenario's set-up AFTER
// transition_to_phase; the web test host applies test_setup before it unless the scenario says
// test_setup_after_transition: true (or the page has ?setup=after). Proof on the app: the fixture
// asym_orks_vs_custodes_postdeploy (Command phase), transition_to_phase 7 (Movement: its entry
// initialises phase_state.movement), test_setup writes phase_state.movement.setup_probe = 1.
//   before (default): the Movement entry replaces phase_state.movement -> the probe is gone;
//   after (Godot's order): the write lands on the entered phase -> the probe is there.
//
//   node packages/game-test/scripts/setup-order.ts

import { existsSync } from 'node:fs';
import { GameDriver } from '../src/playwright.ts';
import type { PageLike } from '../src/playwright.ts';
import { startAppServer } from './host-server.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state dicts
type Page = PageLike & {
  goto(u: string): Promise<unknown>;
  route(url: string, h: (r: { fulfill(o: { status: number; contentType: string; body: string }): Promise<void> }) => unknown): Promise<void>;
};
interface Browser {
  newContext(o?: unknown): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }>;
  close(): Promise<void>;
}
const pw = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<Browser> } };
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await pw.chromium.launch(exe ? { executablePath: exe } : {});
const server = await startAppServer();
const CASES = [
  { id: 'before', after: false, query: '', want: undefined },
  { id: 'after', after: true, query: '', want: 1 },
  { id: 'after_query', after: false, query: '&setup=after', want: 1 },
];
let failed = 0;
try {
  for (const c of CASES) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await ctx.newPage();
      const d = new GameDriver(page);
      const sc: Dict = { id: `setup_order_${c.id}`, fixture: 'asym_orks_vs_custodes_postdeploy', disable_ai: true, transition_to_phase: 7, test_setup: { writes: [{ path: 'phase_state.movement.setup_probe', value: 1 }] }, steps: [] };
      if (c.after) sc.test_setup_after_transition = true;
      await page.route(`**/scenarios/${sc.id}.json`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(sc) }));
      await page.goto(`${server.url}?scenario=${sc.id}${c.query}`);
      await d.ready();
      const st = await d.state();
      const probe = st.phase_state?.movement?.setup_probe;
      const ok = Number(st.meta?.phase) === 7 && probe === c.want;
      const v = await d.verify();
      if (!ok || v.verdict !== 'PASS') failed += 1;
      process.stdout.write(`${c.id}: phase ${st.meta?.phase}, phase_state.movement.setup_probe ${String(probe)} (want ${String(c.want)}), verify ${v.verdict} — ${ok && v.verdict === 'PASS' ? 'PASS' : 'FAIL'}\n`);
    } finally {
      await ctx.close();
    }
  }
} finally {
  await server.close();
  await browser.close();
}
process.stdout.write(`${CASES.length - failed}/${CASES.length} passed\n`);
if (failed > 0) process.exitCode = 1;
