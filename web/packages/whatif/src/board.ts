// The option builder's mini board (.llm/whatif-ui-design.md §3: "moves via a
// mini board"): an SVG of the draft state — deployment zones, terrain,
// objectives, every alive model (a circle of its base, the owner's colour),
// the moves the option has made so far (a ghost at the start position and a
// line to the new one) and the selected unit. Clicking a unit selects it
// (the legal actions that name it come first); clicking the board moves the
// selected unit there: bespoke engine actions (BEGIN_*_MOVE, one
// STAGE_MODEL_MOVE per model, CONFIRM_UNIT_MOVE) that the builder checks by a
// real dispatch like any other step. No @w40k/board package exists yet; this
// is deliberately small (the calc's board is the full renderer).
//
// Units: state positions are px (40 px per inch); deployment zones inches.

import type { Action, State } from '@w40k/engine/core';
import { Phase } from '@w40k/engine/state';
import { esc } from './render.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- engine state / recordings are untyped JSON
type Dict = { [k: string]: any };
const PX = 40;

export interface Pt {
  x: number;
  y: number;
}

export interface BoardOptions {
  /** The unit the next board click moves (outlined). */
  selected?: string | null;
  /** The option's start (the root): models that moved since get a ghost and a line. */
  before?: State | null;
  /** Units the current actor may move (clickable). Default: every unit. */
  pickable?: ReadonlySet<string> | null;
}

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export function boardSize(state: State): { w: number; h: number } {
  const s = isDict(state.board) && isDict(state.board.size) ? state.board.size : {};
  return { w: num(s.width, 44) * PX, h: num(s.height, 60) * PX };
}

/** Base radius in px (circular bases; an oval is drawn as a circle of its long axis). */
export function baseRadius(m: Dict): number {
  const dims = isDict(m.base_dimensions) ? m.base_dimensions : null;
  const mm = dims ? Math.max(num(dims.length), num(dims.width)) : num(m.base_mm, 32);
  return ((mm || 32) / 25.4) * PX * 0.5;
}

const posOf = (m: Dict): Pt | null => (isDict(m.position) ? { x: num(m.position.x), y: num(m.position.y) } : null);

/** The alive, placed models of a unit. */
export function placedModels(state: State, uid: string): Array<{ id: string; pos: Pt; r: number }> {
  const u = isDict(state.units) ? state.units[uid] : null;
  if (!isDict(u)) return [];
  const out: Array<{ id: string; pos: Pt; r: number }> = [];
  for (const m of (u.models ?? []) as Dict[]) {
    if (m.alive === false) continue;
    const p = posOf(m);
    if (p) out.push({ id: String(m.id ?? ''), pos: p, r: baseRadius(m) });
  }
  return out;
}

export function centroid(pts: readonly Pt[]): Pt | null {
  if (pts.length === 0) return null;
  let x = 0, y = 0;
  for (const p of pts) {
    x += p.x;
    y += p.y;
  }
  return { x: x / pts.length, y: y / pts.length };
}

function unitName(u: Dict, uid: string): string {
  const meta = isDict(u.meta) ? u.meta : {};
  return String(meta.display_name ?? meta.name ?? uid);
}

