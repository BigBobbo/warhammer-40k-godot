// Playwright twins of Godot's ai_suggestion_* scenarios (40k/tests/scenarios/ai_suggestion_*.json), which the
// browser scenario runner lists as "unsupported: UI only" (their steps are GDScript on Main._ai_suggestion_panel /
// AISuggestionBoardOverlay). Each twin plays the same fixture and phase in web/apps/game and asserts the same things
// on the web card (@w40k/board suggest.ts / ai-breakdown.ts: #ai-suggestion, #ai-breakdown, #ai-subtitle, the
// ai-cycle ◀ / ▶ buttons, ai-link unit keys, ✔ Accept) and the board overlay (g.ai-suggestion-overlay).
// Godot node reads map to: _decision.type / actor -> #ai-suggestion[data-type / data-actor]; breakdown_text ->
// #ai-breakdown text; _subtitle -> #ai-subtitle; _cycle_order -> the order the ◀ / ▶ walk (the card's unit links);
// overlay summary() -> the overlay's data-actors / data-targets / data-moves / data-goal / data-preview;
// AIPlayer.get_action_log().size() == 0 -> the room's history did not grow.
//
//   node packages/game-test/scripts/suggest-scenarios.ts [--only <id,...>] [--out DIR]
//
// Report + screenshots: web/test-results/game-test-suggest-scenarios/<id>/ (git-ignored). Desktop (the K hotkey);
// a twin with `viewports` also runs on a phone (Pixel 7: the Suggest (K) button), output <id>/<viewport>/.

import { pinned } from '@w40k/ui-kit/testing';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { GameDriver } from '../src/playwright.ts';
import type { PageLike } from '../src/playwright.ts';
import { declinePendingWindows } from '../src/moves.ts';
import { createActiveMission, missionById } from '@w40k/engine/missions/secondary';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { rulesProfileChange } from '@w40k/engine/engine';
import { startAppServer, WEB } from './host-server.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state dicts

const arg = (name: string, def: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
};
const OUT = resolve(arg('out', join(WEB, 'test-results', 'game-test-suggest-scenarios')));
const ONLY = arg('only', '').split(',').filter(Boolean);

type Page = PageLike & {
  goto(u: string): Promise<unknown>;
  route(url: string, h: (r: { fulfill(o: { status: number; contentType: string; body: string }): Promise<void> }) => unknown): Promise<void>;
  click(selector: string, o?: { timeout?: number }): Promise<void>;
  hover(selector: string, o?: { timeout?: number }): Promise<void>;
  waitForSelector(selector: string, o?: { timeout?: number; state?: string }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  fill(selector: string, value: string, o?: { timeout?: number }): Promise<void>;
  keyboard: { press(key: string): Promise<void> };
};
interface Browser {
  newContext(o?: unknown): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }>;
  close(): Promise<void>;
}

/** The card as the page shows it. */
interface Card {
  open: boolean;
  type: string;
  actor: string;
  player: number;
  subtitle: string;
  text: string;
  /** the AI's order (◀ / ▶ walk it): the card's unit links, in order */
  links: string[];
  cycle: boolean;
  accept: { disabled: boolean; title: string } | null;
  status: string;
  overlay: { actors: string[]; targets: string[]; moves: number; goal: string; preview: string } | null;
}

