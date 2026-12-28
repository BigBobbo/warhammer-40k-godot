// The ACTIVE human of human-game.ts (--active): the human seat asks the AI
// policy what it would do — the same AiDriver.evaluateAndAct the AI seat runs,
// seeded, over a CLONE of the room's state (a shadow engine context: its dice
// never touch the room's) — and the runner then performs that decision through
// the real board UI with real pointer input (tap the unit, toggle charge
// targets, drag the unit, place reserves on the board, pick fight targets).
// Nothing is dispatched directly: a decision the board cannot express is a
// board gap, reported (kind + repro) and played passively instead.
import type { Page } from 'playwright';
import type { DispatchResult, EngineContext, State } from '@w40k/engine/core';
import { dispatch } from '@w40k/engine/core';
import type { AiData } from '@w40k/ai';
import { decideSecondaryInteraction } from '@w40k/ai/reactive/secondaries';
import { createAiMemory, loadConfigOverrides, configLayers, setAiSeed } from '@w40k/ai';
import type { AiMemory } from '@w40k/ai';
import { AiDriver } from '@w40k/ai/driver/loop';
import type { RngShare } from '../src/protocol.ts';
import type { EngineTables, InActionAi } from './ai-game/seat.ts';
import { lockstepContext } from './ai-game/seat.ts';
import { arrivalPositions } from '@w40k/board/setup';

/** The untyped JSON of actions and state, with the fields read here. */
interface Dict {
  [key: string]: unknown;
  type?: unknown;
  actor_unit_id?: unknown;
  unit_id?: unknown;
  payload?: Dict;
  dest?: unknown;
  model_id?: unknown;
  model_positions?: unknown[];
  positions?: unknown[];
  target_unit_ids?: unknown[];
  per_model_paths?: Dict;
  movements?: { [k: string]: { x?: unknown; y?: unknown } };
  target_id?: unknown;
  target_unit_id?: unknown;
  weapon_id?: unknown;
  assignments?: Dict[];
  x?: unknown;
  y?: unknown;
}
interface ModelView {
  id?: unknown;
  alive?: boolean;
  position?: { x: unknown; y: unknown };
}
interface StateView {
  units?: { [id: string]: { models?: ModelView[] } | undefined };
}

/** What the policy would do now: the actions its evaluateAndAct (+ deferred work) submitted, in order. */
export interface Decision {
  actions: Dict[];
  outcome: string;
  /** Per action: the shadow engine refused it (a STAGE through terrain, a CONFIRM out of coherency: the AI retries after). */
  refused?: boolean[];
}

export class ShadowPolicy {
  readonly mem: AiMemory;
  readonly #o: { tables: EngineTables; aiData: AiData; seat: number; humanSeats: readonly number[]; inAction: InActionAi; log?: (s: string) => void };

  constructor(o: { tables: EngineTables; aiData: AiData; seed: number; seat: number; humanSeats: readonly number[]; inAction: InActionAi; log?: (s: string) => void }) {
    this.#o = o;
    // one memory for the whole game (plans, earmarks, per-phase counters), as the AI seat keeps
    this.mem = createAiMemory();
    loadConfigOverrides(this.mem, configLayers(o.aiData));
    setAiSeed(this.mem, o.seed);
  }

  /** The policy's next step for its seat on a copy of `state` (the room's state at the human's turn). */
  decide(state: State, rng: RngShare | null, max = 40): Decision {
    return this.#run(state, rng, max, (drv) => {
      const out = String(drv.evaluateAndAct());
      drv.drainDeferred();
      return out;
    });
  }

  /**
   * After the human pressed the AI's BEGIN_ADVANCE / BEGIN_FALL_BACK (the room rolled the Advance): the AI's
   * own continuation — AIPlayer._on_unit_move_begun -> _execute_pending_advance_move re-plans for the real cap
   * and stages the models (STAGE_MODEL_MOVE… CONFIRM_UNIT_MOVE), on a copy of the room's state.
   */
  continueMove(state: State, rng: RngShare | null, begin: Dict, max = 40): Decision {
    const unitId = String(begin.actor_unit_id ?? '');
    return this.#run(state, rng, max, (drv) => {
      this.mem.driver.pendingAdvanceMoves.set(unitId, { decision: structuredClone(begin), player: this.#o.seat });
      drv.observe({ success: true, events: [{ type: 'phase_signal', name: 'unit_move_begun', data: { unit_id: unitId, mode: String(begin.type) } }], changes: [] } as unknown as DispatchResult);
      drv.drainDeferred();
      this.mem.driver.pendingAdvanceMoves.delete(unitId);
      return 'continued';
    });
  }

  /**
   * The AI's answer to an open room decision of its seat (a re-roll, a reactive stratagem, Fire Overwatch,
   * Counter-Offensive, ...): the driver's reactive handler for the decision_required event the room opened it
   * from (AIPlayer's signal handlers), on a copy of the room's state.
   */
  answer(state: State, rng: RngShare | null, d: { kind: string; player: number; data: unknown }, max = 10): Decision {
    return this.#run(state, rng, max, (drv) => {
      drv.observe({ success: true, events: [{ type: 'decision_required', kind: d.kind, player: d.player, data: d.data }], changes: [] } as unknown as DispatchResult);
      drv.drainDeferred();
      return `answered ${d.kind}`;
    });
  }

  /**
   * The AI's answer to a when-drawn card its seat must answer now (the room's secondary_interaction decision): Godot's
   * AI answers it inside the draw (AIPlayer._on_secondary_requires_interaction), before any other step of its Command
   * phase, so the policy answers it first (g70 #419: a BATTLE_SHOCK_TEST refused with "answer your secondary_interaction
   * decision first (RESOLVE_BEACON_UNIT)"). Beacon -> RESOLVE_BEACON_UNIT; A Tempting Target -> RESOLVE_TEMPTING_TARGET.
   * Marked for Death (a two-step pick) and a card the AI leaves to a human: no actions.
   */
  secondary(state: State, rng: RngShare | null, d: { kind: string; player: number; actingPlayer?: number; data: unknown }): Decision {
    return this.#run(state, rng, 1, (drv, send) => {
      const data = (d.data ?? {}) as Dict;
      const drawer = Number(d.actingPlayer ?? d.player);
      const ans = decideSecondaryInteraction(drv.c, () => true, drawer, String(data.mission_id ?? ''), String(data.interaction_type ?? ''), (data.details ?? {}) as Dict) as Dict;
      if (ans.kind === 'beacon') send({ type: 'RESOLVE_BEACON_UNIT', player: drawer, unit_id: String(ans.unit_id ?? ''), _ai_description: 'AI designates its Beacon unit' });
      else if (ans.kind === 'tempting_target') send({ type: 'RESOLVE_TEMPTING_TARGET', player: drawer, objective_id: String(ans.objective_id ?? ''), _ai_description: 'AI picks A Tempting Target' });
      return `secondary ${String(ans.kind)}`;
    });
  }

  #run(state: State, rng: RngShare | null, max: number, body: (drv: AiDriver, send: (a: Dict) => void) => string): Decision {
    const s = structuredClone(state);
    const ctx: EngineContext = lockstepContext(this.#o.tables, s, rng, this.#o.inAction, this.#o.humanSeats);
    const t = this.#o.tables as unknown as { abilityTables: { ABILITY_EFFECTS: ConstructorParameters<typeof AiDriver>[0]['abilityEffects'] }; loadout: ConstructorParameters<typeof AiDriver>[0]['loadout'] };
    const actions: Dict[] = [];
    const refused: boolean[] = [];
    const drv = new AiDriver({
      engine: ctx,
      state: s,
      mem: this.mem,
      data: this.#o.aiData,
      abilityEffects: t.abilityTables.ABILITY_EFFECTS,
      loadout: t.loadout,
      isAi: (p) => p === this.#o.seat,
      aiSeats: () => true,
      dispatch: (a) => {
        actions.push(structuredClone(a) as Dict);
        const r = dispatch(ctx, s, a);
        refused.push(!r.success);
        return r;
      },
      installDecider: false,
      snapshotMode: 'clone',
      log: (line: string) => this.#o.log?.(line),
    });
    let outcome = '';
    const send = (a: Dict): void => {
      actions.push(structuredClone(a) as Dict);
      refused.push(!dispatch(ctx, s, a as never).success);
    };
    try {
      outcome = body(drv, send);
    } catch (e) {
      outcome = `threw: ${String((e as Error).message ?? e).slice(0, 200)}`;
    }
    return { actions: actions.slice(0, max), outcome, refused: refused.slice(0, max) };
  }
}

// ------------------------------------------------------------------ the board, by pointer

/** The human page's BoardUI, as read inside page.evaluate (public members only). */
interface UiView {
  selected: string;
  placing: string;
  /** the per-model deployment draft while a unit is deployed (null for a reserves arrival) */
  deployDraft: unknown;
  placementVerdict(x: number, y: number): { valid: boolean };
  placeAt(x: number, y: number): { valid: boolean; reason: string };
  session: { state: StateView };
  select(id: string): void;
}
interface HumanWin {
  __human: { seat: number; session: { state: StateView }; ui: UiView };
}

const unitOf = (a: Dict): string => String(a.actor_unit_id ?? a.unit_id ?? a.payload?.unit_id ?? a.payload?.actor_unit_id ?? '');

/** Screen point of board px (x, y), with the board scrolled into view. */
async function screenAt(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  return page.evaluate(([bx, by]: [number, number]) => {
    const svg = document.querySelector('#board svg') as SVGSVGElement;
    const at = (): DOMPoint => new DOMPoint(bx, by).matrixTransform(svg.getScreenCTM()!);
    let q = at();
    // a panel click scrolls the page to its button (on a phone the panel is under the board): bring the point back
    // into the viewport first, else a tap / drag there lands on nothing (Z1 play-test F1 / B4: the fight draft took
    // 0 moves, no Select button after tapping the unit)
    if (q.y < 0 || q.y > innerHeight || q.x < 0 || q.x > innerWidth) {
      document.querySelector('#board')?.scrollIntoView({ block: 'start' });
      q = at();
      if (q.y < 0 || q.y > innerHeight) {
        window.scrollBy(0, q.y - innerHeight / 2);
        q = at();
      }
    }
    return { x: q.x, y: q.y };
  }, [x, y] as [number, number]);
}

async function touch(page: Page): Promise<boolean> {
  return page.evaluate(() => 'ontouchstart' in window);
}

/** A real click (a tap on touch devices) at screen (x, y). */
async function press(page: Page, p: { x: number; y: number }): Promise<void> {
  if (await touch(page)) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
}

/** The unit's first alive on-board model, board px (null: not on the board). */
async function modelAt(page: Page, unitId: string): Promise<{ x: number; y: number } | null> {
  return page.evaluate((u: string) => {
    const st = (window as unknown as HumanWin).__human.session.state;
    const m = (st.units?.[u]?.models ?? []).find((q) => q.alive !== false && q.position);
    if (!m?.position) return null;
    // a staged model is drawn at its staged spot (STAGE_MODEL_MOVE before End This Unit's Move): tap / grab it there
    const moves = ((st as { phase_state?: { movement?: { active_moves?: Record<string, { completed?: boolean; staged_moves?: Array<{ model_id?: unknown; model_source_unit_id?: unknown; dest?: { x?: unknown; y?: unknown } }> }> } } }).phase_state?.movement?.active_moves ?? {});
    for (const [actor, md] of Object.entries(moves)) {
      if (md?.completed === true) continue;
      const sm = (md?.staged_moves ?? []).find((x) => String(x.model_id) === String(m.id) && String(x.model_source_unit_id ?? actor) === u);
      if (sm?.dest) return { x: Number(sm.dest.x), y: Number(sm.dest.y) };
    }
    return { x: Number(m.position.x), y: Number(m.position.y) };
  }, unitId);
}

/**
 * The press on a unit opens its unit_selected_to_* stratagem window (Movement, Shooting, Charge), and until it is answered
 * the room offers only the window's answers (Y3 / Z1 play-test: no BEGIN_ADVANCE, REMAIN_STATIONARY timed out, no
 * zero-move confirm): answer it the way the policy does when it moves the unit — decline (No stratagem).
 */
async function declineSelectWindow(page: Page): Promise<void> {
  const phase = await page.evaluate(() => Number((window as unknown as { __human: { session: { state: { meta?: { phase?: unknown } } } } }).__human.session.state.meta?.phase ?? -1));
  // Movement (unit_selected_to_move), Shooting (unit_selected_to_shoot: a readied Custodes unit's ka'tah window, Z4 W1 —
  // the policy's clone resolves it inside SELECT_SHOOTER and returns SHOOT, the room keeps waiting on the window, target
  // assignment and End Shooting are refused) and Charge
  if (phase !== 7 && phase !== 8 && phase !== 9) return;
  const sel = '#decline-window, .uk-prompt button:text-is("No stratagem")';
  const seen = await page.waitForSelector(sel, { state: 'visible', timeout: phase === 7 ? 700 : 500 }).then(() => true, () => false);
  if (!seen) return;
  if (await clickSel(page, sel)) await page.waitForTimeout(300);
}

/**
 * Wait for the board's token slides (Main._tween_token_to: 0.25-0.6 s after an action moved models) to end: a token is
 * drawn on its way until then, and a press at its new spot lands on whatever is under it (g27 human-game seq 259: the
 * Eliminators' Pile In tapped 0.6 s after their Heroic Intervention, mid-slide — "hit polygon.terrain-piece"). A player
 * presses the token where it is drawn.
 */
async function tokensSettled(page: Page): Promise<void> {
  await page.waitForFunction(() => [...document.querySelectorAll('#board svg g.token-slide animateTransform')].every((a) => {
    const svg = (a as SVGElement).ownerSVGElement;
    const end = parseFloat(a.getAttribute('begin') ?? '0') + parseFloat(a.getAttribute('dur') ?? '0');
    return !svg || svg.getCurrentTime() >= end;
  }), undefined, { timeout: 2000 }).catch(() => undefined);
}

/** Tap the unit's token (the board selects it); true when the board's selection is the unit. */
/** Why the last tapUnit did not select its unit: the element at the tap point, the selection after it (Z2 asked). */
let lastTapMiss = '';

