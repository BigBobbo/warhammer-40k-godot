// The new-game form's mission / map choices and the hot-seat hand-off cover, Chromium desktop
// (1280x800) and iPhone 13, by real clicks (Godot MainMenu: dispositions -> terrain layouts
// filtered by the pairing -> the layout's recommended deployments; ArmyListManager seats):
//   1 each seat takes a list whose detachments give several dispositions and picks one of those (not the one
//     shown; the others are greyed out, MainMenu._refresh_disposition_options), the terrain list follows the pair
//     (TerrainManager matchup layouts), a layout is picked and the deployment snaps to the one it
//     recommends (desktop: then another deployment is picked by hand); the seed is typed
//   2 Start: the started game's state carries every choice (meta.game_config dispositions /
//     terrain / deployment / seat types, the board's deployment zones and terrain pieces of the
//     picked layout and deployment, the 11e primary mission of the disposition pair); the form
//     re-opens with the same choices
//   3 phone, hot-seat: after P1's Battle Formations the hand-off cover hides the whole board on the
//     phone's screen (every tap lands on the cover, not the board) and "I'm Player 2" hands over
//   Secondary Missions (MainMenu P2-85, Y5's picker in #secondaries-host): the desktop puts P2 on Fixed with two
//   missions picked in its FixedMissionSelectionDialog (hud-extras does P1), the phone keeps both on Tactical; the
//   game's game_config and secondary_missions.player_state carry them and the form re-opens with them.
//   node apps/game/e2e/new-game.ts   (screenshots: web/test-results/game/new-game-*.png; SKIP_BUILD=1 reuses .build/game-e2e)
import { topbarClick, pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContextOptions, Page } from 'playwright';
import { Phase } from '@w40k/engine/state';

type Dict = { [k: string]: unknown };
interface Win { __game?: { lines?: string[]; play?: { local?: { room?: { currentSeq: number; state: Dict } } } } }

const here = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(here, '..');
const web = resolve(app, '../..');
const out = join(web, 'test-results', 'game');
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string }> = [];
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};

const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
const outDir = join(web, '.build', 'game-e2e');
const configFile = join(app, 'vite.config.mjs');
process.env.VITE_W40K_TEST_HOOK = '1';
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const srv = await preview({ configFile, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const base = srv.resolvedUrls.local[0].replace(/\/$/, '') + (srv.resolvedUrls.local[0].endsWith('/game/') ? '' : '/game');
const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser: Browser = await chromium.launch(exe ? { executablePath: exe } : {});
const errors: string[] = [];
const shot = (page: Page, name: string): Promise<unknown> => page.screenshot({ path: join(out, `${name}.png`) });
const ready = (page: Page): Promise<unknown> => page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });

interface Opt { value: string; text: string; deployments: string[]; disabled: boolean }
const options = (page: Page, id: string): Promise<Opt[]> => page.locator(`#${id} option`).evaluateAll((os) => (os as HTMLOptionElement[]).map((o) => ({ value: o.value, text: (o.textContent ?? '').trim(), deployments: (o.dataset.deployments ?? '').split(',').filter(Boolean), disabled: o.disabled })));
const value = (page: Page, id: string): Promise<string> => page.inputValue(`#${id}`);

/** The started game's room state (a hot-seat / vs-AI game runs its Room in the page). */
const roomState = (page: Page): Promise<Dict | null> => page.evaluate(() => {
  const r = (window as unknown as Win).__game?.play?.local?.room;
  return r ? (JSON.parse(JSON.stringify(r.state)) as Dict) : null;
});

interface Picks { mode: string; p1Army: string; p2Army: string; p1Disp: string; p2Disp: string; terrain: string; deployment: string; seed: number; secondaries: { 1: { mode: string; missions: string[] }; 2: { mode: string; missions: string[] } } }

/**
 * Walk the form like a player: dispositions first (the layout list follows), then a layout (the
 * deployment snaps to one it recommends), then another recommended deployment. `pick` chooses
 * the option index among the candidates (desktop and phone take different ones).
 */
/** The seats' lists per run: each army's detachments give more than one Force Disposition (sw11e_gw_import_2000 three,
 *  declaring Take and Hold; the codex test lists two). */
const ARMIES: { [tag: string]: { p1: string; p2: string } } = {
  desktop: { p1: 'sw11e_gw_import_2000', p2: 'sm11e_codex_test' },
  phone: { p1: 'sw11e_codex_test', p2: 'sw11e_gw_import_2000' },
};

