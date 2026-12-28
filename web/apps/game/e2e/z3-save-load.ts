// Save & Load (Godot's SaveLoadDialog + Main's quick save / load hotkeys) in the REAL game app (web/apps/game, its
// production build served by z3-cmc-lib's startApp). A hot-seat game booted from the Godot save cus11e_c5_active
// (R2, Command; ?scenario= through the app's test host), played on through the HUD (End Command Phase, its confirm,
// the Command window declined) to the Movement phase, then:
//   1. the topbar's Save/Load opens the dialog ABOVE the game log (Z5's Godot twin save_load_dialog_above_log:
//      UI_MODAL_Z 2000, a point where the dialog and the log panel overlap belongs to the dialog); a named save;
//      IndexedDB holds the .w40ksave text, which loads (engine loadSave) to EXACTLY the game's state (deep equal);
//   2. the page is RELOADED; the main menu's "Load game" lists the save with Godot's preview, Load -> Godot's confirm
//      -> a new game. The state handed over == the saved state (identical state hash and extended hash: the point
//      SaveLoadManager._load_game_from_path returns, as the engine's save-parity goldens read it); then, as Godot's
//      Main._refresh_after_load -> PhaseManager.transition_to_phase(saved phase), the saved phase is entered again
//      (the room's one START_GAME), and the loaded game's hash is printed against the saved one;
//   3. loading the same save again gives the same game (hash after the phase entry identical: a load is deterministic);
//   4. in the game "[" quick saves (Godot's "Game saved!"), a step is played, "]" quick loads: the state handed over
//      is the quick save's;
//   5. slots: Alt+1 on the desktop (web-deviations #1: Godot's Ctrl+1 is the browser's tab switch; Ctrl+2 saves
//      nothing), the dialog's Slot 2 Save (Godot's slot label; the phone's only path),
//      Shift+2 loads slot 2: the state handed over is the slot's;
//   6. Export (a real download) -> delete -> Import of that file (the file input) -> the saved state again; Import of
//      a Godot desktop save (compressed) -> the engine's own load of that file.
// Real clicks and keys only (the hashes are computed Node-side from the room's state, and read from the app's log).
//
//   node apps/game/e2e/z3-save-load.ts [--device desktop|phone]   (both by default; SKIP_BUILD=1 reuses the build)
//
// Screenshots: web/test-results/game-z3-save-load/, copied to .llm/evidence/save-load/.
/* eslint-disable @typescript-eslint/no-explicit-any -- page-side reads of the app's untyped state */
import { topbarClick, pinned } from '@w40k/ui-kit/testing';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { computeExtendedStateHash, computeStateHash, loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { SCENARIOS, arg, check, diffState, launchBrowser, results, say, startApp, web } from './z3-cmc-lib.ts';
import type { Page } from './z3-cmc-lib.ts';

const OUT = join(web, 'test-results', 'game-z3-save-load');
const EVIDENCE = resolve(web, '..', '.llm', 'evidence', 'save-load');
mkdirSync(OUT, { recursive: true });
mkdirSync(EVIDENCE, { recursive: true });
const which = arg('device', 'both');
SCENARIOS.z3_save_load = { id: 'z3_save_load', fixture: 'cus11e_c5_active', rng_seed: 4242 };

const srv = await startApp();
const { browser, devices } = await launchBrowser();

interface Snap { state: any; hash: number; ext: number; phase: number; round: number; seq: number }

/** The room's state (local game) and its hashes, computed here. */
async function snap(page: Page): Promise<Snap> {
  const j = await page.evaluate(() => {
    const p = (window as any).__game.play;
    return { json: JSON.stringify(p.gameState()), seq: p.client()?.seq ?? -1 };
  });
  const state = JSON.parse(j.json);
  return { state, hash: computeStateHash(state), ext: computeExtendedStateHash(state), phase: Number(state.meta.phase), round: Number(state.meta.battle_round), seq: j.seq };
}

/** The app's log lines "save-load: loading '<name>' … state hash H extended E" since `from`. */
async function handOvers(page: Page): Promise<Array<{ name: string; hash: number; ext: number }>> {
  const lines: string[] = await page.evaluate(() => [...((window as any).__game?.lines ?? [])]);
  return lines.flatMap((l) => {
    const m = /save-load: loading '(.*)' as \w+ \(seed -?\d+\) state hash (-?\d+) extended (-?\d+)/.exec(l);
    return m ? [{ name: m[1], hash: Number(m[2]), ext: Number(m[3]) }] : [];
  });
}

async function cover(page: Page): Promise<void> {
  for (let i = 0; i < 3 && (await page.locator('#handoff button').count()) > 0; i++) {
    await page.locator('#handoff button').first().click();
    await page.waitForTimeout(100);
  }
}

/**
 * The active seat's phase ends through the HUD: End <Phase>, the PhaseEndConfirm, then any window the end opens declined
 * ("No stratagem" / "Decline" / "Continue"), the hot-seat cover taken, until the phase changes.
 */
async function endPhase(page: Page, dev: string): Promise<void> {
  const start = await snap(page);
  for (let k = 0; k < 12; k++) {
    await cover(page);
    const now = await snap(page);
    if (now.phase !== start.phase || now.round !== start.round) return;
    const confirm = page.locator('.uk-hud-prompt .uk-prompt[data-uk-dialog="PhaseEndConfirm"] button').first();
    const decline = page.locator('.uk-hud-prompt .uk-prompt:not(.uk-theirs) button').filter({ hasText: /^(No stratagem|Decline|Continue|Skip|Done)$/ }).first();
    if (await confirm.count()) await confirm.click();
    else if (await decline.count()) await decline.click();
    else {
      if ((await page.locator('.uk-end:visible').count()) === 0 && dev === 'phone') {
        const tab = page.locator('[data-uk-hud-tab="controls"]:visible');
        if (await tab.count()) await tab.first().click({ force: true });
      }
      const end = page.locator('.uk-end:visible').first();
      if (await end.count()) await end.click();
    }
    await page.waitForTimeout(250);
  }
  throw new Error(`the phase did not end (phase ${start.phase})`);
}

const notice = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.uk-hud-toast, #save-load-toast')].map((t) => ((t as HTMLElement).hidden ? '' : t.textContent ?? '')).filter(Boolean).join(' | '));
const roomLog = (page: Page) => page.evaluate(() => ((window as any).__game.play.local?.room?.log ?? []).map((e: any) => String(e.action?.type)));
const waitLoaded = async (page: Page, n: number): Promise<void> => {
  await page.waitForFunction((k: number) => ((window as any).__game?.lines ?? []).filter((l: string) => l.includes('save-load: loading')).length >= k && !!(window as any).__game.play?.mounted?.ui && !!(window as any).__game.play.gameState(), n, { timeout: 90000 });
  await page.waitForTimeout(400);
};

async function run(dev: string, opts: object): Promise<void> {
  const ctx = await pinned(browser.newContext(opts));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: unknown) => errors.push(String(e)));
  await page.goto(`${srv.base}/?scenario=z3_save_load`);
  await page.waitForFunction(() => !!(window as any).__game?.play?.mounted?.ui, undefined, { timeout: 90000 });
  await cover(page);
  const h0 = await snap(page);
  await endPhase(page, dev);
  const h1 = await snap(page);
  check(h1.phase !== h0.phase && h1.hash !== h0.hash, `${dev}: mid-game through the HUD: R${h0.round} phase ${h0.phase} -> R${h1.round} phase ${h1.phase} (seq ${h0.seq} -> ${h1.seq})`);

  // 1. the dialog above the game log; a named save; IndexedDB's text == the game
  const logTab = page.locator(dev === 'phone' ? '[data-uk-hud-tab="log"]:visible' : '[data-uk-hud-tab="log"]');
  if (await logTab.count()) await logTab.first().click({ force: true });
  await topbarClick(page, '#btn-save-load');
  await page.locator('#save-load-dialog .uk-sl-title').waitFor({ state: 'visible' });
  const over = await page.evaluate(() => {
    const d = document.getElementById('save-load-dialog')!;
    const log = document.querySelector('.uk-hud-pane[data-uk-tabpane="log"]') as HTMLElement | null;
    const dr = d.getBoundingClientRect();
    const lr = log!.getBoundingClientRect();
    const x0 = Math.max(dr.left, lr.left) + 2;
    const x1 = Math.min(dr.right, lr.right) - 2;
    const y0 = Math.max(dr.top, lr.top) + 2;
    const y1 = Math.min(dr.bottom, lr.bottom) - 2;
    const overlap = lr.width > 0 && lr.height > 0 && x1 > x0 && y1 > y0;
    const pt = overlap ? document.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2) : null;
    // under the dialog (pointer-events off on it for the probe): the log panel itself
    d.style.pointerEvents = 'none';
    const under = overlap ? document.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2) : null;
    d.style.pointerEvents = '';
    const r = (q: DOMRect) => `${Math.round(q.left)},${Math.round(q.top)} ${Math.round(q.width)}x${Math.round(q.height)}`;
    return { z: getComputedStyle(d).zIndex, overlap, onDialog: !!pt && d.contains(pt), logUnder: !!under && log!.contains(under), title: d.querySelector('.uk-sl-title')?.textContent ?? '', rects: `dialog ${r(dr)} log ${r(lr)}` };
  });
  check(over.title === 'SAVE & LOAD GAME' && over.z === '2000' && over.overlap && over.onDialog && over.logUnder, `${dev}: the dialog opens ABOVE the game log (z ${over.z}; ${over.rects}; the overlap point: the dialog ${over.onDialog}, the log under it ${over.logUnder})`);
  await page.locator('#sl-name').fill('Z3 mid-game');
  await page.locator('#sl-save').click();
  await page.locator('.uk-sl-row[data-name="Z3 mid-game"]').waitFor();
  await page.locator('.uk-sl-row[data-name="Z3 mid-game"]').click();
  const pv = ((await page.locator('#sl-preview').textContent()) ?? '').replace(/\s+/g, ' ');
  check(/Round 2/.test(pv) && /Movement/.test(pv) && /Adeptus Custodes/.test(pv) && /Orks/.test(pv) && /Units: \d+\/\d+/.test(pv), `${dev}: the save is listed with Godot's preview (${pv.slice(0, 100)}…)`);
  await page.screenshot({ path: join(OUT, `save-load-dialog-${dev}.png`) });
  const stored = await page.evaluate(() => new Promise<string>((res, rej) => {
    const r = indexedDB.open('w40k-game-saves', 1);
    r.onsuccess = () => {
      const g = r.result.transaction('saves').objectStore('saves').get('Z3 mid-game');
      g.onsuccess = () => res(String(g.result?.text ?? ''));
      g.onerror = () => rej(g.error);
    };
    r.onerror = () => rej(r.error);
  }));
  const ls = loadSave(stored, { codec: nodeGzipCodec });
  const d1 = ls.ok ? diffState(h1.state, JSON.parse(JSON.stringify(ls.state))) : ['load failed'];
  check(ls.ok && computeStateHash(ls.state as never) === h1.hash && d1.length === 0, `${dev}: IndexedDB holds the .w40ksave text; it loads to exactly the game's state (hash ${h1.hash}; diff ${d1.length ? d1.slice(0, 3).join(' | ') : 'none'})`);
  await page.locator('#sl-close').click();

  // 2. reload -> main menu -> Load game
  await page.goto(`${srv.base}/`);
  await page.locator('#btn-load').waitFor();
  await page.locator('#btn-load').click();
  await page.locator('#save-load-dialog .uk-sl-title').waitFor({ state: 'visible' });
  const menuSaveOff = await page.locator('#sl-save').isDisabled();
  await page.locator('.uk-sl-row[data-name="Z3 mid-game"]').click();
  await page.screenshot({ path: join(OUT, `save-load-menu-${dev}.png`) });
  await page.locator('#sl-load').click();
  const confirm = (await page.locator('.uk-sl-confirm').textContent()) ?? '';
  check(menuSaveOff && /Loading a save will replace your current game\..*Load 'Z3 mid-game'\?/.test(confirm), `${dev}: after a reload the main menu's Load game lists it (Save off: no game); Load asks Godot's confirm`);
  await page.locator('[data-sl="confirm-yes"]').click();
  await waitLoaded(page, 1);
  const ho = (await handOvers(page)).at(-1);
  check(ho?.name === 'Z3 mid-game' && ho.hash === h1.hash && ho.ext === h1.ext, `${dev}: the state handed to the loaded game == the saved one (hash ${ho?.hash} == ${h1.hash}, extended ${ho?.ext} == ${h1.ext})`);
  const h2 = await snap(page);
  const entry = await roomLog(page);
  const d2 = diffState(h1.state, h2.state);
  check(JSON.stringify(entry) === '["START_GAME"]' && h2.phase === h1.phase && h2.round === h1.round, `${dev}: then Godot's phase re-entry only (room log ${JSON.stringify(entry)}; R${h2.round} phase ${h2.phase}); the game's hash after it ${h2.hash} ${h2.hash === h1.hash ? '== the saved one' : `(saved ${h1.hash}; the entry's writes: ${d2.length} paths, e.g. ${d2.slice(0, 2).join(' | ')})`}`);
  await cover(page);
  await page.screenshot({ path: join(OUT, `save-load-loaded-${dev}.png`) });

  // 3. the same save again: the same game
  await topbarClick(page, '#btn-save-load');
  await page.locator('.uk-sl-row[data-name="Z3 mid-game"]').click();
  await page.locator('#sl-load').click();
  await page.locator('[data-sl="confirm-yes"]').click();
  await waitLoaded(page, 2);
  const h3 = await snap(page);
  check(h3.hash === h2.hash && h3.ext === h2.ext, `${dev}: loading it again gives the same game (hash ${h3.hash} == ${h2.hash}, extended ${h3.ext} == ${h2.ext})`);
  await cover(page);

  // 4. quick save "[" -> a step -> quick load "]"
  await page.locator('#turn-info').click();
  await page.keyboard.press('BracketLeft');
  await page.waitForTimeout(500);
  const qsNote = await notice(page);
  const hq = await snap(page);
  await endPhase(page, dev);
  const hm = await snap(page);
  await page.locator('#turn-info').click();
  await page.keyboard.press('BracketRight');
  await waitLoaded(page, 3);
  const hoq = (await handOvers(page)).at(-1);
  const hl = await snap(page);
  check(/Game saved!/.test(qsNote) && hm.phase !== hq.phase && hoq?.name === 'quicksave' && hoq.hash === hq.hash && hoq.ext === hq.ext && hl.phase === hq.phase, `${dev}: "[" quick save ("${qsNote}"); a step (phase ${hq.phase} -> ${hm.phase}); "]" quick load hands over the quick save (${hoq?.hash} == ${hq.hash}), back in phase ${hl.phase}`);

  // 5. slots
  await cover(page);
  await page.locator('#turn-info').click();
  if (dev === 'desktop') {
    // Alt+1 (web-deviations #1: Godot's Ctrl+1 is Chrome / Edge's tab switch, never handed to the page): slot 1 holds
    // the game's state now. The phone has no keyboard: its slots are the dialog's (below).
    const h5 = await snap(page);
    await page.keyboard.press('Alt+Digit1');
    const slot1 = await page.evaluate(() => new Promise<string>((res) => {
      const t0 = Date.now();
      const look = (): void => {
        const r = indexedDB.open('w40k-game-saves', 1);
        r.onsuccess = () => {
          const g = r.result.transaction('saves').objectStore('saves').get('slot_1');
          g.onsuccess = () => (g.result?.text ? res(String(g.result.text)) : Date.now() - t0 > 5000 ? res('') : setTimeout(look, 100));
          g.onerror = () => res('');
        };
        r.onerror = () => res('');
      };
      look();
    }));
    const l1 = slot1 ? loadSave(slot1, { codec: nodeGzipCodec }) : null;
    const note1 = ((await page.locator('#board-host .uk-hud-toast').textContent().catch(() => '')) ?? '').trim();
    check(l1 !== null && l1.ok && computeStateHash(l1.state as never) === h5.hash, `${dev}: Alt+1 saves slot 1 (toast "${note1}"; its state hash ${l1?.ok ? computeStateHash(l1.state as never) : 'none'} == the game's ${h5.hash})`);
    // Godot's Ctrl+1 is no longer the slot save: nothing new lands in slot 2
    await page.keyboard.press('Control+Digit2');
    await page.waitForTimeout(400);
    const slot2 = await page.evaluate(() => new Promise<boolean>((res) => {
      const r = indexedDB.open('w40k-game-saves', 1);
      r.onsuccess = () => {
        const g = r.result.transaction('saves').objectStore('saves').get('slot_2');
        g.onsuccess = () => res(!!g.result);
        g.onerror = () => res(false);
      };
      r.onerror = () => res(false);
    }));
    check(!slot2, `${dev}: Ctrl+2 (the browser's tab key) is not a slot save (slot 2 ${slot2 ? 'saved' : 'still empty'})`);
  }
  await topbarClick(page, '#btn-save-load');
  await page.locator('[data-sl="slot-save"][data-slot="2"]').click();
  await page.waitForFunction(() => /Round \d+ - /.test(document.querySelector('.uk-sl-slot[data-slot="2"] .uk-sl-slot-info')?.textContent ?? ''));
  const slotText = (await page.locator('.uk-sl-slot[data-slot="2"] .uk-sl-slot-info').textContent()) ?? '';
  const hs = await snap(page);
  await page.screenshot({ path: join(OUT, `save-load-slots-${dev}.png`) });
  await page.locator('#sl-close').click();
  await endPhase(page, dev);
  const hx = await snap(page);
  await page.locator('#turn-info').click();
  await page.keyboard.press('Shift+Digit2');
  await waitLoaded(page, 4);
  const hos = (await handOvers(page)).at(-1);
  check(/^Adeptus Custodes vs Orks {2}Round 2 - \w+/.test(slotText) && hx.phase !== hs.phase && hos?.name === 'slot_2' && hos.hash === hs.hash && hos.ext === hs.ext, `${dev}: Slot 2 "${slotText}"; Shift+2 hands its state over (${hos?.hash} == ${hs.hash})`);
  // 6. Export -> a real browser download of the .w40ksave; delete the save; Import that file back (the dialog's file
  //    input) -> Godot's import confirm -> a new game from it; then Import a Godot desktop save (compressed, gzip+base64)
  await cover(page);
  await topbarClick(page, '#btn-save-load');
  await page.locator('#save-load-dialog .uk-sl-title').waitFor({ state: 'visible' });
  await page.locator('.uk-sl-row[data-name="Z3 mid-game"]').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#sl-export').click()]);
  const exported = join(OUT, `export-${dev}-${download.suggestedFilename()}`);
  await download.saveAs(exported);
  const exText = readFileSync(exported, 'utf8');
  const exLoad = loadSave(exText, { codec: nodeGzipCodec });
  check(download.suggestedFilename() === 'Z3 mid-game.w40ksave' && exText === stored && exLoad.ok && computeStateHash(exLoad.state as never) === h1.hash, `${dev}: Export downloads "${download.suggestedFilename()}" (${exText.length} chars) == the stored text; it loads to the saved hash ${h1.hash}`);
  await page.locator('.uk-sl-row[data-name="Z3 mid-game"]').click();
  await page.locator('#sl-delete').click();
  await page.locator('[data-sl="confirm-yes"]').click();
  await page.waitForFunction(() => !document.querySelector('.uk-sl-row[data-name="Z3 mid-game"]'));
  await page.locator('#sl-import-file').setInputFiles(exported);
  await page.locator('.uk-sl-confirm').waitFor();
  const impConfirm = ((await page.locator('.uk-sl-confirm').textContent()) ?? '').replace(/\s+/g, ' ');
  await page.screenshot({ path: join(OUT, `save-load-import-${dev}.png`) });
  await page.locator('[data-sl="confirm-yes"]').click();
  await waitLoaded(page, 5);
  const hoi = (await handOvers(page)).at(-1);
  const relisted = await page.evaluate(() => new Promise<string[]>((res) => {
    const r = indexedDB.open('w40k-game-saves', 1);
    r.onsuccess = () => {
      const g = r.result.transaction('saves').objectStore('saves').getAllKeys();
      g.onsuccess = () => res((g.result as IDBValidKey[]).map(String));
      g.onerror = () => res([]);
    };
    r.onerror = () => res([]);
  }));
  check(/Importing a save will replace your current game\..*Import from:\s*export-/.test(impConfirm) && !!hoi && hoi.hash === h1.hash && hoi.ext === h1.ext && relisted.some((k: string) => k.startsWith('export-')), `${dev}: Import of the exported file: Godot's confirm, the state handed over == the saved one (${hoi?.hash}), and it is listed again (${relisted.filter((k: string) => k.startsWith('export-')).join(', ')})`);
  await cover(page);
  // a Godot desktop save: compressed (gzip + base64), inflated in the browser (DecompressionStream)
  const godotSave = resolve(web, '..', '40k', 'tests', 'saves', 'cus11e_c5_active.w40ksave');
  const gs = loadSave(readFileSync(godotSave, 'utf8'), { codec: nodeGzipCodec });
  await topbarClick(page, '#btn-save-load');
  await page.locator('#save-load-dialog .uk-sl-title').waitFor({ state: 'visible' });
  await page.locator('#sl-import-file').setInputFiles(godotSave);
  const gconf = await page.locator('[data-sl="confirm-yes"]').waitFor({ timeout: 10000 }).then(() => true, () => false);
  if (!gconf) say(`  ${dev}: no import confirm: ${JSON.stringify(await page.evaluate(() => ({ visible: !(document.getElementById('save-load-dialog') as HTMLElement | null)?.hidden, msg: document.querySelector('.uk-sl-msg')?.textContent ?? '', notice: document.querySelector('#board-host .uk-hud-toast')?.textContent ?? '', handoff: !!document.querySelector('#handoff'), files: (document.getElementById('sl-import-file') as HTMLInputElement | null)?.files?.length ?? -1 })))}`);
  await page.locator('[data-sl="confirm-yes"]').click();
  await waitLoaded(page, 6);
  const hog = (await handOvers(page)).at(-1);
  const g1 = await snap(page);
  check(gs.ok && hog?.name === 'cus11e_c5_active' && hog.hash === computeStateHash(gs.state as never) && g1.round === 2, `${dev}: Import of a Godot desktop save (compressed): handed over == the engine's load of the file (${hog?.hash}); the game runs at R${g1.round} phase ${g1.phase}`);
  check(errors.length === 0, `${dev}: no page errors (${errors.slice(0, 2).join(' | ')})`);
  for (const k of ['dialog', 'menu', 'loaded', 'slots', 'import']) copyFileSync(join(OUT, `save-load-${k}-${dev}.png`), join(EVIDENCE, `save-load-${k}-${dev}.png`));
  await ctx.close();
}

try {
  if (which === 'both' || which === 'desktop') await run('desktop', { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  if (which === 'both' || which === 'phone') await run('phone', { ...devices['Pixel 7'] });
} catch (e) {
  check(false, `crashed: ${e instanceof Error ? e.stack : String(e)}`);
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
