// Phase 7 end-to-end: Orks vs Custodes (the asym_orks_vs_custodes_postdeploy save: R1, P1 Custodes
// first) in web/apps/game, played the way a hot-seat player does, UI first, for several battle
// rounds so that every phase has something to do: the armies close in, shoot, charge and fight.
//
// The player path, all through the page's own controls:
//   - the hot-seat "Pass the device" cover ("I'm Player N");
//   - shooting: tap a unit on the board, Select shooter, a target button, Confirm targets, then the
//     prompts (Fast roll, the defender's Roll saves, Next weapon / Complete shooting);
//   - charge: tap a unit, a charge target, Declare charge, Roll 2D6, the re-roll prompt, then
//     Snap to Contact (a real drag of the unit when the snap is refused);
//   - fight: the pile-in prompts, tap a fighter, Select fighter, a target, Confirm, Roll dice, the
//     wound / save steps, the consolidation prompts;
//   - stratagems: at least one USED per phase where one is offered (a window prompt's option, a
//     Command Re-roll prompt, or the stratagem panel's Use button), the rest declined;
//   - phases end with the phase bar's End button (and its confirmation).
// Movement is the move_unit_to harness command (moveUnitTo: token drags are not driven), every unit
// toward the nearest enemy, stopping short of engagement range.
//
// Where the game waits and no visible control moves it on, the script answers through window.__game
// (the MCP bridge's dispatch_action) and records a GAP: phase, player, what the game waited on, the
// visible buttons and a screenshot. Every gap is a place a player would be stuck.
//
//   node packages/game-test/scripts/app-turn.ts [--out DIR] [--url URL] [--turns N] [--viewport desktop|phone|both] [--skip-flows]
//                                              [--strict] [--baseline gaps.json] [--rules-profile fixed|faithful] [--accepted FILE]
// Every GAP gets a stable id (gapId: G1..G12 as in .llm/phase7-test-hook.md §4, HELD-* for a phase held by another
// gap, GX-<slug> for a new one); page errors and refused offers too. OUT/gaps.json holds {viewport: {id: count}}.
// --strict: exit 1 on any GAP, page error or refused offer (a standing gate: re-run as each fix lands).
// Every GAP also writes <viewport>_t<turn>_<id>_<n>_state.json next to its screenshot: the room's state, RNG
// snapshot, seq and the scenario seed / rules profile, so the gap can be replayed as a fixture (see gap()).
// --baseline: print the ids new / fixed / changed against an earlier gaps.json (the per-checkpoint diff).
// --turns: player turns (default 8 = four battle rounds; the game may end sooner).
// --skip-flows: the earlier round check (End every phase but Movement; --turns 2 by default then).
// Output: web/test-results/game-test-app-turn/<viewport>/ (git-ignored) with report.json.

import { pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { rulesProfileChange } from '@w40k/engine/engine';
import { GameDriver } from '../src/playwright.ts';
import type { PageLike } from '../src/playwright.ts';
import { declinePendingWindows, moveUnitTo, PX_PER_INCH, resolveCoherencyRemovals } from '../src/moves.ts';
import { gapId, pageErrorId, refusedOfferId } from '../src/gaps.ts';
import { startAppServer, WEB } from './host-server.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state dicts

const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const SKIP_FLOWS = process.argv.includes('--skip-flows');
const STRICT = process.argv.includes('--strict');
const BASELINE = arg('baseline', '');
// --accepted FILE: { "<rules profile>": { "<gap id>": "why" } } — ids accepted under that profile (a copied Godot
// defect the faithful profile reproduces on purpose): listed, not counted by --strict
const ACCEPTED_FILE = arg('accepted', '');
const OUT = resolve(arg('out', join(WEB, 'test-results', 'game-test-app-turn')));
const TURNS = Number(arg('turns', SKIP_FLOWS ? '2' : '8'));
const VIEWPORTS = arg('viewport', 'both') === 'both' ? ['desktop', 'phone'] : [arg('viewport', 'desktop')];
const SCENARIO = 'app_turn_orks_custodes';
// Not a Godot port, so not in scenarios/ (game-test.test.ts pins that set): served to the page by a route.
// --rules-profile fixed: the fixture plays the build's fixed Godot defects (FIXED_DEFECT_IDS; what a new game in
// the app is stamped with); faithful (default): the Godot save as recorded (every copied defect)
const RULES_PROFILE = arg('rules-profile', 'faithful');
/** The scenario's RulesEngine test seed (app-turn.scenario.json rng_seed; the test host's default 1). */
const SCENARIO_SEED = Number((JSON.parse(readFileSync(new URL('./app-turn.scenario.json', import.meta.url), 'utf8')) as { rng_seed?: number }).rng_seed ?? 1);
const SCENARIO_JSON = ((): string => {
  const text = readFileSync(new URL('./app-turn.scenario.json', import.meta.url), 'utf8');
  if (RULES_PROFILE === 'faithful') return text;
  if (RULES_PROFILE !== 'fixed') throw new Error(`--rules-profile ${RULES_PROFILE}: fixed or faithful`);
  return JSON.stringify({ ...JSON.parse(text), rules_profile: rulesProfileChange()[0].value });
})();
const PHASES_WITH_FLOWS = ['COMMAND', 'MOVEMENT', 'SHOOTING', 'CHARGE', 'FIGHT', 'SCORING'];

type Page = PageLike & {
  goto(u: string): Promise<unknown>;
  route(url: string, h: (r: { fulfill(o: { status: number; contentType: string; body: string }): Promise<void> }) => unknown): Promise<void>;
  click(selector: string, o?: { timeout?: number }): Promise<void>;
  mouse: { move(x: number, y: number, o?: { steps?: number }): Promise<void>; down(): Promise<void>; up(): Promise<void>; click(x: number, y: number): Promise<void> };
  touchscreen: { tap(x: number, y: number): Promise<void> };
  waitForTimeout(ms: number): Promise<void>;
  on(event: 'pageerror', fn: (e: Error) => void): void;
};
interface Cdp {
  send(method: string, params?: unknown): Promise<unknown>;
  on(event: string, fn: (e: Dict) => void): void;
}
interface Browser {
  newContext(o?: unknown): Promise<{ newPage(): Promise<Page>; close(): Promise<void>; newCDPSession(p: Page): Promise<Cdp> }>;
  close(): Promise<void>;
}
const pw = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<Browser> }; devices: { [name: string]: Record<string, unknown> } };
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await pw.chromium.launch(exe ? { executablePath: exe } : {});
const external = arg('url', '');
const server = external !== '' ? { url: external, close: async () => {} } : await startAppServer();
const CONTEXTS: { [name: string]: Record<string, unknown> } = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  phone: { ...pw.devices['Pixel 7'] },
};

interface Gap {
  id?: string;
  viewport: string;
  turn: number;
  player: number;
  phase: string;
  waiting_on: string;
  workaround: string;
  visible_buttons: string[];
  screenshot: string;
  /** The state dump at the gap (state, RNG, scenario seed): a fixture for the fix. */
  state_dump?: string;
}
interface Control {
  i: number;
  text: string;
  at: string;
  ui: string;
  act: string;
  unit: string;
  id: string;
  prompt: boolean;
  foot: boolean;
  group: string;
  end: boolean;
}


const log = (s: string): void => {
  process.stdout.write(`${s}\n`);
};

let progress = (): void => {};
let watchdog: ReturnType<typeof setInterval> | null = null;

