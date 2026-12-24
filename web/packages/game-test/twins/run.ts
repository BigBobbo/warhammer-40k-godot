/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
// Playwright twins (Z5, AI1's Phase 7 audit): Godot scenarios that the browser runner only reaches as "unsupported:
// UI only", re-played as a PLAYER in the web game app — real clicks / taps on the real prompts, on a desktop viewport
// and a phone (Pixel 7), screenshots of each visible effect, and the engine state read back through window.__game
// after each click (the Godot scenario's own assertions). The set-up half is twins/derive.ts (TEST SETUP writes).
//
//   node twins/run.ts [--only <twin id>] [--device desktop|phone] [--out DIR]     (SKIP_BUILD=1 reuses the app build)
// Output: web/test-results/game-twins/<device>/<twin>/NN-*.png + report.json there.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startAppServer, WEB } from '../scripts/host-server.ts';

type Dict = { [k: string]: any };
// A Playwright Page, as far as the twins use it.
type Page = any;
const arg = (n: string, d: string): string => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : d;
};

interface Ctx {
  page: Page;
  /** The app's URL (no query): a reload / the menu. */
  url: string;
  shot(label: string): Promise<void>;
  check(ok: boolean, what: string): void;
  state(): Promise<Dict>;
  game<T>(fn: string, ...args: unknown[]): Promise<T>;
  prompt(dialog: string): Page;
  /** Hot-seat "Pass the device": tap "I'm Player N" when the app asks (the seat that must act next). */
  handoff(player: number): Promise<void>;
  /** The HUD tab (log, dice, unit, ...): clicked when its tab button is shown (the phone), else its pane is already on screen. */
  tab(name: string): Promise<void>;
}
interface TwinDef {
  id: string;
  /**
   * Missing web UI the Godot scenario relies on (`<what> -> <owner>`): the twin runs and its failing checks are reported
   * as GAP (blocked on that UI), not as a failure of the twin; once the UI lands the twin passes and the marker goes.
   */
  gap?: string;
  /** Starts from the app's main menu (no ?scenario): the twin plays the menus itself. */
  fromMenu?: boolean;
  /** The devices it runs on (default desktop + phone): mouse / keyboard paths are desktop-only. */
  devices?: string[];
  /**
   * Work on another session's branch the twin needs (e.g. Z2's board zoom before cp17): when `probe` is false on this
   * tree the twin reports PENDING (not run against the missing feature), naming `what`.
   */
  requires?: { what: string; probe(c: Ctx): Promise<boolean> };
  run(c: Ctx): Promise<void>;
}

const secondaries = (st: Dict, p: number): Dict => st.secondary_missions?.player_state?.[String(p)] ?? {};
const activeIds = (st: Dict, p: number): string[] => ((secondaries(st, p).active ?? []) as Dict[]).map((m) => String(m.id));
const pending = (st: Dict, p: number): Dict[] => ((secondaries(st, p).active ?? []) as Dict[]).filter((m) => Number(m.pending_score_vp ?? 0) > 0).map((m) => ({ mission_id: m.id, vp: Number(m.pending_score_vp), held: m.score_held === true }));

