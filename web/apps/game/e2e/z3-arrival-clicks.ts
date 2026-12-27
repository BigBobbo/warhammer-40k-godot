// Z1 play-test gaps A1 / A2 (.llm/playtest/z1-ovc-scratch-y1y3y6z2, z1-orks 4fc030124): "every reserves arrival
// and Rapid Ingress set-up timed out and had to be assisted". Can a PLAYER finish them on the board by real clicks?
//
// Each case loads one of Z1's gap dumps (the room state right before the step that timed out; hashes matched the
// room) as a hot-seat game in the game app, then sets the unit up with real pointer input only: the reserves tray /
// the Rapid Ingress panel, the arrival button, a click (a tap on the phone) per model, and the Confirm button. The
// candidate spots per model are the ones the AI chose for that step (Z1's run.log) where known, else spots along a
// line the board's own verdict (read-only) calls legal. Nothing is dispatched or placed by script.
//
//   DUMPS=<dir with the 4 dumps> node apps/game/e2e/z3-arrival-clicks.ts     (DEVICES=desktop,phone)
//
// The dumps are .llm/playtest/z1-ovc-scratch-y1y3y6z2/<run>/gap-g70-*.json.gz, flattened as <run>_<file>.
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { pinned } from '@w40k/ui-kit/testing';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { web, say, check, results, launchBrowser, outDirFor, info } from './z3-cmc-lib.ts';
import type { Dict, Page } from './z3-cmc-lib.ts';

const { serializeGameState } = (await import('@w40k/engine/state')) as unknown as { serializeGameState(s: unknown, o: unknown): string };
const DUMPS = process.env.DUMPS ?? join(web, '..', '.llm', 'playtest', 'z1-ovc-scratch-y1y3y6z2');
const EVIDENCE = process.env.EVIDENCE ?? '';
const OUT = outDirFor('game-z3-arrival-clicks');
const DEVICES = (process.env.DEVICES ?? 'desktop,phone').split(',');
// RI_LOAD=z3-7: the Rapid Ingress dumps load with GODOT DEFECT Z3-7 fixed (the pick kept) instead of the TEST SETUP
const RI_LOAD = process.env.RI_LOAD ?? '';

interface Case { id: string; dump: string; unit: string; kind: 'deep_strike' | 'rapid_ingress' | 'backout'; ai?: Array<[number, number]>; file?: string; profile?: string[] }
const CASES: Case[] = [
  // h2-desktop seq 70: PLACE_REINFORCEMENT Allarus Custodians "arrives from Deep Strike" (P2, R2 Movement)
  { id: 'ds-allarus', dump: 'h2-desktop_gap-g70-threw-seq70', unit: 'U_ALLARUS_CUSTODIANS_A', kind: 'deep_strike', ai: [[1237.0, 510], [1310, 510], [1383.0, 510]] },
  // h2-desktop seq 132: PLACE_RAPID_INGRESS_REINFORCEMENT Custodian Guard (P2, after USE_RAPID_INGRESS in P1's R2 Movement)
  { id: 'ri-guard', dump: 'h2-desktop_gap-g70-rapid-ingress-placement-seq132', unit: 'U_CUSTODIAN_GUARD_A', kind: 'rapid_ingress', ai: [[507.0, 1719.6], [580, 1719.6], [653.0, 1719.6]] },
  // h1-phone seq 108: PLACE_REINFORCEMENT Lootas (P1, R2 Movement)
  // (the AI's first row of 5 is in run.log; the line is cut there, so the second row is the first one 60.4 px lower)
  { id: 'ds-lootas', dump: 'h1-phone_gap-g70-threw-seq108', unit: 'U_LOOTAS_C', kind: 'deep_strike', ai: [0, 1, 2, 3, 4].map((i): [number, number] => [479.2 + 60.39 * i, 2249.8]).concat([0, 1, 2, 3, 4].map((i): [number, number] => [479.2 + 60.39 * i, 2189.4])) },
  // h1-phone seq 73: PLACE_RAPID_INGRESS_REINFORCEMENT Tankbustas (P1, in P2's R2 Movement)
  { id: 'ri-tankbustas', dump: 'h1-phone_gap-g70-rapid-ingress-placement-seq73', unit: 'U_TANKBUSTAS_A', kind: 'rapid_ingress' },
  // Y1 cf_g01 seq 253 (engine/test/fixtures/y1-ri-deadlock-cf_g01-seq253.json.gz): P2's Warbikers picked for Rapid
  // Ingress with NO legal set-up anywhere (GODOT DEFECT Y3-5: no exit after USE). Both games keep the pick across the
  // load (Z3-7 fixed). With Y3-5 fixed the player backs out from the card (Cancel Rapid Ingress, CP refunded); in the
  // faithful profile there is no such button (Godot's deadlock).
  { id: 'ri-backout-fixed', dump: '', file: join(web, 'packages/engine/test/fixtures/y1-ri-deadlock-cf_g01-seq253.json.gz'), unit: 'U_WARBIKERS_C', kind: 'backout', profile: ['Y3-5', 'Z3-7'] },
  { id: 'ri-backout-faithful', dump: '', file: join(web, 'packages/engine/test/fixtures/y1-ri-deadlock-cf_g01-seq253.json.gz'), unit: 'U_WARBIKERS_C', kind: 'backout', profile: ['Z3-7'] },
];

