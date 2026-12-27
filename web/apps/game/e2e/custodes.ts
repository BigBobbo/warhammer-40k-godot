// Adeptus Custodes vs the Orks AI in the game app, end to end (Playwright, desktop + phone),
// against the production build (vite build + preview at /game/): New game (vs AI, P1
// adeptus_custodes = Guardians of the Throne, P2 orks), then the human seat plays its army
// through real clicks on the board and the @w40k/ui-kit prompt panel for one full battle
// round (both players' turns) while AI4's seat plays the Orks in the page:
//   Formations confirm, deployment by pointer placement (engine-validated), roll-offs,
//   a Custodes ABILITY prompt   Sword of the Throne (phase_start: the Blade Champion's mark),
//   a KA'TAH choice             a Martial Ka'tah stance from its window (e.g. CONSERVAI, SALVUS, DACATARAI),
//   a Custodes STRATAGEM        a Guardians of the Throne card from its window (e.g. PRIME TARGET at
//                               unit_selected_to_shoot after a SELECT_SHOOTER click),
//   every other window / decision declined or ended through its button,
// until battle round 2 begins (or, if the AI has not shot at a Custodes unit yet, until it does, at most round 3). Each of the three is screenshotted after its click and checked
// against the engine state (the action recorded, the flag / CP spent).
// Screenshots: web/test-results/game-custodes/*.png.   Run (from web/): node apps/game/e2e/custodes.ts [--device desktop|phone]
//
// Defaults until the vs-AI blockers found by this e2e are fixed (2026-12-23, routed to their owners):
//   P2_ARMY=tutorial_orks (not orks: every list with Ghazghkull loops the AI's CONFIRM_FORMATIONS, "Ghazghkull Thraka
//   has Supreme Commander and must be your Warlord" — AI4), SEED=23 (P1 wins both roll-offs: when the AI seat
//   wins one the game waits forever — ai/driver/gates.ts suppressedForRollOff with a human seat — AI4 / Y1).
// Needs (board, Z2): faction stratagems loaded by buildNewGame, playerTypes (P2 'AI' in vs AI: the
// Scoring phase holds the card action only for a human), BoardUI.run answering an open room decision
// with session.decide (A Tempting Target), the trial's fixed seed (the last DEPLOY_UNIT preview).
// SEED / P2_ARMY / STUCK (iterations without progress) / SKIP_BUILD=1 override.
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pressEndPhase } from './end-phase.ts';

type Page = any;
const here = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(here, '..');
const web = resolve(app, '../..');
const out = join(web, 'test-results', 'game-custodes');
mkdirSync(out, { recursive: true });
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string }> = [];
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};

const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
const outDir = join(web, '.build', 'game-e2e-custodes');
const configFile = join(app, 'vite.config.mjs');
process.env.VITE_W40K_TEST_HOOK = '1'; // a test build: main.ts installs window.__game (release builds leave it out)
if (process.env.SKIP_BUILD !== '1') await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const srv = await preview({ configFile, logLevel: 'warn', build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const base = srv.resolvedUrls.local[0].replace(/\/$/, '') + (srv.resolvedUrls.local[0].endsWith('/game/') ? '' : '/game');
say(`app ${base}/`);

const { chromium, devices } = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<any> }; devices: { [k: string]: any } };
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

const PH = { FORMATIONS: 0, DEPLOYMENT: 1, COMMAND: 6, MOVEMENT: 7, SHOOTING: 8, CHARGE: 9, FIGHT: 10 } as const;