async function fillForm(page: Page, tag: string, mode: string, seed: number, pick: (n: number) => number, ownDeployment: boolean, p2Fixed: boolean): Promise<Picks> {
  await page.click('#btn-new');
  await page.waitForSelector('#btn-start', { timeout: 60000 });
  await page.selectOption('#mode', mode);
  // each seat's Force Disposition follows its army (11e 25.04, MainMenu._refresh_disposition_options: the ones the
  // army's detachments do not give are greyed out). The default lists give ONE each, so the seats take lists whose
  // detachments give several, and the picks below are among the offered (enabled) ones, as a player can pick them.
  for (const [id, army] of [['p1-army', ARMIES[tag].p1], ['p2-army', ARMIES[tag].p2]] as const) {
    await page.selectOption(`#${id}`, army);
    const seat = id === 'p1-army' ? 'p1-disp' : 'p2-disp';
    await page.waitForFunction((s) => Array.from((document.getElementById(s) as HTMLSelectElement).options).some((o) => o.disabled), seat, { timeout: 15000 });
  }
  const disp = await options(page, 'p1-disp');
  const offered = { 1: (await options(page, 'p1-disp')).filter((o) => !o.disabled), 2: (await options(page, 'p2-disp')).filter((o) => !o.disabled) };
  check(disp.length >= 2 && offered[1].length >= 2 && offered[2].length >= 2,
    `${tag}: the form lists ${disp.length} dispositions (${disp.map((o) => o.value).join(', ')}); the armies offer P1 ${offered[1].map((o) => o.value).join('/')} (${ARMIES[tag].p1}), P2 ${offered[2].map((o) => o.value).join('/')} (${ARMIES[tag].p2})`);
  const layoutsBefore = (await options(page, 'terrain')).map((o) => o.value);
  // each seat an offered disposition other than the one shown (the army's own / first legal pick)
  for (const [id, k] of [['p1-disp', 1], ['p2-disp', 2]] as const) {
    const cur = await value(page, id);
    const others = offered[k].filter((o) => o.value !== cur);
    await page.selectOption(`#${id}`, others[pick(others.length + k) % others.length].value);
  }
  const p1Disp = await value(page, 'p1-disp');
  const p2Disp = await value(page, 'p2-disp');
  const layouts = await options(page, 'terrain');
  // the pair's three official boards, Layouts A, B and C ("ec14_<a>_vs_<b>_<letter>", either order)
  const boards = [`${p1Disp}_vs_${p2Disp}`, `${p2Disp}_vs_${p1Disp}`].map((m) => ['a', 'b', 'c'].map((l) => `ec14_${m}_${l}`).join());
  check(boards.includes(layouts.map((l) => l.value).join()) && layouts.every((l) => l.deployments.length === 1),
    `${tag}: the terrain list follows the pair ${p1Disp} / ${p2Disp}: ${layouts.map((l) => l.value).join(', ')} (before: ${layoutsBefore.join(', ')}), each with its recommended deployment`);
  const layout = layouts[pick(layouts.length) % layouts.length];
  await page.selectOption('#terrain', layout.value);
  const snapped = await value(page, 'deployment');
  check(layout.deployments.includes(snapped), `${tag}: picking ${layout.value} snaps the deployment to one it recommends (${snapped} of ${layout.deployments.join(', ')})`);
  // every layout recommends one deployment: the desktop then picks another one by hand (the list offers all of them)
  if (ownDeployment) {
    const all = (await options(page, 'deployment')).map((o) => o.value).filter((x) => x !== snapped);
    await page.selectOption('#deployment', all[pick(all.length) % all.length]);
  }
  const deployment = await value(page, 'deployment');
  check(ownDeployment ? deployment !== snapped && deployment !== '' : deployment === snapped, `${tag}: deployment ${deployment} (${ownDeployment ? 'picked by hand over the recommended ' + snapped : 'the recommended one kept'})`);
  await page.fill('#seed', String(seed));
  // Secondary Missions: P1 Tactical; P2 Fixed with two missions from its FixedMissionSelectionDialog (desktop) or Tactical
  const head = String(await page.locator('#secondaries-host .uk-set-head').textContent().catch(() => ''));
  check(head === 'Secondary Missions:' && (await page.locator('[data-uk-sm-mode="1"]').count()) === 1 && (await page.locator('[data-uk-sm-mode="2"]').count()) === 1, `${tag}: the form has "Secondary Missions:" with a mode per player ("${head}")`);
  await page.selectOption('[data-uk-sm-mode="1"]', 'tactical');
  const secondaries: Picks['secondaries'] = { 1: { mode: 'tactical', missions: [] }, 2: { mode: 'tactical', missions: [] } };
  if (p2Fixed) {
    await page.selectOption('[data-uk-sm-mode="2"]', 'fixed');
    await page.click('[data-uk-sm-select="2"]');
    const dlg = page.locator('#secondaries-host [data-uk-dialog="FixedMissionSelectionDialog"]');
    await dlg.waitFor({ state: 'visible', timeout: 5000 });
    const boxes = dlg.locator('input[type="checkbox"]');
    const n = await boxes.count();
    const picked = [String(await boxes.nth(pick(n) % n).getAttribute('value')), String(await boxes.nth((pick(n) + 2) % n).getAttribute('value'))];
    for (const v of picked) await dlg.locator(`input[value="${v}"]`).check();
    await dlg.locator('[data-uk-submit="pick"]').click();
    const btn = String(await page.locator('[data-uk-sm-select="2"]').textContent()).trim();
    check(/ \+ /.test(btn), `${tag}: P2 on Fixed: ${picked.join(', ')} picked in its FixedMissionSelectionDialog ("${btn}" on the button)`);
    secondaries[2] = { mode: 'fixed', missions: picked.sort() };
  } else await page.selectOption('[data-uk-sm-mode="2"]', 'tactical');
  await shot(page, `new-game-${tag}-form`);
  return { mode, p1Army: await value(page, 'p1-army'), p2Army: await value(page, 'p2-army'), p1Disp, p2Disp, terrain: layout.value, deployment, seed, secondaries };
}

