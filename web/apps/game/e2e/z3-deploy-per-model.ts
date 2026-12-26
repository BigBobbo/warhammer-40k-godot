// Per-model deployment (board parity #11, rows 46 / 49 / 50) in the REAL game app (web/apps/game, its production build
// served by z3-cmc-lib's startApp; the Godot save asym_2000_predeploy — DEPLOYMENT, P1 Custodes to deploy — booted by
// ?scenario= through the app's test host). Godot DeploymentController: "Deploy Formation: Single", a click per model
// into temp_positions (nothing dispatched), the coherency line / distance / 2" circles while placing, Ctrl+Z undo,
// Confirm Deploy -> ONE DEPLOY_UNIT with every model's position. Real pointer moves / clicks and keys only.
//
//   node apps/game/e2e/z3-deploy-per-model.ts [--device desktop|phone]   (both by default; SKIP_BUILD=1 reuses the build)
//
// Screenshots: web/test-results/game-z3-deploy-per-model/, copied to .llm/evidence/board-parity/.
/* eslint-disable @typescript-eslint/no-explicit-any -- page-side reads of the app's untyped state */
import { pinned } from '@w40k/ui-kit/testing';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SCENARIOS, arg, check, launchBrowser, results, say, startApp, web } from './z3-cmc-lib.ts';

const OUT = join(web, 'test-results', 'game-z3-deploy-per-model');
const EVIDENCE = resolve(web, '..', '.llm', 'evidence', 'board-parity');
mkdirSync(OUT, { recursive: true });
mkdirSync(EVIDENCE, { recursive: true });
const which = arg('device', 'both');
SCENARIOS.z3_deploy_per_model = { id: 'z3_deploy_per_model', fixture: 'asym_2000_predeploy', rng_seed: 42 };
// bw_load_deploy_pretrigger: P2's Lootas Alpha lead by Big Mek Beta (declared in Formations), undeployed; P1 to deploy first
SCENARIOS.z3_deploy_combined = { id: 'z3_deploy_combined', fixture: 'bw_load_deploy_pretrigger', rng_seed: 42 };
// cus11e_c5_active at MOVEMENT (R2, P1): the Custodian Wardens put in Strategic Reserves (prep), to arrive
SCENARIOS.z3_arrival_per_model = { id: 'z3_arrival_per_model', fixture: 'cus11e_c5_active', prep: { status: { U_CUSTODIAN_WARDENS_A: 7 }, model_fields: { U_CUSTODIAN_WARDENS_A: { position: null } } }, transition_to_phase: 7, rng_seed: 4242 };

/**
 * An Attached unit set up as one (DeploymentController.setup_placement_models, combined_models; 11e 24.10): P2's Lootas
 * Alpha and their leader Big Mek Beta in ONE session, the model-type picker (MA-19: placement waits for a pick), the
 * leader placed by hand, then the Lootas; Confirm Deploy -> ONE COMPOSITE_DEPLOY with combined_char_data.
 */
