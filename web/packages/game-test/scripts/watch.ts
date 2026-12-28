// The AI controls (Godot's AI speed, T7-36 / Main._setup_ai_speed_dropdown, and the web's Pause AI / Step) in
// web/apps/game, on desktop and a phone, in both modes that have an AI seat: one control set (#ai-controls:
// #ai-status, #ai-speed "AI: Fast / Normal / Slow / Step-by-step", #btn-ai-pause, #btn-ai-step) and the hotkeys
// (, = preset - 1, . = preset + 1, / cycles, Space continues step-by-step).
//
// Watch mode (Godot's AI-vs-AI): New game -> Mode "Watch AI vs AI" -> both seats are AI Web Workers (ai-worker.ts)
// on the local room. The player only watches: the board's session is a spectator (it sends nothing).
//   1. both AIs play (AI: Fast): the room's log has actions by P1 and P2 (roll-offs, deployment, ...);
//   2. Pause AI: no new action for 3 s, the status reads "AI paused", Step is enabled;
//   3. Step: exactly one more AI decision (by the seat the game waits on; a unit's move is one, sent as its many
//      actions: begin, each model, confirm), then paused again;
//   4. a board action from the watcher is refused (spectator), the room unchanged;
//   5. AI: Slow + Resume AI: the AIs play on;
//   5b. / (cycle) -> AI: Step-by-step: the AI waits ("AI paused — step-by-step", Continue ▶), nothing is sent;
//       Space lets the waiting AI take its next action, then it waits again; , -> AI: Slow: it plays on;
//   6. (desktop) AI1's API: __game.startWatch({ armies, deployment, seed, plans: { 1: <recon_stomps plan> }, speedMs })
//      starts a watch game from a setup; P1's AI logs "Set plan ..." and plays the plan's formations (its two
//      Deffkilla Wartrikes lead the Warbikers it names).
//
// vs AI (seat 2 is AI): 7. the same controls (AI: Normal by default); . . -> Step-by-step (. stops there), , -> Slow,
//   / -> Step-by-step; the human plays on until the AI acts: it then waits with Continue ▶ (Space); Space continues;
//   the dropdown picks AI: Fast and the wait is gone.
//
// Screenshots + report: web/test-results/game-test-watch/<viewport>/ (git-ignored).
//
//   node packages/game-test/scripts/watch.ts [--viewport desktop|phone|both] [--out DIR]

import { openTopbar, topbarClick, oldArmies, pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { GameDriver } from '../src/playwright.ts';
import type { PageLike } from '../src/playwright.ts';
import { startAppServer, WEB } from './host-server.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state dicts

const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const OUT = resolve(arg('out', join(WEB, 'test-results', 'game-test-watch')));
const VIEWPORTS = arg('viewport', 'both') === 'both' ? ['desktop', 'phone'] : [arg('viewport', 'desktop')];

type Page = PageLike & {
  goto(u: string): Promise<unknown>;
  click(selector: string, o?: { timeout?: number }): Promise<void>;
  selectOption(selector: string, v: string): Promise<unknown>;
  waitForSelector(selector: string, o?: { timeout?: number; state?: string }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  on(event: 'console', f: (m: { text(): string }) => void): void;
  keyboard: { press(key: string): Promise<void> };
  locator(selector: string): { first(): { count(): Promise<number>; click(o?: { timeout?: number }): Promise<void> } };
};
interface Browser {
  newContext(o?: unknown): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }>;
  close(): Promise<void>;
}
const pw = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<Browser> }; devices: { [name: string]: Record<string, unknown> } };
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await pw.chromium.launch(exe ? { executablePath: exe } : {});
const server = await startAppServer();
const CONTEXTS: { [name: string]: Record<string, unknown> } = { desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }, phone: { ...pw.devices['Pixel 7'] } };

const log = (s: string): void => {
  process.stdout.write(`${s}\n`);
};

