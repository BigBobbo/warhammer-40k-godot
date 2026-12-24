// The AI plan tools in the game app (plan tools step 2: PlanBrowserDialog + MainMenu's per-AI-seat
// "AI Plan" picker, PM-7a), end to end in Chromium on desktop and on an iPhone 13, against the
// production build (vite build + preview at /game/):
//   1 main menu > AI Plans: the shipped Ork plans listed (Plan / Army / Deployment / Terrain / Status / Where);
//     a shipped row shows its detail and cannot be renamed or deleted; Export downloads it in Godot's file format
//   2 Import a plan file (the shipped Grip, renamed "My Grip") -> listed first as "yours"; Rename -> "My Grip Two"
//     (the localStorage file moves); Delete opens the confirm, Cancel keeps it
//   3 New game, Versus the AI, P2 = recon_stomps on Hammer and Anvil: the "AI Plan" picker offers Auto, None and the
//     army's plans (another zone flagged [zone]); hidden in hot-seat; pick "My Grip Two"
//   4 Start: the AI seat installs it (Main._apply_configured_plans: "Set plan 'My Grip Two' for player 2" in the
//     worker's log) and its Battle Formations / Deployment come from the plan ("... from plan 'My Grip Two'"), the
//     human deploying through the board; each of the AI's planned placements lands where the plan puts it (seat-2
//     mirrored: [44 - x, 60 - y] inches)
//   5 phone (iPhone 13): the AI Plans screen, a row's detail, the picker, and a vs-AI start that installs the plan
// Screenshots: web/test-results/game-plans/*.png.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext, ConsoleMessage, Page } from 'playwright';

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
const GRIP_FILE = join(web, '..', '40k', 'data', 'ai_plans', 'orks_free_grab_grip_hammer_anvil.json');
const GRIP = JSON.parse(readFileSync(GRIP_FILE, 'utf8')) as any;
const MY_GRIP = JSON.stringify({ ...GRIP, name: 'My Grip' }, null, '\t');

const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
const outDir = join(web, '.build', 'game-e2e-plans');
const configFile = join(app, 'vite.config.mjs');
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
  const ctx = await browser.newContext({ acceptDownloads: true, ...ctxOpts });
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
const rowNames = (page: Page): Promise<string[]> => page.locator('#plan-table tbody tr td:first-child').allTextContents();

/** The board's phase-moving buttons (e2e/custodes.ts advance). */
async function advance(page: Page): Promise<string> {
  for (const sel of ['button[data-action-type="CONFIRM_FORMATIONS"]', 'button[data-action-type^="ROLL_OFF"]:not([disabled])', 'button[data-action-type="CHOOSE_DEPLOYMENT"]:not([disabled])', 'button[data-action-type="CONFIRM_FIRST_TURN"]:not([disabled])', '#phase-actions button[data-action-type^="END_"]:not([disabled])', '.decision.room button[data-ui="room-decide"]', '#decline-window', 'button[data-action-type^="CONFIRM_"]:not([disabled])', 'button[data-action-type^="DECLINE_"]:not([disabled])']) {
    const b = page.locator(`#board-host ${sel}`).first();
    if (await b.count()) {
      const t = (await b.getAttribute('data-action-type')) ?? sel;
      await b.click({ timeout: 3000 }).catch(() => undefined);
      return t;
    }
  }
  return '';
}

/** Deploy the human's next unit by pointer placement in its zone (e2e/custodes.ts deployOne). */
async function deployOne(page: Page, unitId: string): Promise<void> {
  const btn = page.locator(`#board-host #offboard-units button[data-unit="${unitId}"]`);
  if (!(await btn.count())) return;
  await btn.click();
  const spot = await page.evaluate((u: string) => {
    const ui = (window as any).__game.play.mounted.ui;
    const st = ui.session.state;
    const poly = st.board.deployment_zones.find((z: any) => z.player === st.units[u].owner).poly;
    const inside = (x: number, y: number): boolean => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b = poly[j]; if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c; } return c; };
    ui.startPlacing(u);
    for (let y = 2; y < 58; y += 1.5) for (let x = 2; x < 42; x += 1.5) if (inside(x, y) && ui.placementVerdict(x * 40, y * 40).valid) return { x: x * 40, y: y * 40 };
    return null;
  }, unitId);
  if (!spot) {
    const r = page.locator('#board-host #deploy button[data-action-type="PLACE_IN_RESERVES"]').first();
    if (await r.count()) await r.click();
    return;
  }
  const p = await page.evaluate(([bx, by]: [number, number]) => { document.querySelector('#board-host svg')!.scrollIntoView({ block: 'center' }); const svg = document.querySelector('#board-host svg') as SVGSVGElement; const q = new DOMPoint(bx, by).matrixTransform(svg.getScreenCTM()!); return { x: q.x, y: q.y }; }, [spot.x, spot.y] as [number, number]);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await page.waitForFunction(() => document.querySelector('#board-host svg g.ghost.placement')?.getAttribute('data-valid') === 'true', undefined, { timeout: 10000 }).catch(() => undefined);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(250);
}

