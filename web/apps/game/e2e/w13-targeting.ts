// Wave 13 (C1), GODOT DEFECT D-TGT-3 in the game app: the 10e "a non-MONSTER/VEHICLE target engaged with a friendly
// unit cannot be shot" gate, applied even to the enemy the shooter is itself engaged with. Godot-faithful, the engaged
// Deff Dread's click on the Custodian Guard it fights (also engaged with the Tankbustas) is refused ("… is in
// engagement range with a friendly unit"); with D-TGT-3 fixed (10.06: an engaged unit can target the enemy units it is
// engaged with) the same click assigns the Dread's guns to it. Real clicks / taps, hot seat, desktop + iPhone 13.
// (A VEHICLE: the engaged Boyz' Sluggas are [CLOSE-QUARTERS], not [PISTOL], at 11e, and the Godot shooter gate only
// lets an engaged non-VEHICLE unit with a PISTOL shoot: plan item D-VS-1, not this wave's.)
// TEST SETUP (labelled; not rules): ork11e_orks_active with the terrain cleared and every unit parked at the board
// edges, then the Custodian Guard Gamma base to base with the Deff Dread (above) and the Tankbustas (below) (scenario
// test_setup writes, the layout of packages/engine/test/targeting-fixed-w13.test.ts dreadTarget).
//   node apps/game/e2e/w13-targeting.ts [--device desktop|phone|both]   (from web/; SKIP_BUILD=1 reuses the build)
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { PH, SCENARIOS, arg, check, info, launchBrowser, outDirFor, results, runStep, say, settle, startApp, web } from './z3-cmc-lib.ts';
import type { Dict, Page, Sc, Step } from './z3-cmc-lib.ts';

const IN = 40;
const SHOOTER = 'U_DEFF_DREAD_A';
const TARGET = 'U_CUSTODIAN_GUARD_C';
const FRIEND = 'U_TANKBUSTAS_A';

/** The fixture's units, read from the save (the parking writes need every model). */
function fixtureState(): Dict {
  const f = [join(web, '..', '40k', 'tests', 'saves', 'ork11e_orks_active.w40ksave')].map((p) => resolve(p)).find((p) => existsSync(p));
  if (!f) throw new Error('ork11e_orks_active.w40ksave not found');
  return JSON.parse(gunzipSync(Buffer.from(readFileSync(f, 'utf8'), 'base64')).toString('utf8'));
}

/** TEST SETUP writes: no terrain, every unit parked on its own edge strip, then the three units of the case placed. */
function layoutWrites(): Array<{ path: string; value: unknown }> {
  const s = fixtureState();
  const w: Array<{ path: string; value: unknown }> = [
    { path: 'board.terrain', value: [] },
    { path: 'board.terrain_features', value: [] },
  ];
  let n = 0;
  const row = (uid: string, x0: number, y: number, gap: number): void => {
    let i = 0;
    (s.units[uid].models as Dict[]).forEach((m, k) => {
      if (m.alive !== false && m.position) w.push({ path: `units.${uid}.models.${k}.position`, value: { x: (x0 + gap * i++) * IN, y: y * IN } });
    });
  };
  for (const [uid, u] of Object.entries<Dict>(s.units)) {
    if ([SHOOTER, TARGET, FRIEND].includes(uid)) continue;
    const x0 = Number(u.owner) === 1 ? 1 : 43;
    (u.models as Dict[]).forEach((m, k) => {
      if (m.position) w.push({ path: `units.${uid}.models.${k}.position`, value: { x: x0 * IN, y: (2 + (n++ % 50)) * IN + 0.5 * IN } });
    });
    if (u.flags && typeof u.flags === 'object' && !Array.isArray(u.flags)) w.push({ path: `units.${uid}.flags.in_engagement`, value: false });
  }
  row(TARGET, 18, 20, 2);
  row(FRIEND, 18, 21.6, 1.5);
  row(SHOOTER, 20, 17.9, 0);
  for (const uid of [SHOOTER, TARGET, FRIEND]) w.push({ path: `units.${uid}.flags.in_engagement`, value: true });
  return w;
}

interface Case { id: string; sc: Sc; fixed: boolean }
const CASES: Case[] = [];
const WRITES = layoutWrites();
for (const fixed of [false, true]) {
  const id = `w13tgt_cq_friendly_engaged_${fixed ? 'fixed' : 'faithful'}`;
  const sc: Sc = { id, fixture: 'ork11e_orks_active', transition_to_phase: PH.SHOOTING, rng_seed: 42, ...({ test_setup: { writes: WRITES }, test_setup_after_transition: true, ...(fixed ? { rules_profile: { fixed: ['D-TGT-3'] } } : {}) } as object) };
  SCENARIOS[id] = sc;
  CASES.push({ id, sc, fixed });
}

const out = outDirFor('game-w13-targeting');
const srv = await startApp();
const { browser, devices } = await launchBrowser();
const table: Array<{ dev: string; kase: string; step: string; ok: boolean; shot: string }> = [];

const state = (page: Page): Promise<Dict> => page.evaluate(() => (window as any).__game.play.local.room.state);
const pendingTo = async (page: Page, t: string): Promise<number> => ((await state(page)).phase_state?.shooting?.pending_assignments ?? []).filter((p: Dict) => p.target_unit_id === t).length;
const warning = (page: Page): Promise<string> => page.evaluate(() => String((window as any).__game.play.mounted?.ui?.clickWarning ?? ''));

