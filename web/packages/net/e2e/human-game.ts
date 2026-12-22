// Phase 6 exit, HUMAN-SEAT variant: P1 is played by AI4's AiDriver in its
// browser (lockstep replica, ai-game/), P2 is a HUMAN seat — the engine pauses
// for P2's choices (stratagem windows, saves, fight steps), the room routes them
// as decisions, and the human page (human-game/: @w40k/board's BoardUI over
// NetBoardSession) shows them as buttons. This runner is P2's player: whenever
// the room waits on P2 it CLICKS a button on page 2 (a passive player: answers
// prompts — declining where it can — and ends its phases; fights when the
// rules force it). Starts at cf_g01's first COMMAND phase (the recorded
// deployment). Mid-game: page 2 reloaded (rejoin by token), the room host
// restarted from SQLite. Asserts game end, equal final hashes on both pages and
// the room, 0 desyncs; reports clicks vs assisted moves.
//   node packages/net/e2e/human-game.ts [--out DIR]   (needs @w40k/ai's driver + @w40k/board + Y4's human save allocation)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import type { Page } from 'playwright';
import type { State } from '@w40k/engine/core';
import { fromBundle, stampTokenLoadouts } from '@w40k/engine/engine-context';
import { computeStateHash } from '@w40k/engine/state';
import { aiDataFrom } from '@w40k/ai';
import { firstActionInPhase, stateBeforeAction } from '@w40k/board/bundle';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { Room, stateHashes } from '../src/index.ts';
import { WsRoomHost } from '../src/ws-host.ts';
import { openNodeSqliteStore } from '../src/node-sqlite.ts';
import { lockstepContext } from './ai-game/seat.ts';

declare const process: { argv: string[]; env: { [k: string]: string | undefined }; stdout: { write(s: string): void }; exitCode: number; exit(n: number): never };

