// Playwright twins (Z5, AI1's Phase 7 audit): Godot scenarios that the browser runner only reaches as "unsupported:
// UI only", re-played as a PLAYER in the web game app — real clicks / taps on the real prompts, on a desktop viewport
// and a phone (Pixel 7), screenshots of each visible effect, and the engine state read back through window.__game
// after each click (the Godot scenario's own assertions). The set-up half is twins/derive.ts (TEST SETUP writes).
//
//   node twins/run.ts [--only <twin id>] [--device desktop|phone] [--out DIR]     (SKIP_BUILD=1 reuses the app build)
// Output: web/test-results/game-twins/<device>/<twin>/NN-*.png + report.json there.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startAppServer, WEB } from '../scripts/host-server.ts';

type Dict = { [k: string]: any };
// A Playwright Page, as far as the twins use it.
type Page = any;
const arg = (n: string, d: string): string => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : d;
};

interface Ctx {
  page: Page;
  shot(label: string): Promise<void>;
  check(ok: boolean, what: string): void;
  state(): Promise<Dict>;
  game<T>(fn: string, ...args: unknown[]): Promise<T>;
  prompt(dialog: string): Page;
  /** Hot-seat "Pass the device": tap "I'm Player N" when the app asks (the seat that must act next). */
  handoff(player: number): Promise<void>;
}
interface TwinDef {
  id: string;
  run(c: Ctx): Promise<void>;
}

const secondaries = (st: Dict, p: number): Dict => st.secondary_missions?.player_state?.[String(p)] ?? {};
const activeIds = (st: Dict, p: number): string[] => ((secondaries(st, p).active ?? []) as Dict[]).map((m) => String(m.id));
const pending = (st: Dict, p: number): Dict[] => ((secondaries(st, p).active ?? []) as Dict[]).filter((m) => Number(m.pending_score_vp ?? 0) > 0).map((m) => ({ mission_id: m.id, vp: Number(m.pending_score_vp), held: m.score_held === true }));

const TWINS: TwinDef[] = [
  {
    // 40k/tests/scenarios/sp/secondary_score_or_hold_11e.json (steps 2-27)
    id: 'twin_secondary_score_or_hold_11e',
    async run(c) {
      const p = Number((await c.state()).meta.active_player);
      await c.game('transitionToPhase', 11);
      let st = await c.state();
      c.check(Number(st.meta.phase) === 11, `Scoring phase entered (meta.phase ${st.meta.phase})`);
      // Godot step 5/6: only OFFERED — nothing scored, the card still in hand
      c.check(JSON.stringify(pending(st, p)) === JSON.stringify([{ mission_id: 'display_of_might', vp: 2, held: false }]), `pending scores ${JSON.stringify(pending(st, p))}`);
      c.check(Number(secondaries(st, p).secondary_vp) === 0 && activeIds(st, p).join(',') === 'display_of_might,assassination', `offer only: vp=${secondaries(st, p).secondary_vp} ids=${activeIds(st, p)}`);
      // Godot step 7: the panel shows "Score 2 VP" pressed (selected) and Hold not
      await c.handoff(p);
      const dlg = c.prompt('MissionDiscardDialog');
      await dlg.waitFor({ timeout: 15000 });
      c.check((await dlg.locator('h3').textContent()) === 'Score or Hold Secondary Missions', 'the end-of-turn prompt is "Score or Hold Secondary Missions"');
      const score = dlg.getByRole('button', { name: /^Score 2 VP/ });
      const hold = dlg.getByRole('button', { name: /^Hold/ });
      c.check((await score.count()) === 1 && (await hold.count()) === 1, 'the Display of Might card offers "Score 2 VP" and "Hold"');
      c.check((await score.isDisabled()) && !(await hold.isDisabled()), 'Score is the selected side (pressed), Hold is clickable');
      await c.shot('01_score_or_hold_offered');
      // Godot step 10-13: click Hold -> the card is held
      await hold.click();
      await c.page.waitForFunction((pl: number) => ((window as any).__game.getState().secondary_missions?.player_state?.[String(pl)]?.active ?? []).some((m: any) => m.id === 'display_of_might' && m.score_held === true), p, { timeout: 15000 });
      st = await c.state();
      c.check(pending(st, p)[0]?.held === true, 'HOLD_SECONDARY applied: the card is held');
      const dlg2 = c.prompt('MissionDiscardDialog');
      await dlg2.waitFor({ timeout: 15000 });
      c.check((await dlg2.getByRole('button', { name: /^Hold/ }).isDisabled()) && !(await dlg2.getByRole('button', { name: /^Score 2 VP/ }).isDisabled()), 'Hold is now the pressed side, Score clickable');
      await c.shot('02_card_held');
      // Godot step 16-22: End Turn -> nothing scored, card kept, offer cleared
      await dlg2.getByRole('button', { name: /^End Turn/ }).click();
      await c.page.waitForFunction((pl: number) => Number((window as any).__game.getState().meta.active_player) !== pl, p, { timeout: 15000 });
      st = await c.state();
      c.check(Number(secondaries(st, p).secondary_vp) === 0 && activeIds(st, p).join(',') === 'display_of_might,assassination' && pending(st, p).length === 0, `turn ended with the card HELD: vp=${secondaries(st, p).secondary_vp} ids=${activeIds(st, p)} pending=${pending(st, p).length}`);
      await c.shot('03_turn_ended_card_kept');
      // Godot step 24-26: the end of the OPPONENT's turn pays the held card's 5 VP and discards it
      await c.game('transitionToPhase', 11);
      st = await c.state();
      c.check(Number(secondaries(st, p).secondary_vp) === 5 && activeIds(st, p).join(',') === 'assassination', `end of the opponent's turn: vp=${secondaries(st, p).secondary_vp} ids=${activeIds(st, p)}`);
      await c.shot('04_held_card_scored_5vp_on_opponent_turn');
    },
  },
];