/** The game as the human's board sees it, and the AI seat's recorded actions from the room. */
async function view(page: Page): Promise<{ phase: number; deploy: string; ai: Array<{ type: string; desc: string; unit: string }>; units: { [id: string]: { status: number; owner: number; models: Array<{ x: number; y: number } | null> } } }> {
  return page.evaluate(() => {
    const g = (window as any).__game;
    const ui = g?.play?.mounted?.ui;
    const st = g?.play?.local?.room?.state ?? ui?.session?.state;
    const log = (g?.play?.local?.room?.log ?? []) as Array<{ by?: number; action?: any }>;
    const units: any = {};
    for (const [id, u] of Object.entries((st?.units ?? {}) as any)) units[id] = { status: Number((u as any).status), owner: Number((u as any).owner), models: ((u as any).models ?? []).map((m: any) => (m?.position ? { x: Number(m.position.x), y: Number(m.position.y) } : null)) };
    return {
      phase: Number(st?.meta?.phase ?? -1),
      deploy: (ui?.available?.().actions ?? []).find((a: any) => a.type === 'DEPLOY_UNIT')?.unit_id ?? '',
      ai: log.filter((r) => r.by === 2).map((r) => ({ type: String(r.action?.type ?? ''), desc: String(r.action?._ai_description ?? ''), unit: String(r.action?.unit_id ?? '') })),
      units,
    };
  });
}