export async function tapUnit(page: Page, unitId: string): Promise<boolean> {
  lastTapMiss = '';
  await page.evaluate(() => document.querySelector('#board svg')?.scrollIntoView({ block: 'center' }));
  await tokensSettled(page);
  const at = await modelAt(page, unitId);
  const pt = at ? await screenAt(page, at.x, at.y) : null;
  // what is under the tap point before the press (a token of another unit, a panel, an overlay ...)
  const hit = pt ? await page.evaluate(([x, y]: [number, number]) => {
    const e = document.elementFromPoint(x, y);
    if (!e) return 'nothing';
    const g = e.closest('[data-unit], [data-unit-id], [id]');
    return `${e.tagName.toLowerCase()}${e.getAttribute('class') ? `.${String(e.getAttribute('class')).split(/\s+/).join('.')}` : ''}${g ? ` in ${g.tagName.toLowerCase()}${g.id ? `#${g.id}` : ''}${g.getAttribute('data-unit') ? `[data-unit=${g.getAttribute('data-unit')}]` : ''}${g.getAttribute('data-unit-id') ? `[data-unit-id=${g.getAttribute('data-unit-id')}]` : ''}` : ''}`;
  }, [pt.x, pt.y] as [number, number]).catch(() => '?') : '';
  if (pt) await press(page, pt);
  const sel = await page.evaluate(() => (window as unknown as HumanWin).__human.ui.selected);
  if (sel !== unitId) lastTapMiss = at ? `tap at board (${at.x.toFixed(0)}, ${at.y.toFixed(0)}) = screen (${pt!.x.toFixed(0)}, ${pt!.y.toFixed(0)}) hit ${hit}; selected after: "${sel}"` : `no alive model with a position for ${unitId}; selected "${sel}"`;
  if (sel === unitId) {
    await declineSelectWindow(page);
    return true;
  }
  // off the board (reserves / embarked): the panel's select button for it
  const b = page.locator(`button[data-ui="select"][data-unit="${unitId}"], button[data-ui="place"][data-unit="${unitId}"]`).first();
  if (await b.count()) {
    await b.click({ timeout: 2000 }).catch(() => undefined);
    return (await page.evaluate(() => (window as unknown as HumanWin).__human.ui.selected)) === unitId;
  }
  return false;
}

/** Click the first enabled visible element matching `sel` (false: none). */
async function clickSel(page: Page, sel: string, modifiers: Array<'Control' | 'Shift'> = []): Promise<boolean> {
  const loc = page.locator(sel).filter({ visible: true });
  const n = await loc.count();
  for (let i = 0; i < n; i++) {
    const b = loc.nth(i);
    if (await b.isDisabled().catch(() => true)) continue;
    const ok = await b.click({ timeout: 2000, modifiers }).then(() => true, () => false);
    if (ok) return true;
  }
  return false;
}

/** Wait for the board's drag/placement ghost to be judged (data-valid "true" / "false"). */
async function ghostVerdict(page: Page, sel: string, ms = 1500): Promise<string> {
  await page.waitForFunction((s: string) => { const v = document.querySelector(s)?.getAttribute('data-valid'); return v === 'true' || v === 'false'; }, sel, { timeout: ms }).catch(() => undefined);
  // a direct read: a locator read waits Playwright's 30 s default when the ghost is gone. A charge stage ghost (models
  // already placed) says whether THIS drop places the carried model in data-drop-valid; its data-valid is the formation's
  return page.evaluate((s2: string) => { const g = document.querySelector(s2); return g?.getAttribute('data-drop-valid') ?? g?.getAttribute('data-valid') ?? ''; }, sel).catch(() => '');
}

/**
 * Drag the unit by (dx, dy) board px — pointer down on its model, move, read the board's live ghost; an illegal
 * spot is pulled back along the line (as a player watching the red ghost would), released where it turns legal.
 * Returns the fraction used (0: no legal spot; the drag is taken back to the start and released there).
 */
/**
 * The screen point of board (x, y), the mouse moved there, once no token is sliding and the press would land on
 * `unitId` (g70 fixed #514, Y2): the AI's Heroic Intervention moved Custodian Guard B and its Blade Champion just
 * before the Fight phase, the board slid their tokens (Main._tween_token_to, up to 0.6 s), and the runner's press on
 * Battlewagon Alpha came mid-slide: Blade Champion C's token, passing over it, took the press, the release clicked it,
 * the board selected Custodian Guard B and hid the pile-in panel, and the runner found no fight-draft button. A player
 * waits for the tokens to stop: wait while a slide runs or another unit's token is under the point (3 s at most).
 */
async function settledPoint(page: Page, x: number, y: number, unitId: string): Promise<{ x: number; y: number }> {
  let p = await screenAt(page, x, y);
  for (let i = 0; i < 20; i++) {
    await page.mouse.move(p.x, p.y);
    const under = await page.evaluate(([sx, sy]: number[]) => {
      const g = document.elementFromPoint(sx, sy)?.closest('g.unit');
      // a token slide still running (its SMIL clock: begun, not past its duration)
      const svg = document.querySelector('#board svg') as SVGSVGElement | null;
      const now = svg?.getCurrentTime?.() ?? 0;
      const sliding = [...document.querySelectorAll('#board g.token-slide > animateTransform')].some((el) => {
        try {
          const a = el as SVGAnimationElement;
          return now < a.getStartTime() + a.getSimpleDuration();
        } catch {
          return false;
        }
      });
      return { unit: g?.getAttribute('data-unit') ?? '', sliding };
    }, [p.x, p.y]);
    const st = await page.evaluate(() => (window as unknown as HumanWin).__human.session.state);
    // (F.actingUnit: an attached character acts through its bodyguard)
    const acting = (u: string): string => { const a = (st.units?.[u] as { attached_to?: unknown } | undefined)?.attached_to; return typeof a === 'string' && a !== '' ? a : u; };
    const own = under.unit === '' || under.unit === unitId || acting(under.unit) === acting(unitId);
    if (own && !under.sliding) return p;
    if (i === 0) process.stdout.write(`[active-human] the press for ${unitId} waits: ${own ? 'tokens still sliding' : `it would land on ${under.unit}`}${under.sliding ? ' (a move animation running)' : ''}\n`);
    await page.waitForTimeout(150);
    p = await screenAt(page, x, y);
  }
  return p;
}

async function dragUnit(page: Page, unitId: string, dx: number, dy: number, ghostSel = 'g.ghost', one: { x: number; y: number } | null = null, grab: { x: number; y: number } | null = null, whole = false): Promise<number> {
  await page.evaluate(() => document.querySelector('#board svg')?.scrollIntoView({ block: 'center' }));
  // one: grab that model with Shift held (the board's Shift-drag: only the grabbed model moves); grab: that model, no Shift (picked models)
  // whole: a Movement-phase move, where a plain drag carries ONE model (Godot's MovementController) and Shift-drag the whole unit
  await tokensSettled(page);
  const at = one ?? grab ?? (await modelAt(page, unitId));
  if (!at) return 0;
  const p0 = await settledPoint(page, at.x, at.y, unitId);
  if (one || whole) await page.keyboard.down('Shift');
  await page.mouse.down();
  if (one || whole) await page.keyboard.up('Shift');
  let used = 0;
  for (const f of [1, 0.9, 0.75, 0.6, 0.45, 0.3, 0.15]) {
    const p = await screenAt(page, at.x + dx * f, at.y + dy * f);
    await page.mouse.move(p.x, p.y, { steps: 6 });
    if ((await ghostVerdict(page, ghostSel)) === 'true') {
      used = f;
      break;
    }
  }
  if (used === 0) await page.mouse.move(p0.x, p0.y, { steps: 4 });
  await page.mouse.up();
  return used;
}

let lastModelDragWhy = '';

/**
 * The right button pressed while the left one carries a model (a chorded press: the board's #rrotStart) turns the
 * carried model by the pointer's angle round its centre `c` (board px); released, the drag goes on from there. The
 * pointer starts at c + off, so it ends at the angle off's + `turn`, at a 2" radius. The board logs the turn it took
 * ("Ended rotation of …: X°"): one correction pass if that is off by over 1°. Returns the pointer's new offset from c.
 */
async function chordTurn(page: Page, c: { x: number; y: number }, off: { x: number; y: number }, turn: number, said: string[]): Promise<{ x: number; y: number }> {
  let cur = off;
  let want = turn;
  for (let pass = 0; pass < 2; pass++) {
    const n0 = said.length;
    const a0 = Math.atan2(cur.y, cur.x);
    await page.mouse.down({ button: 'right' });
    const r = 80;
    const steps = 8;
    for (let i = 1; i <= steps; i++) {
      const a = a0 + (want * i) / steps;
      const rr = Math.hypot(cur.x, cur.y) + ((r - Math.hypot(cur.x, cur.y)) * i) / steps;
      const q = await screenAt(page, c.x + rr * Math.cos(a), c.y + rr * Math.sin(a));
      await page.mouse.move(q.x, q.y);
    }
    const end = { x: r * Math.cos(a0 + want), y: r * Math.sin(a0 + want) };
    await page.mouse.up({ button: 'right' });
    await page.waitForTimeout(60);
    cur = end;
    const m = said.slice(n0).join(' ').match(/Ended rotation of \S+: (-?[\d.]+)°/);
    if (!m) break;
    const got = (Number(m[1]) * Math.PI) / 180;
    const miss = Math.atan2(Math.sin(turn - got), Math.cos(turn - got));
    if (Math.abs(miss) < Math.PI / 180) break;
    want = miss;
  }
  return cur;
}
/**
 * One model dragged along `pts` (board px) from `from`: the pointer goes down on it (`shift`: the board's Shift-drag of
 * that model alone — a charge; a plain drag carries one model in the Movement phase, fb1e3813a), a SHIFT press at each
 * corner on the way (MovementController drop_drag_waypoint: the AI's TWO-LEG waypoints, `corners` true), released at the
 * last point. A refused last spot is pulled back along the last leg, as dragUnit does. Returns the fraction of the last
 * leg used (0: no legal spot; taken back to where it started and released there).
 */
async function dragModelPath(page: Page, from: { x: number; y: number }, pts: Array<{ x: number; y: number }>, opts: { shift?: boolean; corners?: boolean; ghostSel?: string; turn?: number; nudge?: boolean } = {}): Promise<number> {
  await page.evaluate(() => document.querySelector('#board svg')?.scrollIntoView({ block: 'center' }));
  // the board's own words during this drag (waypoint refusals, toasts): the gap's evidence when nothing is placed
  const said: string[] = [];
  const hear = (m: { text(): string }): void => {
    const t = m.text();
    if (/MovementController|toast/.test(t)) said.push(t.replace(/^\[board\]\s*/, ''));
  };
  page.on('console', hear);
  await tokensSettled(page);
  // a turn (radians) to give the carried model on the way (Godot's right-drag rotation, MovementController
  // rotating_model): the model is grabbed half an inch off its centre, so the chorded right press has a known angle
  const turn = opts.turn !== undefined && Math.abs(opts.turn) > 0.01 ? opts.turn : 0;
  let off = turn !== 0 ? { x: 20, y: 0 } : { x: 0, y: 0 };
  const p0 = await screenAt(page, from.x + off.x, from.y + off.y);
  await page.mouse.move(p0.x, p0.y);
  if (opts.shift) await page.keyboard.down('Shift');
  await page.mouse.down();
  if (opts.shift) await page.keyboard.up('Shift');
  let prev = from;
  for (const c of pts.slice(0, -1)) {
    const q = await screenAt(page, c.x + off.x, c.y + off.y);
    await page.mouse.move(q.x, q.y, { steps: 6 });
    if (opts.corners) {
      await page.keyboard.press('Shift');
      await page.waitForTimeout(120);
    }
    prev = c;
  }
  const last = pts[pts.length - 1];
  let used = 0;
  // fewer, quicker tries than dragUnit's: a unit of 6-11 models is dragged model by model inside perform's 30 s budget
  for (const f of [1, 0.75, 0.5, 0.25]) {
    const q = await screenAt(page, prev.x + (last.x - prev.x) * f + off.x, prev.y + (last.y - prev.y) * f + off.y);
    await page.mouse.move(q.x, q.y, { steps: 4 });
    if (f === 1 && turn !== 0) off = await chordTurn(page, { x: last.x, y: last.y }, off, turn, said);
    if ((await ghostVerdict(page, opts.ghostSel ?? 'g.ghost', 500)) === 'true') {
      used = f;
      break;
    }
    // the AI's own spot refused (a base another model now stands on, a phone's 15° turn short of the AI's facing:
    // cf_g01 phone fixed seq 564): a player nudges it beside that spot before pulling it back along the leg
    if (f === 1 && opts.nudge) {
      for (const r of [10, 20, 30]) {
        for (let k = 0; k < 8 && used === 0; k++) {
          const q2 = await screenAt(page, last.x + r * Math.cos((k * Math.PI) / 4) + off.x, last.y + r * Math.sin((k * Math.PI) / 4) + off.y);
          await page.mouse.move(q2.x, q2.y, { steps: 2 });
          if ((await ghostVerdict(page, opts.ghostSel ?? 'g.ghost', 300)) === 'true') used = 0.99;
        }
        if (used > 0) break;
      }
      if (used > 0) break;
    }
  }
  // why the last try was refused (the ghost's red reason; '' when no ghost came up at all): the gap's evidence
  lastModelDragWhy = used > 0 ? '' : await page.evaluate((s2: string) => { const g = document.querySelector(s2); return g ? `ghost ${g.getAttribute('data-valid') ?? '?'}${g.querySelector('.ghost-reason') ? `: ${g.querySelector('.ghost-reason')?.getAttribute('data-reason')}` : ''}` : 'no ghost'; }, opts.ghostSel ?? 'g.ghost').catch(() => 'unreadable');
  // W40K_DRAG_SHOTS=<dir>: a refused drag's last try, held, on screen (debugging the per-model replay)
  if (used === 0 && process.env.W40K_DRAG_SHOTS) {
    const q = await screenAt(page, last.x + off.x, last.y + off.y);
    await page.mouse.move(q.x, q.y, { steps: 4 });
    await page.screenshot({ path: `${process.env.W40K_DRAG_SHOTS}/drag-${Date.now()}-${Math.round(from.x)}-${Math.round(from.y)}.png` }).catch(() => undefined);
  }
  if (used === 0) {
    const q = await screenAt(page, from.x + off.x, from.y + off.y);
    await page.mouse.move(q.x, q.y, { steps: 4 });
  }
  await page.mouse.up();
  await page.waitForTimeout(150);
  page.off('console', hear);
  if (used === 0) lastModelDragWhy += ` [${pts.length} pt(s)${said.length ? `; board: ${said.slice(-3).join(' / ')}` : ''}]`;
  return used;
}

