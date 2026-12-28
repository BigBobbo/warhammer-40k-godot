// The Game Log shows Godot's combat lines (Z1, 2026-12-23): after an Ork shooting attack and an Ork fight the
// board's #game-log lists the hit / wound / save lines and the "Result:" tally (GameEventLog.add_combat_detail /
// add_combat_result, ShootingPhase._emit_verbose_combat_log), the AI's / opponent's results included. Real clicks,
// desktop and iPhone 13, on the production build (VITE_W40K_TEST_HOOK=1) served by game-test's app server:
//   1 Ork shooting: fixture ork11e_ab_shoot (Orks P1 vs Custodes P2) entered at SHOOTING as a hot-seat game; an Ork
//     unit is tapped, Select Shooter, its target tapped on the board, Confirm Targets, then whatever the shot asks
//     (the defender's saves after the handoff cover, Complete) until the unit has shot
//   2 Ork fight: fixture ork11e_ab_fight entered at FIGHT; the fight is clicked through (pile in, fighter, attacks,
//     saves, consolidate) until an attack has resolved
// The scenario JSON naming the fixture is served by the test (page.route), the fixture by game-test's /fixtures.
//   node apps/game/e2e/game-log.ts   (screenshots: web/test-results/game/game-log-*.png)
import { pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';

type Dict = { [k: string]: unknown };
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

const hostServer = new URL('../../../packages/game-test/scripts/host-server.ts', import.meta.url).href;
const { startAppServer } = (await import(hostServer)) as { startAppServer(): Promise<{ url: string; close(): Promise<void> }> };
const srv = await startAppServer();
const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

const roomLog = (page: Page) => page.evaluate(() => ((window as unknown as Win).__game?.play?.local?.room?.log ?? []).map((e) => `P${e.by} ${String(e.action.type)}`));
const offered = (page: Page) => page.evaluate(() => (window as unknown as Win).__game!.availableActions().map((a) => ({ type: String(a.type), unit: String(a.actor_unit_id ?? a.unit_id ?? ''), target: String(a.target_unit_id ?? a.target_id ?? '') })));
const gameLog = async (page: Page): Promise<string[]> => page.locator('#game-log .log-line').allTextContents();

/** A real click (a tap on touch devices) on the unit's first alive model. */
async function tapUnit(page: Page, unitId: string): Promise<void> {
  const p = await page.evaluate((u: string) => {
    const st = (window as unknown as { __game: { getState(): { units: { [id: string]: { models: Array<{ alive?: boolean; position?: { x: number; y: number } }> } } } } }).__game.getState();
    const m = (st.units[u]?.models ?? []).find((q) => q.alive !== false && q.position);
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

async function boot(page: Page, fixture: string, phase: number): Promise<void> {
  const id = `z1_game_log_${fixture}`;
  await page.route(`**/scenarios/${id}.json`, (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ id, fixture, rng_seed: 42, edition: 11, transition_to_phase: phase, disable_ai: true, steps: [] }) }));
  await page.goto(`${srv.url}?scenario=${id}`);
  await page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
}

const visibleButtons = (page: Page) => page.evaluate(() => [...document.querySelectorAll('button')].filter((b) => (b as HTMLElement).offsetParent !== null).map((b) => `${(b as HTMLElement).dataset.actionType ?? (b as HTMLElement).id ?? ''}|${(b.textContent ?? '').trim().slice(0, 30)}`));

/**
 * Click through whatever the game asks next, as a player would, until `done()`: the handoff cover, a stratagem window's
 * "No stratagem", the HUD prompt's first option (Roll saves, Resolve weapon by weapon, …), else the first of `types`
 * shown as a button. Returns the clicks made.
 */
async function drive(page: Page, name: string, types: string[], done: () => Promise<boolean>, max = 120, typesFirst = false, tap = '', preferText: RegExp | null = null, selectors: string[] = []): Promise<string[]> {
  let tapped = 0;
  const usedOnce = new Set<string>();
  const clicks: string[] = [];
  for (let i = 0; i < max && !(await done()); i++) {
    let did = '';
    if (await page.locator('#handoff button:visible').count()) {
      await page.locator('#handoff button:visible').first().click();
      did = 'handoff';
    } else if (preferText !== null && (await page.locator('.uk-hud-prompt button:visible').filter({ hasText: preferText }).count())) {
      const b = page.locator('.uk-hud-prompt button:visible').filter({ hasText: preferText }).first();
      did = `prompt: ${(await b.textContent())?.trim()}`;
      await b.click();
    } else if (await page.getByRole('button', { name: 'No stratagem' }).count()) {
      await page.getByRole('button', { name: 'No stratagem' }).first().click();
      did = 'No stratagem';
    } else {
      const byType = async (): Promise<string> => {
        for (const t of types) {
          // the tapped unit's own button when the panel lists one per unit (SELECT_FIGHTER after both pile-ins: the
          // tap made before them no longer holds a selection, and the first row is another fighter)
          const mine = tap !== '' ? page.locator(`button[data-action-type="${t}"][data-unit="${tap}"]:visible`).first() : null;
          const b = mine !== null && (await mine.count()) ? mine : page.locator(`button[data-action-type="${t}"]:visible`).first();
          if (await b.count()) {
            await b.scrollIntoViewIfNeeded().catch(() => undefined);
            const ok = await b.click({ timeout: 5000 }).then(() => true, async (e: unknown) => {
              say(`${name}: ${t} not clickable: ${String(e).split('\n').slice(0, 6).join(' / ')}`);
              await page.screenshot({ path: join(out, `game-log-${name}-unclickable.png`) });
              return false;
            });
            if (ok) return t;
          }
        }
        // a selector ending in " (once)" is clicked at most once per drive (Best Weapons, before Fight!)
        for (const entry of selectors) {
          const once = entry.endsWith(' (once)');
          const sel = once ? entry.slice(0, -7) : entry;
          if (once && usedOnce.has(sel)) continue;
          const b = page.locator(`${sel}:visible`).first();
          if (await b.count()) {
            await b.click({ timeout: 5000 });
            if (once) usedOnce.add(sel);
            return sel;
          }
        }
        return '';
      };
      const byPrompt = async (): Promise<string> => {
        const pb = page.locator('.uk-hud-prompt button.uk-primary:visible:not([disabled])').first();
        if (!(await pb.count())) return '';
        const label = `prompt: ${(await pb.textContent())?.trim()}`;
        await pb.click();
        return label;
      };
      did = typesFirst ? (await byType()) || (await byPrompt()) : (await byPrompt()) || (await byType());
    }
    if (!did && tap !== '' && tapped < 3) {
      // the board asks for a unit ("Click a unit (marked units can act now)"): tap it
      await tapUnit(page, tap);
      tapped++;
      did = `tap ${tap}`;
    }
    if (!did) {
      say(`${name}: nothing to click; buttons: ${(await visibleButtons(page)).join(' ; ')}`);
      say(`${name}: offered ${JSON.stringify((await offered(page)).slice(0, 8))}`);
      await page.screenshot({ path: join(out, `game-log-${name}-stuck.png`) });
      break;
    }
    clicks.push(did);
    // the next seat's panel renders after the cover lifts (slower on the phone layout)
    await page.waitForTimeout(did === 'handoff' ? 700 : 250);
  }
  return clicks;
}

const lineIndex = (lines: string[], re: RegExp): number => lines.findIndex((l) => re.test(l));
/** Brings the Game Log panel (the board panel's #game-log) into view for the screenshot. */
async function showLog(page: Page): Promise<void> {
  // a hot-seat handoff cover over the board: the next seat takes the device (its log is the same room's)
  if (await page.locator('#handoff button:visible').count()) await page.locator('#handoff button:visible').first().click();
  await page.waitForTimeout(500);
  await page.locator('#game-log').scrollIntoViewIfNeeded().catch(() => undefined);
}

async function shoot(name: string, page: Page, errors: string[]): Promise<void> {
  await boot(page, 'ork11e_ab_shoot', 8);
  const shooter = 'U_BOYZ_C';
  check((await offered(page)).some((a) => a.type === 'SELECT_SHOOTER' && a.unit === shooter), `${name}: shooting — the Orks' Boyz may shoot`);
  // the shooter tapped on the board, its Select Shooter, no stratagem, the target picked in the panel
  await tapUnit(page, shooter);
  await page.getByRole('button', { name: 'No stratagem' }).first().click({ timeout: 5000 }).catch(() => undefined);
  // (the click on the unit may have made it the shooter already: then no button asks for it again)
  if (!(await page.locator('#weapon-tree').isVisible())) await page.locator('button[data-action-type="SELECT_SHOOTER"]:visible').first().click({ timeout: 5000 });
  await page.getByRole('button', { name: 'No stratagem' }).first().click({ timeout: 5000 }).catch(() => undefined);
  // the targeting panel's quick-assign row (ShootingController _refresh_quick_assign_buttons, Z2 parity: "All → <name>  [range T Sv (models)]  ~dmg", "→ <name> ..." once a weapon is picked)
  await page.locator('#shoot-targets button[data-ui="shoot-target"]', { hasText: /^(All )?→ Custodian Guard Sodality\b/ }).first().click({ timeout: 5000 });
  // the unit is done shooting: in the phase's units_that_shot (ShootingPhase: the sequence's last weapon resolved)
  const hasShot = () => page.evaluate((u: string) => {
    const st = (window as unknown as Win).__game!.getState() as { phase_state?: { shooting?: { units_that_shot?: string[] } } };
    return (st.phase_state?.shooting?.units_that_shot ?? []).includes(u);
  }, shooter);
  const clicks = await drive(page, `${name}-shoot`, ['CONFIRM_TARGETS', 'ALLOCATE_SAVES', 'APPLY_SAVES', 'CONTINUE_TO_SAVES', 'CONTINUE_SEQUENCE', 'COMPLETE_SHOOTING_FOR_UNIT'], hasShot, 160, false, shooter);
  const log = await roomLog(page);
  check(await hasShot(), `${name}: shooting — the Boyz' attack resolved to the end through real clicks (${clicks.length} clicks)`);
  check(log.some((l) => /^P2 (USE|DECLINE)_REACTIVE_STRATAGEM$/.test(l)), `${name}: shooting — the defender's reactive stratagem prompt was shown on P2's seat and answered there (hot-seat; it never showed before)`);
  check(log.includes('P2 ALLOCATE_SAVES'), `${name}: shooting — the defender rolled its saves on its own seat`);
  const lines = await gameLog(page);
  const hit = lineIndex(lines, /^ {2}To Hit: needed \d\+ — rolled \[[\d, ]+\] — \d+\/\d+ hit$/);
  const save = lineIndex(lines, /^ {2}Custodian Guard Sodality Saves vs .+: (Armour Save \d\+ \(AP (0|-\d)\)|Invulnerable Save \d\+) — rolled \[[\d, ]*\] — \d+ passed, \d+ failed$/);
  const result = lineIndex(lines, /^ {2}Result: (No models destroyed|\d+ models? destroyed) \(\d+\/\d+ saves passed\)$/);
  check(hit >= 0 && save >= 0 && result >= 0, `${name}: shooting — the Game Log shows the hit, save and "Result:" lines (${JSON.stringify(lines.slice(0, 6))})`);
  // newest first: the last weapon's Result above its saves, its saves above its hits
  check(result < save && save < hit, `${name}: shooting — in Godot's order (hits, then saves, then the Result; the log lists the newest first)`);
  const first = (await page.locator('#game-log .log-line[data-entry]').first().textContent()) ?? '';
  check(first !== '' && !/^P\d:/.test(first), `${name}: shooting — combat lines carry no "P<n>:" prefix ("${first.slice(0, 60)}")`);
  await showLog(page);
  await page.screenshot({ path: join(out, `game-log-${name}-1-shooting.png`) });
  check(errors.length === 0, `${name}: shooting — no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
}

async function fight(name: string, page: Page, errors: string[]): Promise<void> {
  await boot(page, 'ork11e_ab_fight', 10);
  const fought = () => page.evaluate(() => ((window as unknown as Win).__game?.play?.local?.room?.log ?? []).some((e) => /^(BATCH_FIGHT_ACTIONS|CONFIRM_AND_RESOLVE_ATTACKS|ROLL_DICE)$/.test(String(e.action.type))));
  // the Stormboyz (engaged with the Custodian Guard), tapped on the board. Not the Kill Rig: its melee weapons are all
  // [EXTRA ATTACKS], and AttackAssignmentDialog refuses an activation with no regular weapon (AttackAssignmentDialog.gd:2782).
  const fighter = 'U_STORMBOYZ_A';
  const offeredFighters = await page.evaluate(() => (window as unknown as Win).__game!.availableActions().filter((a) => a.type === 'SELECT_FIGHTER').map((a) => String(a.unit_id ?? '')));
  check(offeredFighters.includes(fighter), `${name}: fight — the Orks' Stormboyz are offered to fight (${offeredFighters.join(', ')})`);
  const fname = await page.evaluate((u: string) => String(((((window as unknown as Win).__game!.getState() as Dict).units as Dict)[u] as { meta: { name: string } }).meta.name), fighter);
  await tapUnit(page, fighter);
  await page.waitForTimeout(300);
  const clicks = await drive(page, `${name}-fight`, ['END_PILE_IN', 'SELECT_FIGHTER', 'CONFIRM_AND_RESOLVE_ATTACKS', 'ROLL_DICE', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'ALLOCATE_SAVES', 'APPLY_SAVES', 'CONTINUE_SEQUENCE'], async () => (await fought()) && (await gameLog(page)).some((l) => /^ {2}Result:/.test(l)), 60, true, fighter, /^End Player \d's pile-in$/, ['button#BestKrumpButton (once)', 'button#ConfirmButton']);
  const log = await roomLog(page);
  check(await fought(), `${name}: fight — the ${fname}' attacks were rolled through real clicks (${clicks.length} clicks)`);
  check(log.includes('P1 BATCH_FIGHT_ACTIONS'), `${name}: fight — the attack form's Confirm sent FightController's batch (assign, confirm, roll), so the roll follows the defender's window`);
  check(log.includes('P2 ALLOCATE_SAVES'), `${name}: fight — the defender's melee saves prompt was shown on P2's seat and answered there (hot-seat; it never showed before)`);
  const lines = await gameLog(page);
  const fights = lines.filter((l) => l.startsWith(`P1: ${fname} fights `));
  const header = lines.findIndex((l) => l.startsWith(`P1: ${fname} fights `));
  const weapon = lines.findLastIndex((l) => l.startsWith(`P1: ${fname} → `) && / \(weapon 1\/\d+\)$/.test(l));
  const hit = lines.findLastIndex((l) => /^ {2}To Hit: needed \d\+ — rolled \[[\d, ]+\] — \d+\/\d+ hit$/.test(l));
  const wound = lineIndex(lines, /^ {2}To Wound: needed \d\+ — rolled \[[\d, ]+\] — \d+\/\d+ wounded$/);
  const save = lineIndex(lines, /^ {2}.+ Saves vs .+: (Armour Save \d\+ \(AP (0|-\d)\)|Invulnerable Save \d\+) — rolled \[[\d, ]*\] — \d+ passed, \d+ failed$/);
  const result = lineIndex(lines, /^ {2}Result: (No models destroyed|\d+ models? destroyed)$/);
  check(fights.length === 1, `${name}: fight — one "fights" header for the activation (${fights.length})`);
  check(weapon >= 0 && hit >= 0 && wound >= 0 && save >= 0 && result >= 0, `${name}: fight — the Game Log shows the weapon, hit, wound, save and "Result:" lines (${JSON.stringify(lines.slice(0, 9))})`);
  check(result < save && save < wound && wound < hit && hit < weapon && weapon < header, `${name}: fight — in Godot's order (header, weapon, hits, wounds, saves, Result; newest first)`);
  await showLog(page);
  await page.screenshot({ path: join(out, `game-log-${name}-2-fight.png`) });
  check(errors.length === 0, `${name}: fight — no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
}

async function run(name: string, ctxOpts: Dict): Promise<void> {
  // service workers blocked: page.route must serve the scenario JSON (a worker's fetch bypasses it)
  const ctx = await pinned(browser.newContext({ ...ctxOpts, serviceWorkers: 'block' }));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => {
    // with service workers blocked, main.ts's register() resolves to undefined and its `r.scope` throws: the test's doing
    if (/reading 'scope'/.test(String(e))) return;
    errors.push(String(e));
  });
  page.on('console', (m) => {
    if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  await shoot(name, page, errors);
  await fight(name, page, errors);
  await ctx.close();
}

try {
  await run('desktop', { viewport: { width: 1280, height: 800 } });
  await run('phone', { ...devices['iPhone 13'] });
} catch (e) {
  check(false, `e2e threw: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed; screenshots in ${out}`);
process.exit(failed.length ? 1 : 0);
