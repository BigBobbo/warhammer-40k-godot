// Phase 7 end-to-end: one whole player turn of Orks vs Custodes (the
// asym_orks_vs_custodes_postdeploy save) in web/apps/game, driven only through window.__game and
// the Playwright GameDriver: the MCP bridge's get_board_state / get_legal_actions /
// dispatch_action / move_unit_to / capture_screenshot / verify_delivery, browser side.
//
// Each phase of the active player's turn: a screenshot, then the phase's own play (Movement: every
// unit that can make a Normal move goes 3" toward the board centre through moveUnitTo; the other
// phases end without acting, so no die rolls are needed), then the phase's END_* action from
// get_legal_actions. The turn is over when the active player changes. Ends with verify() (no error
// log lines, no console / page errors, phase moved on) and a report.json.
//
//   node packages/game-test/scripts/app-turn.ts [--out DIR] [--url http://host/game/]
// Output: web/test-results/game-test-app-turn/ (git-ignored).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { GameDriver } from '../src/playwright.ts';
import type { PageLike } from '../src/playwright.ts';
import { declinePendingWindows, moveUnitTo, PX_PER_INCH, resolveCoherencyRemovals } from '../src/moves.ts';
import { startAppServer, WEB } from './host-server.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state dicts

const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const out = resolve(arg('out', join(WEB, 'test-results', 'game-test-app-turn')));
mkdirSync(out, { recursive: true });
const SCENARIO = 'app_turn_orks_custodes';
const STEPS_IN = [3, 1]; // inches toward the board centre (every Custodes unit has M 6"+); 1" when 3" is refused
// Not a Godot port, so not in scenarios/ (game-test.test.ts pins that set): served to the page by a route.
const SCENARIO_JSON = readFileSync(new URL('./app-turn.scenario.json', import.meta.url), 'utf8');

interface Browser {
  newContext(o?: unknown): Promise<{
    newPage(): Promise<PageLike & { goto(u: string): Promise<unknown>; route(url: string, h: (r: { fulfill(o: { status: number; contentType: string; body: string }): Promise<void> }) => unknown): Promise<void> }>;
    close(): Promise<void>;
  }>;
  close(): Promise<void>;
}
const pw = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<Browser> } };
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await pw.chromium.launch(exe ? { executablePath: exe } : {});
const external = arg('url', '');
const server = external !== '' ? { url: external, close: async () => {} } : await startAppServer();

