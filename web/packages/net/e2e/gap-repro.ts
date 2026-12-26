/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
// The g27 human-game --active board gaps (Z5, wave 13), replayed on the board with real pointer input, desktop and phone.
//
// Each fixture is a human-game gap dump (fixtures/g27-gaps/: the room's state at the gap, the AI step the human seat
// was asked to play). The board demo's live session is put on that state, and the active human's own `perform` plays
// the AI step through the board (taps, drags, Shift-drags, Confirm), as human-game --active does:
//   1. inceptor-caption-seq76: R1 Movement, Inceptor Squad m2 stands 0.9" from the battlefield's top edge, under the
//      board's caption (<text class="hud">). The caption took the press: no grab, "no ghost", the step timed out.
//      Fixed: the caption has pointer-events none. Checked: the topmost element at m2 is m2; the move is made by drags.
//   2. repulsor-seq87: the Repulsor's move. Not a board gap: the timed-out Inceptor step kept dragging on the page while
//      the runner went on (human-game now lets a timed-out step finish before the next). Checked: the move is one drag.
//   3. eliminators-hi-seq262: R2 Charge, a 12" Heroic Intervention (Leap to Defend), three Eliminators placed one by one.
//      The live ghost judged a model moved alone against its mates still at the start (coherency: red), and the
//      magnetic base-contact snap put the third model onto the two already placed (overlap: red at the AI's legal
//      spot). Fixed: the drag ghost shows the drop's own per-model verdict (coherency is the Confirm's), and the snap
//      skips a contact point that overlaps a friendly model (ChargeController._calculate_snap_to_base_contact).
//      Checked: green ghosts at the AI's spots, then Confirm Charge Moves makes APPLY_HEROIC_INTERVENTION_MOVE there.
//   4. librarian-ability-choice-seq718 (found on epic-bell b8bfff999): R3 Shooting, the Librarian's Smite – Focused
//      Witchfire [DEVASTATING WOUNDS]: the target click opens the Attacker Choices card. Not a board gap: the active
//      human did not answer it (it now takes the card's defaults, as the AI's SHOOT does). Checked: ASSIGN + CONFIRM.
//   node packages/net/e2e/gap-repro.ts [--out DIR] [--viewport desktop|phone|both]
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';
import { perform } from './active-human.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const out = resolve(arg('out', join(web, 'test-results', 'gap-repro')));
mkdirSync(out, { recursive: true });
const views = arg('viewport', 'both') === 'both' ? ['desktop', 'phone'] : [arg('viewport', 'desktop')];

const dump = (name: string): any => JSON.parse(gunzipSync(readFileSync(join(here, 'fixtures', 'g27-gaps', `${name}.json.gz`))).toString());

const { build, preview } = (await import('vite')) as unknown as {
  build(c: unknown): Promise<unknown>;
  preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
};
const root = resolve(web, 'packages/board/demo');
const config = { root, logLevel: 'warn', configFile: false, build: { outDir: join(web, '.build', 'board-demo-gap-repro'), emptyOutDir: true, target: 'es2022', minify: false, assetsInlineLimit: 0 } };
await build(config);
const server = await preview({ ...config, preview: { port: 0, strictPort: false } });
const url = server.resolvedUrls.local[0];
const { chromium, devices } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

const failures: string[] = [];
let passes = 0;
const check = (ok: boolean, what: string): void => {
  if (ok) passes++;
  else failures.push(what);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};

