// GODOT DEFECT Z1-GEL-1 in the game app (Playwright, Chromium desktop and iPhone 13): the melee Game Log of an AI
// fight. An AI attacker against an AI (or auto-allocating) defender resolves through FightPhase's monolith path
// (_process_roll_dice_auto, FightPhase.gd:1565-1584), which writes _emit_verbose_melee_combat_log once per weapon
// assignment over ALL the dice and never matches the melee dice contexts: the Game Log shows "Result: …" once per
// weapon and no hit / wound line. Fixed (meta.rules_profile lists Z1-GEL-1, as every new web game does): one block
// per weapon over its own dice ("Weapon: …", "To Hit: …", "To Wound: …"), then one Result line.
//
// SET-UP (data only, not under test): ork11e_o34_active (Orks P1 vs Custodes P2), Boyz Beta (Kustom Choppa + Choppas)
// and their Warboss moved into Engagement Range of Custodian Guard Alpha and marked as having charged, the room built in Node (@w40k/net Room, the app's
// hot-seat settings) as an AI-vs-AI "watch" game, entered at the FIGHT phase and stored with its lobby record; the
// page opens it from the main menu's Resume list (a real click) and the AIs play. Checked: the Game Log panel
// (#game-log) the player reads, its lines for the Boyz activation.
//   node apps/game/e2e/z1-melee-log.ts [--device desktop|phone|both]   (from web/; SKIP_BUILD=1 reuses the build)
// Screenshots: web/test-results/game-z1-melee-log/<device>-<profile>.png
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSave, Phase } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { createEngineContext, stampTokenLoadouts } from '@w40k/engine/engine-context';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { SeedSource } from '@w40k/engine/rng';
import { KvRoomStore, Room } from '@w40k/net';
import { applyRoomSystemWrites, transitionRoomToPhase } from '@w40k/game-test/room-host';
import { saveGame } from '../src/core/lobby.ts';
import { arg, check, launchBrowser, outDirFor, results, say, startApp } from './z3-cmc-lib.ts';

type Obj = { [k: string]: any };
const here = fileURLToPath(new URL('.', import.meta.url));
const repo = resolve(here, '../../../..');
const OUT = outDirFor('game-z1-melee-log');
const PX = 40;

const data = (): Obj => nodeEngineData() as Obj;
const ctxFor = (st: Obj, seed: number): any => createEngineContext(data() as never, { initialState: st as never }, { seeds: new SeedSource({ testModeSeed: BigInt(seed), counter: 0 }), seats: { isAi: () => true, networked: false } } as never);

interface Prepped { roomId: string; entries: Array<[string, string]> }