type Dict = { [key: string]: unknown };
/** A typed view of the untyped JSON game state: what the diagnostics read (also inside page.evaluate). */
interface StateView {
  meta: { active_player?: number; phase?: number; battle_round?: number };
  units?: { [id: string]: { owner?: number; models?: Array<{ alive?: boolean }> } };
  phase_state?: { fight?: { [key: string]: unknown; active_fighter_id?: string; current_selecting_player?: number; staged_fight_state?: { stage?: string } } };
}
/** The AI page's test handle (e2e/ai-game: window.__seat), as read inside page.evaluate. */
interface SeatWindow {
  __seat: {
    ai: { ring: string[]; lastOutcome: unknown; replica: { inFlight: unknown; mismatches: unknown[]; resyncs: number }; driver: { state: StateView; available(): Array<{ type: string }>; isAi(p: number): boolean; o: { aiSeats?(p: number): boolean }; evaluateAndAct(): unknown } };
    link: { client: { rejections: unknown[] } };
  };
}
/** The human page's test handle (e2e/human-game: window.__human), as read inside page.evaluate. */
interface HumanWindow {
  __human: { seat: number; session: { state: StateView }; ui: { select(id: string): void; availableActions?(): unknown }; link: { client: { rejections: unknown[] } } };
}
const here = fileURLToPath(new URL('.', import.meta.url));
const web = resolve(here, '../../..');
const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const out = resolve(arg('out', join(web, 'test-results', 'net')));
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s: string): void => process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}\n`);
const failures: string[] = [];
const check = (ok: boolean, what: string): void => {
  say(`${ok ? 'PASS' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

// ---- the room: cf_g01 at its first COMMAND phase (Godot's recorded deployment), P2 human
const bundle = JSON.parse(gunzipSync(readFileSync(join(web, 'packages/engine/test/fixtures/replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz'))).toString());
const source = fromBundle(bundle, 'cf_g01');
const k = firstActionInPhase(bundle, 6);
const step = source.steps.findIndex((s) => s.kind === 'action' && s.actionIndex === k - 1);
const counter0 = (step > 0 ? source.steps[step - 1].rngCounterAfter : undefined) ?? source.rng?.counter ?? 0;
const entry = stateBeforeAction(bundle, k);
const tables = nodeEngineData();
const aiData = aiDataFrom(JSON.parse(readFileSync(join(web, 'packages/ai/src/data/generated/ai-data.json'), 'utf8')));
const IN_ACTION = { aiData, seed: 777 };
const HUMAN = [2];
const localEffect = (s: State): void => void stampTokenLoadouts(s, tables.loadout);
const TOKENS = { '1': 'tok-p1', '2': 'tok-p2' };
const rng0 = { testModeSeed: String(source.rng?.testModeSeed ?? 0), counter: counter0 };
const dir = mkdtempSync(join(tmpdir(), 'w40k-human-'));
const dbFile = join(dir, 'rooms.db');
let store = openNodeSqliteStore(dbFile);
const roomOpts = { rngSeeds: 'none' as const, localEffect, shareRng: true, snapshotEvery: 50, keepResults: 300 };
let room = Room.create({ room: 'cf_g01_h', ctx: lockstepContext(tables, entry, rng0, IN_ACTION, HUMAN), state: entry, tokens: TOKENS, store, config: { root: 'cf_g01', human: HUMAN }, ...roomOpts });
say(`room at action #${k} (R${entry.meta.battle_round} phase ${entry.meta.phase}, active P${entry.meta.active_player}), seed counter ${counter0}; P2 human`);
let host = new WsRoomHost({ rooms: (c) => (c === room.id ? room : null) });
const port = await host.start();
const ws = encodeURIComponent(`ws://127.0.0.1:${port}/net/v1`);

// ---- pages
const { build, preview } = (await import('vite')) as unknown as {
  build(c: unknown): Promise<unknown>;
  preview(c: unknown): Promise<{ resolvedUrls: { local: string[] }; close(): Promise<void> }>;
};
const servers: Array<{ resolvedUrls: { local: string[] }; close(): Promise<void> }> = [];
async function serve(name: string): Promise<string> {
  const config = { root: resolve(here, name), logLevel: 'warn', configFile: false, build: { outDir: join(web, '.build', `net-${name}-e2e`), emptyOutDir: true, target: 'es2022', minify: false, assetsInlineLimit: 0 } };
  await build(config);
  const srv = await preview({ ...config, preview: { port: 0, strictPort: false } });
  servers.push(srv);
  return srv.resolvedUrls.local[0];
}
const aiBase = await serve('ai-game');
const humanBase = await serve('human-game');
const { chromium } = await import('playwright');
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const pages: { [seat: number]: Page } = {};
const attr = async (seat: number, n: string): Promise<string> => (await pages[seat].locator('#net').getAttribute(n)) ?? '';
const shot = (name: string, seats = [1, 2]): Promise<unknown> => Promise.all(seats.map((s) => pages[s].screenshot({ path: join(out, `human-p${s}-${name}.png`), fullPage: true })));
const stats = { clicks: 0, assisted: 0, refused: 0, byKind: {} as { [k: string]: number }, trace: [] as string[] };
let finalCheck = false;

/** P2's choice on page 2: the selector of the button to click (null: nothing to press). */
async function choose(bad: string[]): Promise<{ sel: string; label: string; kind: string } | null> {
  return pages[2].evaluate((badTypes: string[]) => {
    const all = (sel: string): HTMLButtonElement[] => [...document.querySelectorAll(sel)].filter((b) => !(b as HTMLButtonElement).disabled) as HTMLButtonElement[];
    const ok = (b: HTMLButtonElement): boolean => !badTypes.includes(b.dataset.actionType ?? b.dataset.ui ?? '');
    const mark = (b: HTMLButtonElement, kind: string): { sel: string; label: string; kind: string } => {
      document.querySelectorAll('[data-e2e-pick]').forEach((x) => x.removeAttribute('data-e2e-pick'));
      b.setAttribute('data-e2e-pick', '1');
      return { sel: '[data-e2e-pick="1"]', label: `${b.dataset.actionType ?? b.dataset.ui}: ${b.textContent?.trim().slice(0, 60)}`, kind };
    };
    // a player moves the game on: undo-type buttons only when nothing else is offered
    const undo = /^(CANCEL_|UNDO|RESET_|UNDECLARE_|DESELECT)/;
    const prefer = (bs: HTMLButtonElement[], re: RegExp): HTMLButtonElement | undefined => {
      const okd = bs.filter(ok);
      const fwd = okd.filter((b) => !undo.test(b.dataset.actionType ?? ''));
      const pool = fwd.length > 0 ? fwd : okd;
      return pool.find((b) => re.test(b.dataset.actionType ?? b.dataset.ui ?? '')) ?? pool[0];
    };
    const passive = /^(DECLINE|SKIP|END_|PASS|NO_)|decline-window/;
    const room = all('.decision.room button[data-ui="room-decide"]');
    if (room.length) { const b = prefer(room, passive); if (b) return mark(b, 'room decision'); }
    const dw = all('#decline-window');
    if (dw.length && ok(dw[0])) return mark(dw[0], 'stratagem window');
    const dec = all('#decision button');
    if (dec.length) { const b = prefer(dec, passive); if (b) return mark(b, 'prompt'); }
    const phase = all('#phase-actions button');
    if (phase.length) { const b = prefer(phase, passive); if (b) return mark(b, 'phase action'); }
    // attacks assigned: resolve them before assigning again
    const commit = all('#actions button').filter(ok).find((b) => /^(CONFIRM_AND_RESOLVE_ATTACKS|ROLL_DICE)$/.test(b.dataset.actionType ?? ''));
    if (commit) return mark(commit, 'unit action');
    // a reactive offer of the engine (Epic Challenge, ...) is answered before attacking
    const reactive = all('#actions button').filter(ok).filter((b) => /^(USE|DECLINE)_/.test(b.dataset.actionType ?? ''));
    if (reactive.length) return mark(reactive.find((b) => /^DECLINE_/.test(b.dataset.actionType ?? '')) ?? reactive[0], 'unit action');
    const ft = all('#fight-targets button[data-ui="fight-target"]').filter(ok);
    const atk = all('#weapons button[data-ui="attack"]').filter(ok);
    if (atk.length) return mark(atk[0], 'fight: attack');
    if (ft.length) return mark(ft[0], 'fight: target');
    const acts = all('#actions button');
    if (acts.length) { const b = prefer(acts, passive); if (b) return mark(b, 'unit action'); }
    return null;
  }, bad);
}

/** No button fits: select each own unit until the board offers something (the panel lists the selected unit's actions). */
async function selectOwnUnits(bad: string[] = []): Promise<boolean> {
  return pages[2].evaluate((badTypes: string[]) => {
    // a unit's own offers (its #actions and the fight panel), not the phase buttons shown for every unit
    const offers = (): boolean => [...document.querySelectorAll('#actions button:not([disabled]), #fight-targets button:not([disabled]), #weapons button:not([disabled])')].some((b) => !badTypes.includes((b as HTMLElement).dataset.actionType ?? (b as HTMLElement).dataset.ui ?? '') && !/^(CANCEL_|UNDO|RESET_|UNDECLARE_|DESELECT)/.test((b as HTMLElement).dataset.actionType ?? ''));
    const h = (window as unknown as HumanWindow).__human;
    const st = h.session.state;
    // the engine's active fighter first (its attack panel: targets, then weapons)
    const fid = String(st.phase_state?.fight?.active_fighter_id ?? '');
    if (fid !== '' && Number(st.units?.[fid]?.owner) === h.seat) {
      h.ui.select(fid);
      if (offers()) return true;
    }
    for (const [id, u] of Object.entries(st.units ?? {})) {
      if (Number(u.owner) !== h.seat || !u.models?.some((m) => m.alive !== false)) continue;
      h.ui.select(id);
      if (offers()) return true;
    }
    return false;
  }, bad);
}

try {
  for (const [seat, url] of [[1, `${aiBase}?ws=${ws}&room=cf_g01_h&seat=1&token=${TOKENS['1']}&aiSeed=${Number(bundle.seed?.ai_seed ?? 1) + 1}&inActionSeed=${IN_ACTION.seed}&human=2&started=1`], [2, `${humanBase}?ws=${ws}&room=cf_g01_h&seat=2&token=${TOKENS['2']}`]] as Array<[number, string]>) {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 860 }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => failures.push(`page ${seat} error: ${String(e)}`));
    page.on('console', (m) => {
      if (m.type?.() === 'error' && !m.text().includes('WebSocket')) failures.push(`page ${seat} console error: ${m.text()}`);
    });
    await page.goto(url);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 120000 });
    pages[seat] = page;
  }
  say('pages ready');
  let reloadedAt = -1;
  let restartedAt = -1;
  let promptShot = false;
  let last = { seq: -1, at: Date.now() };
  const bad: { seq: number; types: string[] } = { seq: -1, types: [] };
  for (;;) {
    if (room.state.meta?.game_ended === true || room.gameOver !== null) break;
    const seq = room.currentSeq;
    if (seq !== last.seq) {
      if (Math.floor(seq / 100) !== Math.floor(last.seq / 100)) say(`progress: seq ${seq}, R${room.state.meta?.battle_round} phase ${room.state.meta?.phase}, active P${room.state.meta?.active_player}, human clicks ${stats.clicks}; last: ${stats.trace.slice(-8).join(' | ')}; room: ${(room as unknown as { log: Array<{ by: number; action: { type: string; actor_unit_id?: string; unit_id?: string } }> }).log.slice(-8).map((r) => `P${r.by} ${r.action.type}${r.action.actor_unit_id ?? r.action.unit_id ? ` ${r.action.actor_unit_id ?? r.action.unit_id}` : ''}`).join(', ')}; waitingOn P${room.waitingOn()}, decisions ${JSON.stringify(room.openDecisions().map((d) => [d.kind, d.player]))}, last result ${JSON.stringify(seq > 0 ? ((room.lastResult() as unknown as { result?: { message?: string } }).result?.message ?? '') : '').slice(0, 200)}`);
      last = { seq, at: Date.now() };
    }
    if (Date.now() - last.at > 45000) {
      const ring = await pages[1].evaluate(() => JSON.stringify({ ring: (window as unknown as SeatWindow).__seat.ai.ring.slice(-14), last: (window as unknown as SeatWindow).__seat.ai.lastOutcome, inflight: (window as unknown as SeatWindow).__seat.ai.replica.inFlight, mism: (window as unknown as SeatWindow).__seat.ai.replica.mismatches.slice(-3), rej: (window as unknown as SeatWindow).__seat.link.client.rejections.slice(-3) })).catch((e: unknown) => String(e));
      say(`AI page at stall: ${ring}`);
      const drv = await pages[1].evaluate(() => { const d = (window as unknown as SeatWindow).__seat.ai.driver; const st = d.state; return JSON.stringify({ avail: d.available().map((a) => a.type), isAi1: d.isAi(1), isAi2: d.isAi(2), aiSeats2: d.o.aiSeats?.(2), active: st.meta.active_player, fighter: st.phase_state?.fight?.active_fighter_id, owner: st.units?.[st.phase_state?.fight?.active_fighter_id ?? '']?.owner, sel: st.phase_state?.fight?.current_selecting_player, stage: st.phase_state?.fight?.staged_fight_state?.stage, outcome: d.evaluateAndAct() }); }).catch((e: unknown) => String(e));
      say(`AI driver at stall: ${drv}`);
      const hp = await pages[2].evaluate(() => JSON.stringify({ net: { ...document.getElementById('net')!.dataset }, buttons: [...document.querySelectorAll('button')].filter((b) => !(b as HTMLButtonElement).disabled && (b as HTMLElement).offsetParent !== null).map((b) => `${(b as HTMLElement).dataset.ui ?? ''}/${(b as HTMLElement).dataset.actionType ?? ''}: ${b.textContent?.trim().slice(0, 40)}`), rej: (window as unknown as HumanWindow).__human.link.client.rejections.slice(-3) })).catch((e: unknown) => String(e));
      say(`human page at stall: ${hp}`);
      const h = room.ctx.registry.get(Number(room.state.meta.phase)) as unknown as { availableActions?: (c: unknown, s: unknown) => unknown } | undefined;
      let av: unknown = 'n/a';
      try {
        av = h?.availableActions?.(room.ctx, structuredClone(room.state));
      } catch (e) {
        av = String(e);
      }
      say(`room decisions: ${JSON.stringify(room.openDecisions()).slice(0, 1500)}; engine offers: ${String(JSON.stringify(av)).slice(0, 1500)}`);
      const tail = (room as unknown as { log: Array<{ seq: number; by: number; action: Dict; result?: Dict }> }).log.slice(-10);
      say(`last results:\n${tail.map((r) => `  #${r.seq} P${r.by} ${JSON.stringify({ ...r.action, _ai_assignment: undefined, _ai_model_destinations: undefined }).slice(0, 260)} -> ${JSON.stringify(r.result ? { message: r.result.message, trigger_counter_offensive: r.result.trigger_counter_offensive, staged: r.result.staged_pause ?? r.result.stage } : null).slice(0, 200)}`).join('\n')}`);
      say(`shooting locals: ${JSON.stringify(Object.fromEntries(Object.entries((room.state.phase_state?.shooting ?? {}) as Dict).filter(([k, v]) => /awaiting|pending|active_shooter|resolution|reactive/.test(k) && v !== null && v !== '' && v !== false && !(Array.isArray(v) && v.length === 0)))).slice(0, 1500)}`);
      say(`AI ring tail: ${await pages[1].evaluate(() => JSON.stringify((window as unknown as SeatWindow).__seat.ai.ring.slice(-8))).catch(() => '?')}`);
      say(`last result data: ${JSON.stringify((room.lastResult() as unknown as { result?: Dict }).result ?? null).slice(0, 800)}`);
      say(`fight locals: ${JSON.stringify(Object.fromEntries(Object.entries((room.state.phase_state?.fight ?? {}) as Dict).filter(([k]) => /awaiting|staged|active_fighter|counter|selecting/.test(k)))).slice(0, 1200)}`);
      failures.push(`stalled at seq ${seq} (phase ${room.state.meta.phase}, R${room.state.meta.battle_round}, active P${room.state.meta.active_player}, waiting on P${room.waitingOn()}, decisions ${JSON.stringify(room.openDecisions().map((d) => [d.kind, d.player]))})`);
      break;
    }
    if (reloadedAt < 0 && seq > 150) {
      reloadedAt = seq;
      say(`reloading page 2 (the human) at seq ${seq}`);
      await pages[2].reload();
      await pages[2].waitForSelector('body[data-ready="1"]', { timeout: 120000 });
    }
    if (restartedAt < 0 && reloadedAt > 0 && seq > 350) {
      restartedAt = seq;
      say(`restarting the room host at seq ${seq} (SQLite)`);
      await host.close();
      store.close();
      await new Promise((r) => setTimeout(r, 1200));
      await shot('2-host-down');
      store = openNodeSqliteStore(dbFile);
      room = Room.restore(store, 'cf_g01_h', () => lockstepContext(tables, entry, rng0, IN_ACTION, HUMAN), roomOpts);
      host = new WsRoomHost({ port, rooms: (c) => (c === room.id ? room : null) });
      await host.start();
      say(`room restored at seq ${room.currentSeq}`);
    }
    // the human's turn?
    const [waiting, pending, connected, pseq] = await Promise.all(['data-waiting', 'data-pending', 'data-connected', 'data-seq'].map((n) => attr(2, n).catch(() => '')));
    if (waiting !== 'me' || pending === 'true' || connected !== 'true' || Number(pseq) !== room.currentSeq) {
      await new Promise((r) => setTimeout(r, 150));
      continue;
    }
    if (bad.seq !== room.currentSeq) {
      bad.seq = room.currentSeq;
      bad.types = [];
    }
    let pick = await choose(bad.types);
    if (pick === null && (await selectOwnUnits(bad.types))) pick = await choose(bad.types);
    if (pick !== null && /^(CANCEL_|UNDO|RESET_|UNDECLARE_|DESELECT)/.test(pick.label) && (await selectOwnUnits(bad.types))) {
      const fwd = await choose(bad.types);
      if (fwd !== null && !/^(CANCEL_|UNDO|RESET_|UNDECLARE_|DESELECT)/.test(fwd.label)) pick = fwd;
    }
    if (pick === null) {
      // nothing on screen fits: the engine's first legal action for P2, through the board session (counted)
      const done = await pages[2].evaluate(() => {
        const h = (window as unknown as HumanWindow).__human;
        const av = h.ui.availableActions?.() ?? null;
        void av;
        return false;
      });
      if (!done) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      stats.assisted += 1;
      continue;
    }
    if (/CANCEL_/.test(pick.label) && !stats.trace.some((t) => t.startsWith('DUMP'))) {
      const dump = await pages[2].evaluate(() => JSON.stringify([...document.querySelectorAll('button, [data-ui]')].filter((b) => (b as HTMLElement).offsetParent !== null).map((b) => `${(b as HTMLElement).closest('[id]')?.id ?? ''}>${(b as HTMLElement).dataset.ui ?? ''}/${(b as HTMLElement).dataset.actionType ?? ''}${(b as HTMLButtonElement).disabled ? '(disabled)' : ''}: ${b.textContent?.trim().slice(0, 50)}`))).catch((e: unknown) => String(e));
      stats.trace.push('DUMP');
      say(`controls when only a cancel fits (seq ${room.currentSeq}): ${dump}`);
      const flow = await pages[2].evaluate(() => JSON.stringify({ fight: (window as unknown as HumanWindow).__human.session.state.phase_state?.fight ? Object.fromEntries(Object.entries((window as unknown as HumanWindow).__human.session.state.phase_state?.fight ?? {}).filter(([k, v]) => /select|active|pile|stage|pending|awaiting|current/i.test(k) && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0))) : null })).catch((e: unknown) => String(e));
      say(`fight state: ${flow.slice(0, 1500)}`);
    }
    if (pick.kind === 'fight: attack' && stats.trace.filter((t) => t.includes('fight: attack')).length === 2 && !stats.trace.includes('DUMP2')) {
      stats.trace.push('DUMP2');
      const dump = await pages[2].evaluate(() => JSON.stringify([...document.querySelectorAll('button')].filter((b) => (b as HTMLElement).offsetParent !== null).map((b) => `${(b as HTMLElement).closest('[id]')?.id ?? ''}>${(b as HTMLElement).dataset.ui ?? ''}/${(b as HTMLElement).dataset.actionType ?? ''}${(b as HTMLButtonElement).disabled ? '(disabled)' : ''}: ${b.textContent?.trim().slice(0, 40)}`))).catch((e: unknown) => String(e));
      const h = room.ctx.registry.get(Number(room.state.meta.phase)) as unknown as { availableActions?: (c: unknown, s: unknown) => unknown } | undefined;
      say(`repeat attack at seq ${room.currentSeq}: controls ${dump}; engine offers ${JSON.stringify(h?.availableActions?.(room.ctx, structuredClone(room.state))).slice(0, 1200)}; fight ${JSON.stringify(room.state.phase_state?.fight?.confirmed_attacks ?? null).slice(0, 300)} pending ${JSON.stringify(room.state.phase_state?.fight?.pending_attacks ?? null).slice(0, 300)}`);
    }
    if (!promptShot && pick.kind === 'room decision') {
      promptShot = true;
      await shot('1-human-prompt', [2]);
    }
    const before = { seq: room.currentSeq, rej: Number(await attr(2, 'data-rejections')) };
    // the board re-renders on every message: a marked button can be gone before the click (pick again)
    if (!(await pages[2].click(pick.sel, { timeout: 2000 }).then(() => true, () => false))) continue;
    stats.clicks += 1;
    stats.trace.push(`#${room.currentSeq} ${pick.kind} ${pick.label}`);
    if (stats.trace.length > 40) stats.trace.shift();
    stats.byKind[pick.kind] = (stats.byKind[pick.kind] ?? 0) + 1;
    await pages[2].waitForFunction((b: { seq: number; rej: number }) => { const n = document.getElementById('net')!; return Number(n.dataset.seq) > b.seq || Number(n.dataset.rejections) > b.rej; }, before, { timeout: 5000 }).catch(() => undefined);
    if (Number(await attr(2, 'data-rejections')) > before.rej || room.currentSeq === before.seq) {
      stats.refused += 1;
      bad.types.push(pick.label.split(':')[0]);
      const rej = await pages[2].evaluate(() => JSON.stringify((window as unknown as HumanWindow).__human.link.client.rejections.at(-1) ?? null)).catch(() => '?');
      say(`human click refused/no effect at seq ${before.seq}: ${pick.label} -> ${rej}`);
    }
  }
  say(`human clicks: ${stats.clicks} (${JSON.stringify(stats.byKind)}), refused ${stats.refused}, assisted ${stats.assisted}`);
  check(reloadedAt > 0, `page 2 (human) reloaded mid-game (seq ${reloadedAt})`);
  check(restartedAt > 0, `room host restarted from SQLite mid-game (seq ${restartedAt})`);
  check(room.state.meta?.game_ended === true, `game end reached: round ${room.state.meta?.battle_round}, winner P${room.state.meta?.winner}, ${room.currentSeq} results`);
  check(stats.clicks > 20 && stats.assisted === 0, `the human seat was played by clicking the board's buttons only (${stats.clicks} clicks, ${stats.assisted} assisted)`);
  const want = { seq: String(room.currentSeq), hash: String(computeStateHash(room.state as never)) };
  for (const s of [1, 2]) {
    await pages[s].waitForFunction((w: { seq: string; hash: string }) => { const n = document.getElementById('net')!; return n.dataset.seq === w.seq && n.dataset.hash === w.hash; }, want, { timeout: 20000 }).catch(() => undefined);
    const [seq, hash, desyncs, ended] = await Promise.all(['data-seq', 'data-hash', 'data-desyncs', 'data-ended'].map((n) => attr(s, n)));
    check(seq === want.seq && hash === want.hash, `page ${s}: final #${seq} hash ${hash} = room #${want.seq} ${want.hash}`);
    check(desyncs === '0', `page ${s}: 0 desyncs`);
    check(ended === 'true', `page ${s} shows the game over`);
  }
  const ai = await pages[1].evaluate(() => JSON.stringify({ resyncs: (window as unknown as SeatWindow).__seat.ai.replica.resyncs, mismatches: (window as unknown as SeatWindow).__seat.ai.replica.mismatches.slice(0, 4) }));
  say(`AI page replica: ${ai}; room hashes ${JSON.stringify(stateHashes(room.state))}`);
  await new Promise((r) => setTimeout(r, 600));
  await shot('3-final');
  finalCheck = true;
} finally {
  await browser.close();
  for (const s of servers) await s.close();
  await host.close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
}
say(`screenshots: ${out}`);
if (failures.length || !finalCheck) {
  say(`FAILED:\n- ${failures.join('\n- ')}`);
  process.exitCode = 1;
}
process.exit(process.exitCode ?? 0);