/** The game's state as the human seat's board session sees it. */
async function info(page: Page): Promise<any> {
  return page.evaluate(() => {
    const g = (window as any).__game;
    const ui = g?.play?.mounted?.ui;
    const st = ui?.session?.state;
    const w = st?.phase_state?.base?._window_pending;
    const prompt = document.querySelector('.uk-hud-prompt .uk-prompt');
    return {
      round: Number(st?.meta?.battle_round ?? 0),
      phase: Number(st?.meta?.phase ?? -1),
      active: Number(st?.meta?.active_player ?? 0),
      cp1: Number(st?.players?.['1']?.cp ?? 0),
      turn: (document.getElementById('turn-info')?.textContent ?? '').trim(),
      mine: /your move/.test(document.getElementById('turn-info')?.textContent ?? ''),
      over: !!document.getElementById('game-over'),
      window: w && Object.keys(w).length ? { id: String(w.window_id), player: Number(w.player), offers: (w.offers ?? []).map((o: any) => String(o.stratagem_id)) } : null,
      prompt: prompt && !prompt.classList.contains('uk-theirs') ? { dialog: prompt.getAttribute('data-uk-dialog'), title: prompt.querySelector('h3')?.textContent ?? '', groups: [...prompt.querySelectorAll('fieldset.uk-opt-group legend')].map((l) => l.textContent ?? ''), hasDecline: !!prompt.querySelector('.uk-prompt-foot button') } : null,
      deploy: (ui?.available?.().actions ?? []).find((a: any) => a.type === 'DEPLOY_UNIT')?.unit_id ?? '',
      history: ui?.session?.history?.length ?? 0,
    };
  });
}
const lastAction = (page: Page): Promise<any> => page.evaluate(() => { const h = (window as any).__game.play.mounted.ui.session.history; return h.length ? h[h.length - 1].recorded ?? h[h.length - 1].action : null; });
const historyLength = (page: Page): Promise<number> => page.evaluate(() => (window as any).__game.play.mounted.ui.session.history.length as number);
/** The session's actions from history index `from` on (oldest first). */
const actionsSince = (page: Page, from: number): Promise<any[]> => page.evaluate((i: number) => (window as any).__game.play.mounted.ui.session.history.slice(i).map((h: any) => h.recorded ?? h.action), from);

/** Click the first option button of the prompt group whose legend matches `re`; returns the legend. */
async function clickGroup(page: Page, re: RegExp): Promise<string> {
  const groups = page.locator('.uk-hud-prompt .uk-prompt fieldset.uk-opt-group');
  const n = await groups.count();
  for (let i = 0; i < n; i++) {
    const legend = String(await groups.nth(i).locator('legend').textContent());
    if (!re.test(legend)) continue;
    await groups.nth(i).locator('button').first().click();
    return legend;
  }
  return '';
}

/** The board's phase-moving buttons (as e2e/run.ts advance): confirm / end / decline, in order. */
async function advance(page: Page): Promise<string> {
  for (const sel of ['button[data-action-type="CONFIRM_FORMATIONS"]', 'button[data-action-type^="ROLL_OFF"]:not([disabled])', 'button[data-action-type="CHOOSE_DEPLOYMENT"]:not([disabled])', 'button[data-action-type="CONFIRM_FIRST_TURN"]:not([disabled])', 'button[data-action-type="SKIP_SCOUT_MOVE"]:not([disabled])', 'END', '.decision.room button[data-ui="room-decide"]', '#decline-window', 'button[data-action-type^="CONFIRM_"]:not([disabled])', 'button[data-action-type^="DECLINE_"]:not([disabled])', '#phase-actions button:not([disabled])']) {
    // END_*: the ui-kit phase bar's End (and its End-Phase gate), not a board button (end-phase.ts).
    if (sel === 'END') {
      const label = await pressEndPhase(page);
      if (label !== '') return label;
      continue;
    }
    const b = page.locator(`#board-host ${sel}`).first();
    if (await b.count()) {
      const t = (await b.getAttribute('data-action-type')) ?? sel;
      await b.click({ timeout: 3000 }).catch(() => undefined);
      return t;
    }
  }
  return '';
}