/** The local room as the page sees it: seq, the actions per seat, the phase, the seat it waits on. */
const room = (page: Page): Promise<{ seq: number; by: { [p: string]: number }; phase: number; round: number; waitingOn: number; ended: boolean; last: string }> =>
  page.evaluate(() => {
    const p = (globalThis as unknown as { __game: Dict }).__game.play;
    const r = p?.local?.room;
    const log = (r?.log ?? []) as Dict[];
    const by: { [p: string]: number } = {};
    for (const e of log) by[String(e.by)] = (by[String(e.by)] ?? 0) + 1;
    const m = r?.state?.meta ?? {};
    const last = log.at(-1);
    return { seq: Number(r?.currentSeq ?? -1), by, phase: Number(m.phase ?? -1), round: Number(m.battle_round ?? 0), waitingOn: Number(p?.local?.waitingOn?.() ?? 0), ended: m.game_ended === true, last: last ? `P${last.by} ${String(last.action?.type ?? '')}` : '' };
  });
const status = (page: Page): Promise<{ status: string; text: string; seats: string; pause: string; step: string; stepDisabled: boolean; speed: string; speedText: string; options: string[] }> =>
  page.evaluate(() => {
    const el = document.querySelector('#ai-status') as HTMLElement | null;
    const ais = ((globalThis as unknown as { __game: Dict }).__game.play?.ais ?? new Map()) as Map<number, Dict>;
    const seats = [...ais.entries()].map(([p, a]) => `P${p} ${a.status?.status}${a.status?.stepWaiting ? ' (step wait)' : ''} steps ${a.status?.steps} last ${a.status?.lastActions}`).join(', ');
    const sel = document.querySelector('#ai-speed') as HTMLSelectElement | null;
    const stepBtn = document.querySelector('#btn-ai-step') as HTMLButtonElement | null;
    return {
      status: el?.dataset.status ?? '',
      text: el?.textContent ?? '',
      seats,
      pause: document.querySelector('#btn-ai-pause')?.textContent ?? '',
      step: stepBtn?.textContent ?? '',
      stepDisabled: stepBtn?.disabled ?? true,
      speed: sel?.value ?? '',
      speedText: sel?.selectedOptions[0]?.textContent ?? '',
      options: [...(sel?.options ?? [])].map((o) => o.textContent ?? ''),
    };
  });
/** The AI decisions taken so far, both seats (status().seats). */
const stepsOf = (seats: string): number => [...seats.matchAll(/ steps (\d+)/g)].reduce((n, m) => n + Number(m[1]), 0);
/** Godot's hotkeys go to the page, not a form field (the select keeps no focus after a pick). */
const key = async (page: Page, k: string): Promise<void> => {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.keyboard.press(k);
  await page.waitForTimeout(150);
};
/** e2e/run.ts advance(): the human's next button (formations, END_*, a room decision, decline, CONFIRM_*, DECLINE_*). */
async function advance(page: Page): Promise<boolean> {
  for (const sel of ['button[data-action-type="CONFIRM_FORMATIONS"]', '.uk-hud-prompt [data-uk-submit="assign"]', '#phase-actions button[data-action-type^="END_"]:not([disabled])', '.decision.room button[data-ui="room-decide"]', '#decline-window', 'button[data-action-type^="CONFIRM_"]:not([disabled])', 'button[data-action-type^="DECLINE_"]:not([disabled])']) {
    const b = page.locator(sel).first();
    if (await b.count()) {
      // a phone's prompt panel scrolls inside itself: when the pointer click cannot reach the button, a DOM click
      await b.click({ timeout: 3000 }).catch(() => page.evaluate((q: string) => (document.querySelector(q) as HTMLElement | null)?.click(), sel));
      return true;
    }
  }
  return false;
}