/**
 * A model's position on the human's board now (the page's session state; a model staged this move is at its staged
 * spot, as modelAt reads it) by its id in `unitId`, else null. A retried step's models may already stand at the AI's
 * spots (cf_g01 seq 564, phone: the first try staged 5 of 6, the retry grabbed the 6 empty start spots — "no ghost").
 */
async function liveModelPos(page: Page, unitId: string, mid: string): Promise<{ x: number; y: number; rot: number; round: boolean } | null> {
  return page.evaluate((o: { u: string; mid: string }) => {
    const st = (window as unknown as HumanWin).__human.session.state;
    const m = (st.units?.[o.u]?.models ?? []).find((q) => String((q as { id?: unknown }).id) === o.mid && q.alive !== false && q.position);
    if (!m?.position) return null;
    const round = String((m as { base_type?: unknown }).base_type ?? 'circular') === 'circular';
    const rot0 = Number((m as { rotation?: unknown }).rotation ?? 0) || 0;
    const moves = ((st as { phase_state?: { movement?: { active_moves?: Record<string, { completed?: boolean; staged_moves?: Array<{ model_id?: unknown; model_source_unit_id?: unknown; dest?: { x?: unknown; y?: unknown }; rotation?: unknown }> }> } } }).phase_state?.movement?.active_moves ?? {});
    for (const [actor, md] of Object.entries(moves)) {
      if (md?.completed === true) continue;
      const sm = (md?.staged_moves ?? []).filter((x) => String(x.model_id) === o.mid && String(x.model_source_unit_id ?? actor) === o.u).at(-1);
      if (sm?.dest) return { x: Number(sm.dest.x), y: Number(sm.dest.y), rot: Number.isFinite(Number(sm.rotation)) ? Number(sm.rotation) : rot0, round };
    }
    return { x: Number(m.position.x), y: Number(m.position.y), rot: rot0, round };
  }, { u: unitId, mid });
}

/** A model's position in `state` by its id ("m3") in `unitId` (the source unit of an attached character's model), else null. */
function modelPosById(state: StateView, unitId: string, mid: string): { x: number; y: number } | null {
  const m = (state.units?.[unitId]?.models ?? []).find((q) => String((q as { id?: unknown }).id) === mid && q.alive !== false);
  return m?.position ? { x: Number(m.position.x), y: Number(m.position.y) } : null;
}

/** Board px centroid of positions [{x,y}] | [[x,y]]. */
function centroid(ps: Array<unknown>): { x: number; y: number } | null {
  const pts = ps.map((p) => (Array.isArray(p) ? { x: Number(p[0]), y: Number(p[1]) } : { x: Number((p as Dict)?.x), y: Number((p as Dict)?.y) })).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (pts.length === 0) return null;
  return { x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length };
}

/** Mean displacement of the unit's models in `state` to `dest` (model id -> board px). */
function meanShift(state: StateView, unitId: string, dest: Map<string, { x: number; y: number }>): { dx: number; dy: number } | null {
  let n = 0;
  let dx = 0;
  let dy = 0;
  const models = state.units?.[unitId]?.models ?? [];
  models.forEach((m, i) => {
    const d = dest.get(String(m.id)) ?? dest.get(String(i));
    if (!d || !m.position) return;
    dx += d.x - Number(m.position.x);
    dy += d.y - Number(m.position.y);
    n += 1;
  });
  return n === 0 ? null : { dx: dx / n, dy: dy / n };
}

/** Set the unit up from reserves / deployment near board px `c`: the board's Place button, then pointer moves until the placement ghost is legal, then a click. */
/** Click a (visible, enabled) button; on the phone HUD first open the tab that holds it (Z3: controls / prompt). */
async function clickInTab(page: Page, sel: string, tab: 'controls' | 'prompt'): Promise<boolean> {
  if (await clickSel(page, sel)) return true;
  const t = page.locator(`[data-uk-hud-tab="${tab}"]`).filter({ visible: true });
  if ((await t.count()) === 0) return false;
  await t.first().click({ force: true }).catch(() => undefined);
  await page.waitForTimeout(150);
  return clickSel(page, sel);
}

/**
 * A reserves arrival / Rapid Ingress set-up by real clicks (Z3 z1-arrival-clicks README, "What the runner should click";
 * driver apps/game/e2e/z3-arrival-clicks.ts): the board sets an arrival up model by model (g.deploy-draft[data-arrival],
 * one click per model, #deploy-confirm), and a Rapid Ingress through the prompt card's own board move (its
 * button[data-uk-board], one board click until the card reads "Move is legal.", its Confirm move). null: the board
 * offers neither (an older board: the one-click ghost placement below).
 */
/** Start a reserves arrival on the board: the Rapid Ingress card's board button / #place-rapid-ingress, else the reserves tray's unit and its #reinforce place button. */
async function enterArrival(page: Page, unitId: string, rapid: boolean): Promise<boolean> {
  const card = '.uk-prompt[data-uk-dialog="RapidIngressDialog"]';
  let started = false;
  if (rapid) started = (await clickInTab(page, `${card} button[data-uk-board]`, 'prompt')) || (await clickInTab(page, '#place-rapid-ingress', 'controls'));
  if (!started && (await clickInTab(page, `#reserves button[data-unit="${unitId}"]`, 'controls'))) {
    started = (await clickInTab(page, '#reinforce #place-deep-strike', 'controls')) || (await clickInTab(page, '#reinforce #place-reserve', 'controls')) || (await clickInTab(page, '#reinforce #place-strategic-reserves', 'controls'));
  }
  return started;
}

/**
 * The whole unit down at the verdict-legal spot nearest `c`, searched over the whole board (BoardUI.placeAt: the
 * formation the board's placement preview judges), in a placement draft already open. Null: no draft open.
 */
async function placeAtNearestLegal(page: Page, c: { x: number; y: number }): Promise<{ ok: boolean; why: string } | null> {
  if (!(await page.evaluate(() => (window as unknown as HumanWin).__human.ui.deployDraft !== null))) return null;
  const at = await page.evaluate(([cx, cy]: [number, number]) => {
    const ui = (window as unknown as HumanWin).__human.ui;
    for (let r = 0; r <= 2400; r += r < 80 ? 20 : 80) {
      for (let k = 0; k < (r === 0 ? 1 : 16); k++) {
        const x = cx + Math.cos((k * Math.PI) / 8) * r;
        const y = cy + Math.sin((k * Math.PI) / 8) * r;
        if (x < 20 || y < 20 || x > 1740 || y > 2380) continue;
        try {
          if (ui.placementVerdict(x, y).valid) return { d: r, v: ui.placeAt(x, y) };
        } catch {
          // a spot the preview cannot judge
        }
      }
    }
    return null;
  }, [c.x, c.y] as [number, number]);
  if (at?.v.valid) return { ok: true, why: at.d === 0 ? '' : `set up at the nearest legal spot, ${(at.d / 40).toFixed(1)}" away` };
  await clickSel(page, 'button[data-ui="cancel-place"]');
  return { ok: false, why: at ? `placeAt refused: ${at.v.reason}` : 'no legal spot for the whole unit' };
}

/** Turn the deploy / arrival draft's ghost to `target` radians, in the board's 15° steps (data-ghost-rotation). */
async function turnDraftGhost(page: Page, target: number): Promise<void> {
  const cur = await page.evaluate(() => Number(document.querySelector('g.deploy-draft')?.getAttribute('data-ghost-rotation') ?? NaN));
  if (!Number.isFinite(cur)) return;
  const step = Math.PI / 12;
  const n = Math.round(Math.atan2(Math.sin(target - cur), Math.cos(target - cur)) / step);
  const onTouch = await touch(page);
  for (let i = 0; i < Math.abs(n); i++) {
    if (onTouch) await clickInTab(page, n > 0 ? '#deploy-rotate-right' : '#deploy-rotate-left', 'controls');
    else await page.keyboard.press(n > 0 ? 'e' : 'q');
    await page.waitForTimeout(60);
  }
}

