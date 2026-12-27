// The Stratagem panel (Godot's S panel: StratagemPanel -> Main._on_stratagem_panel_use_requested, ported to
// @w40k/ui-kit by Y5) in web/apps/game, on desktop and a phone: the player opens the panel (phones: its tab),
// presses a stratagem's Use, answers the target picker (and the push-it choice), and the stratagem is used.
// Fixture ork11e_enh_dread_shoot (Orks / Dread Mob, P1 active, R2, a Deff Dread) unless the case names another:
//
//   dread_power   Movement phase: DREAD POWER (1 CP) -> "Select your unit" lists the ORKS WALKERs only ->
//                 Deff Dread: CP -1, riled up (ork11e_riled_up, waaagh_active, effect_invuln 5) — Godot
//                 scenario 40k/tests/scenarios/sp/ork11e_dread_power.json's assertions;
//   explosives_no_target  Shooting phase: EXPLOSIVES -> the Deff Dread: no enemy within 8" -> no second prompt and no
//                 CP; Main.gd only print()s why (hud.ts runPanel 'none'), so the reason is read from the console;
//   explosives    audit_383_battleshock_shoot (Custodes, Shooting): EXPLOSIVES (1 CP) -> your unit -> the enemy
//                 target: CP -1, the use carries target_unit_id and context.enemy_unit_id (an enemy unit).
// FIGHT PROPPA and the push-it stratagems need a Taktikal Brigade / 10e Dread Mob army: no save has one.
//
// Each case: screenshots of the open panel, the picker and the effect; verify() at the end (no error lines, no
// console / page errors). Report + screenshots: web/test-results/game-test-s-panel/<viewport>/ (git-ignored).
//
//   node packages/game-test/scripts/s-panel.ts [--viewport desktop|phone|both] [--out DIR]
//
// Needs Y5's ported panel routing (ui-kit stratagem-panel.ts, claude/w40k-y5e-ui-kit-dialogs ad1a92f0a): without it
// Use sends at once and there is no target picker, so every case fails at the picker. Validated on a merge of
// claude/w40k-ai4-driver 4c7235afb + ad1a92f0a (6/6, desktop + phone).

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
const OUT = resolve(arg('out', join(WEB, 'test-results', 'game-test-s-panel')));
const VIEWPORTS = arg('viewport', 'both') === 'both' ? ['desktop', 'phone'] : [arg('viewport', 'desktop')];

interface Case {
  id: string;
  /** The save (default ork11e_enh_dread_shoot). */
  fixture?: string;
  phase: number;
  /** Expect the panel to refuse with a console line matching this (no CP spent). */
  refusal?: RegExp;
  /** Try every friendly unit in the picker until one leads to the second prompt. */
  anyUnit?: boolean;
  stratagem: string;
  name: string;
  /** The picker's options must include / exclude these (unit display names). */
  pick: string;
  exclude?: RegExp;
  /** A second prompt's option (the push-it choice). */
  then?: string;
  check(st: Dict, cp0: number, use: Dict | null): string[];
}
const CASES: Case[] = [
  {
    id: 'dread_power',
    phase: 7,
    stratagem: 'faction_ork_dread_mob_dread_power',
    name: 'DREAD POWER',
    pick: 'Deff Dread',
    exclude: /Big Mek|Battlewagon/,
    check: (st, cp0) => {
      const f = st.units?.U_DEFF_DREAD_A?.flags ?? {};
      const bad: string[] = [];
      if (Number(st.players?.['1']?.cp) !== cp0 - 1) bad.push(`CP ${cp0} -> ${st.players?.['1']?.cp} (want -1)`);
      if (f.ork11e_riled_up !== true) bad.push(`ork11e_riled_up ${String(f.ork11e_riled_up)}`);
      if (f.waaagh_active !== true) bad.push(`waaagh_active ${String(f.waaagh_active)}`);
      if (Number(f.effect_invuln) !== 5) bad.push(`effect_invuln ${String(f.effect_invuln)}`);
      return bad;
    },
  },
  {
    // the 'targets' route's refusal: no enemy within EXPLOSIVES' reach of the picked unit -> Main's print(), no CP
    id: 'explosives_no_target',
    phase: 8,
    stratagem: 'explosives',
    name: 'EXPLOSIVES',
    pick: 'Deff Dread',
    then: '',
    refusal: /no eligible enemy target/,
    check: (st, cp0, use) => {
      const bad: string[] = [];
      if (Number(st.players?.['1']?.cp) !== cp0) bad.push(`CP ${cp0} -> ${st.players?.['1']?.cp} (want unchanged)`);
      if (use !== null) bad.push(`used anyway: ${JSON.stringify(use)}`);
      return bad;
    },
  },
  {
    // the two-step 'targets' route: your unit, then the enemy target (get_stratagem_enemy_targets) -> {enemy_unit_id}.
    // (FIGHT PROPPA / the push-it stratagems are Taktikal Brigade / 10e Dread Mob: no save has those detachments.)
    id: 'explosives',
    // (a core stratagem: the Custodes' Shooting phase, a Shield-Captain 5.9" from the Kommandos; no Ork save has an
    // unengaged enemy within EXPLOSIVES' 8" — every Ork unit is refused there, as above)
    fixture: 'audit_383_battleshock_shoot',
    phase: 8,
    stratagem: 'explosives',
    name: 'EXPLOSIVES',
    pick: '',
    then: '',
    anyUnit: true,
    check: (st, cp0, use) => {
      const bad: string[] = [];
      if (Number(st.players?.['1']?.cp) !== cp0 - 1) bad.push(`CP ${cp0} -> ${st.players?.['1']?.cp} (want -1)`);
      if (use === null) bad.push('no USE_STRATAGEM in the history');
      else {
        if (!String(use.target_unit_id ?? '')) bad.push('no target_unit_id');
        if (!String(use.context?.enemy_unit_id ?? '')) bad.push(`no context.enemy_unit_id (${JSON.stringify(use.context)})`);
        else if (Number(st.units?.[use.context.enemy_unit_id]?.owner) !== 2) bad.push(`enemy ${use.context.enemy_unit_id} is not P2's`);
      }
      return bad;
    },
  },
];

