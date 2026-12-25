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
import { createAiMemory, loadConfigOverrides, configLayers, setAiSeed } from '@w40k/ai';
import type { AiMemory } from '@w40k/ai';
import { AiDriver } from '@w40k/ai/driver/loop';
import type { RngShare } from '../src/protocol.ts';
import type { EngineTables, InActionAi } from './ai-game/seat.ts';
import { lockstepContext } from './ai-game/seat.ts';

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

  #run(state: State, rng: RngShare | null, max: number, body: (drv: AiDriver) => string): Decision {
    const s = structuredClone(state);
    const ctx: EngineContext = lockstepContext(this.#o.tables, s, rng, this.#o.inAction, this.#o.humanSeats);
    const t = this.#o.tables as unknown as { abilityTables: { ABILITY_EFFECTS: ConstructorParameters<typeof AiDriver>[0]['abilityEffects'] }; loadout: ConstructorParameters<typeof AiDriver>[0]['loadout'] };
    const actions: Dict[] = [];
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
        return dispatch(ctx, s, a);
      },
      installDecider: false,
      snapshotMode: 'clone',
      log: (line: string) => this.#o.log?.(line),
    });
    let outcome = '';
    try {
      outcome = body(drv);
    } catch (e) {
      outcome = `threw: ${String((e as Error).message ?? e).slice(0, 200)}`;
    }
    return { actions: actions.slice(0, max), outcome };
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

/** Tap the unit's token (the board selects it); true when the board's selection is the unit. */
export async function tapUnit(page: Page, unitId: string): Promise<boolean> {
  await page.evaluate(() => document.querySelector('#board svg')?.scrollIntoView({ block: 'center' }));
  const at = await modelAt(page, unitId);
  if (at) await press(page, await screenAt(page, at.x, at.y));
  const sel = await page.evaluate(() => (window as unknown as HumanWin).__human.ui.selected);
  if (sel === unitId) return true;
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
  // a direct read: a locator read waits Playwright's 30 s default when the ghost is gone
  return page.evaluate((s2: string) => document.querySelector(s2)?.getAttribute('data-valid') ?? '', sel).catch(() => '');
}

/**
 * Drag the unit by (dx, dy) board px — pointer down on its model, move, read the board's live ghost; an illegal
 * spot is pulled back along the line (as a player watching the red ghost would), released where it turns legal.
 * Returns the fraction used (0: no legal spot; the drag is taken back to the start and released there).
 */
