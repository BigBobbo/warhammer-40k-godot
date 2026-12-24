// One lesson being played: TutorialManager's step machine (TutorialManager.gd:103-1120) without Godot. The game
// supplies a Probe (its state, its UI, and the named answers to the lessons' GDScript snippets) and calls:
//   start() once; observe(action, ok) after every dispatched action; poll() every ~100 ms; ack() / skip() /
//   exit() from the card's buttons; allowed(action) before dispatching (the gate) and blockedText() for its toast.
// view() is what the instructor card shows; onChange fires whenever it changes.
import type { Anchor, Condition, Dict, Lesson, Step } from './lesson.ts';
import { scriptKey } from './lesson.ts';
import { checklistLabel, deviceText, field, itemForDevice, plainGlyphs, promptBody, type Device, type Voice } from './text.ts';

/** The human seat of every lesson (TutorialManager.TUTORIAL_PLAYER). */
export const TUTORIAL_PLAYER = 1;
/** TutorialManager.IMPLICIT_SAFE_PREFIXES: backing out is always allowed. */
export const IMPLICIT_SAFE_PREFIXES = ['DECLINE_', 'CANCEL_'];
/** The default hint delay (s); 0 disables. */
export const DEFAULT_HINT_AFTER_S = 25;

export interface Probe {
  /** The live game state (GameState.state). */
  state(): Dict;
  device(): Device;
  voice(): Voice;
  /** A lesson snippet's answer by scriptKey (lesson.ts). Unknown keys should throw in tests, return undefined live. */
  script(key: string, captured: Dict): unknown;
  /** node_visible / node_hidden: the Godot node path's web counterpart is on screen. */
  nodeVisible(path: string): boolean;
}

export interface ChecklistView { label: string; items: { id: string; label: string; done: boolean }[] }

export type CardView =
  | { kind: 'step'; stepId: string; index: number; count: number; bark: string; body: string; checklist: ChecklistView | null; hint: string; hintAfterS: number; progress: string; showContinue: boolean; anchor: Anchor | null; spotlight: 'none' | 'soft' | 'strict' }
  | { kind: 'summary'; bark: string; bullets: string[]; progress: string; hasNext: boolean };

export interface RunnerOptions {
  /** The lesson after this one (Next Lesson), by order. */
  hasNext?: boolean;
  onChange?: () => void;
  onComplete?: (lessonId: string) => void;
  log?: (line: string) => void;
  /** The clock (ms) for the gesture grace; Date.now by default. */
  now?: () => number;
}

/**
 * Web only: one board gesture sends several actions in a row (a drop: BEGIN + STAGE_MODEL_MOVE + CONFIRM_UNIT_MOVE;
 * Snap to Contact: APPLY_CHARGE_MOVE + COMPLETE_UNIT_CHARGE), where Godot's player sends each with its own click.
 * When an early one finishes the step, the rest of the gesture still passes the step it was made under for this
 * long (only the action types that step allowed).
 */
export const GESTURE_GRACE_MS = 750;

const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);

/** TutorialManager._walk_path: dot path over dicts / arrays (numeric segments index arrays). */
export function walkPath(root: unknown, path: string): unknown {
  if (path === '') return root;
  let cur: unknown = root;
  for (const seg of path.split('.')) {
    if (cur === null || cur === undefined) return null;
    if (Array.isArray(cur)) {
      if (!/^-?\d+$/.test(seg) || Number(seg) >= cur.length) return null;
      cur = cur[Number(seg)];
    } else if (isDict(cur)) {
      if (!Object.hasOwn(cur, seg)) return null;
      cur = cur[seg];
    } else return null;
  }
  return cur ?? null;
}

/** TutorialManager._loose_equals: numbers approximately, otherwise strings when the types differ. */
export function looseEquals(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-5 * Math.max(1, Math.abs(a), Math.abs(b));
  if (typeof a !== typeof b) return String(a) === String(b);
  return a === b || (isDict(a) && isDict(b) && JSON.stringify(a) === JSON.stringify(b));
}

/** TutorialManager._compare. */
export function compare(cond: Condition, actual: unknown): boolean {
  if (Object.hasOwn(cond, 'exists')) return (actual !== null && actual !== undefined) === Boolean(cond.exists);
  if (Object.hasOwn(cond, 'equals')) return looseEquals(actual, cond.equals);
  if (Object.hasOwn(cond, 'not_equals')) return !looseEquals(actual, cond.not_equals);
  if (Object.hasOwn(cond, 'expect_min')) return actual !== null && actual !== undefined && Number(actual) >= Number(cond.expect_min);
  if (Object.hasOwn(cond, 'expect_max')) return actual !== null && actual !== undefined && Number(actual) <= Number(cond.expect_max);
  return actual !== null && actual !== undefined;
}

