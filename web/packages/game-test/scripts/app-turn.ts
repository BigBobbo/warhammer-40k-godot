// Phase 7 end-to-end: a whole battle round of Orks vs Custodes (the asym_orks_vs_custodes_postdeploy
// save: R1, P1 Custodes first) in web/apps/game, played the way a hot-seat player does, UI first:
//
//   - phases end through the phase bar's End button (and its "End phase" confirmation);
//   - the hot-seat "Pass the device" cover is answered with its "I'm Player N" button;
//   - stratagem / decision prompts are answered with the prompt's own decline button.
//
// Where the app offers no control for what the game waits on, the script answers through
// window.__game (the MCP bridge's dispatch_action) and records a GAP: every gap is a place a player
// would be stuck. Movement goes through moveUnitTo (move_unit_to; token drags are not driven — a
// harness command by design, listed separately). Every unit offered a Normal move goes 3" toward the
// board centre (a refused 3" is reset and tried at 1"); shooting, charges and fights are skipped.
//
// Ends with verify() (no error log lines, no console / page errors) and report.json, with the
// gaps (phase, player, what the game waited on, the visible buttons, a screenshot each).
//
//   node packages/game-test/scripts/app-turn.ts [--out DIR] [--url http://host/game/] [--turns N]
// --turns: player turns to play (default 2 = one battle round).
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
const TURNS = Number(arg('turns', '2'));
const SCENARIO = 'app_turn_orks_custodes';
const STEPS_IN = [3, 1]; // inches toward the board centre; 1" when 3" is refused
// Not a Godot port, so not in scenarios/ (game-test.test.ts pins that set): served to the page by a route.
const SCENARIO_JSON = readFileSync(new URL('./app-turn.scenario.json', import.meta.url), 'utf8');