/** What a twin can do (the Godot step it stands for in the comment of each case). */
class Ctx {
  readonly page: Page;
  readonly d: GameDriver;
  readonly out: string;
  readonly steps: string[] = [];
  readonly problems: string[] = [];
  readonly shots: string[] = [];
  /** The run's viewport ('desktop' | 'phone'). */
  readonly viewport: string;
  constructor(page: Page, d: GameDriver, out: string, viewport = 'desktop') {
    this.page = page;
    this.d = d;
    this.out = out;
    this.viewport = viewport;
  }
  /** DirAccess.get_files_at("user://ai_test_cases/"): the browser's ai_test_cases files (IndexedDB w40k-ai-test-cases). */
  caseFiles(): Promise<string[]> {
    return this.page.evaluate(
      () =>
        new Promise<string[]>((resolve, reject) => {
          const req = indexedDB.open('w40k-ai-test-cases', 1);
          req.onupgradeneeded = () => {
            if (!req.result.objectStoreNames.contains('files')) req.result.createObjectStore('files');
          };
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const r = req.result.transaction('files', 'readonly').objectStore('files').getAllKeys();
            r.onsuccess = () => {
              req.result.close();
              resolve((r.result as IDBValidKey[]).map(String).sort());
            };
            r.onerror = () => reject(r.error);
          };
        }),
    );
  }
  /** A stored case file's text ('' when missing). */
  caseFile(path: string): Promise<string> {
    return this.page.evaluate(
      (p: string) =>
        new Promise<string>((resolve, reject) => {
          const req = indexedDB.open('w40k-ai-test-cases', 1);
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const r = req.result.transaction('files', 'readonly').objectStore('files').get(p);
            r.onsuccess = () => {
              req.result.close();
              resolve(String((r.result as { text?: string } | undefined)?.text ?? ''));
            };
            r.onerror = () => reject(r.error);
          };
        }),
      path,
    );
  }
  /** Delete stored case files (the scenario's cleanup: only the ones it created). */
  deleteCaseFiles(paths: string[]): Promise<number> {
    return this.page.evaluate(
      (ps: string[]) =>
        new Promise<number>((resolve, reject) => {
          const req = indexedDB.open('w40k-ai-test-cases', 1);
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const t = req.result.transaction('files', 'readwrite');
            for (const p of ps) t.objectStore('files').delete(p);
            t.oncomplete = () => {
              req.result.close();
              resolve(ps.length);
            };
            t.onerror = () => reject(t.error);
          };
        }),
      paths,
    );
  }
  log(s: string): void {
    this.steps.push(s);
    process.stdout.write(`  ${s}\n`);
  }
  /** An assert Godot's own run of the scenario fails too (a stale scenario expectation): reported, not counted. */
  godotFails(ok: boolean, what: string, why: string): void {
    this.log(`${ok ? 'XPASS' : 'xfail'} ${what} — Godot fails it too: ${why}`);
  }
  check(ok: boolean, what: string): void {
    this.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
    if (!ok) this.problems.push(what);
  }
  async shot(label: string): Promise<void> {
    this.shots.push(await this.d.screenshot(join(this.out, `${String(this.shots.length + 1).padStart(2, '0')}_${label}.png`)));
  }
  history(): Promise<number> {
    return this.page.evaluate(() => Number(((globalThis as unknown as { __game: Dict }).__game.play?.mounted?.ui?.session?.history ?? []).length));
  }
  /** Room history entries (recorded actions) from `from` on. */
  actionsSince(from: number): Promise<string[]> {
    return this.page.evaluate((f: number) => (((globalThis as unknown as { __game: Dict }).__game.play?.mounted?.ui?.session?.history ?? []) as Dict[]).slice(f).map((e) => String((e.recorded ?? e.action)?.type ?? '')), from);
  }
  card(): Promise<Card> {
    return this.page.evaluate(() => {
      const c = document.querySelector('#ai-suggestion') as HTMLElement | null;
      const o = document.querySelector('g.ai-suggestion-overlay');
      const acc = document.querySelector('#ai-accept') as HTMLButtonElement | null;
      const split = (s: string | null): string[] => (s ?? '').split(',').filter(Boolean);
      return {
        open: c !== null,
        type: c?.dataset.type ?? '',
        actor: c?.dataset.actor ?? '',
        player: Number(c?.dataset.player ?? 0),
        subtitle: document.querySelector('#ai-subtitle')?.textContent?.trim() ?? '',
        // Godot's breakdown_text: the card's plain text (build_breakdown's text, '== SECTION ==' headings)
        text: String((globalThis as unknown as { __game: Dict }).__game.play?.mounted?.ui?.suggestionBreakdown?.(false)?.text ?? ''),
        links: [...document.querySelectorAll('#ai-suggestion [data-ui="ai-link"][data-key^="unit:"]')].map((b) => String((b as HTMLElement).dataset.key).slice(5)),
        cycle: document.querySelector('#ai-next') !== null && document.querySelector('#ai-prev') !== null,
        accept: acc ? { disabled: acc.disabled, title: acc.title } : null,
        status: document.querySelector('#ai-accept-status')?.textContent?.trim() ?? '',
        overlay: o ? { actors: split(o.getAttribute('data-actors')), targets: split(o.getAttribute('data-targets')), moves: Number(o.getAttribute('data-moves') ?? 0), goal: o.getAttribute('data-goal') ?? '', preview: o.getAttribute('data-preview') ?? '' } : null,
      };
    });
  }
  /** The AI's unit order for the card's suggestion (the driver's decision._ai_unit_order.order unit ids). */
  order(): Promise<string[]> {
    return this.page.evaluate(() => {
      const ui = (globalThis as unknown as { __game: Dict }).__game.play?.mounted?.ui;
      const mo = ui?.suggestion?.decision?._ai_unit_order ?? {};
      return ((mo.order ?? []) as Dict[]).map((e) => String(e.unit_id ?? ''));
    });
  }
  /** AISuggestionBreakdownPanel.full_text (the Copy text: every section expanded). */
  fullText(): Promise<string> {
    return this.page.evaluate(() => String((globalThis as unknown as { __game: Dict }).__game.play?.mounted?.ui?.suggestionBreakdown?.(true)?.text ?? ''));
  }
  decision(): Promise<Dict> {
    return this.page.evaluate(() => JSON.parse(JSON.stringify((globalThis as unknown as { __game: Dict }).__game.play?.mounted?.ui?.suggestion?.decision ?? {})));
  }
  meta(): Promise<Dict> {
    return this.page.evaluate(() => JSON.parse(JSON.stringify((globalThis as unknown as { __game: Dict }).__game.play?.mounted?.ui?.suggestion?.meta ?? {})));
  }
  /** K (Godot: simulate_key K / click the AI Suggestion button). */
  async ask(): Promise<Card> {
    await this.page.keyboard.press('k');
    await this.page.waitForSelector('#ai-suggestion', { timeout: 60_000 });
    await this.d.idle();
    return this.card();
  }
  /** The Suggest (K) button (Godot: click_node the AI Suggestion button). */
  async askButton(): Promise<Card> {
    await this.page.click('#ai-suggest', { timeout: 10_000 });
    await this.page.waitForSelector('#ai-suggestion', { timeout: 60_000 });
    await this.d.idle();
    return this.card();
  }
  /** Wait for the card to show a different suggestion than `prev` (a refresh after an action / a cycle). */
  async changed(prev: Card, ms = 60_000): Promise<Card> {
    const t0 = Date.now();
    for (;;) {
      const c = await this.card();
      if (c.open && (c.actor !== prev.actor || c.type !== prev.type || c.subtitle !== prev.subtitle)) return c;
      if (Date.now() - t0 > ms) return c;
      await this.page.waitForTimeout(200);
    }
  }
  async cycle(step: 1 | -1): Promise<Card> {
    const prev = await this.card();
    await this.page.click(step === 1 ? '#ai-next' : '#ai-prev', { timeout: 10_000 });
    return this.changed(prev);
  }
  async link(key: string): Promise<Card> {
    const prev = await this.card();
    await this.page.click(`#ai-suggestion [data-ui="ai-link"][data-key="${key}"]`, { timeout: 10_000 });
    return this.changed(prev);
  }
  async accept(): Promise<Card> {
    await this.page.click('#ai-accept', { timeout: 10_000 });
    await this.d.idle();
    await this.page.waitForTimeout(500);
    return this.card();
  }
  async close(): Promise<void> {
    await this.page.click('#ai-close', { timeout: 10_000 });
    await this.d.idle();
  }
  /** A room action as the human seat (Godot: PhaseManager.current_phase_instance.execute_action). */
  async dispatch(action: Dict): Promise<Dict> {
    const r = await this.d.dispatch(action as never);
    await this.d.idle();
    return r as unknown as Dict;
  }
  async transition(phase: number): Promise<void> {
    await this.page.evaluate((p: number) => (globalThis as unknown as { __game: Dict }).__game.transitionToPhase(p), phase);
    await this.d.idle();
  }
}

interface Twin {
  id: string;
  fixture: string;
  phase: number;
  /** meta.active_player before the transition (Godot: GameState.set_active_player). */
  active?: number;
  /** More set-up writes before the transition (Godot's execute_script pokes), from the fixture's state. */
  writes?: (st: Dict) => Array<{ path: string; value: unknown }>;
  /** Not portable (what Godot checks has no web counterpart yet): the reason, reported as SKIP. */
  skip?: string;
  /** The viewports it runs on (default desktop only). */
  viewports?: Array<'desktop' | 'phone'>;
  run(c: Ctx): Promise<void>;
}

/**
 * ai_suggestion_unit_order_{deployment,shooting,charge,fight}: the card names the AI's first unit ("<head>"), the
 * order's first unit is the suggestion, ▶ shows the 2nd ("2nd in the order", "<second>"), ◀ returns; nothing runs.
 * `act` (deployment / shooting / charge) carries out the first unit's turn; the card refreshes without it.
 */
function unitOrderTwin(id: string, fixture: string, phase: number, head: string, second: string, act?: (c: Ctx, first: string, dec: Dict) => Promise<Dict>, before?: (c: Ctx) => Promise<void>): Twin {
  return {
    id,
    fixture,
    phase,
    async run(c) {
      if (before) await before(c);
      const h0 = await c.history();
      const a = await c.ask();
      const order = await c.order();
      c.log(`card: ${a.type} ${a.actor} P${a.player}; "${a.text.split('\n').slice(0, 6).join(' / ').slice(0, 300)}"`);
      c.check(a.text.includes(head), `"${head}"`);
      c.check(order.length >= 2 && a.actor === order[0], `the suggestion is the order's first unit (${a.actor}; order ${order.join(', ')})`);
      c.check(a.cycle, 'Unit ◀ / ▶ shown');
      await c.shot('01_first_unit');
      const b = await c.cycle(1);
      c.check(b.actor === order[1], `▶: the 2nd unit (${b.actor} == ${order[1]})`);
      c.check(b.text.includes('2nd in the order'), '"2nd in the order"');
      c.check(b.text.includes(second), `"${second}"`);
      await c.shot('02_second_unit');
      const p = await c.cycle(-1);
      c.check(p.actor === order[0], `◀: back to the first unit (${p.actor})`);
      const since = await c.actionsSince(h0);
      c.check(since.every((t) => t === 'SELECT_SHOOTER'), `nothing executed by the AI (${since.join(', ') || 'none'})`);
      if (act) {
        const first = order[0];
        const r = await act(c, first, await c.decision());
        c.check(r.success === true, `the first unit acts${r.success ? '' : `: ${String(r.error ?? '')}`}`);
        const q = await c.changed(p);
        const now = await c.order();
        c.check(q.open, 'the card stays open');
        c.check(!now.includes(first), `the card refreshed without ${first} (order ${now.join(', ')})`);
        c.check(q.subtitle.includes('updated after'), `"updated after" ("${q.subtitle}")`);
        await c.shot('03_refreshed');
      }
    },
  };
}

