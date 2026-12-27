// The defender's reactive stratagems with a HUMAN defender (R1, Godot defect R1-6): ShootingPhase opens the "enemy
// targets your unit" shooting window only for a human defender (ShootingPhase.gd:3018-3019), so HULKING BRUTES,
// SPEEDIEST FREEKS and GROT SHIELDS never fire in an AI-vs-AI recording and no replay covers them. Real clicks,
// desktop and iPhone 13, hot-seat, on the production build (VITE_W40K_TEST_HOOK=1):
//   fixture ork11e_orks_reactive (P1 Custodes active, P2 Orks) entered at SHOOTING, with the set-up privileges of
//   Godot's ork11e_hulking_brutes / ork11e_speediest_freeks / ork11e_grot_shields scenarios (P2's detachment flipped
//   to Bully Boyz / Kult of Speed / Runt Swarm; the Nobz / Warbikers / Kommandos moved as those scripts move them);
//   Custodian Guard C shoots its guardian spears at the Nobz / the Warbikers / the Flash Gitz (within 3" of the
//   Gretchin); after the handoff the defender's reactive prompt lists the stratagem; Use; the flag and the CP.
// The edited fixture and the scenario naming it are served by the test (page.route).
//   node apps/game/e2e/reactive-stratagems.ts   (screenshots: web/test-results/game/reactive-*.png)
import { pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Page } from 'playwright';
import { createEngineContext, ENGINE_DATA_FILES, engineDataFromJson } from '@w40k/engine/engine-context';
import { loadFactionStratagems } from '@w40k/engine/stratagems';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (saves, state, actions)
type Dict = { [k: string]: any };
interface Win { __game?: { availableActions(): Dict[]; getState(): Dict; play?: { local?: { room?: { log: Array<{ seq: number; by: number; action: { type?: string } }> } } } } }

process.env.VITE_W40K_TEST_HOOK = '1';
const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const out = join(web, 'test-results', 'game');
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string }> = [];
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};

// ---- the fixture, edited as Godot's scenarios edit it (their execute_script set-up steps) ----
const FIXTURE = resolve(web, '../40k/tests/saves/ork11e_orks_reactive.w40ksave');
const readSave = (): Dict => JSON.parse(gunzipSync(Buffer.from(readFileSync(FIXTURE, 'utf8').trim(), 'base64')).toString('utf8')) as Dict;
const writeSave = (j: Dict): Buffer => Buffer.from(gzipSync(Buffer.from(JSON.stringify(j), 'utf8')).toString('base64'), 'utf8');
const place = (j: Dict, uid: string, pts: Array<[number, number]>): void => {
  j.units[uid].models.forEach((m: Dict, i: number) => {
    m.position = { x: pts[i][0] * 40.0, y: pts[i][1] * 40.0 };
  });
};
interface Case {
  name: string;
  detachment: string;
  setup(j: Dict): void;
  target: string;
  targetName: RegExp;
  strat: RegExp;
  /** the option to press in the prompt (the one Godot's scenario clicks) */
  option: RegExp;
  /** a follow-up pick the stratagem asks for (StratagemTargetDialog), if any */
  pick?: RegExp;
  /** the effect: a state path and its value */
  path: string;
  value: unknown;
  /** CP the defender spends */
  cp: number;
}
const CASES: Case[] = [
  {
    // ork11e_hulking_brutes step 7: the Nobz step 4" clear of Custodian Guard B
    name: 'hulking-brutes',
    detachment: 'Bully Boyz',
    setup: (j) => place(j, 'U_NOBZ_A', [[41.0, 35.0], [42.6, 35.0], [41.0, 36.6], [42.6, 36.6], [41.8, 38.2]]),
    target: 'U_NOBZ_A',
    targetName: /^(All )?→ Nobz\b/,
    strat: /HULKING BRUTES/,
    // ork11e_hulking_brutes step 34: the +1 CP upgrade (every ranged attack)
    option: /^Upgrade on Nobz \(2 CP\)/,
    path: 'units.U_NOBZ_A.flags.ork11e_hulking_brutes',
    value: 'all',
    cp: 2,
  },
  {
    // ork11e_speediest_freeks step 8: the Warbikers in a line in range
    name: 'speediest-freeks',
    detachment: 'Kult of Speed',
    setup: (j) => place(j, 'U_WARBIKERS_A', [0, 1, 2].map((i) => [42.0, 34.0 + 3.2 * i] as [number, number])),
    target: 'U_WARBIKERS_A',
    targetName: /^(All )?→ Warbikers\b/,
    strat: /SPEEDIEST FREEKS/,
    option: /^Warbikers\b/,
    path: 'units.U_WARBIKERS_A.flags.ork11e_speediest_freeks',
    value: true,
    cp: 1,
  },
  {
    // ork11e_grot_shields step 7: the Kommandos moved (the Flash Gitz are within 3" of Gretchin C in the fixture)
    name: 'grot-shields',
    detachment: 'Runt Swarm',
    setup: (j) => place(j, 'U_KOMMANDOS_A', Array.from({ length: 10 }, (_, i) => [[37.0, 38.5, 40.0, 41.5, 43.0][i % 5], [39.5, 41.0][Math.floor(i / 5)]] as [number, number])),
    target: 'U_FLASH_GITZ_A',
    targetName: /^(All )?→ Flash Gitz\b/,
    strat: /GROT SHIELDS/,
    // ork11e_grot_shields steps 28 / 36: Use on Gretchin C, then the unit it shields (StratagemTargetDialog)
    option: /^Gretchin\b/,
    pick: /Flash Gitz/,
    path: 'units.U_FLASH_GITZ_A.flags.ork11e_grot_shields.gretchin_unit_id',
    value: 'U_GRETCHIN_C',
    cp: 1,
  },
];

