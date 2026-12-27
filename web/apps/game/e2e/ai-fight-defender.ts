// The human defender of an AI fighter's staged melee, vs the AI in the game app (Y1, cf_g01 seq 206). When the AI's
// fighter pauses at hits_pending (FightPhase staged_fight_state), the room waits on the human defender for
// CONTINUE_TO_WOUNDS (validate: an AI attacker vs a human defender), and the board shows it as the spectator's
// "Show Wound Roll ▶" (flows.fightStagePause `spectating` = ctx.seats.isAi(fighter owner)). Before the fix the
// game's NetBoardSession built its context with no AI seat, so the button never rendered and the game stalled.
//
// SET-UP (data only, not under test): Z2's human-game stall dump (e2e/ai-fight-defender-scenarios/
// z2-stall-cf_g01-seq206.json.gz: the room's state a few results before the stall, R2 Fight) stored as a vs-AI room
// (the AI plays P1, the human P2) with its lobby record; the player opens it from the main menu's Resume list (a real
// click). From there the app's own AI plays P1 until its fighter pauses; the test then checks that P2's board shows
// "Show Wound Roll ▶", screenshots it, clicks it, and checks the room recorded P2's CONTINUE_TO_WOUNDS.
// Desktop (1280x900) and iPhone 13. Screenshots: web/test-results/game-ai-fight-defender/<device>-*.png
// Run (from web/): node apps/game/e2e/ai-fight-defender.ts
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { createEngineContext } from '@w40k/engine/engine-context';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { SeedSource } from '@w40k/engine/rng';
import { KvRoomStore, Room } from '@w40k/net';
import { saveGame } from '../src/core/lobby.ts';