/**
 * Godot's fight set-up step, up to 7 times: decline the pending windows, then ask the AI and, unless its suggestion is
 * the fight order (the card the scenario is about), carry it out (the 11e Pile In step's PILE_INs, both players).
 */
async function playToFightOrder(c: Ctx): Promise<void> {
  return playUntil(c, (types) => types.includes('fight_order'));
}

/** Godot's fight set-up loop, stopping where `stop(records, description)` holds (the card the scenario is about). */
async function playUntil(c: Ctx, stop: (types: string[], description: string) => boolean, max = 7): Promise<void> {
  for (let i = 0; i < max; i++) {
    await declineWindows(c);
    // (EpicChallengeDialog._on_decline_pressed: the Epic Challenge prompt for the selected fighter)
    const epic = (await c.d.available()).find((a) => a.type === 'DECLINE_EPIC_CHALLENGE');
    if (epic) {
      const er = await c.dispatch(epic);
      c.log(`set-up: DECLINE_EPIC_CHALLENGE -> ${er.success ? 'ok' : String(er.error)}`);
    }
    const a = await c.ask();
    const dec = await c.decision();
    const types = ((dec._ai_decision_records ?? []) as Dict[]).map((r) => String(r.decision_type ?? ''));
    await c.close();
    if (stop(types, String(dec._ai_description ?? ''))) {
      c.log(`set-up: FIGHT_RECORD ${String(dec._ai_description ?? '')}`);
      return;
    }
    const r = await c.dispatch(Object.fromEntries(Object.entries(dec).filter(([k]) => !k.startsWith('_ai'))));
    c.log(`set-up: ${a.type} P${a.player} ${String(dec._ai_description ?? '').slice(0, 80)} -> ${r.success ? 'ok' : String(r.error)}`);
  }
}

/** The fight fixtures open with stratagem windows / the Epic Challenge prompt: declined as Godot's setup steps do. */
async function declineWindows(c: Ctx): Promise<void> {
  const n = await declinePendingWindows(c.d as never);
  c.log(`declined ${JSON.stringify(n)} pending window(s)`);
}