const hostServer = new URL('../../../packages/game-test/scripts/host-server.ts', import.meta.url).href;
const { startAppServer } = (await import(hostServer)) as { startAppServer(): Promise<{ url: string; close(): Promise<void> }> };
const srv = await startAppServer();
const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

const roomLog = (page: Page) => page.evaluate(() => ((window as unknown as Win).__game?.play?.local?.room?.log ?? []).map((e) => `P${e.by} ${String(e.action.type)}`));
const st = (page: Page) => page.evaluate(() => (window as unknown as Win).__game!.getState());

async function tapUnit(page: Page, unitId: string): Promise<void> {
  const p = await page.evaluate((u: string) => {
    const s = (window as unknown as Win).__game!.getState() as Dict;
    const m = ((s.units[u]?.models ?? []) as Dict[]).find((q) => q.alive !== false && q.position);
    if (!m?.position) return null;
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    svg.scrollIntoView({ block: 'center' });
    const q = new DOMPoint(m.position.x, m.position.y).matrixTransform(svg.getScreenCTM()!);
    return { x: q.x, y: q.y };
  }, unitId);
  if (!p) return;
  if (await page.evaluate(() => 'ontouchstart' in window)) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
}

const ENGINE_DATA = resolve(web, 'packages/engine/src/data/generated');
let tables: ReturnType<typeof engineDataFromJson> | undefined;
const engineTables = (): ReturnType<typeof engineDataFromJson> => {
  if (tables) return tables;
  const files: Dict = {};
  for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(join(ENGINE_DATA, f), 'utf8'));
  return (tables = engineDataFromJson(files as never));
};

async function boot(page: Page, c: Case): Promise<void> {
  const j = readSave();
  j.factions['2'].detachment = c.detachment; // GameState.state["factions"]["2"].merge({"detachment": …})
  // StratagemManager.load_faction_stratagems_for_player(2): P2's faction rows for the new detachment
  const ctx = createEngineContext(engineTables(), { initialState: j as never });
  j.stratagem_manager.player_faction_stratagems['2'] = loadFactionStratagems(ctx, j as never, 2).map((x: Dict) => String(x.id));
  c.setup(j);
  const fixture = `z1_reactive_${c.name}`;
  const id = `z1_reactive_${c.name}`;
  await page.route(`**/fixtures/${fixture}.w40ksave`, (r) => r.fulfill({ contentType: 'application/octet-stream', body: writeSave(j) }));
  await page.route(`**/scenarios/${id}.json`, (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ id, fixture, rng_seed: 42, edition: 11, transition_to_phase: 8, disable_ai: true, steps: [] }) }));
  await page.goto(`${srv.url}?scenario=${id}`);
  await page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
}