/** Deploy the next unit by pointer placement inside P1's zone (the board's ghost must be green). */
async function deployOne(page: Page, unitId: string): Promise<boolean> {
  const btn = page.locator(`#board-host #offboard-units button[data-unit="${unitId}"]`);
  if (!(await btn.count())) return false;
  await btn.click();
  const spot = await page.evaluate((u: string) => {
    const ui = (window as any).__game.play.mounted.ui;
    const st = ui.session.state;
    const poly = st.board.deployment_zones.find((z: any) => z.player === st.units[u].owner).poly;
    const inside = (x: number, y: number): boolean => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b = poly[j]; if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c; } return c; };
    ui.startPlacing(u);
    try {
      for (let y = 2; y < 58; y += 1.5) for (let x = 2; x < 42; x += 1.5) if (inside(x, y) && ui.placementVerdict(x * 40, y * 40).valid) return { x: x * 40, y: y * 40 };
    } catch (e) {
      return { err: `${u}: ${String((e as Error).stack ?? e).split('\n').slice(0, 8).join(' | ')}` };
    }
    return null;
  }, unitId);
  if (spot && 'err' in spot) throw new Error(`placementVerdict threw for ${spot.err}`);
  if (!spot) {
    const r = page.locator('#board-host #deploy button[data-action-type="PLACE_IN_RESERVES"]').first();
    if (await r.count()) await r.click();
    return true;
  }
  // the whole unit at the legal spot in one go (BoardUI.placeAt): the board sets a unit up model by model (Deploy
  // Formation: Single, Godot's DeploymentController), which z3-deploy-per-model.ts covers; this game only needs it down
  await page.evaluate(([bx, by]: [number, number]) => (window as any).__game.play.mounted.ui.placeAt(bx, by), [spot.x, spot.y] as [number, number]);
  return true;
}

/** A real click (tap on touch devices) on the unit's first alive model on the board. */
async function tapUnit(page: Page, unitId: string): Promise<void> {
  const p = await page.evaluate((u: string) => {
    const st = (window as any).__game.play.mounted.ui.session.state;
    const m = (st.units[u]?.models ?? []).find((q: any) => q.alive !== false && q.position);
    if (!m) return null;
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    svg.scrollIntoView({ block: 'center' });
    const q = new DOMPoint(m.position.x, m.position.y).matrixTransform(svg.getScreenCTM()!);
    return { x: q.x, y: q.y };
  }, unitId);
  if (!p) return;
  if (await page.evaluate(() => 'ontouchstart' in window)) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
}