/** Start, then the started game's state against every choice. */
async function startAndCheck(page: Page, tag: string, p: Picks): Promise<Dict> {
  await page.click('#btn-start');
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await page.waitForFunction(() => Number(document.getElementById('net-strip')?.dataset.seq) >= 1, null, { timeout: 30000 });
  const st = (await roomState(page)) ?? {};
  const meta = (st.meta ?? {}) as Dict;
  const gc = (meta.game_config ?? {}) as Dict;
  const board = (st.board ?? {}) as Dict;
  check(gc.player1_disposition === p.p1Disp && gc.player2_disposition === p.p2Disp,
    `${tag}: the game's dispositions are the picks (game_config ${String(gc.player1_disposition)} / ${String(gc.player2_disposition)})`);
  check(gc.terrain === p.terrain && gc.deployment === p.deployment && meta.from_menu === true,
    `${tag}: the game's terrain layout and deployment are the picks (game_config ${String(gc.terrain)} / ${String(gc.deployment)}, from_menu ${String(meta.from_menu)})`);
  const types = p.mode === 'vs_ai' ? ['HUMAN', 'AI'] : ['HUMAN', 'HUMAN'];
  check(gc.player1_type === types[0] && gc.player2_type === types[1], `${tag}: seat types for ${p.mode}: ${String(gc.player1_type)} / ${String(gc.player2_type)}`);
  check(meta.phase === Phase.FORMATIONS && Number(meta.battle_round ?? 1) === 1, `${tag}: the game opens at Battle Formations (phase ${String(meta.phase)})`);
  // the board was built from the picks: the deployment's zones and the layout's terrain pieces
  const zones = (board.deployment_zones ?? []) as unknown[];
  const terrain = (board.terrain_features ?? board.terrain ?? []) as unknown[];
  const layoutTag = String(board.terrain_layout ?? meta.terrain_layout ?? (st as Dict).terrain_layout ?? '');
  const deployTag = String(board.deployment_type ?? meta.deployment_type ?? (st as Dict).deployment_type ?? '');
  check(Array.isArray(zones) && zones.length === 2 && Array.isArray(terrain) && terrain.length > 0 && (layoutTag === '' || layoutTag === p.terrain) && (deployTag === '' || deployTag === p.deployment),
    `${tag}: the board has the deployment's 2 zones and ${terrain.length} terrain piece(s) of ${p.terrain} (board layout "${layoutTag}", deployment "${deployTag}")`);
  const armies = Object.values((st.units ?? {}) as Dict).map((u) => Number((u as Dict).owner));
  check(armies.includes(1) && armies.includes(2), `${tag}: both armies are on the roster (${armies.filter((o) => o === 1).length} / ${armies.filter((o) => o === 2).length} units)`);
  // Secondary Missions: MainMenu's config keys, and the secondaries set-up after the armies (secondary_missions.player_state)
  const ps = ((st.secondary_missions ?? {}) as Dict).player_state as { [k: string]: { mode?: string; active?: Array<{ id: string }> } } | undefined;
  const got = [1, 2].map((q) => ({ cfg: String(gc[`player${q}_secondary_mode`]), fixed: ((gc[`player${q}_fixed_missions`] ?? []) as string[]).slice().sort(), mode: String(ps?.[String(q)]?.mode), active: (ps?.[String(q)]?.active ?? []).map((m) => m.id).sort() }));
  const want = [p.secondaries[1], p.secondaries[2]];
  check(got.every((g, i) => g.cfg === want[i].mode && g.mode === want[i].mode && JSON.stringify(g.fixed) === JSON.stringify(want[i].missions) && (want[i].mode !== 'fixed' || JSON.stringify(g.active) === JSON.stringify(want[i].missions))),
    `${tag}: the game's secondaries are the picks (${got.map((g, i) => `P${i + 1} ${g.cfg}/${g.mode}${g.fixed.length ? ` ${g.fixed.join('+')} active ${g.active.join('+')}` : ''}`).join('; ')})`);
  return st;
}