const results: Dict[] = [];
try {
  for (const vp of VIEWPORTS) {
    const out = join(OUT, vp);
    mkdirSync(out, { recursive: true });
    const r: Dict = { viewport: vp, status: 'fail', steps: [], screenshots: [] };
    const ctx = await oldArmies(pinned(browser.newContext(CONTEXTS[vp])));
    const bad: string[] = [];
    try {
      const page = await ctx.newPage();
      // the app's log keeps its last 400 lines; the plan line is caught from the console as it is written
      const planLines: string[] = [];
      page.on('console', (m) => {
        const t = m.text();
        if (/Set plan/.test(t)) planLines.push(t);
      });
      const d = new GameDriver(page);
      const step = (s: string): void => {
        r.steps.push(s);
        log(`[${vp}] ${s}`);
      };
      const shot = async (label: string): Promise<void> => {
        r.screenshots.push(await d.screenshot(join(out, `${String(r.screenshots.length + 1).padStart(2, '0')}_${label}.png`)));
      };
      const until = async (what: string, f: () => Promise<boolean>, ms: number): Promise<boolean> => {
        const t0 = Date.now();
        while (Date.now() - t0 < ms) {
          if (await f()) return true;
          await page.waitForTimeout(250);
        }
        bad.push(`timed out: ${what}`);
        return false;
      };
      await page.goto(server.url);
      await page.click('#btn-new');
      await page.waitForSelector('#btn-start', { timeout: 60_000 });
      const modes = await page.evaluate(() => [...document.querySelectorAll('#mode option')].map((o) => `${(o as HTMLOptionElement).value}=${o.textContent}`));
      step(`modes: ${modes.join(' | ')}`);
      if (!modes.some((m) => m.startsWith('watch='))) throw new Error('no watch mode in the New game form');
      await page.selectOption('#mode', 'watch');
      await page.click('#btn-start');
      await page.waitForSelector('#game #board-host svg', { timeout: 120_000 });
      await d.ready();
      const marker = await d.mark('watch mode');
      step(`game: ${await page.evaluate(() => document.querySelector('#presence')?.textContent ?? '')}; surrender button ${await page.evaluate(() => document.querySelector('#btn-surrender') !== null)}`);
      // 1. both AIs play (Fast)
      const s0 = await status(page);
      step(`controls: speed "${s0.speedText}" (${s0.options.join(' | ')}), "${s0.pause}", "${s0.step}"`);
      if (s0.options.join('|') !== 'AI: Fast|AI: Normal|AI: Slow|AI: Step-by-step' || s0.speedText !== 'AI: Normal') bad.push(`watch: the speed dropdown ${JSON.stringify(s0.options)} / ${s0.speedText}`);
      await openTopbar(page, '#ai-speed');
      await page.selectOption('#ai-speed', '0');
      await until('actions by both P1 and P2', async () => {
        const v = await room(page);
        return (v.by['1'] ?? 0) > 0 && (v.by['2'] ?? 0) > 0 && v.seq >= 8;
      }, 240_000);
      const v1 = await room(page);
      step(`both AIs play: seq ${v1.seq}, actions ${JSON.stringify(v1.by)}, phase ${v1.phase}, last ${v1.last}; status "${(await status(page)).text}"`);
      await shot('playing');
      // 2. Pause
      await topbarClick(page, '#btn-ai-pause');
      await until('paused', async () => (await status(page)).status === 'paused', 30_000);
      await page.waitForTimeout(1500); // an action in flight lands
      const p0 = await room(page);
      await page.waitForTimeout(3000);
      const p1 = await room(page);
      const sp = await status(page);
      step(`paused: seq ${p0.seq} -> ${p1.seq} over 3 s; status "${sp.text}" (${sp.seats}), button "${sp.pause}", Step ${sp.stepDisabled ? 'disabled' : 'enabled'}`);
      if (p1.seq !== p0.seq) bad.push(`paused but the room moved ${p0.seq} -> ${p1.seq}`);
      if (sp.pause !== 'Resume AI' || sp.stepDisabled || sp.text !== 'AI paused') bad.push(`paused controls: "${sp.text}", "${sp.pause}", Step disabled ${sp.stepDisabled}`);
      await shot('paused');
      // 3. Step: one action, then paused again
      const waited = p1.waitingOn;
      await topbarClick(page, '#btn-ai-step');
      await until('Step took an action', async () => (await room(page)).seq > p1.seq, 60_000);
      await page.waitForTimeout(3000);
      const s1 = await room(page);
      step(`step (game waited on P${waited}): seq ${p1.seq} -> ${s1.seq}, last ${s1.last}; status "${(await status(page)).text}" (${(await status(page)).seats})`);
      const settled = await room(page);
      await page.waitForTimeout(1500);
      const still = await room(page);
      const took = stepsOf((await status(page)).seats) - stepsOf(sp.seats);
      const others = Object.keys(s1.by).filter((p) => p !== '0' && p !== String(waited) && (s1.by[p] ?? 0) !== (p1.by[p] ?? 0));
      step(`Step: ${took} AI decision(s), ${s1.seq - p1.seq} action(s); the other seat ${others.length ? 'acted' : 'did nothing'}; then seq ${settled.seq} -> ${still.seq}`);
      if (took !== 1 || others.length > 0 || still.seq !== s1.seq) bad.push(`Step: ${took} AI decisions (want 1), other seats that acted [${others.join(',')}], seq ${p1.seq} -> ${s1.seq} -> ${still.seq}`);
      await shot('stepped');
      // 4. the watcher cannot play (spectator session)
      const refused = await page.evaluate(() => {
        const s = (globalThis as unknown as { __game: Dict }).__game.play?.mounted?.ui?.session;
        const st = s?.state?.meta ?? {};
        const out = s?.dispatch?.({ type: 'END_' + 'PHASE_PROBE', player: Number(st.active_player ?? 1) });
        return { spectator: s?.spectator === true, out };
      });
      await page.waitForTimeout(500);
      const s2 = await room(page);
      step(`watcher dispatch: spectator ${refused.spectator}, ${JSON.stringify(refused.out)}; seq ${s1.seq} -> ${s2.seq}`);
      if (!refused.spectator || refused.out?.success !== false || s2.seq !== s1.seq) bad.push('the watcher\'s session is not a spectator');
      // 5. Slow + Resume
      await openTopbar(page, '#ai-speed');
      await page.selectOption('#ai-speed', '2');
      await topbarClick(page, '#btn-ai-pause');
      await until('resumed and playing', async () => (await room(page)).seq >= s2.seq + 2, 120_000);
      const s3 = await room(page);
      step(`resumed (${(await status(page)).speedText}): seq ${s2.seq} -> ${s3.seq}, last ${s3.last}; status "${(await status(page)).text}"`);
      await shot('resumed_slow');
      // 5b. / cycles Slow -> Step-by-step: the AI waits for Continue (Space)
      await key(page, '/');
      const sb = await status(page);
      if (sb.speedText !== 'AI: Step-by-step') bad.push(`/ from Slow: "${sb.speedText}"`);
      await until('step-by-step waits', async () => (await status(page)).status === 'step_waiting', 60_000);
      await page.waitForTimeout(1500);
      const w0 = await room(page);
      await page.waitForTimeout(2500);
      const w1 = await room(page);
      const sw = await status(page);
      step(`step-by-step: "${sw.text}" (${sw.seats}), button "${sw.step}" ${sw.stepDisabled ? 'disabled' : 'enabled'}; seq ${w0.seq} -> ${w1.seq} over 2.5 s`);
      if (w1.seq !== w0.seq) bad.push(`step-by-step waits but the room moved ${w0.seq} -> ${w1.seq}`);
      if (!/^AI P\d paused — step-by-step$/.test(sw.text) || sw.step !== 'Continue ▶ (Space)' || sw.stepDisabled) bad.push(`step-by-step controls: "${sw.text}", "${sw.step}" disabled ${sw.stepDisabled}`);
      await shot('step_by_step_waiting');
      await key(page, ' ');
      await until('Space continued', async () => (await room(page)).seq > w1.seq, 60_000);
      await until('waits again (or the phase ended the sequence)', async () => (await status(page)).status === 'step_waiting' || (await room(page)).phase !== w1.phase, 60_000);
      const w2 = await room(page);
      step(`Space: seq ${w1.seq} -> ${w2.seq}, last ${w2.last}; "${(await status(page)).text}"`);
      // , -> Slow: no wait, the AIs play on
      await key(page, ',');
      const sl = await status(page);
      if (sl.speedText !== 'AI: Slow') bad.push(`, from Step-by-step: "${sl.speedText}"`);
      await until('Slow plays on', async () => (await room(page)).seq >= w2.seq + 2, 120_000);
      step(`, -> ${sl.speedText}: seq ${w2.seq} -> ${(await room(page)).seq}; "${(await status(page)).text}"`);
      // 6. AI1's watch API: a setup + a plan per seat
      if (vp === 'desktop') {
        const plan = (JSON.parse(readFileSync(join(WEB, 'packages/ai/src/data/generated/ai-data.json'), 'utf8')) as Dict).plans['orks_recon_stomps_hammer_anvil.json'] as Dict;
        const started = await page.evaluate(
          (p: Dict) => (globalThis as unknown as { __game: Dict }).__game.startWatch({ armies: { 1: 'recon_stomps', 2: 'adeptus_custodes' }, deployment: 'hammer_anvil', seed: 3, plans: { 1: p }, gameConfig: { player2_plan: 'none' }, speedMs: 0 }),
          plan,
        );
        step(`startWatch: room ${started.roomId}, problems ${JSON.stringify(started.problems)}; label "${await page.evaluate(() => document.querySelector('#game-label')?.textContent ?? '')}"`);
        await page.waitForSelector('#game #board-host svg', { timeout: 120_000 });
        // WatchSetup.gameConfig: merged into the game's meta.game_config (Main._apply_configured_plans reads player<N>_plan)
        const gc = await page.evaluate(() => (globalThis as unknown as { __game: Dict }).__game.play?.local?.room?.state?.meta?.game_config ?? {});
        step(`startWatch gameConfig: player2_plan ${JSON.stringify(gc.player2_plan)}, player1_type ${gc.player1_type}, player2_type ${gc.player2_type}`);
        if (gc.player2_plan !== 'none' || gc.player1_type !== 'AI' || gc.player2_type !== 'AI') bad.push(`startWatch gameConfig not in meta.game_config: ${JSON.stringify(gc)}`);
        const attachments = (plan.deployment as Dict).attachments as Array<{ bodyguard: string; character: string }>;
        const planView = (): Promise<{ setPlan: string; attached: string[]; phase: number; seq: number }> =>
          page.evaluate((att: Array<{ bodyguard: string; character: string }>) => {
            const g = (globalThis as unknown as { __game: Dict }).__game;
            const st = g.play?.local?.room?.state ?? {};
            return { setPlan: '', attached: att.filter((a) => st.units?.[a.character]?.attached_to === a.bodyguard).map((a) => `${a.character}->${a.bodyguard}`), phase: Number(st.meta?.phase ?? -1), seq: Number(g.play?.local?.room?.currentSeq ?? -1) };
          }, attachments);
        await until('the plan\'s attachments', async () => (await planView()).attached.length === attachments.length, 240_000);
        const pv = await planView();
        pv.setPlan = planLines.find((l) => /\[ai P1\]/.test(l)) ?? planLines.join(' | ');
        step(`plan: "${pv.setPlan.replace(/^.*Set plan/, 'Set plan')}"; attached ${pv.attached.join(', ') || 'none'} (phase ${pv.phase}, seq ${pv.seq})`);
        if (!/Set plan 'Orks — Recon Stomps on Hammer and Anvil' for player 1/.test(pv.setPlan)) bad.push('P1\'s AI did not log its plan');
        await shot('start_watch_plan');
      }
      // 7. vs AI: the same controls for the one AI seat
      await topbarClick(page, '#btn-menu');
      await page.click('#btn-new');
      await page.waitForSelector('#btn-start', { timeout: 60_000 });
      await page.selectOption('#mode', 'vs_ai');
      await page.click('#btn-start');
      await page.waitForSelector('#game #board-host svg', { timeout: 120_000 });
      await d.ready();
      const a0 = await status(page);
      step(`vs AI controls: "${a0.text}", speed "${a0.speedText}" (${a0.options.join(' | ')}), "${a0.pause}", "${a0.step}" ${a0.stepDisabled ? 'disabled' : 'enabled'}`);
      if (a0.options.length !== 4 || a0.speedText !== 'AI: Normal' || a0.pause !== 'Pause AI') bad.push(`vs AI controls: ${JSON.stringify(a0)}`);
      const seq: string[] = [];
      for (const k of ['.', '.', '.', ',', '/']) {
        await key(page, k);
        seq.push(`${k} ${(await status(page)).speedText}`);
      }
      step(`vs AI hotkeys: ${seq.join(', ')}`);
      if (seq.join('|') !== '. AI: Slow|. AI: Step-by-step|. AI: Step-by-step|, AI: Slow|/ AI: Step-by-step') bad.push(`vs AI hotkeys: ${seq.join(', ')}`);
      // the human plays on until the AI acts: step-by-step then waits for Continue
      let aiWaited = false;
      for (let i = 0; i < 240 && !aiWaited; i++) {
        const st = await status(page);
        if (st.status === 'step_waiting') {
          aiWaited = true;
          break;
        }
        if ((await room(page)).waitingOn === 1) await advance(page);
        await page.waitForTimeout(250);
      }
      const aw = await status(page);
      const ar = await room(page);
      step(`vs AI step-by-step: "${aw.text}", "${aw.step}" ${aw.stepDisabled ? 'disabled' : 'enabled'} (${aw.seats}); P2 actions ${ar.by['2'] ?? 0}, last ${ar.last}`);
      if (!aiWaited || aw.text !== 'AI paused — step-by-step' || aw.step !== 'Continue ▶ (Space)' || aw.stepDisabled || (ar.by['2'] ?? 0) < 1) bad.push(`vs AI step-by-step: ${JSON.stringify(aw)}`);
      await shot('vs_ai_step_by_step');
      await key(page, ' ');
      await until('vs AI: Space continued', async () => (await status(page)).status !== 'step_waiting' || (await room(page)).seq > ar.seq, 30_000);
      step(`vs AI Space: "${(await status(page)).text}", seq ${ar.seq} -> ${(await room(page)).seq}`);
      await openTopbar(page, '#ai-speed');
      await page.selectOption('#ai-speed', '0');
      // (the waiting seat hears of it, then the status line follows)
      await until('AI: Fast ends the wait', async () => (await status(page)).status !== 'step_waiting', 10_000);
      const af = await status(page);
      step(`vs AI dropdown: "${af.speedText}", "${af.text}"`);
      if (af.speedText !== 'AI: Fast' || af.status === 'step_waiting') bad.push(`vs AI dropdown Fast: ${JSON.stringify(af)}`);
      await shot('vs_ai_fast');
      // the New game form asks the relay for cloud armies (/api/armies, /api/game-player-id); the test host serves no
      // relay, so those two answer 502 — the menu's, not the game's (verify counts console errors from page load)
      const v = await d.verify({ sinceMarker: marker, allowErrors: [/^console\.error: Failed to load resource: the server responded with a status of 502 \(Bad Gateway\)$/] });
      r.verify = v.verdict;
      if (v.verdict !== 'PASS') bad.push(`verify: ${v.checks.filter((x) => !x.ok).map((x) => `${x.name}: ${x.detail}`).join(' | ')}`);
    } catch (e) {
      bad.push(e instanceof Error ? e.message : String(e));
    } finally {
      await ctx.close();
    }
    r.problems = bad;
    r.status = bad.length === 0 ? 'pass' : 'fail';
    writeFileSync(join(out, 'report.json'), JSON.stringify(r, null, 2));
    results.push(r);
    log(`[${vp}] ${r.status.toUpperCase()}${bad.length ? ` — ${bad.join('; ')}` : ''}`);
  }
} finally {
  await server.close();
  await browser.close();
}
writeFileSync(join(OUT, 'report.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => r.status !== 'pass');
log(`\n${results.length - failed.length}/${results.length} passed; output ${OUT}`);
if (failed.length > 0) process.exitCode = 1;
