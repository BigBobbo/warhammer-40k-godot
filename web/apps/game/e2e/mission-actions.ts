// The mission cards' actions in the real app (production build, Chromium): the board names what a unit can pick, a click
// starts the action, and the primary mission pays at the end of the turn (GODOT DEFECT MISSION-CARDS fixed: new games).
//   secure   Secure Asset: Start Action on the objective the unit stands on, 4 VP; without the click, 0 VP
//   surveil  Surveil the Foe: one button per enemy unit within 18" and visible, 4 VP
// SET-UP (data only, not under test): ork11e_o34_active (Orks P1 vs Custodes P2, round 2) cut down to a few units, player 1's Meganobz put
// on an objective, the two dispositions chosen, entered at player 1's Shooting phase as a hot-seat game and resumed from the menu.
//   node apps/game/e2e/mission-actions.ts     (from web/; SKIP_BUILD=1 reuses the build)
// Screenshots: web/test-results/game-mission-actions/.
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSave, Phase } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { Tx } from '@w40k/engine/core';
import { FIXED_DEFECT_IDS } from '@w40k/engine/engine';
import { initializeDispositions11e } from '@w40k/engine/missions/primary';
import { createEngineContext, stampTokenLoadouts } from '@w40k/engine/engine-context';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { SeedSource } from '@w40k/engine/rng';
import { KvRoomStore, Room } from '@w40k/net';
import { transitionRoomToPhase } from '@w40k/game-test/room-host';
import { saveGame } from '../src/core/lobby.ts';
import { advance } from './plan-helpers.ts';
import { check, launchBrowser, outDirFor, results, say, startApp } from './z3-cmc-lib.ts';

type Obj = { [k: string]: any };
const repo = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..');
const OUT = outDirFor('game-mission-actions');
const UNIT = 'U_MEGANOBZ_A';
const KEEP = [UNIT, 'U_BREAKA_BOYZ_A', 'U_FLASH_GITZ_A', 'U_BLADE_CHAMPION_A', 'U_BLADE_CHAMPION_C', 'U_CUSTODIAN_GUARD_D', 'U_CUSTODIAN_GUARD_C'];
const data = nodeEngineData() as Obj;
const ctxFor = (st: Obj): any => createEngineContext(data as never, { initialState: st as never }, { seeds: new SeedSource({ testModeSeed: 77n, counter: 0 }), seats: { isAi: () => false, networked: false } } as never);

function prepRoom(own: string, foe: string): { roomId: string; entries: Array<[string, string]> } {
  const loaded = loadSave(readFileSync(join(repo, '40k/tests/saves/ork11e_o34_active.w40ksave')), { codec: nodeGzipCodec }) as any;
  if (!loaded.ok) throw new Error(`fixture: ${loaded.error}`);
  const st = loaded.state as Obj;
  st.stratagem_manager = { ...(st.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
  st.meta = { ...st.meta, phase: Phase.COMMAND, edition: 11, rules_profile: { fixed: [...FIXED_DEFECT_IDS] } };
  // a few units a side, none in combat: the turn after the action is short
  st.units = Object.fromEntries(KEEP.map((id) => [id, st.units[id]]));
  for (const m of st.units[UNIT].models) m.position = { x: m.position.x, y: m.position.y + 8 * 40 };
  initializeDispositions11e(ctxFor(st), st as never, new Tx(st as never), own, foe);
  const mem = new Map<string, string>();
  const kv = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
  const roomId = `mission-${own}-${Date.now().toString(36)}`;
  const cfg = { mode: 'hotseat', label: 'mission actions', seed: 77, aiSeed: 78, inActionSeed: 79 };
  const room = Room.create({ room: roomId, ctx: ctxFor(st), state: st as never, tokens: { '1': 'local-1', '2': 'local-2' }, store: new KvRoomStore(kv), config: cfg, localEffect: (s: any) => void stampTokenLoadouts(s, data.loadout), rngSeeds: 'none', shareRng: true, snapshotEvery: 25, keepResults: 400 } as never);
  const started = room.start();
  if (!started.ok) throw new Error(`START_GAME: ${JSON.stringify(started)}`);
  transitionRoomToPhase(room as never, Phase.SHOOTING);
  saveGame(kv, { roomId, role: 'host', seat: 1, token: 'local-1', code: '', label: 'mission actions', createdAt: Date.now(), updatedAt: Date.now(), lastSeq: room.currentSeq });
  return { roomId, entries: [...mem.entries()] };
}

const srv = await startApp();
const { browser } = await launchBrowser();
const now = (page: any): Promise<Obj> => page.evaluate(() => { const s = (window as any).__game.play.local.room.state; return { phase: s.meta.phase, active: s.meta.active_player, vp: Number(s.players['1'].primary_vp ?? 0), unit: s.units.U_MEGANOBZ_A.flags, card: s.mission_manager.player_primary_missions['1'].name, state: s.mission_manager.primary_state_11e['1'] }; });

async function play(name: string, own: string, foe: string, act: (page: any) => Promise<void>, want: number): Promise<void> {
  const p = prepRoom(own, foe);
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })).newPage();
  const errors: string[] = [];
  page.on('pageerror', (e: unknown) => errors.push(String(e)));
  await page.goto(`${srv.base}/`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  await page.evaluate((entries: Array<[string, string]>) => { for (const [k, v] of entries) localStorage.setItem(k, v); }, p.entries);
  await page.reload();
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  await page.locator(`#resume button[data-resume="${p.roomId}"]`).click();
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  await page.waitForTimeout(2500);
  const before = await now(page);
  await act(page);
  // the rest of player 1's turn, by the board's own buttons
  for (let i = 0; i < 80 && (await now(page)).active === 1; i++) {
    // the phase button, then the same button in the phase summary
    const end = page.getByRole('button', { name: /^End .*(Phase|Turn)$/ }).last();
    if (await end.count() && await end.isEnabled()) await end.click({ timeout: 3000 }).catch(() => undefined);
    else await advance(page);
    await page.waitForTimeout(250);
  }
  const after = await now(page);
  check(after.active === 2, `${name}: player 1's turn ended`);
  check(after.vp - before.vp === want, `${name}: ${String(after.card)} paid ${after.vp - before.vp} VP at the end of the turn (want ${want})`);
  await page.waitForTimeout(3000);
  await page.screenshot({ path: join(OUT, `${name}-after.png`) });
  check(errors.length === 0, `${name}: no page errors${errors.length ? ` (${errors.join(' | ').slice(0, 300)})` : ''}`);
  await page.close();
}