async function reopenShowsPicks(page: Page, tag: string, p: Picks): Promise<void> {
  await topbarClick(page, '#btn-menu');
  await page.click('#btn-new');
  await page.waitForSelector('#btn-start', { timeout: 60000 });
  const now = { mode: await value(page, 'mode'), p1: await value(page, 'p1-disp'), p2: await value(page, 'p2-disp'), terrain: await value(page, 'terrain'), deployment: await value(page, 'deployment'), seed: await value(page, 'seed'), sm2: await page.inputValue('[data-uk-sm-mode="2"]') };
  check(now.mode === p.mode && now.p1 === p.p1Disp && now.p2 === p.p2Disp && now.terrain === p.terrain && now.deployment === p.deployment && now.seed === String(p.seed) && now.sm2 === p.secondaries[2].mode,
    `${tag}: the form re-opens with the last game's choices (${JSON.stringify(now)})`);
  await page.click('#btn-back');
}

async function open(name: string, ctxOpts: BrowserContextOptions): Promise<{ page: Page; close(): Promise<void> }> {
  const ctx = await pinned(browser.newContext(ctxOpts));
  const page = await ctx.newPage();
  page.on('pageerror', (e: Error) => errors.push(`${name}: ${String(e)}`));
  await page.goto(`${base}/`);
  await ready(page);
  if (await page.locator('#btn-seen').count()) await page.click('#btn-seen');
  return { page, close: () => ctx.close() };
}

/** P1's Battle Formations through its form (a Warlord picked when the engine asks for one), until the cover shows. */
async function p1Formations(page: Page): Promise<void> {
  for (let i = 0; i < 40; i++) {
    if (await page.locator('#handoff').count()) return;
    const form = page.locator('.uk-hud-prompt [data-uk-submit="assign"]');
    if (await form.count()) {
      const warlord = page.locator('.uk-hud-prompt select[data-uk-assign="warlord"]');
      const problem = (await page.locator('.uk-hud-prompt [data-uk-problem]').count()) ? String(await page.locator('.uk-hud-prompt [data-uk-problem]').textContent()) : '';
      if (/Warlord/.test(problem) && (await warlord.count())) {
        const named = problem.match(/^(?:[A-Z_]+: )?(.+?) has /)?.[1] ?? '';
        const opts = await warlord.locator('option').evaluateAll((os) => (os as HTMLOptionElement[]).map((o) => ({ v: o.value, t: o.textContent ?? '' })));
        const pick = opts.find((o) => o.v !== '' && named !== '' && o.t.includes(named)) ?? opts.find((o) => o.v !== '');
        if (pick) await warlord.selectOption(pick.v);
      }
      await form.click({ timeout: 5000 }).catch(() => undefined);
    }
    await page.waitForTimeout(250);
  }
}

/** Where taps land while the cover shows: the viewport's corners, centre and the board's centre. */
async function tapTargets(page: Page): Promise<Array<{ at: string; cover: boolean; board: boolean }>> {
  return page.evaluate(() => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const b = document.getElementById('board-host')!.getBoundingClientRect();
    const pts: Array<[string, number, number]> = [['top-left', 8, 8], ['top-right', w - 8, 8], ['bottom-left', 8, h - 8], ['bottom-right', w - 8, h - 8], ['centre', w / 2, h / 2], ['board', b.left + b.width / 2, b.top + b.height / 2], ['topbar', 40, 20]];
    return pts.map(([at, x, y]) => {
      const el = document.elementFromPoint(x, y);
      return { at, cover: el !== null && el.closest('#overlay') !== null, board: el !== null && (el.closest('#board-host') !== null || el.closest('#topbar') !== null) };
    });
  });
}