const log = (s: string): void => {
  process.stdout.write(`${s}\n`);
};
const report: Dict = { scenario: SCENARIO, phases: [], moves: [], verify: null, status: 'fail' };
let failure = '';
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const driver = new GameDriver(page);
  await page.route(`**/scenarios/${SCENARIO}.json`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: SCENARIO_JSON }));
  await page.goto(`${server.url}?scenario=${SCENARIO}`);
  await driver.ready();
  const marker = await driver.mark('app-turn start');
  const start = await driver.phase();
  log(`start: ${start.name} (${start.phase}), round ${start.battleRound}, player ${start.activePlayer}`);
  const player = start.activePlayer;
  let shot = 0;
  const declined: string[] = [];
  report.declined = declined;
  const answerWindows = async (): Promise<void> => {
    // The opponent's reactive stratagem windows (Disable AI: no seat answers them): StratagemDialog Decline.
    for (const w of await declinePendingWindows(driver)) {
      declined.push(w);
      log(`  declined window ${w}`);
    }
  };
  for (let guard = 0; guard < 30; guard++) {
    await answerWindows();
    const ph = await driver.phase();
    if (ph.activePlayer !== player) break;
    const label = `${String(++shot).padStart(2, '0')}_${ph.name.toLowerCase()}`;
    const avail = await driver.available();
    const types = [...new Set(avail.map((a) => String(a.type)))];
    log(`${ph.name}: ${types.join(', ')}`);
    const entry: Dict = { phase: ph.name, available: types, screenshots: [] as string[] };
    report.phases.push(entry);
    entry.screenshots.push(await driver.screenshot(join(out, `${label}.png`)));

    if (ph.name.toUpperCase() === 'MOVEMENT') {
      const st = await driver.state();
      const movers = [...new Set(avail.filter((a) => a.type === 'BEGIN_NORMAL_MOVE').map((a) => String(a.actor_unit_id)))];
      const cx = Number(st.board?.size?.width ?? 44) * PX_PER_INCH / 2;
      const cy = Number(st.board?.size?.height ?? 60) * PX_PER_INCH / 2;
      for (const uid of movers) {
        const models = ((st.units[uid]?.models ?? []) as Dict[]).filter((m) => m.alive !== false && m.position != null);
        if (models.length === 0) continue;
        const ux = models.reduce((s, m) => s + Number(m.position.x), 0) / models.length;
        const uy = models.reduce((s, m) => s + Number(m.position.y), 0) / models.length;
        const d = Math.hypot(cx - ux, cy - uy) || 1;
        // A refused drag (path over the move cap, ending on a model, ...) is reset and tried shorter, as a player would.
        for (const inches of STEPS_IN) {
          const r = await moveUnitTo(driver, uid, { dx: (inches * (cx - ux)) / d, dy: (inches * (cy - uy)) / d });
          await answerWindows();
          const moved = await driver.path(`units.${uid}.flags.moved`);
          report.moves.push({ unit: uid, inches, success: r.success, error: r.error ?? null, reset: r.reset ?? null, dispatches: r.steps.length, flags_moved: moved });
          log(`  moveUnitTo ${uid} ${inches}": ${r.success ? 'ok' : `refused (${r.error}), reset ${r.reset === true ? 'ok' : 'FAILED'}`} [${r.steps.length} dispatches]`);
          if (r.success) break;
          if (r.reset !== true) {
            failure = `${uid}: refused move not reset`;
            break;
          }
        }
        if (failure !== '') break;
      }
      if (failure !== '') break;
      entry.screenshots.push(await driver.screenshot(join(out, `${label}_after_moves.png`)));
    }

    const end = avail.find((a) => /^END_/.test(String(a.type)));
    if (end === undefined) {
      failure = `${ph.name}: no END_* action among ${types.join(', ')}`;
      break;
    }
    const r = await driver.dispatch({ ...end, player: end.player ?? player });
    entry.end = { type: end.type, success: r.success, error: r.error ?? null };
    log(`  ${end.type}: ${r.success ? 'ok' : `refused (${r.error})`} -> ${(await driver.phase()).name}`);
    if (!r.success) {
      failure = `${end.type} refused: ${r.error}`;
      break;
    }
    if ((r.result as Dict | undefined)?.trigger_coherency_removal === true) {
      // 03.03 at the end of the turn: the owner's CoherencyRemovalDialog (a human seat here).
      entry.screenshots.push(await driver.screenshot(join(out, `${label}_coherency_removal.png`)));
      if (process.argv.includes('--api-coherency')) {
        const removed = await resolveCoherencyRemovals(driver);
        report.coherency_removed = [...(report.coherency_removed ?? []), ...removed];
        log(`  coherency removal: ${removed.length} model(s) removed (${removed.slice(0, 6).join(', ')}${removed.length > 6 ? ', ...' : ''}) -> ${(await driver.phase()).name}`);
      } else {
        // The player's path: CoherencyRemovalDialog's buttons, clicked with the mouse (the first, most isolated,
        // each time), until the phase reports every unit coherent; then the board re-sends END_TURN by itself
        // (ScoringController._recheck_coherency_removal) — no END_* is dispatched here.
        const removed: string[] = [];
        for (let i = 0; i < 200; i++) {
          const sc = (await driver.path('phase_state.scoring')) as Dict | null;
          if (sc?._awaiting_coherency_removal !== true) break;
          const sel = '[data-uk-dialog="CoherencyRemovalDialog"] button[data-uk-action]';
          const text = await page.evaluate((q: string) => document.querySelector(q)?.textContent ?? null, sel);
          if (text === null) throw new Error(`03.03 pending but no CoherencyRemovalDialog button on screen (after ${removed.length} removal(s))`);
          if (i === 1) entry.screenshots.push(await driver.screenshot(join(out, `${label}_coherency_removal_after_first.png`)));
          await (page as unknown as { click(q: string): Promise<void> }).click(sel);
          await driver.idle(5000);
          removed.push(String(text));
        }
        report.coherency_removed = [...(report.coherency_removed ?? []), ...removed];
        const now = await driver.phase();
        report.coherency_auto_end_turn = now.activePlayer !== player;
        log(`  coherency removal (dialog clicks): ${removed.length} model(s) (${removed.slice(0, 3).join(' | ')}${removed.length > 3 ? ' | ...' : ''}) -> ${now.name}, player ${now.activePlayer}`);
        if (!report.coherency_auto_end_turn) {
          failure = `after the 03.03 removals the turn did not end by itself (still player ${now.activePlayer}, ${now.name})`;
          break;
        }
      }
    }
  }
  const after = await driver.phase();
  report.end = after;
  report.screenshots = [await driver.screenshot(join(out, `${String(++shot).padStart(2, '0')}_next_turn.png`))];
  const v = await driver.verify({ sinceMarker: marker });
  report.verify = v;
  // every unit offered a Normal move ended it (at 3", or 1" after a refused 3" was reset)
  const units = [...new Set(report.moves.map((m: Dict) => String(m.unit)))];
  const movedOk = units.length > 0 && units.every((u) => report.moves.some((m: Dict) => m.unit === u && m.success && m.flags_moved === true));
  if (failure === '' && after.activePlayer === player) failure = `the turn did not end (still player ${player}, ${after.name})`;
  if (failure === '' && !movedOk) failure = 'a unit offered a Normal move did not end one (or no unit could move)';
  if (failure === '' && v.verdict !== 'PASS') failure = `verify FAIL: ${v.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join(' | ')}`;
  report.status = failure === '' ? 'pass' : 'fail';
  log(`end: ${after.name}, round ${after.battleRound}, player ${after.activePlayer}; verify ${v.verdict}`);
  await ctx.close();
} catch (e) {
  failure = e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e);
} finally {
  await server.close();
  await browser.close();
}
report.failure = failure;
writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2));
log(`${failure === '' ? 'PASS' : `FAIL: ${failure}`}; output ${out}`);
if (failure !== '') process.exitCode = 1;
