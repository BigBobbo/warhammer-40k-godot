// Wave 13 (C1) in the game app, Godot-faithful vs fixed, real clicks / taps, hot seat, desktop + iPhone 13:
//   * GODOT DEFECT D-TGT-3: the 10e "a non-MONSTER/VEHICLE target engaged with a friendly unit cannot be shot" gate,
//     applied even to the enemy the shooter is itself engaged with. The engaged Deff Dread clicks the Custodian Guard
//     Gamma it fights, which the Tankbustas also fight: faithful, refused ("… is in engagement range with a friendly
//     unit"); fixed (10.06: an engaged unit can target the enemy units it is engaged with), its guns are assigned and
//     shot (Confirm, the dice, the defender's saves, Complete shooting).
//   * GODOT DEFECT D-VS-1 at the shooter gate (ShootingPhase._can_unit_shoot): an engaged non-VEHICLE unit may shoot
//     only with a [PISTOL]; the 11e Slugga is [CLOSE-QUARTERS] (24.27). Faithful, the engaged Boyz are not offered in
//     SELECT SHOOTER; fixed (10.06), they are selected and shoot their Sluggas at the Custodian Guard Gamma they fight.
// TEST SETUP (labelled; not rules): ork11e_orks_active with the terrain cleared and every unit parked at the board
// edges, then the case's units placed base to base (scenario test_setup writes, the layouts of
// packages/engine/test/targeting-fixed-w13.test.ts dreadTarget and shooting-fixed-w13-dvs1.test.ts).
//   node apps/game/e2e/w13-targeting.ts [--device desktop|phone|both]   (from web/; SKIP_BUILD=1 reuses the build)
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { PH, SCENARIOS, arg, check, info, launchBrowser, outDirFor, results, runStep, say, settle, startApp, web } from './z3-cmc-lib.ts';
import type { Dict, Page, Sc, Step } from './z3-cmc-lib.ts';

const IN = 40;
const DREAD = 'U_DEFF_DREAD_A';
const BOYZ = 'U_BOYZ_B';
const TARGET = 'U_CUSTODIAN_GUARD_C';
const FRIEND = 'U_TANKBUSTAS_A';

/** The fixture's units, read from the save (the parking writes need every model). */
function fixtureState(): Dict {
  const f = [join(web, '..', '40k', 'tests', 'saves', 'ork11e_orks_active.w40ksave')].map((p) => resolve(p)).find((p) => existsSync(p));
  if (!f) throw new Error('ork11e_orks_active.w40ksave not found');
  return JSON.parse(gunzipSync(Buffer.from(readFileSync(f, 'utf8'), 'base64')).toString('utf8'));
}

type Row = [uid: string, x0: number, y: number, gap: number];
/** TEST SETUP writes: no terrain, every unit parked on its own edge strip, then the case's units placed (engaged). */
function layoutWrites(rows: Row[]): Array<{ path: string; value: unknown }> {
  const s = fixtureState();
  const placed = rows.map((r) => r[0]);
  const w: Array<{ path: string; value: unknown }> = [
    { path: 'board.terrain', value: [] },
    { path: 'board.terrain_features', value: [] },
  ];
  let n = 0;
  for (const [uid, u] of Object.entries<Dict>(s.units)) {
    if (placed.includes(uid)) continue;
    const x0 = Number(u.owner) === 1 ? 1 : 43;
    (u.models as Dict[]).forEach((m, k) => {
      if (m.position) w.push({ path: `units.${uid}.models.${k}.position`, value: { x: x0 * IN, y: (2 + (n++ % 50)) * IN + 0.5 * IN } });
    });
    if (u.flags && typeof u.flags === 'object' && !Array.isArray(u.flags)) w.push({ path: `units.${uid}.flags.in_engagement`, value: false });
  }
  for (const [uid, x0, y, gap] of rows) {
    let i = 0;
    (s.units[uid].models as Dict[]).forEach((m, k) => {
      if (m.alive !== false && m.position) w.push({ path: `units.${uid}.models.${k}.position`, value: { x: (x0 + gap * i++) * IN, y: y * IN } });
    });
    w.push({ path: `units.${uid}.flags.in_engagement`, value: true });
  }
  return w;
}

/**
 * tgt3 (GODOT DEFECT D-TGT-3): the engaged Deff Dread's own target, which the Tankbustas also fight.
 * vs1 (GODOT DEFECT D-VS-1): the Boyz engaged with the Custodian Guard Gamma, armed with [CLOSE-QUARTERS] Sluggas
 * (no [PISTOL]): Godot does not offer them as a shooter; fixed (10.06) they are selected and shoot the Sluggas.
 */
