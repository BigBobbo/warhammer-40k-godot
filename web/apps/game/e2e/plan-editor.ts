// The Plan Editor in the game app (plan tools step 3: Main.gd PM-4 / PM-5 / PM-6), end to end in Chromium on
// desktop and on an iPhone 13, against the production build:
//   1 main menu > Plan Editor: its own army / zone / terrain pickers; Start -> the board with the PLAN EDITOR
//     banner ("No opponent · deployment stays open", Save as Plan, Exit to Menu) and no Player 2 units
//   2 the player declares Battle Formations through the board's form; the absent Player 2's confirm and the
//     deployment roll-off are taken for it (Player 1 deploys first), no hand-over cover
//   3 the player deploys every unit (BoardUI.placeAt at the first legal spot, as e2e/custodes.ts); Deployment is held
//     open (the session never advances)
//   4 INTENTS appears: a unit gets Hold Objective bound by clicking an objective on the board, another Push Centre,
//     a third Reserve R2; the board shows a badge per unit (a dashed line to the objective for HOLD / PUSH)
//   5 Save as Plan: an empty name is refused in the dialog ("A plan needs a name"); with a name the recorder + validator
//     write user://ai_plans/<slug>.json ("Saved to …") with the intents as earmarks
//   6 Exit to Menu > AI Plans lists it (yours, OK); New game vs AI with it on the AI seat: the AI installs it and
//     deploys its units at the editor's positions, seat-2 mirrored
//   7 phone (iPhone 13): the editor's banner, the deployment held open and the INTENTS panel
// Screenshots: web/test-results/game-plans/editor-*.png.
import { oldArmies, pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext, ConsoleMessage, Page } from 'playwright';
import { advance, boardToScreen, deployOne } from './plan-helpers.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
const here = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(here, '..');
const web = resolve(app, '../..');
const out = join(web, 'test-results', 'game-plans');
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string }> = [];
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};
const ARMY = 'recon_stomps';
const PLAN_NAME = 'E2E Editor Grip';
const PLAN_FILE = 'e2e_editor_grip.json';