async function play(device: object, SFX: string): Promise<void> {
  const ctx = await pinned(browser.newContext(device));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(String(e)));
  page.on('console', (m: any) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
  const shot = (name: string): Promise<unknown> => page.screenshot({ path: join(out, `${name}${SFX}.png`) });
  const done = { ability: '', katah: '', stratagem: '', reactive: '', aiRing: '' };
  try {
    await page.goto(`${base}/`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.click('#btn-new');
    await page.waitForSelector('#btn-start', { timeout: 60000 });
    await page.selectOption('#mode', 'vs_ai');
    await page.selectOption('#p1-army', 'adeptus_custodes');
    await page.selectOption('#p2-army', process.env.P2_ARMY ?? 'tutorial_orks');
    await page.fill('#seed', process.env.SEED ?? '23');
    await page.click('#btn-start');
    await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
    check(true, 'vs AI game started: Custodes (P1, human) vs Orks (P2, AI)');
    say(`stratagem_manager at start: ${JSON.stringify(await page.evaluate(() => (window as any).__game.play.mounted.ui.session.state.stratagem_manager ?? null)).slice(0, 400)}`);
    let shotDeploy = false;
    const triedShooters = new Set<string>();
    let lastSig = '';
    let stuck = 0;
    for (let step = 0; step < 900; step++) {
      const s = await info(page);
      if (s.over) { check(false, `game over before round 2 (${s.turn})`); break; }
      // Round 2 begun; when the AI has not yet shot at a Custodes unit (no reactive prompt), play on until it does
      // (at most until round 3 begins). AI4-DISEMBARK-WHOLLY: with a legal Gretchin disembark in R1 the Battlewagon
      // advances off its objective rather than shooting, so the first AI SHOOT comes in round 2.
      if (s.round >= 2 && s.phase === PH.COMMAND && (done.reactive || s.round >= 3)) break;
      // Z3 parity #10: during the AI seat's turn the board rings the unit the AI acts with (AIUnitHighlight; the app sets
      // BoardUI.aiSeats) — the board element's data-ai-highlight is "<unit>:<colour>" while it shows
      if (!done.aiRing && s.active === 2 && s.phase >= PH.COMMAND) {
        const ring = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-ai-highlight]')].map((e) => e.dataset.aiHighlight ?? '').find((v) => v !== '') ?? '');
        if (ring) {
          done.aiRing = `${ring} (R${s.round} ph${s.phase})`;
          await shot('custodes-6-ai-ring');
        }
      }
      const sig = `${s.round}/${s.phase}/${s.active}/${s.history}/${s.window?.id ?? ''}/${s.prompt?.title ?? ''}`;
      if (sig === lastSig) stuck++;
      else { stuck = 0; lastSig = sig; if (step % 1 === 0) say(`R${s.round} ph${s.phase} P${s.active} h${s.history} ${s.mine ? 'MINE' : 'wait'} win=${s.window ? `${s.window.id}/P${s.window.player}:${s.window.offers.join(',')}` : '-'} prompt=${s.prompt ? `${s.prompt.title} [${s.prompt.groups.join(' | ')}]` : '-'}`); }
      if (stuck > Number(process.env.STUCK ?? 120)) {
        const btns = await page.evaluate(() => [...document.querySelectorAll('button')].filter((b) => (b as HTMLElement).offsetParent !== null).map((b) => `${(b as HTMLElement).dataset.actionType ?? ''}|${(b.textContent ?? '').trim().slice(0, 40)}|${b.closest('[id]')?.id ?? ''}`).slice(0, 40));
        say(`visible buttons: ${btns.join(' ; ')}`);
        const pr = await page.evaluate(() => { const el = document.querySelector('.uk-hud-prompt .uk-prompt'); const ui = (window as any).__game.play.mounted.ui; return { html: el?.outerHTML.slice(0, 900) ?? '', rej: ui.session.lastRejection ?? null, decisions: (ui.session.openDecisions?.() ?? []).map((d: any) => `${d.kind}/P${d.player}`), lines: ((window as any).__game.lines ?? []).filter((l: string) => /reject|refus|invalid|Tempting/i.test(l)).slice(-8) }; });
        say(`prompt: ${JSON.stringify(pr).slice(0, 2500)}`);
        const ai = await page.evaluate(() => { const g = (window as any).__game; const seat = g?.play?.ai; return { tail: (g?.lines ?? []).filter((l: string) => /\[ai\]/.test(l)).slice(-25), lines: (g?.lines ?? []).filter((l: string) => /threw|fail|error|AiSeat|NotPorted|Action failed/i.test(l)).slice(-12), fallbacks: seat?.fallbacks, steps: seat?.steps, outcome: seat?.lastOutcome, waitingOn: g?.play?.local?.room?.waitingOn?.() }; });
        say(`AI seat: ${JSON.stringify(ai, null, 1).slice(0, 3000)}`);
        const av = await page.evaluate(() => { const ui = (window as any).__game.play.mounted.ui; const st = ui.session.state; return { avail: ui.available().actions.map((a: any) => `${a.type}/P${a.player ?? '?'}`).slice(0, 12), meta: st.meta, ro: JSON.stringify(st.phase_state ?? {}).slice(0, 600) }; });
        say(`engine: ${JSON.stringify(av).slice(0, 1500)}`);
        check(false, `no progress at ${sig} (${s.turn})`);
        await shot('stuck');
        break;
      }
      if (!s.mine) { await page.waitForTimeout(250); continue; }
      // a prompt for the human seat: the three Custodes moves under test, else decline / first option
      if (s.prompt) {
        const legends = s.prompt.groups.join(' | ');
        if (!done.ability && /Sword of the Throne/i.test(legends)) {
          const cp = s.cp1;
          await shot('custodes-1a-ability-prompt-sword-of-the-throne');
          done.ability = await clickGroup(page, /Sword of the Throne/i);
          await page.waitForTimeout(400);
          const a = await lastAction(page);
          check(a?.type === 'USE_WINDOW_STRATAGEM' && String(a?.stratagem_id).includes('sword_of_the_throne') && !!a?.context?.secondary_id, `ABILITY prompt: Sword of the Throne used from the prompt (${JSON.stringify(a).slice(0, 160)}; CP ${cp} -> ${(await info(page)).cp1})`);
          await shot('custodes-1b-ability-used');
          continue;
        }
        if (!done.katah && /CONSERVAI|CALISTUS|SALVUS|DACATARAI|KAPTARIS|RENDAX/.test(legends)) {
          await shot('custodes-2a-katah-prompt');
          done.katah = await clickGroup(page, /CONSERVAI|CALISTUS|SALVUS|DACATARAI|KAPTARIS|RENDAX/);
          await page.waitForTimeout(400);
          const a = await lastAction(page);
          const flags = await page.evaluate((t: string) => { const u = (window as any).__game.play.mounted.ui.session.state.units[t]; return Object.keys(u?.flags ?? {}).filter((k) => k.startsWith('cus11e_katah_')).join(','); }, String(a?.target_unit_id ?? ''));
          check(a?.type === 'USE_WINDOW_STRATAGEM' && String(a?.stratagem_id).startsWith('cus11e_katah_') && flags.length > 0, `KA'TAH choice from the prompt: ${done.katah} (${a?.stratagem_id} on ${a?.target_unit_id}; flags ${flags})`);
          await shot('custodes-2b-katah-chosen');
          continue;
        }
        const strat = s.window?.offers?.find((o: string) => o.startsWith('faction_ac_')) ?? '';
        if (!done.stratagem && strat && s.cp1 >= 1) {
          const cp = s.cp1;
          const legend = await page.evaluate((sid: string) => { const st = (window as any).__game.play.mounted.ui.session.state; const o = st.phase_state.base._window_pending.offers.find((x: any) => x.stratagem_id === sid); return String(o?.name ?? ''); }, strat);
          await shot('custodes-3a-stratagem-prompt');
          done.stratagem = await clickGroup(page, new RegExp(legend.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
          await page.waitForTimeout(400);
          const a = await lastAction(page);
          const cp2 = (await info(page)).cp1;
          check(a?.type === 'USE_WINDOW_STRATAGEM' && String(a?.stratagem_id) === strat && cp2 < cp, `STRATAGEM from the prompt: ${done.stratagem} (${strat} on ${a?.target_unit_id}; CP ${cp} -> ${cp2})`);
          await shot('custodes-3b-stratagem-used');
          continue;
        }
        // Z4-2: the AI's SHOOT at a Custodes unit: the defender's reactive StratagemDialog on the human's screen
        // (ui-kit reactivePending, from the room's open reactive_stratagem decision; no SHOOT result on this seat)
        if (!done.reactive && /Reactive Stratagems/i.test(s.prompt.title)) {
          await shot('custodes-5a-reactive-prompt');
          const title = s.prompt.title;
          const decline = page.locator('.uk-hud-prompt .uk-prompt .uk-prompt-foot button').first();
          const h0 = await historyLength(page);
          if (await decline.count()) await decline.click().catch(() => undefined);
          await page.waitForTimeout(400);
          // the answer among the actions since the click: the AI's turn goes on at once (SKIP_CHARGE ... END_SCORING can
          // all land inside the wait), so the newest action is often the AI's, not the defender's answer
          const a = (await actionsSince(page, h0)).find((x) => /^(DECLINE|USE)_REACTIVE_STRATAGEM$/.test(String(x?.type))) ?? await lastAction(page);
          done.reactive = `${title} -> ${String(a?.type)}`;
          check(a?.type === 'DECLINE_REACTIVE_STRATAGEM' || a?.type === 'USE_REACTIVE_STRATAGEM', `defender's reactive stratagem prompt after the AI's SHOOT: "${title}" (groups ${legends}), answered ${String(a?.type)}`);
          continue;
        }
        const dec = page.locator('.uk-hud-prompt .uk-prompt .uk-prompt-foot button').first();
        if (await dec.count()) await dec.click().catch(() => undefined);
        else await page.locator('.uk-hud-prompt .uk-prompt button:not([disabled])').first().click().catch(() => undefined);
        await page.waitForTimeout(150);
        continue;
      }
      if (s.phase === PH.DEPLOYMENT && s.deploy) {
        await deployOne(page, s.deploy);
        if (!shotDeploy) { await shot('custodes-0-deployment'); shotDeploy = true; }
        continue;
      }
      // Shooting, own turn: select a Custodes shooter (its unit_selected_to_shoot window: PRIME TARGET / SALVUS)
      if (s.phase === PH.SHOOTING && s.active === 1 && (!done.stratagem || !done.katah)) {
        const sel = page.locator('#board-host button[data-action-type="SELECT_SHOOTER"]:not([disabled])');
        let clicked = false;
        for (let i = 0; i < (await sel.count()) && !clicked; i++) {
          const u = (await sel.nth(i).getAttribute('data-unit')) ?? (await sel.nth(i).textContent()) ?? String(i);
          if (triedShooters.has(u)) continue;
          triedShooters.add(u);
          await sel.nth(i).click();
          clicked = true;
        }
        if (clicked) { await page.waitForTimeout(250); continue; }
      }
      const pressed = await advance(page);
      if (pressed) { await page.waitForTimeout(120); continue; }
      // only unit actions offered (Scout skips, ...): tap the unit on the board, then its SKIP_ / END_ button
      const ua = await page.evaluate(() => { const a = (window as any).__game.play.mounted.ui.available().actions.find((x: any) => /^(SKIP_|END_|DECLINE_)/.test(String(x.type)) && (x.unit_id || x.actor_unit_id)); return a ? { type: String(a.type), unit: String(a.unit_id ?? a.actor_unit_id) } : null; });
      if (ua) {
        await tapUnit(page, ua.unit);
        const b = page.locator(`#board-host button[data-action-type="${ua.type}"]`).first();
        if (await b.count()) await b.click().catch(() => undefined);
        await page.waitForTimeout(150);
        continue;
      }
      await page.waitForTimeout(250);
    }
    const s = await info(page);
    check(s.round >= 2, `one full battle round played (now ${s.turn})`);
    await shot('custodes-4-round-2');
    check(!!done.ability, `a Custodes ability prompt was answered (${done.ability || 'none offered'})`);
    check(!!done.katah, `a ka'tah was chosen (${done.katah || 'none offered'})`);
    check(!!done.stratagem, `a Custodes stratagem was used (${done.stratagem || 'none offered'})`);
    check(!!done.reactive, `the defender's reactive stratagem prompt was shown and answered (${done.reactive || 'never shown'})`);
    check(!!done.aiRing, `during the AI's turn the board rings the AI's acting unit (${done.aiRing || 'never shown'})`);
  } catch (e) {
    check(false, `e2e threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    await shot('threw').catch(() => undefined);
  } finally {
    const lines = await page.evaluate(() => ((window as any).__game?.lines ?? []).slice(-20).join('\n')).catch(() => '?');
    say(`app log tail:\n${lines}`);
    check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 4).join(' | ')}` : ''}`);
    await ctx.close();
  }
}

try {
  const which = arg('device', 'both');
  if (which !== 'phone') { say('--- desktop'); await play({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 }, ''); }
  if (which !== 'desktop') { say('--- phone (iPhone 13)'); await play({ ...devices['iPhone 13'] }, '-phone'); }
} finally {
  await browser.close();
  await srv.close();
  const failed = results.filter((r) => !r.ok);
  say(`${results.length - failed.length}/${results.length} passed; screenshots in ${out}`);
  process.exit(failed.length === 0 ? 0 : 1);
}