const TWINS: Twin[] = [
  {
    // ai_suggestion_on_demand: the button is there for the human; K and the button both open the card; nothing runs
    id: 'ai_suggestion_on_demand',
    fixture: 'audit_382_cp_grant',
    phase: 7,
    active: 1,
    async run(c) {
      c.check(await c.page.evaluate(() => document.querySelector('#ai-suggest') !== null), 'the Suggest (K) button is shown (Main._ai_suggestion_button.visible)');
      const h0 = await c.history();
      const a = await c.askButton();
      c.check(a.open && a.type !== '', `the button opens a suggestion (${a.type})`);
      c.check(a.player === 1, `for the active human seat (P${a.player})`);
      await c.shot('01_suggestion');
      await c.close();
      const b = await c.ask();
      c.check(b.open && b.type === a.type, `K opens the same suggestion (${b.type})`);
      c.check((await c.history()) === h0, 'nothing executed (AIPlayer.get_action_log().size() == 0)');
      c.check((await c.d.phase()).phase === 7, 'still Movement');
      await c.shot('02_hotkey_suggestion');
    },
  },
  {
    // ai_suggestion_save_test_case: K, type a note ('k' in the note is a letter, not the hotkey), 'Bad call' saves the
    // position (.w40ksave) + a wh40k_ai_test_case JSON (verdict, note, the suggestion's signature) into ai_test_cases/
    // (Godot user://; the browser's IndexedDB), the card says so, nothing runs; 'Good call' saves a second case. The
    // files this scenario made are removed at the end (it must not litter the player's ai_test_cases).
    id: 'ai_suggestion_save_test_case',
    fixture: 'audit_382_cp_grant',
    phase: 7,
    active: 1,
    viewports: ['desktop', 'phone'],
    async run(c) {
      const before = await c.caseFiles();
      const h0 = await c.history();
      // phone: no keyboard to press K on — the Suggest (K) button (Godot's AI Suggestion button)
      const a = c.viewport === 'phone' ? await c.askButton() : await c.ask();
      c.check(a.open && a.type !== '', `the card is open (${a.type} ${a.actor})`);
      await c.page.waitForSelector('#ai-bad-call', { timeout: 2_000, state: 'visible' });
      c.check(true, 'Bad call is visible (Body/Review/Col/Row/BadCallButton)');
      // count re-asks while typing: K in the note must not ask the AI again
      await c.page.evaluate(() => {
        const ui = (globalThis as unknown as { __game: Dict }).__game.play.mounted.ui;
        const orig = ui.suggest.bind(ui);
        (globalThis as unknown as { __asks: number }).__asks = 0;
        ui.suggest = (...args: unknown[]) => {
          (globalThis as unknown as { __asks: number }).__asks++;
          return orig(...args);
        };
      });
      await c.page.click('#ai-note', { timeout: 10_000 });
      await c.page.keyboard.press('s');
      await c.page.keyboard.press('k');
      await c.d.idle();
      const note = await c.page.evaluate(() => (document.querySelector('#ai-note') as HTMLInputElement | null)?.value ?? '');
      c.check(note === 'sk', `typing 'k' in the note must not trigger the K hotkey (note "${note}")`);
      c.check((await c.page.evaluate(() => (globalThis as unknown as { __asks: number }).__asks)) === 0, 'no re-ask while typing');
      await c.page.fill('#ai-note', 'should stay on the home objective');
      await c.page.click('#ai-bad-call', { timeout: 10_000 });
      await c.page.waitForSelector('#ai-review-status[data-ok="true"], #ai-review-status[data-ok="false"]', { timeout: 10_000 });
      const status = await c.page.evaluate(() => document.querySelector('#ai-review-status')?.textContent?.trim() ?? '');
      c.check(status.startsWith('Saved test case'), `ReviewStatus: "${status.slice(0, 90)}"`);
      const afterBad = await c.caseFiles();
      const made1 = afterBad.filter((f) => !before.includes(f));
      c.check(made1.length >= 2, `files written: ${made1.length} (${made1.join(', ')})`);
      const js = made1.find((f) => f.endsWith('.json')) ?? '';
      const cs = JSON.parse((await c.caseFile(js)) || '{}') as Dict;
      c.check(cs.format === 'wh40k_ai_test_case' && cs.verdict === 'bad' && cs.note === 'should stay on the home objective', `the case: format ${cs.format}, verdict ${cs.verdict}, note "${cs.note}"`);
      c.check(cs.signature?.type === a.type, `the signature names the suggestion (${JSON.stringify(cs.signature)})`);
      const sv = await c.caseFile(made1.find((f) => f.endsWith('.w40ksave')) ?? '');
      c.check(sv.length > 0 && (sv.startsWith('{') || /^[A-Za-z0-9+/]+=*\n?$/.test(sv)), `the .w40ksave holds the game state (${sv.length} chars, ${sv.startsWith('{') ? 'JSON' : 'compressed'})`);
      c.check((await c.page.evaluate(() => (document.querySelector('#ai-note') as HTMLInputElement | null)?.value ?? '')) === '', 'the note is cleared after the save');
      await c.shot('01_bad_call_saved');
      c.check((await c.history()) === h0, 'nothing executed (AIPlayer.get_action_log().size() == 0)');
      c.check((await c.d.phase()).phase === 7, 'still Movement');
      await c.page.click('#ai-good-call', { timeout: 10_000 });
      await c.d.idle();
      for (let i = 0; i < 50 && (await c.caseFiles()).filter((f) => !before.includes(f)).length < 4; i++) await c.page.waitForTimeout(100);
      const made = (await c.caseFiles()).filter((f) => !before.includes(f));
      c.check(made.length >= 4, `Good call saves a second case (${made.length} new files)`);
      c.check(made.some((f) => /_good\.json$/.test(f)), 'a _good case');
      c.check((await c.deleteCaseFiles(made)) >= 4, 'cleanup: only the files this scenario created');
      c.check((await c.caseFiles()).length === before.length, 'ai_test_cases back as it was');
    },
  },
  {
    // ai_suggestion_board_overlay: the suggestion is drawn on the board; Esc clears it; Shooting rings the target
    id: 'ai_suggestion_board_overlay',
    fixture: 'audit_382_cp_grant',
    phase: 7,
    active: 1,
    async run(c) {
      const h0 = await c.history();
      const a = await c.askButton();
      const dec = await c.decision();
      c.check(a.overlay !== null, 'the overlay is drawn on the board (AISuggestionBoardOverlay)');
      c.check(a.overlay?.actors.includes(a.actor) === true, `the suggested unit is ringed (${a.overlay?.actors.join(',')} has ${a.actor})`);
      c.check(a.overlay?.moves === Object.keys(dec._ai_model_destinations ?? {}).length, `a path + ghost per planned model (${a.overlay?.moves})`);
      c.godotFails(/obj_/.test(a.overlay?.goal ?? ''), `the move's goal objective is marked ("${a.overlay?.goal}")`, 'run_scenarios.sh 2026-12-24: 41 passed, 1 failed — goal.contains("obj_") false (the only movable unit screens)');
      await c.shot('01_movement_suggestion_on_board');
      // hovering an option previews it (Godot: BreakdownText.meta_hover_started "opt:0:<i>")
      const opt = await c.page.evaluate(() => (document.querySelector('#ai-suggestion [data-ui="ai-link"][data-key^="opt:"]') as HTMLElement | null)?.dataset.key ?? '');
      if (opt !== '') {
        await c.page.hover(`#ai-suggestion [data-ui="ai-link"][data-key="${opt}"]`);
        await c.page.waitForTimeout(300);
        const p = await c.card();
        c.check((p.overlay?.preview ?? '') !== '', `hovering ${opt} previews it ("${p.overlay?.preview}")`);
        await c.shot('02_hovered_option_preview');
        await c.page.hover('#ai-subtitle');
        await c.page.waitForTimeout(300);
        c.check(((await c.card()).overlay?.preview ?? '') === '', 'the preview ends with the hover');
      } else c.check(false, 'the card lists no option to hover (opt: links)');
      await c.page.keyboard.press('Escape');
      await c.d.idle();
      const e = await c.card();
      c.check(!e.open && e.overlay === null, 'Esc closes the card and clears the overlay');
      await c.transition(8);
      const s = await c.ask();
      c.check(s.open && (s.overlay?.targets.length ?? 0) > 0, `Shooting: the target is ringed (${s.overlay?.targets.join(',')})`);
      const since = await c.actionsSince(h0);
      // (the board's own automatic SELECT_SHOOTER on phase entry is not the AI's: AIPlayer.get_action_log() counts the AI's)
      c.check(since.every((t) => t.startsWith('SCENARIO_') || t === 'SELECT_SHOOTER'), `nothing executed by the AI (${since.join(', ') || 'none'})`);
    },
  },
  {
    // ai_suggestion_move_order: 'Moving first: <unit> — … N more queued', the order, ◀ / ▶, a unit link
    id: 'ai_suggestion_move_order',
    fixture: 'audit_baseline_postdeploy',
    phase: 7,
    active: 1,
    async run(c) {
      const h0 = await c.history();
      const a = await c.ask();
      const order = await c.order();
      c.check(a.text.includes('Moving first: '), 'the card says which unit moves first ("Moving first: ")');
      c.check(a.text.includes('more queued'), '"… more queued"');
      c.check(order.length >= 2 && a.actor === order[0], `the suggestion is the order's first unit (${a.actor}, order ${order.length})`);
      c.check(a.cycle, 'Unit ◀ / ▶ shown');
      c.check(a.text.includes('(OC'), 'the order lists the units with their OC');
      await c.shot('01_move_order_first_unit');
      const b = await c.cycle(1);
      c.check(b.actor === order[1], `▶: the 2nd unit (${b.actor} == ${order[1]})`);
      c.check(b.text.includes('2nd in the order'), '"2nd in the order"');
      c.check(String((await c.meta()).focus_unit_id ?? '') === order[1], 'asked with focus on it (last_suggestion_meta.focus_unit_id)');
      await c.shot('02_move_order_second_unit');
      const p = await c.cycle(-1);
      c.check(p.actor === order[0] && p.text.includes('Moving first: '), `◀: back to the first unit (${p.actor})`);
      const last = order[order.length - 1];
      const l = await c.link(`unit:${last}`);
      c.check(l.actor === last, `a unit link asks about that unit (${l.actor} == ${last})`);
      c.check((await c.history()) === h0, 'nothing executed');
      c.check((await c.d.phase()).phase === 7, 'still Movement');
    },
  },
  {
    // ai_suggestion_move_order_refresh: the card re-asks after the player moves the suggested unit
    id: 'ai_suggestion_move_order_refresh',
    fixture: 'audit_baseline_postdeploy',
    phase: 7,
    active: 1,
    async run(c) {
      const a = await c.ask();
      const n = (await c.order()).length;
      const dec = await c.decision();
      c.check(a.type === 'BEGIN_NORMAL_MOVE' && Object.keys(dec._ai_model_destinations ?? {}).length > 0, `the first suggestion is a planned normal move (${a.type})`);
      const first = a.actor;
      // the player moves it as suggested (BEGIN_NORMAL_MOVE, the planned destinations staged, CONFIRM_UNIT_MOVE)
      const begin = await c.dispatch({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: first, player: 1 });
      c.check(begin.success === true, `BEGIN_NORMAL_MOVE ${first}`);
      for (const [mid, pos] of Object.entries(dec._ai_model_destinations as Dict)) {
        const xy = Array.isArray(pos) ? pos : [Number((pos as Dict).x), Number((pos as Dict).y)];
        await c.dispatch({ type: 'STAGE_MODEL_MOVE', actor_unit_id: first, player: 1, payload: { model_id: mid, dest: xy } });
      }
      const conf = await c.dispatch({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: first, player: 1 });
      c.check(conf.success === true, `CONFIRM_UNIT_MOVE ${first}${conf.success ? '' : `: ${String(conf.error ?? '')}`}`);
      const st = await c.d.state();
      c.check(st.units?.[first]?.flags?.moved === true, `${first} moved`);
      const b = await c.changed(a);
      const order = await c.order();
      c.check(b.open, 'the card stays open');
      c.check(!order.includes(first), 'the moved unit left the order');
      c.check(order.length === n - 1, `the order is one shorter (${n} -> ${order.length})`);
      c.check(b.actor !== first, `another unit is suggested (${b.actor})`);
      c.check(b.subtitle.includes('updated after'), `the subtitle says it refreshed ("${b.subtitle}")`);
      c.check(b.text.includes('Moving first: '), '"Moving first: "');
      await c.shot('01_refreshed_after_move');
      // focus the 2nd unit, then the AI's pick stays put: the card keeps the focus after another unit acts
      const f = await c.cycle(1);
      const focus = f.actor;
      const pick = (await c.order())[0];
      c.check(focus !== pick, `▶ focuses another unit than the AI's pick (${focus} vs ${pick})`);
      const r1 = await c.dispatch({ type: 'REMAIN_STATIONARY', actor_unit_id: pick, player: 1 });
      c.check(r1.success === true, `REMAIN_STATIONARY ${pick}`);
      const g = await c.changed(f);
      c.check(g.actor === focus, `the focus survives the refresh (${g.actor} == ${focus})`);
      c.check(!(await c.order()).includes(pick), 'the stationary unit left the order');
      const r2 = await c.dispatch({ type: 'REMAIN_STATIONARY', actor_unit_id: focus, player: 1 });
      c.check(r2.success === true, `REMAIN_STATIONARY ${focus}`);
      const h = await c.changed(g);
      c.check(!(await c.order()).includes(focus), 'the focused unit left the order once it acted');
      c.check(h.text.includes('Moving first: '), 'back to the AI\'s first unit ("Moving first: ")');
      c.check((await c.order()).length === n - 3, `three units acted (${n} -> ${(await c.order()).length})`);
      c.check((await c.d.phase()).phase === 7, 'still Movement');
    },
  },
  {
    // ai_suggestion_accept: Accept carries out the move / the shot; Charge: the AI never accepts for the other seat
    id: 'ai_suggestion_accept',
    fixture: 'audit_382_cp_grant',
    phase: 7,
    active: 1,
    async run(c) {
      const a = await c.askButton();
      const dec = await c.decision();
      c.check(a.type === 'BEGIN_NORMAL_MOVE', `the suggestion is a normal move (${a.type})`);
      c.check(Object.keys(dec._ai_model_destinations ?? {}).length > 0, 'with planned destinations');
      c.check(a.accept?.disabled === false, 'Accept enabled');
      const uid = a.actor;
      const [mid, pos] = Object.entries(dec._ai_model_destinations as Dict)[0];
      const want = Array.isArray(pos) ? pos.map(Number) : [Number((pos as Dict).x), Number((pos as Dict).y)];
      const b = await c.accept();
      const st = await c.d.state();
      c.check(st.units?.[uid]?.flags?.moved === true, `${uid} flagged moved`);
      const m = ((st.units?.[uid]?.models ?? []) as Dict[]).find((x) => String(x.id) === mid);
      const at = [Number(m?.position?.x), Number(m?.position?.y)];
      c.check(Math.hypot(at[0] - want[0], at[1] - want[1]) < 1, `${uid}/${mid} where the AI planned (${at.map((v) => v.toFixed(1))} vs ${want.map((v) => v.toFixed(1))})`);
      c.check((await c.d.state()).meta?.active_player === 1 && (await c.d.phase()).phase === 7, 'still P1 Movement');
      const r = await c.changed({ ...a, actor: uid });
      c.check(r.open && r.actor !== uid, `the card moved on to the next unit (${r.actor}; status "${b.status}")`);
      c.check(r.accept?.disabled === false, 'Accept enabled for it');
      await c.shot('01_after_accept_move');
      await c.close();
      await c.transition(8);
      const s = await c.ask();
      const shooter = s.actor;
      c.check(s.accept?.disabled === false, `Shooting: Accept enabled (${s.type} ${shooter})`);
      const s2 = await c.accept();
      c.check(s2.status.startsWith('✔ Done') || s2.actor !== shooter, `Accept: "${s2.status}"`);
      // Godot's P2 is an AI there (its save overlay's auto mode rolls the saves); this hot-seat P2 allocates its saves
      // the same way (ALLOCATE_SAVES, default allocation), then the attack sequence finishes
      for (let i = 0; i < 20 && (await c.d.state()).units?.[shooter]?.flags?.has_shot !== true; i++) {
        const st = await c.d.state();
        const sh = (st.phase_state?.shooting ?? {}) as Dict;
        if (Array.isArray(sh.pending_save_data) && sh.pending_save_data.length > 0) {
          await c.dispatch({ type: 'ALLOCATE_SAVES', player: 2, payload: {} });
          continue;
        }
        const next = (await c.d.available()).find((a) => /^(CONTINUE_SEQUENCE|RESOLVE_SHOOTING|APPLY_SAVES|ROLL_DICE|CONFIRM_TARGETS)$/.test(String(a.type)));
        if (!next) break;
        await c.dispatch(next);
      }
      c.check((await c.d.state()).units?.[shooter]?.flags?.has_shot === true, `${shooter} has shot`);
      await c.shot('02_after_accept_shoot');
    },
  },
  ...[false, true].map((advance): Twin => ({
    // ai_suggestion_in_progress_{move,advance}: a move the player began on another unit (only Confirm / Reset offered)
    id: advance ? 'ai_suggestion_in_progress_advance' : 'ai_suggestion_in_progress_move',
    fixture: 'audit_382_cp_grant',
    phase: 7,
    active: 1,
    async run(c) {
      const h0 = await c.history();
      const picked = (await c.ask()).actor;
      await c.close();
      const offers = await c.d.available();
      const want = advance ? 'BEGIN_ADVANCE' : 'BEGIN_NORMAL_MOVE';
      // Godot's step: a unit the AI did not pick, else (none other can move) the first one offered, the AI's own
      const mine = offers.filter((a) => a.type === want);
      const o = mine.find((a) => String(a.actor_unit_id ?? a.unit_id) !== picked) ?? mine[0];
      const uid = String(o?.actor_unit_id ?? o?.unit_id ?? '');
      if (uid === '') c.log(`offers: ${offers.map((a) => `${String(a.type)}:${String(a.actor_unit_id ?? a.unit_id ?? '')}`).join(' ').slice(0, 400)}`);
      c.check(uid !== '', `a unit to move (${uid}; AI's pick: ${picked})`);
      const r = await c.dispatch({ type: advance ? 'BEGIN_ADVANCE' : 'BEGIN_NORMAL_MOVE', actor_unit_id: uid, player: 1 });
      c.check(r.success === true, `${advance ? 'BEGIN_ADVANCE' : 'BEGIN_NORMAL_MOVE'} ${uid}`);
      // an Advance roll may wait on the Command Re-roll answer: decline it (the rolled cap stands)
      // (Godot: if _awaiting_reroll_decision: DECLINE_COMMAND_REROLL)
      if ((await c.d.state()).phase_state?.movement?._awaiting_reroll_decision === true) {
        const dr = await c.dispatch({ type: 'DECLINE_COMMAND_REROLL', actor_unit_id: uid, player: 1 });
        c.log(`declined the Command Re-roll: ${dr.success ? 'ok' : String(dr.error)}`);
      }
      c.check((await c.d.available()).some((a) => a.type === 'CONFIRM_UNIT_MOVE'), 'the move is open (CONFIRM_UNIT_MOVE offered)');
      const b = await c.ask();
      c.check(b.text.includes('move is in progress — AI plan:'), '"move is in progress — AI plan:"');
      if (advance) c.check(b.text.includes('your Advance roll of'), '"your Advance roll of"');
      c.check(!b.text.includes('Confirmed move'), 'not the bare "Confirmed move" fallback');
      await c.shot('01_in_progress');
      const since = await c.actionsSince(h0);
      c.check(since.every((t) => /^(BEGIN_|DECLINE_COMMAND_REROLL)/.test(t)), `nothing executed by the AI (${since.join(', ')})`);
    },
  })),
  {
    // ai_suggestion_disembark: P2's Movement start, Kommandos embarked: the disembark choice vs 'Stay embarked'
    id: 'ai_suggestion_disembark',
    fixture: 'audit_382_cp_grant',
    phase: 7,
    active: 2,
    async run(c) {
      await declineWindows(c);
      const h0 = await c.history();
      const a = await c.ask();
      c.log(`card: ${a.type} ${a.actor} P${a.player}; "${a.text.split('\n').slice(0, 8).join(' / ').slice(0, 400)}"`);
      c.check(a.text.includes('== DISEMBARK'), '"== DISEMBARK"');
      c.check(a.text.includes('Stay embarked'), '"Stay embarked"');
      c.check((await c.history()) === h0, 'nothing executed');
      await c.shot('01_disembark');
    },
  },
  {
    // AI4-SUGGEST-DISEMBARK (fixed profile, as a new game): the Godot golden disembark_then_move (ork11e_ab_move,
    // Movement): K -> Accept disembarks the Nobz from the Morkanaut; K again plans the Nobz's move (in progress: the
    // disembark opened it) and its Accept is carried out. Godot (faithful) reset that move first and every staged
    // model was refused ("The AI's planned positions could not be placed").
    id: 'ai_suggestion_disembark_then_move_fixed',
    fixture: 'ork11e_ab_move',
    phase: 7,
    writes: () => rulesProfileChange().map((w) => ({ path: w.path, value: w.value })),
    async run(c) {
      await declineWindows(c);
      const a = await c.ask();
      c.check(a.type === 'CONFIRM_DISEMBARK', `the card disembarks first (${a.type} ${a.actor})`);
      await c.accept();
      const before = JSON.stringify(((await c.d.state()).units?.U_NOBZ_A?.models ?? []).map((m: Dict) => m.position));
      await c.close();
      const b = await c.ask();
      c.log(`card: ${b.type} ${b.actor}; "${b.text.split('\n')[0].slice(0, 200)}"`);
      c.check(b.type === 'BEGIN_NORMAL_MOVE' && b.actor === 'U_NOBZ_A', `the Nobz's move is planned (${b.type} ${b.actor})`);
      c.check(b.accept?.disabled === false, 'Accept enabled');
      await c.shot('01_nobz_plan');
      const r = await c.accept();
      c.check(!r.status.includes('could not be placed'), `Accept carried out ("${r.status.slice(0, 80)}")`);
      let after = before;
      let moved = false;
      for (let i = 0; i < 50 && !moved; i++) {
        const st = await c.d.state();
        after = JSON.stringify(((st.units?.U_NOBZ_A?.models ?? []) as Dict[]).map((m) => m.position));
        moved = after !== before && st.units?.U_NOBZ_A?.flags?.moved === true;
        if (!moved) await c.page.waitForTimeout(200);
      }
      c.log(`Nobz before ${before.slice(0, 120)} / after ${after.slice(0, 120)}`);
      if (!moved) {
        const dbg = await c.page.evaluate(() => { const g = (window as unknown as { __game?: { lines?: string[]; state?: () => Dict } }).__game; return JSON.stringify({ lines: (g?.lines ?? []).filter((l) => /ACCEPT|stage|Stage|RESET|refus|No active|AI4-SUGGEST|could not/.test(l)).slice(-14) }); });
        const st = await c.d.state();
        c.log(`debug: ${dbg.slice(0, 2500)} | rules_profile has AI4-SUGGEST-DISEMBARK: ${JSON.stringify(st.meta?.rules_profile ?? null).includes('AI4-SUGGEST-DISEMBARK')} | active_moves: ${JSON.stringify(Object.keys(st.phase_state?.movement?.active_moves ?? {}))}`);
      }
      c.check(moved, 'the Nobz moved to the AI\'s planned positions (flagged moved)');
      await c.shot('02_after_accept');
    },
  },
  {
    // ai_suggestion_reserves_arrival: round 2 Movement with a unit in Strategic Reserves
    id: 'ai_suggestion_reserves_arrival',
    fixture: 'audit_baseline_postdeploy',
    phase: 7,
    writes: () => [{ path: 'meta.battle_round', value: 2 }],
    async run(c) {
      await declineWindows(c);
      const h0 = await c.history();
      const a = await c.ask();
      c.check(a.text.includes('== RESERVES ARRIVAL'), `"== RESERVES ARRIVAL" (${a.type} ${a.actor})`);
      c.check(a.text.includes("Unit's points"), '"Unit\'s points"');
      c.check((await c.history()) === h0, 'nothing executed');
      await c.shot('01_reserves');
    },
  },
  {
    // ai_suggestion_scout_objective: a Scouts 6" unit in the Scout phase: the objective choice ledger
    id: 'ai_suggestion_scout_objective',
    fixture: 'audit_baseline_postdeploy',
    phase: 4,
    writes: (st) => [
      { path: 'units.U_WITCHSEEKERS_C.meta.abilities', value: [...((st.units?.U_WITCHSEEKERS_C?.meta?.abilities ?? []) as unknown[]), { name: 'Scouts 6"', type: 'Core', parameter: '6"' }] },
      { path: 'meta.active_player', value: Number(st.units?.U_WITCHSEEKERS_C?.owner ?? 1) },
    ],
    async run(c) {
      await declineWindows(c);
      const h0 = await c.history();
      const a = await c.ask();
      c.check(a.text.includes('== SCOUT'), `"== SCOUT" (${a.type} ${a.actor})`);
      const full = await c.fullText();
      c.check(full.includes('Who holds it'), 'full text: "Who holds it"');
      c.check(full.includes('read as: ledger'), 'full text: "read as: ledger"');
      c.check((await c.history()) === h0, 'nothing executed');
      await c.shot('01_scout');
    },
  },
  {
    // ai_suggestion_stratagem_window: the free Ka'tah pick first (the AI's own suggestion), then a fight_phase_start
    // window waits: the card answers the window, every stratagem weighed against Decline
    id: 'ai_suggestion_stratagem_window',
    fixture: 'cus11e_c7_fight',
    phase: 10,
    async run(c) {
      const first = await c.ask();
      const dec = await c.decision();
      await c.close();
      const r = await c.dispatch(Object.fromEntries(Object.entries(dec).filter(([k]) => !k.startsWith('_ai'))));
      c.log(`the AI's first suggestion executed: ${first.type} -> ${r.success ? 'ok' : String(r.error)}`);
      const pending = await c.page.evaluate(() => (globalThis as unknown as { __game: Dict }).__game.pendingWindow());
      c.check(pending !== null, `a stratagem window is pending (${JSON.stringify(pending)})`);
      const h0 = await c.history();
      const a = await c.ask();
      c.check(a.text.includes('STRATAGEM WINDOW · fight phase start'), '"STRATAGEM WINDOW · fight phase start"');
      c.check((await c.fullText()).includes('Bar to use it'), 'full text: "Bar to use it"');
      c.check((await c.page.evaluate(() => (globalThis as unknown as { __game: Dict }).__game.pendingWindow())) !== null, 'the window still waits');
      c.check((await c.history()) === h0, 'nothing executed');
      await c.shot('01_window');
    },
  },
  {
    // ai_suggestion_fight_order: the fight-order card ('== FIGHT ORDER', 'fights now'), an itemised ledger
    id: 'ai_suggestion_fight_order',
    fixture: 'cus11e_c7_fight',
    phase: 10,
    async run(c) {
      await playToFightOrder(c);
      const h0 = await c.history();
      const a = await c.ask();
      c.check(a.text.includes('== FIGHT ORDER'), `"== FIGHT ORDER" (${a.type} ${a.actor})`);
      c.check(a.text.includes('fights now'), '"fights now"');
      const full = await c.fullText();
      c.check(full.includes('read as: ledger'), 'full text: "read as: ledger"');
      c.check(full.includes('Damage it would deal'), 'full text: "Damage it would deal"');
      c.check((await c.history()) === h0, 'nothing executed');
      await c.shot('01_fight_order');
    },
  },
  {
    // ai_suggestion_fight_breakdown: the attack-target card over the AttackAssignmentDialog ('== FIGHT', the ledger,
    // an option's 'Score made of:'); Escape closes the card and the dialog stays
    id: 'ai_suggestion_fight_breakdown',
    fixture: 'cus11e_c7_fight',
    phase: 10,
    async run(c) {
      await playUntil(c, (types, desc) => types.includes('fight') || desc.includes(' with '), 9);
      const dialog = (): Promise<boolean> => c.page.evaluate(() => document.querySelector('#AttackAssignmentDialog') !== null);
      c.check(await dialog(), 'the AttackAssignmentDialog is open');
      const h0 = await c.history();
      const a = await c.ask();
      c.check(a.text.includes('== FIGHT'), `"== FIGHT" (${a.type} ${a.actor})`);
      c.check(a.text.includes('Damage it deals'), '"Damage it deals"');
      const full = await c.fullText();
      c.check(full.includes('read as: ledger'), 'full text: "read as: ledger"');
      c.check(!full.includes('strategic_value'), 'full text: no raw "strategic_value"');
      await c.page.click('#ai-suggestion [data-ui="ai-link"][data-key="opt:0:0"]', { timeout: 10_000 });
      await c.d.idle();
      c.check((await c.card()).text.includes('Score made of:'), 'opt:0:0 expanded: "Score made of:"');
      c.check((await c.history()) === h0, 'nothing executed');
      c.check((await c.d.phase()).phase === 10, 'still Fight');
      await c.shot('01_fight_breakdown_over_dialog');
      await c.page.keyboard.press('Escape');
      await c.d.idle();
      c.check(!(await c.card()).open, 'Escape closes the card');
      c.check(await dialog(), 'the AttackAssignmentDialog stays');
    },
  },
  {
    // ai_suggestion_fight_multi_target: Gretchin C moved beside Trajann (cus11e_c5_scen.move_to: the unit's centroid to
    // Trajann's centroid + 2.2" x), then Fight entered: the attack card ranks both engaged targets ('Why not' the runner-up)
    id: 'ai_suggestion_fight_multi_target',
    fixture: 'cus11e_c7_fight',
    phase: 10,
    writes: (st) => {
      const cen = (uid: string): { x: number; y: number } => {
        const ms = ((st.units?.[uid]?.models ?? []) as Dict[]).filter((m) => m.position);
        return { x: ms.reduce((a, m) => a + Number(m.position.x), 0) / Math.max(ms.length, 1), y: ms.reduce((a, m) => a + Number(m.position.y), 0) / Math.max(ms.length, 1) };
      };
      const t = cen('U_TRAJANN_A');
      const g = cen('U_GRETCHIN_C');
      const dx = t.x + 2.2 * 40 - g.x;
      const dy = t.y - g.y;
      const models = ((st.units?.U_GRETCHIN_C?.models ?? []) as Dict[]).map((m) => (m.position ? { ...m, position: { x: Number(m.position.x) + dx, y: Number(m.position.y) + dy } } : m));
      return [{ path: 'units.U_GRETCHIN_C.models', value: models }];
    },
    async run(c) {
      await playUntil(c, (types, desc) => types.includes('fight') || desc.includes(' with '), 9);
      c.check(await c.page.evaluate(() => document.querySelector('#AttackAssignmentDialog') !== null), 'the AttackAssignmentDialog is open');
      const h0 = await c.history();
      const a = await c.ask();
      c.check(a.text.includes('== FIGHT'), `"== FIGHT" (${a.type} ${a.actor})`);
      const cands = await c.page.evaluate(() => Number((document.querySelector('#ai-suggestion') as HTMLElement | null)?.dataset.candidates ?? 0));
      c.log(`candidates: ${cands}`);
      c.check(a.text.includes('Why not'), '"Why not" (the runner-up target)');
      c.check((await c.history()) === h0, 'nothing executed');
      await c.shot('01_fight_two_targets');
    },
  },
  {
    // ai_suggestion_secondary_score_11e: 11e Tactical, the active human holds Burden of Trust + Engage on All Fronts;
    // three of its units wholly in three table quarters (the rest dead): EoAF is MET, so the Scoring phase offers it as
    // Score-or-Hold and the AI's suggestion (End Turn) scores it — 'Score ... now (3 VP)', 'is MET'.
    id: 'ai_suggestion_secondary_score_11e',
    fixture: 'audit_374_kunnin',
    phase: 11,
    writes: (st) => {
      const p = Number(st.meta?.active_player ?? 1);
      const opp = p === 1 ? 2 : 1;
      const ctx = { data: nodeEngineData() } as never;
      const out: Array<{ path: string; value: unknown }> = [];
      out.push({ path: 'meta.game_config', value: { ...(st.meta?.game_config ?? {}), player1_type: 'HUMAN', player2_type: 'HUMAN' } });
      for (const k of [p, opp]) {
        // (Godot: if not mgr.is_initialized(k): mgr.setup_tactical_deck(k) — the deck's order does not matter here)
        const ps = (st.secondary_missions?.player_state?.[String(k)] ?? {}) as Dict;
        if (ps.initialized !== true) {
          for (const [key, v] of [['deck', []], ['discard', []], ['secondary_vp', 0], ['initialized', true]] as const) out.push({ path: `secondary_missions.player_state.${k}.${key}`, value: v });
        }
        out.push({ path: `secondary_missions.player_state.${k}.mode`, value: 'tactical' });
        out.push({ path: `secondary_missions.player_state.${k}.active`, value: k === p ? ['burden_of_trust', 'engage_on_all_fronts'].map((id) => createActiveMission(missionById(ctx, id))) : [] });
      }
      // (Godot: three spots at 20% / 70% of a 44" x 60" board; models 1.4" apart, 3 to a row)
      const bw = 44 * 40;
      const bh = 60 * 40;
      const spots = [[bw * 0.2, bh * 0.2], [bw * 0.7, bh * 0.2], [bw * 0.2, bh * 0.7]];
      let placed = 0;
      for (const [uid, u] of Object.entries((st.units ?? {}) as Dict)) {
        const models = (u.models ?? []) as Dict[];
        if (models.length === 0 || Number(u.owner) !== p) continue;
        if (placed >= spots.length) {
          out.push({ path: `units.${uid}.models`, value: models.map((m) => ({ ...m, alive: false })) });
          continue;
        }
        const [cx, cy] = spots[placed];
        out.push({ path: `units.${uid}.models`, value: models.map((m, mi) => ({ ...m, position: { x: cx + (mi % 3) * 1.4 * 40, y: cy + Math.trunc(mi / 3) * 1.4 * 40 } })) });
        placed++;
      }
      return out;
    },
    async run(c) {
      const st = await c.d.state();
      const p = Number(st.meta?.active_player ?? 1);
      const pending = await c.page.evaluate((pl: number) => {
        const g = (globalThis as unknown as { __game: Dict }).__game;
        const ps = g.getState().secondary_missions?.player_state?.[String(pl)] ?? {};
        return JSON.stringify({ mode: ps.mode, active: ((ps.active ?? []) as Dict[]).map((m) => ({ id: m.id, pending_score_vp: m.pending_score_vp ?? 0, held: m.score_held ?? false })), phase: g.getState().meta?.phase });
      }, p);
      c.log(`P${p} missions after the Scoring entry: ${pending}`);
      const h0 = await c.history();
      const a = await c.ask();
      const dec = await c.decision();
      const types = ((dec._ai_decision_records ?? []) as Dict[]).map((r) => String(r.decision_type ?? ''));
      c.check(a.type === 'END_SCORING' && String(dec._ai_description ?? '') === 'End Turn — scores Engage on All Fronts 3 VP' && types.includes('secondary_score'),
        `END_SCORING|End Turn — scores Engage on All Fronts 3 VP|secondary_score (got ${a.type}|${String(dec._ai_description ?? '')}|${types.join(',')})`);
      c.check(a.text.includes("Score 'Engage on All Fronts' now (3 VP)") && a.text.includes('is MET'), '"Score \'Engage on All Fronts\' now (3 VP)" and "is MET"');
      c.check((await c.history()) === h0, 'nothing executed');
      await c.shot('01_secondary_score');
    },
  },
  unitOrderTwin('ai_suggestion_unit_order_deployment', 'asym_2000_predeploy', -1, 'Deploying next: ', 'would deploy', (c, _f, dec) => c.dispatch(dec)),
  unitOrderTwin('ai_suggestion_unit_order_shooting', 'cus11e_c7_shoot', 8, 'Shooting first: ', 'would shoot with', (c, first) => c.dispatch({ type: 'SKIP_UNIT', actor_unit_id: first, player: 1 })),
  unitOrderTwin('ai_suggestion_unit_order_charge', 'ork11e_ab_charge', 9, 'Charging first: ', 'would charge with', async (c, first) => c.dispatch({ type: 'SKIP_CHARGE', actor_unit_id: first, player: Number((await c.d.state()).meta?.active_player ?? 1) })),
  unitOrderTwin('ai_suggestion_unit_order_fight', 'cus11e_c7_fight', 10, 'Fighting next: ', 'would fight with', undefined, playToFightOrder),
];