async function runCase(ctx: any, dev: string, c: Case): Promise<void> {
  const page = await ctx.newPage();
  page.on('pageerror', (e: unknown) => say(`pageerror: ${String(e)}`));
  await page.goto(`${srv.base}/?scenario=${c.id}`);
  await page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  if (await page.locator('#handoff button').count()) await page.click('#handoff button');
  await page.waitForTimeout(500);
  let n = 0;
  const snap = async (label: string, ok: boolean): Promise<void> => {
    const name = `${dev}-${c.id}-${String(n++).padStart(2, '0')}-${label.replace(/[^\w]+/g, '_').slice(0, 40)}`;
    await page.screenshot({ path: join(out, `${name}.png`) });
    table.push({ dev, kase: c.id, step: label, ok, shot: `${name}.png` });
  };
  const tag = `[${dev}] ${c.id}`;
  try {
    const st0 = await state(page);
    check(Number(st0.meta?.phase) === PH.SHOOTING && Number(st0.meta?.active_player) === 1, `${tag}: Orks (P1) in the Shooting phase (phase ${st0.meta?.phase}, P${st0.meta?.active_player})`);
    const fixedIds: string[] = st0.meta?.rules_profile?.fixed ?? [];
    check(fixedIds.includes('D-TGT-3') === c.fixed, `${tag}: the game plays D-TGT-3 ${c.fixed ? 'fixed' : 'Godot-faithful'} (rules_profile ${JSON.stringify(st0.meta?.rules_profile ?? null)})`);
    check((st0.board?.terrain_features ?? []).length === 0, `${tag}: TEST SETUP: no terrain`);
    await snap('entry', true);
    const steps: Step[] = [
      { click: 'Continue', in: 'prompt', optional: true, label: 'a start-of-phase card: Continue' },
      { tap: SHOOTER, label: 'tap the Deff Dread (select the shooter)' },
      { action: 'SELECT_SHOOTER', optional: true, label: 'Select (shooter)' },
      { click: 'No stratagem', in: 'prompt', optional: true, label: 'Unit Selected To Shoot window: No stratagem (not under test)' },
    ];
    for (const s of steps) {
      await runStep(page, s);
      await settle(page);
    }
    const sel = await page.evaluate(() => String((window as any).__game.play.local.room.state.phase_state?.shooting?.active_shooter_id ?? (window as any).__game.play.mounted?.ui?.selected ?? ''));
    check(sel === SHOOTER, `${tag}: the Deff Dread is the shooter (${sel})`);
    await snap('shooter selected', sel === SHOOTER);
    await runStep(page, { tap: TARGET, label: 'tap the Custodian Guard (engaged with the Tankbustas)' });
    await settle(page);
    const assigned = await pendingTo(page, TARGET);
    const warn = await warning(page);
    if (c.fixed) {
      check(assigned > 0, `${tag}: the click assigns the Deff Dread's guns to the Custodian Guard (${assigned} staged assignment(s))`);
      check(!/engagement range with a friendly unit/.test(warn), `${tag}: no friendly-engagement refusal (${JSON.stringify(warn)})`);
      await snap('target assigned (fixed D-TGT-3)', assigned > 0);
    } else {
      check(assigned === 0, `${tag}: nothing assigned to the Custodian Guard (${assigned})`);
      check(/is in engagement range with a friendly unit/.test(warn), `${tag}: the click is refused with Godot's reason (${JSON.stringify(warn)})`);
      await snap('target refused (Godot-faithful)', assigned === 0);
    }
  } catch (e) {
    check(false, `${tag}: ${String(e).split('\n')[0]}`);
    say(`     info: ${JSON.stringify(await info(page).catch(() => null))}`);
    await snap('FAILED', false);
  }
  const errs = await page.evaluate(() => (window as any).__game?.errors?.() ?? []).catch(() => []);
  check(errs.length === 0, `${tag}: no app errors${errs.length ? ` (${JSON.stringify(errs).slice(0, 300)})` : ''}`);
  await page.close();
}

try {
  const dev = arg('device', 'both');
  const runs: Array<[string, Dict]> = [];
  if (dev === 'desktop' || dev === 'both') runs.push(['desktop', { viewport: { width: 1280, height: 800 } }]);
  if (dev === 'phone' || dev === 'both') runs.push(['phone', { ...devices['iPhone 13'] }]);
  for (const [d, opts] of runs) {
    for (const c of CASES) {
      say(`--- [${d}] ${c.id}`);
      const ctx = await browser.newContext(opts);
      try {
        await runCase(ctx, d, c);
      } finally {
        await ctx.close();
      }
    }
  }
} finally {
  await browser.close();
  await srv.close();
}
const md = ['| device | case | step | ok | screenshot |', '|---|---|---|---|---|', ...table.map((r) => `| ${r.dev} | ${r.kase} | ${r.step.replace(/\|/g, '/')} | ${r.ok ? 'ok' : 'FAIL'} | ${r.shot} |`)];
writeFileSync(join(out, 'steps.md'), md.join('\n') + '\n');
const fails = results.filter((r) => !r.ok).length;
say(`${results.length - fails}/${results.length} passed; screenshots + steps.md in ${out}`);
process.exit(fails ? 1 : 0);
