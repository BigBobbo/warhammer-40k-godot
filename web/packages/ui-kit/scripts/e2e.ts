// ui-kit e2e: build the demo with Vite (cf_g01 states from
// scripts/make-demo-states.ts), then in headless Chromium at a desktop and a
// phone viewport:
//   1. each scenario mounts the HUD with its prompt; the prompt's dialog is the expected one;
//   2. answering prompts dispatches through the engine in the page (status ok)
//      and result-driven prompts follow (CHARGE_ROLL re-roll -> charge continues);
//   3. army strip click selects the unit (unit card shows it); datasheet opens;
//   4. phone: bottom-sheet tabs switch panes;
//   5. the prompt gallery renders one card per variant and the 33-dialog table;
//   6. no page errors; screenshots of each step.
//
//   npm run test:e2e -w @w40k/ui-kit [-- --out DIR]
// Output: web/test-results/ui-kit/ (git-ignored) unless --out.

import { pinned } from '../src/testing.ts';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const out = resolve(arg('out', join(web, 'test-results', 'ui-kit')));
mkdirSync(out, { recursive: true });

execFileSync(process.execPath, [join(here, 'make-demo-states.ts')], { stdio: 'inherit' });

const { build, preview } = (await import('vite')) as unknown as {
  build(c: unknown): Promise<unknown>;
  preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
};
const demo = resolve(here, '../demo');
const config = { configFile: join(demo, 'vite.config.ts'), root: demo, logLevel: 'warn', build: { outDir: join(web, '.build', 'ui-kit-demo'), emptyOutDir: true } };
await build(config);
const server = await preview({ ...config, preview: { port: 0, strictPort: false } });
const url = server.resolvedUrls.local[0];

interface Loc {
  click(o?: unknown): Promise<void>;
  count(): Promise<number>;
  nth(i: number): Loc;
  first(): Loc;
  last(): Loc;
  getAttribute(n: string): Promise<string | null>;
  textContent(): Promise<string | null>;
  isVisible(): Promise<boolean>;
  selectOption(v: string): Promise<unknown>;
  inputValue(): Promise<string>;
  fill(v: string): Promise<void>;
  press(k: string): Promise<void>;
  allTextContents(): Promise<string[]>;
  check(): Promise<void>;
  scrollIntoViewIfNeeded(): Promise<void>;
  screenshot(o: { path: string }): Promise<unknown>;
  evaluateAll<R>(fn: (els: Element[]) => R): Promise<R>;
  waitFor(o?: unknown): Promise<void>;
  locator(s: string, o?: { hasText?: string | RegExp }): Loc;
}
interface Page {
  goto(u: string): Promise<unknown>;
  reload(): Promise<unknown>;
  locator(s: string, o?: { hasText?: string | RegExp; has?: Loc }): Loc;
  on(e: string, f: (x: { message?: string; text?(): string; type?(): string }) => void): void;
  screenshot(o: unknown): Promise<unknown>;
  waitForFunction(f: string, a?: unknown, o?: unknown): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
}
const { chromium } = (await import('playwright')) as unknown as {
  chromium: { launch(o?: unknown): Promise<{ newContext(o?: unknown): Promise<{ newPage(): Promise<Page> }>; close(): Promise<void> }> };
};
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