async function runCase(name: string, page: Page, c: Case, errors: string[]): Promise<void> {
  const tag = `${name} ${c.name}`;
  await boot(page, c);
  const s0 = await st(page);
  check(Number(s0.meta.phase) === 8 && Number(s0.meta.active_player) === 1, `${tag}: SHOOTING, Custodes (P1) active`);
  const cp0 = Number(s0.players['2'].cp);
  const shooter = 'U_CUSTODIAN_GUARD_C';
  await tapUnit(page, shooter);
  await page.getByRole('button', { name: 'No stratagem' }).first().click({ timeout: 4000 }).catch(() => undefined);
  await page.locator(`button[data-action-type="SELECT_SHOOTER"]:visible`).first().click({ timeout: 5000 }).catch((e: unknown) => say(`select: ${String(e).split('\n')[0]}`));
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'No stratagem' }).first().click({ timeout: 4000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  // the targeting panel's quick-assign row (ShootingController _refresh_quick_assign_buttons, Z2 parity: "All → <name>  [range T Sv (models)]  ~dmg", "→ <name> ..." once a weapon is picked)
  await page.locator('#shoot-targets button[data-ui="shoot-target"]', { hasText: c.targetName }).first().click({ timeout: 5000 });
  await page.waitForTimeout(300);
  await page.locator('button[data-action-type="CONFIRM_TARGETS"]:visible').first().click({ timeout: 5000 });
  await page.waitForTimeout(500);
  if (await page.locator('#handoff button:visible').count()) await page.locator('#handoff button:visible').first().click();
  await page.waitForTimeout(800);
  // the defender's reactive prompt (hot-seat: P2's turn of the device), listing the stratagem
  const prompt = page.locator('.uk-hud-prompt');
  await page.waitForFunction((re: string) => new RegExp(re).test(document.querySelector('.uk-hud-prompt')?.textContent ?? ''), c.strat.source, { timeout: 10000 }).catch(() => undefined);
  const text = ((await prompt.innerText().catch(() => '')) ?? '').replace(/\s+/g, ' ');
  check(c.strat.test(text) && /being targeted by/.test(text), `${tag}: the defender's reactive prompt lists ${c.strat.source} ("${text.slice(0, 160)}")`);
  const buttons = await page.locator('.uk-hud-prompt button:visible').allTextContents();
  check(buttons.some((b) => c.option.test(b.trim())), `${tag}: its option is offered (${buttons.map((b) => b.trim()).join(' | ')})`);
  await page.screenshot({ path: join(out, `reactive-${name}-${c.name}-1-prompt.png`) });
  await page.locator('.uk-hud-prompt button:visible').filter({ hasText: c.option }).first().click({ timeout: 5000 });
  await page.waitForTimeout(600);
  if (c.pick) {
    // the stratagem's follow-up pick (StratagemTargetDialog): the unit it protects
    if (await page.locator('#handoff button:visible').count()) await page.locator('#handoff button:visible').first().click();
    await page.waitForTimeout(400);
    // asked only when the shot has more than one eligible target (Godot's scenario splits the attack over three);
    // with one target the protected unit is that one
    const pickButtons = await page.locator('.uk-hud-prompt button:visible').allTextContents();
    if (pickButtons.some((b) => c.pick!.test(b))) {
      await page.locator('.uk-hud-prompt button:visible').filter({ hasText: c.pick }).first().click({ timeout: 5000 });
      await page.waitForTimeout(600);
    } else say(`${tag}: no follow-up pick (one target)`);
  }
  const s1 = await st(page);
  const val = c.path.split('.').reduce((o: Dict | undefined, k) => (o === undefined || o === null ? undefined : o[k]), s1 as Dict);
  check(JSON.stringify(val) === JSON.stringify(c.value), `${tag}: ${c.path} = ${JSON.stringify(val)} (expected ${JSON.stringify(c.value)})`);
  check(Number(s1.players['2'].cp) === cp0 - c.cp, `${tag}: the defender paid ${c.cp} CP (${cp0} → ${s1.players['2'].cp})`);
  check(Number(s1.players['1'].cp) === Number(s0.players['1'].cp), `${tag}: the attacker paid nothing`);
  const log = await roomLog(page);
  check(log.some((l) => /^P2 USE_REACTIVE_STRATAGEM$/.test(l)), `${tag}: the defender's own seat sent USE_REACTIVE_STRATAGEM (${log.slice(-4).join(', ')})`);
  await page.screenshot({ path: join(out, `reactive-${name}-${c.name}-2-used.png`) });
  check(errors.length === 0, `${tag}: no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
}

try {
  for (const [name, opts] of [['desktop', { viewport: { width: 1280, height: 800 } }], ['phone', { ...devices['iPhone 13'] }]] as const) {
    if (process.env.ONLY_DESKTOP && name === 'phone') continue;
    for (const c of CASES) {
      if (process.env.CASE && process.env.CASE !== c.name) continue;
      const ctx = await pinned(browser.newContext({ ...opts, serviceWorkers: 'block' }));
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => {
        if (/reading 'scope'/.test(String(e))) return; // service workers blocked: main.ts's register() resolves undefined
        errors.push(String(e));
      });
      await runCase(name, page, c, errors);
      await ctx.close();
    }
  }
} catch (e) {
  check(false, `e2e threw: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed; screenshots in ${out}`);
process.exit(failed.length ? 1 : 0);