const dumpOf = (c: Case): Dict => {
  if (c.file) return JSON.parse(gunzipSync(readFileSync(c.file)).toString('utf8'));
  const flat = join(DUMPS, `${c.dump}.json.gz`);
  const [run, file] = c.dump.split('_');
  const nested = join(DUMPS, run, `${c.dump.slice(run.length + 1)}.json.gz`);
  void file;
  return JSON.parse(gunzipSync(readFileSync(existsSync(flat) ? flat : nested)).toString('utf8'));
};

// ── the server: the game app's production build, with the dumps served as scenario fixtures ──
const saves: { [id: string]: string } = {};
const scen: { [id: string]: Dict } = {};
const ONLY = process.env.CASES?.split(',');
for (const c of CASES) {
  if (ONLY && !ONLY.includes(c.id)) continue;
  const d = dumpOf(c);
  const state = d.before.state;
  if (c.profile) {
    state.meta.rules_profile = { fixed: [...c.profile].sort() };
    say(`${c.id}: rules_profile ${JSON.stringify(state.meta.rules_profile)}`);
  } else if (c.kind === 'rapid_ingress' && RI_LOAD === 'z3-7') {
    // The game plays GODOT DEFECT Z3-7 fixed (meta.rules_profile, as a new web game stores it): the load keeps the
    // pick, so the player sets the unit up straight away (no TEST SETUP).
    state.meta.rules_profile = { fixed: [...new Set([...((state.meta.rules_profile?.fixed ?? []) as string[]), 'Z3-7'])].sort() };
    say(`${c.id}: rules_profile ${JSON.stringify(state.meta.rules_profile)} (Z3-7 fixed: the pick survives the load)`);
  } else if (c.kind === 'rapid_ingress') {
    // TEST SETUP (labelled; not rules): the dump is the state right after USE_RAPID_INGRESS, and a load re-enters the
    // phase (START_GAME, as Godot's load does), which drops MovementPhase's Rapid Ingress pick while the stratagem's use
    // stays recorded (once per battle round), so it would not be offered again. The use is taken back here (its
    // usage_history entry and its active effect, CP refunded) so the player makes the whole Rapid Ingress by clicks:
    // the opponent ends Movement, the player declines Fire Overwatch, picks the unit, sets it up, confirms.
    const p = String(state.units[c.unit].owner);
    const sm = state.stratagem_manager;
    const isIt = (e: Dict): boolean => e.stratagem_id === 'rapid_ingress_11e' && e.target_unit_id === c.unit;
    const used = (sm.usage_history[p] ?? []).filter(isIt).length;
    sm.usage_history[p] = (sm.usage_history[p] ?? []).filter((e: Dict) => !isIt(e));
    sm.active_effects = (sm.active_effects ?? []).filter((e: Dict) => !isIt(e));
    state.players[p].cp = Number(state.players[p].cp) + used;
    say(`TEST SETUP ${c.id}: Rapid Ingress use on ${c.unit} taken back (${used} use(s); P${p} CP ${state.players[p].cp})`);
  }
  saves[c.id] = serializeGameState(state, { compression: false, timestamp: 0 });
  scen[c.id] = { id: c.id, fixture: `z3arr--${c.id}`, disable_ai: true, steps: [], rng_seed: Number(d.rng0?.testModeSeed ?? 1) };
}
const { GENERATED } = { GENERATED: join(web, 'packages/engine/src/data/generated') };
function mount(req: { url?: string }, res: any, next: () => void): void {
  const url = decodeURIComponent((req.url ?? '').split('?')[0]);
  let m: RegExpExecArray | null;
  if ((m = /\/engine-data\/([\w.-]+\.json)$/.exec(url)) && existsSync(join(GENERATED, m[1]))) return void (res.setHeader('content-type', 'application/json'), res.end(readFileSync(join(GENERATED, m[1]))));
  if ((m = /\/fixtures\/z3arr--([\w.-]+)\.w40ksave$/.exec(url)) && saves[m[1]]) return void (res.setHeader('content-type', 'application/octet-stream'), res.end(saves[m[1]]));
  if ((m = /\/scenarios\/([\w.-]+)\.json$/.exec(url)) && scen[m[1]]) return void (res.setHeader('content-type', 'application/json'), res.end(JSON.stringify(scen[m[1]])));
  next();
}
async function startApp(): Promise<{ base: string; close(): Promise<void> }> {
  const { build, preview } = (await import('vite')) as any;
  const appDir = join(web, 'apps/game');
  const outDir = join(web, '.build', 'game-e2e-z3-arrival');
  const configFile = join(appDir, 'vite.config.mjs');
  process.env.VITE_W40K_TEST_HOOK = '1';
  if (process.env.SKIP_BUILD !== '1' || !existsSync(outDir)) await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  const srv = await preview({ configFile, logLevel: 'warn', plugins: [{ name: 'z3-arrival-mounts', configurePreviewServer(s: any) { s.middlewares.use(mount); } }], build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
  const base = srv.resolvedUrls.local[0].replace(/\/$/, '') + (srv.resolvedUrls.local[0].endsWith('/game/') ? '' : '/game');
  say(`app ${base}/`);
  return { base, close: () => srv.close() };
}

// ── a player's input ──
const touch = (page: Page): Promise<boolean> => page.evaluate(() => 'ontouchstart' in window);
async function press(page: Page, sel: string, what: string): Promise<boolean> {
  sel = sel.split(', ').map((q) => `${q}:not([disabled])`).join(', ');
  const tab = page.locator('[data-uk-hud-tab="controls"]:visible');
  const b = page.locator(`${sel}:visible`).first();
  if ((await b.count()) === 0 && (await tab.count()) > 0) await tab.first().click({ force: true });
  if ((await page.locator(`${sel}:visible`).count()) === 0) {
    say(`   no visible ${sel} (${what})`);
    return false;
  }
  await page.locator(`${sel}:visible`).first().click({ timeout: 5000 });
  say(`   clicked ${what} (${sel})`);
  await page.waitForTimeout(250);
  return true;
}
async function boardPoint(page: Page, x: number, y: number): Promise<{ x: number; y: number; inView: boolean }> {
  return page.evaluate(([bx, by]: [number, number]) => {
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    let q = new DOMPoint(bx, by).matrixTransform(svg.getScreenCTM()!);
    if (q.y < 60 || q.y > window.innerHeight - 60) {
      window.scrollBy(0, q.y - window.innerHeight / 2);
      q = new DOMPoint(bx, by).matrixTransform(svg.getScreenCTM()!);
    }
    const top = document.elementFromPoint(q.x, q.y);
    return { x: q.x, y: q.y, inView: !!top && !!top.closest('#board-host svg') };
  }, [x, y] as [number, number]);
}
const draft = (page: Page): Promise<Dict> =>
  page.evaluate(() => {
    const g = document.querySelector('#board-host svg g.deploy-draft');
    const ui = (window as any).__game.play.mounted.ui;
    const dm = document.querySelector('#board-host #deploy-models');
    return { present: !!g, arrival: g?.getAttribute('data-arrival') ?? null, valid: g?.getAttribute('data-valid') ?? null, placed: Number(g?.getAttribute('data-placed') ?? -1), total: Number(dm?.getAttribute('data-total') ?? -1), placing: ui.placing ?? null, selected: ui.selected ?? null };
  });
const st = (page: Page): Promise<Dict> =>
  page.evaluate(() => {
    const room = (window as any).__game.play.local?.room ?? (window as any).__game.play.hosted?.room;
    return { history: room.log.length, last: room.log.slice(-3).map((e: any) => e.action?.type), state: room.state };
  });
/** The prompt card's own board move (ui-kit 'board' variant) has a legal position ("Move is legal."). */
const legalMove = (page: Page): Promise<boolean> => page.evaluate(() => /Move is legal\./.test(document.querySelector('.uk-hud-prompt .uk-prompt')?.textContent ?? ''));
/** Candidate board spots (px) for a unit of n models: the AI's spots first, then a line the whole-unit verdict calls legal. */
async function candidates(page: Page, c: Case, n: number): Promise<Array<[number, number]>> {
  const out: Array<[number, number]> = [...(c.ai ?? [])];
  const found = await page.evaluate(([u, k]: [string, number]) => {
    const ui = (window as any).__game.play.mounted.ui;
    const ms = ui.session.state.units[u].models;
    const step = Math.max((Math.max(...ms.map((m: any) => Number(m.base_mm ?? 32))) * 40) / 25.4, 32) + 10;
    const pts: Array<[number, number]> = [];
    for (let y = 60; y < 2400 && pts.length < 40 * k; y += 40)
      for (let x = 60; x < 1700 && pts.length < 40 * k; x += 40)
        if (ui.placementVerdict(x, y).valid) for (let i = 0; i < k; i++) pts.push([x + (i - (k - 1) / 2) * step, y]);
    return pts;
  }, [c.unit, n] as [string, number]);
  // no board placement in progress (the prompt card's board move): spots along the battlefield edges, the side edges
  // first (a click puts the whole formation there; MovementPhase judges it)
  // (k spots per anchor, 60 px apart along the edge: whole-unit moves take the first, a per-model draft takes them in
  // turn and stays coherent)
  const edge: Array<[number, number]> = [];
  for (let y = 400; y <= 2000; y += 80) for (const x of [120, 1640]) for (let i = 0; i < n; i++) edge.push([x, y + i * 60]);
  for (let x = 200; x <= 1560; x += 80) for (const y of [120, 2280]) for (let i = 0; i < n; i++) edge.push([x + i * 60, y]);
  return out.concat(found, found.length ? [] : edge);
}

/** The Rapid Ingress set-up card's way back out (Y3-5): present and working when fixed, absent when faithful. */
async function backout(c: Case, dev: string, page: Page, tag: string, s0: Dict, errors: string[]): Promise<void> {
  const fixed = (c.profile ?? []).includes('Y3-5');
  const p = String(s0.state.units[c.unit].owner);
  const cp0 = Number(s0.state.players[p].cp);
  const card = page.locator('.uk-hud-prompt .uk-prompt[data-uk-dialog="RapidIngressDialog"]');
  const tab = page.locator('[data-uk-hud-tab="prompt"]:visible');
  if ((await tab.count()) > 0 && (await tab.first().getAttribute('aria-selected')) !== 'true') await tab.first().click({ force: true });
  const ci = await info(page);
  check(ci.prompt?.dialog === 'RapidIngressDialog' && ci.prompt?.theirs === false && /You: P2/.test(String(ci.turn)), `${tag}: after the load P${p}'s screen shows its Rapid Ingress set-up card (${JSON.stringify(ci.prompt?.title)}; ${ci.turn})`);
  // BACKOUT_VIA=board: the board panel's own Cancel (#rapid-ingress #cancel-rapid-ingress, Controls tab on the phone)
  const via = process.env.BACKOUT_VIA === 'board' ? 'board' : 'card';
  if (via === 'board') {
    const ctl = page.locator('[data-uk-hud-tab="controls"]:visible');
    if ((await ctl.count()) > 0) await ctl.first().click({ force: true });
  }
  const cancel = via === 'board' ? page.locator('#board-host #rapid-ingress #cancel-rapid-ingress:visible') : card.locator('button:visible', { hasText: /Cancel Rapid Ingress/ });
  const n = await cancel.count();
  if (!fixed) {
    check(n === 0, `${tag}: faithful (Godot): the ${via === 'board' ? 'board panel' : 'card'} has no way back out (${n} Cancel button(s); buttons ${JSON.stringify(ci.prompt?.buttons ?? [])})`);
    await page.screenshot({ path: join(OUT, `${c.id}-${dev}-1-placed.png`) });
    copyEvidence(c, dev, ['1-placed']);
    return;
  }
  check(n === 1, `${tag}: the ${via === 'board' ? 'board panel' : 'card'} offers "Cancel Rapid Ingress" (${JSON.stringify(ci.prompt?.buttons ?? [])})`);
  await page.screenshot({ path: join(OUT, `${c.id}-${dev}-1-placed.png`) });
  if (n === 0) return;
  const h0 = (await st(page)).history;
  if (via === 'board') {
    // a real tap / click where the panel's button is on screen; log which element is on top there (on the phone the
    // prompt sheet can cover the panel)
    await cancel.first().scrollIntoViewIfNeeded();
    const bb = await cancel.first().boundingBox();
    const top = await page.evaluate(([x, y]: [number, number]) => { const e = document.elementFromPoint(x, y) as HTMLElement | null; return e ? `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}.${String(e.className).replace(/\s+/g, '.')} "${(e.textContent ?? '').trim().slice(0, 50)}"` : 'nothing'; }, [bb!.x + bb!.width / 2, bb!.y + bb!.height / 2] as [number, number]);
    say(`   board panel Cancel at (${Math.round(bb!.x + bb!.width / 2)}, ${Math.round(bb!.y + bb!.height / 2)}); on top there: ${top}`);
    if (await touch(page)) await page.touchscreen.tap(bb!.x + bb!.width / 2, bb!.y + bb!.height / 2);
    else await page.mouse.click(bb!.x + bb!.width / 2, bb!.y + bb!.height / 2);
    check(true, `${tag}: (info) the tap at the panel's Cancel lands on: ${top}`);
  } else await cancel.first().click({ timeout: 5000 });
  say('   clicked Cancel Rapid Ingress');
  await page.waitForTimeout(600);
  const sent = (await page.evaluate((h: number) => ((window as any).__game.play.local?.room ?? (window as any).__game.play.hosted?.room).log.slice(h).map((e: any) => e.action?.type), h0)) as string[];
  const s1 = await st(page);
  const i1 = await info(page);
  check(sent[0] === 'DECLINE_RAPID_INGRESS' && Number(s1.state.units[c.unit].status) === 7 && Number(s1.state.players[p].cp) === cp0 + 1, `${tag}: Cancel sends DECLINE_RAPID_INGRESS; ${c.unit} stays in reserves; P${p} CP ${cp0} -> ${s1.state.players[p].cp} (sent ${sent.join(',')})`);
  check(i1.prompt?.dialog !== 'RapidIngressDialog' && String(s1.state.phase_state?.movement?._rapid_ingress_unit_id ?? '') === '', `${tag}: the set-up card is gone; the game goes on (now ${JSON.stringify(i1.prompt?.title ?? i1.window ?? i1.turn)})`);
  check(errors.length === 0, `${tag}: no page errors (${errors.slice(0, 2).join(' | ')})`);
  await page.screenshot({ path: join(OUT, `${c.id}-${dev}-2-confirmed.png`) });
  copyEvidence(c, dev, ['1-placed', '2-confirmed']);
}
function copyEvidence(c: Case, dev: string, keys: string[]): void {
  if (!EVIDENCE) return;
  mkdirSync(EVIDENCE, { recursive: true });
  for (const k of keys) if (existsSync(join(OUT, `${c.id}-${dev}-${k}.png`))) copyFileSync(join(OUT, `${c.id}-${dev}-${k}.png`), join(EVIDENCE, `${c.id}-${dev}-${k}.png`));
}

async function runCase(c: Case, dev: string, opts: object, base: string): Promise<void> {
  const tag = `${dev} ${c.id}`;
  const page = await (await pinned(browser.newContext(opts))).newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: unknown) => errors.push(String(e)));
  await page.goto(`${base}/?scenario=${c.id}`);
  await page.waitForFunction(() => !!(window as any).__game?.play?.mounted?.ui, undefined, { timeout: 90000 });
  await page.waitForTimeout(600);
  // the hot-seat cover, if it is up: the seat taps "I'm Player N" (a real click)
  for (let k = 0; k < 2; k++) if ((await page.locator('#handoff button:visible').count()) > 0) await page.locator('#handoff button:visible').first().click();
  const s0 = await st(page);
  const u0 = s0.state.units[c.unit];
  const mv = s0.state.phase_state?.movement ?? {};
  say(`== ${tag}: R${s0.state.meta.battle_round} phase ${s0.state.meta.phase} active P${s0.state.meta.active_player}; ${c.unit} status ${u0.status} reserve ${u0.reserve_type}; RI unit ${JSON.stringify(mv._rapid_ingress_unit_id ?? null)} awaiting ${JSON.stringify(mv._awaiting_rapid_ingress ?? null)}; info ${JSON.stringify(await info(page))}`);
  await page.screenshot({ path: join(OUT, `${c.id}-${dev}-0-loaded.png`) });
  if (c.kind === 'backout') {
    await backout(c, dev, page, tag, s0, errors);
    await page.context().close();
    return;
  }

  // 1. start the set-up the way the panel offers it
  let started = false;
  let rapidCover = '';
  if (c.kind === 'rapid_ingress') {
    if ((await page.locator('#board-host #place-rapid-ingress').count()) === 0) {
      // A save does not keep MovementPhase's Rapid Ingress pick (the load re-enters the phase, as Godot's does): the
      // opponent ends their Movement phase (its phase-bar button) and the Rapid Ingress player picks the unit (its
      // room-decision button "Rapid Ingress: <unit>"), as in Z1's game.
      const owner = Number(u0.owner);
      if (Number(s0.state.meta.active_player) !== owner) {
        const end = page.locator('.uk-phase-bar button:not([disabled]), #board-host button[data-action-type="END_MOVEMENT"]', { hasText: /End Movement/ });
        say(`   End Movement buttons: ${(await end.allTextContents()).map((t: string) => t.trim()).join(' | ') || 'none'}`);
        if ((await end.count()) > 0) {
          await end.first().click();
          say('   clicked End Movement');
          await page.waitForTimeout(600);
          for (let k = 0; k < 3; k++) {
            const conf = page.locator('.uk-prompt button:visible, dialog button:visible', { hasText: /^(End|Yes|Confirm|End anyway|End phase)/ });
            if ((await conf.count()) === 0) break;
            say(`   confirm: ${(await conf.first().textContent())?.trim()}`);
            await conf.first().click();
            await page.waitForTimeout(400);
          }
          for (let k = 0; k < 2; k++) if ((await page.locator('#handoff button:visible').count()) > 0) { say(`   handoff: ${(await page.locator('#handoff button:visible').first().textContent())?.trim()}`); await page.locator('#handoff button:visible').first().click(); await page.waitForTimeout(300); }
        }
      }
      const ch = page.locator('#board-host button[data-ui="room-decide"][data-action-type="USE_RAPID_INGRESS"]');
      // the movement_phase_end stratagem window (Fire Overwatch) comes first: the player declines it
      for (let k = 0; k < 4 && (await ch.count()) === 0; k++) {
        const no = page.locator('.uk-hud-prompt .uk-prompt button:visible', { hasText: /^\s*No stratagem\s*$/ });
        if ((await no.count()) === 0) break;
        await no.first().click();
        say('   declined a stratagem window (No stratagem)');
        await page.waitForTimeout(500);
        for (let j = 0; j < 2; j++) if ((await page.locator('#handoff button:visible').count()) > 0) await page.locator('#handoff button:visible').first().click();
      }
      const texts = (await ch.allTextContents()).map((t: string) => t.trim());
      say(`   Rapid Ingress choice buttons: ${texts.join(' | ') || 'none'}; info ${JSON.stringify(await info(page))}`);
      const name = String(u0.meta?.name ?? '');
      const pick = await page.evaluate(([u]: [string]) => {
        const room = (window as any).__game.play.local?.room ?? (window as any).__game.play.hosted?.room;
        const d = room.openDecisions().find((q: any) => q.kind === 'rapid_ingress');
        const r = (d?.data?.eligible_units ?? []).find((e: any) => e.unit_id === u);
        return r ? `Rapid Ingress: ${r.unit_name}` : null;
      }, [c.unit] as [string]);
      const idx = texts.findIndex((t: string) => t === pick);
      say(`   the unit's board button: ${JSON.stringify(pick)} (index ${idx}; name ${name})`);
      // RapidIngressDialog (the prompt card): one fieldset per eligible unit, legend "[DS] <name>" / "[SR] <name>",
      // its "Arrive (1 CP)" button
      const uname = pick?.replace(/^Rapid Ingress: /, '') ?? name;
      const groups = page.locator('.uk-hud-prompt .uk-prompt[data-uk-dialog="RapidIngressDialog"] fieldset.uk-opt-group');
      const legends = (await groups.locator('legend').allTextContents()).map((t: string) => t.trim());
      const gi = legends.findIndex((t: string) => t.replace(/^\[(DS|SR)\]\s*/, '') === uname);
      say(`   RapidIngressDialog rows: ${legends.join(' | ') || 'none'} (the unit's row: ${gi})`);
      const tab = page.locator('[data-uk-hud-tab="prompt"]:visible');
      if (gi >= 0 && (await tab.count()) > 0 && (await tab.first().getAttribute('aria-selected')) !== 'true') await tab.first().click({ force: true });
      if (gi >= 0) {
        await groups.nth(gi).locator('button', { hasText: /Arrive/ }).click({ timeout: 5000 });
        say(`   clicked "${legends[gi]}" → Arrive (1 CP)`);
      } else if (idx >= 0) {
        await ch.nth(idx).click({ timeout: 5000 });
        say(`   clicked ${pick}`);
      }
      await page.waitForTimeout(500);
      for (let k = 0; k < 2; k++) if ((await page.locator('#handoff button:visible').count()) > 0) await page.locator('#handoff button:visible').first().click();
      const s2 = await st(page);
      say(`   after the pick: RI unit ${JSON.stringify(s2.state.phase_state?.movement?._rapid_ingress_unit_id ?? null)}; last ${s2.last.join(',')}; info ${JSON.stringify(await info(page)).slice(0, 400)}`);
      await page.screenshot({ path: join(OUT, `${c.id}-${dev}-0b-picked.png`) });
    }
    // is the board panel's "Set up (Rapid Ingress)" reachable by a tap / click (not under the prompt sheet)?
    const ctl = page.locator('[data-uk-hud-tab="controls"]:visible');
    if ((await ctl.count()) > 0) await ctl.first().click({ force: true });
    const cover = await page.evaluate(() => {
      const b = document.querySelector('#board-host #place-rapid-ingress') as HTMLElement | null;
      if (!b) return 'absent';
      b.scrollIntoView({ block: 'center' });
      const r = b.getBoundingClientRect();
      if (r.width === 0) return 'hidden';
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return top && (top === b || b.contains(top)) ? 'reachable' : `covered by ${top?.className || top?.tagName}`;
    });
    say(`   the board panel's "Set up (Rapid Ingress)": ${cover}`);
    rapidCover = cover;
    // the prompt card's own button for the set-up (RapidIngressDialog 'board' variant: "Rapid Ingress: <unit>")
    const pb = page.locator('.uk-hud-prompt .uk-prompt[data-uk-dialog="RapidIngressDialog"] button[data-uk-board]');
    const ptab = page.locator('[data-uk-hud-tab="prompt"]:visible');
    if ((await ptab.count()) > 0) await ptab.first().click({ force: true });
    if ((await pb.count()) > 0 && cover !== 'reachable') {
      await pb.first().click({ timeout: 5000 });
      say(`   clicked the prompt card's "${(await pb.first().textContent())?.trim()}"`);
      await page.waitForTimeout(300);
      started = true;
    } else started = await press(page, '#board-host #place-rapid-ingress', 'Set up (Rapid Ingress)');
    if (!started) {
      // the reserves tray route (the unit's own #reinforce "Rapid Ingress: set up")
      if (await press(page, `#board-host #reserves button[data-unit="${c.unit}"]`, 'reserves tray: the unit')) started = await press(page, '#board-host #reinforce #place-reserve', 'Rapid Ingress: set up');
    }
  } else {
    if (await press(page, `#board-host #reserves button[data-unit="${c.unit}"]`, 'reserves tray: the unit')) {
      started = (await press(page, '#board-host #reinforce #place-deep-strike', 'Deep Strike')) || (await press(page, '#board-host #reinforce #place-reserve', 'Arrive from reserves'));
    }
  }
  const d0 = await draft(page);
  say(`   draft after start: ${JSON.stringify(d0)}; panel: ${JSON.stringify(((await page.locator('#board-host #reinforce, #board-host #rapid-ingress').allTextContents()) as string[]).map((t) => t.replace(/\s+/g, ' ').trim().slice(0, 200)))}`);
  const promptMove = c.kind === 'rapid_ingress' && /Rapid Ingress: placing/.test(String((await info(page)).prompt?.text ?? ''));
  check(started && ((d0.present && d0.arrival === 'true') || promptMove), `${tag}: the set-up of ${c.unit} starts (${d0.present ? `board draft ${d0.placed}/${d0.total}` : 'no board draft'}${promptMove ? '; the prompt card\'s board move' : ''}${rapidCover ? `; board panel button ${rapidCover}` : ''})`);
  if (!started || (!d0.present && !promptMove)) {
    await page.screenshot({ path: join(OUT, `${c.id}-${dev}-x-nostart.png`) });
    await page.context().close();
    return;
  }

  // 2. a click (tap) per model: try candidate spots in turn until the draft takes the model
  const alive = Number(s0.state.units[c.unit].models.filter((m: Dict) => m.alive !== false).length);
  if (d0.total !== alive) say(`   the panel shows no model counter (#deploy-models: ${d0.total}); the unit has ${alive} model(s)`);
  const total = d0.total > 0 ? d0.total : alive;
  const cand = await candidates(page, c, total);
  let tries = 0;
  let whole = false;
  let ci = 0;
  // click candidate spots until every model is down (Single: one per click; Tight: up to 5 per click), or the prompt
  // card's own whole-unit board move has a legal position
  let have = 0;
  while (have < total && ci < cand.length && tries < 80) {
    const [x, y] = cand[ci++];
    const p = await boardPoint(page, x, y);
    if (!p.inView) continue;
    tries++;
    if (await touch(page)) await page.touchscreen.tap(p.x, p.y);
    else {
      await page.mouse.move(p.x, p.y, { steps: 3 });
      await page.waitForTimeout(80);
      await page.mouse.down();
      await page.mouse.up();
    }
    await page.waitForTimeout(200);
    const dn = await draft(page);
    have = Math.max(have, dn.placed);
    // the card's whole-unit move (no per-model counter on the board): one legal click sets the unit up
    if (have < total && dn.total < 0 && (await legalMove(page))) {
      whole = true;
      break;
    }
  }
  const d1 = await draft(page);
  say(`   after clicks: ${JSON.stringify(d1)} (${tries} click(s)); the prompt card's board move legal: ${whole}`);
  if (whole) say(`   NOTE: the clicks went to the prompt card's whole-unit board move (a click sets the formation up), not to the per-model draft drawn on the board (data-arrival ${d1.arrival}, ${d1.placed} placed)`);
  check(d1.placed === total || whole, `${tag}: the unit set up by clicks (${whole ? 'the whole formation by the prompt card\'s board move' : `${d1.placed}/${total} models in the draft`}, ${tries} click(s))`);
  await page.screenshot({ path: join(OUT, `${c.id}-${dev}-1-placed.png`) });

  // 3. Confirm
  const h0 = (await st(page)).history;
  const confirmSeen = await page.locator('#board-host #deploy-confirm').count();
  say(`   prompt now: ${JSON.stringify(await info(page))}`);
  say(`   Confirm buttons in the DOM: ${confirmSeen}; panel: ${JSON.stringify(((await page.locator('#board-host #reinforce, #board-host #rapid-ingress').allTextContents()) as string[]).map((t) => t.replace(/\s+/g, ' ').trim().slice(0, 240)))}`);
  let ok = await press(page, '#board-host #deploy-confirm', 'Confirm Deploy');
  if (!ok) {
    // the prompt card's own board move (ui-kit RapidIngressDialog 'board' variant): "Confirm move"
    const cm = page.locator('.uk-hud-prompt .uk-prompt button:visible', { hasText: /^\s*Confirm move\s*$/ });
    const tab = page.locator('[data-uk-hud-tab="prompt"]:visible');
    if ((await cm.count()) === 0 && (await tab.count()) > 0) await tab.first().click({ force: true });
    if ((await cm.count()) > 0) {
      await cm.first().click({ timeout: 5000 });
      say('   clicked the prompt card\'s Confirm move');
      ok = true;
    }
  }
  await page.waitForTimeout(500);
  const s1 = await st(page);
  const sent = (s1.state && (await page.evaluate((h: number) => ((window as any).__game.play.local?.room ?? (window as any).__game.play.hosted?.room).log.slice(h).map((e: any) => e.action?.type), h0))) as string[];
  const want = c.kind === 'rapid_ingress' ? 'PLACE_RAPID_INGRESS_REINFORCEMENT' : 'PLACE_REINFORCEMENT';
  const u1 = s1.state.units[c.unit];
  check(ok && sent.includes(want) && Number(u1.status) !== 7, `${tag}: Confirm sends ${want} and the unit is on the board (sent ${sent.join(',') || 'nothing'}; status ${u1.status})`);
  check(errors.length === 0, `${tag}: no page errors (${errors.slice(0, 2).join(' | ')})`);
  await page.screenshot({ path: join(OUT, `${c.id}-${dev}-2-confirmed.png`) });
  if (EVIDENCE) {
    mkdirSync(EVIDENCE, { recursive: true });
    for (const k of ['1-placed', '2-confirmed']) if (existsSync(join(OUT, `${c.id}-${dev}-${k}.png`))) copyFileSync(join(OUT, `${c.id}-${dev}-${k}.png`), join(EVIDENCE, `${c.id}-${dev}-${k}.png`));
  }
  await page.context().close();
}

const srv = await startApp();
const { browser, devices } = await launchBrowser();
try {
  const only = process.env.CASES?.split(',');
  for (const dev of DEVICES) {
    const opts = dev === 'phone' ? { ...devices['Pixel 7'] } : { viewport: { width: 1600, height: 1000 } };
    for (const c of CASES) if (!only || only.includes(c.id)) await runCase(c, dev, opts, srv.base);
  }
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed; screenshots in ${OUT}`);
writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 1));
process.exit(failed.length ? 1 : 0);