const pw = (await import('playwright')) as unknown as { chromium: { launch(o?: unknown): Promise<Browser> }; devices: { [name: string]: Record<string, unknown> } };
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await pw.chromium.launch(exe ? { executablePath: exe } : {});
const server = await startAppServer();
const results: Dict[] = [];
try {
  for (const [t, vp] of TWINS.filter((x) => ONLY.length === 0 || ONLY.includes(x.id)).flatMap((x) => (x.viewports ?? ['desktop']).map((v) => [x, v] as const))) {
    const multi = (t.viewports ?? ['desktop']).length > 1;
    const out = multi ? join(OUT, t.id, vp) : join(OUT, t.id);
    mkdirSync(out, { recursive: true });
    process.stdout.write(`${t.id}${multi ? ` (${vp})` : ''}\n`);
    if (t.skip) {
      results.push({ id: t.id, status: 'skip', reason: t.skip });
      process.stdout.write(`  SKIP ${t.skip}\n`);
      continue;
    }
    const ctx = await pinned(browser.newContext(vp === 'phone' ? { ...pw.devices['Pixel 7'] } : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }));
    const r: Dict = { id: multi ? `${t.id}:${vp}` : t.id, status: 'fail' };
    try {
      const page = await ctx.newPage();
      const d = new GameDriver(page);
      const c = new Ctx(page, d, out, vp);
      const sc: Dict = { id: `twin_${t.id}`, fixture: t.fixture, disable_ai: true, steps: [] };
      if (t.phase >= 0) sc.transition_to_phase = t.phase; // -1: the fixture's own phase
      const writes: Array<{ path: string; value: unknown }> = [];
      if (t.active !== undefined) writes.push({ path: 'meta.active_player', value: t.active });
      if (t.writes) {
        // the fixture's own state first (a set-up that appends to it, e.g. an ability)
        // (in a context of its own: a second load in this page would be served by the app's service worker, past page.route)
        const pctx = await pinned(browser.newContext({ viewport: { width: 1440, height: 900 } }));
        try {
          const pp = await pctx.newPage();
          const pd = new GameDriver(pp);
          const probe = { id: `twin_${t.id}_probe`, fixture: t.fixture, disable_ai: true, steps: [] };
          await pp.route(`**/scenarios/${probe.id}.json`, (rt) => rt.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(probe) }));
          await pp.goto(`${server.url}?scenario=${probe.id}`);
          await pd.ready();
          writes.push(...t.writes(await pd.state()));
        } finally {
          await pctx.close();
        }
      }
      if (writes.length > 0) sc.test_setup = { writes };
      await page.route(`**/scenarios/twin_${t.id}.json`, (rt) => rt.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(sc) }));
      await page.goto(`${server.url}?scenario=twin_${t.id}`);
      await d.ready();
      const marker = await d.mark(t.id);
      try {
        await t.run(c);
      } catch (e) {
        c.problems.push(`threw: ${e instanceof Error ? e.message : String(e)}`);
        process.stdout.write(`  THREW ${e instanceof Error ? e.message : String(e)}\n`);
      }
      const v = await d.verify({ sinceMarker: marker });
      if (v.verdict !== 'PASS') c.problems.push(`verify: ${v.checks.filter((x) => !x.ok).map((x) => `${x.name}: ${x.detail}`).join(' | ')}`);
      Object.assign(r, { status: c.problems.length === 0 ? 'pass' : 'fail', problems: c.problems, steps: c.steps, screenshots: c.shots });
    } catch (e) {
      r.problems = [e instanceof Error ? e.message : String(e)];
    } finally {
      await ctx.close();
    }
    writeFileSync(join(out, 'report.json'), JSON.stringify(r, null, 2));
    results.push(r);
    process.stdout.write(`  ${String(r.status).toUpperCase()}${r.problems?.length ? ` — ${r.problems.join('; ')}` : ''}\n`);
  }
} finally {
  await server.close();
  await browser.close();
}
writeFileSync(join(OUT, 'report.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => r.status === 'fail');
process.stdout.write(`\n${results.filter((r) => r.status === 'pass').length} pass, ${failed.length} fail, ${results.filter((r) => r.status === 'skip').length} skip; output ${OUT}\n`);
if (failed.length > 0) process.exitCode = 1;
