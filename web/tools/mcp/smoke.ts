// End-to-end check of the "w40k-game" MCP server (.mcp.json): an MCP client over stdio that drives
// one ported scenario through the server's tools only, the way an agent would.
//
//   node web/tools/mcp/smoke.ts [scenario-id]      (default movement_lock_mode)
//
// Starts the server from .mcp.json, lists its tools, then: browser_navigate to
// <game url>?scenario=<id>; waits for #app[data-ready]; plays the scenario's steps with
// browser_evaluate on window.__game (dispatch_action / expect_action_result / expect_state /
// select_unit / wait_seconds) and browser_take_screenshot (screenshot); finally checks the page logged
// no error (__game.errors()). Screenshots land in web/.build/mcp-output. Exit 0 = every step passed.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- JSON-RPC payloads

const here = fileURLToPath(new URL('.', import.meta.url));
const WEB = resolve(here, '../..');
const REPO = resolve(WEB, '..');
const id = process.argv[2] ?? 'movement_lock_mode';
const SHOTS = join(WEB, '.build/mcp-output');
mkdirSync(SHOTS, { recursive: true });
const scenario = JSON.parse(readFileSync(join(WEB, 'packages/game-test/scenarios', `${id}.json`), 'utf8')) as Dict;
const cfg = (JSON.parse(readFileSync(join(REPO, '.mcp.json'), 'utf8')) as Dict).mcpServers['w40k-game'] as Dict;

const srv = spawn(cfg.command, cfg.args, { cwd: REPO, env: { ...process.env, ...(cfg.env ?? {}) }, stdio: ['pipe', 'pipe', 'pipe'] });
let serverLog = '';
srv.stderr.on('data', (d: Buffer) => { serverLog += d.toString(); });
let buf = '';
const pending = new Map<number, (m: Dict) => void>();
srv.stdout.on('data', (d: Buffer) => {
  buf += d.toString();
  let i: number;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line === '') continue;
    const m = JSON.parse(line) as Dict;
    if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)!(m); pending.delete(m.id); }
  }
});
let nextId = 1;
const rpc = (method: string, params: Dict = {}): Promise<Dict> => new Promise((res, rej) => {
  const rid = nextId++;
  const t = setTimeout(() => rej(new Error(`${method}: no answer in 300 s\n${serverLog.slice(-2000)}`)), 300_000);
  pending.set(rid, (m) => { clearTimeout(t); if (m.error) rej(new Error(`${method}: ${JSON.stringify(m.error)}`)); else res(m.result as Dict); });
  srv.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: rid, method, params })}\n`);
});
const text = (r: Dict): string => ((r.content ?? []) as Dict[]).filter((c) => c.type === 'text').map((c) => String(c.text)).join('\n');
const tool = async (name: string, args: Dict = {}): Promise<string> => {
  const r = await rpc('tools/call', { name, arguments: args });
  if (r.isError) throw new Error(`${name} failed: ${text(r)}`);
  return text(r);
};
/** browser_evaluate a page function; its JSON result (the server prints it under "### Result"). */
const evaluate = async (fn: string): Promise<unknown> => {
  const out = await tool('browser_evaluate', { function: fn });
  const m = /### Result\s*\n([\s\S]*?)(?:\n### |$)/.exec(out);
  const body = (m ? m[1] : out).trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  try { return JSON.parse(body); } catch { return body; }
};
const getPath = (o: unknown, path: string): unknown => path.split('.').reduce<unknown>((v, k) => (v === null || v === undefined ? undefined : (v as Dict)[k]), o);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

let failed = 0;
const step = (ok: boolean, what: string): void => {
  if (!ok) failed++;
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${what}\n`);
};