type Page = PageLike & {
  on(event: 'console', f: (m: { text(): string }) => void): void;
  goto(u: string): Promise<unknown>;
  route(url: string, h: (r: { fulfill(o: { status: number; contentType: string; body: string }): Promise<void> }) => unknown): Promise<void>;
  click(selector: string, o?: { timeout?: number }): Promise<void>;
  locator(sel: string): { first(): { isVisible(): Promise<boolean>; click(o?: { timeout?: number }): Promise<void>; scrollIntoViewIfNeeded(): Promise<void>; count(): Promise<number> } };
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
        const said: string[] = [];
        page.on('console', (m) => {
          if (/S panel:/.test(m.text())) said.push(m.text());
        });
        const d = new GameDriver(page);
        const scenario = { id: `s_panel_${c.id}`, fixture: c.fixture ?? 'ork11e_enh_dread_shoot', transition_to_phase: c.phase, disable_ai: true, steps: [] };
        await page.route(`**/scenarios/s_panel_${c.id}.json`, (rt) => rt.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(scenario) }));
        await page.goto(`${server.url}?scenario=s_panel_${c.id}`);
        await d.ready();
        const marker = await d.mark(`s-panel ${c.id}`);
        const step = (s: string): void => {
          r.steps.push(s);
          log(`[${vp}] ${c.id}: ${s}`);
        };
        const shot = async (label: string): Promise<void> => {
          r.screenshots.push(await d.screenshot(join(out, `${String(r.screenshots.length + 1).padStart(2, '0')}_${label}.png`)));
        };
        if ((await d.phase()).phase !== c.phase) throw new Error(`phase ${(await d.phase()).name}, want ${c.phase}`);
        // 1. the panel: desktop shows it in the right column, a phone reaches it by its tab
        const tab = page.locator('[data-uk-hud-tab="stratagems"]').first();
        if (await tab.isVisible()) {
          await tab.click();
          step('opened the Stratagems tab');
        }
        // the row by its name (the id comes from the runtime stratagem data; c.stratagem is the expected one)
        const sid = await page.evaluate((name: string) => {
          const rows = [...document.querySelectorAll('[data-uk-tabpane="stratagems"] [data-uk-strat]')];
          const hit = rows.find((x) => (x.textContent ?? '').toUpperCase().includes(name.toUpperCase()));
          return hit ? hit.getAttribute('data-uk-strat') : `none of: ${rows.map((x) => x.getAttribute('data-uk-strat')).join(', ')}`;
        }, c.name);
        if (sid === null || sid.startsWith('none of:')) throw new Error(`no S-panel row named ${c.name} (${sid})`);
        if (sid !== c.stratagem) step(`(row id ${sid})`);
        c.stratagem = sid;
        const row = `[data-uk-tabpane="stratagems"] [data-uk-strat="${sid}"]`;
        await page.locator(row).first().scrollIntoViewIfNeeded();
        const cp0 = Number((await d.state()).players?.['1']?.cp);
        const badgeCp = await page.evaluate(() => document.querySelector('[data-uk-tabpane="stratagems"] .uk-cpbadge')?.getAttribute('data-uk-cp') ?? null);
        step(`${c.name} row shown; CP ${cp0} (badge ${badgeCp})`);
        await shot('panel_open');
        // 2. Use -> the target picker
        await page.click(`${row} [data-uk-action]`, { timeout: 5000 });
        await d.idle();
        const picker = '.uk-hud-prompt .uk-prompt';
        const pk = await page.evaluate((sel: string) => {
          const p = document.querySelector(sel);
          return p ? { dialog: p.getAttribute('data-uk-dialog'), title: p.querySelector('h3')?.textContent?.trim() ?? '', options: [...p.querySelectorAll('[data-uk-action]')].map((b) => (b.textContent ?? '').trim()) } : null;
        }, picker);
        if (pk === null) throw new Error('no picker after Use');
        step(`picker ${pk.dialog}: "${pk.title}" options ${pk.options.join(' / ')}`);
        if (c.pick === '') c.pick = pk.options.find((o: string) => !/^Cancel/.test(o)) ?? '';
        if (!pk.options.some((o: string) => o.startsWith(c.pick))) throw new Error(`picker lacks ${c.pick}`);
        if (c.exclude && pk.options.some((o: string) => c.exclude!.test(o))) throw new Error(`picker lists an ineligible unit: ${pk.options.join(' / ')}`);
        if (Number((await d.state()).players?.['1']?.cp) !== cp0) throw new Error('CP spent before the pick');
        await shot('picker');
        const clickOption = async (text: string): Promise<void> => {
          const ok = await page.evaluate(
            (a: { sel: string; t: string }) => {
              const b = [...document.querySelectorAll(`${a.sel} [data-uk-action]`)].find((x) => (x.textContent ?? '').trim().startsWith(a.t));
              if (!b) return false;
              b.setAttribute('data-s-panel-pick', '1');
              return true;
            },
            { sel: picker, t: text },
          );
          if (!ok) throw new Error(`no option "${text}"`);
          await page.click('[data-s-panel-pick="1"]', { timeout: 5000 });
          await d.idle();
        };
        const secondOptions = (): Promise<string[]> => page.evaluate((sel: string) => [...document.querySelectorAll(`${sel} [data-uk-action]`)].map((b) => (b.textContent ?? '').trim()), picker);
        const units = c.anyUnit ? pk.options.filter((o: string) => !/^Cancel/.test(o)) : [c.pick];
        let second: string[] = [];
        for (const [i, u] of units.entries()) {
          if (i > 0) {
            // the previous unit was refused: Use again for the next one
            await page.click(`${row} [data-uk-action]`, { timeout: 5000 });
            await d.idle();
          }
          await clickOption(u);
          step(`picked ${u}`);
          c.pick = u;
          second = c.then !== undefined ? await secondOptions() : [];
          if (second.length > 0 || !c.anyUnit) break;
          step(`  refused: "${said.at(-1) ?? ''}"`);
        }
        if (c.then !== undefined) {
          step(`second prompt: ${second.join(' / ')}`);
          await shot('second_prompt');
          const choice = c.then === '' ? (second.find((o: string) => !/^Cancel/.test(o)) ?? '') : c.then;
          if (second.length === 0) {
            const why = said.at(-1) ?? '';
            step(`no second prompt; the panel logged "${why}"`);
            r.refusal = why;
            if (c.refusal && !c.refusal.test(why)) throw new Error(`refusal "${why}" does not match ${c.refusal}`);
          } else {
            if (c.refusal) throw new Error(`expected a refusal, got a prompt: ${second.join(' / ')}`);
            await clickOption(choice);
            step(`chose ${choice}`);
          }
        }
        // 3. the effect
        const st = await d.state();
        const use = await page.evaluate((sid: string) => {
          const h = ((globalThis as unknown as { __game: Dict }).__game.play?.mounted?.ui?.session?.history ?? []) as Dict[];
          const a = h.map((e) => e.recorded ?? e.action).reverse().find((x: Dict) => x?.type === 'USE_STRATAGEM' && x.stratagem_id === sid);
          return a ? JSON.parse(JSON.stringify(a)) : null;
        }, c.stratagem);
        const tgt = String(use?.target_unit_id ?? 'U_DEFF_DREAD_A');
        const flags = Object.entries((st.units?.[tgt]?.flags ?? {}) as Dict).filter(([k]) => /ork11e|effect_|waaagh|explosive|stratagem/i.test(k));
        step(`used: ${JSON.stringify(use)}; ${tgt} flags ${JSON.stringify(Object.fromEntries(flags))}; CP ${st.players?.['1']?.cp}`);
        await shot('used');
        const bad = c.check(st, cp0, use);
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