export function boardHtml(state: State, o: BoardOptions = {}): string {
  const { w, h } = boardSize(state);
  const b: Dict = isDict(state.board) ? state.board : {};
  const zones = ((b.deployment_zones ?? []) as Dict[])
    .map((z) => {
      const poly = ((z.poly ?? []) as Dict[]).map((p) => `${num(p.x) * PX},${num(p.y) * PX}`).join(' ');
      return poly ? `<polygon class="wi-zone p${num(z.player)}" points="${poly}"/>` : '';
    })
    .join('');
  const terrain = ((b.terrain_features ?? []) as Dict[])
    .map((t) => {
      const pts = isDict(t.polygon) && Array.isArray(t.polygon.data) ? (t.polygon.data as Dict[]) : Array.isArray(t.polygon) ? (t.polygon as Dict[]) : [];
      return pts.length ? `<polygon class="wi-terrain" points="${pts.map((p) => `${num(p.x)},${num(p.y)}`).join(' ')}"><title>${esc(t.id ?? t.type ?? 'terrain')}</title></polygon>` : '';
    })
    .join('');
  const objectives = ((b.objectives ?? []) as Dict[])
    .map((ob) => {
      const p = posOf(ob);
      return p ? `<g class="wi-obj"><circle cx="${p.x}" cy="${p.y}" r="${3 * PX}" class="range"/><circle cx="${p.x}" cy="${p.y}" r="${(40 / 25.4) * PX * 0.5}" class="marker"/></g>` : '';
    })
    .join('');
  const units = isDict(state.units) ? state.units : {};
  const before = o.before && isDict(o.before.units) ? o.before.units : null;
  let ghosts = '';
  let tokens = '';
  for (const uid of Object.keys(units).sort()) {
    const u = units[uid] as Dict;
    const models = placedModels(state, uid);
    if (models.length === 0) continue;
    const owner = num(u.owner);
    const sel = o.selected === uid;
    const pick = !o.pickable || o.pickable.has(uid);
    if (before && isDict(before[uid])) {
      const prev = new Map(placedModels(o.before as State, uid).map((m) => [m.id, m.pos] as const));
      for (const m of models) {
        const p = prev.get(m.id);
        if (p && (Math.abs(p.x - m.pos.x) > 0.5 || Math.abs(p.y - m.pos.y) > 0.5)) {
          ghosts += `<circle class="wi-ghost p${owner}" cx="${p.x}" cy="${p.y}" r="${m.r}"/><line class="wi-trail" x1="${p.x}" y1="${p.y}" x2="${m.pos.x}" y2="${m.pos.y}"/>`;
        }
      }
    }
    const circles = models.map((m) => `<circle cx="${m.pos.x.toFixed(1)}" cy="${m.pos.y.toFixed(1)}" r="${m.r.toFixed(1)}"/>`).join('');
    tokens += `<g class="wi-unit p${owner}${sel ? ' sel' : ''}${pick ? ' pick' : ''}" data-unit="${esc(uid)}"${pick ? ` data-wi="board-unit" data-id="${esc(uid)}"` : ''}><title>${esc(unitName(u, uid))} (P${owner})</title>${circles}</g>`;
  }
  return `<svg class="wi-board" id="whatif-board" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Board: click a unit to select it, then a point to move it there">
<rect class="wi-board-bg" data-wi="board-point" x="0" y="0" width="${w}" height="${h}"/>${zones}${terrain}${objectives}${ghosts}${tokens}</svg>`;
}

/** The SVG point of a pointer event on the board (viewBox units = px). */
export function svgPoint(svg: SVGSVGElement, clientX: number, clientY: number): Pt | null {
  const ctm = svg.getScreenCTM();
  if (!ctm) return null;
  const p = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
  return { x: p.x, y: p.y };
}

export type MoveMode = 'NORMAL' | 'ADVANCE' | 'FALL_BACK';
const BEGIN: Record<MoveMode, string> = { NORMAL: 'BEGIN_NORMAL_MOVE', ADVANCE: 'BEGIN_ADVANCE', FALL_BACK: 'BEGIN_FALL_BACK' };

/** Has the Movement phase an active (not yet confirmed) move for the unit in `state`? */
export function hasActiveMove(state: State, uid: string): boolean {
  const mv = isDict(state.phase_state) && isDict(state.phase_state.movement) ? state.phase_state.movement : null;
  const am = mv && isDict(mv.active_moves) ? mv.active_moves[uid] : null;
  return isDict(am) && am.completed !== true;
}

/**
 * The engine actions that move `uid` rigidly so its centroid lands on `to`:
 * BEGIN_<mode> (unless a move is already open), one STAGE_MODEL_MOVE per
 * alive model, CONFIRM_UNIT_MOVE. Only in the Movement phase; null otherwise.
 */