type Page = any;
type Obj = { [k: string]: any };
const here = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(here, '..');
const web = resolve(app, '../..');
const OUT = join(web, 'test-results', 'game-ai-fight-defender');
mkdirSync(OUT, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => void process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const results: Array<{ ok: boolean; what: string }> = [];
const check = (ok: boolean, what: string): void => {
  results.push({ ok, what });
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};

// ── the stored vs-AI room (Node; the app restores it with its own context: ctxFor(rec.config)) ──
const dump = JSON.parse(gunzipSync(readFileSync(join(here, 'ai-fight-defender-scenarios/z2-stall-cf_g01-seq206.json.gz'))).toString('utf8')) as Obj;
const state0 = dump.before.state as Obj;
const AI = 1;
const HUMAN = 2;
function prepRoom(): { roomId: string; entries: Array<[string, string]> } {
  const st = structuredClone(state0);
  const mem = new Map<string, string>();
  const kv = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
  const roomId = `aifd-${Date.now().toString(36)}`;
  const label = 'ai fight defender e2e';
  const seed = 4101;
  const cfg = { mode: 'vs_ai', label, seed, aiSeed: seed + 1, inActionSeed: seed + 2, aiSeat: AI };
  const ctx = createEngineContext(nodeEngineData() as never, { initialState: st as never }, { seeds: new SeedSource({ testModeSeed: BigInt(seed), counter: 0 }), seats: { isAi: (p: number) => p === AI, networked: false } } as never);
  const room = Room.create({ room: roomId, ctx, state: st as never, tokens: { '1': 'local-1', '2': 'local-2' }, store: new KvRoomStore(kv), config: cfg, rngSeeds: 'none', shareRng: true, snapshotEvery: 25, keepResults: 400 } as never);
  saveGame(kv, { roomId, role: 'host', seat: HUMAN, token: `local-${HUMAN}`, code: '', label, createdAt: Date.now(), updatedAt: Date.now(), lastSeq: room.currentSeq } as never);
  return { roomId, entries: [...mem.entries()] };
}

// ── the app build, previewed with the engine-data mount ──
const GENERATED = join(web, 'packages/engine/src/data/generated');
type Req = { url?: string };
type Res = { setHeader(k: string, v: string): void; end(b: string | Uint8Array): void; statusCode: number };
function mount(req: Req, res: Res, next: () => void): void {
  const url = decodeURIComponent((req.url ?? '').split('?')[0]);
  const m = /\/engine-data\/([\w.-]+\.json)$/.exec(url);
  if (!m) return next();
  const file = join(GENERATED, m[1]);
  if (!existsSync(file)) {
    res.statusCode = 404;
    res.end('');
    return;
  }
  res.setHeader('content-type', 'application/json');
  res.end(readFileSync(file));
}
const { build, preview } = (await import('vite')) as unknown as { build(c: unknown): Promise<unknown>; preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> };
const outDir = join(web, '.build', 'game-e2e-ai-fight-defender');
// the app's test handle (window.__game) for the room checks
process.env.VITE_W40K_TEST_HOOK = '1';
const configFile = join(app, 'vite.config.mjs');
if (process.env.SKIP_BUILD !== '1' || !existsSync(outDir)) await build({ configFile, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
const plugin = { name: 'ai-fight-defender-mounts', configurePreviewServer(server: { middlewares: { use(fn: typeof mount): void } }) { server.middlewares.use(mount); } };
const srv = await preview({ configFile, logLevel: 'warn', plugins: [plugin], build: { outDir }, preview: { port: 0, host: '127.0.0.1', strictPort: false } });
const u0 = srv.resolvedUrls.local[0];
const base = u0.replace(/\/$/, '') + (u0.endsWith('/game/') ? '' : '/game');
say(`app ${base}/`);

const pw = (await import('playwright')) as any;
// the pre-installed Chromium (as the other e2e drivers)
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await pw.chromium.launch(exe ? { executablePath: exe } : {});

/** The room's log (the app's local room) and the state the human screen sees. */
const roomLog = (page: Page): Promise<Array<{ seq: number; by: number; type: string }>> =>
  page.evaluate(() => {
    const room = (window as any).__game?.play?.local?.room;
    return room ? room.log.map((r: any) => ({ seq: r.seq, by: r.by, type: String(r.action?.type ?? '') })) : [];
  });

async function runDevice(dev: 'desktop' | 'phone'): Promise<void> {
  const opts = dev === 'phone' ? { ...pw.devices['iPhone 13'] } : { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 };
  const ctx = await pinned(browser.newContext(opts));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: unknown) => errors.push(String(e)));
  const p = prepRoom();
  await page.goto(`${base}/`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  await page.evaluate((entries: Array<[string, string]>) => {
    for (const k of Object.keys(localStorage)) if (k.startsWith('w40k-net:') || k === 'w40k-game:online-games') localStorage.removeItem(k);
    for (const [k, v] of entries) localStorage.setItem(k, v);
  }, p.entries);
  await page.reload();
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  await page.locator(`#resume button[data-resume="${p.roomId}"]`).click();
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  check(true, `${dev}: the vs-AI game (AI = P${AI}, you = P${HUMAN}) opens from the Resume list at R${state0.meta.battle_round} Fight`);
  // the AI plays P1 until its fighter pauses (staged hits_pending): P2's board shows the spectator's reveal button
  const btn = page.locator('#fight-stage-continue', { hasText: /Show Wound Roll/ });
  const seen = await btn.first().waitFor({ state: 'visible', timeout: 120000 }).then(() => true, () => false);
  const info = await page.evaluate(() => {
    const st = (window as any).__game?.play?.local?.room?.state;
    const f = st?.phase_state?.fight ?? {};
    return { stage: f.staged_fight_state?.stage ?? null, fighter: f.active_fighter_id ?? null, owner: st?.units?.[f.active_fighter_id ?? '']?.owner ?? null, waiting: (window as any).__game?.play?.local?.room?.waitingOn?.() ?? null };
  });
  // the fight-stage dock in view (whatever its button reads), for the screenshot
  await page.locator('#fight-stage-continue').first().scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => undefined);
  await page.screenshot({ path: join(OUT, `${dev}-1-show-wound-roll.png`) });
  check(seen, `${dev}: the AI fighter ${info.fighter} (P${info.owner}) is paused at ${info.stage}; the room waits on P${info.waiting}; P${HUMAN}'s board shows "Show Wound Roll ▶"`);
  if (!seen) {
    const buttons = await page.evaluate(() => [...document.querySelectorAll('#board-host button')].filter((b) => (b as HTMLElement).offsetParent !== null).map((b) => b.textContent?.trim()).slice(0, 30));
    say(`   visible board buttons: ${JSON.stringify(buttons)}`);
    await ctx.close();
    return;
  }
  const before = (await roomLog(page)).length;
  await btn.first().click();
  await page.waitForFunction((n: number) => ((window as any).__game?.play?.local?.room?.log?.length ?? 0) > n, before, { timeout: 15000 }).catch(() => undefined);
  const after = await roomLog(page);
  const sent = after.slice(before);
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(OUT, `${dev}-2-after-reveal.png`) });
  check(sent.some((r) => r.type === 'CONTINUE_TO_WOUNDS' && r.by === HUMAN), `${dev}: the click sends P${HUMAN}'s CONTINUE_TO_WOUNDS and the game goes on (room: ${sent.map((r) => `P${r.by} ${r.type}`).slice(0, 6).join(', ') || 'nothing'})`);
  check(errors.length === 0, `${dev}: no page errors (${errors.slice(0, 2).join(' | ')})`);
  await ctx.close();
}

try {
  for (const dev of ['desktop', 'phone'] as const) await runDevice(dev);
} finally {
  await browser.close();
  await srv.close();
}
const failed = results.filter((r) => !r.ok);
say(`${results.length - failed.length}/${results.length} passed; screenshots in ${OUT}`);
process.exit(failed.length ? 1 : 0);