try {
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'w40k-mcp-smoke', version: '1' } });
  srv.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  process.stdout.write(`server: ${init.serverInfo?.name} ${init.serverInfo?.version}\n`);
  const tools = ((await rpc('tools/list')).tools as Dict[]).map((t) => String(t.name));
  process.stdout.write(`tools (${tools.length}): ${tools.join(', ')}\n`);
  const url = readFileSync(join(WEB, '.build/mcp-game-url.txt'), 'utf8').trim();
  process.stdout.write(`navigate: ${url}?scenario=${id}\n`);
  await tool('browser_navigate', { url: `${url}?scenario=${id}` });
  const ready = await evaluate(`async () => { for (let i = 0; i < 600; i++) { const a = document.querySelector('#app'); if (a && a.getAttribute('data-ready') === 'true') return true; const e = document.querySelector('#boot-error'); if (e && e.textContent) return 'boot error: ' + e.textContent; await new Promise((r) => setTimeout(r, 100)); } return 'timeout'; }`);
  step(ready === true, `page ready with window.__game (${String(ready)})`);
  const mark = await evaluate('() => window.__game.mark("mcp-smoke")');
  let last: Dict | null = null;
  for (const [i, s] of (scenario.steps as Dict[]).entries()) {
    const label = `#${i} ${s.act}`;
    switch (s.act) {
      case 'wait_seconds':
        await evaluate('async () => { await window.__game.waitForIdle(2000); return true; }');
        step(true, `${label} (waitForIdle)`);
        break;
      case 'dispatch_action':
        last = (await evaluate(`async () => window.__game.dispatch(${JSON.stringify(s.action)})`)) as Dict;
        step(typeof last === 'object' && last !== null, `${label} ${s.action.type} -> success=${String(last?.success)}${last?.error ? ` (${last.error})` : ''}`);
        break;
      case 'expect_action_result': {
        const v = getPath(last, s.path);
        step(same(v, s.equals), `${label} ${s.path} == ${JSON.stringify(s.equals)} (got ${JSON.stringify(v)})`);
        break;
      }
      case 'expect_state': {
        const v = await evaluate(`() => window.__game.getPath(${JSON.stringify(s.path)})`);
        const ok = 'equals' in s ? same(v, s.equals) : 'not_equals' in s ? !same(v, s.not_equals) : v !== undefined && v !== null;
        step(ok, `${label} ${s.path} ${'equals' in s ? `== ${JSON.stringify(s.equals)}` : 'not_equals' in s ? `!= ${JSON.stringify(s.not_equals)}` : 'exists'} (got ${JSON.stringify(v)})`);
        break;
      }
      case 'select_unit': {
        await evaluate(`async () => { await window.__game.selectUnit(${JSON.stringify(s.unit_id)}); return window.__game.selectedUnit(); }`);
        const sel = await evaluate('() => window.__game.selectedUnit()');
        step(sel === s.unit_id, `${label} ${s.unit_id} (selected ${JSON.stringify(sel)})`);
        break;
      }
      case 'screenshot': {
        const file = join(SHOTS, `${id}-${String(s.label ?? i)}.png`);
        await tool('browser_take_screenshot', { filename: file });
        const f = existsSync(file) ? file : '(missing)';
        step(f !== '(missing)', `${label} ${s.label} -> ${f}`);
        break;
      }
      case 'verify_delivery': {
        // GameDriver.verify (packages/game-test/src/playwright.ts) over MCP: __game present, no error lines since the
        // start marker, the expected phase, the state assertions; console errors from browser_console_messages.
        const present = await evaluate('() => typeof window.__game === "object"');
        const errs = (await evaluate(`() => window.__game.errors(${JSON.stringify(mark)})`)) as unknown[];
        const ph = (await evaluate('() => window.__game.phase()')) as Dict;
        const checks: string[] = [];
        let ok = present === true && Array.isArray(errs) && errs.length === 0;
        checks.push(`game.present ${String(present)}`, `log.no_errors ${Array.isArray(errs) ? errs.length : '?'}`);
        if (s.expected_phase !== undefined) {
          const pOk = typeof s.expected_phase === 'number' ? ph.phase === s.expected_phase : ph.name === s.expected_phase;
          ok &&= pOk;
          checks.push(`phase ${ph.name}(${ph.phase}) vs ${String(s.expected_phase)}`);
        }
        for (const a of (s.assertions ?? []) as Dict[]) {
          const v = await evaluate(`() => window.__game.getPath(${JSON.stringify(a.path)})`);
          const aOk = 'equals' in a ? same(v, a.equals) : v !== undefined && v !== null;
          ok &&= aOk;
          checks.push(`assert ${a.label ?? a.path}: ${JSON.stringify(v)}`);
        }
        const console_ = await tool('browser_console_messages', {}).catch(() => '');
        const consoleErr = console_.split('\n').filter((l) => /^\s*-?\s*\[ERROR\]/i.test(l));
        ok &&= consoleErr.length === 0;
        checks.push(`page.no_errors ${consoleErr.length}`);
        step(ok, `${label} verdict ${ok ? 'PASS' : 'FAIL'} (${checks.join('; ')})`);
        break;
      }
      default:
        step(false, `${label}: not handled by this smoke client`);
    }
  }
  const errs = await evaluate(`() => window.__game.errors(${JSON.stringify(mark)})`);
  step(Array.isArray(errs) && errs.length === 0, `no page errors since the start (${Array.isArray(errs) ? errs.length : JSON.stringify(errs)})`);
} catch (e) {
  failed++;
  process.stdout.write(`FAIL  ${(e as Error).message}\n`);
} finally {
  await rpc('tools/call', { name: 'browser_close', arguments: {} }).catch(() => {});
  srv.kill('SIGTERM');
}
process.stdout.write(`${failed === 0 ? 'ALL PASS' : `${failed} FAILED`} — scenario ${id} through the w40k-game MCP server\n`);
process.exit(failed === 0 ? 0 : 1);