/** Menu > New game, Versus the AI with P2 = the Recon Stomps on Hammer and Anvil (the plans' army and zone). */
async function vsAiSetup(page: Page): Promise<void> {
  await page.click('#btn-new');
  await page.waitForSelector('#btn-start', { timeout: 60000 });
  await page.selectOption('#mode', 'vs_ai');
  await page.selectOption('#p2-army', 'recon_stomps');
  const layouts = await page.locator('#terrain option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  if (layouts.includes('take_and_hold_mirror_1')) await page.selectOption('#terrain', 'take_and_hold_mirror_1');
  await page.selectOption('#deployment', 'hammer_anvil');
  // the picker fills once the AI data has loaded (in the background: the form never waits for it)
  await page.waitForSelector('#p2-plan option[value="none"]', { state: 'attached', timeout: 60000 });
}

try {
  // ── desktop: the AI Plans screen ───────────────────────────────────────
  const desk = await newPage('desktop', { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const d = desk.page;
  await d.goto(`${base}/`);
  await ready(d);
  await d.click('#btn-plans');
  await d.waitForSelector('#plan-table tbody tr', { timeout: 60000 });
  const shipped = await rowNames(d);
  check(shipped.length === 3 && shipped.includes('Orks — Da Free-Grab Grip'), `AI Plans lists the shipped plans (${shipped.join(' | ')})`);
  check((await d.locator('#plan-table thead th').allTextContents()).join('|') === 'Plan|Army|Deployment|Terrain|Status|Where', 'columns: Plan / Army / Deployment / Terrain / Status / Where');
  check(/3 plan\(s\) — 0 of your own\./.test(String(await d.locator('#plan-status').textContent())), 'status line: "3 plan(s) — 0 of your own."');
  await d.locator('#plan-table tbody tr', { hasText: 'Da Free-Grab Grip' }).click();
  const detail = String(await d.locator('#plan-detail').textContent());
  check(detail.includes('res://data/ai_plans/orks_free_grab_grip_hammer_anvil.json') && (await d.locator('#btn-plan-rename').isDisabled()) && (await d.locator('#btn-plan-delete').isDisabled()), 'a shipped plan: detail with its path; Rename / Delete disabled');
  check(/ships with the game — it can be used but not renamed or deleted/.test(String(await d.locator('#plan-status').textContent())), 'a shipped plan says why it cannot be renamed or deleted');
  await d.screenshot({ path: join(out, 'desktop-1-browser-shipped.png') });
  const [dl] = await Promise.all([d.waitForEvent('download'), d.click('#btn-plan-export')]);
  const exported = readFileSync(await dl.path(), 'utf8');
  check(dl.suggestedFilename() === 'orks_free_grab_grip_hammer_anvil.json' && JSON.stringify(JSON.parse(exported)) === JSON.stringify(GRIP), `Export downloads the plan file (${dl.suggestedFilename()}, same content as the shipped file)`);

  // import / rename / delete-confirm
  await d.setInputFiles('#plan-import-file', { name: 'my_grip.json', mimeType: 'application/json', buffer: Buffer.from(MY_GRIP) });
  await d.waitForFunction(() => /Imported 'My Grip'/.test(document.querySelector('#plan-status')?.textContent ?? ''), undefined, { timeout: 10000 }).catch(() => undefined);
  const afterImport = await rowNames(d);
  check(afterImport[0] === 'My Grip' && (await d.locator('#plan-table tbody tr').first().locator('td').last().textContent()) === 'yours', `Import: "My Grip" listed first as yours (${afterImport.join(' | ')})`);
  await d.fill('#plan-rename', 'My Grip Two');
  await d.click('#btn-plan-rename');
  const keys = await d.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('w40k.ai_plans/')).sort());
  check((await rowNames(d))[0] === 'My Grip Two' && keys.join(',') === 'w40k.ai_plans/my_grip_two.json', `Rename: "My Grip Two", the stored file moved (${keys.join(',')})`);
  await d.click('#btn-plan-delete');
  check(/Delete 'My Grip Two'\? This cannot be undone\./.test(String(await d.locator('#plan-delete-dialog').textContent())), 'Delete asks for confirmation');
  await d.screenshot({ path: join(out, 'desktop-2-browser-delete-confirm.png') });
  await d.click('[data-act="plan-delete-no"]');
  check((await rowNames(d))[0] === 'My Grip Two' && (await d.locator('#plan-delete-dialog').count()) === 0, 'Cancel keeps the plan');
  await d.locator('#plan-table tbody tr', { hasText: 'My Grip Two' }).click();
  await d.screenshot({ path: join(out, 'desktop-3-browser-yours.png') });
  await d.click('#btn-back');

  // ── desktop: the per-seat picker ───────────────────────────────────────
  await vsAiSetup(d);
  check(await d.locator('#p2-plan-row').isVisible(), 'vs AI: the "AI Plan" picker is shown for the AI seat');
  const labels = await d.locator('#p2-plan option').allTextContents();
  check(labels[0] === 'Auto (best match)' && labels[1] === 'None (no plan)' && labels.includes('My Grip Two') && labels.includes('Orks — Da Free-Grab Grip') && labels.some((l) => /Crucible {2}\[crucible_of_battle\]$/.test(l)), `picker options: ${labels.join(' | ')}`);
  await d.selectOption('#p2-army', 'adeptus_custodes');
  check((await d.locator('#p2-plan option').count()) === 2, 'another army: only Auto and None');
  await d.selectOption('#p2-army', 'recon_stomps');
  await d.selectOption('#mode', 'hotseat');
  check(!(await d.locator('#p2-plan-row').isVisible()), 'hot-seat: no AI Plan picker');
  await d.selectOption('#mode', 'vs_ai');
  await d.selectOption('#p2-plan', 'user://ai_plans/my_grip_two.json');
  await d.screenshot({ path: join(out, 'desktop-4-picker.png') });

  // ── desktop: the AI plays the plan ─────────────────────────────────────
  await d.click('#btn-start');
  await d.waitForSelector('#game #board-host svg', { timeout: 60000 });
  check((await d.evaluate(() => (window as any).__game?.play?.local?.room?.state?.meta?.game_config?.player2_plan)) === 'user://ai_plans/my_grip_two.json', 'game_config.player2_plan = the picked plan path');
  // the worker's first lines (the app keeps its last 400 log lines, and the AI's deployment fills them)
  const installLines = async (pg: Page, plan: string): Promise<string[]> => {
    for (let i = 0; i < 120; i++) {
      const ls = (await appLines(pg)).filter((l) => l.includes(plan));
      if (ls.some((l) => l.includes('AI plan:'))) return ls;
      await pg.waitForTimeout(250);
    }
    return [];
  };
  const lines = await installLines(d, 'My Grip Two');
  let v = await view(d);
  let shotDeploy = false;
  for (let i = 0; i < 400; i++) {
    v = await view(d);
    const planned = v.ai.filter((a) => a.type === 'DEPLOY_UNIT' && a.desc.includes("from plan 'My Grip Two'"));
    if (planned.length >= 3 || v.phase > 4) break;
    if (v.deploy) {
      await deployOne(d, v.deploy);
      if (!shotDeploy && planned.length > 0) {
        shotDeploy = true;
        await d.screenshot({ path: join(out, 'desktop-5-ai-deploys-from-plan.png') });
      }
      continue;
    }
    if (!(await advance(d))) await d.waitForTimeout(250);
  }
  check(lines.some((l) => l.includes("Set plan 'My Grip Two' for player 2")), 'the AI worker installed the plan (Set plan \'My Grip Two\' for player 2)');
  check(lines.some((l) => l.includes('Player 2 AI plan: My Grip Two')), 'the plan choice line (Player 2 AI plan: My Grip Two)');
  const fromPlan = v.ai.filter((a) => /from plan 'My Grip Two'/.test(a.desc));
  check(fromPlan.some((a) => a.type === 'DEPLOY_UNIT'), `the AI deploys from the plan (${fromPlan.length} planned action(s): ${[...new Set(fromPlan.map((a) => a.type))].join(', ')})`);
  // every planned DEPLOY_UNIT put its models where the plan says (seat 2 mirrored), within a repair's nudge
  const placements = new Map<string, Array<[number, number]>>((GRIP.deployment.placements as any[]).map((p) => [String(p.unit), p.models_inches]));
  let compared = 0;
  let exact = 0;
  for (const a of fromPlan.filter((x) => x.type === 'DEPLOY_UNIT' && !/\(repaired\)/.test(x.desc))) {
    const want = placements.get(a.unit);
    const got = v.units[a.unit]?.models ?? [];
    if (!want) continue;
    compared++;
    if (want.every(([x, y], k) => got[k] !== null && got[k] !== undefined && Math.abs(got[k]!.x - (44 - x) * 40) < 0.5 && Math.abs(got[k]!.y - (60 - y) * 40) < 0.5)) exact++;
  }
  check(compared > 0 && exact === compared, `the planned placements land on the plan's mirrored positions (${exact}/${compared} unit(s))`);
  await d.screenshot({ path: join(out, 'desktop-6-after-ai-deployment.png') });

  // ── phone (iPhone 13) ──────────────────────────────────────────────────
  const ph = await newPage('phone', { ...devices['iPhone 13'] });
  const p = ph.page;
  await p.goto(`${base}/`);
  await ready(p);
  await p.click('#btn-plans');
  await p.waitForSelector('#plan-table tbody tr', { timeout: 60000 });
  await p.setInputFiles('#plan-import-file', { name: 'my_grip.json', mimeType: 'application/json', buffer: Buffer.from(MY_GRIP) });
  await p.waitForFunction(() => /Imported 'My Grip'/.test(document.querySelector('#plan-status')?.textContent ?? ''), undefined, { timeout: 10000 }).catch(() => undefined);
  await p.locator('#plan-table tbody tr', { hasText: 'Da Free-Grab Grip' }).click();
  const fits = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  check((await rowNames(p)).length === 4 && fits, `phone: AI Plans lists 4 plans and the page does not scroll sideways (${fits})`);
  await p.screenshot({ path: join(out, 'phone-1-browser.png') });
  await p.click('#btn-back');
  await vsAiSetup(p);
  await p.selectOption('#p2-plan', 'res://data/ai_plans/orks_free_grab_grip_hammer_anvil.json');
  await p.locator('#p2-plan-row').scrollIntoViewIfNeeded();
  await p.screenshot({ path: join(out, 'phone-2-picker.png') });
  await p.click('#btn-start');
  await p.waitForSelector('#game #board-host svg', { timeout: 60000 });
  let installed = false;
  for (let i = 0; i < 120 && !installed; i++) {
    installed = (await appLines(p)).some((l) => l.includes("Set plan 'Orks — Da Free-Grab Grip' for player 2"));
    if (!installed) {
      if (!(await advance(p))) await p.waitForTimeout(250);
    }
  }
  check(installed, 'phone: the AI seat installs the shipped Grip plan picked on the phone');
  await p.screenshot({ path: join(out, 'phone-3-game.png') });
} catch (e) {
  check(false, `e2e threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  for (const pg of pages) say(`app log:\n${(await appLines(pg).catch(() => [] as string[])).filter((l) => /plan|PM-7a|PlanManager/i.test(l)).slice(-25).join('\n')}`);
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 5).join(' | ')}` : ''}`);
  await browser.close();
  await srv.close();
  const failed = results.filter((r) => !r.ok);
  say(`${results.length - failed.length}/${results.length} passed; screenshots in ${out}`);
  process.exit(failed.length === 0 ? 0 : 1);
}