async function arriveByClicks(page: Page, unitId: string, ai: Array<{ x: number; y: number }>, rapid: boolean, state: StateView | null = null, aiRot: number | null = null): Promise<{ ok: boolean; why: string } | null> {
  const card = '.uk-prompt[data-uk-dialog="RapidIngressDialog"]';
  if (!(await enterArrival(page, unitId, rapid))) return null;
  // a budget for the per-model attempts (the perform step times out at 30 s; on a phone 110 clicks took longer, cf_g01
  // seq 225): past it the caller falls back to the board's whole-unit placement
  const t0 = Date.now();
  const inBudget = (): boolean => Date.now() - t0 < 15000;
  await page.waitForTimeout(200);
  const draft = (): Promise<{ present: boolean; placed: number; total: number; legal: boolean }> =>
    page.evaluate((cs: string) => {
      const g = document.querySelector('#board svg g.deploy-draft[data-arrival="true"]') ?? document.querySelector('g.deploy-draft[data-arrival="true"]');
      const dm = document.querySelector('#deploy-models');
      return { present: !!g, placed: Number(g?.getAttribute('data-placed') ?? 0), total: Number(dm?.getAttribute('data-total') ?? -1), legal: /Move is legal\./.test(document.querySelector(cs)?.textContent ?? '') };
    }, card);
  // the AI's facing first (model_rotations: e.g. a row of 75x42 mm bike ovals turned 90°): turn the draft's ghost to the
  // nearest 15° step of it — Q / E on a desktop, the panel's ⟲ / ⟳ on a phone — before the first click; the next ghosts
  // keep the last placed model's facing (_initial_deploy_rotation_for). Else the AI's spots overlap neighbours at the
  // draft's default facing (cf_g01 seq 239, Warbikers D next to Warbikers C)
  if (aiRot !== null && Number.isFinite(aiRot)) await turnDraftGhost(page, aiRot);
  const d0 = await draft();
  const cardMove = rapid && (await page.locator(card).count()) > 0 && !d0.present;
  if (!d0.present && !cardMove) {
    // the board started a one-click placement instead (an older board): leave it, the caller's placement starts afresh
    await clickSel(page, 'button[data-ui="cancel-place"]');
    return null;
  }
  // spots: the AI's own model positions first, then, for each spot the whole-unit verdict calls legal, a line of models
  const alive = await page.evaluate((u: string) => ((window as unknown as HumanWin).__human.session.state.units?.[u]?.models ?? []).filter((m) => m.alive !== false).length, unitId);
  // the draft's own size (it includes the attached characters: Tankbustas + Big Mek is 7, not the unit's 6) when the
  // panel shows no counter
  const draftSize = await page.evaluate(() => {
    const d = (window as unknown as { __human: { ui: { deployDraft?: { positions?: unknown[] } | null } } }).__human.ui.deployDraft;
    return Array.isArray(d?.positions) ? d.positions.length : -1;
  }).catch(() => -1);
  const total = d0.total > 0 ? d0.total : draftSize > 0 ? draftSize : alive;
  const moreAt = await page.evaluate(([u, k]: [string, number]) => {
    const ui = (window as unknown as { __human: { ui: { placementVerdict(x: number, y: number): { valid: boolean } }; session: { state: { units?: { [id: string]: { models?: Array<{ base_mm?: unknown }> } | undefined } } } } }).__human;
    const ms = ui.session.state.units?.[u]?.models ?? [];
    const step = Math.max((Math.max(32, ...ms.map((m) => Number(m.base_mm ?? 32))) * 40) / 25.4, 32) + 10;
    const pts: Array<[number, number]> = [];
    const centres: Array<[number, number]> = [];
    const spots: Array<[number, number]> = [];
    for (let y = 60; y < 2400 && pts.length < 40 * k; y += 40) {
      for (let x = 60; x < 1700 && pts.length < 40 * k; x += 40) {
        let ok = false;
        try {
          ok = ui.ui.placementVerdict(x, y).valid;
        } catch {
          // a spot the preview cannot judge
        }
        // a compact block (rows of ceil(sqrt(k))): a line of 7 models with a 40 mm base spans more than 9" (coherency)
        const cols = Math.ceil(Math.sqrt(k));
        // spots at least 5" apart: the next block after a refused one is somewhere else, not one grid step over
        if (ok && centres.some(([cx, cy]) => Math.hypot(cx - x, cy - y) < 200)) ok = false;
        // (the board's own formation is judged legal there by the verdict itself: no corner check for it)
        if (ok && spots.length < 12 && !spots.some(([cx, cy]) => Math.hypot(cx - x, cy - y) < 200)) spots.push([x, y]);
        // the block reaches (cols - 1) / 2 steps out from its centre: its corners must be legal spots too, or its outer
        // models land in the 9" no-go discs / terrain and the per-model draft refuses them (cf_g01 seq 406: 2/6 placed)
        const ext = ((Math.ceil(Math.sqrt(k)) - 1) / 2) * step + step / 2;
        for (const [dx, dy] of [[-ext, -ext], [ext, -ext], [-ext, ext], [ext, ext]]) {
          if (!ok) break;
          try {
            ok = ui.ui.placementVerdict(x + dx, y + dy).valid;
          } catch {
            ok = false;
          }
        }
        if (ok) centres.push([x, y]);
        if (ok) for (let i = 0; i < k; i++) pts.push([x + ((i % cols) - (cols - 1) / 2) * step, y + (Math.floor(i / cols) - (Math.ceil(k / cols) - 1) / 2) * step]);
      }
    }
    return { pts, centres, spots };
  }, [unitId, total] as [string, number]);
  const more = moreAt.pts;
  const refusals = new Set<string>();
  // one attempt: click the spots in order until every model is down (the per-model draft) or the card reads legal
  const refusedWhy = async (): Promise<string> =>
    page.evaluate(() => String((window as unknown as { __human: { ui: { error?: unknown } } }).__human.ui.error ?? '') || (document.querySelector('[data-reason]')?.getAttribute('data-reason') ?? '')).catch(() => '');
  // one attempt. perModel (the AI's spots, the board's formation, a block: one point per model, in order): a refused click
  // does not advance the draft — the SAME model is next (Z2) — so retry that model (nudge 20 px, then E: rotate the ghost
  // 15°, as a player does) before giving up; never move on to the next model's point. Otherwise (a ring of candidate
  // points for the leftover models): click them in turn
  const attempt = async (cand: Array<[number, number]>, perModel = true): Promise<{ have: number; legal: boolean; tries: number }> => {
    let have = (await draft()).placed;
    let legal = false;
    let tries = 0;
    const click = async (x: number, y: number): Promise<boolean> => {
      tries++;
      await press(page, await screenAt(page, x, y));
      await page.waitForTimeout(150);
      const d = await draft();
      if (cardMove && d.legal) legal = true;
      if (d.placed > have) {
        have = d.placed;
        return true;
      }
      if (refusals.size < 6) {
        const why = await refusedWhy();
        if (why) refusals.add(why.slice(0, 160));
      }
      return false;
    };
    if (!perModel || cardMove) {
      for (let i = 0; i < cand.length && tries < 80; i++) {
        if (!cardMove && have >= total) break;
        await click(cand[i][0], cand[i][1]);
        if (legal) break;
      }
      return { have, legal, tries };
    }
    // (a small budget: perform has 30 s, and a phone tap is slow)
    const nudges: Array<[number, number]> = [[0, 0], [20, 0], [-20, 0]];
    while (have < total && tries < 60) {
      // (each per-model attempt starts from an empty draft: the point for the next model is cand[have])
      const i = have;
      if (i >= cand.length) break;
      const [x, y] = cand[i];
      let ok = false;
      for (let turn = 0; turn < 2 && !ok; turn++) {
        if (turn > 0) {
          await page.keyboard.press('e');
          await page.waitForTimeout(80);
        }
        for (const [dx, dy] of nudges) if (!ok) ok = await click(x + dx, y + dy);
      }
      if (!ok) break;
    }
    return { have, legal, tries };
  };
  let viaApi = false;
  let apiRefusal = '';
  // a click on Confirm Deploy the board refuses (out of coherency ...: Z2 b7138ac61 shows a red toast) leaves the unit
  // placing with its draft — then the confirm did not happen (Z2, g70 seq 101: the arrival never landed and the draft
  // stayed up into the Charge phase)
  const landed = async (): Promise<boolean> => {
    await page.waitForTimeout(300);
    return page.evaluate((u: string) => (window as unknown as HumanWin).__human.ui.placing !== u, unitId).catch(() => true);
  };
  const confirm = async (): Promise<boolean> => {
    if ((await clickInTab(page, '#deploy-confirm', 'controls')) || (await clickInTab(page, `${card} button:text-is("Confirm move")`, 'prompt'))) {
      if (await landed()) return true;
      apiRefusal = `Confirm clicked but the board kept the draft: ${await page.evaluate(() => (document.querySelector('.toast, .uk-toast, [data-ui="toast"], #board-error, .error')?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)).catch(() => '')}`;
      return false;
    }
    // every model is down but the panel has no Confirm Deploy at all (Z2 board: the #rapid-ingress panel shows "click to
    // set up" while the per-model arrival draft is active — the #reinforce panel has the controls; the game app's prompt
    // card has its own Confirm move): confirm through the method behind the missing button, reported as a board gap
    const d = await draft();
    if (cardMove || !d.present || d.placed < total || (await page.locator('#deploy-confirm').count()) > 0) return false;
    const v = await page.evaluate(() => (window as unknown as { __human: { ui: { confirmDeploy?(): { valid: boolean; reason?: string } } } }).__human.ui.confirmDeploy?.() ?? null).catch(() => null);
    viaApi = v?.valid === true;
    if (v !== null && !viaApi) apiRefusal = String(v.reason ?? 'refused');
    return viaApi;
  };
  const diag = (): Promise<string> =>
    page.evaluate((cs: string) => {
      const t = (q: string): string => (document.querySelector(q)?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
      const cb = document.querySelector('#deploy-confirm') as HTMLButtonElement | null;
      // the draft's own positions (model order as the board places them): what the coherency banner judged
      const dd = (window as unknown as { __human: { ui: { deployDraft?: { positions?: Array<{ x: number; y: number } | null>; unitIds?: unknown } | null } } }).__human.ui.deployDraft;
      const pos = (dd?.positions ?? []).map((p) => (p ? `${Math.round(p.x)},${Math.round(p.y)}` : '-')).join(' ');
      return `draft [${pos}]; confirm ${cb ? `${cb.disabled ? 'disabled' : 'enabled'}${cb.offsetParent === null ? ', hidden' : ''}` : 'absent'}; models "${t('#deploy-models')}"; banner "${t('#coherency-banner')}"; error "${t('.error, #board-error, [data-ui="error"]')}"; card "${t(cs).slice(0, 120)}"`;
    }, card);
  // the AI's own spots first; when they do not finish the set-up (or Confirm stays off), Reset and set the unit up as one
  // block at the first spot the whole-unit verdict calls legal (a coherent formation — mixing the AI's spots with spots
  // elsewhere breaks coherency, and Confirm then sends nothing)
  let r = ai.length > 0 ? await attempt(ai.map((q): [number, number] => [q.x, q.y])) : { have: 0, legal: false, tries: 0 };
  // the AI's positions can be fewer than the draft's models (an attached character: the AI's PLACE lists the unit's 6,
  // the board's draft has 7 with the Big Mek): the rest next to the AI's models (rings around them), keeping coherency
  // (also the Rapid Ingress card's move, per model since Z2 f4534911a: one tap per model until the card reads legal)
  if (ai.length > 0 && (cardMove ? !r.legal : r.have > 0 && r.have < total)) {
    const near: Array<[number, number]> = [];
    for (const rr of [60, 90, 120, 160]) for (const q of ai) for (let k = 0; k < 8; k++) near.push([q.x + Math.cos((k * Math.PI) / 4) * rr, q.y + Math.sin((k * Math.PI) / 4) * rr]);
    const r1 = await attempt(near, false);
    r = { have: r1.have, legal: r1.legal, tries: r.tries + r1.tries };
  }
  let usedAi = ai.length > 0 && (cardMove ? r.legal : r.have >= total);
  let done = usedAi && (await confirm());
  let notes = '';
  if (!done) {
    if (usedAi) notes = `the AI's spots: ${await diag()}; `;
    if ((await draft()).placed > 0) await clickInTab(page, '#deploy-reset', 'controls');
    usedAi = false;
    // the board's own arrival formation (setup.arrivalPositions: what its whole-unit verdict judged) at each legal spot,
    // clicked model by model — a player clicking where the board's formation preview shows the models
    if (state !== null) {
      for (let b = 0; b < moreAt.spots.length && b < 8 && !done && inBudget(); b++) {
        if ((await draft()).placed > 0) await clickInTab(page, '#deploy-reset', 'controls');
        const [cx, cy] = moreAt.spots[b];
        // the board's own spots to click (Z2 697caa2b3: BoardUI.arrivalFormation — the compact block at the ghost facing
        // its verdict judges); an older board: setup.arrivalPositions
        const fromUi = await page.evaluate(([x, y]: [number, number]) => {
          const ui = (window as unknown as { __human: { ui: { arrivalFormation?(x: number, y: number): Array<{ x: number; y: number }> } } }).__human.ui;
          return ui.arrivalFormation ? ui.arrivalFormation(x, y) : null;
        }, [cx, cy] as [number, number]).catch(() => null);
        const pos = fromUi ?? arrivalPositions(state as unknown as { [k: string]: unknown }, unitId, cx, cy);
        const r2 = await attempt(pos.map((q): [number, number] => [q.x, q.y]));
        r = { have: r2.have, legal: r2.legal, tries: r.tries + r2.tries };
        done = (cardMove ? r.legal : r.have >= total) && (await confirm());
      }
    }
    // one block at a time (`more` is k points per verdict-legal spot): a block that does not take every model, or whose
    // Confirm the board refuses, is Reset before the next one — mixing models of different blocks breaks coherency
    // (cf_g01 seq 586: 6 Warbikers down over three blocks, 3 out of coherency, Confirm refused)
    for (let b = 0; !done && b * total < more.length && b < 12 && inBudget(); b++) {
      if ((await draft()).placed > 0) await clickInTab(page, '#deploy-reset', 'controls');
      const r2 = await attempt(more.slice(b * total, (b + 1) * total));
      r = { have: r2.have, legal: r2.legal, tries: r.tries + r2.tries };
      done = (cardMove ? r.legal : r.have >= total) && (await confirm());
    }
  }
  if (!done) {
    const why = `${notes}${cardMove ? `the Rapid Ingress card's board move (${r.legal ? 'legal' : 'never legal'})` : `the arrival draft placed ${r.have}/${total}`} in ${r.tries} click(s), no Confirm sent — ${await diag()}${refusals.size ? `; refused clicks: ${[...refusals].join(' | ')}` : ''}${apiRefusal ? `; ui.confirmDeploy refused: ${apiRefusal.slice(0, 200)}` : ''}`;
    await clickSel(page, 'button[data-ui="cancel-place"]');
    return { ok: false, why };
  }
  if (viaApi) return { ok: true, why: `every model set up by clicks${usedAi ? ' at the AI\'s spots' : ` away from the AI's spots (${r.tries} click(s))`}, but the panel had no Confirm Deploy — confirmed with ui.confirmDeploy (board gap: the #rapid-ingress panel lacks the deploy controls)` };
  return { ok: true, why: usedAi ? '' : `set up by clicks away from the AI's spots (${r.tries} click(s)${cardMove ? ', the Rapid Ingress card\'s board move' : ''}${notes ? `; ${notes.replace(/; $/, '')}` : ''})` };
}

async function placeNear(page: Page, unitId: string, c: { x: number; y: number }): Promise<{ ok: boolean; why: string }> {
  if (!(await clickSel(page, `button[data-ui="place"][data-unit="${unitId}"], button[data-ui="select"][data-unit="${unitId}"]`))) return { ok: false, why: `no Place / select button for ${unitId}` };
  const placing = await page.evaluate(() => (window as unknown as HumanWin).__human.ui.placing);
  if (placing !== unitId && !(await clickSel(page, `button[data-ui="place"][data-unit="${unitId}"]`))) return { ok: false, why: `the board did not enter placing for ${unitId} (placing "${placing}")` };
  // deployment and reserves arrivals: the board sets a unit up model by model (Godot's DeploymentController). The AI's
  // set-up goes down whole, at the legal spot nearest its centroid (BoardUI.placeAt: the same formation the board's
  // placement preview judges), so the game goes on as recorded (the pointer placement below: a board without the draft)
  const whole = await placeAtNearestLegal(page, c);
  if (whole !== null) return whole;
  await page.evaluate(() => document.querySelector('#board svg')?.scrollIntoView({ block: 'center' }));
  const R = 40; // px per inch
  const spots: Array<[number, number]> = [[0, 0]];
  for (const r of [0.5, 1, 1.5, 2, 3, 4, 6]) for (let k = 0; k < 8; k++) spots.push([Math.cos((k * Math.PI) / 4) * r * R, Math.sin((k * Math.PI) / 4) * r * R]);
  let why = '';
  for (const [ox, oy] of spots) {
    const p = await screenAt(page, c.x + ox, c.y + oy);
    await page.mouse.move(p.x, p.y, { steps: 3 });
    const v = await ghostVerdict(page, 'g.ghost.placement', 1200);
    if (v === 'true') {
      await press(page, p);
      return { ok: true, why: '' };
    }
    if (why === '') why = `at the AI's spot: ghost ${v === '' ? 'not judged' : 'illegal'}${String(await page.evaluate(() => document.querySelector('g.ghost.placement .ghost-reason')?.getAttribute('data-reason') ?? '').catch(() => '')).replace(/^(.)/, ' — $1')}`;
  }
  // nothing legal near the AI's spot (it may use rules the board does not offer, e.g. Deep Strike for a unit in Strategic
  // Reserves): a player sets the unit up wherever the board's placement allows — the legal spot nearest the AI's, found
  // with the board's own placement preview (BoardUI.placementVerdict), then clicked
  const search = await page.evaluate(([cx, cy]: [number, number]) => {
    const ui = (window as unknown as { __human: { ui: { placing: string; placementVerdict(x: number, y: number): { valid: boolean; reason?: string } } } }).__human.ui;
    let best: { x: number; y: number; d: number } | null = null;
    let tried = 0;
    const reasons = new Map<string, number>();
    // every 1" grid point of the board (inside 0.5" of the edges), nearest the AI's spot first: the first legal one is the
    // nearest (a 2"-ring search with 16 directions missed every legal spot when the AI's spot sat in a crowded deployment zone)
    const pts: Array<{ x: number; y: number; d: number }> = [];
    for (let x = 20; x <= 1740; x += 40) for (let y = 20; y <= 2380; y += 40) pts.push({ x, y, d: Math.hypot(x - cx, y - cy) });
    pts.sort((a, b) => a.d - b.d);
    for (const p of pts) {
      if (best !== null) break;
      tried += 1;
      try {
        const v = ui.placementVerdict(p.x, p.y);
        if (v.valid) best = p;
        else {
          const k = String(v.reason ?? '').split(';')[0].replace(/Model m\d+/, 'Model').slice(0, 120);
          reasons.set(k, (reasons.get(k) ?? 0) + 1);
        }
      } catch (e) {
        // a spot the preview cannot judge
        const k = `threw: ${String(e).slice(0, 100)}`;
        reasons.set(k, (reasons.get(k) ?? 0) + 1);
      }
    }
    return { best, tried, placing: ui.placing, reasons: [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10) };
  }, [c.x, c.y] as [number, number]);
  const spot = search.best;
  if (spot === null) why += `; no legal spot found by the board's own placement preview either (${search.tried} spots, every 1" of the board, placing "${search.placing}"; ${search.reasons.map(([k, n]) => `${n}x ${k}`).join(' | ')})`;
  if (spot !== null) {
    const p = await screenAt(page, spot.x, spot.y);
    await page.mouse.move(p.x, p.y, { steps: 3 });
    if ((await ghostVerdict(page, 'g.ghost.placement', 1500)) === 'true') {
      await press(page, p);
      return { ok: true, why: `${why}; set up instead at the nearest legal spot, ${(spot.d / 40).toFixed(1)}" away` };
    }
  }
  await clickSel(page, 'button[data-ui="cancel-place"]');
  return { ok: false, why };
}

export interface Performed {
  /** the decision was expressed through the board (clicks / drags) */
  done: boolean;
  /** what was done, for the trace */
  what: string;
  /** a decision the board could not express: "<kind>: <detail>" (board gap) */
  gap?: string;
}

const MOVE_BEGIN = new Set(['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'BEGIN_FALL_BACK']);

/**
 * Perform the decision's first step through the board. Multi-action steps the board does in one gesture (a move:
 * BEGIN + STAGE_MODEL_MOVE… + CONFIRM_UNIT_MOVE is one drag) are taken together; everything else is one button.
 */
/**
 * `hint`: the engine's own description of the offer the AI's action matches (its button's label carries it), to
 * tell same-type buttons apart (DISCARD_SECONDARY of one card or another, ...).
 */
export async function perform(page: Page, d: Decision, state: StateView, hint = ''): Promise<Performed> {
  const a = d.actions[0];
  if (!a) return { done: false, what: `no decision (${d.outcome})` };
  const type = String(a.type);
  const unit = unitOf(a);
  const same = (b: Dict): boolean => unitOf(b) === unit;

  // Rapid Ingress as a player does it on the board (Z1 play-test, g70 R2 Movement: the board offers it as room-decision
  // buttons "Rapid Ingress: <unit>", which the per-unit USE_RAPID_INGRESS lookup missed, so the passive fallback took the
  // first unit and the policy kept asking for USE): a unit already chosen (the board's "#rapid-ingress" set-up panel is
  // up) -> set THAT unit up; else the room decision's button for the policy's unit (by unit id, else by its name)
  if (type === 'USE_RAPID_INGRESS') {
    const chosen = await page.evaluate(() => document.querySelector('#rapid-ingress')?.getAttribute('data-unit') ?? '');
    if (chosen) {
      const pl = (await arriveByClicks(page, chosen, [], true, state)) ?? (await placeNear(page, chosen, { x: 880, y: 1200 }));
      return pl.ok
        ? { done: true, what: `place ${chosen} (Rapid Ingress set-up${pl.why ? `, ${pl.why}` : ''})`, ...(unit !== chosen ? { gap: `rapid-ingress: the board set up ${chosen}, the policy wanted ${unit}` } : {}) }
        : { done: false, what: `place ${chosen}`, gap: `rapid-ingress placement: no legal spot for ${chosen} (${pl.why})` };
    }
    // the unit's name as the room decision lists it (several units can share a prefix: match it exactly — Z3)
    // (meta.display_name: "Lootas Gamma" — the name the card and the board list; meta.name is the datasheet's)
    const meta = (state.units?.[unit] as { meta?: { name?: unknown; display_name?: unknown } } | undefined)?.meta;
    const name = String(meta?.display_name ?? meta?.name ?? '');
    // the prompt card (RapidIngressDialog): one fieldset per unit, legend "[DS] <name>" / "[SR] <name>", its "Arrive (1 CP)"
    const groups = page.locator('.uk-prompt[data-uk-dialog="RapidIngressDialog"] fieldset.uk-opt-group');
    const legends = (await groups.locator('legend').allTextContents()).map((t) => t.trim().replace(/^\[(DS|SR)\]\s*/, ''));
    const gi = name === '' ? -1 : legends.indexOf(name);
    if (gi >= 0) {
      const tab = page.locator('[data-uk-hud-tab="prompt"]').filter({ visible: true });
      if ((await tab.count()) > 0) await tab.first().click({ force: true }).catch(() => undefined);
      if (await groups.nth(gi).locator('button', { hasText: /Arrive/ }).first().click({ timeout: 3000 }).then(() => true, () => false)) return { done: true, what: `USE_RAPID_INGRESS ${unit} (Rapid Ingress card: "${legends[gi]}" Arrive)` };
    }
    // the board's room-decision buttons "Rapid Ingress: <name>" (desktop)
    const btns = page.locator('.decision.room button[data-ui="room-decide"]');
    const n = await btns.count();
    for (let i = 0; i < n; i++) {
      const b = btns.nth(i);
      const t = String(await b.textContent()).trim();
      const id = (await b.getAttribute('data-unit')) ?? (await b.getAttribute('data-unit-id')) ?? '';
      if (/Rapid Ingress/i.test(t) && (id === unit || (id === '' && name !== '' && t.replace(/^Rapid Ingress:\s*/i, '') === name))) {
        await b.click();
        return { done: true, what: `USE_RAPID_INGRESS ${unit} (room decision "${t}")` };
      }
    }
  }

  // a unit's move: one drag (the board begins a normal move itself and STAGES the models on the drop), then the
  // MovementController's "End This Unit's Move" (#end-unit-move: CONFIRM_UNIT_MOVE) when the AI's step ends the move
  if (type === 'BEGIN_NORMAL_MOVE' || type === 'STAGE_MODEL_MOVE' || type === 'CONFIRM_UNIT_MOVE') {
    // each model's staged points in the AI's order ("<source unit>/<model id>": an attached character's model stages under
    // its own unit): a model staged twice went via a waypoint (TWO-LEG); a RESET_UNIT_MOVE discards what came before it
    // (Godot's retry after a refused straight line)
    const legs = new Map<string, { src: string; mid: string; pts: Array<{ x: number; y: number }>; rot?: number }>();
    for (const [bi, b] of d.actions.entries()) {
      if (!same(b)) break;
      // what the shadow engine refused never happened: a refused STAGE stages nothing, and after a refused CONFIRM (out of
      // coherency) the AI resets and stages again — replay the attempt it confirmed
      const no = d.refused?.[bi] === true;
      if (b.type === 'RESET_UNIT_MOVE' && !no) legs.clear();
      if (b.type === 'STAGE_MODEL_MOVE' && !no) {
        const p = b.payload ?? {};
        const dd = p.dest as unknown[] | Dict | undefined;
        const at = Array.isArray(dd) ? { x: Number(dd[0]), y: Number(dd[1]) } : { x: Number(dd?.x), y: Number(dd?.y) };
        const src = String(p.model_source_unit_id ?? unit);
        const mid = String(p.model_id);
        const k = `${src}/${mid}`;
        const leg = legs.get(k) ?? { src, mid, pts: [] };
        leg.pts.push(at);
        // the facing the AI stages it at (AIPlayer sends rotation 0.0; the engine checks the base at it, moves.ts)
        if (Number.isFinite(Number(p.rotation))) leg.rot = Number(p.rotation);
        legs.set(k, leg);
      }
      if (b.type === 'CONFIRM_UNIT_MOVE' && !no) break;
    }
    const dest = new Map<string, { x: number; y: number }>();
    for (const l of legs.values()) if (l.src === unit) dest.set(l.mid, l.pts[l.pts.length - 1]);
    const sh = meanShift(state, unit, dest);
    if (!(await tapUnit(page, unit))) return { done: false, what: `move ${unit}`, gap: `select-unit: ${unit} could not be selected by tapping its token` };
    // a move of no distance, or one too short for a drag to express (under 0.25": the board starts a drag after 6 screen
    // px; Godot's faithful retry after a refused straight line can stage 0.06" — cf_g01 seq 88, the Stompa): the board's
    // confirm / remain-stationary button
    const far = [...legs.values()].some((l) => {
      const o = modelPosById(state, l.src, l.mid);
      return o !== null && l.pts.some((q) => Math.hypot(q.x - o.x, q.y - o.y) >= 0.25 * 40);
    });
    // sh is null when only an attached character's models move (dest holds the bodyguard's only): not a zero move
    if (!far) {
      if (await clickSel(page, '#actions button[data-action-type="REMAIN_STATIONARY"]:not([disabled]), #unit-move #end-unit-move:not([disabled]), #actions button[data-action-type="CONFIRM_UNIT_MOVE"], #phase-actions button[data-action-type="CONFIRM_UNIT_MOVE"]')) return { done: true, what: `stationary ${unit}` };
      return { done: false, what: `move ${unit}`, gap: `zero-move: no button to confirm ${unit}'s move without moving` };
    }
    const ends = d.actions.some((b, bi) => same(b) && b.type === 'CONFIRM_UNIT_MOVE' && d.refused?.[bi] !== true);
    const endMove = async (): Promise<string> => {
      if (ends) await page.waitForSelector('#unit-move #end-unit-move:not([disabled])', { timeout: 3000 }).catch(() => undefined);
      const ended = ends && (await clickSel(page, '#unit-move #end-unit-move:not([disabled])'));
      return ended ? ", End This Unit's Move" : ends ? " (End This Unit's Move refused: left staged)" : '';
    };
    // every model moving by the same straight vector: the unit's one Shift-drag (the board stages them all on the drop)
    const vecs = [...legs.values()].flatMap((l) => {
      const o = modelPosById(state, l.src, l.mid);
      return o ? [{ n: l.pts.length, dx: l.pts[l.pts.length - 1].x - o.x, dy: l.pts[l.pts.length - 1].y - o.y }] : [];
    });
    const alive = (state.units?.[unit]?.models ?? []).filter((m) => m.alive !== false && m.position).length;
    const uniform = vecs.length >= alive && vecs.every((v) => v.n === 1 && Math.hypot(v.dx - vecs[0].dx, v.dy - vecs[0].dy) <= 2);
    // W40K_PER_MODEL=1: every move model by model (exercises the per-model replay and its carried turns)
    if (uniform && sh && !process.env.W40K_PER_MODEL) {
      const f = await dragUnit(page, unit, sh.dx, sh.dy, 'g.ghost', null, null, true);
      if (f > 0) return { done: true, what: `drag ${unit} (${(sh.dx / 40).toFixed(1)}", ${(sh.dy / 40).toFixed(1)}")${f < 1 ? ` ×${f}` : ''}${await endMove()}` };
    }
    const onTouch = await touch(page);
    // a phone turns the unit's non-round bases in place, 15° a tap (#unit-move's ⟲ / ⟳: no right button to turn a
    // carried model), toward the AI's facing before the drags: the nearest step to the facing most of them want
    let turnNote = '';
    if (onTouch) {
      const deltas: number[] = [];
      for (const l of legs.values()) {
        const lv = l.rot !== undefined ? await liveModelPos(page, l.src, l.mid) : null;
        if (lv && !lv.round) deltas.push(Math.atan2(Math.sin(l.rot! - lv.rot), Math.cos(l.rot! - lv.rot)));
      }
      const n = deltas.length ? Math.round(deltas.sort((x, y) => x - y)[Math.floor(deltas.length / 2)] / (Math.PI / 12)) : 0;
      if (n !== 0) {
        // on a phone the board's panel (#actions, #unit-move and its ⟲ / ⟳) is the HUD's Controls pane: open it when
        // another pane is showing (a plain click found no visible button: "turned 0° in place", cf_g01 #822 / #990)
        // and wait for the move's panel: BEGIN goes through the room, so #unit-move (and its turn buttons) comes a round
        // trip later (the taps fired at once found none: "turned 0° in place", cf_g01 #822 Warbikers D, Deffkoptas B)
        if (!(await page.locator('#unit-move').count()) && await clickInTab(page, `#actions button[data-action-type="BEGIN_NORMAL_MOVE"]:not([disabled])`, 'controls')) {
          await page.waitForSelector('#unit-move #rotate-left', { timeout: 5000 }).catch(() => undefined);
        }
        let taps = 0;
        for (let i = 0; i < Math.abs(n); i++) if (await clickInTab(page, n > 0 ? '#unit-move #rotate-right' : '#unit-move #rotate-left', 'controls')) taps++;
        if (taps === 0) {
          const why = await page.evaluate(() => {
            const vis = (e: Element | null): string => (e === null ? 'none' : (e as HTMLElement).offsetParent === null ? 'hidden' : 'visible');
            const um = document.querySelector('#unit-move');
            const begin = document.querySelector('#actions button[data-action-type="BEGIN_NORMAL_MOVE"]');
            return `#unit-move ${vis(um)} (pivot ${um?.getAttribute('data-pivot') ?? '-'}), #rotate-right ${vis(document.querySelector('#unit-move #rotate-right'))}, BEGIN ${vis(begin)}${begin?.hasAttribute('disabled') ? ' disabled' : ''}, tab ${document.querySelector('.uk-tab[aria-selected="true"]')?.getAttribute('data-uk-hud-tab') ?? '-'}, actions: ${[...document.querySelectorAll('#actions button[data-action-type]')].map((b) => b.getAttribute('data-action-type')).join(',')}`;
          }).catch((e: unknown) => String(e));
          process.stdout.write(`[active-human] ${unit}: no turn tap landed (${n} wanted): ${why}\n`);
        }
        turnNote = `, turned ${taps * 15 * Math.sign(n)}° in place`;
      }
    }
    // per model: each model's own drag (a plain drag carries one model, fb1e3813a) to its own destination, via its
    // waypoints (a SHIFT press at each corner), in the AI's order; a model blocked by one not moved yet gets a second try
    let left = [...legs.values()];
    let moved = 0;
    let partial = 0;
    const t0 = Date.now();
    const whys = new Map<string, string>();
    let turned = 0;
    for (let pass = 0; pass < 2 && left.length > 0; pass++) {
      const next: typeof left = [];
      for (const l of left) {
        // inside perform's 30 s: past 22 s the rest are left (reported as a gap), not timed out mid-drag
        if (Date.now() - t0 > 22000) {
          next.push(l);
          continue;
        }
        const lv = await liveModelPos(page, l.src, l.mid);
        const o = lv ?? modelPosById(state, l.src, l.mid);
        if (!o) continue;
        const last = l.pts[l.pts.length - 1];
        // the AI's turn of a non-round base: a desktop player's right-drag while carrying it (a phone has only the
        // 15° turn buttons, tapped before the drags: turnNote above)
        const turn = lv && !lv.round && l.rot !== undefined && !onTouch ? Math.atan2(Math.sin(l.rot - lv.rot), Math.cos(l.rot - lv.rot)) : 0;
        if (Math.hypot(last.x - o.x, last.y - o.y) < 2 && Math.abs(turn) < 0.02) continue;
        const f = await dragModelPath(page, o, l.pts, { corners: l.pts.length > 1, turn, nudge: true });
        if (f > 0) {
          moved++;
          if (turn !== 0) turned++;
          if (f < 1) partial++;
        } else {
          next.push(l);
          whys.set(l.mid, lastModelDragWhy);
        }
      }
      left = next;
    }
    if (turned > 0) turnNote += `, ${turned} turned while carried (right button)`;
    if (moved > 0 && left.length === 0) return { done: true, what: `drag ${unit} model by model (${moved}/${legs.size} model(s)${partial ? `, ${partial} short of the AI's spot` : ''}${turnNote})${await endMove()}` };
    return { done: false, what: `drag ${unit}`, gap: `move-drag: ${left.length} of ${legs.size} model(s) of ${unit} found no legal spot on the way to the AI's destination (per-model drags${turnNote}${moved ? `; ${moved} placed` : ''}; ${left.map((l) => `${l.mid}: ${whys.get(l.mid) ?? 'not tried (time)'}`).join('; ')})` };
  }
  if (MOVE_BEGIN.has(type)) {
    if (!(await tapUnit(page, unit))) return { done: false, what: type, gap: `select-unit: ${unit}${lastTapMiss ? ` (${lastTapMiss})` : ''}` };
    if (await clickSel(page, `#actions button[data-action-type="${type}"], button[data-action-type="${type}"][data-unit="${unit}"]`)) return { done: true, what: `${type} ${unit}` };
    const why = await aiRefusal(page, a);
    if (why !== null) return { done: false, what: type, gap: `ai-illegal-move: the AI's ${type} for ${unit} is refused by the engine on this state (${why}); played passively` };
    return { done: false, what: type, gap: `button: no ${type} button for ${unit}` };
  }

  // a disembark (MovementController -> DisembarkController): the unit's "Click to Disembark" row (DISEMBARK_UNIT), then
  // the board places it model by model (one click per model, at the AI's spots), then the host's Confirm sends
  // CONFIRM_DISEMBARK with the placed positions (the AI sends CONFIRM_DISEMBARK straight away, as AIPlayer does)
  if (type === 'CONFIRM_DISEMBARK' && unit) {
    const pts = (((a.payload?.positions ?? a.positions ?? []) as unknown[]) ?? []).flatMap((q) => (q !== null && typeof q === 'object' && Number.isFinite(Number((q as Dict).x)) ? [{ x: Number((q as Dict).x), y: Number((q as Dict).y) }] : []));
    const placing = async (): Promise<boolean> => (await page.locator('#host-disembark-confirm').count()) > 0;
    if (!(await placing())) await clickSel(page, `#move-units button[data-ui="select"][data-unit="${unit}"]`);
    if (!(await placing())) await clickSel(page, `button[data-action-type="DISEMBARK_UNIT"][data-unit="${unit}"], button[data-action-type="DISEMBARK_UNIT"]`);
    await page.locator('#host-disembark-confirm').waitFor({ state: 'attached', timeout: 3000 }).catch(() => undefined);
    if (!(await placing())) return { done: false, what: type, gap: `disembark: no disembark placement for ${unit} (the Click to Disembark row / DISEMBARK_UNIT did not start it)` };
    const placed = (): Promise<number> => page.evaluate(() => Number(document.querySelector('g.deploy-draft[data-disembark="true"]')?.getAttribute('data-placed') ?? 0));
    for (const p of pts) {
      const before = await placed();
      await press(page, await screenAt(page, p.x, p.y));
      await page.waitForTimeout(120);
      if ((await placed()) === before) break; // a spot the board refuses: stop (the verdict below says why)
    }
    const v = await page.evaluate(() => ({ valid: document.getElementById('host-move-verdict')?.dataset.valid === 'true', text: (document.getElementById('host-move-verdict')?.textContent ?? '').trim() }));
    if (v.valid && (await clickSel(page, '#host-disembark-confirm'))) {
      await page.waitForFunction((u: string) => (window as unknown as HumanWin).__human.session.state.units?.[u] && !((window as unknown as { __human: { session: { state: { units: { [k: string]: { embarked_in?: unknown } } } } } }).__human.session.state.units[u].embarked_in), unit, { timeout: 5000 }).catch(() => undefined);
      return { done: true, what: `disembark ${unit} (${pts.length} model(s) placed at the AI's spots)` };
    }
    await clickSel(page, '#host-disembark-cancel');
    const why = await aiRefusal(page, a);
    if (why !== null) return { done: false, what: type, gap: `ai-illegal-move: the AI's ${type} for ${unit} is refused by the engine on this state (${why}); played passively` };
    return { done: false, what: type, gap: `disembark: the board's placement of ${unit} at the AI's spots is not legal (${await placed()}/${pts.length} placed; ${v.text})` };
  }

  // set-up: deployment, reserves arrival, Rapid Ingress — the Place button, then a click on the board
  if (type === 'DEPLOY_UNIT' || type === 'PLACE_REINFORCEMENT' || type === 'PLACE_RAPID_INGRESS_REINFORCEMENT') {
    const p = a.payload ?? {};
    const c0 = centroid((a.model_positions ?? p.model_positions ?? p.positions ?? a.positions ?? []) as unknown[]);
    // the AI planned no positions (its set-up search found none: cf_g01 seq 548, a Rapid Ingress with model_positions
    // all null — AIPlayer would have its placement refused and leave the unit in reserves, but a human seat owes the
    // set-up): a player sets the unit up wherever the board allows, from the board's centre
    const c = c0 ?? { x: 880, y: 1200 };
    // an arrival on a board that sets arrivals up model by model: real clicks per model (Z3); else the one-click placement
    const pts = (qs: unknown[]): Array<{ x: number; y: number }> => qs.flatMap((q) => (q !== null && typeof q === 'object' && Number.isFinite(Number((q as Dict).x)) ? [{ x: Number((q as Dict).x), y: Number((q as Dict).y) }] : []));
    // ... then its attached characters' (the draft places them after the bodyguard): character_model_positions, which
    // human-game fills with the engine's own auto-placement when the AI left them out (Godot's AI sends none; g70 #131)
    const cmp = (a.character_model_positions ?? p.character_model_positions ?? {}) as { [cid: string]: unknown[] };
    const aiPts = [...pts((a.model_positions ?? p.model_positions ?? []) as unknown[]), ...Object.values(cmp).flatMap((qs) => pts(qs ?? []))];
    // the AI's facing (its model_rotations: one per model; the draft turns the ghost, so the first one stands for the set-up)
    const aiRots = ((a.model_rotations ?? p.model_rotations ?? []) as unknown[]).map(Number).filter(Number.isFinite);
    let pl = (type !== 'DEPLOY_UNIT' ? await arriveByClicks(page, unit, aiPts, type === 'PLACE_RAPID_INGRESS_REINFORCEMENT', state, aiRots.length ? aiRots[0] : null) : null) ?? (await placeNear(page, unit, c));
    // the per-model arrival found no set-up the board confirms (cf_g01 seq 319 on 82d53a16e: the AI's Deffkoptas row is
    // out of coherency, and no compact block near it fit): the board's whole-unit placement at the nearest legal spot
    // anywhere on the board, as the deployment path does — else, in the faithful profile, a used Rapid Ingress has no
    // way back (GODOT DEFECT Y3-5) and the game deadlocks on the runner, not on the board
    if (!pl.ok && type !== 'DEPLOY_UNIT' && (await enterArrival(page, unit, type === 'PLACE_RAPID_INGRESS_REINFORCEMENT'))) {
      const whole = await placeAtNearestLegal(page, c);
      if (whole?.ok) pl = { ok: true, why: `the per-model arrival found no set-up (${pl.why.slice(0, 300)}); the whole unit set up with the board's placement${whole.why ? `, ${whole.why}` : ''}` };
      else if (whole !== null) pl = { ok: false, why: `${pl.why}; whole-unit placement: ${whole.why}` };
    }
    if (c0 === null) {
      if (pl.ok) return { done: true, what: `place ${unit} (the AI planned no positions; ${pl.why || 'at the board centre'})`, gap: `placement: the AI's ${type} for ${unit} has no positions; set up where the board allows` };
      return { done: false, what: type, gap: `placement: no positions in ${JSON.stringify(a).slice(0, 200)}, and no legal spot on the board (${pl.why})` };
    }
    // set up elsewhere than the AI chose: done, but the AI's own choice was a gap
    if (pl.ok && pl.why !== '') return { done: true, what: `place ${unit} (${pl.why})`, gap: `placement: the AI's set-up of ${unit} is not one the board offers (${pl.why})` };
    if (pl.ok) return { done: true, what: `place ${unit} at (${(c.x / 40).toFixed(1)}", ${(c.y / 40).toFixed(1)}")` };
    return { done: false, what: `place ${unit}`, gap: `placement: no legal spot within 6" of the AI's centroid for ${unit} (${pl.why})` };
  }

  // a charge whose move the unit cannot (or will not) make: the board's Skip Charge (Z2 3743eb96c: #skip-charge in the
  // selected charger's snap row, a board button rather than a [data-action-type] one)
  if (type === 'SKIP_CHARGE' && unit) {
    if ((await page.locator('#skip-charge').count()) === 0) await tapUnit(page, unit);
    if (await clickSel(page, '#skip-charge, button[data-ui="skip-charge"]')) return { done: true, what: `SKIP_CHARGE ${unit} (Skip Charge)` };
    // no per-unit Skip (Godot shows none for a unit with no target in 12"; Y5 B2): when the policy charges with no unit
    // this step, the player's End Charge Phase skips every remaining one
    if (!d.actions.some((x) => x.type === 'DECLARE_CHARGE') && (await clickSel(page, 'button[data-action-type="END_CHARGE"]'))) return { done: true, what: `SKIP_CHARGE ${unit} (End Charge Phase: no Skip Charge for it, no charge declared)` };
  }

  // charge: toggle each target, declare
  if (type === 'DECLARE_CHARGE') {
    if (!(await tapUnit(page, unit))) return { done: false, what: type, gap: `select-unit: ${unit}${lastTapMiss ? ` (${lastTapMiss})` : ''}` };
    const targets = ((a.payload?.target_unit_ids ?? []) as unknown[]).map(String);
    // Z2 row 35 (Godot ChargeController): a plain click picks one target alone; Ctrl+click adds the others
    for (const [i, t] of targets.entries()) if (!(await clickSel(page, `#charge-targets button[data-ui="charge-target"][data-target="${t}"]:not(.on)`, i > 0 ? ['Control'] : []))) {
      const on = await page.locator(`#charge-targets button[data-target="${t}"].on`).count();
      if (!on) return { done: false, what: type, gap: `charge-target: ${t} is not offered as a charge target of ${unit}` };
    }
    if (await clickSel(page, '#declare-charge')) return { done: true, what: `charge ${unit} -> ${targets.join(',')}` };
    return { done: false, what: type, gap: `declare-charge: the button stayed disabled for ${unit}` };
  }
  if (type === 'APPLY_CHARGE_MOVE' || type === 'APPLY_HEROIC_INTERVENTION_MOVE') {
    // the AI's own move first: one the engine refuses on this state (a charge out of coherency in a faithful game: AI2-C1 /
    // AI2-CHARGE-VALIDATE) is the AI's gap, not the board's
    const aiVerdict = await page.evaluate((act: unknown) => {
      const sess = (window as unknown as { __human: { session: { validate(a: unknown): { valid: boolean; errors?: string[]; reason?: string } } } }).__human.session;
      const v = sess.validate(act);
      return { valid: v.valid, why: (v.errors ?? []).join('; ') || String(v.reason ?? '') };
    }, a as unknown).catch(() => ({ valid: true, why: '' }));
    if (!aiVerdict.valid) return { done: false, what: type, gap: `ai-illegal-move: the AI's ${type} for ${unit} is refused by the engine on this state (${aiVerdict.why}); played passively` };
    // the Heroic Intervention panel's own select button, else a tap on the unit
    if (!(type === 'APPLY_HEROIC_INTERVENTION_MOVE' && (await clickSel(page, `#hi-move button[data-ui="select"][data-unit="${unit}"]`))) && !(await tapUnit(page, unit))) return { done: false, what: type, gap: `select-unit: ${unit}${lastTapMiss ? ` (${lastTapMiss})` : ''}` };
    // the staged charge (Z2 79a0f60eb, ChargeController): Snap / a drop place the models, Confirm Charge Moves makes the move
    if (type === 'APPLY_CHARGE_MOVE' && (await clickSel(page, '#snap-to-contact')) && (await clickSel(page, '#confirm-charge'))) return { done: true, what: `snap-to-contact + confirm ${unit}` };
    if (type === 'APPLY_CHARGE_MOVE') await clickSel(page, '#undo-charge-model');
    const paths = (a.payload?.per_model_paths ?? {}) as Dict;
    const dest = new Map<string, { x: number; y: number }>();
    for (const [k, path] of Object.entries(paths)) {
      const last = (path as unknown[]).at(-1) as unknown;
      const c = centroid([last]);
      if (c) dest.set(k, c);
    }
    const sh = meanShift(state, unit, dest);
    const what = type === 'APPLY_CHARGE_MOVE' ? 'charge' : 'heroic-intervention';
    // the HI counter-charge is staged too (Z2 row 48): a drop places the models, Confirm Charge Moves sends the move
    if (Object.keys(paths).length <= 1 && sh && (await dragUnit(page, unit, sh.dx, sh.dy)) > 0 && (await clickSel(page, '#confirm-charge'))) return { done: true, what: `${what}-drag (+ confirm) ${unit}` };
    // per model (ChargeController: Shift-drag one model; each hop of its path is a drag from where it was placed, row 47),
    // then Confirm Charge Moves. The live drag ghost, not the staged placements' group (g.ghost.charge-stage: invalid
    // until every model is down)
    let placed = 0;
    for (const [, raw] of Object.entries(paths)) {
      const pts = (raw as unknown[]).map((q) => centroid([q])).filter((q): q is { x: number; y: number } => q !== null);
      // each hop starts where the last one left the model (a refused hop: the model stays, its later hops are not tried)
      let at = pts[0];
      for (let i = 1; i < pts.length; i++) {
        // the live drag ghost; once a model is placed, the stage ghost's verdict for this drop (data-drop-valid)
        const f = await dragModelPath(page, at, [pts[i]], { shift: true, ghostSel: 'g.ghost:not(.charge-stage), g.ghost.charge-stage[data-drop-valid]' });
        if (f === 0) break;
        at = { x: at.x + (pts[i].x - at.x) * f, y: at.y + (pts[i].y - at.y) * f };
        if (i === pts.length - 1) placed++;
      }
    }
    if (placed > 0 && (await page.waitForSelector('#confirm-charge:not([disabled])', { timeout: 3000 }).then(() => true, () => false)) && (await clickSel(page, '#confirm-charge'))) {
      return { done: true, what: `${what} model by model (${placed}/${Object.keys(paths).length}) + confirm ${unit}` };
    }
    return { done: false, what: type, gap: `${type === 'APPLY_CHARGE_MOVE' ? 'charge-move: neither Snap to Contact nor a drag' : 'hi-move: no drag'} set ${unit}'s move (per-model drags: ${placed}/${Object.keys(paths).length} placed)` };
  }

  if (type === 'PILE_IN' || type === 'CONSOLIDATE') {
    // the AI's own move first: one the engine refuses on this state is the AI's gap, not the board's (Z2 on cf_g01 seq
    // 846: Deffkoptas' 42x75 mm ovals at the AI's points overlap each other and a wall; no player could draft it either)
    const aiVerdict = await page.evaluate((act: unknown) => {
      const sess = (window as unknown as { __human: { session: { validate(a: unknown): { valid: boolean; errors?: string[]; reason?: string } } } }).__human.session;
      const v = sess.validate(act);
      return { valid: v.valid, why: (v.errors ?? []).join('; ') || String(v.reason ?? '') };
    }, a as unknown).catch(() => ({ valid: true, why: '' }));
    if (!aiVerdict.valid) return { done: false, what: type, gap: `ai-illegal-move: the AI's ${type} for ${unit} is refused by the engine on this state (${aiVerdict.why}); played passively` };
    if (!(await tapUnit(page, unit))) return { done: false, what: type, gap: `select-unit: ${unit}${lastTapMiss ? ` (${lastTapMiss})` : ''}` };
    const mv = (a.movements ?? a.payload?.movements ?? {}) as Dict;
    const dest = new Map<string, { x: number; y: number }>();
    // "<n>": the unit's model n; "<UNIT>:<n>": model n of a character attached to it (Godot's pile-in keys for the group)
    const attachedMoves = new Map<string, { x: number; y: number }>();
    for (const [k, v] of Object.entries(mv)) (k.includes(':') ? attachedMoves : dest).set(k, { x: Number((v as Dict).x), y: Number((v as Dict).y) });
    const sh = meanShift(state, unit, dest);
    // the models the AI actually moves (> 2 px): exactly one of several -> the board's Shift-drag of that model
    const models = state.units?.[unit]?.models ?? [];
    const modelOf = (k: string): (typeof models)[number] | undefined => {
      if (!k.includes(':')) return models[Number(k)];
      const [uid, i] = [k.slice(0, k.lastIndexOf(':')), Number(k.slice(k.lastIndexOf(':') + 1))];
      return state.units?.[uid]?.models?.[i];
    };
    const moving = [...dest, ...attachedMoves].flatMap(([k, d]) => {
      const m = modelOf(k);
      return m?.position !== undefined && m.alive !== false && Math.hypot(d.x - Number(m.position.x), d.y - Number(m.position.y)) > 2 ? [{ m, d }] : [];
    });
    const alive = models.filter((m) => m.alive !== false && m.position).length + [...attachedMoves.keys()].filter((k) => { const m = modelOf(k); return m?.alive !== false && m?.position; }).length;
    const vec = (x: (typeof moving)[number]): { dx: number; dy: number } => ({ dx: x.d.x - Number(x.m.position!.x), dy: x.d.y - Number(x.m.position!.y) });
    const uniform = moving.length === alive && moving.every((x) => Math.hypot(vec(x).dx - vec(moving[0]).dx, vec(x).dy - vec(moving[0]).dy) <= 2);
    const onTouch = await touch(page);
    if (moving.length === 0) {
      if (await clickSel(page, `button[data-action-type="${type}"], button[data-action-type="SKIP_${type}"]`)) return { done: true, what: `${type} ${unit} (no move)` };
    }
    // a uniform move (also: the unit's one alive model) is a whole-unit drag; when the board refuses it (g70 R5 seq 642:
    // the drag's straight line meets no legal end) the per-model draft below gets the AI's own end points
    if (moving.length > 0 && uniform && sh && (await dragUnit(page, unit, sh.dx, sh.dy)) > 0) return { done: true, what: `${type} drag ${unit}` };
    // (a short wait, not one read: the panel re-renders after the drag above was let go)
    if (moving.length > 0 && (await page.waitForSelector('#fight-draft-start', { timeout: 1500 }).then(() => true, () => false))) {
      // the board's per-model fight draft (Z2 3022349c): each moving model to its own end point, then ONE PILE_IN / CONSOLIDATE
      await clickSel(page, '#fight-draft-start');
      let placed = 0;
      // (read without waiting: the panel may be gone, and a locator read would wait Playwright's 30 s default)
      const draftMoved = async (): Promise<number> => page.evaluate(() => Number(document.getElementById('fight-draft')?.dataset.moved ?? 0));
      // the front model first (along the mean move, as the board's own unit moves order them), then a second pass for any
      // model an intermediate overlap refused
      const mean = moving.reduce((acc, x) => ({ dx: acc.dx + vec(x).dx, dy: acc.dy + vec(x).dy }), { dx: 0, dy: 0 });
      const order = [...moving].sort((p, q) => (Number(q.m.position!.x) * mean.dx + Number(q.m.position!.y) * mean.dy) - (Number(p.m.position!.x) * mean.dx + Number(p.m.position!.y) * mean.dy));
      const queue = [...order, ...order];
      const done = new Set<unknown>();
      for (const x of queue) {
        if (done.has(x)) continue;
        const from = { x: Number(x.m.position!.x), y: Number(x.m.position!.y) };
        const v = vec(x);
        const before = await draftMoved();
        if (onTouch) {
          // touch: Pick models, tap the model, Pick models again (disarm), then drag it (only the picked models move)
          await clickSel(page, '#pick-models');
          await press(page, await screenAt(page, from.x, from.y));
          await clickSel(page, '#pick-models');
        }
        // a plain drag to the AI's point: in the fight draft it moves the one model pressed (FightController's per-model
        // drag; Shift would move the whole unit); the draft panel judges it (data-moved / data-valid)
        const p0 = await screenAt(page, from.x, from.y);
        const p1 = await screenAt(page, from.x + v.dx, from.y + v.dy);
        await page.mouse.move(p0.x, p0.y);
        await page.mouse.down();
        await page.mouse.move(p1.x, p1.y, { steps: 8 });
        await page.mouse.up();
        await page.waitForTimeout(200);
        if ((await draftMoved()) > before) {
          placed += 1;
          done.add(x);
        }
        if (onTouch) {
          // un-pick it (Pick models, tap its token again — the token stays at the start, the draft is a ghost — Pick
          // models): picks stay, and the next drag would move it again
          await clickSel(page, '#pick-models');
          await press(page, await screenAt(page, from.x, from.y));
          await clickSel(page, '#pick-models');
        }
      }
      if (placed > 0 && (await clickSel(page, '#fight-draft-confirm:not([disabled])'))) return { done: true, what: `${type} draft ${unit}: ${placed}/${moving.length} model(s)` };
      // a dragged model cannot land on the AI's point (Z2: the pile-in magnetic snap, Godot FightController
      // _maybe_snap_to_b2b, pulls a drop within 0.6" of an enemy into contact — Godot's human cannot drop there either):
      // load the AI's whole move into the draft, the PileInDialog "Auto Pile In" path (FightController
      // _load_ai_fight_movements_into_preview; BoardUI.loadMoveDraft, Z2 eff6ab3d6), then confirm through the panel.
      // Not a pointer move: reported as such in `what`. A board without loadMoveDraft keeps the gap below.
      const auto = await page.evaluate((draft: { [k: string]: { x: number; y: number } }) => {
        const ui = (window as unknown as { __human: { ui: { loadMoveDraft?(d: unknown): { valid: boolean; errors: string[] } } } }).__human.ui;
        return ui.loadMoveDraft ? ui.loadMoveDraft(draft) : null;
      }, Object.fromEntries([...dest, ...attachedMoves])).catch(() => null);
      if (auto?.valid && (await clickSel(page, '#fight-draft-confirm:not([disabled])'))) return { done: true, what: `${type} auto draft ${unit}: the AI's move loaded (loadMoveDraft, the Auto Pile In path; the drags placed ${placed}/${moving.length})` };
      const autoNote = auto === null ? '' : `; auto draft (loadMoveDraft): ${auto.valid ? 'valid but no enabled confirm' : `refused: ${auto.errors.join('; ')}`}`;
      const why = await page.evaluate(() => {
        const fd = document.getElementById('fight-draft') as HTMLElement | null;
        const reason = document.querySelector('.ghost-reason')?.getAttribute('data-reason') ?? document.querySelector('.ghost-reason')?.textContent ?? '';
        return `draft ${fd ? JSON.stringify({ ...fd.dataset }) : 'panel absent'}${reason ? `, ghost: ${reason}` : ''}`;
      }).catch(() => '');
      // the AI's end point vs the board's drafted point per model (px; Z2: drop quantisation vs the draft shifting a model)
      const drafted = await page.evaluate(() => (window as unknown as { __human: { ui: { draft(): { [id: string]: { x: number; y: number } } | null } } }).__human.ui.draft()).catch(() => null);
      const pts = moving.map((x) => {
        const id = String(x.m.id ?? '');
        // the board's draft is keyed like the action's movements ("<n>" = the unit's model n)
        const dr = drafted?.[String(models.indexOf(x.m))] ?? drafted?.[id] ?? null;
        return `${id}: AI (${x.d.x.toFixed(1)}, ${x.d.y.toFixed(1)}) draft ${dr ? `(${Number(dr.x).toFixed(1)}, ${Number(dr.y).toFixed(1)}) Δ${Math.hypot(Number(dr.x) - x.d.x, Number(dr.y) - x.d.y).toFixed(1)}px` : 'none'}`;
      });
      await clickSel(page, '#fight-draft-cancel');
      return { done: false, what: type, gap: `${type.toLowerCase()}: the fight draft took ${placed}/${moving.length} model move(s) for ${unit} (${why}; end points ${pts.join('; ')}${autoNote})` };
    } else if (moving.length === 1 && !onTouch) {
      const { m, d } = moving[0];
      const from = { x: Number(m.position!.x), y: Number(m.position!.y) };
      if ((await dragUnit(page, unit, d.x - from.x, d.y - from.y, 'g.ghost', from)) > 0) return { done: true, what: `${type} shift-drag ${unit} model ${String(m.id)}` };
    } else if (sh && (await dragUnit(page, unit, sh.dx, sh.dy)) > 0) return { done: true, what: `${type} drag ${unit} (mean)` };
    return { done: false, what: type, gap: `${type.toLowerCase()}: could not express ${unit}'s ${type}` };
  }

  // fight: target, then weapon
  if (type === 'ASSIGN_ATTACKS') {
    const tgt = String(a.target_id ?? a.payload?.target_id ?? '');
    const w = String(a.weapon_id ?? a.payload?.weapon_id ?? '');
    // the board's AttackAssignmentDialog (Godot's dialog, board/attack-dialog.ts; it replaces #fight-targets / #weapons
    // while the fighter's attacks are being assigned): the AI's target, its weapon in each section, then Fight! — one
    // BATCH_FIGHT_ACTIONS (assign + confirm + roll), so the AI's CONFIRM / ROLL_DICE that follow are already done
    if (await page.locator('button[data-ui="aad-confirm"]').filter({ visible: true }).count()) {
      const assigns = d.actions.filter((b) => b.type === 'ASSIGN_ATTACKS' && same(b));
      const targets = [...new Set(assigns.map((b) => String(b.target_id ?? b.payload?.target_id ?? '')))];
      await clickSel(page, `button[data-ui="aad-target"][data-target="${tgt}"]:not(.on)`);
      const weapons = [...new Set(assigns.map((b) => String(b.weapon_id ?? b.payload?.weapon_id ?? '')))];
      for (const wid of weapons) await clickSel(page, `button[data-ui="aad-weapon"][data-weapon="${wid}"]:not(.on)`);
      if (await clickSel(page, 'button[data-ui="aad-confirm"]')) {
        const what = `attack dialog ${unit} -> ${targets.join(',')} with ${weapons.join(',')}, Fight!`;
        return targets.length > 1 ? { done: true, what, gap: `fight: the AI split ${unit}'s attacks over ${targets.length} targets; the dialog sent them all at ${tgt}` } : { done: true, what };
      }
      return { done: false, what: type, gap: `fight: the attack dialog's Fight! stayed disabled for ${unit} -> ${tgt} with ${weapons.join(',')}` };
    }
    if (!(await page.locator('#fight-targets').count())) await tapUnit(page, unit);
    await clickSel(page, `#fight-targets button[data-ui="fight-target"][data-target="${tgt}"]:not(.on)`);
    if (await clickSel(page, `#weapons button[data-ui="attack"][data-weapon="${w}"]`)) return { done: true, what: `attack ${unit} -> ${tgt} with ${w}` };
    return { done: false, what: type, gap: `fight: no attack button for ${w} on ${tgt} (fighter ${unit})` };
  }

  // shooting (the AI's one SHOOT): select the shooter, each weapon then its target, confirm
  if (type === 'SHOOT') {
    const as = ((a.payload?.assignments ?? []) as Dict[]).map((x) => ({ w: String(x.weapon_id ?? ''), t: String(x.target_unit_id ?? x.target_id ?? '') }));
    if (!(await page.locator(`#shoot-targets`).count()) || (await page.evaluate(() => (window as unknown as HumanWin).__human.ui.selected)) !== unit) {
      if (!(await clickSel(page, `button[data-action-type="SELECT_SHOOTER"][data-unit="${unit}"]`))) await tapUnit(page, unit);
      if (!(await page.locator('#shoot-targets').count())) await clickSel(page, `#actions button[data-action-type="SELECT_SHOOTER"]`);
      // the selection opens the unit's unit_selected_to_shoot window (Z4 W1): answer it before assigning targets
      await declineSelectWindow(page);
    }
    let n = 0;
    const seen = new Set<string>();
    for (const x of as) {
      if (seen.has(`${x.w}>${x.t}`)) continue;
      seen.add(`${x.w}>${x.t}`);
      await clickSel(page, `button[data-ui="weapon"][data-weapon="${x.w}"]:not(.on)`);
      if (await clickSel(page, `#shoot-targets button[data-ui="shoot-target"][data-target="${x.t}"]`)) {
        n += 1;
        // a [DEVASTATING WOUNDS] / [LETHAL HITS] weapon: the board's AbilityChoiceDialog ("Attacker Choices") holds the
        // ASSIGN_TARGET until answered (g27 seq 718, Smite – Focused Witchfire). The AI's SHOOT carries no choices (the
        // engine's defaults): the card's Cancel assigns with the default choices
        if (await page.locator('#AbilityChoiceDialog #ability-cancel').filter({ visible: true }).count()) await clickSel(page, '#AbilityChoiceDialog #ability-cancel');
      }
    }
    if (n === 0) return { done: false, what: type, gap: `shooting: no weapon/target buttons for ${unit} (${JSON.stringify(as).slice(0, 160)})` };
    // each target click is an ASSIGN_TARGET the room answers before the panel shows "Confirm (N weapons)": wait for it
    // (a one-weapon shot clicks Confirm right after its only target, before the answer: cf_g01 seq 361 / 635 / 870)
    await page.locator('button[data-action-type="CONFIRM_TARGETS"]').filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
    if (await clickSel(page, 'button[data-action-type="CONFIRM_TARGETS"]')) return { done: true, what: `shoot ${unit}: ${[...seen].join(' ')}` };
    // what the panel shows instead (a window waiting, the Confirm disabled, …): the gap's evidence
    const seen2 = await page.evaluate(() => {
      const t = (sel: string): string => Array.from(document.querySelectorAll(sel)).map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim()).join(' | ').slice(0, 300);
      const confirm = Array.from(document.querySelectorAll('button[data-action-type="CONFIRM_TARGETS"]')).map((b) => `${(b as HTMLButtonElement).innerText}${(b as HTMLButtonElement).disabled ? ' (disabled)' : ''}`).join(', ');
      const weapons = Array.from(document.querySelectorAll('button[data-ui="weapon"]')).map((b) => `${(b as HTMLElement).dataset.weapon}${b.classList.contains('on') ? '*' : ''}${(b as HTMLButtonElement).disabled ? '(disabled)' : ''}`).join(',');
      const tbtn = Array.from(document.querySelectorAll('#shoot-targets button[data-ui="shoot-target"]')).map((b) => `${(b as HTMLElement).dataset.target}${(b as HTMLButtonElement).disabled ? '(disabled)' : ''}`).join(',');
      return { confirm, phase: t('#phase-actions'), decision: t('#decision, .decision.room'), window: t('#window, [data-ui="decline-window"]'), weapons, tbtn, note: t('#shoot-note'), rejected: JSON.stringify(((window as unknown as { __human?: { link?: { client?: { rejections?: unknown[] } } } }).__human?.link?.client?.rejections ?? []).slice(-2)).slice(0, 400) };
    });
    const why = await aiRefusal(page, a);
    return { done: false, what: type, gap: `shooting: ${n} assignment(s) made for ${unit} but no CONFIRM_TARGETS button (AI ${JSON.stringify(as)}; engine on the AI's SHOOT: ${why ?? 'accepted'}; ${JSON.stringify(seen2)})` };
  }
  // shooting: weapon, then target
  if (type === 'ASSIGN_TARGET') {
    const p = a.payload ?? {};
    const tgt = String(p.target_unit_id ?? a.target_unit_id ?? '');
    const w = String(p.weapon_id ?? a.weapon_id ?? '');
    if (!(await page.locator('#shoot-targets').count())) await tapUnit(page, unit);
    await clickSel(page, `button[data-ui="weapon"][data-weapon="${w}"]:not(.on)`);
    if (await clickSel(page, `#shoot-targets button[data-ui="shoot-target"][data-target="${tgt}"]`)) return { done: true, what: `shoot ${unit} ${w} -> ${tgt}` };
    return { done: false, what: type, gap: `shooting: no target button ${tgt} for ${unit}'s ${w}` };
  }

  // a secondary-mission action instead of shooting: the board offers it in the selected shooter's panel ("Instead of
  // shooting"), so the unit is selected to shoot first (SELECT_SHOOTER), then its Perform button
  if (type === 'PERFORM_SECONDARY_ACTION') {
    await tapUnit(page, unit);
    // a unit the phase offers no SELECT_SHOOTER (it cannot shoot): the selected unit's own "Unit actions" row lists it (Z2)
    if (await clickSel(page, `#actions button[data-action-type="${type}"]`)) return { done: true, what: `${type} ${unit} (unit actions)` };
    if (!(await page.locator(`#shoot-actions button[data-action-type="${type}"]`).count())) await clickSel(page, `button[data-action-type="SELECT_SHOOTER"][data-unit="${unit}"], #actions button[data-action-type="SELECT_SHOOTER"]`);
    if (await clickSel(page, `#shoot-actions button[data-action-type="${type}"][data-unit="${unit}"], #shoot-actions button[data-action-type="${type}"]`)) return { done: true, what: `${type} ${unit}` };
    return { done: false, what: type, gap: `secondary-action: no Perform button in ${unit}'s unit actions or shooting panel` };
  }

  // a stratagem window (the board's window panel: Use <stratagem> [on a target] / Decline)
  if (type === 'DECLINE_WINDOW_STRATAGEM') {
    if (await clickSel(page, '#decline-window, button[data-ui="decline-window"]')) return { done: true, what: 'decline window' };
    return { done: false, what: type, gap: 'window: no Decline button for the open stratagem window' };
  }
  if (type === 'USE_WINDOW_STRATAGEM') {
    const sid = String(a.stratagem_id ?? a.payload?.stratagem_id ?? '');
    const tgt = String(a.target_unit_id ?? a.payload?.target_unit_id ?? '');
    const v = String((a.context as Dict | undefined)?.variant_id ?? '');
    const base = `button[data-ui="use-window"][data-stratagem="${sid}"]`;
    const sels = [`${base}[data-target="${tgt}"]${v ? `[data-variant="${v}"]` : ''}`, `${base}[data-target="${tgt}"]`, base];
    for (const sel of sels) if (await clickSel(page, sel)) return { done: true, what: `use ${sid}${tgt ? ` on ${tgt}` : ''}${v ? ` (${v})` : ''}` };
    return { done: false, what: type, gap: `window: no Use button for ${sid}${tgt ? ` on ${tgt}` : ''}` };
  }

  // the GRENADE stratagem: the board offers it as Godot's ShootingController does — the "Use GRENADE (1 CP)" button
  // (#grenade-button), then GrenadeTargetDialog's Step 1 (the GRENADES unit, Pick_<uid>) and Step 2 (an enemy within
  // 8", Target_<uid>, the button carrying USE_GRENADE_STRATAGEM); never one button straight away (cf_g01 seq 321 / 571)
  if (type === 'USE_GRENADE_STRATAGEM') {
    const gu = String(a.grenade_unit_id ?? a.payload?.grenade_unit_id ?? '');
    const gt = String(a.target_unit_id ?? a.payload?.target_unit_id ?? '');
    if (!(await page.locator('#grenade-dialog').count())) await clickSel(page, '#grenade-button');
    if ((await page.locator('#grenade-dialog').getAttribute('data-unit').catch(() => '')) !== gu) {
      if ((await page.locator('#grenade-back').count())) await clickSel(page, '#grenade-back');
      await clickSel(page, `#grenade-list button[data-ui="grenade-unit"][data-unit="${gu}"]`);
    }
    if (await clickSel(page, `#grenade-list button[data-ui="grenade-throw"][data-target="${gt}"]`)) {
      // GrenadeResultDialog: its OK closes the result
      await page.locator('#grenade-ok').waitFor({ state: 'visible', timeout: 3000 }).catch(() => undefined);
      await clickSel(page, '#grenade-ok');
      return { done: true, what: `GRENADE ${gu} -> ${gt}` };
    }
    // what the dialog shows (read before Cancel closes it): the step and the units / targets it offers
    const seen = await page.evaluate(() => ({
      step: document.querySelector('#grenade-step')?.textContent ?? '',
      unit: (document.querySelector('#grenade-dialog') as HTMLElement | null)?.dataset.unit ?? '',
      buttons: Array.from(document.querySelectorAll('#grenade-list button')).map((b) => (b as HTMLElement).dataset.target ?? (b as HTMLElement).dataset.unit ?? '').join(','),
    }));
    await clickSel(page, '#grenade-cancel');
    const why = await aiRefusal(page, a);
    if (why !== null) return { done: false, what: type, gap: `ai-illegal-move: the AI's ${type} for ${gu} -> ${gt} is refused by the engine on this state (${why}); played passively` };
    return { done: false, what: type, gap: `grenade: no GrenadeTargetDialog path ${gu} -> ${gt} (${JSON.stringify(seen)})` };
  }

  // A Tempting Target's objective (the decision's one button per No Man's Land objective, no unit): by its objective id
  if (type === 'RESOLVE_TEMPTING_TARGET') {
    const oid = String(a.objective_id ?? '');
    const loc = page.locator('button[data-action-type="RESOLVE_TEMPTING_TARGET"]').filter({ hasText: oid, visible: true }).first();
    if ((await loc.count()) && (await loc.click({ timeout: 2000 }).then(() => true, () => false))) return { done: true, what: `A Tempting Target ${oid}` };
  }

  // anything else: the button carrying the action's type (for its unit: tap the unit first)
  const btn = (u: string): string => [
    `#decision button[data-action-type="${type}"]`,
    `.decision.room button[data-action-type="${type}"]`,
    `#phase-actions button[data-action-type="${type}"]`,
    u ? `button[data-action-type="${type}"][data-unit="${u}"]` : '',
    `#actions button[data-action-type="${type}"]`,
    `button[data-action-type="${type}"]`,
  ].filter(Boolean).join(', ');
  // several buttons of the type: the one whose label carries the engine's description of the AI's offer
  if (hint !== '' && (await page.locator(btn(unit)).count()) > 1) {
    const loc = page.locator(btn(unit)).filter({ hasText: hint, visible: true }).first();
    if (await loc.count()) {
      if (await loc.click({ timeout: 2000 }).then(() => true, () => false)) return { done: true, what: `${type} "${hint}"` };
    }
  }
  if (await clickSel(page, btn(unit))) return { done: true, what: `${type}${unit ? ` ${unit}` : ''}` };
  // the AI's CONTINUE_SEQUENCE in a staged hit / wound pause (sequential_staged, hits_pending / wounds_pending): a human's
  // screen offers only the dock's own step there, "Roll to Wound ▶" / "Continue to Saving Throws ▶" (Godot, Y4-16), so the
  // human takes that (g68 R3 seq 108; the AI's action resolves the weapon without the pause, which no human control does)
  if (type === 'CONTINUE_SEQUENCE' && (await clickSel(page, '#shoot-stage #shoot-stage-continue'))) return { done: true, what: 'staged dock step (for the AI\'s CONTINUE_SEQUENCE)' };
  // the AI's RESOLVE_SHOOTING while the weapon order is asked (resolution_state.phase awaiting_weapon_order): a human's
  // screen offers Godot's WeaponOrderDialog there, never a Resolve button (ShootingController never sends RESOLVE_SHOOTING,
  // Y4-16); its "Fast Roll All" resolves every weapon at once, as the AI's action does (cf_g01 seq 95, the Wartrike)
  if (type === 'RESOLVE_SHOOTING' && (await clickSel(page, '#weapon-order #weapon-order-fast'))) return { done: true, what: 'WeaponOrderDialog Fast Roll All (for the AI\'s RESOLVE_SHOOTING)' };
  if (unit && (await tapUnit(page, unit)) && (await clickSel(page, btn(unit)))) return { done: true, what: `${type} ${unit}` };
  // the policy ends the phase while this seat's stratagem window is still open (g68 R2 seq 79: END_FIGHT over P1's
  // phase_end SUPERHUMAN FOCUS window): ending it passes on the window, which the board asks first — Decline, then the END
  if (type.startsWith('END_') && (await clickSel(page, '#decline-window, button[data-ui="decline-window"]'))) {
    await page.locator(btn(unit)).filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 3000 }).catch(() => undefined);
    if (await clickSel(page, btn(unit))) return { done: true, what: `decline window, then ${type}` };
  }
  // no button for it: the board offers no action the engine refuses — when the engine refuses the AI's step on this
  // state it is the AI's gap (cf_g01 desktop seq 665, faithful and fixed: USE_HEROIC_INTERVENTION with Wazdakka
  // Gutsmek, a CHARACTER VEHICLE the stratagem's eligible list lets in and the phase refuses), not a missing button
  const why = await aiRefusal(page, a);
  if (why !== null) return { done: false, what: type, gap: `ai-illegal-move: the AI's ${type}${unit ? ` for ${unit}` : ''} is refused by the engine on this state (${why}); played passively` };
  return { done: false, what: type, gap: `button: no ${type} button${unit ? ` for ${unit}` : ''}` };
}

/** The engine's refusal of the AI's action on the human page's state now (null: it is accepted, or cannot be judged). */
async function aiRefusal(page: Page, a: unknown): Promise<string | null> {
  return page.evaluate((act: unknown) => {
    const sess = (window as unknown as { __human: { session: { validate(x: unknown): { valid: boolean; errors?: string[]; reason?: string } } } }).__human.session;
    const v = sess.validate(act);
    return v.valid ? null : (v.errors ?? []).join('; ') || String(v.reason ?? 'refused');
  }, a).catch(() => null);
}