/** The fixture as an AI-vs-AI game at the FIGHT phase, Boyz Beta engaged with Custodian Guard Alpha; `fixed`: Z1-GEL-1. */
function prepRoom(fixed: boolean, seed: number): Prepped {
  const loaded = loadSave(readFileSync(join(repo, '40k/tests/saves/ork11e_o34_active.w40ksave')), { codec: nodeGzipCodec }) as any;
  if (!loaded.ok) throw new Error(`fixture: ${loaded.error}`);
  const st = loaded.state as Obj;
  st.stratagem_manager = { ...(st.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
  st.meta.phase = Phase.COMMAND;
  if (fixed) st.meta.rules_profile = { fixed: ['Z1-GEL-1'] };
  const mem = new Map<string, string>();
  const kv = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
  const roomId = `z1gel-${fixed ? 'fixed' : 'faithful'}-${Date.now().toString(36)}`;
  const label = `melee log · ${fixed ? 'fixed' : 'Godot-faithful'}`;
  const cfg = { mode: 'watch', label, seed, aiSeed: seed + 1, inActionSeed: seed + 2, aiSpeed: 0, watchDelayMs: 50 };
  const room = Room.create({ room: roomId, ctx: ctxFor(st, seed), state: st as never, tokens: { '1': 'local-1', '2': 'local-2' }, store: new KvRoomStore(kv), config: cfg, localEffect: (s: any) => void stampTokenLoadouts(s, (data() as Obj).loadout), rngSeeds: 'none', shareRng: true, snapshotEvery: 25, keepResults: 400 } as never);
  const started = room.start();
  if (!started.ok) throw new Error(`START_GAME: ${JSON.stringify(started)}`);
  // Boyz Beta (a Kustom Choppa Nob + Choppa Boyz: two melee weapons) and their Warboss 0.5" south, into Engagement
  // Range of Custodian Guard Alpha (rows 1.9" apart), charged this turn
  const s = room.state as Obj;
  const changes: Array<{ op: 'set'; path: string; value: unknown }> = [];
  for (const uid of ['U_BOYZ_B', 'U_WARBOSS_A']) {
    const u = structuredClone(s.units[uid]);
    for (const m of u.models) m.position = { x: m.position.x, y: m.position.y + 0.5 * PX };
    u.flags = { ...(u.flags ?? {}), charged_this_turn: true };
    changes.push({ op: 'set', path: `units.${uid}`, value: u });
  }
  applyRoomSystemWrites(room as never, 'z1-melee-log prep', changes as never);
  transitionRoomToPhase(room as never, Phase.FIGHT);
  saveGame(kv, { roomId, role: 'host', seat: 1, token: 'local-1', code: '', label, createdAt: Date.now(), updatedAt: Date.now(), lastSeq: room.currentSeq });
  return { roomId, entries: [...mem.entries()] };
}

const srv = await startApp();
const { browser, devices } = await launchBrowser();

async function resume(page: any, p: Prepped): Promise<void> {
  await page.goto(`${srv.base}/`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  await page.evaluate((entries: Array<[string, string]>) => {
    for (const k of Object.keys(localStorage)) if (k.startsWith('w40k-net:') || k === 'w40k-game:online-games') localStorage.removeItem(k);
    for (const [k, v] of entries) localStorage.setItem(k, v);
  }, p.entries);
  await page.reload();
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  await page.locator(`#resume button[data-resume="${p.roomId}"]`).click();
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
}

/** The Game Log panel's lines, oldest first (the panel lists the newest first). */
const logLines = (page: any): Promise<Array<{ entry: string; text: string }>> =>
  page.evaluate(() => [...document.querySelectorAll('#game-log .log-line')].map((e) => ({ entry: (e as HTMLElement).dataset.entry ?? '', text: e.textContent ?? '' })).reverse());

/** The Boyz activation's lines: from its "fights" header to the next activation's header. */
function boyzBlock(lines: Array<{ entry: string; text: string }>): Array<{ entry: string; text: string }> | null {
  const i = lines.findIndex((l) => l.entry === 'combat_header' && /^P1: Boyz fights /.test(l.text));
  if (i < 0) return null;
  let j = i + 1;
  while (j < lines.length && !(lines[j].entry === 'combat_header' && / fights /.test(lines[j].text)) && lines[j].entry !== '') j++;
  return lines.slice(i, j);
}

async function run(dev: 'desktop' | 'phone', fixed: boolean): Promise<void> {
  const tag = `[${dev} ${fixed ? 'fixed' : 'faithful'}]`;
  const ctx = await browser.newContext(dev === 'desktop' ? { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 } : { ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: unknown) => errors.push(String(e)));
  await resume(page, prepRoom(fixed, 4242));
  let block: Array<{ entry: string; text: string }> | null = null;
  for (let k = 0; k < 240 && !(block && block.some((l) => l.entry === 'combat_result' && /Result: /.test(l.text))); k++) {
    await page.waitForTimeout(250);
    block = boyzBlock(await logLines(page));
  }
  // let the activation's lines land, then stop the AIs for the screenshot
  await page.waitForTimeout(500);
  await page.evaluate(() => (window as any).__game?.watch?.pauseToggle?.()).catch(() => undefined);
  block = boyzBlock(await logLines(page));
  say(`${tag} Boyz block: ${JSON.stringify((block ?? []).map((l) => l.text))}`);
  check(block !== null, `${tag} the Game Log shows the Boyz activation ("P1: Boyz fights …")`);
  const weaponLines = (block ?? []).filter((l) => /^\s*Weapon: /.test(l.text));
  const resultLines = (block ?? []).filter((l) => l.entry === 'combat_result' && /^\s*Result: /.test(l.text));
  const hitLines = (block ?? []).filter((l) => /^\s*To Hit: /.test(l.text));
  if (fixed) {
    check(weaponLines.length >= 2, `${tag} one block per weapon: ${weaponLines.length} "Weapon:" lines (${weaponLines.map((l) => l.text.trim()).join(' / ')})`);
    check(hitLines.length === weaponLines.length, `${tag} each weapon block has its own To Hit line (${hitLines.length})`);
    const lastWeapon = (block ?? []).map((l) => /^\s*Weapon: /.test(l.text)).lastIndexOf(true);
    check(resultLines.length === 1 && (block ?? []).indexOf(resultLines[0]) > lastWeapon, `${tag} one Result line, after every weapon block (${resultLines.map((l) => l.text.trim()).join(' / ')})`);
    const saves = (block ?? []).filter((l) => / Saves vs /.test(l.text));
    check(saves.every((l) => !/Unknown Saves vs :/.test(l.text)), `${tag} the save lines name the target and weapon (${saves.map((l) => l.text.trim()).join(' / ')})`);
  } else {
    check(weaponLines.length === 0 && hitLines.length === 0, `${tag} Godot-faithful: no Weapon / To Hit line (the melee dice contexts are never matched)`);
    check(resultLines.length >= 2, `${tag} Godot-faithful: the Result line repeated once per weapon assignment (${resultLines.length})`);
  }
  await page.evaluate(() => document.getElementById('game-log')?.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: join(OUT, `${dev}-${fixed ? 'fixed' : 'faithful'}.png`) });
  check(errors.length === 0, `${tag} no page errors${errors.length ? ` (${errors.join(' | ').slice(0, 300)})` : ''}`);
  await ctx.close();
}

const which = arg('device', 'both');
for (const dev of ['desktop', 'phone'] as const) {
  if (which !== 'both' && which !== dev) continue;
  for (const fixed of [false, true]) await run(dev, fixed);
}
await browser.close();
await srv.close();
const failed = results.filter((r) => !r.ok).length;
say(`${results.length - failed}/${results.length} passed; screenshots in ${OUT}`);
process.exit(failed === 0 ? 0 : 1);