async function desktop(): Promise<void> {
  const { page, close } = await open('desktop', { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  // a first visit: the form opens on the default lists, each on its own disposition, and the other lists are there to pick
  await page.click('#btn-new');
  await page.waitForSelector('#btn-start', { timeout: 60000 });
  const first = { p1: await value(page, 'p1-army'), p2: await value(page, 'p2-army'), d1: await value(page, 'p1-disp'), d2: await value(page, 'p2-disp') };
  const lists = (await options(page, 'p1-army')).map((o) => o.value);
  check(first.p1 === 'custodes_moritoi' && first.p2 === 'multiple_orkasms' && first.d1 === 'take_and_hold' && first.d2 === 'purge_the_foe' && ['adeptus_custodes', 'orks', 'recon_stomps'].every((a) => lists.includes(a)),
    `desktop: a first visit opens on the default lists (${JSON.stringify(first)}), ${lists.length} lists to pick from`);
  await shot(page, 'new-game-desktop-defaults');
  await page.click('#btn-back');
  const p = await fillForm(page, 'desktop', 'vs_ai', 7, (n) => n - 1, true, true);
  await startAndCheck(page, 'desktop', p);
  await shot(page, 'new-game-desktop-started');
  await reopenShowsPicks(page, 'desktop', p);
  await close();
}

async function phone(): Promise<void> {
  const { page, close } = await open('phone', { ...devices['iPhone 13'] });
  const p = await fillForm(page, 'phone', 'hotseat', 11, () => 0, false, false);
  await startAndCheck(page, 'phone', p);
  await shot(page, 'new-game-phone-started');
  // the hot-seat hand-off cover on the phone's screen
  await p1Formations(page);
  const cover = page.locator('#handoff');
  check((await cover.count()) === 1 && /Pass the device/.test(String(await cover.textContent())) && /Player 2/.test(String(await cover.locator('button').textContent())),
    `phone: after P1's Battle Formations the hand-off cover asks for Player 2 ("${String(await cover.textContent().catch(() => '')).replace(/\s+/g, ' ').trim()}")`);
  const vp = page.viewportSize() ?? { width: 0, height: 0 };
  const box = await cover.boundingBox();
  const btn = await cover.locator('button').boundingBox();
  check(box !== null && btn !== null && box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.width && box.y + box.height <= vp.height && btn.height >= 30 && btn.y + btn.height <= vp.height,
    `phone: the cover's card and its button fit the ${vp.width}x${vp.height} screen (card ${box ? `${Math.round(box.width)}x${Math.round(box.height)}` : 'none'}, button ${btn ? `${Math.round(btn.width)}x${Math.round(btn.height)} at y ${Math.round(btn.y)}` : 'none'})`);
  const taps = await tapTargets(page);
  check(taps.every((t) => t.cover && !t.board), `phone: every tap lands on the cover, none on the board or top bar (${taps.map((t) => `${t.at} ${t.cover ? 'cover' : t.board ? 'BOARD' : 'other'}`).join(', ')})`);
  const shade = await page.evaluate(() => getComputedStyle(document.querySelector('#overlay .dialog.cover')!).boxShadow);
  check(/rgba\(10, 10, 12, 0\.97\)/.test(shade), `phone: the cover hides the board (opaque shade: ${shade})`);
  await shot(page, 'new-game-phone-handoff');
  const seatBefore = await page.locator('#net-strip').getAttribute('data-seat');
  await cover.locator('button').tap();
  await page.waitForTimeout(300);
  check((await page.locator('#handoff').count()) === 0 && seatBefore === '1' && (await page.locator('#net-strip').getAttribute('data-seat')) === '2' && /Player 2 — Declare Battle Formations/.test(String(await page.locator('.uk-hud-prompt').textContent().catch(() => ''))),
    `phone: tapping "I'm Player 2" hands the screen over (seat ${seatBefore} -> ${await page.locator('#net-strip').getAttribute('data-seat')}, P2's formations form shown)`);
  await shot(page, 'new-game-phone-p2');
  await reopenShowsPicks(page, 'phone', p);
  await close();
}

try {
  await desktop();
  await phone();
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length === 0 ? 0 : 1);
