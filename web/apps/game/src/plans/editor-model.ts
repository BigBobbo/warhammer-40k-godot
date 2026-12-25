// The Plan Editor sandbox's models, DOM-free (tested in node; the view is editor.ts):
//   prepareEditorState  MainMenu._initialize_game_with_config's plan_editor branch: Player 2's units
//                       removed (a solo sandbox; plans are authored in the Player 1 frame)
//   editorAutoAction    Main._plan_editor_confirm_absent_opponent + _plan_editor_auto_roll_off: the
//                       absent Player 2's Battle Formations confirm, and the deployment roll-off with
//                       Player 1 (the target army) seated to deploy first
//   paintingReady       Main._refresh_intent_painter's gate: nothing of Player 1's left to place
//   IntentModel         scripts/IntentPainter.gd: the unit list, the five verbs, HOLD bound by picking
//                       an objective, Clear, the status line, and the board badges (IntentOverlay.gd)
//   recordForSave       PlanSaveDialog._on_save_pressed -> PlanRecorder.record_and_save
//
// Deviation (documented in .llm/plan-tools-port.md §7): Godot writes the intents into the game state
// (meta.plan_earmarks through PhaseManager.apply_state_changes). The web room's state is shared by
// its clients and checked by hash, so the editor keeps them in its own store (IntentModel.earmarks,
// persisted per room by the view) and hands them to the recorder as meta.plan_earmarks at save time:
// the recorded plan is the same.
import { Phase } from '@w40k/engine/state';
import type { AiData } from '@w40k/ai/data';
import { buildPlan, ownArmy } from '@w40k/ai/plans/record';
import { savePlan } from '@w40k/ai/plans/store';
import type { PlanFiles, SaveResult } from '@w40k/ai/plans/store';

type Dict = { [key: string]: unknown };
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dict = (v: unknown): Dict => (isDict(v) ? v : {});

/** GameStateData.UnitStatus */
export const STATUS_DEPLOYED = 2;
export const STATUS_IN_RESERVES = 7;

/** The plan editor flag (PhaseManager.is_plan_editor_session). */
export function isPlanEditor(state: Dict): boolean {
  return dict(dict(state.meta).game_config).plan_editor === true;
}

/** The plan_editor branch: drop Player 2's units, mark the session. Returns how many were removed. */
export function prepareEditorState(state: Dict): number {
  const units = dict(state.units);
  let removed = 0;
  for (const id of Object.keys(units)) {
    if (Number(dict(units[id]).owner) === 2) {
      delete units[id];
      removed++;
    }
  }
  const meta = dict(state.meta);
  meta.game_config = { ...dict(meta.game_config), plan_editor: true, player1_type: 'HUMAN', player2_type: 'HUMAN' };
  state.meta = meta;
  return removed;
}

export interface AutoStep {
  seat: number;
  action: Dict;
  why: string;
}

/**
 * The step the editor takes for the absent opponent / the roll-off, from the actions the room offers
 * (each with its `player`), or null. FORMATIONS: Player 2's CONFIRM_FORMATIONS (it has no units, so
 * there is nothing to declare; warlord validation is a no-op without CHARACTERs). ROLL_OFF: the roll
 * as offered (ties re-roll: the room offers it again), then the winner's CHOOSE_DEPLOYMENT, 'first'
 * for a Player 1 win and 'second' for a Player 2 win, so Player 1 deploys first either way.
 */
export function editorAutoAction(phase: number, offered: readonly Dict[]): AutoStep | null {
  if (phase === Phase.FORMATIONS) {
    const confirm = offered.find((a) => a.type === 'CONFIRM_FORMATIONS' && Number(a.player) === 2);
    return confirm ? { seat: 2, action: { type: 'CONFIRM_FORMATIONS', player: 2 }, why: 'auto-confirming Formations for the absent Player 2' } : null;
  }
  if (phase === Phase.ROLL_OFF) {
    const choose = offered.find((a) => a.type === 'CHOOSE_DEPLOYMENT');
    if (choose) {
      const winner = Number(choose.player);
      const choice = winner === 1 ? 'first' : 'second';
      return { seat: winner, action: { type: 'CHOOSE_DEPLOYMENT', choice, player: winner }, why: `Player ${winner} won the roll-off, chose '${choice}' → Player 1 (target army) deploys first` };
    }
    const roll = offered.find((a) => a.type === 'ROLL_OFF_DEPLOYMENT');
    if (roll) {
      const seat = Number(roll.player);
      return { seat, action: { type: 'ROLL_OFF_DEPLOYMENT', player: seat }, why: 'rolling off for deployment' };
    }
  }
  return null;
}