const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
const outDir = join(web, '.build', 'game-e2e-plans');
const configFile = join(app, 'vite.config.mjs');
process.env.VITE_W40K_TEST_HOOK = '1'; // window.__game is installed only in dev or with this flag (AI4 be38c4e7b)
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const srv = await preview({ configFile, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const base = srv.resolvedUrls.local[0].replace(/\/$/, '') + (srv.resolvedUrls.local[0].endsWith('/game/') ? '' : '/game');
say(`app ${base}/`);

const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const errors: string[] = [];
const pages: Page[] = [];
async function newPage(name: string, ctxOpts: Parameters<typeof browser.newContext>[0]): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await oldArmies(pinned(browser.newContext(ctxOpts)));
  const page = await ctx.newPage();
  pages.push(page);
  page.on('pageerror', (e: Error) => errors.push(`${name}: ${String(e)}`));
  page.on('console', (m: ConsoleMessage) => {
    if (m.type() === 'error' && !/WebSocket|favicon|ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(m.text())) errors.push(`${name} console: ${m.text()}`);
  });
  return { ctx, page };
}
const ready = (page: Page): Promise<unknown> => page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
const appLines = (page: Page): Promise<string[]> => page.evaluate(() => ((window as any).__game?.lines ?? []) as string[]);

/** The room's state as the editor sees it, and what the human's board offers. */
async function view(page: Page): Promise<any> {
  return page.evaluate(() => {
    const g = (window as any).__game;
    const room = g?.play?.local?.room;
    const st = room?.state;
    const ui = g?.play?.mounted?.ui;
    const units = Object.entries(st?.units ?? {}) as Array<[string, any]>;
    return {
      phase: Number(st?.meta?.phase ?? -1),
      seq: Number(room?.currentSeq ?? -1),
      p1: units.filter(([, u]) => Number(u.owner) === 1).length,
      p2: units.filter(([, u]) => Number(u.owner) === 2).length,
      undeployed: units.filter(([, u]) => Number(u.owner) === 1 && Number(u.status) !== 2 && Number(u.status) !== 7).map(([id]) => id),
      deploy: (ui?.available?.().actions ?? []).find((a: any) => a.type === 'DEPLOY_UNIT')?.unit_id ?? '',
      log: (room?.log ?? []).map((r: any) => `P${r.by} ${r.action?.type}${r.action?.choice ? ` ${r.action.choice}` : ''}`),
      handoff: !!document.querySelector('#handoff'),
      prompt: !!document.querySelector('.uk-hud-prompt [data-uk-submit="assign"]'),
      painter: !!document.querySelector('#intent-painter'),
      editorFlag: st?.meta?.game_config?.plan_editor === true,
    };
  });
}

/** Menu > Plan Editor with the army, Hammer and Anvil, take_and_hold_mirror_1 where offered. */
async function startEditor(page: Page): Promise<void> {
  await page.click('#btn-plan-editor');
  await page.waitForSelector('#btn-pe-start', { timeout: 60000 });
  await page.selectOption('#pe-army', ARMY);
  await page.selectOption('#pe-zone', 'hammer_anvil');
  const layouts = await page.locator('#pe-terrain option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  if (layouts.includes('take_and_hold_mirror_1')) await page.selectOption('#pe-terrain', 'take_and_hold_mirror_1');
  await page.click('#btn-pe-start');
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await page.waitForSelector('#plan-editor-banner', { timeout: 10000 });
}

/** Formations (the board's form, confirmed as is), the roll-off taken for the sandbox, every unit deployed (deployOne). */
async function formationsAndDeploy(page: Page, label: string): Promise<{ v: any; sawHandoff: boolean; formShot: boolean }> {
  let v = await view(page);
  let sawHandoff = false;
  let formShot = false;
  for (let i = 0; i < 600; i++) {
    v = await view(page);
    sawHandoff ||= v.handoff;
    if (v.phase === 1 /* DEPLOYMENT */ && v.undeployed.length === 0) break;
    if (v.prompt) {
      if (!formShot) {
        formShot = true;
        await page.screenshot({ path: join(out, `editor-${label}-1-formations.png`) });
      }
      await page.locator('.uk-hud-prompt [data-uk-submit="assign"]').click({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(200);
      continue;
    }
    if (v.deploy) {
      await deployOne(page, v.deploy);
      continue;
    }
    // only the phase-moving buttons that are not END_DEPLOYMENT (the editor never ends deployment)
    const pressed = await page.locator('#board-host button[data-action-type="CONFIRM_FORMATIONS"], #board-host .decision.room button[data-ui="room-decide"]').first();
    if (await pressed.count()) await pressed.click({ timeout: 3000 }).catch(() => undefined);
    else await page.waitForTimeout(250);
  }
  return { v, sawHandoff, formShot };
}

/** Click the objective `id` on the board (its position through the SVG's CTM). */
async function clickObjective(page: Page, id: string): Promise<void> {
  const pos = await page.evaluate((oid: string) => {
    const o = ((window as any).__game.play.local.room.state.board.objectives as any[]).find((x) => x.id === oid);
    return { x: Number(o.position.x), y: Number(o.position.y) };
  }, id);
  const p = await boardToScreen(page, pos.x, pos.y);
  const hit = await page.evaluate(([x, y]: [number, number]) => { const e = document.elementFromPoint(x, y); return e ? `${e.tagName}#${e.id}.${String(e.getAttribute('class') ?? '')}` : 'none'; }, [p.x, p.y] as [number, number]);
  process.stdout.write(`  objective ${id} at board (${pos.x}, ${pos.y}) -> page (${p.x.toFixed(0)}, ${p.y.toFixed(0)}), element there: ${hit}\n`);
  await page.mouse.click(p.x, p.y);
}

/** Pick the painter row of `unit` and press a verb button. */
async function paint(page: Page, unit: string, verb: string): Promise<string> {
  await page.locator(`#intent-unit-list li[data-unit="${unit}"]`).click();
  await page.locator(`#intent-painter button[data-verb-button="${verb}"]`).click();
  return String(await page.locator('#intent-status').textContent());
}

try {
  // ── desktop ────────────────────────────────────────────────────────────
  const desk = await newPage('desktop', { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, acceptDownloads: true });
  const d = desk.page;
  await d.goto(`${base}/`);
  await ready(d);
  await startEditor(d);
  let v = await view(d);
  check(v.editorFlag && v.p2 === 0 && v.p1 > 0, `Plan Editor: game_config.plan_editor, Player 2 has no units (P1 ${v.p1} units, P2 ${v.p2})`);
  check(/PLAN EDITOR/.test(String(await d.locator('#plan-editor-banner').textContent())) && /No opponent · deployment stays open/.test(String(await d.locator('#plan-editor-banner').textContent())), 'banner: PLAN EDITOR · No opponent · deployment stays open');
  const fd = await formationsAndDeploy(d, 'desktop');
  v = fd.v;
  check(fd.formShot, 'Battle Formations: the board\'s form for Player 1');
  check(v.log.includes('P2 CONFIRM_FORMATIONS') && v.log.some((l: string) => /^P[12] CHOOSE_DEPLOYMENT (first|second)$/.test(l)), `the absent Player 2's confirm and the roll-off were taken for it (${v.log.filter((l: string) => /P2|ROLL|CHOOSE/.test(l)).join(', ')})`);
  check(!fd.sawHandoff, 'no hand-over cover in the editor');
  check(v.phase === 1 && v.undeployed.length === 0, `every unit deployed, still in Deployment (phase ${v.phase}, left ${v.undeployed.join(',') || 'none'})`);
  await d.waitForTimeout(500);
  const endBtn = d.locator('#board-host #phase-actions button[data-action-type="END_DEPLOYMENT"]:not([disabled])').first();
  if (await endBtn.count()) {
    await endBtn.click().catch(() => undefined);
    await d.waitForTimeout(800);
  }
  v = await view(d);
  check(v.phase === 1, `Deployment is held open (phase ${v.phase} after End Deployment)`);

  // INTENTS
  await d.waitForSelector('#intent-painter', { timeout: 10000 });
  const rows = await d.locator('#intent-unit-list li').evaluateAll((ls) => ls.map((l) => ({ unit: (l as HTMLElement).dataset.unit ?? '', text: l.textContent ?? '' })));
  check(rows.length >= 3, `INTENTS lists Player 1's units (${rows.length})`);
  const objectives = await d.evaluate(() => ((window as any).__game.play.local.room.state.board.objectives as any[]).map((o) => String(o.id)));
  const holdTarget = objectives.find((o) => /home/.test(o)) ?? objectives[0];
  const [u1, u2, u3] = [rows[0].unit, rows[1].unit, rows[2].unit];
  const s1 = await paint(d, u1, 'IntentVerbHold');
  check(/Click the objective .* should hold\./.test(s1), `Hold Objective asks for an objective (${s1})`);
  await d.mouse.click(5, 5); // off the board: not an objective
  await clickObjective(d, holdTarget);
  const s1b = String(await d.locator('#intent-status').textContent());
  check(s1b.endsWith(`HOLD_OBJECTIVE on ${holdTarget}`), `clicking ${holdTarget} binds it (${s1b})`);
  await d.locator(`#intent-unit-list li[data-unit="${u2}"]`).focus();
  await d.keyboard.press('Enter');
  check(String(await d.locator('#intent-status').textContent()).includes('has no intent yet'), 'keyboard: Enter on a focused row picks the unit');
  const s2 = await paint(d, u2, 'IntentVerbPush');
  check(/: PUSH_CENTER$/.test(s2), `Push Centre (${s2})`);
  const s3 = await paint(d, u3, 'IntentVerbReserve2');
  check(/RESERVE_UNTIL \(round 2\)/.test(s3), `Reserve R2 (${s3})`);
  const badges = await d.locator('#board-host svg [data-intent-badge]').evaluateAll((gs) => gs.map((g) => ({ unit: (g as SVGElement).dataset.intentBadge, text: (g as SVGElement).dataset.text, link: g.querySelector('line') !== null })));
  check(badges.length === 3 && badges.some((b) => b.text === `HOLD ${holdTarget}` && b.link) && badges.some((b) => b.text === 'PUSH') && badges.some((b) => b.text === 'RES R2' && !b.link), `badges on the board: ${badges.map((b) => `${b.text}${b.link ? ' →' : ''}`).join(' | ')}`);
  check((await d.locator('#intent-unit-list li').first().textContent())?.includes(`—  HOLD ${holdTarget}`) === true, 'the list row shows the intent');
  await d.screenshot({ path: join(out, 'editor-desktop-2-intents.png') });
  await d.locator('#board-host svg').screenshot({ path: join(out, 'editor-desktop-2b-badges-board.png') });

  // Save as Plan
  await d.click('#btn-plan-save');
  await d.waitForSelector('#plan-save-dialog', { timeout: 5000 });
  const defName = await d.inputValue('#plan-name');
  check(await d.evaluate(() => document.activeElement?.id === 'plan-name'), 'the Name field has the focus');
  await d.keyboard.press('Escape');
  check((await d.locator('#plan-save-dialog').count()) === 0, 'Escape closes the dialog');
  await d.click('#btn-plan-save');
  await d.waitForSelector('#plan-save-dialog', { timeout: 5000 });
  check(defName.length > 0, `Save as Plan: a default name (${defName})`);
  await d.fill('#plan-name', '');
  await d.click('#btn-plan-save-go');
  await d.waitForFunction(() => /A plan needs a name/.test(document.querySelector('#plan-save-feedback')?.textContent ?? ''), undefined, { timeout: 10000 }).catch(() => undefined);
  check(/A plan needs a name — it is also the filename\./.test(String(await d.locator('#plan-save-feedback').textContent())) && (await d.locator('#plan-save-dialog').count()) === 1, 'an empty name is refused and the dialog stays open');
  await d.fill('#plan-name', PLAN_NAME);
  await d.fill('#plan-description', 'Written in the web Plan Editor (e2e).');
  await d.fill('#plan-author', 'e2e');
  await d.click('#btn-plan-save-go');
  await d.waitForFunction(() => /Saved to/.test(document.querySelector('#plan-save-feedback')?.textContent ?? ''), undefined, { timeout: 10000 }).catch(() => undefined);
  const fb = String(await d.locator('#plan-save-feedback').textContent());
  await d.screenshot({ path: join(out, 'editor-desktop-3-saved.png') });
  check(fb.includes(`Saved to user://ai_plans/${PLAN_FILE}`), `Save Plan: ${fb.slice(0, 160)}`);
  const saved = await d.evaluate((f: string) => JSON.parse(localStorage.getItem(`w40k.ai_plans/${f}`) ?? '{}'), PLAN_FILE);
  const earmarks = (saved.earmarks ?? []) as any[];
  check(saved.format === 'wh40k_ai_plan' && saved.keys?.army_file === ARMY && saved.keys?.deployment_zone_id === 'hammer_anvil', `the plan file: format ${saved.format}, army ${saved.keys?.army_file}, zone ${saved.keys?.deployment_zone_id}`);
  check(earmarks.some((e) => e.unit === u1 && e.verb === 'HOLD_OBJECTIVE' && e.target === holdTarget) && earmarks.some((e) => e.unit === u2 && e.verb === 'PUSH_CENTER') && earmarks.some((e) => e.unit === u3 && e.verb === 'RESERVE_UNTIL' && e.round === 2), `earmarks recorded: ${earmarks.map((e) => `${e.verb}${e.target ? ` ${e.target}` : ''}`).join(', ')}`);
  check((saved.deployment?.reserves ?? []).some((r: any) => r.unit === u3 && r.arrival_round === 2) && !(saved.deployment?.placements ?? []).some((p: any) => p.unit === u3), `the Reserve R2 unit is recorded as a reserve, not a placement`);
  await d.waitForSelector('#plan-save-dialog', { state: 'detached', timeout: 5000 }).catch(() => undefined);
  check((await d.locator('#plan-save-dialog').count()) === 0, 'the dialog closes after a successful save');

  // Exit > AI Plans > vs AI with the plan
  await d.click('#btn-plan-exit');
  await d.waitForSelector('#btn-plans', { timeout: 10000 });
  await d.click('#btn-plans');
  await d.waitForSelector('#plan-table tbody tr', { timeout: 60000 });
  const row = d.locator('#plan-table tbody tr', { hasText: PLAN_NAME });
  check((await row.count()) === 1 && /^OK/.test(String(await row.locator('td').nth(4).textContent())) && (await row.locator('td').last().textContent()) === 'yours', 'AI Plans lists the saved plan (OK, yours)');
  await d.click('#btn-back');
  await d.click('#btn-new');
  await d.waitForSelector('#btn-start', { timeout: 60000 });
  await d.selectOption('#mode', 'vs_ai');
  await d.selectOption('#p2-army', ARMY);
  const layouts = await d.locator('#terrain option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  if (layouts.includes('take_and_hold_mirror_1')) await d.selectOption('#terrain', 'take_and_hold_mirror_1');
  await d.selectOption('#deployment', 'hammer_anvil');
  await d.waitForSelector('#p2-plan option[value="none"]', { state: 'attached', timeout: 60000 });
  await d.selectOption('#p2-plan', `user://ai_plans/${PLAN_FILE}`);
  await d.click('#btn-start');
  await d.waitForSelector('#game #board-host svg', { timeout: 60000 });
  let set = false;
  for (let i = 0; i < 120 && !set; i++) {
    set = (await appLines(d)).some((l) => l.includes(`Set plan '${PLAN_NAME}' for player 2`));
    if (!set) await d.waitForTimeout(250);
  }
  check(set, `the AI installs the editor's plan (Set plan '${PLAN_NAME}' for player 2)`);
  const placements = new Map<string, number[][]>((saved.deployment.placements as any[]).map((p) => [String(p.unit), p.models_inches]));
  let compared = 0;
  let exact = 0;
  for (let i = 0; i < 400 && compared < 3; i++) {
    const s = await d.evaluate(() => {
      const g = (window as any).__game;
      const room = g.play.local.room;
      const ui = g.play.mounted.ui;
      return {
        phase: Number(room.state.meta.phase),
        deploy: (ui?.available?.().actions ?? []).find((a: any) => a.type === 'DEPLOY_UNIT')?.unit_id ?? '',
        ai: (room.log as any[]).filter((r) => r.by === 2 && r.action?.type === 'DEPLOY_UNIT').map((r) => ({ unit: String(r.action.unit_id), desc: String(r.action._ai_description ?? '') })),
        units: Object.fromEntries(Object.entries(room.state.units as any).map(([id, u]: [string, any]) => [id, (u.models ?? []).map((m: any) => (m.position ? { x: Number(m.position.x), y: Number(m.position.y) } : null))])),
      };
    });
    const planned = s.ai.filter((a: any) => a.desc.includes(`from plan '${PLAN_NAME}'`) && !/\(repaired\)/.test(a.desc));
    compared = 0;
    exact = 0;
    for (const a of planned) {
      const want = placements.get(a.unit);
      if (!want) continue;
      compared++;
      const got = s.units[a.unit] as Array<{ x: number; y: number } | null>;
      if (want.every(([x, y], k) => got[k] && Math.abs(got[k]!.x - (44 - x) * 40) < 0.5 && Math.abs(got[k]!.y - (60 - y) * 40) < 0.5)) exact++;
    }
    if (compared >= 3 || s.phase >= 4) break;
    if (s.deploy) await deployOne(d, s.deploy);
    else if (!(await advance(d))) await d.waitForTimeout(250);
  }
  check(compared > 0 && exact === compared, `the AI deploys at the editor's positions, seat-2 mirrored (${exact}/${compared} unit(s))`);
  await d.screenshot({ path: join(out, 'editor-desktop-4-ai-plays-it.png') });

  // ── phone (iPhone 13) ──────────────────────────────────────────────────
  const ph = await newPage('phone', { ...devices['iPhone 13'] });
  const p = ph.page;
  await p.goto(`${base}/`);
  await ready(p);
  await startEditor(p);
  await p.screenshot({ path: join(out, 'editor-phone-1-banner.png') });
  const pv = await formationsAndDeploy(p, 'phone');
  check(pv.v.phase === 1 && pv.v.undeployed.length === 0 && !pv.sawHandoff, `phone: formations + every unit deployed, held in Deployment (phase ${pv.v.phase})`);
  await p.waitForSelector('#intent-painter', { timeout: 10000 });
  const prow = await p.locator('#intent-unit-list li').first().getAttribute('data-unit');
  const ps = await paint(p, prow ?? '', 'IntentVerbScreen');
  check(/: SCREEN$/.test(ps) && (await p.locator('#board-host svg [data-intent-badge]').count()) === 1, `phone: INTENTS works (${ps})`);
  await p.screenshot({ path: join(out, 'editor-phone-2-intents.png') });
} catch (e) {
  check(false, `e2e threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  for (const pg of pages) say(`app log:\n${(await appLines(pg).catch(() => [] as string[])).filter((l) => /Plan Editor|plan|PM-7a|rejected|WARN/i.test(l)).slice(-30).join('\n')}`);
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 5).join(' | ')}` : ''}`);
  await browser.close();
  await srv.close();
  const failed = results.filter((r) => !r.ok);
  say(`${results.length - failed.length}/${results.length} passed; screenshots in ${out}`);
  process.exit(failed.length === 0 ? 0 : 1);
}
