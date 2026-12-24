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
  /**
   * Missing web UI the Godot scenario relies on (`<what> -> <owner>`): the twin runs and its failing checks are reported
   * as GAP (blocked on that UI), not as a failure of the twin; once the UI lands the twin passes and the marker goes.
   */
  gap?: string;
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
  {
    // 40k/tests/scenarios/sp/secondary_discard_after_scoring.json part 1 (steps 2-15): a Fixed card scores and stays; nothing discardable
    id: 'twin_secondary_discard_fixed',
    async run(c) {
      const p = Number((await c.state()).meta.active_player);
      await c.game('transitionToPhase', 11);
      let st = await c.state();
      const first = (secondaries(st, p).active ?? [])[0] ?? {};
      c.check(`${first.id}:${Number(first.vp_scored_this_turn ?? 0)}` === 'engage_on_all_fronts:4', `the Fixed card scored at the end of the turn: ${first.id}:${first.vp_scored_this_turn}`);
      await c.handoff(p);
      const end = c.page.locator('button:not([disabled])', { hasText: /^End Turn$/ }).first();
      await end.waitFor({ timeout: 15000 });
      c.check((await c.prompt('MissionDiscardDialog').count()) === 0, 'no end-of-turn discard prompt: every card is locked (Fixed: never discardable)');
      await c.shot('01_fixed_card_scored_no_discard_prompt');
      await end.click();
      await c.page.waitForFunction((pl: number) => Number((window as any).__game.getState().meta.active_player) !== pl, p, { timeout: 15000 });
      st = await c.state();
      const offers = ((await c.game<Dict[]>('availableActions')) ?? []).filter((a) => a.type === 'DISCARD_SECONDARY').length;
      c.check(activeIds(st, p).join(',') === 'engage_on_all_fronts,assassination' && offers === 0, `End Turn: both cards kept (${activeIds(st, p)}), discard offers ${offers}`);
      await c.shot('02_turn_ended_fixed_card_kept');
    },
  },
  {
    // part 2 (steps 17-22): a met Tactical card left on Score is scored at End Turn and discarded as achieved
    id: 'twin_secondary_discard_tactical',
    async run(c) {
      const p = Number((await c.state()).meta.active_player);
      await c.game('transitionToPhase', 11);
      let st = await c.state();
      const pend = pending(st, p);
      c.check(`${pend.length}:${pend[0]?.mission_id ?? '-'}:${String(pend[0]?.held ?? '-')}` === '1:engage_on_all_fronts:false', `offered, not scored: ${JSON.stringify(pend)}`);
      await c.handoff(p);
      const dlg = c.prompt('MissionDiscardDialog');
      await dlg.waitFor({ timeout: 15000 });
      const score = dlg.getByRole('button', { name: /^Score \d+ VP/ });
      c.check((await score.count()) === 1 && (await score.isDisabled()), 'Engage on All Fronts: "Score N VP" is the selected side (the default)');
      await c.shot('01_tactical_card_offered_left_on_score');
      await dlg.getByRole('button', { name: /^End Turn/ }).click();
      await c.page.waitForFunction((pl: number) => Number((window as any).__game.getState().meta.active_player) !== pl, p, { timeout: 15000 });
      st = await c.state();
      const discard = ((secondaries(st, p).discard ?? []) as unknown[]).filter((x) => x === 'engage_on_all_fronts').length;
      c.check(activeIds(st, p).join(',') === 'assassination' && discard === 1 && pending(st, p).length === 0, `scored and discarded as achieved: active ${activeIds(st, p)}, in discard ${discard}x`);
      await c.shot('02_scored_card_discarded_as_achieved');
    },
  },
  {
    // part 3 (steps 23-35): an achieved card (this-turn VP tally) is locked in the prompt; the other card is discarded through it
    id: 'twin_secondary_discard_achieved_locked',
    async run(c) {
      const p = Number((await c.state()).meta.active_player);
      await c.game('transitionToPhase', 11);
      let st = await c.state();
      const first = (secondaries(st, p).active ?? [])[0] ?? {};
      c.check(first.id === 'no_prisoners' && Number(first.vp_scored_this_turn) === 3, `No Prisoners carries its this-turn tally: ${first.id} ${first.vp_scored_this_turn}`);
      await c.handoff(p);
      const dlg = c.prompt('MissionDiscardDialog');
      await dlg.waitFor({ timeout: 15000 });
      const discards = dlg.getByRole('button', { name: /^Discard/ });
      const states: boolean[] = [];
      for (let i = 0; i < (await discards.count()); i++) states.push(await discards.nth(i).isDisabled());
      c.check(JSON.stringify(states) === '[true,false]', `Discard buttons (No Prisoners, Assassination) disabled: ${JSON.stringify(states)} — one discardable, as Godot's dialog has 1 discard button`);
      c.check(((await dlg.textContent()) ?? '').includes('Already scored 3 VP this turn'), 'the locked card shows why: "Already scored 3 VP this turn ..."');
      await c.shot('01_achieved_card_discard_locked');
      await discards.nth(1).click();
      await c.page.waitForFunction((pl: number) => { const s = (window as any).__game.getState(); return (s.secondary_missions?.player_state?.[String(pl)]?.active ?? []).length === 1; }, p, { timeout: 15000 });
      st = await c.state();
      c.check(activeIds(st, p).join(',') === 'no_prisoners', `after the legal discard: ${activeIds(st, p)}`);
      await c.shot('02_after_legal_discard');
    },
  },
  {
    // 40k/tests/scenarios/sp/transport_deploy_shows_embarked_units.json (steps 1-5)
    id: 'twin_transport_deploy_shows_embarked_units',
    gap: "an undeployed transport's contents are shown nowhere in deployment (roster row, unit card) -> Y5 (ui-kit unit-card.ts) + Z2 (board roster strip)",
    async run(c) {
      const st = await c.state();
      const owner = Number(st.units.U_BATTLEWAGON_G.owner);
      c.check(Number(st.meta.phase) === 1 && Number(st.units.U_BATTLEWAGON_G.status) === 0 && st.units.U_KOMMANDOS_H.embarked_in === 'U_BATTLEWAGON_G', 'Deployment: the Battlewagon is undeployed and carries the Kommandos');
      await c.handoff(owner);
      // Godot step 1: the undeployed list row of the Battlewagon carries "Carrying:" + "Kommandos (10 models)"
      // the roster strip row (desktop) or the "Off the board" unit button (the phone collapses the strip)
      const row = c.page.locator('[data-uk-unit="U_BATTLEWAGON_G"]:visible, button[data-unit="U_BATTLEWAGON_G"]:visible').first();
      await row.waitFor({ timeout: 15000 });
      const rowText = `${(await row.textContent()) ?? ''} ${(await row.getAttribute('title')) ?? ''}`;
      c.check(/Carrying/.test(rowText) && /Kommandos/.test(rowText) && /10/.test(rowText), `the Battlewagon's list row shows what it carries: "${rowText.trim()}"`);
      await c.shot('01_deployment_list_battlewagon');
      // Godot step 3: selecting it shows the "Carrying:" breakdown on the placement unit card
      await row.click();
      const card = c.page.locator('.uk-unit-card').first();
      await card.waitFor({ timeout: 5000 }).catch(() => undefined);
      const cardText = (await card.count()) > 0 ? ((await card.textContent()) ?? '') : '';
      c.check(/Battlewagon/.test(cardText), 'the Battlewagon is selected: its unit card is shown');
      c.check(/Carrying/.test(cardText) && /Kommandos/.test(cardText) && /10/.test(cardText), 'the Battlewagon\'s unit card shows "Carrying: Kommandos (10 models)"');
      await c.shot('02_placement_card_battlewagon');
      // Godot step 5: the Kommandos' own card shows no carrying line
      const kom = c.page.locator('[data-uk-unit="U_KOMMANDOS_H"]:visible, button[data-unit="U_KOMMANDOS_H"]:visible').first();
      if ((await kom.count()) > 0) {
        await kom.click();
        await c.page.waitForTimeout(300);
        const kText = (await card.count()) > 0 ? ((await card.textContent()) ?? '') : '';
        c.check(!/Carrying/.test(kText), "the Kommandos' card shows no carrying line");
      }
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
      // a twin of missing UI: its failing checks are the gap (reported, not a failure); a pass means the gap closed
      const status = ok ? 'pass' : t.gap ? 'gap' : 'fail';
      if (status === 'fail') failed++;
      process.stdout.write(`${status.toUpperCase()} ${t.id} [${dev}]${status === 'gap' ? ` — missing UI: ${t.gap}` : ''}${error ? ` — ${error}` : ''}${ok && t.gap ? ' (the gap marker can go)' : ''}\n`);
      report.push({ twin: t.id, device: dev, status, gap: t.gap ?? null, error, checks, screenshots: shots });
      await bctx.close();
    }
  }
} finally {
  await server.close();
  await browser.close();
}
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
process.stdout.write(`${report.filter((r) => r.status === 'pass').length} pass, ${report.filter((r) => r.status === 'gap').length} gap (missing UI), ${failed} fail of ${report.length} twin runs; screenshots + report.json in ${out}\n`);
process.exit(failed === 0 ? 0 : 1);