async function combined(dev: string, opts: object): Promise<void> {
  const page = await (await pinned(browser.newContext(opts))).newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: unknown) => errors.push(String(e)));
  await page.goto(`${srv.base}/?scenario=z3_deploy_combined`);
  await page.waitForFunction(() => !!(window as any).__game?.play?.mounted?.ui, undefined, { timeout: 90000 });
  const controls = async (): Promise<void> => {
    const tab = page.locator('[data-uk-hud-tab="controls"]:visible');
    if (dev === 'phone' && (await tab.count()) > 0 && (await tab.first().getAttribute('aria-selected')) !== 'true') await tab.first().click({ force: true });
  };
  // TEST SETUP to reach P2's turn: P1 puts one unit down whole (BoardUI.placeAt), then the hot-seat cover hands over
  const p1 = await page.evaluate(() => {
    const ui = (window as any).__game.play.mounted.ui;
    const u = ui.available().actions.find((a: any) => a.type === 'DEPLOY_UNIT')?.unit_id;
    if (!u) return 'no P1 unit to deploy';
    ui.startPlacing(String(u));
    for (let y = 2; y < 58; y += 1) for (let x = 2; x < 42; x += 1) if (ui.placementVerdict(x * 40, y * 40).valid) return ui.placeAt(x * 40, y * 40).valid ? '' : 'placeAt refused';
    return 'no legal spot';
  });
  check(p1 === '', `${dev} combined: P1 sets a unit down (test setup) ${p1}`);
  if (await page.locator('#handoff button').count()) await page.locator('#handoff button').first().click();
  const U = 'U_LOOTAS_A';
  const C = 'U_BIG_MEK_B';
  const pm = await page.evaluate(([u, c]: [string, string]) => {
    const ui = (window as any).__game.play.mounted.ui;
    const st = ui.session.state;
    const n = st.units[u].models.length;
    const poly = st.board.deployment_zones.find((z: any) => z.player === 2).poly;
    const cx = (poly.reduce((t: number, q: any) => t + q.x, 0) / poly.length) * 40;
    const cy = (poly.reduce((t: number, q: any) => t + q.y, 0) / poly.length) * 40;
    const step = (Number(st.units[u].models[0].base_mm) / 25.4) * 40 + 40;
    const one = (unit: string, i: number, p: { x: number; y: number }): boolean => { const ms = st.units[unit].models; return ui.session.validate({ type: 'DEPLOY_UNIT', unit_id: unit, model_positions: ms.map((_m: any, j: number) => (j === i ? p : null)), model_rotations: ms.map(() => 0) }).valid; };
    const cands: Array<{ x: number; y: number }> = [];
    for (let y = 80; y < 2360; y += 20) for (let x = 80; x < 1700; x += 20) cands.push({ x, y });
    cands.sort((a, b) => Math.hypot(a.x + 2 * step - cx, a.y + step - cy) - Math.hypot(b.x + 2 * step - cx, b.y + step - cy));
    for (const { x, y } of cands) {
      // slot 0 = the Big Mek, then the Lootas, rows of 5 bases 1" apart
      const spots = Array.from({ length: n + 1 }, (_v, i) => ({ x: x + (i % 5) * step, y: y + Math.floor(i / 5) * step }));
      if (one(c, 0, spots[0]) && spots.slice(1).every((p, i) => one(u, i, p))) return { n, spots, active: st.meta.active_player, attached: st.units[u].attachment_data?.attached_characters ?? [] };
    }
    return { n, spots: null as any, active: st.meta.active_player, attached: st.units[u].attachment_data?.attached_characters ?? [] };
  }, [U, C] as [string, string]);
  check(pm.active === 2 && JSON.stringify(pm.attached) === JSON.stringify([C]) && !!pm.spots, `${dev} combined: P2 to deploy, ${U} lead by ${C}, legal spots for both (${pm.n} + 1)`);
  if (!pm.spots) return;
  const toScreen = (x: number, y: number) => page.evaluate(([bx, by]: [number, number]) => { const svg = document.querySelector('#board-host svg') as SVGSVGElement; const q = new DOMPoint(bx, by).matrixTransform(svg.getScreenCTM()!); return { x: q.x, y: q.y }; }, [x, y] as [number, number]);
  const draft = () => page.evaluate(() => { const g = document.querySelector('#board-host svg g.deploy-draft'); return { placed: Number(g?.getAttribute('data-placed') ?? -1), valid: g?.getAttribute('data-valid') ?? null, ghosts: g?.querySelectorAll('g.draft-ghosts g.ghost-model').length ?? 0, types: [...document.querySelectorAll('#board-host #deploy-types button')].map((b) => `${b.textContent}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}${(b as HTMLButtonElement).disabled ? '!' : ''}`), hint: document.querySelector('#board-host #deploy-models')?.textContent ?? '' }; });
  const hover = async (x: number, y: number, want: (d: Awaited<ReturnType<typeof draft>>) => boolean) => {
    const q = await toScreen(x, y);
    await page.mouse.move(q.x, q.y, { steps: 3 });
    let d = await draft();
    for (let k = 0; k < 40 && !want(d); k++) { await new Promise((r) => setTimeout(r, 50)); d = await draft(); }
    return d;
  };
  const click = async (x: number, y: number): Promise<void> => {
    await hover(x, y, (d) => d.valid === 'true');
    await page.mouse.down();
    await page.mouse.up();
  };
  await controls();
  await page.locator(`#board-host #offboard-units button[data-unit="${U}"]`).click();
  await controls();
  await page.locator('#board-host #place').click();
  await page.evaluate(([x, y]: [number, number]) => { const svg = document.querySelector('#board-host svg') as SVGSVGElement; const q = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM()!); window.scrollBy(0, q.y - window.innerHeight / 2); }, [pm.spots[0].x, pm.spots[0].y] as [number, number]);
  let d = await hover(pm.spots[0].x, pm.spots[0].y, () => true);
  check(d.types.length === 2 && /^Lootas.* 0\/\d+$/.test(d.types[0]) && /^Big Mek.* 0\/1$/.test(d.types[1]) && d.ghosts === 0 && /pick which models/.test(d.hint), `${dev} combined: one set-up for both, the picker [${d.types.join(' | ')}]; no ghost until a pick`);
  await controls();
  await page.locator(`#board-host #deploy-types button[data-type="char_${C}"]`).click();
  await click(pm.spots[0].x, pm.spots[0].y);
  d = await draft();
  check(d.placed === 1 && d.types[1].endsWith('1/1!') && d.types[0].endsWith('*'), `${dev} combined: the Big Mek placed by hand; the Lootas picked next (${d.types.join(' | ')})`);
  await page.screenshot({ path: join(OUT, `game-app-11-deploy-combined-leader-${dev}.png`) });
  for (let i = 1; i <= pm.n; i++) await click(pm.spots[i].x, pm.spots[i].y);
  d = await draft();
  check(d.placed === pm.n + 1 && (await page.locator('#board-host #deploy-confirm').count()) === 1, `${dev} combined: all ${pm.n + 1} models down, Confirm Deploy offered`);
  await page.screenshot({ path: join(OUT, `game-app-11-deploy-combined-${dev}.png`) });
  const h0 = await page.evaluate(() => (window as any).__game.play.mounted.ui.session.history.length);
  await controls();
  await page.locator('#board-host #deploy-confirm').click();
  const res = await page.evaluate(([u, c, h]: [string, string, number]) => { const s = (window as any).__game.play.mounted.ui.session; const acts = s.history.slice(h).map((x: any) => x.action); const r = (m: any) => m.position && [Math.round(m.position.x), Math.round(m.position.y)]; return { types: acts.map((a: any) => a.type), cd: acts[0]?.combined_char_data ?? null, us: s.state.units[u].status, cs: s.state.units[c].status, cpos: r(s.state.units[c].models[0]), upos: s.state.units[u].models.map(r) }; }, [U, C, h0] as [string, string, number]);
  const want = pm.spots.map((p: any) => [Math.round(p.x), Math.round(p.y)]);
  check(res.types[0] === 'COMPOSITE_DEPLOY' && !!res.cd?.[C] && res.us === 2 && res.cs === 2 && JSON.stringify(res.cpos) === JSON.stringify(want[0]) && JSON.stringify(res.upos) === JSON.stringify(want.slice(1)), `${dev} combined: Confirm sends ONE COMPOSITE_DEPLOY (combined_char_data); the Big Mek and every Loota stand where they were clicked`);
  check(errors.length === 0, `${dev} combined: no page errors (${errors.slice(0, 2).join(' | ')})`);
  for (const k of ['combined-leader', 'combined']) copyFileSync(join(OUT, `game-app-11-deploy-${k}-${dev}.png`), join(EVIDENCE, `11-deploy-per-model-${k}-app-${dev}.png`));
}