const only = arg('only', '');
const devices = arg('device', '') === '' ? ['desktop', 'phone'] : [arg('device', '')];
const out = resolve(arg('out', join(WEB, 'test-results', 'game-twins')));
const pw = (await import('playwright')) as any;
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await pw.chromium.launch(exe ? { executablePath: exe } : {});
const VIEWPORTS: Dict = { desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }, phone: { ...pw.devices['Pixel 7'] } };
const server = await startAppServer();
const report: Dict[] = [];
let failed = 0;
try {
  for (const t of TWINS.filter((x) => only === '' || x.id === only)) {
    for (const dev of devices) {
      const dir = join(out, dev, t.id);
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const bctx = await browser.newContext(VIEWPORTS[dev]);
      const page = await bctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(`pageerror: ${e.message}`));
      const checks: Array<{ ok: boolean; what: string }> = [];
      const shots: string[] = [];
      let n = 0;
      const c: Ctx = {
        page,
        shot: async (label) => {
          const f = join(dir, `${String(++n).padStart(2, '0')}-${label}.png`);
          await page.screenshot({ path: f });
          shots.push(f);
        },
        check: (ok, what) => {
          checks.push({ ok, what });
          process.stdout.write(`  ${ok ? 'ok  ' : 'FAIL'} [${dev}] ${what}\n`);
        },
        state: () => page.evaluate(() => (window as any).__game.getState()),
        game: (fn, ...args) => page.evaluate(([f, a]: [string, unknown[]]) => (window as any).__game[f](...a), [fn, args]),
        prompt: (dialog) => page.locator(`.uk-prompt[data-uk-dialog="${dialog}"]:not(.uk-theirs)`).first(),
        handoff: async (player) => {
          const b = page.getByRole('button', { name: `I'm Player ${player}` });
          await b.waitFor({ timeout: 5000 }).catch(() => undefined);
          if ((await b.count()) === 0) return;
          await c.shot(`handoff_to_p${player}`);
          await b.click();
          process.stdout.write(`  ..   [${dev}] Pass the device: tapped "I'm Player ${player}"\n`);
        },
      };
      let error = '';
      try {
        await page.goto(`${server.url}?scenario=${encodeURIComponent(t.id)}`);
        await page.waitForSelector('#app[data-ready="true"], #boot-error', { timeout: 90000 });
        const boot = await page.locator('#boot-error').textContent().catch(() => null);
        if (boot) throw new Error(`boot: ${boot}`);
        await t.run(c);
        const engineErrors = await page.evaluate(() => ((window as any).__game.errors?.() ?? []).map((e: any) => e.text));
        c.check(engineErrors.length === 0 && errors.length === 0, `no engine error line / page error (${[...engineErrors, ...errors].join(' | ') || 'none'})`);
      } catch (e) {
        error = (e as Error).message;
        await page.screenshot({ path: join(dir, 'zz-error.png') }).catch(() => undefined);
      }
      const ok = error === '' && checks.every((x) => x.ok);
      if (!ok) failed++;
      process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${t.id} [${dev}]${error ? ` — ${error}` : ''}\n`);
      report.push({ twin: t.id, device: dev, ok, error, checks, screenshots: shots });
      await bctx.close();
    }
  }
} finally {
  await server.close();
  await browser.close();
}
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
process.stdout.write(`${report.length - failed}/${report.length} twin runs pass; screenshots + report.json in ${out}\n`);
process.exit(failed === 0 ? 0 : 1);