/** Selects the unit as a player does and reads its Start Action buttons. */
async function buttons(page: any): Promise<string[]> {
  await page.locator(`#board-host svg [data-unit="${UNIT}"]`).first().click({ force: true });
  const shoot = page.locator(`#board-host button[data-action-type="SELECT_SHOOTER"][data-unit="${UNIT}"]`).first();
  if (!(await page.locator('#board-host [id^="start-action-"]').count()) && await shoot.count()) await shoot.click();
  // no stratagem on the unit selected to shoot
  const none = page.locator('#decline-window, button:has-text("No stratagem")').first();
  await none.waitFor({ timeout: 3000 }).catch(() => undefined);
  if (await none.count()) await none.click();
  await page.waitForSelector(`#shoot-actions[data-unit="${UNIT}"] [id^="start-action-"]`, { timeout: 10000 }).catch(() => undefined);
  await page.waitForTimeout(400);
  return page.locator('#board-host [id^="start-action-"]').allTextContents();
}

await play('secure', 'priority_assets', 'take_and_hold', async (page) => {
  const b = await buttons(page);
  say(`  buttons: ${JSON.stringify(b)}`);
  check(b.length === 1 && /Secure Asset — NML 2 \(4 VP\)/.test(b[0]), 'secure: one Start Action button, naming the objective and its 4 VP');
  await page.locator('#board-host #start-action-0').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(OUT, 'secure-buttons.png') });
  await page.click('#board-host #start-action-0');
  await page.waitForTimeout(800);
  check(/^mission_secure_asset/.test((await now(page)).unit.performing_action ?? ''), 'secure: the unit is performing the action');
}, 4);
await play('secure-not-started', 'priority_assets', 'take_and_hold', async () => undefined, 0);
await play('surveil', 'reconnaissance', 'disruption', async (page) => {
  const b = await buttons(page);
  say(`  buttons: ${JSON.stringify(b)}`);
  check(b.length >= 2 && b.every((x) => /^Start Action: Surveil the Foe — /.test(x)), `surveil: one button per enemy unit it can surveil (${b.length})`);
  await page.locator('#board-host #start-action-0').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(OUT, 'surveil-buttons.png') });
  await page.click('#board-host #start-action-0');
  await page.waitForTimeout(800);
  const n = await now(page);
  check(n.state.surveilled_this_turn.length === 1 && n.unit.performing_action === '', 'surveil: it completed at once');
}, 9); // 4 for the action, 5 for no opponent's operation markers on the battlefield (round 2 on)

await browser.close();
await srv.close();
const failed = results.filter((r) => !r.ok).length;
say(`${results.length - failed}/${results.length} passed; screenshots in ${OUT}`);
process.exit(failed === 0 ? 0 : 1);