export function moveActions(state: State, uid: string, to: Pt, mode: MoveMode, player: number): Action[] | null {
  if (Number(state.meta?.phase) !== Phase.MOVEMENT) return null;
  const models = placedModels(state, uid);
  const c = centroid(models.map((m) => m.pos));
  if (!c) return null;
  const dx = to.x - c.x, dy = to.y - c.y;
  const out: Action[] = [];
  if (!hasActiveMove(state, uid)) out.push({ type: BEGIN[mode], actor_unit_id: uid, player });
  for (const m of models) {
    out.push({ type: 'STAGE_MODEL_MOVE', actor_unit_id: uid, player, payload: { model_id: m.id, dest: [Math.round((m.pos.x + dx) * 10) / 10, Math.round((m.pos.y + dy) * 10) / 10] } });
  }
  // The option's line in the what-if, as the game log would say it (the move as a whole: describeActions shows
  // BEGIN … STAGE … CONFIRM as this one line). `description` is a panel-only field: the engine ignores it.
  const unit = (isDict(state.units) ? state.units[uid] : undefined) as Dict | undefined;
  const inches = Math.hypot(dx, dy) / PX;
  out.push({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: uid, player, payload: {}, description: `${unitName(unit ?? {}, uid)}: ${MODE_WORD[mode]} ${inches.toFixed(1)}"` });
  return out;
}
const MODE_WORD: Record<MoveMode, string> = { NORMAL: 'normal move', ADVANCE: 'advance', FALL_BACK: 'fall back' };

/** The longest distance (inches) any model of `uid` is from where it was in `before`. */
export function movedInches(before: State, after: State, uid: string): number {
  const prev = new Map(placedModels(before, uid).map((m) => [m.id, m.pos] as const));
  let best = 0;
  for (const m of placedModels(after, uid)) {
    const p = prev.get(m.id);
    if (p) best = Math.max(best, Math.hypot(m.pos.x - p.x, m.pos.y - p.y) / PX);
  }
  return best;
}

export type ActionKind = 'move' | 'shoot' | 'charge' | 'fight' | 'stratagem' | 'end' | 'other';
export const KIND_LABEL: Record<ActionKind, string> = { move: 'Move', shoot: 'Shoot', charge: 'Charge or not', fight: 'Fight', stratagem: 'Stratagems & abilities', end: 'End / pass', other: 'Other' };
export const KIND_ORDER: readonly ActionKind[] = ['move', 'shoot', 'charge', 'fight', 'stratagem', 'other', 'end'];

/** Which group of the picker an engine action belongs to. */
export function actionKind(a: Action, phase = -1): ActionKind {
  const t = String(a.type ?? '');
  if (t.startsWith('END_') || t.startsWith('SKIP_') || t.startsWith('DECLINE_') || t === 'PASS') return t.includes('CHARGE') ? 'charge' : 'end';
  if (t.includes('STRATAGEM') || t.startsWith('USE_') || t.includes('ABILITY') || t.includes('KATAH') || t.includes('WINDOW')) return 'stratagem';
  if (t.includes('CHARGE') || t.includes('HEROIC')) return 'charge';
  if (phase === Phase.FIGHT && (t.includes('ATTACK') || t.includes('ROLL') || t.includes('SELECT'))) return 'fight';
  if (t.includes('SHOOT') || t.includes('TARGET') || t.includes('ATTACK')) return 'shoot';
  if (t.includes('FIGHT') || t.includes('PILE_IN') || t.includes('CONSOLIDATE')) return 'fight';
  if (t.includes('MOVE') || t.includes('ADVANCE') || t.includes('FALL_BACK') || t.includes('STATIONARY') || t.includes('EMBARK') || t.includes('DEPLOY') || t.includes('REINFORCEMENT')) return 'move';
  return 'other';
}

/** Does the action name the unit (any field, the payload included)? */
export function mentionsUnit(a: Action, uid: string): boolean {
  const seen = (v: unknown): boolean => {
    if (v === uid) return true;
    if (Array.isArray(v)) return v.some(seen);
    if (isDict(v)) return Object.values(v).some(seen);
    return false;
  };
  return Object.entries(a).some(([k, v]) => k !== 'description' && seen(v));
}

/**
 * The actor's units that are placed (the units a board click may select). An attached character
 * (attached_to its bodyguard) is not one: it moves with its bodyguard unit, and the engine refuses
 * a move of its own ("Attached character moves with its bodyguard unit").
 */
export function ownPlacedUnits(state: State, player: number): Set<string> {
  const out = new Set<string>();
  const units = isDict(state.units) ? state.units : {};
  for (const uid of Object.keys(units)) {
    const u = units[uid] as Dict;
    const bodyguard = typeof u.attached_to === 'string' ? u.attached_to : '';
    if (bodyguard !== '' && isDict(units[bodyguard])) continue;
    if (num(u.owner) === player && placedModels(state, uid).length > 0) out.add(uid);
  }
  return out;
}