interface Case { id: string; sc: Sc; kind: 'tgt3' | 'vs1'; defect: string; fixed: boolean; shooter: string }
const CASES: Case[] = [];
const KINDS = [
  { kind: 'tgt3', defect: 'D-TGT-3', shooter: DREAD, rows: [[TARGET, 18, 20, 2], [FRIEND, 18, 21.6, 1.5], [DREAD, 20, 17.9, 0]] as Row[] },
  { kind: 'vs1', defect: 'D-VS-1', shooter: BOYZ, rows: [[TARGET, 18, 20, 2], [BOYZ, 17, 18.4, 1.5]] as Row[] },
] as const;
for (const k of KINDS) {
  const writes = layoutWrites([...k.rows]);
  for (const fixed of [false, true]) {
    const id = `w13_${k.kind}_${fixed ? 'fixed' : 'faithful'}`;
    const sc: Sc = { id, fixture: 'ork11e_orks_active', transition_to_phase: PH.SHOOTING, rng_seed: 42, ...({ test_setup: { writes }, test_setup_after_transition: true, ...(fixed ? { rules_profile: { fixed: [k.defect] } } : {}) } as object) };
    SCENARIOS[id] = sc;
    CASES.push({ id, sc, kind: k.kind, defect: k.defect, fixed, shooter: k.shooter });
  }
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
    check(fixedIds.includes(c.defect) === c.fixed, `${tag}: the game plays ${c.defect} ${c.fixed ? 'fixed' : 'Godot-faithful'} (rules_profile ${JSON.stringify(st0.meta?.rules_profile ?? null)})`);
    check((st0.board?.terrain_features ?? []).length === 0, `${tag}: TEST SETUP: no terrain`);
    check(st0.units[c.shooter]?.flags?.in_engagement === true, `${tag}: TEST SETUP: the shooter is engaged`);
    await snap('entry', true);
    const name = c.shooter === DREAD ? 'the Deff Dread' : 'the Boyz';
    const steps: Step[] = [
      { click: 'Continue', in: 'prompt', optional: true, label: 'a start-of-phase card: Continue' },
      { tap: c.shooter, label: `tap ${name} (select the shooter)` },
      { action: 'SELECT_SHOOTER', optional: true, label: 'Select (shooter)' },
      { click: 'No stratagem', in: 'prompt', optional: true, label: 'Unit Selected To Shoot window: No stratagem (not under test)' },
    ];
    for (const s of steps) {
      await runStep(page, s);
      await settle(page);
    }
    const sel = await page.evaluate(() => String((window as any).__game.play.local.room.state.phase_state?.shooting?.active_shooter_id ?? ''));
    const offered = await page.evaluate(() => [...document.querySelectorAll('#board-host button')].some((b) => /^Boyz \(\d+\)/.test((b.textContent ?? '').trim())));
    if (c.kind === 'vs1' && !c.fixed) {
      check(sel !== BOYZ, `${tag}: the engaged Boyz are not selected as the shooter (active shooter ${JSON.stringify(sel)})`);
      check(!offered, `${tag}: no "Boyz" button in SELECT SHOOTER`);
      const can = await page.evaluate(() => ((window as any).__game.play.mounted?.ui?.available?.().actions ?? []).some((a: any) => a.type === 'SELECT_SHOOTER' && a.actor_unit_id === 'U_BOYZ_B'));
      check(!can, `${tag}: the engine offers no SELECT_SHOOTER for the Boyz (Godot: an engaged unit needs a [PISTOL])`);
      await snap('Boyz not offered (Godot-faithful D-VS-1)', sel !== BOYZ && !can);
      return void (await finish(page, tag));
    }
    check(sel === c.shooter, `${tag}: ${name} ${c.shooter === BOYZ ? 'are' : 'is'} the shooter (${sel})`);
    await snap('shooter selected', sel === c.shooter);
    await runStep(page, { tap: TARGET, label: 'tap the Custodian Guard Gamma' });
    await settle(page);
    const assigned = await pendingTo(page, TARGET);
    const warn = await warning(page);
    if (c.kind === 'tgt3' && !c.fixed) {
      check(assigned === 0, `${tag}: nothing assigned to the Custodian Guard (${assigned})`);
      check(/is in engagement range with a friendly unit/.test(warn), `${tag}: the click is refused with Godot's reason (${JSON.stringify(warn)})`);
      await snap('target refused (Godot-faithful)', assigned === 0);
      return void (await finish(page, tag));
    }
    check(assigned > 0, `${tag}: the click assigns ${name}' weapons to the Custodian Guard (${assigned} staged assignment(s))`);
    check(!/engagement range with a friendly unit/.test(warn), `${tag}: no friendly-engagement refusal (${JSON.stringify(warn)})`);
    if (c.kind === 'vs1') {
      const pend: Dict[] = (await state(page)).phase_state?.shooting?.pending_assignments ?? [];
      check(pend.every((p) => /slugga/.test(String(p.weapon_id))) && pend.length > 0, `${tag}: only the [CLOSE-QUARTERS] Sluggas are assigned (${pend.map((p) => p.weapon_id).join(', ')})`);
    }
    await snap(`target assigned (fixed ${c.defect})`, assigned > 0);
    {
      // shoot: Confirm, then whatever the resolution asks (dice, saves for the hot-seat defender) until the shooter has shot
      const wounds0 = await page.evaluate(() => ((window as any).__game.play.local.room.state.units.U_CUSTODIAN_GUARD_C.models as any[]).reduce((t, m) => t + Number(m.alive === false ? 0 : m.current_wounds ?? 0), 0));
      const RESOLVE = /^(Confirm|Roll|Resolve|Continue|Apply|Allocate|Auto|Fast|Done|Next|OK|Make Saves|No stratagem|Complete shooting)/;
      let shot = false as boolean;
      let done: Dict[] = [];
      for (let k = 0; k < 25 && !shot; k++) {
        shot = await page.evaluate((u: string) => {
          const st = (window as any).__game.play.local.room.state;
          return (st.phase_state?.shooting?.units_that_shot ?? []).includes(u) || st.units[u].flags?.has_shot === true;
        }, c.shooter);
        if (shot) break;
        // the weapons resolved so far (Complete clears the resolution state)
        const cw: Dict[] = await page.evaluate(() => (window as any).__game.play.local.room.state.phase_state?.shooting?.resolution_state?.completed_weapons ?? []);
        if (cw.length >= done.length) done = cw;
        if (await page.locator('#handoff button').count()) {
          await page.click('#handoff button');
          await settle(page);
          continue;
        }
        const btns = page.locator('button:visible').filter({ hasText: RESOLVE });
        const labels = (await btns.allTextContents()).map((t: string) => t.trim()).filter((t: string) => RESOLVE.test(t));
        say(`     resolve ${k}: ${JSON.stringify(labels.slice(0, 6))}`);
        if (labels.length === 0) break;
        // the player's own step buttons before the engine-allocation fallback (APPLY_SAVES offered as ALLOCATE_SAVES)
        const pick = labels.find((t: string) => !/engine allocation/.test(t)) ?? labels[0];
        await page.locator('button:visible').filter({ hasText: new RegExp(`^${pick.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).first().click();
        await settle(page);
      }
      const wounds1 = await page.evaluate(() => ((window as any).__game.play.local.room.state.units.U_CUSTODIAN_GUARD_C.models as any[]).reduce((t, m) => t + Number(m.alive === false ? 0 : m.current_wounds ?? 0), 0));
      const log: string[] = await page.evaluate(() => ((window as any).__game.play.local.room.log ?? []).map((e: any) => String(e.action?.type ?? '')));
      const fired = done.filter((d) => d.target_unit_id === 'U_CUSTODIAN_GUARD_C' && Number(d.total_attacks ?? 0) > 0);
      const resolved = log.includes('CONFIRM_TARGETS') && !log.includes('SKIP_UNIT') && fired.length > 0 && (c.kind !== 'vs1' || fired.every((d) => /slugga/.test(String(d.weapon_id))));
      check(resolved, `${tag}: ${name} fired at the Custodian Guard Gamma: ${fired.map((d) => `${d.weapon_id} ${d.total_attacks} att / ${d.hits} hit / ${d.wounds} wnd`).join('; ')} (wounds ${wounds0} -> ${wounds1}; log ${JSON.stringify(log.slice(-6))})`);
      await snap(`${c.shooter === BOYZ ? 'Boyz shot their Sluggas' : 'Dread shot'} (fixed ${c.defect})`, resolved);
      check(shot, `${tag}: Complete shooting ends ${name}' shooting (units_that_shot)`);
    }
  } catch (e) {
    check(false, `${tag}: ${String(e).split('\n')[0]}`);
    say(`     info: ${JSON.stringify(await info(page).catch(() => null))}`);
    await snap('FAILED', false);
  }
  await finish(page, tag);
}

async function finish(page: Page, tag: string): Promise<void> {
  if (page.isClosed()) return;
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