/**
 * A reserves arrival set up model by model (Main._place_reinforcement_unit -> DeploymentController reinforcement mode):
 * the reserves tray, Arrive, a click per model along the edge (each judged by MovementPhase), Confirm Deploy -> ONE
 * PLACE_REINFORCEMENT with every model where it was clicked.
 */
async function arrival(dev: string, opts: object): Promise<void> {
  const page = await (await pinned(browser.newContext(opts))).newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: unknown) => errors.push(String(e)));
  await page.goto(`${srv.base}/?scenario=z3_arrival_per_model`);
  await page.waitForFunction(() => !!(window as any).__game?.play?.mounted?.ui, undefined, { timeout: 90000 });
  const controls = async (): Promise<void> => {
    const tab = page.locator('[data-uk-hud-tab="controls"]:visible');
    if (dev === 'phone' && (await tab.count()) > 0 && (await tab.first().getAttribute('aria-selected')) !== 'true') await tab.first().click({ force: true });
  };
  const U = 'U_CUSTODIAN_WARDENS_A';
  await controls();
  await page.locator(`#board-host #reserves button[data-unit="${U}"]`).click();
  await controls();
  const how = page.locator('#board-host #reinforce #place-strategic-reserves');
  await ((await how.count()) ? how : page.locator('#board-host #reinforce #place-reserve')).click();
  const col = await page.evaluate((u: string) => {
    const ui = (window as any).__game.play.mounted.ui;
    // (whole board px: a click lands on a screen pixel, so a fractional spot comes back off by its fraction)
    const snap = (ps: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> => ps.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
    // the spots to click for a centre the board calls legal are the board's own arrival block (BoardUI.arrivalFormation,
    // Z2 697caa2b3: a compact block by the edge at the ghost's facing; the old one-column guess no longer matches it)
    for (let y = 60; y < 2400; y += 40) for (const x of [50, 1710]) if (ui.placementVerdict(x, y).valid) return snap(ui.arrivalFormation(x, y));
    for (let x = 120; x < 1640; x += 40) for (const y of [50, 2350]) if (ui.placementVerdict(x, y).valid) return snap(ui.arrivalFormation(x, y));
    (window as any).__z3dbg = { placing: ui.placing, phase: ui.session.state.meta.phase, round: ui.session.state.meta.battle_round, active: ui.session.state.meta.active_player, status: ui.session.state.units[u].status, v: ui.placementVerdict(50, 1200) };
    return null;
  }, U);
  if (!col) say(`  debug ${JSON.stringify(await page.evaluate(() => (window as any).__z3dbg))}`);
  check(col !== null && (await page.evaluate(() => !!(window as any).__game.play.mounted.ui.deployDraft?.arrival)), `${dev} arrival: the Wardens' set-up is a per-model arrival (${col?.length} spots along an edge)`);
  if (!col) return;
  const toScreen = (x: number, y: number) => page.evaluate(([bx, by]: [number, number]) => { const svg = document.querySelector('#board-host svg') as SVGSVGElement; const q = new DOMPoint(bx, by).matrixTransform(svg.getScreenCTM()!); return { x: q.x, y: q.y }; }, [x, y] as [number, number]);
  const dd = () => page.evaluate(() => { const g = document.querySelector('#board-host svg g.deploy-draft'); return { valid: g?.getAttribute('data-valid') ?? null, placed: Number(g?.getAttribute('data-placed') ?? -1), discs: g?.querySelectorAll('circle.exclusion').length ?? 0 }; });
  await page.evaluate(([x, y]: [number, number]) => { const svg = document.querySelector('#board-host svg') as SVGSVGElement; const q = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM()!); window.scrollBy(0, q.y - window.innerHeight / 2); }, [col[0].x, col[0].y] as [number, number]);
  for (let i = 0; i < col.length; i++) {
    const q = await toScreen(col[i].x, col[i].y);
    await page.mouse.move(q.x, q.y, { steps: 3 });
    for (let k = 0; k < 40 && (await dd()).valid !== 'true'; k++) await new Promise((r) => setTimeout(r, 50));
    if (i === 0) {
      const d0 = await dd();
      check(d0.valid === 'true' && d0.discs > 0 && d0.placed === 0, `${dev} arrival: a green ghost model with the no-go discs (${d0.discs})`);
    }
    await page.mouse.down();
    await page.mouse.up();
  }
  const d1 = await dd();
  const status = await page.evaluate((u: string) => (window as any).__game.play.mounted.ui.session.state.units[u].status, U);
  check(d1.placed === col.length && status === 7 && (await page.locator('#board-host #reinforce #deploy-confirm').count()) === 1, `${dev} arrival: all ${col.length} down one by one, still in reserves until Confirm`);
  await page.screenshot({ path: join(OUT, `game-app-11-arrival-${dev}.png`) });
  const h0 = await page.evaluate(() => (window as any).__game.play.mounted.ui.session.history.length);
  await controls();
  await page.locator('#board-host #reinforce #deploy-confirm').click();
  const res = await page.evaluate(([u, h]: [string, number]) => { const s = (window as any).__game.play.mounted.ui.session; const a = s.history.slice(h).map((x: any) => x.action); return { types: a.map((x: any) => x.type), status: s.state.units[u].status, pos: s.state.units[u].models.map((m: any) => m.position && [Math.round(m.position.x), Math.round(m.position.y)]) }; }, [U, h0] as [string, number]);
  check(res.types[0] === 'PLACE_REINFORCEMENT' && res.status !== 7 && JSON.stringify(res.pos) === JSON.stringify(col.map((p: any) => [Math.round(p.x), Math.round(p.y)])), `${dev} arrival: Confirm sends ONE PLACE_REINFORCEMENT; every model where it was clicked (${res.types.join(',')})`);
  check(errors.length === 0, `${dev} arrival: no page errors (${errors.slice(0, 2).join(' | ')})`);
  copyFileSync(join(OUT, `game-app-11-arrival-${dev}.png`), join(EVIDENCE, `11-arrival-per-model-app-${dev}.png`));
}