/** _refresh_intent_painter: every Player 1 unit is DEPLOYED or IN_RESERVES (GODOT: other statuses count as unplaced). */
export function paintingReady(state: Dict): boolean {
  let units = 0;
  for (const u of Object.values(dict(state.units))) {
    const unit = dict(u);
    if (Number(unit.owner) !== 1) continue;
    units++;
    const status = Number(unit.status ?? 0);
    if (status !== STATUS_DEPLOYED && status !== STATUS_IN_RESERVES) return false;
  }
  return units > 0;
}

// ── the intent painter ────────────────────────────────────────────────

/** IntentPainter.BADGE_TEXT (the schema verbs' badge abbreviations). */
export const BADGE_TEXT: { readonly [verb: string]: string } = { HOLD_OBJECTIVE: 'HOLD', PUSH_CENTER: 'PUSH', SCREEN: 'SCREEN', RESERVE_UNTIL: 'RES', HUNT_CHARACTERS: 'HUNT' };

/** The verb buttons (IntentVerbHold … IntentVerbHunt), in the painter's order. */
export const VERB_BUTTONS: ReadonlyArray<{ id: string; text: string; tooltip: string; fields: Dict | 'hold' }> = [
  { id: 'IntentVerbHold', text: 'Hold Objective', tooltip: 'Sit on a named objective — you pick which by clicking it on the board.', fields: 'hold' },
  { id: 'IntentVerbPush', text: 'Push Centre', tooltip: 'Contest the middle of the board.', fields: { verb: 'PUSH_CENTER' } },
  { id: 'IntentVerbScreen', text: 'Screen', tooltip: 'Body-block for the rest of the army instead of grabbing objectives.', fields: { verb: 'SCREEN' } },
  { id: 'IntentVerbReserve2', text: 'Reserve R2', tooltip: 'Start in Reserves and arrive in battle round 2. Recorded as a reserve rather than at its board position.', fields: { verb: 'RESERVE_UNTIL', round: 2 } },
  { id: 'IntentVerbReserve3', text: 'Reserve R3', tooltip: 'Start in Reserves and arrive in battle round 3.', fields: { verb: 'RESERVE_UNTIL', round: 3 } },
  { id: 'IntentVerbHunt', text: 'Hunt Characters', tooltip: 'Prefer enemy CHARACTERs when picking shooting, charge and melee targets.', fields: { verb: 'HUNT_CHARACTERS' } },
];

/** _earmark_label */
export function earmarkLabel(entry: Dict): string {
  const verb = String(entry.verb ?? '');
  const text = BADGE_TEXT[verb] ?? verb;
  if (verb === 'HOLD_OBJECTIVE') return `${text} ${String(entry.target ?? '?')}`;
  if (verb === 'RESERVE_UNTIL') return `${text} R${Math.trunc(Number(entry.round ?? 2))}`;
  return text;
}

/** GameState.get_unit_display_name */
export function displayName(state: Dict, unitId: string): string {
  const unit = dict(state.units)[unitId];
  if (!isDict(unit)) return unitId;
  const meta = dict(unit.meta);
  return String(meta.display_name ?? meta.name ?? unitId);
}

const posOf = (p: unknown): { x: number; y: number } | null => (isDict(p) ? { x: Number(p.x ?? 0), y: Number(p.y ?? 0) } : null);

export interface IntentBadge {
  unit: string;
  text: string;
  /** The unit's centroid, board px. */
  at: { x: number; y: number };
  /** The objective the intent is about (HOLD: its target, PUSH: the central objective), board px. */
  linkTo?: { x: number; y: number };
}

export class IntentModel {
  earmarks: Dict[];
  selectedUnit = '';
  /** Set while waiting for the author to pick an objective for HOLD_OBJECTIVE. */
  awaitingObjectiveFor = '';
  status = 'Pick a unit, then give it a job. Intents are hints — the AI still decides.';
  readonly onWrite: (earmarks: Dict[]) => void;