async function play(vp: string): Promise<Dict> {
  const out = join(OUT, vp);
  mkdirSync(out, { recursive: true });
  const report: Dict = { viewport: vp, scenario: SCENARIO, turns: [], moves: [], ui: [], gaps: [] as Gap[], stratagems: [], flows: { shots: 0, charges_declared: 0, charges_made: 0, fights: 0 }, verify: null, status: 'fail' };
  let failure = '';
  const ctx = await pinned(browser.newContext(CONTEXTS[vp]));
  try {
    const page = await ctx.newPage();
    // Watchdog (G13): the page's main thread stuck in a loop never answers page.evaluate. No progress for HANG_MS:
    // pause it through CDP, record the JS stack, close the context (the pending awaits reject) and report it.
    const HANG_MS = Number(process.env.APP_TURN_HANG_MS ?? 90_000);
    let lastProgress = Date.now();
    progress = (): void => {
      lastProgress = Date.now();
    };
    let hangCaptured = false;
    const within = <T,>(p: Promise<T>, ms: number): Promise<T | null> => Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);
    // the session and the debugger are set up now: a page whose main thread spins answers Debugger.pause only
    // (a V8 interrupt), not a new session's Debugger.enable
    const cdp = await ctx.newCDPSession(page);
    let pausedEvent: Dict | null = null;
    cdp.on('Debugger.paused', (e) => {
      pausedEvent = e;
    });
    await cdp.send('Debugger.enable');
    watchdog = setInterval(() => {
      if (hangCaptured || Date.now() - lastProgress < HANG_MS) return;
      hangCaptured = true;
      void (async () => {
        let stack = '';
        try {
          await within(cdp.send('Debugger.pause'), 15_000);
          for (let i = 0; i < 30 && pausedEvent === null; i++) await new Promise((r) => setTimeout(r, 500));
          const ev = pausedEvent as Dict | null;
          // a frame with a `this` worth reading (the net Room's drainInbox / stepNow): its seq, inbox and last
          // actions, twice 5 s apart, so a loop that keeps stepping shows as a growing seq
          const sample = async (e: Dict | null): Promise<string> => {
            const fr = ((e?.callFrames ?? []) as Dict[]).find((f) => /^(drainInbox|stepNow|step|apply|submit|handle)$/.test(String(f.functionName)));
            if (!fr) return '';
            const r = (await within(
              cdp.send('Debugger.evaluateOnCallFrame', {
                callFrameId: fr.callFrameId,
                expression: `JSON.stringify({ fn: ${JSON.stringify(fr.functionName)}, seq: this.seq, inbox: (this.inbox ?? []).length, queued: (this.inbox ?? []).slice(0, 4).map((x) => x[1].t + ':' + (x[1].action?.type ?? '')), last: (this.log ?? []).slice(-6).map((r) => r.seq + ':' + r.by + ':' + r.action?.type), decisions: (this.decisions ?? []).map((d) => d.kind + '/P' + d.player) })`,
              }),
              10_000,
            )) as Dict | null;
            return String(r?.result?.value ?? r?.result?.description ?? '');
          };
          const s1 = await sample(ev);
          if (ev !== null) {
            pausedEvent = null;
            await within(cdp.send('Debugger.resume'), 10_000);
            await new Promise((r) => setTimeout(r, 5_000));
            await within(cdp.send('Debugger.pause'), 15_000);
            for (let i = 0; i < 30 && pausedEvent === null; i++) await new Promise((r) => setTimeout(r, 500));
          }
          const s2 = await sample(pausedEvent as Dict | null);
          // the room state's shared objects (one walk with a visited map): an object reached from many places is
          // what makes a copy (cloneValue, no memo) blow up
          const fr2 = (((pausedEvent as Dict | null)?.callFrames ?? []) as Dict[]).find((f) => /^(stepNow|step|apply)$/.test(String(f.functionName)));
          if (fr2) {
            const r = (await within(
              cdp.send('Debugger.evaluateOnCallFrame', {
                callFrameId: fr2.callFrameId,
                expression: `(() => { const seen = new Map(); const walk = (o, p, d) => { if (o === null || typeof o !== 'object' || d > 60) return; const e = seen.get(o); if (e) { e.n++; return; } seen.set(o, { p, n: 1 }); for (const k of Object.keys(o)) walk(o[k], p + '.' + k, d + 1); }; walk(this.state, 'state', 0); const sh = [...seen.values()].filter((e) => e.n > 1).sort((a, b) => b.n - a.n); return JSON.stringify({ objects: seen.size, shared: sh.length, top: sh.slice(0, 12).map((e) => e.p + ' x' + e.n) }); })()`,
              }),
              20_000,
            )) as Dict | null;
            const sh = String(r?.result?.value ?? r?.result?.description ?? '');
            report.hang_shared = sh;
            // the room's state at the hang, for a reproduction outside the browser (out/hang-state.json)
            const st = (await within(cdp.send('Debugger.evaluateOnCallFrame', { callFrameId: fr2.callFrameId, expression: 'JSON.stringify(this.state)' }), 20_000)) as Dict | null;
            if (typeof st?.result?.value === 'string') {
              writeFileSync(join(out, 'hang-state.json'), st.result.value);
              log(`  room state at the hang: ${join(out, 'hang-state.json')} (${st.result.value.length} bytes)`);
            }
            log(`  room state sharing: ${sh}`);
            // a loop of rejected steps (seq does not move): count the room's rejections over 3 s
            await within(
              cdp.send('Debugger.evaluateOnCallFrame', {
                callFrameId: fr2.callFrameId,
                expression: `(() => { const room = this; const orig = Object.getPrototypeOf(room).reject; globalThis.__w40kRej = { n: 0, last: [] }; room.reject = function (...a) { globalThis.__w40kRej.n++; globalThis.__w40kRej.last = a.slice(0, 3); return orig.apply(room, a); }; return 'wrapped'; })()`,
              }),
              10_000,
            );
            pausedEvent = null;
            await within(cdp.send('Debugger.resume'), 10_000);
            await new Promise((res) => setTimeout(res, 3_000));
            await within(cdp.send('Debugger.pause'), 15_000);
            for (let i = 0; i < 30 && pausedEvent === null; i++) await new Promise((res) => setTimeout(res, 500));
            const fr3 = (((pausedEvent as Dict | null)?.callFrames ?? []) as Dict[])[0];
            if (fr3) {
              const r3 = (await within(cdp.send('Debugger.evaluateOnCallFrame', { callFrameId: fr3.callFrameId, expression: 'JSON.stringify(globalThis.__w40kRej)' }), 10_000)) as Dict | null;
              const rej = String(r3?.result?.value ?? '');
              report.hang_rejections = rej;
              log(`  room rejections in 3 s: ${rej}`);
            }
          }
          report.hang_room = [s1, s2];
          log(`  room sample 1: ${s1}\n  room sample 2 (+5 s): ${s2}`);
          stack = ev
            ? ((ev.callFrames ?? []) as Dict[]).slice(0, 20).map((f) => `${f.functionName || '(anonymous)'} ${String(f.url).split('/').pop()}:${Number(f.location?.lineNumber ?? 0) + 1}:${Number(f.location?.columnNumber ?? 0) + 1}`).join('\n')
            : 'Debugger.pause did not answer in 30 s';
        } catch (e) {
          stack = `capture failed: ${e instanceof Error ? e.message : String(e)}`;
        }
        const last = (report.ui as Dict[]).slice(-3).map((u) => u.what);
        report.hang = { turn, player, phase: phaseName, after: last, stack };
        report.gaps.push({ id: 'G13-page-hang', viewport: vp, turn, player, phase: phaseName, waiting_on: `page hang: the main thread busy > ${HANG_MS / 1000} s after ${last.at(-1) ?? '?'}`, workaround: 'abort the run', visible_buttons: [], screenshot: '' });
        log(`  GAP G13-page-hang [${phaseName}] no progress for ${HANG_MS / 1000} s after ${JSON.stringify(last)}; JS stack:\n    ${stack.split('\n').join('\n    ')}`);
        await within(ctx.close(), 15_000);
      })();
    }, 5_000);
    const driver = new GameDriver(page);
    page.on('pageerror', (e: Error) => {
      report.page_error_stacks = [...(report.page_error_stacks ?? []), `${e.message}\n${(e.stack ?? '').split('\n').slice(0, 12).join('\n')}`].slice(0, 5);
    });
    await page.route(`**/scenarios/${SCENARIO}.json`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: SCENARIO_JSON }));
    await page.goto(`${server.url}?scenario=${SCENARIO}`);
    await driver.ready();
    const marker = await driver.mark('app-turn start');
    const start = await driver.phase();
    log(`[${vp}] start: ${start.name}, round ${start.battleRound}, player ${start.activePlayer}`);
    const touch = await page.evaluate(() => 'ontouchstart' in window);

    let shot = 0;
    let turn = 1;
    let player = start.activePlayer;
    let phaseName = start.name;
    const shotPath = (label: string): string => join(out, `${String(++shot).padStart(3, '0')}_t${turn}p${player}_${label}.png`);
    const screenshot = async (label: string): Promise<string> => {
      const pth = await driver.screenshot(shotPath(label));
      progress();
      return pth;
    };

    // ── reading the page (what a player sees) ──
    const controls = (): Promise<Control[]> =>
      page.evaluate(() => {
        document.querySelectorAll('[data-x]').forEach((x) => x.removeAttribute('data-x'));
        return [...document.querySelectorAll('button')]
          .filter((b) => (b as HTMLElement).offsetParent !== null && !(b as HTMLButtonElement).disabled)
          .map((b, i) => {
            b.setAttribute('data-x', String(i));
            return {
              i,
              text: (b.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 80),
              at: b.getAttribute('data-action-type') ?? '',
              ui: b.getAttribute('data-ui') ?? '',
              act: b.getAttribute('data-act') ?? '',
              unit: b.getAttribute('data-unit') ?? '',
              id: b.id,
              prompt: b.closest('.uk-prompt') !== null,
              foot: b.closest('.uk-prompt-foot') !== null,
              group: (b.closest('fieldset.uk-opt-group')?.querySelector('legend')?.textContent ?? '').trim(),
              end: b.classList.contains('uk-end'),
            };
          });
      });
    const press = async (c: Control, why: string): Promise<boolean> => {
      const errsBefore = driver.pageErrors.length;
      try {
        await page.click(`[data-x="${c.i}"]`, { timeout: 3000 });
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e);
        if (!/intercepts pointer events|Timeout/.test(m)) throw e;
        // (a phone layout: the prompt panel covers the board panel's button)
        const by = /<([a-z]+) class="([^"]+)"[^>]*>[^\n]*intercepts pointer events/.exec(m);
        report.covered = [...(report.covered ?? []), { turn, player, phase: phaseName, control: c.text, by: by ? `${by[1]}.${by[2]}` : 'another element' }];
        log(`  ui ${why}: "${c.text}" is covered (${by ? `${by[1]}.${by[2]}` : 'another element'}) — not pressed`);
        coveredNow.add(`${c.at}|${c.ui}|${c.text}`);
        return false;
      }
      await driver.idle();
      if (driver.pageErrors.length > errsBefore) {
        const msg = driver.pageErrors.slice(errsBefore).join(' | ').slice(0, 200);
        report.page_errors = [...(report.page_errors ?? []), { turn, player, phase: phaseName, control: c.text, error: msg }];
        log(`  PAGE ERROR after "${c.text}": ${msg}`);
      }
      report.ui.push({ turn, player, phase: phaseName, what: `${why}: "${c.text}"` });
      log(`  ui ${why}: "${c.text}"`);
      progress();
      return true;
    };
    const coveredNow = new Set<string>();
    const panelError = (): Promise<string> => page.evaluate(() => String((globalThis as unknown as { __game: Dict }).__game.play?.mounted?.ui?.error ?? ''));
    const progressKey = (): Promise<string> =>
      page.evaluate(() => {
        const g = (globalThis as unknown as { __game: Dict }).__game;
        const st = g.getState();
        // The HUD prompt on screen too: a seat-local close (__UI_CANCEL__, e.g. the Ork WAAAGH! "Not now") changes no
        // state, and the next prompt can carry the same button (PLANT DA WAAAGH! BANNER's "Not now"), so a press that
        // swapped the prompt is progress, not a no-effect press.
        const pr = document.querySelector('.uk-prompt[data-uk-dialog]');
        const prompt = pr === null ? '' : `${pr.getAttribute('data-uk-dialog') ?? ''}|${pr.getAttribute('aria-label') ?? ''}`;
        return JSON.stringify([st.meta?.phase, st.meta?.active_player, st.meta?.battle_round, g.play?.mounted?.ui?.session?.history?.length ?? -1, g.pendingWindow(), prompt]);
      });
    const waitingOn = async (): Promise<string> => {
      const w = await page.evaluate(() => (globalThis as unknown as { __game: { pendingWindow(): { player: number; window_id: string } | null } }).__game.pendingWindow());
      if (w !== null) return `window ${w.window_id} (P${w.player})`;
      const sc = (await driver.path('phase_state.scoring')) as Dict | null;
      if (sc?._awaiting_coherency_removal === true) return 'coherency_removal (03.03)';
      const d = await openDecision();
      if (d !== null) return `decision ${d.kind} (P${d.player})`;
      return '';
    };
    /** The room's first open decision (session.openDecisions: what the room waits on), or null. */
    const openDecision = (): Promise<Dict | null> =>
      page.evaluate(() => {
        const ds = ((globalThis as unknown as { __game: Dict }).__game.play?.mounted?.ui?.session?.openDecisions?.() ?? []) as Dict[];
        const d = ds[0];
        return d ? JSON.parse(JSON.stringify({ id: d.id, kind: d.kind, player: d.player, actingPlayer: d.actingPlayer, responses: d.responses, data: d.data })) : null;
      });
    const gap = async (waitingOnWhat: string, workaround: string): Promise<void> => {
      const g: Gap = {
        viewport: vp,
        turn,
        player,
        phase: phaseName,
        waiting_on: waitingOnWhat,
        workaround,
        visible_buttons: (await controls()).filter((c) => !/^(Use|Log|Dice|☰|Surrender|Details|Datasheet)$/.test(c.text)).map((c) => (c.at ? `${c.at}: ${c.text}` : c.text)),
        screenshot: '',
      };
      g.id = gapId(g);
      g.screenshot = await screenshot(`GAP_${g.id}`);
      // every gap becomes a fixture (Z2's G5 dump, generalised): the room's state, its RNG and the scenario seed at the
      // gap. Replay offline: liveSessionFromRecipe(tables, { entry: dump.state, testModeSeed: dump.scenario_seed,
      // rngCounter: dump.rng?.counter ?? 0, windowCursor: 0, seats: 'human', prologue: 'none' }) ('none': 'reenter'
      // resets a pending step such as a charge); board/test/charge-sliver.test.ts is a template.
      try {
        const dump = await page.evaluate(() => {
          const g = (globalThis as unknown as { __game: Dict }).__game;
          const room = g.play?.local?.room ?? g.play?.hosted?.room;
          let rng: unknown = null;
          try {
            rng = room?.ctx?.seeds?.snapshot?.() ?? null;
          } catch {
            rng = null;
          }
          return JSON.stringify({ state: g.getState(), rng, seq: Number(room?.currentSeq ?? -1) }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
        });
        const file = join(out, `${vp}_t${turn}_${g.id}_${String(report.gaps.length + 1).padStart(3, '0')}_state.json`);
        const d = JSON.parse(dump) as Dict;
        writeFileSync(file, JSON.stringify({ gap: { id: g.id, turn, player, phase: phaseName, waiting_on: waitingOnWhat }, scenario: SCENARIO, scenario_seed: SCENARIO_SEED, rules_profile: RULES_PROFILE, ...d }));
        g.state_dump = file;
      } catch (e) {
        log(`  (state dump failed: ${e instanceof Error ? e.message : String(e)})`);
      }
      report.gaps.push(g);
      log(`  GAP ${g.id} [${phaseName}] ${waitingOnWhat} -> ${workaround}`);
    };
    /** The board position of a unit's first alive model, in page coordinates. */
    const unitPoint = (unitId: string, modelId?: string): Promise<{ x: number; y: number } | null> =>
      page.evaluate(
        (a: { u: string; m: string | null }) => {
          const st = (globalThis as unknown as { __game: Dict }).__game.getState();
          const m = (st.units[a.u]?.models ?? []).find((q: Dict) => q.alive !== false && q.position && (a.m === null || String(q.id) === a.m));
          const svg = document.querySelector('#board-host svg') as SVGSVGElement | null;
          if (!m || !svg) return null;
          svg.scrollIntoView({ block: 'center' });
          const q = new DOMPoint(m.position.x, m.position.y).matrixTransform(svg.getScreenCTM()!);
          return { x: q.x, y: q.y };
        },
        { u: unitId, m: modelId ?? null },
      );
    const boardPoint = (x: number, y: number): Promise<{ x: number; y: number }> =>
      page.evaluate(
        (a: { x: number; y: number }) => {
          const svg = document.querySelector('#board-host svg') as SVGSVGElement;
          const q = new DOMPoint(a.x, a.y).matrixTransform(svg.getScreenCTM()!);
          return { x: q.x, y: q.y };
        },
        { x, y },
      );
    const tapUnit = async (unitId: string): Promise<boolean> => {
      const p = await unitPoint(unitId);
      if (p === null) return false;
      if (touch) await page.touchscreen.tap(p.x, p.y);
      else await page.mouse.click(p.x, p.y);
      await driver.idle();
      return true;
    };
    const offers = async (): Promise<Dict[]> => driver.available();

    // ── stratagems: one USED per phase where one is offered ──
    const stratUsed = new Set<string>(); // `${turn}:${phase}`
    // one stratagem per phase TYPE over the game (CP runs out if every turn spends one)
    const stratKey = (): string => phaseName;
    const noteStratagem = (how: string, label: string): void => {
      stratUsed.add(stratKey());
      report.stratagems.push({ turn, player, phase: phaseName, how, label });
      log(`  STRATAGEM used (${how}): ${label}`);
    };

    /**
     * One explorer step: press the most progressing visible control. Returns false when nothing
     * progressing is shown (the caller then plays the phase or ends it).
     */
    // controls already pressed at a game state without moving it on (a no-effect press is a finding)
    const dead = new Map<string, Set<string>>();
    const noEffect = new Set<string>();
    const choicesDone = new Set<string>();
    // the same control pressed 5 times in a row (each press changing state but the prompt staying): a loop
    let lastSig = '';
    let repeat = 0;
    const loopBan = new Set<string>();
    const step = async (): Promise<boolean> => {
      const key = await progressKey();
      const tried = dead.get(key) ?? new Set<string>();
      const cs = (await controls()).filter((c) => !tried.has(`${c.at}|${c.ui}|${c.text}`) && !loopBan.has(`${phaseName}|${c.at}|${c.ui}|${c.text}`));
      const pick = (f: (c: Control) => boolean): Control | undefined => cs.find(f);
      const pressed = async (c: Control, why: string): Promise<boolean> => {
        if (!(await press(c, why))) {
          tried.add(`${c.at}|${c.ui}|${c.text}`);
          dead.set(key, tried);
          return true;
        }
        const sig = `${phaseName}|${c.at}|${c.ui}|${c.text}`;
        repeat = sig === lastSig ? repeat + 1 : 0;
        lastSig = sig;
        const looping = repeat >= 5 && c.act !== 'handoff';
        if (looping || ((await progressKey()) === key && (await controls()).some((x) => x.text === c.text && x.at === c.at))) {
          if (looping) {
            for (const k of [key, await progressKey()]) dead.set(k, new Set([...(dead.get(k) ?? []), `${c.at}|${c.ui}|${c.text}`]));
            loopBan.add(sig);
          }
          tried.add(`${c.at}|${c.ui}|${c.text}`);
          dead.set(key, tried);
          const id = `${phaseName}|${c.text.replace(/\d+/g, 'N')}`;
          if (!noEffect.has(id)) {
            noEffect.add(id);
            const err = await panelError();
            await gap(`"${c.text}" ${looping ? 'pressed 6 times, the same prompt stays' : 'pressed without effect'}${err ? ` (panel: ${err.slice(0, 120)})` : ''}`, 'press the next control instead');
          }
        }
        return true;
      };
      const handoff = pick((c) => c.act === 'handoff');
      if (handoff) return pressed(handoff, 'handoff');
      const inPrompt = cs.filter((c) => c.prompt);
      // a stratagem offered in a prompt (a window, a reactive stratagem): use one per phase
      if (!SKIP_FLOWS && !stratUsed.has(stratKey())) {
        const use = inPrompt.find((c) => c.group !== '' && /CP|FREE/i.test(c.group) && !/^Choose|^Change/.test(c.text));
        if (use) {
          const cpBefore = JSON.stringify(await driver.path('players'));
          await press(use, 'stratagem');
          if (JSON.stringify(await driver.path('players')) !== cpBefore || /FREE/i.test(use.group)) noteStratagem('prompt', `${use.group} -> ${use.text}`);
          return true;
        }
        const cr = inPrompt.find((c) => /^Use Command Re-roll/.test(c.text));
        if (cr) {
          await press(cr, 'stratagem');
          noteStratagem('command re-roll prompt', cr.text);
          return true;
        }
      }
      // a multi-select prompt (checkboxes + "Confirm (min–max)"): tick the minimum, then confirm
      const multi = inPrompt.find((c) => /^Confirm \((\d+)/.test(c.text));
      if (multi) {
        const min = Number(/^Confirm \((\d+)/.exec(multi.text)![1]);
        const boxes = await page.evaluate(() => {
          document.querySelectorAll('[data-cb]').forEach((x) => x.removeAttribute('data-cb'));
          const all = [...document.querySelectorAll('.uk-prompt input[type="checkbox"]')].filter((b) => (b as HTMLElement).offsetParent !== null);
          all.forEach((b, i) => b.setAttribute('data-cb', String(i)));
          return all.map((b) => (b as HTMLInputElement).checked);
        });
        const ticked = boxes.filter(Boolean).length;
        if (ticked < min) {
          const i = boxes.findIndex((b) => !b);
          if (i >= 0) {
            await page.click(`[data-cb="${i}"]`, { timeout: 5000 });
            await driver.idle();
            report.ui.push({ turn, player, phase: phaseName, what: `multi-select: tick #${i}` });
            log(`  ui multi-select: tick #${i}`);
            return true;
          }
        }
        return pressed(multi, 'multi-select');
      }
      // the board panel's in-progress actions
      const order = [/^ALLOCATE_SAVES$/, /^APPLY_(MELEE_)?SAVES$/, /^ROLL_DICE$/, /^CONTINUE_/, /^RESOLVE_SHOOTING$/, /^CONFIRM_TARGETS$/, /^CHARGE_ROLL$/, /^DECLINE_COMMAND_REROLL$/, /^DECLINE_.*REROLL$/, /^COMPLETE_/, /^CONFIRM_/, /^END_PILE_IN$/, /^END_CONSOLIDAT/];
      for (const re of order) {
        const c = pick((x) => re.test(x.at));
        if (c) return pressed(c, 'action');
      }
      // the prompts' progressing answers (rolls, saves, next weapon, pile-in / consolidation ends)
      const promptGo = inPrompt.find((c) => /^(Fast roll|Roll saves|Roll|Next weapon|Complete shooting|Continue|Confirm|End Player \d|Done)/.test(c.text));
      if (promptGo) return pressed(promptGo, 'prompt');
      // (not the fight prompt's foot: "Choose another unit" / "Skip" cancel the fighter, they decline nothing)
      const decline = inPrompt.find((c) => (c.foot || /^Decline|^No /.test(c.text)) && !/^(Choose another unit|Skip|Change targets|Keep playing)$/.test(c.text));
      if (decline) return pressed(decline, 'prompt decline');
      // a choice the prompt requires (an objective, a unit, a mode...): its first option
      // (each choice once per phase: some are toggles, e.g. HOLD_SECONDARY's Score / Hold, where End Turn goes on)
      // keyed by the option's group too (Y3): the coherency removal dialog repeats "Remove m1" ... in every unit's row
      const choiceKey = (c: { group: string; text: string }): string => `${turn}:${phaseName}:${c.group}:${c.text}`;
      const choice = inPrompt.find((c) => !/^(Choose another|Change targets|Skip|Keep playing|Cancel|Details|Datasheet|Use$)/.test(c.text) && !choicesDone.has(choiceKey(c)));
      if (choice) {
        choicesDone.add(choiceKey(choice));
        return pressed(choice, 'prompt choice');
      }
      return false;
    };

    /** Run explorer steps until nothing progressing is shown; GAP + __game where the game still waits. */
    const settle = async (): Promise<void> => {
      repeat = 0; // (a loop is the same control pressed again and again within one settle)
      lastSig = '';
      let same = 0;
      let last = '';
      for (let i = 0; i < 120; i++) {
        phaseName = (await driver.phase()).name;
        const k = await progressKey();
        same = k === last ? same + 1 : 0;
        last = k;
        if (same >= 8) return; // every remaining control was pressed without effect (each recorded once)
        if (await step()) continue;
        const wait = await waitingOn();
        if (wait === '') return;
        if (wait.startsWith('window')) {
          await gap(wait, 'no prompt shown: DECLINE_WINDOW_STRATAGEM through __game');
          await declinePendingWindows(driver, 1);
        } else if (wait.startsWith('decision')) {
          const d = (await openDecision())!;
          const type = (d.responses as string[]).find((t) => /^(DECLINE|SKIP)_/.test(t)) ?? (d.responses as string[])[0];
          if (type === undefined) return;
          await gap(wait, `no control answers it: ${type} through __game`);
          const r = await driver.dispatch({ type, player: d.actingPlayer ?? d.player, ...(d.data?.unit_id ? { unit_id: d.data.unit_id, actor_unit_id: d.data.unit_id } : {}) });
          if (!r.success) throw new Error(`${type} refused: ${r.error}`);
        } else if (wait.startsWith('coherency')) {
          await gap(wait, 'no removal prompt shown: REMOVE_MODEL_FOR_COHERENCY through __game (most isolated first)');
          report.coherency_removed = [...(report.coherency_removed ?? []), ...(await resolveCoherencyRemovals(driver))];
        } else return;
      }
      throw new Error(`${phaseName}: the prompts did not settle`);
    };

    const endPhase = async (): Promise<void> => {
      await settle();
      const before = await progressKey();
      const cs = await controls();
      const end = cs.find((c) => c.end);
      if (end) {
        await press(end, 'end phase');
        // the confirmation: "End phase" / "End turn", (cp14's prompt "End Command Phase?") the End button's own label, or
        // (cp15's battle-shock warning: units with untaken tests) "Auto-resolve & end"
        const confirm = (await controls()).find((c) => !c.end && (/^End (phase|turn)$/i.test(c.text) || (c.prompt && (c.text === end.text || /&\s*end$/i.test(c.text)))));
        if (confirm) await press(confirm, 'end phase');
        if ((await progressKey()) !== before) return;
        await gap(`"${end.text}": nothing happened`, 'END_* through __game');
      } else await gap('no End button in the phase bar', 'END_* through __game');
      let e = (await offers()).find((a) => /^END_/.test(String(a.type)));
      for (let k = 0; e === undefined && k < 12; k++) {
        if ((await driver.phase()).name !== phaseName) return; // it ended on its own
        if (!SKIP_FLOWS && (await offers()).some((a) => a.type === 'SELECT_FIGHTER')) {
          await fight(); // fighters still to fight (one that became eligible after the first pass)
          if ((await driver.phase()).name !== phaseName) return;
          e = (await offers()).find((a) => /^END_/.test(String(a.type)));
          if (e !== undefined) break;
        }
        // what holds the phase: the offers, the room's decisions, the phase's awaiting flags, the prompt shown
        const diag = await page.evaluate(() => {
          const g = (globalThis as unknown as { __game: Dict }).__game;
          const st = g.getState();
          const flags: Dict = {};
          for (const [sec, v] of Object.entries((st.phase_state ?? {}) as Dict)) for (const [k2, x] of Object.entries((v ?? {}) as Dict)) if (/^_?awaiting/.test(k2) && x) flags[`${sec}.${k2}`] = x;
          return {
            offers: (g.availableActions() as Dict[]).map((a) => `${a.type}:${a.actor_unit_id ?? a.unit_id ?? ''}:${a.player ?? ''}`),
            decisions: ((g.play?.mounted?.ui?.session?.openDecisions?.() ?? []) as Dict[]).map((d) => `${d.kind}/P${d.player} [${(d.responses ?? []).join(',')}]`),
            flags,
            prompt: (document.querySelector('.uk-hud-prompt')?.outerHTML ?? '').slice(0, 400),
          };
        });
        report.stalls = [...(report.stalls ?? []), { turn, player, phase: phaseName, ...diag }];
        const out = (await offers()).find((a) => /^(ROLL_DICE|CONTINUE_|ALLOCATE_SAVES|DECLINE_|SKIP_|COMPLETE_)/.test(String(a.type)));
        const covered = [...coveredNow].map((x) => x.split('|')[2]).filter(Boolean);
        await gap(
          `the phase cannot end: no END_* offered (offers ${diag.offers.slice(0, 6).join(' ')}; flags ${JSON.stringify(diag.flags).slice(0, 160)})${covered.length ? `; covered: ${covered.slice(-3).join(', ')}` : ''}`,
          out ? `${out.type} through __game` : 'none',
        );
        if (out === undefined) throw new Error(`${phaseName}: no END_* offered (${JSON.stringify(diag).slice(0, 600)})`);
        let r0 = await driver.dispatch({ ...out, player: out.player ?? player });
        const owner = /Player (\d)'s/.exec(String(r0.error ?? ''));
        if (!r0.success && owner) r0 = await driver.dispatch({ ...out, player: Number(owner[1]) }); // (the fighter's / decider's seat)
        if (!r0.success) throw new Error(`${out.type} refused: ${r0.error}`);
        if ((await driver.phase()).name !== phaseName) return;
        await settle();
        e = (await offers()).find((a) => /^END_/.test(String(a.type)));
      }
      if (e === undefined) {
        if ((await driver.phase()).name !== phaseName) return;
        throw new Error(`${phaseName}: still no END_* offered`);
      }
      let r = await driver.dispatch({ ...e, player: e.player ?? player });
      if (!r.success) {
        // END_* itself refused (cp14 phone: END_CHARGE -> "SeedSource: no seed available", G7): answer what is
        // pending (a decline / skip offer) and retry once
        const out = (await offers()).find((a) => /^(DECLINE_|SKIP_)/.test(String(a.type)));
        await gap(`${e.type} refused: ${String(r.error).slice(0, 140)}`, out ? `${out.type} through __game, then ${e.type} again` : 'none');
        if (out === undefined) throw new Error(`${e.type} refused: ${r.error}`);
        const r0 = await driver.dispatch({ ...out, player: out.player ?? player });
        if (!r0.success) throw new Error(`${out.type} refused: ${r0.error}`);
        if ((await driver.phase()).name !== phaseName) return;
        r = await driver.dispatch({ ...e, player: e.player ?? player });
        if (!r.success) throw new Error(`${e.type} refused: ${r.error}`);
      }
    };

    /** A stratagem from the panel (its Use button), for a phase where no prompt offered one. */
    const panelStratagem = async (): Promise<void> => {
      if (SKIP_FLOWS || stratUsed.has(stratKey())) return;
      const cs = await controls();
      for (const c of cs.filter((x) => x.text === 'Use' && !x.prompt)) {
        const card = await page.evaluate((i: number) => (document.querySelector(`[data-x="${i}"]`)?.closest('[data-strat], .uk-strat, li, article, div')?.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 60), c.i);
        if (/COMMAND RE-ROLL/i.test(card)) continue; // used from its own prompt
        const before = JSON.stringify(await driver.path('players'));
        await press(c, 'stratagem panel');
        await settle();
        if (JSON.stringify(await driver.path('players')) !== before) {
          noteStratagem('panel', card);
          return;
        }
        report.ui.push({ turn, player, phase: phaseName, what: `panel Use had no effect: ${card}` });
      }
    };

    // ── the phases ──
    const nearestEnemy = (st: Dict, uid: string): { id: string; d: number; dx: number; dy: number } | null => {
      const mine = ((st.units[uid]?.models ?? []) as Dict[]).filter((m) => m.alive !== false && m.position);
      if (mine.length === 0) return null;
      const cx = mine.reduce((s, m) => s + Number(m.position.x), 0) / mine.length;
      const cy = mine.reduce((s, m) => s + Number(m.position.y), 0) / mine.length;
      let best: { id: string; d: number; dx: number; dy: number } | null = null;
      for (const [id, u] of Object.entries(st.units as Dict)) {
        if (Number(u.owner) === Number(st.units[uid].owner) || u.embarked_in) continue;
        for (const m of (u.models ?? []) as Dict[]) {
          if (m.alive === false || !m.position) continue;
          const d = Math.hypot(m.position.x - cx, m.position.y - cy);
          if (best === null || d < best.d) best = { id, d, dx: m.position.x - cx, dy: m.position.y - cy };
        }
      }
      return best;
    };
    const moveAll = async (): Promise<void> => {
      const st = await driver.state();
      const movers = [...new Set((await offers()).filter((a) => a.type === 'BEGIN_NORMAL_MOVE').map((a) => String(a.actor_unit_id)))];
      for (const uid of movers) {
        const e = nearestEnemy(st, uid);
        if (e === null) continue;
        const m = Number(st.units[uid]?.meta?.stats?.move ?? 6);
        // stop ~1.3" short of the nearest enemy model's base (just outside engagement range; a refusal halves it)
        const want = Math.max(0, Math.min(m - 0.25, e.d / PX_PER_INCH - 2.6));
        if (want < 0.5) continue;
        // a fan of headings (terrain and other models block straight lines), then shorter distances
        const tries: Array<[number, number]> = [];
        for (const f of [1, 0.6, 0.3]) for (const deg of [0, 25, -25, 50, -50]) tries.push([want * f, (deg * Math.PI) / 180]);
        let done = false;
        for (const [inches, rot] of tries) {
          if (inches < 0.5) break;
          await settle();
          const ux = e.dx / e.d;
          const uy = e.dy / e.d;
          const dx = inches * (ux * Math.cos(rot) - uy * Math.sin(rot));
          const dy = inches * (ux * Math.sin(rot) + uy * Math.cos(rot));
          const r = await moveUnitTo(driver, uid, { dx, dy }, { answer: settle });
          progress();
          if (r.success || r.steps.length === 1 || r.reset !== true) {
            report.moves.push({ turn, player, unit: uid, inches: Number(inches.toFixed(2)), heading: Math.round((rot * 180) / Math.PI), success: r.success, error: r.error ?? null, reset: r.reset ?? null });
            log(`  moveUnitTo ${uid} ${inches.toFixed(1)}" @${Math.round((rot * 180) / Math.PI)}°: ${r.success ? 'ok' : r.steps.length === 1 ? `BEGIN refused (${r.error})` : `refused (${r.error}), reset FAILED`}`);
          }
          if (r.success) {
            done = true;
            break;
          }
          if (r.steps.length === 1) {
            report.refused_offers = [...(report.refused_offers ?? []), { turn, player, unit: uid, action: 'BEGIN_NORMAL_MOVE', error: r.error }];
            done = true;
            break;
          }
          if (r.reset !== true) throw new Error(`${uid}: refused move not reset`);
        }
        if (!done) {
          report.moves.push({ turn, player, unit: uid, inches: 0, success: false, error: 'every heading refused' });
          log(`  moveUnitTo ${uid}: every heading refused (stays)`);
        }
      }
    };

    const shooting = async (): Promise<void> => {
      const tried = new Set<string>();
      for (let n = 0; n < 6; n++) {
        await settle();
        const shooters = [...new Set((await offers()).filter((a) => a.type === 'SELECT_SHOOTER').map((a) => String(a.actor_unit_id)))].filter((u) => !tried.has(u));
        const u = shooters[0];
        if (u === undefined) return;
        tried.add(u);
        await tapUnit(u);
        let cs = await controls();
        const sel = cs.find((c) => c.at === 'SELECT_SHOOTER' && c.unit === u);
        if (sel) await press(sel, 'shoot');
        cs = await controls();
        const target = cs.find((c) => c.ui === 'shoot-target');
        if (!target) {
          const skip = cs.find((c) => c.at === 'SKIP_UNIT');
          if (skip) await press(skip, 'shoot (no target)');
          continue;
        }
        await press(target, 'shoot target');
        const before = await driver.path(`units.${u}.flags`);
        await settle();
        report.flows.shots++;
        if (report.flows.shots <= 2) await screenshot(`shooting_${u}`);
        void before;
      }
    };

    const charge = async (): Promise<void> => {
      const tried = new Set<string>();
      for (let n = 0; n < 4; n++) {
        await settle();
        const chargers = [...new Set((await offers()).filter((a) => a.type === 'DECLARE_CHARGE' || a.type === 'SELECT_CHARGE_UNIT').map((a) => String(a.actor_unit_id ?? a.unit_id)))].filter((u) => !tried.has(u));
        const u = chargers[0];
        if (u === undefined) return;
        tried.add(u);
        await tapUnit(u);
        let cs = await controls();
        const target = cs.find((c) => c.ui === 'charge-target');
        if (!target) {
          const skip = cs.find((c) => c.at === 'SKIP_CHARGE' && c.unit === u);
          if (skip) await press(skip, 'charge (no target)');
          continue;
        }
        await press(target, 'charge target');
        cs = await controls();
        const declare = cs.find((c) => c.id === 'declare-charge');
        if (!declare) {
          await gap(`charge ${u}: no Declare charge button after a target`, 'skipped');
          continue;
        }
        await press(declare, 'declare charge');
        report.flows.charges_declared++;
        await settle(); // the roll, the re-roll prompt
        if (!(await controls()).some((c) => c.id === 'snap-to-contact')) continue; // the charge failed (too short) or resolved
        // 11e: the targets are picked again after the roll (the declared ones it can reach)
        for (const t of (await controls()).filter((c) => c.ui === 'charge-target')) await press(t, 'charge target (after the roll)');
        const snap = (await controls()).find((c) => c.id === 'snap-to-contact');
        if (!snap) continue;
        const enemy = ((await driver.path(`phase_state.charge.pending_charges.${u}.targets`)) as string[] | null)?.[0] ?? null;
        await screenshot(`charge_${u}_rolled`);
        await press(snap, 'charge move');
        let err = await panelError();
        // Z2 3ce5877bc: no legal end position for this roll (the board's searches all refused; e.g. desktop t8 Meganobz ->
        // Jetbike, every reachable engagement spot taken, .llm/repro/g5-oval-desktop-t8.*): the board says so in
        // #charge-note and offers #skip-charge beside it. That is the player's path, not a gap: Skip Charge.
        const impossible = await page.evaluate(() => /No legal charge move found/i.test(document.querySelector('#charge-note')?.textContent ?? ''));
        const skipBtn = (await controls()).find((c) => c.id === 'skip-charge' || c.ui === 'skip-charge');
        if (impossible && skipBtn) {
          await press(skipBtn, 'charge impossible for this roll: Skip Charge');
          await settle();
          await screenshot(`charge_${u}_impossible_skipped`);
          continue;
        }
        // Z2 79a0f60eb (Godot ChargeController): Snap / a drag only STAGE the models (ghosts); "Confirm Charge Moves"
        // makes the charge. Older builds charged on Snap and have no such button.
        const confirmCharge = (await controls()).find((c) => c.id === 'confirm-charge' || c.ui === 'charge-confirm');
        if (confirmCharge && err === '') {
          await press(confirmCharge, 'confirm charge moves');
          err = await panelError();
        }
        if (err !== '' && enemy !== null) {
          await gap(`Snap to Contact refused: ${err.slice(0, 140)}`, 'a real drag of the unit toward the target');
          err = await dragCharge(u, enemy);
        }
        await settle();
        const fl = (await driver.path(`units.${u}.flags`)) as Dict | null; // (the engine sets charged_this_turn)
        const charged = fl?.charged_this_turn === true || fl?.has_charged === true;
        if (charged) report.flows.charges_made++;
        else if (err !== '') {
          // a rolled charge the player cannot make: is there a control to give it up?
          const giveUp = (await controls()).find((c) => /^(COMPLETE_UNIT_CHARGE|SKIP_CHARGE|CANCEL_CHARGE)/.test(c.at) || /give up|abandon|fail the charge/i.test(c.text));
          if (giveUp) await press(giveUp, 'charge given up');
          else if (/No charge targets selected/.test(err) && (await harnessCharge(u))) {
            await gap(`charge ${u}: the roll succeeded but the UI has no post-roll target choice (11e); Snap / drag send no target_unit_ids`, 'APPLY_CHARGE_MOVE {target_unit_ids, per_model_paths} + COMPLETE_UNIT_CHARGE through __game');
            report.flows.charges_made++;
            report.flows.charges_via_harness = (report.flows.charges_via_harness ?? 0) + 1;
          } else {
            const out = (await offers()).find((a) => /^(COMPLETE_UNIT_CHARGE|SKIP_CHARGE)$/.test(String(a.type)) && String(a.actor_unit_id ?? a.unit_id ?? '') === u) ?? (await offers()).find((a) => /^(COMPLETE_UNIT_CHARGE|SKIP_CHARGE)$/.test(String(a.type)));
            await gap(`charge move refused for ${u} (${err.slice(0, 120)}) and no control gives the charge up`, out ? `${out.type} through __game` : 'nothing offered: the phase cannot end');
            if (out) await driver.dispatch({ ...out, player: out.player ?? player });
          }
        }
        await screenshot(`charge_${u}_${charged ? 'made' : 'not_made'}`);
      }
    };
    /**
     * The harness charge move (a GAP workaround): every model translated alike so the one nearest the
     * nearest selectable target ends 0.5" from its base, with the 11e post-roll target selection.
     */
    const harnessCharge = async (u: string): Promise<boolean> => {
      const st = await driver.state();
      const pend = ((st.phase_state?.charge?.pending_charges ?? {}) as Dict)[u] ?? {};
      const targets = ((pend.selectable_targets ?? pend.declared_targets ?? []) as string[]).filter((t) => st.units[t]);
      const rad = (mm: unknown): number => (Number(mm ?? 32) / 25.4 / 2) * PX_PER_INCH;
      for (const enemy of targets) {
        let best: { m: Dict; e: Dict; d: number } | null = null;
        for (const m of (st.units[u].models as Dict[]).filter((x) => x.alive !== false && x.position))
          for (const e of (st.units[enemy].models as Dict[]).filter((x) => x.alive !== false && x.position)) {
            const d = Math.hypot(e.position.x - m.position.x, e.position.y - m.position.y);
            if (best === null || d < best.d) best = { m, e, d };
          }
        if (best === null) continue;
        for (const gapIn of [0.5, 0.25, 0.9]) {
          const k = (best.d - rad(best.m.base_mm) - rad(best.e.base_mm) - gapIn * PX_PER_INCH) / best.d;
          const dx = (best.e.position.x - best.m.position.x) * k;
          const dy = (best.e.position.y - best.m.position.y) * k;
          const paths: Dict = {};
          for (const m of (st.units[u].models as Dict[]).filter((x) => x.alive !== false && x.position)) paths[String(m.id)] = [[m.position.x, m.position.y], [m.position.x + dx, m.position.y + dy]];
          const r = await driver.dispatch({ type: 'APPLY_CHARGE_MOVE', actor_unit_id: u, player, payload: { per_model_paths: paths, target_unit_ids: [enemy] } });
          if (!r.success) continue;
          await settle();
          const c = await driver.dispatch({ type: 'COMPLETE_UNIT_CHARGE', actor_unit_id: u, player });
          log(`  harness charge ${u} -> ${enemy} (${gapIn}"): ${c.success ? 'ok' : c.error}`);
          return true;
        }
      }
      return false;
    };
    /** Drag the whole unit (no Shift) so that its model nearest the target ends just outside base contact. */
    const dragCharge = async (u: string, enemy: string): Promise<string> => {
      const st = await driver.state();
      let best: { m: Dict; e: Dict; d: number } | null = null;
      for (const m of (st.units[u].models as Dict[]).filter((x) => x.alive !== false && x.position))
        for (const e of (st.units[enemy].models as Dict[]).filter((x) => x.alive !== false && x.position)) {
          const d = Math.hypot(e.position.x - m.position.x, e.position.y - m.position.y);
          if (best === null || d < best.d) best = { m, e, d };
        }
      if (best === null) return 'no models';
      const rad = (mm: unknown): number => (Number(mm ?? 32) / 25.4 / 2) * PX_PER_INCH;
      const gapPx = best.d - rad(best.m.base_mm) - rad(best.e.base_mm) - 0.4 * PX_PER_INCH;
      const k = gapPx / best.d;
      const from = await boardPoint(best.m.position.x, best.m.position.y);
      const to = await boardPoint(best.m.position.x + (best.e.position.x - best.m.position.x) * k, best.m.position.y + (best.e.position.y - best.m.position.y) * k);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 12 });
      await page.mouse.up();
      await driver.idle();
      // the staged charge (Z2 79a0f60eb): the drag places the models; Confirm Charge Moves makes the charge
      const confirmCharge = (await controls()).find((c) => c.id === 'confirm-charge' || c.ui === 'charge-confirm');
      if (confirmCharge && (await panelError()) === '') {
        await press(confirmCharge, 'confirm charge moves (after the drag)');
        await driver.idle();
      }
      return panelError();
    };

    const fight = async (): Promise<void> => {
      const tries = new Map<string, number>(); // (a fighter can come back: the fight sequence alternates)
      for (let n = 0; n < 24; n++) {
        await settle();
        const fighters = [...new Set((await offers()).filter((a) => a.type === 'SELECT_FIGHTER').map((a) => String(a.unit_id ?? a.actor_unit_id)))].filter((u) => (tries.get(u) ?? 0) < 2);
        const u = fighters[0];
        if (u === undefined) return;
        tries.set(u, (tries.get(u) ?? 0) + 1);
        await tapUnit(u);
        let cs = await controls();
        const sel = cs.find((c) => c.at === 'SELECT_FIGHTER' && c.unit === u);
        if (!sel) {
          await gap(`fighter ${u} offered but no Select button after a tap`, 'SELECT_FIGHTER through __game');
          await driver.dispatch((await offers()).find((a) => a.type === 'SELECT_FIGHTER' && String(a.unit_id ?? a.actor_unit_id) === u)!);
        } else await press(sel, 'fight');
        await settle(); // the windows the selection opens (a stratagem window, EPIC CHALLENGE, ...)
        cs = await controls();
        if (!cs.some((c) => c.ui === 'fight-target') && cs.some((c) => /^Pile in: /.test(c.text))) {
          // the fighter's optional (Overrun) pile-in is forced: a drag, Confirm move disabled until something moves
          await gap(`fighter ${u}: the Pile in prompt needs a drag (Confirm move disabled, no "no pile-in"), though ASSIGN_ATTACKS_UI is offered`, 'PILE_IN with no movements through __game');
          const r = await driver.dispatch({ type: 'PILE_IN', unit_id: u, actor_unit_id: u, payload: { movements: {} } });
          if (!r.success) log(`  PILE_IN (no move) refused: ${r.error}`);
          await settle();
          cs = await controls();
        }
        const target = cs.find((c) => c.ui === 'fight-target');
        if (target) await press(target, 'fight target');
        for (const w of (await controls()).filter((c) => c.ui === 'attack')) await press(w, 'fight weapon');
        // the AttackAssignmentDialog port (cp14): Best Weapons when nothing is assigned yet, then Fight! (Godot's
        // _on_confirmed: hide + ASSIGN_ATTACKS..., CONFIRM_AND_RESOLVE_ATTACKS, ROLL_DICE); earlier builds: Confirm
        const assigned = await page.evaluate(() => /^\s*1\. /m.test(document.body.innerText));
        const best = (await controls()).find((c) => /^Best Weapons/.test(c.text));
        if (best && !assigned) await press(best, 'fight best weapons');
        const confirm = (await controls()).find((c) => c.text === 'Fight!') ?? (await controls()).find((c) => c.text === 'Confirm');
        if (confirm) await press(confirm, 'fight confirm');
        await settle();
        report.flows.fights++;
        if (report.flows.fights <= 3) await screenshot(`fight_${u}`);
      }
    };

    // ── the game ──
    const played = new Set<string>();
    let guard = 0;
    while (turn <= TURNS) {
      if (++guard > 400) throw new Error('the game did not finish in 400 steps');
      await settle();
      const ph = await driver.phase();
      if ((await driver.path('meta.game_over')) === true || ph.name === 'GAME_OVER') break;
      if (ph.activePlayer !== player) {
        report.turns.push({ turn, player, ended_in: ph });
        turn++;
        player = ph.activePlayer;
        if (turn > TURNS) break;
        log(`-- [${vp}] turn ${turn}: player ${player} (round ${ph.battleRound})`);
      }
      phaseName = ph.name;
      const key = `${turn}:${ph.name}`;
      if (!played.has(key)) {
        played.add(key);
        log(`${ph.name} (P${player}, round ${ph.battleRound})`);
        await screenshot(ph.name.toLowerCase());
        if (ph.name === 'MOVEMENT') {
          await moveAll();
          await screenshot('movement_after_moves');
        }
        if (!SKIP_FLOWS) {
          if (ph.name === 'SHOOTING') await shooting();
          if (ph.name === 'CHARGE') await charge();
          if (ph.name === 'FIGHT') await fight();
          await panelStratagem();
        }
      }
      await endPhase();
      const nx = await driver.phase();
      log(`  -> ${nx.name} (P${nx.activePlayer})`);
    }

    const after = await driver.phase();
    report.end = after;
    await settle();
    report.final_screenshot = await screenshot('end');
    const v = await driver.verify({ sinceMarker: marker });
    report.verify = v;
    const players = new Set(report.turns.map((t: Dict) => t.player));
    if (report.turns.length < Math.min(TURNS, 2)) failure = `only ${report.turns.length} turns finished`;
    if (failure === '' && players.size < 2) failure = 'both players did not take a turn';
    if (failure === '' && v.verdict !== 'PASS') failure = `verify FAIL: ${v.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join(' | ')}`;
    const phasesNoStrat = SKIP_FLOWS ? [] : PHASES_WITH_FLOWS.filter((ph) => !stratUsed.has(ph));
    report.phases_without_stratagem = phasesNoStrat;
    log(`[${vp}] end: ${after.name}, round ${after.battleRound}, player ${after.activePlayer}; verify ${v.verdict}`);
    log(`[${vp}] flows: ${JSON.stringify(report.flows)}; stratagems used ${report.stratagems.length} (${[...new Set(report.stratagems.map((s: Dict) => s.phase))].join(', ')})`);
  } catch (e) {
    failure = e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e);
    report.failure_screenshot = await (async () => {
      try {
        const pages = (ctx as unknown as { pages(): Page[] }).pages();
        const pth = join(out, 'FAILED.png');
        await new GameDriver(pages[0]).screenshot(pth);
        return pth;
      } catch {
        return null;
      }
    })();
  } finally {
    if (watchdog !== null) clearInterval(watchdog);
    watchdog = null;
    await ctx.close().catch(() => undefined);
  }
  report.status = failure === '' ? 'pass' : 'fail';
  report.failure = failure;
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2));
  return report;
}

