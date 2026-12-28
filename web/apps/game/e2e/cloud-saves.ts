// Cloud saves in the REAL game app (web/apps/game production build, z3-cmc-lib's startApp) against the REAL relay
// (server/relay-server.js, tools/e2e/harness.mjs startRelay; its /api/saves), on the relay set in Settings (a relay on
// another origin: CORS). Two browser contexts are two devices (each its own localStorage: its own player id):
//   1. device A: a hot-seat game from the Godot save cus11e_c5_active; Save & Load -> a named save: written in
//      IndexedDB AND uploaded (the relay holds it under A's id; its game_data loads, by the engine's port of Godot's
//      StateSerializer, to exactly the game's state; 50 KB+ so gzip + base64 as Godot writes it);
//   2. a save Godot wrote (the desktop file cus11e_c5_active.w40ksave + its .meta sidecar) is PUT by a third player id,
//      as Godot's CloudStorage does;
//   3. device B (fresh): the main menu's Load game lists both as "[Shared] ..." rows (Delete and Export off); loading A's
//      save hands over A's state (identical hash); loading Godot's save hands over the engine's load of that file;
//   4. device A: its IndexedDB copy is gone (site data cleared, the player id kept): Refresh lists "[Cloud] ..." (its
//      own: Delete on); Load downloads it (same hash); Delete removes it from the relay; device B's Refresh no longer
//      lists it;
//   4b. a name the third player also saved (relay order: A's newer copy, then theirs): device A's save asks no
//      overwrite question; Delete of the local row removes A's cloud copy too, theirs stays ("[Shared] Same name");
//   5. the relay goes down: a save on device A still lands in IndexedDB, the notice says "on this device only (cloud
//      save failed: ...)", and the list keeps the local saves with Godot's "Couldn't reach the save server" toast.
// Real clicks and keys only, except the setup steps named as such (the Godot client's uploads from Node; clearing
// device A's IndexedDB copy).
//
//   node apps/game/e2e/cloud-saves.ts          (SKIP_BUILD=1 reuses the build)
//
// Screenshots (deviceScaleFactor 2): web/test-results/game-cloud-saves/.
/* eslint-disable @typescript-eslint/no-explicit-any -- page-side reads of the app's untyped state */
import { pinned, topbarClick } from '@w40k/ui-kit/testing';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { computeExtendedStateHash, computeStateHash, isCompressed, loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { SCENARIOS, check, launchBrowser, results, say, startApp, web } from './z3-cmc-lib.ts';
import type { Page } from './z3-cmc-lib.ts';

const OUT = join(web, 'test-results', 'game-cloud-saves');
mkdirSync(OUT, { recursive: true });
SCENARIOS.cloud_saves = { id: 'cloud_saves', fixture: 'cus11e_c5_active', rng_seed: 4343 };
const SAVE = 'Cloud e2e mid-game';
const GODOT_NAME = 'Godot desktop save';
const GODOT_PLAYER = 'godot-desktop-player-0001';
const GODOT_FILE = resolve(web, '..', '40k', 'tests', 'saves', 'cus11e_c5_active.w40ksave');

// the e2e harness (web/tools/e2e, plain JS outside this project's typecheck): the real server/relay-server.js. HOME
// points at an empty folder: the relay's dev assist (GET /api/game-player-id, the desktop game's player_id.txt on a
// Mac) would otherwise hand both "devices" the same id.
const HARNESS = '../../../tools/e2e/harness.mjs';
const { startRelay } = (await import(HARNESS)) as { startRelay(o?: unknown): Promise<{ base: string; kill(): void }> };
const home = mkdtempSync(join(tmpdir(), 'w40k-cloud-saves-home-'));
const relay = await startRelay({ external: false, env: { HOME: home, USERPROFILE: home } });
const RELAY_WS = relay.base.replace(/^http/, 'ws');
say(`relay ${relay.base}`);
const srv = await startApp();
const { browser } = await launchBrowser();
const DEVICE = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 };

