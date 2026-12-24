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
import { copyFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SCENARIOS, arg, check, launchBrowser, results, say, startApp, web } from './z3-cmc-lib.ts';

const OUT = join(web, 'test-results', 'game-z3-deploy-per-model');
const EVIDENCE = resolve(web, '..', '.llm', 'evidence', 'board-parity');
mkdirSync(OUT, { recursive: true });
mkdirSync(EVIDENCE, { recursive: true });
const which = arg('device', 'both');
SCENARIOS.z3_deploy_per_model = { id: 'z3_deploy_per_model', fixture: 'asym_2000_predeploy', rng_seed: 42 };

const srv = await startApp();
const { browser, devices } = await launchBrowser();
try {
  const runs: Array<[string, object]> = [];
  if (which !== 'phone') runs.push(['desktop', { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 }]);
  if (which !== 'desktop') runs.push(['phone', { ...devices['iPhone 13'] }]);
  for (const [dev, opts] of runs) {
    const page = await (await browser.newContext(opts)).newPage();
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
    await controls();
    await page.locator('#board-host #deploy-confirm').click();
    const res = await page.evaluate(([u, h]: [string, number]) => { const s = (window as any).__game.play.mounted.ui.session; const acts = s.history.slice(h).map((x: any) => x.action); return { types: acts.map((a: any) => a.type), a: acts[0] ?? {}, status: s.state.units[u].status, pos: s.state.units[u].models.map((m: any) => m.position && [Math.round(m.position.x), Math.round(m.position.y)]) }; }, [U, hist1] as [string, number]);
    const want = spots.map((p: any) => [Math.round(p.x), Math.round(p.y)]);
    check(res.types[0] === 'DEPLOY_UNIT' && res.a.unit_id === U && res.a.model_positions?.length === n && res.status === 2 && JSON.stringify(res.pos) === JSON.stringify(want), `${dev}: Confirm Deploy sends ONE DEPLOY_UNIT; every model stands where it was clicked (${res.types.join(',')})`);
    await page.screenshot({ path: join(OUT, `game-app-11-deploy-done-${dev}.png`) });
    check(errors.length === 0, `${dev}: no page errors (${errors.slice(0, 2).join(' | ')})`);
    for (const k of ['coherency', 'coherency-zoom', 'coherency-far', 'lift', 'confirm', 'done']) copyFileSync(join(OUT, `game-app-11-deploy-${k}-${dev}.png`), join(EVIDENCE, `11-deploy-per-model-${k}-app-${dev}.png`));
  }
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