/** The board demo's live session on the dump's state (`reset`: the acting unit's move not begun: the state before the step). */
async function boardAt(page: Page, d: any, reset: boolean): Promise<void> {
  const bundle = String(d.bundle).split('/').pop()!.replace(/\.json\.gz$/, '');
  await page.goto(`${url}?bundle=${bundle}&live=42&auto=0`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  const st = structuredClone(d.before.state);
  if (reset) {
    const u = String(d.aiAction.actor_unit_id);
    delete st.phase_state?.movement?.active_moves?.[u];
    if (st.units[u]?.flags) delete st.units[u].flags.movement_active;
  }
  await page.evaluate((s0: any) => {
    const b = (window as any).__board;
    const s = b.session.state;
    for (const k of Object.keys(s)) delete s[k];
    Object.assign(s, s0);
    b.ui.render();
    (window as any).__human = { seat: Number(s0.meta.active_player), session: b.session, ui: b.ui };
  }, st);
  await page.waitForTimeout(300);
}

/** The AI's move as the policy's step: BEGIN, a STAGE per model at its destination, CONFIRM. */
function moveDecision(ai: any): any {
  const unit = String(ai.actor_unit_id);
  const actions: any[] = [{ type: ai.type, actor_unit_id: unit, player: ai.player }];
  for (const [mid, p] of Object.entries<any>(ai._ai_model_destinations ?? {})) actions.push({ type: 'STAGE_MODEL_MOVE', actor_unit_id: unit, payload: { model_id: mid, dest: p, rotation: 0 } });
  actions.push({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: unit });
  return { actions, outcome: 'ok' };
}

const stateOf = (page: Page): Promise<any> => page.evaluate(() => structuredClone((window as any).__board.session.state));
const near = (a: any, b: { x: number; y: number } | number[], inches: number): boolean => {
  const bx = Array.isArray(b) ? b[0] : b.x;
  const by = Array.isArray(b) ? b[1] : b.y;
  return Math.hypot(Number(a.x) - bx, Number(a.y) - by) <= inches * 40;
};
const screen = (page: Page, x: number, y: number): Promise<{ x: number; y: number }> =>
  page.evaluate(([bx, by]: [number, number]) => {
    document.querySelector('#board svg')?.scrollIntoView({ block: 'center' });
    const svg = document.querySelector('#board svg') as SVGSVGElement;
    const q = new DOMPoint(bx, by).matrixTransform(svg.getScreenCTM()!);
    return { x: q.x, y: q.y };
  }, [x, y] as [number, number]);

for (const view of views) {
  const ctx = await browser.newContext(view === 'phone' ? { ...devices['iPhone 13'] } : { viewport: { width: 1100, height: 860 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const tag = view === 'phone' ? '-phone' : '';

  // 1. the Inceptor under the caption
  {
    const d = dump('inceptor-caption-seq76');
    const unit = String(d.aiAction.actor_unit_id);
    await boardAt(page, d, true);
    const m2 = d.before.state.units[unit].models.find((m: any) => m.id === 'm2').position;
    const p = await screen(page, m2.x, m2.y);
    const hit = await page.evaluate(([x, y]: [number, number]) => {
      const e = document.elementFromPoint(x, y);
      const g = e?.closest('g[data-model]');
      return { tag: e?.tagName.toLowerCase() ?? '', cls: e?.getAttribute('class') ?? '', model: g ? `${g.getAttribute('data-unit')}/${g.getAttribute('data-model')}` : '', capUnder: ((r) => !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)(document.querySelector('#board svg text.hud')?.getBoundingClientRect()) };
    }, [p.x, p.y] as [number, number]);
    check(hit.model === `${unit}/m2` && hit.capUnder, `${view} seq 76: the press at Inceptor m2 (0.9" from the top edge) hits m2, the caption drawn over it (${hit.capUnder}) lets it through (top: ${hit.tag}.${hit.cls} ${hit.model})`);
    const r = await perform(page, moveDecision(d.aiAction), await stateOf(page));
    await page.screenshot({ path: join(out, `inceptor-caption-moved${tag}.png`), fullPage: view === 'phone' });
    const s = await stateOf(page);
    const mv = s.phase_state?.movement?.active_moves?.[unit];
    const atDest = Object.entries<any>(d.aiAction._ai_model_destinations).every(([mid, q]) => near(s.units[unit].models.find((m: any) => m.id === mid).position, q, 1));
    check(r.done === true && !r.gap && mv?.completed === true && atDest, `${view} seq 76: the AI's Inceptor move made through the board (${r.what}${r.gap ? `; gap ${r.gap}` : ''}; move completed ${mv?.completed}, models within 1" of the AI's spots ${atDest})`);
  }

  // 2. the Repulsor: one drag from the state before the step
  {
    const d = dump('repulsor-seq87');
    const unit = String(d.aiAction.actor_unit_id);
    await boardAt(page, d, true);
    const r = await perform(page, moveDecision(d.aiAction), await stateOf(page));
    await page.screenshot({ path: join(out, `repulsor-moved${tag}.png`), fullPage: view === 'phone' });
    const s = await stateOf(page);
    const q = d.aiAction._ai_model_destinations.m1;
    check(r.done === true && !r.gap && s.phase_state?.movement?.active_moves?.[unit]?.completed === true && near(s.units[unit].models[0].position, q, 1), `${view} seq 87: the Repulsor's move is one drag on the board (${r.what}${r.gap ? `; gap ${r.gap}` : ''})`);
  }

  // 3. the Eliminators' Heroic Intervention, model by model
  {
    const d = dump('eliminators-hi-seq262');
    const a = d.aiAction;
    const unit = String(a.actor_unit_id);
    const paths = a.payload.per_model_paths as Record<string, number[][]>;
    await boardAt(page, d, false);
    await page.locator(`#hi-move button[data-ui="select"][data-unit="${unit}"]`).click();
    // the first model alone, Shift-dragged to the AI's spot: the live ghost is the drop's own verdict (its mates are
    // still at the start: the formation's coherency is the Confirm's)
    const from = await screen(page, paths.m1[0][0], paths.m1[0][1]);
    const to = await screen(page, paths.m1[1][0], paths.m1[1][1]);
    await page.mouse.move(from.x, from.y);
    await page.keyboard.down('Shift');
    await page.mouse.down();
    await page.keyboard.up('Shift');
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.waitForTimeout(150);
    const g1 = await page.evaluate(() => { const g = document.querySelector('#board svg g.ghost:not(.charge-stage)'); return { valid: g?.getAttribute('data-valid') ?? '', why: g?.querySelector('.ghost-reason')?.getAttribute('data-reason') ?? '' }; });
    await page.screenshot({ path: join(out, `hi-first-model-ghost${tag}.png`), fullPage: view === 'phone' });
    await page.mouse.up();
    check(g1.valid === 'true', `${view} seq 262: Eliminator m1 dragged alone 10.1" to the AI's spot — green ghost (was red: "Unit coherency broken") ${g1.why}`);
    // the third model onto its spot beside the two placed: the snap no longer pulls it onto them
    await page.evaluate(([u, p3]: [string, any]) => {
      const ui = (window as any).__board.ui;
      const m = (window as any).__board.session.state.units[u].models.find((x: any) => x.id === 'm3');
      ui.dragUnit(u, p3[1][0] - m.position.x, p3[1][1] - m.position.y, new Set([`${u}/m3`]));
    }, [unit, paths.m3] as [string, any]);
    const f2 = await screen(page, paths.m2[0][0], paths.m2[0][1]);
    const t2 = await screen(page, paths.m2[1][0], paths.m2[1][1]);
    await page.mouse.move(f2.x, f2.y);
    await page.keyboard.down('Shift');
    await page.mouse.down();
    await page.keyboard.up('Shift');
    await page.mouse.move(t2.x, t2.y, { steps: 8 });
    await page.waitForFunction(() => document.querySelector('#board svg g.ghost.charge-stage')?.hasAttribute('data-drop-valid') === true, undefined, { timeout: 3000 }).catch(() => undefined);
    const g3 = await page.evaluate(() => { const g = document.querySelector('#board svg g.ghost.charge-stage'); return { drop: g?.getAttribute('data-drop-valid') ?? '', why: g?.getAttribute('data-drop-reason') ?? '', placed: g?.getAttribute('data-placed') ?? '' }; });
    await page.screenshot({ path: join(out, `hi-third-model-ghost${tag}.png`), fullPage: view === 'phone' });
    await page.mouse.up();
    check(g3.drop === 'true', `${view} seq 262: Eliminator m2 dragged to the AI's spot beside m1 and m3 — the drop would place it (was red: the snap pulled it onto them) ${g3.why}`);
    const staged = await page.evaluate(() => { const cs = (window as any).__board.ui.chargeStage(); return cs ? { placed: cs.placed, valid: cs.verdict.valid, why: cs.verdict.reason } : null; });
    check(staged?.placed === 3 && staged.valid === true, `${view} seq 262: the three Eliminators placed at the AI's spots make a legal Heroic Intervention (${JSON.stringify(staged)})`);
    // the whole step again as the active human plays it (each model Shift-dragged, then Confirm Charge Moves)
    await boardAt(page, d, false);
    const r = await perform(page, { actions: [a], outcome: 'ok' } as any, await stateOf(page));
    await page.screenshot({ path: join(out, `hi-made${tag}.png`), fullPage: view === 'phone' });
    const s = await page.evaluate((u: string) => { const b = (window as any).__board; return { last: b.session.history.slice(-1).map((h: any) => h.action?.type), models: b.session.state.units[u].models.map((m: any) => [m.id, m.position]) }; }, unit);
    const atAi = s.models.every(([mid, pos]: [string, any]) => near(pos, paths[mid][1], 0.5));
    check(r.done === true && !r.gap && s.last.includes('APPLY_HEROIC_INTERVENTION_MOVE') && atAi, `${view} seq 262: the AI's Heroic Intervention made through the board (${r.what}${r.gap ? `; gap ${r.gap}` : ''}; last ${s.last.join(',')}; at the AI's spots ${atAi})`);
  }
  // 4. the Librarian's Smite – Focused Witchfire ([DEVASTATING WOUNDS]): the target click opens the board's Attacker
  // Choices card, which holds the ASSIGN_TARGET until answered (the active human now answers it with the defaults)
  {
    const d = dump('librarian-ability-choice-seq718');
    const unit = String(d.aiAction.actor_unit_id);
    await boardAt(page, d, false);
    const r = await perform(page, { actions: [d.aiAction], outcome: 'ok' } as any, await stateOf(page));
    await page.screenshot({ path: join(out, `librarian-smite-assigned${tag}.png`), fullPage: view === 'phone' });
    const h = await page.evaluate(() => (window as any).__board.session.history.map((x: any) => [x.action?.type, x.action?.payload?.weapon_id ?? '', x.action?.payload?.target_unit_id ?? '']));
    const assigned = h.some((x: string[]) => x[0] === 'ASSIGN_TARGET' && x[1] === 'smite___focused_witchfire_ranged' && x[2] === 'U_WARBIKERS_D');
    check(r.done === true && !r.gap && assigned && h.some((x: string[]) => x[0] === 'CONFIRM_TARGETS'), `${view} seq 718: ${unit}'s Smite – Focused Witchfire at Warbikers Delta through the board, Attacker Choices answered (${r.what}${r.gap ? `; gap ${r.gap}` : ''}; ${h.map((x: string[]) => x[0]).join(',')})`);
  }
  await ctx.close();
}

await browser.close();
await server.close();
console.log(`gap-repro: ${passes} passed, ${failures.length} failed; screenshots ${out}`);
if (failures.length > 0) {
  for (const f of failures) console.log(`  FAIL ${f}`);
  process.exit(1);
}