const api = async (method: string, path: string, id?: string, body?: unknown): Promise<{ status: number; data: any }> => {
  const r = await fetch(`${relay.base}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(id ? { 'X-Player-ID': id } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const listed = async (): Promise<any[]> => (await api('GET', '/api/saves')).data?.saves ?? [];
const until = async (what: string, fn: () => Promise<boolean>, ms = 30000): Promise<boolean> => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  say(`  (timed out waiting for ${what})`);
  return false;
};

interface Snap { state: any; hash: number; ext: number }
async function snap(page: Page): Promise<Snap> {
  const j = await page.evaluate(() => JSON.stringify((window as any).__game.play.gameState()));
  const state = JSON.parse(j);
  return { state, hash: computeStateHash(state), ext: computeExtendedStateHash(state) };
}
const lines = (page: Page): Promise<string[]> => page.evaluate(() => [...((window as any).__game?.lines ?? [])]);
async function handOvers(page: Page): Promise<Array<{ name: string; hash: number; ext: number }>> {
  return (await lines(page)).flatMap((l) => {
    const m = /save-load: loading '(.*)' as \w+ \(seed -?\d+\) state hash (-?\d+) extended (-?\d+)/.exec(l);
    return m ? [{ name: m[1], hash: Number(m[2]), ext: Number(m[3]) }] : [];
  });
}
const waitLoaded = async (page: Page, n: number): Promise<void> => {
  await page.waitForFunction((k: number) => ((window as any).__game?.lines ?? []).filter((l: string) => l.includes('save-load: loading')).length >= k && !!(window as any).__game.play?.mounted?.ui && !!(window as any).__game.play.gameState(), n, { timeout: 90000 });
  await page.waitForTimeout(400);
};
async function cover(page: Page): Promise<void> {
  for (let i = 0; i < 3 && (await page.locator('#handoff button').count()) > 0; i++) {
    await page.locator('#handoff button').first().click();
    await page.waitForTimeout(100);
  }
}
const row = (page: Page, name: string) => page.locator(`.uk-sl-row[data-name="${name}"]`);
const rowText = async (page: Page, name: string): Promise<string> => ((await row(page, name).textContent()) ?? '').trim();
const playerId = (page: Page): Promise<string> => page.evaluate(() => localStorage.getItem('w40k_player_id') ?? '');
const idbNames = (page: Page): Promise<string[]> => page.evaluate(() => new Promise<string[]>((res) => {
  const r = indexedDB.open('w40k-game-saves', 1);
  r.onsuccess = () => {
    const g = r.result.transaction('saves').objectStore('saves').getAllKeys();
    g.onsuccess = () => res((g.result as IDBValidKey[]).map(String));
    g.onerror = () => res([]);
  };
  r.onerror = () => res([]);
}));

/** A new device: its own browser context (fresh localStorage + IndexedDB), the relay set in Settings. */
async function device(name: string, errors: string[]): Promise<{ ctx: any; page: Page }> {
  const ctx = await pinned(browser.newContext(DEVICE));
  const page = await ctx.newPage();
  page.on('pageerror', (e: unknown) => errors.push(`${name}: ${String(e)}`));
  await page.goto(`${srv.base}/`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  await page.click('#btn-settings');
  await page.fill('#set-relay', RELAY_WS);
  await page.click('#btn-save-settings');
  return { ctx, page };
}

const errors: string[] = [];
try {
  // 1. device A: a game, a named save -> IndexedDB + the relay
  const A = await device('A', errors);
  await A.page.goto(`${srv.base}/?scenario=cloud_saves`);
  await A.page.waitForFunction(() => !!(window as any).__game?.play?.mounted?.ui, undefined, { timeout: 90000 });
  await cover(A.page);
  const h1 = await snap(A.page);
  await topbarClick(A.page, '#btn-save-load');
  await A.page.locator('#save-load-dialog .uk-sl-title').waitFor({ state: 'visible' });
  await A.page.locator('#sl-name').fill(SAVE);
  await A.page.locator('#sl-save').click();
  await row(A.page, SAVE).waitFor();
  const uploaded = await until('the upload', async () => (await listed()).some((s) => s.save_name === SAVE));
  const idA = await playerId(A.page);
  const onRelay = (await listed()).find((s) => s.save_name === SAVE);
  const got = await api('GET', `/api/saves/${encodeURIComponent(SAVE)}?owner_id=${encodeURIComponent(idA)}`);
  const gd = String(got.data?.game_data ?? '');
  const gl = loadSave(gd, { codec: nodeGzipCodec });
  check(uploaded && idA.length > 8 && onRelay?.owner_id === idA && onRelay?.metadata?.save_info?.description === SAVE && onRelay?.metadata?.save_info?.save_type === 'manual' && typeof onRelay?.metadata?.created_at === 'number',
    `A: the named save is uploaded under A's player id (${idA.slice(0, 8)}…; metadata: ${onRelay?.metadata?.save_info?.save_type} "${onRelay?.metadata?.save_info?.description}", game_id ${onRelay?.metadata?.game_state?.game_id || '-'})`);
  check(isCompressed(gd) && gl.ok && computeStateHash(gl.state as never) === h1.hash, `A: its game_data is gzip + base64 as Godot writes a 50 KB+ save (${gd.length} chars) and loads (engine port of StateSerializer) to the game's state (hash ${h1.hash})`);
  check((await idbNames(A.page)).includes(SAVE) && (await rowText(A.page, SAVE)).startsWith(`${SAVE} - `) && (await row(A.page, SAVE).getAttribute('data-source')) === 'local', `A: and kept in IndexedDB; the list shows the local row ("${await rowText(A.page, SAVE)}")`);
  const aLines = await lines(A.page);
  check(aLines.some((l) => l.includes(`[CLOUD] Desktop save mirrored to cloud: ${SAVE}`)) && !aLines.some((l) => /cloud save failed/.test(l)), 'A: the app logged the cloud copy, no failure');
  await A.page.locator('#sl-close').click();

  // 2. setup: a save Godot wrote, uploaded as Godot's CloudStorage.put_save does (its .meta sidecar + the file text)
  const godotText = readFileSync(GODOT_FILE, 'utf8');
  const godotMeta = JSON.parse(readFileSync(GODOT_FILE.replace(/\.w40ksave$/, '.meta'), 'utf8'));
  godotMeta.save_info = { ...godotMeta.save_info, description: GODOT_NAME };
  const gput = await api('PUT', `/api/saves/${encodeURIComponent(GODOT_NAME)}`, GODOT_PLAYER, { metadata: godotMeta, game_data: godotText });
  const godotState = loadSave(godotText, { codec: nodeGzipCodec });
  check(gput.status === 200 && godotState.ok, `setup: a Godot desktop save (compressed, ${godotText.length} chars) PUT by a third player (HTTP ${gput.status})`);

  // 3. device B (fresh): the main menu's Load game lists both as shared; load A's, then Godot's
  const B = await device('B', errors);
  await B.page.goto(`${srv.base}/`);
  await B.page.locator('#btn-load').waitFor();
  await B.page.locator('#btn-load').click();
  await B.page.locator('#save-load-dialog .uk-sl-title').waitFor({ state: 'visible' });
  await B.page.waitForFunction(() => document.querySelectorAll('.uk-sl-row[data-source="cloud"]').length >= 2 && !(document.getElementById('sl-refresh') as HTMLButtonElement | null)?.disabled, undefined, { timeout: 30000 });
  const idB = await playerId(B.page);
  const bRow = await rowText(B.page, SAVE);
  const gRow = await rowText(B.page, GODOT_NAME);
  await row(B.page, SAVE).click();
  const bButtons = { load: await B.page.locator('#sl-load').isEnabled(), del: await B.page.locator('#sl-delete').isEnabled(), exp: await B.page.locator('#sl-export').isEnabled() };
  await B.page.screenshot({ path: join(OUT, 'cloud-saves-device-b-load-dialog.png') });
  check(idB.length > 8 && idB !== idA && bRow.startsWith(`[Shared] ${SAVE} - `) && (await row(B.page, SAVE).getAttribute('data-ownership')) === 'shared' && gRow.startsWith(`[Shared] ${GODOT_NAME} - `),
    `B (another device, id ${idB.slice(0, 8)}…): Load game lists "${bRow}" and "${gRow}"`);
  check(bButtons.load && !bButtons.del && !bButtons.exp, `B: on a shared row Load is on, Delete and Export are off (${JSON.stringify(bButtons)})`);
  await B.page.locator('#sl-load').click();
  const bConfirm = ((await B.page.locator('.uk-sl-confirm').textContent()) ?? '').replace(/\s+/g, ' ');
  await B.page.locator('[data-sl="confirm-yes"]').click();
  await waitLoaded(B.page, 1);
  const hoB = (await handOvers(B.page)).at(-1);
  const bLines = await lines(B.page);
  check(/Load '.*'\?/.test(bConfirm) && hoB?.name === SAVE && hoB.hash === h1.hash && hoB.ext === h1.ext && bLines.some((l) => l.includes(`[CLOUD] Loading game: ${SAVE} (owner_id: ${idA})`)),
    `B: Load downloads A's copy by its owner_id; the state handed over == A's saved state (hash ${hoB?.hash} == ${h1.hash}, extended ${hoB?.ext} == ${h1.ext})`);
  await cover(B.page);
  await B.page.screenshot({ path: join(OUT, 'cloud-saves-device-b-loaded.png') });
  await topbarClick(B.page, '#btn-save-load');
  await B.page.waitForFunction((n: string) => !!document.querySelector(`.uk-sl-row[data-name="${n}"]`) && !(document.getElementById('sl-refresh') as HTMLButtonElement | null)?.disabled, GODOT_NAME, { timeout: 30000 });
  await row(B.page, GODOT_NAME).click();
  const gPreview = ((await B.page.locator('#sl-preview').textContent()) ?? '').replace(/\s+/g, ' ');
  await B.page.locator('#sl-load').click();
  await B.page.locator('[data-sl="confirm-yes"]').click();
  await waitLoaded(B.page, 2);
  const hoG = (await handOvers(B.page)).at(-1);
  check(godotState.ok && hoG?.name === GODOT_NAME && hoG.hash === computeStateHash(godotState.state as never) && /Adeptus Custodes/.test(gPreview), `B: the Godot-written cloud save loads: handed over == the engine's load of the file (${hoG?.hash}); its preview from Godot's metadata (${gPreview.slice(0, 70)}…)`);
  await cover(B.page);

  // 4. device A: the IndexedDB copy gone (setup: site data cleared, the player id kept) -> "[Cloud]" (own), load, delete
  await A.page.evaluate((n: string) => new Promise<void>((res) => {
    const r = indexedDB.open('w40k-game-saves', 1);
    r.onsuccess = () => {
      const t = r.result.transaction('saves', 'readwrite');
      t.objectStore('saves').delete(n);
      t.oncomplete = () => res();
    };
  }), SAVE);
  await topbarClick(A.page, '#btn-save-load');
  await A.page.locator('#save-load-dialog .uk-sl-title').waitFor({ state: 'visible' });
  await A.page.waitForFunction((n: string) => document.querySelector(`.uk-sl-row[data-name="${n}"]`)?.getAttribute('data-source') === 'cloud', SAVE, { timeout: 30000 });
  const aCloudRow = await rowText(A.page, SAVE);
  await row(A.page, SAVE).click();
  const aButtons = { del: await A.page.locator('#sl-delete').isEnabled(), exp: await A.page.locator('#sl-export').isEnabled() };
  await A.page.screenshot({ path: join(OUT, 'cloud-saves-device-a-cloud-row.png') });
  check(aCloudRow.startsWith(`[Cloud] ${SAVE} - `) && (await row(A.page, SAVE).getAttribute('data-ownership')) === 'own' && aButtons.del && !aButtons.exp, `A: with no local copy its own cloud save is listed "${aCloudRow}" (Delete on, Export off: ${JSON.stringify(aButtons)})`);
  await A.page.locator('#sl-load').click();
  await A.page.locator('[data-sl="confirm-yes"]').click();
  await waitLoaded(A.page, 1);
  const hoA = (await handOvers(A.page)).at(-1);
  check(hoA?.name === SAVE && hoA.hash === h1.hash && hoA.ext === h1.ext, `A: Load downloads it: handed over == the saved state (hash ${hoA?.hash})`);
  await cover(A.page);
  await topbarClick(A.page, '#btn-save-load');
  await A.page.waitForFunction((n: string) => document.querySelector(`.uk-sl-row[data-name="${n}"]`)?.getAttribute('data-source') === 'cloud' && !(document.getElementById('sl-refresh') as HTMLButtonElement | null)?.disabled, SAVE, { timeout: 30000 });
  await row(A.page, SAVE).click();
  await A.page.locator('#sl-delete').click();
  const delConfirm = ((await A.page.locator('.uk-sl-confirm').textContent()) ?? '').replace(/\s+/g, ' ');
  await A.page.locator('[data-sl="confirm-yes"]').click();
  const gone = await until('the cloud delete', async () => !(await listed()).some((s) => s.save_name === SAVE));
  await A.page.waitForFunction((n: string) => !document.querySelector(`.uk-sl-row[data-name="${n}"]`), SAVE, { timeout: 30000 }).catch(() => undefined);
  check(/Are you sure you want to delete the save file '.*'\? ?This action cannot be undone\./.test(delConfirm) && gone && (await row(A.page, SAVE).count()) === 0 && (await listed()).some((s) => s.save_name === GODOT_NAME), `A: Delete (Godot's confirm) removes its cloud copy from the relay and the list; the other player's save stays`);
  await A.page.locator('#sl-close').click();
  await topbarClick(B.page, '#btn-save-load');
  await B.page.locator('#save-load-dialog .uk-sl-title').waitFor({ state: 'visible' });
  await B.page.waitForFunction(() => !(document.getElementById('sl-refresh') as HTMLButtonElement | null)?.disabled, undefined, { timeout: 30000 });
  await B.page.locator('#sl-refresh').click();
  await B.page.waitForFunction(() => !(document.getElementById('sl-refresh') as HTMLButtonElement | null)?.disabled, undefined, { timeout: 30000 });
  check((await row(B.page, SAVE).count()) === 0 && (await row(B.page, GODOT_NAME).count()) === 1, 'B: Refresh no longer lists it (the Godot save is still there)');

  // 4b. a name another player also uses (the relay lists every player's saves, newest first): saving it asks nothing
  // (nothing of theirs is overwritten), and Delete removes my cloud copy even with their older one listed after it
  const SAME = 'Same name';
  const sput = await api('PUT', `/api/saves/${encodeURIComponent(SAME)}`, GODOT_PLAYER, { metadata: { ...godotMeta, save_info: { ...godotMeta.save_info, description: SAME } }, game_data: godotText });
  await new Promise((r) => setTimeout(r, 50)); // A's copy is the newer one (updated_at ms)
  await topbarClick(A.page, '#btn-save-load');
  await A.page.locator('#save-load-dialog .uk-sl-title').waitFor({ state: 'visible' });
  await A.page.waitForFunction((n: string) => document.querySelector(`.uk-sl-row[data-name="${n}"]`)?.getAttribute('data-ownership') === 'shared' && !(document.getElementById('sl-refresh') as HTMLButtonElement | null)?.disabled, SAME, { timeout: 30000 });
  await A.page.locator('#sl-name').fill(SAME);
  await A.page.locator('#sl-save').click();
  await A.page.waitForTimeout(150);
  const samePrompt = await A.page.locator('.uk-sl-confirm').count();
  const sameUp = await until('the same-name upload', async () => (await listed()).some((s) => s.save_name === SAME && s.owner_id === idA));
  const sameOrder = (await listed()).filter((s) => s.save_name === SAME).map((s) => (s.owner_id === idA ? 'A' : 'other'));
  check(sput.status === 200 && samePrompt === 0 && sameUp && sameOrder.join(',') === 'A,other', `A: saving "${SAME}", a name only another player had, asks no overwrite question and uploads under A's id (relay order: ${sameOrder.join(', ')})`);
  await A.page.locator('#sl-refresh').click();
  await A.page.waitForFunction(() => !(document.getElementById('sl-refresh') as HTMLButtonElement | null)?.disabled, undefined, { timeout: 30000 });
  await A.page.locator(`.uk-sl-row[data-name="${SAME}"][data-source="local"]`).click();
  await A.page.locator('#sl-delete').click();
  await A.page.locator('[data-sl="confirm-yes"]').click();
  const sameGone = await until('the same-name cloud delete', async () => !(await listed()).some((s) => s.save_name === SAME && s.owner_id === idA));
  await A.page.waitForFunction((n: string) => document.querySelector(`.uk-sl-row[data-name="${n}"]`)?.getAttribute('data-ownership') === 'shared' && !(document.getElementById('sl-refresh') as HTMLButtonElement | null)?.disabled, SAME, { timeout: 30000 }).catch(() => undefined);
  const sameRows = await A.page.locator(`.uk-sl-row[data-name="${SAME}"]`).evaluateAll((els: Element[]) => els.map((e: Element) => `${(e.textContent ?? '').replace(/ - .*$/, '')}|${e.getAttribute('data-ownership') ?? e.getAttribute('data-source')}`));
  await A.page.screenshot({ path: join(OUT, 'cloud-saves-same-name-deleted.png') });
  check(sameGone && (await listed()).some((s) => s.save_name === SAME && s.owner_id === GODOT_PLAYER) && sameRows.join(',') === `[Shared] ${SAME}|shared`, `A: Delete removes A's local and cloud copy of "${SAME}" though another player's older save of that name is listed; the list now shows only theirs (${sameRows.join(', ')})`);
  await A.page.locator('#sl-close').click();

  // 5. the relay goes down: the local save stands, the notice says the cloud copy failed; the list keeps the local rows
  relay.kill();
  await topbarClick(A.page, '#btn-save-load');
  await A.page.locator('#save-load-dialog .uk-sl-title').waitFor({ state: 'visible' });
  await A.page.locator('#sl-name').fill('Offline save');
  await A.page.locator('#sl-save').click();
  await row(A.page, 'Offline save').waitFor();
  const inIdb = (await idbNames(A.page)).includes('Offline save');
  const failedNote = await until('the upload failure', async () => (await lines(A.page)).some((l) => l.includes('save-load: Saved: Offline save — on this device only (cloud save failed: HTTP request failed')), 40000);
  const listFailed = await until('the list failure', async () => (await lines(A.page)).some((l) => l.includes("save-load: Couldn't reach the save server — showing local saves only")), 40000);
  await A.page.waitForFunction(() => !(document.getElementById('sl-refresh') as HTMLButtonElement | null)?.disabled, undefined, { timeout: 30000 });
  const msg = ((await A.page.locator('.uk-sl-msg').textContent().catch(() => '')) ?? '').trim();
  await A.page.screenshot({ path: join(OUT, 'cloud-saves-relay-down.png') });
  const upLine = (await lines(A.page)).find((l) => l.includes('save-load: Saved: Offline save — on this device only')) ?? '';
  check(inIdb && failedNote && (await rowText(A.page, 'Offline save')).startsWith('Offline save - '), `relay down: the save still lands in IndexedDB and the list; the notice: "${upLine.replace(/^.*save-load: /, '')}"`);
  check(listFailed && /Couldn't reach the save server/.test(msg) && (await row(A.page, 'Offline save').count()) === 1, `relay down: the list keeps the local saves; Godot's toast "${msg}"`);
  check(errors.length === 0, `no page errors (${errors.slice(0, 2).join(' | ')})`);
  await A.ctx.close();
  await B.ctx.close();
} catch (e) {
  check(false, `crashed: ${e instanceof Error ? e.stack : String(e)}`);
} finally {
  await browser.close();
  await srv.close();
  relay.kill();
  rmSync(home, { recursive: true, force: true });
}
say(`screenshots: ${OUT}`);
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