  constructor(earmarks: Dict[] = [], onWrite: (earmarks: Dict[]) => void = () => undefined) {
    this.earmarks = earmarks.filter(isDict);
    this.onWrite = onWrite;
  }

  /** earmark_for */
  earmarkFor(unitId: string): Dict | null {
    return this.earmarks.find((e) => String(e.unit ?? '') === unitId) ?? null;
  }

  /** _refresh_unit_list: Player 1's units, attached characters left out (they fight as part of their bodyguard). */
  rows(state: Dict): Array<{ unit: string; label: string }> {
    const out: Array<{ unit: string; label: string }> = [];
    for (const [id, u] of Object.entries(dict(state.units))) {
      const unit = dict(u);
      if (Number(unit.owner) !== 1) continue;
      const attached = unit.attached_to;
      if (attached !== null && attached !== undefined && String(attached) !== '') continue;
      const e = this.earmarkFor(id);
      out.push({ unit: id, label: `${displayName(state, id)}${e ? `  —  ${earmarkLabel(e)}` : ''}` });
    }
    if (this.selectedUnit !== '' && !out.some((r) => r.unit === this.selectedUnit)) this.selectedUnit = '';
    return out;
  }

  /** _on_unit_selected */
  select(state: Dict, unitId: string): void {
    this.selectedUnit = unitId;
    this.awaitingObjectiveFor = '';
    const e = this.earmarkFor(unitId);
    this.status = e ? `${displayName(state, unitId)}: ${earmarkLabel(e)}` : `${displayName(state, unitId)} has no intent yet.`;
  }

  #write(next: Dict[]): void {
    this.earmarks = next;
    this.onWrite(next);
  }

  /** _set_earmark */
  setEarmark(state: Dict, fields: Dict): boolean {
    if (this.selectedUnit === '') {
      this.status = 'Pick a unit first.';
      return false;
    }
    this.awaitingObjectiveFor = '';
    const entry: Dict = { unit: this.selectedUnit, ...fields };
    this.#write([...this.earmarks.filter((e) => String(e.unit ?? '') !== this.selectedUnit), entry]);
    const verb = String(entry.verb ?? '');
    let suffix = '';
    if (verb === 'RESERVE_UNTIL') suffix = ` (round ${Math.trunc(Number(entry.round ?? 2))}) — it will be recorded as a reserve, not at its board position`;
    else if (verb === 'HOLD_OBJECTIVE') suffix = ` on ${String(entry.target ?? '?')}`;
    this.status = `${displayName(state, this.selectedUnit)}: ${verb}${suffix}`;
    return true;
  }

  /** _clear_earmark */
  clear(state: Dict): boolean {
    if (this.selectedUnit === '') {
      this.status = 'Pick a unit first.';
      return false;
    }
    this.awaitingObjectiveFor = '';
    this.#write(this.earmarks.filter((e) => String(e.unit ?? '') !== this.selectedUnit));
    this.status = `${displayName(state, this.selectedUnit)}: no intent — back to the AI's own judgement.`;
    return true;
  }

  /** _begin_hold_binding */
  beginHold(state: Dict): boolean {
    if (this.selectedUnit === '') {
      this.status = 'Pick a unit first.';
      return false;
    }
    this.awaitingObjectiveFor = this.selectedUnit;
    this.status = `Click the objective ${displayName(state, this.selectedUnit)} should hold.`;
    return true;
  }

  /** Web: Cancel while a HOLD waits for its objective (Godot leaves it to picking another intent or unit). */
  cancelHold(state: Dict): void {
    if (this.awaitingObjectiveFor === '') return;
    this.awaitingObjectiveFor = '';
    this.status = this.selectedUnit !== '' ? `${displayName(state, this.selectedUnit)}: no objective picked.` : 'Pick a unit first.';
  }

  /** _unhandled_input while binding: the objective under the click binds HOLD_OBJECTIVE; a miss says so. */
  clickBoard(state: Dict, x: number, y: number): boolean {
    if (this.awaitingObjectiveFor === '') return false;
    const objectiveId = objectiveAt(state, x, y);
    if (objectiveId === '') {
      this.status = 'That is not an objective — click one of the markers, or pick a different intent.';
      return true;
    }
    this.selectedUnit = this.awaitingObjectiveFor;
    this.setEarmark(state, { verb: 'HOLD_OBJECTIVE', target: objectiveId });
    return true;
  }

  /** _refresh_overlay: a badge per earmarked unit that stands on the board, linked to its objective. */
  badges(state: Dict): IntentBadge[] {
    const out: IntentBadge[] = [];
    for (const e of this.earmarks) {
      const unit = String(e.unit ?? '');
      const at = unitCentroid(state, unit);
      if (at === null) continue;
      const badge: IntentBadge = { unit, text: earmarkLabel(e), at };
      const link = linkTarget(state, e);
      if (link !== null) badge.linkTo = link;
      out.push(badge);
    }
    return out;
  }
}