type Page = PageLike & {
  goto(u: string): Promise<unknown>;
  route(url: string, h: (r: { fulfill(o: { status: number; contentType: string; body: string }): Promise<void> }) => unknown): Promise<void>;
  click(selector: string, o?: { timeout?: number }): Promise<void>;
};
interface Browser {
  newContext(o?: unknown): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }>;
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
interface Gap {
  turn: number;
  player: number;
  phase: string;
  waiting_on: string;
  workaround: string;
  visible_buttons: string[];
  screenshot: string;
}
const report: Dict = { scenario: SCENARIO, turns: [], moves: [], ui: [], gaps: [] as Gap[], verify: null, status: 'fail' };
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

  let shot = 0;
  let turn = 1;
  let player = start.activePlayer;
  const shotPath = (label: string): string => join(out, `${String(++shot).padStart(2, '0')}_t${turn}p${player}_${label}.png`);

  // ── the page ──
  /** Visible, enabled buttons matching `sel` (a CSS selector), with their text. */
  const buttons = (sel = 'button'): Promise<string[]> =>
    page.evaluate(
      (s: string) =>
        [...document.querySelectorAll(s)]
          .filter((b) => (b as HTMLElement).offsetParent !== null && !(b as HTMLButtonElement).disabled)
          .map((b) => (b.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 60)),
      sel,
    );
  /** Click the first visible, enabled `sel` (optionally with this text); false when there is none. */
  const click = async (sel: string, text?: string): Promise<boolean> => {
    const found = await page.evaluate(
      (a: { s: string; t: string | null }) => {
        const el = [...document.querySelectorAll(a.s)].find((b) => (b as HTMLElement).offsetParent !== null && !(b as HTMLButtonElement).disabled && (a.t === null || (b.textContent ?? '').trim() === a.t));
        if (!el) return false;
        document.querySelectorAll('[data-app-turn-target]').forEach((x) => x.removeAttribute('data-app-turn-target'));
        el.setAttribute('data-app-turn-target', '1');
        return true;
      },
      { s: sel, t: text ?? null },
    );
    if (!found) return false;
    await page.click('[data-app-turn-target="1"]', { timeout: 5000 });
    await driver.idle();
    return true;
  };
  const ui = (what: string): void => {
    report.ui.push({ turn, player, what });
    log(`  ui: ${what}`);
  };
  const gap = async (phase: string, waitingOn: string, workaround: string): Promise<void> => {
    const g: Gap = { turn, player, phase, waiting_on: waitingOn, workaround, visible_buttons: (await buttons()).filter((t) => !/^(Use|Log|Dice|☰|Surrender|Details)$/.test(t)), screenshot: '' };
    g.screenshot = await driver.screenshot(shotPath(`GAP_${waitingOn.replace(/\W+/g, '_').slice(0, 40)}`));
    report.gaps.push(g);
    log(`  GAP [${phase}] ${waitingOn} -> ${workaround}`);
  };
  /** What the game waits on, as a short key ('' when nothing). */
  const waitingOn = async (): Promise<string> => {
    const w = await page.evaluate(() => (globalThis as unknown as { __game: { pendingWindow(): { player: number; window_id: string } | null } }).__game.pendingWindow());
    if (w !== null) return `window ${w.window_id} (P${w.player})`;
    const sc = (await driver.path('phase_state.scoring')) as Dict | null;
    if (sc?._awaiting_coherency_removal === true) return 'coherency_removal (03.03)';
    return '';
  };

  /** The hot-seat cover, then the prompts (declined), UI first; __game for what the UI does not offer. */
  const answerPrompts = async (phase: string): Promise<void> => {
    for (let i = 0; i < 30; i++) {
      const handoff = (await buttons('button[data-act="handoff"]'))[0];
      if (handoff !== undefined && (await click('button[data-act="handoff"]'))) {
        ui(`Pass the device: "${handoff}"`);
        continue;
      }
      const wait = await waitingOn();
      const foot = await buttons('.uk-prompt-foot button');
      if (foot.length > 0) {
        const label = foot[foot.length - 1];
        await click('.uk-prompt-foot button', label);
        ui(`prompt for ${wait || 'a decision'}: "${label}"`);
        continue;
      }
      if (wait === '') return;
      if (wait.startsWith('window')) {
        await gap(phase, wait, 'no prompt shown: DECLINE_WINDOW_STRATAGEM through __game');
        await declinePendingWindows(driver, 1);
      } else if (wait.startsWith('coherency')) {
        await gap(phase, wait, 'no removal prompt shown: REMOVE_MODEL_FOR_COHERENCY through __game (most isolated first)');
        const removed = await resolveCoherencyRemovals(driver);
        report.coherency_removed = [...(report.coherency_removed ?? []), ...removed];
        log(`  coherency removal: ${removed.length} model(s) removed`);
      } else return;
    }
    throw new Error(`${phase}: prompts did not settle`);
  };

  /** End the phase from the phase bar (and its confirmation), else END_* through __game (a GAP). */
  const endPhase = async (ph: { name: string; phase: number }): Promise<void> => {
    const before = JSON.stringify([await driver.phase(), await waitingOn(), await driver.path('meta.battle_round')]);
    const label = (await buttons('button.uk-end'))[0];
    if (label !== undefined) {
      await click('button.uk-end');
      const confirm = await buttons('button');
      if (confirm.includes('End phase')) await click('button', 'End phase');
      ui(`"${label}"${confirm.includes('End phase') ? ' + "End phase"' : ''}`);
      const after = JSON.stringify([await driver.phase(), await waitingOn(), await driver.path('meta.battle_round')]);
      if (after !== before) return;
      await gap(ph.name, `${label}: nothing happened`, 'END_* through __game');
    } else await gap(ph.name, 'no End button in the phase bar', 'END_* through __game');
    const end = (await driver.available()).find((a) => /^END_/.test(String(a.type)));
    if (end === undefined) throw new Error(`${ph.name}: no END_* offered`);
    const r = await driver.dispatch({ ...end, player: end.player ?? player });
    if (!r.success) throw new Error(`${end.type} refused: ${r.error}`);
  };

  const moveAll = async (): Promise<void> => {
    const st = await driver.state();
    const avail = await driver.available();
    const movers = [...new Set(avail.filter((a) => a.type === 'BEGIN_NORMAL_MOVE').map((a) => String(a.actor_unit_id)))];
    const cx = (Number(st.board?.size?.width ?? 44) * PX_PER_INCH) / 2;
    const cy = (Number(st.board?.size?.height ?? 60) * PX_PER_INCH) / 2;
    for (const uid of movers) {
      const models = ((st.units[uid]?.models ?? []) as Dict[]).filter((m) => m.alive !== false && m.position != null);
      if (models.length === 0) continue;
      const ux = models.reduce((s, m) => s + Number(m.position.x), 0) / models.length;
      const uy = models.reduce((s, m) => s + Number(m.position.y), 0) / models.length;
      const d = Math.hypot(cx - ux, cy - uy) || 1;
      for (const inches of STEPS_IN) {
        await answerPrompts('MOVEMENT');
        const r = await moveUnitTo(driver, uid, { dx: (inches * (cx - ux)) / d, dy: (inches * (cy - uy)) / d });
        const moved = await driver.path(`units.${uid}.flags.moved`);
        report.moves.push({ turn, player, unit: uid, inches, success: r.success, error: r.error ?? null, reset: r.reset ?? null, dispatches: r.steps.length, flags_moved: moved });
        log(`  moveUnitTo ${uid} ${inches}": ${r.success ? 'ok' : r.steps.length === 1 ? `BEGIN refused (${r.error})` : `refused (${r.error}), reset ${r.reset === true ? 'ok' : 'FAILED'}`}`);
        if (r.success) break;
        if (r.steps.length === 1) {
          // BEGIN_NORMAL_MOVE itself refused although get_available_actions offered it (nothing to reset)
          report.refused_offers = [...(report.refused_offers ?? []), { turn, player, unit: uid, action: 'BEGIN_NORMAL_MOVE', error: r.error }];
          break;
        }
        if (r.reset !== true) throw new Error(`${uid}: refused move not reset`);
      }
    }
  };

  const moved = new Set<string>();
  let guard = 0;
  while (turn <= TURNS) {
    if (++guard > 80) throw new Error('the round did not finish in 80 steps');
    const ph = await driver.phase();
    if (ph.activePlayer !== player) {
      report.turns.push({ turn, player, ended_in: ph });
      turn++;
      player = ph.activePlayer;
      if (turn > TURNS) break;
      log(`-- turn ${turn}: player ${player} (round ${ph.battleRound})`);
    }
    await answerPrompts(ph.name);
    const cur = await driver.phase();
    if (cur.activePlayer !== player) continue;
    const types = [...new Set((await driver.available()).map((a) => String(a.type)))];
    log(`${cur.name} (P${player}): ${types.join(', ')}`);
    await driver.screenshot(shotPath(cur.name.toLowerCase()));
    const key = `${turn}:${cur.name}`;
    if (cur.name === 'MOVEMENT' && !moved.has(key)) {
      moved.add(key);
      await moveAll();
      await answerPrompts('MOVEMENT');
      await driver.screenshot(shotPath('movement_after_moves'));
    }
    await endPhase(cur);
    log(`  -> ${(await driver.phase()).name} (P${(await driver.phase()).activePlayer})`);
  }

  const after = await driver.phase();
  report.end = after;
  await answerPrompts(after.name);
  report.final_screenshot = await driver.screenshot(shotPath('end'));
  const v = await driver.verify({ sinceMarker: marker });
  report.verify = v;
  const players = new Set(report.turns.map((t: Dict) => t.player));
  const refused = new Set(((report.refused_offers ?? []) as Dict[]).map((r) => `${r.turn}:${r.unit}`));
  const units = [...new Set<string>(report.moves.map((m: Dict) => `${m.turn}:${String(m.unit)}`))].filter((u) => !refused.has(u));
  const movedOk = units.length > 0 && units.every((u) => report.moves.some((m: Dict) => `${m.turn}:${m.unit}` === u && m.success && m.flags_moved === true));
  if (report.turns.length < TURNS) failure = `only ${report.turns.length}/${TURNS} turns finished`;
  if (failure === '' && TURNS >= 2 && players.size < 2) failure = 'both players did not take a turn';
  if (failure === '' && !movedOk) failure = 'a unit offered a Normal move did not end one';
  if (failure === '' && v.verdict !== 'PASS') failure = `verify FAIL: ${v.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join(' | ')}`;
  report.status = failure === '' ? 'pass' : 'fail';
  log(`end: ${after.name}, round ${after.battleRound}, player ${after.activePlayer}; verify ${v.verdict}`);
  for (const r of (report.refused_offers ?? []) as Dict[]) log(`offered but refused: T${r.turn} P${r.player} ${r.action} ${r.unit}: ${r.error}`);
  log(`gaps (${report.gaps.length}):`);
  for (const g of report.gaps as Gap[]) log(`  - T${g.turn} P${g.player} ${g.phase}: ${g.waiting_on} -> ${g.workaround}`);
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