const failures: string[] = [];
const check = (ok: boolean, what: string): void => {
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${what}\n`);
  if (!ok) failures.push(what);
};

const VIEWPORTS = [
  { name: 'desktop', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  { name: 'phone', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
];
const EXPECT: { [id: string]: string | null } = {
  command: 'BattleShockSequenceDialog',
  secondaries: null,
  movement_window: 'StratagemDialog',
  charge_reroll: 'CommandRerollDialog',
  charge_hi: 'HeroicInterventionDialog',
  fight: null,
  deployment: null,
  shooting: 'WeaponOrderDialog',
  scoring: 'MissionDiscardDialog',
  guards: 'GuardDialog',
  formations: 'FormationsDeclarationDialog',
  advance_reroll: 'CommandRerollDialog',
  readied_brawlers: 'DisembarkDialog',
  reactive_custodes: 'StratagemDialog',
  rapid_ingress: 'RapidIngressDialog',
  tank_shock: 'TankShockDialog',
  melee_saves: 'WoundAllocation',
};

try {
  for (const vp of VIEWPORTS) {
    const context = await pinned(browser.newContext(vp));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e.message ?? e)));
    page.on('console', (m) => {
      if (m.type?.() === 'error') errors.push(m.text?.() ?? '');
    });
    const shot = (n: string): Promise<unknown> => page.screenshot({ path: join(out, `${vp.name}-${n}.png`), fullPage: false });
    const status = async (): Promise<{ ok: string | null; text: string }> => ({ ok: await page.locator('#demo-status').getAttribute('data-ok'), text: (await page.locator('#demo-status').textContent()) ?? '' });

    for (const [id, dialog] of Object.entries(EXPECT)) {
      await page.goto(`${url}#${id}`);
      await page.waitForFunction('window.__ukReady === true');
      await page.locator(`.uk-hud[data-scenario="${id}"]`).waitFor();
      const prompt = page.locator('.uk-hud-prompt .uk-prompt');
      let got = (await prompt.count()) > 0 ? await prompt.first().getAttribute('data-uk-dialog') : null;
      if (id === 'secondaries') {
        // The drawn-missions review (Godot's SecondaryMissionReviewDialog): its title, the free Continue.
        check(got === 'SecondaryMissionReviewDialog', `${vp.name} ${id}: prompt ${got}`);
        check(/^Secondary Missions Drawn - Player \d \(.+\)$/.test((await prompt.first().locator('h3').textContent()) ?? ''), `${vp.name} ${id}: Godot's review title`);
        check((await prompt.first().locator('[data-uk-action]', { hasText: 'Replace this mission (1 CP)' }).count()) >= 1, `${vp.name} ${id}: Replace this mission (1 CP)`);
        await shot('secondary-review');
        await prompt.first().locator('.uk-prompt-foot [data-uk-action]', { hasText: 'Continue' }).click();
        got = (await prompt.count()) > 0 ? await prompt.first().getAttribute('data-uk-dialog') : null;
        check(got !== 'SecondaryMissionReviewDialog', `${vp.name} ${id}: Continue (free) closes the review (next: ${got})`);
      } else {
        // The Command phase opens the drawn-missions review first (CommandController.set_phase): Continue, then the rest.
        if (dialog !== 'SecondaryMissionReviewDialog' && got === 'SecondaryMissionReviewDialog') {
          await prompt.first().locator('.uk-prompt-foot [data-uk-action]', { hasText: 'Continue' }).click();
          got = (await prompt.count()) > 0 ? await prompt.first().getAttribute('data-uk-dialog') : null;
        }
        check(got === dialog, `${vp.name} ${id}: prompt ${got} (want ${dialog})`);
      }
      if (vp.name === 'phone' && id === 'fight') await page.locator('[data-uk-hud-tab="unit"]').click();
      await shot(id);
    }

    let st: { ok: string | null; text: string };
    // formations (g70 start): Godot's sections; every unit into reserves is refused in place; the default form confirms.
    await page.goto(`${url}#formations`);
    await page.waitForFunction('window.__ukReady === true');
    const heads = await page.locator('.uk-hud-prompt .uk-assign-section th').evaluateAll((hs: Element[]) => hs.map((h) => h.textContent ?? ''));
    check(['LEADER ATTACHMENTS', 'TRANSPORT EMBARKATION', 'STRATEGIC RESERVES / DEEP STRIKE'].every((h) => heads.includes(h)), `${vp.name} formations: sections ${heads.join(' | ')}`);
    const fsel = page.locator('.uk-hud-prompt select[data-uk-assign^="reserve:"]');
    const nres = await fsel.count();
    for (let i = 0; i < nres; i++) {
      const v = await fsel.nth(i).locator('option').evaluateAll((os: Element[]) => os.map((o) => (o as HTMLOptionElement).value).filter((x) => x !== ''));
      await fsel.nth(i).selectOption(v[0]);
    }
    await page.locator('.uk-hud-prompt [data-uk-submit="assign"]').click();
    const why = (await page.locator('.uk-hud-prompt [data-uk-problem]').textContent()) ?? '';
    check(why !== '', `${vp.name} formations: all ${nres} reserves refused in place (${why.slice(0, 80)})`);
    await shot('formations-refused');
    for (let i = 0; i < nres; i++) await fsel.nth(i).selectOption('');
    await page.locator('.uk-hud-prompt [data-uk-submit="assign"]').click();
    st = await status();
    check(st.ok === 'true' && /CONFIRM_FORMATIONS: ok/.test(st.text), `${vp.name} formations confirmed (${st.text})`);

    // guards (Burden of Trust): a unit on two objectives is refused in place; the pre-filled picks confirm.
    await page.goto(`${url}#guards`);
    await page.waitForFunction('window.__ukReady === true');
    const sels = page.locator('.uk-hud-prompt select[data-uk-assign]');
    check((await sels.count()) >= 2, `${vp.name} guards: one picker per objective (${await sels.count()})`);
    const before = [await sels.nth(0).inputValue(), await sels.nth(1).inputValue()];
    const opts = await sels.nth(0).locator('option').evaluateAll((os: Element[]) => os.map((o) => (o as HTMLOptionElement).value).filter((v) => v !== ''));
    await sels.nth(0).selectOption(opts[0]);
    await sels.nth(1).selectOption(opts[0]);
    await page.locator('.uk-hud-prompt [data-uk-submit="assign"]').click();
    check(((await page.locator('.uk-hud-prompt [data-uk-problem]').textContent()) ?? '') === 'Each unit can guard only one objective.', `${vp.name} guards: duplicate refused with Godot's line`);
    await shot('guards-duplicate');
    await sels.nth(0).selectOption(before[0]);
    await sels.nth(1).selectOption(before[1]);
    await page.locator('.uk-hud-prompt [data-uk-submit="assign"]').click();
    st = await status();
    check(st.ok === 'true' && /RESOLVE_GUARDS: ok/.test(st.text), `${vp.name} guards confirmed (${st.text})`);

    // advance_reroll: a reload while the Waaagh! free advance re-roll is pending (g03). The prompt is rebuilt from
    // the state on load (movementRerollRequest), survives a second real page reload, and Re-roll (Free) is accepted.
    await page.goto(`${url}#advance_reroll`);
    await page.waitForFunction('window.__ukReady === true');
    const frr = page.locator('.uk-hud-prompt [data-uk-dialog="CommandRerollDialog"]');
    check((await frr.count()) === 1 && /^Waaagh! — Free Re-roll - Player \d$/.test((await frr.locator('h3').textContent()) ?? ''), `${vp.name} advance re-roll: the free re-roll prompt from the state on load`);
    await page.reload();
    await page.waitForFunction('window.__ukReady === true');
    check((await frr.count()) === 1, `${vp.name} advance re-roll: still there after a page reload`);
    await shot('advance-reroll-reload');
    await frr.locator('[data-uk-action]', { hasText: 'Re-roll (Free)' }).click();
    st = await status();
    check(st.ok === 'true' && /USE_COMMAND_REROLL: ok/.test(st.text), `${vp.name} advance re-roll: Re-roll (Free) accepted (${st.text})`);
    check((await frr.count()) === 0, `${vp.name} advance re-roll: answered, the prompt closes`);

    // scoring: MissionDiscardDialog with Godot's texts; one click on Discard sends DISCARD_SECONDARY then END_SCORING.
    await page.goto(`${url}#scoring`);
    await page.waitForFunction('window.__ukReady === true');
    const md = page.locator('.uk-hud-prompt [data-uk-dialog="MissionDiscardDialog"]');
    check(((await md.locator('h3').textContent()) ?? '') === 'Discard a Secondary Mission?', `${vp.name} scoring: Godot's discard title`);
    check((await md.locator('.uk-prompt-foot [data-uk-action]').textContent()) === 'End Turn Without Discarding', `${vp.name} scoring: End Turn Without Discarding`);
    await shot('mission-discard');
    await md.locator('[data-uk-action]', { hasText: 'Discard (+1 CP)' }).first().click();
    st = await status();
    check(st.ok === 'true' && /END_SCORING: ok/.test(st.text), `${vp.name} scoring: Discard then END_SCORING accepted (${st.text})`);

    // readied_brawlers: Godot's pause; the DisembarkDialog with the READIED BRAWLERS block on load and after a reload;
    // Disembark -> the placement; Stay Embarked there -> SKIP; the next unit asks; Stay Embarked -> SKIP; nothing left.
    await page.goto(`${url}#readied_brawlers`);
    await page.waitForFunction('window.__ukReady === true');
    const rb = page.locator('.uk-hud-prompt [data-uk-dialog="DisembarkDialog"]');
    const rbBody = async (): Promise<string> => (await rb.locator('.uk-prompt-body').textContent()) ?? '';
    check((await rb.count()) === 1 && (await rbBody()).includes('READIED BRAWLERS — Assault Disembark (18.06)'), `${vp.name} readied brawlers: the DisembarkDialog with the READIED BRAWLERS block`);
    await page.reload();
    await page.waitForFunction('window.__ukReady === true');
    check((await rb.count()) === 1 && /Flash Gitz/.test(await rbBody()), `${vp.name} readied brawlers: still there after a page reload (first waiting unit)`);
    await shot('readied-brawlers');
    await rb.locator('[data-uk-action]', { hasText: 'Disembark' }).first().click();
    st = await status();
    check(st.ok === 'true' && /DISEMBARK_UNIT: ok/.test(st.text), `${vp.name} readied brawlers: Disembark accepted (${st.text})`);
    check((await page.locator('.uk-hud-prompt [data-uk-dialog="DisembarkDialog"][data-uk-variant="board"]').count()) === 1, `${vp.name} readied brawlers: the placement follows`);
    await page.locator('.uk-hud-prompt .uk-prompt-foot [data-uk-action]', { hasText: 'Stay Embarked' }).click();
    st = await status();
    check(st.ok === 'true' && /SKIP_ASSAULT_DISEMBARK: ok/.test(st.text), `${vp.name} readied brawlers: Stay Embarked at the placement skips (${st.text})`);
    check((await rb.count()) === 1 && /Tankbustas/.test(await rbBody()), `${vp.name} readied brawlers: the next waiting unit asks`);
    await rb.locator('.uk-prompt-foot [data-uk-action]', { hasText: 'Stay Embarked' }).click();
    st = await status();
    check(st.ok === 'true' && /SKIP_ASSAULT_DISEMBARK: ok/.test(st.text), `${vp.name} readied brawlers: Stay Embarked skips (${st.text})`);
    check((await page.locator('.uk-hud-prompt [data-uk-dialog="DisembarkDialog"]').count()) === 0, `${vp.name} readied brawlers: nothing left to ask`);

    // reactive_custodes (Z4-2): the defender's seat after a hot-seat handoff — the reactive StratagemDialog from the
    // pending decision, on load and after a reload; IN AURAMITE CLAD is used through its button.
    await page.goto(`${url}#reactive_custodes`);
    await page.waitForFunction('window.__ukReady === true');
    const rx = page.locator('.uk-hud-prompt [data-uk-dialog="StratagemDialog"]');
    check(/^Reactive Stratagems - Player \d$/.test((await rx.locator('h3').textContent()) ?? ''), `${vp.name} reactive: Godot's title from the pending decision`);
    await page.reload();
    await page.waitForFunction('window.__ukReady === true');
    check((await rx.locator('legend', { hasText: 'IN AURAMITE CLAD' }).count()) === 1, `${vp.name} reactive: IN AURAMITE CLAD offered after a reload`);
    await shot('reactive-custodes');
    await rx.locator('.uk-opt-group', { hasText: 'IN AURAMITE CLAD' }).locator('[data-uk-action]').first().click();
    st = await status();
    check(st.ok === 'true' && /USE_REACTIVE_STRATAGEM: ok/.test(st.text), `${vp.name} reactive: IN AURAMITE CLAD accepted (${st.text})`);
    // The Game Log names the card (Godot's "Used IN AURAMITE CLAD (1 CP) on …"), not the action type.
    await page.locator('[data-uk-hud-tab="log"]').first().click();
    const logText = (await page.locator('[data-uk-tabpane="log"]').first().textContent()) ?? '';
    check(/Used IN AURAMITE CLAD \(\d CP\) on /.test(logText) && !/USE_REACTIVE_STRATAGEM/.test(logText), `${vp.name} reactive: the Game Log names the stratagem`);
    await shot('reactive-log');
    // GameLogPanel's note box + filter chips: Enter adds "P<n> note: …" to the log; Filter → Notes hides it.
    const logPane = page.locator('[data-uk-tabpane="log"]').first();
    await logPane.locator('.uk-log-note-input').fill('  watch the left flank ');
    await logPane.locator('.uk-log-note-input').press('Enter');
    check((await logPane.locator('li.uk-log-note', { hasText: 'note: watch the left flank' }).count()) === 1 && (await logPane.locator('.uk-log-note-input').inputValue()) === '', `${vp.name} log: the note joins the Game Log and the box clears`);
    await logPane.locator('[data-uk-logfilters]').click();
    check((await logPane.locator('[data-uk-logfilter]').count()) === 11 && (await logPane.locator('[data-uk-logfilter="ability"]').getAttribute('aria-pressed')) === 'false', `${vp.name} log: Godot's 11 filter chips, Abilities off by default`);
    await shot('log-note-filters');
    await logPane.locator('[data-uk-logfilter="note"]').click();
    check((await logPane.locator('li.uk-log-note').count()) === 0, `${vp.name} log: the Notes chip hides the note`);

    // rapid_ingress: the reacting player's seat after P1 ends its Movement phase — the RapidIngressDialog from the
    // pending state, on load and after a reload; Arrive (1 CP) -> the set-up prompt (a board move).
    await page.goto(`${url}#rapid_ingress`);
    await page.waitForFunction('window.__ukReady === true');
    const ri = page.locator('.uk-hud-prompt [data-uk-dialog="RapidIngressDialog"]');
    check(/^Rapid Ingress Available - Player \d$/.test((await ri.locator('h3').textContent()) ?? ''), `${vp.name} rapid ingress: Godot's title from the pending state`);
    await page.reload();
    await page.waitForFunction('window.__ukReady === true');
    check((await ri.locator('[data-uk-action]', { hasText: 'Arrive (1 CP)' }).count()) >= 1, `${vp.name} rapid ingress: Arrive (1 CP) after a reload`);
    await shot('rapid-ingress');
    await ri.locator('[data-uk-action]', { hasText: 'Arrive (1 CP)' }).first().click();
    st = await status();
    check(st.ok === 'true' && /USE_RAPID_INGRESS: ok/.test(st.text), `${vp.name} rapid ingress: Arrive accepted (${st.text})`);
    check((await page.locator('.uk-hud-prompt [data-uk-dialog="RapidIngressDialog"][data-uk-variant="board"]').count()) === 1, `${vp.name} rapid ingress: the set-up follows`);

    // melee_saves (Z4-12): the defender's seat — Roll saves from the pending state, on load and after a reload.
    await page.goto(`${url}#melee_saves`);
    await page.waitForFunction('window.__ukReady === true');
    const ms = page.locator('.uk-hud-prompt [data-uk-dialog="WoundAllocation"]');
    check(/^Saves — /.test((await ms.locator('h3').textContent()) ?? ''), `${vp.name} melee saves: the defender's prompt from the state`);
    await page.reload();
    await page.waitForFunction('window.__ukReady === true');
    check((await ms.locator('[data-uk-action]', { hasText: 'Roll saves' }).count()) === 1, `${vp.name} melee saves: Roll saves after a reload`);
    await shot('melee-saves');
    await ms.locator('[data-uk-action]', { hasText: 'Roll saves' }).click();
    st = await status();
    check(st.ok === 'true' && /ALLOCATE_SAVES: ok/.test(st.text), `${vp.name} melee saves: accepted (${st.text})`);

    // charge_reroll: decline the re-roll in the page -> engine accepts, the prompt goes away.
    await page.goto(`${url}#charge_reroll`);
    await page.waitForFunction('window.__ukReady === true');
    await page.locator('.uk-hud-prompt .uk-prompt-foot [data-uk-action]').click();
    st = await status();
    check(st.ok === 'true' && /DECLINE_COMMAND_REROLL: ok/.test(st.text), `${vp.name} decline re-roll dispatched (${st.text})`);
    // ChargeController's status block (Unit tab, Z2 sweep rows 36 / 39): the kept 6" roll is a failed charge.
    if (await page.locator('[data-uk-hud-tab="unit"]').first().isVisible()) await page.locator('[data-uk-hud-tab="unit"]').first().click();
    const cfail = page.locator('.uk-charge-host [data-uk-failed]').first();
    const cfailText = ((await cfail.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim();
    check((await cfail.isVisible().catch(() => false)) && /^\[INSUFFICIENT_ROLL\] .+ \(rolled \d+"\)/.test(cfailText) && /^Charges: \d+ completed, \d+ eligible$/.test(((await page.locator('.uk-charge-host [data-uk-charge-count]').textContent()) ?? '').trim()), `${vp.name} charge status: the failed charge listed ("${cfailText.slice(0, 90)}")`);
    await shot('charge-failed-list');
    check((await page.locator('.uk-hud-prompt .uk-prompt').count()) === 0, `${vp.name} prompt closed after the answer`);
    await shot('charge_reroll-answered');

    // movement_window: use FIRE OVERWATCH on the first target in the page.
    await page.goto(`${url}#movement_window`);
    await page.waitForFunction('window.__ukReady === true');
    await page.locator('.uk-hud-prompt [data-uk-action]').first().click();
    st = await status();
    check(st.ok === 'true' && /USE_WINDOW_STRATAGEM: ok/.test(st.text), `${vp.name} Fire Overwatch used through the window (${st.text})`);
    await shot('movement_window-answered');
    // Godot's "Skip Overwatch" HUD toggle (Main.gd:16354-16366; Z2 sweep row 6): shown in the Movement phase; turning it
    // on with the FIRE OVERWATCH-only window up declines the window for the player — no prompt left. (Same hash: reload.)
    await page.reload();
    await page.waitForFunction('window.__ukReady === true');
    const ow = page.locator('.uk-hud .uk-skip-overwatch');
    check(await ow.isVisible(), `${vp.name} Skip Overwatch: the toggle shows in the Movement phase`);
    check((await page.locator('.uk-hud-prompt [data-uk-dialog="StratagemDialog"]').count()) === 1, `${vp.name} Skip Overwatch off: the FIRE OVERWATCH window is the prompt`);
    await ow.locator('input').check();
    st = await status();
    check(st.ok === 'true' && /DECLINE_WINDOW_STRATAGEM: ok/.test(st.text), `${vp.name} Skip Overwatch on: the window is declined for the player (${st.text})`);
    check((await page.locator('.uk-hud-prompt [data-uk-dialog="StratagemDialog"]').count()) === 0, `${vp.name} Skip Overwatch on: no overwatch prompt left`);
    await shot('skip-overwatch-on');

    // Online Fight, both seats (Y6 / Z3: the non-piling seat's "Finish Pile Ins" sent the other player's END_PILE_IN and
    // the room refused it): the piling player's screen has the End (outside its turn); the active player's does not.
    await page.goto(`${url}#online_pile_in`);
    await page.waitForFunction('window.__ukReady === true');
    const pileSeat = await page.locator('#demo-viewer').inputValue();
    const endBtn = page.locator('.uk-phase-bar .uk-end');
    const endText = ((await endBtn.first().textContent().catch(() => '')) ?? '').trim();
    check((await endBtn.count()) === 1 && /^Finish (Pile Ins|Consolidations)$/.test(endText), `${vp.name} online: P${pileSeat} (the piling player) has "${endText}"`);
    await shot('online-pile-in-own-seat');
    const otherSeat = pileSeat === '1' ? '2' : '1';
    await page.locator('#demo-viewer').selectOption(otherSeat);
    await page.waitForFunction('window.__ukReady === true');
    check((await page.locator('.uk-phase-bar .uk-end').count()) === 0, `${vp.name} online: P${otherSeat} (the active player, not piling) has no End button`);
    await shot('online-pile-in-other-seat');
    await page.locator('#demo-viewer').selectOption(pileSeat);
    await page.locator('.uk-phase-bar .uk-end').click();
    const gateOrSent = await page.locator('.uk-hud-prompt [data-uk-dialog]').first().getAttribute('data-uk-dialog').catch(() => null);
    if (gateOrSent) await page.locator('.uk-hud-prompt .uk-primary[data-uk-action]').first().click();
    st = await status();
    check(st.ok === 'true' && /^END_(PILE_IN|CONSOLIDATION): ok/.test(st.text), `${vp.name} online: the piling player's End is accepted (${st.text})`);

    // TANK SHOCK (g39): use it from the TankShockDialog; Godot's TankShockResultDialog follows (dice, mortal wounds,
    // Toughness) from the phase's tank_shock_result signal; OK closes it with no engine action (Z2 sweep row 50).
    await page.goto(`${url}#tank_shock`);
    await page.waitForFunction('window.__ukReady === true');
    await page.locator('.uk-hud-prompt [data-uk-dialog="TankShockDialog"] [data-uk-action]').first().click();
    st = await status();
    check(st.ok === 'true' && /USE_TANK_SHOCK: ok/.test(st.text), `${vp.name} tank shock: used (${st.text})`);
    const tsr = page.locator('.uk-hud-prompt [data-uk-dialog="TankShockResultDialog"]');
    const tsrText = (await tsr.textContent().catch(() => '')) ?? '';
    check((await tsr.count()) === 1 && /TANK SHOCK Result/.test(tsrText) && /rammed into/.test(tsrText) && /5\+ = mortal wound/.test(tsrText) && (await tsr.locator('.uk-die').count()) > 0, `${vp.name} tank shock: the result card with its dice ("${tsrText.replace(/\s+/g, ' ').slice(0, 120)}")`);
    await shot('tank-shock-result');
    await tsr.locator('[data-uk-action]', { hasText: 'OK' }).click();
    check((await page.locator('.uk-hud-prompt [data-uk-dialog="TankShockResultDialog"]').count()) === 0, `${vp.name} tank shock: OK closes the result card`);

    // The Stratagem panel's Use (Main._on_stratagem_panel_use_requested), Godot scenario ork11e_dread_power:
    // Stratagems tab -> DREAD POWER Use -> "DREAD POWER / Select your unit" -> Deff Dread -> USE_STRATAGEM accepted.
    await page.goto(`${url}#s_panel`);
    await page.waitForFunction('window.__ukReady === true');
    // Phones reach the pane by its tab; desktop shows it in the right column.
    if (await page.locator('[data-uk-hud-tab="stratagems"]').first().isVisible()) await page.locator('[data-uk-hud-tab="stratagems"]').first().click();
    const dread = page.locator('[data-uk-tabpane="stratagems"] [data-uk-strat="faction_ork_dread_mob_dread_power"]');
    await dread.scrollIntoViewIfNeeded();
    const cpBefore = await page.locator('[data-uk-tabpane="stratagems"] .uk-cpbadge').getAttribute('data-uk-cp');
    await shot('s-panel-open');
    await dread.locator('[data-uk-action]').click();
    const picker = page.locator('.uk-hud-prompt .uk-prompt[data-uk-dialog="StratagemTargetDialog"]');
    const pickNames = (await picker.locator('[data-uk-action]').allTextContents()).map((t) => t.trim());
    check((await picker.locator('h3').textContent()) === 'DREAD POWER' && pickNames.includes('Deff Dread') && pickNames.includes('Killa Kans') && !pickNames.some((n) => /Battlewagon/.test(n)), `${vp.name} S panel: DREAD POWER asks for your WALKER (${pickNames.join(' / ')})`);
    await shot('s-panel-picker');
    await picker.locator('[data-uk-action]', { hasText: 'Deff Dread' }).click();
    st = await status();
    const cpAfter = await page.locator('[data-uk-tabpane="stratagems"] .uk-cpbadge').getAttribute('data-uk-cp');
    check(st.ok === 'true' && /USE_STRATAGEM: ok/.test(st.text) && Number(cpAfter) === Number(cpBefore) - 1, `${vp.name} S panel: DREAD POWER used on the Deff Dread, 1 CP (${st.text}; CP ${cpBefore} -> ${cpAfter})`);
    await shot('s-panel-used');

    // charge_hi: answer heroic intervention with the first unit.
    await page.goto(`${url}#charge_hi`);
    await page.waitForFunction('window.__ukReady === true');
    // Examine Board (ReactiveDecisionUI): the window folds to its way-back bar; Back returns to the decision.
    await page.locator('.uk-hud-prompt input[data-uk-examine]').check();
    check((await page.locator('.uk-hud-prompt .uk-examine-bar').isVisible()) && !(await page.locator('.uk-hud-prompt .uk-prompt').isVisible()) && (await page.locator('.uk-hud.uk-examining').count()) === 1, `${vp.name} Examine Board: the window folds to "Back to the Heroic Intervention decision"`);
    await shot('charge_hi-examine');
    await page.locator('.uk-hud-prompt [data-uk-examine-back]').click();
    check((await page.locator('.uk-hud-prompt .uk-prompt').isVisible()) && (await page.locator('.uk-hud.uk-examining').count()) === 0, `${vp.name} Examine Board: Back shows the decision again`);
    await page.locator('.uk-hud-prompt .uk-prompt [data-uk-action]').first().click();
    st = await status();
    check(st.ok === 'true' && /USE_HEROIC_INTERVENTION: ok/.test(st.text), `${vp.name} heroic intervention used (${st.text})`);
    await shot('charge_hi-answered');

    // End Phase: Godot's question first (command: untested battle-shock units); Back closes it.
    await page.goto(`${url}#command`);
    await page.waitForFunction('window.__ukReady === true');
    await page.locator('.uk-phase-bar .uk-end').click();
    check((await page.locator('.uk-hud-prompt .uk-prompt[data-uk-dialog="BattleShockConfirmationDialog"]').count()) === 1, `${vp.name} End Phase asks about untested battle-shock units`);
    const bsButtons = (await page.locator('.uk-hud-prompt [data-uk-action]').allTextContents()).map((t) => t.trim());
    check(bsButtons.includes('Auto-resolve & end') && bsButtons.includes('Back') && bsButtons.some((b) => /Roll them now/.test(b)), `${vp.name} Godot's battle-shock buttons (${bsButtons.join(' / ')})`);
    // the primary option is still the phase end (hosts / e2e drivers take it): Auto-resolve & end
    check(((await page.locator('.uk-hud-prompt .uk-prompt[data-uk-dialog="BattleShockConfirmationDialog"] .uk-primary[data-uk-action]').first().textContent()) ?? '').trim() === 'Auto-resolve & end', `${vp.name} battle-shock gate: the primary option ends the phase`);
    await shot('end-phase-confirm');
    await page.locator('.uk-hud-prompt .uk-prompt-foot [data-uk-action]').click();
    check((await page.locator('.uk-hud-prompt .uk-prompt[data-uk-dialog="BattleShockConfirmationDialog"]').count()) === 0, `${vp.name} Back closes the question`);
    // "▶  Roll them now" (BattleShockConfirmationDialog.gd:84-96, Z2 sweep row 92): the question closes with nothing sent
    // and the state's prompts resume (the drawn-missions review, then the Battle-shock tests).
    await page.locator('.uk-phase-bar .uk-end').click();
    const before92 = await status();
    await page.locator('.uk-hud-prompt [data-uk-action]', { hasText: 'Roll them now' }).click();
    check((await page.locator('.uk-hud-prompt .uk-prompt[data-uk-dialog="BattleShockConfirmationDialog"]').count()) === 0 && (await status()).text === before92.text, `${vp.name} Roll them now: the question closes, nothing sent`);
    for (let i = 0; i < 3 && (await page.locator('.uk-hud-prompt .uk-prompt[data-uk-dialog="SecondaryMissionReviewDialog"]').count()) === 1; i++) await page.locator('.uk-hud-prompt [data-uk-action]', { hasText: 'Continue' }).first().click();
    check((await page.locator('.uk-hud-prompt .uk-prompt[data-uk-dialog="BattleShockSequenceDialog"]').count()) === 1, `${vp.name} Roll them now: the Battle-shock tests are the prompt`);
    await shot('battle-shock-roll-them-now');
    // The prompt's footprint for the board's overlay-aware fit (Z2): --uk-prompt-h on .uk-hud is the laid-out panel's height.
    const foot = await page.locator('.uk-hud').evaluateAll((els: Element[]) => {
      const hud = els[0] as HTMLElement;
      const panel = hud.querySelector('.uk-hud-prompt > .uk-panel') as HTMLElement | null;
      return { v: hud.style.getPropertyValue('--uk-prompt-h'), h: panel ? Math.round(panel.getBoundingClientRect().height) : -1 };
    });
    check(foot.h > 0 && foot.v === `${foot.h}px`, `${vp.name} --uk-prompt-h is the prompt's height (${foot.v} vs ${foot.h}px)`);
    // ...the player rolls the test; Godot's roll call then ends the Command phase (end_phase_after)
    await page.locator('.uk-hud-prompt [data-uk-action]', { hasText: /^Battle-shock test for / }).first().click();
    for (let i = 0; i < 5 && (await page.locator('.uk-hud-prompt [data-uk-dialog="CommandRerollDialog"]').count()) === 1; i++) await page.locator('.uk-hud-prompt .uk-prompt-foot [data-uk-action]').first().click();
    await page.waitForTimeout(300);
    st = await status();
    check(st.ok === 'true' && /^END_COMMAND: ok/.test(st.text) && ((await page.locator('.uk-phase-bar .uk-step.uk-current').textContent()) ?? '').trim() !== 'Command', `${vp.name} Roll them now: after the last test the Command phase ends (${st.text})`);
    await shot('battle-shock-roll-them-now-ended');
    // "Roll the rest for me": every remaining test rolled, the phase left to the player
    await page.reload();
    await page.waitForFunction('window.__ukReady === true');
    for (let i = 0; i < 3 && (await page.locator('.uk-hud-prompt .uk-prompt[data-uk-dialog="SecondaryMissionReviewDialog"]').count()) === 1; i++) await page.locator('.uk-hud-prompt [data-uk-action]', { hasText: 'Continue' }).first().click();
    await page.locator('.uk-hud-prompt [data-uk-action]', { hasText: 'Roll the rest for me' }).click();
    await page.waitForTimeout(300);
    st = await status();
    check(/BATTLE_SHOCK_TEST: ok|DECLINE_COMMAND_REROLL: ok/.test(st.text) && (await page.locator('.uk-hud-prompt [data-uk-dialog="BattleShockSequenceDialog"]').count()) === 0 && ((await page.locator('.uk-phase-bar .uk-step.uk-current').textContent()) ?? '').trim() === 'Command', `${vp.name} Roll the rest for me: the tests are rolled, still the Command phase (${st.text})`);
    await shot('battle-shock-roll-the-rest');

    // shooting: weapon order -> the resolution dock (staged dice, Command Re-roll), through the live engine.
    await page.goto(`${url}#shooting`);
    await page.waitForFunction('window.__ukReady === true');
    await page.locator('.uk-hud-prompt [data-uk-action]').first().click(); // resolve weapon by weapon
    st = await status();
    check(st.ok === 'true' && /RESOLVE_WEAPON_SEQUENCE: ok/.test(st.text), `${vp.name} weapon order dispatched (${st.text})`);
    const dock = page.locator('.uk-hud-prompt .uk-prompt[data-uk-dialog="ShootingResolutionDock"]');
    check((await dock.count()) === 1, `${vp.name} resolution dock open`);
    check((await page.locator('.uk-hud-prompt .uk-die').count()) > 0, `${vp.name} dock shows the hit dice`);
    const rr = page.locator('.uk-hud-prompt [data-uk-action]', { hasText: 'Re-roll die' });
    if ((await rr.count()) > 0) {
      await shot('shooting-dock');
      await rr.first().click();
      st = await status();
      check(st.ok === 'true' && /USE_SHOOTING_REROLL: ok/.test(st.text), `${vp.name} Command Re-roll from the dock (${st.text})`);
    } else check(false, `${vp.name} dock offers a Command Re-roll`);
    await page.locator('.uk-hud-prompt [data-uk-action]', { hasText: 'Roll to wound' }).first().click();
    st = await status();
    check(st.ok === 'true' && /CONTINUE_TO_WOUNDS: ok/.test(st.text), `${vp.name} continue to wounds (${st.text})`);
    await shot('shooting-after-hits');

    // fight: army strip selects a unit; the unit card shows it; datasheet opens.
    await page.goto(`${url}#fight`);
    await page.waitForFunction('window.__ukReady === true');
    if (vp.name === 'phone') await page.locator('[data-uk-hud-tab="army"]').click();
    const unit = page.locator('.uk-strip-unit[data-uk-unit="U_WAZDAKKA_GUTSMEK_A"]');
    await unit.click();
    if (vp.name === 'phone') check((await page.locator('.uk-hud').getAttribute('data-uk-tab-active')) === 'unit', 'phone: selecting a unit switches to the Unit tab');
    check(/Wazdakka/.test((await page.locator('.uk-unit-card').first().textContent()) ?? ''), `${vp.name} unit card shows the selected unit`);
    await page.locator('.uk-unit-card [data-uk-toggle="uk-open"]').click();
    check((await page.locator('.uk-unit-card .uk-datasheet').count()) === 1, `${vp.name} datasheet opens`);
    await shot('fight-datasheet');

    // command: stratagem list (phone: tab), then the log / dice tabs.
    await page.goto(`${url}#command`);
    await page.waitForFunction('window.__ukReady === true');
    // The drawn-missions review is up first (a modal in Godot too): Continue.
    const review = page.locator('.uk-hud-prompt [data-uk-dialog="SecondaryMissionReviewDialog"]');
    if ((await review.count()) > 0) await review.locator('.uk-prompt-foot [data-uk-action]', { hasText: 'Continue' }).click();
    if (vp.name === 'phone') {
      await page.locator('[data-uk-hud-tab="stratagems"]').click();
      check(await page.locator('.uk-strat-list').first().isVisible(), 'phone: Stratagems tab shows the list');
      await shot('command-stratagems');
      await page.locator('[data-uk-hud-tab="missions"]').click();
      await shot('command-missions');
    }
    // Missions tab: each active card's live progress (SecondaryMissionPanel, Z2 sweep rows 94 / 110): a "+"/"-" row per
    // condition with its VP and Godot's text.
    if (await page.locator('[data-uk-hud-tab="missions"]').first().isVisible()) await page.locator('[data-uk-hud-tab="missions"]').first().click();
    const condRows = page.locator('[data-uk-tabpane="missions"] .uk-mission-conds li');
    const firstCond = ((await condRows.first().textContent().catch(() => '')) ?? '').trim();
    check((await condRows.count()) > 0 && /^[+-]\d+VP {2}\S/.test(firstCond) && (await condRows.first().isVisible()), `${vp.name} missions tab: condition progress rows ("${firstCond}")`);
    // Objective control (ScoringController, Z2 sweep row 95): one line per objective, then the counts.
    const objLines = page.locator('[data-uk-tabpane="missions"] .uk-obj-control [data-uk-objective]');
    const objSum = ((await page.locator('[data-uk-tabpane="missions"] .uk-obj-sum').first().textContent().catch(() => '')) ?? '').trim();
    check((await objLines.count()) > 0 && /^[A-Z0-9 ]+ \[(P1|P2|NML|[a-z_]+)\]: \S/.test(((await objLines.first().textContent()) ?? '').trim()) && /^P1: \d+ P2: \d+/.test(objSum), `${vp.name} missions tab: objective control lines + counts ("${objSum}")`);
    await shot('command-missions-progress');
    await page.locator('[data-uk-hud-tab="dice"]').click();
    check(await page.locator('.uk-dice-log').first().isVisible(), `${vp.name} dice tab shows the dice log`);
    await shot('command-dice');

    // gallery
    await page.goto(`${url}#gallery`);
    await page.waitForFunction('window.__ukReady === true');
    const variants = new Set<string>();
    const cards = page.locator('.demo-card');
    for (let i = 0; i < (await cards.count()); i++) variants.add((await cards.nth(i).getAttribute('data-variant')) ?? '');
    check(['stratagem', 'dice', 'choose', 'confirm', 'multi', 'assign', 'board'].every((v) => variants.has(v)), `${vp.name} gallery covers the 7 variants (${[...variants].join(',')})`);
    check((await page.locator('.demo-dialogs:not(.demo-script-dialogs) tbody tr').count()) === 33, `${vp.name} gallery lists 33 dialogs`);
    check((await page.locator('.demo-script-dialogs tbody tr').count()) === 10, `${vp.name} gallery lists the 10 script dialogs`);
    for (const d of ['CharacterAttachDialog', 'TransportEmbarkDialog', 'FixedMissionSelectionDialog', 'AttackAssignmentDialog', 'PileInDialog']) check((await page.locator(`.demo-card [data-uk-dialog="${d}"]`).count()) === 1, `${vp.name} gallery: ${d} from a cf_g01 state`);
    await shot('gallery');
    // FixedMissionSelectionDialog: categories, exactly two (Godot's status line), Confirm Selection -> SELECT_FIXED_MISSIONS.
    const fixed = page.locator('.demo-card', { has: page.locator('[data-uk-dialog="FixedMissionSelectionDialog"]') });
    check((await fixed.locator('.uk-pick-group').allTextContents()).join('|') === 'Battlefield Supremacy|Purge the Enemy', `${vp.name} fixed missions: category headings`);
    await fixed.locator('input[value="assassination"]').check();
    await fixed.locator('[data-uk-submit="pick"]').click();
    check(((await fixed.locator('[data-uk-problem]').textContent()) ?? '') === 'Select 2 missions (1/2 selected)', `${vp.name} fixed missions: one pick shows the count line`);
    await fixed.locator('input[value="bring_it_down"]').check();
    await fixed.locator('[data-uk-submit="pick"]').click();
    const fs = await status();
    check(fs.text.includes('"SELECT_FIXED_MISSIONS"') && fs.text.includes('"assassination","bring_it_down"'), `${vp.name} fixed missions: Confirm Selection sends the two cards (${fs.text.slice(0, 120)})`);
    await fixed.scrollIntoViewIfNeeded();
    await fixed.screenshot({ path: join(out, `${vp.name}-fixed-missions.png`) });

    check(errors.length === 0, `${vp.name} no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  }
} finally {
  await browser.close();
  await server.close();
}
process.stdout.write(`screenshots: ${out}\n`);
if (failures.length) {
  process.stdout.write(`${failures.length} failure(s)\n`);
  process.exit(1);
}
process.stdout.write('ui-kit e2e: all checks passed\n');