/** _objective_at: the nearest objective whose disc (radius_mm + 20 px of slack) is under the point (board px). */
export function objectiveAt(state: Dict, x: number, y: number): string {
  let best = '';
  let bestDist = Infinity;
  for (const o of objectivesOf(state)) {
    const p = posOf(o.position);
    if (p === null) continue;
    const radiusPx = (Number(o.radius_mm ?? 40) / 25.4) * 40 + 20;
    const d = Math.hypot(x - p.x, y - p.y);
    if (d <= radiusPx && d < bestDist) {
      bestDist = d;
      best = String(o.id ?? '');
    }
  }
  return best;
}

function objectivesOf(state: Dict): Dict[] {
  const objs = dict(state.board).objectives;
  return Array.isArray(objs) ? objs.filter(isDict) : [];
}

function objectivePosition(state: Dict, id: string): { x: number; y: number } | null {
  const o = objectivesOf(state).find((x) => String(x.id ?? '') === id);
  return o ? posOf(o.position) : null;
}

/** _link_target: HOLD -> its objective; PUSH_CENTER -> the first "central" objective; else none. */
function linkTarget(state: Dict, entry: Dict): { x: number; y: number } | null {
  const verb = String(entry.verb ?? '');
  if (verb === 'HOLD_OBJECTIVE') return objectivePosition(state, String(entry.target ?? ''));
  if (verb === 'PUSH_CENTER') {
    const central = objectivesOf(state).find((o) => o.designation === 'central');
    return central ? objectivePosition(state, String(central.id ?? '')) : null;
  }
  return null;
}

/** _unit_centroid (board px), null for a unit with no placed model. */
export function unitCentroid(state: Dict, unitId: string): { x: number; y: number } | null {
  const unit = dict(state.units)[unitId];
  if (!isDict(unit)) return null;
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (const m of Array.isArray(unit.models) ? unit.models : []) {
    const p = isDict(m) ? posOf(m.position) : null;
    if (p === null) continue;
    sx += p.x;
    sy += p.y;
    n++;
  }
  return n === 0 ? null : { x: sx / n, y: sy / n };
}

// ── Save as Plan ──────────────────────────────────────────────────────

export interface SaveInfo {
  name: string;
  description?: string;
  author?: string;
}

/**
 * PlanSaveDialog._on_save_pressed: "A plan needs a name" first, then PlanRecorder.record_and_save
 * over the board (Player 1, terrain = board.terrain_features) with the editor's intents as
 * meta.plan_earmarks; the validator's refusal comes back with its errors (nothing written).
 */
export function recordAndSave(data: AiData, files: PlanFiles, state: Dict, earmarks: readonly Dict[], info: SaveInfo): SaveResult & { plan: Dict | null } {
  const name = info.name.trim();
  if (name === '') return { success: false, path: '', errors: ['A plan needs a name — it is also the filename.'], warnings: [], plan: null };
  const plan = recordPlan(data, state, earmarks, { ...info, name });
  const r = savePlan(data, files, plan, ownArmy(state, 1));
  return { ...r, plan };
}

/** PlanRecorder.build_plan over the editor's board with its intents (not validated, not saved). */
export function recordPlan(data: AiData, state: Dict, earmarks: readonly Dict[], info: SaveInfo): Dict {
  const meta = { ...dict(state.meta), plan_earmarks: earmarks.map((e) => ({ ...e })) };
  const terrain = dict(state.board).terrain_features;
  return buildPlan(data.planEnv, { ...state, meta }, { name: info.name, description: (info.description ?? '').trim(), author: (info.author ?? '').trim(), player: 1 }, Array.isArray(terrain) ? terrain : []);
}