const reports: Dict[] = [];
try {
  for (const vp of VIEWPORTS) reports.push(await play(vp));
} finally {
  await server.close();
  await browser.close();
}
writeFileSync(join(OUT, 'report.json'), JSON.stringify(reports, null, 2));
// the id list per viewport ({id: count}) and its diff against a baseline
const ids: { [vp: string]: { [id: string]: number } } = {};
for (const r of reports) {
  const m: { [id: string]: number } = {};
  const add = (id: string): void => {
    m[id] = (m[id] ?? 0) + 1;
  };
  for (const g of r.gaps as Gap[]) add(g.id ?? gapId(g));
  for (const e of (r.page_errors ?? []) as Dict[]) add(pageErrorId(String(e.error)));
  for (const o of (r.refused_offers ?? []) as Dict[]) add(refusedOfferId(o));
  ids[r.viewport] = Object.fromEntries(Object.entries(m).sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true })));
}
writeFileSync(join(OUT, 'gaps.json'), JSON.stringify(ids, null, 2));
let scriptFailed = false;
let anyGap = false;
function accepted(): { [id: string]: string } {
  if (ACCEPTED_FILE === '') return {};
  const all = JSON.parse(readFileSync(ACCEPTED_FILE, 'utf8')) as { [profile: string]: { [id: string]: string } };
  return all[RULES_PROFILE] ?? {};
}
for (const r of reports) {
  // a verify FAIL that only reflects page errors is a gap (G7...), not a script failure
  const pageOnly = /^verify FAIL: (log\.no_errors|page\.no_errors)/.test(String(r.failure ?? '')) && r.end !== undefined;
  log(`\n[${r.viewport}] ${r.status === 'pass' ? 'PASS' : pageOnly ? 'PASS (page errors listed as gaps)' : `FAIL: ${r.failure}`}`);
  scriptFailed ||= r.status !== 'pass' && !pageOnly;
  log(`  gap ids (${Object.keys(ids[r.viewport]).length}): ${Object.entries(ids[r.viewport]).map(([k, n]) => `${k}×${n}`).join(', ') || 'none'}`);
  for (const g of r.gaps as Gap[]) log(`  - ${g.id} T${g.turn} P${g.player} ${g.phase}: ${g.waiting_on.slice(0, 160)} -> ${g.workaround}`);
  for (const e of (r.page_errors ?? []) as Dict[]) log(`  - ${pageErrorId(String(e.error))} T${e.turn} P${e.player} ${e.phase} after "${e.control}": ${String(e.error).slice(0, 120)}`);
  for (const o of (r.refused_offers ?? []) as Dict[]) log(`  - ${refusedOfferId(o)} T${o.turn} P${o.player} ${o.action} ${o.unit}: ${o.error}`);
  if (r.phases_without_stratagem?.length) log(`  phases with no stratagem used: ${r.phases_without_stratagem.join(', ')}`);
  const acc = accepted();
  const open = Object.keys(ids[r.viewport]).filter((k) => !(k in acc));
  for (const k of Object.keys(ids[r.viewport]).filter((x) => x in acc)) log(`  accepted under the ${RULES_PROFILE} profile: ${k} — ${acc[k]}`);
  anyGap ||= open.length > 0;
}
if (BASELINE !== '' && existsSync(BASELINE)) {
  const base = JSON.parse(readFileSync(BASELINE, 'utf8')) as typeof ids;
  for (const vp of Object.keys(ids)) {
    const now = ids[vp];
    const was = base[vp] ?? {};
    const fresh = Object.keys(now).filter((k) => !(k in was));
    const fixed = Object.keys(was).filter((k) => !(k in now));
    const changed = Object.keys(now).filter((k) => k in was && was[k] !== now[k]).map((k) => `${k} ${was[k]}→${now[k]}`);
    const rep = reports.find((x) => x.viewport === vp);
    const partial = rep?.hang ? ` — PARTIAL: the run stopped at T${rep.hang.turn} ${rep.hang.phase} (G13), so "fixed" only means "not reached"` : '';
    log(`\n[${vp}] vs ${BASELINE}: new ${fresh.join(', ') || 'none'}; fixed ${fixed.join(', ') || 'none'}; count changed ${changed.join(', ') || 'none'}${partial}`);
  }
}
const bad = scriptFailed || (STRICT && anyGap);
if (STRICT && anyGap) log('\n--strict: gaps remain (see the ids above)');
log(`output ${OUT}`);
if (bad) process.exitCode = 1;
