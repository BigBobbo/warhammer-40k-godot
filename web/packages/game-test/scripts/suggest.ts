// The AI suggestion (Godot: K / "AI Suggestion" -> Main._on_ai_suggestion_pressed -> AIPlayer.request_suggestion,
// AISuggestionOverlay + AISuggestionBreakdownPanel; ported to @w40k/board suggest.ts) in web/apps/game, on desktop
// and a phone. apps/game mounts BoardUI with aiData (ui/mount.ts), so the Controls panel has "Suggest (K)".
// The player asks (desktop: the K key; phone: the Controls tab's button), the card shows what the AI would do and
// the board draws its overlay, nothing is dispatched; Accept carries it out; ✕ closes the card.
// Fixture ork11e_enh_dread_shoot (Orks, P1 active, R2), hot-seat, AI off:
//
//   movement   Movement phase: the suggestion, then Accept (the history grows by the suggested action);
//   shooting   Shooting phase: the suggestion and its overlay, then ✕;
//   shooting_accept  Shooting phase: Accept (the suggested SHOOT is in the history).
//
// Each case: screenshots of the card and the effect; verify() at the end (no error lines, no console / page
// errors). Report + screenshots: web/test-results/game-test-suggest/<viewport>/ (git-ignored).
//
//   node packages/game-test/scripts/suggest.ts [--viewport desktop|phone|both] [--out DIR]

import { pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { GameDriver } from '../src/playwright.ts';
import type { PageLike } from '../src/playwright.ts';
import { startAppServer, WEB } from './host-server.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state dicts

const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const OUT = resolve(arg('out', join(WEB, 'test-results', 'game-test-suggest')));
const VIEWPORTS = arg('viewport', 'both') === 'both' ? ['desktop', 'phone'] : [arg('viewport', 'desktop')];

interface Case {
  id: string;
  phase: number;
  /** Press Accept and expect the history to grow; else close with ✕. */
  accept: boolean;
}
const CASES: Case[] = [
  { id: 'movement', phase: 7, accept: true },
  { id: 'shooting', phase: 8, accept: false },
  { id: 'shooting_accept', phase: 8, accept: true },
];

type Page = PageLike & {
  goto(u: string): Promise<unknown>;
  route(url: string, h: (r: { fulfill(o: { status: number; contentType: string; body: string }): Promise<void> }) => unknown): Promise<void>;
  click(selector: string, o?: { timeout?: number }): Promise<void>;
  waitForSelector(selector: string, o?: { timeout?: number; state?: string }): Promise<unknown>;
  keyboard: { press(key: string): Promise<void> };
  mouse: { click(x: number, y: number): Promise<void> };
  locator(sel: string): { first(): { isVisible(): Promise<boolean>; isEnabled(): Promise<boolean>; click(o?: { timeout?: number }): Promise<void>; scrollIntoViewIfNeeded(): Promise<void> } };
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
const historyLen = (page: Page): Promise<number> => page.evaluate(() => Number(((globalThis as unknown as { __game: Dict }).__game.play?.mounted?.ui?.session?.history ?? []).length));
const card = (page: Page): Promise<Dict | null> =>
  page.evaluate(() => {
    const c = document.querySelector('#ai-suggestion') as HTMLElement | null;
    if (!c) return null;
    const o = document.querySelector('g.ai-suggestion-overlay');
    const acc = document.querySelector('#ai-accept') as HTMLButtonElement | null;
    return {
      type: c.dataset.type ?? '',
      player: Number(c.dataset.player ?? 0),
      actor: c.dataset.actor ?? '',
      candidates: Number(c.dataset.candidates ?? 0),
      subtitle: document.querySelector('#ai-subtitle')?.textContent?.trim() ?? '',
      overlay: o ? { actors: o.getAttribute('data-actors'), targets: o.getAttribute('data-targets'), moves: Number(o.getAttribute('data-moves')), goal: o.getAttribute('data-goal') } : null,
      accept: acc ? { disabled: acc.disabled, title: acc.title } : null,
    };
  });

const results: Dict[] = [];
try {
  for (const vp of VIEWPORTS) {
    for (const c of CASES) {
      const out = join(OUT, vp, c.id);
      mkdirSync(out, { recursive: true });
      const r: Dict = { viewport: vp, case: c.id, status: 'fail', steps: [], screenshots: [] };
      const ctx = await pinned(browser.newContext(CONTEXTS[vp]));
      try {
        const page = await ctx.newPage();
        const d = new GameDriver(page);
        const scenario = { id: `suggest_${c.id}`, fixture: 'ork11e_enh_dread_shoot', transition_to_phase: c.phase, disable_ai: true, steps: [] };
        await page.route(`**/scenarios/suggest_${c.id}.json`, (rt) => rt.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(scenario) }));
        await page.goto(`${server.url}?scenario=suggest_${c.id}`);
        await d.ready();
        const marker = await d.mark(`suggest ${c.id}`);
        const step = (s: string): void => {
          r.steps.push(s);
          log(`[${vp}] ${c.id}: ${s}`);
        };
        const shot = async (label: string): Promise<void> => {
          r.screenshots.push(await d.screenshot(join(out, `${String(r.screenshots.length + 1).padStart(2, '0')}_${label}.png`)));
        };
        if ((await d.phase()).phase !== c.phase) throw new Error(`phase ${(await d.phase()).name}, want ${c.phase}`);
        const bad: string[] = [];
        // 1. the Controls panel has the button (phones: its tab)
        const tab = page.locator('[data-uk-hud-tab="controls"]').first();
        if (await tab.isVisible()) {
          await tab.click();
          step('opened the Controls tab');
        }
        const btn = page.locator('#ai-suggest').first();
        if (!(await btn.isVisible())) throw new Error('no "Suggest (K)" button in the Controls panel (BoardUI without aiData?)');
        // Shooting opens with the only shooter picked and its only target assigned (the board's auto-target): the AI would
        // then just "Confirm targets", for which Godot's overlay draws nothing. Clear them, so it has a target to suggest
        const clear = page.locator('#board-host button[data-action-type="CLEAR_ALL_ASSIGNMENTS"]').first();
        if (c.phase === 8 && (await clear.isVisible().catch(() => false))) {
          await clear.scrollIntoViewIfNeeded();
          await clear.click({ timeout: 5000 });
          await d.idle();
          step('cleared the board\'s own target assignments');
        }
        const h0 = await historyLen(page);
        // 2. ask: the K key on desktop (Godot's hotkey), the button on a phone
        if (vp === 'desktop') {
          await page.keyboard.press('k');
          step('pressed K');
        } else {
          await btn.scrollIntoViewIfNeeded();
          await btn.click({ timeout: 5000 });
          step('pressed Suggest (K)');
        }
        await page.waitForSelector('#ai-suggestion', { timeout: 60_000 });
        await d.idle();
        const s = await card(page);
        if (s === null) throw new Error('no suggestion card');
        r.suggestion = s;
        step(`card: ${s.type || '(no action)'} by P${s.player} ${s.actor}; "${s.subtitle}"; overlay ${JSON.stringify(s.overlay)}; accept ${JSON.stringify(s.accept)}`);
        if (s.player !== 1) bad.push(`suggestion for P${s.player}, want the active P1`);
        if (s.type === '') bad.push('the suggestion has no action');
        if (s.overlay === null) bad.push('no board overlay');
        if ((await historyLen(page)) !== h0) bad.push(`asking dispatched: history ${h0} -> ${await historyLen(page)}`);
        await page.locator('#ai-suggestion').first().scrollIntoViewIfNeeded();
        await shot('card');
        // 3. Accept (the game carries it out) or ✕
        if (c.accept) {
          if (s.accept === null || s.accept.disabled) throw new Error(`Accept unavailable: ${s.accept?.title ?? 'no button'}`);
          await page.click('#ai-accept', { timeout: 5000 });
          await d.idle();
          const h1 = await historyLen(page);
          const last = await page.evaluate(() => {
            const h = ((globalThis as unknown as { __game: Dict }).__game.play?.mounted?.ui?.session?.history ?? []) as Dict[];
            return h.slice(-4).map((e) => String((e.recorded ?? e.action)?.type ?? ''));
          });
          step(`accepted: history ${h0} -> ${h1} (${last.join(', ')})`);
          if (h1 <= h0) bad.push('Accept dispatched nothing');
          else if (!last.includes(s.type)) bad.push(`the history's last actions ${last.join(', ')} lack ${s.type}`);
          await shot('accepted');
        } else {
          await page.click('#ai-close', { timeout: 5000 });
          await d.idle();
          const gone = (await card(page)) === null;
          const overlay = await page.evaluate(() => document.querySelector('g.ai-suggestion-overlay') !== null);
          step(`closed: card ${gone ? 'gone' : 'still shown'}, overlay ${overlay ? 'still drawn' : 'gone'}`);
          if (!gone) bad.push('✕ left the card open');
          if (overlay) bad.push('✕ left the overlay');
          if ((await historyLen(page)) !== h0) bad.push('closing dispatched');
          await shot('closed');
        }
        const v = await d.verify({ sinceMarker: marker });
        r.verify = v.verdict;
        if (v.verdict !== 'PASS') bad.push(`verify: ${v.checks.filter((x) => !x.ok).map((x) => `${x.name}: ${x.detail}`).join(' | ')}`);
        r.status = bad.length === 0 ? 'pass' : 'fail';
        r.problems = bad;
      } catch (e) {
        r.problems = [e instanceof Error ? e.message : String(e)];
      } finally {
        await ctx.close();
      }
      writeFileSync(join(out, 'report.json'), JSON.stringify(r, null, 2));
      results.push(r);
      log(`[${vp}] ${c.id}: ${r.status.toUpperCase()}${r.problems?.length ? ` — ${r.problems.join('; ')}` : ''}`);
    }
  }
} finally {
  await server.close();
  await browser.close();
}
writeFileSync(join(OUT, 'report.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => r.status !== 'pass');
log(`\n${results.length - failed.length}/${results.length} passed; output ${OUT}`);
if (failed.length > 0) process.exitCode = 1;