const srv = await startApp();
const { browser, devices } = await launchBrowser();
try {
  const runs: Array<[string, object]> = [];
  if (which !== 'phone') runs.push(['desktop', { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 }]);
  if (which !== 'desktop') runs.push(['phone', { ...devices['iPhone 13'] }]);
  for (const [dev, opts] of runs) {
    const page = await (await pinned(browser.newContext(opts))).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e: unknown) => errors.push(String(e)));
    await page.goto(`${srv.base}/?scenario=z3_deploy_per_model`);
    await page.waitForFunction(() => !!(window as any).__game?.play?.mounted?.ui, undefined, { timeout: 90000 });
    const controls = async (): Promise<void> => {
      const tab = page.locator('[data-uk-hud-tab="controls"]:visible');
      if (dev === 'phone' && (await tab.count()) > 0 && (await tab.first().getAttribute('aria-selected')) !== 'true') await tab.first().click({ force: true });
    };
    // the unit and a row of legal spots 1" apart (the engine's own DEPLOY_UNIT validator, one model at a time)
    const pm = await page.evaluate(() => {
      const ui = (window as any).__game.play.mounted.ui;
      const st = ui.session.state;
      const ids: string[] = ui.available().actions.filter((a: any) => a.type === 'DEPLOY_UNIT').map((a: any) => String(a.unit_id));
      const U = ids.filter((u) => st.units[u].models.length >= 3 && st.units[u].models.length <= 10 && (st.units[u].models[0].base_type ?? 'circular') === 'circular').sort((a, b) => st.units[a].models.length - st.units[b].models.length)[0];
      if (!U) return { phase: st.meta.phase, ids, U: '', spots: null as any, step: 0, n: 0, name: '' };
      const ms = st.units[U].models;
      const step = (Number(ms[0].base_mm) / 25.4) * 40 + 40;
      const one = (i: number, p: { x: number; y: number }): boolean => ui.session.validate({ type: 'DEPLOY_UNIT', unit_id: U, model_positions: ms.map((_m: any, j: number) => (j === i ? p : null)), model_rotations: ms.map(() => 0) }).valid;
      // nearest the middle of the zone first (a readable screenshot)
      const poly = st.board.deployment_zones.find((z: any) => z.player === st.units[U].owner).poly;
      const cx = (poly.reduce((t: number, q: any) => t + q.x, 0) / poly.length) * 40;
      const cy = (poly.reduce((t: number, q: any) => t + q.y, 0) / poly.length) * 40;
      const cands: Array<{ x: number; y: number }> = [];
      for (let y = 80; y < 2360; y += 20) for (let x = 80; x < 1700; x += 20) cands.push({ x, y });
      cands.sort((a, b) => Math.hypot(a.x + 2 * step - cx, a.y - cy) - Math.hypot(b.x + 2 * step - cx, b.y - cy));
      for (const { x, y } of cands) {
        const spots = ms.map((_m: any, i: number) => ({ x: x + (i % 5) * step, y: y + Math.floor(i / 5) * step }));
        if (spots.every((p: any, i: number) => one(i, p))) return { phase: st.meta.phase, ids, U, spots, step, n: ms.length, name: String(st.units[U].meta?.name ?? U) };
      }
      return { phase: st.meta.phase, ids, U, spots: null as any, step, n: ms.length, name: '' };
    });
    check(pm.phase === 1 && !!pm.spots, `${dev}: DEPLOYMENT, ${pm.name || pm.U} (${pm.n} models) and a row of legal spots 1" apart (${pm.ids.length} units to deploy)`);
    if (!pm.spots) continue;
    const { U, spots, n } = pm;
    const toScreen = (x: number, y: number) => page.evaluate(([bx, by]: [number, number]) => { const svg = document.querySelector('#board-host svg') as SVGSVGElement; const q = new DOMPoint(bx, by).matrixTransform(svg.getScreenCTM()!); return { x: q.x, y: q.y }; }, [x, y] as [number, number]);
    const draft = () => page.evaluate(() => {
      const g = document.querySelector('#board-host svg g.deploy-draft');
      return { on: !!g, mode: g?.getAttribute('data-mode'), placed: Number(g?.getAttribute('data-placed') ?? -1), valid: g?.getAttribute('data-valid'), line: g?.querySelector('line.coherency-line')?.getAttribute('data-in-range') ?? null, label: g?.querySelector('g.coherency-distance text:last-child')?.textContent ?? null, labelFill: g?.querySelector('g.coherency-distance text:last-child')?.getAttribute('fill') ?? '', circles: [...(g?.querySelectorAll('g.coherency-circle') ?? [])].map((c) => c.getAttribute('data-in-range')), models: document.querySelector('#board-host #deploy-models')?.textContent ?? '' };
    });
    const hover = async (x: number, y: number, want: (d: Awaited<ReturnType<typeof draft>>) => boolean) => {
      const q = await toScreen(x, y);
      await page.mouse.move(q.x, q.y, { steps: 3 });
      let d = await draft();
      for (let k = 0; k < 40 && !want(d); k++) { await new Promise((r) => setTimeout(r, 50)); d = await draft(); }
      return d;
    };
    const click = async (x: number, y: number): Promise<void> => {
      await hover(x, y, (d) => d.valid === 'true');
      await page.mouse.down();
      await page.mouse.up();
    };
    await controls();
    await page.locator(`#board-host #offboard-units button[data-unit="${U}"]`).click();
    await controls();
    await page.locator('#board-host #place').click();
    const modes = await page.locator('#board-host #deploy-formation button[data-ui="deploy-mode"]').allTextContents();
    check(modes.join('|') === 'Single|Spread (2")|Tight' && (await page.locator('#board-host #deploy-formation button[aria-pressed="true"]').textContent()) === 'Single', `${dev}: "Deploy Formation:" Single | Spread (2") | Tight, Single on (Godot's default) (${modes.join('|')})`);
    // keep the spots on screen (the board scrolls on a phone)
    await page.evaluate(([x, y]: [number, number]) => { const svg = document.querySelector('#board-host svg') as SVGSVGElement; const q = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM()!); window.scrollBy(0, q.y - window.innerHeight / 2); }, [spots[0].x, spots[0].y] as [number, number]);
    let d = await hover(spots[0].x, spots[0].y, (x) => x.valid === 'true');
    check(d.on && d.mode === 'SINGLE' && d.placed === 0 && d.valid === 'true' && new RegExp(`Models: 0/${n}`).test(d.models), `${dev}: Deploy Formation "Single": a green ghost model at the pointer, "Models: 0/${n}"`);
    // ⟳ / ⟲ on screen (Godot's rotate_left / rotate_right: Q / E; a phone has no keys)
    const ghostDeg = () => page.evaluate(() => Number(/rotate\(([-\d.]+)\)/.exec(document.querySelector('#board-host svg g.deploy-draft g.draft-ghosts g.ghost-model')?.getAttribute('transform') ?? '')?.[1] ?? NaN));
    const g0 = await ghostDeg();
    await controls();
    await page.locator('#board-host #deploy-rotate-right').click();
    await hover(spots[0].x + 1, spots[0].y, () => true);
    const g1 = await ghostDeg();
    check(Math.abs(g1 - g0 - 15) < 0.01, `${dev}: the ⟳ button turns the next model 15° (${g0} -> ${g1})`);
    await controls();
    await page.locator('#board-host #deploy-rotate-left').click();
    if (dev === 'desktop') {
      // the mouse wheel over the board (DeploymentController: WHEEL_UP +15°, WHEEL_DOWN -15°)
      await hover(spots[0].x, spots[0].y, () => true);
      // the camera zoom (BoardUI.viewZoom; the board's data-zoom)
      const zoom = () => page.evaluate(() => (window as any).__game.play.mounted.ui.viewZoom as number);
      const w0 = await ghostDeg();
      const z0 = await zoom();
      await page.mouse.wheel(0, -100);
      await hover(spots[0].x + 1, spots[0].y, () => true);
      const w1 = await ghostDeg();
      const z1 = await zoom();
      await page.mouse.wheel(0, 100);
      await hover(spots[0].x, spots[0].y, () => true);
      const w2 = await ghostDeg();
      const z2 = await zoom();
      const steps = (w1 - w0) / 15;
      check(steps >= 1 && Math.abs(steps - Math.round(steps)) < 0.001 && Math.abs(w2 - w0) < 0.01, `${dev}: the wheel turns the next model in 15° steps (wheel up: ${w0} -> ${w1}, +${Math.round(steps)} step(s); the same wheel down: back to ${w2})`);
      // Main.gd _unhandled_input: during deployment placement the wheel rotates the model and does not also zoom the board
      check(z0 === z1 && z1 === z2, `${dev}: while placing, the wheel does not also zoom the board (Main.gd: is_placing() -> return; zoom ${z0} -> ${z1} -> ${z2})`);
    }
    d = await hover(spots[0].x, spots[0].y, (x) => x.valid === 'true');
    await click(spots[0].x, spots[0].y);
    d = await draft();
    const hist0 = await page.evaluate(() => (window as any).__game.play.mounted.ui.session.history.length);
    check(d.placed === 1 && (await page.locator('#board-host #deploy-undo').count()) === 1 && (await page.locator('#board-host #deploy-confirm').count()) === 0, `${dev}: a click puts model 1 in the draft (Models: 1/${n}, Undo / Reset; nothing dispatched)`);
    d = await hover(spots[1].x, spots[1].y, (x) => x.line !== null);
    check(d.line === 'true' && d.label === '1.0"' && d.labelFill === 'rgb(51,230,51)' && d.circles.join() === 'true', `${dev}: the next ghost 1" away: green dashed line to model 1, "1.0\\"" in green, model 1's 2" circle green`);
    await page.screenshot({ path: join(OUT, `game-app-11-deploy-coherency-${dev}.png`) });
    // the helpers up close: the board round the draft
    const clip = async () => page.evaluate(() => { const b = document.querySelector('#board-host svg g.deploy-draft')!.getBoundingClientRect(); const m = 140; return { x: Math.max(0, b.x - m), y: Math.max(0, b.y - m), width: b.width + 2 * m, height: b.height + 2 * m }; });
    await page.screenshot({ path: join(OUT, `game-app-11-deploy-coherency-zoom-${dev}.png`), clip: await clip() });
    d = await hover(spots[0].x + 3 * pm.step, spots[0].y + pm.step * 2, (x) => x.line === 'false');
    check(d.line === 'false' && d.labelFill === 'rgb(230,51,51)' && d.circles.join() === 'false', `${dev}: a ghost out of coherency: red line, red "${d.label}", red circle`);
    await page.screenshot({ path: join(OUT, `game-app-11-deploy-coherency-far-${dev}.png`), clip: await clip() });
    for (let i = 1; i < n; i++) await click(spots[i].x, spots[i].y);
    // Shift+click a placed model picks it up (DeploymentController._start_model_repositioning; a tap on the phone), it
    // follows the pointer, a click puts it down (_end_model_repositioning); Escape leaves it where it was
    const lifted = () => page.evaluate(() => { const g = document.querySelector('#board-host svg g.deploy-draft'); const ui = (window as any).__game.play.mounted.ui; return { lifted: g?.getAttribute('data-lifted') ?? null, faded: g?.querySelector('g.draft-model.lifted')?.getAttribute('opacity') ?? null, pos: ui.deployDraft?.positions?.map((q: any) => q && [Math.round(q.x), Math.round(q.y)]), hint: document.querySelector('#board-host #deploy-models')?.textContent ?? '' }; });
    const pick = async (x: number, y: number): Promise<void> => {
      const q = await toScreen(x, y);
      if (dev === 'phone') await page.touchscreen.tap(q.x, q.y);
      else {
        await page.mouse.move(q.x, q.y);
        await page.keyboard.down('Shift');
        await page.mouse.down();
        await page.mouse.up();
        await page.keyboard.up('Shift');
      }
    };
    const last = n - 1;
    const before = (await lifted()).pos;
    await pick(spots[last].x, spots[last].y);
    let l = await lifted();
    check(l.lifted === String(last) && l.faded === '0.3' && /moving model/.test(l.hint), `${dev}: ${dev === 'phone' ? 'a tap' : 'Shift+click'} on a placed model picks it up (faded in place, "moving model ${last + 1}") ${JSON.stringify({ l: l.lifted, f: l.faded, h: l.hint.slice(0, 120) })}`);
    const nudge = { x: spots[last].x, y: spots[last].y + 30 };
    d = await hover(nudge.x, nudge.y, (x) => x.valid === 'true');
    check(d.valid === 'true' && d.line !== null, `${dev}: the lifted model follows the pointer, judged legal, with its coherency line / distance to the others`);
    await page.screenshot({ path: join(OUT, `game-app-11-deploy-lift-${dev}.png`) });
    await page.mouse.down();
    await page.mouse.up();
    l = await lifted();
    check(l.lifted === '' && JSON.stringify(l.pos?.[last]) === JSON.stringify([Math.round(nudge.x), Math.round(nudge.y)]) && JSON.stringify(l.pos?.slice(0, last)) === JSON.stringify(before?.slice(0, last)), `${dev}: a click puts it down 30 px away; the others stay (${JSON.stringify(l.pos?.[last])})`);
    await pick(nudge.x, nudge.y);
    await hover(spots[last].x + 40, spots[last].y + 200, () => true);
    await page.keyboard.press('Escape');
    l = await lifted();
    check(l.lifted === '' && JSON.stringify(l.pos?.[last]) === JSON.stringify([Math.round(nudge.x), Math.round(nudge.y)]), `${dev}: Escape puts a lifted model back where it was (_cancel_model_repositioning)`);
    // that Escape belonged to the lift: it does not also open the in-game Settings over the board (the game app's
    // Main._run_pause_menu_cascade stands down for a key the board took)
    await page.waitForTimeout(250);
    const settings = await page.locator('#settings-screen').count();
    check(settings === 0, `${dev}: the Escape that put the lifted model back does not also open the in-game Settings (#settings-screen ${settings})`);
    // and back to its row, so the Confirm check below holds
    await pick(nudge.x, nudge.y);
    await click(spots[last].x, spots[last].y);
    check(JSON.stringify((await lifted()).pos) === JSON.stringify(before), `${dev}: moved back into the row`);
    await page.keyboard.press('Control+z');
    d = await draft();
    check(d.placed === n - 1 && (await page.locator('#board-host #deploy-confirm').count()) === 0, `${dev}: Ctrl+Z takes the last model back (${d.placed}/${n})`);
    await click(spots[n - 1].x, spots[n - 1].y);
    d = await draft();
    const hist1 = await page.evaluate(() => (window as any).__game.play.mounted.ui.session.history.length);
    check(d.placed === n && d.circles.every((c: string | null) => c === 'true') && hist1 === hist0 && (await page.locator('#board-host #deploy-confirm').count()) === 1, `${dev}: all ${n} down (the circles all green), still nothing dispatched; Confirm Deploy offered`);
    await page.screenshot({ path: join(OUT, `game-app-11-deploy-confirm-${dev}.png`) });
    // Main's deployment progress indicator (gap-sweep row 91): "Player N (role): x/y units deployed" per player
    type ProgRow = { p: number; deployed: number; total: number; text: string };
    const prog = (): Promise<ProgRow[]> => page.evaluate(() => [...document.querySelectorAll('#board-host #deploy-progress .deploy-progress-row')].map((r) => ({ p: Number(r.getAttribute('data-player')), deployed: Number(r.getAttribute('data-deployed')), total: Number(r.getAttribute('data-total')), text: r.querySelector('.deploy-progress-label')?.textContent ?? '' })));
    const pr0 = await prog();
    await controls();
    await page.locator('#board-host #deploy-confirm').click();
    await page.waitForTimeout(300);
    const pr1 = await prog();
    const owner = await page.evaluate((u: string) => Number((window as any).__game.play.mounted.ui.session.state.units[u].owner), U);
    const me0 = pr0.find((r) => r.p === owner);
    const me1 = pr1.find((r) => r.p === owner);
    check(pr0.length === 2 && /^Player 1 \((Defender|Attacker)\): \d+\/\d+ units deployed/.test(pr0[0].text) && /^Player 2 \((Defender|Attacker)\): /.test(pr0[1].text) && !!me0 && !!me1 && me1.deployed === me0.deployed + 1 && me1.total === me0.total, `${dev}: the deployment progress strip ("${pr0.map((r) => r.text).join(' | ')}") counts the confirmed unit ("${me1?.text}")`);
    const res = await page.evaluate(([u, h]: [string, number]) => { const s = (window as any).__game.play.mounted.ui.session; const acts = s.history.slice(h).map((x: any) => x.action); return { types: acts.map((a: any) => a.type), a: acts[0] ?? {}, status: s.state.units[u].status, pos: s.state.units[u].models.map((m: any) => m.position && [Math.round(m.position.x), Math.round(m.position.y)]) }; }, [U, hist1] as [string, number]);
    const want = spots.map((p: any) => [Math.round(p.x), Math.round(p.y)]);
    check(res.types[0] === 'DEPLOY_UNIT' && res.a.unit_id === U && res.a.model_positions?.length === n && res.status === 2 && JSON.stringify(res.pos) === JSON.stringify(want), `${dev}: Confirm Deploy sends ONE DEPLOY_UNIT; every model stands where it was clicked (${res.types.join(',')})`);
    await page.screenshot({ path: join(OUT, `game-app-11-deploy-done-${dev}.png`) });
    check(errors.length === 0, `${dev}: no page errors (${errors.slice(0, 2).join(' | ')})`);
    for (const k of ['coherency', 'coherency-zoom', 'coherency-far', 'lift', 'confirm', 'done']) copyFileSync(join(OUT, `game-app-11-deploy-${k}-${dev}.png`), join(EVIDENCE, `11-deploy-per-model-${k}-app-${dev}.png`));
    await combined(dev, opts);
    await arrival(dev, opts);
  }
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