async function dragUnit(page: Page, unitId: string, dx: number, dy: number, ghostSel = 'g.ghost', one: { x: number; y: number } | null = null, grab: { x: number; y: number } | null = null): Promise<number> {
  await page.evaluate(() => document.querySelector('#board svg')?.scrollIntoView({ block: 'center' }));
  // one: grab that model with Shift held (the board's Shift-drag: only the grabbed model moves); grab: that model, no Shift (picked models)
  const at = one ?? grab ?? (await modelAt(page, unitId));
  if (!at) return 0;
  const p0 = await screenAt(page, at.x, at.y);
  await page.mouse.move(p0.x, p0.y);
  if (one) await page.keyboard.down('Shift');
  await page.mouse.down();
  if (one) await page.keyboard.up('Shift');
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
async function placeNear(page: Page, unitId: string, c: { x: number; y: number }): Promise<{ ok: boolean; why: string }> {
  if (!(await clickSel(page, `button[data-ui="place"][data-unit="${unitId}"], button[data-ui="select"][data-unit="${unitId}"]`))) return { ok: false, why: `no Place / select button for ${unitId}` };
  const placing = await page.evaluate(() => (window as unknown as HumanWin).__human.ui.placing);
  if (placing !== unitId && !(await clickSel(page, `button[data-ui="place"][data-unit="${unitId}"]`))) return { ok: false, why: `the board did not enter placing for ${unitId} (placing "${placing}")` };
  // deployment and reserves arrivals: the board sets a unit up model by model (Godot's DeploymentController). The AI's
  // set-up goes down whole, at the legal spot nearest its centroid (BoardUI.placeAt: the same formation the board's
  // placement preview judges), so the game goes on as recorded (the pointer placement below: a board without the draft)
  if (await page.evaluate(() => (window as unknown as HumanWin).__human.ui.deployDraft !== null)) {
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

  // a unit's move: one drag (the board begins a normal move itself and STAGES the models on the drop), then the
  // MovementController's "End This Unit's Move" (#end-unit-move: CONFIRM_UNIT_MOVE) when the AI's step ends the move
  if (type === 'BEGIN_NORMAL_MOVE' || type === 'STAGE_MODEL_MOVE' || type === 'CONFIRM_UNIT_MOVE') {
    const dest = new Map<string, { x: number; y: number }>();
    for (const b of d.actions) {
      if (!same(b)) break;
      if (b.type === 'STAGE_MODEL_MOVE') {
        const p = b.payload ?? {};
        const dd = p.dest as unknown[] | Dict | undefined;
        const at = Array.isArray(dd) ? { x: Number(dd[0]), y: Number(dd[1]) } : { x: Number(dd?.x), y: Number(dd?.y) };
        dest.set(String(p.model_id), at);
      }
      if (b.type === 'CONFIRM_UNIT_MOVE') break;
    }
    const sh = meanShift(state, unit, dest);
    if (!(await tapUnit(page, unit))) return { done: false, what: `move ${unit}`, gap: `select-unit: ${unit} could not be selected by tapping its token` };
    if (!sh || Math.hypot(sh.dx, sh.dy) < 2) {
      // a move of no distance: the board's confirm / remain-stationary button
      if (await clickSel(page, '#actions button[data-action-type="REMAIN_STATIONARY"], #unit-move #end-unit-move:not([disabled]), #actions button[data-action-type="CONFIRM_UNIT_MOVE"], #phase-actions button[data-action-type="CONFIRM_UNIT_MOVE"]')) return { done: true, what: `stationary ${unit}` };
      return { done: false, what: `move ${unit}`, gap: `zero-move: no button to confirm ${unit}'s move without moving` };
    }
    const f = await dragUnit(page, unit, sh.dx, sh.dy);
    if (f > 0) {
      const ends = d.actions.some((b) => same(b) && b.type === 'CONFIRM_UNIT_MOVE');
      if (ends) await page.waitForSelector('#unit-move #end-unit-move:not([disabled])', { timeout: 3000 }).catch(() => undefined);
      const ended = ends && (await clickSel(page, '#unit-move #end-unit-move:not([disabled])'));
      return { done: true, what: `drag ${unit} (${(sh.dx / 40).toFixed(1)}", ${(sh.dy / 40).toFixed(1)}")${f < 1 ? ` ×${f}` : ''}${ended ? ", End This Unit's Move" : ends ? ' (End This Unit\'s Move refused: left staged)' : ''}` };
    }
    return { done: false, what: `drag ${unit}`, gap: `move-drag: no legal spot along the AI's ${(Math.hypot(sh.dx, sh.dy) / 40).toFixed(1)}" translation of ${unit} (per-model destinations are not a single drag)` };
  }
  if (MOVE_BEGIN.has(type)) {
    if (!(await tapUnit(page, unit))) return { done: false, what: type, gap: `select-unit: ${unit}` };
    if (await clickSel(page, `#actions button[data-action-type="${type}"], button[data-action-type="${type}"][data-unit="${unit}"]`)) return { done: true, what: `${type} ${unit}` };
    return { done: false, what: type, gap: `button: no ${type} button for ${unit}` };
  }

  // set-up: deployment, reserves arrival, Rapid Ingress — the Place button, then a click on the board
  if (type === 'DEPLOY_UNIT' || type === 'PLACE_REINFORCEMENT' || type === 'PLACE_RAPID_INGRESS_REINFORCEMENT') {
    const p = a.payload ?? {};
    const c0 = centroid((a.model_positions ?? p.model_positions ?? p.positions ?? a.positions ?? []) as unknown[]);
    // the AI planned no positions (its set-up search found none: cf_g01 seq 548, a Rapid Ingress with model_positions
    // all null — AIPlayer would have its placement refused and leave the unit in reserves, but a human seat owes the
    // set-up): a player sets the unit up wherever the board allows, from the board's centre
    const c = c0 ?? { x: 880, y: 1200 };
    const pl = await placeNear(page, unit, c);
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
  }

  // charge: toggle each target, declare
  if (type === 'DECLARE_CHARGE') {
    if (!(await tapUnit(page, unit))) return { done: false, what: type, gap: `select-unit: ${unit}` };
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
    // the Heroic Intervention panel's own select button, else a tap on the unit
    if (!(type === 'APPLY_HEROIC_INTERVENTION_MOVE' && (await clickSel(page, `#hi-move button[data-ui="select"][data-unit="${unit}"]`))) && !(await tapUnit(page, unit))) return { done: false, what: type, gap: `select-unit: ${unit}` };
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
    // the HI counter-charge is staged too (Z2 row 48): a drop places the models, Confirm Charge Moves sends the move
    if (sh && (await dragUnit(page, unit, sh.dx, sh.dy)) > 0 && (await clickSel(page, '#confirm-charge'))) return { done: true, what: `${type === 'APPLY_CHARGE_MOVE' ? 'charge' : 'heroic-intervention'}-drag (+ confirm) ${unit}` };
    return { done: false, what: type, gap: `${type === 'APPLY_CHARGE_MOVE' ? 'charge-move: neither Snap to Contact nor a drag' : 'hi-move: no drag'} set ${unit}'s move` };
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
    if (!(await tapUnit(page, unit))) return { done: false, what: type, gap: `select-unit: ${unit}` };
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
    if (moving.length > 0 && (await page.locator('#fight-draft-start').count())) {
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
    }
    let n = 0;
    const seen = new Set<string>();
    for (const x of as) {
      if (seen.has(`${x.w}>${x.t}`)) continue;
      seen.add(`${x.w}>${x.t}`);
      await clickSel(page, `button[data-ui="weapon"][data-weapon="${x.w}"]:not(.on)`);
      if (await clickSel(page, `#shoot-targets button[data-ui="shoot-target"][data-target="${x.t}"]`)) n += 1;
    }
    if (n === 0) return { done: false, what: type, gap: `shooting: no weapon/target buttons for ${unit} (${JSON.stringify(as).slice(0, 160)})` };
    if (await clickSel(page, 'button[data-action-type="CONFIRM_TARGETS"]')) return { done: true, what: `shoot ${unit}: ${[...seen].join(' ')}` };
    return { done: false, what: type, gap: `shooting: ${n} assignment(s) made for ${unit} but no CONFIRM_TARGETS button` };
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
  return { done: false, what: type, gap: `button: no ${type} button${unit ? ` for ${unit}` : ''}` };
}