const hasComparator = (c: Condition): boolean => ['equals', 'not_equals', 'exists', 'expect_min', 'expect_max'].some((k) => Object.hasOwn(c, k));
const childPath = (path: string, kind: 'any' | 'all', i: number): string => (path === '' ? `${kind}.${i}` : `${path}.${kind}.${i}`);

export class TutorialRunner {
  readonly lesson: Lesson;
  readonly probe: Probe;
  readonly o: RunnerOptions;
  active = false;
  completed = false;
  index = -1;
  #ack = false;
  #hits = new Map<string, boolean>();
  #ticks = new Map<string, boolean>();
  #captured: Dict = {};
  #bypass = false;
  /** The allow-list of the step just finished and when (GESTURE_GRACE_MS). */
  #left: { allow: Step['allow']; at: number } | null = null;

  constructor(lesson: Lesson, probe: Probe, o: RunnerOptions = {}) {
    this.lesson = lesson;
    this.probe = probe;
    this.o = o;
  }

  get step(): Step | null {
    return this.index >= 0 && this.index < this.lesson.steps.length ? this.lesson.steps[this.index] : null;
  }

  start(): void {
    this.active = true;
    this.#enter(0);
  }

  // ── steps ────────────────────────────────────────────────────────────

  #log(line: string): void {
    this.o.log?.(`TutorialManager: ${line}`);
  }

  #changed(): void {
    this.o.onChange?.();
  }

  #script(where: string): unknown {
    const s = this.step;
    if (!s) return undefined;
    try {
      return this.probe.script(scriptKey(this.lesson.id, s.id, where), this.#captured);
    } catch (e) {
      this.#log(`script ${where} of step '${s.id}' failed: ${(e as Error).message}`);
      return undefined;
    }
  }

  #matchesDevice(step: Step): boolean {
    const dev = String(step.device ?? 'any');
    const pad = this.probe.device() === 'pad';
    if (dev === 'pad') return pad;
    if (dev === 'kbm') return !pad;
    return true;
  }

  /** _enter_step: device filter, reset, capture, on_enter, checklist (keeping ticks when re-entered for a device swap). */
  #enter(index: number, keepTicks = false): void {
    const prev = this.step;
    if (prev && index > this.index) this.#left = { allow: prev.allow ?? [], at: (this.o.now ?? Date.now)() };
    if (index >= this.lesson.steps.length) return this.#complete();
    this.index = index;
    const step = this.lesson.steps[index];
    if (!this.#matchesDevice(step)) {
      this.#log(`skipping step '${step.id}' (device=${String(step.device ?? 'any')})`);
      return this.#enter(index + 1);
    }
    this.#ack = false;
    this.#hits = new Map();
    this.#captured = {};
    for (const key of Object.keys(step.capture ?? {})) this.#captured[key] = this.#script(`capture:${key}`) ?? null;
    if (step.on_enter?.script) this.#script('on_enter');
    const keep = keepTicks ? this.#ticks : new Map<string, boolean>();
    this.#ticks = new Map();
    for (const it of this.#items(step)) this.#ticks.set(it.id, keep.get(it.id) ?? false);
    this.#log(`step ${index + 1}/${this.lesson.steps.length} '${step.id}'`);
    this.#changed();
  }

  #items(step: Step) {
    const dev = this.probe.device();
    return (step.checklist?.items ?? []).filter((it) => typeof it.id === 'string' && it.id !== '' && itemForDevice(it, dev));
  }

  #checklistComplete(): boolean {
    for (const v of this.#ticks.values()) if (!v) return false;
    return true;
  }

  // ── conditions ───────────────────────────────────────────────────────

  /** _eval_condition. `where` names the tree (done / rewind) for script keys and action latches. */
  evalCondition(cond: Condition, path: string, where: 'done' | 'rewind'): boolean {
    if (Array.isArray(cond.any)) return cond.any.some((c, i) => this.evalCondition(c, childPath(path, 'any', i), where));
    if (Array.isArray(cond.all)) return cond.all.every((c, i) => this.evalCondition(c, childPath(path, 'all', i), where));
    if (Object.hasOwn(cond, 'ack')) return this.#ack;
    if (Object.hasOwn(cond, 'checklist')) return this.#checklistComplete() === Boolean(cond.checklist);
    if (Object.hasOwn(cond, 'action')) return this.#hits.get(`${where}:${path}`) ?? false;
    if (Object.hasOwn(cond, 'phase')) return Number(walkPath(this.probe.state(), 'meta.phase') ?? -1) === Number(cond.phase);
    if (Object.hasOwn(cond, 'node_visible')) return this.probe.nodeVisible(String(cond.node_visible));
    if (Object.hasOwn(cond, 'node_hidden')) return !this.probe.nodeVisible(String(cond.node_hidden));
    if (Object.hasOwn(cond, 'state')) return compare(cond, walkPath(this.probe.state(), String(cond.state)));
    if (Object.hasOwn(cond, 'script')) {
      const v = this.#script(path === '' ? where : `${where}:${path}`);
      return hasComparator(cond) ? compare(cond, v) : Boolean(v);
    }
    return false;
  }

  #latch(cond: Condition | undefined, path: string, where: 'done' | 'rewind', action: Dict): void {
    if (!cond) return;
    (cond.any ?? []).forEach((c, i) => this.#latch(c, childPath(path, 'any', i), where, action));
    (cond.all ?? []).forEach((c, i) => this.#latch(c, childPath(path, 'all', i), where, action));
    const want = cond.action;
    if (isDict(want) && Object.entries(want).every(([k, v]) => Object.hasOwn(action, k) && String(action[k]) === String(v))) this.#hits.set(`${where}:${path}`, true);
  }

  // ── inputs ───────────────────────────────────────────────────────────

  /** _on_phase_action_taken: a dispatched action (success only) latches the step's action leaves. */
  observe(action: Dict, ok: boolean): void {
    if (!this.active || this.completed || !ok) return;
    const s = this.step;
    if (!s) return;
    this.#latch(s.done, '', 'done', action);
    if (s.rewind_when) this.#latch(s.rewind_when, '', 'rewind', action);
    this.#check();
  }

  /** The 0.1 s poll: checklist ticks latch, then done / rewind. */
  poll(): void {
    if (!this.active || this.completed) return;
    const s = this.step;
    if (!s) return;
    let ticked = false;
    for (const it of this.#items(s)) {
      if (this.#ticks.get(it.id) === true || !it.script) continue;
      if (this.#script(`checklist:${it.id}`)) {
        this.#ticks.set(it.id, true);
        ticked = true;
      }
    }
    if (ticked) this.#changed();
    this.#check();
  }

  ack(): void {
    if (!this.active || this.completed) return;
    this.#ack = true;
    this.#check();
  }

  /** Completing beats rewinding (TutorialManager._check_step). */
  #check(): void {
    const s = this.step;
    if (!s) return;
    if (this.evalCondition(s.done, '', 'done')) return this.#enter(this.index + 1);
    if (s.rewind_when && this.evalCondition(s.rewind_when, '', 'rewind')) {
      const to = this.lesson.steps.findIndex((x) => x.id === s.rewind_when?.step);
      if (to >= 0 && to < this.index) {
        this.#log(`rewinding '${s.id}' -> '${s.rewind_when.step}'`);
        this.#enter(to);
      }
    }
  }

  /** Skip Step: the step's skip_fallback action (dispatched by the caller with the gate bypassed), then advance. */
  skip(dispatch: (a: Dict) => void): void {
    if (!this.active || this.completed) return;
    const fb = this.step?.skip_fallback?.dispatch;
    if (isDict(fb)) {
      this.#bypass = true;
      try {
        dispatch({ ...fb, player: fb.player ?? TUTORIAL_PLAYER });
      } finally {
        this.#bypass = false;
      }
    }
    this.#enter(this.index + 1);
  }

  /** A device / voice change: refresh_prompt (re-filter, rebuild the checklist keeping its ticks). */
  refresh(): void {
    if (!this.active || this.completed || this.index < 0) return;
    const s = this.step;
    if (s && !this.#matchesDevice(s)) return this.#enter(this.index + 1);
    const keep = this.#ticks;
    this.#ticks = new Map();
    if (s) for (const it of this.#items(s)) this.#ticks.set(it.id, keep.get(it.id) ?? false);
    this.#changed();
  }

  #complete(): void {
    this.completed = true;
    this.index = this.lesson.steps.length;
    this.#log(`lesson '${this.lesson.id}' complete`);
    this.o.onComplete?.(this.lesson.id);
    this.#changed();
  }

  exit(): void {
    this.active = false;
    this.#changed();
  }

  // ── gate ─────────────────────────────────────────────────────────────

  /** is_action_allowed (TutorialManager.gd:1005). The summary keeps the board frozen (the lesson stays active). */
  allowed(action: Dict, activePlayer: number, unitOwner: (id: string) => number | null): boolean {
    if (!this.active || this.#bypass) return true;
    if (activePlayer !== TUTORIAL_PLAYER) return true;
    if (Number(action.player ?? TUTORIAL_PLAYER) !== TUTORIAL_PLAYER) return true;
    const actor = String(action.actor_unit_id ?? action.unit_id ?? '');
    if (actor !== '') {
      const owner = unitOwner(actor);
      if (owner !== null && owner !== TUTORIAL_PLAYER) return true;
    }
    const type = String(action.type ?? '');
    if (IMPLICIT_SAFE_PREFIXES.some((p) => type.startsWith(p))) return true;
    const s = this.step;
    const lets = (allow: Step['allow']): boolean => allow === '*' || (Array.isArray(allow) && allow.includes(type));
    if (s && !this.completed && lets(s.allow ?? [])) return true;
    // the rest of a gesture the step just finished (web only, GESTURE_GRACE_MS)
    const left = this.#left;
    return left !== null && (this.o.now ?? Date.now)() - left.at <= GESTURE_GRACE_MS && lets(left.allow);
  }

  /** The blocked toast's text (on_action_blocked + _blocked_instruction). */
  blockedText(): string {
    const voice = this.probe.voice();
    const orky = voice === 'orky';
    const device = this.probe.device();
    const prefix = orky ? 'Oi! Not dat one, ya git — ' : 'Not that one — ';
    const s = this.step;
    if (!s || this.completed) return prefix + (orky ? 'follow da current step' : 'follow the current step');
    const custom = deviceText(s, 'blocked_hint', device, voice);
    if (custom !== '') return prefix + plainGlyphs(custom, device);
    const closedAck = Boolean((s.done as Dict).ack) && Array.isArray(s.allow ?? []) && (s.allow ?? []).length === 0;
    if (closedAck) {
      const base = orky ? 'dis step only wants [Continue] on da tutorial card' : 'this step only wants [Continue] on the tutorial card';
      return prefix + (device === 'pad' ? plainGlyphs(`${base} — press {a}.`, device) : `${base}.`);
    }
    const bark = field(s.prompt, 'bark', voice);
    if (bark === '') return prefix + (orky ? 'follow da current step' : 'follow the current step');
    return prefix + (orky ? `finish da step on da card first — ${bark}` : `finish the step on the card first — ${bark}`);
  }

  // ── the card ─────────────────────────────────────────────────────────

  /** The live anchor: the first anchor_when entry whose script holds, else the step's own (TutorialManager._live_anchor). */
  #liveAnchor(s: Step): { anchor: Anchor | null; spotlight: 'none' | 'soft' | 'strict' } {
    const own = (a: Anchor | undefined, sp: Step['spotlight']) => ({ anchor: a ?? null, spotlight: sp ?? (a ? 'soft' : 'none') });
    for (const [i, e] of (s.anchor_when ?? []).entries()) if (this.#script(`anchor_when:${i}`)) return own(e.anchor ?? s.anchor, e.spotlight ?? s.spotlight);
    return own(s.anchor, s.spotlight);
  }

  view(): CardView | null {
    if (!this.active) return null;
    const voice = this.probe.voice();
    const device = this.probe.device();
    const title = field(this.lesson as unknown as Dict, 'title', voice);
    if (this.completed) {
      const sm = (this.lesson.summary ?? {}) as Dict;
      const touch = device === 'touch' && (Object.hasOwn(sm, 'bullets_touch') || Object.hasOwn(sm, 'bullets_touch_orky'));
      const bullets = (sm[touch ? (voice === 'orky' && sm.bullets_touch_orky ? 'bullets_touch_orky' : 'bullets_touch') : (voice === 'orky' && sm.bullets_orky ? 'bullets_orky' : 'bullets')] ?? []) as string[];
      return { kind: 'summary', bark: field(sm, 'bark', voice, orkyOr(voice, 'PROPPA JOB!', 'WELL DONE!')), bullets, progress: `${title} — complete`, hasNext: this.o.hasNext ?? false };
    }
    const s = this.step;
    if (!s) return null;
    const items = this.#items(s);
    const checklist: ChecklistView | null = items.length === 0 ? null : {
      label: field(s.checklist as unknown as Dict, 'label', voice),
      items: items.map((it) => ({ id: it.id, label: checklistLabel(it, device, voice), done: this.#ticks.get(it.id) ?? false })),
    };
    const live = this.#liveAnchor(s);
    return {
      kind: 'step', stepId: s.id, index: this.index, count: this.lesson.steps.length,
      bark: field(s.prompt, 'bark', voice), body: promptBody(s, device, voice), checklist,
      hint: deviceText(s, 'hint', device, voice), hintAfterS: Number(s.hint_after_s ?? DEFAULT_HINT_AFTER_S),
      progress: `Step ${this.index + 1} / ${this.lesson.steps.length} — ${title}`,
      showContinue: Boolean((s.done as Dict).ack), anchor: live.anchor, spotlight: live.spotlight,
    };
  }
}

const orkyOr = (voice: Voice, orky: string, standard: string): string => (voice === 'orky' ? orky : standard);