/** Shoot All Remaining as the players play it (the board's T5-UX3 button, its confirmation, every hot-seat handoff and the defender's Roll saves), until no shooter is left. Returns the clicks made. */
async function playShootAll(c: Ctx): Promise<string[]> {
  const clicks: string[] = [];
  const page = c.page;
  for (let i = 0; i < 80; i++) {
    const hand = page.getByRole('button', { name: /I'm Player \d/ });
    if ((await hand.count()) > 0) { clicks.push(String(await hand.textContent())); await hand.click(); await page.waitForTimeout(250); continue; }
    const go = page.locator('#shoot-all-go:visible');
    if ((await go.count()) > 0) { clicks.push('Shoot All'); await go.click(); await page.waitForTimeout(400); continue; }
    const sa = page.locator('#shoot-all-remaining:visible');
    if ((await sa.count()) > 0 && (await sa.isEnabled())) { clicks.push('Shoot All Remaining'); await sa.click(); await page.waitForTimeout(250); continue; }
    const pr = page.locator('.uk-hud-prompt .uk-prompt:not(.uk-theirs)').first();
    if ((await pr.count()) > 0) {
      const b = pr.locator('button:not([disabled])', { hasText: /^Roll saves|^No stratagem|^Decline/ }).first();
      const btn = (await b.count()) > 0 ? b : pr.locator('button:not([disabled])').first();
      clicks.push(`${String(await pr.locator('h3').textContent())}: ${String(await btn.textContent())}`);
      await btn.click();
      await page.waitForTimeout(350);
      continue;
    }
    if ((await page.locator('#shoot-all[data-running="true"]').count()) > 0) { await page.waitForTimeout(300); continue; }
    break;
  }
  return clicks;
}

/** Board camera reads (Z2's BoardUI zoom): the host's data-zoom, and board px <-> client px through the SVG's screen CTM. */
const camera = {
  zoom: async (c: Ctx): Promise<number> => Number(await c.page.locator('[data-zoom]').first().getAttribute('data-zoom')),
  toClient: (c: Ctx, x: number, y: number): Promise<{ x: number; y: number }> =>
    c.page.evaluate(([bx, by]: number[]) => {
      const svg = (document.querySelector('#board-host svg') ?? document.querySelector('[data-zoom] svg')) as SVGSVGElement;
      const p = svg.createSVGPoint();
      p.x = bx; p.y = by;
      const q = p.matrixTransform(svg.getScreenCTM()!);
      return { x: q.x, y: q.y };
    }, [x, y]),
  toBoard: (c: Ctx, x: number, y: number): Promise<{ x: number; y: number }> =>
    c.page.evaluate(([cx, cy]: number[]) => {
      const svg = (document.querySelector('#board-host svg') ?? document.querySelector('[data-zoom] svg')) as SVGSVGElement;
      const p = svg.createSVGPoint();
      p.x = cx; p.y = cy;
      const q = p.matrixTransform(svg.getScreenCTM()!.inverse());
      return { x: q.x, y: q.y };
    }, [x, y]),
};
const dist = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(a.x - b.x, a.y - b.y);
async function wheel(c: Ctx, dir: 'up' | 'down', n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    await c.page.mouse.wheel(0, dir === 'up' ? -100 : 100);
    await c.page.waitForTimeout(60);
  }
}

class PendingTwin extends Error {}
/** Z2's board camera (data-zoom, wheel / pinch / touch-toolbar zoom): claude/w40k-z2-ork-stratagems 25b2fb64d, in cp17. */
const NEEDS_ZOOM = { what: "Z2's board zoom (claude/w40k-z2-ork-stratagems 25b2fb64d; not in cp17)", probe: async (c: Ctx): Promise<boolean> => (await c.page.locator('[data-zoom]').count()) > 0 };

/** Per-model deployment (Z3's DeploymentController port): start placing `unitId` from the "Off the board" list. */
async function startPlacing(c: Ctx, unitId: string): Promise<void> {
  await c.page.locator(`button[data-unit="${unitId}"]:visible`).first().click();
  await c.page.getByRole('button', { name: /^Place on the board/ }).click();
  await c.page.locator('#deploy-formation').waitFor({ timeout: 10000 });
}
const placed = async (c: Ctx): Promise<number> => Number(await c.page.locator('#deploy-models').getAttribute('data-placed'));
async function clickBoard(c: Ctx, x: number, y: number): Promise<void> {
  const p = await camera.toClient(c, x, y);
  await c.page.mouse.move(p.x, p.y);
  await c.page.waitForTimeout(80);
  await c.page.mouse.click(p.x, p.y);
  await c.page.waitForTimeout(250);
}
/** DeploymentController per-model deploy: the board-side draft (Z3), probed by its Deploy Formation toggles. */
/** Z3's MA-15 ModelTypePickerPanel (pickDeployType), after per-model deploy itself: claude/w40k-z3b-space-wolves 44ab9b89d. */
// Y4's Game Log work (claude/w40k-y4-shooting 3c875c391; not in cp17): dice on the log entries, passive-ability entries
// (room-host's phase change inside withGameLogSink, a new @w40k/engine/core/game-log export), the note box wired. The
// export is the side-effect-free marker of that tree.
const NEEDS_Y4_LOG = { what: "Y4's Game Log dice / ability entries / notes (claude/w40k-y4-shooting 3c875c391; not in cp17)", probe: async (): Promise<boolean> => {
  const spec: string = '@w40k/engine/core/game-log'; // not exported before Y4: resolved at run time, absent = pending
  return 'withGameLogSink' in ((await import(spec).catch(() => ({}))) as object);
} };
const NEEDS_TYPE_PICKER = { what: "Z3's model-type picker (claude/w40k-z3b-space-wolves 44ab9b89d; not in cp17)", probe: (c: Ctx): Promise<boolean> => c.page.evaluate(() => typeof (window as any).__game?.play?.mounted?.ui?.pickDeployType === 'function') };
const NEEDS_DEPLOY_MODES = { what: "Z3's per-model deployment (claude/w40k-z3b-space-wolves, in cp17)", probe: (c: Ctx): Promise<boolean> => c.page.evaluate(() => typeof (window as any).__game?.play?.mounted?.ui?.deployMode === 'string') };

const TWINS: TwinDef[] = [
  {
    // 40k/tests/scenarios/sp/secondary_score_or_hold_11e.json (steps 2-27)
    id: 'twin_secondary_score_or_hold_11e',
    async run(c) {
      const p = Number((await c.state()).meta.active_player);
      await c.game('transitionToPhase', 11);
      let st = await c.state();
      c.check(Number(st.meta.phase) === 11, `Scoring phase entered (meta.phase ${st.meta.phase})`);
      // Godot step 5/6: only OFFERED — nothing scored, the card still in hand
      c.check(JSON.stringify(pending(st, p)) === JSON.stringify([{ mission_id: 'display_of_might', vp: 2, held: false }]), `pending scores ${JSON.stringify(pending(st, p))}`);
      c.check(Number(secondaries(st, p).secondary_vp) === 0 && activeIds(st, p).join(',') === 'display_of_might,assassination', `offer only: vp=${secondaries(st, p).secondary_vp} ids=${activeIds(st, p)}`);
      // Godot step 7: the panel shows "Score 2 VP" pressed (selected) and Hold not
      await c.handoff(p);
      const dlg = c.prompt('MissionDiscardDialog');
      await dlg.waitFor({ timeout: 15000 });
      c.check((await dlg.locator('h3').textContent()) === 'Score or Hold Secondary Missions', 'the end-of-turn prompt is "Score or Hold Secondary Missions"');
      const score = dlg.getByRole('button', { name: /^Score 2 VP/ });
      const hold = dlg.getByRole('button', { name: /^Hold/ });
      c.check((await score.count()) === 1 && (await hold.count()) === 1, 'the Display of Might card offers "Score 2 VP" and "Hold"');
      c.check((await score.isDisabled()) && !(await hold.isDisabled()), 'Score is the selected side (pressed), Hold is clickable');
      await c.shot('01_score_or_hold_offered');
      // Godot step 10-13: click Hold -> the card is held
      await hold.click();
      await c.page.waitForFunction((pl: number) => ((window as any).__game.getState().secondary_missions?.player_state?.[String(pl)]?.active ?? []).some((m: any) => m.id === 'display_of_might' && m.score_held === true), p, { timeout: 15000 });
      st = await c.state();
      c.check(pending(st, p)[0]?.held === true, 'HOLD_SECONDARY applied: the card is held');
      const dlg2 = c.prompt('MissionDiscardDialog');
      await dlg2.waitFor({ timeout: 15000 });
      c.check((await dlg2.getByRole('button', { name: /^Hold/ }).isDisabled()) && !(await dlg2.getByRole('button', { name: /^Score 2 VP/ }).isDisabled()), 'Hold is now the pressed side, Score clickable');
      await c.shot('02_card_held');
      // Godot step 16-22: End Turn -> nothing scored, card kept, offer cleared
      await dlg2.getByRole('button', { name: /^End Turn/ }).click();
      await c.page.waitForFunction((pl: number) => Number((window as any).__game.getState().meta.active_player) !== pl, p, { timeout: 15000 });
      st = await c.state();
      c.check(Number(secondaries(st, p).secondary_vp) === 0 && activeIds(st, p).join(',') === 'display_of_might,assassination' && pending(st, p).length === 0, `turn ended with the card HELD: vp=${secondaries(st, p).secondary_vp} ids=${activeIds(st, p)} pending=${pending(st, p).length}`);
      await c.shot('03_turn_ended_card_kept');
      // Godot step 24-26: the end of the OPPONENT's turn pays the held card's 5 VP and discards it
      await c.game('transitionToPhase', 11);
      st = await c.state();
      c.check(Number(secondaries(st, p).secondary_vp) === 5 && activeIds(st, p).join(',') === 'assassination', `end of the opponent's turn: vp=${secondaries(st, p).secondary_vp} ids=${activeIds(st, p)}`);
      await c.shot('04_held_card_scored_5vp_on_opponent_turn');
    },
  },
  {
    // 40k/tests/scenarios/sp/secondary_discard_after_scoring.json part 1 (steps 2-15): a Fixed card scores and stays; nothing discardable
    id: 'twin_secondary_discard_fixed',
    async run(c) {
      const p = Number((await c.state()).meta.active_player);
      await c.game('transitionToPhase', 11);
      let st = await c.state();
      const first = (secondaries(st, p).active ?? [])[0] ?? {};
      c.check(`${first.id}:${Number(first.vp_scored_this_turn ?? 0)}` === 'engage_on_all_fronts:4', `the Fixed card scored at the end of the turn: ${first.id}:${first.vp_scored_this_turn}`);
      await c.handoff(p);
      const end = c.page.locator('button:not([disabled])', { hasText: /^End Turn$/ }).first();
      await end.waitFor({ timeout: 15000 });
      c.check((await c.prompt('MissionDiscardDialog').count()) === 0, 'no end-of-turn discard prompt: every card is locked (Fixed: never discardable)');
      await c.shot('01_fixed_card_scored_no_discard_prompt');
      await end.click();
      await c.page.waitForFunction((pl: number) => Number((window as any).__game.getState().meta.active_player) !== pl, p, { timeout: 15000 });
      st = await c.state();
      const offers = ((await c.game<Dict[]>('availableActions')) ?? []).filter((a) => a.type === 'DISCARD_SECONDARY').length;
      c.check(activeIds(st, p).join(',') === 'engage_on_all_fronts,assassination' && offers === 0, `End Turn: both cards kept (${activeIds(st, p)}), discard offers ${offers}`);
      await c.shot('02_turn_ended_fixed_card_kept');
    },
  },
  {
    // part 2 (steps 17-22): a met Tactical card left on Score is scored at End Turn and discarded as achieved
    id: 'twin_secondary_discard_tactical',
    async run(c) {
      const p = Number((await c.state()).meta.active_player);
      await c.game('transitionToPhase', 11);
      let st = await c.state();
      const pend = pending(st, p);
      c.check(`${pend.length}:${pend[0]?.mission_id ?? '-'}:${String(pend[0]?.held ?? '-')}` === '1:engage_on_all_fronts:false', `offered, not scored: ${JSON.stringify(pend)}`);
      await c.handoff(p);
      const dlg = c.prompt('MissionDiscardDialog');
      await dlg.waitFor({ timeout: 15000 });
      const score = dlg.getByRole('button', { name: /^Score \d+ VP/ });
      c.check((await score.count()) === 1 && (await score.isDisabled()), 'Engage on All Fronts: "Score N VP" is the selected side (the default)');
      await c.shot('01_tactical_card_offered_left_on_score');
      await dlg.getByRole('button', { name: /^End Turn/ }).click();
      await c.page.waitForFunction((pl: number) => Number((window as any).__game.getState().meta.active_player) !== pl, p, { timeout: 15000 });
      st = await c.state();
      const discard = ((secondaries(st, p).discard ?? []) as unknown[]).filter((x) => x === 'engage_on_all_fronts').length;
      c.check(activeIds(st, p).join(',') === 'assassination' && discard === 1 && pending(st, p).length === 0, `scored and discarded as achieved: active ${activeIds(st, p)}, in discard ${discard}x`);
      await c.shot('02_scored_card_discarded_as_achieved');
    },
  },
  {
    // part 3 (steps 23-35): an achieved card (this-turn VP tally) is locked in the prompt; the other card is discarded through it
    id: 'twin_secondary_discard_achieved_locked',
    async run(c) {
      const p = Number((await c.state()).meta.active_player);
      await c.game('transitionToPhase', 11);
      let st = await c.state();
      const first = (secondaries(st, p).active ?? [])[0] ?? {};
      c.check(first.id === 'no_prisoners' && Number(first.vp_scored_this_turn) === 3, `No Prisoners carries its this-turn tally: ${first.id} ${first.vp_scored_this_turn}`);
      await c.handoff(p);
      const dlg = c.prompt('MissionDiscardDialog');
      await dlg.waitFor({ timeout: 15000 });
      const discards = dlg.getByRole('button', { name: /^Discard/ });
      const states: boolean[] = [];
      for (let i = 0; i < (await discards.count()); i++) states.push(await discards.nth(i).isDisabled());
      c.check(JSON.stringify(states) === '[true,false]', `Discard buttons (No Prisoners, Assassination) disabled: ${JSON.stringify(states)} — one discardable, as Godot's dialog has 1 discard button`);
      c.check(((await dlg.textContent()) ?? '').includes('Already scored 3 VP this turn'), 'the locked card shows why: "Already scored 3 VP this turn ..."');
      await c.shot('01_achieved_card_discard_locked');
      await discards.nth(1).click();
      await c.page.waitForFunction((pl: number) => { const s = (window as any).__game.getState(); return (s.secondary_missions?.player_state?.[String(pl)]?.active ?? []).length === 1; }, p, { timeout: 15000 });
      st = await c.state();
      c.check(activeIds(st, p).join(',') === 'no_prisoners', `after the legal discard: ${activeIds(st, p)}`);
      await c.shot('02_after_legal_discard');
    },
  },
  {
    // 40k/tests/scenarios/sp/transport_deploy_shows_embarked_units.json (steps 1-5)
    id: 'twin_transport_deploy_shows_embarked_units',
    gap: "an undeployed transport's contents are shown nowhere in deployment (roster row, unit card) -> Y5 (ui-kit unit-card.ts) + Z2 (board roster strip)",
    async run(c) {
      const st = await c.state();
      const owner = Number(st.units.U_BATTLEWAGON_G.owner);
      c.check(Number(st.meta.phase) === 1 && Number(st.units.U_BATTLEWAGON_G.status) === 0 && st.units.U_KOMMANDOS_H.embarked_in === 'U_BATTLEWAGON_G', 'Deployment: the Battlewagon is undeployed and carries the Kommandos');
      await c.handoff(owner);
      // Godot step 1: the undeployed list row of the Battlewagon carries "Carrying:" + "Kommandos (10 models)"
      // the roster strip row (desktop) or the "Off the board" unit button (the phone collapses the strip)
      const row = c.page.locator('[data-uk-unit="U_BATTLEWAGON_G"]:visible, button[data-unit="U_BATTLEWAGON_G"]:visible').first();
      await row.waitFor({ timeout: 15000 });
      const rowText = `${(await row.textContent()) ?? ''} ${(await row.getAttribute('title')) ?? ''}`;
      c.check(/Carrying/.test(rowText) && /Kommandos/.test(rowText) && /10/.test(rowText), `the Battlewagon's list row shows what it carries: "${rowText.trim()}"`);
      await c.shot('01_deployment_list_battlewagon');
      // Godot step 3: selecting it shows the "Carrying:" breakdown on the placement unit card
      await row.click();
      const card = c.page.locator('.uk-unit-card').first();
      await card.waitFor({ timeout: 5000 }).catch(() => undefined);
      const cardText = (await card.count()) > 0 ? ((await card.textContent()) ?? '') : '';
      c.check(/Battlewagon/.test(cardText), 'the Battlewagon is selected: its unit card is shown');
      c.check(/Carrying/.test(cardText) && /Kommandos/.test(cardText) && /10/.test(cardText), 'the Battlewagon\'s unit card shows "Carrying: Kommandos (10 models)"');
      await c.shot('02_placement_card_battlewagon');
      // Godot step 5: the Kommandos' own card shows no carrying line
      const kom = c.page.locator('[data-uk-unit="U_KOMMANDOS_H"]:visible, button[data-unit="U_KOMMANDOS_H"]:visible').first();
      if ((await kom.count()) > 0) {
        await kom.click();
        await c.page.waitForTimeout(300);
        const kText = (await card.count()) > 0 ? ((await card.textContent()) ?? '') : '';
        c.check(!/Carrying/.test(kText), "the Kommandos' card shows no carrying line");
      }
    },
  },
  {
    // dice_grouped_log_render / dice_icons_simple_cards / dice_log_structured_steps / inline_dice_log_render / resolution_log_dice_icons
    id: 'twin_dice_log',
    requires: NEEDS_Y4_LOG,
    async run(c) {
      const before = Object.values((await c.state()).units as Dict).filter((u: Dict) => Number(u.owner) === 2).reduce((n: number, u: Dict) => n + (u.models as Dict[]).filter((m) => m.alive !== false).length, 0);
      const clicks = await playShootAll(c);
      const st = await c.state();
      const after = Object.values(st.units as Dict).filter((u: Dict) => Number(u.owner) === 2).reduce((n: number, u: Dict) => n + (u.models as Dict[]).filter((m) => m.alive !== false).length, 0);
      c.check(clicks.includes('Shoot All') && after < before, `real rolls were made: ${clicks.length} clicks (${[...new Set(clicks)].join(' | ')}), P2 models ${before} -> ${after}`);
      await c.tab('log');
      const combat = c.page.locator('.uk-log-entry', { hasText: /hits?, \d+ wounds?/ });
      c.check((await combat.count()) > 0, `the Game Log has the combat result lines (${await combat.count()})`);
      await c.shot('01_game_log_after_shooting');
      // inline_dice_log_render / dice_icons_simple_cards: the dice inside the game-log entry
      c.check((await combat.locator('.uk-die, .uk-chip[title="dice"]').count()) > 0, 'the combat entry in the Game Log carries its dice (inline_dice_log_render)');
      // gamelog_dice_line_height: a long combat summary keeps a sane box (Godot: not a 1px-wide, card-tall column)
      const boxes: Array<{ w: number; h: number }> = await combat.evaluateAll((els: Element[]) => els.map((e: Element) => { const r = (e as HTMLElement).getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; }));
      c.check(boxes.length > 0 && boxes.every((b: { w: number; h: number }) => b.w >= 150 && b.h <= 140), `the combat lines keep a readable shape (gamelog_dice_line_height): ${JSON.stringify(boxes)}`);
      await c.tab('dice');
      const pane = c.page.locator('[data-uk-tabpane="dice"]').first();
      const dice = pane.locator('.uk-die');
      // resolution_log_dice_icons: the rolls are drawn as dice, not number arrays
      c.check((await dice.count()) > 0, `the Dice tab shows the rolls as dice (${await dice.count()} die faces; pane: "${((await pane.textContent()) ?? '').slice(0, 60)}")`);
      // dice_log_structured_steps: hit / wound / save steps
      const heads = ((await pane.locator('.uk-dice-head').allTextContents()) ?? []).join(' | ');
      c.check(/hit/i.test(heads) && /wound/i.test(heads) && /save/i.test(heads), `the Dice tab shows the attack as steps (hit, wound, save): "${heads.slice(0, 120)}"`);
      // dice_grouped_log_render: one die per distinct value + an xN count
      c.check(/[x×]\s?\d/.test((await pane.textContent()) ?? ''), 'equal dice are grouped (one die per value with an xN count)');
      await c.shot('02_dice_tab_after_shooting');
    },
  },
  {
    // game_log_ability_filter (steps 2-25)
    id: 'twin_game_log_ability_filter',
    requires: NEEDS_Y4_LOG,
    async run(c) {
      const st0 = await c.state();
      await c.handoff(Number(st0.meta.active_player));
      await c.tab('log');
      const pane = c.page.locator('[data-uk-tabpane="log"]').first();
      await pane.locator('[data-uk-logfilters]').click();
      const chip = pane.locator('[data-uk-logfilter="ability"]');
      await chip.waitFor({ timeout: 5000 });
      c.check((await chip.textContent()) === 'Abilities' && (await chip.getAttribute('aria-pressed')) === 'false', "the Filter bar has an 'Abilities' chip, OFF by default (DEFAULT_HIDDEN_CATEGORIES)");
      await c.shot('01_filter_bar_abilities_chip_off');
      // Godot step 21: UnitAbilityManager.on_phase_start(SHOOTING) -> the always-on abilities re-applied are logged as 'ability'
      await c.game('transitionToPhase', 8);
      await c.handoff(Number((await c.state()).meta.active_player));
      await c.tab('log');
      const chip2 = c.page.locator('[data-uk-tabpane="log"] [data-uk-logfilter="ability"]');
      if ((await chip2.count()) === 0) await c.page.locator('[data-uk-tabpane="log"] [data-uk-logfilters]').click();
      c.check((await c.page.locator('[data-uk-tabpane="log"] .uk-log-entry[data-uk-cat="ability"]').count()) === 0, 'ability entries are hidden while the chip is off');
      await c.page.locator('[data-uk-tabpane="log"] [data-uk-logfilter="ability"]').click();
      c.check((await c.page.locator('[data-uk-tabpane="log"] [data-uk-logfilter="ability"]').getAttribute('aria-pressed')) === 'true', "the 'Abilities' chip turns on");
      const n = await c.page.locator('[data-uk-tabpane="log"] .uk-log-entry[data-uk-cat="ability"]').count();
      c.check(n >= 1, `entering the Shooting phase logged the units' always-on abilities as ability entries, shown once the chip is on (${n})`);
      await c.shot('02_abilities_chip_on');
    },
  },
  {
    // game_log_long_entry_expandable
    id: 'twin_game_log_long_entry',
    requires: NEEDS_Y4_LOG,
    async run(c) {
      const st0 = await c.state();
      await c.handoff(Number(st0.meta.active_player));
      // the fixture's Command phase first shows the drawn secondaries (SecondaryMissionReviewDialog): the player keeps them
      const review = c.prompt('SecondaryMissionReviewDialog');
      if ((await review.count()) > 0) await review.getByRole('button', { name: /^Continue/ }).click();
      await c.tab('log');
      const pane = c.page.locator('[data-uk-tabpane="log"]').first();
      const input = pane.locator('.uk-log-note-input');
      const max = Number(await input.getAttribute('maxlength'));
      const words = 'Prosecutors moves toward obj_center to contest it while screening the Shield-Captain from the Ork mob on the right flank, keeping 2 inches of coherency';
      let note = '';
      while (note.length < max) note += (note ? ' ' : '') + words;
      note = note.slice(0, max).trim();
      await input.fill(note);
      await input.press('Enter');
      const entry = pane.locator('.uk-log-entry[data-uk-cat="note"] .uk-log-text').last();
      await entry.waitFor({ timeout: 5000 }).catch(() => undefined);
      c.check((await input.inputValue()) === '', 'Enter sent the note (the box cleared, as GameLogPanel._on_note_text_submitted)');
      const added = (await entry.count()) > 0;
      c.check(added, 'the note is added to the Game Log (GameEventLog.add_player_note)');
      if (!added) {
        await c.shot('01_note_sent_but_not_in_log');
        return;
      }
      const shown = (await entry.textContent()) ?? '';
      c.check(shown.endsWith(note), `the ${note.length}-character note is in the log whole (${shown.length} chars)`);
      const clipped = await entry.evaluate((el: HTMLElement) => { const cs = getComputedStyle(el); return el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 || cs.textOverflow === 'ellipsis' || cs.webkitLineClamp !== 'none' && cs.webkitLineClamp !== ''; });
      c.check(!clipped, 'the long entry is not cut off on screen (no overflow, no ellipsis / line clamp)');
      await entry.scrollIntoViewIfNeeded();
      await c.shot('01_long_note_shown_whole');
    },
  },
  {
    // handoff_pass_the_device (steps 2-12)
    id: 'twin_handoff_pass_the_device',
    async run(c) {
      const st0 = await c.state();
      // the hot-seat boot asks for the seat that acts first; acknowledge it as that player would
      const boot = c.page.getByRole('button', { name: /^I'm Player \d$/ });
      await boot.waitFor({ timeout: 5000 }).catch(() => undefined);
      if ((await boot.count()) > 0) await boot.click();
      // Godot step 2: a player turn starts (Command phase entry) -> the privacy screen for the incoming player. Godot forces
      // the entry with transition_to_phase(COMMAND); the web shows the screen when the acting seat changes, which every
      // turn start does in play: the outgoing player ends the turn (Scoring -> End Turn) as they would.
      await c.game('transitionToPhase', 11);
      const outgoing = Number((await c.state()).meta.active_player);
      const ack = c.page.getByRole('button', { name: `I'm Player ${outgoing}` });
      if ((await ack.count()) > 0) await ack.click();
      const endPrompt = c.page.locator('.uk-hud-prompt .uk-prompt:not(.uk-theirs) button', { hasText: /^End Turn/ }).first();
      const endHud = c.page.locator('button:visible', { hasText: /^End Turn$/ }).first();
      await (await endPrompt.count() > 0 ? endPrompt : endHud).click();
      await c.page.waitForFunction((pl: number) => Number((window as any).__game.getState().meta.active_player) !== pl, outgoing, { timeout: 15000 });
      const st = await c.state();
      const p = Number(st.meta.active_player);
      const ready = c.page.getByRole('button', { name: `I'm Player ${p}` });
      await ready.waitFor({ timeout: 5000 }).catch(() => undefined);
      c.check((await ready.count()) === 1, `the 'Pass the device' screen appears for Player ${p} at the start of the turn (phase ${st.meta.phase}, from ${st0.meta.phase})`);
      if ((await ready.count()) === 0) { await c.shot('01_no_handoff_screen'); return; }
      const screenText = (await c.page.locator('text=Pass the device').first().locator('xpath=ancestor::*[self::div or self::section][1]').textContent()) ?? '';
      c.check(/Player \d/.test(screenText), `it names the incoming player: "${screenText.trim().slice(0, 60)}"`);
      // it blocks the board: the topmost element at the board's centre is the privacy screen, not the board
      const blocked = await c.page.evaluate(() => {
        const board = document.querySelector('.uk-hud-board, #board-host, svg') as HTMLElement | null;
        if (!board) return 'no board';
        const r = board.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return top !== null && !board.contains(top) ? 'blocked' : 'board reachable';
      });
      c.check(blocked === 'blocked', `the screen blocks the board (${blocked})`);
      await c.shot('01_pass_the_device_screen');
      await ready.click();
      await c.page.waitForTimeout(300);
      c.check((await c.page.getByRole('button', { name: /^I'm Player \d$/ }).count()) === 0, 'acknowledging clears the screen');
      const free = await c.page.evaluate(() => {
        const board = document.querySelector('.uk-hud-board, #board-host, svg') as HTMLElement | null;
        if (!board) return false;
        const r = board.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return top !== null && board.contains(top);
      });
      c.check(free, 'the board is reachable again');
      await c.shot('02_board_after_acknowledge');
    },
  },
  {
    // mission_discard_dialog_height (steps 1-9)
    id: 'twin_mission_discard_dialog_height',
    async run(c) {
      const p = Number((await c.state()).meta.active_player);
      await c.game('transitionToPhase', 11);
      await c.handoff(p);
      const dlg = c.prompt('MissionDiscardDialog');
      await dlg.waitFor({ timeout: 15000 });
      c.check((await dlg.getByRole('button', { name: /^Discard/ }).count()) === 2, 'the prompt lists the two Tactical cards, each with its Discard');
      await dlg.scrollIntoViewIfNeeded();
      await c.shot('01_discard_dialog');
      const box = await dlg.boundingBox();
      const vh = Number((await c.page.evaluate(() => window.innerHeight)) ?? 0);
      const h = Math.round(box?.height ?? 0);
      c.check(h >= 150 && h <= 500, `the prompt sizes to its content: ${h}px tall (Godot: 150-500)`);
      c.check(h < vh, `shorter than the screen (${h} < ${vh})`);
    },
  },
  {
    // formations_dialog_full_height
    id: 'twin_formations_dialog_full_height',
    gap: "the Declare Battle Formations prompt is docked in the board's lower area and runs past the screen bottom (e.g. 355-977 px on a 900 px desktop); Godot gives this pre-battle dialog almost the full screen height so all of it fits -> ui-kit prompt / board prompt host (Y5 / Z2)",
    async run(c) {
      const p = Number((await c.state()).meta.active_player);
      await c.handoff(p);
      const dlg = c.prompt('FormationsDeclarationDialog');
      await dlg.waitFor({ timeout: 15000 });
      await c.shot('01_formations_dialog');
      const box = await dlg.boundingBox();
      const vh = Number(await c.page.evaluate(() => window.innerHeight));
      const top = Math.round(box?.y ?? 0);
      const bottom = Math.round((box?.y ?? 0) + (box?.height ?? 0));
      c.check(top >= 0 && bottom <= vh, `the whole dialog is on screen: ${top}-${bottom} px of ${vh}`);
      c.check(bottom - top >= Math.min(0.75 * vh, Number(await dlg.evaluate((e: Element) => (e as HTMLElement).scrollHeight))), `it takes the height it needs, up to most of the screen (${bottom - top} px)`);
      // every row can be reached: the Confirm at its foot is clickable by the player
      const confirm = dlg.getByRole('button', { name: /^Confirm/ }).first();
      await confirm.click();
      await c.page.waitForFunction((pl: number) => { const s = (window as any).__game.getState(); return JSON.stringify(s.phase_state ?? {}).includes('"confirmed"') || Number(s.meta.active_player) !== pl || Number(s.meta.phase) !== 0; }, p, { timeout: 10000 }).catch(() => undefined);
      c.check((await c.prompt('FormationsDeclarationDialog').count()) === 0 || Number((await c.state()).meta.active_player) !== p, 'Confirm (at the foot of the dialog) is reachable and confirms the formations');
      await c.shot('02_after_confirm');
    },
  },
  {
    // controls_menu_mouse_wheel
    id: 'twin_controls_menu_mouse_wheel',
    gap: "the app's Settings page (name, turn timer, hot-seat cover, relay, sync details) has no Controls tab: ui-kit's settings.ts Controls (with 'Zoom In / Out — Mouse Wheel') and hotkeys.ts help are not mounted in apps/game -> apps/game (Y1)",
    async run(c) {
      await c.handoff(Number((await c.state()).meta.active_player));
      await c.page.locator('button:visible', { hasText: '☰' }).first().click();
      await c.page.getByRole('button', { name: /^Settings/ }).first().click();
      await c.page.waitForTimeout(300);
      await c.shot('01_settings');
      const controls = c.page.locator('button:visible, [role=tab]:visible', { hasText: /^Controls$/ }).first();
      c.check((await controls.count()) > 0, 'Settings has a Controls tab');
      if ((await controls.count()) === 0) return;
      await controls.click();
      const row = c.page.locator(':visible', { hasText: /Zoom In \/ Out/ }).last();
      await row.scrollIntoViewIfNeeded().catch(() => undefined);
      c.check((await c.page.locator('body').textContent() ?? '').includes('Mouse Wheel'), "the Controls tab's Mouse section has 'Zoom In / Out — Mouse Wheel'");
      await c.shot('02_controls_mouse_wheel_row');
    },
  },
  {
    // objective_labels_survive_load (steps 8-25)
    id: 'twin_objective_labels_survive_load',
    async run(c) {
      const want: Dict = { obj_nml_1: '1', obj_center: '1', obj_home_1: '1', obj_home_2: '0' };
      const read = async (): Promise<Dict> => {
        const out: Dict = {};
        for (const id of Object.keys(want)) out[id] = await c.page.locator(`circle.objective[data-objective="${id}"]`).first().getAttribute('data-controller');
        return out;
      };
      await c.handoff(Number((await c.state()).meta.active_player));
      const st = await c.state();
      const ctl = (st.mission_manager?.objective_control_state ?? {}) as Dict;
      c.check(Number(ctl.obj_nml_1) === 1 && Number(ctl.obj_center) === 1 && Number(ctl.obj_home_1) === 1, `the game state: Player 1 controls obj_nml_1 / obj_center / obj_home_1 (${JSON.stringify(ctl)})`);
      const live = await read();
      c.check(JSON.stringify(live) === JSON.stringify(want), `the board shows the control live: ${JSON.stringify(live)}`);
      await c.shot('01_controlled_live');
      // save -> load: the game is kept in this browser; reload the page and resume it from the menu
      await c.page.goto(c.url);
      await c.page.waitForSelector('#resume button[data-resume]', { timeout: 30000 });
      const resume = c.page.locator('#resume button[data-resume]', { hasText: /twin_objective_labels_survive_load/ }).first();
      c.check((await resume.count()) === 1, 'the game is listed under Resume after the reload');
      await resume.click();
      await c.page.waitForSelector('circle.objective', { timeout: 30000 });
      await c.handoff(Number((await c.state()).meta.active_player));
      const after = await read();
      c.check(JSON.stringify(after) === JSON.stringify(want), `the board shows the same control after the reload: ${JSON.stringify(after)}`);
      await c.shot('02_controlled_after_reload');
    },
  },
  {
    // taktikal_enhancements_load (steps 1-7; 4 / 8-19 inject edited army dicts through ArmyListManager: engine-side)
    id: 'twin_taktikal_enhancements_load',
    fromMenu: true,
    async run(c) {
      const page = c.page;
      await page.getByRole('button', { name: /^New game/ }).click();
      await page.waitForSelector('#p2-army');
      await page.selectOption('#mode', 'hotseat');
      await page.selectOption('#p2-army', 'orks_taktikal');
      await c.shot('01_new_game_orks_taktikal');
      await page.click('#btn-start');
      await page.waitForFunction(() => !!(window as any).__game?.getState?.()?.meta, null, { timeout: 60000 });
      const st = await c.state();
      c.check(st.factions?.['2']?.detachment === 'Taktikal Brigade', `the shipped list loads as Taktikal Brigade (${st.factions?.['2']?.detachment})`);
      const ork = Object.entries(st.units as Dict).filter(([, u]) => Number((u as Dict).owner) === 2);
      const kunnin = ork.filter(([, u]) => ((((u as Dict).meta ?? {}).enhancements ?? []) as string[]).includes("Mork's Kunnin'")).map(([id]) => id);
      c.check(kunnin.length === 0, `no unit carries the pre-codex Mork's Kunnin' (${kunnin.join(', ') || 'none'})`);
      c.check(ork.some(([, u]) => (u as Dict).meta?.name === 'Kommandos'), 'the list has its Kommandos');
      // P1 confirms first; then Player 2's Battle Formations: no Warboss can lead the Kommandos (no Kill Kommanda)
      for (let i = 0; i < 8; i++) {
        const h = page.getByRole('button', { name: /^I'm Player \d$/ });
        if ((await h.count()) > 0) { await h.click(); await page.waitForTimeout(250); }
        const d = c.prompt('FormationsDeclarationDialog');
        await d.waitFor({ timeout: 10000 });
        const title = String(await d.locator('h3').textContent());
        if (title.startsWith('Player 2')) break;
        await d.getByRole('button', { name: /^Confirm/ }).first().click();
        await page.waitForTimeout(400);
      }
      const d2 = c.prompt('FormationsDeclarationDialog');
      c.check(String(await d2.locator('h3').textContent()).startsWith('Player 2'), "Player 2's Declare Battle Formations is shown");
      const rows: Array<{ who: string; opts: string[] }> = await d2.locator('select').evaluateAll((ss: Element[]) => ss.map((sel) => ({ who: String((sel.closest('tr, label, div') as HTMLElement | null)?.textContent ?? '').split('→')[0].trim(), opts: [...(sel as HTMLSelectElement).options].map((o) => o.text) })));
      const warbossRows = rows.filter((r) => /^Warboss (Alpha|Beta)$/.test(r.who));
      c.check(warbossRows.length === 2 && warbossRows.every((r) => !r.opts.some((o) => /Kommandos/.test(o))), `neither Warboss's leader choice offers the Kommandos: ${JSON.stringify(warbossRows)}`);
      await c.shot('02_p2_formations_warboss_no_kommandos');
      // Supreme Commander: Ghazghkull must be the Warlord (Godot FormationsPhase refuses Auto-select the same way)
      const warlord = d2.locator('select').filter({ has: page.locator('option', { hasText: 'Ghazghkull Thraka' }) }).last();
      await warlord.selectOption({ label: 'Ghazghkull Thraka' });
      await d2.getByRole('button', { name: /^Confirm/ }).first().click();
      await page.waitForFunction(() => Number((window as any).__game.getState().meta.phase) !== 0, null, { timeout: 15000 }).catch(() => undefined);
      const after = await c.state();
      c.check(Number(after.meta.phase) !== 0, `with Ghazghkull as Warlord the formations are confirmed and the game moves on (phase ${after.meta.phase})`);
      await c.shot('03_formations_confirmed');
    },
  },
  {
    // scroll_wheel_zoom (steps 1-16)
    id: 'twin_scroll_wheel_zoom',
    devices: ['desktop'],
    requires: NEEDS_ZOOM,
    async run(c) {
      await c.handoff(Number((await c.state()).meta.active_player));
      await c.page.waitForSelector('[data-zoom] svg', { timeout: 15000 });
      const z0 = await camera.zoom(c);
      const cur = await camera.toClient(c, 880, 1200);
      await c.page.mouse.move(cur.x, cur.y);
      const w0 = await camera.toBoard(c, cur.x, cur.y);
      c.check(dist(w0, { x: 880, y: 1200 }) <= 5, `the cursor is on board point (880, 1200): ${JSON.stringify(w0)}`);
      await c.shot('01_before_wheel');
      await wheel(c, 'up', 6);
      const z1 = await camera.zoom(c);
      const w1 = await camera.toBoard(c, cur.x, cur.y);
      c.check(z1 - z0 >= 0.02, `6 notches up zoom in: ${z0} -> ${z1}`);
      c.check(dist(w1, w0) <= 1, `the same board point stays under the cursor (drift ${dist(w1, w0).toFixed(2)} px)`);
      await c.shot('02_after_wheel_up');
      await wheel(c, 'down', 6);
      const z2 = await camera.zoom(c);
      const w2 = await camera.toBoard(c, cur.x, cur.y);
      c.check(Math.abs(z2 - z0) <= 0.02, `6 notches down return to the starting zoom: ${z2} (start ${z0})`);
      c.check(dist(w2, w0) <= 1, `still anchored (drift ${dist(w2, w0).toFixed(2)} px)`);
      await c.shot('03_after_wheel_down');
    },
  },
  {
    // cursor_focused_zoom (steps 1-26)
    id: 'twin_cursor_focused_zoom',
    devices: ['desktop'],
    requires: NEEDS_ZOOM,
    gap: "no keyboard zoom on the desktop board: ui-kit hotkeys.ts documents '=' Zoom In / '-' Zoom Out (Godot KEY_EQUAL -> zoom_in, anchored on the cursor), the board has no key handler for them (zoom is wheel / pinch / touch-toolbar only) -> Z2 (board)",
    async run(c) {
      await c.handoff(Number((await c.state()).meta.active_player));
      await c.page.waitForSelector('[data-zoom] svg', { timeout: 15000 });
      const z0 = await camera.zoom(c);
      const cur = await camera.toClient(c, 880, 1200);
      await c.page.mouse.move(cur.x, cur.y);
      const w0 = await camera.toBoard(c, cur.x, cur.y);
      await c.shot('01_before_zoom');
      for (let i = 0; i < 15; i++) await c.page.keyboard.press('Equal');
      await c.page.waitForTimeout(200);
      const z1 = await camera.zoom(c);
      const w1 = await camera.toBoard(c, cur.x, cur.y);
      c.check(z1 - z0 >= 0.02, `15 presses of '+' (Equal) zoom in: ${z0} -> ${z1}`);
      c.check(dist(w1, w0) <= 1, `the board point under the cursor stays put (drift ${dist(w1, w0).toFixed(2)} px)`);
      await c.shot('02_after_zoom');
    },
  },
  {
    // wheel_zoom_ui_scoped (steps 1-31)
    id: 'twin_wheel_zoom_ui_scoped',
    devices: ['desktop'],
    requires: NEEDS_ZOOM,
    async run(c) {
      await c.handoff(Number((await c.state()).meta.active_player));
      await c.page.waitForSelector('[data-zoom] svg', { timeout: 15000 });
      const fit = await camera.zoom(c);
      const over = async (what: string, loc: Page): Promise<void> => {
        const b = await loc.boundingBox();
        if (!b) { c.check(false, `${what} is on screen`); return; }
        await c.page.mouse.move(b.x + b.width / 2, b.y + Math.min(b.height / 2, 20));
        await wheel(c, 'up', 3);
        c.check(Math.abs((await camera.zoom(c)) - fit) <= 0.0001, `3 wheel notches over ${what} do not zoom the board (${await camera.zoom(c)})`);
      };
      await over('the End Phase button', c.page.locator('.uk-phase-bar button:visible').last());
      await c.tab('log');
      await over('the Game Log', c.page.locator('[data-uk-tabpane="log"]').first());
      await over('the right side panel', c.page.locator('.uk-hud-side').first());
      await c.shot('01_no_zoom_over_ui');
      const cur = await camera.toClient(c, 880, 1200);
      await c.page.mouse.move(cur.x, cur.y);
      await wheel(c, 'up', 4);
      const z = await camera.zoom(c);
      c.check(z - fit >= 0.02, `over the bare board the wheel still zooms in: ${fit} -> ${z}`);
      await c.shot('02_board_wheel_zooms');
      await wheel(c, 'down', 4);
      c.check(Math.abs((await camera.zoom(c)) - fit) <= 0.02, `4 notches down return to the fit view (${await camera.zoom(c)})`);
    },
  },
  {
    // regression_single_after_tight_same_unit (steps 1-16)
    id: 'twin_regression_single_after_tight_same_unit',
    requires: NEEDS_DEPLOY_MODES,
    async run(c) {
      await startPlacing(c, 'U_CUSTODIAN_GUARD_B');
      await c.page.locator('button[data-ui="deploy-mode"][data-mode="TIGHT"]').click();
      await clickBoard(c, 880, 240);
      const total = Number(await c.page.locator('#deploy-models').getAttribute('data-total'));
      c.check((await placed(c)) === total && total === 4, `one Tight formation click places the whole unit (${await placed(c)}/${total})`);
      await c.shot('01_tight_all_placed');
      await c.page.locator('button[data-ui="deploy-mode"][data-mode="SINGLE"]').click();
      await c.page.waitForTimeout(200);
      c.check((await c.page.locator('button[data-ui="deploy-mode"][data-mode="SINGLE"]').getAttribute('aria-pressed')) === 'true', 'switched back to Single');
      c.check((await placed(c)) === 4 && /Confirm Deploy/.test(String(await c.page.locator('#deploy-models').textContent())), `still 4/4 placed, "every model is down — Confirm Deploy" (${await c.page.locator('#deploy-models').textContent()})`);
      await c.shot('02_after_switch_to_single');
      const before = JSON.stringify(await c.page.evaluate(() => (window as any).__game.play?.mounted?.ui?.deployDraft?.positions ?? null));
      await clickBoard(c, 600, 240);
      const after = JSON.stringify(await c.page.evaluate(() => (window as any).__game.play?.mounted?.ui?.deployDraft?.positions ?? null));
      c.check((await placed(c)) === 4 && after === before, 'a click in Single with the unit fully placed places nothing (no no-data ghost)');
      await c.shot('03_after_click_in_single');
      await c.page.locator('#deploy-confirm').click();
      await c.page.waitForFunction(() => Number((window as any).__game.getState().units.U_CUSTODIAN_GUARD_B.status) !== 0, null, { timeout: 10000 }).catch(() => undefined);
      const st = await c.state();
      c.check(Number(st.units.U_CUSTODIAN_GUARD_B.status) !== 0 && (st.units.U_CUSTODIAN_GUARD_B.models as Dict[]).every((m) => m.position), `Confirm Deploy deploys the unit (status ${st.units.U_CUSTODIAN_GUARD_B.status})`);
      await c.shot('04_deployed');
    },
  },
  {
    // regression_single_after_partial_tight (steps 1-19)
    id: 'twin_regression_single_after_partial_tight',
    requires: NEEDS_DEPLOY_MODES,
    async run(c) {
      await startPlacing(c, 'U_CUSTODIAN_GUARD_B');
      c.check((await c.page.locator('button[data-ui="deploy-mode"][data-mode="SINGLE"]').getAttribute('aria-pressed')) === 'true', 'placement starts in Single (the default)');
      await clickBoard(c, 400, 240);
      c.check((await placed(c)) === 1, `Single: one click places one model (${await placed(c)}/4)`);
      await c.page.locator('button[data-ui="deploy-mode"][data-mode="TIGHT"]').click();
      await clickBoard(c, 900, 240);
      c.check((await placed(c)) === 4, `Tight: one formation click places the remaining 3 (${await placed(c)}/4)`);
      await c.shot('01_single_then_tight');
      await c.page.locator('button[data-ui="deploy-mode"][data-mode="SINGLE"]').click();
      await c.page.waitForTimeout(200);
      const before = JSON.stringify(await c.page.evaluate(() => (window as any).__game.play?.mounted?.ui?.deployDraft?.positions ?? null));
      await clickBoard(c, 800, 240);
      const after = JSON.stringify(await c.page.evaluate(() => (window as any).__game.play?.mounted?.ui?.deployDraft?.positions ?? null));
      c.check((await placed(c)) === 4 && after === before, 'back in Single with the unit fully placed, a click places nothing (no ghost)');
      await c.shot('02_after_click_in_single');
      // (Godot stops here: its two placements are 12.5" apart, out of coherency, so it never confirms; nor does the twin)
    },
  },
  {
    // screenshot_model_type_picker_unit_card (steps 2-8)
    id: 'twin_model_type_picker_unit_card',
    requires: NEEDS_TYPE_PICKER,
    async run(c) {
      // deployment alternates: Player 1 deploys a unit (the Blade Champion), then it is Player 2's turn to deploy
      await startPlacing(c, 'U_BLADE_CHAMPION_A');
      await clickBoard(c, 880, 240);
      if ((await c.page.locator('#deploy-confirm').count()) > 0) await c.page.locator('#deploy-confirm').click();
      await c.page.waitForFunction(() => Number((window as any).__game.getState().meta.active_player) === 2, null, { timeout: 10000 });
      await c.handoff(2);
      await startPlacing(c, 'U_LOOTAS_A');
      const types = c.page.locator('#deploy-types button[data-ui="deploy-type"]');
      await types.first().waitFor({ timeout: 5000 }).catch(() => undefined);
      const labels = await types.allTextContents();
      c.check(labels.length === 3, `the Select Model Type picker lists the Lootas' 3 model types: ${JSON.stringify(labels)}`);
      const sameCard = await c.page.evaluate(() => { const a = document.querySelector('#deploy-types'); const b = document.querySelector('#deploy-formation'); return !!a && !!b && a.parentElement === b.parentElement; });
      c.check(sameCard, 'the picker sits in the unit card next to the Deploy Formation Single / Spread / Tight buttons');
      await c.shot('01_model_type_picker');
      if (labels.length === 0) return;
      const t0 = labels[0];
      await types.first().click();
      await clickBoard(c, 880, 2300);
      const t1 = String(await types.first().textContent());
      c.check((await placed(c)) === 1 && /\b1\/\d+/.test(t1), `picking "${t0.trim()}" and clicking the board places one of that type ("${t1.trim()}", ${await placed(c)} placed)`);
      await c.shot('02_one_type_placed');
    },
  },
];

const only = arg('only', '');
const devices = arg('device', '') === '' ? ['desktop', 'phone'] : [arg('device', '')];
const out = resolve(arg('out', join(WEB, 'test-results', 'game-twins')));
const pw = (await import('playwright')) as any;
const exe = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await pw.chromium.launch(exe ? { executablePath: exe } : {});
const VIEWPORTS: Dict = { desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }, phone: { ...pw.devices['Pixel 7'] } };
const server = await startAppServer();
const report: Dict[] = [];
let failed = 0;
try {
  for (const t of TWINS.filter((x) => only === '' || x.id === only)) {
    for (const dev of devices.filter((d) => !t.devices || t.devices.includes(d))) {
      const dir = join(out, dev, t.id);
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const bctx = await browser.newContext(VIEWPORTS[dev]);
      const page = await bctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(`pageerror: ${e.message}`));
      const checks: Array<{ ok: boolean; what: string }> = [];
      const shots: string[] = [];
      let n = 0;
      const c: Ctx = {
        page,
        url: server.url,
        shot: async (label) => {
          const f = join(dir, `${String(++n).padStart(2, '0')}-${label}.png`);
          await page.screenshot({ path: f });
          shots.push(f);
        },
        check: (ok, what) => {
          checks.push({ ok, what });
          process.stdout.write(`  ${ok ? 'ok  ' : 'FAIL'} [${dev}] ${what}\n`);
        },
        state: () => page.evaluate(() => (window as any).__game.getState()),
        game: (fn, ...args) => page.evaluate(([f, a]: [string, unknown[]]) => (window as any).__game[f](...a), [fn, args]),
        prompt: (dialog) => page.locator(`.uk-prompt[data-uk-dialog="${dialog}"]:not(.uk-theirs)`).first(),
        tab: async (name) => {
          const b = page.locator(`[data-uk-hud-tab="${name}"]:visible`).first();
          if ((await b.count()) > 0) await b.click();
          await page.locator(`[data-uk-tabpane="${name}"]`).first().scrollIntoViewIfNeeded().catch(() => undefined);
        },
        handoff: async (player) => {
          const b = page.getByRole('button', { name: `I'm Player ${player}` });
          await b.waitFor({ timeout: 5000 }).catch(() => undefined);
          if ((await b.count()) === 0) return;
          await c.shot(`handoff_to_p${player}`);
          await b.click();
          process.stdout.write(`  ..   [${dev}] Pass the device: tapped "I'm Player ${player}"\n`);
        },
      };
      let error = '';
      let pendingWhat = '';
      try {
        await page.goto(t.fromMenu ? server.url : `${server.url}?scenario=${encodeURIComponent(t.id)}`);
        if (!t.fromMenu) await page.waitForSelector('#app[data-ready="true"], #boot-error', { timeout: 90000 });
        const boot = await page.locator('#boot-error').textContent().catch(() => null);
        if (boot) throw new Error(`boot: ${boot}`);
        if (t.requires && !(await t.requires.probe(c))) throw new PendingTwin(t.requires.what);
        await t.run(c);
        const engineErrors = await page.evaluate(() => ((window as any).__game.errors?.() ?? []).map((e: any) => e.text));
        c.check(engineErrors.length === 0 && errors.length === 0, `no engine error line / page error (${[...engineErrors, ...errors].join(' | ') || 'none'})`);
      } catch (e) {
        if (e instanceof PendingTwin) pendingWhat = e.message;
        error = (e as Error).message;
        await page.screenshot({ path: join(dir, 'zz-error.png') }).catch(() => undefined);
      }
      const ok = error === '' && checks.every((x) => x.ok);
      // a twin of missing UI: its failing checks are the gap (reported, not a failure); a pass means the gap closed
      const status = pendingWhat !== '' ? 'pending' : ok ? 'pass' : t.gap ? 'gap' : 'fail';
      if (status === 'fail') failed++;
      process.stdout.write(`${status.toUpperCase()} ${t.id} [${dev}]${status === 'pending' ? ` — needs ${pendingWhat}` : ''}${status === 'gap' ? ` — missing UI: ${t.gap}` : ''}${error && status !== 'pending' ? ` — ${error}` : ''}${ok && t.gap ? ' (the gap marker can go)' : ''}\n`);
      report.push({ twin: t.id, device: dev, status, gap: t.gap ?? null, error, checks, screenshots: shots });
      await bctx.close();
    }
  }
} finally {
  await server.close();
  await browser.close();
}
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
process.stdout.write(`${report.filter((r) => r.status === 'pass').length} pass, ${report.filter((r) => r.status === 'gap').length} gap (missing UI), ${report.filter((r) => r.status === 'pending').length} pending (needs another branch), ${failed} fail of ${report.length} twin runs; screenshots + report.json in ${out}\n`);
process.exit(failed === 0 ? 0 : 1);
